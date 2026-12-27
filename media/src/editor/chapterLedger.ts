/**
 * 编辑区「章节履历」只读标签（docs/design/specs/2026-12-27-chapter-ledger-design.md）。
 *
 * - **不对应文件的特殊标签**（同 `timelineOverview.ts` / `threadsOverview.ts`）：挂在编辑区 `.ed-stage` 上。
 *   工程页通过 `nf-ledger-query` 做能力探测，点击「正文」分组旁的「履历」或章节行右键「章节履历」发 `nf-ledger-command`。
 * - **按需只读**：不保存、不写盘、不调模型。普通编辑和推送工程状态时不扫描全书履历；单章直达只发 `requestChapterLedger`，
 *   全书总览发 `requestLedgerOverview`；切书、切章、重刷时丢弃迟到响应。
 * - **比对口径**：按已保存的正文比对；正文有未保存修改时提示，正文保存后提示手动刷新比对。
 * - **用户与外部内容一律 `textContent`**。样式在 `css/standalone/ledger.css`。
 */
import { el, setHidden } from '../dom';
import { onContextMenu, toast } from '../globals';
import type { ChapterLedgerCommand } from '../globals';
import type {
  ChapterLedgerDetail,
  InMessage,
  LedgerEventView,
  LedgerLatestItem,
  LedgerOverview,
  LedgerOverviewChapter,
  LedgerVersionState,
  OutMessage,
} from '../protocol';
import { onMessage } from '../vscodeApi';
import { onEditorChange } from './api';
import { claimRequest, newRequestId } from './replace';
import { revealEditor } from './shell';
import { allOpenFiles, panes, paneWithSpecial, registerSpecialTab } from './store';
import type { Pane } from './store';

/** 特殊标签 id。 */
export const CHAPTER_LEDGER_TAB = 'chapter-ledger';

const TITLE = '章节履历';
const TAB_TIP = '章节履历：查看单章记录与全书检测结果（只读，不写盘、不调模型）。';
const NO_WORKSPACE = '先打开一个小说工程，才能查看章节履历。';
const PAGE_SIZE = 20;

/** 常见类型的中文别名；未知类型保留原值。 */
const KIND_ALIAS: Record<string, string> = {
  zhuque: '朱雀检测',
  humanize: '去 AI 改写',
  calibrate: '保真校准',
};

const VERSION_LABEL: Record<LedgerVersionState, string> = {
  current: '与现稿一致',
  changed: '与现稿不同',
  unknown: '无法判断',
};

type ViewMode = 'overview' | 'detail';

interface View {
  root: HTMLElement;
  head: HTMLElement;
  notices: HTMLElement;
  controls: HTMLElement;
  scroll: HTMLElement;
}

let post: (msg: InMessage) => void = () => {};
let view: View | undefined;
let host: Pane | undefined;

let mode: ViewMode = 'overview';
let activeChapter: number | undefined;

let overviewData: LedgerOverview | undefined;
let detailData: ChapterLedgerDetail | undefined;

let waitingOverview: string | undefined;
let waitingDetail: string | undefined;

/** 打开或上次加载后发生过保存的文件路径，用于提示「正文已保存，请刷新比对」。 */
const savedSinceLoad = new Set<string>();

/** 全书总览筛选条件与滚动位置（从单章返回时完整保留）。 */
let filterFrom = '';
let filterTo = '';
let filterKind = '';
let filterStatus = '';
let filterVersion: '' | LedgerVersionState = '';
let mobileFiltersOpen = false;
let overviewScrollTop = 0;

/** 单章详情筛选、展开、分页与滚动位置（切去正文再切回时保留）。 */
let detailKind = '';
let detailShown = PAGE_SIZE;
const expandedEvents = new Set<number>();
let detailScrollTop = 0;

// ---------------------------------------------------------------- 安装

export function installChapterLedger(postMessage: (msg: InMessage) => void): void {
  post = postMessage;
  registerSpecialTab({
    id: CHAPTER_LEDGER_TAB,
    label: () => ({ title: TITLE, tip: TAB_TIP }),
    show,
    hide,
    menu: () => [{ label: '刷新', run: () => refreshCurrent() }],
  });

  window.addEventListener('nf-ledger-query', (e) => {
    e.detail.available = true;
  });
  window.addEventListener('nf-ledger-command', (e) => openLedger(e.detail));

  window.addEventListener('nf-workspace-reset', () => {
    resetAllState();
    if (view) {
      view.head.replaceChildren();
      view.notices.replaceChildren();
      view.controls.replaceChildren();
      view.scroll.replaceChildren();
    }
  });

  // 编辑区内容或重画变化时，只刷新未保存提示，不主动扫描后端。
  onEditorChange(() => {
    if (visible()) {
      renderNotices();
    }
  });

  onMessage((msg: OutMessage) => {
    if (msg.type === 'ledgerOverview') {
      if (!claimRequest(msg.requestId) || msg.requestId !== waitingOverview) {
        return;
      }
      waitingOverview = undefined;
      overviewData = msg.overview;
      savedSinceLoad.clear();
      if (mode === 'overview') {
        render();
      }
    } else if (msg.type === 'chapterLedger') {
      if (!claimRequest(msg.requestId) || msg.requestId !== waitingDetail) {
        return;
      }
      waitingDetail = undefined;
      if (mode !== 'detail' || msg.detail.no !== activeChapter) {
        return;
      }
      detailData = msg.detail;
      if (msg.detail.chapterPath) {
        savedSinceLoad.delete(msg.detail.chapterPath);
      }
      render();
    } else if (msg.type === 'editorSaved') {
      // 只在已打开过履历标签或已有缓存数据时记录保存提示。
      if (paneWithSpecial(CHAPTER_LEDGER_TAB) || overviewData || detailData) {
        savedSinceLoad.add(msg.file.path);
        if (visible()) {
          renderNotices();
        }
      }
    }
  });
}

function resetAllState(): void {
  mode = 'overview';
  activeChapter = undefined;
  overviewData = undefined;
  detailData = undefined;
  waitingOverview = undefined;
  waitingDetail = undefined;
  savedSinceLoad.clear();
  filterFrom = '';
  filterTo = '';
  filterKind = '';
  filterStatus = '';
  filterVersion = '';
  mobileFiltersOpen = false;
  overviewScrollTop = 0;
  resetDetailViewState();
}

function resetDetailViewState(): void {
  detailKind = '';
  detailShown = PAGE_SIZE;
  expandedEvents.clear();
  detailScrollTop = 0;
}

// ---------------------------------------------------------------- 打开与请求

function openLedger(cmd: ChapterLedgerCommand | undefined): void {
  if (document.body.classList.contains('no-workspace')) {
    toast(NO_WORKSPACE);
    return;
  }
  const pane = paneWithSpecial(CHAPTER_LEDGER_TAB) ?? panes.main;
  if (!pane) {
    return;
  }
  if (cmd?.chapter !== undefined) {
    switchToDetail(cmd.chapter, false);
  } else {
    mode = 'overview';
    waitingDetail = undefined;
    requestOverview();
  }
  pane.openSpecial(CHAPTER_LEDGER_TAB);
  render();
  revealEditor();
}

function switchToDetail(chapterNo: number, saveOverviewScroll: boolean): void {
  if (saveOverviewScroll && mode === 'overview' && view) {
    overviewScrollTop = view.scroll.scrollTop;
  }
  const sameChapter = activeChapter === chapterNo;
  mode = 'detail';
  activeChapter = chapterNo;
  if (!sameChapter) {
    detailData = undefined;
    resetDetailViewState();
  }
  requestDetail(chapterNo);
}

function switchToOverview(): void {
  if (mode === 'detail' && view) {
    detailScrollTop = view.scroll.scrollTop;
  }
  mode = 'overview';
  waitingDetail = undefined;
  if (!overviewData && !waitingOverview) {
    requestOverview();
  }
  render();
  if (view && overviewData) {
    view.scroll.scrollTop = overviewScrollTop;
  }
}

function refreshCurrent(): void {
  if (mode === 'detail' && activeChapter !== undefined) {
    if (view) {
      detailScrollTop = view.scroll.scrollTop;
    }
    requestDetail(activeChapter);
  } else {
    if (view) {
      overviewScrollTop = view.scroll.scrollTop;
    }
    requestOverview();
  }
  render();
}

function requestOverview(): void {
  if (document.body.classList.contains('no-workspace')) {
    return;
  }
  waitingOverview = newRequestId('ledger-ov');
  post({ type: 'requestLedgerOverview', requestId: waitingOverview });
}

function requestDetail(chapterNo: number): void {
  if (document.body.classList.contains('no-workspace')) {
    return;
  }
  waitingDetail = newRequestId('ledger-ch');
  post({ type: 'requestChapterLedger', requestId: waitingDetail, chapter: chapterNo });
}

function visible(): boolean {
  return !!view && !!host && !view.root.classList.contains('hidden') && host.activeSpecial() === CHAPTER_LEDGER_TAB;
}

// ---------------------------------------------------------------- SpecialTab 生命周期

function show(pane: Pane): void {
  const stage = pane.root.querySelector<HTMLElement>('.ed-stage');
  if (!stage) {
    return;
  }
  const v = ensureView();
  if (v.root.parentElement !== stage) {
    stage.appendChild(v.root);
  }
  host = pane;
  setHidden(v.root, false);
  // 刚从 localStorage 恢复标签、还没有数据时按需拉一次总览。
  if (mode === 'overview' && !overviewData && !waitingOverview) {
    requestOverview();
  } else if (mode === 'detail' && activeChapter !== undefined && !detailData && !waitingDetail) {
    requestDetail(activeChapter);
  }
  render();
  // 切回标签时恢复之前的滚动位置。
  v.scroll.scrollTop = mode === 'detail' ? detailScrollTop : overviewScrollTop;
}

function hide(pane: Pane): void {
  if (!view || host !== pane) {
    return;
  }
  if (mode === 'detail') {
    detailScrollTop = view.scroll.scrollTop;
  } else {
    overviewScrollTop = view.scroll.scrollTop;
  }
  setHidden(view.root, true);
}

// ---------------------------------------------------------------- DOM 外壳

function ensureView(): View {
  if (view) {
    return view;
  }
  const root = el('section', 'ldg hidden');
  root.setAttribute('aria-label', TITLE);
  const head = el('div', 'ldg-head');
  const notices = el('div', 'ldg-notices');
  const controls = el('div', 'ldg-controls');
  const scroll = el('div', 'ldg-scroll');
  scroll.addEventListener('scroll', () => {
    if (mode === 'detail') {
      detailScrollTop = scroll.scrollTop;
    } else {
      overviewScrollTop = scroll.scrollTop;
    }
  });
  root.append(head, notices, controls, scroll);
  onContextMenu(root, () => [{ label: '刷新', run: () => refreshCurrent() }]);
  view = { root, head, notices, controls, scroll };
  return view;
}

// ---------------------------------------------------------------- 工具函数

function kindLabel(kind: string): string {
  return KIND_ALIAS[kind] ?? kind;
}

function formatShortTime(at: string): string {
  const m = /^(\d{4})-(\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at);
  return m ? `${m[2]} ${m[3]}` : at;
}

function dirtyPaths(): Set<string> {
  const set = new Set<string>();
  for (const f of allOpenFiles()) {
    if (f.draft !== f.text) {
      set.add(f.path);
    }
  }
  return set;
}

function parseChapterBound(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function hasOverviewFilter(): boolean {
  return !!(filterFrom.trim() || filterTo.trim() || filterKind || filterStatus || filterVersion);
}

function clearOverviewFilters(): void {
  filterFrom = '';
  filterTo = '';
  filterKind = '';
  filterStatus = '';
  filterVersion = '';
  render();
}

function versionChip(state: LedgerVersionState): HTMLElement {
  return el('span', `ldg-ver ldg-ver-${state}`, VERSION_LABEL[state]);
}

function statusChip(status: string | undefined): HTMLElement | null {
  if (!status) {
    return null;
  }
  const cls =
    status === 'high' || status === 'fail' || status === 'error'
      ? 'ldg-status is-warn'
      : status === 'ok' || status === 'done' || status === 'pass'
        ? 'ldg-status is-ok'
        : 'ldg-status';
  return el('span', cls, status);
}

// ---------------------------------------------------------------- 主渲染

function render(): void {
  const v = ensureView();
  if (mode === 'detail') {
    renderDetail(v);
  } else {
    renderOverview(v);
  }
}

function renderNotices(): void {
  const v = ensureView();
  v.notices.replaceChildren();
  const dirty = dirtyPaths();

  if (mode === 'detail') {
    const d = detailData;
    const isDirty = !!d?.chapterPath && dirty.has(d.chapterPath);
    const basis = el(
      'div',
      `ldg-notice ${isDirty ? 'is-warn ldg-unsaved-notice' : 'is-muted ldg-basis-notice'}`,
      isDirty ? '有未保存的修改，当前结果按已保存的正文比对' : '与已保存的正文比对'
    );
    v.notices.appendChild(basis);

    if (d?.chapterPath && savedSinceLoad.has(d.chapterPath)) {
      v.notices.appendChild(savedNoticeBar());
    }
    if (d?.textError) {
      const bar = el('div', 'ldg-notice is-error ldg-text-error');
      bar.appendChild(el('span', 'ldg-notice-text', `正文读取失败（${d.textError}），版本关系暂时无法判断。`));
      const retry = el('button', 'chip-btn ldg-retry-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', () => refreshCurrent());
      bar.appendChild(retry);
      v.notices.appendChild(bar);
    }
    if (d?.error) {
      const bar = el('div', 'ldg-notice is-error ldg-file-error');
      bar.appendChild(el('span', 'ldg-notice-text', `履历读取失败：${d.error}`));
      const retry = el('button', 'chip-btn ldg-retry-btn', '重试');
      retry.type = 'button';
      retry.addEventListener('click', () => refreshCurrent());
      bar.appendChild(retry);
      v.notices.appendChild(bar);
    }
    if (d && d.bad.length > 0) {
      v.notices.appendChild(
        el(
          'div',
          'ldg-notice is-warn ldg-bad-notice',
          `履历文件第 ${d.bad.join('、')} 行格式无法识别，已跳过；其余记录正常显示。`
        )
      );
    }
  } else {
    const ov = overviewData;
    const anyDirty =
      dirty.size > 0 &&
      (!!ov?.chapters.some((c) => dirty.has(c.chapterPath)) || [...dirty].some((p) => p.endsWith('.txt')));
    const basis = el(
      'div',
      `ldg-notice ${anyDirty ? 'is-warn ldg-unsaved-notice' : 'is-muted ldg-basis-notice'}`,
      anyDirty ? '有未保存的修改，当前结果按已保存的正文比对' : '与已保存的正文比对'
    );
    v.notices.appendChild(basis);

    const anySaved =
      savedSinceLoad.size > 0 &&
      (!!ov?.chapters.some((c) => savedSinceLoad.has(c.chapterPath)) ||
        [...savedSinceLoad].some((p) => p.endsWith('.txt')));
    if (anySaved) {
      v.notices.appendChild(savedNoticeBar());
    }
  }
}

function savedNoticeBar(): HTMLElement {
  const bar = el('div', 'ldg-notice is-info ldg-saved-notice');
  bar.appendChild(el('span', 'ldg-notice-text', '正文已保存，请刷新比对'));
  const btn = el('button', 'chip-btn ldg-saved-refresh', '刷新');
  btn.type = 'button';
  btn.addEventListener('click', () => refreshCurrent());
  bar.appendChild(btn);
  return bar;
}

// ---------------------------------------------------------------- 全书总览

function renderOverview(v: View): void {
  const keepScroll = overviewScrollTop;
  v.root.dataset.mode = 'overview';
  v.head.replaceChildren();
  v.controls.replaceChildren();
  v.scroll.replaceChildren();

  v.head.appendChild(el('span', 'ldg-title', '全书履历'));
  v.head.appendChild(el('span', 'spacer'));

  const filterToggle = el('button', `chip-btn ldg-filter-toggle${mobileFiltersOpen ? ' is-open' : ''}`, '筛选');
  filterToggle.type = 'button';
  filterToggle.addEventListener('click', () => {
    mobileFiltersOpen = !mobileFiltersOpen;
    renderOverview(v);
  });
  v.head.appendChild(filterToggle);

  const refresh = el('button', 'chip-btn ldg-refresh', '刷新');
  refresh.type = 'button';
  refresh.title = '重新读取全书履历（不写盘、不调模型）';
  refresh.addEventListener('click', () => refreshCurrent());
  v.head.appendChild(refresh);

  renderNotices();

  if (!overviewData) {
    setHidden(v.controls, true);
    v.scroll.appendChild(
      el('p', 'hint ldg-empty', document.body.classList.contains('no-workspace') ? NO_WORKSPACE : '正在读取全书履历…')
    );
    return;
  }
  if (!overviewData.initialized) {
    setHidden(v.controls, true);
    v.scroll.appendChild(el('p', 'hint ldg-empty', '这个目录还不是小说工程，没有章节履历。'));
    return;
  }

  // 收集全书出现过的类型与（选定类型下的）结论。
  const allKinds = collectKinds(overviewData.chapters);
  if (filterKind && !allKinds.includes(filterKind)) {
    filterKind = '';
    filterStatus = '';
    filterVersion = '';
  }
  const kindStatuses = filterKind ? collectStatuses(overviewData.chapters, filterKind) : [];
  if (filterStatus && !kindStatuses.includes(filterStatus)) {
    filterStatus = '';
  }
  if (!filterKind) {
    filterStatus = '';
    filterVersion = '';
  }

  setHidden(v.controls, false);
  v.controls.appendChild(buildOverviewFilterBar(allKinds, kindStatuses));

  // 手机端收起筛选时，列表上方仍展示已选条件与「清空筛选」。
  const activeSummary = describeActiveFilters();
  if (activeSummary.length > 0) {
    const bar = el('div', 'ldg-active-filters');
    bar.appendChild(el('span', 'ldg-active-filters-text', `已选：${activeSummary.join(' · ')}`));
    const clear = el('button', 'chip-btn ldg-clear-active', '清空筛选');
    clear.type = 'button';
    clear.addEventListener('click', () => clearOverviewFilters());
    bar.appendChild(clear);
    v.controls.appendChild(bar);
  }

  // 过滤逻辑。
  const fromNo = parseChapterBound(filterFrom);
  const toNo = parseChapterBound(filterTo);
  const inRange = (no: number) => (fromNo === undefined || no >= fromNo) && (toNo === undefined || no <= toNo);

  const failedInRange = overviewData.chapters.filter((ch) => !!ch.error && inRange(ch.no));
  const allFailed = overviewData.chapters.filter((ch) => !!ch.error);
  const readable = overviewData.chapters.filter((ch) => !ch.error);
  const matched = readable.filter((ch) => matchesOverviewChapter(ch, inRange));

  // 统计行（按章去重）。
  const countText = hasOverviewFilter()
    ? `符合条件 ${matched.length} 章`
    : `共 ${overviewData.chapters.length} 章有履历`;
  const summaryRow = el('div', 'ldg-summary-row');
  summaryRow.appendChild(el('span', 'ldg-count', countText));
  v.scroll.appendChild(summaryRow);

  // 读取失败提示：筛选时仍提示有几章读取失败，单列章名、原因与重试入口。
  const failedToShow = hasOverviewFilter() ? (failedInRange.length > 0 ? failedInRange : allFailed) : failedInRange;
  if (failedToShow.length > 0) {
    const errBox = el('div', 'ldg-error-group');
    const errHead = el('div', 'ldg-error-group-head');
    errHead.appendChild(el('span', 'ldg-error-group-title', `有 ${failedToShow.length} 章履历读取失败`));
    const retryAll = el('button', 'chip-btn ldg-retry-btn', '重试');
    retryAll.type = 'button';
    retryAll.addEventListener('click', () => refreshCurrent());
    errHead.appendChild(retryAll);
    errBox.appendChild(errHead);
    for (const ch of failedToShow) {
      errBox.appendChild(buildFailedChapterRow(ch));
    }
    v.scroll.appendChild(errBox);
  }

  if (overviewData.chapters.length === 0) {
    v.scroll.appendChild(el('p', 'hint ldg-empty', '全书暂无履历'));
    return;
  }

  if (matched.length === 0) {
    if (hasOverviewFilter()) {
      const box = el('div', 'ldg-empty-box');
      box.appendChild(el('p', 'hint ldg-empty', '没有符合条件的章节'));
      const btn = el('button', 'chip-btn', '清空筛选');
      btn.type = 'button';
      btn.addEventListener('click', () => clearOverviewFilters());
      box.appendChild(btn);
      v.scroll.appendChild(box);
    }
    v.scroll.scrollTop = keepScroll;
    return;
  }

  const list = el('div', 'ldg-ov-list');
  for (const ch of matched) {
    list.appendChild(buildOverviewChapterCard(ch));
  }
  v.scroll.appendChild(list);
  v.scroll.scrollTop = keepScroll;
}

function buildOverviewFilterBar(allKinds: string[], kindStatuses: string[]): HTMLElement {
  const bar = el('div', `ldg-filters${mobileFiltersOpen ? ' is-open' : ''}`);

  // 章号范围（含首尾）
  const rangeWrap = el('div', 'ldg-filter-range');
  rangeWrap.appendChild(el('span', 'ldg-filter-label', '第'));
  const fromInput = el('input', 'ldg-input-no') as HTMLInputElement;
  fromInput.type = 'number';
  fromInput.min = '0';
  fromInput.placeholder = '起始';
  fromInput.value = filterFrom;
  fromInput.setAttribute('aria-label', '起始章号');
  fromInput.addEventListener('change', () => {
    filterFrom = fromInput.value;
    overviewScrollTop = 0;
    render();
  });
  rangeWrap.appendChild(fromInput);
  rangeWrap.appendChild(el('span', 'ldg-filter-label', '章 至 第'));
  const toInput = el('input', 'ldg-input-no') as HTMLInputElement;
  toInput.type = 'number';
  toInput.min = '0';
  toInput.placeholder = '结束';
  toInput.value = filterTo;
  toInput.setAttribute('aria-label', '结束章号');
  toInput.addEventListener('change', () => {
    filterTo = toInput.value;
    overviewScrollTop = 0;
    render();
  });
  rangeWrap.appendChild(toInput);
  rangeWrap.appendChild(el('span', 'ldg-filter-label', '章'));
  bar.appendChild(rangeWrap);

  // 类型下拉
  const kindSel = el('select', 'ldg-select ldg-filter-kind') as HTMLSelectElement;
  kindSel.setAttribute('aria-label', '筛选类型');
  const kindAll = el('option', undefined, '全部类型');
  kindAll.value = '';
  kindSel.appendChild(kindAll);
  for (const k of allKinds) {
    const opt = el('option', undefined, kindLabel(k));
    opt.value = k;
    kindSel.appendChild(opt);
  }
  kindSel.value = filterKind;
  kindSel.addEventListener('change', () => {
    filterKind = kindSel.value;
    if (!filterKind) {
      filterStatus = '';
      filterVersion = '';
    }
    overviewScrollTop = 0;
    render();
  });
  bar.appendChild(kindSel);

  // 结论下拉（选定类型后才可筛）
  const statusSel = el('select', 'ldg-select ldg-filter-status') as HTMLSelectElement;
  statusSel.setAttribute('aria-label', '筛选结论');
  statusSel.disabled = !filterKind;
  const stAll = el('option', undefined, '全部结论');
  stAll.value = '';
  statusSel.appendChild(stAll);
  for (const st of kindStatuses) {
    const opt = el('option', undefined, st);
    opt.value = st;
    statusSel.appendChild(opt);
  }
  statusSel.value = filterStatus;
  statusSel.addEventListener('change', () => {
    filterStatus = statusSel.value;
    overviewScrollTop = 0;
    render();
  });
  bar.appendChild(statusSel);

  // 版本关系下拉（选定类型后才可筛）
  const verSel = el('select', 'ldg-select ldg-filter-version') as HTMLSelectElement;
  verSel.setAttribute('aria-label', '筛选版本关系');
  verSel.disabled = !filterKind;
  const verOpts: Array<{ value: '' | LedgerVersionState; label: string }> = [
    { value: '', label: '全部版本关系' },
    { value: 'current', label: VERSION_LABEL.current },
    { value: 'changed', label: VERSION_LABEL.changed },
    { value: 'unknown', label: VERSION_LABEL.unknown },
  ];
  for (const o of verOpts) {
    const opt = el('option', undefined, o.label);
    opt.value = o.value;
    verSel.appendChild(opt);
  }
  verSel.value = filterVersion;
  verSel.addEventListener('change', () => {
    filterVersion = verSel.value as '' | LedgerVersionState;
    overviewScrollTop = 0;
    render();
  });
  bar.appendChild(verSel);

  const clearBtn = el('button', 'chip-btn ldg-filter-clear', '清空筛选');
  clearBtn.type = 'button';
  clearBtn.disabled = !hasOverviewFilter();
  clearBtn.addEventListener('click', () => clearOverviewFilters());
  bar.appendChild(clearBtn);

  return bar;
}

function describeActiveFilters(): string[] {
  const parts: string[] = [];
  const from = parseChapterBound(filterFrom);
  const to = parseChapterBound(filterTo);
  if (from !== undefined || to !== undefined) {
    parts.push(`第 ${from ?? 1}–${to ?? '末'} 章`);
  }
  if (filterKind) {
    parts.push(kindLabel(filterKind));
  }
  if (filterStatus) {
    parts.push(`结论 ${filterStatus}`);
  }
  if (filterVersion) {
    parts.push(VERSION_LABEL[filterVersion]);
  }
  return parts;
}

function collectKinds(chapters: readonly LedgerOverviewChapter[]): string[] {
  const seen = new Set<string>();
  for (const ch of chapters) {
    for (const item of ch.latest) {
      seen.add(item.kind);
    }
  }
  return [...seen];
}

function collectStatuses(chapters: readonly LedgerOverviewChapter[], kind: string): string[] {
  const seen = new Set<string>();
  for (const ch of chapters) {
    const item = ch.latest.find((x) => x.kind === kind);
    if (item?.status) {
      seen.add(item.status);
    }
  }
  return [...seen];
}

function matchesOverviewChapter(ch: LedgerOverviewChapter, inRange: (no: number) => boolean): boolean {
  if (!inRange(ch.no)) {
    return false;
  }
  if (!filterKind) {
    return true;
  }
  // 三个条件必须由该类的同一条最新记录满足。
  const item = ch.latest.find((x) => x.kind === filterKind);
  if (!item) {
    return false;
  }
  if (filterStatus && item.status !== filterStatus) {
    return false;
  }
  if (filterVersion && item.versionState !== filterVersion) {
    return false;
  }
  return true;
}

function buildOverviewChapterCard(ch: LedgerOverviewChapter): HTMLElement {
  const card = el('div', 'ldg-ov-card');
  card.dataset.chapter = String(ch.no);

  const head = el('div', 'ldg-ov-card-head');
  const titleBtn = el('button', 'ldg-chapter-link', `第 ${ch.no} 章${ch.title ? `  ${ch.title}` : ''}`);
  titleBtn.type = 'button';
  titleBtn.title = '查看该章履历详情';
  titleBtn.addEventListener('click', () => {
    switchToDetail(ch.no, true);
    render();
  });
  head.appendChild(titleBtn);

  if (ch.bad.length > 0) {
    head.appendChild(el('span', 'ldg-bad-badge', `坏行：第 ${ch.bad.join('、')} 行`));
  }
  card.appendChild(head);

  const items = filterKind ? ch.latest.filter((x) => x.kind === filterKind) : ch.latest;
  if (items.length > 0) {
    const rows = el('div', 'ldg-ov-rows');
    for (const item of items) {
      rows.appendChild(buildLatestRow(item, () => {
        switchToDetail(ch.no, true);
        render();
      }));
    }
    card.appendChild(rows);
  } else if (ch.bad.length > 0) {
    card.appendChild(el('div', 'ldg-ov-empty-note', '仅有无法识别的坏行，点击章名查看详情。'));
  }

  return card;
}

function buildFailedChapterRow(ch: LedgerOverviewChapter): HTMLElement {
  const row = el('div', 'ldg-failed-row');
  row.dataset.chapter = String(ch.no);
  const name = el('button', 'ldg-chapter-link', `第 ${ch.no} 章${ch.title ? `  ${ch.title}` : ''}`);
  name.type = 'button';
  name.addEventListener('click', () => {
    switchToDetail(ch.no, true);
    render();
  });
  row.appendChild(name);
  row.appendChild(el('span', 'ldg-failed-reason', ch.error ?? '读取失败'));
  const retry = el('button', 'chip-btn ldg-retry-btn', '重试');
  retry.type = 'button';
  retry.addEventListener('click', () => refreshCurrent());
  row.appendChild(retry);
  return row;
}

function buildLatestRow(item: LedgerLatestItem, onClick: () => void, selected = false): HTMLElement {
  const row = el('button', `ldg-latest-row${selected ? ' is-selected' : ''}`);
  row.type = 'button';
  row.dataset.kind = item.kind;
  row.addEventListener('click', onClick);

  const main = el('span', 'ldg-row-main');
  const kindEl = el('span', 'ldg-kind', kindLabel(item.kind));
  if (KIND_ALIAS[item.kind]) {
    kindEl.title = item.kind;
  }
  main.appendChild(kindEl);
  const st = statusChip(item.status);
  if (st) {
    main.appendChild(st);
  }
  main.appendChild(versionChip(item.versionState));

  const sub = el('span', 'ldg-row-sub');
  sub.appendChild(el('span', 'ldg-time', formatShortTime(item.at)));
  if (item.summary) {
    sub.appendChild(el('span', 'ldg-summary', item.summary));
  }

  row.append(main, sub);
  return row;
}

// ---------------------------------------------------------------- 单章详情

function renderDetail(v: View): void {
  const keepScroll = detailScrollTop;
  v.root.dataset.mode = 'detail';
  v.head.replaceChildren();
  v.controls.replaceChildren();
  setHidden(v.controls, true);
  v.scroll.replaceChildren();

  const back = el('button', 'chip-btn ldg-back-btn', '‹ 全书履历');
  back.type = 'button';
  back.addEventListener('click', () => switchToOverview());
  v.head.appendChild(back);

  const titleText = detailData
    ? `第 ${detailData.no} 章${detailData.title ? `  ${detailData.title}` : ''}`
    : activeChapter !== undefined
      ? `第 ${activeChapter} 章`
      : TITLE;
  v.head.appendChild(el('span', 'ldg-title ldg-detail-title', titleText));
  v.head.appendChild(el('span', 'spacer'));

  if (detailData?.chapterPath && !detailData.notFound) {
    const openBtn = el('button', 'chip-btn ldg-open-chapter', '打开正文');
    openBtn.type = 'button';
    openBtn.title = '只打开该章已有的正文文件';
    openBtn.addEventListener('click', () => {
      if (detailData?.chapterPath) {
        post({ type: 'openEditor', path: detailData.chapterPath, pane: host?.id ?? 'main' });
      }
    });
    v.head.appendChild(openBtn);
  }

  const refresh = el('button', 'chip-btn ldg-refresh', '刷新');
  refresh.type = 'button';
  refresh.title = '重新读取该章履历与已保存正文（不写盘、不调模型）';
  refresh.addEventListener('click', () => refreshCurrent());
  v.head.appendChild(refresh);

  renderNotices();

  if (!detailData) {
    v.scroll.appendChild(
      el('p', 'hint ldg-empty', document.body.classList.contains('no-workspace') ? NO_WORKSPACE : '正在读取本章履历…')
    );
    return;
  }
  if (!detailData.initialized) {
    v.scroll.appendChild(el('p', 'hint ldg-empty', '这个目录还不是小说工程，没有章节履历。'));
    return;
  }
  if (detailData.notFound) {
    v.scroll.appendChild(el('p', 'hint ldg-empty', `未找到第 ${detailData.no} 章的正文文件。`));
    return;
  }

  if (detailData.events.length === 0) {
    if (!detailData.error) {
      v.scroll.appendChild(el('p', 'hint ldg-empty', '本章暂无履历'));
    }
    return;
  }

  // 每类最新记录
  const latestSec = el('div', 'ldg-section');
  latestSec.appendChild(el('div', 'ldg-section-title', '每类最新记录'));
  const latestList = el('div', 'ldg-latest-list');
  for (const item of detailData.latest) {
    latestList.appendChild(
      buildLatestRow(
        item,
        () => {
          detailKind = detailKind === item.kind ? '' : item.kind;
          detailShown = PAGE_SIZE;
          render();
        },
        detailKind === item.kind
      )
    );
  }
  latestSec.appendChild(latestList);
  v.scroll.appendChild(latestSec);

  // 全部记录
  const allSec = el('div', 'ldg-section');
  const allHead = el('div', 'ldg-section-head');
  allHead.appendChild(el('div', 'ldg-section-title', '全部记录'));

  const detailKinds = [...new Set(detailData.events.map((e) => e.kind))];
  if (detailKind && !detailKinds.includes(detailKind)) {
    detailKind = '';
  }
  const kindSel = el('select', 'ldg-select ldg-detail-kind') as HTMLSelectElement;
  kindSel.setAttribute('aria-label', '按类型筛选本章记录');
  const allOpt = el('option', undefined, '全部类型');
  allOpt.value = '';
  kindSel.appendChild(allOpt);
  for (const k of detailKinds) {
    const opt = el('option', undefined, kindLabel(k));
    opt.value = k;
    kindSel.appendChild(opt);
  }
  kindSel.value = detailKind;
  kindSel.addEventListener('change', () => {
    detailKind = kindSel.value;
    detailShown = PAGE_SIZE;
    render();
  });
  allHead.appendChild(kindSel);
  allSec.appendChild(allHead);

  const filtered = detailKind ? detailData.events.filter((e) => e.kind === detailKind) : detailData.events;
  const shown = filtered.slice(0, detailShown);
  const eventsList = el('div', 'ldg-events-list');
  for (const ev of shown) {
    eventsList.appendChild(buildEventCard(ev));
  }
  allSec.appendChild(eventsList);

  if (shown.length < filtered.length) {
    const remain = filtered.length - shown.length;
    const moreWrap = el('div', 'ldg-more-wrap');
    const moreBtn = el('button', 'chip-btn ldg-load-more', `加载更早记录（剩余 ${remain} 条）`);
    moreBtn.type = 'button';
    moreBtn.addEventListener('click', () => {
      detailScrollTop = v.scroll.scrollTop;
      detailShown += PAGE_SIZE;
      render();
    });
    moreWrap.appendChild(moreBtn);
    allSec.appendChild(moreWrap);
  }

  v.scroll.appendChild(allSec);
  v.scroll.scrollTop = keepScroll;
}

function buildEventCard(ev: LedgerEventView): HTMLElement {
  const open = expandedEvents.has(ev.index);
  const card = el('div', `ldg-event${open ? ' is-open' : ''}`);
  card.dataset.index = String(ev.index);

  const head = el('button', 'ldg-event-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  head.addEventListener('click', () => {
    if (expandedEvents.has(ev.index)) {
      expandedEvents.delete(ev.index);
    } else {
      expandedEvents.add(ev.index);
    }
    card.replaceWith(buildEventCard(ev));
  });

  const caret = el('span', 'ldg-caret', open ? '▾' : '▸');
  const main = el('span', 'ldg-row-main');
  const kindEl = el('span', 'ldg-kind', kindLabel(ev.kind));
  if (KIND_ALIAS[ev.kind]) {
    kindEl.title = ev.kind;
  }
  main.appendChild(kindEl);
  const st = statusChip(ev.status);
  if (st) {
    main.appendChild(st);
  }
  main.appendChild(versionChip(ev.versionState));

  const sub = el('span', 'ldg-row-sub');
  sub.appendChild(el('span', 'ldg-time', formatShortTime(ev.at)));
  if (ev.summary) {
    sub.appendChild(el('span', 'ldg-summary', ev.summary));
  }

  head.append(caret, main, sub);
  card.appendChild(head);

  if (open) {
    const body = el('div', 'ldg-event-body');
    appendDetailField(body, '完整时间', ev.at);
    if (ev.summary !== undefined && ev.summary !== '') {
      appendDetailField(body, '摘要', ev.summary);
    }
    if (ev.by !== undefined && ev.by !== '') {
      appendDetailField(body, '记录者', ev.by);
    }
    if (ev.chars !== undefined) {
      appendDetailField(body, '当时字数', `${ev.chars} 字`);
    }
    if (ev.textHash !== undefined && ev.textHash !== '') {
      appendDetailField(body, '正文指纹', ev.textHash, true);
    }
    if (ev.run !== undefined && ev.run !== '') {
      appendDetailField(body, '外部留底编号', ev.run, true);
    }
    if (ev.data !== undefined) {
      const row = el('div', 'ldg-field ldg-field-block');
      row.appendChild(el('span', 'ldg-field-label', '附加数据'));
      const pre = el('pre', 'ldg-field-pre', JSON.stringify(ev.data, null, 2));
      row.appendChild(pre);
      body.appendChild(row);
    }
    card.appendChild(body);
  }

  return card;
}

function appendDetailField(parent: HTMLElement, label: string, value: string, mono = false): void {
  const row = el('div', 'ldg-field');
  row.appendChild(el('span', 'ldg-field-label', label));
  row.appendChild(el('span', `ldg-field-value${mono ? ' is-mono' : ''}`, value));
  parent.appendChild(row);
}
