/**
 * 编辑区「候选稿」只读审阅视图（B1.2）。
 *
 * - **不对应文件的特殊标签**（`transient: true`，不进刷新恢复，不污染草稿备份与自动保存）：挂在 `.ed-stage` 上盖住正文区，
 *   复用阅读字体、字号、行距、版心与主题，正文纯文本渲染（`textContent`，防 XSS），可选中、复制、滚动，不弹软键盘。
 * - **保留未保存输入**：从正文/细纲/草稿切入候选稿不关闭原文件；切回正文/细纲/草稿优先激活已打开的标签，绝不丢弃未保存内容；
 *   仅候选稿的章节将「正文」「细纲」「草稿」置灰，绝不创建空文件。
 * - **防乱序覆盖**：每次 `requestCandidateDetail` 绑定唯一 `requestId` 与期望的 `(id, version)`；迟到或失配响应一律丢弃，
 *   标题、版本、状态和全文始终来自同一份固定版本响应。
 */
import { el, setHidden } from '../dom';
import type { CandidateReviewCommand, CandidateReviewTarget } from '../globals';
import { phoneScreen } from '../narrow';
import type {
  CandidateComparisonSource,
  CandidateIndexEntry,
  CandidateReviewComparison,
  CandidateReviewDetail,
  CandidateReviewErrorCode,
  ChapterIndexEntry,
  InMessage,
  OriginState,
  OutMessage,
} from '../protocol';
import { onMessage } from '../vscodeApi';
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
  candidatesForTarget,
  findCandidateEntry,
  onCandidateReviewIndex,
} from './candidateReviewIndex';
import { chapterIndex, onChapterIndex } from './chapterIndex';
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
    menu: () => (selectedId && selectedVersion ? [{ label: '重新读取当前版本', run: () => fetchCurrentDetail() }] : []),
  });

  window.addEventListener('nf-candidate-review-query', (e) => {
    e.detail.available = true;
  });

  window.addEventListener('nf-candidate-review-command', (e) => {
    openReview(e.detail);
  });

  window.addEventListener('nf-workspace-reset', () => {
    resetState();
    const owner = paneWithSpecial(CANDIDATE_REVIEW_TAB);
    owner?.closeSpecial(CANDIDATE_REVIEW_TAB, { quiet: true });
    if (view) {
      view.head.replaceChildren();
      view.controls.replaceChildren();
      view.notices.replaceChildren();
      view.scroll.replaceChildren();
    }
  });

  onCandidateReviewIndex(() => {
    if (visible()) {
      render();
    }
  });

  onChapterIndex(() => {
    if (visible()) {
      render();
    }
  });

  onMessage((msg: OutMessage) => {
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
  baseDamagedIds.clear();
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
  activeTarget = cmd.target;
  const entries = currentList();
  const chosen = pickInitialEntry(entries);
  selectedId = chosen?.id ?? (cmd.target.kind === 'candidate' ? cmd.target.candidateId : undefined);
  selectedVersion = chosen?.currentVersion ?? (selectedId ? 1 : undefined);
  currentDetail = undefined;
  detailError = undefined;
  waitingRequestId = undefined;
  resetCompareState();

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
  selectedId = entry.id;
  selectedVersion = entry.currentVersion;
  currentDetail = undefined;
  detailError = undefined;
  resetCompareState();
  fetchCurrentDetail();
}

function selectVersion(version: number): void {
  if (!selectedId || !Number.isInteger(version) || version < 1) {
    return;
  }
  selectedVersion = version;
  currentDetail = undefined;
  detailError = undefined;
  resetCompareState();
  fetchCurrentDetail();
}

function exitCompareMode(): void {
  if (viewMode === 'read') {
    return;
  }
  viewMode = 'read';
  waitingCompareRequestId = undefined;
  compareLoading = false;
  render();
}

function enterCompareMode(): void {
  if (!currentDetail || !hasComparisonOption(currentDetail)) {
    return;
  }
  viewMode = 'compare';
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
    root.append(head, controls, notices, scroll);
    view = { root, head, controls, notices, scroll };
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
  if (view) {
    setHidden(view.root, true);
  }
}

// ---------------------------------------------------------------- 退出与切回正式面

function exitReview(): void {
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
    if (!currentDetail.isCurrent) {
      pill.textContent = '旧版';
      pill.classList.add('is-warn');
    } else if (!currentDetail.hasContent) {
      pill.textContent = '等待交稿';
      pill.classList.add('is-warn');
    } else {
      const st = originStatusText(currentDetail.origin, currentDetail.mode);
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
  container.append(left, seg);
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
    metaParts.push(`第 ${currentDetail.version} / ${currentDetail.currentVersion} 版`);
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

  if (detailError) {
    const bar = el('div', 'cr-notice is-error');
    bar.appendChild(el('span', 'cr-notice-text', detailError.message));
    const retry = el('button', 'chip-btn cr-retry-btn', '重试');
    retry.type = 'button';
    retry.addEventListener('click', () => fetchCurrentDetail());
    bar.appendChild(retry);
    notices.push(bar);
  }

  if (currentDetail && !currentDetail.isCurrent) {
    const bar = el('div', 'cr-notice is-warn cr-notice-stale');
    bar.appendChild(
      el(
        'span',
        'cr-notice-text',
        `正在看第 ${currentDetail.version} 版，最新版为第 ${currentDetail.currentVersion} 版。`
      )
    );
    const latestBtn = el('button', 'chip-btn cr-latest-btn', '查看最新版');
    latestBtn.type = 'button';
    latestBtn.addEventListener('click', () => selectVersion(currentDetail!.currentVersion));
    bar.appendChild(latestBtn);
    notices.push(bar);
  }

  if (currentDetail && !currentDetail.hasContent) {
    const bar = el('div', 'cr-notice is-warn cr-notice-empty');
    bar.appendChild(el('span', 'cr-notice-text', '等待交稿：当前版本还没有正文内容。'));
    notices.push(bar);
  }

  const entry = currentEntry();
  if (entry?.binding.kind === 'unmatched') {
    const bar = el('div', 'cr-notice is-warn cr-notice-conflict');
    bar.appendChild(el('span', 'cr-notice-text', `待核对：${entry.binding.detail}`));
    notices.push(bar);
  } else if (currentDetail) {
    const st = originStatusText(currentDetail.origin, currentDetail.mode);
    if (st.notice) {
      const bar = el('div', `cr-notice is-${st.cls === 'warn' ? 'warn cr-notice-conflict' : 'info'}`);
      bar.appendChild(el('span', 'cr-notice-text', st.notice));
      notices.push(bar);
    }
  }

  setHidden(container, notices.length === 0);
  container.append(...notices);
}

function renderBody(container: HTMLElement): void {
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
