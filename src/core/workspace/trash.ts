/**
 * 回收站只读查询、文本预览与恢复范围分析（零写盘）。
 *
 * 回收站落点由 `trashPathFor` 统一决定：保留原相对路径 `.novelwarden/.trash/<原路径>`，同名冲突加 `-2` / `-3`。
 * 本模块负责：
 * - 递归扫描回收站中的普通文件（跳过符号链接，不越界），按删除时间降序返回；
 * - 推导恢复目标原路径（识别同名序号副本并标出 `duplicateIndex`）；
 * - 预览可读文本（自动识别 UTF-8/GBK，检测二进制与超大文件，超长时按上限截断并标明 `truncated`，第 2 条）；
 * - 恢复前分析：列出目标路径、实际可恢复内容、无法恢复或不会连带恢复的关联内容（尤其是细纲与叙事线计划，绝不虚报），
 *   并检查目标已存在、编辑器未保存修改或禁写区阻断。
 *
 * 真正的恢复写盘只在网关 `Workspace.restoreFromTrash` 中执行（第 7 条）。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { LEGACY_NOVEL_DIRS, NOVEL_DIR, NovelProject } from '../model/project';
import { decodeFileText } from '../model/textEncoding';
import { parseMarkdown, splitSections } from '../model/markdown';
import { PLOT_THREADS_KEY, parsePlotThreadLines } from '../model/plotThreads';
import { threadKey } from '../model/threadFile';
import type { TrashEntryView, TrashPreviewView } from '../protocol/trash';
import {
  MAX_EDITABLE_BYTES,
  isInHistory,
  isInTrash,
  isInternalPath,
  resolveInRoot,
  toRelPosix,
} from './guard';
import { kindOfPath, normalizeRel } from './kind';

/** 单次文本预览最多返回的字符数（超出时截断并在 `truncated` 标明，第 2 条）。 */
export const TRASH_PREVIEW_MAX_CHARS = 64 * 1024;
const MAX_SCAN_DEPTH = 16;
const BINARY_PROBE_BYTES = 8192;
const DUPLICATE_SUFFIX = /^(.+)-([2-9]|[1-9]\d+)(\.[^./]+)?$/;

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
 * 推导原路径与重名序号：`trashPathFor` 仅在基础路径已存在于 `.trash/` 时加 `-2` / `-3`。
 * 若去掉末尾 `-N` 后的基础路径也存在于同一回收站目录内，则还原为去序号的原路径并标出 `duplicateIndex`；
 * 否则保留原名，避免误伤作者本来就以 `-2` 命名的文件。
 */
export async function resolveOriginalPath(
  project: NovelProject,
  trashRel: string,
  siblingSet?: ReadonlySet<string>
): Promise<{ originalPath: string; duplicateIndex?: number } | undefined> {
  const stripped = stripTrashPrefix(project, trashRel);
  if (!stripped) {
    return undefined;
  }
  const { trashRoot, relInTrash } = stripped;
  const dir = path.posix.dirname(relInTrash);
  const base = path.posix.basename(relInTrash);
  const match = DUPLICATE_SUFFIX.exec(base);
  if (match) {
    const baseName = `${match[1]}${match[3] ?? ''}`;
    const candidateRelInTrash = dir === '.' ? baseName : `${dir}/${baseName}`;
    const candidateTrashRel = `${trashRoot}/${candidateRelInTrash}`;
    const hasBaseSibling = siblingSet
      ? siblingSet.has(candidateTrashRel)
      : await pathExists(project.pathOf(candidateTrashRel));
    if (hasBaseSibling) {
      return { originalPath: candidateRelInTrash, duplicateIndex: Number(match[2]) };
    }
  }
  return { originalPath: relInTrash };
}

interface RawTrashFile {
  trashRel: string;
  deletedAt: number;
  size: number;
}

async function scanTrashDir(
  project: NovelProject,
  dirAbs: string,
  depth: number,
  out: RawTrashFile[]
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
    if (entry.isSymbolicLink()) {
      continue;
    }
    const abs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      await scanTrashDir(project, abs, depth + 1, out);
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

/** 列出工程回收站中的所有可找回文件（按删除时间降序，同时间按原路径升序）。 */
export async function listTrashFiles(project: NovelProject): Promise<TrashEntryView[]> {
  const raw: RawTrashFile[] = [];
  const seen = new Set<string>();
  for (const rootRel of trashRoots(project)) {
    const abs = project.pathOf(rootRel);
    if (seen.has(abs)) {
      continue;
    }
    seen.add(abs);
    await scanTrashDir(project, abs, 0, raw);
  }
  const siblingSet = new Set(raw.map((item) => item.trashRel));
  const out: TrashEntryView[] = [];
  for (const item of raw) {
    const resolved = await resolveOriginalPath(project, item.trashRel, siblingSet);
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
    });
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

/** 预览某条回收站文件的可读文本、目标路径、恢复范围与冲突/未保存阻断检查。 */
export async function previewTrashFile(
  project: NovelProject,
  trashRel: string,
  dirtyPaths: readonly string[] = []
): Promise<TrashPreviewView> {
  const normTrash = normalizeRel(trashRel);
  if (!normTrash || !isInTrash(project, normTrash)) {
    throw new Error(`不是回收站中的有效文件：${trashRel}`);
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
  const originalPath = normalizeRel(resolved.originalPath);
  if (!originalPath) {
    throw new Error(`原路径无效：${resolved.originalPath}`);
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

  if (stat.size > MAX_EDITABLE_BYTES) {
    unreadableReason = `文件大小为 ${(stat.size / 1024 / 1024).toFixed(2)} MB，超过 ${Math.round(MAX_EDITABLE_BYTES / 1024 / 1024)} MB 文本预览上限，无法在线预览。`;
  } else {
    const buf = await fs.readFile(abs);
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
  if (areaProblem) {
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
