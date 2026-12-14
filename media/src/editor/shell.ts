/**
 * 工作台外壳里归编辑器管的那几件事：主题切换、三条分隔条（左侧栏、草稿栏、右侧对话栏）的宽度拖拽、
 * 窄屏下把编辑区翻上来。
 *
 * 都只在独立版存在（插件形态由 VS Code 自己负责这些），所以放在 editor 下面
 * 而不是共用层。
 */
import { byId, maybeById } from '../dom';
import { icon } from '../icons';
import type { IconName } from '../icons';
import { compactScreen, phoneScreen } from '../narrow';

const THEME_KEY = 'novelforge.theme';
/**
 * 左侧栏宽度。2026-12-14 改版之后它只放列表（对话挪去了右侧栏），缺省从 460 收到 264；换了一个键，
 * 从前为了放对话拖宽的那个值不再沿用。
 */
const WIDTH_KEY = 'novelwarden.listWidth';
const DRAFT_WIDTH_KEY = 'novelforge.draftWidth';
const CHAT_WIDTH_KEY = 'novelwarden.chatWidth';

const DEFAULT_SIDE_WIDTH = 264;
const DEFAULT_DRAFT_WIDTH = 420;
const DEFAULT_CHAT_WIDTH = 372;

export interface Shell {
  themeBtn: HTMLElement;
  side: HTMLElement;
  resizer: HTMLElement;
  editors: HTMLElement;
  draftResizer: HTMLElement;
  /** 右侧对话栏与它左边那条分隔条（独立版工作台；没有就不装拖拽）。 */
  chat: HTMLElement | null;
  chatResizer: HTMLElement | null;
}

export function collectShell(): Shell {
  return {
    themeBtn: byId('wbThemeBtn'),
    side: byId('wbSide'),
    resizer: byId('wbResizer'),
    editors: byId('wbEditors'),
    draftResizer: byId('wbDraftResizer'),
    chat: maybeById('wbChat'),
    chatResizer: maybeById('wbChatResizer'),
  };
}

// ---------------------------------------------------------------- 主题

/**
 * 三套主题：深色、浅色、护眼（米黄）。切换只有这一条路——`<html data-theme>` 换值，`css/standalone/theme.css`
 * 里每套一组变量；记在 localStorage `novelforge.theme`（从前就在那儿，不并进编辑器偏好）。标题栏那颗按钮按
 * 深色 → 浅色 → 护眼 → 深色轮着换，外观面板（`lookPanel.ts`）里可以直接挑。护眼管整个界面，不只编辑区（⚑）：
 * 一半米黄一半深色，交界处更刺眼。
 */
export type Theme = 'dark' | 'light' | 'sepia';

export const THEMES: readonly Theme[] = ['dark', 'light', 'sepia'];

export const THEME_LABEL: Record<Theme, string> = { dark: '深色', light: '浅色', sepia: '护眼（米黄）' };

/** 按钮上画的是**下一套**的样子（与从前「深色时画 ☀」一致）：线框稿那套图标（`icons.ts`）。 */
const THEME_ICON: Record<Theme, IconName> = { dark: 'moon', light: 'sun', sepia: 'contrast' };

let themeBtn: HTMLElement | undefined;

function isTheme(value: unknown): value is Theme {
  return (THEMES as readonly unknown[]).includes(value);
}

function nextTheme(theme: Theme): Theme {
  return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
}

export function currentTheme(): Theme {
  const value = document.documentElement.dataset.theme;
  return isTheme(value) ? value : 'dark';
}

/**
 * `<meta name="theme-color">` 跟着换成标题栏的底色（标题栏与底栏同色）：手机浏览器的地址栏、
 * Android 壳的系统栏都按它染（壳那边见 `src/shells/android/…/MainActivity.java` 的 THEME_HOOK）。
 */
function syncThemeColor(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const color = getComputedStyle(document.documentElement).getPropertyValue('--nf-titlebar-background').trim();
  if (meta && color) {
    meta.content = color;
  }
}

/** 换主题并记下来。 */
export function setTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  syncThemeColor();
  if (themeBtn) {
    const next = nextTheme(theme);
    themeBtn.replaceChildren(icon(THEME_ICON[next]));
    themeBtn.title = `切换到${THEME_LABEL[next]}主题`;
  }
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* 存不下就只在本次会话生效 */
  }
}

export function initTheme(shell: Shell): void {
  themeBtn = shell.themeBtn;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch {
    /* 读不到就跟随系统 */
  }
  const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
  setTheme(isTheme(saved) ? saved : prefersLight ? 'light' : 'dark');

  shell.themeBtn.addEventListener('click', () => setTheme(nextTheme(currentTheme())));
}

// ---------------------------------------------------------------- 拖拽调宽

/** 几条分隔条共用一套指针拖拽：区别只在「拖到哪算多宽」。 */
function makeResizer(
  handle: HTMLElement,
  onDrag: (e: PointerEvent) => void,
  onCommit: () => void,
  onReset: () => void
): void {
  let dragging = false;
  const stop = () => {
    if (!dragging) {
      return;
    }
    dragging = false;
    handle.classList.remove('dragging');
    document.body.classList.remove('resizing');
    onCommit();
  };

  handle.addEventListener('pointerdown', (e) => {
    dragging = true;
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (dragging) {
      onDrag(e);
    }
  });
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
  handle.addEventListener('dblclick', onReset);
}

function readStoredNumber(key: string): number {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

function storeNumber(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* 存不下就只在本次会话生效 */
  }
}

export function initResizers(shell: Shell): void {
  let sideWidth = DEFAULT_SIDE_WIDTH;
  let draftWidth = DEFAULT_DRAFT_WIDTH;

  // 两侧都留出可用空间，别让谁被拖没。
  const setSideWidth = (px: number) => {
    sideWidth = Math.max(200, Math.min(px, Math.max(220, window.innerWidth - 360)));
    // 写变量不写 width：行内的 width 压得过窄屏那条 `width: auto`，桌面上拖宽过的人把窗口缩窄（或分屏）时，
    // 侧栏会顶着几百像素的宽度把整页撑出横向滚动。
    shell.side.style.setProperty('--nf-side-width', `${sideWidth}px`);
  };
  const setDraftWidth = (px: number) => {
    draftWidth = Math.max(240, Math.min(px, Math.max(260, window.innerWidth - 640)));
    shell.editors.style.setProperty('--nf-draft-width', `${draftWidth}px`);
  };

  const savedSide = readStoredNumber(WIDTH_KEY);
  if (savedSide) {
    setSideWidth(savedSide);
  }
  setDraftWidth(readStoredNumber(DRAFT_WIDTH_KEY) || DEFAULT_DRAFT_WIDTH);

  makeResizer(
    shell.resizer,
    (e) => {
      // 左边还有一条活动栏，拖拽位置要把它减掉。
      const bar = document.getElementById('tabbar');
      const offset = bar ? bar.getBoundingClientRect().right : 0;
      setSideWidth(e.clientX - offset);
    },
    () => storeNumber(WIDTH_KEY, sideWidth),
    () => setSideWidth(DEFAULT_SIDE_WIDTH)
  );

  const { chat, chatResizer } = shell;
  if (chat && chatResizer) {
    let chatWidth = DEFAULT_CHAT_WIDTH;
    // 编辑区至少留 360px；写变量不写 width（理由同左侧栏）。
    const setChatWidth = (px: number) => {
      chatWidth = Math.max(280, Math.min(px, Math.max(300, window.innerWidth - 640)));
      chat.style.setProperty('--nf-chat-width', `${chatWidth}px`);
    };
    const savedChat = readStoredNumber(CHAT_WIDTH_KEY);
    if (savedChat) {
      setChatWidth(savedChat);
    }
    makeResizer(
      chatResizer,
      // 对话栏在分隔条右边：往右拖是把它压窄。
      (e) => setChatWidth(chat.getBoundingClientRect().right - e.clientX),
      () => storeNumber(CHAT_WIDTH_KEY, chatWidth),
      () => setChatWidth(DEFAULT_CHAT_WIDTH)
    );
  }

  makeResizer(
    shell.draftResizer,
    // 草稿区在分隔条右边：往右拖是把它压窄。
    (e) => setDraftWidth(shell.editors.getBoundingClientRect().right - e.clientX),
    () => storeNumber(DRAFT_WIDTH_KEY, draftWidth),
    () => setDraftWidth(DEFAULT_DRAFT_WIDTH)
  );
}

// ---------------------------------------------------------------- 平板与手机（../narrow.ts）

/** 平板、手机：编辑区只有一块，要开在第二块的（并排的细纲、草稿）开在主区，草稿区不显示。 */
export const singleEditor = compactScreen;

/** 手机上编辑区是盖上来的一层（底栏「正文」翻它上来，view/mobileNav.ts）：打开文件时得把它翻上来。 */
export function revealEditor(): void {
  if (phoneScreen()) {
    document.body.classList.add('editor-open');
  }
}

/** 手机上要看侧栏那一页（编辑区工具栏「历史」切到「版本」页）：把编辑区翻下去。 */
export function revealSide(): void {
  document.body.classList.remove('editor-open');
}

/**
 * 生成在对话栏流式输出、在那儿问写不写（主按钮、「▾」里的写法）：平板上拉开对话抽屉，手机上换到「对话」那一页
 * （view/layout.ts 接 `nf-reveal-chat`）。宽屏上对话栏照作者自己开关的样子，不替他打开。
 */
export function revealChat(): void {
  if (compactScreen()) {
    window.dispatchEvent(new Event('nf-reveal-chat'));
  }
}
