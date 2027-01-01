/**
 * 手机（平板上用手指时也是）正文页那一行小字（样式在 narrow.css）：标题栏下面一行，左边是页底状态栏里编辑区那一格（字数进度、
 * 今日码字、体检、保存状态——手机上不显示状态栏，这一格挪到这里，`#wbStatusEditor` 整块搬过来、id 不变；宽了再搬回去），
 * 右边「↶」「↷」「保存」三颗（手机键盘上没有 Ctrl+Z / Ctrl+S，自动保存缺省关）。
 *
 * - 三颗按下去不夺焦点：正在打字时点了，软键盘不收、光标还在原处。
 * - 「↶」「↷」亮灭看当前那份文件自己的撤销记录；「保存」亮灭跟着工具栏上那颗（它在 DOM 里、宽屏藏着），点了就是点它。
 * - 没有文件（只开着叙事线总览、候选稿之类）时这一行藏着；候选稿在同样的位置放它自己的版本行（同一套样式 `.ed-subbar`）。
 * 宽屏上这一行不显示（Ctrl+S、标签上的圆点、状态栏「未保存」）。
 */
import { el } from '../dom';
import { phoneScreen } from '../narrow';
import { onEditorChange } from './api';
import type { PaneRefs } from './paneElements';
import type { Pane } from './store';

/** 按下去不夺焦点的按钮（正在打字时点了，软键盘不收）。 */
function keepFocus(btn: HTMLButtonElement): HTMLButtonElement {
  btn.type = 'button';
  for (const type of ['pointerdown', 'mousedown'] as const) {
    btn.addEventListener(type, (e) => e.preventDefault());
  }
  return btn;
}

/** 页底状态栏里编辑区那一格原来在哪（搬回去用）。 */
let statusHome: { parent: Node; next: Node | null } | undefined;

/** 手机上把 `#wbStatusEditor` 搬进正文页那一行小字里，宽了搬回页底状态栏。 */
function placeStatus(slot: HTMLElement): void {
  const status = document.getElementById('wbStatusEditor');
  if (!status) {
    return;
  }
  if (phoneScreen()) {
    if (status.parentNode !== slot) {
      if (!statusHome && status.parentNode) {
        statusHome = { parent: status.parentNode, next: status.nextSibling };
      }
      slot.appendChild(status);
    }
  } else if (statusHome && status.parentNode === slot) {
    statusHome.parent.insertBefore(status, statusHome.next);
  }
}

/** 标题栏下面那一行：状态那一格的落脚处与「↶」「↷」「保存」。 */
export function installNarrowTools(refs: PaneRefs, pane: Pane): void {
  const row = el('div', 'ed-subbar ed-phone-tools');
  const slot = el('div', 'ed-phone-status');
  const undo = keepFocus(el('button', 'ed-tool-btn ed-tool-undo', '↶'));
  undo.title = '撤销';
  undo.setAttribute('aria-label', '撤销');
  undo.addEventListener('click', () => pane.undo());
  const redo = keepFocus(el('button', 'ed-tool-btn ed-tool-redo', '↷'));
  redo.title = '重做';
  redo.setAttribute('aria-label', '重做');
  redo.addEventListener('click', () => pane.redo());
  // 能不能撤销看当前那份文件自己的记录：打字、撤销、切文件之后都对一次。
  const syncHistory = () => {
    const history = pane.activeFile()?.history;
    undo.disabled = !history?.canUndo;
    redo.disabled = !history?.canRedo;
  };
  onEditorChange((ev) => {
    if (ev.pane !== pane) {
      return;
    }
    if (ev.type === 'render') {
      sync();
    } else {
      syncHistory();
    }
  });

  const save = keepFocus(el('button', 'primary ed-tool-save', '保存'));
  save.addEventListener('click', () => refs.saveBtn.click());

  // 没有文件时这一行藏着；「保存」亮灭跟着工具栏上那颗。
  const sync = () => {
    row.classList.toggle('hidden', refs.toolbar.classList.contains('hidden') || !pane.activeFile());
    save.disabled = refs.saveBtn.disabled;
    syncHistory();
  };
  new MutationObserver(sync).observe(refs.toolbar, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(sync).observe(refs.saveBtn, { attributes: true, attributeFilter: ['disabled'] });
  row.append(slot, el('span', 'spacer'), undo, redo, save);
  refs.toolbar.after(row);
  sync();

  // 状态那一格只有主区那一块收（手机上编辑区只有一块）。
  if (pane.id === 'main') {
    placeStatus(slot);
    window.addEventListener('resize', () => placeStatus(slot));
  }
}
