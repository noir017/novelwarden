/**
 * 工程页的前端状态：折叠开合与最近一次收到的树。
 *
 * 展开/折叠**完全留在前端**，不进后端也不进推送——切一下折叠只需拿最近
 * 那份快照重画（`rerenderProject`），不必往后端要一次数据。
 */
import type { PlotStage, ProjectTree } from '../../protocol';

/**
 * 顶层分组默认展开；文件夹默认折叠——一进工程页就摊开整棵树反而看不清。
 * 放在模块级，重渲染后不会把用户折叠的东西又展开。
 *
 * `plots` 必须在这里：它是流水线在工程页上的落点，默认折叠等于一进来
 * 什么都看不见。分组 id 与 index.ts 里 `buildGroup` 的第一个参数一一对应，
 * 漏一个不会报错，只会静默收起来。
 */
export const openGroups: Record<string, boolean> = {
  architecture: true,
  book: true,
  review: true,
  plots: true,
  characters: true,
  cast: true,
  lore: true,
  loreThin: true,
  loreUnfiled: true,
  meta: true,
  threads: true,
  timeline: true,
};

/** 展开着的文件夹（relPath 集合）。 */
export const openFolders = new Set<string>();

/**
 * 「章节」页签上**折起来的**卷（卷目录的 relPath 集合）。与文件夹相反，卷默认展开：章节页签一进来就是要看章，
 * 卷都折着等于什么都看不见。
 */
export const foldedVolumes = new Set<string>();

/**
 * 设定名录的两样前端状态，与折叠开合同一个待遇：只在前端，不进后端，重推树不清。
 *
 * - `filter`：「设定」组标题旁筛选框里的字。文件一变后端就整棵重推，筛选串要是跟着树走，
 *   作者正筛着、旁边保存了一章，筛出来的东西就没了。
 * - `showAllUnfiled`：「出现过 · 未建条目」点过「显示全部」。同样的理由：点开之后每次重推都缩回
 *   前 30 个，等于这颗按钮白点。
 *
 * 用一个对象而不是两个 `export let`：别的模块改不了导入进来的 let 绑定。
 */
export const loreView = { filter: '', showAllUnfiled: false };

/** 章节列表同步状态筛选口径：空串为全部，其余直接沿用工程现有的 `PlotStage`。 */
export type ChapterStageFilter = '' | PlotStage;

/**
 * 章节列表筛选的前端状态（GH-8）：只在前端，不进后端，打开章节再返回、保存或同步重推树均保留。
 *
 * - `volume`：`null` 表示全部卷，`''` 表示「未分卷」，非空字符串为卷名（`VolumeView.name`）。
 * - `query`：按章号或标题筛选的原始输入串。
 * - `stage`：同步状态筛选（`''` 全部 / `'empty'` 未写正文 / `'unsynced'` 待同步 / `'synced'` 已同步）。
 */
export const chapterView = {
  volume: null as string | null,
  query: '',
  stage: '' as ChapterStageFilter,
};

/** 需核对汇总的前端展开状态（GH-9）：只在前端，重推树不收起。 */
export const reviewView = {
  expanded: false,
};

/**
 * 「时间线」组各段的折叠（2026-10-24 重做）：最后一段默认展开、其余默认收起（⚑9），作者点过的记在这里——默认收起的点开了进 `open`，
 * 默认展开的（最后一段）折起来进 `closed`。同折叠开合，只在前端。
 */
export const timelineFolds = { open: new Set<string>(), closed: new Set<string>() };

/** 最近一次收到的树。折叠时拿它重画即可。 */
export let lastTree: ProjectTree | null = null;

export function setLastTree(tree: ProjectTree): void {
  lastTree = tree;
}

/** 每层缩进 14px，第 0 层与改造前的行保持同样的左内边距。 */
export function indentOf(depth: number): number {
  return 16 + depth * 14;
}
