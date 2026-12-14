/**
 * 平板与手机（`../narrow.ts`）的导航：手机底栏的几颗导航键、返回键、软键盘。
 *
 * ## 手机底栏
 *
 * 活动栏在手机上是底栏，只露「章节 · 资料 · 正文 · 对话 · 更多」五颗（样式在 narrow.css）：
 * - 「章节」是工程页的那个子页签（`data-tab`，`tabs.ts` 与 `layout.ts` 照常切）；
 * - 「资料」：工程页的角色 / 设定 / 叙事线（上次看的那一段，顶栏下面一行三段切换，`phoneBar.ts`）；
 * - 「正文」：把编辑区那层翻上来（`body.editor-open`）；
 * - 「对话」：对话栏盖上来（`body.narrow-chat`）；
 * - 「更多」：一页分组列表（`body.phone-more`，内容由 `phoneBar.ts` 画）。
 * 后四颗没有 `data-tab`（`data-nav`），页签切换（`tabs.ts`）不认它们，宽屏、平板上不显示。
 * 软键盘弹着、正在打字时底栏让出来（body 挂 `kb-open`）：键盘上面本来就只剩半屏。
 *
 * ## 返回键
 *
 * 手机、平板上按返回，先一层层收：最上面的菜单 / 底部面板 / 弹窗 / 浮窗 → 平板的抽屉、手机的日志与编辑区那层 → 都收完了才离开页面
 * （浏览器）或弹壳的菜单（Android）。
 * - 浏览器：开着几层就在历史里压几条（`history.state.nfLayer` 记第几层），按返回退一条、页面收一层；
 *   不是按返回收掉的（点了外面、点了底栏）就自己退掉多出来的那几条。只在平板、手机上压。
 *   Chromium 会跳过页面在作者碰它之前压的条目（返回键一下就离开了页面），所以作者没碰过页面时不压，碰过之后补上。
 * - Android 壳：返回键不经网页历史，壳先问 `window.nfBack()`——收掉了一层返回 true，没什么可收的返回 false、壳再弹自己的菜单。
 */
import { closestFrom } from '../dom';
import type { Tab } from '../protocol';
import { compactScreen, phoneScreen } from '../narrow';
import { closeDrawer, drawerOpen, panelOpen, setChatOpen, setPanelOpen } from './layout';
import { LAYERS, overlayShown, topOverlay } from './layers';
import { el } from './refs';
import { isTabActive, revealTab } from './tabs';
import { currentProjectTab, showProjectTab } from './project/tabs';
import type { ProjectTab } from './project/tabs';

/** 「资料」那一页的三段（工程页的子页签）。 */
export const LIBRARY_TABS: readonly ProjectTab[] = ['characters', 'lore', 'threads'];
/** 「资料」上次看的是哪一段（换到「章节」再回来接着看它）。 */
let libraryTab: ProjectTab = 'characters';

function editorOpen(): boolean {
  return document.body.classList.contains('editor-open');
}

/** 手机上盖在底子上的那几层（编辑区、对话、更多）都翻下去，露出左侧栏那一页。 */
function uncover(): void {
  document.body.classList.remove('editor-open', 'narrow-chat', 'phone-more');
}

/** 手机上的「资料」：工程页切到角色 / 设定 / 叙事线那一段（`tab` 不给就是上次那一段）。 */
export function showLibrary(tab?: ProjectTab): void {
  if (tab) {
    libraryTab = tab;
  } else if (LIBRARY_TABS.includes(currentProjectTab())) {
    libraryTab = currentProjectTab();
  }
  uncover();
  showProjectTab(libraryTab);
  revealTab('project');
}

/** 手机上的「更多」：一页分组列表（`phoneBar.ts` 画）。 */
export function showMorePage(): void {
  document.body.classList.remove('editor-open', 'narrow-chat');
  document.body.classList.add('phone-more');
}

/** 收掉最上面一层；没什么可收的返回 false。 */
function closeTopLayer(): boolean {
  const overlay = topOverlay();
  if (overlay) {
    // 焦点在它里面（弹窗里的输入框）就从焦点那儿按：有的只在自己的输入框上认 Esc。不在就按在它身上，冒泡到 document。
    const focused = document.activeElement;
    const at = focused instanceof HTMLElement && overlay.contains(focused) ? focused : overlay;
    at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    if (overlayShown(overlay)) {
      // 浮窗之类不认 Esc 的：点一下外面就收。
      document.body.click();
    }
    return true;
  }
  if (phoneScreen() && panelOpen()) {
    // 手机上日志是盖满一屏的一层（宽屏、平板上它在编辑区下面，不算一层）。
    setPanelOpen(false);
    return true;
  }
  if (closeDrawer()) {
    return true;
  }
  if (phoneScreen() && editorOpen()) {
    document.body.classList.remove('editor-open');
    return true;
  }
  return false;
}

/** 这一刻该在历史里压着几层。宽屏上一层都不压（编辑区常驻，返回键照浏览器原来的意思）。 */
function wantedDepth(): number {
  if (!compactScreen()) {
    return 0;
  }
  const phone = phoneScreen();
  return (
    (phone && editorOpen() ? 1 : 0) + (phone && panelOpen() ? 1 : 0) + (drawerOpen() ? 1 : 0) + (topOverlay(LAYERS) ? 1 : 0)
  );
}

function currentDepth(): number {
  const state = history.state as { nfLayer?: unknown } | null;
  return typeof state?.nfLayer === 'number' ? state.nfLayer : 0;
}

/** 作者碰过页面没有。没有这个接口的环境当碰过。 */
function userActivated(): boolean {
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return activation ? activation.hasBeenActive : true;
}

/** 自己退掉多出来的条目时，那一下 popstate 不是作者按的返回。 */
let traversing = false;

/** 让历史里压着的层数跟上页面上开着的层数。 */
function reconcile(): void {
  if (traversing) {
    return;
  }
  const have = currentDepth();
  const want = wantedDepth();
  if (want > have) {
    if (!userActivated()) {
      return;
    }
    for (let depth = have + 1; depth <= want; depth++) {
      history.pushState({ nfLayer: depth }, '');
    }
  } else if (want < have) {
    traversing = true;
    history.go(want - have);
  }
}

let scheduled = false;

/** 开关一层的那一下（点击、按键、后端推来的打开文件）跑完之后再对一次账。 */
function schedule(): void {
  if (scheduled) {
    return;
  }
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    reconcile();
  }, 0);
}

function onPopState(): void {
  if (traversing) {
    traversing = false;
    reconcile();
    return;
  }
  // 作者按了返回：退到第几层，就把那一层以上开着的都收掉（一次多半只收一层；盖在最上面的浮窗先收，不算一层）。
  const have = currentDepth();
  for (let guard = 0; guard < 6 && wantedDepth() > have; guard++) {
    if (!closeTopLayer()) {
      break;
    }
  }
  reconcile();
}

/** 能打字的框（焦点在它上面，手机上就弹软键盘）。 */
const TYPING = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="number"], input[type="password"], input[type="url"], [contenteditable="true"]';

/** 同一个宽度下见过的最高的可视高度：当它是「没有键盘」。转屏（宽度变了）重新量。 */
let tallest = 0;
let measuredWidth = 0;

/**
 * 软键盘弹着没有。页面声明了 `interactive-widget=resizes-content`（Android 壳是 adjustResize），键盘一弹整页变矮：
 * 比没键盘时矮了 150px 以上、焦点又在能打字的框里，就算弹着（地址栏伸缩只差几十像素）。按返回收了键盘、焦点还在框里，
 * 高度回来了就不算——底栏跟着回来。只在手机上量（平板上键盘弹出来，抽屉与编辑区照样放得下）。
 */
function trackKeyboard(): void {
  if (window.innerWidth !== measuredWidth) {
    measuredWidth = window.innerWidth;
    tallest = 0;
  }
  tallest = Math.max(tallest, window.innerHeight);
  const typing = !!document.activeElement?.matches(TYPING);
  document.body.classList.toggle('kb-open', phoneScreen() && typing && window.innerHeight < tallest - 150);
}

export function installMobileNav(): void {
  // 只有独立版有手机底栏与编辑区那层；插件的 webview 不碰浏览器历史。
  if (!document.getElementById('wbMenubar')) {
    return;
  }
  el.tabbar.addEventListener('click', (e) => {
    const btn = closestFrom<HTMLElement>(e.target, '.tab');
    const nav = btn?.dataset.nav;
    if (!btn || !nav) {
      // 「章节」这种带 data-tab 的归 tabs.ts / layout.ts（盖在上面的编辑区、对话、「更多」都由它们收下去）。
      return;
    }
    if (nav === 'editor') {
      document.body.classList.remove('phone-more');
      document.body.classList.add('editor-open');
    } else if (nav === 'chat') {
      // 对话栏在手机上与左侧栏占同一块地方（narrow.css）：盖上它、把编辑区那层收下去。
      revealTab(isTabActive('agent') ? 'agent' : 'chat');
      setChatOpen(true);
    } else if (nav === 'library') {
      showLibrary();
    } else if (nav === 'more') {
      showMorePage();
    }
  });

  (window as Window & { nfBack?: () => boolean }).nfBack = () => {
    const closed = closeTopLayer();
    schedule();
    return closed;
  };

  window.addEventListener('popstate', onPopState);
  trackKeyboard();
  window.addEventListener('resize', () => {
    trackKeyboard();
    // 转屏、拖窄窗口：过了档的界，压着的层数跟着变。
    schedule();
  });
  document.addEventListener('focusin', trackKeyboard);
  document.addEventListener('focusout', () => setTimeout(trackKeyboard, 0));
  // 开关一层的入口太多（点击、长按、快捷键、后端推来的打开文件），不一个个挂：作者点过之后、body 的类与直属子节点变了之后
  // 都对一次账（挂在 body 上的菜单与面板、编辑区那层都在后两样里；页面里常驻的弹窗靠点击那一下兜着）。打字不对账。
  for (const type of ['click', 'contextmenu'] as const) {
    document.addEventListener(type, schedule, true);
  }
  new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'], childList: true });
}

/** 「更多」那一页上挑一页侧栏的（文件、版本）：切过去，盖着的都收下去。 */
export function revealSidePage(tab: Tab): void {
  uncover();
  revealTab(tab);
}
