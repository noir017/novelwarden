/**
 * 作者审阅候选稿的只读聚合（B1.1）：工程级轻量索引与固定版本详情。
 *
 * - 复用 `features/candidate.ts` 的 `listCandidateViews` / `readCandidateView` 与 `workspace/candidates.ts` 的 `readCandidateText`；
 * - 索引按稿号去重与计数，按精确相对路径关联正式章节或镜像细纲，原章消失/同号歧义/分卷不明与损坏索引单列；
 * - 索引绝不含正文、原稿、版本列表或匿名分享引用；详情只读请求的固定版本，不读原稿（盲写隔离），不写盘、不调模型。
 */
import {
  CANDIDATE_ID_RE,
  CandidateError,
  CandidateIndex,
  candidateBody,
  currentVersion,
  versionOf,
} from '../model/candidate';
import { countWords } from '../model/fs';
import type { Plot } from '../model/plotFile';
import type { NovelProject } from '../model/project';
import type { Chapter } from '../model/types';
import { listCandidateViews, readCandidateView } from '../features/candidate';
import type {
  CandidateBinding,
  CandidateComparisonSource,
  CandidateDamagedEntry,
  CandidateIndexEntry,
  CandidateReviewComparison,
  CandidateReviewDetail,
  CandidateReviewErrorCode,
  CandidateReviewIndex,
} from '../protocol/candidateReview';
import { describeError } from '../runtime/logger';
import type { Workspace } from '../workspace';
import { damagedCandidate, noSuchCandidate, readCandidateBase, readCandidateText } from '../workspace/candidates';
import { volumeOf } from './quickOpen';

function isUnderRoot(relPath: string, root: string): boolean {
  return root === '' ? relPath !== '' : relPath.startsWith(`${root}/`);
}

function sortEntries(a: CandidateIndexEntry, b: CandidateIndexEntry): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

function resolveBinding(
  project: NovelProject,
  index: CandidateIndex,
  chapters: readonly Chapter[],
  plots: readonly Plot[],
  chaptersRoot: string,
  plotsRoot: string
): CandidateBinding {
  const { base } = index;
  const underChapters = isUnderRoot(base.relPath, chaptersRoot);
  const guessedVolume = underChapters ? volumeOf(base.relPath, chaptersRoot) : '';
  const mirrorPlotPath = project.plotPathForChapter(base.relPath);
  const exactChapter = chapters.find((c) => c.relPath === base.relPath);
  const exactPlot = plots.find((p) => p.relPath === mirrorPlotPath);

  if (index.mode !== 'new') {
    if (exactChapter) {
      return {
        kind: 'chapter',
        chapterPath: exactChapter.relPath,
        ...(exactPlot ? { plotPath: exactPlot.relPath } : {}),
        volume: volumeOf(exactChapter.relPath, chaptersRoot),
      };
    }
    return {
      kind: 'unmatched',
      reason: 'missingOrigin',
      detail: `原章 ${base.relPath} 不存在（可能已改名、移动或删除）`,
      volume: guessedVolume,
    };
  }

  // 新章：优先按预定正文路径与镜像细纲路径匹配；同号多份或落在别处时禁止仅凭章号合并。
  if (exactChapter) {
    return {
      kind: 'chapter',
      chapterPath: exactChapter.relPath,
      ...(exactPlot ? { plotPath: exactPlot.relPath } : {}),
      volume: volumeOf(exactChapter.relPath, chaptersRoot),
    };
  }
  const sameNoChapters = chapters.filter((c) => c.order === base.no);
  if (sameNoChapters.length > 0) {
    return {
      kind: 'unmatched',
      reason: 'ambiguousChapter',
      detail: `第 ${base.no} 章正文已存在于其他路径（${sameNoChapters.map((c) => c.relPath).join('、')}）`,
      volume: guessedVolume,
    };
  }
  if (exactPlot) {
    return {
      kind: 'plot',
      plotPath: exactPlot.relPath,
      volume: volumeOf(exactPlot.relPath, plotsRoot),
    };
  }
  const sameNoPlots = plots.filter((p) => p.no === base.no);
  if (sameNoPlots.length > 0) {
    return {
      kind: 'unmatched',
      reason: 'ambiguousPlot',
      detail: `第 ${base.no} 章细纲位于其他路径（${sameNoPlots.map((p) => p.relPath).join('、')}）`,
      volume: guessedVolume,
    };
  }
  if (!underChapters) {
    return {
      kind: 'unmatched',
      reason: 'unknownVolume',
      detail: `预定路径 ${base.relPath} 不在章节目录内，无法确认分卷`,
      volume: '',
    };
  }
  return {
    kind: 'candidateOnly',
    volume: guessedVolume,
  };
}

/**
 * 构建当前工程的独立候选稿轻量索引。纯读盘、零模型调用。
 */
export async function buildCandidateReviewIndex(
  workspace: Workspace,
  project: NovelProject
): Promise<CandidateReviewIndex> {
  if (!(await project.isInitialized())) {
    return {
      initialized: false,
      openCount: 0,
      items: [],
      ambiguous: [],
      damaged: [],
      countsByChapterPath: {},
      countsByPlotPath: {},
    };
  }

  // listCandidateViews 内部会 invalidate 并按磁盘指纹现算状态；随后的 listChapters / listPlots 复用当次缓存。
  const views = await listCandidateViews({ workspace, project });
  const [chapters, plots] = await Promise.all([project.listChapters(), project.listPlots()]);
  const chaptersRoot = project.relPath(project.chaptersDir);
  const plotsRoot = project.relPath(project.plotsDir);

  const seenIds = new Set<string>();
  const items: CandidateIndexEntry[] = [];
  const ambiguous: CandidateIndexEntry[] = [];
  const damaged: CandidateDamagedEntry[] = [];
  const countsByChapterPath: Record<string, number> = {};
  const countsByPlotPath: Record<string, number> = {};

  for (const view of views) {
    if (seenIds.has(view.record.id)) {
      continue;
    }
    seenIds.add(view.record.id);

    if (view.record.damaged !== undefined) {
      const partialBase = view.record.partial.base;
      damaged.push({
        id: view.record.id,
        reason: view.record.damaged,
        versions: [...view.record.numbers],
        ...(partialBase?.no !== undefined ? { no: partialBase.no } : {}),
        ...(partialBase?.title ? { title: partialBase.title } : {}),
      });
      continue;
    }

    if (view.status !== 'open' || !view.origin) {
      continue;
    }

    const index = view.record.index;
    const cur = currentVersion(index);
    const binding = resolveBinding(project, index, chapters, plots, chaptersRoot, plotsRoot);
    const by = cur.by ?? index.by;
    const entry: CandidateIndexEntry = {
      id: index.id,
      no: index.base.no,
      title: index.base.title,
      volume: binding.volume,
      mode: index.mode,
      binding,
      currentVersion: cur.n,
      versionCount: index.versions.length,
      updatedAt: cur.at,
      ...(by ? { by } : {}),
      words: cur.words,
      hasContent: cur.words > 0,
      origin: view.origin,
      status: 'open',
    };

    if (binding.kind === 'unmatched') {
      ambiguous.push(entry);
    } else {
      items.push(entry);
      if (binding.kind === 'chapter') {
        countsByChapterPath[binding.chapterPath] = (countsByChapterPath[binding.chapterPath] ?? 0) + 1;
      } else if (binding.kind === 'plot') {
        countsByPlotPath[binding.plotPath] = (countsByPlotPath[binding.plotPath] ?? 0) + 1;
      }
    }
  }

  items.sort(sortEntries);
  ambiguous.sort(sortEntries);
  damaged.sort((a, b) => a.id.localeCompare(b.id));

  return {
    initialized: true,
    openCount: items.length + ambiguous.length,
    items,
    ambiguous,
    damaged,
    countsByChapterPath,
    countsByPlotPath,
  };
}

export type CandidateReviewDetailResult =
  | { ok: true; detail: CandidateReviewDetail }
  | { ok: false; errorCode: CandidateReviewErrorCode; error: string };

/**
 * 按合法稿号与正整数版号读取固定版本详情（经 workspace/candidates.ts 核验文件与索引）。
 * 不接受任意路径或匿名分享引用，不读原稿文件，不写盘、不调模型。
 */
export async function readCandidateReviewDetail(
  workspace: Workspace,
  project: NovelProject,
  id: unknown,
  version: unknown
): Promise<CandidateReviewDetailResult> {
  if (typeof id !== 'string' || !CANDIDATE_ID_RE.test(id)) {
    return { ok: false, errorCode: 'invalid', error: '候选稿编号格式不合法，只接受 6–16 位小写字母与数字。' };
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, errorCode: 'invalid', error: '候选稿版本号必须是正整数。' };
  }
  if (!(await project.isInitialized())) {
    return { ok: false, errorCode: 'notFound', error: '当前目录还不是小说工程。' };
  }

  let view;
  try {
    view = await readCandidateView({ workspace, project }, id);
  } catch (err) {
    return { ok: false, errorCode: 'io', error: describeError(err) };
  }

  if (!view) {
    return { ok: false, errorCode: 'notFound', error: noSuchCandidate(id) };
  }
  if (view.record.damaged !== undefined) {
    return { ok: false, errorCode: 'damaged', error: damagedCandidate(view.record) };
  }

  const index = view.record.index;
  const ver = versionOf(index, version);
  const cur = currentVersion(index);
  if (!ver) {
    return {
      ok: false,
      errorCode: 'notFound',
      error: `没有第 ${version} 版，当前最新为第 ${cur.n} 版。`,
    };
  }

  let text: string;
  try {
    text = await readCandidateText(project, view.record, version);
  } catch (err) {
    if (err instanceof CandidateError) {
      return { ok: false, errorCode: 'damaged', error: err.message };
    }
    return { ok: false, errorCode: 'io', error: describeError(err) };
  }

  const chaptersRoot = project.relPath(project.chaptersDir);
  const volume = isUnderRoot(index.base.relPath, chaptersRoot) ? volumeOf(index.base.relPath, chaptersRoot) : '';

  return {
    ok: true,
    detail: {
      id: index.id,
      no: index.base.no,
      title: index.base.title,
      volume,
      targetPath: index.base.relPath,
      mode: index.mode,
      state: index.state,
      status: view.status!,
      origin: view.origin!,
      baseHash: index.base.fileHash,
      version: ver.n,
      currentVersion: cur.n,
      isCurrent: ver.n === cur.n,
      text,
      textHash: ver.textHash,
      fileHash: ver.fileHash,
      words: ver.words,
      hasContent: candidateBody(index.base.relPath, text).length > 0,
      at: ver.at,
      ...(ver.by ? { by: ver.by } : {}),
      versions: [...index.versions]
        .sort((a, b) => b.n - a.n)
        .map((v) => ({
          n: v.n,
          op: v.op,
          at: v.at,
          ...(v.by ? { by: v.by } : {}),
          words: v.words,
          textHash: v.textHash,
        })),
      baseAvailable: index.mode !== 'new',
    },
  };
}

export type CandidateReviewComparisonResult =
  | { ok: true; comparison: CandidateReviewComparison }
  | { ok: false; errorCode: CandidateReviewErrorCode; error: string };

function parseComparisonSource(raw: unknown): CandidateComparisonSource | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const kind = (raw as { kind?: unknown }).kind;
  if (kind === 'base') {
    return { kind: 'base' };
  }
  if (kind === 'version') {
    const version = (raw as { version?: unknown }).version;
    if (typeof version === 'number' && Number.isInteger(version) && version >= 1) {
      return { kind: 'version', version };
    }
  }
  return undefined;
}

/**
 * 按需读取同稿对照文本（创建时原稿或同稿指定版本，经 `workspace/candidates.ts` 校验指纹）。
 * 不接受任意路径、匿名分享引用或前端正文；盲写稿仅在作者主动发起 `source.kind === 'base'` 时读原稿；不写盘、不调模型。
 */
export async function readCandidateReviewComparison(
  workspace: Workspace,
  project: NovelProject,
  id: unknown,
  targetVersion: unknown,
  rawSource: unknown
): Promise<CandidateReviewComparisonResult> {
  if (typeof id !== 'string' || !CANDIDATE_ID_RE.test(id)) {
    return { ok: false, errorCode: 'invalid', error: '候选稿编号格式不合法，只接受 6–16 位小写字母与数字。' };
  }
  if (typeof targetVersion !== 'number' || !Number.isInteger(targetVersion) || targetVersion < 1) {
    return { ok: false, errorCode: 'invalid', error: '所读候选稿版本号必须是正整数。' };
  }
  const source = parseComparisonSource(rawSource);
  if (!source) {
    return { ok: false, errorCode: 'invalid', error: '对比来源不合法，只支持原稿或同稿正整数版本号。' };
  }
  if (!(await project.isInitialized())) {
    return { ok: false, errorCode: 'notFound', error: '当前目录还不是小说工程。' };
  }

  let view;
  try {
    view = await readCandidateView({ workspace, project }, id);
  } catch (err) {
    return { ok: false, errorCode: 'io', error: describeError(err) };
  }

  if (!view) {
    return { ok: false, errorCode: 'notFound', error: noSuchCandidate(id) };
  }
  if (view.record.damaged !== undefined) {
    return { ok: false, errorCode: 'damaged', error: damagedCandidate(view.record) };
  }

  const index = view.record.index;
  const cur = currentVersion(index);
  const target = versionOf(index, targetVersion);
  if (!target) {
    return {
      ok: false,
      errorCode: 'notFound',
      error: `没有第 ${targetVersion} 版，当前最新为第 ${cur.n} 版。`,
    };
  }

  if (source.kind === 'base') {
    if (index.mode === 'new') {
      return { ok: false, errorCode: 'invalid', error: '新章候选稿没有创建时原稿可对比。' };
    }
    let compareText: string | undefined;
    try {
      compareText = await readCandidateBase(project, index);
    } catch (err) {
      if (err instanceof CandidateError) {
        return { ok: false, errorCode: 'damaged', error: err.message };
      }
      return { ok: false, errorCode: 'io', error: describeError(err) };
    }
    if (compareText === undefined) {
      return { ok: false, errorCode: 'invalid', error: '新章候选稿没有创建时原稿可对比。' };
    }
    return {
      ok: true,
      comparison: {
        id: index.id,
        targetVersion: target.n,
        source: { kind: 'base' },
        compareText,
        compareHash: index.base.fileHash,
        compareWords: countWords(candidateBody(index.base.relPath, compareText)),
        origin: view.origin!,
        mode: index.mode,
        compareAt: index.createdAt,
      },
    };
  }

  const srcVer = versionOf(index, source.version);
  if (!srcVer) {
    return {
      ok: false,
      errorCode: 'notFound',
      error: `没有第 ${source.version} 版，当前最新为第 ${cur.n} 版。`,
    };
  }
  let compareText: string;
  try {
    compareText = await readCandidateText(project, view.record, srcVer.n);
  } catch (err) {
    if (err instanceof CandidateError) {
      return { ok: false, errorCode: 'damaged', error: err.message };
    }
    return { ok: false, errorCode: 'io', error: describeError(err) };
  }
  return {
    ok: true,
    comparison: {
      id: index.id,
      targetVersion: target.n,
      source: { kind: 'version', version: srcVer.n },
      compareText,
      compareHash: srcVer.textHash,
      compareWords: srcVer.words,
      origin: view.origin!,
      mode: index.mode,
      compareAt: srcVer.at,
      ...(srcVer.by ? { compareBy: srcVer.by } : {}),
    },
  };
}
