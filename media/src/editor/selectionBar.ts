/**
 * 触屏的选字浮条（独立版内置编辑器）：手指在正文区选中一段字，选区停稳 {@link SETTLE_MS} 毫秒后，在它下面（下面放不下就上面）
 * 弹一排按钮——功能模块挂的在前（批注挂「批注」，`api.ts` 的 `addSelectionAction`），接着「复制｜剪切｜粘贴」（`clipboard.ts`），
 * 没全选时末尾再挂「全选」（选中整个文件、浮条留着，好接着复制 / 剪切）。
 * **手指连点两下**某一段：选中这一整段（正文按工程的分段格式认，`focusCore.ts` 的 `paragraphRangeAt`；别的文件就是那一行；
 * 两头的空白不选），当场弹出来。手指长按正文我们的右键菜单不弹（`view/menu.ts`），系统选中一个词，浮条跟着出来。
 *
 * - **只认手指**（`touch.ts` 的 `lastPressWasTouch`：最近一次按下是手指）：鼠标选字照旧右键菜单，不弹浮条。
 * - **系统的选字条**：手机浏览器里它还在（贴在选区上方），所以浮条摆在选区下面、让开两头的把手。正文区拿到焦点时在 window 上发
 *   `nf-selection-ui { own: true }`、失焦发 false；Android 壳听这个，选中一段时不弹系统那一条（光标那一下的「粘贴」照旧是系统的，
 *   见 src/shells/android/README.md）。没有壳的地方没人听，页面也不问是不是在壳里。
 * - **按钮按下不夺焦点**（`pointerdown` / `mousedown` 取消默认）：选区留在正文区里，`run` 时还读得到。
 * - **连点的第二下不弹浮窗**：在 window 的捕获阶段截住那一下 `click`，名词、批注那两只「手指点一下就弹」的浮窗不再弹
 *   （第一下弹出来的，第二下按下时它们自己收了）。
 * - **收起**：选区收拢、打字、输入法组字、失焦、按在浮条外面、换文件 / 切预览 / 改字；选区变了、滚动、窗口改大小（软键盘起落）
 *   先收，停稳了选区还在再弹。
 */
import { el } from '../dom';
import { lastPressWasTouch, trackPointer } from '../touch';
import { isProse, onEditorChange, selectionActions } from './api';
import type { OpenFile, Pane } from './api';
import { areaCopy, areaCut, areaPaste } from './clipboard';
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

/** 这一块此刻有没有能弹浮条的选区：焦点在它的正文区里、开着文件、不在预览、选中了字。 */
function hasSelection(pane: Pane): boolean {
  const area = pane.area;
  return (
    document.activeElement === area && !!pane.activeFile() && !pane.isPreviewing() && area.selectionStart !== area.selectionEnd
  );
}

/** 先收起，停稳了还是手指选的、选区还在再弹。 */
function scheduleShow(pane: Pane): void {
  hide();
  if (!lastPressWasTouch() || !hasSelection(pane)) {
    return;
  }
  settle = setTimeout(() => {
    settle = undefined;
    if (lastPressWasTouch() && hasSelection(pane)) {
      show(pane);
    }
  }, SETTLE_MS);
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
    for (const type of ['pointerdown', 'mousedown'] as const) {
      btn.addEventListener(type, (e) => e.preventDefault());
    }
    btn.addEventListener('click', () => {
      hide();
      b.run();
    });
    box.appendChild(btn);
  }
  document.body.appendChild(box);
  shown = { pane, file, start: area.selectionStart, end: area.selectionEnd, box };
  place(pane, box);
}

/**
 * 摆位置：选区末尾那一行底下、让开把手；放不下就摆到开头那一行上面；都不行（选区比可视区还大、量不了）就贴着编辑区可视部分的
 * 底边。横向以末尾那个字为中线，夹在屏幕里。位置借高亮镜像层量（`measureOffset`，与名词补全的弹出框同一个办法）。
 */
function place(pane: Pane, box: HTMLElement): void {
  const area = pane.area;
  const rect = area.getBoundingClientRect();
  const viewH = window.visualViewport?.height ?? window.innerHeight;
  const top = Math.max(rect.top, 0) + EDGE;
  const bottom = Math.min(rect.bottom, viewH) - EDGE;
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  const onScreen = (offset: number) => {
    const pos = measureOffset(pane, offset);
    return (
      pos && {
        x: rect.left + area.clientLeft + pos.left - area.scrollLeft,
        top: rect.top + area.clientTop + pos.top - area.scrollTop,
        height: pos.height,
      }
    );
  };
  const start = onScreen(Math.min(area.selectionStart, area.selectionEnd));
  const end = onScreen(Math.max(area.selectionStart, area.selectionEnd));
  const below = end ? end.top + end.height + HANDLE_ROOM : Infinity;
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
  area.addEventListener('focus', () => announce(true));
  area.addEventListener('blur', () => {
    announce(false);
    if (shown?.pane === pane) {
      hide();
    }
  });
  for (const type of ['keydown', 'compositionstart'] as const) {
    area.addEventListener(type, () => {
      if (shown?.pane === pane || settle !== undefined) {
        hide();
      }
    });
  }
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
      if (shown && !shown.box.contains(e.target as Node)) {
        hide();
      }
    },
    true
  );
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
  // 改了字就收；重画（保存、脏标记变了也会重画）只在换了文件、切了预览、选区没了时收。
  onEditorChange((ev) => {
    hook(ev.pane);
    if (shown?.pane === ev.pane && (ev.type !== 'render' || ev.pane.activeFile() !== shown.file || !hasSelection(ev.pane))) {
      hide();
    }
  });
  for (const pane of Object.values(panes)) {
    if (pane) {
      hook(pane);
    }
  }
}
