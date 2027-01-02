/**
 * 编辑区「候选稿」审阅视图（B1.2 / B1.3 / B1.4 / B2.2）。
 *
 * - **不对应文件的特殊标签**（`transient: true`，不进刷新恢复，不污染草稿备份与自动保存）：挂在 `.ed-stage` 上盖住正文区，
 *   复用阅读字体、字号、行距、版心与主题，正文只走文本节点（防 XSS），可选中、复制、滚动，不弹软键盘；名词高亮与浮窗用 `nameMarks.ts` 的同一份。
 * - **保留未保存输入**：从正文/细纲/草稿切入候选稿不关闭原文件；切回正文/细纲/草稿优先激活已打开的标签，绝不丢弃未保存内容；
 *   仅候选稿的章节将「正文」「细纲」「草稿」置灰，绝不创建空文件。
 * - **页头不在这里画**：章名、分段、状态、字数、「采纳」、「⋯」、‹ › 都是标题栏的（`chapterFace` 给内容，`titleBar.ts` 画，与正文同一批
 *   控件）；这里只有下面一行（选稿选版、看改动，样式同正文那一行 `.ed-subbar`）、提示条、正文与章末的翻章。
 *   平时不出提示条，旧版、冲突、断线等要作者留意时才出。
 * - **切换不闪**：切进来、换版本、翻章、看改动，都等内容到了一次换过去，没到之前留着原来的画面（`hold`，最多 `HOLD_MS`，再慢才显示
 *   「读取中」）；读过的固定版本记着（`detailCache`），回来直接显示，同时照样请求一遍核对。
 * - **防乱序覆盖**：每次 `requestCandidateDetail` 绑定唯一 `requestId` 与期望的 `(id, version)`；迟到或失配响应一律丢弃，
 *   标题、版本、状态和全文始终来自同一份固定版本响应。
 * - **连读与位置记忆**：按章节列表顺序跨章连读（跳过无稿章，首尾禁用，切章回阅读模式）；按工程、稿号、版号与模式记住滚动位置，
 *   并在同章多份时优先恢复上次选过的稿件与版本；切书清空。收到新版或原稿变动时仅更新提示，不换掉当前正文与滚动位置。
 * - **采纳与放弃确认（B2.2）**：按 B2.1 契约绑定所见章、稿号、版号、基线与正文指纹；确认前与提交前两次复核目标章编辑器未保存或保存中状态
 *   （绝不代为保存、丢弃输入或离线排队）；确认期间收到新版、目标变动、编辑改动或断线即让旧确认失效；失败保留阅读位置，放弃后返回剩余稿件或来源页。
 */
import { el, setHidden } from '../dom';
import { showDrop, showMenuAt, toast, windowProject } from '../globals';
import type { CandidateReviewCommand, CandidateReviewTarget, MenuItem } from '../globals';
import { phoneScreen } from '../narrow';
import type {
  CandidateComparisonSource,
  CandidateIndexEntry,
  CandidateReviewAction,
  CandidateReviewComparison,
  CandidateReviewDetail,
  CandidateReviewErrorCode,
  CandidateVersionSummary,
  ChapterIndexEntry,
  InMessage,
  OriginState,
  OutMessage,
} from '../protocol';
import type { MenuEntry } from '../view/menubar';
import { onMessage } from '../vscodeApi';
import { onEditorChange } from './api';
import {
  buildApplyDialogSpec,
  buildApplyMessage,
  buildDiscardDialogSpec,
  buildDiscardMessage,
  captureActionSnapshot,
  checkTargetEditorState,
  evaluateApplyGate,
  evaluateDiscardGate,
  formatActionFailure,
  formatApplySuccess,
  formatDiscardSuccess,
  targetChapterPaths,
} from './candidateReviewAction';
import type { ActionGateResult, BoundActionSnapshot, GateInput, TargetEditorBlocker } from './candidateReviewAction';
import {
  defaultComparisonSource,
  hasComparisonOption,
  otherVersionsOf,
  previousVersionOf,
  renderCandidateDiff,
  sameComparisonSource,
} from './candidateReviewDiff';
import type { CandidateDiffStats } from './candidateReviewDiff';
import {
  candidateReviewIndex,
  candidateReviewIndexError,
  candidateReviewStops,
  candidatesForTarget,
  findCandidateEntry,
  onCandidateReviewIndex,
  requestCandidateIndexRefresh,
  stopKeyOfTarget,
} from './candidateReviewIndex';
import type { CandidateReviewStop } from './candidateReviewIndex';
import { chapterIndex, onChapterIndex } from './chapterIndex';
import { askDialog, isDialogOpen } from './dialog';
import { createNameReader } from './nameMarks';
import { claimRequest, newRequestId } from './replace';
import { revealEditor } from './shell';
import { activePane, paneOwning, panes, paneWithSpecial, registerSpecialTab } from './store';
import type { Pane, SpecialChapterFace } from './store';
import { rerenderTitleBars } from './titleBar';

/** 特殊标签 id。 */
export const CANDIDATE_REVIEW_TAB = 'candidate-review';

const OP_LABEL: Record<'create' | 'write' | 'edit', string> = {
  create: '创建',
  write: '整章写入',
  edit: '修订',
};

/** 版本行上会弹面板的两颗按钮（`data-cr-menu`）。 */
type ReviewMenu = 'pick' | 'compare';

interface View {
  root: HTMLElement;
  controls: HTMLElement;
  notices: HTMLElement;
  scroll: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  /** 把全文连同名词高亮填进正文（`nameMarks.ts`）。 */
  fillText: (body: HTMLElement, text: string) => void;
}

let post: (msg: InMessage) => void = () => {};
let view: View | undefined;
let host: Pane | undefined;

let activeTarget: CandidateReviewTarget | undefined;
let selectedId: string | undefined;
let selectedVersion: number | undefined;
let currentDetail: CandidateReviewDetail | undefined;
let detailError: { message: string; code?: CandidateReviewErrorCode } | undefined;
let loading = false;
let waitingRequestId: string | undefined;

let viewMode: 'read' | 'compare' = 'read';
let compareSource: CandidateComparisonSource | undefined;
let currentComparison: CandidateReviewComparison | undefined;
let compareError: { message: string; code?: CandidateReviewErrorCode } | undefined;
let compareLoading = false;
let waitingCompareRequestId: string | undefined;
/** 创建时原稿校验失败（损坏）的稿号集合：停用该稿的「对比原稿」，不阻断其他对比与阅读。 */
const baseDamagedIds = new Set<string>();
const diffExpanded = new Set<number>();
let diffCurrent = -1;
let diffStats: CandidateDiffStats | undefined;
/** 本次打开工程期间按（工程、稿号、版号、模式）记住的滚动位置；切书清空。 */
const scrollPositions = new Map<string, number>();
/** 本次打开工程期间按（工程、章站）记住的上次所读稿件与版本；同章多份返回时优先恢复，失效不乱换。 */
const lastSelectionByStop = new Map<string, { id: string; version: number }>();
/** 当前 `.cr-scroll` 已渲染的内容签名：索引后台刷新未改正文时跳过重建，保住滚动位置与文字选区。 */
let renderedBodySig: string | undefined;
/** 与后端的连接状态（`nf-connection` 维护）；断线时禁止采纳与放弃，绝不离线排队。 */
let online = true;

/** 等内容的时候原来的画面最多留多久：再慢就切过去显示「读取中」，不让人以为没点上。 */
const HOLD_MS = 300;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
/** 等内容到了再切到审阅的那一块；`from` 是点的时候那一块显示着什么，等的工夫里作者去了别处就不切。 */
let pendingOpen: { pane: Pane; from: string } | undefined;
/** 留着原来画面的时候，标题栏也照原来的写。 */
let shownFace: SpecialChapterFace | undefined;
/** 读过的固定版本（`稿号@版号`），切书清空。 */
const detailCache = new Map<string, CandidateReviewDetail>();
const DETAIL_CACHE_MAX = 12;

interface ActiveConfirm {
  snap: BoundActionSnapshot;
  controller: AbortController;
  invalidatedReason?: string;
}

interface ActionFlight {
  requestId: string;
  action: CandidateReviewAction;
  id: string;
  version: number;
  snap: BoundActionSnapshot;
}

interface ActionFeedback {
  tone: 'info' | 'warn' | 'error';
  message: string;
  kind?: 'unrecorded' | 'drifted' | 'unknown';
  code?: CandidateReviewErrorCode;
  action?: CandidateReviewAction;
  chapterPath?: string;
  canCompareBase?: boolean;
}

interface UnknownOutcome {
  action: CandidateReviewAction;
  id: string;
  version: number;
  targetPath?: string;
}

let activeConfirm: ActiveConfirm | undefined;
let actionFlight: ActionFlight | undefined;
let actionFeedback: ActionFeedback | undefined;
let unknownOutcome: UnknownOutcome | undefined;
/** 退回右键菜单引擎（showMenuAt）时开着的那份菜单与它的来源按钮，供 Esc 收起后把焦点还回去。 */
let fallbackMenu: { key: ReviewMenu; node: HTMLElement | undefined } | undefined;

function currentProjectKey(): string {
  return windowProject() ?? '__default__';
}

function scrollKey(id: string, version: number, mode: 'read' | 'compare'): string {
  return `${currentProjectKey()}\0${id}\0${version}\0${mode}`;
}

function stopSelectionKey(stopKey: string): string {
  return `${currentProjectKey()}\0${stopKey}`;
}

function saveCurrentScroll(): void {
  if (!view || !visible() || loading || compareLoading || !currentDetail || !selectedId || !selectedVersion) {
    return;
  }
  if (viewMode === 'compare' && !currentComparison) {
    return;
  }
  scrollPositions.set(scrollKey(selectedId, selectedVersion, viewMode), view.scroll.scrollTop);
}

function rememberStopSelection(): void {
  if (!activeTarget || !selectedId || !selectedVersion) {
    return;
  }
  lastSelectionByStop.set(stopSelectionKey(stopKeyOfTarget(activeTarget)), {
    id: selectedId,
    version: selectedVersion,
  });
}

function liveMeta(detail: CandidateReviewDetail, entry: CandidateIndexEntry | undefined): {
  latestVersion: number;
  newVersionArrived: boolean;
  liveIsCurrent: boolean;
  liveOrigin: OriginState;
  removedFromOpen: boolean;
} {
  const latestVersion = Math.max(detail.currentVersion, entry?.currentVersion ?? 0);
  const newVersionArrived = entry !== undefined && entry.currentVersion > detail.currentVersion;
  const liveIsCurrent = detail.isCurrent && latestVersion <= detail.version;
  const liveOrigin = entry?.origin ?? detail.origin;
  const removedFromOpen = candidateReviewIndex()?.initialized === true && !entry;
  return { latestVersion, newVersionArrived, liveIsCurrent, liveOrigin, removedFromOpen };
}

function invalidateActiveConfirm(reason: string, silent = false): void {
  if (!activeConfirm) {
    return;
  }
  if (!silent && !activeConfirm.invalidatedReason) {
    activeConfirm.invalidatedReason = reason;
  }
  activeConfirm.controller.abort();
}

function currentGateInput(): GateInput {
  const entry = currentEntry();
  const chapter = resolveChapterEntry();
  const live = currentDetail ? liveMeta(currentDetail, entry) : undefined;
  const editorBlocker = checkTargetEditorState(currentDetail, entry, chapter);
  return {
    detail: currentDetail,
    entry,
    live,
    online,
    indexError: candidateReviewIndexError(),
    busy: !!actionFlight || !!activeConfirm,
    loading,
    editorBlocker,
  };
}

function currentApplyGate(): ActionGateResult {
  return evaluateApplyGate(currentGateInput());
}

function currentDiscardGate(): ActionGateResult {
  return evaluateDiscardGate(currentGateInput());
}

function currentTargetEditorBlocker(): TargetEditorBlocker | undefined {
  return checkTargetEditorState(currentDetail, currentEntry(), resolveChapterEntry());
}

function moreMenuEntries(): MenuEntry[] {
  const busy = !!actionFlight || !!activeConfirm;
  const entries: MenuEntry[] = [];
  const { prev, next } = neighborStops();
  for (const [stop, name] of [[prev, '上一章'], [next, '下一章']] as const) {
    if (stop) {
      entries.push({ label: `${name}候选稿`, note: `第 ${stop.no} 章`, run: () => navigateToStop(stop) });
    }
  }
  if (entries.length > 0) {
    entries.push({ label: 'sep' });
  }
  if (selectedId && selectedVersion) {
    entries.push({
      label: '重新读取当前版本',
      disabled: busy,
      run: () => reloadDetail(),
    });
  }
  entries.push({
    label: '刷新候选稿列表',
    run: () => requestCandidateIndexRefresh(),
  });
  entries.push(discardEntry());
  return entries;
}

function discardEntry(): MenuEntry {
  const gate = currentDiscardGate();
  return {
    label: '放弃这份稿…',
    disabled: !gate.ok,
    detail: gate.ok ? '作用于整份稿及其全部版本并撤销分享，正式正文不变' : gate.reason,
    run: () => void triggerAction('discard'),
  };
}

function moreMenuItems(): MenuItem[] {
  const discardGate = currentDiscardGate();
  const busy = !!actionFlight || !!activeConfirm;
  const items: MenuItem[] = [];
  if (selectedId && selectedVersion) {
    items.push({ label: '重新读取当前版本', disabled: busy, run: () => reloadDetail() });
  }
  items.push({ label: '刷新候选稿列表', run: () => requestCandidateIndexRefresh() });
  items.push({ sep: true });
  items.push({
    label: '放弃这份稿…',
    danger: true,
    disabled: !discardGate.ok,
    run: () => {
      void triggerAction('discard');
    },
  });
  return items;
}

/** 在 `anchor` 底下弹一份菜单（手机上是底部面板）；没有下拉引擎时退回右键菜单。 */
function openReviewMenu(key: ReviewMenu, anchor: HTMLElement, title: string, entries: MenuEntry[], fallback: () => MenuItem[]): void {
  fallbackMenu = undefined;
  if (!showDrop(entries, anchor, { title })) {
    const rect = anchor.getBoundingClientRect();
    fallbackMenu = { key, node: showMenuAt(fallback(), rect.left, rect.bottom) };
  }
}

/** 下拉的项换成右键菜单的项（单选的画 ✓，第二行小字写进括号）。 */
function plainItems(entries: readonly MenuEntry[]): MenuItem[] {
  return entries
    .filter((e) => !e.heading)
    .map((e) => ({
      label: `${e.checked ? '✓ ' : ''}${e.label}${e.sub ? `（${e.sub}）` : ''}`,
      disabled: e.disabled,
      run: e.run,
    }));
}

/** 「第 N 版 ▾」的面板：这份稿的各个版本，再是这一章另外的稿（各写最新那一版，点了从最新版读起）。 */
function pickMenuEntries(): MenuEntry[] {
  const list = currentList();
  const entry = currentEntry();
  const versions = currentDetail?.versions ?? [];
  const latest = currentDetail ? liveMeta(currentDetail, entry).latestVersion : entry?.currentVersion;
  const out: MenuEntry[] = [];
  const by = entry?.by ?? currentDetail?.by;
  out.push({ label: ['这份稿', by, selectedId].filter(Boolean).join(' · '), heading: true });
  // 读着的时候又交了新版：版本摘要里还没有它，先按索引补一行。
  if (entry && (versions.length === 0 || entry.currentVersion > versions[0].n)) {
    out.push({
      label: `第 ${entry.currentVersion} 版（最新）`,
      sub: [entry.hasContent ? formatCount(entry.words) : '空稿', formatTime(entry.updatedAt)].filter(Boolean).join(' · '),
      checked: entry.currentVersion === selectedVersion,
      radio: true,
      run: () => pickVersion(entry.currentVersion),
    });
  }
  for (const v of versions) {
    out.push({
      label: `第 ${v.n} 版${v.n === latest ? '（最新）' : ''}`,
      sub: versionSub(v, by),
      checked: v.n === selectedVersion,
      radio: true,
      run: () => pickVersion(v.n),
    });
  }
  const others = list.filter((e) => e.id !== selectedId);
  if (others.length > 0) {
    out.push({ label: `另外的稿（${others.length}）`, heading: true });
    for (const e of others) {
      out.push({
        label: [e.by, `第 ${e.currentVersion} 版`].filter(Boolean).join(' · '),
        sub: [
          e.id,
          e.hasContent ? formatCount(e.words) : '空稿',
          formatTime(e.updatedAt),
          originStatusText(e.origin).label,
        ]
          .filter(Boolean)
          .join(' · '),
        checked: false,
        radio: true,
        run: () => selectCandidate(e.id),
      });
    }
  }
  return out;
}

function pickVersion(version: number): void {
  if (version !== selectedVersion) {
    selectVersion(version);
  }
}

/** 一个版本的小字：怎么来的、字数、时间；交稿人与这份稿的不同才写。 */
function versionSub(v: CandidateVersionSummary, draftBy: string | undefined): string {
  return [OP_LABEL[v.op] ?? v.op, v.words > 0 ? formatCount(v.words) : '空稿', formatTime(v.at), v.by && v.by !== draftBy ? v.by : '']
    .filter(Boolean)
    .join(' · ');
}

/** 「对比第 N 版 ▾」的面板：同稿其他版本，再是创建时原稿（没有原稿的新章不列）。 */
function compareMenuEntries(detail: CandidateReviewDetail): MenuEntry[] {
  const prev = previousVersionOf(detail);
  const out: MenuEntry[] = otherVersionsOf(detail).map((v) => ({
    label: `第 ${v.n} 版${v.n === prev ? '（上一版）' : ''}`,
    sub: versionSub(v, detail.by),
    checked: compareSource?.kind === 'version' && compareSource.version === v.n,
    radio: true,
    run: () => requestComparison({ kind: 'version', version: v.n }),
  }));
  if (detail.baseAvailable) {
    const damaged = baseDamagedIds.has(detail.id);
    const why = '创建时原稿文件已损坏或指纹不匹配，已停用原稿对比';
    out.push({
      label: '原稿',
      sub: damaged ? why : detail.mode === 'rewrite' ? '盲写稿：选了才读取创建时的原稿' : '创建候选稿时保存的那一份',
      disabled: damaged,
      checked: compareSource?.kind === 'base',
      radio: true,
      run: () => requestComparison({ kind: 'base' }),
    });
  }
  return out;
}

async function triggerAction(action: CandidateReviewAction): Promise<void> {
  const gate = action === 'apply' ? currentApplyGate() : currentDiscardGate();
  if (!gate.ok || !currentDetail) {
    if (!gate.ok) {
      actionFeedback = { tone: 'warn', message: gate.reason, action };
      toast(gate.reason, true);
      render();
    }
    return;
  }

  const snap = captureActionSnapshot(action, currentDetail, currentEntry());
  const controller = new AbortController();
  const confirm: ActiveConfirm = { snap, controller };
  activeConfirm = confirm;
  render();

  const spec =
    action === 'apply'
      ? buildApplyDialogSpec(snap, formatCount, controller.signal)
      : buildDiscardDialogSpec(snap, controller.signal);
  const answer = await askDialog(spec);

  if (activeConfirm === confirm) {
    activeConfirm = undefined;
  }

  if (confirm.invalidatedReason) {
    actionFeedback = { tone: 'warn', message: confirm.invalidatedReason, action };
    toast(confirm.invalidatedReason, true);
    render();
    return;
  }

  if (answer !== 'confirm') {
    render();
    return;
  }

  // 提交前最后一次复核：所见版本、连接状态、索引状态与编辑器未保存/保存中状态均不得变化。
  if (!visible() || loading || !currentDetail || currentDetail.id !== snap.id || currentDetail.version !== snap.version) {
    const msg = '当前审阅对象已变化，本次操作已中止。';
    actionFeedback = { tone: 'warn', message: msg, action };
    toast(msg, true);
    render();
    return;
  }
  const recheck = action === 'apply' ? currentApplyGate() : currentDiscardGate();
  if (!recheck.ok) {
    actionFeedback = { tone: 'warn', message: recheck.reason, action };
    toast(recheck.reason, true);
    render();
    return;
  }

  const requestId = newRequestId(action === 'apply' ? 'cand-apply' : 'cand-discard');
  actionFlight = { requestId, action, id: snap.id, version: snap.version, snap };
  actionFeedback = undefined;
  unknownOutcome = undefined;
  render();
  host?.refresh();

  post(action === 'apply' ? buildApplyMessage(requestId, snap) : buildDiscardMessage(requestId, snap));
}

function clearMemoryForCandidate(id: string): void {
  const prefix = `${currentProjectKey()}\0${id}\0`;
  for (const key of [...scrollPositions.keys()]) {
    if (key.startsWith(prefix)) {
      scrollPositions.delete(key);
    }
  }
  for (const [stopKey, sel] of [...lastSelectionByStop.entries()]) {
    if (sel.id === id) {
      lastSelectionByStop.delete(stopKey);
    }
  }
}

function handleActionResult(msg: Extract<OutMessage, { type: 'candidateActionResult' }>): void {
  if (!actionFlight || msg.requestId !== actionFlight.requestId || !claimRequest(msg.requestId)) {
    return;
  }
  if (msg.action !== actionFlight.action || msg.id !== actionFlight.id || msg.version !== actionFlight.version) {
    return;
  }
  const flight = actionFlight;
  actionFlight = undefined;

  if (!msg.ok) {
    const message = formatActionFailure(msg.action, msg.errorCode, msg.error);
    const chapterPath = resolveChapterEntry()?.chapterPath || flight.snap.targetPath || undefined;
    const canCompareBase =
      msg.action === 'apply' &&
      msg.errorCode === 'conflict' &&
      !!currentDetail?.baseAvailable &&
      !baseDamagedIds.has(flight.id);
    actionFeedback = {
      tone: msg.errorCode === 'busy' || msg.errorCode === 'staleVersion' ? 'warn' : 'error',
      message,
      code: msg.errorCode,
      action: msg.action,
      chapterPath: msg.errorCode === 'conflict' ? chapterPath : undefined,
      canCompareBase,
    };
    toast(message, true);
    if (msg.errorCode === 'staleVersion' || msg.errorCode === 'notFound') {
      requestCandidateIndexRefresh();
    }
    if (visible()) {
      render();
      host?.refresh();
    }
    return;
  }

  if (msg.action === 'apply') {
    const formatted = formatApplySuccess(msg.apply);
    toast(formatted.message, formatted.warn);
    requestCandidateIndexRefresh();
    if (msg.apply?.drifted) {
      // 写后正文又变：保留警示，不拿候选稿覆盖编辑区，允许作者主动打开现稿核对。
      actionFeedback = {
        tone: 'warn',
        kind: 'drifted',
        message: formatted.message,
        action: 'apply',
        chapterPath: msg.apply.relPath || flight.snap.targetPath || undefined,
      };
      if (visible()) {
        render();
        host?.refresh();
      }
      return;
    }
    if (msg.apply?.unrecorded) {
      // 正文已写入但回执未能记入候选稿索引：明确区分于写后变化与结果未知，留出「打开现有正文」核对入口。
      actionFeedback = {
        tone: 'warn',
        kind: 'unrecorded',
        message: formatted.message,
        action: 'apply',
        chapterPath: msg.apply.relPath || flight.snap.targetPath || undefined,
      };
      if (visible()) {
        render();
        host?.refresh();
      }
      return;
    }
    if (msg.apply?.already) {
      actionFeedback = { tone: 'info', message: formatted.message, action: 'apply' };
      if (visible()) {
        render();
        host?.refresh();
      }
      return;
    }
    clearMemoryForCandidate(flight.id);
    const openPath = msg.apply?.relPath || flight.snap.targetPath;
    if (openPath) {
      openFilePreservingDraft(openPath);
    } else if (visible()) {
      actionFeedback = { tone: formatted.warn ? 'warn' : 'info', message: formatted.message, action: 'apply' };
      render();
      host?.refresh();
    }
    return;
  }

  // discard 成功：刷新索引；本章还有其他待审稿则切到剩余稿件列表，否则返回来源文件或章节列表。
  const message = formatDiscardSuccess(flight.id, msg.discard);
  toast(message);
  clearMemoryForCandidate(flight.id);
  requestCandidateIndexRefresh();

  const remaining = currentList().filter((e) => e.id !== flight.id);
  if (remaining.length > 0) {
    const next = pickInitialEntry(remaining);
    if (next) {
      selectCandidate(next.id);
      actionFeedback = { tone: 'info', message, action: 'discard' };
      if (visible()) {
        render();
        host?.refresh();
      }
      return;
    }
  }
  exitReview();
}

// ---------------------------------------------------------------- 安装

export function installCandidateReview(postMessage: (msg: InMessage) => void): void {
  post = postMessage;
  registerSpecialTab({
    id: CANDIDATE_REVIEW_TAB,
    transient: true,
    label: () => ({
      title: tabTitle(),
      tip: '候选稿只读审阅（不修改正式正文，不调用模型）',
    }),
    show,
    hide,
    menu: () => moreMenuItems(),
    chapterFace,
  });

  window.addEventListener('nf-candidate-review-query', (e) => {
    e.detail.available = true;
  });

  window.addEventListener('nf-candidate-review-command', (e) => {
    openReview(e.detail);
  });

  window.addEventListener('nf-workspace-reset', () => {
    invalidateActiveConfirm('', true);
    resetState();
    const owner = paneWithSpecial(CANDIDATE_REVIEW_TAB);
    owner?.closeSpecial(CANDIDATE_REVIEW_TAB, { quiet: true });
    if (view) {
      view.controls.replaceChildren();
      view.notices.replaceChildren();
      view.body.replaceChildren();
      view.foot.replaceChildren();
    }
  });

  window.addEventListener('nf-connection', (e) => {
    const state = (e as CustomEvent<{ state?: string }>).detail?.state;
    if (state === 'lost') {
      online = false;
      invalidateActiveConfirm('与服务器断开连接，刚才的确认已失效；重连后请先核对再重试。');
      if (actionFlight) {
        const lost = actionFlight;
        actionFlight = undefined;
        unknownOutcome = {
          action: lost.action,
          id: lost.id,
          version: lost.version,
          targetPath: lost.snap.targetPath || undefined,
        };
        actionFeedback = {
          tone: 'warn',
          kind: 'unknown',
          action: lost.action,
          message: '操作发出后连接断开，结果未知（不会自动重发）。重连后请先核对正文与候选稿状态再决定是否重试。',
          chapterPath: lost.action === 'apply' ? (lost.snap.targetPath || undefined) : undefined,
        };
        toast(actionFeedback.message, true);
      }
      if (visible()) {
        render();
        host?.refresh();
      }
      return;
    }
    if (state !== 'restored') {
      return;
    }
    online = true;
    // 重连后只核对现状，绝不自动重发采纳或放弃请求。
    requestCandidateIndexRefresh();
    if (!visible()) {
      return;
    }
    // 断线重连后若此前详情或对比请求仍在途，发新请求重新核对并作废旧 requestId。
    if (loading && selectedId && selectedVersion) {
      fetchCurrentDetail();
    } else if (
      unknownOutcome &&
      selectedId === unknownOutcome.id &&
      selectedVersion === unknownOutcome.version
    ) {
      // 结果未知时重连静默重拉固定版本详情核对现状（不清空当前正文、不锁操作、绝不自动重发写操作）。
      const reqId = newRequestId('cand-detail');
      waitingRequestId = reqId;
      post({ type: 'requestCandidateDetail', requestId: reqId, id: selectedId, version: selectedVersion });
      render();
      host?.refresh();
    } else if (viewMode === 'compare' && compareLoading && compareSource) {
      requestComparison(compareSource);
    } else {
      render();
      host?.refresh();
    }
  });

  // 下拉菜单（showDrop -> .wb-menu-drop）与右键菜单（showMenuAt -> .ctx-menu）在 document 冒泡阶段收自己且不 preventDefault，
  // view.js 监听先跑，等轮到这里菜单节点已被移除——因此在捕获阶段先记一笔，按 Esc 仅收菜单并把焦点还回弹它的那颗按钮，再按才退出审阅。
  const OPEN_MENU_SELECTOR = '.wb-menu-drop, .ctx-menu, .msg-menu, .wb-sheet-layer';
  let menuWasOpen = false;
  // 记选择器不记节点：版本行可能已重画。「⋯」是标题栏那一颗。
  let restoreFocusTo: string | undefined;
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') {
        return;
      }
      menuWasOpen = !!document.querySelector(OPEN_MENU_SELECTOR);
      restoreFocusTo = undefined;
      if (menuWasOpen && visible()) {
        const keys = ['[data-cr-menu="pick"]', '[data-cr-menu="compare"]', '.ed-tb-more'];
        restoreFocusTo =
          keys.find((k) => host?.root.querySelector(`${k}.open`)) ??
          (fallbackMenu?.node?.isConnected ? `[data-cr-menu="${fallbackMenu.key}"]` : undefined);
      }
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') {
      return;
    }
    const hadMenu = menuWasOpen;
    const focusTo = restoreFocusTo;
    menuWasOpen = false;
    restoreFocusTo = undefined;
    if (!visible() || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    if (hadMenu) {
      if (focusTo) {
        fallbackMenu = undefined;
        host?.root.querySelector<HTMLElement>(focusTo)?.focus();
      }
      return;
    }
    if (e.defaultPrevented || isDialogOpen() || document.querySelector('.modal-overlay:not(.hidden)')) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && !view?.root.contains(target) && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    if (viewMode === 'compare') {
      e.preventDefault();
      exitCompareMode();
    } else {
      e.preventDefault();
      exitReview();
    }
  });

  onCandidateReviewIndex(() => {
    if (activeConfirm) {
      const snap = activeConfirm.snap;
      const entry = findCandidateEntry(snap.id);
      if (candidateReviewIndexError()) {
        invalidateActiveConfirm('候选稿列表加载失败，刚才的确认已失效，请先重试刷新。');
      } else if (candidateReviewIndex()?.initialized && !entry) {
        invalidateActiveConfirm('这份候选稿已不在待审列表中（可能已采纳、放弃或清理），刚才的确认已失效。');
      } else if (entry && entry.currentVersion > snap.version) {
        invalidateActiveConfirm(`已交第 ${entry.currentVersion} 版，刚才对第 ${snap.version} 版的确认已失效，请查看新版后再决定。`);
      } else if (
        snap.action === 'apply' &&
        entry &&
        (entry.binding.kind === 'unmatched' ||
          entry.origin === 'changed' ||
          entry.origin === 'missing' ||
          entry.origin === 'created')
      ) {
        invalidateActiveConfirm('目标章节状态已变化，刚才的确认已失效，请先核对现状。');
      }
    }
    if (visible()) {
      render();
    }
  });

  onChapterIndex(() => {
    if (visible()) {
      render();
    }
  });

  let lastEditorBlockerKey = '';
  onEditorChange((ev) => {
    const watched = targetChapterPaths(currentDetail, currentEntry(), resolveChapterEntry());
    if (watched.length === 0) {
      return;
    }
    if (ev.type === 'edit' && !watched.includes(ev.file.path)) {
      return;
    }
    const blocker = currentTargetEditorBlocker();
    const nextKey = blocker ? `${blocker.kind}:${blocker.path}` : '';
    if (activeConfirm?.snap.action === 'apply' && blocker) {
      invalidateActiveConfirm(`确认期间检测到原章编辑或保存状态变化：${blocker.reason}`);
    }
    if (nextKey !== lastEditorBlockerKey) {
      lastEditorBlockerKey = nextKey;
      if (visible()) {
        render();
      }
    }
  });

  onMessage((msg: OutMessage) => {
    if (msg.type === 'candidateActionResult') {
      handleActionResult(msg);
      return;
    }
    if (
      msg.type === 'editorSaved' ||
      msg.type === 'editorConflict' ||
      msg.type === 'editorDiskChanged' ||
      msg.type === 'editorDiskGone' ||
      msg.type === 'editorError'
    ) {
      if (activeConfirm?.snap.action === 'apply') {
        const blocker = currentTargetEditorBlocker();
        if (blocker) {
          invalidateActiveConfirm(`确认期间检测到原章保存状态变化：${blocker.reason}`);
        } else if (msg.type === 'editorDiskChanged' || msg.type === 'editorDiskGone' || msg.type === 'editorConflict') {
          const watched = targetChapterPaths(currentDetail, currentEntry(), resolveChapterEntry());
          const changedPath = msg.type === 'editorDiskChanged' ? msg.file.path : msg.path;
          if (changedPath && watched.includes(changedPath)) {
            invalidateActiveConfirm('确认期间目标章节磁盘内容发生变化，刚才的确认已失效，请先核对现状。');
          }
        }
      }
      if (visible()) {
        render();
      }
      return;
    }
    if (msg.type === 'candidateDetail') {
      // 严格校验 requestId 与当前选中目标：调换响应顺序时，迟到的旧响应必须丢弃。
      if (!claimRequest(msg.requestId) || msg.requestId !== waitingRequestId) {
        return;
      }
      if (msg.id !== selectedId || msg.version !== selectedVersion) {
        return;
      }
      waitingRequestId = undefined;
      loading = false;
      if (msg.detail) {
        currentDetail = msg.detail;
        detailError = undefined;
        rememberDetail(msg.detail);
        rememberStopSelection();
        if (unknownOutcome && unknownOutcome.id === msg.detail.id && unknownOutcome.version === msg.detail.version) {
          const prev = unknownOutcome;
          unknownOutcome = undefined;
          if (msg.detail.status === 'applied') {
            actionFeedback = {
              tone: 'info',
              action: prev.action,
              message: '重连已核对：该版本已写入正式正文，无需重复提交。',
              chapterPath: msg.detail.targetPath || prev.targetPath,
            };
          } else if (msg.detail.state === 'discarded') {
            actionFeedback = {
              tone: 'info',
              action: prev.action,
              message: '重连已核对：该候选稿已处于放弃状态。',
            };
          } else {
            actionFeedback = {
              tone: 'warn',
              kind: 'unknown',
              action: prev.action,
              message: '重连已核对：候选稿仍待审，请核对正文现状后决定是否手动重试（不会自动重发）。',
              chapterPath: prev.action === 'apply' ? (msg.detail.targetPath || prev.targetPath) : undefined,
            };
          }
        }
      } else {
        currentDetail = undefined;
        detailCache.delete(detailKey(msg.id, msg.version));
        detailError = {
          message: msg.error || '读取候选稿详情失败。',
          code: msg.errorCode,
        };
      }
      settle();
      return;
    }
    if (msg.type === 'candidateComparison') {
      if (!claimRequest(msg.requestId) || msg.requestId !== waitingCompareRequestId) {
        return;
      }
      if (
        msg.id !== selectedId ||
        msg.targetVersion !== selectedVersion ||
        !compareSource ||
        !sameComparisonSource(msg.source, compareSource)
      ) {
        return;
      }
      waitingCompareRequestId = undefined;
      compareLoading = false;
      if (msg.comparison) {
        currentComparison = msg.comparison;
        compareError = undefined;
        diffExpanded.clear();
        diffCurrent = -1;
      } else {
        currentComparison = undefined;
        compareError = {
          message: msg.error || '读取对照文本失败。',
          code: msg.errorCode,
        };
        if (msg.source.kind === 'base' && msg.errorCode === 'damaged') {
          baseDamagedIds.add(msg.id);
        }
      }
      settle();
    }
  });
}

// ---------------------------------------------------------------- 状态与打开

function resetCompareState(): void {
  viewMode = 'read';
  compareSource = undefined;
  currentComparison = undefined;
  compareError = undefined;
  compareLoading = false;
  waitingCompareRequestId = undefined;
  diffExpanded.clear();
  diffCurrent = -1;
  diffStats = undefined;
}

function resetState(): void {
  activeTarget = undefined;
  selectedId = undefined;
  selectedVersion = undefined;
  currentDetail = undefined;
  detailError = undefined;
  loading = false;
  waitingRequestId = undefined;
  renderedBodySig = undefined;
  endHold();
  shownFace = undefined;
  detailCache.clear();
  activeConfirm = undefined;
  actionFlight = undefined;
  actionFeedback = undefined;
  unknownOutcome = undefined;
  fallbackMenu = undefined;
  baseDamagedIds.clear();
  scrollPositions.clear();
  lastSelectionByStop.clear();
  resetCompareState();
}

function visible(): boolean {
  return !!host && host.activeSpecial() === CANDIDATE_REVIEW_TAB;
}

function currentNo(): number | undefined {
  return currentDetail?.no ?? currentEntry()?.no ?? (activeTarget && activeTarget.kind !== 'candidate' ? activeTarget.no : undefined);
}

/** 标签上写的（与同一章正文的标签分得开）。 */
function tabTitle(): string {
  const no = currentNo();
  return no !== undefined ? `第 ${no} 章 · 候选稿` : '候选稿';
}

function currentTitle(): string {
  return (
    currentDetail?.title ??
    currentEntry()?.title ??
    (activeTarget && activeTarget.kind !== 'candidate' ? activeTarget.title : undefined) ??
    ''
  );
}

function currentList(): CandidateIndexEntry[] {
  if (!activeTarget) {
    return [];
  }
  const list = candidatesForTarget(activeTarget);
  if (list.length > 0) {
    return list;
  }
  if (selectedId) {
    const fallback = findCandidateEntry(selectedId);
    if (fallback) {
      return [fallback];
    }
  }
  return [];
}

function currentEntry(): CandidateIndexEntry | undefined {
  if (!selectedId) {
    return undefined;
  }
  return currentList().find((e) => e.id === selectedId) ?? findCandidateEntry(selectedId);
}

/** 解析当前审阅目标对应的正式章节索引项（仅候选稿或无关联正式章时返回 undefined）。 */
function resolveChapterEntry(): ChapterIndexEntry | undefined {
  const list = chapterIndex();
  const target = activeTarget;
  if (target?.kind === 'chapter') {
    if (target.chapterPath) {
      const path = target.chapterPath;
      return list.find((c) => c.chapterPath === path);
    }
    if (target.plotPath) {
      const path = target.plotPath;
      return list.find((c) => c.plotExists && c.plotPath === path);
    }
  }
  const entry = currentEntry();
  if (entry?.binding.kind === 'chapter') {
    const p = entry.binding.chapterPath;
    return list.find((c) => c.chapterPath === p);
  }
  if (entry?.binding.kind === 'plot') {
    const p = entry.binding.plotPath;
    return list.find((c) => c.plotExists && c.plotPath === p);
  }
  return undefined;
}

/** 首次进入选稿：优先第一份当前版有内容的稿；全为空稿时选第一份。 */
function pickInitialEntry(entries: readonly CandidateIndexEntry[]): CandidateIndexEntry | undefined {
  return entries.find((e) => e.hasContent) ?? entries[0];
}

function openReview(cmd: CandidateReviewCommand): void {
  const pane = (cmd.paneId ? panes[cmd.paneId] : undefined) ?? paneWithSpecial(CANDIDATE_REVIEW_TAB) ?? activePane ?? panes.main;
  if (!pane) {
    return;
  }
  invalidateActiveConfirm('', true);
  actionFeedback = undefined;
  saveCurrentScroll();
  rememberStopSelection();
  activeTarget = cmd.target;
  const entries = currentList();
  const selKey = stopSelectionKey(stopKeyOfTarget(cmd.target));
  const remembered = lastSelectionByStop.get(selKey);
  const rememberedEntry = remembered ? entries.find((e) => e.id === remembered.id) : undefined;
  if (remembered && rememberedEntry) {
    selectedId = rememberedEntry.id;
    selectedVersion =
      remembered.version >= 1 && remembered.version <= rememberedEntry.currentVersion
        ? remembered.version
        : rememberedEntry.currentVersion;
  } else {
    if (remembered) {
      lastSelectionByStop.delete(selKey);
    }
    const chosen = pickInitialEntry(entries);
    selectedId = chosen?.id ?? (cmd.target.kind === 'candidate' ? cmd.target.candidateId : undefined);
    selectedVersion = chosen?.currentVersion ?? (selectedId ? 1 : undefined);
  }
  currentDetail = undefined;
  detailError = undefined;
  waitingRequestId = undefined;
  renderedBodySig = undefined;
  resetCompareState();
  rememberStopSelection();

  endHold();
  pendingOpen = { pane, from: paneFace(pane) };
  if (selectedId && selectedVersion) {
    fetchCurrentDetail();
  } else {
    loading = false;
    settle();
  }
}

/** 这一块正显示着什么（文件或特殊标签）。 */
function paneFace(pane: Pane): string {
  return pane.activeSpecial() ?? pane.activePath ?? '';
}

// ---------------------------------------------------------------- 等内容到了再换画面

/** 先留着原来的画面：内容到了（`settle`）或等够 `HOLD_MS` 才换。 */
function hold(): void {
  clearTimeout(holdTimer);
  holdTimer = setTimeout(settle, HOLD_MS);
}

/** 不等了，也不切（切书、退出对比、又点了别的）。 */
function endHold(): void {
  clearTimeout(holdTimer);
  holdTimer = undefined;
  pendingOpen = undefined;
}

/** 照现在的状态换上新画面；是从别处点进来的，这时才切到审阅。 */
function settle(): void {
  const open = pendingOpen;
  endHold();
  if (open && paneFace(open.pane) === open.from) {
    open.pane.openSpecial(CANDIDATE_REVIEW_TAB, { focus: false });
    revealEditor();
  }
  if (visible()) {
    render();
    host?.refresh();
  }
}

function detailKey(id: string, version: number): string {
  return `${id}@${version}`;
}

function rememberDetail(detail: CandidateReviewDetail): void {
  const key = detailKey(detail.id, detail.version);
  detailCache.delete(key);
  detailCache.set(key, detail);
  if (detailCache.size > DETAIL_CACHE_MAX) {
    detailCache.delete(detailCache.keys().next().value!);
  }
}

/** 记着的那一份还能直接显示：索引里这份稿的最新版与原稿状态都没变过。 */
function cachedDetail(id: string, version: number): CandidateReviewDetail | undefined {
  const cached = detailCache.get(detailKey(id, version));
  const entry = findCandidateEntry(id);
  return cached && entry && entry.currentVersion === cached.currentVersion && entry.origin === cached.origin ? cached : undefined;
}

function selectCandidate(id: string): void {
  const entry = currentList().find((e) => e.id === id) ?? findCandidateEntry(id);
  if (!entry) {
    return;
  }
  invalidateActiveConfirm('', true);
  actionFeedback = undefined;
  saveCurrentScroll();
  selectedId = entry.id;
  selectedVersion = entry.currentVersion;
  currentDetail = undefined;
  detailError = undefined;
  renderedBodySig = undefined;
  resetCompareState();
  rememberStopSelection();
  fetchCurrentDetail();
}

function selectVersion(version: number): void {
  if (!selectedId || !Number.isInteger(version) || version < 1) {
    return;
  }
  invalidateActiveConfirm('', true);
  actionFeedback = undefined;
  saveCurrentScroll();
  selectedVersion = version;
  currentDetail = undefined;
  detailError = undefined;
  renderedBodySig = undefined;
  resetCompareState();
  rememberStopSelection();
  fetchCurrentDetail();
}

function navigateToStop(stop: CandidateReviewStop): void {
  invalidateActiveConfirm('', true);
  actionFeedback = undefined;
  saveCurrentScroll();
  rememberStopSelection();
  activeTarget = stop.target;
  const selKey = stopSelectionKey(stop.key);
  const remembered = lastSelectionByStop.get(selKey);
  const rememberedEntry = remembered ? stop.entries.find((e) => e.id === remembered.id) : undefined;
  if (remembered && rememberedEntry) {
    selectedId = rememberedEntry.id;
    selectedVersion =
      remembered.version >= 1 && remembered.version <= rememberedEntry.currentVersion
        ? remembered.version
        : rememberedEntry.currentVersion;
  } else {
    if (remembered) {
      lastSelectionByStop.delete(selKey);
    }
    const chosen = pickInitialEntry(stop.entries);
    selectedId = chosen?.id;
    selectedVersion = chosen?.currentVersion ?? (selectedId ? 1 : undefined);
  }
  currentDetail = undefined;
  detailError = undefined;
  waitingRequestId = undefined;
  renderedBodySig = undefined;
  // 切章回到阅读模式。
  resetCompareState();
  rememberStopSelection();
  if (selectedId && selectedVersion) {
    fetchCurrentDetail();
  } else {
    loading = false;
    render();
  }
  host?.refresh();
}

function exitCompareMode(): void {
  if (viewMode === 'read') {
    return;
  }
  endHold();
  saveCurrentScroll();
  viewMode = 'read';
  waitingCompareRequestId = undefined;
  compareLoading = false;
  renderedBodySig = undefined;
  render();
}

function enterCompareMode(): void {
  if (!currentDetail || !hasComparisonOption(currentDetail)) {
    return;
  }
  saveCurrentScroll();
  viewMode = 'compare';
  renderedBodySig = undefined;
  if (
    currentComparison &&
    compareSource &&
    currentComparison.id === currentDetail.id &&
    currentComparison.targetVersion === currentDetail.version &&
    sameComparisonSource(currentComparison.source, compareSource)
  ) {
    render();
    return;
  }
  const nextSource = defaultComparisonSource(currentDetail, baseDamagedIds.has(currentDetail.id));
  if (nextSource) {
    requestComparison(nextSource);
  } else {
    compareSource = undefined;
    currentComparison = undefined;
    compareError = undefined;
    compareLoading = false;
    diffStats = undefined;
    render();
  }
}

function requestComparison(source: CandidateComparisonSource): void {
  if (!currentDetail || !selectedId || !selectedVersion) {
    return;
  }
  if (source.kind === 'base' && (!currentDetail.baseAvailable || baseDamagedIds.has(currentDetail.id))) {
    return;
  }
  viewMode = 'compare';
  compareSource = source;
  currentComparison = undefined;
  compareError = undefined;
  diffStats = undefined;
  diffExpanded.clear();
  diffCurrent = -1;
  const requestId = newRequestId('cand-cmp');
  waitingCompareRequestId = requestId;
  compareLoading = true;
  hold();
  post({
    type: 'requestCandidateComparison',
    requestId,
    id: selectedId,
    targetVersion: selectedVersion,
    source,
  });
}

function stepDiff(delta: number): void {
  const count = diffStats?.changes ?? 0;
  if (count === 0) {
    return;
  }
  diffCurrent = Math.max(0, Math.min(count - 1, diffCurrent + delta));
  if (view) {
    for (const box of view.scroll.querySelectorAll<HTMLElement>('.cr-diff-change')) {
      box.classList.toggle('current', box.dataset.change === String(diffCurrent));
    }
    const target = view.scroll.querySelector<HTMLElement>(`.cr-diff-change[data-change="${diffCurrent}"]`);
    target?.scrollIntoView?.({ block: 'center' });
    syncCompareNav(view.controls);
  }
}

function fetchCurrentDetail(): void {
  if (!selectedId || !selectedVersion) {
    return;
  }
  const requestId = newRequestId('cand-detail');
  waitingRequestId = requestId;
  detailError = undefined;
  const cached = cachedDetail(selectedId, selectedVersion);
  if (cached) {
    currentDetail = cached;
    loading = false;
    settle();
  } else {
    loading = true;
    hold();
  }
  post({
    type: 'requestCandidateDetail',
    requestId,
    id: selectedId,
    version: selectedVersion,
  });
}

/** 作者点了「重新读取」：不用记着的那一份。 */
function reloadDetail(): void {
  if (selectedId && selectedVersion) {
    detailCache.delete(detailKey(selectedId, selectedVersion));
  }
  fetchCurrentDetail();
}

// ---------------------------------------------------------------- 挂载与显隐

function ensureView(pane: Pane): View {
  const stage = pane.root.querySelector<HTMLElement>('.ed-stage');
  if (!stage) {
    throw new Error('缺少 .ed-stage 容器');
  }
  if (!view) {
    const root = el('div', 'cr hidden');
    const controls = el('div', 'ed-subbar cr-controls');
    const notices = el('div', 'cr-notices');
    const scroll = el('div', 'cr-scroll');
    const body = el('div', 'cr-main');
    const foot = el('div', 'cr-foot');
    scroll.append(body, foot);
    scroll.addEventListener('scroll', () => {
      saveCurrentScroll();
    });
    root.append(controls, notices, scroll);
    view = { root, controls, notices, scroll, body, foot, fillText: createNameReader(scroll, () => host) };
  }
  if (view.root.parentElement !== stage) {
    stage.appendChild(view.root);
  }
  return view;
}

function show(pane: Pane): void {
  host = pane;
  const v = ensureView(pane);
  setHidden(v.root, false);
  render();
}

function hide(): void {
  saveCurrentScroll();
  if (view) {
    setHidden(view.root, true);
  }
}

// ---------------------------------------------------------------- 退出与切回正式面

function exitReview(): void {
  saveCurrentScroll();
  rememberStopSelection();
  const pane = host;
  if (!pane) {
    return;
  }
  pane.closeSpecial(CANDIDATE_REVIEW_TAB);
  // 若从「仅候选稿」行打开且此前没有打开过任何文件，在手机端返回章节列表。
  if (!pane.activePath && !pane.activeSpecial() && phoneScreen()) {
    document.body.classList.remove('editor-open');
  }
}

function openFilePreservingDraft(path: string): void {
  const owner = paneOwning(path);
  if (owner) {
    owner.activate(path, { focus: true });
    return;
  }
  const paneId = host?.id ?? 'main';
  post({ type: 'openEditor', path, pane: paneId });
}

// ---------------------------------------------------------------- 渲染

function formatCount(words: number): string {
  return `${words.toLocaleString('en-US')} 字`;
}

/** 今天、昨天写成字，今年的省掉年份。 */
function formatTime(iso: string): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const two = (n: number): string => String(n).padStart(2, '0');
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `今天 ${clock}`;
  }
  if (d.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) {
    return `昨天 ${clock}`;
  }
  const day = `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
  return d.getFullYear() === now.getFullYear() ? day : `${d.getFullYear()}-${day}`;
}

/** 稿件与正式正文的关系：`label` 空着就是没什么要说的，`notice` 有才出提示条。 */
function originStatusText(origin: OriginState): { label: string; cls: 'ok' | 'warn' | 'info'; notice?: string } {
  switch (origin) {
    case 'same':
      return { label: '', cls: 'ok' };
    case 'applied':
      return { label: '已是当前版', cls: 'info', notice: '正式正文已是这一版的内容。' };
    case 'earlier':
      return { label: '', cls: 'ok', notice: '正式正文为此前采纳过的版本，之后该稿又出了新版。' };
    case 'changed':
      return { label: '原稿已变', cls: 'warn', notice: '原稿已变：创建这份候选稿之后，正式正文已被修改。' };
    case 'missing':
      return { label: '原稿已消失', cls: 'warn', notice: '原稿已消失：创建这份候选稿时的原章文件已不在原路径。' };
    case 'created':
      return {
        label: '同号已有正文',
        cls: 'warn',
        notice: '同号正文已存在：该新章在创建候选稿后已被另行建出，审阅时请核对目标章节。',
      };
  }
}

function render(): void {
  // 正留着原来的画面：等 `settle`，别的动静（索引刷新、保存状态）先不画。
  if (!view || !visible() || holdTimer !== undefined) {
    return;
  }
  renderControls(view.controls);
  renderNotices(view.notices);
  // 章末那一行先画好再放正文：恢复滚动位置时高度要对。
  renderFooter(view.foot);
  renderBody(view.body, view.scroll);
  syncCompareNav(view.controls);
  rerenderTitleBars();
}

/** 标题栏上这一面写什么（控件是标题栏的，与正文同一批）。 */
function chapterFace(): SpecialChapterFace {
  if (holdTimer === undefined || !shownFace) {
    shownFace = buildFace();
  }
  return shownFace;
}

function buildFace(): SpecialChapterFace {
  const gate = currentApplyGate();
  const state = stateWord();
  const words = currentDetail?.words ?? currentEntry()?.words;
  const { prev, next } = neighborStops();
  const step = (stop: CandidateReviewStop | undefined, name: string) =>
    stop
      ? { title: `${name}候选稿：第 ${stop.no} 章${stop.title ? ` ${stop.title}` : ''}`, run: () => navigateToStop(stop) }
      : { title: `没有${name}候选稿了` };
  return {
    no: currentNo(),
    title: currentTitle(),
    entry: resolveChapterEntry(),
    count: currentList().length,
    pill: { text: state.text, cls: state.cls === 'ok' ? 'ok' : state.cls === 'info' ? 'idle' : 'warn' },
    words: words !== undefined ? `${words} 字` : '',
    primary: {
      label: actionFlight?.action === 'apply' ? '采纳中…' : '采纳',
      title: !gate.ok
        ? gate.reason
        : currentDetail?.mode === 'new' || currentDetail?.baseHash === 'absent'
          ? '采纳为正文：确认后将此版本创建为正式正文'
          : '采纳为正文：确认后将此版本替换已保存正文（写入前会保存原稿）',
      disabled: !gate.ok,
      run: () => void triggerAction('apply'),
      menu: () => [
        { label: '采纳为正文', disabled: !gate.ok, detail: gate.ok ? undefined : gate.reason, run: () => void triggerAction('apply') },
        discardEntry(),
      ],
    },
    more: moreMenuEntries,
    prev: step(prev, '上一章'),
    next: step(next, '下一章'),
  };
}

/** 弹面板的那颗「第 5 版 ▾」。 */
function menuButton(key: ReviewMenu, text: string, label: string, sheetTitle: string, entries: () => MenuEntry[]): HTMLButtonElement {
  const btn = el('button', `cr-pick cr-pick-${key}`);
  btn.type = 'button';
  btn.dataset.crMenu = key;
  btn.title = label;
  btn.setAttribute('aria-label', `${label}，当前：${text}`);
  btn.setAttribute('aria-haspopup', 'menu');
  btn.append(el('span', 'cr-pick-text', text), el('span', 'cr-pick-caret', '▾'));
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const items = entries();
    openReviewMenu(key, btn, sheetTitle, items, () => plainItems(items));
  });
  return btn;
}

/** 这一章不止一份稿时，版本前面带上是谁的（交稿人分不开就写稿号）。 */
function draftName(): string {
  const list = currentList();
  const entry = currentEntry();
  if (list.length < 2 || !entry) {
    return '';
  }
  return entry.by && list.filter((e) => e.by === entry.by).length === 1 ? entry.by : entry.id;
}

/** 版本后面那个词：平时是「最新」，有事时说是什么事（详情在提示条里）。 */
function stateWord(): { text: string; cls: 'ok' | 'info' | 'warn' | 'error' } {
  if (loading) {
    return { text: '读取中', cls: 'info' };
  }
  if (detailError) {
    return { text: '读取失败', cls: 'error' };
  }
  if (!currentDetail) {
    return { text: '', cls: 'info' };
  }
  const live = liveMeta(currentDetail, currentEntry());
  if (live.removedFromOpen) {
    return { text: '已移出待审', cls: 'warn' };
  }
  if (!live.liveIsCurrent) {
    return { text: '旧版', cls: 'warn' };
  }
  if (!currentDetail.hasContent) {
    return { text: '等待交稿', cls: 'warn' };
  }
  const st = originStatusText(live.liveOrigin);
  return { text: st.label || '最新', cls: st.cls };
}

/** 版本行：阅读时是「第 5 版 ▾ 时间」（状态与字数在标题栏上），对比时原地换成「对比第 4 版 ▾」与逐处跳转。 */
function renderControls(container: HTMLElement): void {
  container.replaceChildren();
  if (!selectedId || !selectedVersion) {
    return;
  }
  const detail = currentDetail;
  const comparing = viewMode === 'compare' && !!detail;

  if (comparing) {
    const against = !compareSource ? '选择对比版本' : compareSource.kind === 'base' ? '对比原稿' : `对比第 ${compareSource.version} 版`;
    container.appendChild(menuButton('compare', against, '换一个对比对象', `第 ${detail.version} 版跟哪一份比`, () => compareMenuEntries(detail)));

    const nav = el('div', 'cr-diff-nav');
    const prevChangeBtn = el('button', 'ed-tool-btn cr-diff-prev', '↑');
    prevChangeBtn.type = 'button';
    prevChangeBtn.title = '上一处改动';
    prevChangeBtn.setAttribute('aria-label', '上一处改动');
    prevChangeBtn.addEventListener('click', () => stepDiff(-1));
    const nextChangeBtn = el('button', 'ed-tool-btn cr-diff-next', '↓');
    nextChangeBtn.type = 'button';
    nextChangeBtn.title = '下一处改动';
    nextChangeBtn.setAttribute('aria-label', '下一处改动');
    nextChangeBtn.addEventListener('click', () => stepDiff(1));
    nav.append(prevChangeBtn, el('span', 'cr-diff-summary'), nextChangeBtn);
    container.appendChild(nav);
  } else {
    const version = [draftName(), `第 ${selectedVersion} 版`].filter(Boolean).join(' · ');
    container.appendChild(menuButton('pick', version, '选择稿件和版本', '选一版来读', pickMenuEntries));

    container.appendChild(el('span', 'cr-meta', detail ? formatTime(detail.at) : ''));
  }

  const canCompare = !!detail && hasComparisonOption(detail);
  const modeBtn = el('button', 'chip-btn cr-mode-btn', comparing ? '看全文' : '看改动');
  modeBtn.type = 'button';
  modeBtn.dataset.mode = comparing ? 'read' : 'compare';
  modeBtn.disabled = !comparing && !canCompare;
  modeBtn.title = comparing ? '回到这一版的全文' : !detail || canCompare ? '跟上一版或原稿比，看改了哪些（只读）' : '新章首版，还没有可以对比的版本';
  modeBtn.addEventListener('click', comparing ? exitCompareMode : enterCompareMode);
  container.appendChild(modeBtn);
}

function syncCompareNav(controls: HTMLElement): void {
  const summary = controls.querySelector<HTMLElement>('.cr-diff-summary');
  const prevBtn = controls.querySelector<HTMLButtonElement>('.cr-diff-prev');
  const nextBtn = controls.querySelector<HTMLButtonElement>('.cr-diff-next');
  if (!summary || !prevBtn || !nextBtn) {
    return;
  }
  const count = diffStats?.changes ?? 0;
  summary.textContent = count === 0 ? '' : diffCurrent < 0 ? `${count} 处` : `${diffCurrent + 1} / ${count}`;
  summary.title = count > 0 && diffStats ? `${count} 处改动 · 删 ${diffStats.removed} 字 · 加 ${diffStats.added} 字` : '';
  prevBtn.disabled = count === 0 || diffCurrent <= 0;
  nextBtn.disabled = count === 0 || diffCurrent >= count - 1;
}

function renderNotices(container: HTMLElement): void {
  container.replaceChildren();
  const notices: HTMLElement[] = [];

  if (!online) {
    const bar = el('div', 'cr-notice is-warn cr-notice-offline');
    bar.appendChild(
      el('span', 'cr-notice-text', '与服务器断开连接：可继续只读浏览已载入内容，已暂停采纳与放弃（禁止离线排队）。')
    );
    notices.push(bar);
  }

  const idxErr = candidateReviewIndexError();
  if (idxErr) {
    const bar = el('div', 'cr-notice is-error cr-notice-index-error');
    bar.appendChild(el('span', 'cr-notice-text', `候选稿加载失败：${idxErr}`));
    const retry = el('button', 'chip-btn cr-index-retry-btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', () => requestCandidateIndexRefresh());
    bar.appendChild(retry);
    notices.push(bar);
  }

  if (actionFeedback) {
    const fb = actionFeedback;
    const bar = el('div', `cr-notice is-${fb.tone} cr-notice-action`);
    if (fb.kind) {
      bar.dataset.feedbackKind = fb.kind;
    }
    bar.appendChild(el('span', 'cr-notice-text', fb.message));
    if (fb.chapterPath) {
      const openBtn = el('button', 'chip-btn cr-open-chapter-btn', '打开现有正文');
      openBtn.type = 'button';
      const targetPath = fb.chapterPath;
      openBtn.addEventListener('click', () => openFilePreservingDraft(targetPath));
      bar.appendChild(openBtn);
    }
    if (fb.canCompareBase) {
      const cmpBtn = el('button', 'chip-btn cr-compare-base-btn', '对比原稿');
      cmpBtn.type = 'button';
      cmpBtn.addEventListener('click', () => requestComparison({ kind: 'base' }));
      bar.appendChild(cmpBtn);
    }
    const closeBtn = el('button', 'chip-btn cr-dismiss-action-btn', '知道了');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      actionFeedback = undefined;
      render();
    });
    bar.appendChild(closeBtn);
    notices.push(bar);
  }

  if (detailError) {
    const bar = el('div', 'cr-notice is-error');
    bar.appendChild(el('span', 'cr-notice-text', detailError.message));
    const retry = el('button', 'chip-btn cr-retry-btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', () => fetchCurrentDetail());
    bar.appendChild(retry);
    notices.push(bar);
  }

  const entry = currentEntry();
  if (currentDetail) {
    const live = liveMeta(currentDetail, entry);
    if (live.removedFromOpen) {
      const bar = el('div', 'cr-notice is-warn cr-notice-gone');
      bar.appendChild(
        el('span', 'cr-notice-text', '这份候选稿已不在待审列表中（可能已采纳、放弃或清理），当前内容仅供只读参考。')
      );
      notices.push(bar);
    } else if (live.newVersionArrived) {
      const bar = el('div', 'cr-notice is-warn cr-notice-stale cr-notice-new-version');
      bar.appendChild(
        el(
          'span',
          'cr-notice-text',
          `已交第 ${live.latestVersion} 版，当前仍显示第 ${currentDetail.version} 版。`
        )
      );
      const latestBtn = el('button', 'chip-btn cr-latest-btn', '查看新版');
      latestBtn.type = 'button';
      latestBtn.addEventListener('click', () => selectVersion(live.latestVersion));
      bar.appendChild(latestBtn);
      notices.push(bar);
    } else if (!live.liveIsCurrent) {
      const bar = el('div', 'cr-notice is-warn cr-notice-stale');
      bar.appendChild(
        el(
          'span',
          'cr-notice-text',
          `正在看第 ${currentDetail.version} 版，最新版为第 ${live.latestVersion} 版。旧版只能看，不能采纳。`
        )
      );
      const latestBtn = el('button', 'chip-btn cr-latest-btn', '查看最新版');
      latestBtn.type = 'button';
      latestBtn.addEventListener('click', () => selectVersion(live.latestVersion));
      bar.appendChild(latestBtn);
      notices.push(bar);
    }
  }

  // 旧版是空的不用再说一遍：上面已经写了是旧版，正文区也写着没有内容。
  if (currentDetail && !currentDetail.hasContent && liveMeta(currentDetail, entry).liveIsCurrent) {
    const bar = el('div', 'cr-notice is-warn cr-notice-empty');
    bar.appendChild(el('span', 'cr-notice-text', '等待交稿：当前版本还没有正文内容。'));
    notices.push(bar);
  }

  const editorBlocker = currentDetail ? currentTargetEditorBlocker() : undefined;
  if (editorBlocker) {
    const bar = el('div', `cr-notice is-warn cr-notice-editor-${editorBlocker.kind}`);
    bar.appendChild(el('span', 'cr-notice-text', editorBlocker.reason));
    const chapter = resolveChapterEntry();
    const backPath = chapter?.chapterPath || editorBlocker.path;
    if (backPath && paneOwning(backPath)) {
      const backBtn = el('button', 'chip-btn cr-goto-editor-btn', '切回正文处理');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => openFilePreservingDraft(backPath));
      bar.appendChild(backBtn);
    }
    notices.push(bar);
  }

  if (entry?.binding.kind === 'unmatched') {
    const bar = el('div', 'cr-notice is-warn cr-notice-conflict');
    bar.appendChild(el('span', 'cr-notice-text', `待核对：${entry.binding.detail}`));
    notices.push(bar);
  } else if (currentDetail) {
    const live = liveMeta(currentDetail, entry);
    const st = originStatusText(live.liveOrigin);
    if (st.notice) {
      const bar = el('div', `cr-notice is-${st.cls === 'warn' ? 'warn cr-notice-conflict' : 'info'}`);
      bar.appendChild(el('span', 'cr-notice-text', st.notice));
      notices.push(bar);
    }
  }

  setHidden(container, notices.length === 0);
  container.append(...notices);
}

function computeBodySig(): string {
  if (loading) {
    return 'loading';
  }
  if (detailError) {
    return `err:${detailError.code ?? ''}:${detailError.message}`;
  }
  if (!currentDetail) {
    return 'empty';
  }
  if (viewMode === 'compare') {
    if (compareLoading) {
      return 'cmp-loading';
    }
    if (compareError) {
      return `cmp-err:${compareError.code ?? ''}:${compareError.message}`;
    }
    if (!compareSource) {
      return `cmp-none:${currentDetail.id}:${baseDamagedIds.has(currentDetail.id)}`;
    }
    if (!currentComparison) {
      return 'cmp-wait';
    }
    const expanded = [...diffExpanded].sort((a, b) => a - b).join(',');
    return `cmp:${currentDetail.id}@${currentDetail.version}:${currentComparison.compareHash}:${JSON.stringify(currentComparison.source)}:${expanded}`;
  }
  if (!currentDetail.hasContent) {
    return `no-content:${currentDetail.id}@${currentDetail.version}`;
  }
  return `read:${currentDetail.id}@${currentDetail.version}:${currentDetail.fileHash}`;
}

function renderBody(container: HTMLElement, scroll: HTMLElement): void {
  const nextSig = computeBodySig();
  if (nextSig === renderedBodySig && container.firstElementChild) {
    return;
  }
  renderedBodySig = nextSig;
  container.replaceChildren();
  diffStats = undefined;
  if (loading) {
    container.appendChild(el('div', 'cr-empty', '正在读取候选稿全文…'));
    return;
  }
  if (detailError) {
    container.appendChild(el('div', 'cr-empty', '无法显示该版本正文，请重试或切换其他候选稿。'));
    return;
  }
  if (!currentDetail) {
    container.appendChild(el('div', 'cr-empty', '这一章当前没有待审候选稿。'));
    return;
  }
  if (viewMode === 'compare') {
    renderCompareBody(container, currentDetail);
    if (currentComparison && selectedId && selectedVersion) {
      scroll.scrollTop = scrollPositions.get(scrollKey(selectedId, selectedVersion, 'compare')) ?? 0;
    }
    return;
  }
  if (!currentDetail.hasContent) {
    container.appendChild(el('div', 'cr-empty', '等待交稿：该版本尚无正文内容。'));
    return;
  }
  const body = el('div', 'cr-body');
  body.setAttribute('role', 'document');
  body.setAttribute('aria-label', '候选稿全文（只读）');
  container.appendChild(body);
  view?.fillText(body, currentDetail.text);
  if (selectedId && selectedVersion) {
    scroll.scrollTop = scrollPositions.get(scrollKey(selectedId, selectedVersion, 'read')) ?? 0;
  }
}

/** 前后各是哪一章有待审稿。 */
function neighborStops(): { prev?: CandidateReviewStop; next?: CandidateReviewStop } {
  const stops = candidateReviewStops(chapterIndex(), candidateReviewIndex());
  const currentKey = activeTarget ? stopKeyOfTarget(activeTarget) : undefined;
  let idx = currentKey ? stops.findIndex((s) => s.key === currentKey) : -1;
  if (idx < 0 && selectedId) {
    idx = stops.findIndex((s) => s.entries.some((e) => e.id === selectedId));
  }
  return idx < 0 ? {} : { prev: stops[idx - 1], next: stops[idx + 1] };
}

/** 章末：读完接着看上一章、下一章的候选稿（跟着正文滚，不占一栏）。 */
function renderFooter(container: HTMLElement): void {
  const { prev, next } = neighborStops();
  const parts = [
    ...(prev ? [stopButton('prev', prev)] : []),
    ...(next ? [stopButton('next', next)] : []),
  ];
  setHidden(container, parts.length === 0 || !currentDetail);
  container.replaceChildren(...parts);
}

function stopButton(side: 'prev' | 'next', stop: CandidateReviewStop): HTMLButtonElement {
  const text = side === 'prev' ? `‹ 第 ${stop.no} 章候选稿` : `第 ${stop.no} 章候选稿 ›`;
  const btn = el('button', `chip-btn cr-nav-btn cr-nav-${side}`, text);
  btn.type = 'button';
  btn.title = `${side === 'prev' ? '上一章' : '下一章'}候选稿：第 ${stop.no} 章${stop.title ? ` ${stop.title}` : ''}`;
  btn.addEventListener('click', () => navigateToStop(stop));
  return btn;
}

function renderCompareBody(container: HTMLElement, detail: CandidateReviewDetail): void {
  if (compareLoading) {
    container.appendChild(el('div', 'cr-empty', '正在读取对照文本…'));
    return;
  }
  if (compareError) {
    const box = el('div', 'cr-diff-error');
    box.appendChild(el('p', 'cr-diff-note is-error', compareError.message));
    const actions = el('div', 'cr-diff-error-actions');
    const baseDamaged = compareSource?.kind === 'base' && baseDamagedIds.has(detail.id);
    if (compareSource && !baseDamaged) {
      const retry = el('button', 'chip-btn cr-diff-retry', '重试');
      retry.type = 'button';
      const retrySource = compareSource;
      retry.addEventListener('click', () => requestComparison(retrySource));
      actions.appendChild(retry);
    }
    const back = el('button', 'chip-btn cr-back-read', '看全文');
    back.type = 'button';
    back.addEventListener('click', exitCompareMode);
    actions.appendChild(back);
    box.appendChild(actions);
    container.appendChild(box);
    return;
  }
  if (!compareSource) {
    const box = el('div', 'cr-blind-prompt');
    const baseDamaged = baseDamagedIds.has(detail.id);
    if (detail.mode === 'rewrite' && detail.baseAvailable && !baseDamaged) {
      box.appendChild(
        el('p', 'cr-diff-note', '盲写稿默认不读取原稿。如需与创建时原稿对比，请主动点击下方按钮。')
      );
      const actions = el('div', 'cr-diff-error-actions');
      const readBase = el('button', 'chip-btn cr-blind-read-base', '读取并对比原稿');
      readBase.type = 'button';
      readBase.addEventListener('click', () => requestComparison({ kind: 'base' }));
      const back = el('button', 'chip-btn cr-back-read', '看全文');
      back.type = 'button';
      back.addEventListener('click', exitCompareMode);
      actions.append(readBase, back);
      box.appendChild(actions);
    } else if (baseDamaged) {
      box.appendChild(el('p', 'cr-diff-note is-error', '创建时原稿已损坏且没有其他可对比版本。'));
      const back = el('button', 'chip-btn cr-back-read', '看全文');
      back.type = 'button';
      back.addEventListener('click', exitCompareMode);
      box.appendChild(back);
    } else {
      box.appendChild(el('p', 'cr-diff-note', '请选择对照来源。'));
    }
    container.appendChild(box);
    return;
  }
  if (!currentComparison) {
    container.appendChild(el('div', 'cr-empty', '尚未载入对照文本。'));
    return;
  }
  diffStats = renderCandidateDiff(container, detail, currentComparison, {
    expanded: diffExpanded,
    currentChange: diffCurrent,
    onExpand: (leftStart) => {
      diffExpanded.add(leftStart);
      render();
    },
    formatCount,
    formatTime,
  });
}
