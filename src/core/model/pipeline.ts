/**
 * 章节状态与共用领域模型（零 import 纯函数，前端直接打包）。
 *
 * Wave 3 瘦身后不再维护四阶段 / 四能力 / 全书状态机 / 命令表 / 规划调用估算；
 * 只保留章节状态推导（未写 / 待同步 / 已同步）、写法（write / continue / rewrite）、
 * 目标标识、章名格式化、整理类调用次数估算与叙事线/节奏提醒文案。
 */

// ---------------------------------------------------------------- 架构文档名

export type SettingDoc = 'config' | 'premise' | 'characters' | 'lore';

export const SETTING_DOCS: SettingDoc[] = ['config', 'premise', 'characters', 'lore'];

export const SETTING_DOC_LABEL: Record<SettingDoc, string> = {
  config: '小说配置',
  premise: '全书走向',
  characters: '角色图谱',
  lore: '设定清单',
};

export function isSettingDoc(value: unknown): value is SettingDoc {
  return value === 'config' || value === 'premise' || value === 'characters' || value === 'lore';
}

/** 设定条目是否视为已有内容（供工程页状态展示）。 */
export function isLoreListFilled(entries: number, hasProse: boolean): boolean {
  return entries > 0 || hasProse;
}

// ---------------------------------------------------------------- 对话模式与写法

/** 对话页的两种动作：自由讨论（不写盘）或单章正文生成。 */
export type ChatMode = 'discuss' | 'write';

/** 写正文的三种写法：新写、接着写（追加）、重写（默认隔离旧稿）。 */
export type WriteMode = 'write' | 'continue' | 'rewrite';

export function isWriteMode(value: unknown): value is WriteMode {
  return value === 'write' || value === 'continue' || value === 'rewrite';
}

export const WRITE_MODE_LABEL: Record<WriteMode, string> = {
  write: '写正文',
  continue: '接着写',
  rewrite: '重写',
};

// ---------------------------------------------------------------- 章名

/** 章名：「第 12 章 · 夜访」，没有标题时只写「第 12 章」。 */
export function chapterLabel(order: number, title?: string): string {
  const clean = (title ?? '').trim();
  if (!clean || isFallbackChapterTitle(order, clean)) {
    return `第 ${order} 章`;
  }
  return `第 ${order} 章 · ${clean}`;
}

/** `title` 只是「第 N 章」的兜底写法，不算真正的标题。 */
export function isFallbackChapterTitle(order: number, title?: string): boolean {
  const clean = (title ?? '').trim();
  return !clean || clean === `第 ${order} 章` || clean === `第${order}章`;
}

export const plotLabel = chapterLabel;

// ---------------------------------------------------------------- 创作目标

/**
 * 会话当前瞄准的对象：全书自由讨论，或某一章（以细纲相对路径定位，章号会撞）。
 */
export type CreationTarget =
  | { kind: 'book' }
  | { kind: 'manuscript'; plotRelPath: string };

export function plotOfTarget(target: CreationTarget): string | undefined {
  return target.kind === 'manuscript' ? target.plotRelPath : undefined;
}

export function targetKey(target: CreationTarget): string {
  return target.kind === 'manuscript' ? `manuscript:${target.plotRelPath}` : 'book';
}

export function isSameTarget(a: CreationTarget, b: CreationTarget): boolean {
  return targetKey(a) === targetKey(b);
}

export function describeTarget(
  target: CreationTarget,
  info?: { no?: number; title?: string }
): string {
  if (target.kind === 'book') {
    return '全书 · 自由讨论';
  }
  if (info?.no !== undefined) {
    return chapterLabel(info.no, info.title);
  }
  return target.plotRelPath;
}

/**
 * 容错反序列化（第 1 条）：老会话里可能留着 `setting` / `outline` / `plot` / `lore`。
 * - 带 `plotRelPath` 的 `plot` / `manuscript` 收拢为 `{ kind: 'manuscript', plotRelPath }`；
 * - 其余一律退回 `{ kind: 'book' }`。
 */
export function normalizeTarget(raw: unknown): CreationTarget {
  if (!raw || typeof raw !== 'object') {
    return { kind: 'book' };
  }
  const o = raw as Record<string, unknown>;
  if ((o.kind === 'manuscript' || o.kind === 'plot') && typeof o.plotRelPath === 'string' && o.plotRelPath.trim()) {
    return { kind: 'manuscript', plotRelPath: o.plotRelPath.trim() };
  }
  return { kind: 'book' };
}

// ---------------------------------------------------------------- 章节状态推导

/** 一章的当前状态（由磁盘现算，不落盘）。 */
export type PlotStage = 'empty' | 'unsynced' | 'synced';

export const PLOT_STAGE_LABEL: Record<PlotStage, string> = {
  empty: '未写',
  unsynced: '待同步',
  synced: '已同步',
};

/** 正文写到目标字数的这个比例就算写够了（进度条与体检共用）。 */
export const MANUSCRIPT_DONE_RATIO = 0.8;

/** 推导所需的全部事实。取数在 core/views/pipeline.ts，判断在这里，便于单测。 */
export interface PipelineFacts {
  /** 细纲有实质内容（不是一份只有标题的骨架）。 */
  plotFilled: boolean;
  /** 同号章节的正文字数。 */
  words: number;
  /** 这一章的目标字数：细纲的 `targetWords`，没写就是 `config.md` 的每章字数。 */
  targetWords?: number;
  /** 正文所依据的细纲已经变过（`writtenFrom` 与当前细纲指纹对不上）。 */
  upstreamStale: boolean;
  /** 同号的章节文件存在。 */
  chapterExists: boolean;
  summaryExists: boolean;
  summaryStale: boolean;
  /** 细纲 frontmatter 里的 `status: done`。 */
  markedDone: boolean;
}

export function emptyFacts(): PipelineFacts {
  return {
    plotFilled: false,
    words: 0,
    upstreamStale: false,
    chapterExists: false,
    summaryExists: false,
    summaryStale: true,
    markedDone: false,
  };
}

/** 正文的完成度，0..1。目标字数缺席时有字就是 1。 */
export function manuscriptRatio(f: Pick<PipelineFacts, 'words' | 'targetWords'>): number {
  if (f.words <= 0) {
    return 0;
  }
  if (!f.targetWords || f.targetWords <= 0) {
    return 1;
  }
  return Math.min(1, f.words / (f.targetWords * MANUSCRIPT_DONE_RATIO));
}

/** 章节状态推导：无正文 → 未写；已同步且正文未改（或手工标完成）→ 已同步；其余 → 待同步。 */
export function deriveStage(f: PipelineFacts): PlotStage {
  const written = f.chapterExists && f.words > 0;
  if (!written) {
    return 'empty';
  }
  if (f.markedDone || (f.summaryExists && !f.summaryStale)) {
    return 'synced';
  }
  return 'unsynced';
}

export interface PipelineProgress {
  plot: number;
  manuscript: number;
  summary: number;
}

export function deriveProgress(f: PipelineFacts): PipelineProgress {
  return {
    plot: f.plotFilled ? 1 : 0,
    manuscript: f.chapterExists ? manuscriptRatio(f) : 0,
    summary: f.summaryExists && !f.summaryStale ? 1 : 0,
  };
}

// ---------------------------------------------------------------- 调用次数估算（整理类任务）

export interface CallEstimate {
  low: number;
  high: number;
  max: number;
  why?: string;
}

export function describeCalls(c: CallEstimate): string {
  const head = c.low === c.high ? `预计 ${c.low} 次调用` : `预计 ${c.low}–${c.high} 次调用`;
  const tail = c.max > c.high ? `${head}，最多 ${c.max} 次` : head;
  return c.why ? `${tail}（${c.why}）` : tail;
}

export interface WriteLength {
  words: number;
  target?: number;
  added: number;
  rounds: number;
  reached: boolean;
}

export function describeWriteLength(len: WriteLength, append?: boolean): string {
  const head = len.target ? `${len.words} / ${len.target} 字` : `${len.words} 字`;
  const verdict = len.target ? (len.reached ? ' · 已达标' : ' · 未写够（不到目标的八成）') : '';
  const extra = append ? `（已有 ${len.words - len.added} 字，这一次新写 ${len.added} 字，追加在末尾）` : '';
  return `${head}${verdict}${extra}`;
}

export function addCalls(a: CallEstimate, b: CallEstimate): CallEstimate {
  return { low: a.low + b.low, high: a.high + b.high, max: a.max + b.max };
}

export const ONE_CALL: CallEstimate = { low: 1, high: 1, max: 1 };

/**
 * 结构化产物的两种走法（features/transcribe.ts）写进确认框的那半句。有程序拆法的那几步：拆不了时配了转写模型由它照抄、
 * 不计次数，没配就让干活的模型用 JSON 重写一次（算一次，所以上限翻倍）；没有拆法的：配了就转写，没配就直接出 JSON。
 */
const PARSED_NOTE = '写完由程序按格式拆，拆不了才补一步：配了转写模型由它照抄（不计次数），没配就用 JSON 重写 1 次';
const COPIED_NOTE = '配了转写模型就写成文字、由它照抄成 JSON（不计次数），没配就直接输出 JSON';

export const FINALIZE_CALLS: CallEstimate = {
  low: 3,
  high: 4,
  max: 8,
  why: `照正文更新细纲 1 次；叙事线认事件 1 次，认出新线或新伏笔时归并 1 次；故事时间 1 次。${PARSED_NOTE}`,
};

export const SUMMARIZE_CALLS: CallEstimate = {
  low: 1,
  high: 1,
  max: 2,
  why: `写 1 次，${PARSED_NOTE}`,
};

export const THREADS_JUDGE_CALLS: CallEstimate = {
  low: 1,
  high: 2,
  max: 4,
  why: `认事件写 1 次，认出新线或新伏笔时写归并 1 次；${PARSED_NOTE}`,
};

export const THREAD_PLAN_CALLS: CallEstimate = {
  low: 1,
  high: 1,
  max: 1,
  why: `排 1 次，${COPIED_NOTE}`,
};

export function threadsBackfillCalls(n: number, planFirst: boolean): CallEstimate {
  const plan = planFirst ? THREAD_PLAN_CALLS : { low: 0, high: 0, max: 0 };
  return {
    low: n * THREADS_JUDGE_CALLS.low + plan.low,
    high: n * THREADS_JUDGE_CALLS.high + plan.high,
    max: n * THREADS_JUDGE_CALLS.max + plan.max,
  };
}

export const TRANSCRIBED_CALLS: CallEstimate = {
  low: 1,
  high: 1,
  max: 1,
  why: `写 1 次，${COPIED_NOTE}`,
};

export function transcribedCalls(n: number, each: string): CallEstimate {
  const { low, high, max, why } = TRANSCRIBED_CALLS;
  return { low: n * low, high: n * high, max: n * max, why: `${n > 1 ? each : ''}${why}` };
}

export const LORE_ENTRY_ROUNDS = 2;

export const LORE_ENTRY_CALLS: CallEstimate = {
  low: 1,
  high: 1,
  max: LORE_ENTRY_ROUNDS,
  why: `写 1 次，${COPIED_NOTE}；还整理不出来这一条重写 1 次`,
};

export function loreEntryCalls(n: number): CallEstimate {
  const { low, high, max, why } = LORE_ENTRY_CALLS;
  return { low: n * low, high: n * high, max: n * max, why };
}

// ---------------------------------------------------------------- 写前提醒、叙事线与节奏

export function describeThinLore(scope: '本章' | '区间里', names: readonly string[]): string {
  const list = `${names.slice(0, 5).join('、')}${names.length > 5 ? ` 等 ${names.length} 条` : ''}`;
  return scope === '本章'
    ? `本章要用的 ${list} 还只有一句话，写之前可以先去工程页补充条目。`
    : `区间里 ${names.length} 条要用到的设定还只有一句话（${list}），写之前可以先去工程页补充条目；不补也照写。`;
}

export interface ThreadWatch {
  lines: { name: string; kind: string; lastActive: number; stall: number; planned: number[] }[];
  foreshadowing: { name: string; resolve: number; planned: number[] }[];
  unplanted: { name: string; plant: number; planned: number[] }[];
  rhythm?: RhythmIssue[];
}

export type HighlightType = '打脸' | '逆袭' | '收获' | '对决' | '反转' | '揭秘' | '情感' | '钩子';

export interface RhythmIssue {
  kind: 'dry' | 'repeat' | 'noHook' | 'static';
  from: number;
  to: number;
  type?: HighlightType;
  planned: boolean;
}

export function rhythmTouches(issue: Pick<RhythmIssue, 'from' | 'to'>, first: number, last: number): boolean {
  return issue.from <= last && issue.to >= first;
}

export function describeRhythmIssue(issue: RhythmIssue): string {
  const where = issue.from === issue.to ? `第 ${issue.from} 章` : `第 ${issue.from}–${issue.to} 章`;
  const text =
    issue.kind === 'dry'
      ? `${where}只有钩子，没有兑现`
      : issue.kind === 'repeat'
        ? `${where}连着 ${issue.to - issue.from + 1} 章都是${issue.type ?? '同一类看点'}`
        : issue.kind === 'noHook'
          ? `${where}章末都没有钩子`
          : `${where}状态变更是「无」，这一章什么都没变`;
  return `${text}${issue.planned ? '（含计划）' : ''}`;
}

export type ThreadReminder =
  | { kind: 'overdue'; name: string; resolve: number; at: number }
  | { kind: 'unplanted'; name: string; plant: number; at: number }
  | { kind: 'stalled'; name: string; lineKind: string; gap: number; at: number }
  | { kind: 'rhythm'; issue: RhythmIssue };

export function threadRemindersFor(watch: ThreadWatch | undefined, chapters: readonly number[]): ThreadReminder[] {
  const nos = [...chapters].sort((a, b) => a - b);
  if (!watch || nos.length === 0) {
    return [];
  }
  const first = nos[0];
  const last = nos[nos.length - 1];
  const planned = (list: readonly number[]): boolean => list.some((p) => p >= first && p <= last);
  const out: ThreadReminder[] = [];
  for (const f of watch.foreshadowing) {
    const at = nos.find((n) => n > f.resolve);
    if (at !== undefined && !planned(f.planned)) {
      out.push({ kind: 'overdue', name: f.name, resolve: f.resolve, at });
    }
  }
  for (const f of watch.unplanted ?? []) {
    const at = nos.find((n) => n > f.plant);
    if (at !== undefined && !planned(f.planned) && !out.some((r) => r.kind === 'overdue' && r.name === f.name)) {
      out.push({ kind: 'unplanted', name: f.name, plant: f.plant, at });
    }
  }
  for (const l of watch.lines) {
    const at = nos.find((n) => n - 1 - l.lastActive >= l.stall);
    if (at !== undefined && !planned(l.planned)) {
      out.push({ kind: 'stalled', name: l.name, lineKind: l.kind, gap: at - 1 - l.lastActive, at });
    }
  }
  for (const issue of watch.rhythm ?? []) {
    if (nos.some((n) => rhythmTouches(issue, n, n))) {
      out.push({ kind: 'rhythm', issue });
    }
  }
  return out;
}

export function describeThreadReminders(
  scope: '本章' | '区间里',
  reminders: readonly ThreadReminder[],
  unrecorded?: { from: number; to: number }
): string {
  if (reminders.length === 0) {
    return '';
  }
  const one = scope === '本章';
  const where = one ? '本章计划里' : '区间里';
  const list = (items: string[]): string => `${items.slice(0, 5).join('；')}${items.length > 5 ? `；等 ${items.length} 条` : ''}`;
  const overdue = reminders.flatMap((r) =>
    r.kind === 'overdue' ? [`伏笔〈${r.name}〉计划第 ${r.resolve} 章前收，${one ? '还没收' : `写到第 ${r.at} 章还没收`}，${where}也没安排收`] : []
  );
  const unplanted = reminders.flatMap((r) =>
    r.kind === 'unplanted' ? [`伏笔〈${r.name}〉计划第 ${r.plant} 章埋，${one ? '还没埋' : `写到第 ${r.at} 章还没埋`}，${where}也没安排埋`] : []
  );
  const stalled = reminders.flatMap((r) =>
    r.kind === 'stalled'
      ? [`〈${r.name}〉（${r.lineKind}）${one ? `已经 ${r.gap} 章没有进展` : `写到第 ${r.at} 章就断了 ${r.gap} 章`}，${where}也没安排推进`]
      : []
  );
  const rhythm = reminders.flatMap((r) => (r.kind === 'rhythm' ? [describeRhythmIssue(r.issue)] : []));
  const gap = unrecorded
    ? `（第 ${unrecorded.from === unrecorded.to ? unrecorded.from : `${unrecorded.from}–${unrecorded.to}`} 章还没同步或还没补记，叙事线还没记上，提醒可能不准）`
    : '';
  const threads = [overdue, unplanted, stalled].filter((x) => x.length > 0);
  const parts = [
    threads.length > 0 ? `叙事线提醒：${threads.map(list).join('；')}${gap}。` : '',
    rhythm.length > 0 ? `节奏提醒：${list(rhythm)}。` : '',
  ];
  return `${parts.join('')}只是提醒，${one ? '照写不拦' : '不拦'}。`;
}

export function unrecordedBefore(through: number, first: number): { from: number; to: number } | undefined {
  return through < first - 1 ? { from: through + 1, to: first - 1 } : undefined;
}

export interface ChapterGap {
  from: number;
  to: number;
  later: number;
  last: number;
}
