/**
 * 工程页的五个页签：概览 / 章节 / 角色 / 设定 / 叙事线。
 *
 * 从前一页从上到下摊着故事架构、章节、角色、设定……几百行，找一个区要翻很久。章节、角色、设定
 * 各占一页，其余（故事架构、文风与摘要、定稿进度横幅）留在「概览」。叙事线（叙事线重做第 8 个提交）同一个思路
 * 单占一页、排在设定后面：一条线一行，从前「文风与摘要」组里那一行计数删了。
 *
 * 五页的内容每次都全画（`index.ts` 把各组装进各自的 `.project-panel`），切页签只换哪一块露出来——
 * 不重画、不往后端要数据；分组的右键菜单、三只浮窗挂在 `#projectBody` 上的事件委托都照旧。
 * 当前页签与折叠开合同一个待遇：只在前端，重推树不换页。
 *
 * 五页共用 `#projectBody` 这一个滚动容器（它不随重画换掉，重推树时滚动位置才留得住），
 * 所以各页滚到哪由这里记：滚的时候记下，切回来放回去。
 *
 * 工程页整页藏着（宽屏停在「文件」页、侧栏收起，平板抽屉收着）时读 scrollTop 得 0、写进去不作数，再露出来浏览器还回去的
 * 是藏起来之前那一页的偏移：所以只在排着版时记，藏着时切的页等露出来（这一下点击把侧栏打开之后）再放。
 */
import { el as mk } from '../../dom';
import { el } from '../refs';
import { revealCurrentChapter } from './current';

export type ProjectTab = 'overview' | 'chapters' | 'characters' | 'lore' | 'threads';

const TABS: readonly ProjectTab[] = ['overview', 'chapters', 'characters', 'lore', 'threads'];

/** 各页的名字（活动栏形态下标题栏上写当前那一页）。 */
export const PROJECT_TAB_LABEL: Record<ProjectTab, string> = {
  overview: '概览',
  chapters: '章节',
  characters: '角色',
  lore: '设定',
  threads: '叙事线',
};

let current: ProjectTab = 'overview';
const scrollOf: Partial<Record<ProjectTab, number>> = {};
/** 换了页、还没把那一页的位置放回去（切的时候工程页藏着）。 */
let restorePending = false;
const listeners: ((tab: ProjectTab) => void)[] = [];

/** 排着版才算数；换了页还没放回去时，滚动事件是浏览器还回来的上一页的偏移，不记。 */
function rememberScroll(): void {
  if (el.projectBody.clientHeight > 0 && !restorePending) {
    scrollOf[current] = el.projectBody.scrollTop;
  }
}

/** 主动同步当前页的滚动位置（如清空章节筛选并恢复列表位置后）。 */
export function rememberCurrentScroll(): void {
  rememberScroll();
}

/** 读取某页最近记下的滚动位置（工程页暂时藏着时兜底用）。 */
export function savedTabScroll(tab: ProjectTab): number {
  return scrollOf[tab] ?? 0;
}

function restoreScroll(): void {
  if (restorePending && el.projectBody.clientHeight > 0) {
    restorePending = false;
    el.projectBody.scrollTop = scrollOf[current] ?? 0;
  }
}

/**
 * 子页签摆在宿主的活动栏上（独立版工作台，`panes.ts` 的 `projectNav`）：工程页没有自己的页签条，
 * 也没有「概览」一页——那几行并进章节、角色、设定各页顶上（`index.ts`）。
 */
export function projectTabsInNav(): boolean {
  return !!document.getElementById('pane-project')?.dataset.projectNav;
}

export function currentProjectTab(): ProjectTab {
  return current;
}

/** 当前子页签变了（活动栏据此换亮哪一颗）。 */
export function onProjectTabChange(fn: (tab: ProjectTab) => void): void {
  listeners.push(fn);
}

/** 一页的容器。按当前页签决定露不露，整页重画之后不用再同步一遍。 */
export function buildPanel(tab: ProjectTab): HTMLElement {
  const panel = mk('div', 'project-panel');
  panel.dataset.projectPanel = tab;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', `projectTab-${tab}`);
  panel.hidden = tab !== current;
  return panel;
}

/**
 * 切到某一页，放回那一页上次的位置。本来就在这一页（手机底栏再点「章节」、活动栏点回亮着的那一颗）不碰滚动——
 * 从前这时也「放回」，没记过就是 0，手机上从正文回到章节页，列表一下子跳回最顶上。
 */
export function showProjectTab(tab: ProjectTab, focus = false): void {
  // 活动栏形态没有「概览」：要它的地方落到「章节」（那几行在章节页顶上的「全书」组里）。
  if (tab === 'overview' && projectTabsInNav()) {
    tab = 'chapters';
  }
  if (tab !== current) {
    rememberScroll();
    current = tab;
    restorePending = true;
  }
  for (const btn of el.projectTabs.querySelectorAll<HTMLButtonElement>('[data-project-tab]')) {
    const active = btn.dataset.projectTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    if (active && focus) {
      btn.focus();
    }
  }
  for (const panel of el.projectBody.querySelectorAll<HTMLElement>('[data-project-panel]')) {
    panel.hidden = panel.dataset.projectPanel !== tab;
  }
  restoreScroll();
  // 这一下点击多半还要把侧栏 / 抽屉打开：排上版之后再放一次；列表藏着时编辑器换过章的，顺带补滚到那一章（current.ts）。
  setTimeout(() => {
    restoreScroll();
    if (current === 'chapters') {
      revealCurrentChapter();
    }
  }, 0);
  const title = document.getElementById('projectTitle');
  if (title) {
    title.textContent = PROJECT_TAB_LABEL[tab];
  }
  for (const fn of listeners) {
    fn(tab);
  }
}

/** 点页签切页；左右方向键、Home / End 在页签之间走（同设置页的分类页签）。 */
export function installProjectTabs(): void {
  if (projectTabsInNav()) {
    current = 'chapters';
  }
  el.projectBody.addEventListener('scroll', rememberScroll, { passive: true });
  for (const btn of el.projectTabs.querySelectorAll<HTMLButtonElement>('[data-project-tab]')) {
    const tab = btn.dataset.projectTab as ProjectTab;
    btn.addEventListener('click', () => showProjectTab(tab));
    btn.addEventListener('keydown', (e) => {
      const i = TABS.indexOf(tab);
      let next = i;
      if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
      if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
      if (e.key === 'Home') next = 0;
      if (e.key === 'End') next = TABS.length - 1;
      if (next !== i) {
        e.preventDefault();
        showProjectTab(TABS[next], true);
      }
    });
  }
}
