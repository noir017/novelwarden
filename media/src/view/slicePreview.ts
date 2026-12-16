/**
 * 工程页角色、设定行右键「按章看…」：写第 N 章时这张卡（这条设定）按章切好的样子（`core/views/slicePreview.ts`，与 `brief` / `write`
 * 带进上下文的是同一个切片；只读、不调模型、不写盘）。
 *
 * 借 `providerModal` 那一层遮罩（同写前简报预览，样式也借它的 `bp-` 那几样），里面从上到下：章号输入框与「看」、摘要（底稿提醒、
 * 按切片没带的、已揭开的暗设）、切好的全文（`<pre>`，能选中复制）。打开就按缺省章号要一次；回 `slicePreview` 只认自己发的那个
 * `requestId`（回复是广播；连点两下只认最后一下）。前端只画、什么都不记；关掉（× / Esc）就丢掉面板。
 */
import { clear, el as mk, maybeById, setHidden } from '../dom';
import type { OutMessage, SlicePreview } from '../protocol';
import { linkBtn } from './buttons';
import { closeBriefPreview } from './briefPreview';
import { closeCheckpoints } from './checkpoints';
import { closeForm } from './form';
import { el } from './refs';
import { vscode } from './store';

type SlicePreviewMessage = Extract<OutMessage, { type: 'slicePreview' }>;

interface Panel {
  root: HTMLElement;
  body: HTMLElement;
  input: HTMLInputElement;
  relPath: string;
  requestId: string;
}

let panel: Panel | null = null;
let seq = 0;

/** 角色、设定行右键「按章看…」。`name` 只用在标题上；`chapter` 是缺省看的那一章（下一章要写的）。 */
export function openSlicePreview(relPath: string, name: string, chapter: number): void {
  closeForm();
  closeCheckpoints();
  closeBriefPreview();
  const root = mk('div', 'bp-panel sp-panel');
  const ask = mk('div', 'bp-summary sp-ask');
  ask.appendChild(mk('span', 'bp-sum-text', '写第几章时的样子：'));
  const input = mk('input', 'sp-chapter') as HTMLInputElement;
  input.type = 'number';
  input.min = '1';
  input.value = String(Math.max(1, chapter));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      request();
    }
  });
  ask.append(input, linkBtn('看', () => request()));
  const body = mk('div', 'sp-body');
  root.append(ask, body);
  panel = { root, body, input, relPath, requestId: '' };
  el.providerModalTitle.textContent = `按章看 · ${name}`;
  clear(el.providerModalBody);
  el.providerModalBody.appendChild(root);
  setHidden(el.providerModal, false);
  request();
}

/** × / Esc：丢掉面板。这一层已经被别人占了的话只丢自己的状态，不去藏别人的弹窗。 */
export function closeSlicePreview(): void {
  if (!panel) {
    return;
  }
  const mine = owns();
  panel = null;
  if (mine) {
    setHidden(el.providerModal, true);
    clear(el.providerModalBody);
  }
}

function owns(): boolean {
  return (
    !!panel && panel.root.isConnected && el.providerModalBody.contains(panel.root) && !el.providerModal.classList.contains('hidden')
  );
}

/** 遮罩上的 × 与 Esc（合并视图盖在上面时 Esc 不归这里；输入法组字时的 Esc 是输入法的）。 */
export function installSlicePreview(): void {
  el.providerModalClose.addEventListener('click', () => closeSlicePreview());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panel || e.isComposing || e.keyCode === 229) {
      return;
    }
    const merge = maybeById('mergeModal');
    if (merge && !merge.classList.contains('hidden')) {
      return;
    }
    closeSlicePreview();
  });
}

function request(): void {
  if (!panel) {
    return;
  }
  const chapter = Number(panel.input.value);
  clear(panel.body);
  if (!Number.isInteger(chapter) || chapter < 1) {
    panel.body.appendChild(mk('p', 'hint bp-status bp-error', '章号要是 ≥ 1 的整数。'));
    return;
  }
  seq += 1;
  panel.requestId = `slice-${Date.now().toString(36)}-${seq}`;
  panel.body.appendChild(mk('p', 'hint bp-status', `正在切第 ${chapter} 章时的样子…`));
  vscode.postMessage({ type: 'requestSlicePreview', requestId: panel.requestId, relPath: panel.relPath, chapter });
}

/** 收 `slicePreview`：只认自己正开着、最后发的那一个。 */
export function renderSlicePreview(msg: SlicePreviewMessage): void {
  if (!owns()) {
    panel = null;
    return;
  }
  const p = panel!;
  if (msg.requestId !== p.requestId) {
    return;
  }
  clear(p.body);
  if (!msg.preview) {
    p.body.appendChild(mk('p', 'hint bp-status bp-error', msg.error ?? '没切出来。'));
    return;
  }
  build(p.body, msg.preview);
}

function build(root: HTMLElement, v: SlicePreview): void {
  root.appendChild(
    mk(
      'p',
      'hint bp-lead',
      `写第 ${v.chapter} 章时，写前简报与写正文带进上下文的${v.kind === 'character' ? '这张角色卡' : '这条设定'}：只带第 ${v.chapter} 章之前的「变化」，` +
        '暗设只带条首挂了〈伏笔名〉、那条伏笔在这一章之前收过的。'
    )
  );
  const notes = [
    v.warning,
    v.cut ? `按切片没带：${v.cut}` : '',
    v.revealed.length > 0 ? `已揭开的暗设 ${v.revealed.length} 条` : '',
    v.hidden > 0 ? `没揭开的暗设 ${v.hidden} 条不带` : '',
  ].filter(Boolean);
  if (notes.length > 0) {
    const ul = mk('ul', 'sp-notes');
    for (const n of notes) {
      ul.appendChild(mk('li', undefined, n));
    }
    root.appendChild(ul);
  }
  const full = mk('details', 'bp-full');
  full.open = true;
  full.appendChild(mk('summary', undefined, `切好的全文（${v.text.length} 字）`));
  full.appendChild(mk('pre', 'bp-text', v.text));
  root.appendChild(full);
}
