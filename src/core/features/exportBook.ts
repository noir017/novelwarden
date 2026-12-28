/**
 * 导出 TXT（支持全书、单卷或起止章号先预览后导出；零调用）。
 *
 * - **写进工程目录 `导出/`**，不弹另存为、不走浏览器下载——全书落点仍为 `导出/<书名>.txt`，
 *   单卷与章号范围导出采用明确区分的文件名（`导出/<书名>-<卷名>.txt`、`导出/<书名>-第A-B章.txt` 等）。
 * - **预览与导出共用同一套组装逻辑**（`prepareExportBook`）：确保预览中的首尾章、章数、总字数、
 *   跳过空章与实际写入的 TXT 严格一致。
 * - **章标题写成「第一章 楔子」**（汉字章号）；没起名的章只写「第一章」；标题已带「第…章」的照原样。
 * - 分了卷的书，进一卷之前单起一行卷名（卷 = 章节根下的一级目录，更深的子目录只是收纳、不出行）。
 * - 读的是磁盘：编辑器里没保存的改动不在里面，预览阶段据前端传来的 `dirty` 列表明确提示。
 * - 经唯一写盘网关 `Workspace.writeExport` 落盘（第 7 条）；交互式导出目标同名覆盖前需经作者确认（第 3 条）。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getHost } from '../host';
import { countWords, isMissingFile, sanitizeFileName } from '../model/fs';
import { isFallbackChapterTitle } from '../model/pipeline';
import { NovelProject } from '../model/project';
import { cnNumber } from '../model/timelineFile';
import { Chapter } from '../model/types';
import type {
  ExportBookGuard,
  ExportBookPreview,
  ExportBookRunResult,
  ExportBookScope,
  ExportChapterRef,
  ExportVolumeOption,
} from '../protocol/exportBook';
import { scoped } from '../runtime/logger';
import { Workspace, WsError } from '../workspace';
import { normalizeRel } from '../workspace/kind';
import { formatWordCount } from './bookText';

const log = scoped('导出');

/** 标题已经带着章号（「第一章 楔子」「第12回」）：照原样当标题行。 */
const NUMBERED_TITLE = /^第\s*[0-9０-９〇零一二两三四五六七八九十百千万]+\s*[章回节卷]/u;

/** 「第一章 楔子」；没起名的章只有「第一章」。 */
export function exportHeading(chapter: Pick<Chapter, 'order' | 'title'>): string {
  const title = isFallbackChapterTitle(chapter.order, chapter.title) ? '' : chapter.title.trim();
  if (NUMBERED_TITLE.test(title)) {
    return title;
  }
  const no = `第${cnNumber(chapter.order)}章`;
  return title ? `${no} ${title}` : no;
}

/** 这一章所在的卷（章节根下的一级目录名）；直接放在章节根下的是 `''`。 */
export function volumeOfChapter(project: NovelProject, chapter: Chapter): string {
  const under = path.relative(project.chaptersDir, project.pathOf(chapter.relPath)).replace(/\\/g, '/');
  const parts = under.split('/');
  return parts.length > 1 && parts[0] !== '..' ? parts[0] : '';
}

/** 书名：manifest 里的作品名，没有（或还是缺省的「未命名」）就用目录名。 */
function bookTitleOf(project: NovelProject, manifestTitle: string): string {
  const title = manifestTitle.trim();
  return title && title !== '未命名' ? title : path.basename(project.root) || '未命名';
}

/** 清洗外部传入的导出范围；缺席或无法识别时退回全书。 */
export function sanitizeExportScope(raw: unknown): ExportBookScope {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'all' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'volume') {
    return { kind: 'volume', volume: typeof obj.volume === 'string' ? obj.volume : '' };
  }
  if (obj.kind === 'range') {
    const from = typeof obj.from === 'number' && Number.isFinite(obj.from) ? obj.from : undefined;
    const to = typeof obj.to === 'number' && Number.isFinite(obj.to) ? obj.to : undefined;
    return { kind: 'range', ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
  }
  return { kind: 'all' };
}

/** 按范围生成目标文件名：全书保持 `<书名>.txt`，单卷与起止章号带后缀明确区分。 */
export function exportFileName(bookTitle: string, scope: ExportBookScope): string {
  if (scope.kind === 'all') {
    return `${sanitizeFileName(bookTitle)}.txt`;
  }
  if (scope.kind === 'volume') {
    const label = scope.volume.trim() || '未分卷';
    return `${sanitizeFileName(`${bookTitle}-${label}`)}.txt`;
  }
  const { from, to } = scope;
  const fromOk = from !== undefined && Number.isInteger(from) && from > 0;
  const toOk = to !== undefined && Number.isInteger(to) && to > 0;
  let suffix = '按章范围';
  if (fromOk && toOk) {
    suffix = from === to ? `第${from}章` : `第${from}-${to}章`;
  } else if (fromOk) {
    suffix = `第${from}章起`;
  } else if (toOk) {
    suffix = `至第${to}章`;
  }
  return `${sanitizeFileName(`${bookTitle}-${suffix}`)}.txt`;
}

/** 生成工作区相对路径 `导出/<文件名>`。 */
export function exportTargetRel(project: NovelProject, bookTitle: string, scope: ExportBookScope): string {
  return `${project.relPath(project.exportDir)}/${exportFileName(bookTitle, scope)}`;
}

function scopeDescription(scope: ExportBookScope): string {
  if (scope.kind === 'all') {
    return '全文';
  }
  if (scope.kind === 'volume') {
    return `分卷「${scope.volume.trim() || '未分卷'}」`;
  }
  const { from, to } = scope;
  if (from !== undefined && to !== undefined) {
    return from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`;
  }
  if (from !== undefined) {
    return `第 ${from} 章起`;
  }
  if (to !== undefined) {
    return `至第 ${to} 章`;
  }
  return '所选范围';
}

function sha256Bytes(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function readTargetFileState(absPath: string): Promise<{ exists: boolean; hash?: string }> {
  try {
    const stat = await fs.stat(absPath);
    if (!stat.isFile()) {
      return { exists: true };
    }
    const buf = await fs.readFile(absPath);
    return { exists: true, hash: sha256Bytes(buf) };
  } catch (err) {
    if (isMissingFile(err)) {
      return { exists: false };
    }
    throw err;
  }
}

/** 清洗外部传入的预览校验快照；缺失或字段不完整时返回 undefined。 */
export function sanitizeExportGuard(raw: unknown): ExportBookGuard | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.targetRel !== 'string' ||
    !obj.targetRel.trim() ||
    typeof obj.targetExists !== 'boolean' ||
    typeof obj.contentHash !== 'string' ||
    !obj.contentHash.trim()
  ) {
    return undefined;
  }
  const targetHash =
    typeof obj.targetHash === 'string' && obj.targetHash.trim() ? obj.targetHash.trim() : undefined;
  if (obj.targetExists && !targetHash) {
    return undefined;
  }
  return {
    scope: sanitizeExportScope(obj.scope),
    targetRel: obj.targetRel,
    targetExists: obj.targetExists,
    ...(targetHash ? { targetHash } : {}),
    contentHash: obj.contentHash.trim(),
  };
}

function sameScope(a: ExportBookScope, b: ExportBookScope): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'volume' && b.kind === 'volume') {
    return a.volume === b.volume;
  }
  if (a.kind === 'range' && b.kind === 'range') {
    return a.from === b.from && a.to === b.to;
  }
  return true;
}

/** 核对预览范围、目标路径、目标原有版本与导出内容；任一变化返回给作者看的原因。 */
function detectGuardMismatch(expected: ExportBookGuard, current: ExportBookGuard): string | undefined {
  if (!sameScope(expected.scope, current.scope)) {
    return '导出范围与预览时不一致，已保留现有文件，请核对最新预览后重新确认。';
  }
  if (expected.targetRel !== current.targetRel) {
    return `目标路径已从「${expected.targetRel}」变为「${current.targetRel}」，已保留原有文件，请核对最新预览后重新确认。`;
  }
  if (!expected.targetExists && current.targetExists) {
    return `目标文件「${current.targetRel}」已被新创建，已保留现有文件，请核对最新预览后重新确认。`;
  }
  if (expected.targetExists && !current.targetExists) {
    return `原目标文件「${current.targetRel}」已不存在，已取消本次覆盖，请核对最新预览后重新确认。`;
  }
  if (expected.targetExists && current.targetExists && expected.targetHash !== current.targetHash) {
    return `目标文件「${current.targetRel}」原有内容已被外部修改，已保留现有文件，请核对最新预览后重新确认。`;
  }
  if (expected.contentHash !== current.contentHash) {
    return '导出内容已相对预览发生变化，已保留现有文件，请核对最新预览后重新确认。';
  }
  return undefined;
}

/** 按与工程页一致的规则列出可选分卷（按卷内最小章号排序，空卷殿后；完全未分卷时返回空数组）。 */
function collectVolumeOptions(
  project: NovelProject,
  chapters: readonly Chapter[],
  volumeNames: readonly string[]
): ExportVolumeOption[] {
  const stats = new Map<string, { chapters: number; from: number; to: number }>();
  for (const ch of chapters) {
    const v = volumeOfChapter(project, ch);
    const cur = stats.get(v);
    if (cur) {
      cur.chapters += 1;
      cur.from = Math.min(cur.from, ch.order);
      cur.to = Math.max(cur.to, ch.order);
    } else {
      stats.set(v, { chapters: 1, from: ch.order, to: ch.order });
    }
  }
  const filled = [...stats.keys()].sort((a, b) => stats.get(a)!.from - stats.get(b)!.from);
  const empty = volumeNames.filter((n) => !stats.has(n));
  if (empty.length === 0 && filled.every((n) => n === '')) {
    return [];
  }
  return [...filled, ...empty].map((name) => {
    const s = stats.get(name);
    return {
      name,
      label: name || '未分卷',
      chapters: s?.chapters ?? 0,
      ...(s ? { from: s.from, to: s.to } : {}),
    };
  });
}

interface PreparedExport {
  preview: ExportBookPreview;
  content?: string;
}

/** 预览与写盘共用的唯一组装入口：范围筛选、统计、空章/未保存识别与正文拼接全部在此完成。 */
async function prepareExportBook(
  project: NovelProject,
  rawScope: ExportBookScope = { kind: 'all' },
  dirtyPaths: readonly string[] = []
): Promise<PreparedExport> {
  const scope = sanitizeExportScope(rawScope);
  project.invalidate();
  const [chapters, volumeNames, manifest] = await Promise.all([
    project.listChapters(),
    project.listVolumes(),
    project.readManifest(),
  ]);
  const bookTitle = bookTitleOf(project, manifest.title);
  const volumes = collectVolumeOptions(project, chapters, volumeNames);
  const chapterBounds =
    chapters.length > 0
      ? { min: chapters[0].order, max: chapters[chapters.length - 1].order, total: chapters.length }
      : undefined;
  const targetRel = exportTargetRel(project, bookTitle, scope);
  const targetState = await readTargetFileState(project.pathOf(targetRel));
  const targetExists = targetState.exists;
  const targetHash = targetState.hash;

  const dirtySet = new Set(
    dirtyPaths
      .map((p) => (typeof p === 'string' ? normalizeRel(p) : undefined))
      .filter((p): p is string => !!p)
  );

  let emptyReason: string | undefined;
  let matched: Chapter[] = [];

  if (chapters.length === 0) {
    emptyReason = '还没有章节，没有可导出的。';
  } else if (scope.kind === 'all') {
    matched = chapters;
  } else if (scope.kind === 'volume') {
    if (volumes.length === 0) {
      emptyReason = '当前工程还没有分卷，请改用全书或起止章号导出。';
    } else {
      matched = chapters.filter((ch) => volumeOfChapter(project, ch) === scope.volume);
      if (matched.length === 0) {
        emptyReason = `所选卷「${scope.volume.trim() || '未分卷'}」还没有章节，没有可导出的。`;
      }
    }
  } else {
    const { from, to } = scope;
    if (from !== undefined && (!Number.isInteger(from) || from <= 0)) {
      emptyReason = '起始章号必须是正整数。';
    } else if (to !== undefined && (!Number.isInteger(to) || to <= 0)) {
      emptyReason = '结束章号必须是正整数。';
    } else if (from === undefined && to === undefined) {
      emptyReason = '请填写起始章号或结束章号。';
    } else if (from !== undefined && to !== undefined && from > to) {
      emptyReason = `起始章号（第 ${from} 章）不能大于结束章号（第 ${to} 章）。`;
    } else {
      matched = chapters.filter(
        (ch) => (from === undefined || ch.order >= from) && (to === undefined || ch.order <= to)
      );
      if (matched.length === 0) {
        emptyReason = `${scopeDescription(scope)}内没有章节，没有可导出的。`;
      }
    }
  }

  const blocks: string[] = [`《${bookTitle}》`];
  if (manifest.author.trim()) {
    blocks[0] += `\n作者：${manifest.author.trim()}`;
  }

  let currentVolume = '';
  let exportedCount = 0;
  let totalWords = 0;
  let firstChapter: ExportChapterRef | undefined;
  let lastChapter: ExportChapterRef | undefined;
  const skippedEmpty: ExportChapterRef[] = [];
  const unsavedInScope: ExportChapterRef[] = [];
  const matchedNormPaths = new Set<string>();

  for (const chapter of matched) {
    const volume = volumeOfChapter(project, chapter);
    const ref: ExportChapterRef = {
      order: chapter.order,
      title: chapter.title,
      heading: exportHeading(chapter),
      relPath: chapter.relPath,
      volume,
    };
    const norm = normalizeRel(chapter.relPath);
    if (norm) {
      matchedNormPaths.add(norm);
      if (dirtySet.has(norm)) {
        unsavedInScope.push(ref);
      }
    }
    const body = (await project.readChapterText(chapter)).replace(/\r\n?/g, '\n').trim();
    if (!body) {
      skippedEmpty.push(ref);
      continue;
    }
    if (volume && volume !== currentVolume) {
      blocks.push(volume);
    }
    currentVolume = volume;
    blocks.push(`${ref.heading}\n\n${body}`);
    if (!firstChapter) {
      firstChapter = ref;
    }
    lastChapter = ref;
    exportedCount += 1;
    totalWords += countWords(body);
  }

  let unsavedOutsideCount = 0;
  for (const p of dirtySet) {
    if (!matchedNormPaths.has(p)) {
      unsavedOutsideCount += 1;
    }
  }

  if (!emptyReason && exportedCount === 0) {
    emptyReason =
      scope.kind === 'all'
        ? `${matched.length} 章都还没有正文，没有可导出的。`
        : `${scopeDescription(scope)}内的 ${matched.length} 章都还没有正文，没有可导出的。`;
  }

  const content = emptyReason || exportedCount === 0 ? undefined : `${blocks.join('\n\n')}\n`;
  const contentHash = content !== undefined ? sha256Bytes(Buffer.from(content, 'utf8')) : undefined;
  const guard: ExportBookGuard | undefined =
    contentHash !== undefined
      ? {
          scope,
          targetRel,
          targetExists,
          ...(targetHash !== undefined ? { targetHash } : {}),
          contentHash,
        }
      : undefined;

  const preview: ExportBookPreview = {
    bookTitle,
    scope,
    volumes,
    ...(chapterBounds ? { chapterBounds } : {}),
    targetRel,
    targetExists,
    ...(targetHash !== undefined ? { targetHash } : {}),
    ...(contentHash !== undefined ? { contentHash } : {}),
    ...(guard ? { guard } : {}),
    matchedCount: matched.length,
    exportedCount,
    totalWords,
    ...(firstChapter ? { firstChapter } : {}),
    ...(lastChapter ? { lastChapter } : {}),
    skippedEmpty,
    unsavedInScope,
    unsavedOutsideCount,
    ...(emptyReason ? { emptyReason } : {}),
  };

  return { preview, content };
}

/** 只读预览导出范围、统计与覆盖/未保存状态（零调用、不写盘）。 */
export async function previewExportBook(
  project: NovelProject,
  scope: ExportBookScope = { kind: 'all' },
  dirtyPaths: readonly string[] = []
): Promise<ExportBookPreview> {
  const { preview } = await prepareExportBook(project, scope, dirtyPaths);
  return preview;
}

export interface ExecuteExportOptions {
  scope?: ExportBookScope;
  /** 目标文件已存在时是否已获作者覆盖确认；默认 false（遇同名文件不写盘并返回 `needsConfirm: true`）。 */
  allowOverwrite?: boolean;
  /** 预览时锁定的校验快照；提供时核对范围、导出内容、目标路径与目标原有版本，覆盖已有文件时必须匹配。 */
  guard?: ExportBookGuard;
  dirty?: readonly string[];
}

function confirmResult(preview: ExportBookPreview, error: string, stale = false): ExportBookRunResult {
  return {
    ok: false,
    needsConfirm: true,
    ...(stale ? { stale: true } : {}),
    rel: preview.targetRel,
    chapters: preview.exportedCount,
    skipped: preview.skippedEmpty.length,
    words: preview.totalWords,
    preview,
    error,
  };
}

/** 弹窗确认后执行的导出入口：严格校验空范围、预览快照与同名覆盖，经 `Workspace.writeExport` 写盘。 */
export async function executeExportBook(
  project: NovelProject,
  opts: ExecuteExportOptions = {}
): Promise<ExportBookRunResult> {
  const scope = sanitizeExportScope(opts.scope);
  const { preview, content } = await prepareExportBook(project, scope, opts.dirty);
  if (preview.emptyReason || !content || !preview.guard) {
    return {
      ok: false,
      rel: preview.targetRel,
      preview,
      error: preview.emptyReason ?? '没有可导出的正文。',
    };
  }

  const expected = sanitizeExportGuard(opts.guard);
  if (expected) {
    const mismatch = detectGuardMismatch(expected, preview.guard);
    if (mismatch) {
      return confirmResult(preview, mismatch, true);
    }
  }

  if (preview.targetExists) {
    if (!opts.allowOverwrite) {
      return confirmResult(preview, `目标文件「${preview.targetRel}」已存在，请确认覆盖后再导出。`);
    }
    if (!expected) {
      return confirmResult(
        preview,
        `目标文件「${preview.targetRel}」缺少预览校验信息，已保留现有文件，请核对最新预览后重新确认覆盖。`
      );
    }
  }

  let rel: string;
  try {
    rel = await new Workspace(project).writeExport(
      preview.targetRel,
      content,
      preview.targetExists
        ? { mode: 'overwrite', expectedTargetHash: preview.guard.targetHash }
        : { mode: 'create' }
    );
  } catch (err) {
    if (err instanceof WsError && (err.code === 'exists' || err.code === 'conflict')) {
      const fresh = await prepareExportBook(project, scope, opts.dirty);
      if (fresh.preview.emptyReason || !fresh.content) {
        return {
          ok: false,
          rel: fresh.preview.targetRel,
          preview: fresh.preview,
          error: fresh.preview.emptyReason ?? '没有可导出的正文。',
        };
      }
      const reason =
        err.code === 'exists'
          ? `目标文件「${fresh.preview.targetRel}」已被并发创建，已保留现有文件，请核对最新预览后重新确认。`
          : `目标文件「${fresh.preview.targetRel}」原有内容已变化，已保留现有文件，请核对最新预览后重新确认。`;
      return confirmResult(fresh.preview, reason, true);
    }
    throw err;
  }
  const skipped = preview.skippedEmpty.length;
  log.info(
    `导出${scopeDescription(scope)} ${preview.exportedCount} 章`,
    `${rel}｜${formatWordCount(preview.totalWords)}${skipped > 0 ? `｜跳过 ${skipped} 章空章` : ''}`
  );
  return {
    ok: true,
    rel,
    chapters: preview.exportedCount,
    skipped,
    words: preview.totalWords,
  };
}

export interface ExportResult {
  /** 写到哪了（工作区相对路径）。 */
  rel: string;
  /** 放进去几章。 */
  chapters: number;
  /** 没有正文、没放进去的章数。 */
  skipped: number;
}

export interface ExportBookOptions {
  scope?: ExportBookScope;
  /** 同名文件已存在时是否先经 `Host.confirm` 确认覆盖（默认 false，保持原 `exportBookText(project)` 兼容）。 */
  confirmOverwrite?: boolean;
  dirty?: readonly string[];
}

/**
 * 兼容原「导出全文（txt）」入口（`exportBookText(project)` 不带参数时行为与输出格式完全不变）。
 * 支持传入 `scope` 与 `confirmOverwrite`（同名覆盖前经宿主弹窗确认，取消不写盘）。
 */
export async function exportBookText(
  project: NovelProject,
  opts: ExportBookOptions = {}
): Promise<ExportResult | undefined> {
  const scope = sanitizeExportScope(opts.scope);
  if (opts.confirmOverwrite) {
    let currentPreview = await previewExportBook(project, scope, opts.dirty);
    if (currentPreview.emptyReason || !currentPreview.guard) {
      getHost().toast(currentPreview.emptyReason ?? '没有可导出的正文。', 'error');
      return undefined;
    }
    let staleReason: string | undefined;
    for (;;) {
      if (currentPreview.targetExists || staleReason) {
        const actionLabel = currentPreview.targetExists ? '覆盖导出' : '确认导出';
        const promptTitle = staleReason
          ? `导出预览已变化，是否继续导出到「${currentPreview.targetRel}」？`
          : `目标文件「${currentPreview.targetRel}」已存在，是否覆盖？`;
        const detailLines = [
          ...(staleReason ? [staleReason] : []),
          `将写入 ${currentPreview.exportedCount} 章（${formatWordCount(currentPreview.totalWords)}），取消不会改动原文件。`,
        ];
        const picked = await getHost().confirm(promptTitle, [actionLabel], {
          modal: true,
          detail: detailLines.join('\n'),
        });
        if (picked !== actionLabel) {
          return undefined;
        }
      }
      const res = await executeExportBook(project, {
        scope,
        allowOverwrite: currentPreview.targetExists,
        guard: currentPreview.guard,
        dirty: opts.dirty,
      });
      if (res.ok && res.rel) {
        const exported = res.chapters ?? 0;
        const skipped = res.skipped ?? 0;
        const words = res.words ?? 0;
        const label = scopeDescription(scope);
        getHost().toast(
          `已导出${label}：${res.rel}（${exported} 章，${formatWordCount(words)}）${skipped > 0 ? `；${skipped} 章没有正文，没放进去` : ''}`
        );
        return { rel: res.rel, chapters: exported, skipped };
      }
      if (res.needsConfirm && res.preview) {
        currentPreview = res.preview;
        staleReason = res.error;
        continue;
      }
      getHost().toast(res.error ?? '没有可导出的正文。', 'error');
      return undefined;
    }
  }

  const { preview, content } = await prepareExportBook(project, scope, opts.dirty);
  if (preview.emptyReason || !content) {
    getHost().toast(preview.emptyReason ?? '没有可导出的正文。', 'error');
    return undefined;
  }

  const rel = await new Workspace(project).writeExport(preview.targetRel, content);
  const exported = preview.exportedCount;
  const skipped = preview.skippedEmpty.length;
  const words = preview.totalWords;
  const label = scopeDescription(scope);
  log.info(`导出${label} ${exported} 章`, `${rel}｜${formatWordCount(words)}${skipped > 0 ? `｜跳过 ${skipped} 章空章` : ''}`);
  getHost().toast(
    `已导出${label}：${rel}（${exported} 章，${formatWordCount(words)}）${skipped > 0 ? `；${skipped} 章没有正文，没放进去` : ''}`
  );
  return { rel, chapters: exported, skipped };
}
