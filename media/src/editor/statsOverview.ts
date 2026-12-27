/**
 * 编辑区「写作统计」只读特殊标签（GH-13 / 评审稿 C4）：
 *
 * - **分开呈现两套口径**，绝不混算：
 *   1. **稿件篇幅**（全书、分卷与章节）：沿用编辑器字数口径（中文按字、英文按词、不含标点空白与 `.md` 首行 `# 标题`），
 *      已打开在编辑区里的章节实时取编辑区字数；未分卷章节单独归入「未分卷」组；空章（有正文文件但 0 字）与仅细纲准确统计。
 *   2. **每日实际码字趋势**：沿用 `writingStats.ts` 实际输入口径（亲手打字 / 输入法上屏 / 名词补全，退格倒扣；粘贴、排版、
 *      替换、恢复与磁盘同步不算），明确标明统计起点与设备范围，缺记录日期标为「未记录」，绝不按稿件修改时间补算。
 * - **自选写作目标**：每日码字目标与全书字数目标均可选；设置后显示进度条与达成状态，未设目标时只显示已有数据。
 * - **不对应文件的特殊标签**（同 `chapterLedger.ts`）：挂在编辑区 `.ed-stage` 上，桌面与手机均自适应；所有用户文本一律 `textContent`。
 */
import { el } from '../dom';
import { toast } from '../globals';
import type { InMessage } from '../protocol';
import { chapterIndex } from './chapterIndex';
import { revealEditor } from './shell';
import { dailySnapshot, flushDaily, readWritingGoals, saveWritingGoals } from './statsDaily';
import { panes, paneWithSpecial, registerSpecialTab } from './store';
import type { Pane } from './store';
import {
  DAILY_KEEP,
  IDLE_MS,
  buildDailyTrend,
  formatDuration,
  goalProgress,
  normalizeGoalInput,
  signedWords,
  speedPerHour,
  summarizeManuscript,
} from './writingStats';
import type {
  ChapterStatsRow,
  DailyTrend,
  DailyTrendDay,
  GoalProgress,
  ManuscriptChapterInput,
  ManuscriptSummary,
  VolumeStats,
  WritingGoals,
} from './writingStats';
import { groupDigits } from './words';

/** 特殊标签 id。 */
export const WRITING_STATS_TAB = 'writing-stats';

const TITLE = '写作统计';
const TAB_TIP = '写作统计：分开查看全书/分卷/章节稿件篇幅、每日实际码字趋势与自选写作目标。';
const RANGE_OPTIONS = [7, 14, 30] as const;
type RangeDays = (typeof RANGE_OPTIONS)[number];

export interface StatsOverviewDeps {
  openFileWords: (path: string) => { words: number; dirty: boolean } | undefined;
  session: () => { startedAt: number; words: number; ms: number };
  restartSession: () => void;
}

let post: (msg: InMessage) => void = () => {};
let deps: StatsOverviewDeps = {
  openFileWords: () => undefined,
  session: () => ({ startedAt: Date.now(), words: 0, ms: 0 }),
  restartSession: () => {},
};

let root: HTMLElement | undefined;
let host: Pane | undefined;
let rangeDays: RangeDays = 7;
let goalFormOpen = false;
let goalError = '';
let draftDaily = '';
let draftBook = '';
const collapsedVolumes = new Set<string>();

// ---------------------------------------------------------------- 安装与入口

export function installStatsOverview(postMessage: (msg: InMessage) => void, hooks: StatsOverviewDeps): void {
  post = postMessage;
  deps = hooks;

  registerSpecialTab({
    id: WRITING_STATS_TAB,
    label: () => ({ title: TITLE, tip: TAB_TIP }),
    show,
    hide,
    menu: () => [
      { label: '刷新', run: () => refreshStatsOverview() },
      { label: '重新开始计时', run: () => deps.restartSession() },
    ],
  });

  window.addEventListener('nf-workspace-reset', () => {
    collapsedVolumes.clear();
    goalFormOpen = false;
    goalError = '';
    refreshStatsOverview();
  });
}

export function openStatsOverview(): void {
  const pane = paneWithSpecial(WRITING_STATS_TAB) ?? panes.main;
  if (!pane) {
    return;
  }
  pane.openSpecial(WRITING_STATS_TAB);
  revealEditor();
  refreshStatsOverview();
}

export function refreshStatsOverview(): void {
  if (!host || !root) {
    return;
  }
  render();
}

function show(pane: Pane): void {
  const stage = pane.root.querySelector<HTMLElement>('.ed-stage');
  if (!stage) {
    return;
  }
  if (!root) {
    root = el('div', 'ed-stats-view');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', TITLE);
  }
  if (root.parentElement !== stage) {
    stage.appendChild(root);
  }
  host = pane;
  root.classList.remove('hidden');
  render();
}

function hide(): void {
  root?.classList.add('hidden');
  host = undefined;
}

// ---------------------------------------------------------------- 数据汇总

function buildManuscript(): ManuscriptSummary {
  const entries: ManuscriptChapterInput[] = chapterIndex().map((entry) => {
    const live = entry.chapterPath ? deps.openFileWords(entry.chapterPath) : undefined;
    return {
      no: entry.no,
      label: entry.label,
      title: entry.title,
      volume: entry.volume ?? '',
      chapterPath: entry.chapterPath,
      plotPath: entry.plotPath,
      plotExists: entry.plotExists,
      wordCount: live ? live.words : entry.wordCount,
      targetWords: entry.targetWords,
      liveEdited: !!live?.dirty,
    };
  });
  return summarizeManuscript(entries);
}

// ---------------------------------------------------------------- 渲染

function render(): void {
  if (!root) {
    return;
  }
  const now = Date.now();
  const manuscript = buildManuscript();
  const daily = dailySnapshot();
  const goals = readWritingGoals();
  const trend = buildDailyTrend(daily, now, rangeDays, goals.dailyWords);
  const sess = deps.session();

  const wrap = el('div', 'ed-stats-view-inner');
  wrap.append(
    buildHeader(goals),
    ...(goalFormOpen ? [buildGoalForm(goals)] : []),
    buildManuscriptSection(manuscript, goals),
    buildTrendSection(trend, daily.persisted, goals, sess)
  );
  root.replaceChildren(wrap);
}

function buildHeader(goals: WritingGoals): HTMLElement {
  const head = el('div', 'ed-sv-head');
  const titles = el('div', 'ed-sv-head-titles');
  titles.append(
    el('h2', 'ed-sv-title', '写作统计'),
    el('div', 'ed-sv-sub', '稿件篇幅与每日实际码字分开统计，互不混算。')
  );

  const actions = el('div', 'ed-sv-head-actions');
  const hasGoal = goals.dailyWords !== undefined || goals.bookWords !== undefined;
  const goalBtn = el('button', 'chip-btn ed-sv-goal-btn', hasGoal ? '调整写作目标' : '设置写作目标');
  goalBtn.type = 'button';
  goalBtn.setAttribute('aria-expanded', String(goalFormOpen));
  goalBtn.addEventListener('click', () => {
    if (!goalFormOpen) {
      draftDaily = goals.dailyWords ? String(goals.dailyWords) : '';
      draftBook = goals.bookWords ? String(goals.bookWords) : '';
      goalError = '';
      goalFormOpen = true;
    } else {
      goalFormOpen = false;
      goalError = '';
    }
    render();
  });

  const refreshBtn = el('button', 'chip-btn ed-sv-refresh-btn', '刷新');
  refreshBtn.type = 'button';
  refreshBtn.addEventListener('click', () => {
    flushDaily();
    render();
  });

  actions.append(goalBtn, refreshBtn);
  head.append(titles, actions);
  return head;
}

function buildGoalForm(goals: WritingGoals): HTMLElement {
  const form = el('form', 'ed-sv-goal-form');
  form.setAttribute('aria-label', '自选写作目标');

  const grid = el('div', 'ed-sv-goal-grid');

  const dailyField = el('label', 'ed-sv-field');
  dailyField.appendChild(el('span', 'ed-sv-field-label', '每日实际码字目标（字，留空不设）'));
  const dailyInput = el('input', 'ed-sv-input');
  dailyInput.type = 'text';
  dailyInput.inputMode = 'numeric';
  dailyInput.name = 'dailyWords';
  dailyInput.placeholder = '例如 3000';
  dailyInput.value = draftDaily;
  dailyInput.addEventListener('input', () => {
    draftDaily = dailyInput.value;
  });
  dailyField.appendChild(dailyInput);

  const bookField = el('label', 'ed-sv-field');
  bookField.appendChild(el('span', 'ed-sv-field-label', '全书稿件字数目标（字，留空不设）'));
  const bookInput = el('input', 'ed-sv-input');
  bookInput.type = 'text';
  bookInput.inputMode = 'numeric';
  bookInput.name = 'bookWords';
  bookInput.placeholder = '例如 100000';
  bookInput.value = draftBook;
  bookInput.addEventListener('input', () => {
    draftBook = bookInput.value;
  });
  bookField.appendChild(bookInput);

  grid.append(dailyField, bookField);
  form.appendChild(grid);

  if (goalError) {
    form.appendChild(el('div', 'ed-sv-goal-error', goalError));
  }

  const foot = el('div', 'ed-sv-goal-actions');
  const saveBtn = el('button', 'chip-btn primary ed-sv-goal-save', '保存目标');
  saveBtn.type = 'submit';

  const clearBtn = el('button', 'chip-btn ed-sv-goal-clear', '清除目标');
  clearBtn.type = 'button';
  clearBtn.disabled = goals.dailyWords === undefined && goals.bookWords === undefined && !draftDaily && !draftBook;
  clearBtn.addEventListener('click', () => {
    saveWritingGoals({});
    draftDaily = '';
    draftBook = '';
    goalError = '';
    goalFormOpen = false;
    toast('已清除自选写作目标。');
    render();
  });

  const cancelBtn = el('button', 'chip-btn ed-sv-goal-cancel', '取消');
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', () => {
    goalFormOpen = false;
    goalError = '';
    render();
  });

  foot.append(saveBtn, clearBtn, cancelBtn);
  form.append(
    foot,
    el('div', 'ed-sv-note', '目标按工程保存在当前浏览器中，不写入工程文件；未设目标时只展示已有数据。')
  );

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = normalizeGoalInput(dailyInput.value);
    if (d.error) {
      goalError = `每日目标：${d.error}`;
      render();
      return;
    }
    const b = normalizeGoalInput(bookInput.value);
    if (b.error) {
      goalError = `全书目标：${b.error}`;
      render();
      return;
    }
    saveWritingGoals({ dailyWords: d.value, bookWords: b.value });
    goalError = '';
    goalFormOpen = false;
    toast(d.value || b.value ? '写作目标已更新。' : '已清除自选写作目标。');
    render();
  });

  return form;
}

// ---------------------------------------------------------------- 一、稿件篇幅

function buildManuscriptSection(ms: ManuscriptSummary, goals: WritingGoals): HTMLElement {
  const sec = el('section', 'ed-sv-section ed-sv-manuscript');
  sec.setAttribute('aria-label', '稿件篇幅');

  const top = el('div', 'ed-sv-sec-head');
  top.append(
    el('h3', 'ed-sv-sec-title', '稿件篇幅（全书 · 分卷 · 章节）'),
    el('span', 'ed-sv-sec-badge', '现存正文口径')
  );
  sec.append(
    top,
    el(
      'div',
      'ed-sv-scope',
      '沿用编辑器字数口径（中文按字、英文按词，不含标点空白与 Markdown 首行「# 标题」）；编辑区里未保存的正文改动会实时计入。'
    )
  );

  const bookGoal = goalProgress(ms.totalWords, goals.bookWords);
  const kpis = el('div', 'ed-sv-kpis');
  kpis.append(
    buildKpiCard('全书总字数', `${groupDigits(ms.totalWords)} 字`, bookGoal ? `${bookGoal.count} · ${bookGoal.rest}` : '当前全书正文合计', bookGoal),
    buildKpiCard('章节统计', `共 ${ms.chapterCount} 章`, chapterCountDetail(ms)),
    buildKpiCard('分卷归组', volumeCountHeadline(ms), ms.hasUnvolumed ? '未分卷章节已单独归入「未分卷」组' : '全部章节已归入分卷'),
    buildKpiCard('已写章均', ms.avgWrittenWords !== undefined ? `${groupDigits(ms.avgWrittenWords)} 字` : '—', ms.writtenCount > 0 ? `按 ${ms.writtenCount} 个已写章平均` : '暂无已写正文')
  );
  sec.appendChild(kpis);

  if (ms.chapterCount === 0) {
    sec.appendChild(el('div', 'ed-sv-empty', '当前工程还没有章节或细纲。新建章节后，这里会按分卷与章节列出篇幅。'));
    return sec;
  }

  const list = el('div', 'ed-sv-volumes');
  for (const vol of ms.volumes) {
    list.appendChild(buildVolumeBlock(vol));
  }
  sec.appendChild(list);
  return sec;
}

function chapterCountDetail(ms: ManuscriptSummary): string {
  const parts = [`已写 ${ms.writtenCount}`, `空章 ${ms.emptyChapterCount}`];
  if (ms.plotOnlyCount > 0) {
    parts.push(`仅细纲 ${ms.plotOnlyCount}`);
  }
  return parts.join(' · ');
}

function volumeCountHeadline(ms: ManuscriptSummary): string {
  if (ms.namedVolumeCount === 0 && ms.hasUnvolumed) {
    return '未分卷';
  }
  if (ms.namedVolumeCount > 0 && ms.hasUnvolumed) {
    return `${ms.namedVolumeCount} 卷 + 未分卷`;
  }
  return `${ms.namedVolumeCount} 卷`;
}

function buildKpiCard(label: string, value: string, sub: string, goal?: GoalProgress): HTMLElement {
  const card = el('div', 'ed-sv-kpi');
  card.append(
    el('div', 'ed-sv-kpi-label', label),
    el('div', 'ed-sv-kpi-value', value),
    el('div', 'ed-sv-kpi-sub', sub)
  );
  if (goal) {
    card.appendChild(buildGoalBar(goal));
  }
  return card;
}

function buildGoalBar(goal: GoalProgress): HTMLElement {
  const wrap = el('div', 'ed-sv-goal-wrap');
  const bar = el('div', 'ed-stats-bar');
  bar.classList.toggle('enough', goal.enough);
  bar.classList.toggle('over', goal.over);
  const fill = el('div', 'ed-stats-fill');
  const pct = Math.round(goal.ratio * 100);
  fill.style.width = `${Math.min(100, pct)}%`;
  bar.appendChild(fill);
  wrap.append(bar, el('span', 'ed-sv-goal-pct', `${pct}%`));
  return wrap;
}

function buildVolumeBlock(vol: VolumeStats): HTMLElement {
  const collapsed = collapsedVolumes.has(vol.key);
  const box = el('div', `ed-sv-vol${vol.unvolumed ? ' is-unvolumed' : ''}`);
  box.dataset.volume = vol.key;

  const head = el('button', 'ed-sv-vol-head');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(!collapsed));
  head.addEventListener('click', () => {
    if (collapsedVolumes.has(vol.key)) {
      collapsedVolumes.delete(vol.key);
    } else {
      collapsedVolumes.add(vol.key);
    }
    render();
  });

  const left = el('div', 'ed-sv-vol-left');
  left.append(
    el('span', 'ed-sv-vol-chev', collapsed ? '▸' : '▾'),
    el('span', 'ed-sv-vol-name', vol.label),
    el('span', 'ed-sv-vol-span', vol.from === vol.to ? `第 ${vol.from} 章` : `第 ${vol.from}–${vol.to} 章`)
  );

  const metaParts = [`共 ${vol.chapterCount} 章`, `已写 ${vol.writtenCount}`, `空章 ${vol.emptyChapterCount}`];
  if (vol.plotOnlyCount > 0) {
    metaParts.push(`仅细纲 ${vol.plotOnlyCount}`);
  }
  const right = el('div', 'ed-sv-vol-right');
  const pct = Math.round(vol.share * 100);
  right.append(
    el('span', 'ed-sv-vol-meta', metaParts.join(' · ')),
    el('span', 'ed-sv-vol-words', `${groupDigits(vol.words)} 字`),
    el('span', 'ed-sv-vol-share', `${pct}%`)
  );
  head.append(left, right);

  const shareBar = el('div', 'ed-sv-vol-bar');
  const shareFill = el('div', 'ed-sv-vol-fill');
  shareFill.style.width = `${pct}%`;
  shareBar.appendChild(shareFill);

  box.append(head, shareBar);

  if (!collapsed) {
    const chList = el('div', 'ed-sv-ch-list');
    for (const ch of vol.chapters) {
      chList.appendChild(buildChapterRow(ch));
    }
    box.appendChild(chList);
  }
  return box;
}

function buildChapterRow(ch: ChapterStatsRow): HTMLElement {
  const row = el('div', `ed-sv-ch-row is-${ch.kind}`);
  row.dataset.chapterNo = String(ch.no);

  const nameBtn = el('button', 'ed-sv-ch-name', ch.label);
  nameBtn.type = 'button';
  nameBtn.disabled = !ch.openPath;
  if (ch.openPath) {
    nameBtn.title = `打开 ${ch.openPath}`;
    nameBtn.addEventListener('click', () => {
      post({ type: 'openEditor', path: ch.openPath, pane: 'main' });
    });
  }

  const tags = el('div', 'ed-sv-ch-tags');
  if (ch.kind === 'empty') {
    tags.appendChild(el('span', 'ed-sv-pill is-empty', '空章'));
  } else if (ch.kind === 'plotOnly') {
    tags.appendChild(el('span', 'ed-sv-pill is-plot', '仅细纲'));
  }
  if (ch.liveEdited) {
    tags.appendChild(el('span', 'ed-sv-pill is-live', '编辑中'));
  }

  const nums = el('div', 'ed-sv-ch-nums');
  nums.appendChild(el('span', 'ed-sv-ch-words', `${groupDigits(ch.wordCount)} 字`));
  if (ch.goal) {
    nums.appendChild(el('span', 'ed-sv-ch-target', `/ ${groupDigits(ch.goal.target)}`));
  }

  row.append(nameBtn, tags, nums);
  return row;
}

// ---------------------------------------------------------------- 二、每日实际码字趋势

function buildTrendSection(
  trend: DailyTrend,
  persisted: boolean,
  goals: WritingGoals,
  sess: { startedAt: number; words: number; ms: number }
): HTMLElement {
  const sec = el('section', 'ed-sv-section ed-sv-trend');
  sec.setAttribute('aria-label', '每日实际码字趋势');

  const top = el('div', 'ed-sv-sec-head');
  top.append(
    el('h3', 'ed-sv-sec-title', '每日实际码字趋势'),
    el('span', 'ed-sv-sec-badge', '实际输入口径')
  );

  const ranges = el('div', 'ed-sv-ranges');
  ranges.setAttribute('role', 'group');
  ranges.setAttribute('aria-label', '趋势时间范围');
  for (const r of RANGE_OPTIONS) {
    const btn = el('button', `chip-btn ed-sv-range-btn${rangeDays === r ? ' active' : ''}`, `近 ${r} 天`);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(rangeDays === r));
    btn.addEventListener('click', () => {
      rangeDays = r;
      render();
    });
    ranges.appendChild(btn);
  }
  top.appendChild(ranges);
  sec.appendChild(top);

  // 统计起点、设备范围与口径说明（缺记录日期绝不按稿件修改时间补算）
  const scopeBox = el('div', 'ed-sv-scope-box');
  const sinceText = trend.since
    ? `统计起点：${trend.since}（保留最近 ${DAILY_KEEP} 天每日明细）`
    : '统计起点：尚未开始记录（在本浏览器编辑区动笔后自动起算）';
  const deviceText = persisted
    ? '设备范围：仅当前浏览器 / 当前设备 · 当前工程（多窗口累加不重复计数，不跨设备同步，不写入工程文件）'
    : '设备范围：仅当前页面内存（浏览器无法持久保存或未打开工程，刷新后不保留）';
  scopeBox.append(
    el('div', 'ed-sv-scope-line', sinceText),
    el('div', 'ed-sv-scope-line', deviceText),
    el(
      'div',
      'ed-sv-scope-line',
      `码字口径：只算在编辑区亲手输入的净字数（输入法上屏与名词补全计入，退格倒扣；粘贴、排版、替换、恢复与磁盘同步不计；停笔超过 ${IDLE_MS / 60_000} 分钟不计时）。缺记录日期标为「未记录」，不按稿件修改时间补算。`
    )
  );
  sec.appendChild(scopeBox);

  const todayDay = trend.days[trend.days.length - 1];
  const todayWords = todayDay?.recorded ? (todayDay.words ?? 0) : 0;
  const todayMs = todayDay?.recorded ? (todayDay.ms ?? 0) : 0;
  const dailyGoal = goalProgress(todayWords, goals.dailyWords);

  const kpis = el('div', 'ed-sv-kpis');
  kpis.append(
    buildKpiCard(
      '今日实际码字',
      `${groupDigits(todayWords)} 字`,
      dailyGoal
        ? `${dailyGoal.count} · ${dailyGoal.rest}`
        : todayDay?.recorded
          ? `写了 ${formatDuration(todayMs)} · ${speedLabel(todayWords, todayMs)}`
          : '今天尚未动笔',
      dailyGoal
    ),
    buildKpiCard(
      `近 ${trend.rangeDays} 天合计`,
      `${signedWords(trend.totalWords)} 字`,
      `有记录 ${trend.recordedDays} 天 · 未记录 ${trend.missingDays} 天`
    ),
    buildKpiCard(
      '有记录日均',
      trend.avgRecordedWords !== undefined ? `${groupDigits(trend.avgRecordedWords)} 字` : '—',
      goals.dailyWords ? `达标 ${trend.metGoalDays} / ${trend.recordedDays} 天` : `累计时长 ${formatDuration(trend.totalMs)}`
    ),
    buildSessionCard(sess)
  );
  sec.appendChild(kpis);

  sec.appendChild(buildTrendChart(trend, goals.dailyWords));
  sec.appendChild(buildTrendTable(trend, goals.dailyWords));
  return sec;
}

function buildSessionCard(sess: { startedAt: number; words: number; ms: number }): HTMLElement {
  const card = el('div', 'ed-sv-kpi');
  const head = el('div', 'ed-sv-kpi-head');
  head.appendChild(el('span', 'ed-sv-kpi-label', '本次码字'));
  const restart = el('button', 'ed-sv-link-btn', '重新计时');
  restart.type = 'button';
  restart.addEventListener('click', () => deps.restartSession());
  head.appendChild(restart);
  card.append(
    head,
    el('div', 'ed-sv-kpi-value', `${signedWords(sess.words)} 字`),
    el('div', 'ed-sv-kpi-sub', `写了 ${formatDuration(sess.ms)} · ${speedLabel(sess.words, sess.ms)}`)
  );
  return card;
}

function buildTrendChart(trend: DailyTrend, dailyGoal?: number): HTMLElement {
  const wrap = el('div', 'ed-sv-chart-wrap');
  const chart = el('div', 'ed-sv-chart');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', `近 ${trend.rangeDays} 天每日实际码字柱状图`);

  const scaleMax = Math.max(1, trend.maxAbsWords);
  if (dailyGoal && dailyGoal > 0) {
    const line = el('div', 'ed-sv-goal-line');
    const bottomPct = Math.min(100, Math.round((dailyGoal / scaleMax) * 100));
    line.style.bottom = `${bottomPct}%`;
    line.appendChild(el('span', 'ed-sv-goal-line-label', `目标 ${groupDigits(dailyGoal)}`));
    chart.appendChild(line);
  }

  const bars = el('div', 'ed-sv-bars');
  for (const day of trend.days) {
    bars.appendChild(buildBarCol(day, scaleMax));
  }
  chart.appendChild(bars);
  wrap.appendChild(chart);
  return wrap;
}

function buildBarCol(day: DailyTrendDay, scaleMax: number): HTMLElement {
  const col = el('div', `ed-sv-bar-col${day.isToday ? ' is-today' : ''}${day.recorded ? '' : ' is-missing'}`);
  col.dataset.date = day.date;
  col.title = day.recorded
    ? `${day.date}：${signedWords(day.words ?? 0)} 字，${formatDuration(day.ms ?? 0)}`
    : `${day.date}：未记录（不按稿件修改时间补算）`;

  const slot = el('div', 'ed-sv-bar-slot');
  if (day.recorded) {
    const val = day.words ?? 0;
    const h = val === 0 ? 4 : Math.max(6, Math.round((Math.abs(val) / scaleMax) * 100));
    const bar = el('div', `ed-sv-bar${val < 0 ? ' is-neg' : ''}${day.metGoal ? ' is-met' : ''}`);
    bar.style.height = `${Math.min(100, h)}%`;
    slot.appendChild(bar);
  } else {
    slot.appendChild(el('div', 'ed-sv-bar-empty'));
  }

  const label = el('div', 'ed-sv-bar-label', day.isToday ? '今天' : day.shortLabel);
  col.append(slot, label);
  return col;
}

function buildTrendTable(trend: DailyTrend, dailyGoal?: number): HTMLElement {
  const box = el('div', 'ed-sv-daily-list');
  const head = el('div', 'ed-sv-daily-row is-head');
  head.append(
    el('span', 'ed-sv-d-date', '日期'),
    el('span', 'ed-sv-d-words', '实际输入'),
    el('span', 'ed-sv-d-time', '时长'),
    el('span', 'ed-sv-d-speed', '速度')
  );
  if (dailyGoal) {
    head.appendChild(el('span', 'ed-sv-d-goal', '目标'));
  }
  box.appendChild(head);

  // 倒序展示（最新一天在最上面），方便核对今天与最近几天
  for (const day of [...trend.days].reverse()) {
    const row = el('div', `ed-sv-daily-row${day.isToday ? ' is-today' : ''}${day.recorded ? '' : ' is-missing'}`);
    row.dataset.date = day.date;
    const dateText = day.isToday ? `${day.date}（今天）` : day.date;
    row.append(
      el('span', 'ed-sv-d-date', dateText),
      el('span', 'ed-sv-d-words', day.recorded ? `${signedWords(day.words ?? 0)} 字` : '未记录'),
      el('span', 'ed-sv-d-time', day.recorded ? formatDuration(day.ms ?? 0) : '—'),
      el('span', 'ed-sv-d-speed', day.recorded ? speedLabel(day.words ?? 0, day.ms ?? 0) : '—')
    );
    if (dailyGoal) {
      const goalText = !day.recorded
        ? '—'
        : day.metGoal
          ? '已达成'
          : `${Math.max(0, Math.round(((day.words ?? 0) / dailyGoal) * 100))}%`;
      const cell = el('span', `ed-sv-d-goal${day.metGoal ? ' is-met' : ''}`, goalText);
      row.appendChild(cell);
    }
    box.appendChild(row);
  }
  return box;
}

function speedLabel(words: number, ms: number): string {
  const speed = speedPerHour(words, ms);
  return speed === undefined ? '—' : `${groupDigits(speed)} 字/时`;
}
