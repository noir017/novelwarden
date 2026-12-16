/**
 * 工程页章节行右键「预览写前简报」：外部 agent 写这一章正文前调 `brief` 拿到的原样（`core/views/briefPreview.ts`；只读、不调模型、
 * 不写盘，也不进 MCP 会话的去重账——作者看的永远是整份）。
 *
 * 复用 `providerModal` 那一层遮罩（同存档点：插件与独立版都装配了它），里面从上到下：
 *
 * - 一行说明（缺省参数是什么）；
 * - 摘要行「简报 X / Y 字 · 前文正文另 Z 字 · N 块」，末尾「复制全文」——同对话页上下文明细的摘要行与「复制完整上下文」；
 * - 块表：按输出顺序一块一行，块名与字数（前文正文标「独立预算」）；
 * - 「省略」「相关对象」逐行（没有就不画）；
 * - 全文（`<pre>`，原样，能选中复制）。
 *
 * 打开就发 `requestBriefPreview`，回 `briefPreview` 只认自己发的那个 `requestId`（回复是广播；连点两章只认最后一下）。
 * 「刷新」再要一次。前端只画、什么都不记；关掉（× / Esc）就丢掉面板。谁占着这一层遮罩的判断同存档点（`checkpoints.ts` 文件头）。
 */
import { clear, el as mk, maybeById, setHidden } from '../dom';
import type { BriefPreview, OutMessage } from '../protocol';
import { linkBtn } from './buttons';
import { closeCheckpoints } from './checkpoints';
import { closeForm } from './form';
import { el } from './refs';
import { vscode } from './store';
import { toast } from './toast';

type BriefPreviewMessage = Extract<OutMessage, { type: 'briefPreview' }>;

interface Panel {
  root: HTMLElement;
  chapter: number;
  label: string;
  requestId: string;
  preview?: BriefPreview;
}

let panel: Panel | null = null;
let seq = 0;

/** 章节行右键「预览写前简报」。`label` 是那一行的说法（「第 4 章《空匣》」），只用在标题上。 */
export function openBriefPreview(chapter: number, label: string): void {
  closeForm();
  closeCheckpoints();
  const root = mk('div', 'bp-panel');
  panel = { root, chapter, label, requestId: '' };
  el.providerModalTitle.textContent = `写前简报预览 · ${label}`;
  clear(el.providerModalBody);
  el.providerModalBody.appendChild(root);
  setHidden(el.providerModal, false);
  request();
}

/** × / Esc：丢掉面板。这一层已经被别人占了的话只丢自己的状态，不去藏别人的弹窗。 */
export function closeBriefPreview(): void {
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
export function installBriefPreview(): void {
  el.providerModalClose.addEventListener('click', () => closeBriefPreview());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !panel || e.isComposing || e.keyCode === 229) {
      return;
    }
    const merge = maybeById('mergeModal');
    if (merge && !merge.classList.contains('hidden')) {
      return;
    }
    closeBriefPreview();
  });
}

function request(): void {
  if (!panel) {
    return;
  }
  seq += 1;
  panel.requestId = `brief-${Date.now().toString(36)}-${seq}`;
  clear(panel.root);
  panel.root.appendChild(mk('p', 'hint bp-status', `正在拼第 ${panel.chapter} 章的写前简报…`));
  vscode.postMessage({ type: 'requestBriefPreview', requestId: panel.requestId, chapter: panel.chapter });
}

/** 收 `briefPreview`：只认自己正开着、最后发的那一个。 */
export function renderBriefPreview(msg: BriefPreviewMessage): void {
  if (!owns()) {
    panel = null;
    return;
  }
  const p = panel!;
  if (msg.requestId !== p.requestId) {
    return;
  }
  clear(p.root);
  if (!msg.preview) {
    p.root.appendChild(mk('p', 'hint bp-status bp-error', msg.error ?? '没拼出这一章的写前简报。'));
    p.root.appendChild(linkBtn('再试一次', () => request()));
    return;
  }
  p.preview = msg.preview;
  build(p.root, msg.preview);
}

function build(root: HTMLElement, v: BriefPreview): void {
  root.appendChild(
    mk(
      'p',
      'hint bp-lead',
      `外部 agent 写第 ${v.chapter} 章正文前只传章号调 brief 拿到的原样（字数预算 ${v.maxChars}、附前 1 章正文）。` +
        '只读，不调模型；同一会话里没改过的文风指南与全局要求，agent 后几次拿到的是一行说明，这里总是整份。'
    )
  );

  const sum = mk('div', 'bp-summary');
  const blocks = v.sections.length;
  const text = `简报 ${v.used} / ${v.maxChars} 字${v.ownChars > 0 ? ` · 前文正文另 ${v.ownChars} 字` : ''} · ${blocks} 块`;
  const label = mk('span', 'bp-sum-text', text);
  if (v.used > v.maxChars) {
    label.classList.add('over-budget');
  }
  const copy = linkBtn('复制全文', () => copyText(v.text));
  copy.title = '复制外部 agent 拿到的这份简报，原样';
  const again = linkBtn('刷新', () => request());
  again.title = '照磁盘上现在的样子重拼一次';
  sum.append(label, copy, again);
  root.appendChild(sum);

  const list = mk('ul', 'bp-sections');
  for (const s of v.sections) {
    const li = mk('li', s.own ? 'is-own' : undefined);
    li.appendChild(mk('span', 'label', s.title));
    if (s.own) {
      li.appendChild(mk('span', 'note', '独立预算，不占字数预算'));
    }
    li.appendChild(mk('span', 'chars', `${s.chars} 字`));
    list.appendChild(li);
  }
  root.appendChild(list);

  group(root, 'bp-omitted', `省略 · ${v.omitted.length} 条`, v.omitted, '这一章没有降级或省略什么。');
  group(root, 'bp-related', `相关对象 · ${v.related.length} 条`, v.related, '没有要另外补查的对象。');

  const full = mk('details', 'bp-full');
  full.open = true;
  full.appendChild(mk('summary', undefined, `全文（${v.text.length} 字）`));
  full.appendChild(mk('pre', 'bp-text', v.text));
  root.appendChild(full);
}

/** 「省略」「相关对象」：一行一条；空的给一句说明，不画空表。 */
function group(root: HTMLElement, cls: string, title: string, lines: readonly string[], empty: string): void {
  const box = mk('div', `bp-group ${cls}`);
  box.appendChild(mk('div', 'bp-group-head', title));
  if (lines.length === 0) {
    box.appendChild(mk('p', 'hint bp-empty', empty));
  } else {
    const ul = mk('ul');
    for (const line of lines) {
      ul.appendChild(mk('li', undefined, line));
    }
    box.appendChild(ul);
  }
  root.appendChild(box);
}

function copyText(text: string): void {
  if (!navigator.clipboard?.writeText) {
    toast('当前环境不支持剪贴板。', true);
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => toast(`已复制写前简报（${text.length} 字）。`),
    () => toast('浏览器没让写剪贴板。', true)
  );
}
