/**
 * 章节候选稿的版本存储（格式与纯函数在 model/candidate.ts，业务在 features/candidate.ts）。
 *
 * ```
 * .novelwarden/candidates/
 * ├── .gitignore          第一次建这个目录时放进来，内容 `*`（同历史版本、存档点）
 * └── abc123/             一份稿一个目录，编号就是目录名
 *     ├── index.json      绑定的原稿、版本清单、状态、写回的回执、最近一次操作
 *     ├── base.txt        创建时原稿的全文（新章没有）
 *     └── v1.txt v2.txt   每一版的全文，写下就不再动
 * ```
 *
 * - **版本只追加**：先把 `v<n>.txt` 写成（临时文件再改名），最后原子换掉索引，换完才算数。中途断电留下的那份版本文件没人引用，
 *   下一版的号从磁盘上最大的号往后数，绝不去盖它。
 * - **读回来逐字核对**：索引里记着每个文件的 sha256，被手改过的版本报出来，不当成原来那一版交给审核员。
 * - **索引坏了**：读得出多少算多少（{@link CandidateRecord} 的 `damaged`），版本文件照样读得到，但一律不再写（{@link updateCandidate}）。
 * - **一份稿一个队列**：同一份稿的改动在进程里排队，每次都重新读索引，所以并发改同一版只成一次；不同稿互不等待。
 * - **内部文件**：`guard.ts` 的 `isInternalPath` 挡住列目录、搜索、普通读写与改名；这里的写盘与 `history.ts`、`checkpoints.ts`
 *   一样是这一层自己的，不经 `Workspace.write`，也不进改动账（第 25 条的例外，docs/CONSTRAINTS.md）。
 */
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  CANDIDATE_ID_RE,
  CandidateBase,
  CandidateError,
  CandidateIndex,
  CandidateLast,
  CandidateMode,
  CandidateVersion,
  candidateBody,
  formatCandidateRef,
  parseCandidateIndex,
} from '../model/candidate';
import { countWords, hash, isMissingFile, writeFileAtomic } from '../model/fs';
import { LEGACY_NOVEL_DIRS, NOVEL_DIR, trashPathFor } from '../model/project';
import type { NovelProject } from '../model/project';
import { MAX_EDITABLE_BYTES, resolveInRoot } from './guard';
import { normalizeRel } from './kind';

const INDEX_FILE = 'index.json';
const BASE_FILE = 'base.txt';
const VERSION_RE = /^v([1-9]\d{0,5})\.txt$/;
const TRASH_CANDIDATE_DIR_RE = /^([a-z0-9]{6,16})(?:-([2-9]|[1-9]\d+))?$/;
const versionFile = (n: number): string => `v${n}.txt`;

/** 编号用的字：去掉看着像的 0/o、1/l/i。 */
const ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const ID_LENGTH = 6;

export type CandidateRecord =
  | { id: string; damaged?: undefined; index: CandidateIndex }
  /** 索引坏了：`partial` 是读得出的部分，`numbers` 是磁盘上有哪几版。只读。 */
  | { id: string; damaged: string; partial: Partial<CandidateIndex>; numbers: number[] };

const dirOf = (project: NovelProject, id: string): string => path.join(project.candidatesDir, id);
const shaOf = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** 工程根（绝对路径）→ 候选稿变更订阅者；仅同一进程内生效，用于驱动索引合并刷新（B1.4）。 */
const changeListeners = new Map<string, Set<() => void>>();

/** 订阅指定工程的候选稿变更（创建、追加版本、写回、放弃、清理）。 */
export function onCandidatesChanged(projectRoot: string, fn: () => void): () => void {
  const key = path.resolve(projectRoot);
  let set = changeListeners.get(key);
  if (!set) {
    set = new Set();
    changeListeners.set(key, set);
  }
  set.add(fn);
  return () => {
    const current = changeListeners.get(key);
    if (!current) {
      return;
    }
    current.delete(fn);
    if (current.size === 0) {
      changeListeners.delete(key);
    }
  };
}

function notifyCandidatesChanged(project: NovelProject): void {
  const set = changeListeners.get(path.resolve(project.root));
  if (!set) {
    return;
  }
  for (const fn of [...set]) {
    try {
      fn();
    } catch {
      // 通知监听器失败不阻断候选稿落盘（第 1 条）。
    }
  }
}

// ---------------------------------------------------------------- 读

/** 读一份稿的索引；没有这份稿是 undefined。 */
export async function readCandidate(project: NovelProject, id: string): Promise<CandidateRecord | undefined> {
  // 编号直接拼进路径：形状不对的（含 `..`、斜杠）到不了磁盘。
  if (!CANDIDATE_ID_RE.test(id)) {
    return undefined;
  }
  const dir = dirOf(project, id);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if (isMissingFile(err)) {
      return undefined;
    }
    throw err;
  }
  let text: string | undefined;
  try {
    text = await fs.readFile(path.join(dir, INDEX_FILE), 'utf8');
  } catch {
    text = undefined;
  }
  const parsed =
    text === undefined ? { ok: false as const, reason: '索引文件不在或读不动', partial: {} } : parseCandidateIndex(text, id);
  return parsed.ok ? { id, index: parsed.index } : { id, damaged: parsed.reason, partial: parsed.partial, numbers: numbersIn(names) };
}

function numbersIn(names: readonly string[]): number[] {
  return names
    .map((name) => Number(VERSION_RE.exec(name)?.[1]))
    .filter((n) => n >= 1)
    .sort((a, b) => a - b);
}

/** 全部候选稿，新建的在前；读不出时间的排在最后。 */
export async function listCandidates(project: NovelProject): Promise<CandidateRecord[]> {
  let names: string[];
  try {
    names = await fs.readdir(project.candidatesDir);
  } catch (err) {
    if (isMissingFile(err)) {
      return [];
    }
    throw err;
  }
  const all = await Promise.all(names.filter((name) => CANDIDATE_ID_RE.test(name)).map((id) => readCandidate(project, id)));
  const timeOf = (r: CandidateRecord): string => (r.damaged === undefined ? r.index.createdAt : '');
  return all.filter((r): r is CandidateRecord => !!r).sort((a, b) => timeOf(b).localeCompare(timeOf(a)) || a.id.localeCompare(b.id));
}

/** 某一版的全文，与写下时一字不差。索引坏了也读得到，只是没法核对。 */
export async function readCandidateText(project: NovelProject, record: CandidateRecord, n: number): Promise<string> {
  const ref = formatCandidateRef(record.id, n);
  const known = record.damaged === undefined ? record.index.versions.find((v) => v.n === n) : undefined;
  if (!known && !(record.damaged !== undefined && record.numbers.includes(n))) {
    throw new CandidateError(`没有 ${ref} 这一版。`, 'notFound');
  }
  const text = await readChecked(path.join(dirOf(project, record.id), versionFile(n)), known?.sha, ref);
  // 正文没动、索引里的指纹被改坏：写回凭这两个指纹判冲突、认回执，照着错的写进去才发现就晚了。
  if (known && (known.fileHash !== hash(text) || known.textHash !== hash(text.trim()))) {
    throw new CandidateError(`${ref} 的索引坏了：记下的指纹对不上这一版的正文，不能改也不能写回。`, 'damaged');
  }
  return text;
}

/** 创建时那一刻的原稿全文；新章没有。 */
export async function readCandidateBase(project: NovelProject, index: CandidateIndex): Promise<string | undefined> {
  if (index.mode === 'new') {
    return undefined;
  }
  const what = `${formatCandidateRef(index.id)} 存下的原稿`;
  const text = await readChecked(path.join(dirOf(project, index.id), BASE_FILE), undefined, what);
  if (hash(text) !== index.base.fileHash) {
    throw new CandidateError(`${what}被改过，与创建时的指纹对不上。`, 'damaged');
  }
  return text;
}

async function readChecked(abs: string, sha: string | undefined, what: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(abs);
  } catch {
    throw new CandidateError(`${what} 的文件读不出来。`, 'damaged');
  }
  if (sha !== undefined && shaOf(bytes) !== sha) {
    throw new CandidateError(`${what} 的文件被改过，已经不是当时那一版。`, 'damaged');
  }
  return bytes.toString('utf8');
}

// ---------------------------------------------------------------- 写

export interface NewCandidate {
  mode: CandidateMode;
  base: CandidateBase;
  /** 原稿全文；新章不给。 */
  baseText?: string;
  /** 第 1 版的全文。 */
  text: string;
  from?: string;
  by?: string;
  at: string;
}

/** 建一份候选稿。索引最后写：写到一半失败，留下的是一份「索引不在」的稿，不会冒充完整的。 */
export async function createCandidate(project: NovelProject, draft: NewCandidate): Promise<CandidateIndex> {
  checkSize(draft.text);
  await ensureRoot(project);
  const id = await claimDir(project);
  const dir = dirOf(project, id);
  if (draft.baseText !== undefined) {
    await writeFileAtomic(path.join(dir, BASE_FILE), draft.baseText);
  }
  const by = draft.by ? { by: draft.by } : {};
  const index: CandidateIndex = {
    v: 1,
    id,
    mode: draft.mode,
    createdAt: draft.at,
    ...by,
    ...(draft.from ? { from: draft.from } : {}),
    base: draft.base,
    state: 'open',
    versions: [await writeVersion(dir, 1, draft.base.relPath, draft.text, { op: 'create', at: draft.at, ...by })],
    last: { op: 'create', ok: true, at: draft.at, ...by },
  };
  await writeIndex(dir, index);
  notifyCandidatesChanged(project);
  return index;
}

/** 排到队时手里的那一份：`index` 是刚从磁盘读的，`append` / `save` 之后跟着更新。 */
export interface CandidateSession {
  readonly index: CandidateIndex;
  text(n: number): Promise<string>;
  append(text: string, meta: Pick<CandidateVersion, 'op' | 'at' | 'by'>): Promise<CandidateVersion>;
  save(patch: Partial<Pick<CandidateIndex, 'state' | 'applied' | 'last'>>): Promise<void>;
}

/** 改一份候选稿：排队、重新读索引、交给 `fn`。没有这份稿、索引坏了都抛 {@link CandidateError}，一个字节不写。 */
export function updateCandidate<T>(project: NovelProject, id: string, fn: (s: CandidateSession) => Promise<T>): Promise<T> {
  return serialize(path.resolve(dirOf(project, id)), async () => {
    const record = await readCandidate(project, id);
    if (!record) {
      throw new CandidateError(noSuchCandidate(id), 'notFound');
    }
    if (record.damaged !== undefined) {
      throw new CandidateError(damagedCandidate(record), 'damaged');
    }
    const dir = dirOf(project, id);
    let index = record.index;
    const commit = async (next: CandidateIndex): Promise<void> => {
      await writeIndex(dir, next);
      index = next;
      notifyCandidatesChanged(project);
    };
    return fn({
      get index() {
        return index;
      },
      text: (n) => readCandidateText(project, { id, index }, n),
      async append(text, meta) {
        checkSize(text);
        const used = [...numbersIn(await fs.readdir(dir)), ...index.versions.map((v) => v.n)];
        const version = await writeVersion(dir, Math.max(...used) + 1, index.base.relPath, text, meta);
        const last: CandidateLast = { op: meta.op, ok: true, at: meta.at, ...(meta.by ? { by: meta.by } : {}) };
        await commit({ ...index, versions: [...index.versions, version], last });
        return version;
      },
      save: (patch) => commit({ ...index, ...patch }),
    });
  });
}

/**
 * 整份搬进回收站（第 6 条：不真删，落点与别处的删除同一套）。与改稿排同一个队：`seen` 是作者看到的那一份，轮到时已经
 * 不是它了（又交了一版、写回了、索引坏了）就不搬，回 false；本来就不在了也是 false。
 */
export function trashCandidate(
  project: NovelProject,
  seen: CandidateRecord,
  canMove?: () => Promise<boolean> | boolean
): Promise<boolean> {
  const dir = dirOf(project, seen.id);
  return serialize(path.resolve(dir), async () => {
    const now = await readCandidate(project, seen.id);
    if (!now || JSON.stringify(now) !== JSON.stringify(seen)) {
      return false;
    }
    if (canMove && !(await canMove())) {
      return false;
    }
    const dest = await trashPathFor(project, project.relPath(dir));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(dir, dest);
    notifyCandidatesChanged(project);
    return true;
  });
}

// ---------------------------------------------------------------- 回收站整份校验与恢复（B3）

export interface ParsedTrashedCandidateDir {
  trashRel: string;
  trashRoot: string;
  dirName: string;
  /** 去掉重名后缀后的合法稿号；目录名不合法时为 undefined。 */
  id?: string;
  duplicateIndex?: number;
}

export interface TrashedCandidateInspection {
  trashRel: string;
  dirName: string;
  id?: string;
  duplicateIndex?: number;
  deletedAt: number;
  size: number;
  /** 恢复目标目录相对路径（`.novelwarden/candidates/<id>`）。 */
  targetPath: string;
  /** 目标稿号目录当前是否已被占用。 */
  targetExists: boolean;
  /** 索引、原稿基线与全部引用版本指纹是否完整通过校验。 */
  valid: boolean;
  damagedReason?: string;
  index?: CandidateIndex;
  partial?: Partial<CandidateIndex>;
  /** 磁盘上扫描到的版本文件号（索引损坏时供展示）。 */
  numbers: number[];
  /** 整份候选稿的校验指纹（仅 `valid === true` 时存在）。 */
  bundleHash?: string;
  /** 当前版本正文（仅 `valid === true` 时存在，供回收站预览）。 */
  currentText?: string;
}

export interface RestoreCandidateFromTrashOptions {
  expectedBundleHash?: string;
  /** 仅测试注入：在写入暂存目录完成、原子改名落点前触发，用于验证中途失败不留半份可用稿。 */
  _beforePublish?: (stagingDir: string) => Promise<void> | void;
}

interface InspectedBundle extends TrashedCandidateInspection {
  dirAbs: string;
  verifiedFiles?: Array<{ name: string; bytes: Buffer }>;
}

function allTrashRoots(project: NovelProject): string[] {
  return [...new Set([project.relPath(project.trashDir), ...[NOVEL_DIR, ...LEGACY_NOVEL_DIRS].map((d) => `${d}/.trash`)])];
}

function allMetaDirs(project: NovelProject): Set<string> {
  return new Set([project.novelDirName, NOVEL_DIR, ...LEGACY_NOVEL_DIRS]);
}

/** 识别回收站中的候选稿目录（`<trashRoot>/<metaDir>/candidates/<dirName>`，精确三段，不含目录内单文件）。 */
export function parseTrashedCandidateDir(project: NovelProject, trashRel: string): ParsedTrashedCandidateDir | undefined {
  const norm = normalizeRel(trashRel);
  if (!norm) {
    return undefined;
  }
  for (const trashRoot of allTrashRoots(project)) {
    if (!norm.startsWith(`${trashRoot}/`)) {
      continue;
    }
    const rest = norm.slice(trashRoot.length + 1);
    const parts = rest.split('/');
    if (parts.length !== 3 || parts[1] !== 'candidates' || !allMetaDirs(project).has(parts[0])) {
      return undefined;
    }
    const dirName = parts[2];
    const m = TRASH_CANDIDATE_DIR_RE.exec(dirName);
    if (m && CANDIDATE_ID_RE.test(m[1])) {
      return {
        trashRel: norm,
        trashRoot,
        dirName,
        id: m[1],
        ...(m[2] !== undefined ? { duplicateIndex: Number(m[2]) } : {}),
      };
    }
    return { trashRel: norm, trashRoot, dirName };
  }
  return undefined;
}

async function pathExists(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch {
    return false;
  }
}

async function readRegularFileBytes(abs: string, what: string): Promise<{ ok: true; bytes: Buffer } | { ok: false; reason: string }> {
  let stat: import('node:fs').Stats;
  try {
    stat = await fs.lstat(abs);
  } catch (err) {
    return { ok: false, reason: isMissingFile(err) ? `缺少${what}` : `${what}读不出来` };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, reason: `${what}不是普通文件` };
  }
  if (stat.size > MAX_EDITABLE_BYTES) {
    return { ok: false, reason: `${what}超过 2 MB 上限` };
  }
  try {
    return { ok: true, bytes: await fs.readFile(abs) };
  } catch {
    return { ok: false, reason: `${what}读不出来` };
  }
}

async function inspectTrashedCandidateInternal(project: NovelProject, trashRel: string): Promise<InspectedBundle> {
  const parsed = parseTrashedCandidateDir(project, trashRel);
  if (!parsed) {
    throw new CandidateError(`不是回收站中的候选稿目录：${trashRel}`, 'invalid');
  }
  const dirAbs = resolveInRoot(project.root, parsed.trashRel);
  let dirStat: import('node:fs').Stats;
  try {
    dirStat = await fs.lstat(dirAbs);
  } catch (err) {
    if (isMissingFile(err)) {
      throw new CandidateError('回收站中找不到该候选稿，可能已被恢复或移出。', 'notFound');
    }
    throw err;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new CandidateError(`不是可恢复的候选稿目录：${parsed.trashRel}`, 'invalid');
  }

  const entries = await fs.readdir(dirAbs, { withFileTypes: true });
  const numbers = numbersIn(entries.filter((e) => e.isFile() && !e.isSymbolicLink()).map((e) => e.name));
  let totalSize = 0;
  for (const e of entries) {
    if (e.isSymbolicLink() || !e.isFile()) {
      continue;
    }
    try {
      const st = await fs.lstat(path.join(dirAbs, e.name));
      if (st.isFile() && !st.isSymbolicLink()) {
        totalSize += st.size;
      }
    } catch {
      // 忽略并发消失的文件（第 1 条）。
    }
  }

  const deletedAt = Math.round(Math.max(dirStat.mtimeMs, dirStat.ctimeMs));
  const targetId = parsed.id ?? parsed.dirName;
  const targetPath = `${project.relPath(project.candidatesDir)}/${targetId}`;
  const targetExists = parsed.id ? await pathExists(dirOf(project, parsed.id)) : false;
  const baseInfo = {
    dirAbs,
    trashRel: parsed.trashRel,
    dirName: parsed.dirName,
    ...(parsed.id ? { id: parsed.id } : {}),
    ...(parsed.duplicateIndex !== undefined ? { duplicateIndex: parsed.duplicateIndex } : {}),
    deletedAt,
    size: totalSize,
    targetPath,
    targetExists,
    numbers,
  };

  if (!parsed.id) {
    return { ...baseInfo, valid: false, damagedReason: '候选稿目录名不是合法稿号，无法确认恢复目标' };
  }

  const indexRead = await readRegularFileBytes(path.join(dirAbs, INDEX_FILE), `索引文件 ${INDEX_FILE}`);
  if (!indexRead.ok) {
    return { ...baseInfo, valid: false, damagedReason: indexRead.reason };
  }
  const parsedIndex = parseCandidateIndex(indexRead.bytes.toString('utf8'), parsed.id);
  if (!parsedIndex.ok) {
    return {
      ...baseInfo,
      valid: false,
      damagedReason: `索引损坏（${parsedIndex.reason}）`,
      partial: parsedIndex.partial,
    };
  }

  const { index } = parsedIndex;
  if (index.applied && !index.versions.some((v) => v.n === index.applied!.version)) {
    return {
      ...baseInfo,
      valid: false,
      damagedReason: `写回记录引用了不存在的第 ${index.applied.version} 版`,
      index,
    };
  }

  const verifiedFiles: Array<{ name: string; bytes: Buffer }> = [];
  const bundleHasher = createHash('sha256');
  bundleHasher.update(`${INDEX_FILE}\0`).update(indexRead.bytes).update('\0');

  if (index.mode !== 'new') {
    const baseRead = await readRegularFileBytes(path.join(dirAbs, BASE_FILE), `原稿文件 ${BASE_FILE}`);
    if (!baseRead.ok) {
      return { ...baseInfo, valid: false, damagedReason: baseRead.reason, index };
    }
    const baseText = baseRead.bytes.toString('utf8');
    if (hash(baseText) !== index.base.fileHash) {
      return { ...baseInfo, valid: false, damagedReason: `原稿文件 ${BASE_FILE} 与索引记录的指纹不符`, index };
    }
    if (index.base.textHash !== undefined && hash(baseText.trim()) !== index.base.textHash) {
      return { ...baseInfo, valid: false, damagedReason: `原稿文件 ${BASE_FILE} 的正文指纹与索引不符`, index };
    }
    verifiedFiles.push({ name: BASE_FILE, bytes: baseRead.bytes });
    bundleHasher.update(`${BASE_FILE}\0`).update(baseRead.bytes).update('\0');
  }

  let currentText = '';
  const latestN = index.versions[index.versions.length - 1].n;
  for (const v of index.versions) {
    const vName = versionFile(v.n);
    const vRead = await readRegularFileBytes(path.join(dirAbs, vName), `第 ${v.n} 版文件 ${vName}`);
    if (!vRead.ok) {
      return { ...baseInfo, valid: false, damagedReason: vRead.reason, index };
    }
    if (shaOf(vRead.bytes) !== v.sha) {
      return { ...baseInfo, valid: false, damagedReason: `第 ${v.n} 版文件 ${vName} 内容已被改动（sha256 不匹配）`, index };
    }
    const vText = vRead.bytes.toString('utf8');
    if (hash(vText) !== v.fileHash || hash(vText.trim()) !== v.textHash) {
      return { ...baseInfo, valid: false, damagedReason: `第 ${v.n} 版文件 ${vName} 的指纹与索引不符`, index };
    }
    verifiedFiles.push({ name: vName, bytes: vRead.bytes });
    bundleHasher.update(`${vName}\0`).update(vRead.bytes).update('\0');
    if (v.n === latestN) {
      currentText = vText;
    }
  }

  // index.json 最后写入暂存目录，保证完整落盘语义一致。
  verifiedFiles.push({ name: INDEX_FILE, bytes: indexRead.bytes });

  return {
    ...baseInfo,
    valid: true,
    index,
    bundleHash: bundleHasher.digest('hex'),
    currentText,
    verifiedFiles,
  };
}

/** 只读校验回收站中的候选稿目录（索引、原稿与全部版本指纹）。 */
export async function inspectTrashedCandidate(project: NovelProject, trashRel: string): Promise<TrashedCandidateInspection> {
  const { dirAbs: _dirAbs, verifiedFiles: _verifiedFiles, ...result } = await inspectTrashedCandidateInternal(project, trashRel);
  return result;
}

/**
 * 从回收站整份恢复候选稿（B3 专用通道，不经通用文件写入接口、不进改动账、不恢复旧匿名分享）：
 * 1. 按目标稿号排队防并发/重复点击；
 * 2. 完整复核索引、原稿基线与全部引用版本指纹及可选 `expectedBundleHash`；
 * 3. 目标稿号已占用、缺件或损坏时拒绝并保留回收站原件；
 * 4. 先把校验过的字节写入隐藏暂存目录（不匹配 `CANDIDATE_ID_RE`，不会暴露半份可用稿），再原子改名到 `candidates/<id>`；
 * 5. 落点成功后移除回收站原目录并触发候选稿变更通知。
 */
export function restoreCandidateFromTrash(
  project: NovelProject,
  trashRel: string,
  opts?: RestoreCandidateFromTrashOptions
): Promise<CandidateIndex> {
  const parsed = parseTrashedCandidateDir(project, trashRel);
  if (!parsed || !parsed.id) {
    return Promise.reject(new CandidateError(`不是可恢复的回收站候选稿目录：${trashRel}`, 'invalid'));
  }
  const candidateId = parsed.id;
  const targetDir = dirOf(project, parsed.id);
  return serialize(path.resolve(targetDir), async () => {
    const inspected = await inspectTrashedCandidateInternal(project, parsed.trashRel);
    if (!inspected.valid || !inspected.index || !inspected.verifiedFiles) {
      throw new CandidateError(`候选稿缺件或损坏，已保留回收站原件：${inspected.damagedReason ?? '校验未通过'}`, 'damaged');
    }
    if (opts?.expectedBundleHash && inspected.bundleHash !== opts.expectedBundleHash) {
      throw new CandidateError('回收站中的候选稿内容已变化，已停止恢复并保留原件；请重新预览后再试。', 'conflict');
    }
    await ensureRoot(project);
    if (await pathExists(targetDir)) {
      throw new CandidateError(`候选稿编号 ${formatCandidateRef(candidateId)} 已被现有候选稿占用，已停止恢复并保留回收站原件。`, 'conflict');
    }

    const stagingDir = path.join(project.candidatesDir, `.restore-${candidateId}-${randomBytes(4).toString('hex')}.nwtmp`);
    try {
      await fs.mkdir(stagingDir, { recursive: false });
      for (const file of inspected.verifiedFiles) {
        await fs.writeFile(path.join(stagingDir, file.name), file.bytes);
      }
      if (opts?._beforePublish) {
        await opts._beforePublish(stagingDir);
      }
      if (await pathExists(targetDir)) {
        throw new CandidateError(`候选稿编号 ${formatCandidateRef(candidateId)} 已被现有候选稿占用，已停止恢复并保留回收站原件。`, 'conflict');
      }
      await fs.rename(stagingDir, targetDir);
    } catch (err) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      if (err instanceof CandidateError) {
        throw err;
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST' || code === 'ENOTEMPTY') {
        throw new CandidateError(`候选稿编号 ${formatCandidateRef(candidateId)} 已被现有候选稿占用，已停止恢复并保留回收站原件。`, 'conflict');
      }
      throw err;
    }

    try {
      await fs.rm(inspected.dirAbs, { recursive: true, force: true });
    } catch {
      // 候选稿已原子落盘，清理回收站副本偶发失败不回滚已恢复稿件（第 1 条）。
    }
    notifyCandidatesChanged(project);
    return inspected.index;
  });
}

export function noSuchCandidate(id: string): string {
  return `这本书里没有 ${formatCandidateRef(id)} 这份候选稿（candidate action=list 看有哪些）。`;
}

export function damagedCandidate(record: { id: string; damaged: string }): string {
  return `${formatCandidateRef(record.id)} 的索引坏了（${record.damaged}）：读得出的版本还能看，不能再改、也不能写回。要接着用就照读出来的正文另建一份。`;
}

/** 每份稿（目录的绝对路径）上一次改动的那个 promise：同一份排队，不同份各走各的。 */
const queues = new Map<string, Promise<unknown>>();

function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) {
      queues.delete(key);
    }
  });
  return next;
}

function checkSize(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_EDITABLE_BYTES) {
    throw new CandidateError('内容超过 2 MB 上限，没有写入。', 'invalid');
  }
}

async function writeVersion(
  dir: string,
  n: number,
  relPath: string,
  text: string,
  meta: Pick<CandidateVersion, 'op' | 'at' | 'by'>
): Promise<CandidateVersion> {
  const bytes = Buffer.from(text, 'utf8');
  await writeFileAtomic(path.join(dir, versionFile(n)), bytes);
  return {
    n,
    op: meta.op,
    at: meta.at,
    ...(meta.by ? { by: meta.by } : {}),
    textHash: hash(text.trim()),
    fileHash: hash(text),
    sha: shaOf(bytes),
    words: countWords(candidateBody(relPath, text)),
  };
}

function writeIndex(dir: string, index: CandidateIndex): Promise<void> {
  return writeFileAtomic(path.join(dir, INDEX_FILE), `${JSON.stringify(index, null, 1)}\n`);
}

/** 占一个没人用的编号：目录建得出来就是它的。 */
async function claimDir(project: NovelProject): Promise<string> {
  for (let tries = 0; tries < 20; tries++) {
    const id = Array.from(randomBytes(ID_LENGTH), (b) => ID_CHARS[b % ID_CHARS.length]).join('');
    try {
      await fs.mkdir(dirOf(project, id));
      return id;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }
    }
  }
  throw new CandidateError('没能给候选稿起一个不重复的编号，再试一次。');
}

/** 候选稿目录第一次出现时放一个 `.gitignore`（`*`）：没开自动同步、自己用 git 的作者也不会把候选稿提交进去。 */
async function ensureRoot(project: NovelProject): Promise<void> {
  try {
    await fs.mkdir(project.candidatesDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      return;
    }
    // 不替作者建元数据目录：那等于把一个普通目录变成小说工程。
    throw code === 'ENOENT' ? new CandidateError('这个目录还不是小说工程，建不了候选稿。', 'notFound') : err;
  }
  await writeFileAtomic(path.join(project.candidatesDir, '.gitignore'), '*\n');
}
