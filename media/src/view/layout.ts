/**
 * 独立版工作台的布局外壳（2026-12-14 改版，docs/design/specs/2026-12-14-workbench-layout-design.md）。
 *
 * 页面上同时摆着几栏，每一栏里的页互斥（`tabs.ts` 的 `showTab` 只在同一个容器里换）：
 * - 左侧栏 `#wbSide`：工程（章节 / 角色 / 设定 / 叙事线四个子页签由活动栏切）、文件、版本；
 * - 右侧对话栏 `#wbChat`：对话 | Agent（没装 `extensions/acp/` 就只有对话），头上的会话下拉是原来的「历史」页；
 * - 底部面板 `#wbPanel`：日志；
 * - 设置：编辑区里的一个标签（`editor/settingsTab.ts` 收 `nf-settings-open`）。
 *
 * 这里管的是：哪一栏开着（Ctrl+B / Ctrl+Alt+B / Ctrl+J、状态栏与「视图 → 布局」，记在 localStorage）、
 * 某一页露出来时把它那一栏打开、活动栏亮哪一颗、把此刻看得见的几页告诉后端（`visibleTabs`，后端据此推数据）。
 * 找不到 `#wbChat` 就整个不装（插件形态），`showTab` 照旧是一页一页切。
 */
import { closestFrom, maybeById } from '../dom';
import { matchesShortcut } from '../editor/shortcuts';
import { narrowScreen } from '../narrow';
import type { Tab } from '../protocol';
import { onMessage } from '../vscodeApi';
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
  sessionBtn: HTMLElement | null;
  sessionDrop: HTMLElement | null;
  sessionTitle: HTMLElement | null;
}

let parts: Parts | undefined;
let prefs: LayoutPrefs = { ...DEFAULTS };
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

// ---------------------------------------------------------------- 三栏的开关

export function sideOpen(): boolean {
  return !!parts && !parts.side.hidden;
}

export function chatOpen(): boolean {
  return !!parts && !parts.chat.hidden;
}

export function panelOpen(): boolean {
  return !!parts?.panel && !parts.panel.classList.contains('hidden');
}

/** `remember: false`：并排时替作者收起 / 放回，不记进 localStorage（下次打开照作者自己定的）。 */
export function setSideOpen(open: boolean, opts: { remember?: boolean } = {}): void {
  if (!parts) {
    return;
  }
  parts.side.hidden = !open;
  if (parts.sideResizer) {
    parts.sideResizer.hidden = !open;
  }
  if (opts.remember !== false) {
    prefs.side = open;
    autoCollapsed = false;
  }
  afterChange();
}

/** 编辑区开没开并排（`nf-editor-split`，editor/store.ts）：太窄就收起左侧栏，关掉并排之后放回来。窄屏上编辑区本来就只有一块。 */
function onSplit(split: boolean): void {
  if (!parts || narrowScreen()) {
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
  parts.chat.hidden = !open;
  if (parts.chatResizer) {
    parts.chatResizer.hidden = !open;
  }
  maybeById('wbChatBtn')?.classList.toggle('on', open);
  if (!open) {
    closeSessionDrop();
    document.body.classList.remove('narrow-chat');
  }
  prefs.chat = open;
  afterChange();
}

export function setPanelOpen(open: boolean): void {
  if (!parts?.panel) {
    return;
  }
  parts.panel.classList.toggle('hidden', !open);
  maybeById('wbLogsBtn')?.classList.toggle('on', open);
  prefs.panel = open;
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

/** 此刻看得见的几页（收起来的栏、没开的设置标签不算）。 */
export function visibleTabs(): Tab[] {
  return DATA_TABS.filter((t) => isTabActive(t));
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
    document.body.classList.remove('narrow-chat');
    if (!restoring) {
      setSideOpen(true);
      return;
    }
  } else if (CHAT_TABS.includes(t)) {
    syncSegment(t);
    if (!restoring) {
      if (narrowScreen()) {
        document.body.classList.add('narrow-chat');
      }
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
    if (!sideOpen()) {
      return false;
    }
    const sub = btn.dataset.projectTab;
    return sub ? sub === currentProjectTab() : true;
  }
  // 设置：设置标签此刻露着才亮（切到别的标签、关掉了都不亮）。
  return isTabActive(tab);
}

/** 点活动栏的一项。点的正是亮着的那一颗：收起 / 打开左侧栏（同 VS Code）。 */
function click(btn: HTMLElement, tab: string): boolean {
  const t = tab as Tab;
  if (SIDE_TABS.includes(t)) {
    document.body.classList.remove('narrow-chat');
    const sub = btn.dataset.projectTab as ProjectTab | undefined;
    if (btn.classList.contains('active') && sideOpen() && !narrowScreen()) {
      setSideOpen(false);
      return true;
    }
    if (sub) {
      showProjectTab(sub);
      prefs.projectTab = sub;
    }
    showTab(t);
    setSideOpen(true);
    vscode.postMessage({ type: 'switchTab', tab: t });
    return true;
  }
  if (t === 'settings') {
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
  parts.side.hidden = !prefs.side;
  if (parts.sideResizer) {
    parts.sideResizer.hidden = !prefs.side;
  }
  parts.chat.hidden = !prefs.chat;
  if (parts.chatResizer) {
    parts.chatResizer.hidden = !prefs.chat;
  }
  parts.panel?.classList.toggle('hidden', !prefs.panel);
  maybeById('wbChatBtn')?.classList.toggle('on', prefs.chat);
  maybeById('wbLogsBtn')?.classList.toggle('on', prefs.panel);
  syncSegment(isTabActive('agent') ? 'agent' : 'chat');
  syncTabButtons();

  onProjectTabChange((tab) => {
    prefs.projectTab = tab as ProjectTab;
    savePrefs();
    syncTabButtons();
  });

  maybeById('wbChatHide')?.addEventListener('click', () => setChatOpen(false));
  maybeById('wbChatBtn')?.addEventListener('click', () => setChatOpen(!chatOpen()));
  maybeById('wbLogsBtn')?.addEventListener('click', () => setPanelOpen(!panelOpen()));
  maybeById('wbPanelClose')?.addEventListener('click', () => setPanelOpen(false));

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

  // 设置标签开了 / 关了（editor/settingsTab.ts）：活动栏「设置」亮不亮、后端要不要推设置跟着变。
  window.addEventListener('nf-settings-tab', () => {
    syncTabButtons();
    syncVisibleTabs();
  });
  window.addEventListener('nf-editor-split', (e) => onSplit(e.detail.split));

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
