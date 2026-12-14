/**
 * `brief` —— 写或重写第 N 章正文之前的必查简报。**只读、不花钱、不写盘**（第 4 / 18 条），一律按「第 N 章之前」切片：
 * 补写、重写旧章时后面几章的事一概看不见（叙事线 `asOf`、处境 `sourcedStateOf(…, N)`、出场 `buildCastIndex(…, { beforeNo: N })`、
 * 连续性事实 `finalizedFacts(N)`），档案（角色卡、设定条目）读到第 N 章以后的，标剧透警告、不摊内容。
 *
 * 七块，全部复用装配器与工程页已有的口径，不另造：
 *
 * | 块 | 来自 |
 * |---|---|
 * | 切片头与新鲜度 | `buildPipelineIndex`（细纲 / 正文状态、跳号、孤儿细纲、前面没同步的章） |
 * | 故事时间 | `timeContextText(tl, N, 'write')`；第 1 章给 `config.md` 的历法与起点 |
 * | 叙事线与伏笔 | `manuscriptThreads`（写正文挑线同一个函数），断线、逾期、本章要埋要收的置顶（`threadStateAt` / `foreshadowingOf` / `seedText`） |
 * | 相关人物 | `sourcedStateOf`（同步过的优先）+ 断档（`CastMember.gap`）；不摊角色卡，「暗设」一个字都不出 |
 * | 近期连续性事实 | `finalizedFacts(N)`：近 3 章全列，更早 10 章只列提到本章角色的，整块不超过预算的 {@link BRIEF_FACTS_SHARE}；`includeEvidence` 时 `locateEvidence` 回正文取原文 |
 * | 相关设定 | `rankLore`（与装配器 lore 层同一份口径）：常驻底盘置顶，再是本章细纲「设定」一节点名的、细纲全文与本章出场角色卡明面提到的；一句话（`loreBrief`，跳过暗设）与剧透提醒 |
 * | 全书设定索引 | 其余条目一行一条（`renderLoreLine`：标题〔分类〕：一句话），让 agent 知道全书还有哪些底盘设定可查；一块最多占预算的 {@link BRIEF_LORE_INDEX_SHARE} |
 * | 禁止提前登场 | `generation/chapterCheck.ts` 的 `notYetFor`（`notYetOnStage` + `dropMentioned`），与 `check` 查正文同一份名单 |
 * | 相关对象 | 本章该看原文的对象名清单（本章与后 {@link PLOT_AHEAD} 章细纲、没附全文时的上一章正文、点名的角色卡、相关设定、叙事线），给 agent 一轮并发 `read` |
 * | 前文正文 | 前 `prevChapters` 章（缺省 {@link BRIEF_PREV_CHAPTERS}，最多 {@link BRIEF_PREV_CHAPTERS_MAX}）有字的正文，共享独立预算 {@link BRIEF_PREV_CHAPTER_CHARS} 字（见下） |
 *
 * **不静默截断**（第 2 条）：按字数预算分块（先满足短的，剩下的平分，用不完的再给后面的块），放不下的整行丢、末尾「省略」一节
 * 写明哪一块丢了几条、为什么、怎么补查；按设计不列的（更早的事实）也写一句。状态简报（`# 当前工程`）由 MCP 层另贴，这里不重复。
 *
 * **「相关对象」不进预算分配**：它是后续一轮并发 `read` 的索引，被裁掉等于让 agent 回去猜对象名；条数有上限、最长几百字，先从
 * 预算里扣掉，总是给（不受 `sections` 影响）。简报里只出对象名、不出路径（设计稿 3.4）：细纲、角色卡这些在元数据目录里，
 * 目录名只有 Novelwarden 知道。
 *
 * **前文正文另算预算**：缺省（没传 `sections`）附前 {@link BRIEF_PREV_CHAPTERS} 章有字的正文（按实际存在的章往前数，跳号也认），
 * 按章号正序接在末尾：实际的上一章标「上一章全文」，更早的标「前文正文」。几章共享 {@link BRIEF_PREV_CHAPTER_CHARS} 字，不占 `maxChars`、
 * 不挤别的块；先保最新一章完整，放不下从最早那一章开头略（整章放不下就不附），「省略」里写明略了多少字、怎么补查（第 2 条）。
 * 附了全文的章，「相关对象」就不再列。`prevChapters` 优先；旧参数 `includePrevChapter`：false 等于 0 章，true 且没传 `prevChapters` 时附 1 章。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { bool, int, objectSchema, str } from '../schema';
import { chapterArg, text } from './naming';
import { formatTarget } from '../../workspace';
import type { TargetIndex } from '../../workspace';
import { NovelProject } from '../../model/project';
import { Plot } from '../../model/plotFile';
import { Chapter, CharacterCard, LoreEntry } from '../../model/types';
import { describeSourcedState, sourcedStateOf } from '../../model/castState';
import { locateEvidence } from '../../model/continuity';
import { RankedLore, createLoreLookup, loreBrief, rankLore } from '../../model/loreFile';
import { sanitizeAliases } from '../../model/naming';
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
import { PLOT_AHEAD } from '../../context/layers/focus';
import { isLeadCard, renderCharacter, renderLoreLine, tailByChars } from '../../context/layers/render';
import { notYetFor } from '../../generation/chapterCheck';
import { CastIndex, buildCastIndex, cardLookup, stateSourcesOf } from '../../views/cast';
import { PipelineIndex, buildPipelineIndex } from '../../views/pipeline';

/** 字数预算：缺省、上限、下限。 */
export const BRIEF_MAX_CHARS = 12000;
export const BRIEF_CHARS_CAP = 24000;
export const BRIEF_CHARS_FLOOR = 1000;
/** 前文正文几章共享的独立上限（不占 maxChars）：先保最新一章，超了从最早那一章开头略。 */
export const BRIEF_PREV_CHAPTER_CHARS = 20000;
/** 前文正文缺省附几章、最多几章。 */
export const BRIEF_PREV_CHAPTERS = 2;
export const BRIEF_PREV_CHAPTERS_MAX = 3;
/** 共享预算只剩这么点时，更早的章整章不附（附几十个字没用），在「省略」里说。 */
const PREV_MIN_CHARS = 200;
/** 连续性事实：近几章全列、再往前几章只列提到本章角色的。 */
export const BRIEF_RECENT_FACTS = 3;
export const BRIEF_EARLIER_FACTS = 10;
/**
 * 连续性事实一块最多占字数预算的几成（只在还要别的块时管；`sections=facts` 单要它时给满）。长篇里一章十几条事实，
 * 不封顶的话这一块把剩下的预算吃光，模型读到的几乎全是事实流水账。放不下的照旧在「省略」里写明。
 */
export const BRIEF_FACTS_SHARE = 0.4;
/** 全书设定索引一块最多占字数预算的几成（同上，只在还要别的块时管）：几百条的书不让索引挤掉人物与叙事线。 */
export const BRIEF_LORE_INDEX_SHARE = 0.25;
/** 缺省挑人时看前几章的出场。 */
const PREV_CAST_CHAPTERS = 2;
/** 出场几章以上算高频（给断档）。 */
const FREQUENT_CHAPTERS = 3;
/** 一行里引的处境、原文最多几个字。 */
const STATE_CHARS = 120;
const EVIDENCE_CHARS = 160;
/** 「省略」一节先留出这么多字。 */
const FOOTER_RESERVE = 260;
/** 「相关对象」里角色卡、设定、叙事线各最多列几个，多了说「等 N 个」。 */
const RELATED_CARDS = 8;
const RELATED_LORE = 8;
const RELATED_THREADS = 5;

/** 可裁的五块（`sections` 参数认的名字）。「禁止提前登场」跟着 `cast`，「全书设定索引」跟着 `lore`。 */
export const BRIEF_SECTIONS = ['time', 'threads', 'cast', 'facts', 'lore'] as const;
type SectionKey = (typeof BRIEF_SECTIONS)[number];

/** 一块：标题、按要紧排好的行；`designNote` 是按设计不列的说明（不是截断，也写进「省略」）。 */
interface Block {
  key: SectionKey | 'onstage' | 'loreIndex';
  title: string;
  lines: string[];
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
    '给出：新鲜度告警（前面有没同步或同步后改过的章、跳号）、故事时间、进行中的叙事线与伏笔' +
    '（断线、逾期、本章计划埋或收的置顶，没到回收章的标「第 b 章前不要揭开」）、相关人物的处境（注明取自第几章、已同步还是未同步计划）与断档、' +
    '近期连续性事实、相关设定（常驻底盘 alwaysInclude 置顶，再是细纲点名与细纲、出场角色卡提到的；其余设定给一句话索引）、后文才登场不能提前露脸的人。' +
    '「相关对象」一节列出本章该看原文的对象名（本章与后 3 章细纲、没附全文时的上一章正文、点名的角色卡、相关设定、叙事线），要看原文就一轮并发 read。' +
    'chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；' +
    `sections 只取其中几块（${BRIEF_SECTIONS.join(',')}，缺省全给，cast 含提前登场名单）；` +
    'includeEvidence=true 时每条连续性事实附正文原文段落；' +
    `prevChapters 附前几章有字的正文（0–${BRIEF_PREV_CHAPTERS_MAX}；不传 sections 时缺省 ${BRIEF_PREV_CHAPTERS}，传了 sections 时缺省 0；` +
    `几章共享独立预算最多 ${BRIEF_PREV_CHAPTER_CHARS} 字、不占 maxChars，先保最新一章，超了从最早那章开头略）；` +
    'includePrevChapter 是旧参数（false 等于 prevChapters=0，true 且没传 prevChapters 时附上一章 1 章）；' +
    `maxChars 字数预算（缺省 ${BRIEF_MAX_CHARS}，最多 ${BRIEF_CHARS_CAP}），放不下的在末尾写明省略了什么、怎么补查。`,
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
  const [cards, entries, book] = await Promise.all([project.listCharacters(), project.listLore(), project.readThreads()]);
  // 写正文挑线同一个函数；叙事线一块与「相关对象」共用这一份（纯内存，不受 sections 影响）。
  const contextThreads = manuscriptThreads(book, no, plotTextOf(plot));

  const head = headLines(index, no, plot, allPlots);
  const people = pickPeople(no, plot, plots, cards, opts.extra);
  // 设定分档：块与「相关对象」共用这一份（纯内存，不受 sections 影响）。
  const lore = rankBriefLore(plot, entries, people);
  const blocks: Block[] = [];
  if (opts.keys.has('time')) {
    blocks.push(timeBlock(book, no, index));
  }
  if (opts.keys.has('threads')) {
    blocks.push(threadsBlock(book, no, contextThreads));
  }
  if (opts.keys.has('cast')) {
    const castIndex = await buildCastIndex(project, allPlots, { beforeNo: no });
    blocks.push(castBlock(no, people, stateSourcesOf(project, allPlots, chapters), castIndex));
    blocks.push(onstageBlock(no, plot, plots, cards));
  }
  if (opts.keys.has('facts')) {
    blocks.push(await factsBlock(project, no, people, chapters, opts.evidence));
  }
  if (opts.keys.has('lore')) {
    blocks.push(loreBlock(no, plot, entries, lore));
    const rest = loreIndexBlock(no, entries, lore);
    if (rest) {
      blocks.push(rest);
    }
  }
  const prevText = await prevChapterSections(project, index, no, opts.prevChapters ?? 0);
  const related = relatedLines(project, {
    no,
    plot,
    plots,
    index,
    people,
    notYet: notYetFor(plot, no, plots, cards),
    lore,
    book,
    contextThreads,
    inlined: prevText?.inlined ?? new Set(),
  });
  return withPrevChapter(renderWithin(head, blocks, opts.maxChars, opts.clamped, related), prevText);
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
  };
}

interface PrevChapter {
  /** 按章号正序。 */
  sections: string[];
  notes: string[];
  /** 附了全文的章（正文相对路径），「相关对象」不再列。 */
  inlined: ReadonlySet<string>;
}

/**
 * 把前文正文接在简报后面（「省略」之前），截断说明并进「省略」。它在 {@link renderWithin} 之外拼：不占 maxChars。
 * 切的是还没接正文的简报，块里的行不会含「\n\n## 」，按最后一个「## 省略」切是安全的。
 */
function withPrevChapter(brief: string, prev: PrevChapter | undefined): string {
  if (!prev) {
    return brief;
  }
  const at = brief.lastIndexOf(`\n\n${OMITTED_TITLE}\n`);
  const main = at >= 0 ? brief.slice(0, at) : brief;
  const omitted = at >= 0 ? brief.slice(at + 2) : '';
  const notes = prev.notes.join('\n');
  const footer = notes ? (omitted ? `${omitted}\n${notes}` : `${OMITTED_TITLE}\n${notes}`) : omitted;
  return [main, ...prev.sections, footer].filter(Boolean).join('\n\n');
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
  return { key: 'time', title: '故事时间', lines, howTo: 'brief sections=time 单独看' };
}

// ---------------------------------------------------------------- 叙事线与伏笔

function plotTextOf(plot: Plot | undefined): string {
  return plot ? [plot.title, ...Object.values(plot.sections)].join('\n') : '';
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
    const file = line ? book.threads.find((t) => threadKey(t.name) === threadKey(line)) : book.unfiled;
    const def = file?.foreshadowing.find((f) => threadKey(f.name) === threadKey(event.foreshadowing!));
    const seed = event.type === '收' && file ? seedText({ name: event.foreshadowing, what: def?.what ?? '' }, file.events) : '';
    alerts.push(
      `本章计划${event.type}〈${event.foreshadowing}〉${line ? `（「${line}」）` : ''}${event.what ? `——${event.what}` : ''}${seed ? `；种子：${seed}` : ''}`
    );
  }
  const lines = [...alerts, ...contextThreads.map((c) => c.line)];
  return {
    key: 'threads',
    title: '叙事线与伏笔',
    lines: lines.length > 0 ? lines : ['（没有进行中、与本章有关的叙事线）'],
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
  const lines: string[] = [];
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
    lines.push(`- ${p.label}〔${p.why.join('；')}〕${state}。${seen}`);
    const extra: string[] = [];
    if (newerPlan) {
      extra.push(`第 ${newerPlan.chapter} 章计划（未同步）另写：${clip(newerPlan.text, STATE_CHARS / 2)}`);
    }
    if (p.card && (p.card.updatedThrough ?? 0) >= no) {
      extra.push(`⚠ 角色卡已读到第 ${p.card.updatedThrough} 章（不早于本章），卡上可能写着本章之后的事，别照搬`);
    }
    if (extra.length > 0) {
      lines[lines.length - 1] += `\n  ${extra.join('；')}`;
    }
  }
  return {
    key: 'cast',
    title: '相关人物（只给处境，不摊角色卡）',
    lines: lines.length > 0 ? lines : ['（本章细纲没排人、前两章也没人出场，又没有标「主角」的卡：用 characters 参数点名）'],
    howTo: 'brief characters=… 只看某几个人，或 read character:名（写正文时别照搬「暗设」）',
  };
}

function onstageBlock(no: number, plot: Plot | undefined, plots: readonly Plot[], cards: CharacterCard[]): Block {
  const list = notYetFor(plot, no, plots, cards);
  return {
    key: 'onstage',
    title: '禁止提前登场（后文才首次出场）',
    lines: list.length > 0 ? list.map((x) => `- ${x.name}（第 ${x.no} 章才登场）`) : ['（没有）'],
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
    lines: lines.length > 0 ? lines : ['（前面没有同步过、带连续性事实的章）'],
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
 * 命中看本章细纲全文与本章出场的人（细纲计划出场、`characters` 点名）角色卡的明面（`renderCharacter` 不带暗设），
 * 暗设里的词不会把条目牵进来。
 */
function rankBriefLore(plot: Plot | undefined, entries: readonly LoreEntry[], people: readonly Person[]): RankedLore[] {
  const onStage = people.filter(
    (p): p is Person & { card: CharacterCard } => !!p.card && p.why.some((w) => w === '本章细纲计划出场' || w === '你点名')
  );
  const named = plot?.lore ?? [];
  return rankLore(entries, {
    named,
    haystacks: [
      { text: plotTextOf(plot), where: '本章细纲' },
      ...onStage.map((p) => ({ text: renderCharacter(p.card, false, false), where: `${p.card.name}的角色卡` })),
    ],
    names: named.map((l) => l.name),
  });
}

/** 条目整合到的章不早于本章：可能写着本章之后的事（与装配器 lore 层的 `spoilerNote` 同一条线）。 */
function loreSpoiler(entry: LoreEntry, no: number): number | undefined {
  return entry.updatedThrough !== undefined && entry.updatedThrough >= no ? entry.updatedThrough : undefined;
}

function loreBlock(no: number, plot: Plot | undefined, entries: readonly LoreEntry[], ranked: readonly RankedLore[]): Block {
  const lookup = createLoreLookup(entries);
  const render = (r: RankedLore): string => {
    const { entry } = r;
    const tags = [
      r.rank === 'always' ? '常驻底盘' : '',
      r.line?.note ? `本章：${r.line.note}` : '',
      r.rank === 'mentioned' ? `${r.where ?? '上下文'}提到「${r.hit}」` : '',
    ].filter(Boolean);
    const through = loreSpoiler(entry, no);
    const spoiler = through !== undefined ? `\n  ⚠ 条目整合到第 ${through} 章，可能含第 ${no} 章之后才发生的事，别照搬` : '';
    return `- ${entry.title}${entry.category ? `〔${entry.category}〕` : ''}：${loreBrief(entry) || '（条目只有标题）'}${tags.map((t) => `｜${t}`).join('')}${spoiler}`;
  };
  // 常驻置顶；细纲点名的按细纲顺序（还没有条目的也在这里说一句）；再是命中的。放不下时从后往前丢。
  const lines = ranked.filter((r) => r.rank === 'always').map(render);
  for (const line of plot?.lore ?? []) {
    const entry = lookup.find(line.name);
    if (!entry) {
      lines.push(`- ${line.name}${line.category ? `〔${line.category}〕` : ''}：还没有条目${line.note ? `｜本章：${line.note}` : ''}`);
      continue;
    }
    const r = ranked.find((x) => x.entry.slug === entry.slug);
    if (r?.rank === 'named' && r.line === line) {
      lines.push(render(r));
    }
  }
  lines.push(...ranked.filter((r) => r.rank === 'mentioned').map(render));
  return {
    key: 'lore',
    title: '相关设定（常驻底盘、本章细纲点名的、细纲与出场角色卡提到的）',
    lines:
      lines.length > 0
        ? lines
        : [plot?.lore === undefined ? '（本章细纲没有「设定」一节，细纲与出场角色卡也没提到已有条目）' : '（本章细纲没点名设定，也没提到已有条目）'],
    howTo: 'brief sections=lore 单独看，或 read lore:名（写正文时别照搬「暗设」）',
  };
}

/** 其余条目的一句话索引（R3）：全书没有别的条目时不出这一块。 */
function loreIndexBlock(no: number, entries: readonly LoreEntry[], ranked: readonly RankedLore[]): Block | undefined {
  const taken = new Set(ranked.map((r) => r.entry.slug));
  const rest = entries.filter((e) => !taken.has(e.slug));
  if (rest.length === 0) {
    return undefined;
  }
  return {
    key: 'loreIndex',
    title: `全书设定索引（其余 ${rest.length} 条，一句话；用到哪条先 read lore:名）`,
    lines: rest.map((e) => {
      const through = loreSpoiler(e, no);
      return `${renderLoreLine(e)}${through !== undefined ? `（⚠ 整合到第 ${through} 章，可能含本章之后的事）` : ''}`;
    }),
    share: BRIEF_LORE_INDEX_SHARE,
    howTo: 'catalog scope=lore 看全部，或 read lore:名',
  };
}

// ---------------------------------------------------------------- 相关对象

interface RelatedInput {
  no: number;
  plot: Plot | undefined;
  /** 每个章号认下的那一份细纲（`pairPlots`）。 */
  plots: readonly Plot[];
  index: PipelineIndex;
  people: readonly Person[];
  notYet: readonly { name: string }[];
  lore: readonly RankedLore[];
  book: ThreadBook;
  contextThreads: readonly ContextThread[];
  /** 已经附了全文的章（正文相对路径）：不再列。 */
  inlined: ReadonlySet<string>;
}

/**
 * 「相关对象」：本章该看原文的对象名，已有的才列（设计稿第 5 节）。
 *
 * - `plot:N`（本章细纲）、`plot:N+1..N+PLOT_AHEAD`（后几章计划，别写穿；跳号的不补）、`chapter:N-1`（上一章有正文、
 *   简报里又没附它的全文才列，跳号时就是实际的上一章）。
 * - 角色卡：人物一块挑的人里有卡的，剔掉后文才登场的（与「禁止提前登场」同一份名单）；卡片水位不早于本章的标剧透。
 * - 设定：相关设定那一块的条目（常驻底盘、本章细纲点名、细纲与出场角色卡提到的，按这个顺序）。叙事线：写正文挑的线
 *   （`manuscriptThreads`）加本章有计划事件的线。
 *
 * 对象名一律经 `formatTarget`（带两份列表：同号多份正文、孤儿细纲退回路径，章号点不准的不冒充对象名）。
 */
function relatedLines(project: NovelProject, x: RelatedInput): string[] {
  const tindex: TargetIndex = { chapters: x.index.chapters, plots: x.index.plots };
  const name = (rel: string) => formatTarget(project, rel, tindex);
  const lines: string[] = [];
  if (x.plot) {
    lines.push(`- ${name(x.plot.relPath)}（本章细纲）`);
  }
  const ahead = x.plots.filter((p) => p.no > x.no && p.no <= x.no + PLOT_AHEAD);
  if (ahead.length > 0) {
    lines.push(`- ${ahead.map((p) => name(p.relPath)).join('、')}（后几章计划，别写穿）`);
  }
  const before = x.index.rows.filter((r) => r.no < x.no);
  const prev = before[before.length - 1];
  if (prev && prev.chapter.exists && prev.chapter.words > 0 && !x.inlined.has(prev.chapter.relPath)) {
    lines.push(`- ${name(prev.chapter.relPath)}（上一章正文，接住结尾）`);
  }

  const later = new Set(x.notYet.map((n) => n.name));
  const cards = x.people
    .filter((p): p is Person & { card: CharacterCard } => !!p.card && !p.names.some((n) => later.has(n)))
    .map((p) => {
      const spoiler = (p.card.updatedThrough ?? 0) >= x.no ? `（⚠ 卡片水位第 ${p.card.updatedThrough} 章，可能写着本章之后的事）` : '';
      return `${name(p.card.relPath)}${spoiler}`;
    });
  if (cards.length > 0) {
    lines.push(`- ${capped(cards, RELATED_CARDS)}`);
  }

  const lore = unique(x.lore.map((r) => name(r.entry.relPath)));
  if (lore.length > 0) {
    lines.push(`- ${capped(lore, RELATED_LORE)}`);
  }

  const threadRels = [
    ...x.contextThreads.map((c) => c.relPath),
    ...plannedFor(x.book, x.no).map(({ line }) =>
      line ? x.book.threads.find((t) => threadKey(t.name) === threadKey(line))?.relPath : x.book.unfiled.relPath
    ),
  ].filter((rel): rel is string => !!rel);
  const threads = unique(threadRels.map(name));
  if (threads.length > 0) {
    lines.push(`- ${capped(threads, RELATED_THREADS)}`);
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

const PRIORITY: Block['key'][] = ['time', 'threads', 'cast', 'onstage', 'lore', 'facts', 'loreIndex'];

const RELATED_TITLE = '## 相关对象（要看原文就一轮并发 read）';
const OMITTED_TITLE = '## 省略';

/**
 * 按预算渲染，**保证不超 maxChars**：「省略」一节先按 {@link FOOTER_RESERVE} 留位，丢的块多了这一节会更长；超了就把超出的
 * 字数加进留位、重排一次（丢的行只会更多，「省略」照样写明），几轮之内收敛。
 */
function renderWithin(head: string[], blocks: Block[], maxChars: number, clamped: string | undefined, related: string[]): string {
  let reserve = FOOTER_RESERVE;
  let out = render(head, blocks, maxChars, clamped, related, reserve);
  for (let i = 0; i < 4 && out.length > maxChars; i++) {
    reserve += out.length - maxChars;
    out = render(head, blocks, maxChars, clamped, related, reserve);
  }
  return out;
}

function render(
  head: string[],
  blocks: Block[],
  maxChars: number,
  clamped: string | undefined,
  related: string[],
  reserve: number
): string {
  const headText = head.join('\n');
  // 「相关对象」先扣掉（见文件头）：它总是给，渲染在各块之后、「省略」之前。
  const relatedText = related.length > 0 ? `${RELATED_TITLE}\n${related.join('\n')}` : '';
  const ordered = [...blocks].sort((a, b) => PRIORITY.indexOf(a.key) - PRIORITY.indexOf(b.key));
  const titleCost = (b: Block) => b.title.length + 5;
  const full = ordered.map((b) => titleCost(b) + b.lines.reduce((n, l) => n + l.length + 1, 0));
  const total = Math.max(0, maxChars - headText.length - reserve - (relatedText ? relatedText.length + 2 : 0));
  // 单块封顶（`share`）：只在还有别的块时管——单要这一块就是要它占满。
  const cap = ordered.map((b) => (b.share !== undefined && ordered.length > 1 ? Math.floor(total * b.share) : Number.POSITIVE_INFINITY));
  const need = full.map((n, i) => Math.min(n, cap[i]));
  const allot = waterFill(need, total);

  const kept = ordered.map(() => [] as string[]);
  const used = ordered.map(() => 0);
  const fill = (i: number, cap: number): void => {
    const b = ordered[i];
    if (kept[i].length === 0 && used[i] === 0) {
      used[i] = titleCost(b);
    }
    for (let k = kept[i].length; k < b.lines.length; k++) {
      const cost = b.lines[k].length + 1;
      if (used[i] + cost > cap) {
        return;
      }
      kept[i].push(b.lines[k]);
      used[i] += cost;
    }
  };
  ordered.forEach((_, i) => fill(i, allot[i]));
  // 整行放不下剩出来的零头，按优先级补给还有行没放下的块。
  let spare = total - used.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ordered.length && spare > 0; i++) {
    if (kept[i].length < ordered[i].lines.length) {
      const before = used[i];
      fill(i, Math.min(used[i] + spare, cap[i]));
      spare -= used[i] - before;
    }
  }

  const show = blocks.map((b) => ({ b, i: ordered.indexOf(b) }));
  const parts = [headText];
  const omitted: string[] = [];
  for (const { b, i } of show) {
    if (kept[i].length > 0) {
      parts.push(`## ${b.title}\n${kept[i].join('\n')}`);
    }
    const lost = b.lines.length - kept[i].length;
    if (lost > 0) {
      const why = full[i] > cap[i] ? `这一块最多占 ${cap[i]} 字（字数预算 ${maxChars} 的 ${Math.round((b.share ?? 1) * 100)}%）` : `超出字数预算 ${maxChars}`;
      omitted.push(`- ${b.title.replace(/（.*$/u, '')}：${lost} 条没放下（${why}）；补查：${b.howTo}，或调大 maxChars`);
    }
    if (b.designNote) {
      omitted.push(`- ${b.designNote}`);
    }
  }
  if (relatedText) {
    parts.push(relatedText);
  }
  if (clamped) {
    omitted.unshift(`- ${clamped}`);
  }
  if (omitted.length > 0) {
    parts.push(`${OMITTED_TITLE}\n${omitted.join('\n')}`);
  }
  return parts.join('\n\n');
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
