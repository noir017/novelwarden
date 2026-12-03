/**
 * 批注面板（独立版）：编辑区工具栏「批注」、「编辑 → 批注面板」、右键「在批注面板里看」打开。与全书查找替换一样**压在侧栏上**
 * （挂进 `#wbSide`、侧栏挂 `an-open`），编辑区一点都不挡；点活动栏上任一页签、×、`Esc` 收起。
 *
 * - **本文件**：编辑区当前那份文件的批注，按它在文里的先后排；位置按编辑区里的字（没保存的也算），找不到的标「原文已改动」。
 *   顶上「＋ 批注选中的字」。
 * - **全书**：全书有批注的文件，一份一组，位置按磁盘（后端 `views/annotations.ts` 定位好给）。点一条就打开那份、选中那一段。
 * - 每条：模式、轮到谁、第几段、原文、说明、最近两条回复；「回复…」「改…」「完成 / 删掉」，「本文件」那一页还有「圈选中的字」
 *   （原文改得认不出了、圈错了地方，改圈编辑区里选中的那段）。
 * - **交给 Agent**：把一句指令填进 Agent 页的输入框（`nf-agent-prefill`，view.js 的 `agent.ts` 接），**不替作者发**，同时给这几份
 *   各挂一个「批注」附件（`attachAnnotations`：发送那一刻按磁盘生成带 `<aN>` 标记的全文，托管 agent 第一轮就拿到全文）；没有
 *   Agent 页（插件版）就复制那句指令（agent 照它用 `annotations open` 自己看）。被批的文件在编辑器里还有没保存的修改时先问一句：
 *   agent 改的是磁盘上那一份。
 *
 * 不调模型（第 4 条）。数据与改动都经 `annotations.ts`。
 */
import { clear, el } from '../dom';
import { toast } from '../globals';
import { ANNOTATION_STATUS_LABEL, clipQuoteText, modeSpec, paragraphAt } from '../protocol';
import type { Annotation, AnnotationOverviewFile, InMessage } from '../protocol';
import { onMessage } from '../vscodeApi';
import { activeEditor, onEditorChange } from './api';
import {
  addAnnotationAt,
  annotationsOf,
  closeAnnotation,
  editAnnotationNote,
  livePositions,
  onAnnotationsChange,
  reanchorToSelection,
  replyAnnotation,
  revealAnnotation,
  setCurrentAnnotation,
  setPanelOpener,
} from './annotations';
import { agentPrompt } from './annotationsCore';
import { closeBookFind } from './bookFind';
import { askDialog } from './dialog';
import { revealEditor, revealSide } from './shell';
import { activePane, panes } from './store';
import type { Pane } from './store';

type View = 'file' | 'book';
type Filter = 'all' | 'open' | 'answered';

interface PanelDom {
  root: HTMLElement;
  tabs: Record<View, HTMLButtonElement>;
  filter: HTMLSelectElement;
  add: HTMLButtonElement;
  agent: HTMLButtonElement;
  copy: HTMLButtonElement;
  where: HTMLElement;
  list: HTMLElement;
}

let panel: PanelDom | null = null;
let view: View = 'file';
let filter: Filter = 'all';
/** 面板上选着的那一条。 */
let picked: { path: string; id: string } | null = null;
let book: AnnotationOverviewFile[] | null = null;
let bookRequest = '';
let post: (msg: InMessage) => void = () => {};
let seq = 0;

/** 一条要画的：批注本身、在哪份文件、第几段（找不到 undefined）、现在那段字。 */
interface Row {
  path: string;
  item: Annotation;
  para?: number;
  text?: string;
}

function side(): HTMLElement | null {
  return document.getElementById('wbSide');
}

export function isAnnotationsPanelOpen(): boolean {
  return !!panel && !panel.root.classList.contains('hidden');
}

/** 打开面板。给了 `path` / `id` 就切到那份文件那一页并选中那一条。 */
export function openAnnotationsPanel(path?: string, id?: string): void {
  if (document.body.classList.contains('no-workspace')) {
    toast('先打开一个工程。');
    return;
  }
  const p = ensurePanel();
  // 侧栏上同一时刻只压一块面板：全书查找替换开着就先收起（结果留着）。
  closeBookFind(false);
  p.root.classList.remove('hidden');
  side()?.classList.add('an-open');
  revealSide();
  if (path) {
    const shown = activeEditor()?.file.path;
    view = shown === path ? 'file' : 'book';
    picked = id ? { path, id } : null;
    setCurrentAnnotation(path, id);
  }
  if (view === 'book') {
    requestBook();
  }
  render();
  queueMicrotask(() => p.list.querySelector<HTMLElement>('.ann-item.picked')?.scrollIntoView({ block: 'nearest' }));
}

export function closeAnnotationsPanel(): void {
  if (!panel || !isAnnotationsPanelOpen()) {
    return;
  }
  panel.root.classList.add('hidden');
  side()?.classList.remove('an-open');
  setCurrentAnnotation(null);
}

function requestBook(): void {
  bookRequest = `annov-${++seq}`;
  post({ type: 'requestAnnotationsOverview', requestId: bookRequest });
}

// ---------------------------------------------------------------- DOM

function button(cls: string, text: string, title: string): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.title = title;
  return b;
}

function ensurePanel(): PanelDom {
  if (panel) {
    return panel;
  }
  const root = el('section', 'ann-panel hidden');
  root.setAttribute('aria-label', '批注');
  const head = el('div', 'ann-panel-head');
  const close = button('icon-btn', '×', '收起（Esc）');
  close.addEventListener('click', closeAnnotationsPanel);
  head.append(el('span', 'ann-panel-title', '批注'), close);

  const row = el('div', 'ann-panel-row');
  const tabs = {
    file: button('chip-btn ann-view', '本文件', '编辑区当前这份文件的批注'),
    book: button('chip-btn ann-view', '全书', '全书有批注的文件'),
  };
  for (const v of ['file', 'book'] as const) {
    tabs[v].addEventListener('click', () => {
      view = v;
      if (v === 'book') {
        requestBook();
      }
      render();
    });
  }
  const filterSel = el('select', 'ann-filter');
  for (const [value, label] of [
    ['all', '全部'],
    ['open', ANNOTATION_STATUS_LABEL.open],
    ['answered', ANNOTATION_STATUS_LABEL.answered],
  ] as const) {
    const opt = el('option', undefined, label);
    opt.value = value;
    filterSel.appendChild(opt);
  }
  filterSel.addEventListener('change', () => {
    filter = filterSel.value as Filter;
    render();
  });
  row.append(tabs.file, tabs.book, filterSel);

  const actions = el('div', 'ann-panel-row');
  const add = button('chip-btn', '＋ 批注选中的字', '给编辑区里选中的字加批注；没选中就批光标那一段（Ctrl+Alt+M）');
  add.addEventListener('click', () => {
    revealEditor();
    void addAnnotationAt(activePane);
  });
  const agent = button('chip-btn', '交给 Agent', '把一句指令填进 Agent 页的输入框（不替你发），带标记的全文挂成附件：让托管 agent 处理这些待处理的批注');
  agent.addEventListener('click', () => void handToAgent(false));
  const copy = button('chip-btn', '复制指令', '复制同一句指令，贴给外面连进来的 agent（Claude Code 之类）');
  copy.addEventListener('click', () => void handToAgent(true));
  actions.append(add, agent, copy);

  const where = el('div', 'ann-panel-where hint');
  const list = el('div', 'ann-list');
  root.append(head, row, actions, where, list);
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAnnotationsPanel();
    }
  });
  const sideEl = side();
  sideEl?.appendChild(root);
  // 反过来：全书查找替换打开了（侧栏挂上 bf-open），这一块收起。
  if (sideEl) {
    new MutationObserver(() => {
      if (sideEl.classList.contains('bf-open') && isAnnotationsPanelOpen()) {
        closeAnnotationsPanel();
      }
    }).observe(sideEl, { attributes: true, attributeFilter: ['class'] });
  }
  panel = { root, tabs, filter: filterSel, add, agent, copy, where, list };
  return panel;
}

// ---------------------------------------------------------------- 取数

/** 编辑区当前那份文件的几条，按在文里的先后（找不到的排最后）。 */
function fileRows(): { path?: string; rows: Row[] } {
  const ed = activeEditor();
  if (!ed) {
    return { rows: [] };
  }
  const path = ed.file.path;
  const items = annotationsOf(path) ?? [];
  const pos = livePositions(path);
  const rows: Row[] = items.map((item) => {
    const r = pos?.ranges.get(item.id);
    return r && pos
      ? { path, item, para: paragraphAt(pos.text, r.start), text: pos.text.slice(r.start, r.end) }
      : { path, item };
  });
  const at = (row: Row) => pos?.ranges.get(row.item.id)?.start ?? Number.MAX_SAFE_INTEGER;
  rows.sort((a, b) => at(a) - at(b));
  return { path, rows };
}

function keep(item: Annotation): boolean {
  return filter === 'all' || item.status === filter;
}

// ---------------------------------------------------------------- 画

function render(): void {
  if (!panel || !isAnnotationsPanelOpen()) {
    return;
  }
  const p = panel;
  for (const v of ['file', 'book'] as const) {
    p.tabs[v].classList.toggle('active', view === v);
    p.tabs[v].setAttribute('aria-pressed', String(view === v));
  }
  p.filter.value = filter;
  clear(p.list);
  if (view === 'file') {
    const { path, rows } = fileRows();
    p.add.disabled = !path;
    const shown = rows.filter((r) => keep(r.item));
    const open = rows.filter((r) => r.item.status === 'open').length;
    p.agent.disabled = p.copy.disabled = open === 0;
    p.where.textContent = path ? `${path} · ${rows.length} 条（待处理 ${open}）` : '编辑区里没有打开文件。';
    if (!path) {
      return;
    }
    if (shown.length === 0) {
      p.list.appendChild(
        el(
          'p',
          'ann-empty hint',
          rows.length === 0 ? '这份文件还没有批注。选中一段字，右键「加批注…」或按 Ctrl+Alt+M。' : '没有这个状态的批注。'
        )
      );
      return;
    }
    for (const row of shown) {
      p.list.appendChild(itemDom(row));
    }
    return;
  }
  p.add.disabled = true;
  if (!book) {
    p.where.textContent = '正在读全书的批注…';
    p.agent.disabled = p.copy.disabled = true;
    return;
  }
  const total = book.reduce((n, f) => n + f.items.length, 0);
  const open = book.reduce((n, f) => n + f.items.filter((i) => i.status === 'open').length, 0);
  p.agent.disabled = p.copy.disabled = open === 0;
  p.where.textContent = `全书 ${book.length} 份文件 · ${total} 条（待处理 ${open}）`;
  let any = false;
  for (const file of book) {
    const items = file.items.filter(keep);
    if (items.length === 0) {
      continue;
    }
    any = true;
    const group = el('div', 'ann-group');
    const title = el('div', 'ann-group-title', file.label);
    title.title = file.path + (file.missing ? '（这份文件现在读不到了）' : '');
    group.appendChild(title);
    for (const item of items) {
      group.appendChild(itemDom({ path: file.path, item, para: item.hit?.para, text: item.hit?.text }));
    }
    p.list.appendChild(group);
  }
  if (!any) {
    p.list.appendChild(el('p', 'ann-empty hint', total === 0 ? '全书还没有批注。' : '没有这个状态的批注。'));
  }
}

function itemDom(row: Row): HTMLElement {
  const { path, item } = row;
  const m = modeSpec(item.mode);
  const isPicked = picked?.path === path && picked.id === item.id;
  const box = el('div', `ann-item ann-item-${item.mode}${isPicked ? ' picked' : ''}`);
  const head = el('div', 'ann-item-head');
  head.append(
    el('span', `ann-badge ann-badge-${item.mode}`, m.label),
    el('span', `ann-status ann-status-${item.status}`, ANNOTATION_STATUS_LABEL[item.status]),
    el('span', 'ann-where', row.para ? `第 ${row.para} 段` : '原文已改动'),
    el('span', 'ann-id', item.id)
  );
  box.appendChild(head);
  const gone = row.para !== undefined && row.text === '';
  const quote = el('div', 'ann-quote', gone ? '（圈的字已经删光了，这里只剩一个位置）' : clipQuoteText(row.text ?? item.quote, 80));
  quote.title = row.para ? '点一下跳到这段字' : `批注时的原文：${item.quote}`;
  quote.addEventListener('click', () => {
    picked = { path, id: item.id };
    revealEditor();
    revealAnnotation(path, item.id);
    render();
  });
  box.appendChild(quote);
  box.appendChild(item.note ? el('div', 'ann-note', item.note) : el('div', 'ann-note ann-empty', m.brief));
  for (const reply of item.replies.slice(-2)) {
    box.appendChild(el('div', 'ann-reply', `${reply.who}（${reply.time}）：${reply.text}`));
  }
  const actions = el('div', 'ann-item-actions');
  const reply = button('chip-btn', '回复…', '补一句，这一条回到「待处理」，轮到 agent');
  reply.addEventListener('click', () => void replyAnnotation(path, item));
  const edit = button('chip-btn', '改…', '改模式或说明');
  edit.addEventListener('click', () => void editAnnotationNote(path, item));
  const done = button(
    'chip-btn',
    item.status === 'answered' ? '完成' : '删掉',
    '从批注文件里移掉（这一版在「版本」里找得回来）'
  );
  done.addEventListener('click', () => closeAnnotation(path, item));
  actions.append(reply, edit, done);
  if (view === 'file') {
    const again = button('chip-btn', '圈选中的字', '这一条改圈编辑区里选中的字（没选中就是光标那一段）：原文改得认不出了、圈错了地方时用');
    again.addEventListener('click', () => void reanchorToSelection(path, item));
    actions.appendChild(again);
  }
  box.appendChild(actions);
  return box;
}

// ---------------------------------------------------------------- 交给 Agent

/** 这次交出去的是哪几份、哪几条待处理的（面板上当前那一页）。 */
function scope(): { path?: string; count: number; paths: string[] } {
  if (view === 'file') {
    const { path, rows } = fileRows();
    return { path, count: rows.filter((r) => r.item.status === 'open').length, paths: path ? [path] : [] };
  }
  const files = (book ?? []).filter((f) => f.items.some((i) => i.status === 'open'));
  return { count: files.reduce((n, f) => n + f.items.filter((i) => i.status === 'open').length, 0), paths: files.map((f) => f.path) };
}

async function handToAgent(copyOnly: boolean): Promise<void> {
  const s = scope();
  if (s.count === 0) {
    toast('没有待处理的批注。');
    return;
  }
  // agent 改的是磁盘上那一份：编辑器里还有没保存的修改，交出去就会撞上冲突。
  const dirty: { pane: Pane; path: string }[] = [];
  for (const pane of Object.values(panes)) {
    for (const path of s.paths) {
      const file = pane?.files.get(path);
      if (pane && file && file.draft !== file.text) {
        dirty.push({ pane, path });
      }
    }
  }
  if (dirty.length > 0) {
    const answer = await askDialog({
      title: '先保存吗',
      message: 'agent 改的是磁盘上的那一份。这几份在编辑器里还有没保存的修改，不先保存的话，agent 一改就会和你的修改撞上冲突。',
      items: dirty.map((d) => ({ label: d.path })),
      buttons: [
        { value: 'cancel', label: '取消' },
        { value: 'skip', label: '不保存，照样交' },
        { value: 'save', label: '先保存', primary: true },
      ],
      cancel: 'cancel',
    });
    if (answer === 'cancel') {
      return;
    }
    if (answer === 'save') {
      for (const d of dirty) {
        d.pane.savePath(d.path, false);
      }
    }
  }
  const text = agentPrompt({ path: s.path, count: s.count });
  if (!copyOnly) {
    const detail = { text, handled: false };
    window.dispatchEvent(new CustomEvent('nf-agent-prefill', { detail }));
    if (detail.handled) {
      // 带标记的全文挂成附件（后端发送那一刻按磁盘生成）：托管 agent 第一轮就拿到全文，不用先调工具。
      (post as (m: unknown) => void)({ type: 'attachAnnotations', paths: s.paths });
      closeAnnotationsPanel();
      return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(copyOnly ? '指令已复制，贴给 agent 就行。' : '这里没有 Agent 页，指令已复制，贴给外面连进来的 agent 就行。');
  } catch {
    toast(`复制不了，手动抄这一句：${text}`, true);
  }
}

// ---------------------------------------------------------------- 工具栏那一颗

const toolbarButtons = new Map<Pane, HTMLButtonElement>();

/**
 * 编辑区工具栏上的「批注」：写着这份文件有几条（有待处理的标出来），点了开面板。窄屏上它跟着工具栏收进「⋯」。
 * 页面模板与 `createPaneElements` 里没有它，两块编辑区都由这里现造（挨着「外部打开」前面那一颗）。
 */
function syncToolbarButton(pane: Pane): void {
  let btn = toolbarButtons.get(pane);
  if (!btn?.isConnected) {
    const toolbar = pane.root.querySelector<HTMLElement>('.ed-toolbar');
    if (!toolbar) {
      return;
    }
    btn = button('chip-btn ann-toolbar-btn', '批注', '这份文件的批注（右键正文「加批注…」或 Ctrl+Alt+M 加一条）');
    btn.addEventListener('click', () => openAnnotationsPanel(pane.activePath ?? undefined));
    const external = toolbar.querySelector('.ed-external-btn');
    toolbar.insertBefore(btn, external?.previousElementSibling ?? external);
    toolbarButtons.set(pane, btn);
  }
  const path = pane.activePath;
  const items = (path && annotationsOf(path)) || [];
  const open = items.filter((i) => i.status === 'open').length;
  btn.textContent = items.length > 0 ? `批注 ${items.length}` : '批注';
  btn.classList.toggle('has-open', open > 0);
  btn.title =
    items.length > 0
      ? `这份文件有 ${items.length} 条批注，待处理 ${open} 条。点开看`
      : '这份文件还没有批注（右键正文「加批注…」或 Ctrl+Alt+M 加一条）';
}

function syncToolbarButtons(): void {
  for (const pane of Object.values(panes)) {
    if (pane) {
      syncToolbarButton(pane);
    }
  }
}

// ---------------------------------------------------------------- 装配

let installed = false;

export function installAnnotationsPanel(send: (msg: InMessage) => void): void {
  if (installed) {
    return;
  }
  installed = true;
  post = send;
  setPanelOpener(openAnnotationsPanel);

  onAnnotationsChange(() => {
    syncToolbarButtons();
    if (isAnnotationsPanelOpen()) {
      // 改过一条（作者点的、agent 回的）：全书那一页也重取一次。
      if (view === 'book') {
        requestBook();
      }
      render();
    }
  });
  onEditorChange((ev) => {
    if (ev.type !== 'render') {
      return;
    }
    syncToolbarButton(ev.pane);
    if (isAnnotationsPanelOpen() && view === 'file') {
      render();
    }
  });
  syncToolbarButtons();
  onMessage((msg) => {
    if (msg.type === 'annotationsOverview' && msg.requestId === bookRequest) {
      book = msg.files;
      render();
    } else if (msg.type === 'state' && isAnnotationsPanelOpen() && view === 'book') {
      requestBook();
    }
  });
  // 点活动栏上任一页签：收起面板，让那一页露出来。
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest?.('.tabbar .tab')) {
      closeAnnotationsPanel();
    }
  });
  window.addEventListener('nf-workspace-reset', () => {
    closeAnnotationsPanel();
    book = null;
    picked = null;
  });
}
