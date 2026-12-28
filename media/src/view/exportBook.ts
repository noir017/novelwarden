/**
 * 导出 TXT 预览弹窗（GH-11）：按全书、单卷或起止章号先预览后导出纯文本。
 *
 * - 复用 `providerModal` 遮罩（与存档点、回收站、改动影响预览同一套占用判断）。
 * - 预览展示：目标文件名（单卷/章号范围与全文区分）、首尾章、导出章数、总字数、
 *   跳过的空章列表/数量、编辑器未保存提示与空范围拦截原因。
 * - 目标文件已存在时，点击「导出 TXT」先弹出确认框（「确认覆盖」/「取消」），
 *   取消不发写盘请求、不改动原文件；确认后才带 `overwrite: true` 落盘（第 3 条）。
 */
import { clear, el as mk, setHidden } from '../dom';
import { queryDirtyPaths } from '../globals';
import type { ExportBookGuard, ExportBookPreview, ExportBookScope, OutMessage } from '../protocol';
import { primaryBtn, secondaryBtn } from './buttons';
import { closeBriefPreview } from './briefPreview';
import { closeCheckpoints } from './checkpoints';
import { formatWords } from './format';
import { closeForm } from './form';
import { closeImpactPreview } from './impactPreview';
import { el } from './refs';
import { closeSlicePreview } from './slicePreview';
import { vscode } from './store';
import { closeTrash } from './trash';

type ExportBookPreviewMessage = Extract<OutMessage, { type: 'exportBookPreview' }>;
type ExportBookDoneMessage = Extract<OutMessage, { type: 'exportBookDone' }>;

type ScopeKind = ExportBookScope['kind'];

interface Panel {
  root: HTMLElement;
  tabs: Record<ScopeKind, HTMLButtonElement>;
  volumeWrap: HTMLElement;
  volumeSelect: HTMLSelectElement;
  volumeEmpty: HTMLElement;
  rangeWrap: HTMLElement;
  fromInput: HTMLInputElement;
  toInput: HTMLInputElement;
  rangeHint: HTMLElement;
  previewBox: HTMLElement;
  confirmBox: HTMLElement;
  resultBox: HTMLElement;
  refreshBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  exportBtn: HTMLButtonElement;
  mode: ScopeKind;
  selectedVolume: string;
  volumeChosen: boolean;
  fromText: string;
  toText: string;
  rangeTouched: boolean;
  loading: boolean;
  previewReqId: string | null;
  preview: ExportBookPreview | null;
  previewError?: string;
  running: boolean;
  runReqId: string | null;
  confirmOverwrite: boolean;
  confirmTargetRel?: string;
  confirmMessage?: string;
  confirmGuard?: ExportBookGuard;
  resultBanner?: { ok: boolean; text: string };
  rangeTimer?: ReturnType<typeof setTimeout>;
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

function parseChapterInput(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) {
    return undefined;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : -1;
}

function currentScope(p: Panel): ExportBookScope {
  if (p.mode === 'volume') {
    return { kind: 'volume', volume: p.selectedVolume };
  }
  if (p.mode === 'range') {
    const from = parseChapterInput(p.fromText);
    const to = parseChapterInput(p.toText);
    return {
      kind: 'range',
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    };
  }
  return { kind: 'all' };
}

/** 打开导出 TXT 预览弹窗，可指定初始范围（如从某卷右键打开直接选中该卷）。 */
export function openExportBook(initialScope?: ExportBookScope): void {
  if (owns() && !initialScope) {
    panel!.exportBtn.focus();
    return;
  }
  closeForm();
  closeCheckpoints();
  closeTrash();
  closeBriefPreview();
  closeSlicePreview();
  closeImpactPreview();
  clearTimer();
  panel = null;

  const scope = initialScope ?? { kind: 'all' };
  const p = buildPanel(scope);
  el.providerModalTitle.textContent = '导出 TXT';
  clear(el.providerModalBody);
  el.providerModalBody.appendChild(p.root);
  panel = p;
  renderAll();
  setHidden(el.providerModal, false);
  requestPreview();
}

/** 关闭导出 TXT 弹窗；遮罩已被其他弹窗占用时只清状态。 */
export function closeExportBook(): void {
  clearTimer();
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

function clearTimer(): void {
  if (panel?.rangeTimer !== undefined) {
    clearTimeout(panel.rangeTimer);
    panel.rangeTimer = undefined;
  }
}

/** 装弹窗的 × 与 Esc 事件监听（由 view/index.ts 启动时调一次）。 */
export function installExportBook(): void {
  el.providerModalClose.addEventListener('click', () => closeExportBook());
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !owns()) {
      return;
    }
    if (panel?.confirmOverwrite) {
      panel.confirmOverwrite = false;
      panel.confirmTargetRel = undefined;
      panel.confirmMessage = undefined;
      panel.confirmGuard = undefined;
      renderAll();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    closeExportBook();
  });
}

/** 收到后端推送的 `exportBookPreview`。 */
export function renderExportBookPreview(msg: ExportBookPreviewMessage): void {
  if (!owns() || !panel || msg.requestId !== panel.previewReqId) {
    return;
  }
  const p = panel;
  p.loading = false;
  p.previewError = msg.error;
  p.preview = msg.preview ?? null;
  p.confirmOverwrite = false;
  p.confirmTargetRel = undefined;
  p.confirmMessage = undefined;
  p.confirmGuard = undefined;

  if (p.preview) {
    // 若当前在单卷模式且尚未选定有效卷（或首次打开），自动落到第一卷并重算一次预览。
    if (p.mode === 'volume' && p.preview.volumes.length > 0) {
      const exists = p.preview.volumes.some((v) => v.name === p.selectedVolume);
      if (!exists) {
        p.selectedVolume = p.preview.volumes[0].name;
        p.volumeChosen = true;
        requestPreview();
        return;
      }
    }
    // 起止章号输入框尚未由用户编辑时，预填工程的最小/最大章号作为占位提示。
    if (p.preview.chapterBounds) {
      p.fromInput.placeholder = String(p.preview.chapterBounds.min);
      p.toInput.placeholder = String(p.preview.chapterBounds.max);
    }
  }
  renderAll();
}

/** 收到后端推送的 `exportBookDone`。 */
export function renderExportBookDone(msg: ExportBookDoneMessage): void {
  if (!owns() || !panel || msg.requestId !== panel.runReqId) {
    return;
  }
  panel.running = false;
  panel.runReqId = null;

  const r = msg.result;
  if (r.preview) {
    panel.preview = r.preview;
    if (r.preview.chapterBounds) {
      panel.fromInput.placeholder = String(r.preview.chapterBounds.min);
      panel.toInput.placeholder = String(r.preview.chapterBounds.max);
    }
  }
  if (r.ok && r.rel) {
    panel.confirmOverwrite = false;
    panel.confirmTargetRel = undefined;
    panel.confirmMessage = undefined;
    panel.confirmGuard = undefined;
    const skipped = (r.skipped ?? 0) > 0 ? `；跳过 ${r.skipped} 章空章` : '';
    panel.resultBanner = {
      ok: true,
      text: `已导出：${r.rel}（${r.chapters ?? 0} 章，${formatWords(r.words ?? 0)}${skipped}）`,
    };
    renderAll();
    requestPreview();
    return;
  }

  if (r.needsConfirm) {
    const pv = panel.preview;
    if (pv && (pv.emptyReason || pv.exportedCount === 0)) {
      panel.confirmOverwrite = false;
      panel.confirmTargetRel = undefined;
      panel.confirmMessage = undefined;
      panel.confirmGuard = undefined;
      panel.resultBanner = {
        ok: false,
        text: r.error || pv.emptyReason || '没有可导出的正文。',
      };
      renderAll();
      return;
    }
    panel.confirmOverwrite = true;
    panel.confirmTargetRel = r.preview?.targetRel ?? r.rel ?? panel.preview?.targetRel;
    panel.confirmMessage = r.error;
    panel.confirmGuard = r.preview?.guard ?? panel.preview?.guard;
    panel.resultBanner = undefined;
    renderAll();
    return;
  }

  panel.confirmOverwrite = false;
  panel.confirmTargetRel = undefined;
  panel.confirmMessage = undefined;
  panel.confirmGuard = undefined;
  panel.resultBanner = {
    ok: false,
    text: r.error || '导出失败。',
  };
  renderAll();
}

function buildPanel(initial: ExportBookScope): Panel {
  const root = mk('div', 'eb-panel');

  const lead = mk(
    'p',
    'eb-lead muted',
    '按全书、单卷或起止章号先预览范围与字数，再导出纯文本到工程「导出/」目录（零调用，读取磁盘已保存正文）。'
  );
  root.appendChild(lead);

  // 范围模式切换
  const modeBar = mk('div', 'eb-modes');
  modeBar.setAttribute('role', 'tablist');
  modeBar.setAttribute('aria-label', '导出范围');

  const makeTab = (kind: ScopeKind, label: string): HTMLButtonElement => {
    const btn = mk('button', 'eb-mode-btn', label);
    btn.type = 'button';
    btn.dataset.scopeKind = kind;
    btn.setAttribute('role', 'tab');
    btn.addEventListener('click', () => switchMode(kind));
    modeBar.appendChild(btn);
    return btn;
  };

  const tabs: Record<ScopeKind, HTMLButtonElement> = {
    all: makeTab('all', '全书'),
    volume: makeTab('volume', '单卷'),
    range: makeTab('range', '起止章号'),
  };
  root.appendChild(modeBar);

  // 单卷选择器
  const volumeWrap = mk('div', 'eb-control eb-volume-wrap');
  const volumeLabel = mk('label', 'eb-label', '选择分卷');
  volumeLabel.htmlFor = 'ebVolumeSelect';
  const volumeSelect = mk('select', 'eb-select');
  volumeSelect.id = 'ebVolumeSelect';
  volumeSelect.setAttribute('aria-label', '选择分卷');
  volumeSelect.addEventListener('change', () => {
    if (!panel) {
      return;
    }
    panel.selectedVolume = volumeSelect.value;
    panel.volumeChosen = true;
    resetTransient();
    requestPreview();
  });
  const volumeEmpty = mk('p', 'eb-note muted', '当前工程还没有分卷，请改用全书或起止章号导出。');
  volumeWrap.append(volumeLabel, volumeSelect, volumeEmpty);
  root.appendChild(volumeWrap);

  // 起止章号输入
  const rangeWrap = mk('div', 'eb-control eb-range-wrap');
  const rangeFields = mk('div', 'eb-range-fields');

  const fromField = mk('label', 'eb-range-field');
  fromField.appendChild(mk('span', 'eb-label', '起始章号'));
  const fromInput = mk('input', 'eb-num');
  fromInput.type = 'number';
  fromInput.min = '1';
  fromInput.step = '1';
  fromInput.inputMode = 'numeric';
  fromInput.setAttribute('aria-label', '起始章号');
  fromField.appendChild(fromInput);

  const dash = mk('span', 'eb-range-dash', '至');

  const toField = mk('label', 'eb-range-field');
  toField.appendChild(mk('span', 'eb-label', '结束章号'));
  const toInput = mk('input', 'eb-num');
  toInput.type = 'number';
  toInput.min = '1';
  toInput.step = '1';
  toInput.inputMode = 'numeric';
  toInput.setAttribute('aria-label', '结束章号');
  toField.appendChild(toInput);

  const onRangeInput = () => {
    if (!panel) {
      return;
    }
    panel.fromText = fromInput.value;
    panel.toText = toInput.value;
    panel.rangeTouched = true;
    resetTransient();
    clearTimer();
    panel.rangeTimer = setTimeout(() => {
      if (panel) {
        panel.rangeTimer = undefined;
        requestPreview();
      }
    }, 150);
  };
  const onRangeCommit = () => {
    if (!panel) {
      return;
    }
    // 防抖输入已触发过同一组起止值的预览时，失焦产生的 change 不重复请求，避免吞掉紧随其后的按钮点击。
    if (
      fromInput.value === panel.fromText &&
      toInput.value === panel.toText &&
      panel.rangeTimer === undefined
    ) {
      return;
    }
    panel.fromText = fromInput.value;
    panel.toText = toInput.value;
    panel.rangeTouched = true;
    resetTransient();
    clearTimer();
    requestPreview();
  };
  fromInput.addEventListener('input', onRangeInput);
  toInput.addEventListener('input', onRangeInput);
  fromInput.addEventListener('change', onRangeCommit);
  toInput.addEventListener('change', onRangeCommit);

  rangeFields.append(fromField, dash, toField);
  const rangeHint = mk('p', 'eb-note muted', '');
  rangeWrap.append(rangeFields, rangeHint);
  root.appendChild(rangeWrap);

  // 预览卡片区域
  const previewBox = mk('div', 'eb-preview');
  root.appendChild(previewBox);

  // 同名覆盖确认框（按需显示）
  const confirmBox = mk('div', 'eb-confirm');
  root.appendChild(confirmBox);

  // 导出结果反馈（按需显示）
  const resultBox = mk('div', 'eb-result');
  root.appendChild(resultBox);

  // 底部操作栏
  const actions = mk('div', 'eb-actions');
  const refreshBtn = secondaryBtn('刷新预览', () => {
    resetTransient();
    requestPreview();
  });
  refreshBtn.classList.add('eb-refresh-btn');
  const spacer = mk('span', 'eb-spacer');
  const closeBtn = secondaryBtn('关闭', () => closeExportBook());
  const exportBtn = primaryBtn('导出 TXT', () => onClickExport());
  exportBtn.classList.add('eb-export-btn');
  actions.append(refreshBtn, spacer, closeBtn, exportBtn);
  root.appendChild(actions);

  const fromInit = initial.kind === 'range' && initial.from !== undefined ? String(initial.from) : '';
  const toInit = initial.kind === 'range' && initial.to !== undefined ? String(initial.to) : '';
  fromInput.value = fromInit;
  toInput.value = toInit;

  return {
    root,
    tabs,
    volumeWrap,
    volumeSelect,
    volumeEmpty,
    rangeWrap,
    fromInput,
    toInput,
    rangeHint,
    previewBox,
    confirmBox,
    resultBox,
    refreshBtn,
    closeBtn,
    exportBtn,
    mode: initial.kind,
    selectedVolume: initial.kind === 'volume' ? initial.volume : '',
    volumeChosen: initial.kind === 'volume',
    fromText: fromInit,
    toText: toInit,
    rangeTouched: initial.kind === 'range' && (fromInit !== '' || toInit !== ''),
    loading: true,
    previewReqId: null,
    preview: null,
    running: false,
    runReqId: null,
    confirmOverwrite: false,
  };
}

function resetTransient(): void {
  if (!panel) {
    return;
  }
  panel.confirmOverwrite = false;
  panel.confirmTargetRel = undefined;
  panel.confirmMessage = undefined;
  panel.confirmGuard = undefined;
  panel.resultBanner = undefined;
}

function switchMode(kind: ScopeKind): void {
  if (!panel || panel.mode === kind) {
    return;
  }
  panel.mode = kind;
  resetTransient();
  clearTimer();

  if (kind === 'volume' && !panel.volumeChosen && panel.preview && panel.preview.volumes.length > 0) {
    panel.selectedVolume = panel.preview.volumes[0].name;
    panel.volumeChosen = true;
  }
  if (kind === 'range' && !panel.rangeTouched && panel.preview?.chapterBounds) {
    panel.fromText = String(panel.preview.chapterBounds.min);
    panel.toText = String(panel.preview.chapterBounds.max);
    panel.fromInput.value = panel.fromText;
    panel.toInput.value = panel.toText;
  }

  renderAll();
  requestPreview();
}

function requestPreview(): void {
  if (!panel) {
    return;
  }
  const requestId = nextReqId('export-preview');
  panel.previewReqId = requestId;
  panel.loading = true;
  panel.previewError = undefined;
  renderAll();
  vscode.postMessage({
    type: 'previewExportBook',
    requestId,
    scope: currentScope(panel),
    dirty: queryDirtyPaths(),
  });
}

function onClickExport(): void {
  if (!panel || panel.running || panel.loading) {
    return;
  }
  const pv = panel.preview;
  if (!pv || pv.emptyReason || pv.exportedCount === 0) {
    return;
  }
  if (pv.targetExists && !panel.confirmOverwrite) {
    panel.confirmOverwrite = true;
    panel.confirmTargetRel = pv.targetRel;
    panel.confirmMessage = undefined;
    panel.confirmGuard = pv.guard;
    panel.resultBanner = undefined;
    renderAll();
    return;
  }
  sendRunExport(false, pv.guard);
}

function sendRunExport(overwrite: boolean, guard?: ExportBookGuard): void {
  if (!panel || panel.running) {
    return;
  }
  const requestId = nextReqId('export-run');
  panel.runReqId = requestId;
  panel.running = true;
  panel.resultBanner = undefined;
  renderAll();
  vscode.postMessage({
    type: 'runExportBook',
    requestId,
    scope: guard?.scope ?? currentScope(panel),
    overwrite,
    ...(guard ? { guard } : {}),
    dirty: queryDirtyPaths(),
  });
}

function renderAll(): void {
  if (!panel) {
    return;
  }
  const p = panel;
  const pv = p.preview;

  // 模式标签状态
  (['all', 'volume', 'range'] as ScopeKind[]).forEach((k) => {
    const active = p.mode === k;
    p.tabs[k].classList.toggle('is-active', active);
    p.tabs[k].setAttribute('aria-selected', active ? 'true' : 'false');
  });

  // 单卷选择器
  setHidden(p.volumeWrap, p.mode !== 'volume');
  if (p.mode === 'volume') {
    const vols = pv?.volumes ?? [];
    const hasVols = vols.length > 0;
    setHidden(p.volumeSelect, !hasVols);
    setHidden(p.volumeEmpty, hasVols);
    if (hasVols) {
      clear(p.volumeSelect);
      for (const v of vols) {
        const span =
          v.from === undefined
            ? '空'
            : v.from === v.to
              ? `第 ${v.from} 章 · ${v.chapters} 章`
              : `第 ${v.from}–${v.to} 章 · ${v.chapters} 章`;
        const opt = mk('option', '', `${v.label}（${span}）`);
        opt.value = v.name;
        if (v.name === p.selectedVolume) {
          opt.selected = true;
        }
        p.volumeSelect.appendChild(opt);
      }
    }
  }

  // 起止章号输入
  setHidden(p.rangeWrap, p.mode !== 'range');
  if (p.mode === 'range') {
    if (pv?.chapterBounds) {
      p.rangeHint.textContent = `当前工程共有 ${pv.chapterBounds.total} 章（章号范围：第 ${pv.chapterBounds.min}–${pv.chapterBounds.max} 章），可只填起始或结束章号。`;
    } else {
      p.rangeHint.textContent = '填写起始章号和/或结束章号（正整数闭区间）。';
    }
  }

  // 预览区域
  renderPreviewBox(p);

  // 同名覆盖确认框
  clear(p.confirmBox);
  if (p.confirmOverwrite) {
    const target = p.confirmTargetRel ?? pv?.targetRel ?? '';
    const isOverwrite = pv?.targetExists !== false;
    const box = mk('div', 'eb-confirm-card');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-label', '确认覆盖同名导出文件');
    const text = mk(
      'p',
      'eb-confirm-text',
      p.confirmMessage || `目标文件「${target}」已存在，继续导出将覆盖原文件。确定要覆盖吗？`
    );
    const btns = mk('div', 'eb-confirm-actions');
    const cancelBtn = secondaryBtn('取消', () => {
      if (!panel) {
        return;
      }
      panel.confirmOverwrite = false;
      panel.confirmTargetRel = undefined;
      panel.confirmMessage = undefined;
      panel.confirmGuard = undefined;
      renderAll();
    });
    cancelBtn.classList.add('eb-confirm-cancel');
    const confirmBtn = primaryBtn(
      p.running ? '正在导出…' : isOverwrite ? '确认覆盖' : '确认导出',
      () => sendRunExport(isOverwrite, p.confirmGuard ?? pv?.guard)
    );
    confirmBtn.classList.add('eb-confirm-ok');
    confirmBtn.disabled = p.running;
    btns.append(cancelBtn, confirmBtn);
    box.append(text, btns);
    p.confirmBox.appendChild(box);
  }

  // 导出结果反馈
  clear(p.resultBox);
  if (p.resultBanner) {
    const banner = mk('div', `eb-banner ${p.resultBanner.ok ? 'is-ok' : 'is-warn'}`, p.resultBanner.text);
    p.resultBox.appendChild(banner);
  }

  // 操作按钮状态
  const blocked = p.loading || p.running || !pv || !!pv.emptyReason || pv.exportedCount === 0;
  p.refreshBtn.disabled = p.loading || p.running;
  p.exportBtn.disabled = blocked || p.confirmOverwrite;
  p.exportBtn.textContent = p.running ? '正在导出…' : pv?.targetExists ? '导出 TXT（将提示覆盖）' : '导出 TXT';
}

function renderPreviewBox(p: Panel): void {
  clear(p.previewBox);
  if (p.loading && !p.preview) {
    p.previewBox.appendChild(mk('p', 'eb-empty muted', '正在计算导出预览…'));
    return;
  }
  if (p.previewError) {
    p.previewBox.appendChild(mk('div', 'eb-banner is-warn', `预览失败：${p.previewError}`));
    return;
  }
  const pv = p.preview;
  if (!pv) {
    p.previewBox.appendChild(mk('p', 'eb-empty muted', '暂无预览数据。'));
    return;
  }

  // 目标文件路径行
  const targetRow = mk('div', 'eb-target');
  targetRow.appendChild(mk('span', 'eb-target-label', '导出文件'));
  targetRow.appendChild(mk('code', 'eb-target-path', pv.targetRel));
  if (pv.targetExists) {
    const badge = mk('span', 'eb-badge is-warn', '已存在同名文件');
    badge.title = '导出前会弹出覆盖确认，取消不会改动原文件';
    targetRow.appendChild(badge);
  }
  p.previewBox.appendChild(targetRow);

  // 空范围 / 非法范围拦截提示
  if (pv.emptyReason) {
    p.previewBox.appendChild(mk('div', 'eb-banner is-warn eb-empty-reason', pv.emptyReason));
  }

  // 核心统计卡片（首尾章、导出章数、总字数）
  const stats = mk('div', 'eb-stats');

  const spanValue =
    pv.exportedCount === 0 || !pv.firstChapter
      ? '—'
      : pv.firstChapter.relPath === pv.lastChapter?.relPath
        ? pv.firstChapter.heading
        : `${pv.firstChapter.heading} → ${pv.lastChapter?.heading ?? ''}`;
  stats.appendChild(statCard('首尾章', spanValue, 'eb-stat-span'));
  stats.appendChild(
    statCard(
      '导出章数',
      pv.skippedEmpty.length > 0 ? `${pv.exportedCount} 章（跳过 ${pv.skippedEmpty.length} 章空章）` : `${pv.exportedCount} 章`,
      'eb-stat-chapters'
    )
  );
  stats.appendChild(
    statCard('总字数', `${formatWords(pv.totalWords)}（${pv.totalWords.toLocaleString('zh-CN')} 字）`, 'eb-stat-words')
  );
  p.previewBox.appendChild(stats);

  // 跳过的空章列表
  if (pv.skippedEmpty.length > 0) {
    const skippedBox = mk('div', 'eb-detail-block eb-skipped');
    skippedBox.appendChild(
      mk('div', 'eb-detail-title', `跳过 ${pv.skippedEmpty.length} 章空章（无正文，不写入 TXT）`)
    );
    const list = mk('ul', 'eb-detail-list');
    for (const ch of pv.skippedEmpty) {
      list.appendChild(mk('li', '', ch.volume ? `${ch.heading}（${ch.volume}）` : ch.heading));
    }
    skippedBox.appendChild(list);
    p.previewBox.appendChild(skippedBox);
  }

  // 编辑器未保存修改提示
  if (pv.unsavedInScope.length > 0) {
    const names = pv.unsavedInScope.map((c) => c.heading).join('、');
    const warn = mk(
      'div',
      'eb-banner is-warn eb-unsaved-warn',
      `编辑器中有 ${pv.unsavedInScope.length} 章存在未保存修改（${names}）。导出读取磁盘已保存正文，这些未保存改动不会包含在导出文件中，建议先保存后再导出。`
    );
    p.previewBox.appendChild(warn);
  } else if (pv.unsavedOutsideCount > 0) {
    const note = mk(
      'p',
      'eb-note muted eb-unsaved-note',
      `提示：编辑器中另有 ${pv.unsavedOutsideCount} 份范围外文件尚未保存（导出只读取磁盘已保存正文）。`
    );
    p.previewBox.appendChild(note);
  }
}

function statCard(label: string, value: string, extraClass: string): HTMLElement {
  const card = mk('div', `eb-stat ${extraClass}`);
  card.appendChild(mk('span', 'eb-stat-label', label));
  card.appendChild(mk('span', 'eb-stat-value', value));
  return card;
}
