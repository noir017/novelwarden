/**
 * `brief` —— 写或重写第 N 章正文之前的必查简报。**只读、不花钱、不写盘**（第 4 / 18 条），一律按「第 N 章之前」切片：
 * 补写、重写旧章时后面几章的事一概看不见（叙事线 `asOf`、处境 `sourcedStateOf(…, N)`、出场 `buildCastIndex(…, { beforeNo: N })`、
 * 连续性事实 `finalizedFacts(N)`），档案（角色卡、设定条目）读到第 N 章以后的，标剧透警告。
 *
 * 全部复用装配器与工程页已有的口径，不另造：
 *
 * | 块 | 来自 |
 * |---|---|
 * | 切片头与新鲜度 | `buildPipelineIndex`（细纲 / 正文状态、跳号、孤儿细纲、前面没同步的章） |
 * | 文风指南 / 全局要求 | `style.md` 与 `config.md`「全局要求」（默认内联） |
 * | 相关设定 | `rankLore`（常驻底盘 → 细纲点名 → 细纲、出场角色卡明面与上一章正文末尾 1500 字关键词命中，整条含 `loreTail` 并剥暗设，放不下降一句话）+ R2（前几章定稿出现过的设定，一句话） |
 * | 相关人物 | 剥暗设的角色卡（`renderCharacter` 整张 → 要点 → 只剩处境一行），保留 `sourcedStateOf` 处境来源、未同步计划、断档与水位剧透提醒 |
 * | 前几章细纲 | 前 3 章细纲梗概 / 关键事件 / 状态变更（`renderPlotBrief`，标计划 / 已同步 / 同步后改过） |
 * | 近期连续性事实 | `finalizedFacts(N)`：近 3 章全列，更早 10 章只列提到本章角色的，整块不超过预算的 {@link BRIEF_FACTS_SHARE}；`includeEvidence` 时 `locateEvidence` 回正文取原文 |
 * | 前文正文 | 前 `prevChapters` 章（缺省 {@link BRIEF_PREV_CHAPTERS}，最多 {@link BRIEF_PREV_CHAPTERS_MAX}）有字的正文，共享独立预算 {@link BRIEF_PREV_CHAPTER_CHARS} 字（不占 `maxChars`） |
 * | 故事时间 | `timeContextText(tl, N, 'write')`；第 1 章给 `config.md` 的历法与起点 |
 * | 叙事线与伏笔 | `manuscriptThreads`（写正文挑线同一个函数），断线、逾期、本章要埋要收的置顶（`threadStateAt` / `foreshadowingOf` / `seedText`，收伏笔附种子所在章号） |
 * | 禁止提前登场 | `model/manuscriptCheck.ts` 的 `notYetFor`（`notYetOnStage` + `dropMentioned`），与 `check` 查正文同一份名单 |
 * | 本章细纲 / 后续章节预告 | `renderPlot(plot)` 与 `renderPlotAheadLines`（后 {@link PLOT_AHEAD} 章关键事件边界） |
 * | 相关对象 | 已完整内联的不再列；只列被降级 / 丢弃 / 未内联的对象、细纲点名但没建条目的设定、叙事线全文、远期伏笔种子所在章 |
 *
 * **不静默截断**（第 2 条）：按字数预算分块——本章细纲与禁止提前登场先按优先级整块扣，其余块先满足短的、剩下的平分，
 * 用不完的零头再按优先级补给；人物卡与设定支持多态降级，放不下的整条丢，末尾「省略」一节写明哪一块降级或丢了几条、为什么、
 * 怎么补查；按设计不列的（更早的事实）也写一句。逐条写的「省略」本身放不下时压成一行（见 {@link renderWithin}）。
 * 状态简报（`# 当前工程`）由 MCP 层另贴，这里不重复。
 *
 * **「相关对象」与「省略」一起占预算的尾巴**：「相关对象」是后续一轮并发 `read` 的索引，被裁掉等于让 agent 回去猜对象名，
 * 所以总是给（不受 `sections` 影响）、各类条数有上限；两节的长度取决于丢了什么，先按 {@link FOOTER_RESERVE} 留位，超了加大
 * 留位重排，总长不超 `maxChars`。简报里只出对象名、不出路径（设计稿 3.4）：细纲、角色卡这些在元数据目录里，目录名只有
 * Novelwarden 知道。
 *
 * **前文正文另算预算**：缺省（没传 `sections`）附前 {@link BRIEF_PREV_CHAPTERS} 章有字的正文（按实际存在的章往前数，跳号也认），
 * 按章号正序放在前情脉络末尾（近期连续性事实之后、故事时间之前）：实际的上一章标「上一章全文」，更早的标「前文正文」。
 * 几章共享 {@link BRIEF_PREV_CHAPTER_CHARS} 字，不占 `maxChars`、不挤别的块；先保最新一章完整，放不下从最早那一章开头略
 * （整章放不下就不附），「省略」里写明略了多少字、怎么补查（第 2 条）。附了全文的章，「相关对象」就不再列。
 * `prevChapters` 优先；旧参数 `includePrevChapter`：false 等于 0 章，true 且没传 `prevChapters` 时附 1 章。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { bool, int, objectSchema, str } from '../schema';
import { chapterArg, text } from './naming';
import { formatTarget } from '../../workspace';
import type { TargetIndex } from '../../workspace';
import { NovelProject } from '../../model/project';
import { Plot, isPlotFilled } from '../../model/plotFile';
import { Chapter, CharacterCard, LoreEntry } from '../../model/types';
import { describeSourcedState, sourcedStateOf } from '../../model/castState';
import { takeLast } from '../../model/contextDetail';
import { locateEvidence } from '../../model/continuity';
import { RankedLore, createLoreLookup, loreBrief, rankLore } from '../../model/loreFile';
import { hasContent } from '../../model/markdown';
import { NotYet, notYetFor } from '../../model/manuscriptCheck';
import { sanitizeAliases } from '../../model/naming';
import { freshnessOf } from '../../model/syncFresh';
import {
  ContextThread,
  ThreadBook,
  ThreadFileBase,
  asOf,
  foreshadowingOf,
  isClosed,
  isForeshadowClosed,
  manuscriptThreads,
  plannedFor,
  seedText,
  threadKey,
  threadPlanSpan,
  threadStateAt,
  threadStatus,
} from '../../model/threadFile';
import { timeContextText } from '../../model/timelineFile';
import { renderPlotAheadLines } from '../../context/layers/artifacts';
import { PLOT_AHEAD } from '../../context/layers/focus';
import {
  isLeadCard,
  renderCharacter,
  renderLoreFull,
  renderLoreLine,
  renderPlot,
  renderPlotBrief,
  tailByChars,
} from '../../context/layers/render';
import { CastIndex, buildCastIndex, cardLookup, stateSourcesOf } from '../../views/cast';
import { LoreRecord, buildLoreIndex } from '../../views/lore';
import { PipelineIndex, buildPipelineIndex } from '../../views/pipeline';

/** 字数预算：缺省、上限、下限。 */
export const BRIEF_MAX_CHARS = 12000;
export const BRIEF_CHARS_CAP = 24000;
export const BRIEF_CHARS_FLOOR = 1000;
/** 前文正文几章共享的独立上限（不占 maxChars）：先保最新一章，超了从最早那一章开头略。 */
export const BRIEF_PREV_CHAPTER_CHARS = 20000;
/** 前文正文缺省附几章、最多几章。 */
export const BRIEF_PREV_CHAPTERS = 1;
export const BRIEF_PREV_CHAPTERS_MAX = 3;
/** 共享预算只剩这么点时，更早的章整章不附（附几十个字没用），在「省略」里说。 */
const PREV_MIN_CHARS = 200;
/** 连续性事实：近几章全列、再往前几章只列提到本章角色的。 */
export const BRIEF_RECENT_FACTS = 3;
export const BRIEF_EARLIER_FACTS = 10;
/** 前几章细纲默认带几章。 */
const BRIEF_PREV_PLOTS = 3;
/** R2 设定：前几章定稿细纲「设定」一节出现过的（一句话）。 */
const BRIEF_LORE_R2_CHAPTERS = 2;
/** 设定水位之后、本章之前定稿新事实尾巴最多带几条。 */
const BRIEF_LORE_TAIL_MAX = 3;
/** 设定 R1 关键词扫描额外看的上一章正文末尾字数。 */
const PREV_LORE_TAIL_CHARS = 1500;
/**
 * 连续性事实一块最多占字数预算的几成（只在还要别的块时管；`sections=facts` 单要它时给满）。长篇里一章十几条事实，
 * 不封顶的话这一块把剩下的预算吃光，模型读到的几乎全是事实流水账。放不下的照旧在「省略」里写明。
 */
export const BRIEF_FACTS_SHARE = 0.4;
/** 缺省挑人时看前几章的出场。 */
const PREV_CAST_CHAPTERS = 2;
/** 出场几章以上算高频（给断档）。 */
const FREQUENT_CHAPTERS = 3;
/** 一行里引的处境、原文最多几个字。 */
const STATE_CHARS = 120;
const EVIDENCE_CHARS = 160;
/** 「相关对象」与「省略」第一轮先留出这么多字，之后按实际长度调（{@link settle}）。 */
const FOOTER_RESERVE = 260;
/** 「相关对象」里角色卡、设定、叙事线各最多列几个，多了说「等 N 个」。 */
const RELATED_CARDS = 8;
const RELATED_LORE = 8;
const RELATED_THREADS = 5;

/** 可裁的块（`sections` 参数认的名字）。`style` 含全局要求，`cast` 含提前登场名单，`plot` 含本章细纲与后 3 章边界。 */
export const BRIEF_SECTIONS = ['style', 'lore', 'cast', 'prev', 'facts', 'time', 'threads', 'plot'] as const;
type SectionKey = (typeof BRIEF_SECTIONS)[number];
type BlockKey =
  | 'style'
  | 'guidance'
  | 'lore'
  | 'cast'
  | 'plotPrev'
  | 'facts'
  | 'time'
  | 'threads'
  | 'onstage'
  | 'plotSelf'
  | 'plotAhead';

type VariantLevel = 'full' | 'essential' | 'line' | 'state';

interface EntryVariant {
  level: VariantLevel;
  text: string;
}

interface BlockEntry {
  /** 从最完整到最精简排序（至少 1 个）。 */
  variants: EntryVariant[];
  /** 对应对象标识（用于「相关对象」去重）。 */
  ref?: { kind: 'character' | 'lore'; slug: string };
}

/** 一块：标题、按要紧排好的条目；`designNote` 是按设计不列的说明（不是截断，也写进「省略」）。 */
interface Block {
  key: BlockKey;
  title: string;
  entries: BlockEntry[];
  /** 条目分隔符，缺省 `\n`。 */
  sep?: string;
  /** 单一大块文本（如文风指南、全局要求、本章细纲）：放不下时整块省略。 */
  wholeBlock?: boolean;
  designNote?: string;
  /** 这一块最多占总预算的几成（与别的块同出时才管）。 */
  share?: number;
  /** 丢行时在「省略」里怎么说补查。 */
  howTo: string;
}

export const briefTool: ToolDef = {
  name: 'brief',
  description:
    '写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。' +
    '默认内联：新鲜度告警（前面有没同步或同步后改过的章、跳号）、文风指南、全局要求、相关设定' +
    '（常驻底盘 alwaysInclude 置顶，再是细纲点名、细纲/出场角色卡明面/上一章正文末尾命中的整条含新事实尾巴，放不下降一句话，加前几章定稿出现过的设定一句话；暗设不出）、' +
    '相关人物（剥暗设的角色卡整张→要点→处境一行，保留处境来源章、未同步计划、断档与水位剧透提醒）、前 3 章细纲梗概、近期连续性事实、' +
    '故事时间、进行中的叙事线与伏笔（断线、逾期、本章计划埋或收的置顶，收伏笔附种子所在章号，没到回收章的标「第 b 章前不要揭开」）、' +
    '后文才登场不能提前露脸的人、本章细纲全文（plot:N）与后 3 章关键事件边界。' +
    '「相关对象」只列未完整内联（被降级/丢弃/未附）的对象、细纲点名但没建条目的设定、叙事线全文与远期伏笔种子所在章，按需一轮并发 read。' +
    'chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；' +
    `sections 只取其中几块（${BRIEF_SECTIONS.join(',')}，缺省全给；style 含全局要求，cast 含提前登场名单，plot 含本章细纲与后 3 章边界）；` +
    'includeEvidence=true 时每条连续性事实附正文原文段落；' +
    `prevChapters 附前几章有字的正文（0–${BRIEF_PREV_CHAPTERS_MAX}；不传 sections 时缺省 ${BRIEF_PREV_CHAPTERS}，传了 sections 时缺省 0；` +
    `几章共享独立预算最多 ${BRIEF_PREV_CHAPTER_CHARS} 字、不占 maxChars，先保最新一章，超了从最早那章开头略）；` +
    'includePrevChapter 是旧参数（false 等于 prevChapters=0，true 且没传 prevChapters 时附上一章 1 章）；' +
    `maxChars 字数预算（缺省 ${BRIEF_MAX_CHARS}，最多 ${BRIEF_CHARS_CAP}），放不下的自动降级或在末尾写明省略了什么、怎么补查。`,
  parameters: objectSchema(
    {
      chapter: int('要写的章号（整数，≥ 1）。'),
      characters: str('额外要看的人，逗号或顿号分隔。留空按本章细纲计划出场 + 前 2 章出场 + 主角。'),
      sections: str(`只取这几块，逗号分隔：${BRIEF_SECTIONS.join(',')}。缺省全给。`),
      includeEvidence: bool('连续性事实附正文原文段落（缺省 false，只给事实陈述）。'),
      prevChapters: int(
        `附前几章有字的正文，0–${BRIEF_PREV_CHAPTERS_MAX}（不传 sections 时缺省 ${BRIEF_PREV_CHAPTERS}，传了 sections 时缺省 0）。`
      ),
      includePrevChapter: bool('旧参数，建议用 prevChapters：false 等于 prevChapters=0；true 且没传 prevChapters 时附上一章（1 章）。'),
      maxChars: int(`字数预算，缺省 ${BRIEF_MAX_CHARS}，最多 ${BRIEF_CHARS_CAP}。`),
    },
    ['chapter']
  ),

  check(args) {
    if (chapterArg(args.chapter) === undefined) {
      return 'chapter 要是 ≥ 1 的整数章号。';
    }
    if (args.prevChapters !== undefined && prevChaptersArg(args.prevChapters) === undefined) {
      return PREV_CHAPTERS_ERROR;
    }
    const bad = parseSections(args.sections).bad;
    if (bad.length > 0) {
      return `sections 里不认识：${bad.join('、')}。可选的是：${BRIEF_SECTIONS.join(',')}。`;
    }
    return undefined;
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const no = chapterArg(args.chapter);
    if (no === undefined) {
      return { text: '', error: 'chapter 要是 ≥ 1 的整数章号。' };
    }
    const { keys, bad } = parseSections(args.sections);
    if (bad.length > 0) {
      return { text: '', error: `sections 里不认识：${bad.join('、')}。可选的是：${BRIEF_SECTIONS.join(',')}。` };
    }
    if (args.prevChapters !== undefined && prevChaptersArg(args.prevChapters) === undefined) {
      return { text: '', error: PREV_CHAPTERS_ERROR };
    }
    const asked = typeof args.maxChars === 'number' && Number.isFinite(args.maxChars) ? Math.trunc(args.maxChars) : BRIEF_MAX_CHARS;
    const maxChars = Math.min(BRIEF_CHARS_CAP, Math.max(BRIEF_CHARS_FLOOR, asked));
    const clamped = maxChars !== asked ? `maxChars=${asked} 超出范围，按 ${maxChars} 算` : '';
    const partial = typeof args.sections === 'string' && args.sections.trim() !== '';
    const out = await buildBrief(ctx.project, no, {
      keys,
      extra: splitNames(text(args.characters)),
      evidence: args.includeEvidence === true,
      prevChapters: resolvePrevChapters(args.prevChapters, args.includePrevChapter, partial),
      maxChars,
      ...(clamped ? { clamped } : {}),
    });
    return { text: out, display: { title: `brief 第 ${no} 章`, detail: `${out.length} 字` } };
  },
};

const PREV_CHAPTERS_ERROR = `prevChapters 要是 0–${BRIEF_PREV_CHAPTERS_MAX} 的整数。`;

function prevChaptersArg(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= BRIEF_PREV_CHAPTERS_MAX ? value : undefined;
}

/** 附前几章正文：`prevChapters` 优先；再认旧参数 `includePrevChapter`（false → 0，true → 1）；都没传时不传 sections 附缺省章数、传了不附。 */
export function resolvePrevChapters(prevChapters: unknown, includePrevChapter: unknown, partial: boolean): number {
  const n = prevChaptersArg(prevChapters);
  if (n !== undefined) {
    return n;
  }
  if (typeof includePrevChapter === 'boolean') {
    return includePrevChapter ? 1 : 0;
  }
  return partial ? 0 : BRIEF_PREV_CHAPTERS;
}

/** 拼一份简报（工具体与测试共用）。 */
export async function buildBrief(
  project: NovelProject,
  no: number,
  opts: {
    keys: ReadonlySet<SectionKey>;
    extra: string[];
    evidence: boolean;
    maxChars: number;
    clamped?: string;
    /** 附前几章正文（0–{@link BRIEF_PREV_CHAPTERS_MAX}，共享独立预算，见文件头）；缺省不附。 */
    prevChapters?: number;
  }
): Promise<string> {
  const index = await buildPipelineIndex(project);
  const { plots: allPlots, chapters } = index;
  const plots = project.pairPlots(allPlots, chapters);
  const plot = project.plotFor(no, allPlots, chapters);
  const [cards, entries, book, styleText, configDoc] = await Promise.all([
    project.listCharacters(),
    project.listLore(),
    project.readThreads(),
    opts.keys.has('style') ? project.readStyleGuide().catch(() => '') : Promise.resolve(''),
    opts.keys.has('style') ? project.readSettingDoc('config').catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const loreIndex = await buildLoreIndex(project, { plots: allPlots, entries, cards });
  const loreRecords = new Map(loreIndex.known.map((r) => [r.entry.slug, r]));
  const unknownLoreNames = loreIndex.unknown.map((u) => u.name);
  // 写正文挑线同一个函数；叙事线一块与「相关对象」共用这一份（纯内存，不受 sections 影响）。
  const contextThreads = manuscriptThreads(book, no, plotTextOf(plot));

  const head = headLines(index, no, plot, allPlots);
  const people = pickPeople(no, plot, plots, cards, opts.extra);
  const prevText = await prevChapterSections(project, index, no, opts.prevChapters ?? 0);
  const prevTailForLore = await readPrevTailForLore(project, index, no, prevText);
  // 设定分档：块与「相关对象」共用这一份（纯内存，不受 sections 影响）。
  const lore = rankBriefLore(plot, entries, people, prevTailForLore, unknownLoreNames);
  const seedChapters = seedChaptersFor(book, no);
  // 提前登场名单：块与「相关对象」（后文才登场的人不列卡）共用这一份。
  const notYet = notYetFor(plot, no, plots, cards);
  const tindex: TargetIndex = { chapters: index.chapters, plots: index.plots };
  const blocks: Block[] = [];

  if (opts.keys.has('style')) {
    const sb = styleBlock(styleText);
    if (sb) blocks.push(sb);
    const gb = guidanceBlock(configDoc?.sections['全局要求']);
    if (gb) blocks.push(gb);
  }
  if (opts.keys.has('lore')) {
    blocks.push(loreBlock(no, plot, plots, entries, lore, loreRecords));
  }
  if (opts.keys.has('cast')) {
    const castIndex = await buildCastIndex(project, allPlots, { beforeNo: no });
    blocks.push(castBlock(no, people, stateSourcesOf(project, allPlots, chapters), castIndex));
  }
  if (opts.keys.has('prev')) {
    const pb = plotPrevBlock(no, plots, chapters);
    if (pb) blocks.push(pb);
  }
  if (opts.keys.has('facts')) {
    blocks.push(await factsBlock(project, no, people, chapters, opts.evidence));
  }
  if (opts.keys.has('time')) {
    blocks.push(timeBlock(book, no, index));
  }
  if (opts.keys.has('threads')) {
    blocks.push(threadsBlock(book, no, contextThreads));
  }
  if (opts.keys.has('cast')) {
    blocks.push(onstageBlock(notYet));
  }
  if (opts.keys.has('plot')) {
    const ps = plotSelfBlock(plot, no);
    if (ps) blocks.push(ps);
    const pa = plotAheadBlock(no, plots);
    if (pa) blocks.push(pa);
  }

  const relatedInput: RelatedInput = {
    no,
    plot,
    plots,
    index,
    tindex,
    people,
    notYet,
    entries,
    lore,
    book,
    contextThreads,
    seedChapters,
    inlined: prevText?.inlined ?? new Set(),
  };
  return renderWithin(project, head, blocks, opts.maxChars, opts.clamped, relatedInput, prevText);
}

// ---------------------------------------------------------------- 前文正文

/**
 * 前 `count` 章（按实际存在的章往前数，跳号也认）里有字的正文：按章号正序的区块与截断说明，一章都没有就是 undefined。
 * 共享 {@link BRIEF_PREV_CHAPTER_CHARS}：从最新一章往前分，最新一章先拿满；剩下的给更早的，放不下的从开头略，
 * 剩得太少（{@link PREV_MIN_CHARS}）就整章不附，都写进「省略」。
 */
async function prevChapterSections(
  project: NovelProject,
  index: PipelineIndex,
  no: number,
  count: number
): Promise<PrevChapter | undefined> {
  if (count <= 0) {
    return undefined;
  }
  const before = index.rows.filter((r) => r.no < no);
  const prev = before[before.length - 1];
  const tindex: TargetIndex = { chapters: index.chapters, plots: index.plots };
  const picked: { relPath: string; label: string; target: string; body: string }[] = [];
  for (const row of before.slice(-count)) {
    if (!row.chapter.exists || row.chapter.words <= 0) {
      continue;
    }
    const chapter = index.chapters.find((c) => c.relPath === row.chapter.relPath);
    const body = chapter ? (await project.readChapterText(chapter).catch(() => '')).trim() : '';
    if (body) {
      picked.push({
        relPath: row.chapter.relPath,
        label: row === prev ? '上一章全文' : '前文正文',
        target: formatTarget(project, row.chapter.relPath, tindex),
        body,
      });
    }
  }
  if (picked.length === 0) {
    return undefined;
  }
  const multi = picked.length > 1;
  const limit = multi
    ? `前 ${picked.length} 章共享的独立上限 ${BRIEF_PREV_CHAPTER_CHARS} 字（先保最新一章）`
    : `独立上限 ${BRIEF_PREV_CHAPTER_CHARS} 字`;
  const sections: (string | undefined)[] = picked.map(() => undefined);
  const notes: (string | undefined)[] = picked.map(() => undefined);
  let left = BRIEF_PREV_CHAPTER_CHARS;
  for (let i = picked.length - 1; i >= 0; i--) {
    const { label, target, body } = picked[i];
    const who = multi ? `${label}（${target}）` : label;
    if (left < Math.min(PREV_MIN_CHARS, body.length)) {
      notes[i] = `- ${who}：正文 ${body.length} 字，${limit}已被后面的章用完，没附；补查：read ${target}`;
      continue;
    }
    const shown = tailByChars(body, left);
    const kept = shown.replace(/^……（前略）\n\n/u, '').length;
    left -= kept;
    sections[i] = `## ${label}（${target}）\n${shown}`;
    const lost = body.length - kept;
    if (lost > 0) {
      notes[i] = `- ${who}：正文 ${body.length} 字超出${limit}，只附末尾，前面略了 ${lost} 字；补查：read ${target}`;
    }
  }
  return {
    sections: sections.filter((s): s is string => !!s),
    notes: notes.filter((s): s is string => !!s),
    inlined: new Set(picked.filter((_, i) => sections[i] !== undefined).map((p) => p.relPath)),
    lastBody: picked.length > 0 ? picked[picked.length - 1].body : undefined,
    lastRelPath: picked.length > 0 ? picked[picked.length - 1].relPath : undefined,
  };
}

interface PrevChapter {
  /** 按章号正序。 */
  sections: string[];
  notes: string[];
  /** 附了全文的章（正文相对路径），「相关对象」不再列。 */
  inlined: ReadonlySet<string>;
  /** 读到的最后一章正文（供 R1 设定扫描复用，避免重复读盘）。 */
  lastBody?: string;
  lastRelPath?: string;
}

/** 取上一章正文末尾 {@link PREV_LORE_TAIL_CHARS} 字，供设定 R1 关键词扫描。 */
async function readPrevTailForLore(
  project: NovelProject,
  index: PipelineIndex,
  no: number,
  prevText: PrevChapter | undefined
): Promise<string> {
  const before = index.rows.filter((r) => r.no < no);
  const prev = before[before.length - 1];
  if (!prev || !prev.chapter.exists || prev.chapter.words <= 0) {
    return '';
  }
  let body = '';
  if (prevText?.lastRelPath === prev.chapter.relPath && prevText.lastBody) {
    body = prevText.lastBody;
  } else {
    const chapter = index.chapters.find((c) => c.relPath === prev.chapter.relPath);
    body = chapter ? (await project.readChapterText(chapter).catch(() => '')).trim() : '';
  }
  if (!body) {
    return '';
  }
  return body.length > PREV_LORE_TAIL_CHARS ? body.slice(-PREV_LORE_TAIL_CHARS) : body;
}

// ---------------------------------------------------------------- 文风 / 全局要求 / 前后细纲

function styleBlock(styleText: string): Block | undefined {
  const trimmed = styleText.trim();
  if (!trimmed) {
    return undefined;
  }
  return {
    key: 'style',
    title: '文风指南',
    entries: [plainEntry(demoteHeadings(trimmed))],
    wholeBlock: true,
    howTo: 'read style',
  };
}

function guidanceBlock(raw: string | undefined): Block | undefined {
  const trimmed = raw?.trim() ?? '';
  if (!hasContent(trimmed)) {
    return undefined;
  }
  return {
    key: 'guidance',
    title: '全局要求',
    entries: [plainEntry(demoteHeadings(trimmed))],
    wholeBlock: true,
    howTo: 'read config#全局要求',
  };
}

function plotPrevBlock(no: number, plots: readonly Plot[], chapters: readonly Chapter[]): Block | undefined {
  const prevPlots = plots.filter((p) => p.no < no).slice(-BRIEF_PREV_PLOTS);
  if (prevPlots.length === 0) {
    return undefined;
  }
  const entries = prevPlots.map((p) => {
    const chapter = chapters.find((c) => c.order === p.no);
    const tag = !p.sourceHash
      ? '计划'
      : chapter && freshnessOf(p.sourceHash, chapter) === 'stale'
        ? '同步后改过'
        : '已同步';
    return plainEntry(renderPlotBrief(p, '上文', tag));
  });
  return {
    key: 'plotPrev',
    title: '前几章细纲',
    entries,
    sep: '\n\n',
    howTo: 'brief sections=prev 单独看，或 read plot:N',
  };
}

function plotSelfBlock(plot: Plot | undefined, no: number): Block | undefined {
  if (!plot) {
    return undefined;
  }
  return {
    key: 'plotSelf',
    title: '本章细纲',
    entries: [plainEntry(demoteHeadings(renderPlot(plot)))],
    wholeBlock: true,
    howTo: `read plot:${no}`,
  };
}

function plotAheadBlock(no: number, plots: readonly Plot[]): Block | undefined {
  const ahead = plots
    .filter((p) => p.no > no && p.no <= no + PLOT_AHEAD && isPlotFilled(p.sections))
    .map((p) => ({ no: p.no, plot: p }));
  if (ahead.length === 0) {
    return undefined;
  }
  return {
    key: 'plotAhead',
    title: '后续章节预告（边界，不要在本章提前写掉）',
    entries: renderPlotAheadLines(ahead).map(plainEntry),
    howTo: 'brief sections=plot 单独看，或 read 后几章 plot:N',
  };
}

// ---------------------------------------------------------------- 切片头

function headLines(index: PipelineIndex, no: number, plot: Plot | undefined, allPlots: readonly Plot[]): string[] {
  const row = index.byNo.get(no);
  const lines = [`# 第 ${no} 章写前简报（只看第 ${no} 章之前，防剧透）`];
  const plotState = !plot
    ? '还没有细纲'
    : !row?.plot.filled
      ? `plot:${no}（只有骨架，关键事件还空着）`
      : `plot:${no}（${plot.sourceHash ? '已同步' : '计划'}）`;
  const words = row?.chapter.exists ? row.chapter.words : 0;
  const chapterState = words > 0 ? `已有 ${words} 字（${row?.summary.stale ? '待同步' : '已同步'}；这是重写，旧稿不必照抄）` : '未写';
  lines.push(`目标：第 ${no} 章${plot?.title ? `《${plot.title}》` : ''}｜细纲：${plotState}｜正文：${chapterState}`);
  if (!plot) {
    lines.push(`第 ${no} 章还没有细纲：人物按前 ${PREV_CAST_CHAPTERS} 章出场与主角挑，叙事线与设定只按前文现状算。`);
  }
  const orphans = allPlots.filter((p) => p.no === no && p !== plot);
  if (orphans.length > 0) {
    lines.push(`⚠ 第 ${no} 章另有 ${orphans.length} 份孤儿细纲（正文改名留下的，内容不作数，作者在工程页处理）`);
  }

  const before = index.rows.filter((r) => r.no < no);
  const prev = before[before.length - 1];
  if (!prev) {
    lines.push(no === 1 ? '这是第 1 章：前面没有内容。' : `第 ${no} 章之前一章都没有（细纲、正文都没有）。`);
  } else {
    const jump = prev.no < no - 1 ? `；第 ${prev.no + 1}${prev.no + 1 < no - 1 ? `–${no - 1}` : ''} 章不存在（跳号）` : '';
    const state = prev.chapter.words > 0 ? (prev.summary.stale ? (prev.summary.exists ? '同步后正文又改过' : '正文没同步') : '已同步') : '还没写正文';
    lines.push(`上一章：第 ${prev.no} 章${prev.title ? `《${prev.title}》` : ''}（${state}）${jump}`);
    if (prev.chapter.words > 0 && prev.summary.stale) {
      lines.push(
        `⚠ 第 ${prev.no} 章${prev.summary.exists ? '同步之后正文又改过' : '正文还没同步'}：它的连续性事实不作数、人物处境按它的细纲${prev.summary.exists ? '旧快照' : '计划'}算。` +
          `先 sync chapter=${prev.no} 再查更准。`
      );
    }
  }
  const stale = before.filter((r) => r !== prev && r.chapter.words > 0 && r.summary.stale).map((r) => r.no);
  if (stale.length > 0) {
    lines.push(`⚠ 更早还有 ${describeNos(stale)} 待同步：那几章的事实与处境可能是旧的（用 sync 逐章同步；章多请作者在工程页批量同步）。`);
  }
  return lines;
}

// ---------------------------------------------------------------- 故事时间

function timeBlock(book: ThreadBook, no: number, index: PipelineIndex): Block {
  const lines: string[] = [];
  const tl = book.timeline;
  const ctx = tl?.exists ? timeContextText(tl, no, 'write') : undefined;
  if (ctx) {
    lines.push(...ctx.split('\n').filter(Boolean));
  }
  if (no === 1 || !ctx) {
    const calendar = index.config.calendar?.trim() || '简单历（缺省）';
    const start = index.config.storyStart?.trim();
    lines.push(`历法：${calendar}；故事起点（第 1 章那天）：${start || '没写'}（在 config 的 frontmatter 里）`);
    if (no > 1) {
      lines.push('前面各章细纲还没记「故事时间」：本章的时间按「时间地点」一节与前文正文自己接。');
    }
  }
  return { key: 'time', title: '故事时间', entries: lines.map(plainEntry), howTo: 'brief sections=time 单独看' };
}

// ---------------------------------------------------------------- 叙事线与伏笔

function plotTextOf(plot: Plot | undefined): string {
  return plot ? [plot.title, ...Object.values(plot.sections)].join('\n') : '';
}

interface SeedChapter {
  name: string;
  chapter: number;
}

/** 计划事件挂在哪条线上：写了线名找那条线，没写是未归线的那一份。 */
function threadFileOf(book: ThreadBook, line: string | undefined): ThreadFileBase | undefined {
  return line ? book.threads.find((t) => threadKey(t.name) === threadKey(line)) : book.unfiled;
}

/** 伏笔最早埋在第几章（第 `no` 章之前实际发生的「埋」，计划的不算）；没埋过是 undefined。 */
function plantChapterOf(file: ThreadFileBase, foreshadowing: string, no: number): number | undefined {
  const key = threadKey(foreshadowing);
  const chapters = file.events
    .filter((e) => !e.planned && e.chapter < no && e.type === '埋' && e.foreshadowing && threadKey(e.foreshadowing) === key)
    .map((e) => e.chapter);
  return chapters.length > 0 ? Math.min(...chapters) : undefined;
}

/** 本章计划「收」的伏笔对应的埋下章号（第 N 章之前的实际事件）。 */
function seedChaptersFor(book: ThreadBook, no: number): SeedChapter[] {
  const out: SeedChapter[] = [];
  for (const { line, event } of plannedFor(book, no)) {
    if (!event.foreshadowing || event.type !== '收') {
      continue;
    }
    const file = threadFileOf(book, line);
    const chapter = file ? plantChapterOf(file, event.foreshadowing, no) : undefined;
    const key = threadKey(event.foreshadowing);
    if (chapter !== undefined && !out.some((s) => s.chapter === chapter && threadKey(s.name) === key)) {
      out.push({ name: event.foreshadowing, chapter });
    }
  }
  return out;
}

function threadsBlock(book: ThreadBook, no: number, contextThreads: readonly ContextThread[]): Block {
  const alerts: string[] = [];
  for (const full of book.threads) {
    const t = asOf(full, no);
    if (isClosed(threadStatus(t))) {
      continue;
    }
    const st = threadStateAt(t, no - 1);
    if (st.stalled) {
      alerts.push(`⚠ 断线：「${t.name}」（${t.kind}）已 ${st.gap} 章没动（最近第 ${st.lastActive} 章）`);
    }
    if (st.overdue) {
      alerts.push(`⚠ 逾期：「${t.name}」过了计划收束的第 ${threadPlanSpan(t).to} 章还没收束`);
    }
  }
  const files: ThreadFileBase[] = [...book.threads, book.unfiled];
  for (const file of files) {
    for (const f of foreshadowingOf(asOf(file, no), no - 1, file.events)) {
      if (!isForeshadowClosed(f.status) && f.overdue) {
        alerts.push(`⚠ 伏笔〈${f.name}〉过了计划回收的第 ${f.resolveBy} 章还没收`);
      }
    }
  }
  for (const { line, event } of plannedFor(book, no)) {
    if (!event.foreshadowing || (event.type !== '埋' && event.type !== '收' && event.type !== '强化')) {
      continue;
    }
    const file = threadFileOf(book, line);
    const def = file?.foreshadowing.find((f) => threadKey(f.name) === threadKey(event.foreshadowing!));
    const seed = event.type === '收' && file ? seedText({ name: event.foreshadowing, what: def?.what ?? '' }, file.events) : '';
    const plant = event.type === '收' && file ? plantChapterOf(file, event.foreshadowing, no) : undefined;
    const seedNoNote = plant !== undefined && !seed.includes(`第 ${plant} 章`) ? `（种子在第 ${plant} 章）` : '';
    alerts.push(
      `本章计划${event.type}〈${event.foreshadowing}〉${line ? `（「${line}」）` : ''}${event.what ? `——${event.what}` : ''}${seed ? `；种子：${seed}` : ''}${seedNoNote}`
    );
  }
  const lines = [...alerts, ...contextThreads.map((c) => c.line)];
  return {
    key: 'threads',
    title: '叙事线与伏笔',
    entries: (lines.length > 0 ? lines : ['（没有进行中、与本章有关的叙事线）']).map(plainEntry),
    howTo: 'brief sections=threads 单独看，或 read「相关对象」里的 thread:名',
  };
}

// ---------------------------------------------------------------- 人物

interface Person {
  label: string;
  names: string[];
  card?: CharacterCard;
  why: string[];
}

function pickPeople(no: number, plot: Plot | undefined, plots: readonly Plot[], cards: CharacterCard[], extra: string[]): Person[] {
  const find = cardLookup(cards);
  const out = new Map<string, Person>();
  const add = (name: string, why: string, aliases: readonly string[] = []): void => {
    if (!name.trim()) {
      return;
    }
    const card = find({ name, aliases: [...aliases] });
    const key = card ? `card:${card.slug}` : `name:${name.trim()}`;
    const had = out.get(key);
    if (had) {
      if (!had.why.includes(why)) had.why.push(why);
      return;
    }
    out.set(key, {
      label: card?.name ?? name.trim(),
      names: card ? [card.name, ...sanitizeAliases(card.aliases, card.name)] : [name.trim(), ...sanitizeAliases([...aliases], name)],
      ...(card ? { card } : {}),
      why: [why],
    });
  };
  for (const name of extra) {
    add(name, '你点名');
  }
  for (const name of plot?.characters ?? []) {
    add(name, '本章细纲计划出场');
  }
  for (const p of plots.filter((x) => x.no < no).slice(-PREV_CAST_CHAPTERS).reverse()) {
    if (p.sourceHash && p.cast.length > 0) {
      for (const c of p.cast) add(c.name, `第 ${p.no} 章出场`, c.aliases);
    } else {
      for (const name of p.characters) add(name, `第 ${p.no} 章计划出场（未同步）`);
    }
  }
  for (const card of cards.filter(isLeadCard)) {
    add(card.name, '主角');
  }
  return [...out.values()];
}

function castBlock(
  no: number,
  people: Person[],
  sources: ReturnType<typeof stateSourcesOf>,
  index: CastIndex
): Block {
  const entries: BlockEntry[] = [];
  for (const p of people) {
    const member = p.card
      ? index.known.find((m) => m.card?.slug === p.card!.slug)
      : index.unknown.find((m) => [m.name, ...m.aliases].some((n) => p.names.includes(n)));
    const { best, newerPlan } = sourcedStateOf(p.names, sources, no);
    const last = member?.plots[member.plots.length - 1];
    const frequent = (p.card && isLeadCard(p.card)) || (member?.plots.length ?? 0) >= FREQUENT_CHAPTERS;
    const seen =
      last === undefined
        ? p.card
          ? '前文同步过的章里没出过场'
          : '没有角色卡，前文同步过的章里也没出过场（本章新登场？）'
        : `上次出场第 ${last} 章${frequent && member?.gap !== undefined ? `（断档 ${member.gap} 章）` : ''}`;
    const state = best ? clip(describeSourcedState(best), STATE_CHARS) : '处境：前文细纲「状态变更」没写到';
    const extra: string[] = [];
    if (newerPlan) {
      extra.push(`第 ${newerPlan.chapter} 章计划（未同步）另写：${clip(newerPlan.text, STATE_CHARS / 2)}`);
    }
    if (p.card && (p.card.updatedThrough ?? 0) >= no) {
      extra.push(`⚠ 角色卡已读到第 ${p.card.updatedThrough} 章（不早于本章），卡上可能写着本章之后的事，别照搬`);
    }
    const stateLine = `- ${p.label}〔${p.why.join('；')}〕${state}。${seen}${extra.length > 0 ? `\n  ${extra.join('；')}` : ''}`;
    if (p.card) {
      const fullCard = demoteHeadings(renderCharacter(p.card, false, false));
      const essentialCard = demoteHeadings(renderCharacter(p.card, true, false));
      const variants: EntryVariant[] = [{ level: 'full', text: `${fullCard}\n${stateLine}` }];
      if (essentialCard !== fullCard) {
        variants.push({ level: 'essential', text: `${essentialCard}\n${stateLine}` });
      }
      variants.push({ level: 'state', text: stateLine });
      entries.push({ variants, ref: { kind: 'character', slug: p.card.slug } });
    } else {
      entries.push({ variants: [{ level: 'state', text: stateLine }] });
    }
  }
  return {
    key: 'cast',
    title: '相关人物（已剥暗设，含处境与断档）',
    entries:
      entries.length > 0
        ? entries
        : [plainEntry('（本章细纲没排人、前两章也没人出场，又没有标「主角」的卡：用 characters 参数点名）')],
    sep: '\n\n',
    howTo: 'brief characters=… 只看某几个人，或 read character:名（写正文时别照搬「暗设」）',
  };
}

function onstageBlock(list: readonly NotYet[]): Block {
  return {
    key: 'onstage',
    title: '禁止提前登场（后文才首次出场）',
    entries: (list.length > 0 ? list.map((x) => `- ${x.name}（第 ${x.no} 章才登场）`) : ['（没有）']).map(plainEntry),
    howTo: 'brief sections=cast 单独看',
  };
}

// ---------------------------------------------------------------- 连续性事实

async function factsBlock(
  project: NovelProject,
  no: number,
  people: Person[],
  chapters: readonly Chapter[],
  evidence: boolean
): Promise<Block> {
  const all = await project.finalizedFacts(no);
  const names = [...new Set(people.flatMap((p) => p.names))].filter((n) => n.trim().length >= 2);
  const recentFrom = no - BRIEF_RECENT_FACTS;
  const earlierFrom = recentFrom - BRIEF_EARLIER_FACTS;
  const lines: string[] = [];
  let unrelated = 0;
  let older = 0;
  for (const ch of [...all].reverse()) {
    if (ch.no < earlierFrom) {
      older += ch.facts.length;
      continue;
    }
    const facts = ch.no >= recentFrom ? ch.facts : ch.facts.filter((f) => names.some((n) => f.statement.includes(n)));
    unrelated += ch.facts.length - facts.length;
    if (facts.length === 0) {
      continue;
    }
    const chapter = evidence ? chapters.find((c) => c.order === ch.no && c.wordCount > 0) : undefined;
    const body = chapter ? await project.readChapterText(chapter).catch(() => '') : '';
    for (const f of facts) {
      let line = `- 第 ${ch.no} 章：${f.statement}`;
      if (evidence) {
        const passage = f.evidence && body ? locateEvidence(body, [f.evidence]).passages[0] : undefined;
        line += `\n  原文：${passage ? clip(passage, EVIDENCE_CHARS) : '（正文里找不到这句证据，以事实为准）'}`;
      }
      lines.push(line);
    }
  }
  const notes = [
    unrelated > 0 ? `第 ${Math.max(1, earlierFrom)}–${recentFrom - 1} 章里与本章角色无关的 ${unrelated} 条` : '',
    older > 0 ? `第 ${earlierFrom - 1} 章及更早的 ${older} 条` : '',
  ].filter(Boolean);
  return {
    key: 'facts',
    title: `近期连续性事实（近 ${BRIEF_RECENT_FACTS} 章全列，再往前 ${BRIEF_EARLIER_FACTS} 章只列涉及本章角色的）`,
    entries: (lines.length > 0 ? lines : ['（前面没有同步过、带连续性事实的章）']).map(plainEntry),
    ...(notes.length > 0
      ? { designNote: `连续性事实按设计没列：${notes.join('；')}（要查用 search to=${no - 1}，或 read plot:N#连续性事实）` }
      : {}),
    share: BRIEF_FACTS_SHARE,
    howTo: 'brief sections=facts 单独看，或 read plot:N#连续性事实',
  };
}

// ---------------------------------------------------------------- 设定

/**
 * 本章的设定分档（`rankLore`，与装配器 lore 层同一份口径）：常驻底盘 → 本章细纲「设定」一节点名 → 关键词命中。
 * 命中看本章细纲全文、本章出场的人（细纲计划出场、`characters` 点名）角色卡明面（`renderCharacter` 不带暗设）、
 * 以及上一章正文末尾 {@link PREV_LORE_TAIL_CHARS} 字；暗设里的词不会把条目牵进来。
 */
function rankBriefLore(
  plot: Plot | undefined,
  entries: readonly LoreEntry[],
  people: readonly Person[],
  prevTail: string,
  unknownNames: readonly string[]
): RankedLore[] {
  const onStage = people.filter(
    (p): p is Person & { card: CharacterCard } => !!p.card && p.why.some((w) => w === '本章细纲计划出场' || w === '你点名')
  );
  const named = plot?.lore ?? [];
  return rankLore(entries, {
    named,
    haystacks: [
      { text: plotTextOf(plot), where: '本章细纲' },
      ...onStage.map((p) => ({ text: renderCharacter(p.card, false, false), where: `${p.card.name}的角色卡` })),
      ...(prevTail ? [{ text: prevTail, where: '上一章正文末尾' }] : []),
    ],
    names: [...unknownNames, ...named.map((l) => l.name)],
  });
}

/** 条目整合到的章不早于本章：可能写着本章之后的事（与装配器 lore 层的 `spoilerNote` 同一条线）。不用提醒是空串。 */
function loreSpoilerNote(entry: LoreEntry, no: number): string {
  return entry.updatedThrough !== undefined && entry.updatedThrough >= no
    ? `⚠ 条目整合到第 ${entry.updatedThrough} 章，可能含第 ${no} 章之后才发生的事，别照搬`
    : '';
}

function loreBlock(
  no: number,
  plot: Plot | undefined,
  plots: readonly Plot[],
  entries: readonly LoreEntry[],
  ranked: readonly RankedLore[],
  records: ReadonlyMap<string, LoreRecord>
): Block {
  const lookup = createLoreLookup(entries);
  const renderRanked = (r: RankedLore): BlockEntry => {
    const { entry } = r;
    const tags = [
      r.rank === 'always' ? '常驻底盘' : '',
      r.line?.note ? `本章：${r.line.note}` : '',
      r.rank === 'mentioned' ? `${r.where ?? '上下文'}提到「${r.hit}」` : '',
    ].filter(Boolean);
    const spoilerLine = loreSpoilerNote(entry, no);
    const rec = records.get(entry.slug);
    const tail = rec ? takeLast(rec.pending.filter((f) => f.no < no), BRIEF_LORE_TAIL_MAX) : [];
    const fullBody = demoteHeadings(renderLoreFull(entry, tail, false));
    const fullText = [fullBody, tags.length > 0 ? `（${tags.join('｜')}）` : '', spoilerLine].filter(Boolean).join('\n');
    const lineText = `- ${entry.title}${entry.category ? `〔${entry.category}〕` : ''}：${loreBrief(entry) || '（条目只有标题）'}${tags.map((t) => `｜${t}`).join('')}${spoilerLine ? `\n  ${spoilerLine}` : ''}`;
    return {
      variants: [
        { level: 'full', text: fullText },
        { level: 'line', text: lineText },
      ],
      ref: { kind: 'lore', slug: entry.slug },
    };
  };
  // 常驻置顶；细纲点名的按细纲顺序（还没有条目的也在这里说一句）；再是 R1 命中的；最后是 R2 前几章定稿出现过的（一句话）。
  const items: BlockEntry[] = ranked.filter((r) => r.rank === 'always').map(renderRanked);
  for (const line of plot?.lore ?? []) {
    const entry = lookup.find(line.name);
    if (!entry) {
      items.push(
        plainEntry(`- ${line.name}${line.category ? `〔${line.category}〕` : ''}：还没有条目${line.note ? `｜本章：${line.note}` : ''}`)
      );
      continue;
    }
    const r = ranked.find((x) => x.entry.slug === entry.slug);
    if (r?.rank === 'named' && r.line === line) {
      items.push(renderRanked(r));
    }
  }
  items.push(...ranked.filter((r) => r.rank === 'mentioned').map(renderRanked));

  const taken = new Set(ranked.map((r) => r.entry.slug));
  const recent = plots.filter((p) => p.no < no && p.sourceHash && p.lore).slice(-BRIEF_LORE_R2_CHAPTERS).reverse();
  for (const p of recent) {
    for (const line of p.lore ?? []) {
      const entry = lookup.find(line.name);
      if (!entry || taken.has(entry.slug)) {
        continue;
      }
      taken.add(entry.slug);
      const spoiler = loreSpoilerNote(entry, no);
      items.push({
        variants: [{ level: 'line', text: `${renderLoreLine(entry)}｜第 ${p.no} 章出现过${spoiler ? `\n  ${spoiler}` : ''}` }],
        ref: { kind: 'lore', slug: entry.slug },
      });
    }
  }

  return {
    key: 'lore',
    title: '相关设定（已剥暗设，常驻/点名/命中给整条，近章出现给一句话）',
    entries:
      items.length > 0
        ? items
        : [
            plainEntry(
              plot?.lore === undefined
                ? '（本章细纲没有「设定」一节，细纲、出场角色卡与上一章末尾也没提到已有条目）'
                : '（本章细纲没点名设定，也没提到已有条目）'
            ),
          ],
    sep: '\n\n',
    howTo: 'brief sections=lore 单独看，或 read lore:名（写正文时别照搬「暗设」）',
  };
}

// ---------------------------------------------------------------- 相关对象

interface RelatedInput {
  no: number;
  plot: Plot | undefined;
  /** 每个章号认下的那一份细纲（`pairPlots`）。 */
  plots: readonly Plot[];
  index: PipelineIndex;
  tindex: TargetIndex;
  people: readonly Person[];
  notYet: readonly { name: string }[];
  entries: readonly LoreEntry[];
  lore: readonly RankedLore[];
  book: ThreadBook;
  contextThreads: readonly ContextThread[];
  seedChapters: readonly SeedChapter[];
  /** 已经附了全文的章（正文相对路径）：不再列。 */
  inlined: ReadonlySet<string>;
}

interface InlineState {
  /** 完整内联的块 key（没有降级/丢弃）。 */
  fullBlocks: ReadonlySet<BlockKey>;
  /** 完整内联的角色卡 slug。 */
  fullCards: ReadonlySet<string>;
  /** 完整内联的设定 slug。 */
  fullLore: ReadonlySet<string>;
  /** 被丢弃的 R2 设定 slug（需要提示补查）。 */
  droppedLore: ReadonlySet<string>;
  /** 因预算被整块丢弃的块（style / guidance）。 */
  droppedWhole: ReadonlySet<BlockKey>;
}

/**
 * 「相关对象」（瘦身版）：已完整内联进简报的不再重复列；只列被降级 / 丢弃 / 未内联的对象、
 * 细纲点名但还没建条目的设定、叙事线全文、远期伏笔种子所在章。
 *
 * 对象名一律经 `formatTarget`（带两份列表：同号多份正文、孤儿细纲退回路径，章号点不准的不冒充对象名）。
 */
function relatedLines(project: NovelProject, x: RelatedInput, state: InlineState): string[] {
  const name = (rel: string) => formatTarget(project, rel, x.tindex);
  const lines: string[] = [];
  if (state.droppedWhole.has('style')) {
    lines.push('- style（文风指南，超出预算未内联）');
  }
  if (state.droppedWhole.has('guidance')) {
    lines.push('- config#全局要求（全局要求，超出预算未内联）');
  }
  if (x.plot && !state.fullBlocks.has('plotSelf')) {
    lines.push(`- ${name(x.plot.relPath)}（本章细纲）`);
  }
  const ahead = x.plots.filter((p) => p.no > x.no && p.no <= x.no + PLOT_AHEAD && isPlotFilled(p.sections));
  if (ahead.length > 0 && !state.fullBlocks.has('plotAhead')) {
    lines.push(`- ${ahead.map((p) => name(p.relPath)).join('、')}（后几章计划，别写穿）`);
  }
  const before = x.index.rows.filter((r) => r.no < x.no);
  const prev = before[before.length - 1];
  if (prev && prev.chapter.exists && prev.chapter.words > 0 && !x.inlined.has(prev.chapter.relPath)) {
    lines.push(`- ${name(prev.chapter.relPath)}（上一章正文，接住结尾）`);
  }

  const later = new Set(x.notYet.map((n) => n.name));
  const cards = x.people
    .filter(
      (p): p is Person & { card: CharacterCard } =>
        !!p.card && !state.fullCards.has(p.card.slug) && !p.names.some((n) => later.has(n))
    )
    .map((p) => {
      const spoiler = (p.card.updatedThrough ?? 0) >= x.no ? `（⚠ 卡片水位第 ${p.card.updatedThrough} 章，可能写着本章之后的事）` : '';
      return `${name(p.card.relPath)}${spoiler}`;
    });
  if (cards.length > 0) {
    lines.push(`- ${capped(cards, RELATED_CARDS)}`);
  }

  const loreRels = [
    ...x.lore.filter((r) => !state.fullLore.has(r.entry.slug)).map((r) => r.entry.relPath),
    ...x.entries.filter((e) => state.droppedLore.has(e.slug)).map((e) => e.relPath),
  ];
  const lore = unique(loreRels.map(name));
  if (lore.length > 0) {
    lines.push(`- ${capped(lore, RELATED_LORE)}`);
  }

  const lookup = createLoreLookup(x.entries);
  const unfiled = (x.plot?.lore ?? [])
    .filter((line) => !lookup.find(line.name))
    .map((line) => `${line.name}${line.category ? `〔${line.category}〕` : ''}（还没有条目）`);
  if (unfiled.length > 0) {
    lines.push(`- 未建条目设定：${capped(unfiled, RELATED_LORE)}`);
  }

  const threadRels = [
    ...x.contextThreads.map((c) => c.relPath),
    ...plannedFor(x.book, x.no).map(({ line }) => threadFileOf(x.book, line)?.relPath),
  ].filter((rel): rel is string => !!rel);
  const threads = unique(threadRels.map(name));
  if (threads.length > 0) {
    lines.push(`- ${capped(threads, RELATED_THREADS)}`);
  }

  const seedTargets: string[] = [];
  for (const seed of x.seedChapters) {
    const row = x.index.byNo.get(seed.chapter);
    if (!row?.chapter.exists || row.chapter.words <= 0 || x.inlined.has(row.chapter.relPath)) {
      continue;
    }
    seedTargets.push(`${name(row.chapter.relPath)}（伏笔〈${seed.name}〉种子所在章）`);
  }
  if (seedTargets.length > 0) {
    lines.push(`- ${seedTargets.join('、')}`);
  }
  return lines;
}

function unique(list: readonly string[]): string[] {
  return [...new Set(list)];
}

/** 最多列 max 个，多了说「等 N 个」（第 2 条）。 */
function capped(list: readonly string[], max: number): string {
  const head = list.slice(0, max).join('、');
  return list.length > max ? `${head} 等 ${list.length} 个` : head;
}

// ---------------------------------------------------------------- 预算与渲染

/** 预算优先级（先扣与零头补给的顺序）：本章细纲与硬约束最先保，其次文风、人物、设定、前情。 */
const PRIORITY: BlockKey[] = [
  'plotSelf',
  'onstage',
  'time',
  'threads',
  'plotAhead',
  'style',
  'guidance',
  'cast',
  'lore',
  'plotPrev',
  'facts',
];

/** 按 {@link PRIORITY} 先整块扣预算的块（本章任务与硬约束）；其余块再 {@link waterFill} 平分剩下的。 */
const FIRST_KEYS = new Set<BlockKey>(['plotSelf', 'onstage']);

/** 放在前文正文之前的块（静态底盘 + 前情脉络）；其余块放在前文正文之后（强约束与本章任务置底）。 */
const BEFORE_PREV_KEYS = new Set<BlockKey>(['style', 'guidance', 'lore', 'cast', 'plotPrev', 'facts']);

/** 每一块归哪个 `sections` 名：「省略」压成一行时按块写补查。 */
const SECTION_OF: Record<BlockKey, SectionKey> = {
  style: 'style',
  guidance: 'style',
  lore: 'lore',
  cast: 'cast',
  onstage: 'cast',
  plotPrev: 'prev',
  facts: 'facts',
  time: 'time',
  threads: 'threads',
  plotSelf: 'plot',
  plotAhead: 'plot',
};

const RELATED_TITLE = '## 相关对象（按需补查，一轮并发 read）';
const OMITTED_TITLE = '## 省略';

interface FilledBlock {
  kept: { entry: BlockEntry; variant: EntryVariant }[];
  used: number;
  dropped: number;
}

/** 一块的标题开销：`## ` + 标题 + 换行，加上与前一块之间的空行（各块以 `\n\n` 相接）。 */
function headCost(b: Block): number {
  return b.title.length + 6;
}

/** 块名（标题去掉括号里的说明）。 */
function blockLabel(b: Block): string {
  return b.title.replace(/（.*$/u, '');
}

/**
 * 在 `cap` 字以内填充一块：
 * 1. 全员整条/整张放得下直接全放；
 * 2. 放不下时先按优先级用最精简形态（`variants` 最后一项）尽量保住更多人/条；
 * 3. 再按剩余空间分两趟从精简往完整升级（先升到中间档如要点，再升到整张/整条）。
 */
function fillBlock(b: Block, cap: number): FilledBlock {
  const titleCost = headCost(b);
  const sepLen = (b.sep ?? '\n').length;
  if (b.entries.length === 0 || cap < titleCost) {
    return { kept: [], used: 0, dropped: b.entries.length };
  }
  const avail = cap - titleCost;
  // 快速路径：全部最完整形态都能放下。
  const fullBody = b.entries.reduce((n, e) => n + e.variants[0].text.length, 0) + sepLen * (b.entries.length - 1);
  if (fullBody <= avail) {
    return {
      kept: b.entries.map((entry) => ({ entry, variant: entry.variants[0] })),
      used: titleCost + fullBody,
      dropped: 0,
    };
  }
  // 第一趟：按优先级用最精简形态尽量多保条目。
  const picked: { entry: BlockEntry; idx: number }[] = [];
  let bodyUsed = 0;
  for (const entry of b.entries) {
    const idx = entry.variants.length - 1;
    const add = (picked.length > 0 ? sepLen : 0) + entry.variants[idx].text.length;
    if (bodyUsed + add > avail) {
      break;
    }
    picked.push({ entry, idx });
    bodyUsed += add;
  }
  // 第二趟：分档升级（先给有中间档的升到中间档，再按优先级升到最完整档）。
  for (let target = 1; target >= 0; target--) {
    for (const item of picked) {
      const want = Math.min(target, item.entry.variants.length - 1);
      if (item.idx <= want) {
        continue;
      }
      const delta = item.entry.variants[want].text.length - item.entry.variants[item.idx].text.length;
      if (bodyUsed + delta <= avail) {
        item.idx = want;
        bodyUsed += delta;
      }
    }
  }
  return {
    kept: picked.map(({ entry, idx }) => ({ entry, variant: entry.variants[idx] })),
    used: picked.length > 0 ? titleCost + bodyUsed : 0,
    dropped: b.entries.length - picked.length,
  };
}

/**
 * 按预算渲染，**保证不超 maxChars**（前文正文与它的省略说明在预算之外，按输出顺序插入）：
 *
 * 1. 「相关对象」与「省略」的长度取决于丢了什么：先按 {@link FOOTER_RESERVE} 留位排一轮，超了就加大留位重排（{@link settle}）；
 * 2. 逐条写的「省略」写不下（块全丢了还超，或者为了它挤掉了本章细纲 / 禁止提前登场）：压成一行（列全没放全的块名，
 *    补查按块写 `sections=`，越界提示单独一行），按压紧后那一行连同「相关对象」的长度重排，空出来的回填给各块；
 * 3. 出循环再兜一道必不超的检查（{@link enforceCap}）。
 */
function renderWithin(
  project: NovelProject,
  head: string[],
  blocks: Block[],
  maxChars: number,
  clamped: string | undefined,
  relatedInput: RelatedInput,
  prevText: PrevChapter | undefined
): string {
  const pass = (style: OmitStyle, reserve: number) => render(project, head, blocks, maxChars, clamped, relatedInput, reserve, style);
  const full = settle(pass, 'full', FOOTER_RESERVE, maxChars);
  let res: Rendered = full;
  if (full.budgeted.length > maxChars || !full.firstFull) {
    // 逐条写的「省略」写不下：块全丢了还超，或者为了它挤掉了本章细纲 / 禁止提前登场。留位给满（块全丢）时的尾巴最长，
    // 按它排；放进块之后尾巴只会变短，settle 再回填一次。压成一行保住的本章任务更多才换（都保不住就留逐条写的）。
    const compact = settle(pass, 'compact', pass('compact', maxChars).footer, maxChars);
    if (full.budgeted.length > maxChars || (compact.budgeted.length <= maxChars && compact.firstUsed > full.firstUsed)) {
      res = compact;
    }
  }
  res = enforceCap(res, maxChars);
  const finalOmitted = [...res.omitted, ...(prevText?.notes ?? [])];
  const parts = [
    res.headText,
    ...res.beforePrev,
    ...(prevText?.sections ?? []),
    ...res.afterPrev,
    ...(res.relatedText ? [res.relatedText] : []),
    ...(finalOmitted.length > 0 ? [`${OMITTED_TITLE}\n${finalOmitted.join('\n')}`] : []),
  ];
  return parts.filter(Boolean).join('\n\n');
}

/** 「省略」怎么写：`full` 一块一行写明降级 / 丢了几条与补查；`compact` 压成一行（逐条写放不下时）。 */
type OmitStyle = 'full' | 'compact';

/**
 * 逐轮加大留位直到不超 maxChars，不设轮数上限：每轮至少多留超出的字数，也至少多留一条留下的条目的长度——条目整条进出，
 * 只多留两三个字挤不掉任何一条。留位每轮都涨，涨到块一条不留就停（还超就是尾巴本身放不下，交给调用方）。
 * 不超之后，留位比实际的尾巴多出来的再回填一次（只认不超的结果）。
 */
function settle(pass: (style: OmitStyle, reserve: number) => RenderResult, style: OmitStyle, reserve: number, maxChars: number): RenderResult {
  let res = pass(style, reserve);
  while (res.budgeted.length > maxChars && res.minKept > 0) {
    reserve += Math.max(res.budgeted.length - maxChars, res.minKept);
    res = pass(style, reserve);
  }
  if (res.budgeted.length <= maxChars && res.lossy && res.footer < reserve) {
    const refill = pass(style, res.footer);
    if (refill.budgeted.length <= maxChars && refill.budgeted.length > res.budgeted.length) {
      res = refill;
    }
  }
  return res;
}

/**
 * 必不超的最后一道：块全丢、「省略」也压成一行了还超（对象名或标题极长），「相关对象」从末尾一行行去掉并在「省略」里说一句；
 * 还超就按字数截断并标明。正常的工程走不到这里。
 */
function enforceCap(res: Rendered, maxChars: number): Rendered {
  if (res.budgeted.length <= maxChars) {
    return res;
  }
  const rows = res.relatedText ? res.relatedText.split('\n').slice(1) : [];
  let next = res;
  for (let cut = 1; cut <= rows.length && next.budgeted.length > maxChars; cut++) {
    const kept = rows.slice(0, rows.length - cut);
    next = compose(res.headText, res.beforePrev, res.afterPrev, kept.length > 0 ? `${RELATED_TITLE}\n${kept.join('\n')}` : '', [
      ...res.omitted,
      `- 相关对象：末尾 ${cut} 行没列（超出字数预算 ${maxChars}）；补查：catalog 列出对象名再 read`,
    ]);
  }
  if (next.budgeted.length <= maxChars) {
    return next;
  }
  const mark = `\n……（超出字数预算 ${maxChars}，后面截掉了；调大 maxChars 再查）`;
  return compose(`${next.budgeted.slice(0, Math.max(0, maxChars - mark.length))}${mark}`, [], [], '', []);
}

/** 预算内的几部分拼好之后的样子。 */
interface Rendered {
  headText: string;
  beforePrev: string[];
  afterPrev: string[];
  relatedText: string;
  omitted: string[];
  /** 不含前文正文与前文省略说明时的总文本，用于与 maxChars 比较。 */
  budgeted: string;
  /** 「相关对象」与「省略」连同前面的空行一共几个字：留位刚好等于它时不浪费。 */
  footer: number;
}

interface RenderResult extends Rendered {
  /** 留下的条目里最短的一条（连分隔符）；一条都没留是 0。 */
  minKept: number;
  /** 有块降级或丢了条目。 */
  lossy: boolean;
  /** {@link FIRST_KEYS} 那几块用了多少字、是不是都放全了（没有这几块也算放全）。 */
  firstUsed: number;
  firstFull: boolean;
}

function compose(headText: string, beforePrev: string[], afterPrev: string[], relatedText: string, omitted: string[]): Rendered {
  const omittedText = omitted.length > 0 ? `${OMITTED_TITLE}\n${omitted.join('\n')}` : '';
  const budgeted = [headText, ...beforePrev, ...afterPrev, relatedText, omittedText].filter(Boolean).join('\n\n');
  const footer = (relatedText ? relatedText.length + 2 : 0) + (omittedText ? omittedText.length + 2 : 0);
  return { headText, beforePrev, afterPrev, relatedText, omitted, budgeted, footer };
}

function render(
  project: NovelProject,
  head: string[],
  blocks: Block[],
  maxChars: number,
  clamped: string | undefined,
  relatedInput: RelatedInput,
  reserve: number,
  style: OmitStyle
): RenderResult {
  const headText = head.join('\n');
  const ordered = [...blocks].sort((a, b) => PRIORITY.indexOf(a.key) - PRIORITY.indexOf(b.key));
  const fullCost = (b: Block) => {
    if (b.entries.length === 0) return 0;
    const sepLen = (b.sep ?? '\n').length;
    return headCost(b) + b.entries.reduce((n, e) => n + e.variants[0].text.length, 0) + sepLen * (b.entries.length - 1);
  };
  const full = ordered.map(fullCost);
  const total = Math.max(0, maxChars - headText.length - reserve);
  // 单块封顶（`share`）：只在还有别的块时管——单要这一块就是要它占满。
  const cap = ordered.map((b) => (b.share !== undefined && ordered.length > 1 ? Math.floor(total * b.share) : Number.POSITIVE_INFINITY));
  const need = full.map((n, i) => Math.min(n, cap[i]));
  const allot = allotBudget(ordered, need, total);

  const filled = ordered.map((b, i) => fillBlock(b, allot[i]));
  // 整条放不下剩出来的零头，按优先级补给还没满配的块。
  let spare = total - filled.reduce((a, f) => a + f.used, 0);
  for (let i = 0; i < ordered.length && spare > 0; i++) {
    const f = filled[i];
    const fullyLoaded = f.dropped === 0 && f.kept.every((k) => k.variant.level === k.entry.variants[0].level);
    if (!fullyLoaded) {
      const nextCap = Math.min(f.used + spare, cap[i]);
      const retry = fillBlock(ordered[i], nextCap);
      if (retry.used > f.used) {
        spare -= retry.used - f.used;
        filled[i] = retry;
      }
    }
  }

  const fullBlocks = new Set<BlockKey>();
  const fullCards = new Set<string>();
  const fullLore = new Set<string>();
  const droppedLore = new Set<string>();
  const droppedWhole = new Set<BlockKey>();

  const beforePrev: string[] = [];
  const afterPrev: string[] = [];
  const omitted: string[] = [];
  /** 没放全（降级或丢了条目）的块、有按设计没列的块：压成一行时用。 */
  const lossy: Block[] = [];
  const designed: Block[] = [];
  let minKept = 0;
  let firstUsed = 0;
  let firstFull = true;
  const show = blocks.map((b) => ({ b, i: ordered.indexOf(b) }));
  for (const { b, i } of show) {
    const f = filled[i];
    const keptSet = new Set(f.kept.map((k) => k.entry));
    for (const k of f.kept) {
      const len = k.variant.text.length + (b.sep ?? '\n').length;
      minKept = minKept === 0 ? len : Math.min(minKept, len);
      if (k.entry.ref?.kind === 'character' && k.variant.level === 'full') {
        fullCards.add(k.entry.ref.slug);
      }
      if (k.entry.ref?.kind === 'lore' && k.variant.level === 'full') {
        fullLore.add(k.entry.ref.slug);
      }
    }
    for (const entry of b.entries) {
      if (!keptSet.has(entry) && entry.ref?.kind === 'lore') {
        droppedLore.add(entry.ref.slug);
      }
    }
    const degEssential = f.kept.filter((k) => k.variant.level === 'essential' && k.entry.variants[0].level !== 'essential').length;
    const degState = f.kept.filter((k) => k.variant.level === 'state' && k.entry.variants[0].level !== 'state').length;
    const degLine = f.kept.filter((k) => k.variant.level === 'line' && k.entry.variants[0].level !== 'line').length;
    const anyDegraded = degEssential + degState + degLine > 0;

    if (f.kept.length > 0) {
      const sectionText = `## ${b.title}\n${f.kept.map((k) => k.variant.text).join(b.sep ?? '\n')}`;
      if (BEFORE_PREV_KEYS.has(b.key)) {
        beforePrev.push(sectionText);
      } else {
        afterPrev.push(sectionText);
      }
      if (f.dropped === 0 && !anyDegraded) {
        fullBlocks.add(b.key);
      }
    } else if (b.wholeBlock) {
      droppedWhole.add(b.key);
    }

    if (f.dropped > 0 || anyDegraded) {
      lossy.push(b);
    }
    if (b.designNote) {
      designed.push(b);
    }
    if (FIRST_KEYS.has(b.key)) {
      firstUsed += f.used;
      firstFull &&= f.dropped === 0 && !anyDegraded;
    }
    if (style === 'compact') {
      continue;
    }
    const label = blockLabel(b);
    const why =
      full[i] > cap[i]
        ? `这一块最多占 ${cap[i]} 字（字数预算 ${maxChars} 的 ${Math.round((b.share ?? 1) * 100)}%）`
        : `超出字数预算 ${maxChars}`;
    if (b.wholeBlock && f.dropped > 0) {
      omitted.push(`- ${label}：整块没放下（${why}）；补查：${b.howTo}，或调大 maxChars`);
    } else if (f.dropped > 0 || anyDegraded) {
      const detail = [
        degEssential > 0 ? `${degEssential} 条降级为要点` : '',
        degState > 0 ? `${degState} 条降级为处境一行` : '',
        degLine > 0 ? `${degLine} 条降级为一句话` : '',
        f.dropped > 0 ? `${f.dropped} 条没放下` : '',
      ]
        .filter(Boolean)
        .join('、');
      omitted.push(`- ${label}：${detail}（${why}）；补查：${b.howTo}，或调大 maxChars`);
    }
    if (b.designNote) {
      omitted.push(`- ${b.designNote}`);
    }
  }
  if (style === 'compact') {
    omitted.push(...compactOmitted(lossy, designed, maxChars));
  }
  if (clamped) {
    omitted.unshift(`- ${clamped}`);
  }
  const related = relatedLines(project, relatedInput, {
    fullBlocks,
    fullCards,
    fullLore,
    droppedLore,
    droppedWhole,
  });
  const relatedText = related.length > 0 ? `${RELATED_TITLE}\n${related.join('\n')}` : '';
  return { ...compose(headText, beforePrev, afterPrev, relatedText, omitted), minKept, lossy: lossy.length > 0, firstUsed, firstFull };
}

/**
 * 压成一行的「省略」：没放全的块全列名字（十来个块名，不到 80 字），补查按块写 `sections=`（故事时间、叙事线这些在
 * 「相关对象」里没有条目）；按设计没列的另起一行，不和超预算混在一起。越界提示由调用方单独一行放在最前。
 */
function compactOmitted(lossy: readonly Block[], designed: readonly Block[], maxChars: number): string[] {
  const sectionsOf = (list: readonly Block[]) => BRIEF_SECTIONS.filter((s) => list.some((b) => SECTION_OF[b.key] === s)).join(',');
  const lines: string[] = [];
  if (lossy.length > 0) {
    lines.push(
      `- 超出字数预算 ${maxChars}，这几块没放全（降级或丢了条目）：${lossy.map(blockLabel).join('、')}；` +
        `补查：brief sections=${sectionsOf(lossy)} 分块看，或调大 maxChars`
    );
  }
  if (designed.length > 0) {
    lines.push(`- ${designed.map(blockLabel).join('、')}：有按设计没列的条目；补查：brief sections=${sectionsOf(designed)} 单独看`);
  }
  return lines;
}

/**
 * 分预算：{@link FIRST_KEYS}（本章细纲、禁止提前登场）按优先级先整块扣，其余块再 {@link waterFill} 平分剩下的——只平分的话
 * 短块先满足，预算一紧最要紧的本章细纲反而整块丢了。整块的放不下就不扣（扣了也是白占），分给别的块。
 */
function allotBudget(ordered: readonly Block[], need: readonly number[], total: number): number[] {
  const out = need.map(() => 0);
  let left = total;
  ordered.forEach((b, i) => {
    if (FIRST_KEYS.has(b.key) && !(b.wholeBlock && need[i] > left)) {
      out[i] = Math.min(need[i], left);
      left -= out[i];
    }
  });
  const rest = ordered.map((_, i) => i).filter((i) => !FIRST_KEYS.has(ordered[i].key));
  waterFill(rest.map((i) => need[i]), left).forEach((n, k) => (out[rest[k]] = n));
  return out;
}

/** 先满足需要少的，剩下的平分（max-min 公平）。 */
function waterFill(need: number[], total: number): number[] {
  const out = need.map(() => 0);
  let left = total;
  let open = need.map((_, i) => i);
  while (open.length > 0) {
    const share = Math.floor(left / open.length);
    const small = open.filter((i) => need[i] <= share);
    if (small.length === 0) {
      open.forEach((i) => (out[i] = share));
      break;
    }
    for (const i of small) {
      out[i] = need[i];
      left -= need[i];
    }
    open = open.filter((i) => need[i] > share);
  }
  return out;
}

// ---------------------------------------------------------------- 小工具

function plainEntry(text: string): BlockEntry {
  return { variants: [{ level: 'full', text }] };
}

/**
 * 内联 Markdown 文本里的标题整体下移两级（`#` → `###`、`##` → `####`……，最深到六级），保住原有层级，又不和简报本身的
 * `##` 分区标题撞级。只动行首的 `#` + 空格；调用方在剥暗设之后再调（暗设那一节早已不在文本里）。
 */
function demoteHeadings(text: string): string {
  return text.replace(/^(#{1,6}) /gm, (_, marks: string) => `${'#'.repeat(Math.min(6, marks.length + 2))} `);
}

function parseSections(raw: unknown): { keys: Set<SectionKey>; bad: string[] } {
  const words = typeof raw === 'string' ? raw.split(/[,，、;；\s]+/u).map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
  if (words.length === 0) {
    return { keys: new Set(BRIEF_SECTIONS), bad: [] };
  }
  const keys = new Set<SectionKey>();
  const bad: string[] = [];
  for (const w of words) {
    if ((BRIEF_SECTIONS as readonly string[]).includes(w)) {
      keys.add(w as SectionKey);
    } else {
      bad.push(w);
    }
  }
  return { keys, bad };
}

function splitNames(raw: string): string[] {
  return [...new Set(raw.split(/[,，、;；\n]+/u).map((s) => s.trim()).filter(Boolean))];
}

function describeNos(nos: number[], max = 6): string {
  const head = nos.slice(0, max).join('、');
  return nos.length > max ? `第 ${head} 章等 ${nos.length} 章` : `第 ${head} 章`;
}

function clip(value: string, max: number): string {
  const one = value.replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}
