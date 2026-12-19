/**
 * 选字浮条（独立版内置编辑器）：正文区里选中了一段字——手指、鼠标、键盘选的都算——选区停稳 {@link SETTLE_MS} 毫秒后，在它下面
 * （下面放不下就上面）弹一排按钮：功能模块挂的在前（批注挂「批注」，`api.ts` 的 `addSelectionAction`），接着「复制｜剪切｜粘贴」
 * （`clipboard.ts`），没全选时再挂「全选」（选中整个文件、浮条留着，好接着复制 / 剪切），末尾「⋯」弹正文区那张右键菜单
 * （`clipboard.ts` 的 `areaMenu`，摆在按钮底下；手机上长按正文走系统选字，我们的右键菜单只有从这里呼得出来）。
 * **手指连点两下**某一段：选中这一整段（正文按工程的分段格式认，`focusCore.ts` 的 `paragraphRangeAt`；别的文件就是那一行；
 * 两头的空白不选），当场弹出来。手指长按正文我们的右键菜单不弹（`view/menu.ts`），系统选中一个词，浮条跟着出来。
 *
 * - **选区在、浮条就在**：正文区有焦点、选中了字、不在预览、没在输入法组字就弹。点了浮条上的按钮、按在浮条外面、按了键之后选区
 *   还在的（复制、按了「↶」这种不夺焦点的按钮、Ctrl+C），停稳了再弹回来——Android 壳把系统的选字条藏了（见下），浮条一收手上就什么都没有了。
 * - **鼠标按着拖的时候不弹**：松开才开始算停稳，拖到一半停一下不弹出来挡路。手指选的摆在选区下面时让出系统把手的高度，别的不让。
 * - **系统的选字条**：手机浏览器里它还在（贴在选区上方），所以浮条摆在选区下面、让开两头的把手。正文区拿到焦点时在 window 上发
 *   `nf-selection-ui { own: true }`、失焦发 false；Android 壳听这个，选中一段时不弹系统那一条（光标那一下的「粘贴」照旧是系统的，
 *   见 src/shells/android/README.md）。没有壳的地方没人听，页面也不问是不是在壳里。
 * - **按钮按下不夺焦点**（`pointerdown` / `mousedown` 取消默认）：选区留在正文区里，`run` 时还读得到。「⋯」弹的菜单也一样。
 * - **连点的第二下不弹浮窗**：在 window 的捕获阶段截住那一下 `click`，名词、批注那两只「手指点一下就弹」的浮窗不再弹
 *   （第一下弹出来的，第二下按下时它们自己收了）。
 * - **收起**：选区收拢、失焦、换文件 / 切预览 / 改字、菜单（「⋯」弹的、右键弹的）开着；选区变了、滚动、窗口改大小（软键盘起落）、
 *   按键、按在浮条外面、输入法组字先收，停稳了（组字完了）选区还在再弹。
 */
import { el } from '../dom';
import type { MenuContext, MenuItem } from '../globals';
import { lastPressWasTouch, trackPointer } from '../touch';
import { isImeComposing, isProse, onEditorChange, selectionActions } from './api';
import type { OpenFile, Pane } from './api';
import { areaCopy, areaCut, areaMenu, areaPaste } from './clipboard';
import { paragraphRangeAt } from './focusCore';
import type { TextRange } from './focusCore';
import { measureOffset } from './highlight';
import { paragraphStyle } from './paragraphState';
import { panes } from './store';

/** 选区停稳多久再弹：拖把手时一直在变，不跟着跳。 */
const SETTLE_MS = 250;
/** 连点两下：两下 `click` 之间最多隔多久、落点最多差多远。 */
const DOUBLE_TAP_MS = 400;
const DOUBLE_TAP_SLOP = 30;
/** 摆在选区下面时让给系统把手的高度（把手挂在那一行底下）。 */
const HANDLE_ROOM = 28;
/** 摆在选区上面时与那一行的间隔。 */
const ABOVE_GAP = 8;
/** 与屏幕、编辑区边的最小间隔。 */
const EDGE = 4;

/** 弹着的那一条：哪一块、为哪一段选区。 */
let shown: { pane: Pane; file: OpenFile; start: number; end: number; box: HTMLElement } | null = null;
let settle: ReturnType<typeof setTimeout> | undefined;
/** 上一下手指点在正文区的哪儿（屏幕上、字里）、什么时候（认连点两下）。 */
let lastTap: { pane: Pane; x: number; y: number; offset: number; at: number } | null = null;
/** 鼠标（笔）在正文区里按着：拖选还没完。 */
let mouseHeld = false;
/** 正文区里正在用输入法组字。 */
let composing = false;
/** 「⋯」弹出来的那张菜单。 */
let moreMenu: HTMLElement | undefined;
/** 正文区上右键弹了我们的菜单，还没按别处、没按键。 */
let contextMenuUp = false;

/** 有菜单盖在正文区上：浮条不出来跟它叠在一起。 */
function menuUp(): boolean {
  return contextMenuUp || !!moreMenu?.isConnected;
}

function paneOfArea(target: EventTarget | null): Pane | undefined {
  return Object.values(panes).find((p) => !!p && p.area === target);
}

function cancelSettle(): void {
  if (settle !== undefined) {
    clearTimeout(settle);
    settle = undefined;
  }
}

function hide(): void {
  cancelSettle();
  shown?.box.remove();
  shown = null;
}

/** 这一块此刻有没有能弹浮条的选区：焦点在它的正文区里、没在组字、开着文件、不在预览、选中了字。 */
function hasSelection(pane: Pane): boolean {
  const area = pane.area;
  return (
    document.activeElement === area &&
    !composing &&
    !!pane.activeFile() &&
    !pane.isPreviewing() &&
    area.selectionStart !== area.selectionEnd
  );
}

/** 先收起，停稳了（鼠标松开了、没有菜单盖着）选区还在再弹。 */
function scheduleShow(pane: Pane): void {
  hide();
  if (mouseHeld || !hasSelection(pane)) {
    return;
  }
  settle = setTimeout(() => {
    settle = undefined;
    if (!mouseHeld && !menuUp() && hasSelection(pane)) {
      show(pane);
    }
  }, SETTLE_MS);
}

/** 按下不夺焦点：选区留在正文区里。 */
function keepFocus(node: HTMLElement): void {
  for (const type of ['pointerdown', 'mousedown'] as const) {
    node.addEventListener(type, (e) => e.preventDefault());
  }
}

function show(pane: Pane): void {
  hide();
  const file = pane.activeFile();
  if (!file) {
    return;
  }
  const area = pane.area;
  const box = el('div', 'ed-selbar');
  box.setAttribute('role', 'toolbar');
  box.setAttribute('aria-label', '选中的字');
  const buttons: { label: string; run: () => void }[] = [
    ...selectionActions().map((a) => ({ label: a.label, run: () => a.run(pane) })),
    { label: '复制', run: () => void areaCopy(area) },
    { label: '剪切', run: () => areaCut(pane) },
    { label: '粘贴', run: () => void areaPaste(pane) },
  ];
  if (Math.min(area.selectionStart, area.selectionEnd) > 0 || Math.max(area.selectionStart, area.selectionEnd) < area.value.length) {
    buttons.push({ label: '全选', run: () => selectAll(pane) });
  }
  for (const b of buttons) {
    const btn = el('button', 'ed-selbar-btn', b.label);
    btn.type = 'button';
    keepFocus(btn);
    btn.addEventListener('click', () => {
      hide();
      b.run();
      // 复制之后选区还在：停稳了弹回来。全选自己弹过了。
      if (!shown) {
        scheduleShow(pane);
      }
    });
    box.appendChild(btn);
  }
  const more = el('button', 'ed-selbar-btn ed-selbar-more', '⋯');
  more.type = 'button';
  more.title = '更多';
  more.setAttribute('aria-label', '更多');
  keepFocus(more);
  more.addEventListener('click', (e) => {
    // document 上的 click 会收菜单（`view/menu.ts`）：弹出来的这一下别冒泡上去。
    e.stopPropagation();
    openMore(pane, more);
  });
  box.appendChild(more);
  document.body.appendChild(box);
  shown = { pane, file, start: area.selectionStart, end: area.selectionEnd, box };
  place(pane, box);
}

/**
 * 「⋯」：在按钮底下弹正文区那张右键菜单。按在名字、批注上的那几项按选区开头那个字认（右键时认的是鼠标底下）。
 * 菜单开着时浮条不出来；点了一项之后选区还在的，停稳了弹回来。
 */
function openMore(pane: Pane, btn: HTMLElement): void {
  const area = pane.area;
  const r = btn.getBoundingClientRect();
  const first = screenPos(pane, Math.min(area.selectionStart, area.selectionEnd));
  const at: MenuContext = {
    target: area,
    x: first ? first.x + 1 : r.left,
    y: first ? first.top + first.height / 2 : r.top,
    touch: lastPressWasTouch(),
  };
  const items = areaMenu(pane, at).map(
    (item): MenuItem =>
      item.sep || !item.run
        ? item
        : {
            ...item,
            run: () => {
              item.run?.();
              scheduleShow(pane);
            },
          }
  );
  hide();
  moreMenu = window.__nfShowMenu?.(items, r.left, r.bottom);
  if (moreMenu) {
    keepFocus(moreMenu);
  }
}

/** 某个字在屏幕上的位置（借高亮镜像层量，与名词补全的弹出框同一个办法）。量不了给 undefined。 */
function screenPos(pane: Pane, offset: number): { x: number; top: number; height: number } | undefined {
  const area = pane.area;
  const pos = measureOffset(pane, offset);
  if (!pos) {
    return undefined;
  }
  const rect = area.getBoundingClientRect();
  return {
    x: rect.left + area.clientLeft + pos.left - area.scrollLeft,
    top: rect.top + area.clientTop + pos.top - area.scrollTop,
    height: pos.height,
  };
}

/**
 * 摆位置：选区末尾那一行底下（手指选的让开把手）；放不下就摆到开头那一行上面；都不行（选区比可视区还大、量不了）就贴着编辑区
 * 可视部分的底边。横向以末尾那个字为中线，夹在屏幕里。
 */
function place(pane: Pane, box: HTMLElement): void {
  const area = pane.area;
  const rect = area.getBoundingClientRect();
  const viewH = window.visualViewport?.height ?? window.innerHeight;
  const top = Math.max(rect.top, 0) + EDGE;
  const bottom = Math.min(rect.bottom, viewH) - EDGE;
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const start = screenPos(pane, Math.min(area.selectionStart, area.selectionEnd));
  const end = screenPos(pane, Math.max(area.selectionStart, area.selectionEnd));
  const below = end ? end.top + end.height + (lastPressWasTouch() ? HANDLE_ROOM : ABOVE_GAP) : Infinity;
  const above = start ? start.top - ABOVE_GAP - h : -Infinity;
  let y = below + h <= bottom ? below : above >= top ? above : bottom - h;
  y = Math.max(top, Math.min(y, bottom - h));
  const mid = end?.x ?? rect.left + rect.width / 2;
  const x = Math.max(EDGE, Math.min(mid - w / 2, window.innerWidth - w - EDGE));
  box.style.left = `${Math.round(x)}px`;
  box.style.top = `${Math.round(y)}px`;
}

/** 连点两下选中的那一段：正文按分段格式认，别的文件是那一行；两头的空白（缩进）不要。空行给 undefined。 */
function tapRange(text: string, at: number, prose: boolean): TextRange | undefined {
  let start: number;
  let end: number;
  if (prose) {
    ({ start, end } = paragraphRangeAt(text, at, paragraphStyle()));
  } else {
    start = at > 0 ? text.lastIndexOf('\n', at - 1) + 1 : 0;
    const nl = text.indexOf('\n', at);
    end = nl < 0 ? text.length : nl;
  }
  while (start < end && /\s/u.test(text[start])) {
    start++;
  }
  while (end > start && /\s/u.test(text[end - 1])) {
    end--;
  }
  return start < end ? { start, end } : undefined;
}

/** 选中光标所在那一段并弹浮条。选不出来（空行、预览、没开文件）返回 false。 */
function selectParagraph(pane: Pane): boolean {
  const file = pane.activeFile();
  if (!file || pane.isPreviewing()) {
    return false;
  }
  const area = pane.area;
  const range = tapRange(area.value, Math.min(area.selectionStart, area.selectionEnd), isProse(file));
  if (!range) {
    return false;
  }
  area.focus();
  area.setSelectionRange(range.start, range.end);
  show(pane);
  return true;
}

/** 全选整个文件并重新弹浮条（回来的那一发 selectionchange 与 `shown` 一致，不收）。 */
function selectAll(pane: Pane): void {
  const area = pane.area;
  area.focus();
  area.setSelectionRange(0, area.value.length);
  show(pane);
}

/**
 * 手指点正文区：认连点两下——隔得够近（时间、屏幕上）、两下落在同一行。第二下选中那一段，并截住这一下 `click`（不再弹名词 /
 * 批注浮窗）。落在两行上的是先后点了两处，不算。
 */
function onClick(e: MouseEvent): void {
  const pane = paneOfArea(e.target);
  if (!pane || !lastPressWasTouch()) {
    lastTap = null;
    return;
  }
  const now = Date.now();
  const area = pane.area;
  const offset = area.selectionStart;
  const prev = lastTap;
  lastTap = { pane, x: e.clientX, y: e.clientY, offset, at: now };
  if (
    !prev ||
    prev.pane !== pane ||
    now - prev.at > DOUBLE_TAP_MS ||
    Math.hypot(e.clientX - prev.x, e.clientY - prev.y) > DOUBLE_TAP_SLOP ||
    area.value.slice(Math.min(prev.offset, offset), Math.max(prev.offset, offset)).includes('\n')
  ) {
    return;
  }
  lastTap = null;
  if (selectParagraph(pane)) {
    e.stopPropagation();
  }
}

function onSelectionChange(): void {
  const pane = paneOfArea(document.activeElement);
  if (!pane) {
    if (shown) {
      hide();
    }
    return;
  }
  const area = pane.area;
  // 自己设的那一段（连点两下）回来的这一发：没变，不收。
  if (shown?.pane === pane && shown.start === area.selectionStart && shown.end === area.selectionEnd) {
    return;
  }
  scheduleShow(pane);
}

const hooked = new WeakSet<Pane>();

function hook(pane: Pane): void {
  if (hooked.has(pane)) {
    return;
  }
  hooked.add(pane);
  const area = pane.area;
  area.addEventListener('focus', () => {
    announce(true);
    // 程序把焦点放回来（关了批注的小框）、选区还在：弹回来。
    scheduleShow(pane);
  });
  area.addEventListener('blur', () => {
    announce(false);
    composing = false;
    if (shown?.pane === pane || settle !== undefined) {
      hide();
    }
  });
  area.addEventListener('keydown', (e) => {
    // Esc 收掉了菜单、Ctrl+C 复制完选区还在：停稳了弹回来。组字中的按键等 compositionend。
    contextMenuUp = false;
    if (isImeComposing(e)) {
      hide();
    } else {
      scheduleShow(pane);
    }
  });
  area.addEventListener('compositionstart', () => {
    composing = true;
    hide();
  });
  area.addEventListener('compositionend', () => {
    composing = false;
    scheduleShow(pane);
  });
  // 右键弹了我们的菜单（`view/menu.ts` 接管了才会取消默认）：浮条让开，等按了别处、按了键再说。
  area.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) {
      contextMenuUp = true;
      hide();
    }
  });
  area.addEventListener('scroll', () => {
    if (shown?.pane === pane || settle !== undefined) {
      scheduleShow(pane);
    }
  });
}

/** 告诉宿主正文区有没有自己的选字浮条（Android 壳据此藏系统的选字条）。 */
function announce(own: boolean): void {
  window.dispatchEvent(new CustomEvent('nf-selection-ui', { detail: { own } }));
}

let installed = false;

/** 装一次（`index.ts`）。 */
export function installSelectionBar(): void {
  if (installed) {
    return;
  }
  installed = true;
  trackPointer();
  // 新的规范在 textarea 上发、冒泡上来；旧的 Chromium 只在 document 上发。捕获阶段两种都接得到。
  document.addEventListener('selectionchange', onSelectionChange, true);
  window.addEventListener('click', onClick, true);
  document.addEventListener(
    'pointerdown',
    (e) => {
      const target = e.target instanceof Node ? e.target : null;
      // 鼠标、笔在正文区里按下：要拖选了，松开再说。手指的选字是系统做的，没有「按着」这回事。
      mouseHeld = e.pointerType !== 'touch' && !!paneOfArea(target);
      if (target && (shown?.box.contains(target) || moreMenu?.contains(target))) {
        return;
      }
      contextMenuUp = false;
      // 按在别处：先收；选区还在、焦点也还在正文区（按下不夺焦点的按钮，如手机正文页的「↶」「↷」）停稳了再弹。
      const pane = shown?.pane ?? paneOfArea(document.activeElement);
      if (pane) {
        scheduleShow(pane);
      } else {
        hide();
      }
    },
    true
  );
  for (const type of ['pointerup', 'pointercancel'] as const) {
    document.addEventListener(
      type,
      () => {
        if (!mouseHeld) {
          return;
        }
        mouseHeld = false;
        const pane = paneOfArea(document.activeElement);
        if (pane) {
          scheduleShow(pane);
        }
      },
      true
    );
  }
  window.addEventListener('resize', () => {
    if (shown || settle !== undefined) {
      const pane = shown?.pane ?? paneOfArea(document.activeElement);
      if (pane) {
        scheduleShow(pane);
      } else {
        hide();
      }
    }
  });
  // 改了字就收；重画（保存、脏标记变了也会重画）只在换了文件、切了预览、选区没了时收。之后选区还在（撤销回来的）照样停稳了再弹。
  onEditorChange((ev) => {
    hook(ev.pane);
    if (shown?.pane === ev.pane && (ev.type !== 'render' || ev.pane.activeFile() !== shown.file || !hasSelection(ev.pane))) {
      scheduleShow(ev.pane);
    }
  });
  for (const pane of Object.values(panes)) {
    if (pane) {
      hook(pane);
    }
  }
}
