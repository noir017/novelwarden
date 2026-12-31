/**
 * 回收站弹窗（工程页工具栏 ♻、独立版「文件 → 回收站…」、手机「更多 → 工程 → 回收站」）：
 * 按原路径与删除时间查找、预览可读文本、确认可恢复/无法恢复范围后经写盘网关恢复到原路径。
 *
 * - 复用 `providerModal` 遮罩（与存档点、改动影响预览同一套占用判断）。
 * - 严格遵守第 3 条（目标已存在或编辑器有未保存修改时停止并提示，绝不覆盖）与第 6 条（不提供永久删除或清空回收站入口）。
 * - 前端只发消息、不写盘；关掉（× / Esc）丢弃面板状态，下次打开重新拉取。
 */
import { clear, el as mk, maybeById, setHidden } from '../dom';
import { queryDirtyPaths } from '../globals';
import { KIND_LABEL } from '../editor/artifactKinds';
import type { OutMessage, TrashEntryView, TrashPreviewView } from '../protocol';
import { primaryBtn, secondaryBtn } from './buttons';
import { closeBriefPreview } from './briefPreview';
import { closeCheckpoints } from './checkpoints';
import { closeForm } from './form';
import { closeImpactPreview } from './impactPreview';
import { el } from './refs';
import { closeSlicePreview } from './slicePreview';
import { vscode } from './store';

type TrashListMessage = Extract<OutMessage, { type: 'trashList' }>;
type TrashPreviewMessage = Extract<OutMessage, { type: 'trashPreview' }>;
type TrashRestoredMessage = Extract<OutMessage, { type: 'trashRestored' }>;

type TimeWindow = 'all' | '24h' | '7d' | '30d';
type SortOrder = 'newest' | 'oldest' | 'path';

const DAY_MS = 24 * 60 * 60 * 1000;
const EMPTY_TEXT = '回收站目前是空的。删除章节、细纲、角色卡或设定时会先移入 .novelwarden/.trash/，可在这里查找、预览并恢复。';

const CANDIDATE_MODE_LABEL: Record<string, string> = {
  copy: '从原稿改',
  rewrite: '盲写',
  new: '新章',
};

const CANDIDATE_ORIGIN_LABEL: Record<string, string> = {
  same: '原稿未变',
  applied: '已写回',
  earlier: '曾写回旧版',
  changed: '原稿已变',
  missing: '原稿缺失',
  created: '已被创建',
};

const CANDIDATE_OP_LABEL: Record<string, string> = {
  create: '新建',
  write: '重写',
  edit: '修订',
};

interface Panel {
  root: HTMLElement;
  searchInput: HTMLInputElement;
  timeSelect: HTMLSelectElement;
  sortSelect: HTMLSelectElement;
  clearBtn: HTMLButtonElement;
  refreshBtn: HTMLButtonElement;
  summary: HTMLElement;
  listPane: HTMLElement;
  listBody: HTMLElement;
  detailPane: HTMLElement;
  detailBody: HTMLElement;
  /** null 表示仍在加载。 */
  entries: TrashEntryView[] | null;
  unavailable?: string;
  query: string;
  timeWindow: TimeWindow;
  sortOrder: SortOrder;
  composing: boolean;
  /** 当前选中的回收站条目路径。 */
  selectedRel: string | null;
  /** 窄屏下是否处于详情视图。 */
  mobileDetail: boolean;
  previewReqId: string | null;
  preview: TrashPreviewView | null;
  previewError?: string;
  /** 确认态（点第一下「恢复到原路径」后进入两段式确认）。 */
  armed: boolean;
  restoreReqId: string | null;
  restoring: boolean;
  restoreMessage?: { ok: boolean; text: string };
}

let panel: Panel | null = null;
let reqSeq = 0;

function nextReqId(prefix: string): string {
  reqSeq += 1;
  return `${prefix}-${reqSeq}`;
}

function owns(): boolean {
  return !!panel && panel.root.parentElement === el.providerModalBody && !el.providerModal.classList.contains('hidden');
}

/** 打开回收站弹窗。 */
export function openTrash(): void {
  if (owns()) {
    panel!.searchInput.focus();
    return;
  }
  closeForm();
  closeCheckpoints();
  closeBriefPreview();
  closeSlicePreview();
  closeImpactPreview();
  panel = null;

  const p = buildPanel();
  el.providerModalTitle.textContent = '回收站';
  clear(el.providerModalBody);
  el.providerModalBody.appendChild(p.root);
  panel = p;
  renderAll();
  setHidden(el.providerModal, false);
  p.searchInput.focus();
  vscode.postMessage({ type: 'listTrash' });
}

/** 关闭回收站弹窗；遮罩已被其他弹窗占用时只清状态。 */
export function closeTrash(): void {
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

/** 装弹窗的 × 与 Esc 事件监听（由 view/index.ts 启动时调一次）。 */
export function installTrash(): void {
  el.providerModalClose.addEventListener('click', () => closeTrash());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !owns()) {
      return;
    }
    const merge = maybeById('edConflictMerge');
    if (merge && !merge.classList.contains('hidden')) {
      return;
    }
    e.preventDefault();
    closeTrash();
  });
}

/** 处理后端推送的 `trashList`。 */
export function renderTrashList(msg: TrashListMessage): void {
  if (!panel || !owns()) {
    return;
  }
  panel.entries = msg.entries;
  panel.unavailable = msg.unavailable;
  if (panel.selectedRel && !msg.entries.some((e) => e.trashRel === panel!.selectedRel)) {
    panel.selectedRel = null;
    panel.preview = null;
    panel.previewError = undefined;
    panel.armed = false;
    panel.mobileDetail = false;
  }
  renderAll();
}

/** 处理后端推送的 `trashPreview`。 */
export function renderTrashPreview(msg: TrashPreviewMessage): void {
  if (!panel || !owns()) {
    return;
  }
  if (!panel.previewReqId || msg.requestId !== panel.previewReqId || msg.trashRel !== panel.selectedRel) {
    return;
  }
  panel.previewReqId = null;
  panel.preview = msg.preview ?? null;
  panel.previewError = msg.error;
  panel.armed = false;
  renderDetail();
}

/** 处理后端推送的 `trashRestored`。 */
export function renderTrashRestored(msg: TrashRestoredMessage): void {
  if (!panel || !owns()) {
    return;
  }
  if (panel.restoreReqId && msg.requestId !== panel.restoreReqId) {
    return;
  }
  panel.restoring = false;
  panel.restoreReqId = null;
  panel.armed = false;
  if (msg.result.ok) {
    const text =
      msg.result.entryType === 'candidate' && msg.result.candidateId
        ? `已整份恢复候选稿 candidate:${msg.result.candidateId}（${msg.result.targetPath}）`
        : `已恢复到 ${msg.result.targetPath}`;
    panel.restoreMessage = { ok: true, text };
    panel.selectedRel = null;
    panel.preview = null;
    panel.previewError = undefined;
    panel.mobileDetail = false;
  } else {
    panel.restoreMessage = { ok: false, text: msg.result.error || '恢复失败，原件仍保留在回收站可重试。' };
  }
  renderAll();
}

function buildPanel(): Panel {
  const root = mk('div', 'trash-panel');
  root.appendChild(
    mk(
      'p',
      'hint trash-lead',
      '按原路径与删除时间查找、预览并恢复误删文件。恢复经工程写盘网关执行，目标已存在或有未保存修改时自动停止、不覆盖；不提供永久删除入口。'
    )
  );

  const toolbar = mk('div', 'trash-toolbar');
  const searchInput = mk('input', 'trash-search') as HTMLInputElement;
  searchInput.type = 'search';
  searchInput.placeholder = '按原路径查找（如 chapters/、summaries/ 或文件名）';
  searchInput.setAttribute('aria-label', '按原路径查找回收站文件');

  const timeSelect = mk('select', 'trash-select') as HTMLSelectElement;
  timeSelect.setAttribute('aria-label', '按删除时间筛选');
  for (const [value, label] of [
    ['all', '全部删除时间'],
    ['24h', '24 小时内'],
    ['7d', '最近 7 天'],
    ['30d', '最近 30 天'],
  ] as const) {
    const opt = mk('option', undefined, label) as HTMLOptionElement;
    opt.value = value;
    timeSelect.appendChild(opt);
  }

  const sortSelect = mk('select', 'trash-select') as HTMLSelectElement;
  sortSelect.setAttribute('aria-label', '排序方式');
  for (const [value, label] of [
    ['newest', '最新删除优先'],
    ['oldest', '最早删除优先'],
    ['path', '按原路径排序'],
  ] as const) {
    const opt = mk('option', undefined, label) as HTMLOptionElement;
    opt.value = value;
    sortSelect.appendChild(opt);
  }

  const clearBtn = secondaryBtn('清空筛选', () => {
    if (!panel) {
      return;
    }
    panel.query = '';
    panel.timeWindow = 'all';
    panel.sortOrder = 'newest';
    panel.searchInput.value = '';
    panel.timeSelect.value = 'all';
    panel.sortSelect.value = 'newest';
    renderAll();
    panel.searchInput.focus();
  });
  clearBtn.classList.add('small', 'trash-clear');

  const refreshBtn = secondaryBtn('刷新', () => {
    if (!panel || panel.restoring) {
      return;
    }
    panel.entries = null;
    panel.unavailable = undefined;
    panel.restoreMessage = undefined;
    renderAll();
    vscode.postMessage({ type: 'listTrash' });
  });
  refreshBtn.classList.add('small');

  toolbar.append(searchInput, timeSelect, sortSelect, clearBtn, refreshBtn);

  const summary = mk('div', 'trash-summary hint');

  const split = mk('div', 'trash-split');
  const listPane = mk('div', 'trash-list-pane');
  const listBody = mk('div', 'trash-list');
  listPane.appendChild(listBody);

  const detailPane = mk('div', 'trash-detail-pane');
  const detailBody = mk('div', 'trash-detail');
  detailPane.appendChild(detailBody);

  split.append(listPane, detailPane);
  root.append(toolbar, summary, split);

  const p: Panel = {
    root,
    searchInput,
    timeSelect,
    sortSelect,
    clearBtn,
    refreshBtn,
    summary,
    listPane,
    listBody,
    detailPane,
    detailBody,
    entries: null,
    query: '',
    timeWindow: 'all',
    sortOrder: 'newest',
    composing: false,
    selectedRel: null,
    mobileDetail: false,
    previewReqId: null,
    preview: null,
    armed: false,
    restoreReqId: null,
    restoring: false,
  };

  searchInput.addEventListener('compositionstart', () => {
    p.composing = true;
  });
  searchInput.addEventListener('compositionend', () => {
    p.composing = false;
    p.query = searchInput.value;
    renderListAndSummary();
  });
  searchInput.addEventListener('input', () => {
    if (p.composing) {
      return;
    }
    p.query = searchInput.value;
    renderListAndSummary();
  });
  timeSelect.addEventListener('change', () => {
    p.timeWindow = timeSelect.value as TimeWindow;
    renderListAndSummary();
  });
  sortSelect.addEventListener('change', () => {
    p.sortOrder = sortSelect.value as SortOrder;
    renderListAndSummary();
  });

  return p;
}

function filterEntries(entries: TrashEntryView[], query: string, timeWindow: TimeWindow, sortOrder: SortOrder): TrashEntryView[] {
  const q = query.trim().toLowerCase();
  const now = Date.now();
  const cutoff =
    timeWindow === '24h'
      ? now - DAY_MS
      : timeWindow === '7d'
        ? now - 7 * DAY_MS
        : timeWindow === '30d'
          ? now - 30 * DAY_MS
          : 0;

  const filtered = entries.filter((entry) => {
    if (cutoff > 0 && entry.deletedAt < cutoff) {
      return false;
    }
    if (!q) {
      return true;
    }
    if (entry.entryType === 'candidate' && entry.candidate) {
      const c = entry.candidate;
      const hay = [
        '候选稿',
        c.id,
        `candidate:${c.id}`,
        c.no !== undefined ? `第${c.no}章 第 ${c.no} 章` : '',
        c.title ?? '',
        c.targetPath ?? '',
        c.damagedReason ?? '',
        entry.originalPath,
        entry.trashRel,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    }
    const kindText = (KIND_LABEL[entry.kind] ?? entry.kind).toLowerCase();
    return (
      entry.originalPath.toLowerCase().includes(q) ||
      entry.trashRel.toLowerCase().includes(q) ||
      kindText.includes(q)
    );
  });

  filtered.sort((a, b) => {
    if (sortOrder === 'oldest') {
      return a.deletedAt - b.deletedAt || a.originalPath.localeCompare(b.originalPath, 'zh-CN');
    }
    if (sortOrder === 'path') {
      return a.originalPath.localeCompare(b.originalPath, 'zh-CN') || b.deletedAt - a.deletedAt;
    }
    return b.deletedAt - a.deletedAt || a.originalPath.localeCompare(b.originalPath, 'zh-CN');
  });
  return filtered;
}

function requestPreview(trashRel: string, targetPath?: string): void {
  if (!panel) {
    return;
  }
  panel.preview = null;
  panel.previewError = undefined;
  panel.armed = false;
  const reqId = nextReqId('trash-preview');
  panel.previewReqId = reqId;
  renderDetail();
  vscode.postMessage({
    type: 'previewTrash',
    trashRel,
    requestId: reqId,
    dirty: queryDirtyPaths(),
    ...(targetPath ? { targetPath } : {}),
  });
}

function selectEntry(entry: TrashEntryView): void {
  if (!panel) {
    return;
  }
  panel.selectedRel = entry.trashRel;
  panel.mobileDetail = true;
  panel.preview = null;
  panel.previewError = undefined;
  panel.armed = false;
  panel.restoreMessage = undefined;
  const reqId = nextReqId('trash-preview');
  panel.previewReqId = reqId;
  renderAll();
  vscode.postMessage({
    type: 'previewTrash',
    trashRel: entry.trashRel,
    requestId: reqId,
    dirty: queryDirtyPaths(),
  });
}

function renderAll(): void {
  if (!panel) {
    return;
  }
  panel.root.classList.toggle('is-detail', panel.mobileDetail);
  renderListAndSummary();
  renderDetail();
}

function renderListAndSummary(): void {
  const p = panel;
  if (!p) {
    return;
  }
  const hasFilter = p.query.trim().length > 0 || p.timeWindow !== 'all' || p.sortOrder !== 'newest';
  setHidden(p.clearBtn, !hasFilter);
  p.refreshBtn.disabled = p.restoring;

  clear(p.listBody);

  if (p.unavailable) {
    p.summary.textContent = p.unavailable;
    p.listBody.appendChild(mk('p', 'hint trash-empty', p.unavailable));
    return;
  }
  if (p.entries === null) {
    p.summary.textContent = '正在扫描回收站…';
    p.listBody.appendChild(mk('p', 'hint trash-empty', '正在读取回收站文件…'));
    return;
  }
  if (p.entries.length === 0) {
    p.summary.textContent = '回收站共 0 份文件';
    p.listBody.appendChild(mk('p', 'hint trash-empty', EMPTY_TEXT));
    return;
  }

  const matched = filterEntries(p.entries, p.query, p.timeWindow, p.sortOrder);
  const candidateCount = p.entries.filter((e) => e.entryType === 'candidate').length;
  const totalLabel =
    candidateCount > 0
      ? `回收站共 ${p.entries.length} 项（含 ${candidateCount} 份候选稿）`
      : `回收站共 ${p.entries.length} 份文件`;
  p.summary.textContent =
    matched.length === p.entries.length
      ? totalLabel
      : candidateCount > 0
        ? `匹配 ${matched.length} / ${p.entries.length} 项`
        : `匹配 ${matched.length} / ${p.entries.length} 份文件`;

  if (matched.length === 0) {
    p.listBody.appendChild(mk('p', 'hint trash-empty', '没有符合当前路径或删除时间条件的文件。'));
    return;
  }

  for (const entry of matched) {
    const row = mk('button', 'trash-row') as HTMLButtonElement;
    row.type = 'button';
    row.dataset.trashRel = entry.trashRel;
    row.classList.toggle('is-selected', entry.trashRel === p.selectedRel);
    row.addEventListener('click', () => selectEntry(entry));

    const head = mk('div', 'trash-row-head');
    if (entry.entryType === 'candidate' && entry.candidate) {
      const c = entry.candidate;
      row.dataset.entryType = 'candidate';
      row.dataset.candidateId = c.id;
      const titleText =
        c.no !== undefined
          ? `第 ${c.no} 章${c.title ? ` · ${c.title}` : ''}（candidate:${c.id}）`
          : `候选稿 candidate:${c.id}`;
      head.appendChild(mk('span', 'trash-path', titleText));
      if (entry.duplicateIndex !== undefined) {
        head.appendChild(mk('span', 'trash-badge trash-badge-dup', `重名 #${entry.duplicateIndex}`));
      }
      if (!c.valid) {
        head.appendChild(mk('span', 'trash-badge trash-badge-conflict', '缺件/损坏'));
      } else if (c.status === 'discarded') {
        head.appendChild(mk('span', 'trash-badge trash-badge-dup', '已放弃'));
      } else if (c.status === 'applied') {
        head.appendChild(mk('span', 'trash-badge trash-badge-candidate', '已写回'));
      } else if (c.origin === 'changed' || c.origin === 'missing' || c.origin === 'created') {
        head.appendChild(mk('span', 'trash-badge trash-badge-conflict', CANDIDATE_ORIGIN_LABEL[c.origin] ?? c.origin));
      }
      const meta = mk('div', 'trash-row-meta');
      meta.append(
        mk('span', 'trash-kind', '候选稿'),
        ...(c.versionCount > 0 ? [mk('span', 'trash-kind', `共 ${c.versionCount} 版`)] : []),
        mk('span', 'trash-time', formatDeletedAt(entry.deletedAt)),
        mk('span', 'trash-size', formatBytes(entry.size))
      );
      if (entry.targetExists) {
        meta.appendChild(mk('span', 'trash-badge trash-badge-conflict', '稿号已占用'));
      }
      row.append(head, meta);
      p.listBody.appendChild(row);
      continue;
    }

    head.appendChild(mk('span', 'trash-path', entry.originalPath));
    if (entry.duplicateIndex !== undefined) {
      head.appendChild(mk('span', 'trash-badge trash-badge-dup', `重名 #${entry.duplicateIndex}`));
    }
    if (entry.ambiguous) {
      head.appendChild(mk('span', 'trash-badge trash-badge-conflict', '去向待核对'));
    }

    const meta = mk('div', 'trash-row-meta');
    meta.append(
      mk('span', 'trash-kind', KIND_LABEL[entry.kind] ?? entry.kind),
      mk('span', 'trash-time', formatDeletedAt(entry.deletedAt)),
      mk('span', 'trash-size', formatBytes(entry.size))
    );
    if (entry.targetExists) {
      meta.appendChild(mk('span', 'trash-badge trash-badge-conflict', '目标已存在'));
    }

    row.append(head, meta);
    p.listBody.appendChild(row);
  }
}

function renderDetail(): void {
  const p = panel;
  if (!p) {
    return;
  }
  clear(p.detailBody);

  const mobileBack = secondaryBtn('← 返回列表', () => {
    if (!panel) {
      return;
    }
    panel.mobileDetail = false;
    renderAll();
  });
  mobileBack.classList.add('small', 'trash-mobile-back');
  p.detailBody.appendChild(mobileBack);

  if (p.restoreMessage) {
    const banner = mk('div', p.restoreMessage.ok ? 'trash-banner is-ok' : 'trash-banner is-error', p.restoreMessage.text);
    p.detailBody.appendChild(banner);
  }

  if (!p.selectedRel) {
    p.detailBody.appendChild(mk('p', 'hint trash-placeholder', '在左侧选择一份回收站文件，即可预览可读文本并查看恢复范围。'));
    return;
  }

  if (p.previewReqId) {
    p.detailBody.appendChild(mk('p', 'hint trash-placeholder', '正在读取文件内容与恢复范围…'));
    return;
  }

  if (p.previewError || !p.preview) {
    p.detailBody.appendChild(mk('div', 'trash-banner is-error', p.previewError || '无法预览该文件。'));
    return;
  }

  const pv = p.preview;
  const cand = pv.entryType === 'candidate' ? pv.candidate : undefined;

  const metaBox = mk('div', 'trash-meta-box');
  if (cand) {
    const chapterText =
      cand.no !== undefined
        ? `第 ${cand.no} 章${cand.title ? ` · ${cand.title}` : ''}${cand.targetPath ? `（${cand.targetPath}）` : ''}`
        : '未知';
    const stateText =
      cand.state === 'discarded'
        ? '已放弃'
        : cand.state === 'open'
          ? '进行中'
          : '未知';
    const appliedText = cand.applied ? `（曾写回 v${cand.applied.version} → ${cand.applied.relPath}）` : '';
    const versionText =
      cand.currentVersion !== undefined ? `共 ${cand.versionCount} 版（当前 v${cand.currentVersion}）` : `共 ${cand.versionCount} 版`;
    metaBox.append(
      metaRow('候选稿编号', `candidate:${cand.id}`),
      metaRow('恢复目标', pv.originalPath),
      metaRow('绑定章节', chapterText),
      metaRow('创建方式', cand.mode ? (CANDIDATE_MODE_LABEL[cand.mode] ?? cand.mode) : '未知'),
      metaRow('版本数', versionText),
      metaRow('保留状态', `${stateText}${appliedText}`),
      metaRow('按现稿重算', cand.originDetail ?? (cand.origin ? (CANDIDATE_ORIGIN_LABEL[cand.origin] ?? cand.origin) : '校验未通过')),
      metaRow('删除时间', formatDeletedAt(pv.deletedAt, true)),
      metaRow('总大小', formatBytes(pv.size)),
      metaRow('回收站来源', pv.trashRel)
    );
  } else {
    metaBox.append(
      metaRow('恢复目标路径', pv.originalPath),
      metaRow('回收站来源', pv.trashRel),
      metaRow('文件种类', KIND_LABEL[pv.kind] ?? pv.kind),
      metaRow('删除时间', formatDeletedAt(pv.deletedAt, true)),
      metaRow('文件大小', formatBytes(pv.size))
    );
  }
  p.detailBody.appendChild(metaBox);

  if (cand && Array.isArray(cand.versions) && cand.versions.length > 0) {
    const verSection = mk('div', 'trash-section');
    verSection.appendChild(mk('div', 'trash-section-title', `包含版本（${cand.versions.length} 版）`));
    const list = mk('ul', 'trash-version-list');
    for (const v of cand.versions) {
      const opLabel = CANDIDATE_OP_LABEL[v.op] ?? v.op;
      const byPart = v.by ? ` · ${v.by}` : '';
      list.appendChild(mk('li', undefined, `v${v.n} · ${opLabel} · ${v.words} 字 · ${v.at}${byPart}`));
    }
    verSection.appendChild(list);
    p.detailBody.appendChild(verSection);
  }

  if (pv.ambiguity) {
    const ambBox = mk('div', 'trash-section trash-ambiguity');
    ambBox.appendChild(mk('div', 'trash-section-title', '旧条目去向核对'));
    ambBox.appendChild(mk('p', 'hint trash-ambiguity-reason', pv.ambiguity.reason));
    const choices = mk('div', 'trash-ambiguity-choices');
    for (const candidate of pv.ambiguity.candidates) {
      const chosen = Boolean(pv.targetConfirmed && pv.originalPath === candidate);
      const btn = secondaryBtn(chosen ? `已选：${candidate}` : `恢复到 ${candidate}`, () => {
        requestPreview(pv.trashRel, candidate);
      });
      btn.classList.add('small', 'trash-candidate-btn');
      if (chosen) {
        btn.classList.add('is-chosen');
      }
      btn.dataset.candidatePath = candidate;
      choices.appendChild(btn);
    }
    ambBox.appendChild(choices);
    p.detailBody.appendChild(ambBox);
  }

  const previewSection = mk('div', 'trash-section');
  previewSection.appendChild(
    mk('div', 'trash-section-title', cand && cand.currentVersion !== undefined ? `当前版本预览（v${cand.currentVersion}）` : '内容预览')
  );
  if (pv.previewable) {
    if (pv.truncated) {
      previewSection.appendChild(
        mk('p', 'hint trash-truncated', '文件较长，仅预览前 64 KB 文本（恢复时仍按原字节完整恢复）。')
      );
    }
    const pre = mk('pre', 'trash-preview-code');
    pre.textContent = pv.content ?? '';
    previewSection.appendChild(pre);
  } else {
    previewSection.appendChild(mk('p', 'hint trash-unreadable', pv.unreadableReason || '该文件不可在线预览。'));
  }
  p.detailBody.appendChild(previewSection);

  const scopeSection = mk('div', 'trash-section trash-scope');
  scopeSection.appendChild(mk('div', 'trash-section-title', '恢复前范围说明'));
  scopeSection.appendChild(scopeList('实际可恢复', pv.recoverable, 'is-recoverable'));
  scopeSection.appendChild(scopeList('无法恢复 / 不会连带恢复', pv.unrecoverable, 'is-unrecoverable'));
  p.detailBody.appendChild(scopeSection);

  if (pv.blockedReason) {
    p.detailBody.appendChild(mk('div', 'trash-banner is-warn', pv.blockedReason));
  }

  const actions = mk('div', 'trash-actions');
  if (pv.blockedReason) {
    const blockedLabel = cand
      ? cand.valid
        ? '无法恢复（稿号已占用）'
        : '无法恢复（缺件或损坏）'
      : pv.ambiguity && !pv.targetConfirmed
        ? '请先核对恢复去向'
        : '无法恢复（已阻止覆盖）';
    const disabledBtn = primaryBtn(blockedLabel, () => {});
    disabledBtn.disabled = true;
    actions.appendChild(disabledBtn);
  } else if (p.restoring) {
    const busyBtn = primaryBtn(cand ? '正在整份恢复…' : '正在恢复…', () => {});
    busyBtn.disabled = true;
    actions.appendChild(busyBtn);
  } else if (!p.armed) {
    const restoreBtn = primaryBtn(cand ? '整份恢复候选稿' : '恢复到原路径', () => {
      if (!panel) {
        return;
      }
      panel.armed = true;
      renderDetail();
    });
    actions.appendChild(restoreBtn);
  } else {
    const confirmHint = mk(
      'span',
      'trash-confirm-hint',
      cand ? `确认整份恢复候选稿 candidate:${cand.id}？` : `确认恢复到 ${pv.originalPath}？`
    );
    const confirmBtn = primaryBtn(cand ? '确认整份恢复' : '确认恢复', () => {
      if (!panel || !panel.preview || panel.restoring) {
        return;
      }
      const reqId = nextReqId('trash-restore');
      panel.restoring = true;
      panel.restoreReqId = reqId;
      panel.restoreMessage = undefined;
      renderDetail();
      if (panel.preview.entryType === 'candidate' && panel.preview.candidate) {
        vscode.postMessage({
          type: 'restoreTrashCandidate',
          trashRel: panel.preview.trashRel,
          requestId: reqId,
          ...(panel.preview.candidate.bundleHash ? { bundleHash: panel.preview.candidate.bundleHash } : {}),
        });
      } else {
        vscode.postMessage({
          type: 'restoreTrash',
          trashRel: panel.preview.trashRel,
          requestId: reqId,
          dirty: queryDirtyPaths(),
          targetPath: panel.preview.originalPath,
          contentHash: panel.preview.contentHash,
        });
      }
    });
    confirmBtn.classList.add('is-armed');
    const cancelBtn = secondaryBtn('取消', () => {
      if (!panel) {
        return;
      }
      panel.armed = false;
      renderDetail();
    });
    actions.append(confirmHint, confirmBtn, cancelBtn);
  }
  p.detailBody.appendChild(actions);
}

function metaRow(label: string, value: string): HTMLElement {
  const row = mk('div', 'trash-meta-row');
  row.append(mk('span', 'trash-meta-label', label), mk('span', 'trash-meta-value', value));
  return row;
}

function scopeList(title: string, items: string[], cls: string): HTMLElement {
  const box = mk('div', `trash-scope-group ${cls}`);
  box.appendChild(mk('div', 'trash-scope-heading', title));
  const ul = mk('ul', 'trash-scope-list');
  for (const item of items) {
    ul.appendChild(mk('li', undefined, item));
  }
  box.appendChild(ul);
  return box;
}

function formatDeletedAt(ms: number, withYear = false): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const nowYear = new Date().getFullYear();
  const datePart = withYear || d.getFullYear() !== nowYear
    ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${datePart} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
