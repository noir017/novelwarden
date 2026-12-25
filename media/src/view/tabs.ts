/**
 * 页签切换。
 *
 * 插件形态是顶部一排文字页签，独立版是左侧竖排图标活动栏——同一份 DOM，
 * 由 standalone.css 重排（见 media/README.md 的「两形态隔离」）。独立版工作台把各页分装在几栏里，
 * 一栏里的页互斥、栏与栏之间同时看得见；哪一栏开着、活动栏亮哪颗由 `layout.ts` 经 {@link setTabLayout} 接手。
 */
import { closestFrom } from '../dom';
import { registeredMediaAddons } from '../addons';
import type { Tab } from '../protocol';
import { avoidSoftKeyboard } from '../touch';
import { clearUnseenErrors } from './logs';
import { el } from './refs';
import { vscode } from './store';

/**
 * 布局外壳的钩子（独立版工作台装，`layout.ts`）：一页露出来之后把它所在的那一栏打开、活动栏上的子页签亮哪一颗、
 * 点活动栏的一项做什么。插件形态没人装，一切照旧。
 */
export interface TabLayout {
  /** 某一页刚露出来（`showTab` 末尾）。 */
  shown(tab: string): void;
  /** 活动栏 / 标签栏上这一颗该不该亮；不管就返回 `undefined`（亮不亮只看那一页是不是 active）。 */
  buttonActive?(btn: HTMLElement, tab: string): boolean | undefined;
  /** 作者点了活动栏上的一项；接手了就返回 true。 */
  click?(btn: HTMLElement, tab: string): boolean;
}

let layout: TabLayout | undefined;

export function setTabLayout(hook: TabLayout): void {
  layout = hook;
}

/**
 * 与这一页互斥的那几页：同一个容器里的 `.pane`。插件形态全部 pane 都是 body 的子节点，于是照旧是全部；
 * 独立版工作台把它们分装在左侧栏、右侧对话栏、底部面板与会话下拉里，各栏各自只露一页。
 */
function panesBeside(target: Element | null): Element[] {
  const all = [...document.querySelectorAll('.pane')];
  const scope = target?.parentElement;
  return scope ? all.filter((p) => p.parentElement === scope) : all;
}

export function showTab(tab: string): void {
  const target = document.getElementById(`pane-${tab}`);
  for (const pane of panesBeside(target)) {
    pane.classList.toggle('active', pane === target);
  }
  syncTabButtons();
  // 手机上不顺手聚焦（一聚焦就弹软键盘盖住半屏，见 touch.ts 的 avoidSoftKeyboard）。
  if (tab === 'chat' && !avoidSoftKeyboard()) {
    el.input.focus();
  }
  for (const addon of registeredMediaAddons()) {
    addon.onTabShown?.(tab);
  }
  layout?.shown(tab);
  if (tab === 'logs' && isTabActive('logs')) {
    // 看过了就把红点收掉。
    clearUnseenErrors();
  }
}

/** 活动栏 / 标签栏上哪几颗亮：那一页是 active 的（布局外壳再细分，见 {@link TabLayout.buttonActive}）。 */
export function syncTabButtons(): void {
  for (const btn of el.tabbar.querySelectorAll<HTMLElement>('.tab')) {
    const tab = btn.dataset.tab;
    const on = !!tab && !!document.getElementById(`pane-${tab}`)?.classList.contains('active');
    btn.classList.toggle('active', on && (layout?.buttonActive?.(btn, tab!) ?? true));
  }
}

/**
 * 作者要看侧栏的某一页（点页签、「更多」里挑一页、编辑器里「在文件页中定位」「历史」）：切过去并告诉后端。
 * 窄屏上编辑区是盖在侧栏上的一层，先把它收下去（宽屏上这个类不起作用）。
 * 后端推来的 `tab` 不走这里：断线重连时它会把当前页签再推一遍，不该把作者正看着的编辑区收掉。
 */
export function revealTab(tab: Tab): void {
  document.body.classList.remove('editor-open');
  if (!isTabActive(tab)) {
    // 先说切到哪一页（理由见 layout.ts 的 click）。
    vscode.postMessage({ type: 'switchTab', tab });
    showTab(tab);
  }
}

/**
 * 某个页签当前是不是激活的、看得见。日志红点靠它判断「用户看没看见」。
 * 收起来的那一栏（独立版工作台收起的对话栏、底部面板、没开的设置标签）里的页不算。
 */
export function isTabActive(tab: string): boolean {
  const pane = document.getElementById(`pane-${tab}`);
  return !!pane?.classList.contains('active') && !pane.closest('.hidden, [hidden]');
}

export function installTabs(): void {
  // 编辑器里「在文件页中定位」、点面包屑的目录段：切到「文件」页（展开、高亮那一行是资源管理器自己的事）。
  // 插件里没有这一页，什么都不做。
  window.addEventListener('nf-reveal-in-files', () => {
    if (document.getElementById('pane-files')) {
      revealTab('files');
    }
  });

  // 编辑器工具栏「历史」、「文件 → 历史版本…」：切到「版本」页（内容是 editor.js 画的）。插件里没有这一页。
  window.addEventListener('nf-show-versions', () => {
    if (document.getElementById('pane-versions')) {
      revealTab('versions');
    }
  });

  // 窄屏底栏的「正文」「更多」没有 data-tab，归 mobileNav.ts。
  el.tabbar.addEventListener('click', (e) => {
    const btn = closestFrom<HTMLElement>(e.target, '.tab');
    if (!btn?.dataset.tab) {
      return;
    }
    document.body.classList.remove('editor-open');
    if (layout?.click?.(btn, btn.dataset.tab)) {
      return;
    }
    showTab(btn.dataset.tab);
    vscode.postMessage({ type: 'switchTab', tab: btn.dataset.tab as Tab });
  });
}
