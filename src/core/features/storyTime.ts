/**
 * 认时间（2026-10-24 重做，设计见 docs/design/archive/plans/2026-10-24-story-timeline-rework.md「三」）：同步一章时单独一次（{@link recordChapterTime}），
 * 补推、重推几章一批（features/timelineBackfill.ts），都走 {@link judgeTimes}——同一份提示词（`TIME_SYSTEM`）、同一份输入。
 *
 * ```
 * 历法与起点 + 前面几章的时间（带结尾时段）+ 上一章的结尾约 1000 字 + 这一章（几章）的正文（太长截中间）+ 细纲记的时间地点
 *   ──▶ 写 1 次（一章一节自然语言）──▶ 转写 1–2 次（2026-10-25 起）──▶ times[]：开头晚几天、章内几跳、结尾时段、正文写明的日子与季节
 *   ──▶ verifyTime（证据逐字）──▶ 写进那一章细纲的「故事时间」一节（同步、重推 refresh：机器写的行照新推的换；补推 fill：只填空；作者的行都不动）
 * ```
 *
 * - **和叙事线各算各的**：上一稿并在认事件那一次里，作者用下来推得不准（模型看不到上一章停在哪个时刻、正文写明的日子不收）。
 *   现在认事件没成不挡它，它没成也不挡叙事线：失败挂黄 ❗ 在章节上（op {@link TIME_OP}，第 16 条），细纲、叙事线照样算数。
 * - 走「定稿」档，同叙事线那一步。不带思考深度（第 26 条）。
 */
import { CancelledError, StreamOptions } from '../llm/provider';
import { collectText } from '../llm/collect';
import { readConfig } from '../config';
import { NovelProject } from '../model/project';
import { PLOT_TIME_KEY } from '../model/plotFile';
import { Chapter } from '../model/types';
import {
  Timeline,
  TimelineEntry,
  TimelineWrite,
  TimelineWriteMode,
  describeTimeEntry,
  emptyTimeline,
  isMachineEntry,
  machineMayReplace,
  parseTimelineLine,
  plotTimeText,
  recentTimeNote,
  verifyTime,
} from '../model/timelineFile';
import { estimateTokens, tokensToChars } from '../context/tokenizer';
import { clearFailures, recordFailure } from '../runtime/errorLog';
import { describeError, scoped } from '../runtime/logger';
import { Workspace } from '../workspace';
import type { ModelRunner } from './finalizeSteps';
import type { StepOpts } from './threads';
import { extractJsonObject, stripCodeFence, stripTrailingCommas } from './parse';
import { NONE_ITEM, formatSections, unquoteCorner } from './formatParse';
import { TIME_JSON_CONTRACT, TIME_SYSTEM } from './timePrompt';
import { TranscribeCall, TranscribeSpec, jsonModeSystem, transcribeJson } from './transcribe';
import { poolTranscriber } from './poolIO';

const log = scoped('故事时间');

/** 失败记录的 op：同步时这一章的时间没推成（挂在章节上，黄 ❗）。 */
export const TIME_OP = 'timeline';
/** 上一章的结尾送多少字（本章开头接着哪个时刻，看这里）。 */
export const TIME_PREV_TAIL_CHARS = 1000;
/** 一章最多送多少字：太长的截中间、留头尾（⚑6：时间的线索在开头和结尾）。 */
export const TIME_CHAPTER_CHARS = 12000;
/** 截中间时开头留几成。 */
const HEAD_SHARE = 2 / 3;

/** 截中间、留头尾：`max` 个字以内原样，超了留前 2/3、后 1/3，中间说一句略去了多少字。 */
export function clipMiddle(text: string, max: number = TIME_CHAPTER_CHARS): string {
  const chars = [...text];
  if (chars.length <= max) {
    return text;
  }
  const head = Math.max(1, Math.round(max * HEAD_SHARE));
  const tail = Math.max(1, max - head);
  return `${chars.slice(0, head).join('').trimEnd()}\n\n……（中间略去 ${chars.length - head - tail} 字）……\n\n${chars.slice(-tail).join('').trimStart()}`;
}

/** 一段文字最后 `max` 个字，尽量从段落开头起。 */
function tailOf(text: string, max: number): string {
  const chars = [...text.trim()];
  if (chars.length <= max) {
    return chars.join('');
  }
  const slice = chars.slice(-max).join('');
  const br = slice.indexOf('\n');
  return (br >= 0 && br < slice.length * 0.3 ? slice.slice(br + 1) : slice).trimStart();
}

/** 历法与起点那一句。 */
function calendarNote(tl: Timeline): string {
  const cal = tl.calendar === '简单历' ? '简单历（每月 30 天、一年 12 个月）' : '公历（真实的月份长短与闰年）';
  return `${cal}；${tl.start ? `第 1 章开头是${tl.startText}。` : '没填起点，只按天数算。'}`;
}

/**
 * 认时间的输入（设计稿「三 · 输入」）：历法与起点、前面几章的时间（只看第一章之前的行）、上一章的结尾、这几章的正文与细纲记的
 * 时间地点。`budgetTokens` 是正文能用多少（几章平分，放不下的截中间）。
 */
export async function buildTimeInput(
  project: NovelProject,
  chapters: readonly Chapter[],
  texts: readonly string[],
  timeline: Timeline,
  budgetTokens: number
): Promise<string> {
  const first = chapters[0];
  const parts = [`【历法与起点】\n${calendarNote(timeline)}`, `【前面几章的时间】（程序按时间线推算的，帮你接上）\n${recentTimeNote(timeline, first.order)}`];
  if (first.order > 1) {
    const prev = await project.getChapter(first.order - 1);
    const prevText = prev ? (await project.readChapterText(prev)).trim() : '';
    if (prevText) {
      parts.push(`【第 ${first.order - 1} 章的结尾】（上一章最后一段：本章开头接着哪个时刻，看这里）\n${tailOf(prevText, TIME_PREV_TAIL_CHARS)}`);
    }
  }
  const fixed = estimateTokens(parts.join('\n\n'));
  const per = Math.max(500, Math.floor((budgetTokens - fixed) / chapters.length));
  const perChars = Math.min(TIME_CHAPTER_CHARS, tokensToChars(per));
  for (let k = 0; k < chapters.length; k++) {
    const c = chapters[k];
    const plot = await project.plotOfChapter(c);
    const timePlace = plot?.sections.时间地点?.replace(/\s+/gu, ' ').trim();
    const body = clipMiddle(texts[k], perChars);
    if (body.length < texts[k].length) {
      log.info(`第 ${c.order} 章正文较长，认时间时截了中间`, `${[...texts[k]].length} 字 → 约 ${perChars} 字（留头尾）`);
    }
    parts.push(`【第${c.order}章 ${c.title}】\n${timePlace ? `（细纲记的时间地点，只当提示，不是正文：${timePlace}）\n` : ''}\n${body}`);
  }
  parts.push(`请给第 ${chapters.map((c) => c.order).join('、')} 章各判一次时间，按要求的格式写。`);
  return parts.join('\n\n');
}

/** 一章的结果。 */
export interface TimeResult {
  chapter: number;
  /** 写进去的那一行（推不出记 `+?` 的也算）。模型没给这一章时缺席。 */
  entry?: TimelineEntry;
  action?: TimelineWrite;
  /** 没写：时间线里这一章是作者写的（`kept` 的一种）。 */
  authored?: true;
  /** 模型没给这一章。 */
  missing?: true;
}

/** 一行时间写进这一章细纲的「故事时间」一节。覆盖前存历史版本（网关）。返回写成了什么样。 */
export async function writeTimeEntry(
  project: NovelProject,
  entry: TimelineEntry,
  chapterText: string,
  mode: TimelineWriteMode = 'fill'
): Promise<TimelineWrite> {
  const plot = await project.getPlot(entry.chapter);
  if (!plot) {
    return 'kept';
  }
  const book = await project.readBookConfig();
  const cal = /公历|阳历|西历|gregorian/iu.test(book.calendar ?? '') ? '公历' : '简单历';
  const row = plotTimeText(entry);
  const existing = plot.storyTime?.trim();
  if (!existing) {
    await new Workspace(project).updatePlotSection(plot.relPath, PLOT_TIME_KEY, row);
    return 'added';
  }
  const got = parseTimelineLine(`第 ${entry.chapter} 章：${existing}`, cal);
  if (!got || !('entry' in got)) {
    return 'kept';
  }
  const may = mode === 'refresh' ? isMachineEntry(got.entry) : machineMayReplace(got.entry, chapterText);
  if (!may || existing === row) {
    return 'kept';
  }
  await new Workspace(project).updatePlotSection(plot.relPath, PLOT_TIME_KEY, row);
  return 'replaced';
}

/**
 * 认时间没成（调用没成之外的：模型的回答读不出来、转写没成）。带着这一次已经调了几次（写的 1 次，转写不计），调用方照它记账。
 */
export class TimeJudgeError extends Error {
  constructor(
    message: string,
    readonly calls: number
  ) {
    super(message);
    this.name = 'TimeJudgeError';
  }
}

/** 认时间没成时调了几次：读不出来的带着实数，别的错（网络、超时）是写的那 1 次。 */
export function timeCallsOf(err: unknown): number {
  return err instanceof TimeJudgeError ? err.calls : 1;
}

/** 认时间那一次怎么调：`StepOpts`，再加转写那一次（2026-10-25 起）。缺省走「转写」那一档，那一档没有可用的模型时用 `run` 那一个。 */
export type TimeStepOpts = StepOpts & { transcribe?: TranscribeCall };

/**
 * 认时间转写那一步的规格（2026-10-25 起改成转写）：形状是 `{"times":[…]}`（老的单章 `{"time":{…}}` 也认）。章号、天数、
 * 时段词、回忆多久以前按对应关系填，不比原文；依据、理由、写明的日子与季节都要出自原文（`verifyTime` 再回正文逐字找一遍）。
 */
function timeSpec(chapters: readonly Chapter[]): TranscribeSpec<Record<string, unknown>> {
  const first = chapters[0].order;
  const last = chapters[chapters.length - 1].order;
  return {
    label: `第 ${first === last ? first : `${first}–${last}`} 章故事时间`,
    contract: TIME_JSON_CONTRACT,
    decode: (json) => {
      const value = parseTimeAnswer(json);
      return value && (Array.isArray(value.times) || (value.time && typeof value.time === 'object'))
        ? { ok: true, value }
        : { ok: false, message: '没有 times 这一项' };
    },
    mapped: ['chapter', 'days', 'offset', 'part', 'endPart', 'flashback'],
    // 连一个「第N章」、一项都没有的（「今天不想判。」）不花转写那一次，按读不出来走。
    looksLike: (source) => source.includes('开头晚几天') || chapters.some((c) => source.includes(`第${c.order}章`)),
    parse: parseTimeFormat,
  };
}

// ---------------------------------------------------------------- 程序按格式拆（2026-12-19 起，拆不准才转写）

/** 一章九项，项名照 {@link TIME_SYSTEM}。 */
const TIME_ITEMS = ['开头晚几天', '开头时段', '开头的依据', '判断理由', '章内往后跳', '结尾时段', '整章回忆', '写明的日子', '季节'];
const TIME_ITEM_LINE = new RegExp(`^(?:[-*•]\\s*)?(${TIME_ITEMS.join('|')})\\s*[:：]\\s*(.*)$`, 'u');
/** 「章内往后跳」下面的一行：「2 天：「依据」」。 */
const JUMP_LINE = /^(?:[-*•]\s*)?(\d+)\s*天\s*[:：]\s*(.+)$/u;

/**
 * 程序按「## 第N章」与九项直接拆成 {@link TIME_JSON_CONTRACT} 那份 JSON（features/formatParse.ts）。不是「第N章」的小节、
 * 少一项、多出认不得的行、天数不是整数、日子与季节没照格式写，都交回 undefined，交给转写。
 */
export function parseTimeFormat(source: string): Record<string, unknown> | undefined {
  const sections = formatSections(source);
  if (!sections || sections.size === 0) {
    return undefined;
  }
  const times: Record<string, unknown>[] = [];
  for (const [key, body] of sections) {
    const no = /^第(\d+)章$/u.exec(key);
    const items = no ? parseTimeItems(body) : undefined;
    if (!no || !items) {
      return undefined;
    }
    times.push({ chapter: Number(no[1]), ...items });
  }
  return { times };
}

function parseTimeItems(body: string): Record<string, unknown> | undefined {
  const items = new Map<string, string>();
  const jumps: { days: number; evidence: string }[] = [];
  let current = '';
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    const item = TIME_ITEM_LINE.exec(line);
    if (item) {
      if (items.has(item[1])) {
        return undefined;
      }
      current = item[1];
      items.set(current, item[2].trim());
      continue;
    }
    const jump = current === '章内往后跳' ? JUMP_LINE.exec(line) : null;
    if (!jump) {
      return undefined;
    }
    jumps.push({ days: Number(jump[1]), evidence: unquoteCorner(jump[2]) });
  }
  if (TIME_ITEMS.some((k) => !items.has(k))) {
    return undefined;
  }
  const value = (k: string): string => items.get(k) ?? '';
  const daysText = value('开头晚几天');
  const d = /^(-?\d+)\s*天?$/u.exec(daysText);
  if (!d && !/^(?:看不出|无|)$/u.test(daysText)) {
    return undefined;
  }
  const inline = value('章内往后跳');
  if (inline && !NONE_ITEM.test(inline)) {
    const j = JUMP_LINE.exec(inline);
    if (!j) {
      return undefined;
    }
    jumps.unshift({ days: Number(j[1]), evidence: unquoteCorner(j[2]) });
  }
  const date = parseWrittenDate(value('写明的日子'));
  const season = parseSeason(value('季节'));
  if (date === undefined || season === undefined) {
    return undefined;
  }
  return {
    days: d ? Number(d[1]) : null,
    part: value('开头时段'),
    evidence: unquoteCorner(value('开头的依据')),
    reason: value('判断理由'),
    jumps,
    endPart: value('结尾时段'),
    flashback: value('整章回忆'),
    date,
    season,
  };
}

/** 「写明的日子」：「八月十五（中秋），开头之后第 2 天：「依据」」；只写了节日的没有括号。「无」交回 null，认不出交回 undefined。 */
function parseWrittenDate(text: string): Record<string, unknown> | null | undefined {
  if (!text || NONE_ITEM.test(text)) {
    return null;
  }
  const m = /^(.*?)\s*(?:[，,]\s*开头之后第\s*(\d+)\s*天)?\s*[：:]\s*(「[\s\S]+」)$/u.exec(text);
  const head = m?.[1].trim();
  if (!m || !head) {
    return undefined;
  }
  const f = /^(.*?)\s*[（(]([^）)]+)[）)]$/u.exec(head);
  // 没有括号时只有一样：带「月」或「初三」「二十一日」这样的是月日，别的是节日名。
  const date = f ? f[1].trim() : /月|^[〇零一二三四五六七八九十廿卅初\d]+\s*[日号]$/u.test(head) ? head : '';
  const festival = f ? f[2].trim() : date ? '' : head;
  return { date, festival, offset: m[2] ? Number(m[2]) : 0, evidence: unquoteCorner(m[3]) };
}

/** 「季节」：「秋：「依据」」。「无」交回 null，认不出交回 undefined。 */
function parseSeason(text: string): Record<string, unknown> | null | undefined {
  if (!text || NONE_ITEM.test(text)) {
    return null;
  }
  const m = /^(春|夏|秋|冬)[季天]?\s*(?:[：:]\s*(.+))?$/u.exec(text);
  return m ? { season: m[1], evidence: m[2] ? unquoteCorner(m[2]) : '' } : undefined;
}

/** 原来的解码：剥围栏、抠对象、去尾逗号，是对象就收。 */
function parseTimeAnswer(raw: string): Record<string, unknown> | undefined {
  const json = extractJsonObject(stripCodeFence(raw));
  try {
    const value: unknown = json ? JSON.parse(stripTrailingCommas(json)) : undefined;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 调一次模型认时间，取回 `{"times":[…]}`（2026-10-25 起改成转写）：模型自己给了 JSON（老会话、测试里的假模型）照原来的解码、
 * 不转；按格式写的程序先拆，拆不了交给转写模型照抄，没配转写模型就用 JSON 重写一次（features/transcribe.ts）。读不出来、转写没成抛 {@link TimeJudgeError}（带着调了几次）；调用本身没成照样往外抛。
 */
async function askTimes(
  opts: TimeStepOpts,
  chapters: readonly Chapter[],
  label: string,
  user: string
): Promise<{ answer: Record<string, unknown>; calls: number }> {
  const options: StreamOptions = {
    maxOutputTokens: opts.budget.maxOutputTokens,
    temperature: 0.2,
    timeoutMs: readConfig().requestTimeoutMs,
    signal: opts.signal,
  };
  const write = (system: string): Promise<string> =>
    opts.run(label, (llm) =>
      collectText(
        llm.stream(
          [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          options
        )
      )
    );
  const raw = await write(TIME_SYSTEM);
  const direct = parseTimeAnswer(raw);
  if (direct) {
    return { answer: direct, calls: 1 };
  }
  const transcribe =
    opts.transcribe ?? poolTranscriber(opts.signal ?? new AbortController().signal, { run: opts.run, primaryBudget: opts.budget });
  // 没配转写模型、程序又拆不了：用 JSON 重写一次，这一次照记（features/transcribe.ts）。
  let rewrites = 0;
  const rewrite = (): Promise<string> => {
    rewrites++;
    return write(jsonModeSystem(TIME_SYSTEM, TIME_JSON_CONTRACT));
  };
  const r = await transcribeJson(raw, timeSpec(chapters), transcribe, rewrite);
  if (r.notes.length > 0) {
    log.warn(`${label}：没能一次拆出来`, r.notes.join('\n'));
  }
  // 只算写的那几次：转写不计（features/transcribe.ts）。
  if (!r.ok) {
    throw new TimeJudgeError(`模型返回的故事时间解析不出来（${r.calls > 0 ? `转写没成：${r.message}` : r.message}）`, 1 + rewrites);
  }
  return { answer: r.value, calls: 1 + rewrites };
}

/**
 * 判这几章（按章号连续，写一次、转写一到两次）：读此刻盘上的时间线当「前面几章的时间」，调模型，逐章校验、按 `mode` 写盘。
 * 调用没成、解析不出来抛错（取消照样抛；读不出来的是 {@link TimeJudgeError}，带着调了几次）；模型漏了的章记 `missing`。
 * 交回各章的结果与实际调了几次。
 */
export async function judgeTimes(
  project: NovelProject,
  chapters: readonly Chapter[],
  opts: TimeStepOpts & { mode: TimelineWriteMode; label: string }
): Promise<{ results: TimeResult[]; calls: number }> {
  const timeline = (await project.readThreads()).timeline ?? emptyTimeline(project.relPath(project.configPath));
  const texts = await Promise.all(chapters.map((c) => project.readChapterText(c)));
  const hints = await Promise.all(chapters.map(async (c) => (await project.plotOfChapter(c))?.sections.时间地点?.replace(/\s+/gu, ' ').trim() || undefined));
  const budget = Math.max(2000, opts.budget.contextWindow - opts.budget.maxOutputTokens - estimateTokens(TIME_SYSTEM) - 500);
  const user = await buildTimeInput(project, chapters, texts, timeline, budget);
  const { answer, calls } = await askTimes(opts, chapters, opts.label, user);
  // 老的单章形状（`{"time":{…}}`）、模型把一项直接摊在最外层的，也认。
  const list = Array.isArray(answer.times) ? answer.times : answer.time ? [{ chapter: chapters[0].order, ...(answer.time as object) }] : [];
  const wanted = new Set(chapters.map((c) => c.order));
  const byNo = new Map<number, unknown>();
  const strays: unknown[] = [];
  for (const item of list) {
    const no = item && typeof item === 'object' ? Number((item as Record<string, unknown>).chapter) : NaN;
    if (wanted.has(no) && !byNo.has(no)) {
      byNo.set(no, item);
    } else if (item && typeof item === 'object') {
      strays.push(item);
    }
  }
  // 章号对不上的按先后补给还没着落的章（试跑：正文里写着「第二十二回」，模型照它填了 22）。
  for (const c of chapters) {
    if (!byNo.has(c.order) && strays.length > 0) {
      const item = strays.shift() as Record<string, unknown>;
      log.info(`第 ${c.order} 章：模型报的章号是 ${String(item.chapter)}，按先后认作这一章`);
      byNo.set(c.order, item);
    }
  }
  const existing = new Map(timeline.entries.map((e) => [e.chapter, e]));
  const out: TimeResult[] = [];
  for (let k = 0; k < chapters.length; k++) {
    const c = chapters[k];
    const verified = verifyTime(byNo.get(c.order), { chapter: c.order, text: texts[k], calendar: timeline.calendar, ...(hints[k] ? { hint: hints[k] } : {}) });
    if (!verified) {
      log.warn(`第 ${c.order} 章：模型没给这一章的时间，时间线里这一章没动`);
      out.push({ chapter: c.order, missing: true });
      continue;
    }
    if (verified.notes.length > 0) {
      log.info(`第 ${c.order} 章的时间：校验时改过`, verified.notes.join('\n'));
    }
    const action = await writeTimeEntry(project, verified.entry, texts[k], opts.mode);
    const before = existing.get(c.order);
    const authored = action === 'kept' && (timeline.bad.includes(c.order) || (before !== undefined && !isMachineEntry(before)));
    out.push({ chapter: c.order, entry: verified.entry, action, ...(authored ? { authored: true as const } : {}) });
  }
  return { results: out, calls };
}

/** {@link recordChapterTime} 的结果。 */
export interface TimeStep {
  /** 实际调了几次模型（写的那几次，转写不计；没成也算发出去的）。 */
  calls: number;
  time?: TimeResult;
  /** 没推成（时间线没动）。 */
  timeError?: string;
}

/**
 * 同步一章时的「故事时间」那一步（单章定稿、立即同步、写完即定稿都经 finalizeSteps.ts）：写 1 次（转写不计），机器写的行照新推的换
 * （⚑7），作者的行不动。**不抛**（取消照样抛出去）：没成挂黄 ❗ 在章节上，成了清掉。
 */
export async function recordChapterTime(
  project: NovelProject,
  chapter: Chapter,
  runner: ModelRunner,
  opts: { signal?: AbortSignal; transcribe?: TranscribeCall } = {}
): Promise<TimeStep> {
  try {
    const { results, calls } = await judgeTimes(project, [chapter], {
      run: (what, fn) => runner.run(what, fn),
      budget: runner.primaryBudget,
      signal: opts.signal,
      transcribe: opts.transcribe,
      mode: 'refresh',
      label: `第 ${chapter.order} 章 · 故事时间`,
    });
    await clearFailures(project, 'chapter', chapter.relPath, TIME_OP);
    return { calls, time: results[0] };
  } catch (err) {
    if (err instanceof CancelledError || opts.signal?.aborted) {
      throw err;
    }
    const timeError = describeError(err);
    log.warn(`第 ${chapter.order} 章的故事时间没推成：${timeError}`, err);
    await recordFailure(project, {
      scope: '同步',
      targetKind: 'chapter',
      targetKey: chapter.relPath,
      severity: 'warn',
      op: TIME_OP,
      message: `细纲已照正文更新，但故事时间没推成：${timeError}`,
      detail: '时间线里这一章没动。重新同步这一章会再推一次；也可以在叙事线页签「时间线」组里右键这一章「重推这一章」。',
    });
    return { calls: timeCallsOf(err), timeError };
  }
}

/** 完成提示里时间那一句（单章同步、立即同步的汇总）。没有就是空串。 */
export function describeTimeOutcome(o: Pick<TimeStep, 'time' | 'timeError'>): string {
  if (o.timeError) {
    return `故事时间没推成（${o.timeError}）`;
  }
  const t = o.time;
  if (!t) {
    return '';
  }
  if (t.missing || !t.entry) {
    return '模型没给这一章的时间（可以在叙事线页签的「时间线」组里重推这一章）';
  }
  return t.authored ? '时间线里这一章是你定的，没改' : describeTimeEntry(t.entry);
}
