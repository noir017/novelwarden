/**
 * 工作台「工程与连接状态」入口与详情弹窗（C2）：
 * - 桌面/平板状态栏：紧邻书名放置 `#wbEnvStatus` 胶囊，一眼区分本机/远程与连接/未保存状态；
 * - 手机：「更多」页增加「工程与连接」一行，点开同一个响应式的详情弹窗；
 * - 弹窗集中展示：本机/远程与脱敏地址、工程名与完整根路径、实时连接状态、保存/回执状态、
 *   章节同步、Git 同步、候选稿状态与明确可见范围说明。
 *
 * 只读展示，不自动切换服务、不自动复制稿件、不暴露任何 token。
 */
import { el } from '../dom';
import { bookName, querySaveOverview, windowProject } from '../globals';
import type { ConnectionPhase } from '../globals';
import type { CandidateReviewIndex, ChapterIndexEntry, GitSyncStatus, OutMessage, ProjectTree, ViewState } from '../protocol';
import { onMessage } from '../vscodeApi';
import {
  buildWorkspaceStatus,
  chapterSyncFromIndex,
  chapterSyncFromTree,
  type ChapterSyncInput,
  type WorkspaceStatusView,
} from './workspaceStatusCore';

type WorkspacesMsg = Extract<OutMessage, { type: 'workspaces' }>;

let workspacesReceived = false;
let hasWorkspace = false;
let projectName: string | null = null;
let projectRoot: string | null = null;
let initialized: boolean | null = null;
let chapterSync: ChapterSyncInput | null = null;
let gitSyncReceived = false;
let gitSync: GitSyncStatus | null = null;
let candidateReceived = false;
let candidateLastSeq = 0;
let candidateIndex: CandidateReviewIndex | null = null;
let candidateError: string | null = null;

let modalOverlay: HTMLElement | null = null;
let modalBody: HTMLElement | null = null;
let installed = false;

function currentShellMode(): string | null {
  try {
    const mode = window.NovelForgeShell?.serverMode?.();
    return typeof mode === 'string' ? mode : null;
  } catch {
    return null;
  }
}

function currentConnectionPhase(): ConnectionPhase | 'unknown' {
  return window.__nfConnection?.phase ?? 'unknown';
}

function computeView(): WorkspaceStatusView {
  const fallbackRoot = projectRoot || windowProject();
  const fallbackName = projectName || bookName() || null;
  const open = workspacesReceived ? hasWorkspace : !document.body.classList.contains('no-workspace') && !!(fallbackRoot || fallbackName);
  return buildWorkspaceStatus({
    location: {
      protocol: location.protocol,
      host: location.host,
      hostname: location.hostname,
    },
    shellMode: currentShellMode(),
    workspacesReceived,
    hasWorkspace: open,
    projectName: fallbackName,
    projectRoot: fallbackRoot,
    connectionPhase: currentConnectionPhase(),
    save: querySaveOverview(),
    chapterSync,
    gitSyncReceived,
    gitSync,
    candidateReceived,
    candidateIndex,
    candidateError,
  });
}

/** 供手机「更多」页读取状态摘要。 */
export function workspaceStatusSummary(): { text: string; alert: boolean } {
  const view = computeView();
  return { text: view.pill.text, alert: view.pill.alert };
}

function renderPill(view: WorkspaceStatusView): void {
  const btn = document.getElementById('wbEnvStatus');
  if (!btn) {
    return;
  }
  const textNode = document.getElementById('wbEnvStatusText');
  if (textNode) {
    textNode.textContent = view.pill.text;
  } else {
    btn.textContent = view.pill.text;
  }
  btn.title = view.pill.tooltip;
  btn.dataset.tone = view.pill.tone;
  btn.dataset.endpoint = view.endpoint.kind;
}

function renderModalBody(view: WorkspaceStatusView): void {
  if (!modalBody) {
    return;
  }
  const list = el('div', 'ws-status-list');
  for (const row of view.rows) {
    const item = el('div', 'ws-status-row');
    item.dataset.key = row.key;
    item.dataset.tone = row.tone;

    const head = el('div', 'ws-status-row-head');
    head.append(el('span', 'ws-status-label', row.label), el('span', `ws-status-val tone-${row.tone}`, row.value));
    item.appendChild(head);

    if (row.secondary) {
      item.appendChild(el('div', `ws-status-sub${row.mono ? ' mono' : ''}`, row.secondary));
    }
    if (row.note) {
      item.appendChild(el('div', 'ws-status-note', row.note));
    }
    list.appendChild(item);
  }
  modalBody.replaceChildren(list);
}

function refresh(): void {
  const view = computeView();
  renderPill(view);
  if (modalOverlay && !modalOverlay.classList.contains('hidden')) {
    renderModalBody(view);
  }
}

function closeModal(): void {
  if (!modalOverlay) {
    return;
  }
  modalOverlay.classList.add('hidden');
}

function ensureModal(): HTMLElement {
  if (modalOverlay) {
    return modalOverlay;
  }
  const overlay = el('div', 'modal-overlay ws-status-overlay hidden');
  overlay.id = 'wsStatusModal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '工程与连接状态');

  const modal = el('div', 'modal ws-status-modal');
  const head = el('div', 'modal-head');
  const title = el('span', 'modal-title', '工程与连接状态');
  const closeBtn = el('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭';
  closeBtn.setAttribute('aria-label', '关闭');
  closeBtn.addEventListener('click', closeModal);
  head.append(title, closeBtn);

  const body = el('div', 'modal-body ws-status-body');
  const foot = el('div', 'modal-foot');
  const okBtn = el('button', 'chip-btn', '关闭');
  okBtn.type = 'button';
  okBtn.addEventListener('click', closeModal);
  foot.appendChild(okBtn);

  modal.append(head, body, foot);
  overlay.appendChild(modal);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      closeModal();
    }
  });

  document.body.appendChild(overlay);
  modalOverlay = overlay;
  modalBody = body;
  return overlay;
}

/** 打开「工程与连接状态」详情弹窗（状态栏胶囊、帮助菜单、命令面板、手机「更多」页共用）。 */
export function openWorkspaceStatus(): void {
  const overlay = ensureModal();
  renderModalBody(computeView());
  overlay.classList.remove('hidden');
}

export function applyWorkspaceStatusWorkspaces(msg: WorkspacesMsg): void {
  const current = msg.currentId
    ? msg.items.find((item) => item.id === msg.currentId) ?? msg.recents.find((r) => r.root === msg.currentId)
    : undefined;
  workspacesReceived = true;
  hasWorkspace = !!msg.currentId;
  projectName = current?.name ?? null;
  projectRoot = current?.root ?? msg.currentId ?? null;
  if (!msg.currentId) {
    chapterSync = null;
    gitSyncReceived = false;
    gitSync = null;
    candidateReceived = false;
    candidateLastSeq = 0;
    candidateIndex = null;
    candidateError = null;
  }
  refresh();
}

export function applyWorkspaceStatusState(state: ViewState): void {
  initialized = state.initialized;
  if (chapterSync && chapterSync.initialized !== state.initialized) {
    chapterSync = { ...chapterSync, initialized: state.initialized };
  }
  refresh();
}

export function applyWorkspaceStatusProject(tree: ProjectTree): void {
  initialized = tree.initialized;
  chapterSync = chapterSyncFromTree(tree);
  refresh();
}

export function applyWorkspaceStatusChapterIndex(chapters: ChapterIndexEntry[]): void {
  if (!chapterSync) {
    chapterSync = chapterSyncFromIndex(chapters, initialized ?? true);
    refresh();
  }
}

export function applyWorkspaceStatusGitSync(status: GitSyncStatus): void {
  gitSyncReceived = true;
  gitSync = status;
  refresh();
}

export function installWorkspaceStatus(): void {
  if (installed) {
    return;
  }
  installed = true;

  document.getElementById('wbEnvStatus')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openWorkspaceStatus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalOverlay && !modalOverlay.classList.contains('hidden')) {
      e.preventDefault();
      closeModal();
    }
  });

  onMessage((msg) => {
    if (msg.type === 'chapterIndex') {
      applyWorkspaceStatusChapterIndex(msg.chapters);
      return;
    }
    if (msg.type !== 'candidateIndex') {
      return;
    }
    if (typeof msg.seq === 'number' && msg.seq <= candidateLastSeq) {
      return;
    }
    if (typeof msg.seq === 'number') {
      candidateLastSeq = msg.seq;
    }
    candidateReceived = true;
    if (msg.index) {
      candidateIndex = msg.index;
      candidateError = null;
    } else if (msg.error) {
      candidateError = msg.error;
    }
    refresh();
  });

  window.addEventListener('nf-workspace-reset', () => {
    chapterSync = null;
    gitSyncReceived = false;
    gitSync = null;
    candidateReceived = false;
    candidateLastSeq = 0;
    candidateIndex = null;
    candidateError = null;
    refresh();
  });

  window.addEventListener('nf-connection', (e) => {
    if (e.detail.state === 'restored') {
      candidateLastSeq = 0;
    }
    refresh();
  });

  window.addEventListener('nf-connection-status', refresh);
  window.addEventListener('nf-save-state-change', refresh);
  window.addEventListener('nf-editor-active', refresh);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refresh();
    }
  });

  refresh();
}
