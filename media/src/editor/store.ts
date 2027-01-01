/**
 * 两块编辑区之间共享的那点东西：登记表、当前是哪一块、待恢复的草稿，
 * 以及刷新恢复用的 localStorage 读写。
 *
 * 单独一层的理由是打破环：`pane.ts`（一块编辑区的行为）要调 `persist()`、
 * 要认下自己是 activePane；而「有哪几块」这件事又得等 pane 造出来才知道。
 * 把状态放这儿，方向就只剩 index → pane → store 一条。
 */
import { announceEditorActive, projectStorageKey, toast } from '../globals';
import type { MenuItem } from '../globals';
import type { ChapterIndexEntry, EditorFileView, EditorOpenIntent, InMessage } from '../protocol';
import type { MenuEntry } from '../view/menubar';
import type { TextSelection } from './history';
import type { CarriedDraft, FileView, OpenFile, PaneId, RecoverySource } from './paneElements';
import { syncStatusDock } from './paneElements';

/** `Pane.applyEdit` 的选项。 */
export interface ApplyEditOptions {
  /**
   * 并进上一步撤销，而不是另起一步——例如成对标点补上的后半个，撤销时与前半个一起退。
   * 只往**刚记下的那一步**里并：上一步不存在、或中间撤销 / 重做过时照常另起一步。
   */
  join?: boolean;
  /**
   * 这一下是作者在名词补全里挑了一个名字（`names.ts`）：`edit` 事件的 `source` 报 `completion` 而不是 `program`，
   * 码字统计据此当作者打的字算（⚑，见 `writingStats.ts`）。别的程序改写不给。
   */
  source?: 'completion';
}

/** 一块编辑区对外的样子。createPane 的返回值实现它。 */
export interface Pane {
  readonly id: PaneId;
  /** 这块区的根节点，供整块显示/隐藏。 */
  readonly root: HTMLElement;
  /**
   * 这块区的 textarea（所有标签共用一个，显示的是当前文件）。**只读**它的 value 与选区；
   * 改内容一律走 `applyEdit`，直接写 `value` 会绕过撤销记账与脏标记。
   */
  readonly area: HTMLTextAreaElement;
  readonly files: Map<string, OpenFile>;
  activePath: string | null;
  activeFile(): OpenFile | undefined;
  /** 当前这一份是不是在 Markdown 预览里（textarea 藏着，收不到按键）。每个标签各记各的（`OpenFile.markdownPreview`）。 */
  isPreviewing(): boolean;
  /** 当前这一份有没有 Markdown 可预览（`.md` / `.markdown`）。 */
  canPreview(): boolean;
  /**
   * 当前这一份切到预览 / 切回编辑，两边滚到同一处（编辑区视口顶上那一行 ↔ 预览里对应的那一块，`previewSync.ts`）。
   * 要「先切回编辑」的地方（查找、体检、对比合并、点引文……）调 `setPreviewing(false)`——`activate` 只切标签、不改预览。
   * 没开文件、要预览的不是 Markdown 时返回 false。`focus: false`：焦点不动（缺省进正文区 / 预览）。
   */
  setPreviewing(on: boolean, opts?: { focus?: boolean }): boolean;
  hasDirty(): boolean;
  snapshot(): PaneSnapshot;
  /**
   * 切到这份文件（认下这一块、焦点进正文区；这一份在预览里就照旧在预览里、焦点进预览）。`focus: false`：只换这一块显示的
   * 那份，不抢「当前这一块」与焦点。
   */
  activate(path: string, opts?: { focus?: boolean }): void;
  /** 关一个标签。有未保存的修改时先问「保存 / 不保存 / 取消」（`closing.ts`），所以可能过一会儿才关、或者不关。 */
  closeFile(path: string): void;
  /** 关掉这几份，不再问（`closing.ts` 已经问过了）。不在这块里的跳过。 */
  discard(paths: string[]): void;
  /**
   * 不问不提示地移走一个文件。用于「同一路径被另一块编辑区接管」——
   * 那不是关闭，是搬家：返回要带过去的东西（未保存内容与撤销历史）好让新的一块接上；
   * 没开着这个文件时返回 false。
   */
  closeSilently(path: string): CarriedDraft | false;
  /**
   * 「移到另一侧」的搬出一半：不经后端，把这份文件连同未保存内容、撤销历史、冲突条、「磁盘上没了」、
   * 光标一起交出来（`carried.local`），`view` 是它此刻的基线（不重读磁盘）。没开着时 undefined。
   */
  moveOut(path: string): { view: EditorFileView; carried: CarriedDraft } | undefined;
  /**
   * 收一份文件（`editorOpen`，或「移到另一侧」从另一块搬来）。`intent` 是打开请求上带的那两个标记，
   * 后端原样带回：`preview` 开成临时标签（换掉这一块现有的临时标签），`replace` 没改过就在原位置换掉那一份。
   */
  upsertFile(incoming: EditorFileView, carried?: CarriedDraft, intent?: EditorOpenIntent): void;
  /** 临时标签转正（双击标签、右键「固定」、关掉「单击打开为临时标签」）。不是临时的什么都不做。 */
  pin(path: string): void;
  /**
   * **编辑区里唯一的程序改写入口**（缩进、成对标点、一键排版、全部替换、剪切 / 粘贴……都走它，
   * 不许直接写 `textarea.value`）。作用于这块区的**当前文件**。
   *
   * - **范围**：把 `[start, end)` 换成 `text`。位置按编辑区里**当下显示的文字**算，即
   *   `area.value` 的下标（与 `selectionStart` / `selectionEnd` 同一套）；越界的夹进去，
   *   `start > end` 时对调。整份替换就传 `0, area.value.length`。`text` 里的 `\r\n` / `\r`
   *   归一成 `\n`（textarea 只认 `\n`）。
   * - **选区**：`selection` 是改完之后的选区，位置按**新文字**算；缺省是光标落在插入文字末尾
   *   （`start + text.length`）。越界的夹进去。
   * - **撤销**：一次调用记**一步**，不与前后的打字合并（`opts.join` 例外，见 `ApplyEditOptions`）。
   *   撤销回到改之前的文字与改之前的选区，重做回到改之后的文字与 `selection`。
   * - **其余**：同时更新 `file.draft`、脏标记、状态栏、标签圆点、草稿持久化，清掉过期的冲突条，
   *   并发一条 `onEditorChange` 的 `edit`（`source: 'program'`；名词补全给了 `opts.source` 时是 `completion`）。
   *   预览模式下也能用，预览跟着重画。
   *
   * 返回内容是否真的变了：没开文件、或替换前后一字不差时返回 false（这时只设选区，不记撤销）。
   */
  applyEdit(start: number, end: number, text: string, selection?: TextSelection, opts?: ApplyEditOptions): boolean;
  /** 撤销当前文件的一步。没有可撤销的返回 false。 */
  undo(): boolean;
  /** 重做当前文件的一步。没有可重做的返回 false。 */
  redo(): boolean;
  save(force: boolean): void;
  /** 保存这一份（经 `saving.ts`：同一份同一时刻只有一个保存在路上；磁盘上没了的先问要不要重建）。 */
  savePath(path: string, force: boolean): void;
  /**
   * 切到这份文件、选中这一句并滚到它（五期：点审稿报告上的引文）。定位按 `locateQuote`——与后端
   * 校验引文同一个归一化。找不到返回 false。
   */
  reveal(path: string, quote: string): boolean;
  /** 三种保存回执都带着 `requestId`：不是这边在路上的那一次，就只当磁盘变了（`saving.ts` 的 `isMySave`）。 */
  applySaved(incoming: EditorFileView, requestId?: string): void;
  applyConflict(path: string, diskText: string, diskHash: string, requestId?: string): void;
  /**
   * 磁盘上这一份变了（`editorDiskChanged`；或别的窗口存了它，那条 `editorSaved` 不是这边要的）。
   * 没改过的标签就地换成新内容（记一步撤销、光标与滚动夹进新长度、正看着的在状态栏说一句），
   * 改过的一个字不动、挂冲突条、标签上标出来。**不切标签、不抢焦点。**
   */
  applyDiskChange(incoming: EditorFileView): void;
  /** 磁盘上已经没有这一份了（`editorDiskGone`）：标签标成已删除，正在路上的那次保存就此作罢。 */
  markGone(path: string, requestId?: string): void;
  /**
   * 编辑器知道的这一份在磁盘上的 hash，核对磁盘时带给后端：标成已删除的给空串（磁盘上又出现了就会回话），
   * 见过一份还没载入的磁盘新版就给那一份的（同一个新版不必再报一次），否则是保存基线。
   */
  knownDiskHash(path: string): string;
  /** 重画标签与状态栏（保存状态变了，`saving.ts` 调）。 */
  refresh(): void;
  /**
   * 换掉这份文件的乐观锁基线（`text` / `hash`，即「磁盘上是什么」），并收起它的冲突条。编辑区里的内容
   * 不动。冲突时「对比合并」采纳之后用（`editor/replace.ts`）：作者看过了磁盘上的那一份，之后照常保存。
   */
  rebase(path: string, text: string, hash: string): void;
  /**
   * 把一份从恢复弹窗挑出来的未保存草稿放进已打开的标签里（带着它自己的磁盘基线 `baseHash`）。
   * 若 `baseHash` 与当前磁盘版本不符则挂冲突条并暂停自动保存，绝不静默覆盖磁盘。文件未打开时返回 false。
   */
  restoreDraft(path: string, draft: string, baseHash?: string): boolean;
  /** 这一块开着的特殊标签（不对应文件，见 {@link SpecialTab}），按打开的先后。 */
  readonly specials: readonly string[];
  /**
   * 正显示着的特殊标签。显示它的时候这一块**没有当前文件**（`activePath` 是 null、`activeFile()` 是 undefined）：
   * 保存、查找、体检、历史版本这些「对当前文件做事」的都当这一块没开文件，不会对着藏在后面的那一份动手。
   */
  activeSpecial(): string | null;
  /**
   * 打开（已经开着就切到）一个特殊标签。同一个特殊标签同一时刻只在一块里：开在另一块里的先从那边拿走（同「一个路径只属于
   * 一块」）。`focus: false`：不认下「当前这一块」；`background`：只把标签放上标签条、不切过去（刷新恢复那些没在显示的）；
   * `restoring`：刷新恢复时打开的，不写 localStorage（文件还没回来，这时写下去会把它们从待恢复的清单里冲掉）。
   */
  openSpecial(id: string, opts?: { focus?: boolean; background?: boolean; restoring?: boolean }): void;
  /**
   * 关掉一个特殊标签；它正显示着就回到切过去之前的那份文件（还开着的话，否则最后一份）。`quiet`：换工程时一并关掉，
   * 不写 localStorage、不广播。
   */
  closeSpecial(id: string, opts?: { quiet?: boolean }): void;
}

export interface PaneSnapshot {
  open: { path: string; hash: string; draft?: string; preview?: boolean; markdownPreview?: boolean }[];
  /** 当前那份文件。特殊标签正显示着时是切过去之前的那一份（关掉特殊标签回到它）。 */
  active: string | null;
  /** 开着的特殊标签（叙事线总览，三期）。 */
  specials?: string[];
  /** 正显示着的特殊标签。 */
  special?: string;
}

// ---------------------------------------------------------------- 特殊标签

/**
 * 编辑区里**不对应文件**的标签（叙事线重做三期：「叙事线总览」；之后有「时间线总览」与「版本」的对比标签）。编辑区原本
 * 只认文件——标签就是一份打开的文件、显示的是 textarea——这是给它开的唯一一道口子：`pane.ts` 只认这个接口，不知道里面
 * 画的是什么；画的东西挂在这一块的 `.ed-stage` 上，盖住正文区（模块自己现造、自己藏）。
 *
 * - 标签排在文件标签前面，写 `label().title`，没有脏标记；点了切过去、× 与中键关掉、右键「关闭」加 `menu()` 给的几项。
 * - 切过去时这一块没有当前文件（见 `Pane.activeSpecial`）；切回一份文件、或从别处打开一份文件到这一块，它就藏起来。
 * - 刷新记着（`PaneSnapshot.specials` / `special`），恢复时先于文件打开，陆续回来的文件不把正显示着的它换下去；`transient` 的不记。
 */
export interface SpecialTab {
  /** 稳定的 id，记进 localStorage。 */
  readonly id: string;
  /** 标签上写什么、悬停看什么。 */
  label(): { title: string; tip: string };
  /** 这一块要显示它：挂上覆盖层（第一次现造）、露出来。每次重画都会调，要便宜、可以重复调。 */
  show(pane: Pane): void;
  /** 这一块不再显示它（切到了一份文件、关掉了、搬到了另一块）。 */
  hide(pane: Pane): void;
  /** 标签右键「关闭」之后的那几项。 */
  menu?(pane: Pane): MenuItem[];
  /** 它就是某一章的一面（候选稿）：标题栏照正文、细纲、草稿那样画，内容由它给（`titleBar.ts`）。 */
  chapterFace?(): SpecialChapterFace;
  /** 不进刷新恢复（「版本」的对比标签：看的是哪两版只在这一页里记着，刷新之后没有可画的）。 */
  readonly transient?: boolean;
}

/** 特殊标签当作某一章的一面时，标题栏要的那几样。控件、大小、位置都归标题栏，这里只给内容。 */
export interface SpecialChapterFace {
  no?: number;
  title: string;
  /** 这一章的正式条目；只有候选稿、还没建章时没有（另外三面置灰）。 */
  entry?: ChapterIndexEntry;
  /** 这一章有几份候选稿。 */
  count: number;
  pill: { text: string; cls: 'ok' | 'warn' | 'idle' };
  words: string;
  primary: { label: string; title: string; disabled: boolean; run: () => void; menu: () => MenuEntry[] };
  more: () => MenuEntry[];
  prev: { title: string; run?: () => void };
  next: { title: string; run?: () => void };
}

const specialTabs = new Map<string, SpecialTab>();

/** 登记一种特殊标签（模块装的时候）。 */
export function registerSpecialTab(tab: SpecialTab): void {
  specialTabs.set(tab.id, tab);
}

export function specialTabOf(id: string): SpecialTab | undefined {
  return specialTabs.get(id);
}

/** 哪一块开着这个特殊标签。同一时刻至多一块。 */
export function paneWithSpecial(id: string): Pane | undefined {
  return Object.values(panes).find((p) => p.specials.includes(id));
}

const LEGACY_STORE_KEY = 'novelforge.editor.v1';
const WINDOW_STORE_PREFIX = 'novelforge.editor.v1:w:';
const WINDOW_SESSION_KEY = 'novelforge.editor.window';

/** 每次页面加载唯一的内存实例号，绝不写进 sessionStorage；复制标签页时会与原标签页不同。 */
const instanceId = freshId();
/** 当前窗口的槽位号（存在 sessionStorage，刷新可续接，复制标签页发现冲突时立即分叉）。 */
let windowId: string | null = null;
/** 当前工程下本窗口正在使用的 localStorage 键，换工程前据此把旧工程的槽位标成 live: false。 */
let currentOwnStorageKey: string | null = null;
/** 本页已触发 pagehide（正在卸载或进 bfcache）：期间收到 storage 事件不反过来分叉回写。 */
let pageUnloaded = false;

/** 当前窗口里已恢复但尚未保存/丢弃的外部来源：path -> RecoverySource。 */
const recoverySources = new Map<string, RecoverySource>();
/** 最近一次本地备份写入是否失败（存储满、隐私模式等）。 */
let backupWriteFailed = false;
let backupWriteWarned = false;
const recoveryListeners = new Set<() => void>();

/** 一条可从恢复入口找回的未保存草稿（来自其他窗口、已关闭窗口或旧版备份）。 */
export interface RecoveryEntry {
  storageKey: string;
  windowId: string;
  live: boolean;
  path: string;
  pane: PaneId;
  hash: string;
  draft: string;
  updatedAt: number;
}

interface WindowSnapshot {
  v: 3;
  windowId: string;
  instanceId: string;
  live: boolean;
  updatedAt: number;
  panes: Record<string, PaneSnapshot>;
  activePane?: PaneId;
}

function freshId(): string {
  return `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

function isOpaqueOrigin(): boolean {
  try {
    return typeof location !== 'undefined' && location.origin === 'null';
  } catch {
    return true;
  }
}

function readSessionWindowId(): string | null {
  try {
    const raw = sessionStorage.getItem(WINDOW_SESSION_KEY);
    return raw && /^[a-z0-9-]+$/i.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeSessionWindowId(id: string): void {
  try {
    sessionStorage.setItem(WINDOW_SESSION_KEY, id);
  } catch {
    /* sessionStorage 不可写时退化为内存号 */
  }
}

function windowStorageKey(id: string): string {
  return projectStorageKey(`${WINDOW_STORE_PREFIX}${id}`);
}

function ensureWindowId(): string {
  if (!windowId) {
    windowId = readSessionWindowId() ?? freshId();
    writeSessionWindowId(windowId);
  }
  return windowId;
}

function forkWindowId(): string {
  let next = freshId();
  while (next === windowId) {
    next = freshId();
  }
  windowId = next;
  writeSessionWindowId(next);
  currentOwnStorageKey = windowStorageKey(next);
  return next;
}

function isCurrentProjectWindowKey(key: string): boolean {
  if (!key.startsWith(WINDOW_STORE_PREFIX)) {
    return false;
  }
  const suffix = projectStorageKey('');
  if (suffix) {
    return key.endsWith(suffix) && !key.slice(WINDOW_STORE_PREFIX.length, key.length - suffix.length).includes('@');
  }
  return !key.includes('@');
}

function listProjectWindowKeys(): string[] {
  if (isOpaqueOrigin()) {
    return [];
  }
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && isCurrentProjectWindowKey(key)) {
        keys.push(key);
      }
    }
  } catch {
    /* localStorage 不可读 */
  }
  return keys;
}

type StoredPane = { open?: unknown; active?: unknown; specials?: unknown; special?: unknown };

function parseStoredPanes(raw: unknown): Record<string, StoredPane> | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as { open?: unknown; active?: unknown; panes?: unknown };
  if (Array.isArray(obj.open)) {
    return { main: { open: obj.open, active: obj.active } };
  }
  if (obj.panes && typeof obj.panes === 'object') {
    return obj.panes as Record<string, StoredPane>;
  }
  return null;
}

function parseWindowSnapshot(raw: string | null): WindowSnapshot | null {
  if (!raw) {
    return null;
  }
  try {
    const obj = JSON.parse(raw) as Partial<WindowSnapshot> | null;
    if (!obj || typeof obj !== 'object' || !obj.panes || typeof obj.panes !== 'object') {
      return null;
    }
    return {
      v: 3,
      windowId: typeof obj.windowId === 'string' ? obj.windowId : '',
      instanceId: typeof obj.instanceId === 'string' ? obj.instanceId : '',
      live: obj.live === true,
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : 0,
      panes: obj.panes as Record<string, PaneSnapshot>,
      activePane: obj.activePane,
    };
  } catch {
    return null;
  }
}

function panesHaveDrafts(paneMap: Record<string, StoredPane> | null): boolean {
  if (!paneMap) {
    return false;
  }
  for (const data of Object.values(paneMap)) {
    if (Array.isArray(data?.open)) {
      for (const item of data.open as { draft?: unknown }[]) {
        if (typeof item?.draft === 'string') {
          return true;
        }
      }
    }
  }
  return false;
}

/** 清理已关闭且没有任何未保存草稿的窗口快照，绝不删带草稿的副本。 */
function pruneCleanClosedSlots(exceptKey?: string): boolean {
  let freed = false;
  try {
    const candidates: { key: string; updatedAt: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || key === exceptKey || !key.startsWith(WINDOW_STORE_PREFIX)) {
        continue;
      }
      const snap = parseWindowSnapshot(localStorage.getItem(key));
      if (!snap || (!snap.live && !panesHaveDrafts(snap.panes))) {
        candidates.push({ key, updatedAt: snap?.updatedAt ?? 0 });
      }
    }
    candidates.sort((a, b) => a.updatedAt - b.updatedAt);
    for (const c of candidates) {
      localStorage.removeItem(c.key);
      freed = true;
    }
  } catch {
    /* 清理失败不影响后续告警 */
  }
  return freed;
}

function setStorageWithGuard(key: string, value: string, hasDirty: boolean): boolean {
  if (isOpaqueOrigin()) {
    return true;
  }
  try {
    localStorage.setItem(key, value);
    if (backupWriteFailed) {
      backupWriteFailed = false;
      backupWriteWarned = false;
      notifyRecoveryChange();
    }
    return true;
  } catch {
    // 存储写满时先试着清掉已关闭且无草稿的干净快照，再重试一次；绝不动带草稿的副本。
    if (pruneCleanClosedSlots(key)) {
      try {
        localStorage.setItem(key, value);
        if (backupWriteFailed) {
          backupWriteFailed = false;
          backupWriteWarned = false;
          notifyRecoveryChange();
        }
        return true;
      } catch {
        /* 仍写不下，走风险提示 */
      }
    }
    if (hasDirty) {
      const changed = !backupWriteFailed;
      backupWriteFailed = true;
      if (!backupWriteWarned) {
        backupWriteWarned = true;
        toast('浏览器本地备份写入失败（存储空间可能已满或处于隐私模式），未保存的修改在刷新或关闭后可能丢失，请尽快保存。', true);
      }
      if (changed) {
        notifyRecoveryChange();
      }
    }
    return false;
  }
}

export function isBackupWriteFailed(): boolean {
  return backupWriteFailed;
}

export function onRecoveryChange(fn: () => void): () => void {
  recoveryListeners.add(fn);
  return () => recoveryListeners.delete(fn);
}

function notifyRecoveryChange(): void {
  for (const fn of recoveryListeners) {
    fn();
  }
}

/** 登记一份已从外部/旧版备份恢复到本窗口的来源，等保存或明确丢弃时再定向清理。 */
export function recordRecoverySource(path: string, source: RecoverySource): void {
  recoverySources.set(path, source);
  notifyRecoveryChange();
}

/** 查看某路径是否绑定了外部恢复来源。 */
export function getRecoverySource(path: string): RecoverySource | undefined {
  return recoverySources.get(path);
}

/** 把当前窗口里即将被替换掉的未保存稿另存为独立待恢复副本，保留它的内容和磁盘基线。 */
export function preserveDisplacedDraft(paneId: PaneId, path: string, hash: string, draft: string): boolean {
  const existingSource = recoverySources.get(path);
  if (existingSource && existingSource.draft === draft && existingSource.hash === hash) {
    // 外部槽位里原样还留着这一份，解除绑定即可让它重新回到待恢复列表。
    recoverySources.delete(path);
    notifyRecoveryChange();
    return true;
  }
  const preservedId = freshId();
  const key = windowStorageKey(preservedId);
  const payload: WindowSnapshot = {
    v: 3,
    windowId: preservedId,
    instanceId: '',
    live: false,
    updatedAt: Date.now(),
    panes: {
      [paneId]: {
        open: [{ path, hash, draft }],
        active: path,
      },
    },
    activePane: paneId,
  };
  const ok = setStorageWithGuard(key, JSON.stringify(payload), true);
  if (ok) {
    recoverySources.delete(path);
    notifyRecoveryChange();
  }
  return ok;
}

/**
 * 从指定存储键里定向移除某一份未保存草稿（仅当内容与基线仍匹配时），不动同键里的其他文件，
 * 也不动其他窗口的副本。已关闭窗口或旧版键若已无任何剩余草稿，一并清理该空壳键。
 */
export function removeDraftFromStorage(source: RecoverySource): void {
  if (isOpaqueOrigin()) {
    return;
  }
  try {
    const raw = localStorage.getItem(source.storageKey);
    if (!raw) {
      return;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return;
    }
    const isLegacy = source.storageKey === projectStorageKey(LEGACY_STORE_KEY);
    const paneMap = parseStoredPanes(parsed);
    if (!paneMap) {
      return;
    }
    let changed = false;
    for (const paneData of Object.values(paneMap)) {
      if (!Array.isArray(paneData?.open)) {
        continue;
      }
      const list = paneData.open as { path?: unknown; hash?: unknown; draft?: unknown }[];
      for (const item of list) {
        if (
          item &&
          item.path === source.path &&
          typeof item.draft === 'string' &&
          item.draft === source.draft &&
          (typeof item.hash === 'string' ? item.hash : '') === source.hash
        ) {
          delete item.draft;
          changed = true;
        }
      }
    }
    if (!changed) {
      return;
    }
    const stillHasDrafts = panesHaveDrafts(paneMap);
    const live = !isLegacy && parsed.live === true;
    if (!stillHasDrafts && !live) {
      localStorage.removeItem(source.storageKey);
    } else {
      localStorage.setItem(source.storageKey, JSON.stringify(parsed));
    }
    notifyRecoveryChange();
  } catch {
    /* 读不到或写不下时留着，不抛崩 */
  }
}

/** 某文件已保存或明确丢弃：若它来自外部/旧版恢复副本，只清理那一份来源。 */
export function clearRecoveredSource(path: string): void {
  const source = recoverySources.get(path);
  if (!source) {
    return;
  }
  recoverySources.delete(path);
  removeDraftFromStorage(source);
  notifyRecoveryChange();
}

function isCurrentlyAttachedSource(entry: RecoveryEntry): boolean {
  const active = recoverySources.get(entry.path);
  if (
    active &&
    active.storageKey === entry.storageKey &&
    active.draft === entry.draft &&
    active.hash === entry.hash
  ) {
    return true;
  }
  const pending = pendingDrafts.get(entry.path)?.recoverySource;
  if (
    pending &&
    pending.storageKey === entry.storageKey &&
    pending.draft === entry.draft &&
    pending.hash === entry.hash
  ) {
    return true;
  }
  return false;
}

/** 列出当前工程里来自其他窗口、已关闭窗口或旧版备份的所有未保存草稿（同文件多份各自保留，不去重）。 */
export function listRecoverableDrafts(): RecoveryEntry[] {
  if (isOpaqueOrigin() || document.body.classList.contains('no-workspace')) {
    return [];
  }
  const ownKey = currentOwnStorageKey ?? (windowId ? windowStorageKey(windowId) : null);
  const legacyKey = projectStorageKey(LEGACY_STORE_KEY);
  const keys = [...listProjectWindowKeys().filter((k) => k !== ownKey)];
  try {
    if (localStorage.getItem(legacyKey) !== null) {
      keys.push(legacyKey);
    }
  } catch {
    return [];
  }

  const entries: RecoveryEntry[] = [];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        continue;
      }
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      const paneMap = parseStoredPanes(parsed);
      if (!paneMap) {
        continue;
      }
      const isLegacy = key === legacyKey;
      const srcWindowId = isLegacy
        ? 'legacy'
        : typeof parsed?.windowId === 'string' && parsed.windowId
          ? parsed.windowId
          : key.slice(WINDOW_STORE_PREFIX.length).split('@')[0];
      const live = !isLegacy && parsed?.live === true;
      const updatedAt = typeof parsed?.updatedAt === 'number' ? parsed.updatedAt : 0;
      for (const paneId of ['main', 'draft'] as const) {
        const paneData = paneMap[paneId];
        if (!Array.isArray(paneData?.open)) {
          continue;
        }
        for (const item of paneData.open as { path?: unknown; hash?: unknown; draft?: unknown }[]) {
          if (!item || typeof item.path !== 'string' || typeof item.draft !== 'string') {
            continue;
          }
          const entry: RecoveryEntry = {
            storageKey: key,
            windowId: srcWindowId,
            live,
            path: item.path,
            pane: paneId,
            hash: typeof item.hash === 'string' ? item.hash : '',
            draft: item.draft,
            updatedAt,
          };
          if (!isCurrentlyAttachedSource(entry)) {
            entries.push(entry);
          }
        }
      }
    } catch {
      /* 坏掉的条目跳过（第 1 条容错优先） */
    }
  }
  entries.sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));
  return entries;
}

/** 跨窗口 storage 事件：同键被别的活窗口写入时立刻分叉，同时刷新待恢复提示。 */
let storageListenerBound = false;
function ensureStorageListener(): void {
  if (storageListenerBound) {
    return;
  }
  storageListenerBound = true;
  window.addEventListener('storage', (e) => {
    if (!e.key) {
      notifyRecoveryChange();
      return;
    }
    if (!pageUnloaded && currentOwnStorageKey && e.key === currentOwnStorageKey && e.newValue) {
      const incoming = parseWindowSnapshot(e.newValue);
      if (incoming?.instanceId && incoming.instanceId !== instanceId && incoming.live) {
        forkWindowId();
        persist();
      }
    }
    if (isCurrentProjectWindowKey(e.key) || e.key === projectStorageKey(LEGACY_STORE_KEY)) {
      notifyRecoveryChange();
    }
  });
}

/** path -> 待恢复的未保存内容，等对应的 editorOpen 到达时消费。 */
export const pendingDrafts = new Map<string, CarriedDraft>();

/** paneId -> 恢复完成后应该激活的 path。 */
export const pendingActive = new Map<PaneId, string | null>();

/** 已经造出来的编辑区。草稿区惰性创建，一开始只有主区。 */
export const panes: Partial<Record<PaneId, Pane>> = {};

/** 把新造的一块登记进来。造与登记分开，createPane 就不必知道这张表。 */
export function registerPane(pane: Pane): Pane {
  panes[pane.id] = pane;
  return pane;
}

/** 由 index.ts 在启动时装上。 */
let post: (msg: InMessage) => void = () => {};
/** 草稿区没有打开的文件时，连同那条分隔条一起收起来。 */
let draftResizer: HTMLElement | undefined;
/** 第二块编辑区惰性创建：要往那里搬东西的模块（「移到另一侧」）经它拿，没有就现造。 */
let makePane: (id: PaneId) => Pane = (id) => panes[id]!;

export function bindStore(deps: {
  post: (msg: InMessage) => void;
  draftResizer: HTMLElement;
  ensurePane?: (id: PaneId) => Pane;
}): void {
  post = deps.post;
  draftResizer = deps.draftResizer;
  if (deps.ensurePane) {
    makePane = deps.ensurePane;
  }
}

/** 另一块编辑区。`create`：第二块还没造出来时现造（往那边搬东西时）；否则没有就是 undefined。 */
export function otherPane(pane: Pane, create = false): Pane | undefined {
  const id: PaneId = pane.id === 'main' ? 'draft' : 'main';
  return panes[id] ?? (create ? makePane(id) : undefined);
}

/** 两块编辑区里开着的全部文件（标签上同名的要放在一起比，见 `tabLabels.ts`）。 */
export function allOpenFiles(): OpenFile[] {
  return Object.values(panes).flatMap((p) => [...p.files.values()]);
}

/**
 * 一块的文件开了 / 关了，另一块的标签可能要改写法（同名的区分目录）。开着的每一块都重画一遍标签
 * （`Pane.refresh`：只画标签与状态栏，正文不动）。
 */
export function refreshOtherTabs(except: Pane): void {
  for (const pane of Object.values(panes)) {
    if (pane !== except) {
      pane.refresh();
    }
  }
}

// ---------------------------------------------------------------- 关掉之后的选区与滚动

/*
 * 关掉的（含被换掉的临时标签、搬去另一块的）文件最后的选区与滚动（`FileView`）：这一页里再打开它时放回去，不从顶上重新找。
 * 单击浏览章节时临时标签一直在被换掉，回到看过的那一章应该还在原处。按路径记、两块共用，不进 localStorage。
 */

const VIEW_LIMIT = 100;
const closedViews = new Map<string, FileView>();

export function rememberView(path: string, view: FileView): void {
  closedViews.delete(path);
  closedViews.set(path, view);
  if (closedViews.size > VIEW_LIMIT) {
    closedViews.delete(closedViews.keys().next().value!);
  }
}

/** 取走这份文件关掉时记下的选区与滚动（取一次就没了：开着时由 `OpenFile.view` 自己记）。 */
export function takeView(path: string): FileView | undefined {
  const view = closedViews.get(path);
  closedViews.delete(path);
  return view;
}

// ---------------------------------------------------------------- 最近关闭

/** 最近关掉的标签，**按块记**（最新的在最后）。只记作者亲手关的（关标签、关闭其它……），搬家、换掉临时标签不算。 */
export interface ClosedTab {
  path: string;
  pane: PaneId;
  /** 关掉那一刻标签上写的名字（「▾」列表与右键菜单上说「重新打开 003-夜访」）。 */
  title: string;
}

const CLOSED_LIMIT = 20;
const closedTabs: ClosedTab[] = [];

export function noteClosed(entry: ClosedTab): void {
  forgetClosed(entry.path);
  closedTabs.push(entry);
  if (closedTabs.length > CLOSED_LIMIT) {
    closedTabs.shift();
  }
}

/** 又开着了（不论从哪条路）：从最近关闭里拿掉。 */
export function forgetClosed(path: string): void {
  const i = closedTabs.findIndex((c) => c.path === path);
  if (i >= 0) {
    closedTabs.splice(i, 1);
  }
}

/** 这一块最近关掉的那一个。 */
export function lastClosed(pane: PaneId): ClosedTab | undefined {
  for (let i = closedTabs.length - 1; i >= 0; i--) {
    if (closedTabs[i].pane === pane) {
      return closedTabs[i];
    }
  }
  return undefined;
}

/** 最近关掉的几个，新的在前。 */
export function recentClosed(limit = 8): ClosedTab[] {
  return closedTabs.slice(-limit).reverse();
}

/** 重新打开：开回它原来那一块（正常标签）。 */
export function reopenClosed(entry: ClosedTab): void {
  forgetClosed(entry.path);
  post({ type: 'openEditor', path: entry.path, pane: entry.pane });
}

/** 换工程：上一个工程关掉的那些不再有意义。 */
export function clearClosed(): void {
  closedTabs.length = 0;
}

/** 发一条消息给后端（不在某一块编辑区里的模块用：保存、核对磁盘）。 */
export function postToHost(msg: InMessage): void {
  post(msg);
}

/** 当前这一块——Ctrl+S / Ctrl+W 作用于它。 */
export let activePane: Pane;

export function setActivePane(pane: Pane): void {
  activePane = pane;
  // 页底状态栏（独立版工作台）只露这一块的字数、行列、保存状态。
  syncStatusDock(pane.id);
}

/**
 * 广播「现在编辑的是哪个文件」。资源管理器据此高亮那一行。
 *
 * `activePane` 每次易主都要跟一句，否则高亮会停在上一个文件上。
 */
export function announceActive(): void {
  const file = activePane?.activeFile();
  const special = activePane?.activeSpecial();
  announceEditorActive(file ? file.path : null, file ? fileTitle(file) : special ? specialTabOf(special)?.label().title : undefined);
}

/** 一份文件怎么称呼（对话栏的上下文行）：「角色 · 林昭」——面包屑的第一段（区）加标签上的名字。没有称呼时是文件名。 */
function fileTitle(file: OpenFile): string {
  const label = file.label;
  if (!label) {
    return file.name;
  }
  return label.crumbs.length > 1 && label.crumbs[0].label !== label.title ? `${label.crumbs[0].label} · ${label.title}` : label.title;
}

/** 哪一块编辑区持有这个路径。单 pane 拥有权保证结果唯一。 */
export function paneOwning(path: string): Pane | undefined {
  for (const pane of Object.values(panes)) {
    if (pane.files.has(path)) {
      return pane;
    }
  }
  return undefined;
}

/** 草稿区里没有打开的文件（也没有特殊标签）时整块收起来，连同那条分隔条。 */
export function syncDraftVisibility(): void {
  const draft = panes.draft;
  const open = !!draft && (draft.files.size > 0 || draft.specials.length > 0);
  draft?.root.classList.toggle('hidden', !open);
  draftResizer?.classList.toggle('hidden', !open);
  // 并排开着没有（独立版工作台据此在编辑区太窄时收起左侧栏、关掉并排后放回来，view/layout.ts）。变了才说。
  if (open !== splitAnnounced) {
    splitAnnounced = open;
    window.dispatchEvent(new CustomEvent('nf-editor-split', { detail: { split: open } }));
  }
}

let splitAnnounced = false;

// ---------------------------------------------------------------- 持久化

/**
 * 刷新页面不该丢掉未保存的修改——浏览器里 F5 太容易按到。
 * 存的是草稿与基线 hash，重连后重新拉一次文件再比对。
 */
export function persist(): void {
  cancelScheduledPersist();
  if (document.body.classList.contains('no-workspace')) {
    return;
  }
  ensureStorageListener();
  let id = ensureWindowId();
  let key = windowStorageKey(id);
  // 运行期防撞：若该键已被另一个活窗口占领（例如复制标签页竞争），立刻分叉新槽位，绝不覆盖对方。
  if (!isOpaqueOrigin()) {
    try {
      const existing = parseWindowSnapshot(localStorage.getItem(key));
      if (existing?.instanceId && existing.instanceId !== instanceId && existing.live) {
        id = forkWindowId();
        key = windowStorageKey(id);
      }
    } catch {
      /* 读不到交由写入阶段统一处理 */
    }
  }
  const paneData = withPending(Object.fromEntries(Object.entries(panes).map(([pid, pane]) => [pid, pane.snapshot()])));
  const data: WindowSnapshot = {
    v: 3,
    windowId: id,
    instanceId,
    live: true,
    updatedAt: Date.now(),
    panes: paneData,
    activePane: activePane?.id,
  };
  currentOwnStorageKey = key;
  setStorageWithGuard(key, JSON.stringify(data), panesHaveDrafts(paneData));
  notifyRecoveryChange();
}

/**
 * 恢复到一半的那几份也算进去：文件一份一份地回来，每回来一份就存一次，只存已经回来的话，这时再刷新一次、断一次线，
 * 没回来的草稿就从备份里没了。
 */
function withPending(data: Record<string, PaneSnapshot>): Record<string, PaneSnapshot> {
  for (const [path, waiting] of pendingDrafts) {
    if (!waiting.pane) {
      continue;
    }
    const pane = (data[waiting.pane] ??= { open: [], active: null });
    if (!pane.open.some((o) => o.path === path)) {
      pane.open.push({
        path,
        hash: waiting.hash ?? '',
        draft: waiting.draft,
        preview: waiting.preview || undefined,
        markdownPreview: waiting.markdownPreview || undefined,
      });
    }
    if (pendingActive.get(waiting.pane) === path) {
      pane.active = path;
    }
  }
  return data;
}

/** 停笔就写的那一个；敲一下字重来一次。 */
let persistTimer: ReturnType<typeof setTimeout> | undefined;
/** 一直不停笔时兜底的那一个：从这一批的第一下算起，不重来。 */
let persistMaxTimer: ReturnType<typeof setTimeout> | undefined;
/** 停笔多久写一次备份；一直不停笔的话最多攒多久。 */
const PERSIST_IDLE_MS = 400;
const PERSIST_MAX_MS = 2000;

/** 敲字时每次都写 localStorage 太浪费，攒一下。连着打字也最多攒 {@link PERSIST_MAX_MS}：这份备份是没存盘时唯一的保底。 */
export function schedulePersist(): void {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persist, PERSIST_IDLE_MS);
  persistMaxTimer ??= setTimeout(persist, PERSIST_MAX_MS);
}

/** 攒着的立刻写：页面要藏起来、要关了（手机切走之后随时可能被杀，等不到那 400 毫秒）。 */
export function flushPersist(): void {
  if (persistTimer !== undefined) {
    persist();
  }
}

/** 页面离开（pagehide）：先把攒着的写下去，再把当前窗口槽位标为非活跃，刷新回来时可续接。 */
export function markWindowUnloaded(): void {
  flushPersist();
  pageUnloaded = true;
  if (!currentOwnStorageKey || isOpaqueOrigin()) {
    return;
  }
  try {
    const snap = parseWindowSnapshot(localStorage.getItem(currentOwnStorageKey));
    if (snap && snap.instanceId === instanceId) {
      snap.live = false;
      snap.updatedAt = Date.now();
      setStorageWithGuard(currentOwnStorageKey, JSON.stringify(snap), panesHaveDrafts(snap.panes));
    }
  } catch {
    /* 离页阶段写不进不抛错 */
  }
}

/** bfcache 恢复（pageshow）：重新认领当前槽位。 */
export function markWindowLive(): void {
  pageUnloaded = false;
  if (!currentOwnStorageKey || isOpaqueOrigin()) {
    return;
  }
  try {
    const snap = parseWindowSnapshot(localStorage.getItem(currentOwnStorageKey));
    if (snap && snap.instanceId === instanceId && !snap.live) {
      snap.live = true;
      snap.updatedAt = Date.now();
      setStorageWithGuard(currentOwnStorageKey, JSON.stringify(snap), panesHaveDrafts(snap.panes));
    }
  } catch {
    /* 忽略 */
  }
}

/** 换工程 / 关工程前：取消旧定时器、把旧工程槽位标成非活跃（绝不覆盖其草稿），清掉内存恢复态。 */
export function leaveWorkspaceStorage(): void {
  cancelScheduledPersist();
  if (currentOwnStorageKey && !isOpaqueOrigin()) {
    try {
      const snap = parseWindowSnapshot(localStorage.getItem(currentOwnStorageKey));
      if (snap && snap.instanceId === instanceId) {
        snap.live = false;
        snap.updatedAt = Date.now();
        localStorage.setItem(currentOwnStorageKey, JSON.stringify(snap));
      }
    } catch {
      /* 忽略 */
    }
  }
  currentOwnStorageKey = null;
  recoverySources.clear();
  backupWriteFailed = false;
  backupWriteWarned = false;
  notifyRecoveryChange();
}

/** 换工程时：攒着的那一次不写了——它记的是上一个工程的标签页，写下去会落到新工程的键上。 */
export function cancelScheduledPersist(): void {
  clearTimeout(persistTimer);
  clearTimeout(persistMaxTimer);
  persistTimer = undefined;
  persistMaxTimer = undefined;
}

/**
 * 刷新后重开上次的标签页。
 *
 * 这里只发 `openEditor`、把草稿记进 `pendingDrafts`；真正贴回去由
 * `upsertFile` 在文件到达时做。磁盘变过的草稿照样贴回去、挂冲突条；文件没了的开成「磁盘上已没有」的标签
 * （index.ts 收 `editorError`）。
 */
export function restore(): void {
  ensureStorageListener();
  if (document.body.classList.contains('no-workspace')) {
    currentOwnStorageKey = null;
    notifyRecoveryChange();
    return;
  }
  if (isOpaqueOrigin()) {
    return;
  }
  const candidate = readSessionWindowId();
  let stored: Record<string, StoredPane> | null = null;
  let sourceKeyForDrafts: string | null = null;

  if (candidate) {
    const candidateKey = windowStorageKey(candidate);
    let existing: WindowSnapshot | null = null;
    try {
      existing = parseWindowSnapshot(localStorage.getItem(candidateKey));
    } catch {
      existing = null;
    }
    if (existing) {
      if (existing.live && existing.instanceId && existing.instanceId !== instanceId) {
        // 复制标签页（或前一个实例异常崩溃未触发 pagehide）：立刻分叉新槽位，绝不覆盖原槽位；
        // 原槽位里的未保存草稿留在 localStorage，由恢复入口提供找回。
        forkWindowId();
        notifyRecoveryChange();
        return;
      }
      // 同一标签页正常刷新续接：重新认领该槽位并恢复。
      windowId = candidate;
      currentOwnStorageKey = candidateKey;
      existing.live = true;
      existing.instanceId = instanceId;
      existing.updatedAt = Date.now();
      setStorageWithGuard(candidateKey, JSON.stringify(existing), panesHaveDrafts(existing.panes));
      stored = existing.panes as Record<string, StoredPane>;
    } else {
      windowId = candidate;
      currentOwnStorageKey = candidateKey;
    }
  } else {
    windowId = freshId();
    writeSessionWindowId(windowId);
    currentOwnStorageKey = windowStorageKey(windowId);
  }

  // 没有本窗口快照时，兼容旧版单键备份（novelforge.editor.v1）：
  // 若该工程尚无其他窗口快照，直接接管恢复；带着未保存草稿的保留旧键来源，等保存或明确丢弃后再定向清理。
  if (!stored) {
    const otherKeys = listProjectWindowKeys().filter((k) => k !== currentOwnStorageKey);
    if (otherKeys.length === 0) {
      const legacyKey = projectStorageKey(LEGACY_STORE_KEY);
      try {
        const legacyRaw = JSON.parse(localStorage.getItem(legacyKey) || 'null');
        stored = parseStoredPanes(legacyRaw);
        if (stored) {
          sourceKeyForDrafts = legacyKey;
        }
      } catch {
        stored = null;
      }
    }
  }

  if (!stored) {
    notifyRecoveryChange();
    return;
  }

  for (const paneId of ['main', 'draft'] as const) {
    const data = stored[paneId];
    // 特殊标签（叙事线总览）：认得出的才开、同一个只开一次（记坏了的、改过名的不认，至多少一个标签，不崩）。
    const specials = Array.isArray(data?.specials)
      ? (data!.specials as unknown[]).filter(
          (id): id is string => typeof id === 'string' && !!specialTabOf(id) && !paneWithSpecial(id)
        )
      : [];
    const hasFiles = !!data && Array.isArray(data.open) && data.open.length > 0;
    if (!data || (!hasFiles && specials.length === 0)) {
      continue;
    }
    // 先开特殊标签：正显示着的那一个先切过去，之后陆续回来的文件不把它换下去（`claimActivePath`）。
    const shown = typeof data.special === 'string' && specials.includes(data.special) ? data.special : undefined;
    if (specials.length > 0) {
      const pane = makePane(paneId);
      for (const id of specials) {
        pane.openSpecial(id, { focus: false, restoring: true, background: id !== shown });
      }
    }
    if (!hasFiles) {
      continue;
    }
    pendingActive.set(paneId, typeof data.active === 'string' ? data.active : null);
    for (const item of data.open as { path?: unknown; hash?: unknown; draft?: unknown; preview?: unknown; markdownPreview?: unknown }[]) {
      if (!item || typeof item.path !== 'string') {
        continue;
      }
      const hash = typeof item.hash === 'string' ? item.hash : undefined;
      const draft = typeof item.draft === 'string' ? item.draft : undefined;
      // 临时标签记着（⚑）：刷新前斜体的那一个，刷新后还是它。在预览里的也照旧在预览里（⚑）。
      // 两个标记都只记在前端，不随打开请求发出去。
      pendingDrafts.set(item.path, {
        hash,
        draft,
        preview: item.preview === true,
        markdownPreview: item.markdownPreview === true,
        pane: paneId,
        ...(sourceKeyForDrafts && draft !== undefined
          ? { recoverySource: { storageKey: sourceKeyForDrafts, path: item.path, hash: hash ?? '', draft } }
          : {}),
      });
      post({ type: 'openEditor', path: item.path, pane: paneId });
    }
  }
  notifyRecoveryChange();
}

/**
 * 文件改名/搬家后，把本窗口 localStorage 里的旧路径条目改写成新路径，草稿不丢（不动其他窗口）。
 * 读不下/写不进都无所谓，最坏退化为丢一次刷新恢复。
 */
export function rekeyStorage(from: string, to: string): void {
  const src = recoverySources.get(from);
  if (src) {
    recoverySources.delete(from);
    recoverySources.set(to, src);
  }
  if (!currentOwnStorageKey || isOpaqueOrigin()) {
    return;
  }
  try {
    const data = JSON.parse(localStorage.getItem(currentOwnStorageKey) || 'null');
    if (!data?.panes) {
      return;
    }
    for (const paneData of Object.values(data.panes) as { open?: unknown; active?: unknown }[]) {
      if (Array.isArray(paneData?.open)) {
        for (const item of paneData.open as { path?: string }[]) {
          if (item?.path === from) {
            item.path = to;
          }
        }
      }
      if (paneData?.active === from) {
        paneData.active = to;
      }
    }
    localStorage.setItem(currentOwnStorageKey, JSON.stringify(data));
  } catch {
    /* 同上 */
  }
}
