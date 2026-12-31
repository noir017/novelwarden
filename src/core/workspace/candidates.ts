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
import { trashPathFor } from '../model/project';
import type { NovelProject } from '../model/project';
import { MAX_EDITABLE_BYTES } from './guard';

const INDEX_FILE = 'index.json';
const BASE_FILE = 'base.txt';
const VERSION_RE = /^v([1-9]\d{0,5})\.txt$/;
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
