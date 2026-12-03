import { takeLast, type ContextLimits } from '../../model/contextDetail';
import { plotOfTarget, CreationTarget } from '../../model/pipeline';
import { Plot, isPlotFilled, parsePlotFileName } from '../../model/plotFile';
import { NovelProject } from '../../model/project';
import { Chapter } from '../../model/types';
import { BuildRequest, LayerId, LayerSpec } from '../types';
import { basename } from 'node:path';

/**
 * 写正文时往后看几章的细纲（边界）：按章号滚动带后 2–3 章细纲边界。
 */
export const PLOT_AHEAD = 3;
export const AHEAD_PLOTS = PLOT_AHEAD;

export interface ChapterRef {
  no: number;
  title: string;
  plot?: Plot;
  chapter?: Chapter;
}

export interface ChapterText {
  relPath: string;
  text: string;
  wordCount: number;
  contentHash: string;
}

export interface Focus {
  target: CreationTarget;
  plot?: Plot;
  no: number;
  range?: { from: number; to: number };
  previous: ChapterRef[];
  prevPlots: ChapterRef[];
  aheadPlots: ChapterRef[];
  chapter?: Chapter;
}

export async function resolveFocus(
  project: NovelProject,
  request: BuildRequest,
  recipe: LayerSpec[],
  limits: Pick<ContextLimits, 'prevPlots'>
): Promise<Focus> {
  const wants = (id: LayerId): boolean => recipe.some((s) => s.layer === id);
  const target = request.target;
  const [plots, chapters] = await Promise.all([project.listPlots(), project.listChapters()]);

  const nos = [...new Set([...chapters.map((c) => c.order), ...plots.map((p) => p.no)])];
  const all: ChapterRef[] = nos
    .map((n) => {
      const chapter = chapters.find((c) => c.order === n);
      const plot = project.plotFor(n, plots, chapters);
      return { no: n, title: plot?.title || chapter?.title || '', ...(plot ? { plot } : {}), ...(chapter ? { chapter } : {}) };
    })
    .sort((a, b) => a.no - b.no);

  const plotRelPath = plotOfTarget(target);
  const plot = plotRelPath ? await project.resolvePlot(plotRelPath) : undefined;

  const no =
    target.kind === 'book'
      ? Number.POSITIVE_INFINITY
      : (plot?.no ??
        (plotRelPath ? parsePlotFileName(basename(plotRelPath))?.no : undefined) ??
        request.targetNo ??
        Number.POSITIVE_INFINITY);
  const previous = all.filter((c) => c.no < no);
  const following = Number.isFinite(no) ? all.filter((c) => c.no > no) : [];

  return {
    target,
    plot,
    no,
    ...(Number.isFinite(no) ? { range: { from: no, to: no } } : {}),
    previous,
    prevPlots: wants('plotPrev') ? takeLast(previous.filter((c) => c.plot), limits.prevPlots) : [],
    aheadPlots: wants('plotAhead')
      ? following.filter((c) => c.no <= no + PLOT_AHEAD && c.plot && isPlotFilled(c.plot.sections))
      : [],
    chapter: Number.isFinite(no) ? all.find((c) => c.no === no)?.chapter : undefined,
  };
}

export async function readChapterText(
  project: NovelProject,
  ref: ChapterRef
): Promise<ChapterText | undefined> {
  if (!ref.chapter) {
    return undefined;
  }
  const text = await project.readChapterText(ref.chapter);
  return text.trim()
    ? {
        relPath: ref.chapter.relPath,
        text,
        wordCount: ref.chapter.wordCount,
        contentHash: ref.chapter.contentHash,
      }
    : undefined;
}

export async function readPrevManuscript(
  project: NovelProject,
  focus: Focus
): Promise<ChapterText | undefined> {
  const prev = focus.previous[focus.previous.length - 1];
  return prev ? readChapterText(project, prev) : undefined;
}
