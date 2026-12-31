/**
 * 章节候选稿的数据结构与纯函数（设计稿 docs/design/specs/2026-12-27-chapter-candidates-design.md）。
 *
 * 一份候选稿从某一章另开出来，写手改它、审核员按固定版本读它，核准之后才按版本写回正式章节。这里管四件事，都不碰磁盘：
 *
 * - **引用**：`candidate:编号@版本` 的认法（{@link parseCandidateRef}）；
 * - **索引**：`index.json` 的形状与容错解析（{@link parseCandidateIndex}）。读写盘在 `workspace/candidates.ts`；
 * - **现状**：原章此刻的样子对这份稿意味着什么（{@link originState} / {@link candidateStatus} / {@link applyVerdict}）。
 *   都拿磁盘上的指纹现算、不落盘（第 18 条）：写回被作者撤销时，改动账退的是章节，不会来改这份索引；
 * - **差异与保真**：改前改后行号、字数与专名（{@link diffTexts}），以及改完放回原来的 BOM 与换行（{@link keepShape}）。
 */
import { isMarkdownPath } from './chapterFile';
import { classifyHeading } from './importText';
import { stripH1 } from './markdown';
import { type SyncFreshness, measureEdit } from './syncFresh';
import { diffHunks } from './textHunks';

/** 新章的「原稿文件指纹」：这一章还不存在。 */
export const CANDIDATE_ABSENT = 'absent';

/** `copy` 从已有正文开始；`rewrite` 绑定原章、给写手空稿；`new` 绑定还不存在的正文。 */
export const CANDIDATE_MODES = ['copy', 'rewrite', 'new'] as const;
export type CandidateMode = (typeof CANDIDATE_MODES)[number];

export const CANDIDATE_MODE_LABEL: Record<CandidateMode, string> = {
  copy: '从原稿改',
  rewrite: '盲写',
  new: '新章',
};

export const CANDIDATE_STATUSES = ['open', 'applied', 'discarded'] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

export type CandidateOp = 'create' | 'write' | 'edit' | 'apply' | 'discard';

/** 候选稿校验与操作失败的错误类别。 */
export type CandidateErrorCode =
  | 'invalid'
  | 'notFound'
  | 'staleVersion'
  | 'conflict'
  | 'damaged'
  | 'busy'
  | 'io';

/** 候选稿这一路上给调用方看的错误：message 直接回给 agent。 */
export class CandidateError extends Error {
  readonly code?: CandidateErrorCode;
  constructor(message: string, code?: CandidateErrorCode) {
    super(message);
    this.code = code;
  }
}

/** 创建时绑定的原稿。之后不变：写回只认它。 */
export interface CandidateBase {
  no: number;
  title: string;
  /** 正文的工程相对路径；新章是创建时算出的落点。 */
  relPath: string;
  /** 原稿的文件指纹（工作区乐观锁的口径）；新章是 {@link CANDIDATE_ABSENT}。 */
  fileHash: string;
  /** 原稿的正文指纹（去首尾空白，履历与同步的口径）；新章没有。 */
  textHash?: string;
  /** 创建时原稿的同步状态；新章没有。 */
  sync?: SyncFreshness;
  /** 新章落点要的两个参数：写回前照它们重新算一遍落点。 */
  newTitle?: string;
  newVolume?: string;
}

/** 一个版本。文件是 `v<n>.txt`，写下就不再动。 */
export interface CandidateVersion {
  n: number;
  op: 'create' | 'write' | 'edit';
  at: string;
  by?: string;
  textHash: string;
  fileHash: string;
  /** 版本文件字节的 sha256：文件指纹会把 CRLF 归一，认不出换行被改过，读回来逐字核对靠它。 */
  sha: string;
  words: number;
}

/** 写回的回执。 */
export interface CandidateApplied {
  version: number;
  at: string;
  by?: string;
  relPath: string;
  fileHash: string;
  textHash: string;
}

/** 最近一次操作的结果。 */
export interface CandidateLast {
  op: CandidateOp;
  ok: boolean;
  at: string;
  by?: string;
  note?: string;
}

export interface CandidateIndex {
  v: 1;
  id: string;
  mode: CandidateMode;
  createdAt: string;
  by?: string;
  /** 从哪份稿的哪一版另开的（`candidate:编号@版本`）。 */
  from?: string;
  base: CandidateBase;
  state: 'open' | 'discarded';
  /** 按版本号从小到大，至少一版。 */
  versions: CandidateVersion[];
  applied?: CandidateApplied;
  last?: CandidateLast;
}

// ---------------------------------------------------------------- 引用

export interface CandidateRef {
  id: string;
  /** 没写版本时没有：只读的动作按当前版本算，改与写回一律要写。 */
  version?: number;
}

/** 编号的写法。 */
export const CANDIDATE_ID_RE = /^[a-z0-9]{6,16}$/;
const PREFIX_RE = /^\s*candidate\s*[:：]/i;
const REF_HINT = '候选稿写成 candidate:编号@版本，如 candidate:abc123@2（编号与版本见 candidate 工具的回执或 list）。';

/** target 指的是候选稿（写法对不对另说）。 */
export function isCandidateTarget(raw: unknown): boolean {
  return typeof raw === 'string' && PREFIX_RE.test(raw);
}

export function parseCandidateRef(raw: unknown): CandidateRef | { error: string } {
  if (typeof raw !== 'string' || !isCandidateTarget(raw)) {
    return { error: REF_HINT };
  }
  // 全角的 ＠ 与数字归一；编号只有小写字母与数字，大小写写混了也认。
  const body = raw.replace(PREFIX_RE, '').normalize('NFKC').trim().toLowerCase();
  if (body.includes('#')) {
    return { error: '候选稿不分小节：去掉 #…；从某一行读起用 read 的 offset。' };
  }
  const m = /^([a-z0-9]+)\s*(?:@\s*(\d{1,6}))?$/.exec(body);
  if (!m || !CANDIDATE_ID_RE.test(m[1]) || (m[2] !== undefined && Number(m[2]) < 1)) {
    return { error: `认不出「${raw.trim()}」。${REF_HINT}` };
  }
  return { id: m[1], ...(m[2] !== undefined ? { version: Number(m[2]) } : {}) };
}

export function formatCandidateRef(id: string, version?: number): string {
  return version === undefined ? `candidate:${id}` : `candidate:${id}@${version}`;
}

// ---------------------------------------------------------------- 索引

export type ParsedCandidateIndex =
  | { ok: true; index: CandidateIndex }
  /** 读得出的部分在 `partial` 里，只供查看；坏了的索引一律不许写回。 */
  | { ok: false; reason: string; partial: Partial<CandidateIndex> };

/**
 * 解析 `index.json`，绝不抛（第 1 条）。有一项不对就算坏了：照着缺了一截的索引接着写，会把读不懂的那几项抹掉，
 * 写回时也说不清绑定的是哪一版原稿。`last` 只是给人看的，坏了就当没有。
 */
export function parseCandidateIndex(text: string, id: string): ParsedCandidateIndex {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: '不是合法的 JSON', partial: {} };
  }
  if (!isRecord(raw)) {
    return { ok: false, reason: '不是一份索引', partial: {} };
  }
  const bad: string[] = [];
  const partial: Partial<CandidateIndex> = {};
  if (raw.v !== 1) {
    bad.push('格式版本认不出');
  }
  if (raw.id !== id) {
    bad.push('编号与目录名对不上');
  }
  const mode = CANDIDATE_MODES.find((m) => m === raw.mode);
  if (mode) {
    partial.mode = mode;
  } else {
    bad.push('创建方式认不出');
  }
  const base = parseBase(raw.base);
  if (base && (mode === undefined || (mode === 'new') === (base.fileHash === CANDIDATE_ABSENT))) {
    partial.base = base;
  } else {
    bad.push('绑定的原稿读不出');
  }
  if (raw.state === 'open' || raw.state === 'discarded') {
    partial.state = raw.state;
  } else {
    bad.push('状态认不出');
  }
  const listed = Array.isArray(raw.versions) ? raw.versions : [];
  const versions = listed.map(parseVersion).filter((v): v is CandidateVersion => !!v);
  partial.versions = versions;
  if (versions.length === 0 || versions.length < listed.length || versions.some((v, i) => i > 0 && v.n <= versions[i - 1].n)) {
    bad.push('版本记录不完整');
  }
  if (raw.applied !== undefined) {
    const applied = parseApplied(raw.applied);
    if (applied) {
      partial.applied = applied;
    } else {
      bad.push('写回记录读不出');
    }
  }
  if (bad.length > 0) {
    return { ok: false, reason: bad.join('、'), partial };
  }
  const last = parseLast(raw.last);
  return {
    ok: true,
    index: {
      v: 1,
      id,
      mode: partial.mode!,
      createdAt: str(raw.createdAt) ?? versions[0].at,
      ...optional('by', str(raw.by)),
      ...optional('from', str(raw.from)),
      base: partial.base!,
      state: partial.state!,
      versions,
      ...optional('applied', partial.applied),
      ...optional('last', last),
    },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const HASH_RE = /^[0-9a-f]{16}$/;
const hashStr = (v: unknown): string | undefined => (typeof v === 'string' && HASH_RE.test(v) ? v : undefined);
const posInt = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) >= 1 ? (v as number) : undefined);

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/** 路径只认工程内的相对路径：手改坏的索引不能把写回引到工程外面去（网关还会再拦一道）。 */
function safeRel(v: unknown): string | undefined {
  const rel = str(v);
  return rel && !/^([/\\]|[A-Za-z]:)/.test(rel) && rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..') ? rel : undefined;
}

const SYNC_STATES: readonly SyncFreshness[] = ['none', 'fresh', 'minor', 'stale'];

function parseBase(v: unknown): CandidateBase | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const relPath = safeRel(v.relPath);
  const absent = v.fileHash === CANDIDATE_ABSENT;
  const fileHash = absent ? CANDIDATE_ABSENT : hashStr(v.fileHash);
  const textHash = hashStr(v.textHash);
  // 第 0 章（序章）是正文认得的章号。
  if (!relPath || !fileHash || !Number.isInteger(v.no) || (v.no as number) < 0 || (!absent && !textHash)) {
    return undefined;
  }
  return {
    no: v.no as number,
    title: typeof v.title === 'string' ? v.title : '',
    relPath,
    fileHash,
    ...optional('textHash', textHash),
    ...optional('sync', SYNC_STATES.find((s) => s === v.sync)),
    ...optional('newTitle', str(v.newTitle)),
    ...optional('newVolume', str(v.newVolume)),
  };
}

function parseVersion(v: unknown): CandidateVersion | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const n = posInt(v.n);
  const textHash = hashStr(v.textHash);
  const fileHash = hashStr(v.fileHash);
  const sha = typeof v.sha === 'string' && /^[0-9a-f]{64}$/.test(v.sha) ? v.sha : undefined;
  if (!n || !textHash || !fileHash || !sha) {
    return undefined;
  }
  return {
    n,
    op: v.op === 'write' || v.op === 'edit' ? v.op : 'create',
    at: str(v.at) ?? '',
    ...optional('by', str(v.by)),
    textHash,
    fileHash,
    sha,
    words: typeof v.words === 'number' && v.words >= 0 ? v.words : 0,
  };
}

function parseApplied(v: unknown): CandidateApplied | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const version = posInt(v.version);
  const relPath = safeRel(v.relPath);
  const fileHash = hashStr(v.fileHash);
  const textHash = hashStr(v.textHash);
  return version && relPath && fileHash && textHash
    ? { version, at: str(v.at) ?? '', ...optional('by', str(v.by)), relPath, fileHash, textHash }
    : undefined;
}

const OPS: readonly CandidateOp[] = ['create', 'write', 'edit', 'apply', 'discard'];

function parseLast(v: unknown): CandidateLast | undefined {
  const op = isRecord(v) ? OPS.find((o) => o === v.op) : undefined;
  return op && isRecord(v)
    ? { op, ok: v.ok === true, at: str(v.at) ?? '', ...optional('by', str(v.by)), ...optional('note', str(v.note)) }
    : undefined;
}

export function currentVersion(index: CandidateIndex): CandidateVersion {
  return index.versions[index.versions.length - 1];
}

export function versionOf(index: CandidateIndex, n: number): CandidateVersion | undefined {
  return index.versions.find((v) => v.n === n);
}

// ---------------------------------------------------------------- 现状（拿磁盘上的指纹现算）

/**
 * 原章此刻的样子：`same` 与创建时一样（新章：还没人建）；`applied` 正是写回去的当前版本；`earlier` 是写回去的那一版，
 * 但之后又出了新版；`changed` 之后改过；`missing` 原路径上没有了（改名、移动、删除）；`created` 新章已经被别处建出来。
 */
export type OriginState = 'same' | 'applied' | 'earlier' | 'changed' | 'missing' | 'created';

/** `now` 是原章此刻的文件指纹，没有这份文件是 undefined。 */
export function originState(index: Pick<CandidateIndex, 'base' | 'applied' | 'versions'>, now: string | undefined): OriginState {
  const { base, applied } = index;
  const landed = now !== undefined && now === applied?.fileHash;
  if (landed && applied?.version === index.versions[index.versions.length - 1].n) {
    return 'applied';
  }
  // 还是原稿就排在「写回过旧版」前面：没改过的第 1 版提交过之后，两样同时成立，而新版照样写得回去。
  if (now === (base.fileHash === CANDIDATE_ABSENT ? undefined : base.fileHash)) {
    return 'same';
  }
  if (landed) {
    return 'earlier';
  }
  return now === undefined ? 'missing' : base.fileHash === CANDIDATE_ABSENT ? 'created' : 'changed';
}

/** 写回过、又被作者撤销的，算回「进行中」：状态跟着正文走，不跟着回执走。 */
export function candidateStatus(index: Pick<CandidateIndex, 'state'>, origin: OriginState): CandidateStatus {
  return index.state === 'discarded' ? 'discarded' : origin === 'applied' ? 'applied' : 'open';
}

/**
 * 这一版能不能写回。只看正文此刻是什么：已经是这一版就不再写；还是基线（含写回之后被撤销）就写；其余一律冲突，说清是哪一种。
 */
export function applyVerdict(
  index: Pick<CandidateIndex, 'base' | 'applied' | 'versions'>,
  version: Pick<CandidateVersion, 'fileHash'>,
  now: string | undefined
): 'already' | 'write' | { conflict: string } {
  const { base } = index;
  if (now !== undefined && now === version.fileHash) {
    return 'already';
  }
  switch (originState(index, now)) {
    case 'same':
      return 'write';
    case 'applied':
    case 'earlier':
      return {
        conflict: `第 ${base.no} 章的正文现在是写回的第 ${index.applied?.version} 版，不是创建时的原稿；要么先请作者撤销那次写回，要么从现在的正文另开一份`,
      };
    case 'created':
      return { conflict: `第 ${base.no} 章已经被创建了，不覆盖` };
    case 'missing':
      return { conflict: `原章 ${base.relPath} 不在了（改名、移动或删除过）` };
    default:
      return { conflict: `第 ${base.no} 章在建这份候选稿之后改过，不覆盖` };
  }
}

/**
 * 分享给盲审的正文：去掉 BOM，开头的章标题换成**空行**——行号不能变，审核意见要对得回原稿。标题带着章号、章名，
 * 留着就不匿名了。认三种：`第 12 章 …`、`序章` 这类标题行（带不带 `#` 都算，与拆书认标题同一把尺子）；整行就是章名；
 * `.md` 开头的 `# …`。只看正文开始之前的那几行，正文里提到第几章不动。
 */
export function anonymousText(base: Pick<CandidateBase, 'relPath' | 'title'>, raw: string): string {
  const lines = toLf(raw).split('\n');
  const markdown = isMarkdownPath(base.relPath);
  const isHeading = (line: string): boolean => {
    const bare = line.replace(/^\s*#{1,6}\s*/, '').trim();
    return !!classifyHeading(line) || (base.title !== '' && bare === base.title) || (markdown && /^\s*#\s+\S/.test(line));
  };
  for (let i = 0; i < lines.length && (!lines[i].trim() || isHeading(lines[i])); i++) {
    lines[i] = lines[i].trim() ? '' : lines[i];
  }
  return lines.join('\n');
}

/** 体检与数字数用的正文，与 `NovelProject.readChapterText` 同一个口径：`.md` 章开头的 `# 标题` 不算。 */
export function candidateBody(relPath: string, text: string): string {
  const body = text.trim();
  return isMarkdownPath(relPath) ? stripH1(body) : body;
}

// ---------------------------------------------------------------- 差异

/** 一处改动。行号从 1 起、含两端，与 `read` 报的同一套。 */
export interface CandidateHunk {
  before: [number, number];
  after: [number, number];
  /** 改动前后各带几个字的原文，好认出在哪一句。 */
  left: string;
  removed: string;
  inserted: string;
  right: string;
}

export interface CandidateDiff {
  /** 改动字数（每一处取删掉的与新写的较长一边，不计空白；与判微改同一个量法）。 */
  changed: number;
  /** 改动字数占改前字数的比例；改前是空的没有比例。 */
  ratio?: number;
  names: string[];
  hunks: CandidateHunk[];
  /** 行内文字之外的变化：BOM、换行符、首尾空白。 */
  shape: string[];
}

const HUNK_CONTEXT = 8;

export function diffTexts(before: string, after: string, names: readonly string[]): CandidateDiff {
  const a = toLf(before);
  const b = toLf(after);
  const m = measureEdit(a, b, names);
  const linesA = lineCounter(a);
  const linesB = lineCounter(b);
  let shift = 0;
  const hunks = m.hunks.map((h): CandidateHunk => {
    const at = h.at + shift;
    shift += h.inserted.length - h.removed.length;
    const end = h.at + h.removed.length;
    return {
      before: [linesA(h.at), linesA(Math.max(h.at, end - 1))],
      after: [linesB(at), linesB(Math.max(at, at + h.inserted.length - 1))],
      left: a.slice(Math.max(0, h.at - HUNK_CONTEXT), h.at),
      removed: h.removed,
      inserted: h.inserted,
      right: a.slice(end, end + HUNK_CONTEXT),
    };
  });
  return { changed: m.changed, ...(m.total > 0 ? { ratio: m.changed / m.total } : {}), names: m.names, hunks, shape: shapeChanges(before, after) };
}

/** 下标 → 行号（1 起）。 */
function lineCounter(text: string): (at: number) => number {
  const ends: number[] = [];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    ends.push(i);
  }
  return (at) => countBelow(ends, at) + 1;
}

/** 升序数组里小于 `x` 的有几个。 */
function countBelow(sorted: readonly number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function shapeChanges(before: string, after: string): string[] {
  const out: string[] = [];
  if (hasBom(before) !== hasBom(after)) {
    out.push(hasBom(after) ? '多了 BOM' : '少了 BOM');
  }
  const [ea, eb] = [eolOf(before), eolOf(after)];
  if (ea !== eb && ea !== undefined && eb !== undefined) {
    out.push(`换行符从 ${ea} 变成 ${eb}`);
  }
  // 一边是空稿时没有「首尾空白变了」可言。
  const [a, b] = [toLf(before), toLf(after)];
  if (a.trim() && b.trim()) {
    if (/^\s*/.exec(a)![0] !== /^\s*/.exec(b)![0]) {
      out.push('开头的空白变了');
    }
    if (/\s*$/.exec(a)![0] !== /\s*$/.exec(b)![0]) {
      out.push('末尾的空白变了');
    }
  }
  return out;
}

// ---------------------------------------------------------------- 保真：BOM 与换行

const hasBom = (text: string): boolean => text.startsWith('\uFEFF');

function eolOf(text: string): 'LF' | 'CRLF' | '混用' | undefined {
  const crlf = text.split('\r\n').length - 1;
  const lf = text.split('\n').length - 1 - crlf;
  return crlf > 0 && lf > 0 ? '混用' : crlf > 0 ? 'CRLF' : lf > 0 ? 'LF' : undefined;
}

/** 去掉 BOM、换行统一成 `\n`：agent 读到的、交回来的都是这个样子。 */
export function toLf(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

/** 新写的换行用哪一种：照这份文字里用得多的。 */
function mainEol(raw: string): string {
  const crlf = raw.split('\r\n').length - 1;
  return crlf * 2 > raw.split('\n').length - 1 ? '\r\n' : '\n';
}

/**
 * 在 LF 文字上改完的 `next` 放回 `raw` 的样子：没动的地方一个字节都不变——BOM、每一处换行（混用的也照旧）、首尾空白；
 * 只有真改了的那几处按 `raw` 里用得多的换行写。整份统一换行再换回去做不到这一点：混用换行的稿子会被整份抹平。
 */
export function keepShape(raw: string, next: string): string {
  const bom = hasBom(raw) ? '\uFEFF' : '';
  const body = raw.slice(bom.length);
  if (!body.includes('\r\n')) {
    return bom + next;
  }
  const lf = toLf(raw);
  // LF 文字里哪几个 `\n` 原来是 `\r\n`：前面每有一个，原文里的位置就往后错一位。
  const pairs: number[] = [];
  for (let i = body.indexOf('\r\n'); i >= 0; i = body.indexOf('\r\n', i + 2)) {
    pairs.push(i - pairs.length);
  }
  const rawAt = (at: number): number => at + countBelow(pairs, at);
  const eol = mainEol(body);
  let out = '';
  let from = 0;
  for (const h of diffHunks(lf, next)) {
    out += body.slice(from, rawAt(h.at)) + h.inserted.replace(/\n/g, eol);
    from = rawAt(h.at + h.removed.length);
  }
  return bom + out + body.slice(from);
}

/** 整份新写的 LF 文字照 `like` 的 BOM 与换行收尾：盲写的稿子写回去，不该把作者的 CRLF 整份换成 LF。 */
export function dressLike(text: string, like: string): string {
  return (hasBom(like) ? '\uFEFF' : '') + text.replace(/\n/g, mainEol(like));
}
