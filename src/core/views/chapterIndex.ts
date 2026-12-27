/**
 * 内置编辑器的章节索引（`chapterIndex` 消息）：章节条与上一章 / 下一章要的那几个字段。
 *
 * 与工程树里章节那一行（`ProjectPlotNode`）**由同一个函数算**——`projectView.ts` 在它上面再加定稿、
 * 草稿、⟳ 那几项。两处各写一份的话，章节条上说的「待定稿 · 2980 / 3000 字」迟早会与工程页对不上。
 *
 * 数据来自流水线索引（`buildPipelineIndex`）：controller 每次 `pushState` 构建 `ViewState` 时本来就要
 * 跑这一趟（目标下拉框），章节索引只是从同一份 rows 里多投影几个字段，不多读一次盘。
 */
import { chapterLabel } from '../model/pipeline';
import type { ChapterIndexEntry } from '../protocol';
import type { PlotPipeline } from './pipeline';
import { volumeOf } from './quickOpen';

export interface ChapterIndexOptions {
  /** 正文路径 → 草稿该在的位置（`Project.draftRelPathFor`，纯推导、不读盘）。 */
  draftOf?: (chapterRelPath: string) => string | undefined;
  /** 章节根目录（用于归属分卷，直接放在根下为空串）。 */
  chaptersRoot?: string;
  /** 细纲根目录（无正文时按细纲路径归属分卷）。 */
  plotsRoot?: string;
}

function resolveOptions(
  opts?: ChapterIndexOptions | ((chapterRelPath: string) => string | undefined)
): ChapterIndexOptions {
  return typeof opts === 'function' ? { draftOf: opts } : opts ?? {};
}

/**
 * 一章的那一行。`draftOf`：正文路径 → 草稿该在的位置（`Project.draftRelPathFor`，纯推导、不读盘）；不给就不带 `draftPath`。
 */
export function chapterIndexEntryOf(
  p: PlotPipeline,
  opts?: ChapterIndexOptions | ((chapterRelPath: string) => string | undefined)
): ChapterIndexEntry {
  const { draftOf, chaptersRoot, plotsRoot } = resolveOptions(opts);
  const chapterPath = p.chapter.relPath;
  const volume = (
    chapterPath
      ? chaptersRoot
        ? volumeOf(chapterPath, chaptersRoot)
        : ''
      : plotsRoot
        ? volumeOf(p.plot.relPath, plotsRoot)
        : ''
  ).split('/')[0];
  const entry: ChapterIndexEntry = {
    no: p.no,
    label: chapterLabel(p.no, p.title),
    title: p.title,
    volume,
    relPath: chapterPath || p.plot.relPath,
    plotPath: p.plot.relPath,
    plotExists: p.plot.exists,
    chapterPath,
    wordCount: p.chapter.words,
    targetWords: p.chapter.targetWords,
    stage: p.stage,
  };
  const draftPath = chapterPath && draftOf ? draftOf(chapterPath) : undefined;
  if (draftPath) {
    entry.draftPath = draftPath;
  }
  return entry;
}

/** 全书的章节索引，按章号升序（流水线索引本来就是升序）。 */
export function chapterIndexOf(
  rows: readonly PlotPipeline[],
  opts?: ChapterIndexOptions | ((chapterRelPath: string) => string | undefined)
): ChapterIndexEntry[] {
  return rows.map((p) => chapterIndexEntryOf(p, opts));
}
