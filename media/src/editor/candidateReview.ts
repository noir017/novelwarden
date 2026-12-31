/**
 * 编辑区「候选稿」审阅视图（B1.2 / B1.3 / B1.4 / B2.2）。
 *
 * - **不对应文件的特殊标签**（`transient: true`，不进刷新恢复，不污染草稿备份与自动保存）：挂在 `.ed-stage` 上盖住正文区，
 *   复用阅读字体、字号、行距、版心与主题，正文纯文本渲染（`textContent`，防 XSS），可选中、复制、滚动，不弹软键盘。
 * - **保留未保存输入**：从正文/细纲/草稿切入候选稿不关闭原文件；切回正文/细纲/草稿优先激活已打开的标签，绝不丢弃未保存内容；
 *   仅候选稿的章节将「正文」「细纲」「草稿」置灰，绝不创建空文件。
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
import { claimRequest, newRequestId } from './replace';
import { revealEditor } from './shell';
import { activePane, paneOwning, panes, paneWithSpecial, registerSpecialTab } from './store';
import type { Pane } from './store';

/** 特殊标签 id。 */
export const CANDIDATE_REVIEW_TAB = 'candidate-review';

const OP_LABEL: Record<'create' | 'write' | 'edit', string> = {
  create: '创建',
  write: '整章写入',
  edit: '修订',
};

interface View {
  root: HTMLElement;
  head: HTMLElement;
  controls: HTMLElement;
  notices: HTMLElement;
  scroll: HTMLElement;
  foot: HTMLElement;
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
/** 退回右键菜单引擎（showMenuAt）打开「⋯」更多菜单时的菜单节点，供 Esc 收起后识别来源并把焦点还回原按钮。 */
let moreFallbackMenu: HTMLElement | undefined;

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
  const discardGate = currentDiscardGate();
  const busy = !!actionFlight || !!activeConfirm;
  const entries: MenuEntry[] = [];
  if (selectedId && selectedVersion) {
    entries.push({
      label: '重新读取当前版本',
      disabled: busy,
      run: () => fetchCurrentDetail(),
    });
  }
  entries.push({
    label: '刷新候选稿列表',
    run: () => requestCandidateIndexRefresh(),
  });
  entries.push({
    label: '放弃这份稿…',
    disabled: !discardGate.ok,
    detail: discardGate.ok ? '作用于整份稿及其全部版本并撤销分享，正式正文不变' : discardGate.reason,
    run: () => {
      void triggerAction('discard');
    },
  });
  return entries;
}

function moreMenuItems(): MenuItem[] {
  const discardGate = currentDiscardGate();
  const busy = !!actionFlight || !!activeConfirm;
  const items: MenuItem[] = [];
  if (selectedId && selectedVersion) {
    items.push({ label: '重新读取当前版本', disabled: busy, run: () => fetchCurrentDetail() });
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

function openMoreMenu(anchor: HTMLElement): void {
  moreFallbackMenu = undefined;
  const entries = moreMenuEntries();
  if (!showDrop(entries, anchor, { title: tabTitle() })) {
    const rect = anchor.getBoundingClientRect();
    moreFallbackMenu = showMenuAt(moreMenuItems(), rect.right, rect.bottom);
  }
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
      view.head.replaceChildren();
      view.controls.replaceChildren();
      view.notices.replaceChildren();
      view.scroll.replaceChildren();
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
  // view.js 监听先跑，等轮到这里菜单节点已被移除——因此在捕获阶段先记一笔，按 Esc 仅收菜单并把焦点还回「⋯」，再按才退出审阅。
  const OPEN_MENU_SELECTOR = '.wb-menu-drop, .ctx-menu, .msg-menu, .wb-sheet-layer';
  let menuWasOpen = false;
  let restoreMoreFocus = false;
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape') {
        return;
      }
      menuWasOpen = !!document.querySelector(OPEN_MENU_SELECTOR);
      const moreBtn = view?.head.querySelector<HTMLButtonElement>('.cr-more-btn');
      restoreMoreFocus =
        menuWasOpen &&
        visible() &&
        !!moreBtn &&
        (moreBtn.classList.contains('open') || !!moreFallbackMenu?.isConnected);
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') {
      return;
    }
    const hadMenu = menuWasOpen;
    const shouldFocusMore = restoreMoreFocus;
    menuWasOpen = false;
    restoreMoreFocus = false;
    if (!visible() || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    if (hadMenu) {
      if (shouldFocusMore) {
        moreFallbackMenu = undefined;
        view?.head.querySelector<HTMLButtonElement>('.cr-more-btn')?.focus();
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
        detailError = {
          message: msg.error || '读取候选稿详情失败。',
          code: msg.errorCode,
        };
      }
      if (visible()) {
        render();
        host?.refresh();
      }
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
      if (visible()) {
        render();
        host?.refresh();
      }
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
  activeConfirm = undefined;
  actionFlight = undefined;
  actionFeedback = undefined;
  unknownOutcome = undefined;
  moreFallbackMenu = undefined;
  baseDamagedIds.clear();
  scrollPositions.clear();
  lastSelectionByStop.clear();
  resetCompareState();
}

function visible(): boolean {
  return !!host && host.activeSpecial() === CANDIDATE_REVIEW_TAB;
}

function tabTitle(): string {
  const no = currentDetail?.no ?? currentEntry()?.no ?? (activeTarget && activeTarget.kind !== 'candidate' ? activeTarget.no : undefined);
  return no !== undefined ? `第 ${no} 章 · 候选稿` : '候选稿';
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

  pane.openSpecial(CANDIDATE_REVIEW_TAB, { focus: false });
  revealEditor();

  if (selectedId && selectedVersion) {
    fetchCurrentDetail();
  } else {
    loading = false;
    render();
  }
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
  render();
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
  loading = true;
  detailError = undefined;
  render();
  post({
    type: 'requestCandidateDetail',
    requestId,
    id: selectedId,
    version: selectedVersion,
  });
}

// ---------------------------------------------------------------- 挂载与显隐

function ensureView(pane: Pane): View {
  const stage = pane.root.querySelector<HTMLElement>('.ed-stage');
  if (!stage) {
    throw new Error('缺少 .ed-stage 容器');
  }
  if (!view) {
    const root = el('div', 'cr hidden');
    const head = el('div', 'cr-head');
    const controls = el('div', 'cr-controls');
    const notices = el('div', 'cr-notices');
    const scroll = el('div', 'cr-scroll');
    const foot = el('div', 'cr-foot');
    scroll.addEventListener('scroll', () => {
      saveCurrentScroll();
    });
    root.append(head, controls, notices, scroll, foot);
    view = { root, head, controls, notices, scroll, foot };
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

function switchToFace(face: 'chapter' | 'plot' | 'draft', entry: ChapterIndexEntry | undefined): void {
  if (!entry) {
    return;
  }
  if (face === 'chapter') {
    if (entry.chapterPath) {
      openFilePreservingDraft(entry.chapterPath);
    }
    return;
  }
  if (face === 'plot') {
    if (entry.plotExists && entry.plotPath) {
      openFilePreservingDraft(entry.plotPath);
    }
    return;
  }
  if (entry.draftPath && paneOwning(entry.draftPath)) {
    paneOwning(entry.draftPath)!.activate(entry.draftPath, { focus: true });
    return;
  }
  if (entry.chapterPath) {
    post({ type: 'openDraft', path: entry.chapterPath, pane: host?.id ?? 'main' });
  }
}

// ---------------------------------------------------------------- 渲染

function formatCount(words: number): string {
  return `${words.toLocaleString('en-US')} 字`;
}

function formatTime(iso: string): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function originStatusText(
  origin: OriginState,
  mode?: CandidateIndexEntry['mode']
): { label: string; cls: 'ok' | 'warn' | 'info'; notice?: string } {
  switch (origin) {
    case 'same':
      return mode === 'new'
        ? { label: '候选稿', cls: 'ok', notice: '新章 · 尚未写入正式正文。' }
        : { label: '候选稿', cls: 'ok' };
    case 'applied':
      return { label: '已是当前版', cls: 'info', notice: '正式正文已是这一版的内容。' };
    case 'earlier':
      return { label: '候选稿', cls: 'info', notice: '正式正文为此前采纳过的版本，之后该稿又出了新版。' };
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
  if (!view || !visible()) {
    return;
  }
  renderHead(view.head);
  renderControls(view.controls);
  renderNotices(view.notices);
  renderBody(view.scroll);
  renderFooter(view.foot);
  syncCompareNav(view.controls);
}

function renderHead(container: HTMLElement): void {
  container.replaceChildren();

  const left = el('div', 'cr-head-left');
  const backBtn = el('button', 'icon-btn cr-back', '‹');
  backBtn.type = 'button';
  backBtn.title = '退出候选稿审阅';
  backBtn.setAttribute('aria-label', '退出候选稿审阅');
  backBtn.addEventListener('click', exitReview);

  const entry = currentEntry();
  const chapter = resolveChapterEntry();
  const no = currentDetail?.no ?? entry?.no ?? (activeTarget && activeTarget.kind !== 'candidate' ? activeTarget.no : undefined);
  const rawTitle =
    currentDetail?.title ??
    entry?.title ??
    (activeTarget && activeTarget.kind !== 'candidate' ? activeTarget.title : undefined) ??
    '';
  const headingText = no !== undefined ? (rawTitle ? `第 ${no} 章 ${rawTitle}` : `第 ${no} 章`) : rawTitle || '候选稿';

  const title = el('span', 'cr-title', headingText);
  title.title = headingText;

  const pill = el('span', 'cr-pill');
  if (loading) {
    pill.textContent = '读取中';
    pill.classList.add('is-info');
  } else if (detailError) {
    pill.textContent = '读取失败';
    pill.classList.add('is-error');
  } else if (currentDetail) {
    const live = liveMeta(currentDetail, entry);
    if (live.removedFromOpen) {
      pill.textContent = '已移出待审';
      pill.classList.add('is-warn');
    } else if (!live.liveIsCurrent) {
      pill.textContent = '旧版';
      pill.classList.add('is-warn');
    } else if (!currentDetail.hasContent) {
      pill.textContent = '等待交稿';
      pill.classList.add('is-warn');
    } else {
      const st = originStatusText(live.liveOrigin, currentDetail.mode);
      pill.textContent = st.label;
      pill.classList.add(`is-${st.cls}`);
    }
  } else if (entry) {
    const st = originStatusText(entry.origin, entry.mode);
    pill.textContent = entry.hasContent ? st.label : '等待交稿';
    pill.classList.add(entry.hasContent ? `is-${st.cls}` : 'is-warn');
  } else {
    pill.textContent = '候选稿';
    pill.classList.add('is-info');
  }

  const wordsVal = currentDetail?.words ?? entry?.words;
  const words = el('span', 'cr-words', wordsVal !== undefined ? formatCount(wordsVal) : '');

  left.append(backBtn, title, pill);
  if (words.textContent) {
    left.appendChild(words);
  }

  const seg = el('span', 'ed-seg cr-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', '正文、细纲、草稿、候选稿');

  const btnChapter = el('button', 'ed-seg-btn', '正文');
  btnChapter.type = 'button';
  btnChapter.dataset.face = 'chapter';
  btnChapter.disabled = !chapter?.chapterPath;
  btnChapter.title = chapter?.chapterPath ? '切回正式正文（保留未保存修改）' : '这一章还没有正式正文';
  btnChapter.addEventListener('click', () => switchToFace('chapter', chapter));

  const btnPlot = el('button', 'ed-seg-btn', '细纲');
  btnPlot.type = 'button';
  btnPlot.dataset.face = 'plot';
  btnPlot.disabled = !(chapter?.plotExists && chapter?.plotPath);
  btnPlot.title = chapter?.plotExists ? '切回细纲（保留未保存修改）' : '这一章还没有细纲';
  btnPlot.addEventListener('click', () => switchToFace('plot', chapter));

  const btnDraft = el('button', 'ed-seg-btn', '草稿');
  btnDraft.type = 'button';
  btnDraft.dataset.face = 'draft';
  btnDraft.disabled = !chapter?.chapterPath;
  btnDraft.title = chapter?.chapterPath ? '切回草稿' : '有了正式正文才有草稿';
  btnDraft.addEventListener('click', () => switchToFace('draft', chapter));

  const btnCand = el('button', 'ed-seg-btn active', '候选稿');
  btnCand.type = 'button';
  btnCand.dataset.face = 'candidate';
  btnCand.setAttribute('aria-pressed', 'true');

  seg.append(btnChapter, btnPlot, btnDraft, btnCand);

  const right = el('div', 'cr-head-right');
  const moreBtn = el('button', 'icon-btn cr-more-btn', '⋯');
  moreBtn.type = 'button';
  moreBtn.title = '更多操作（含放弃这份稿）';
  moreBtn.setAttribute('aria-label', '更多操作');
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openMoreMenu(moreBtn);
  });
  right.append(seg, moreBtn);
  container.append(left, right);
}

function renderControls(container: HTMLElement): void {
  container.replaceChildren();
  const entries = currentList();
  if (entries.length === 0 && !currentDetail) {
    return;
  }

  const row = el('div', 'cr-controls-row');

  if (entries.length > 0) {
    const candLabel = el('label', 'cr-field');
    candLabel.appendChild(el('span', 'cr-field-label', '稿件'));
    const candSelect = el('select', 'cr-select cr-pick-candidate');
    candSelect.setAttribute('aria-label', '选择候选稿');
    for (const item of entries) {
      const opt = document.createElement('option');
      opt.value = item.id;
      const parts = [
        item.id,
        item.by ? item.by : '',
        `第 ${item.currentVersion} 版`,
        item.hasContent ? formatCount(item.words) : '空稿',
        formatTime(item.updatedAt),
        originStatusText(item.origin, item.mode).label !== '候选稿' ? originStatusText(item.origin, item.mode).label : '',
      ].filter(Boolean);
      opt.textContent = parts.join(' · ');
      opt.selected = item.id === selectedId;
      candSelect.appendChild(opt);
    }
    candSelect.addEventListener('change', () => {
      if (candSelect.value && candSelect.value !== selectedId) {
        selectCandidate(candSelect.value);
      }
    });
    candLabel.appendChild(candSelect);
    row.appendChild(candLabel);
  }

  const versions = currentDetail?.versions ?? [];
  if (versions.length > 0) {
    const verLabel = el('label', 'cr-field');
    verLabel.appendChild(el('span', 'cr-field-label', '版本'));
    const verSelect = el('select', 'cr-select cr-pick-version');
    verSelect.setAttribute('aria-label', '选择候选稿版本');
    for (const v of versions) {
      const opt = document.createElement('option');
      opt.value = String(v.n);
      const parts = [
        `第 ${v.n} 版`,
        OP_LABEL[v.op] ?? v.op,
        formatCount(v.words),
        v.by ?? '',
        formatTime(v.at),
      ].filter(Boolean);
      opt.textContent = parts.join(' · ');
      opt.selected = v.n === selectedVersion;
      verSelect.appendChild(opt);
    }
    verSelect.addEventListener('change', () => {
      const next = Number(verSelect.value);
      if (Number.isInteger(next) && next >= 1 && next !== selectedVersion) {
        selectVersion(next);
      }
    });
    verLabel.appendChild(verSelect);
    row.appendChild(verLabel);
  }

  const metaParts: string[] = [];
  if (currentDetail) {
    const live = liveMeta(currentDetail, currentEntry());
    metaParts.push(`第 ${currentDetail.version} / ${live.latestVersion} 版`);
    if (currentDetail.by) {
      metaParts.push(`交稿：${currentDetail.by}`);
    }
    if (currentDetail.at) {
      metaParts.push(formatTime(currentDetail.at));
    }
  }
  if (metaParts.length > 0) {
    row.appendChild(el('span', 'cr-meta', metaParts.join(' · ')));
  }

  if (currentDetail) {
    const canCompare = hasComparisonOption(currentDetail);
    const modeSeg = el('span', 'ed-seg cr-mode-seg');
    modeSeg.setAttribute('role', 'group');
    modeSeg.setAttribute('aria-label', '阅读或对比模式');

    const readBtn = el('button', `ed-seg-btn${viewMode === 'read' ? ' active' : ''}`, '阅读');
    readBtn.type = 'button';
    readBtn.dataset.mode = 'read';
    readBtn.setAttribute('aria-pressed', viewMode === 'read' ? 'true' : 'false');
    readBtn.addEventListener('click', exitCompareMode);

    const cmpBtn = el('button', `ed-seg-btn${viewMode === 'compare' ? ' active' : ''}`, '对比');
    cmpBtn.type = 'button';
    cmpBtn.dataset.mode = 'compare';
    cmpBtn.setAttribute('aria-pressed', viewMode === 'compare' ? 'true' : 'false');
    cmpBtn.disabled = !canCompare;
    cmpBtn.title = canCompare ? '只读版本对比（不修改或覆盖正文）' : '新章首版暂无可对比的版本';
    cmpBtn.addEventListener('click', enterCompareMode);

    modeSeg.append(readBtn, cmpBtn);
    row.appendChild(modeSeg);

    const applyGate = currentApplyGate();
    const applying = actionFlight?.action === 'apply';
    const applyBtn = el('button', 'primary cr-apply-btn', applying ? '正在采纳…' : '采纳为正文');
    applyBtn.type = 'button';
    applyBtn.disabled = !applyGate.ok;
    applyBtn.title = applyGate.ok
      ? currentDetail.mode === 'new' || currentDetail.baseHash === 'absent'
        ? '确认后将此版本创建为正式正文'
        : '确认后将此版本替换已保存正文（写入前会保存原稿）'
      : applyGate.reason;
    applyBtn.setAttribute('aria-label', applying ? '正在采纳为正文' : '采纳为正文');
    applyBtn.addEventListener('click', () => {
      void triggerAction('apply');
    });
    row.appendChild(applyBtn);
  }

  container.appendChild(row);

  if (viewMode === 'compare' && currentDetail) {
    const bar = el('div', 'cr-compare-bar');
    const baseDamaged = baseDamagedIds.has(currentDetail.id);
    if (currentDetail.baseAvailable) {
      const baseBtn = el(
        'button',
        `chip-btn cr-cmp-preset${compareSource?.kind === 'base' ? ' active' : ''}`,
        '对比原稿'
      );
      baseBtn.type = 'button';
      baseBtn.dataset.comparePreset = 'base';
      baseBtn.disabled = baseDamaged;
      baseBtn.title = baseDamaged
        ? '创建时原稿文件已损坏或指纹不匹配，已停用原稿对比'
        : currentDetail.mode === 'rewrite'
          ? '盲写稿：主动读取创建时原稿进行只读对比'
          : '与创建候选稿时保存的原稿对比';
      baseBtn.addEventListener('click', () => requestComparison({ kind: 'base' }));
      bar.appendChild(baseBtn);
    }

    const prevVer = previousVersionOf(currentDetail);
    if (prevVer !== undefined) {
      const prevActive = compareSource?.kind === 'version' && compareSource.version === prevVer;
      const prevBtn = el('button', `chip-btn cr-cmp-preset${prevActive ? ' active' : ''}`, '对比上一版');
      prevBtn.type = 'button';
      prevBtn.dataset.comparePreset = 'prev';
      prevBtn.title = `与同稿第 ${prevVer} 版对比`;
      prevBtn.addEventListener('click', () => requestComparison({ kind: 'version', version: prevVer }));
      bar.appendChild(prevBtn);
    }

    const others = otherVersionsOf(currentDetail);
    if (others.length > 0) {
      const verSelect = el('select', 'cr-select cr-compare-version');
      verSelect.setAttribute('aria-label', '选择版本对比');
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '选择版本对比…';
      placeholder.selected = compareSource?.kind !== 'version';
      verSelect.appendChild(placeholder);
      for (const v of others) {
        const opt = document.createElement('option');
        opt.value = String(v.n);
        opt.textContent = [`第 ${v.n} 版`, OP_LABEL[v.op] ?? v.op, formatCount(v.words)].join(' · ');
        opt.selected = compareSource?.kind === 'version' && compareSource.version === v.n;
        verSelect.appendChild(opt);
      }
      verSelect.addEventListener('change', () => {
        const next = Number(verSelect.value);
        if (Number.isInteger(next) && next >= 1) {
          requestComparison({ kind: 'version', version: next });
        }
      });
      bar.appendChild(verSelect);
    }

    const nav = el('div', 'cr-diff-nav');
    const summary = el('span', 'cr-diff-summary');
    const prevChangeBtn = el('button', 'chip-btn cr-diff-prev', '↑ 上一处');
    prevChangeBtn.type = 'button';
    prevChangeBtn.title = '滚到上一处改动';
    prevChangeBtn.addEventListener('click', () => stepDiff(-1));

    const nextChangeBtn = el('button', 'chip-btn cr-diff-next', '↓ 下一处');
    nextChangeBtn.type = 'button';
    nextChangeBtn.title = '滚到下一处改动';
    nextChangeBtn.addEventListener('click', () => stepDiff(1));

    const backReadBtn = el('button', 'chip-btn cr-back-read', '返回全文');
    backReadBtn.type = 'button';
    backReadBtn.title = '返回当前所读版本的全文视图';
    backReadBtn.addEventListener('click', exitCompareMode);

    nav.append(summary, prevChangeBtn, nextChangeBtn, backReadBtn);
    bar.appendChild(nav);
    container.appendChild(bar);
  }
}

function syncCompareNav(controls: HTMLElement): void {
  const summary = controls.querySelector<HTMLElement>('.cr-diff-summary');
  const prevBtn = controls.querySelector<HTMLButtonElement>('.cr-diff-prev');
  const nextBtn = controls.querySelector<HTMLButtonElement>('.cr-diff-next');
  if (!summary || !prevBtn || !nextBtn) {
    return;
  }
  const count = diffStats?.changes ?? 0;
  if (count > 0 && diffStats) {
    summary.textContent = `${count} 处改动 · 删 ${diffStats.removed} 字 · 加 ${diffStats.added} 字`;
  } else {
    summary.textContent = '';
  }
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
          `正在看第 ${currentDetail.version} 版，最新版为第 ${live.latestVersion} 版。`
        )
      );
      const latestBtn = el('button', 'chip-btn cr-latest-btn', '查看最新版');
      latestBtn.type = 'button';
      latestBtn.addEventListener('click', () => selectVersion(live.latestVersion));
      bar.appendChild(latestBtn);
      notices.push(bar);
    }
  }

  if (currentDetail && !currentDetail.hasContent) {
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
    const st = originStatusText(live.liveOrigin, currentDetail.mode);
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

function renderBody(container: HTMLElement): void {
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
      container.scrollTop = scrollPositions.get(scrollKey(selectedId, selectedVersion, 'compare')) ?? 0;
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
  body.textContent = currentDetail.text;
  container.appendChild(body);
  if (selectedId && selectedVersion) {
    container.scrollTop = scrollPositions.get(scrollKey(selectedId, selectedVersion, 'read')) ?? 0;
  }
}

function renderFooter(container: HTMLElement): void {
  container.replaceChildren();
  const stops = candidateReviewStops(chapterIndex(), candidateReviewIndex());
  if (stops.length === 0) {
    setHidden(container, true);
    return;
  }
  const currentKey = activeTarget ? stopKeyOfTarget(activeTarget) : undefined;
  let idx = currentKey ? stops.findIndex((s) => s.key === currentKey) : -1;
  if (idx < 0 && selectedId) {
    idx = stops.findIndex((s) => s.entries.some((e) => e.id === selectedId));
  }
  const prevStop = idx > 0 ? stops[idx - 1] : undefined;
  const nextStop = idx >= 0 && idx < stops.length - 1 ? stops[idx + 1] : undefined;

  const prevBtn = el(
    'button',
    'chip-btn cr-nav-btn cr-nav-prev',
    prevStop ? `‹ 上一章候选稿 · 第 ${prevStop.no} 章` : '‹ 上一章候选稿'
  );
  prevBtn.type = 'button';
  prevBtn.disabled = !prevStop;
  prevBtn.title = prevStop
    ? `跳到第 ${prevStop.no} 章${prevStop.title ? ` ${prevStop.title}` : ''} 的候选稿`
    : '已是第一章有待审候选稿的章节';
  prevBtn.setAttribute('aria-label', prevBtn.title);
  if (prevStop) {
    prevBtn.addEventListener('click', () => navigateToStop(prevStop));
  }

  const nextBtn = el(
    'button',
    'chip-btn cr-nav-btn cr-nav-next',
    nextStop ? `下一章候选稿 · 第 ${nextStop.no} 章 ›` : '下一章候选稿 ›'
  );
  nextBtn.type = 'button';
  nextBtn.disabled = !nextStop;
  nextBtn.title = nextStop
    ? `跳到第 ${nextStop.no} 章${nextStop.title ? ` ${nextStop.title}` : ''} 的候选稿`
    : '已是最后一章有待审候选稿的章节';
  nextBtn.setAttribute('aria-label', nextBtn.title);
  if (nextStop) {
    nextBtn.addEventListener('click', () => navigateToStop(nextStop));
  }

  setHidden(container, false);
  container.append(prevBtn, nextBtn);
}

function renderCompareBody(container: HTMLElement, detail: CandidateReviewDetail): void {
  if (compareLoading) {
    const box = el('div', 'cr-empty');
    box.appendChild(el('p', undefined, '正在读取对照文本…'));
    const back = el('button', 'chip-btn cr-back-read', '返回全文');
    back.type = 'button';
    back.addEventListener('click', exitCompareMode);
    box.appendChild(back);
    container.appendChild(box);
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
    const back = el('button', 'chip-btn cr-back-read', '返回全文');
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
      const back = el('button', 'chip-btn cr-back-read', '返回全文');
      back.type = 'button';
      back.addEventListener('click', exitCompareMode);
      actions.append(readBase, back);
      box.appendChild(actions);
    } else if (baseDamaged) {
      box.appendChild(el('p', 'cr-diff-note is-error', '创建时原稿已损坏且没有其他可对比版本。'));
      const back = el('button', 'chip-btn cr-back-read', '返回全文');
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
