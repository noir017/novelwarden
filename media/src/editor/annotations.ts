/**
 * 批注（独立版内置编辑器）：选中一段、标上「删除 / 修改 / 增加 / 其它」，可以附一句说明；外部 agent 经 MCP 的
 * `annotations` 工具读了去改，改完把那一条删掉。格式与定位在 core 的 `model/annotation.ts`，跟着改动挪、交给 Agent 那句话在
 * `annotationsCore.ts`，批注面板在 `annotationsPanel.ts`。**不调模型**（第 4 条）。
 *
 * - **加**：右键「加批注…」、触屏选字浮条上的「批注」（`selectionBar.ts`）、`Ctrl+Alt+M`（Mac 上 ⌥⌘M）、「编辑 → 加批注…」、批注面板上的「＋」。弹一个小框：四颗模式按钮
 *   （`Alt+1`…`Alt+4` 也能挑，记住上一次挑的）、一句说明（「其它」必填）、桌面端 `Enter` 加 / `Shift+Enter` 换行、触屏端 `Enter` 直接换行、`Esc` 取消；
 *   未提交的内容按操作上下文暂存，误关重开不丢失，点「复原」恢复初始状态。
 *   没选中就批光标所在那一段（`makeAnchor`）。原文与位置按编辑区里的字算——没保存的字也算。
 * - **看**：高亮镜像层的 `annotations` 图层，一种模式一个颜色（删除是删除线）；鼠标停在上面弹一张小卡片（模式、说明）；
 *   右键这段字给「改…」「删掉」「在批注面板里看」。**手指点在上面**弹同一张卡片（软键盘开着也弹），
 *   底下一排「修改｜删掉｜面板」；卡片跟着点的那个字走（键盘弹起、正文滚动时重摆），打字、点别处、滚出编辑区就收。
 * - **跟着字走**：作者在编辑区里改字，批过的那段跟着挪、跟着伸缩（`mapLiveRange`，不是镜像层那条「压上就丢」）。磁盘上的位置
 *   由网关在每次写盘时挪好（core 的 `workspace/annotationFollow.ts`，保存也是一次写盘），所以保存回执到了、或者磁盘上变过
 *   （agent 改了正文、删了一条，下一次 `state` 推送）就重问一次批注（带指纹，没变只回指纹），重新定位。找不到的不画，面板上标
 *   「原文已改动」，可以「圈选中的字」重新圈定（{@link reanchorToSelection}）。
 */
import { el } from '../dom';
import { projectStorageKey, toast } from '../globals';
import type { MenuItem } from '../globals';
import {
  clipQuoteText,
  isAnnotationResolved,
  makeAnchor,
  modeSpec,
} from '../protocol';
import type { Annotation, AnnotationMode, AnnotationOp, InMessage, OutMessage } from '../protocol';
import { avoidSoftKeyboard, lastPointerWasTouch, lastPressWasTouch } from '../touch';
import { onMessage } from '../vscodeApi';
import { activeEditor, addAreaMenu, addKeyHandler, addSelectionAction, editorOf, onEditorChange } from './api';
import type { OpenFile, Pane } from './api';
import { diffChange } from './checkCore';
import { askDialog } from './dialog';
import {
  clearHighlights,
  measureOffset,
  nextFrame,
  rangeAtPoint,
  scrollToOffset,
  setHighlights,
  tooLargeToHighlight,
} from './highlight';
import type { HighlightRange } from './highlight';
import { MODE_CHOICES, annotationClass, locateLive, mapLiveRange } from './annotationsCore';
import type { LiveRange } from './annotationsCore';
import { storedPrefs, setStoredPrefs } from './paragraphState';
import { matchesKey, matchesShortcut } from './shortcuts';
import { panes } from './store';

/** 高亮镜像层上的图层名。 */
export const ANNOTATIONS_LAYER = 'annotations';
/** 鼠标停多久弹卡片。 */
const HOVER_DELAY_MS = 350;
/** 偏好里记上一次挑的模式。 */
const MODE_PREF = 'annotationMode';
/** 批注弹窗未提交草稿的 localStorage 键（按工程分键）。 */
const DRAFT_KEY = 'novelforge.annotations.drafts';
/** 最多保留的未提交草稿条数。 */
const MAX_DRAFTS = 20;

// ---------------------------------------------------------------- 状态

/** 后端给的一份文件的批注（还没定位）。 */
interface FileState {
  sig: string;
  items: Annotation[];
  /** 磁盘上可能变过（来了一次 `state` 推送），下次显示它的时候问一次。 */
  stale?: boolean;
}

/** 一份开着的文件里批注此刻的位置（编辑区里的字，没保存的也算）。 */
interface Live {
  /** 算这些位置时编辑区里的字。 */
  draft: string;
  /** 算的是哪一份批注。 */
  sig: string;
  items: Annotation[];
  ranges: Map<string, LiveRange>;
}

const states = new Map<string, FileState>();
const lives = new WeakMap<OpenFile, Live>();
/** 面板上正看着的那一条（编辑区里那一段另画一层深色）。 */
let current: { path: string; id: string } | null = null;
const listeners = new Set<() => void>();
let post: (msg: InMessage) => void = () => {};
let seq = 0;

/** 编辑区里显示的那一份（textarea 把 `\r\n` 归一成 `\n`，位置都按它算）。 */
function shown(file: OpenFile): string {
  return file.draft.includes('\r') ? file.draft.replace(/\r\n?/g, '\n') : file.draft;
}

function workspaceOpen(): boolean {
  return !document.body.classList.contains('no-workspace');
}

/** 批注变了（到了新的一份、作者改了字挪了位置）：面板据此重画。 */
export function onAnnotationsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let notifyQueued = false;
function notify(): void {
  if (notifyQueued) {
    return;
  }
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch (err) {
        console.error(err);
      }
    }
  });
}

/** 这份文件手上的批注（还没拿到时 undefined）。 */
export function annotationsOf(path: string): readonly Annotation[] | undefined {
  return states.get(path)?.items;
}

/** 某块编辑区里开着的这份文件。 */
function openFileOf(path: string): { pane: Pane; file: OpenFile } | undefined {
  for (const pane of Object.values(panes)) {
    const file = pane?.files.get(path);
    if (pane && file) {
      return { pane, file };
    }
  }
  return undefined;
}

/**
 * 这份文件里批注此刻在哪：开着的按编辑区里的字（含没保存的），没开着的 undefined（面板改用后端按磁盘定位的那份）。
 * 返回 id → 位置、全文（算第几段用）。
 */
export function livePositions(path: string): { ranges: ReadonlyMap<string, LiveRange>; text: string } | undefined {
  const open = openFileOf(path);
  const live = open && liveOf(open.file);
  return live ? { ranges: live.ranges, text: live.draft } : undefined;
}

/** 算好（或跟上）一份开着的文件里批注的位置。还没有这份的批注时 undefined。 */
function liveOf(file: OpenFile): Live | undefined {
  const st = states.get(file.path);
  if (!st || st.items.length === 0) {
    lives.delete(file);
    return undefined;
  }
  const text = shown(file);
  let live = lives.get(file);
  if (live && live.draft !== text) {
    // 没看见的改动（撤销 / 重做、组字、磁盘上的新版换进来）：按前后两份的差挪一下。
    const change = diffChange(live.draft, text);
    if (change) {
      shiftLive(live, change);
    }
    live.draft = text;
  }
  if (!live || live.sig !== st.sig) {
    // 拿到了新的一份批注：圈的字与位置都没变的那几条照旧用跟到现在的位置（作者在批过的句子里改的字还算它的）；跟到现在的
    // 那段正好就是新的原文（刚保存完、网关挪好了）也照旧。其余按字现找。
    const fresh = locateLive(text, st.items);
    if (live) {
      for (const item of st.items) {
        const old = live.items.find((o) => o.id === item.id);
        const kept = live.ranges.get(item.id);
        if (!old || !kept) {
          continue;
        }
        const same = old.quote === item.quote && old.start === item.start && old.end === item.end;
        if (same || (item.quote && text.slice(kept.start, kept.end) === item.quote)) {
          fresh.set(item.id, kept);
        }
      }
    }
    live = { draft: text, sig: st.sig, items: st.items, ranges: fresh };
    lives.set(file, live);
  }
  return live;
}

function shiftLive(live: Live, change: Parameters<typeof mapLiveRange>[1]): void {
  for (const [id, r] of [...live.ranges]) {
    const next = mapLiveRange(r, change);
    if (next) {
      live.ranges.set(id, next);
    } else {
      live.ranges.delete(id);
    }
  }
}

// ---------------------------------------------------------------- 收发

/** 问过、还没回话的几份（换标签、重画都会想问，在路上的不再发）。 */
const asking = new Set<string>();

function request(path: string): void {
  if (!workspaceOpen() || asking.has(path)) {
    return;
  }
  asking.add(path);
  post({ type: 'requestAnnotations', requestId: `ann-${++seq}`, path, have: states.get(path)?.sig });
}

/** 两块编辑区此刻显示着的那几份。 */
function shownPaths(): Set<string> {
  const out = new Set<string>();
  for (const pane of Object.values(panes)) {
    if (pane?.activePath) {
      out.add(pane.activePath);
    }
  }
  return out;
}

/** 这几份文件现在开着（两块编辑区的全部标签）。 */
function openPaths(): Set<string> {
  const out = new Set<string>();
  for (const pane of Object.values(panes)) {
    for (const path of pane?.files.keys() ?? []) {
      out.add(path);
    }
  }
  return out;
}

function onAnnotations(msg: Extract<OutMessage, { type: 'annotations' }>): void {
  asking.delete(msg.path);
  const known = states.get(msg.path);
  if (!msg.items) {
    // 只回了指纹（别人问的、或者手上这份还是最新的）。对不上就自己再问一次。
    if (known?.sig === msg.sig) {
      known.stale = false;
    } else if (openPaths().has(msg.path)) {
      request(msg.path);
    }
    return;
  }
  if (known?.sig === msg.sig) {
    known.stale = false;
    return;
  }
  states.set(msg.path, { sig: msg.sig, items: msg.items });
  redrawPath(msg.path);
  notify();
}

/** 发一次改动，等回执。出错 toast，回 undefined。 */
const pendingOps = new Map<string, (msg: Extract<OutMessage, { type: 'annotationOpDone' }>) => void>();

export function sendAnnotationOp(path: string, op: AnnotationOp): Promise<{ ok: boolean; id?: string }> {
  const requestId = `annop-${++seq}`;
  return new Promise((resolve) => {
    pendingOps.set(requestId, (msg) => {
      if (!msg.ok && msg.error) {
        toast(`批注没改成：${msg.error}`, true);
      }
      resolve({ ok: msg.ok, ...(msg.id ? { id: msg.id } : {}) });
    });
    post({ type: 'annotationOp', requestId, path, op });
  });
}

// ---------------------------------------------------------------- 画

function draw(pane: Pane): void {
  const file = pane.activeFile();
  if (!file) {
    return;
  }
  const live = liveOf(file);
  if (!live || tooLargeToHighlight(live.draft)) {
    clearHighlights(pane, ANNOTATIONS_LAYER);
    return;
  }
  const ranges: HighlightRange[] = [];
  for (const item of live.items) {
    const r = live.ranges.get(item.id);
    if (r && r.end > r.start) {
      const isCurrent = current?.path === file.path && current.id === item.id;
      ranges.push({ start: r.start, end: r.end, cls: annotationClass(item.mode, isCurrent, isAnnotationResolved(item)) });
    }
  }
  setHighlights(pane, ANNOTATIONS_LAYER, ranges);
}

function redrawPath(path: string): void {
  for (const pane of Object.values(panes)) {
    if (pane && pane.activePath === path) {
      draw(pane);
    }
  }
}

/** 面板上点了一条：编辑区里那一段画深一层。 */
export function setCurrentAnnotation(path: string | null, id?: string): void {
  const before = current?.path;
  current = path && id ? { path, id } : null;
  if (before) {
    redrawPath(before);
  }
  if (path) {
    redrawPath(path);
  }
}

// ---------------------------------------------------------------- 跳过去

/** 打开（已经开着就切到）这份文件，选中这一条批注那一段、滚过去。找不到说一句。 */
export function revealAnnotation(path: string, id: string): void {
  const open = openFileOf(path);
  if (!open) {
    pendingReveal = { path, id, until: Date.now() + 10_000 };
    post({ type: 'openEditor', path });
    return;
  }
  const { pane } = open;
  if (pane.activePath !== path) {
    pane.activate(path);
  }
  if (pane.isPreviewing()) {
    pane.setPreviewing(false);
  }
  const file = pane.activeFile();
  const live = file && liveOf(file);
  const r = live?.ranges.get(id);
  setCurrentAnnotation(path, id);
  if (!r) {
    toast('这条批注批的那段字已经找不到了（原文改过或删掉了）。');
    return;
  }
  const area = pane.area;
  area.focus({ preventScroll: true });
  area.setSelectionRange(r.start, r.end);
  scrollToOffset(pane, r.start, { onlyIfHidden: true });
}

let pendingReveal: { path: string; id: string; until: number } | null = null;

// ---------------------------------------------------------------- 加批注

interface FormDraft {
  note: string;
  mode?: AnnotationMode;
}

/** 内存兜底（隐私模式等 localStorage 不可写时仍保住同次会话里的草稿）。 */
const memDrafts = new Map<string, FormDraft>();

function isMode(v: unknown): v is AnnotationMode {
  return MODE_CHOICES.some((c) => c.mode === v);
}

function readDraftStore(): Record<string, FormDraft> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(projectStorageKey(DRAFT_KEY)) || 'null');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const out: Record<string, FormDraft> = {};
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (v && typeof v === 'object' && typeof (v as { note?: unknown }).note === 'string') {
          const m = (v as { mode?: unknown }).mode;
          out[k] = isMode(m) ? { note: (v as { note: string }).note, mode: m } : { note: (v as { note: string }).note };
        }
      }
      return out;
    }
  } catch {
    /* 坏值或隐私模式当没有 */
  }
  return {};
}

function writeDraftStore(store: Record<string, FormDraft>): void {
  try {
    const keys = Object.keys(store);
    if (keys.length === 0) {
      localStorage.removeItem(projectStorageKey(DRAFT_KEY));
      return;
    }
    while (keys.length > MAX_DRAFTS) {
      const oldest = keys.shift();
      if (oldest) {
        delete store[oldest];
      }
    }
    localStorage.setItem(projectStorageKey(DRAFT_KEY), JSON.stringify(store));
  } catch {
    /* 写不进去时只在内存里保住 */
  }
}

function loadFormDraft(key: string | undefined): FormDraft | undefined {
  if (!key) {
    return undefined;
  }
  const stored = readDraftStore()[key];
  if (stored) {
    memDrafts.set(key, stored);
    return stored;
  }
  return memDrafts.get(key);
}

function saveFormDraft(key: string | undefined, draft: FormDraft | undefined): void {
  if (!key) {
    return;
  }
  const store = readDraftStore();
  if (!draft) {
    memDrafts.delete(key);
    delete store[key];
  } else {
    memDrafts.set(key, draft);
    delete store[key];
    store[key] = draft;
  }
  writeDraftStore(store);
}

/** 小框：挑模式、写一句说明。回作者填的，取消回 undefined。`pickMode: false` 是只改说明的变体（不挑模式）。 */
export function annotationForm(spec: {
  title: string;
  quote?: string;
  mode?: AnnotationMode;
  pickMode: boolean;
  note?: string;
  placeholder: string;
  submit: string;
  draftKey?: string;
}): Promise<{ mode: AnnotationMode; note: string } | undefined> {
  return new Promise((resolve) => {
    const previous = document.activeElement as HTMLElement | null;
    const overlay = el('div', 'modal-overlay ann-form-overlay');
    const box = el('div', 'modal ann-form');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', spec.title);
    const head = el('div', 'modal-head');
    head.appendChild(el('span', 'modal-title', spec.title));
    const body = el('div', 'modal-body');
    if (spec.quote) {
      body.appendChild(el('blockquote', 'ann-form-quote', clipQuoteText(spec.quote, 120)));
    }
    const initialMode: AnnotationMode = spec.mode ?? 'modify';
    const initialNote = spec.note ?? '';
    const saved = loadFormDraft(spec.draftKey);
    let mode: AnnotationMode = spec.pickMode && saved?.mode ? saved.mode : initialMode;
    const chips: HTMLButtonElement[] = [];
    const hint = el('p', 'ann-form-hint hint');
    const note = el('textarea', 'ann-form-note');
    note.rows = 3;
    note.value = saved ? saved.note : initialNote;
    if (avoidSoftKeyboard()) {
      note.enterKeyHint = 'enter';
    }
    const reset = el('button', 'secondary ann-form-reset', '复原');
    reset.type = 'button';
    reset.title = initialNote ? '丢弃暂存内容，恢复成原来的批注' : '清空已暂存的输入';
    const ok = el('button', 'primary', spec.submit);
    ok.type = 'button';
    const isDirty = () => note.value !== initialNote || (spec.pickMode && mode !== initialMode);
    const persistDraft = () => {
      if (!spec.draftKey) {
        return;
      }
      const keep = initialNote ? isDirty() : note.value !== '';
      saveFormDraft(spec.draftKey, keep ? { note: note.value, ...(spec.pickMode ? { mode } : {}) } : undefined);
    };
    const sync = () => {
      for (const chip of chips) {
        const on = chip.dataset.mode === mode;
        chip.classList.toggle('active', on);
        chip.setAttribute('aria-pressed', String(on));
      }
      const m = modeSpec(mode);
      hint.textContent = spec.pickMode ? `${m.brief}${m.needsNote ? '（要写一句说明）' : '说明可以不写。'}` : '';
      note.placeholder = spec.pickMode && m.needsNote ? '写清楚要怎么做（必填）' : spec.placeholder;
      ok.disabled = spec.pickMode && m.needsNote && !note.value.trim();
      reset.disabled = !isDirty();
    };
    if (spec.pickMode) {
      const row = el('div', 'ann-form-modes');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', '批注模式');
      for (const choice of MODE_CHOICES) {
        const chip = el('button', `chip-btn ann-chip ann-chip-${choice.mode}`, choice.label);
        chip.type = 'button';
        chip.dataset.mode = choice.mode;
        chip.title = `${choice.brief}（Alt+${choice.key}）`;
        chip.addEventListener('click', () => {
          mode = choice.mode;
          persistDraft();
          sync();
          note.focus();
        });
        chips.push(chip);
        row.appendChild(chip);
      }
      body.append(row, hint);
    }
    body.appendChild(note);
    const foot = el('div', 'modal-foot');
    const cancel = el('button', 'secondary', '取消');
    cancel.type = 'button';
    foot.append(reset, cancel, ok);
    body.appendChild(foot);
    box.append(head, body);
    overlay.appendChild(box);

    const finish = (value: { mode: AnnotationMode; note: string } | undefined) => {
      overlay.remove();
      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
      resolve(value);
    };
    const submit = () => {
      if (ok.disabled) {
        return;
      }
      saveFormDraft(spec.draftKey, undefined);
      finish({ mode, note: note.value.trim() });
    };
    ok.addEventListener('click', submit);
    reset.addEventListener('click', () => {
      mode = initialMode;
      note.value = initialNote;
      saveFormDraft(spec.draftKey, undefined);
      sync();
      note.focus();
    });
    cancel.addEventListener('click', () => finish(undefined));
    overlay.addEventListener('mousedown', (e) => {
      if (e.target === overlay) {
        finish(undefined);
      }
    });
    note.addEventListener('input', () => {
      persistDraft();
      sync();
    });
    box.addEventListener('keydown', (e) => {
      // 不往下传：别让编辑器、页面上的快捷键（Ctrl+S 之类）在作者写说明时抢了先。
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(undefined);
      } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
        // 触屏 / 手机端回车直接换行（软键盘没有 Shift+Enter）；Ctrl/Cmd+Enter 照样提交，桌面端 Enter 仍直接提交。
        if (e.ctrlKey || e.metaKey || !avoidSoftKeyboard()) {
          e.preventDefault();
          submit();
        }
      } else if (spec.pickMode && e.altKey) {
        // 按键位认（Mac 上 ⌥1 打出来的是「¡」）。
        const choice = MODE_CHOICES.find((c) => matchesKey(e, `Alt+${c.key}`));
        if (choice) {
          e.preventDefault();
          mode = choice.mode;
          persistDraft();
          sync();
        }
      }
    });
    sync();
    document.body.appendChild(overlay);
    note.focus();
  });
}

function lastMode(): AnnotationMode {
  const m = storedPrefs()[MODE_PREF];
  return MODE_CHOICES.some((c) => c.mode === m) ? (m as AnnotationMode) : 'modify';
}

/** 给这一块编辑区当前的选区（没选中就是光标那一段）加批注。 */
export async function addAnnotationAt(pane: Pane | undefined): Promise<void> {
  if (!workspaceOpen()) {
    toast('先打开一个工程。');
    return;
  }
  const ed = editorOf(pane);
  if (!ed) {
    toast('先在编辑区里打开一份文件，选中要批的字。');
    return;
  }
  if (ed.pane.isPreviewing()) {
    ed.pane.setPreviewing(false);
  }
  const { file, area } = ed;
  const text = area.value;
  const got = makeAnchor(text, area.selectionStart, area.selectionEnd);
  if (!got.ok) {
    toast(got.reason);
    return;
  }
  const answer = await annotationForm({
    title: '加批注',
    quote: got.anchor.quote,
    mode: lastMode(),
    pickMode: true,
    placeholder: '说明（可以不写）：要怎么改、为什么',
    submit: '加批注',
    draftKey: `add:${file.path}`,
  });
  if (!answer) {
    return;
  }
  setStoredPrefs({ [MODE_PREF]: answer.mode });
  // 框开着的时候作者可能又改了字：按现在的字重算一次（批的还是同一段，找不到就用当时的）。
  const now = area.value === text ? got : makeAnchor(area.value, got.start, got.end);
  const anchor = now.ok && now.anchor.quote === got.anchor.quote ? now.anchor : got.anchor;
  const r = await sendAnnotationOp(file.path, { kind: 'add', mode: answer.mode, note: answer.note, ...anchor });
  if (r.ok) {
    toast(`已加批注（${modeSpec(answer.mode).label}）。`);
  }
}

/** 改模式或说明。 */
export async function editAnnotationNote(path: string, item: Annotation): Promise<void> {
  const answer = await annotationForm({
    title: `改批注 ${item.id}`,
    quote: item.quote,
    mode: item.mode,
    pickMode: true,
    note: item.note,
    placeholder: '说明（可以不写）',
    submit: '保存',
    draftKey: `edit:${path}:${item.id}`,
  });
  if (answer) {
    await sendAnnotationOp(path, { kind: 'edit', id: item.id, mode: answer.mode, note: answer.note });
  }
}

/** 删掉：从文件里移掉，旧版在历史版本里。 */
export function closeAnnotation(path: string, item: Annotation): void {
  void sendAnnotationOp(path, { kind: 'close', id: item.id }).then((r) => {
    if (r.ok) {
      toast(`批注 ${item.id} 已删掉（「版本」里找得回来）。`);
    }
  });
}

/** 标为已解决：保留编号、引文与说明，不再算待处理。 */
export function resolveAnnotation(path: string, item: Annotation): void {
  void sendAnnotationOp(path, { kind: 'resolve', id: item.id }).then((r) => {
    if (r.ok) {
      toast(`批注 ${item.id} 已标为已解决。`);
    }
  });
}

/** 重新打开：恢复为待处理。 */
export function reopenAnnotation(path: string, item: Annotation): void {
  void sendAnnotationOp(path, { kind: 'reopen', id: item.id }).then((r) => {
    if (r.ok) {
      toast(`批注 ${item.id} 已重新打开。`);
    }
  });
}
/**
 * 清空这一份的全部批注（作者一般一次交一章给 agent、agent 一次改完）：先问一句，旧版在历史版本里，编号不重置。
 * 「全书」那一页不给：一下清全书太容易误伤。
 */
export async function clearAnnotationsOf(path: string): Promise<void> {
  const n = annotationsOf(path)?.length ?? 0;
  if (n === 0) {
    toast('这份文件没有批注。');
    return;
  }
  const answer = await askDialog({
    title: '清空本文件批注',
    message: `删掉这份文件的 ${n} 条批注？「版本」里找得回来。`,
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'clear', label: `清空 ${n} 条`, danger: true },
    ],
    cancel: 'cancel',
  });
  if (answer !== 'clear') {
    return;
  }
  const r = await sendAnnotationOp(path, { kind: 'clear' });
  if (r.ok) {
    toast(`已清空 ${n} 条批注（「版本」里找得回来）。`);
  }
}

// ---------------------------------------------------------------- 卡片与右键

/** 鼠标（手指）底下的那一条批注。 */
function annotationAt(pane: Pane, x: number, y: number): { file: OpenFile; item: Annotation; range: LiveRange } | undefined {
  const file = pane.activeFile();
  if (!file || pane.isPreviewing()) {
    return undefined;
  }
  const hit = rangeAtPoint(pane, ANNOTATIONS_LAYER, x, y);
  const live = hit && liveOf(file);
  if (!hit || !live) {
    return undefined;
  }
  // 几条叠在一起时挑最短的那条（里面那一层）。
  let best: { item: Annotation; range: LiveRange } | undefined;
  for (const item of live.items) {
    const r = live.ranges.get(item.id);
    if (r && r.start <= hit.start && r.end >= hit.end && (!best || r.end - r.start < best.range.end - best.range.start)) {
      best = { item, range: r };
    }
  }
  return best && { file, ...best };
}

let tip: HTMLElement | null = null;
let tipFor: { pane: Pane; id: string } | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
/** 手指点出来的那张卡片跟着哪份文件里的哪个字走（点下去时光标落的位置）。鼠标悬停的卡片没有这个。 */
let tapped: { pane: Pane; file: OpenFile; offset: number } | null = null;

function hideTip(): void {
  if (hoverTimer !== undefined) {
    clearTimeout(hoverTimer);
    hoverTimer = undefined;
  }
  tip?.remove();
  tip = null;
  tipFor = null;
  tapped = null;
}

interface TipAction {
  label: string;
  run: () => void;
}

/** 手指点出来的卡片底下那一排：与右键这段字的几项一样。 */
function tipActions(path: string, item: Annotation): TipAction[] {
  const resolved = isAnnotationResolved(item);
  return [
    resolved
      ? { label: '重新打开', run: () => reopenAnnotation(path, item) }
      : { label: '已解决', run: () => resolveAnnotation(path, item) },
    { label: '修改', run: () => void editAnnotationNote(path, item) },
    { label: '删掉', run: () => closeAnnotation(path, item) },
    { label: '面板', run: () => openPanel?.(path, item.id) },
  ];
}

/** 卡片。`actions` 给了就是手指点出来的：底下一排按钮（按下不夺焦点）；没给是鼠标悬停的，底下一行说右键能做什么。 */
function buildTip(item: Annotation, actions?: TipAction[]): HTMLElement {
  const m = modeSpec(item.mode);
  const resolved = isAnnotationResolved(item);
  const box = el('div', `ann-tip ann-tip-${item.mode}${resolved ? ' ann-tip-resolved' : ''}${actions ? ' ann-touch' : ''}`);
  box.setAttribute('role', 'tooltip');
  const head = el('div', 'ann-tip-head');
  head.append(el('span', `ann-badge ann-badge-${item.mode}`, m.label));
  if (resolved) {
    head.append(el('span', 'ann-status ann-status-resolved', '已解决'));
  }
  head.append(el('span', 'ann-id', item.id));
  box.appendChild(head);
  box.appendChild(item.note ? el('div', 'ann-tip-note', item.note) : el('div', 'ann-tip-note ann-empty', m.brief));
  if (actions) {
    const row = el('div', 'ann-tip-actions');
    for (const action of actions) {
      const btn = el('button', 'chip-btn', action.label);
      btn.type = 'button';
      for (const type of ['pointerdown', 'mousedown'] as const) {
        btn.addEventListener(type, (e) => e.preventDefault());
      }
      btn.addEventListener('click', () => {
        hideTip();
        action.run();
      });
      row.appendChild(btn);
    }
    box.appendChild(row);
  } else {
    box.appendChild(el('div', 'ann-tip-foot', `右键这段字：${resolved ? '重新打开' : '标为已解决'}、改、删掉、在批注面板里看`));
  }
  return box;
}

function placeTip(box: HTMLElement, x: number, y: number): void {
  const gap = 18;
  const left = Math.max(4, Math.min(x - 12, window.innerWidth - box.offsetWidth - 4));
  const below = y + gap;
  const top = below + box.offsetHeight > window.innerHeight - 4 && y - gap - box.offsetHeight >= 4 ? y - gap - box.offsetHeight : below;
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

function showTip(pane: Pane, item: Annotation, x: number, y: number, touch: boolean): void {
  tip?.remove();
  const path = pane.activePath!;
  tip = buildTip(item, touch ? tipActions(path, item) : undefined);
  tipFor = { pane, id: item.id };
  document.body.appendChild(tip);
  placeTip(tip, x, y);
}

/**
 * 手指点出来的卡片摆在点的那一行上面（上面放不下摆下面；名词浮窗摆在点的那一下下面，两只不叠），并跟着那个字走：点一下正文，
 * 软键盘随即弹起、页面变矮、编辑区收起章节条，正文为了露出光标还会滚一下——都按那个字现在的位置重摆，滚出编辑区才收。
 * 量不了（文字太大）就留在点下去的那个坐标上。
 */
function placeTapped(): void {
  if (!tip || !tapped) {
    return;
  }
  const { pane, offset } = tapped;
  const area = pane.area;
  const pos = measureOffset(pane, offset);
  if (!pos) {
    return;
  }
  const rect = area.getBoundingClientRect();
  const top = rect.top + area.clientTop + pos.top - area.scrollTop;
  if (rect.height > 0 && (top + pos.height <= rect.top || top >= rect.bottom)) {
    hideTip();
    return;
  }
  const gap = 8;
  const above = top - gap - tip.offsetHeight;
  const y = above >= Math.max(rect.top, 0) + 4 ? above : top + pos.height + gap;
  const x = rect.left + area.clientLeft + pos.left - area.scrollLeft;
  tip.style.left = `${Math.round(Math.max(4, Math.min(x - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 4)))}px`;
  tip.style.top = `${Math.round(y)}px`;
}

/** 手指点正文：点在批过的字上就弹卡片（软键盘开着也弹：批过的那段正是要回头改的）。 */
function onTap(pane: Pane, e: MouseEvent): void {
  if (!lastPressWasTouch()) {
    return;
  }
  const hit = annotationAt(pane, e.clientX, e.clientY);
  hideTip();
  if (!hit) {
    return;
  }
  showTip(pane, hit.item, e.clientX, e.clientY, true);
  // 光标此刻落在点下去的那个字上（浏览器在按下时放的）；不在这一段里（量不准时）就跟着这一段的开头。
  const at = pane.area.selectionStart;
  tapped = { pane, file: hit.file, offset: at >= hit.range.start && at <= hit.range.end ? at : hit.range.start };
  placeTapped();
}

/** 打开批注面板并定位到一条（`annotationsPanel.ts` 装上时给）。 */
let openPanel: ((path?: string, id?: string, opts?: { openFile?: boolean }) => void) | undefined;

export function setPanelOpener(fn: (path?: string, id?: string, opts?: { openFile?: boolean }) => void): void {
  openPanel = fn;
}

let pointer: { pane: Pane; x: number; y: number; dragging: boolean } | null = null;
let frame: number | undefined;

function probe(): void {
  frame = undefined;
  const p = pointer;
  if (!p) {
    return;
  }
  const hit = p.dragging ? undefined : annotationAt(p.pane, p.x, p.y);
  if (!hit) {
    if (tipFor) {
      hideTip();
    }
    return;
  }
  if (tipFor?.pane === p.pane && tipFor.id === hit.item.id) {
    return;
  }
  hideTip();
  tipFor = { pane: p.pane, id: hit.item.id };
  const { x, y } = p;
  hoverTimer = setTimeout(() => {
    hoverTimer = undefined;
    const again = annotationAt(p.pane, x, y);
    if (again && tipFor?.id === again.item.id) {
      showTip(p.pane, again.item, x, y, false);
    } else {
      hideTip();
    }
  }, HOVER_DELAY_MS);
}

const hooked = new WeakSet<Pane>();

function hook(pane: Pane): void {
  if (hooked.has(pane)) {
    return;
  }
  hooked.add(pane);
  const area = pane.area;
  area.addEventListener('mousemove', (e) => {
    // 手指点之后补发的兼容 mousemove 不当悬停，更不能把点出来的卡片收掉。
    if (lastPointerWasTouch() || tapped) {
      return;
    }
    pointer = { pane, x: e.clientX, y: e.clientY, dragging: e.buttons !== 0 };
    if (frame === undefined) {
      frame = nextFrame(probe);
    }
  });
  area.addEventListener('mouseleave', () => {
    pointer = null;
    if (!lastPointerWasTouch() && !tapped) {
      hideTip();
    }
  });
  area.addEventListener('click', (e) => onTap(pane, e));
  // 手指点出来的卡片：正文滚了跟着挪（键盘弹起时为了露出光标会滚一下），失焦不收（按卡片上的按钮不夺焦点，点别处另有人收）。
  area.addEventListener('scroll', () => {
    if (tipFor?.pane !== pane) {
      return;
    }
    if (tapped) {
      nextFrame(placeTapped);
    } else {
      hideTip();
    }
  });
  for (const type of ['keydown', 'wheel', 'compositionstart', 'blur', 'contextmenu', 'mousedown'] as const) {
    area.addEventListener(type, (e) => {
      if (e instanceof KeyboardEvent && ['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) {
        return;
      }
      if (tipFor?.pane === pane && !(type === 'blur' && tapped)) {
        hideTip();
      }
    });
  }
}

/** 右键：按在一条批注上给它的几项；有文件就给「加批注…」。 */
function menuItems(pane: Pane, at: { x: number; y: number }): MenuItem[] {
  const file = pane.activeFile();
  if (!file || !workspaceOpen()) {
    return [];
  }
  const out: MenuItem[] = [];
  const hit = annotationAt(pane, at.x, at.y);
  if (hit) {
    const { item } = hit;
    const label = `${modeSpec(item.mode).label}批注 ${item.id}`;
    const resolved = isAnnotationResolved(item);
    out.push(
      resolved
        ? { label: `重新打开${label}`, run: () => reopenAnnotation(file.path, item) }
        : { label: `标为已解决（${item.id}）`, run: () => resolveAnnotation(file.path, item) },
      { label: `改${label}…`, run: () => void editAnnotationNote(file.path, item) },
      { label: `删掉${label}`, run: () => closeAnnotation(file.path, item) },
      { label: '在批注面板里看', run: () => openPanel?.(file.path, item.id) }
    );
  }
  out.push({ label: '加批注…', run: () => void addAnnotationAt(pane) });
  const count = annotationsOf(file.path)?.length ?? 0;
  if (count > 0) {
    out.push({ label: `清空本文件批注（${count} 条）…`, run: () => void clearAnnotationsOf(file.path) });
  }
  return out;
}

// ---------------------------------------------------------------- 保存之后重问

/** 保存也是一次写盘，网关已经把批注的位置挪好了：有批注的这份重问一次（没变只回指纹）。 */
function onSaved(path: string): void {
  const st = states.get(path);
  if (!st || st.items.length === 0) {
    return;
  }
  st.stale = false;
  asking.delete(path);
  request(path);
}

// ---------------------------------------------------------------- 重新圈定

/**
 * 「圈选中的字」：这一条改圈编辑区里选中的那段（没选中就是光标那一段，同加批注）。原文改得认不出了、圈错了地方时用。
 * 要求这份文件就开在编辑区里。
 */
export async function reanchorToSelection(path: string, item: Annotation): Promise<void> {
  const open = openFileOf(path);
  const ed = open && editorOf(open.pane);
  if (!open || !ed || ed.file.path !== path) {
    toast('先在编辑区里打开这份文件，选中要圈的字，再点「圈选中的字」。');
    return;
  }
  const got = makeAnchor(ed.area.value, ed.area.selectionStart, ed.area.selectionEnd);
  if (!got.ok) {
    toast(got.reason);
    return;
  }
  const r = await sendAnnotationOp(path, { kind: 'reanchor', id: item.id, ...got.anchor });
  if (r.ok) {
    toast(`批注 ${item.id} 改圈了「${clipQuoteText(got.anchor.quote, 20)}」。`);
  }
}

// ---------------------------------------------------------------- 装配

let installed = false;

/** 装一次（`index.ts`）。 */
export function installAnnotations(send: (msg: InMessage) => void): void {
  if (installed) {
    return;
  }
  installed = true;
  post = send;
  addAreaMenu(menuItems);
  addSelectionAction({ label: '批注', run: (pane) => void addAnnotationAt(pane) });
  addKeyHandler((e, { pane }) => {
    if (!matchesShortcut(e, 'annotate')) {
      return false;
    }
    void addAnnotationAt(pane);
    return true;
  });
  // 标题栏「编辑 → 加批注… / 批注面板」（view.js 的 menubar 问、发）。
  window.addEventListener('nf-annotations-query', (e) => {
    e.detail.available = workspaceOpen();
    e.detail.canAdd = e.detail.available && !!activeEditor();
    e.detail.reason = e.detail.available ? (e.detail.canAdd ? undefined : '先在编辑区里打开一份文件。') : '先打开一个工程。';
  });
  window.addEventListener('nf-annotations-command', (e) => {
    if (e.detail.name === 'add') {
      void addAnnotationAt(activeEditor()?.pane);
    } else if (e.detail.name === 'openForFile' && e.detail.path) {
      openPanel?.(e.detail.path, undefined, { openFile: true });
    } else {
      openPanel?.(e.detail.path ?? activeEditor()?.file.path);
    }
  });

  onEditorChange((ev) => {
    if (ev.type === 'render') {
      hook(ev.pane);
      // 重画（保存、脏标记变了也会重画）：手指点出来的卡片还是同一份文件就跟着重摆，换了文件、切了预览才收。
      if (tipFor?.pane === ev.pane) {
        if (tapped && ev.pane.activeFile() === tapped.file && !ev.pane.isPreviewing()) {
          nextFrame(placeTapped);
        } else {
          hideTip();
        }
      }
      const file = ev.pane.activeFile();
      if (file) {
        const st = states.get(file.path);
        if (!st || st.stale) {
          if (st) {
            st.stale = false;
          }
          request(file.path);
        }
        draw(ev.pane);
      }
      return;
    }
    // 改了字：跟着挪（自己算，不按镜像层「压上就丢」那条），画在微任务里——镜像层的同步订阅先把各层平移完，这里再落新的一份。
    const live = lives.get(ev.file);
    if (live) {
      const text = shown(ev.file);
      const change = ev.change ?? diffChange(live.draft, text);
      if (change && live.draft !== text) {
        shiftLive(live, change);
      }
      live.draft = text;
      notify();
    }
    if (tipFor?.pane === ev.pane) {
      hideTip();
    }
    if (ev.pane.activeFile() === ev.file) {
      const pane = ev.pane;
      queueMicrotask(() => draw(pane));
    }
  });
  for (const pane of Object.values(panes)) {
    if (pane) {
      hook(pane);
    }
  }
  window.addEventListener('blur', hideTip);
  // 手指点出来的卡片：软键盘起落（窗口变了）跟着重摆；按在卡片外面就收（按在正文上的，松手时 onTap 再看要不要弹新的）。
  window.addEventListener('resize', () => {
    if (tapped) {
      nextFrame(placeTapped);
    }
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (tip && tapped && !tip.contains(e.target as Node)) {
        hideTip();
      }
    },
    true
  );
  window.addEventListener('nf-workspace-reset', () => {
    hideTip();
    states.clear();
    asking.clear();
    current = null;
    memDrafts.clear();
    notify();
  });

  onMessage((msg) => {
    switch (msg.type) {
      case 'annotations':
        onAnnotations(msg);
        return;
      case 'annotationOpDone': {
        const done = pendingOps.get(msg.requestId);
        if (done) {
          pendingOps.delete(msg.requestId);
          done(msg);
        }
        return;
      }
      case 'state':
        // 磁盘上可能变过（agent 回了话、改了正文）：显示着的几份当场问一次（没变的后端只回指纹），其余的记一笔，切过去时再问。
        for (const st of states.values()) {
          st.stale = true;
        }
        // 在路上的那几问也作废（断线重连时回话可能丢了），这一次重新问。
        asking.clear();
        queueMicrotask(() => {
          for (const path of shownPaths()) {
            const st = states.get(path);
            if (st) {
              st.stale = false;
            }
            request(path);
          }
        });
        return;
      case 'editorSaved':
        queueMicrotask(() => onSaved(msg.file.path));
        return;
      case 'editorOpen':
        if (pendingReveal && pendingReveal.path === msg.file.path) {
          const { path, id, until } = pendingReveal;
          pendingReveal = null;
          if (Date.now() <= until) {
            // 那份的批注可能还没到：到了再跳。
            const go = () => revealAnnotation(path, id);
            if (states.has(path)) {
              queueMicrotask(go);
            } else {
              request(path);
              const off = onAnnotationsChange(() => {
                if (states.has(path)) {
                  off();
                  go();
                }
              });
            }
          }
        }
        return;
    }
  });
}
