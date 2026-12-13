/**
 * 工程简报：给外部 agent 的纯客观工程快照。
 *
 * ```
 * # 当前工程
 * 《青云志》· 已写 99 章 · 31.2 万字（计划 300 章）
 * 当前目标：第 100 章（plot:100）
 * 待同步：第 98、99 章（正文未同步或同步后改过）
 * 提醒：第 12、13 章的上游产物改过（⟳）
 * ```
 *
 * 只报客观事实（书名、进度、当前目标、待同步章、上游变更、节奏提醒、待处理批注），
 * 不由状态机推导「下一步」去指挥外部 agent。
 *
 * 只用对象名说话（MCP 领域抽象设计稿 3.4）：不报元数据目录，当前目标与待处理批注写成 `plot:N`、`chapter:N`、`character:名`……
 * 换不成对象名的文件（对象以外的文件、同号多份正文）给路径，`annotations open target=` 两样都认。
 *
 * MCP server 把它贴在工具结果末尾，变了才贴（[mcp/server.ts](../mcp/server.ts)）。
 */
import type { NovelProject } from '../model/project';
import { basename } from 'node:path';
import {
  CreationTarget,
  chapterLabel,
  describeRhythmIssue,
  plotOfTarget,
} from '../model/pipeline';
import { parsePlotFileName } from '../model/plotFile';
import { parseChapterFileName } from '../model/chapterFile';
import { buildPipelineIndex, buildPlotPipeline } from './pipeline';
import type { PipelineIndex, PlotPipeline } from './pipeline';
import { rhythmOf } from './threads';
import { annotatedRefOf, listAnnotationFiles } from './annotations';

/** 清单最多点名几章，超了写「等 N 章」。 */
export const STALE_LIST_LIMIT = 5;

/**
 * 拼一份纯客观的「现在这本书是什么状态」。
 *
 * 代价是一次 `buildPipelineIndex`，与工程页刷新同一趟活。MCP 每次工具调用之后
 * 都现算一份：作者可能正在另一个窗口里改文件——照着一份旧快照往下走，比多读一次
 * 盘糟得多。
 */
export async function buildStateBrief(
  project: NovelProject,
  target?: CreationTarget
): Promise<string> {
  const index = await buildPipelineIndex(project);
  const { rows, chapters, manifest, config } = index;

  const written = chapters.filter((c) => c.wordCount > 0);
  const words = written.reduce((sum, c) => sum + c.wordCount, 0);
  const lines: string[] = ['# 当前工程'];
  lines.push(
    `《${manifest.title || '未命名'}》· 已写 ${written.length} 章 · ${formatWords(words)}` +
      (config.totalChapters ? `（计划 ${config.totalChapters} 章）` : '')
  );

  const current = target ? await findPipeline(project, index, target) : undefined;
  if (current) {
    // 章号就在手上，不必换算：有细纲（或连正文也还没有）指细纲，只有正文的老工程指正文。
    const obj = current.plot.exists || !current.chapter.exists ? 'plot' : 'chapter';
    lines.push(`当前目标：${chapterLabel(current.no, current.title)}（${obj}:${current.no}）`);
  } else if (target) {
    const line = currentTargetLine(target);
    if (line) {
      lines.push(line);
    }
  }

  const unsynced = rows.filter((p) => p.chapter.exists && p.chapter.words > 0 && p.summary.stale);
  if (unsynced.length > 0) {
    const named = unsynced.slice(0, STALE_LIST_LIMIT).map((p) => `第 ${p.no} 章`).join('、');
    const rest = unsynced.length > STALE_LIST_LIMIT ? `等 ${unsynced.length} 章` : '';
    lines.push(`待同步：${named}${rest}（尚未同步或同步后正文改过）`);
  }

  const stale = rows.filter((p) => p.plot.upstreamStale || p.chapter.upstreamStale);
  if (stale.length > 0) {
    const named = stale.slice(0, STALE_LIST_LIMIT).map((p) => `第 ${p.no} 章`).join('、');
    const rest = stale.length > STALE_LIST_LIMIT ? `等 ${stale.length} 章` : '';
    lines.push(`提醒：${named}${rest}的上游产物改过，现有内容可能已经对不上（⟳）`);
  }
  // 节奏体检（2026-11-27）：与工程页同一份、同一句。外部 agent 是调度者，只让它知道，不让它自己去重排（设计稿「原则」）。
  const rhythm = rhythmOf(project, index.plots, chapters);
  if (rhythm.length > 0) {
    const named = rhythm.slice(0, STALE_LIST_LIMIT).map(describeRhythmIssue).join('；');
    const rest = rhythm.length > STALE_LIST_LIMIT ? `；等 ${rhythm.length} 处` : '';
    lines.push(`节奏提醒（交给作者判断，不要为它自己重排细纲）：${named}${rest}`);
  }
  // 批注：只报待处理的数目与在哪几份上，内容由 agent 自己 `annotations open` 去看。
  const annotated = (await listAnnotationFiles(project))
    .map((f) => ({ target: f.target, open: f.items.filter((i) => i.status === 'open').length }))
    .filter((f) => f.open > 0);
  if (annotated.length > 0) {
    const total = annotated.reduce((n, f) => n + f.open, 0);
    // 与 `annotations list / open` 首行同一个对象名（同号多份正文、孤儿细纲、被批文件已删的退回路径）。
    const named = (
      await Promise.all(
        annotated.slice(0, STALE_LIST_LIMIT).map(async (f) => `${await annotatedRefOf(project, f.target)}（${f.open}）`)
      )
    ).join('、');
    const rest = annotated.length > STALE_LIST_LIMIT ? `等 ${annotated.length} 份` : '';
    lines.push(`待处理批注 ${total} 条：${named}${rest}（annotations open target=… 看带标记的全文）`);
  }
  return lines.join('\n');
}

/** 不在某一章上时「当前目标」那一行：架构、大纲，或者一条设定（展开，完善设定 2026-10-19，带上它的路径）。 */
function currentTargetLine(target: CreationTarget): string | undefined {
  return target.kind === 'book' ? '当前目标：全书（自由讨论）' : undefined;
}

/**
 * target → 那一章的流水线。**按章号认**（细纲号 = 章号），与 `selectPlot` 同一条判据：
 * target 里记的可能是一份还不存在的细纲（点了「拆细纲 / 写第 N 章细纲」之后会话里的
 * 就是这种），也可能是章节路径。
 *
 * 索引里只有「有细纲或正文文件」的章号。**不在索引里的章也要给一份空壳**——与
 * `buildPlotPipelineView` 同一条路：否则作者刚点了主按钮、会话落在第 2 章那份还不存在的
 * 细纲上，界面说「写第 2 章细纲」，agent 这里却说「还没选定某一章」（第 20 条）。
 */
async function findPipeline(
  project: NovelProject,
  index: PipelineIndex,
  target: CreationTarget
): Promise<PlotPipeline | undefined> {
  const rel = plotOfTarget(target);
  if (!rel) {
    return undefined;
  }
  const no = parsePlotFileName(basename(rel))?.no ?? parseChapterFileName(basename(rel))?.order;
  if (no === undefined) {
    return undefined;
  }
  return (
    index.byNo.get(no) ??
    buildPlotPipeline(project, { no }, { config: index.config, chapters: index.chapters })
  );
}

function formatWords(words: number): string {
  return words >= 10000 ? `${(words / 10000).toFixed(1)} 万字` : `${words} 字`;
}
