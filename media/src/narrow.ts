/**
 * 页面宽度的三档（设计稿「宽度」表，与 `css/standalone/narrow.css` 同一组界）：
 * - 宽屏（≥ 1024px）：完整工作台，左侧栏、编辑区（可并排两块）、右侧对话栏同时摆着；
 * - 平板（640–1023px）：活动栏还在，左侧栏与对话栏成了盖在编辑区上的抽屉，编辑区只有一块；
 * - 手机（< 640px）：顶栏 + 底栏，章节、资料、正文、对话、更多各占一整页，编辑区是盖上来的一层。
 * 按视口宽度认，不看是不是触屏——桌面上把窗口拖窄（或分屏）也是这几套；平板横屏可以是宽屏 + 触屏。
 */
import type { InMessage } from './protocol';

/** 手机那一档的上界（含）。CSS 里写 `(max-width: 639px)`。 */
export const PHONE_MAX_WIDTH = 639;
/** 平板那一档的上界（含）。CSS 里写 `(max-width: 1023px)`。 */
export const COMPACT_MAX_WIDTH = 1023;

/** 手机：顶栏 + 底栏，编辑区是盖上来的一层（底栏「正文」翻它上来）。 */
export function phoneScreen(): boolean {
  return window.innerWidth <= PHONE_MAX_WIDTH;
}

/** 平板或手机：编辑区只有一块（不并排），左右两栏不常驻（平板是抽屉，手机是整页）。 */
export function compactScreen(): boolean {
  return window.innerWidth <= COMPACT_MAX_WIDTH;
}

/** 平板：左侧栏、对话栏是抽屉。 */
export function tabletScreen(): boolean {
  return compactScreen() && !phoneScreen();
}

/**
 * 「打开这一章」：后端按宿主能力开正文、再把细纲（或草稿）并排开在第二块。
 *
 * - 平板、手机上没有第二块，并排的那份只能开进同一块，而工程页单击开的是临时标签——细纲一到就把正文那个临时标签顶掉了，
 *   作者点的是正文、看到的是细纲。所以这两档上不要并排的那份。
 * - 有内置编辑器的工作台（独立版，2026-12-14 P2）**宽屏上也只开正文**：细纲在标题栏「正文｜细纲｜草稿」里同一个标签换着看，
 *   要并排点「⋯ → 并排打开细纲」。认的是能力（页面上有 `#wbEditor`），不问是哪个壳；插件形态照旧并排。
 */
export function openChapterMessage(plotRelPath: string, preview?: boolean): InMessage {
  const single = compactScreen() || !!document.getElementById('wbEditor');
  return { type: 'openChapter', plotRelPath, ...(preview ? { preview: true } : {}), ...(single ? { beside: false } : {}) };
}
