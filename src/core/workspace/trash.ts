/**
 * 回收站只读查询、文本预览与恢复范围分析（零写盘）。
 *
 * 回收站落点由 `trashPathFor` 统一决定：保留原相对路径 `.novelwarden/.trash/<原路径>`，同名冲突加 `-2` / `-3`。
 * 本模块负责：
 * - 维护 `.trash/.trash-meta.json` 原路径元数据（新入站条目稳定记录 `originalPath` 与 `duplicateIndex`，恢复后移除；容错优先，第 1 条）；
 * - 递归扫描回收站中的普通文件（跳过符号链接与元数据/临时文件，不越界），按删除时间降序返回；
 * - 解析恢复目标原路径：新条目优先读元数据，旧条目含 `-N` 后缀且缺少元数据时标记歧义并列出候选去向，绝不一律去掉数字后缀；
 * - 预览可读文本并计算副本字节 sha256 指纹（绑定预览与执行，自动识别 UTF-8/GBK，检测二进制与超大文件，超长截断标明 `truncated`，第 2 条）；
 * - 恢复前分析：列出目标路径、实际可恢复内容、无法恢复或不会连带恢复的关联内容（尤其是细纲与叙事线计划，绝不虚报），
 *   并检查旧条目歧义、目标已存在、编辑器未保存修改或禁写区阻断。
 *
 * 真正的恢复写盘只在网关 `Workspace.restoreFromTrash` 中执行（第 7 条）。
 */
import * as crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  CANDIDATE_ABSENT,
  type CandidateIndex,
  type CandidateStatus,
  type OriginState,
  candidateStatus,
  currentVersion,
  formatCandidateRef,
  originState,
} from '../model/candidate';
import { hash, writeFileAtomic } from '../model/fs';
import { LEGACY_NOVEL_DIRS, NOVEL_DIR, NovelProject } from '../model/project';
import { decodeFileText } from '../model/textEncoding';
import { parseMarkdown, splitSections } from '../model/markdown';
import { PLOT_THREADS_KEY, parsePlotThreadLines } from '../model/plotThreads';
import { threadKey } from '../model/threadFile';
import type { Chapter } from '../model/types';
import type { TrashCandidatePreview, TrashCandidateSummary, TrashEntryView, TrashOriginalPathAmbiguity, TrashPreviewView } from '../protocol/trash';
import { describeError, scoped } from '../runtime/logger';
import {
  MAX_EDITABLE_BYTES,
  isInHistory,
  isInTrash,
  isInternalPath,
  resolveInRoot,
  toRelPosix,
} from './guard';
import { inspectTrashedCandidate, parseTrashedCandidateDir, type TrashedCandidateInspection } from './candidates';
import { kindOfPath, normalizeRel } from './kind';

const log = scoped('回收站');

/** 回收站原路径元数据清单文件名（存于各 `.trash/` 根下，不向用户展示、不可作为恢复项）。 */
export const TRASH_META_FILE = '.trash-meta.json';
/** 单次文本预览最多返回的字符数（超出时截断并在 `truncated` 标明，第 2 条）。 */
export const TRASH_PREVIEW_MAX_CHARS = 64 * 1024;
const MAX_SCAN_DEPTH = 16;
const BINARY_PROBE_BYTES = 8192;
const DUPLICATE_SUFFIX = /^(.+)-([2-9]|[1-9]\d+)(\.[^./]+)?$/;
const META_ROOT_DIRS = new Set<string>([NOVEL_DIR, ...LEGACY_NOVEL_DIRS]);

interface TrashMetaEntry {
  originalPath: string;
  duplicateIndex?: number;
  deletedAt?: number;
}

interface TrashMetaFile {
  version: 1;
  entries: Record<string, TrashMetaEntry>;
}

type TrashMetaMap = Map<string, TrashMetaEntry>;

export interface ResolvedTrashPath {
  originalPath: string;
  duplicateIndex?: number;
  ambiguity?: TrashOriginalPathAmbiguity;
}

export interface ResolveOriginalPathOptions {
  siblingSet?: ReadonlySet<string>;
  metaByRoot?: ReadonlyMap<string, TrashMetaMap>;
}

const metaQueues = new Map<string, Promise<unknown>>();

function serializeMeta<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (metaQueues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => undefined);
  metaQueues.set(key, tail);
  void tail.then(() => {
    if (metaQueues.get(key) === tail) {
      metaQueues.delete(key);
    }
  });
  return next;
}

function isAtomicTempName(name: string): boolean {
  return name.startsWith('.') && name.endsWith('.nwtmp');
}

/** 判断回收站内路径是否属于回收站自身元数据或原子写临时文件。 */
export function isTrashInternalFile(rel: string): boolean {
  const norm = normalizeRel(rel);
  if (!norm) {
    return false;
  }
  const base = path.posix.basename(norm);
  return base === TRASH_META_FILE || isAtomicTempName(base);
}

/** 计算文件原字节的 sha256 十六进制指纹（支持任意大小与二进制文件）。 */
export async function hashTrashFile(abs: string): Promise<string> {
  const stat = await fs.lstat(abs);
  if (stat.size <= MAX_EDITABLE_BYTES) {
    const buf = await fs.readFile(abs);
    return crypto.createHash('sha256').update(buf).digest('hex');
  }
  return new Promise<string>((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = createReadStream(abs);
    stream.on('data', (chunk) => h.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

async function readTrashMetaMap(metaAbs: string): Promise<TrashMetaMap> {
  const map: TrashMetaMap = new Map();
  let raw: string;
  try {
    raw = await fs.readFile(metaAbs, 'utf8');
  } catch {
    return map;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<TrashMetaFile> | null;
    const entries = parsed && typeof parsed === 'object' ? parsed.entries : undefined;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      return map;
    }
    for (const [k, v] of Object.entries(entries)) {
      const normKey = normalizeRel(k);
      if (!normKey || isTrashInternalFile(normKey) || !v || typeof v !== 'object') {
        continue;
      }
      const rec = v as Partial<TrashMetaEntry>;
      const normOrig = typeof rec.originalPath === 'string' ? normalizeRel(rec.originalPath) : undefined;
      if (!normOrig) {
        continue;
      }
      const dup =
        typeof rec.duplicateIndex === 'number' && Number.isInteger(rec.duplicateIndex) && rec.duplicateIndex >= 2
          ? rec.duplicateIndex
          : undefined;
      const deletedAt =
        typeof rec.deletedAt === 'number' && Number.isFinite(rec.deletedAt) ? rec.deletedAt : undefined;
      map.set(normKey, {
        originalPath: normOrig,
        ...(dup !== undefined ? { duplicateIndex: dup } : {}),
        ...(deletedAt !== undefined ? { deletedAt } : {}),
      });
    }
  } catch {
    // 第 1 条：元数据损坏时容错退化为空映射，不崩。
  }
  return map;
}

async function writeTrashMetaMap(metaAbs: string, map: TrashMetaMap): Promise<void> {
  const entries: Record<string, TrashMetaEntry> = {};
  for (const [k, v] of [...map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    entries[k] = v;
  }
  const payload: TrashMetaFile = { version: 1, entries };
  await fs.mkdir(path.dirname(metaAbs), { recursive: true });
  await writeFileAtomic(metaAbs, `${JSON.stringify(payload, null, 2)}\n`);
}

function extractDuplicateIndex(originalRel: string, relInTrash: string): number | undefined {
  if (relInTrash === originalRel) {
    return undefined;
  }
  const origParts = originalRel.split('/');
  const trashParts = relInTrash.split('/');
  if (origParts.length !== trashParts.length) {
    return undefined;
  }
  for (let i = 0; i < origParts.length; i++) {
    if (origParts[i] === trashParts[i]) {
      continue;
    }
    const match = DUPLICATE_SUFFIX.exec(trashParts[i]);
    if (match && `${match[1]}${match[3] ?? ''}` === origParts[i]) {
      return Number(match[2]);
    }
    return undefined;
  }
  return undefined;
}

async function collectRelativeFiles(dirAbs: string, prefix: string, depth: number, out: string[]): Promise<void> {
  if (depth > MAX_SCAN_DEPTH) {
    return;
  }
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name === TRASH_META_FILE || isAtomicTempName(entry.name)) {
      continue;
    }
    const abs = path.join(dirAbs, entry.name);
    const sub = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await collectRelativeFiles(abs, sub, depth + 1, out);
    } else if (entry.isFile()) {
      out.push(sub);
    }
  }
}

/**
 * 记录新移入/复制进回收站的文件（或目录下全部普通文件）的稳定原路径。
 * 写盘失败仅记录警告，绝不阻断删除或定稿流程（第 1 条）。
 */
export async function recordTrashedPath(
  project: NovelProject,
  originalRel: string,
  destAbs: string,
  deletedAt = Date.now()
): Promise<void> {
  const orig = normalizeRel(originalRel);
  if (!orig) {
    return;
  }
  try {
    const destRel = toRelPosix(project.root, destAbs);
    const stripped = stripTrashPrefix(project, destRel);
    if (!stripped || isTrashInternalFile(stripped.relInTrash)) {
      return;
    }
    const { trashRoot, relInTrash } = stripped;
    const duplicateIndex = extractDuplicateIndex(orig, relInTrash);
    const stat = await fs.lstat(destAbs);
    const pairs: Array<[string, TrashMetaEntry]> = [];
    if (stat.isFile() && !stat.isSymbolicLink()) {
      pairs.push([
        relInTrash,
        {
          originalPath: orig,
          ...(duplicateIndex !== undefined ? { duplicateIndex } : {}),
          deletedAt,
        },
      ]);
    } else if (stat.isDirectory() && !stat.isSymbolicLink()) {
      const subFiles: string[] = [];
      await collectRelativeFiles(destAbs, '', 0, subFiles);
      for (const sub of subFiles) {
        pairs.push([
          `${relInTrash}/${sub}`,
          {
            originalPath: `${orig}/${sub}`,
            ...(duplicateIndex !== undefined ? { duplicateIndex } : {}),
            deletedAt,
          },
        ]);
      }
    }
    if (pairs.length === 0) {
      return;
    }
    const metaAbs = path.join(project.pathOf(trashRoot), TRASH_META_FILE);
    await serializeMeta(path.resolve(metaAbs), async () => {
      const map = await readTrashMetaMap(metaAbs);
      for (const [k, v] of pairs) {
        map.set(k, v);
      }
      await writeTrashMetaMap(metaAbs, map);
    });
  } catch (err) {
    log.warn(`记录回收站原路径元数据失败：${orig}`, describeError(err));
  }
}

/** 恢复并移出回收站文件后清理对应的元数据条目（失败仅记警告，不影响恢复结果）。 */
export async function removeTrashMetaEntry(project: NovelProject, trashRel: string): Promise<void> {
  const stripped = stripTrashPrefix(project, trashRel);
  if (!stripped || isTrashInternalFile(stripped.relInTrash)) {
    return;
  }
  const { trashRoot, relInTrash } = stripped;
  const metaAbs = path.join(project.pathOf(trashRoot), TRASH_META_FILE);
  try {
    await serializeMeta(path.resolve(metaAbs), async () => {
      const map = await readTrashMetaMap(metaAbs);
      if (!map.delete(relInTrash)) {
        return;
      }
      await writeTrashMetaMap(metaAbs, map);
    });
  } catch (err) {
    log.warn(`清理回收站元数据失败：${trashRel}`, describeError(err));
  }
}

/** 恢复并移出回收站目录（如候选稿）后清理该前缀下的元数据条目（失败仅记警告）。 */
export async function removeTrashMetaUnderPrefix(project: NovelProject, trashDirRel: string): Promise<void> {
  const stripped = stripTrashPrefix(project, trashDirRel);
  if (!stripped || isTrashInternalFile(stripped.relInTrash)) {
    return;
  }
  const { trashRoot, relInTrash } = stripped;
  const prefix = `${relInTrash}/`;
  const metaAbs = path.join(project.pathOf(trashRoot), TRASH_META_FILE);
  try {
    await serializeMeta(path.resolve(metaAbs), async () => {
      const map = await readTrashMetaMap(metaAbs);
      let changed = false;
      for (const key of [...map.keys()]) {
        if (key === relInTrash || key.startsWith(prefix)) {
          map.delete(key);
          changed = true;
        }
      }
      if (changed) {
        await writeTrashMetaMap(metaAbs, map);
      }
    });
  } catch (err) {
    log.warn(`清理回收站目录元数据失败：${trashDirRel}`, describeError(err));
  }
}

function legacyStrippedCandidate(relInTrash: string): { strippedPath: string; suffixNum: number } | undefined {
  const dir = path.posix.dirname(relInTrash);
  const base = path.posix.basename(relInTrash);
  const baseMatch = DUPLICATE_SUFFIX.exec(base);
  if (baseMatch) {
    const baseName = `${baseMatch[1]}${baseMatch[3] ?? ''}`;
    const strippedPath = dir === '.' ? baseName : `${dir}/${baseName}`;
    return { strippedPath, suffixNum: Number(baseMatch[2]) };
  }
  const parts = relInTrash.split('/');
  for (let i = parts.length - 2; i >= 0; i--) {
    if (META_ROOT_DIRS.has(parts[i])) {
      continue;
    }
    const segMatch = DUPLICATE_SUFFIX.exec(parts[i]);
    if (segMatch) {
      const nextParts = [...parts];
      nextParts[i] = `${segMatch[1]}${segMatch[3] ?? ''}`;
      return { strippedPath: nextParts.join('/'), suffixNum: Number(segMatch[2]) };
    }
  }
  return undefined;
}

function trashRoots(project: NovelProject): string[] {
  const dirs = new Set<string>([
    project.relPath(project.trashDir),
    ...[NOVEL_DIR, ...LEGACY_NOVEL_DIRS].map((dir) => `${dir}/.trash`),
  ]);
  return [...dirs];
}

async function pathExists(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch {
    return false;
  }
}

/** 能不能打开回收站。能就给 undefined，不能给一句给人看的原因。 */
export async function trashUnavailable(project: NovelProject): Promise<string | undefined> {
  try {
    if ((await fs.stat(project.novelDir)).isDirectory()) {
      return undefined;
    }
  } catch {
    // 非小说工程目录
  }
  return '这个目录还不是小说工程（没有 .novelwarden/），无法使用回收站。';
}

/** 检测前 8 KB 是否含 NUL 字节，判定是否为二进制文件。 */
function looksBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

/** 剥掉 `.novelwarden/.trash/`（或旧目录 `.trash/`）前缀，得到回收站内的相对路径。 */
export function stripTrashPrefix(project: NovelProject, trashRel: string): { trashRoot: string; relInTrash: string } | undefined {
  const norm = normalizeRel(trashRel);
  if (!norm) {
    return undefined;
  }
  for (const root of trashRoots(project)) {
    if (norm.startsWith(`${root}/`)) {
      const rest = norm.slice(root.length + 1);
      if (rest) {
        return { trashRoot: root, relInTrash: rest };
      }
    }
  }
  return undefined;
}

/**
 * 解析回收站条目的原路径与重名序号：
 * 1. 新入站条目优先读取 `.trash/.trash-meta.json` 中的稳定记录，不受同名副本恢复顺序影响；
 * 2. 旧条目（缺少元数据）若不含 `-N` 后缀则无歧义，直接返回原相对路径；
 * 3. 旧条目若含 `-N` 后缀则标记 `ambiguity` 并列出候选去向，说明原因交由作者核对，绝不一律去掉数字后缀。
 */
export async function resolveOriginalPath(
  project: NovelProject,
  trashRel: string,
  siblingSetOrOpts?: ReadonlySet<string> | ResolveOriginalPathOptions
): Promise<ResolvedTrashPath | undefined> {
  const stripped = stripTrashPrefix(project, trashRel);
  if (!stripped || isTrashInternalFile(stripped.relInTrash)) {
    return undefined;
  }
  const { trashRoot, relInTrash } = stripped;
  const opts: ResolveOriginalPathOptions =
    siblingSetOrOpts && typeof (siblingSetOrOpts as ReadonlySet<string>).has === 'function'
      ? { siblingSet: siblingSetOrOpts as ReadonlySet<string> }
      : ((siblingSetOrOpts as ResolveOriginalPathOptions | undefined) ?? {});

  const metaMap =
    opts.metaByRoot?.get(trashRoot) ??
    (await readTrashMetaMap(path.join(project.pathOf(trashRoot), TRASH_META_FILE)));
  const recorded = metaMap.get(relInTrash);
  if (recorded) {
    return {
      originalPath: recorded.originalPath,
      ...(recorded.duplicateIndex !== undefined ? { duplicateIndex: recorded.duplicateIndex } : {}),
    };
  }

  const legacy = legacyStrippedCandidate(relInTrash);
  if (!legacy) {
    return { originalPath: relInTrash };
  }

  const candidateTrashRel = `${trashRoot}/${legacy.strippedPath}`;
  const hasBaseSibling = opts.siblingSet
    ? opts.siblingSet.has(candidateTrashRel)
    : await pathExists(project.pathOf(candidateTrashRel));
  const candidates = hasBaseSibling
    ? [legacy.strippedPath, relInTrash]
    : [relInTrash, legacy.strippedPath];
  const reason = `该旧回收站条目缺少原路径记录，名称含「-${legacy.suffixNum}」后缀，无法自动确认它原本是「${legacy.strippedPath}」的重名副本，还是本来就叫「${relInTrash}」；请先核对并选择恢复去向。`;
  return {
    originalPath: hasBaseSibling ? legacy.strippedPath : relInTrash,
    ...(hasBaseSibling ? { duplicateIndex: legacy.suffixNum } : {}),
    ambiguity: { reason, candidates },
  };
}

interface RawTrashFile {
  trashRel: string;
  deletedAt: number;
  size: number;
}

async function readChapterHashOnDisk(project: NovelProject, relPath: string): Promise<string | undefined> {
  let abs: string;
  try {
    abs = resolveInRoot(project.root, relPath);
  } catch {
    return undefined;
  }
  try {
    const st = await fs.lstat(abs);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_EDITABLE_BYTES) {
      return undefined;
    }
    const buf = await fs.readFile(abs);
    return hash(decodeFileText(buf));
  } catch {
    return undefined;
  }
}

function describeCandidateOrigin(index: CandidateIndex, origin: OriginState, resolvedRelPath: string): string {
  switch (origin) {
    case 'same':
      return index.mode === 'new'
        ? `第 ${index.base.no} 章正文尚未创建，恢复后可直接审阅或写回新章。`
        : `原稿（${index.base.relPath}）未变动，恢复后可直接审阅或写回。`;
    case 'applied':
      return '当前正式正文与该候选稿的写回记录一致。';
    case 'earlier':
      return '当前正式正文仍是此前写回的旧版，但候选稿之后已有新版。';
    case 'changed':
      return `冲突：原稿（${index.base.relPath}）在另开候选稿后已发生变动；恢复后按现稿标为原稿已变。`;
    case 'missing':
      return `冲突：原稿（${index.base.relPath}）当前已不存在（可能已改名或删除）；恢复后按现稿标为原稿缺失。`;
    case 'created':
      return `冲突：第 ${index.base.no} 章正文（${resolvedRelPath}）已被其他方式创建；恢复后按现稿标为已被创建。`;
  }
}

/** 按当前磁盘正文重算候选稿的原稿冲突状态与综合状态（与 `features/candidate.ts` 同一口径）。 */
export async function recomputeCandidateOrigin(
  project: NovelProject,
  index: CandidateIndex,
  chapters?: readonly Chapter[]
): Promise<{ origin: OriginState; status: CandidateStatus; originDetail: string }> {
  let relPath = index.base.relPath;
  if (index.base.fileHash === CANDIDATE_ABSENT) {
    const list = chapters ?? (await project.listChapters());
    const same = list.filter((c) => c.order === index.base.no);
    if (same.length > 0 && !same.some((c) => c.relPath === relPath)) {
      relPath = same[0].relPath;
    }
  }
  const currentHash = await readChapterHashOnDisk(project, relPath);
  const origin = originState(index, currentHash);
  const status = candidateStatus(index, origin);
  return {
    origin,
    status,
    originDetail: describeCandidateOrigin(index, origin, relPath),
  };
}

function isCandidateBucketDir(project: NovelProject, relFromTrashRoot: string): boolean {
  const parts = relFromTrashRoot.split('/');
  return parts.length === 2 && parts[1] === 'candidates' && (META_ROOT_DIRS.has(parts[0]) || parts[0] === project.novelDirName);
}

async function scanTrashDir(
  project: NovelProject,
  dirAbs: string,
  relFromTrashRoot: string,
  depth: number,
  out: RawTrashFile[],
  outCandidates: string[]
): Promise<void> {
  if (depth > MAX_SCAN_DEPTH) {
    return;
  }
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name === TRASH_META_FILE || isAtomicTempName(entry.name)) {
      continue;
    }
    const abs = path.join(dirAbs, entry.name);
    const subRel = relFromTrashRoot ? `${relFromTrashRoot}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (isCandidateBucketDir(project, subRel)) {
        let children: import('node:fs').Dirent[];
        try {
          children = await fs.readdir(abs, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const child of children) {
          if (child.isSymbolicLink() || !child.isDirectory() || isAtomicTempName(child.name)) {
            continue;
          }
          outCandidates.push(toRelPosix(project.root, path.join(abs, child.name)));
        }
        continue;
      }
      await scanTrashDir(project, abs, subRel, depth + 1, out, outCandidates);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    try {
      const stat = await fs.lstat(abs);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        continue;
      }
      const trashRel = toRelPosix(project.root, abs);
      // Linux 上 rename 移入 .trash 会更新 ctime 而不改 mtime；复制进 .trash 时两者皆为复制时刻。
      const deletedAt = Math.round(Math.max(stat.mtimeMs, stat.ctimeMs));
      out.push({ trashRel, deletedAt, size: stat.size });
    } catch {
      // 扫描中途消失的文件按第 1 条容错跳过。
    }
  }
}

function buildCandidateSummary(
  inspected: TrashedCandidateInspection,
  recomputed?: { origin: OriginState; status: CandidateStatus }
): TrashCandidateSummary {
  const idx = inspected.index;
  const partial = inspected.partial;
  const base = idx?.base ?? partial?.base;
  const latest = idx ? currentVersion(idx) : undefined;
  const versionsCount = idx ? idx.versions.length : (partial?.versions?.length ?? inspected.numbers.length);
  const updatedAt = idx ? (idx.last?.at ?? latest?.at ?? idx.createdAt) : partial?.createdAt;
  return {
    id: inspected.id ?? inspected.dirName,
    valid: inspected.valid,
    ...(inspected.damagedReason ? { damagedReason: inspected.damagedReason } : {}),
    ...(idx?.mode ?? partial?.mode ? { mode: idx?.mode ?? partial?.mode } : {}),
    ...(base?.no !== undefined ? { no: base.no } : {}),
    ...(base?.title !== undefined ? { title: base.title } : {}),
    ...(base?.relPath ? { targetPath: base.relPath } : {}),
    ...(idx?.state ?? partial?.state ? { state: idx?.state ?? partial?.state } : {}),
    ...(recomputed ? { status: recomputed.status, origin: recomputed.origin } : {}),
    versionCount: versionsCount,
    ...(latest ? { currentVersion: latest.n } : {}),
    ...(idx?.applied ? { hasAppliedRecord: true } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/** 列出工程回收站中的所有可找回文件（按删除时间降序，同时间按原路径升序）。 */
export async function listTrashFiles(project: NovelProject): Promise<TrashEntryView[]> {
  const raw: RawTrashFile[] = [];
  const rawCandidates: string[] = [];
  const seen = new Set<string>();
  const metaByRoot = new Map<string, TrashMetaMap>();
  for (const rootRel of trashRoots(project)) {
    const abs = project.pathOf(rootRel);
    if (seen.has(abs)) {
      continue;
    }
    seen.add(abs);
    await scanTrashDir(project, abs, '', 0, raw, rawCandidates);
    metaByRoot.set(rootRel, await readTrashMetaMap(path.join(abs, TRASH_META_FILE)));
  }
  const siblingSet = new Set(raw.map((item) => item.trashRel));
  const out: TrashEntryView[] = [];
  for (const item of raw) {
    const resolved = await resolveOriginalPath(project, item.trashRel, { siblingSet, metaByRoot });
    if (!resolved) {
      continue;
    }
    const normOriginal = normalizeRel(resolved.originalPath);
    if (!normOriginal) {
      continue;
    }
    const targetExists = await pathExists(project.pathOf(normOriginal));
    out.push({
      trashRel: item.trashRel,
      originalPath: normOriginal,
      deletedAt: item.deletedAt,
      size: item.size,
      kind: kindOfPath(project, normOriginal).kind,
      targetExists,
      ...(resolved.duplicateIndex !== undefined ? { duplicateIndex: resolved.duplicateIndex } : {}),
      ...(resolved.ambiguity ? { ambiguous: true } : {}),
    });
  }
  if (rawCandidates.length > 0) {
    project.invalidate();
    const chapters = await project.listChapters().catch(() => [] as Chapter[]);
    for (const candTrashRel of rawCandidates) {
      try {
        const inspected = await inspectTrashedCandidate(project, candTrashRel);
        const recomputed =
          inspected.valid && inspected.index
            ? await recomputeCandidateOrigin(project, inspected.index, chapters)
            : undefined;
        out.push({
          entryType: 'candidate',
          trashRel: inspected.trashRel,
          originalPath: inspected.targetPath,
          deletedAt: inspected.deletedAt,
          size: inspected.size,
          kind: 'other',
          targetExists: inspected.targetExists,
          ...(inspected.duplicateIndex !== undefined ? { duplicateIndex: inspected.duplicateIndex } : {}),
          candidate: buildCandidateSummary(inspected, recomputed),
        });
      } catch {
        // 扫描中途消失的候选稿目录按第 1 条容错跳过。
      }
    }
  }
  out.sort((a, b) => b.deletedAt - a.deletedAt || a.originalPath.localeCompare(b.originalPath, 'zh-CN'));
  return out;
}

/** 检查目标路径是否被网关规则禁止写入（只读复核，用于恢复前提示）。 */
function targetAreaProblem(project: NovelProject, originalPath: string): string | undefined {
  try {
    resolveInRoot(project.root, originalPath);
  } catch {
    return `恢复目标路径超出工程目录：${originalPath}`;
  }
  if (isInternalPath(project, originalPath)) {
    return `「${originalPath}」属于 Novelwarden 内部文件区域，不能通过回收站恢复写入。`;
  }
  if (isInTrash(project, originalPath)) {
    return `恢复目标仍在回收站内，无法恢复：${originalPath}`;
  }
  if (isInHistory(project, originalPath)) {
    return `「${originalPath}」属于历史版本目录，不能通过回收站恢复写入。`;
  }
  return undefined;
}

/** 分析恢复细纲时实际可恢复与无法恢复的关联内容，严禁虚报恢复外置叙事线计划。 */
async function analyzePlotScope(
  project: NovelProject,
  originalPath: string,
  text?: string
): Promise<{ recoverable: string[]; unrecoverable: string[] }> {
  const recoverable = [`细纲文件本身：恢复到 ${originalPath}`];
  const unrecoverable: string[] = [];

  if (text === undefined) {
    unrecoverable.push('未能解析细纲文本，无法确认其中是否包含「叙事线」记录；不会自动恢复独立的叙事线计划或线文件。');
    unrecoverable.push('不会修改对应章节正文、角色卡或设定档案。');
    return { recoverable, unrecoverable };
  }

  const parsed = parseMarkdown(text);
  const sections = splitSections(parsed.body);
  const threadSection = sections.get(PLOT_THREADS_KEY);
  const lines = parsePlotThreadLines(threadSection);

  if (lines.length > 0) {
    recoverable.push(`细纲「叙事线」一节中随文件保留的记录（${lines.length} 条）`);
    const existingThreads = await project.listThreadPaths().catch(() => []);
    const existingKeys = new Set(
      existingThreads.map((rel) => threadKey(path.posix.basename(rel, path.posix.extname(rel))))
    );
    const missingLines = [
      ...new Set(
        lines
          .map((l) => l.line)
          .filter((name): name is string => !!name && !existingKeys.has(threadKey(name)))
      ),
    ];
    if (missingLines.length > 0) {
      unrecoverable.push(
        `细纲引用的叙事线定义文件当前不存在（${missingLines.join('、')}），不会自动重建，需另行恢复对应线文件或新建。`
      );
    }
    const threadsDir = project.relPath(project.threadsDir);
    unrecoverable.push(
      `不会自动恢复独立存于 ${threadsDir}/ 的叙事线定义文件，也不恢复删除前外置叙事线计划中的历史变更。`
    );
  } else {
    unrecoverable.push(
      '本细纲文件不含「叙事线」记录：无法由此恢复该章关联的叙事线计划（若删除前已同步清除或另存于叙事线文件，需手动补回或从存档点找回）。'
    );
  }

  unrecoverable.push('不会自动恢复或修改对应的章节正文、草稿、角色卡、设定档案及历史版本。');
  return { recoverable, unrecoverable };
}

/** 分析各类文件恢复时的实际可恢复范围与无法恢复的关联内容。 */
async function analyzeRestoreScope(
  project: NovelProject,
  originalPath: string,
  kind: TrashEntryView['kind'],
  text?: string
): Promise<{ recoverable: string[]; unrecoverable: string[] }> {
  if (kind === 'plot') {
    return analyzePlotScope(project, originalPath, text);
  }

  const recoverable = [`文件本身：恢复到 ${originalPath}`];
  const unrecoverable: string[] = [];

  if (kind === 'chapter') {
    const annRel = project.annotationPathFor(originalPath);
    if (await pathExists(project.pathOf(annRel))) {
      recoverable.push(`原路径保留的批注文件（${annRel}）将在恢复后重新关联`);
    }
    unrecoverable.push('不会自动恢复对应的细纲、草稿、历史版本或章节候选稿（如曾一并删除，需在回收站中分别恢复）。');
    unrecoverable.push('不会自动更新角色卡出场记录、设定档案或叙事线同步状态。');
    return { recoverable, unrecoverable };
  }

  if (kind === 'threads') {
    unrecoverable.push('仅恢复该叙事线定义文件本身，不会自动恢复已删除的各章细纲及其中记录的叙事线事件。');
    return { recoverable, unrecoverable };
  }

  unrecoverable.push('仅恢复此单个文件，不会自动恢复关联的历史版本、其他已删文件或派生索引。');
  return { recoverable, unrecoverable };
}

/** 预览回收站中的整份候选稿（校验索引、原稿与全部版本指纹，按现稿重算冲突）。 */
export async function previewTrashCandidate(project: NovelProject, trashRel: string): Promise<TrashPreviewView> {
  const inspected = await inspectTrashedCandidate(project, trashRel);
  let recomputed: { origin: OriginState; status: CandidateStatus; originDetail: string } | undefined;
  if (inspected.valid && inspected.index) {
    project.invalidate();
    recomputed = await recomputeCandidateOrigin(project, inspected.index);
  }

  const summary = buildCandidateSummary(inspected, recomputed);
  const idx = inspected.index;
  const candidate: TrashCandidatePreview = {
    ...summary,
    ...(inspected.bundleHash ? { bundleHash: inspected.bundleHash } : {}),
    ...(idx?.createdAt ? { createdAt: idx.createdAt } : {}),
    ...(idx?.by ? { by: idx.by } : {}),
    ...(idx?.from ? { from: idx.from } : {}),
    ...(idx?.applied ? { applied: idx.applied } : {}),
    ...(idx?.last ? { last: idx.last } : {}),
    ...(recomputed ? { originDetail: recomputed.originDetail } : {}),
    versions: idx
      ? idx.versions.map((v) => ({
          n: v.n,
          op: v.op,
          at: v.at,
          ...(v.by ? { by: v.by } : {}),
          words: v.words,
          textHash: v.textHash,
        }))
      : [],
  };

  let previewable = false;
  let content: string | undefined;
  let truncated = false;
  let unreadableReason: string | undefined;
  if (inspected.valid && inspected.currentText !== undefined) {
    previewable = true;
    if (inspected.currentText.length > TRASH_PREVIEW_MAX_CHARS) {
      content = inspected.currentText.slice(0, TRASH_PREVIEW_MAX_CHARS);
      truncated = true;
    } else {
      content = inspected.currentText;
    }
  } else {
    unreadableReason = inspected.damagedReason
      ? `候选稿校验未通过（${inspected.damagedReason}），无法作为完整稿件恢复。`
      : '候选稿校验未通过，无法预览完整正文。';
  }

  const recoverable: string[] = [];
  const unrecoverable: string[] = [];
  if (inspected.valid && idx && recomputed) {
    const ref = formatCandidateRef(idx.id);
    const basePart = idx.mode !== 'new' ? '、创建时原稿基线' : '';
    recoverable.push(`整份候选稿 ${ref}（索引${basePart}与全部 ${idx.versions.length} 个版本）：恢复到 ${inspected.targetPath}`);
    const stateText = idx.state === 'discarded' ? '已放弃' : '进行中';
    const appliedText = idx.applied ? `，保留第 ${idx.applied.version} 版写回记录` : '';
    recoverable.push(`保留原有状态（${stateText}${appliedText}）与操作记录，并按当前正文重算冲突`);
    recoverable.push(`当前重算结果：${recomputed.originDetail}`);
  } else {
    recoverable.push('当前候选稿存在缺件或损坏，不能整份恢复；原件继续保留在回收站中。');
  }
  unrecoverable.push('清理前生成的匿名分享引用（blind share）保持失效，不会重新生效。');
  unrecoverable.push('不会修改正式章节正文、正式改动账或 Git 自动同步范围。');

  let blockedReason: string | undefined;
  if (!inspected.valid) {
    blockedReason = `候选稿缺件或损坏，无法整份恢复：${inspected.damagedReason ?? '校验未通过'}。原件已保留在回收站。`;
  } else if (inspected.targetExists) {
    blockedReason = `候选稿编号 ${formatCandidateRef(inspected.id!)} 已被现有候选稿占用，已停止恢复以免覆盖；请先处理或清理现有同号候选稿后再试。`;
  }

  return {
    entryType: 'candidate',
    trashRel: inspected.trashRel,
    originalPath: inspected.targetPath,
    deletedAt: inspected.deletedAt,
    size: inspected.size,
    kind: 'other',
    ...(inspected.duplicateIndex !== undefined ? { duplicateIndex: inspected.duplicateIndex } : {}),
    contentHash: inspected.bundleHash ?? '',
    previewable,
    ...(content !== undefined ? { content } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(unreadableReason ? { unreadableReason } : {}),
    targetExists: inspected.targetExists,
    targetDirty: false,
    ...(blockedReason ? { blockedReason } : {}),
    recoverable,
    unrecoverable,
    candidate,
  };
}

/** 预览某条回收站文件的可读文本、目标路径、恢复范围与冲突/未保存阻断检查。 */
export async function previewTrashFile(
  project: NovelProject,
  trashRel: string,
  dirtyPaths: readonly string[] = [],
  chosenTargetPath?: string
): Promise<TrashPreviewView> {
  const normTrash = normalizeRel(trashRel);
  if (!normTrash || !isInTrash(project, normTrash) || isTrashInternalFile(normTrash)) {
    throw new Error(`不是回收站中的有效文件：${trashRel}`);
  }
  if (parseTrashedCandidateDir(project, normTrash)) {
    return previewTrashCandidate(project, normTrash);
  }
  const abs = resolveInRoot(project.root, normTrash);
  let stat: import('node:fs').Stats;
  try {
    stat = await fs.lstat(abs);
  } catch {
    throw new Error(`回收站中找不到该文件，可能已被恢复或移出：${normTrash}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`不是可恢复的普通文件：${normTrash}`);
  }

  const resolved = await resolveOriginalPath(project, normTrash);
  if (!resolved) {
    throw new Error(`无法解析该文件的原路径：${normTrash}`);
  }
  let originalPath = normalizeRel(resolved.originalPath);
  if (!originalPath) {
    throw new Error(`原路径无效：${resolved.originalPath}`);
  }
  let targetConfirmed = false;
  if (chosenTargetPath !== undefined && chosenTargetPath.trim() !== '') {
    const normChosen = normalizeRel(chosenTargetPath);
    if (!normChosen) {
      throw new Error(`指定的恢复目标路径无效：${chosenTargetPath}`);
    }
    if (resolved.ambiguity) {
      if (!resolved.ambiguity.candidates.includes(normChosen)) {
        throw new Error(`指定的恢复目标「${normChosen}」不在该旧条目的候选去向内。`);
      }
      originalPath = normChosen;
      targetConfirmed = true;
    } else if (normChosen !== originalPath) {
      throw new Error(`恢复目标已变化（预期「${normChosen}」，实际「${originalPath}」），请重新预览后再恢复。`);
    }
  }

  const deletedAt = Math.round(Math.max(stat.mtimeMs, stat.ctimeMs));
  const kind = kindOfPath(project, originalPath).kind;
  const dirtySet = new Set(dirtyPaths.map(normalizeRel).filter((p): p is string => !!p));
  const targetDirty = dirtySet.has(originalPath);
  const targetExists = await pathExists(project.pathOf(originalPath));
  const areaProblem = targetAreaProblem(project, originalPath);

  let previewable = false;
  let content: string | undefined;
  let truncated = false;
  let unreadableReason: string | undefined;
  let fullTextForAnalysis: string | undefined;
  let contentHash: string;

  if (stat.size > MAX_EDITABLE_BYTES) {
    contentHash = await hashTrashFile(abs);
    unreadableReason = `文件大小为 ${(stat.size / 1024 / 1024).toFixed(2)} MB，超过 ${Math.round(MAX_EDITABLE_BYTES / 1024 / 1024)} MB 文本预览上限，无法在线预览。`;
  } else {
    const buf = await fs.readFile(abs);
    contentHash = crypto.createHash('sha256').update(buf).digest('hex');
    if (looksBinary(buf)) {
      unreadableReason = '该文件为二进制内容，不支持文本预览（若确认需要仍可恢复原字节文件）。';
    } else {
      const decoded = decodeFileText(buf);
      fullTextForAnalysis = decoded;
      previewable = true;
      if (decoded.length > TRASH_PREVIEW_MAX_CHARS) {
        content = decoded.slice(0, TRASH_PREVIEW_MAX_CHARS);
        truncated = true;
      } else {
        content = decoded;
      }
    }
  }

  const { recoverable, unrecoverable } = await analyzeRestoreScope(project, originalPath, kind, fullTextForAnalysis);

  let blockedReason: string | undefined;
  if (resolved.ambiguity && !targetConfirmed) {
    blockedReason = resolved.ambiguity.reason;
  } else if (areaProblem) {
    blockedReason = areaProblem;
  } else if (targetDirty) {
    blockedReason = `编辑器中「${originalPath}」存在未保存的修改，已停止恢复以免覆盖；请先保存或关闭该标签后再试。`;
  } else if (targetExists) {
    blockedReason = `目标路径「${originalPath}」已存在同名文件或目录，已停止恢复以免覆盖；请先移走或重命名现有文件后再试。`;
  }

  return {
    trashRel: normTrash,
    originalPath,
    deletedAt,
    size: stat.size,
    kind,
    ...(resolved.duplicateIndex !== undefined ? { duplicateIndex: resolved.duplicateIndex } : {}),
    contentHash,
    ...(resolved.ambiguity ? { ambiguity: resolved.ambiguity, targetConfirmed } : {}),
    previewable,
    ...(content !== undefined ? { content } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(unreadableReason ? { unreadableReason } : {}),
    targetExists,
    targetDirty,
    ...(blockedReason ? { blockedReason } : {}),
    recoverable,
    unrecoverable,
  };
}
