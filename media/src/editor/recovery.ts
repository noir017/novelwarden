/**
 * 异常关闭 / 多窗口未保存备份的找回入口与本地备份写入失败告警。
 *
 * - 编辑区顶部条（`.ed-recovery-bar`）：有来自其他窗口、已关闭窗口或旧版备份的未保存稿时提示并提供「查看并恢复…」入口；
 *   本地备份写入失败（存储满、隐私模式）时常驻红/黄风险提示，直到下一次写入成功才收起。
 * - 恢复弹窗（`.ed-recovery-dialog`）：逐份列出所有待恢复副本（同一文件有两份未保存稿时并列展示各自的内容预览与基线），
 *   支持逐份恢复或确认后丢弃；恢复到已打开且有未保存修改的同一文件前，先把当前未保存稿另存为独立待恢复副本，两份都不丢。
 */
import { el } from '../dom';
import { toast } from '../globals';
import { askDialog } from './dialog';
import {
  isBackupWriteFailed,
  listRecoverableDrafts,
  onRecoveryChange,
  paneOwning,
  panes,
  pendingActive,
  pendingDrafts,
  postToHost,
  preserveDisplacedDraft,
  recordRecoverySource,
  removeDraftFromStorage,
} from './store';
import type { RecoveryEntry } from './store';

let bar: HTMLElement | null = null;
let warnRow: HTMLElement | null = null;
let recoveryRow: HTMLElement | null = null;
let recoveryText: HTMLElement | null = null;
let barDismissed = false;
let lastKnownCount = 0;

let activeDialog: { overlay: HTMLElement; refresh: () => void; close: () => void } | null = null;

/** 装上恢复提示条、事件监听与菜单协议。要在 `createPane('main')` 之后、`restore()` 之前调用。 */
export function installRecovery(): void {
  const main = panes.main;
  if (!main) {
    return;
  }

  bar = el('div', 'ed-recovery-bar hidden');

  warnRow = el('div', 'ed-backup-warn hidden');
  warnRow.appendChild(
    el('span', 'ed-backup-warn-text', '本地备份写入失败：存储空间可能已满或不可写，未保存的修改刷新后会丢失，请尽快保存。')
  );

  recoveryRow = el('div', 'ed-recovery-row hidden');
  recoveryText = el('span', 'ed-recovery-text');
  const openBtn = el('button', 'chip-btn ed-recovery-open-btn', '查看并恢复…');
  openBtn.type = 'button';
  openBtn.addEventListener('click', () => openRecoveryDialog());
  const hideBtn = el('button', 'chip-btn ed-recovery-hide-btn', '暂时隐藏');
  hideBtn.type = 'button';
  hideBtn.addEventListener('click', () => {
    barDismissed = true;
    renderBar();
  });
  recoveryRow.append(recoveryText, openBtn, hideBtn);

  bar.append(warnRow, recoveryRow);

  const stage = main.root.querySelector('.ed-stage');
  if (stage) {
    main.root.insertBefore(bar, stage);
  } else {
    main.root.appendChild(bar);
  }

  onRecoveryChange(() => {
    renderBar();
    activeDialog?.refresh();
  });

  window.addEventListener('nf-workspace-reset', () => {
    barDismissed = false;
    lastKnownCount = 0;
    activeDialog?.close();
    renderBar();
  });

  window.addEventListener('nf-recovery-query', (e) => {
    e.detail.available = true;
    e.detail.count = listRecoverableDrafts().length;
  });

  window.addEventListener('nf-recovery-command', (e) => {
    if (e.detail.name === 'open') {
      openRecoveryDialog();
    }
  });

  renderBar();
}

function renderBar(): void {
  if (!bar || !warnRow || !recoveryRow || !recoveryText) {
    return;
  }
  const entries = listRecoverableDrafts();
  const failed = isBackupWriteFailed();
  // 有新的待恢复备份进来时，重新露出提示条。
  if (entries.length > lastKnownCount) {
    barDismissed = false;
  }
  lastKnownCount = entries.length;

  const showWarn = failed;
  const showRecovery = entries.length > 0 && !barDismissed;

  warnRow.classList.toggle('hidden', !showWarn);
  recoveryRow.classList.toggle('hidden', !showRecovery);
  if (showRecovery) {
    recoveryText.textContent = `发现 ${entries.length} 份来自其他或已关闭窗口的未保存备份`;
  }
  bar.classList.toggle('hidden', !showWarn && !showRecovery);
}

/** 打开「恢复未保存草稿」列表弹窗。 */
export function openRecoveryDialog(): void {
  if (activeDialog) {
    activeDialog.refresh();
    return;
  }

  const overlay = el('div', 'modal-overlay ed-recovery-overlay');
  const box = el('div', 'modal ed-recovery-dialog');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');

  const head = el('div', 'modal-head');
  head.appendChild(el('span', 'modal-title', '恢复未保存草稿'));
  const closeX = el('button', 'icon-btn ed-recovery-close', '×');
  closeX.type = 'button';
  closeX.title = '关闭';
  closeX.addEventListener('click', () => close());
  head.appendChild(closeX);

  const body = el('div', 'modal-body');
  const list = el('div', 'ed-recovery-list');
  const foot = el('div', 'modal-foot');
  const closeBtn = el('button', 'secondary', '关闭');
  closeBtn.type = 'button';
  closeBtn.addEventListener('click', () => close());
  foot.appendChild(closeBtn);
  body.append(list, foot);
  box.append(head, body);
  overlay.appendChild(box);

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  function close(): void {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    activeDialog = null;
  }

  function refresh(): void {
    const entries = listRecoverableDrafts();
    list.replaceChildren();
    if (entries.length === 0) {
      list.appendChild(el('p', 'ed-recovery-empty hint', '当前工程没有其他窗口留下的未保存备份。'));
      return;
    }
    for (const entry of entries) {
      const row = el('div', 'ed-recovery-item');
      row.dataset.path = entry.path;
      row.dataset.windowId = entry.windowId;
      row.dataset.hash = entry.hash;

      const info = el('div', 'ed-recovery-info');
      const title = el('div', 'ed-recovery-path', entry.path);
      const sourceLabel =
        entry.windowId === 'legacy'
          ? '旧版备份'
          : `窗口 ${entry.windowId.slice(0, 6)}${entry.live ? '（可能仍打开）' : '（已关闭）'}`;
      const timeLabel = entry.updatedAt > 0 ? formatTime(entry.updatedAt) : '';
      const metaParts = [sourceLabel, `${entry.draft.length} 字`];
      if (entry.hash) {
        metaParts.push(`基线 ${entry.hash.slice(0, 8)}`);
      }
      if (timeLabel) {
        metaParts.push(timeLabel);
      }
      const meta = el('div', 'ed-recovery-meta hint', metaParts.join(' · '));
      const preview = el('div', 'ed-recovery-preview', snippet(entry.draft));
      info.append(title, meta, preview);

      const actions = el('div', 'ed-recovery-actions');
      const restoreBtn = el('button', 'primary chip-btn', '恢复');
      restoreBtn.type = 'button';
      restoreBtn.dataset.action = 'restore';
      restoreBtn.addEventListener('click', () => {
        if (restoreEntry(entry)) {
          refresh();
          if (listRecoverableDrafts().length === 0) {
            close();
          }
        }
      });

      const discardBtn = el('button', 'danger chip-btn', '丢弃');
      discardBtn.type = 'button';
      discardBtn.dataset.action = 'discard';
      discardBtn.addEventListener('click', () => {
        void askDialog({
          title: '丢弃这份未保存草稿？',
          message: `确定丢弃「${entry.path}」的这份未保存备份吗？其他窗口的备份不受影响。`,
          detail: snippet(entry.draft),
          buttons: [
            { value: 'cancel', label: '取消' },
            { value: 'discard', label: '丢弃', primary: true, danger: true },
          ],
          cancel: 'cancel',
        }).then((ans) => {
          if (ans === 'discard') {
            removeDraftFromStorage({
              storageKey: entry.storageKey,
              path: entry.path,
              hash: entry.hash,
              draft: entry.draft,
            });
            refresh();
          }
        });
      });

      actions.append(restoreBtn, discardBtn);
      row.append(info, actions);
      list.appendChild(row);
    }
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) {
      close();
    }
  });

  activeDialog = { overlay, refresh, close };
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  refresh();
}

/** 恢复选中的那一份副本；若当前窗口同一文件也有未保存稿，先另存为独立待恢复副本再切换，两份都不丢。 */
function restoreEntry(entry: RecoveryEntry): boolean {
  const source = {
    storageKey: entry.storageKey,
    path: entry.path,
    hash: entry.hash,
    draft: entry.draft,
  };
  const owning = paneOwning(entry.path);
  const existing = owning?.files.get(entry.path);
  if (owning && existing) {
    const dirty = existing.draft !== existing.text;
    if (dirty && (existing.draft !== entry.draft || existing.hash !== (entry.hash || existing.hash))) {
      if (!preserveDisplacedDraft(owning.id, existing.path, existing.hash, existing.draft)) {
        toast('无法另存当前未保存稿，已取消切换，两份内容均未覆盖。', true);
        return false;
      }
    }
    recordRecoverySource(entry.path, source);
    owning.restoreDraft(entry.path, entry.draft, entry.hash || undefined);
    return true;
  }

  pendingDrafts.set(entry.path, {
    hash: entry.hash || undefined,
    draft: entry.draft,
    pane: entry.pane,
    recoverySource: source,
  });
  pendingActive.set(entry.pane, entry.path);
  postToHost({ type: 'openEditor', path: entry.path, pane: entry.pane });
  return true;
}

function snippet(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > 80 ? `${clean.slice(0, 80)}…` : clean || '（空）';
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
