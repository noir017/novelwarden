/**
 * 独立版工作台的布局外壳（2026-12-14 改版，docs/design/specs/2026-12-14-workbench-layout-design.md）。
 *
 * 页面上同时摆着几栏，每一栏里的页互斥（`tabs.ts` 的 `showTab` 只在同一个容器里换）：
 * - 左侧栏 `#wbSide`：工程（章节 / 角色 / 设定 / 叙事线四个子页签由活动栏切）、文件、版本；
 * - 右侧对话栏 `#wbChat`：对话 | Agent（没装 `extensions/acp/` 就只有对话），头上的会话下拉是原来的「历史」页；
 * - 底部面板 `#wbPanel`：日志；
 * - 设置：编辑区里的一个标签（`editor/settingsTab.ts` 收 `nf-settings-open`）。
 *
 * 这里管的是：哪一栏开着（Ctrl+B / Ctrl+Alt+B / Ctrl+J、状态栏与「视图 → 布局」）、某一页露出来时把它那一栏打开、
 * 活动栏亮哪一颗、把此刻看得见的几页告诉后端（`visibleTabs`，后端据此推数据）。
 * 找不到 `#wbChat` 就整个不装（插件形态），`showTab` 照旧是一页一页切。
 *
 * **三档宽度**（`../narrow.ts`）各是一套开法，宽度跨档时当场换（`applyMode`）：
 * - 宽屏：三栏开没开记在 localStorage，下次照旧；
 * - 平板：左侧栏、对话栏是盖在编辑区上的抽屉，一次只开一只，遮罩、Esc、返回键收起；开着哪只不记（换到宽屏照宽屏记着的样子）；
 * - 手机：左侧栏那一页是底子，对话栏与编辑区是盖上来的整页（`body.narrow-chat` / `editor-open`，`mobileNav.ts` 的底栏切）。
 * 平板、手机上底部面板也不记：盖住编辑区的那一块，开一次是一次。
 */
import { closestFrom, maybeById } from '../dom';
import { matchesShortcut } from '../editor/shortcuts';
import { compactScreen, phoneScreen, tabletScreen } from '../narrow';
import type { Tab } from '../protocol';
import { onMessage } from '../vscodeApi';
import { topOverlay } from './layers';
import { clearUnseenErrors } from './logs';
import { currentProjectTab, onProjectTabChange, showProjectTab } from './project/tabs';
import type { ProjectTab } from './project/tabs';
import { el } from './refs';
import { vscode } from './store';
import { isTabActive, setTabLayout, showTab, syncTabButtons } from './tabs';

const SIDE_TABS: readonly Tab[] = ['project', 'files', 'versions'];
const CHAT_TABS: readonly Tab[] = ['chat', 'agent'];
/** 后端按页推数据的那几页（`visibleTabs` 只报这些）。 */
const DATA_TABS: readonly Tab[] = ['project', 'files', 'versions', 'chat', 'agent', 'history', 'logs', 'settings'];
const PROJECT_TABS: readonly ProjectTab[] = ['chapters', 'characters', 'lore', 'threads'];

const PREFS_KEY = 'novelwarden.layout';
/**
 * 编辑区并排开着（两块）时每块至少要这么宽，不够就把左侧栏收起来；关掉并排之后放回去（设计稿「宽度」：≥ 1024px 那一行）。
 * 只有这一下替作者收的才替他放回：作者自己开关过左侧栏（`autoCollapsed` 清掉）就不再管。
 */
const SPLIT_MIN_WIDTH = 640;
let autoCollapsed = false;
/** 平板上从左抽屉里点开一份文件之后多久之内到的 `nf-editor-active` 算「点开的就是它」（收起抽屉露出编辑区）。 */
const DRAWER_PICK_MS = 1500;

interface LayoutPrefs {
  side: boolean;
  chat: boolean;
  panel: boolean;
  sideTab: Tab;
  projectTab: ProjectTab;
}

const DEFAULTS: LayoutPrefs = { side: true, chat: true, panel: false, sideTab: 'project', projectTab: 'chapters' };

interface Parts {
  side: HTMLElement;
  sideResizer: HTMLElement | null;
  chat: HTMLElement;
  chatResizer: HTMLElement | null;
  panel: HTMLElement | null;
  backdrop: HTMLElement | null;
  sessionBtn: HTMLElement | null;
  sessionDrop: HTMLElement | null;
  sessionTitle: HTMLElement | null;
}

type Mode = 'wide' | 'tablet' | 'phone';
type Drawer = 'side' | 'chat';

let parts: Parts | undefined;
let prefs: LayoutPrefs = { ...DEFAULTS };
let mode: Mode = 'wide';
/** 平板上开着的那只抽屉（一次只开一只）。 */
let drawer: Drawer | null = null;
/** 平板上作者刚在左抽屉里点了一下（时间）：随后打开的文件到了就收起抽屉。 */
let drawerPickAt = 0;
/**
 * 刚连上 / 重连时后端会把它记着的那一页推回来（`init` 之后的第一条 `tab`）。那一下只换栏里露哪一页，不替作者把收起的栏打开、
 * 不开设置标签——栏开没开是这边记着的（localStorage），设置标签由编辑器自己恢复。`awaitingTab`：收到了 init、还没收到那条 tab；
 * `quietTab`：那条 tab 说的是哪一页（这一页的 `shown` 只换页不开栏，用过就清）。作者自己点出来的一律照常开栏。
 */
let awaitingTab = false;
let quietTab: string | undefined;
let lastSent = '';
/** 后端连上（收到 `init`）之前不报：那时它还没有工程，报了也白报；连上那一下统一报一次。 */
let armed = false;

/** 装了没有（独立版工作台才装）。 */
export function layoutInstalled(): boolean {
  return !!parts;
}

function currentMode(): Mode {
  return phoneScreen() ? 'phone' : tabletScreen() ? 'tablet' : 'wide';
}

function readPrefs(): LayoutPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Partial<LayoutPrefs>;
    return {
      side: typeof raw.side === 'boolean' ? raw.side : DEFAULTS.side,
      chat: typeof raw.chat === 'boolean' ? raw.chat : DEFAULTS.chat,
      panel: typeof raw.panel === 'boolean' ? raw.panel : DEFAULTS.panel,
      sideTab: SIDE_TABS.includes(raw.sideTab as Tab) ? (raw.sideTab as Tab) : DEFAULTS.sideTab,
      projectTab: PROJECT_TABS.includes(raw.projectTab as ProjectTab) ? (raw.projectTab as ProjectTab) : DEFAULTS.projectTab,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 存不下就只在本次会话生效 */
  }
}

// ---------------------------------------------------------------- 三栏露不露（只动 DOM，不记）

function paintSide(open: boolean): void {
  parts!.side.hidden = !open;
  if (parts!.sideResizer) {
    parts!.sideResizer.hidden = !open;
  }
}

function paintChat(open: boolean): void {
  parts!.chat.hidden = !open;
  if (parts!.chatResizer) {
    parts!.chatResizer.hidden = !open;
  }
  maybeById('wbChatBtn')?.classList.toggle('on', open && (mode !== 'phone' || document.body.classList.contains('narrow-chat')));
  if (!open) {
    closeSessionDrop();
  }
}

function paintPanel(open: boolean): void {
  parts!.panel?.classList.toggle('hidden', !open);
  maybeById('wbLogsBtn')?.classList.toggle('on', open);
}

/** 平板：哪只抽屉开着就露哪只，遮罩跟着（`body.drawer-open`，样式在 narrow.css）。 */
function paintDrawers(): void {
  paintSide(drawer === 'side');
  paintChat(drawer === 'chat');
  document.body.classList.toggle('drawer-open', drawer !== null);
  if (parts!.backdrop) {
    parts!.backdrop.hidden = drawer === null;
  }
}

/** 换到这一档的开法：宽屏照记着的，平板两只抽屉先都收着，手机上左侧栏那一页与对话栏都在（谁盖在上面由 body 的类定）。 */
function applyMode(): void {
  mode = currentMode();
  if (mode === 'wide') {
    drawer = null;
    document.body.classList.remove('drawer-open');
    if (parts!.backdrop) {
      parts!.backdrop.hidden = true;
    }
    paintSide(prefs.side);
    paintChat(prefs.chat);
    paintPanel(prefs.panel);
  } else if (mode === 'tablet') {
    drawer = null;
    paintDrawers();
    paintPanel(prefs.panel);
  } else {
    drawer = null;
    document.body.classList.remove('drawer-open');
    if (parts!.backdrop) {
      parts!.backdrop.hidden = true;
    }
    paintSide(true);
    paintChat(true);
    paintPanel(false);
  }
  syncTabButtons();
  syncVisibleTabs();
}

// ---------------------------------------------------------------- 三栏的开关

export function sideOpen(): boolean {
  return !!parts && !parts.side.hidden;
}

export function chatOpen(): boolean {
  if (!parts || parts.chat.hidden) {
    return false;
  }
  // 手机上对话栏一直在 DOM 里露着，盖上来的才算开着。
  return mode !== 'phone' || document.body.classList.contains('narrow-chat');
}

export function panelOpen(): boolean {
  return !!parts?.panel && !parts.panel.classList.contains('hidden');
}

/** 平板上开着一只抽屉。 */
export function drawerOpen(): boolean {
  return !!parts && mode === 'tablet' && drawer !== null;
}

/** 收起平板上开着的那只抽屉；没有开着的返回 false（返回键、遮罩、Esc 用）。 */
export function closeDrawer(): boolean {
  if (!drawerOpen()) {
    return false;
  }
  drawer = null;
  paintDrawers();
  afterChange();
  return true;
}

function setDrawer(which: Drawer, open: boolean): void {
  if (open) {
    drawer = which;
  } else if (drawer === which) {
    drawer = null;
  }
  paintDrawers();
}

/** `remember: false`：并排时替作者收起 / 放回，不记进 localStorage（下次打开照作者自己定的）。 */
export function setSideOpen(open: boolean, opts: { remember?: boolean } = {}): void {
  if (!parts) {
    return;
  }
  if (mode === 'tablet') {
    setDrawer('side', open);
  } else if (mode === 'phone') {
    // 手机上左侧栏那一页是底子，收不起来；要看它就把盖在上面的翻下去（底栏「章节」「资料」）。
    paintSide(true);
  } else {
    paintSide(open);
    if (opts.remember !== false) {
      prefs.side = open;
      autoCollapsed = false;
    }
  }
  afterChange();
}

/** 编辑区开没开并排（`nf-editor-split`，editor/store.ts）：太窄就收起左侧栏，关掉并排之后放回来。平板、手机上编辑区本来就只有一块。 */
function onSplit(split: boolean): void {
  if (!parts || compactScreen()) {
    return;
  }
  if (split) {
    const width = document.getElementById('wbEditors')?.getBoundingClientRect().width ?? 0;
    if (sideOpen() && width / 2 < SPLIT_MIN_WIDTH) {
      setSideOpen(false, { remember: false });
      autoCollapsed = true;
    }
  } else if (autoCollapsed) {
    autoCollapsed = false;
    if (!sideOpen()) {
      setSideOpen(true, { remember: false });
    }
  }
}

export function setChatOpen(open: boolean): void {
  if (!parts) {
    return;
  }
  if (mode === 'tablet') {
    setDrawer('chat', open);
  } else if (mode === 'phone') {
    // 手机：对话那一页盖上来 / 翻下去（编辑区那层先收下去，不然它盖在对话上面）。
    if (open) {
      document.body.classList.remove('editor-open', 'phone-more');
    }
    document.body.classList.toggle('narrow-chat', open);
    paintChat(true);
  } else {
    paintChat(open);
    prefs.chat = open;
  }
  if (!open) {
    document.body.classList.remove('narrow-chat');
  }
  afterChange();
}

export function setPanelOpen(open: boolean): void {
  if (!parts?.panel) {
    return;
  }
  paintPanel(open);
  if (mode === 'wide' || mode === 'tablet') {
    prefs.panel = open;
  }
  if (open && isTabActive('logs')) {
    clearUnseenErrors();
    // 藏着的时候追加进来的那些：开出来时贴到底（藏着时读写 scrollTop 不作数）。
    if (el.logFollow.checked) {
      el.logBody.scrollTop = el.logBody.scrollHeight;
    }
  }
  afterChange();
}

function afterChange(): void {
  savePrefs();
  syncTabButtons();
  syncVisibleTabs();
}

// ---------------------------------------------------------------- 会话下拉（原「历史」页）

export function sessionDropOpen(): boolean {
  return !!parts?.sessionDrop && !parts.sessionDrop.classList.contains('hidden');
}

function openSessionDrop(): void {
  if (!parts?.sessionDrop) {
    return;
  }
  if (!chatOpen()) {
    setChatOpen(true);
  }
  parts.sessionDrop.classList.remove('hidden');
  parts.sessionBtn?.setAttribute('aria-expanded', 'true');
  syncVisibleTabs();
}

function closeSessionDrop(): void {
  if (!sessionDropOpen()) {
    return;
  }
  parts!.sessionDrop!.classList.add('hidden');
  parts!.sessionBtn?.setAttribute('aria-expanded', 'false');
  syncVisibleTabs();
}

// ---------------------------------------------------------------- 后端要知道的：此刻看得见哪几页

/** 手机上左侧栏那一页是底子：编辑区、对话、「更多」任何一层翻上来都把它整页盖住。 */
function sideCovered(): boolean {
  const body = document.body.classList;
  return mode === 'phone' && ['editor-open', 'narrow-chat', 'phone-more'].some((c) => body.contains(c));
}

/**
 * 此刻看得见的几页（收起来的栏、没开的设置标签、手机上被盖住的左侧栏不算）。对话栏被编辑区盖住时照旧算：它的数据不按页推，
 * 后端靠它认「加入选区」加到对话还是 Agent。
 */
export function visibleTabs(): Tab[] {
  const covered = sideCovered();
  return DATA_TABS.filter((t) => isTabActive(t) && !(covered && SIDE_TABS.includes(t)));
}

/** 看得见的几页变了就告诉后端一声（新露出来的那几页它会补一份数据）。`force`：重连之后后端什么都不记得，再说一遍。 */
export function syncVisibleTabs(force = false): void {
  if (!parts || !armed) {
    return;
  }
  const tabs = visibleTabs();
  const sig = tabs.join(',');
  if (!force && sig === lastSent) {
    return;
  }
  lastSent = sig;
  vscode.postMessage({ type: 'visibleTabs', tabs });
}

// ---------------------------------------------------------------- showTab 的钩子

function shown(tab: string): void {
  if (!parts) {
    return;
  }
  const t = tab as Tab;
  const restoring = quietTab === tab;
  quietTab = undefined;
  if (SIDE_TABS.includes(t)) {
    prefs.sideTab = t;
    if (!restoring) {
      document.body.classList.remove('narrow-chat', 'phone-more');
      setSideOpen(true);
      return;
    }
  } else if (CHAT_TABS.includes(t)) {
    syncSegment(t);
    if (!restoring) {
      setChatOpen(true);
      return;
    }
  } else if (t === 'logs') {
    if (!restoring) {
      setPanelOpen(true);
      return;
    }
  } else if (t === 'history') {
    if (!restoring) {
      openSessionDrop();
    }
  } else if (t === 'settings') {
    if (!restoring) {
      window.dispatchEvent(new CustomEvent('nf-settings-open'));
    }
  }
  afterChange();
}

function buttonActive(btn: HTMLElement, tab: string): boolean | undefined {
  if (SIDE_TABS.includes(tab as Tab)) {
    // 宽屏收起了左侧栏：哪一颗都不亮。平板上抽屉收着也亮着当前那一颗（点它拉开的就是这一页）。
    if (mode === 'wide' && !sideOpen()) {
      return false;
    }
    const sub = btn.dataset.projectTab;
    return sub ? sub === currentProjectTab() : true;
  }
  // 设置：设置标签此刻露着才亮（切到别的标签、关掉了都不亮）。
  return isTabActive(tab);
}

/** 点活动栏的一项。点的正是亮着的那一颗：收起 / 打开左侧栏（同 VS Code；平板上是那只抽屉）。 */
function click(btn: HTMLElement, tab: string): boolean {
  const t = tab as Tab;
  if (SIDE_TABS.includes(t)) {
    document.body.classList.remove('narrow-chat', 'phone-more');
    const sub = btn.dataset.projectTab as ProjectTab | undefined;
    if (btn.classList.contains('active') && sideOpen() && mode !== 'phone') {
      setSideOpen(false);
      return true;
    }
    if (sub) {
      showProjectTab(sub);
      prefs.projectTab = sub;
    }
    // 先说切到哪一页，再由 showTab 报「看得见哪几页」：反过来后端会把这一页的数据推两遍。
    vscode.postMessage({ type: 'switchTab', tab: t });
    showTab(t);
    setSideOpen(true);
    return true;
  }
  if (t === 'settings') {
    closeDrawer();
    showTab('settings');
    return true;
  }
  return false;
}

/** 对话栏头上「对话 | Agent」两段：亮的是露着的那一页。 */
function syncSegment(tab: Tab): void {
  for (const seg of document.querySelectorAll<HTMLElement>('[data-chat-seg]')) {
    const on = seg.dataset.chatSeg === tab;
    seg.classList.toggle('active', on);
    seg.setAttribute('aria-selected', String(on));
  }
  // 会话下拉只列普通对话（托管 Agent 的会话切换在 Agent 页自己头上）。
  if (parts?.sessionBtn) {
    parts.sessionBtn.hidden = tab !== 'chat';
  }
  // 对话栏头上的「＋新对话」同理：Agent 页有自己的那一颗。
  const newChat = document.querySelector<HTMLElement>('#wbChatHead #newSessionBtn');
  if (newChat) {
    newChat.hidden = tab !== 'chat';
  }
  if (tab !== 'chat') {
    closeSessionDrop();
  }
}

/** 生成要在对话栏里看（编辑器标题栏的主按钮，`nf-reveal-chat`）：平板拉开对话抽屉，手机换到「对话」那一页。 */
function revealChat(): void {
  if (mode === 'wide') {
    return;
  }
  if (!isTabActive('chat') && !isTabActive('agent')) {
    showTab('chat');
    vscode.postMessage({ type: 'switchTab', tab: 'chat' });
  }
  setChatOpen(true);
}

// ---------------------------------------------------------------- 装

export function installLayout(): void {
  const chat = maybeById('wbChat');
  const side = maybeById('wbSide');
  if (!chat || !side) {
    return;
  }
  parts = {
    side,
    sideResizer: maybeById('wbResizer'),
    chat,
    chatResizer: maybeById('wbChatResizer'),
    panel: maybeById('wbPanel'),
    backdrop: maybeById('wbBackdrop'),
    sessionBtn: maybeById('wbSessionBtn'),
    sessionDrop: maybeById('wbSessionDrop'),
    sessionTitle: maybeById('wbSessionTitle'),
  };
  prefs = readPrefs();
  setTabLayout({ shown, buttonActive, click });

  // 各栏里先露哪一页：左侧栏上次那一页、日志与会话列表各自是那一栏里唯一的一页。
  for (const id of ['pane-logs', 'pane-history']) {
    document.getElementById(id)?.classList.add('active');
  }
  showProjectTab(prefs.projectTab);
  quietTab = prefs.sideTab;
  showTab(prefs.sideTab);
  applyMode();
  syncSegment(isTabActive('agent') ? 'agent' : 'chat');
  syncTabButtons();

  onProjectTabChange((tab) => {
    prefs.projectTab = tab as ProjectTab;
    savePrefs();
    syncTabButtons();
  });

  // 宽度跨了档（转屏、拖窗口）：换成那一档的开法。
  window.addEventListener('resize', () => {
    if (currentMode() !== mode) {
      applyMode();
    }
  });

  maybeById('wbChatHide')?.addEventListener('click', () => setChatOpen(false));
  maybeById('wbChatBtn')?.addEventListener('click', () => setChatOpen(!chatOpen()));
  maybeById('wbLogsBtn')?.addEventListener('click', () => setPanelOpen(!panelOpen()));
  maybeById('wbPanelClose')?.addEventListener('click', () => setPanelOpen(false));
  // 抽屉外面那层半透明遮罩：点一下收起。
  parts.backdrop?.addEventListener('click', () => closeDrawer());
  // 平板：在左抽屉里点开了一份文件，打开之后把抽屉收起来、露出编辑区（点的是展开一组、右键之类不打开文件的，不收）。
  side.addEventListener('click', () => {
    drawerPickAt = Date.now();
  });
  window.addEventListener('nf-editor-active', (e) => {
    if (drawer === 'side' && e.detail.path && Date.now() - drawerPickAt < DRAWER_PICK_MS) {
      drawerPickAt = 0;
      closeDrawer();
    }
  });
  window.addEventListener('nf-reveal-chat', revealChat);

  for (const seg of document.querySelectorAll<HTMLElement>('[data-chat-seg]')) {
    seg.addEventListener('click', () => {
      const tab = seg.dataset.chatSeg as Tab;
      if (!isTabActive(tab)) {
        showTab(tab);
        vscode.postMessage({ type: 'switchTab', tab });
      }
    });
  }

  parts.sessionBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (sessionDropOpen()) {
      closeSessionDrop();
    } else {
      openSessionDrop();
    }
  });
  // 下拉里点了一个会话（`history.ts` 发 `openSession`）就收起；点重命名 / 删除不收。
  parts.sessionDrop?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!closestFrom(e.target, 'button') && closestFrom(e.target, '#sessionList > li')) {
      closeSessionDrop();
    }
  });
  document.addEventListener('click', () => closeSessionDrop());

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'Escape' && sessionDropOpen()) {
      closeSessionDrop();
    } else if (matchesShortcut(e, 'toggleSide')) {
      e.preventDefault();
      setSideOpen(!sideOpen());
    } else if (matchesShortcut(e, 'toggleChat')) {
      e.preventDefault();
      setChatOpen(!chatOpen());
    } else if (matchesShortcut(e, 'togglePanel')) {
      e.preventDefault();
      setPanelOpen(!panelOpen());
    }
  });
  // 平板上按 Esc 收抽屉。挂在捕获阶段：先看这一刻抽屉上面还盖没盖着菜单、弹窗、浮窗——盖着就让那一层自己认这一下 Esc
  // （它们收起之后再按一下才收抽屉），不连抽屉一起收。
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && !e.isComposing && drawerOpen() && !sessionDropOpen() && !topOverlay()) {
        closeDrawer();
      }
    },
    true
  );

  // 设置标签开了 / 关了（editor/settingsTab.ts）：活动栏「设置」亮不亮、后端要不要推设置跟着变。
  window.addEventListener('nf-settings-tab', () => {
    syncTabButtons();
    syncVisibleTabs();
  });
  window.addEventListener('nf-editor-split', (e) => onSplit(e.detail.split));
  // 手机上哪一层盖在左侧栏上面只记在 body 的类上，翻层的地方有好几处（编辑器、底栏、返回键）：盯着它，变了就再报一次。
  new MutationObserver(() => syncVisibleTabs()).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  onMessage((msg) => {
    if (msg.type === 'init') {
      // 新连上（或换了一本书）：后端那一份「看得见哪几页」是空的。它接着会推一次 `tab`，那一下不开栏。
      awaitingTab = true;
      armed = true;
      syncVisibleTabs(true);
    } else if (msg.type === 'tab' && awaitingTab) {
      // 这个监听装得比 index.ts 的早，先跑：紧跟着的 showTab 认得出这是重连那一下。
      awaitingTab = false;
      quietTab = msg.tab;
      setTimeout(() => {
        quietTab = undefined;
      }, 0);
    } else if (msg.type === 'session' && parts?.sessionTitle) {
      parts.sessionTitle.textContent = msg.session.turns.length > 0 && msg.session.title ? msg.session.title : '新对话';
      parts.sessionTitle.title = msg.session.title;
    }
  });
}

/** 「视图 → 布局」那一组的状态与开关（`viewMenu.ts`）。 */
export const layoutToggles = {
  side: { open: sideOpen, set: setSideOpen },
  chat: { open: chatOpen, set: setChatOpen },
  panel: { open: panelOpen, set: setPanelOpen },
};
