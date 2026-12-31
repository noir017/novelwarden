/**
 * 章节候选稿的业务编排：建、列、比、交新版、体检、写回、匿名分享、放弃（格式在 model/candidate.ts，存储在 workspace/candidates.ts，
 * 对外的话在 tools/novel/candidate.ts 与 candidateTarget.ts）。零模型调用。
 *
 * - **改只认当前版本**：交稿时报的版本不是当前那一版就拒，并说出现在是哪一版、正文指纹是什么——丢了回执的一方照指纹就认得出
 *   那是不是自己交的。
 * - **写回只看正文此刻是什么**（{@link applyCandidate}）：已经是这一版就回原来的回执，不再写；还是创建时那一版就写；别的一律冲突。
 *   不能只看回执：作者在对话页撤销这次写回，退的是章节，这份稿的记录不在改动账里，照回执判就再也写不回去了。
 * - **写正式章节只经 `Workspace.write`**：带着原稿指纹当乐观锁，历史版本、改动账、同步基线都照章节的规矩来。候选稿自己的版本不走那条路。
 */
import * as path from 'node:path';
import {
  CANDIDATE_ABSENT,
  CANDIDATE_ID_RE,
  CandidateApplied,
  CandidateBase,
  CandidateDiff,
  CandidateError,
  CandidateIndex,
  CandidateRef,
  CandidateStatus,
  CandidateVersion,
  OriginState,
  anonymousText,
  applyVerdict,
  candidateBody,
  candidateStatus,
  currentVersion,
  diffTexts,
  formatCandidateRef,
  originState,
  versionOf,
} from '../model/candidate';
import type {
  CandidateApplyRequest,
  CandidateApplyResult,
  CandidateDiscardResult,
  CandidateReviewErrorCode,
} from '../protocol/candidateReview';
import { parseChapterFileName } from '../model/chapterFile';
import { countWords, hash, isMissingFile } from '../model/fs';
import { localIso } from '../model/ledgerFile';
import { latinAcronyms } from '../model/manuscriptCheck';
import type { NovelProject } from '../model/project';
import { freshnessOf, isSynced } from '../model/syncFresh';
import type { Chapter } from '../model/types';
import { HardHits, chapterCheckMaterial, compareHardHits, describeUnread, hardHits } from '../generation/chapterCheck';
import { createShare, revokeShare, revokeSharesOf } from '../runtime/blindShares';
import { describeError, scoped } from '../runtime/logger';
import { Workspace, WsConflictError, WsError } from '../workspace';
import {
  CandidateRecord,
  CandidateSession,
  createCandidate,
  damagedCandidate,
  listCandidates,
  noSuchCandidate,
  readCandidate,
  readCandidateBase,
  readCandidateText,
  trashCandidate,
  updateCandidate,
} from '../workspace/candidates';

const log = scoped('候选稿');

export interface CandidateEnv {
  workspace: Workspace;
  project: NovelProject;
  /** 谁在操作，记进版本与最近一次操作。 */
  by?: string;
  /**
   * 新章落在哪：与 `write target=chapter:N` 同一套换算（tools/novel/locator.ts 的 `resolveForWrite`）。features 不反过来依赖
   * 工具层，由调用方给。这一章已经有正文文件（空的也算）时回 error。
   */
  landing(no: number, opts: { title?: string; volume?: string }): Promise<{ relPath: string } | { error: string }>;
}

/** 只看不改的那几个用得着的。 */
type CandidateReader = Pick<CandidateEnv, 'workspace' | 'project'>;

const stamp = (env: CandidateEnv): { at: string; by?: string } => ({ at: localIso(new Date()), ...(env.by ? { by: env.by } : {}) });
const titleOf = (relPath: string): string => parseChapterFileName(path.posix.basename(relPath))?.stem.trim() ?? '';

/** 索引完好的那一份；没有或坏了抛 {@link CandidateError}。 */
export async function needCandidate(project: NovelProject, id: string): Promise<CandidateIndex> {
  const record = await readCandidate(project, id);
  if (!record || record.damaged !== undefined) {
    throw new CandidateError(
      record ? damagedCandidate(record) : noSuchCandidate(id),
      record ? 'damaged' : 'notFound'
    );
  }
  return record.index;
}

function needVersion(index: CandidateIndex, n: number): CandidateVersion {
  const v = versionOf(index, n);
  if (!v) {
    throw new CandidateError(
      `没有 ${formatCandidateRef(index.id, n)} 这一版，现在到第 ${currentVersion(index).n} 版。`,
      'notFound'
    );
  }
  return v;
}

// ---------------------------------------------------------------- 建

/** 从已有的一章另开：`copy` 带着原文，`rewrite` 给空稿。空文件也是「已有」，照样绑定它的指纹。 */
export async function createFromChapter(env: CandidateEnv, relPath: string, mode: 'copy' | 'rewrite'): Promise<CandidateIndex> {
  const { project } = env;
  project.invalidate();
  const chapter = (await project.listChapters()).find((c) => c.relPath === relPath);
  if (!chapter) {
    throw new CandidateError(`没找到 ${relPath} 这一章的正文。`);
  }
  // 两个指纹都从这一次读到的算：列章节与读文件之间作者可能刚存过。
  const file = await env.workspace.read(relPath);
  const plot = await project.plotOfChapter(chapter);
  return createCandidate(project, {
    mode,
    base: {
      no: chapter.order,
      title: chapter.title,
      relPath,
      fileHash: file.hash,
      textHash: hash(file.text.trim()),
      sync: freshnessOf(plot?.sourceHash, chapter),
    },
    baseText: file.text,
    text: mode === 'copy' ? file.text : '',
    ...stamp(env),
  });
}

/** 新章：绑定「第 N 章还不存在」与此刻算出的落点。 */
export async function createForNew(env: CandidateEnv, no: number, opts: { title?: string; volume?: string }): Promise<CandidateIndex> {
  env.project.invalidate();
  const land = await env.landing(no, opts);
  if ('error' in land) {
    throw new CandidateError(land.error);
  }
  return createCandidate(env.project, {
    mode: 'new',
    base: {
      no,
      title: titleOf(land.relPath),
      relPath: land.relPath,
      fileHash: CANDIDATE_ABSENT,
      ...(opts.title ? { newTitle: opts.title } : {}),
      ...(opts.volume ? { newVolume: opts.volume } : {}),
    },
    text: '',
    ...stamp(env),
  });
}

/** 从某一版另开一份，沿用原基线：退回旧版、捡回放弃的稿都走这里。 */
export async function createFromVersion(env: CandidateEnv, ref: Required<CandidateRef>): Promise<CandidateIndex> {
  const src = await needCandidate(env.project, ref.id);
  needVersion(src, ref.version);
  const text = await readCandidateText(env.project, { id: src.id, index: src }, ref.version);
  const baseText = await readCandidateBase(env.project, src);
  return createCandidate(env.project, {
    mode: src.mode,
    base: await rebind(env, src.base),
    ...(baseText !== undefined ? { baseText } : {}),
    text,
    from: formatCandidateRef(ref.id, ref.version),
    ...stamp(env),
  });
}

/**
 * 另开时把基线指到现在的位置：原章只是改了名（内容还是那一版）、或新章的落点因细纲改名变了，绑着旧路径的稿永远写不回去。
 * 内容基线不动；认不准就原样留着，写回时照样会拒。
 */
async function rebind(env: CandidateEnv, base: CandidateBase): Promise<CandidateBase> {
  env.project.invalidate();
  if (base.fileHash === CANDIDATE_ABSENT) {
    const land = await env.landing(base.no, { title: base.newTitle, volume: base.newVolume });
    return 'error' in land ? base : { ...base, relPath: land.relPath, title: titleOf(land.relPath) };
  }
  const same = (await env.project.listChapters()).filter((c) => c.order === base.no);
  if (same.length !== 1 || same[0].relPath === base.relPath || (await fileHashAt(env, same[0].relPath)) !== base.fileHash) {
    return base;
  }
  return { ...base, relPath: same[0].relPath, title: same[0].title };
}

// ---------------------------------------------------------------- 现状与列表

async function fileHashAt(env: CandidateReader, relPath: string): Promise<string | undefined> {
  try {
    return (await env.workspace.read(relPath)).hash;
  } catch (err) {
    if (err instanceof WsError && (err.code === 'notFound' || err.code === 'notFile')) {
      return undefined;
    }
    throw err;
  }
}

/**
 * 绑定的那一章此刻在哪、文件指纹是什么；没有时 `hash` 缺席。已有的章认路径；新章认章号——别处用另一个标题建了第 N 章，
 * 也是「已被创建」。调用方先 `project.invalidate()`。
 */
async function originNow(env: CandidateReader, { base }: CandidateIndex): Promise<{ relPath: string; hash?: string }> {
  let relPath = base.relPath;
  if (base.fileHash === CANDIDATE_ABSENT) {
    const same = (await env.project.listChapters()).filter((c) => c.order === base.no);
    if (same.length > 0 && !same.some((c) => c.relPath === relPath)) {
      relPath = same[0].relPath;
    }
  }
  const now = await fileHashAt(env, relPath);
  return now === undefined ? { relPath } : { relPath, hash: now };
}

export interface CandidateView {
  record: CandidateRecord;
  /** 索引坏了的算不出。 */
  origin?: OriginState;
  status?: CandidateStatus;
}

export async function viewCandidate(env: CandidateReader, index: CandidateIndex): Promise<Required<CandidateView>> {
  const origin = originState(index, (await originNow(env, index)).hash);
  return { record: { id: index.id, index }, origin, status: candidateStatus(index, origin) };
}

/** 读一份候选稿及其当前状态；不存在是 undefined，索引坏了只带 record。 */
export async function readCandidateView(env: CandidateReader, id: string): Promise<CandidateView | undefined> {
  env.project.invalidate();
  const record = await readCandidate(env.project, id);
  if (!record) {
    return undefined;
  }
  return record.damaged !== undefined ? { record } : viewCandidate(env, record.index);
}

/** 按章与状态筛；索引坏了的没法判断归哪一章、什么状态，一律列出来。 */
export async function listCandidateViews(
  env: CandidateReader,
  filter: { no?: number; relPath?: string; id?: string; status?: CandidateStatus } = {}
): Promise<CandidateView[]> {
  env.project.invalidate();
  const out: CandidateView[] = [];
  for (const record of await listCandidates(env.project)) {
    if (filter.id !== undefined && record.id !== filter.id) {
      continue;
    }
    if (record.damaged !== undefined) {
      out.push({ record });
      continue;
    }
    const { base } = record.index;
    if ((filter.no !== undefined && base.no !== filter.no) || (filter.relPath !== undefined && base.relPath !== filter.relPath)) {
      continue;
    }
    const view = await viewCandidate(env, record.index);
    if (filter.status === undefined || view.status === filter.status) {
      out.push(view);
    }
  }
  return out;
}

// ---------------------------------------------------------------- 比

export interface CandidateComparison {
  index: CandidateIndex;
  version: CandidateVersion;
  /** 与哪一版比；undefined 是创建时的原稿。 */
  from?: CandidateVersion;
  diff: CandidateDiff;
  /** 角色卡、设定读不出来：专名没法认，不能说「没碰到专名」。 */
  namesUnread: boolean;
}

export async function compareCandidate(env: CandidateEnv, ref: CandidateRef, from?: number): Promise<CandidateComparison> {
  const index = await needCandidate(env.project, ref.id);
  const record = { id: index.id, index };
  const version = needVersion(index, ref.version ?? currentVersion(index).n);
  const against = from === undefined ? undefined : needVersion(index, from);
  const after = await readCandidateText(env.project, record, version.n);
  const before = against ? await readCandidateText(env.project, record, against.n) : ((await readCandidateBase(env.project, index)) ?? '');
  const names = await namesFor(env.project, index.base);
  return {
    index,
    version,
    ...(against ? { from: against } : {}),
    diff: diffTexts(before, after, names ?? []),
    namesUnread: names === undefined,
  };
}

/** 认专名用的名单，与判微改同一份（角色卡、设定，加上这一章细纲记的出场人物）；读不出来是 undefined。 */
async function namesFor(project: NovelProject, base: CandidateBase): Promise<string[] | undefined> {
  try {
    const names = await project.knownNames();
    const mirror = project.plotPathForChapter(base.relPath);
    const plot = (await project.listPlots()).find((p) => p.relPath === mirror);
    return [...names, ...(plot ? [...plot.characters, ...plot.cast.flatMap((c) => [c.name, ...c.aliases])] : [])];
  } catch (err) {
    log.warn('认专名用的名单读不出来', describeError(err));
    return undefined;
  }
}

// ---------------------------------------------------------------- 交新版

export interface SubmittedVersion {
  index: CandidateIndex;
  /** 改自哪一版。 */
  from: CandidateVersion;
  /** 现在的当前版本；内容一字没变时就是 `from`。 */
  version: CandidateVersion;
  /** 相对 `from` 改了什么。 */
  diff: CandidateDiff;
  namesUnread: boolean;
}

/** `make` 拿到那一版的原文（BOM、换行原样），要原稿时自己取，交回新的全文；抛出来就什么都不写。 */
export async function submitCandidate(
  env: CandidateEnv,
  ref: Required<CandidateRef>,
  op: 'write' | 'edit',
  make: (raw: string, baseText: () => Promise<string | undefined>) => string | Promise<string>
): Promise<SubmittedVersion> {
  return updateCandidate(env.project, ref.id, async (s) => {
    const from = needVersion(s.index, ref.version);
    requireOpen(s.index);
    requireCurrent(s.index, from);
    const raw = await s.text(from.n);
    const next = await make(raw, () => readCandidateBase(env.project, s.index));
    const version = next === raw ? from : await s.append(next, { op, ...stamp(env) });
    const names = await namesFor(env.project, s.index.base);
    return { index: s.index, from, version, diff: diffTexts(raw, next, names ?? []), namesUnread: names === undefined };
  });
}

function requireOpen(index: CandidateIndex): void {
  if (index.state === 'discarded') {
    const ref = formatCandidateRef(index.id, currentVersion(index).n);
    throw new CandidateError(
      `${formatCandidateRef(index.id)} 已经放弃了。要捡回来用 candidate action=create target=${ref} 另开一份。`,
      'conflict'
    );
  }
}

function requireCurrent(index: CandidateIndex, v: CandidateVersion): void {
  const cur = currentVersion(index);
  if (v.n !== cur.n) {
    throw new CandidateError(
      `${formatCandidateRef(index.id)} 已经到第 ${cur.n} 版（${cur.at}${cur.by ? `，${cur.by}` : ''}，正文指纹 ${cur.textHash}），` +
        `你给的是第 ${v.n} 版。先读 ${formatCandidateRef(index.id, cur.n)}；要从旧版接着改，用 candidate action=create target=${formatCandidateRef(index.id, v.n)} 另开一份。`,
      'staleVersion'
    );
  }
}

// ---------------------------------------------------------------- 体检

export interface CandidateCheck {
  words: number;
  targetWords?: number;
  /** 有原料读不出来、或体检自己出了错。有它就不能说「通过」。 */
  failure?: string;
  /** 与创建时的原稿比过。盲写与新章不比：没有可比的，或者一比就把旧稿的字漏给了写手。 */
  compared: boolean;
  /** `compared` 时分三份；不比时这一版的命中全在 `added`。 */
  added: HardHits;
  kept: HardHits;
  removed: HardHits;
  acronyms: string[];
}

const NO_HITS: HardHits = { banned: [], sensitive: [], early: [] };

/** 体检某一版：规则取绑定的那一章，正文与字数取候选稿。绝不抛：出错写进 `failure`。 */
export async function checkCandidate(env: CandidateEnv, index: CandidateIndex, version: CandidateVersion): Promise<CandidateCheck> {
  const { base } = index;
  const compared = index.mode === 'copy';
  const empty = { compared, added: NO_HITS, kept: NO_HITS, removed: NO_HITS, acronyms: [] };
  try {
    const body = candidateBody(base.relPath, await readCandidateText(env.project, { id: index.id, index }, version.n));
    const m = await chapterCheckMaterial(env.project, base.no, base.fileHash === CANDIDATE_ABSENT ? {} : { relPath: base.relPath });
    const failure = describeUnread(m);
    const now = hardHits(body, m);
    const was = compared ? hardHits(candidateBody(base.relPath, (await readCandidateBase(env.project, index)) ?? ''), m) : NO_HITS;
    return {
      words: countWords(body),
      ...(m.targetWords ? { targetWords: m.targetWords } : {}),
      ...(failure ? { failure } : {}),
      compared,
      ...compareHardHits(was, now),
      acronyms: latinAcronyms(body),
    };
  } catch (err) {
    log.warn(`体检 ${formatCandidateRef(index.id, version.n)} 失败`, describeError(err));
    const why = err instanceof CandidateError ? err.message : '体检途中出错，原因见日志。';
    return { ...empty, words: version.words, failure: `检查失败：${why}这一版没有结论，不能当作没有命中。` };
  }
}

// ---------------------------------------------------------------- 写回

export interface AppliedCandidate {
  index: CandidateIndex;
  version: CandidateVersion;
  receipt: CandidateApplied;
  /** 正文本来就是这一版：这次没有写。 */
  already: boolean;
  /** 写回之前这一章是同步过的，现在过期了。 */
  wasSynced: boolean;
  /** 章节写成了，回执却没能记进候选稿。 */
  unrecorded: boolean;
  /** 写成之后紧接着又被改过或移走：写回算数，但正文已经不是这一版。 */
  drifted: boolean;
}

/** 作者审阅采纳时的额外校验选项；不传时保持外部 agent 接口既有行为不变。 */
export interface ApplyCandidateOptions {
  /** 拒绝空稿（经 `candidateBody` 复核，仅有空白或 Markdown 章标题也不写回）。 */
  rejectEmptyBody?: boolean;
  /** 核对作者确认时所见的章号。 */
  expectedNo?: number;
  /** 核对作者确认时所见的目标正文相对路径。 */
  expectedTargetPath?: string;
}

/** 按核准的版本写回正式章节。外部 agent 那条路上占着生成位、进改动账（controller/mcp.ts）。 */
export async function applyCandidate(
  env: CandidateEnv,
  ref: Required<CandidateRef>,
  approved: { baseHash: string; expectedTextHash: string },
  opts: ApplyCandidateOptions = {}
): Promise<AppliedCandidate> {
  return updateCandidate(env.project, ref.id, async (s) => {
    const { base } = s.index;
    const version = needVersion(s.index, ref.version);
    const name = formatCandidateRef(ref.id, ref.version);
    if (opts.expectedNo !== undefined && opts.expectedNo !== base.no) {
      throw new CandidateError(
        `目标章号与确认时不一致（确认时为第 ${opts.expectedNo} 章，当前绑定第 ${base.no} 章），没有写回。`,
        'conflict'
      );
    }
    if (opts.expectedTargetPath !== undefined && opts.expectedTargetPath !== base.relPath) {
      throw new CandidateError(
        `目标路径与确认时不一致（确认时为 ${opts.expectedTargetPath}，当前绑定 ${base.relPath}），没有写回。`,
        'conflict'
      );
    }
    if (approved.expectedTextHash !== version.textHash) {
      throw new CandidateError(
        `expectedTextHash 与 ${name} 的正文指纹（${version.textHash}）对不上：核准的不是这一版，没有写回。`,
        'conflict'
      );
    }
    if (approved.baseHash !== base.fileHash) {
      const want = base.fileHash === CANDIDATE_ABSENT ? '这是新章，写 absent' : `这份稿绑定的是 ${base.fileHash}`;
      throw new CandidateError(`baseHash 与创建时的原稿对不上（${want}），没有写回。`, 'conflict');
    }
    // 先读出来：索引里的指纹对不上正文就到此为止，下面全凭这两个指纹判。
    const text = await s.text(version.n);
    const isEmpty = candidateBody(base.relPath, text).length === 0;
    env.project.invalidate();
    const now = await originNow(env, s.index);
    const verdict = applyVerdict(s.index, version, now.hash);
    // 先于「放弃过、不是当前版本」判：正文已经是它了，再怎么拒也改变不了这件事，回执照给。
    if (
      verdict === 'already' &&
      !(opts.rejectEmptyBody && isEmpty) &&
      (opts.expectedTargetPath === undefined || now.relPath === opts.expectedTargetPath)
    ) {
      const kept = s.index.applied?.version === version.n ? s.index.applied : undefined;
      const receipt = kept ?? receiptOf(env, version, now.relPath);
      const unrecorded = kept ? false : !(await record(s, receipt));
      return { index: s.index, version, receipt, already: true, wasSynced: false, unrecorded, drifted: false };
    }
    requireOpen(s.index);
    requireCurrent(s.index, version);
    if (opts.rejectEmptyBody && isEmpty) {
      throw new CandidateError('所选版本没有正文内容，不能采纳为正式正文（仅有空白或章节标题也不写入）。', 'invalid');
    }
    if (verdict === 'already') {
      return refuse(env, s, `第 ${base.no} 章正文已存在于其他路径（${now.relPath}），不覆盖`);
    }
    if (verdict !== 'write') {
      return refuse(env, s, verdict.conflict);
    }

    const chapter = (await env.project.listChapters()).find((c) => c.relPath === base.relPath);
    const wasSynced = chapter ? await synced(env.project, chapter) : false;
    if (base.fileHash === CANDIDATE_ABSENT) {
      const land = await env.landing(base.no, { title: base.newTitle, volume: base.newVolume });
      if ('error' in land) {
        return refuse(env, s, land.error.replace(/。$/, ''));
      }
      if (land.relPath !== base.relPath) {
        return refuse(env, s, `新章的落点从 ${base.relPath} 变成了 ${land.relPath}（细纲改过名或分卷变了）`);
      }
    }
    try {
      await env.workspace.write(
        base.relPath,
        { text },
        // 覆盖前那一问不再问：核准的就是这一版对着这一份原稿，两个指纹都验过。作者的保存、改名、新建不占生成位，验过之后照样
        // 插得进来，所以换上去的前一刻由网关再核一遍：原稿还在、还是那一版；新章的章号与落点还没被别处占掉、改掉。
        base.fileHash === CANDIDATE_ABSENT
          ? { mode: 'create', lastCheck: () => stillLandsHere(env.project, base) }
          : { mode: 'overwrite', review: false, baseHash: base.fileHash, mustExist: true, what: `第 ${base.no} 章` }
      );
    } catch (err) {
      const why = err instanceof CandidateError ? err.message : lostRace(err, base);
      if (why === undefined) {
        throw err;
      }
      return refuse(env, s, why);
    }
    const receipt = receiptOf(env, version, base.relPath);
    const recorded = await record(s, receipt);
    const drifted = (await fileHashAt(env, base.relPath)) !== version.fileHash;
    return { index: s.index, version, receipt, already: false, wasSynced, unrecorded: !recorded, drifted };
  });
}

/** 新章落盘前一刻：别处没有建出第 N 章，细纲（有的话）也还在它镜像的位置上。同步。 */
function stillLandsHere(project: NovelProject, base: CandidateBase): void {
  const { chapters, plots } = project.filesOfNoNow(base.no);
  if (chapters.length > 0) {
    throw new CandidateError(`第 ${base.no} 章已经被创建了（${chapters.join('、')}），不覆盖`, 'conflict');
  }
  const mirror = project.plotPathForChapter(base.relPath);
  const moved = plots.find((rel) => rel !== mirror);
  if (moved !== undefined) {
    throw new CandidateError(`第 ${base.no} 章的细纲刚改成了 ${moved}，新章的落点跟着变了`, 'conflict');
  }
}

/** 网关在落盘时拒掉的几种，换成冲突的说法；不是冲突（磁盘满、没权限）是 undefined。 */
function lostRace(err: unknown, base: CandidateBase): string | undefined {
  if (err instanceof WsConflictError) {
    return `第 ${base.no} 章刚刚又被改过，不覆盖`;
  }
  if (err instanceof WsError && err.code === 'exists') {
    return `第 ${base.no} 章已经被创建了，不覆盖`;
  }
  if (isMissingFile(err) || (err instanceof WsError && err.code === 'notFound')) {
    return base.fileHash === CANDIDATE_ABSENT ? `新章要放的目录刚刚不在了` : `原章 ${base.relPath} 刚刚不在了（改名、移动或删除过）`;
  }
  return undefined;
}

function receiptOf(env: CandidateEnv, v: CandidateVersion, relPath: string): CandidateApplied {
  return { version: v.n, ...stamp(env), relPath, fileHash: v.fileHash, textHash: v.textHash };
}

/** 把回执记进候选稿。章节已经写成，这一步失败不能报成「没写回」；下次再提交按正文现状判，照样认得出写过了。 */
async function record(s: CandidateSession, receipt: CandidateApplied): Promise<boolean> {
  try {
    const { at, by } = receipt;
    await s.save({ applied: receipt, last: { op: 'apply', ok: true, at, ...(by ? { by } : {}), note: `第 ${receipt.version} 版` } });
    return true;
  } catch (err) {
    log.warn('写回的回执没记下', describeError(err));
    return false;
  }
}

/** 冲突：记在这份稿的「最近一次操作」上（第 16 条），再抛给调用方。 */
async function refuse(env: CandidateEnv, s: CandidateSession, why: string): Promise<never> {
  await s
    .save({ last: { op: 'apply', ok: false, ...stamp(env), note: why } })
    .catch((err) => log.warn('写回失败的原因没记下', describeError(err)));
  throw new CandidateError(`没有写回：${why}。原稿与候选稿都没动。`, 'conflict');
}

async function synced(project: NovelProject, chapter: Chapter): Promise<boolean> {
  return isSynced((await project.plotOfChapter(chapter))?.sourceHash, chapter);
}

// ---------------------------------------------------------------- 匿名分享

/** 分享登记表是整个进程一张、几本书共用：两本书里编号碰巧一样的稿不能互相撤销，所以带上工程根。 */
const shareOwner = (project: NovelProject, id: string): string => `${path.resolve(project.root)}\n${id}`;

export interface SharedCandidate {
  index: CandidateIndex;
  version: CandidateVersion;
  /** 完整的引用（带 `blind:`），原样给盲审。 */
  ref: string;
  shareId: string;
  expiresAt: string;
}

/** 把某一版分享成匿名只读的引用。存的是快照，之后返修不影响已经分出去的；章标题先抹成空行（`anonymousText`）。 */
export async function shareCandidate(env: CandidateEnv, ref: Required<CandidateRef>, ttlMinutes?: number): Promise<SharedCandidate> {
  const index = await needCandidate(env.project, ref.id);
  const version = needVersion(index, ref.version);
  requireOpen(index);
  const text = await readCandidateText(env.project, { id: index.id, index }, version.n);
  const share = createShare({
    text: anonymousText(index.base, text),
    owner: shareOwner(env.project, index.id),
    ...(ttlMinutes !== undefined ? { ttlMinutes } : {}),
  });
  if ('error' in share) {
    throw new CandidateError(share.error);
  }
  return { index, version, ...share };
}

/** 提前撤销一份分享。不读索引：索引坏了也要撤得掉。 */
export function unshareCandidate(env: CandidateEnv, id: string, shareId: string): boolean {
  return revokeShare(shareOwner(env.project, id), shareId);
}

// ---------------------------------------------------------------- 放弃

/** 作者审阅放弃时的额外校验选项；不传时保持外部 agent 接口既有行为不变。 */
export interface DiscardCandidateOptions {
  /** 核对作者确认时所见的原稿基线指纹。 */
  expectedBaseHash?: string;
  /** 核对作者确认时所见的章号。 */
  expectedNo?: number;
  /** 核对作者确认时所见的目标正文相对路径。 */
  expectedTargetPath?: string;
}

/** 标为放弃：正文与各版本都留着，分出去的匿名引用一并撤销。已经放弃过的再来一次不算错。 */
export async function discardCandidate(
  env: CandidateEnv,
  ref: Required<CandidateRef>,
  opts: DiscardCandidateOptions = {}
): Promise<{ index: CandidateIndex; already: boolean; revoked: number }> {
  return updateCandidate(env.project, ref.id, async (s) => {
    const version = needVersion(s.index, ref.version);
    const { base } = s.index;
    if (opts.expectedNo !== undefined && opts.expectedNo !== base.no) {
      throw new CandidateError(
        `目标章号与确认时不一致（确认时为第 ${opts.expectedNo} 章，当前绑定第 ${base.no} 章），没有放弃。`,
        'conflict'
      );
    }
    if (opts.expectedTargetPath !== undefined && opts.expectedTargetPath !== base.relPath) {
      throw new CandidateError(
        `目标路径与确认时不一致（确认时为 ${opts.expectedTargetPath}，当前绑定 ${base.relPath}），没有放弃。`,
        'conflict'
      );
    }
    if (opts.expectedBaseHash !== undefined && opts.expectedBaseHash !== base.fileHash) {
      throw new CandidateError(`原稿基线与确认时不一致，没有放弃。`, 'conflict');
    }
    requireCurrent(s.index, version);
    const already = s.index.state === 'discarded';
    if (!already) {
      await s.save({ state: 'discarded', last: { op: 'discard', ok: true, ...stamp(env) } });
    }
    return { index: s.index, already, revoked: revokeSharesOf(shareOwner(env.project, ref.id)) };
  });
}

// ---------------------------------------------------------------- 作者审阅服务端校验（B2.1）

const HASH_HEX_RE = /^[0-9a-f]{16}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function isSafeTargetPath(v: unknown): v is string {
  if (typeof v !== 'string' || v === '' || CONTROL_CHARS_RE.test(v)) {
    return false;
  }
  if (/^([/\\]|[A-Za-z]:)/.test(v) || v.includes('\\')) {
    return false;
  }
  return v.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function isValidBaseHash(v: unknown): v is string {
  return v === CANDIDATE_ABSENT || (typeof v === 'string' && HASH_HEX_RE.test(v));
}

function classifyCandidateError(err: unknown): { errorCode: CandidateReviewErrorCode; error: string } {
  if (err instanceof CandidateError) {
    return { errorCode: err.code ?? 'conflict', error: err.message };
  }
  if (err instanceof WsConflictError) {
    return { errorCode: 'conflict', error: err.message };
  }
  if (err instanceof WsError) {
    if (err.code === 'exists' || err.code === 'notFound' || err.code === 'conflict' || err.code === 'notUnique') {
      return { errorCode: 'conflict', error: err.message };
    }
    if (
      err.code === 'outOfRoot' ||
      err.code === 'protected' ||
      err.code === 'inTrash' ||
      err.code === 'inHistory' ||
      err.code === 'intoSelf' ||
      err.code === 'notFile' ||
      err.code === 'tooLarge'
    ) {
      return { errorCode: 'invalid', error: err.message };
    }
    return { errorCode: 'io', error: err.message };
  }
  return { errorCode: 'io', error: describeError(err) };
}

export type CandidateApplyServiceResult =
  | { ok: true; apply: CandidateApplyResult }
  | { ok: false; errorCode: CandidateReviewErrorCode; error: string };

export type CandidateDiscardServiceResult =
  | { ok: true; discard: CandidateDiscardResult }
  | { ok: false; errorCode: CandidateReviewErrorCode; error: string };

/**
 * 作者审阅采纳的服务端校验与写回（B2.1）：
 * - 严格核验入参格式、当前版、正文指纹、原稿基线、章号与目标路径，拒绝空稿（含仅空白或 Markdown H1 标题）；
 * - 复用 `applyCandidate` 与 `CandidateEnv.landing` 新章定位规则，冲突时绝不写盘；
 * - 返回结构化回执或错误分类，供 B2.3 接入生成位、严格存版与改动账。
 */
/** 校验作者采纳请求入参（零 I/O，供控制器在占生成位前快速拒掉非法参数）。 */
export function validateApplyCandidateRequest(
  raw: unknown
): { ok: true; req: CandidateApplyRequest } | { ok: false; errorCode: CandidateReviewErrorCode; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errorCode: 'invalid', error: '采纳请求参数不合法。' };
  }
  const req = raw as Record<string, unknown>;
  if (typeof req.id !== 'string' || !CANDIDATE_ID_RE.test(req.id)) {
    return { ok: false, errorCode: 'invalid', error: '候选稿编号格式不合法，只接受 6–16 位小写字母与数字。' };
  }
  if (typeof req.version !== 'number' || !Number.isInteger(req.version) || req.version < 1) {
    return { ok: false, errorCode: 'invalid', error: '候选稿版本号必须是正整数。' };
  }
  if (!isValidBaseHash(req.baseHash)) {
    return { ok: false, errorCode: 'invalid', error: '原稿基线指纹格式不合法。' };
  }
  if (typeof req.expectedTextHash !== 'string' || !HASH_HEX_RE.test(req.expectedTextHash)) {
    return { ok: false, errorCode: 'invalid', error: '正文指纹格式不合法。' };
  }
  if (req.expectedNo !== undefined && (typeof req.expectedNo !== 'number' || !Number.isInteger(req.expectedNo) || req.expectedNo < 0)) {
    return { ok: false, errorCode: 'invalid', error: '目标章号格式不合法。' };
  }
  if (req.expectedTargetPath !== undefined && !isSafeTargetPath(req.expectedTargetPath)) {
    return { ok: false, errorCode: 'invalid', error: '目标章节路径格式不合法。' };
  }
  return {
    ok: true,
    req: {
      id: req.id,
      version: req.version,
      baseHash: req.baseHash,
      expectedTextHash: req.expectedTextHash,
      ...(req.expectedNo !== undefined ? { expectedNo: req.expectedNo } : {}),
      ...(req.expectedTargetPath !== undefined ? { expectedTargetPath: req.expectedTargetPath } : {}),
    },
  };
}

export async function applyCandidateForAuthor(
  env: CandidateEnv,
  raw: unknown
): Promise<CandidateApplyServiceResult> {
  const checked = validateApplyCandidateRequest(raw);
  if (!checked.ok) {
    return checked;
  }
  const { req } = checked;
  if (!(await env.project.isInitialized())) {
    return { ok: false, errorCode: 'notFound', error: '当前目录还不是小说工程。' };
  }

  try {
    const applied = await applyCandidate(
      env,
      { id: req.id, version: req.version },
      { baseHash: req.baseHash, expectedTextHash: req.expectedTextHash },
      {
        rejectEmptyBody: true,
        ...(req.expectedNo !== undefined ? { expectedNo: req.expectedNo } : {}),
        ...(req.expectedTargetPath !== undefined ? { expectedTargetPath: req.expectedTargetPath } : {}),
      }
    );
    return {
      ok: true,
      apply: {
        relPath: applied.receipt.relPath,
        receipt: applied.receipt,
        words: applied.version.words,
        already: applied.already,
        wasSynced: applied.wasSynced,
        unrecorded: applied.unrecorded,
        drifted: applied.drifted,
      },
    };
  } catch (err) {
    return { ok: false, ...classifyCandidateError(err) };
  }
}

/**
 * 作者审阅放弃的服务端校验与执行（B2.1）：
 * - 严格核验入参格式、当前版及可选绑定（原稿基线、章号、目标路径）；
 * - 仅影响该整份稿及其对外分享，不改动正文、其他候选稿与其他分享。
 */
export async function discardCandidateForAuthor(
  env: CandidateEnv,
  raw: unknown
): Promise<CandidateDiscardServiceResult> {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errorCode: 'invalid', error: '放弃请求参数不合法。' };
  }
  const req = raw as Record<string, unknown>;
  if (typeof req.id !== 'string' || !CANDIDATE_ID_RE.test(req.id)) {
    return { ok: false, errorCode: 'invalid', error: '候选稿编号格式不合法，只接受 6–16 位小写字母与数字。' };
  }
  if (typeof req.version !== 'number' || !Number.isInteger(req.version) || req.version < 1) {
    return { ok: false, errorCode: 'invalid', error: '候选稿版本号必须是正整数。' };
  }
  if (req.expectedBaseHash !== undefined && !isValidBaseHash(req.expectedBaseHash)) {
    return { ok: false, errorCode: 'invalid', error: '原稿基线指纹格式不合法。' };
  }
  if (req.expectedNo !== undefined && (typeof req.expectedNo !== 'number' || !Number.isInteger(req.expectedNo) || req.expectedNo < 0)) {
    return { ok: false, errorCode: 'invalid', error: '目标章号格式不合法。' };
  }
  if (req.expectedTargetPath !== undefined && !isSafeTargetPath(req.expectedTargetPath)) {
    return { ok: false, errorCode: 'invalid', error: '目标章节路径格式不合法。' };
  }
  if (!(await env.project.isInitialized())) {
    return { ok: false, errorCode: 'notFound', error: '当前目录还不是小说工程。' };
  }

  try {
    const res = await discardCandidate(
      env,
      { id: req.id, version: req.version },
      {
        ...(req.expectedBaseHash !== undefined ? { expectedBaseHash: req.expectedBaseHash } : {}),
        ...(req.expectedNo !== undefined ? { expectedNo: req.expectedNo } : {}),
        ...(req.expectedTargetPath !== undefined ? { expectedTargetPath: req.expectedTargetPath } : {}),
      }
    );
    return {
      ok: true,
      discard: {
        already: res.already,
        revokedShares: res.revoked,
      },
    };
  } catch (err) {
    return { ok: false, ...classifyCandidateError(err) };
  }
}

/** 作者清理（candidateCleanup.ts）：整份搬进回收站，分出去的匿名引用一并撤销。看过之后又被动过的不搬，回 false。 */
export async function removeCandidate(
  project: NovelProject,
  seen: CandidateRecord,
  canMove?: () => Promise<boolean> | boolean
): Promise<boolean> {
  const moved = await trashCandidate(project, seen, canMove);
  if (moved) {
    revokeSharesOf(shareOwner(project, seen.id));
  }
  return moved;
}
