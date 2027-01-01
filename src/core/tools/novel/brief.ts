/**
 * `brief` —— 写或重写第 N 章正文之前的必查简报。**只读、不花钱、不写盘**（第 4 / 18 条），一律按「第 N 章之前」切片。
 *
 * 装配是 `core/context/` 的第三套配方（`mode: 'brief'`，brief 二期）：挑人、处境与断档、设定分档与扫描源、提前登场名单、
 * 叙事线与写正文同一套口径，暗设同一个谓词剥掉（`isProseMode`），按字数公平装箱（按级依次分：本章细纲与禁止提前登场先扣，
 * 再文风指南等 1 级，最后人物、设定等 2 级，给低一级留保底；块内先全员最精简再升级；连续性事实与别的块同出时最多占四成；
 * 前文正文另给 20000 字独立预算）。这里只剩三样：
 *
 * 1. 参数校验（旧参数全兼容）与 `sections` → 层的一对一映射（{@link SECTION_LAYERS}）；
 * 2. 切片头（{@link headLines}：目标细纲 / 正文状态、上一章、跳号、孤儿细纲、前面没同步的章、全文大纲落后的温和提示）；
 * 3. {@link renderBrief}：按输出顺序拼各块，「省略」与「相关对象」从条目的状态与对象旁注生成。
 *
 * **不静默截断**（第 2 条）：降级、丢弃、按设计没列、独立预算截断都写进「省略」（按设计补列的说明也在，只在逐条写时出）；逐条写的「省略」写不下时压成一行
 * （列全没放全的块名、补查按块写 `sections=`），按压紧后的长度重排。**「相关对象」与「省略」一起占预算的尾巴**：长度取决于丢了
 * 什么，先按 {@link FOOTER_RESERVE} 留位，超了逐轮加大留位重排（装箱是纯函数，重排不读盘），总长不超 `maxChars`。
 * 简报里只出对象名、不出路径（设计稿 3.4）。状态简报（`# 当前工程`）由 MCP 层另贴，这里不重复。
 *
 * **同一会话不重发文风指南与全局要求**（{@link reusableStyle}）：只为省篇幅，没有质量证据，所以做得保守——只有调用方给了会话小本子
 * （`ToolEnv.memo`，MCP 一条会话一份）、没传 `sections`、这两块上次在本会话整份发出去之后内容没变、而且之后连着省的还不到
 * {@link BRIEF_STYLE_REUSE} 次，才换成切片头里的一行；其余一律整份发。作者端预览（{@link previewBrief}）不给小本子，永远整份、不记账。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { bool, int, objectSchema, str } from '../schema';
import { chapterArg, text } from './naming';
import { formatTarget } from '../../workspace';
import type { TargetIndex } from '../../workspace';
import { NovelProject } from '../../model/project';
import { Plot } from '../../model/plotFile';
import { threadKey } from '../../model/threadFile';
import { BuiltContext, ContextItem, LayerId, PackedBlock, buildContext, repackContext } from '../../context/builder';
import { BRIEF_PREV_CHARS, briefConfig } from '../../context/recipes';
import { PipelineIndex, buildPipelineIndex } from '../../views/pipeline';
import { GLOBAL_LAG_HINT, globalCoverage, parseGlobalSummary } from '../../model/globalSummary';
import { hash } from '../../model/fs';
import { BRIEF_CHARS_CAP_RANGE, readBriefCharsCap } from '../../config';

/** 字数预算：缺省、上限的缺省值（作者在设置页可调，见 `readBriefCharsCap`）、下限。设置的上限比缺省还小时缺省跟着降。 */
export const BRIEF_MAX_CHARS = 12000;
export const BRIEF_CHARS_CAP = BRIEF_CHARS_CAP_RANGE.def;
export const BRIEF_CHARS_FLOOR = BRIEF_CHARS_CAP_RANGE.min;
/** 前文正文几章共享的独立上限（不占 maxChars）：先保最新一章，超了从最早那一章开头略。 */
export const BRIEF_PREV_CHAPTER_CHARS = BRIEF_PREV_CHARS;
/** 前文正文缺省附几章、最多几章。 */
export const BRIEF_PREV_CHAPTERS = 1;
export const BRIEF_PREV_CHAPTERS_MAX = 3;
/** 缺省挑人时看前几章的出场（配方固定档的 `castSummaries`，切片头里说）。 */
const PREV_CAST_CHAPTERS = 2;
/** 「相关对象」与「省略」第一轮先留出这么多字，之后按实际长度调（{@link settle}）。 */
const FOOTER_RESERVE = 260;
/**
 * 同一会话里文风指南与全局要求整份发过、内容没变时，接下来最多连着几次只给一行；再下一次照旧整份发——agent 压缩过上下文、
 * 清过对话或换了共用这条连接的子代理，手上那份可能已经没了，隔几次补一份兜底（一行里也写着怎么补看）。
 */
export const BRIEF_STYLE_REUSE = 2;
/** 会话小本子上记「文风指南与全局要求整份发过」的键（值是 {@link StyleSent}）。 */
const STYLE_SENT_KEY = 'briefStyleSent';
/** 「相关对象」里角色卡、设定、叙事线各最多列几个，多了说「等 N 个」。 */
const RELATED_CARDS = 8;
const RELATED_LORE = 8;
const RELATED_THREADS = 5;

/**
 * 可裁的块（`sections` 参数认的名字）与装配层一对一：`style` 含全局要求，`cast` 含提前登场名单，`plot` 含本章细纲与后 3 章边界，
 * `recap` 含全文大纲（远景）与前情梗概（中景）。
 */
export const BRIEF_SECTIONS = ['style', 'lore', 'cast', 'recap', 'prev', 'facts', 'time', 'threads', 'plot'] as const;
type SectionKey = (typeof BRIEF_SECTIONS)[number];
const SECTION_LAYERS: Record<SectionKey, LayerId[]> = {
  style: ['style', 'guidance'],
  lore: ['lore'],
  cast: ['characters', 'onstage'],
  recap: ['globalSummary', 'recap'],
  prev: ['plotPrev'],
  facts: ['facts'],
  time: ['storyTime'],
  threads: ['threadAlerts', 'threads'],
  plot: ['plotSelf', 'plotAhead'],
};
const SECTION_OF = new Map<LayerId, SectionKey>(
  BRIEF_SECTIONS.flatMap((s) => SECTION_LAYERS[s].map((l) => [l, s] as [LayerId, SectionKey]))
);

/**
 * 输出顺序（按块的第一层认）：切片头 → 静态底盘与前情脉络 → 前文正文（独立预算）→ 强约束与本章任务置底 → 相关对象 → 省略。
 * 预算优先级是另一回事（配方顺序）。
 */
const BEFORE_PREV: LayerId[] = ['style', 'guidance', 'lore', 'characters', 'globalSummary', 'recap', 'plotPrev', 'facts'];
const AFTER_PREV: LayerId[] = ['storyTime', 'threadAlerts', 'onstage', 'plotSelf', 'plotAhead'];

/** 丢行时在「省略」里怎么说补查。 */
const HOW_TO: Partial<Record<LayerId, string>> = {
  style: 'read style',
  guidance: 'read config#全局要求',
  lore: 'brief sections=lore 单独看，或 read lore:名（read 是全量：写正文时别照搬「暗设」与第 N 章及之后的「变化」）',
  characters: 'brief characters=… 只看某几个人，或 read character:名（read 是全量：写正文时别照搬「暗设」与第 N 章及之后的「变化」）',
  globalSummary: 'brief sections=recap 单独看，或 read global',
  recap: 'brief sections=recap 单独看，或 read plot:N',
  plotPrev: 'brief sections=prev 单独看，或 read plot:N',
  facts: 'brief sections=facts 单独看，或 read plot:N#连续性事实',
  storyTime: 'brief sections=time 单独看',
  threadAlerts: 'brief sections=threads 单独看，或 read「相关对象」里的 thread:名',
  onstage: 'brief sections=cast 单独看',
  plotAhead: 'brief sections=plot 单独看，或 read 后几章 plot:N',
};

export const briefTool: ToolDef = {
  name: 'brief',
  description:
    '写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。' +
    '默认内联：新鲜度告警（前面有没同步或同步后改过的章、跳号）、文风指南、全局要求（放不下整份降为各节标题加首句）、相关设定' +
    '（常驻底盘 alwaysInclude 置顶，再是细纲点名、细纲/出场角色卡明面/上一章正文末尾命中的整条含新事实尾巴，放不下降一句话，' +
    '加前几章定稿出现过的、点名与命中条目明面里连带提到的、字面没提到但与本章细纲检索相关的设定一句话）、' +
    '相关人物（角色卡整张→要点→处境一行：点名的与主角最先给整卡，本章细纲计划出场的整卡或要点，只因前 2 章出场带上的只给处境一行；' +
    '保留处境来源章、未同步计划、断档与底稿提醒）；' +
    '角色卡与设定按章切片：只带第 N 章之前的「变化」，暗设只带条首挂了〈伏笔名〉、那条伏笔在第 N 章之前收过的（本章计划收的，真相附在叙事线告警那一行），' +
    '按切片没带的写进「省略」、' +
    '全文大纲里整段在本章之前的阶段（跨过本章的段不带，和前 3 章细纲重叠的只给一行）、更早没进全文大纲的章一章一行梗概、前 3 章细纲梗概与关键事件、' +
    '近期连续性事实（更早的按本章细纲检索补几条，标〔更早·相关〕；早期事实后面接着状态变更里讲同一件事的后续〔后来〕，优先保留相关度最高与章序最近的各一句并注明省略候选，核实请回正文；' +
    '原句已不在正文里的标〔待核〕，已同步却没有事实的章在开头列为〔缺口〕，要自己 search 正文核对）、' +
    '故事时间、进行中的叙事线与伏笔（断线、逾期、本章计划埋或收的置顶，收伏笔附种子所在章号，没到回收章的标「第 b 章前不要揭开」）、' +
    '后文才登场不能提前露脸的人、本章细纲全文（plot:N）与后 3 章关键事件边界。' +
    '「相关对象」只列未完整内联（被降级/丢弃/未附）的对象、细纲点名但没建条目的设定、叙事线全文与远期伏笔种子所在章，按需一轮并发 read。' +
    'chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；' +
    `sections 只取其中几块（${BRIEF_SECTIONS.join(',')}，缺省全给；style 含全局要求，cast 含提前登场名单，recap 含全文大纲与前情梗概，plot 含本章细纲与后 3 章边界）；` +
    'includeEvidence=true 时每条连续性事实附正文原文段落；' +
    `prevChapters 附前几章有字的正文（0–${BRIEF_PREV_CHAPTERS_MAX}；不传 sections 时缺省 ${BRIEF_PREV_CHAPTERS}，传了 sections 时缺省 0；` +
    `几章共享独立预算最多 ${BRIEF_PREV_CHAPTER_CHARS} 字、不占 maxChars，先保最新一章，超了从最早那章开头略）；` +
    'includePrevChapter 是旧参数（false 等于 prevChapters=0，true 且没传 prevChapters 时附上一章 1 章）；' +
    `maxChars 字数预算（缺省 ${BRIEF_MAX_CHARS}，最多 ${BRIEF_CHARS_CAP}，作者可在设置页调这个上限，超了按上限算并在「省略」里说明），` +
    '放不下的自动降级或在末尾写明省略了什么、怎么补查。' +
    `同一 MCP 会话里文风指南与全局要求整份给过、之后没改时，接下来最多 ${BRIEF_STYLE_REUSE} 次不传 sections 的调用只给一行说明（再下一次照旧整份）；` +
    '上下文里找不到那份了就 sections=style 补看。',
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
      maxChars: int(`字数预算，缺省 ${BRIEF_MAX_CHARS}，最多 ${BRIEF_CHARS_CAP}（上限以设置页为准，超了按上限算）。`),
    },
    ['chapter']
  ),

  check: checkArgs,

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const no = chapterArg(args.chapter);
    const invalid = checkArgs(args);
    if (no === undefined || invalid) {
      return { text: '', error: invalid ?? CHAPTER_ERROR };
    }
    const { partial, ...opts } = briefOptions(args);
    const out = await buildBrief(ctx.project, no, {
      ...opts,
      // 会话去重只管带文风那一块的调用：传了 sections 又没要 style 的不记也不省；显式要了 style 的照旧整份、重新起算。
      ...(ctx.memo && opts.keys.has('style') ? { session: { memo: ctx.memo, reuse: !partial } } : {}),
    });
    return { text: out, display: { title: `brief 第 ${no} 章`, detail: `${out.length} 字` } };
  },
};

/** 简报所在会话的小本子（{@link reusableStyle}）。`reuse` 为 false 时只记账、不省（显式传了 `sections=style`）。 */
export interface BriefSession {
  memo: Map<string, unknown>;
  reuse: boolean;
}

/** 拼一份简报要的选项（参数换算之后）。 */
export interface BriefOptions {
  keys: ReadonlySet<SectionKey>;
  extra: string[];
  evidence: boolean;
  maxChars: number;
  clamped?: string;
  prevChapters?: number;
  session?: BriefSession;
}

/** 工具参数 → 选项（工具体与作者端预览同一套缺省）。`partial`：传了 `sections`。 */
function briefOptions(args: Record<string, unknown>): BriefOptions & { partial: boolean } {
  const cap = readBriefCharsCap();
  const asked =
    typeof args.maxChars === 'number' && Number.isFinite(args.maxChars) ? Math.trunc(args.maxChars) : Math.min(BRIEF_MAX_CHARS, cap);
  const maxChars = Math.min(cap, Math.max(BRIEF_CHARS_FLOOR, asked));
  const partial = typeof args.sections === 'string' && args.sections.trim() !== '';
  return {
    partial,
    keys: parseSections(args.sections).keys,
    extra: splitNames(text(args.characters)),
    evidence: args.includeEvidence === true,
    prevChapters: resolvePrevChapters(args.prevChapters, args.includePrevChapter, partial),
    maxChars,
    ...(maxChars !== asked ? { clamped: `maxChars=${asked} 超出范围（${BRIEF_CHARS_FLOOR}–${cap}），按 ${maxChars} 算` } : {}),
  };
}

/** 作者端预览拿到的：简报原样、字数预算，与拆块认标题用的那几个前缀（{@link previewBrief}）。 */
export interface BriefForPreview {
  text: string;
  maxChars: number;
  /** 简报里 `## ` 块标题的前缀：配方里的各块、前文正文各章、「相关对象」「省略」。正文里碰巧有的 `## ` 行不在其中。 */
  titles: string[];
  /** 其中前文正文那几块（独立预算、不占 maxChars）的前缀。 */
  ownTitles: string[];
}

/**
 * 作者端「预览写前简报」：外部 agent 只传章号调 `brief` 拿到的原样（缺省预算、附前 1 章正文）。只读、不调模型、不写盘；
 * 不给会话小本子——作者看的永远是整份，也不进会话去重的账。拆块与字数由 `views/briefPreview.ts` 做。
 */
export async function previewBrief(project: NovelProject, no: number): Promise<BriefForPreview> {
  const opts = briefOptions({ chapter: no });
  const { text: out, built } = await composeBrief(project, no, opts);
  const ownTitles = unique(built.items.filter((i) => i.layer === 'manuscriptFull').map((i) => `${i.label}（`));
  const titles = [...(built.blocks ?? []).map((b) => b.title), ...ownTitles, RELATED_TITLE.slice(3), OMITTED_TITLE.slice(3)];
  return { text: out, maxChars: opts.maxChars, titles, ownTitles };
}

const CHAPTER_ERROR = 'chapter 要是 ≥ 1 的整数章号。';
const PREV_CHAPTERS_ERROR = `prevChapters 要是 0–${BRIEF_PREV_CHAPTERS_MAX} 的整数。`;

/** 调用前就报（注册表先调一次，`run` 不经注册表时再兜一次）。 */
function checkArgs(args: Record<string, unknown>): string | undefined {
  if (chapterArg(args.chapter) === undefined) {
    return CHAPTER_ERROR;
  }
  if (args.prevChapters !== undefined && prevChaptersArg(args.prevChapters) === undefined) {
    return PREV_CHAPTERS_ERROR;
  }
  const bad = parseSections(args.sections).bad;
  return bad.length > 0 ? `sections 里不认识：${bad.join('、')}。可选的是：${BRIEF_SECTIONS.join(',')}。` : undefined;
}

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
export async function buildBrief(project: NovelProject, no: number, opts: BriefOptions): Promise<string> {
  return (await composeBrief(project, no, opts)).text;
}

/** 拼一份简报，连同装配结果（作者端预览要按块标题拆）。 */
async function composeBrief(project: NovelProject, no: number, opts: BriefOptions): Promise<{ text: string; built: BuiltContext }> {
  const index = await buildPipelineIndex(project);
  const plot = project.plotFor(no, index.plots, index.chapters);
  const global = parseGlobalSummary(await project.readGlobalSummary().catch(() => ''));
  const head = headLines(index, no, plot, index.plots, globalCoverage(global, index.manifest.globalSummaryThrough)).join('\n');
  // 前文正文不归哪个 sections 名管：章数由 prevChapters 定（单项覆盖 `fullTextChapters`），这一层总在。
  const onlyLayers: LayerId[] = [...[...opts.keys].flatMap((k) => SECTION_LAYERS[k]), 'manuscriptFull'];
  const built = await buildContext(
    project,
    {
      mode: 'brief',
      target: { kind: 'manuscript', plotRelPath: plot?.relPath ?? '' },
      targetNo: no,
      ask: '',
      extraCharacters: opts.extra,
      onlyLayers,
      charBudget: Math.max(0, opts.maxChars - head.length - FOOTER_RESERVE),
    },
    briefConfig({ fullTextChapters: opts.prevChapters ?? 0, factsEvidence: opts.evidence })
  );
  const rc: RenderCtx = { project, index, tindex: { chapters: index.chapters, plots: index.plots }, no, maxChars: opts.maxChars, clamped: opts.clamped };
  // 装配完到记账之间没有 await：同一会话并发的两次调用各自读、写小本子，不会读到一半的账。
  const style = styleOf(built);
  const reused = opts.session && style ? reusableStyle(opts.session, style) : undefined;
  const out = reused
    ? renderBrief(rc, `${head}\n${styleReusedLine(reused.chapter, no)}`, withoutStyle(built, reused.chapter))
    : renderBrief(rc, head, built);
  if (opts.session && style) {
    recordStyle(opts.session.memo, style, no, out, reused);
  }
  return { text: out, built };
}

// ---------------------------------------------------------------- 同一会话不重发文风指南与全局要求

/** 小本子上的一条：上次整份发出去的内容指纹、那是第几章的简报、之后连着省了几次。定长，一条会话一本书只有一条。 */
interface StyleSent {
  fp: string;
  chapter: number;
  reused: number;
}

/** `sections=style` 那两层（文风指南、全局要求）这一次的完整形态与指纹；两层都没有内容时 undefined（没什么可省的，也不记）。 */
function styleOf(built: BuiltContext): { fp: string; texts: string[] } | undefined {
  const texts = built.items
    .filter((i) => !!i.layer && SECTION_LAYERS.style.includes(i.layer) && !!i.variants?.[0]?.text)
    .map((i) => i.variants![0].text);
  return texts.length > 0 ? { fp: hash(texts.join('\n\0\n')), texts } : undefined;
}

function styleSentOf(memo: Map<string, unknown>): StyleSent | undefined {
  const had = memo.get(STYLE_SENT_KEY) as Partial<StyleSent> | undefined;
  return had && typeof had.fp === 'string' && typeof had.chapter === 'number' && typeof had.reused === 'number'
    ? (had as StyleSent)
    : undefined;
}

/**
 * 这一次能不能只给一行：要省（没传 `sections`）、本会话整份发过、指纹没变、之后连着省的还不到 {@link BRIEF_STYLE_REUSE} 次。
 * 第一次调、内容改过、隔够了次数、显式要 `sections=style`、没有会话（调用方不给小本子）都整份发。
 */
function reusableStyle(session: BriefSession, style: { fp: string }): StyleSent | undefined {
  const sent = styleSentOf(session.memo);
  return session.reuse && sent && sent.fp === style.fp && sent.reused < BRIEF_STYLE_REUSE ? sent : undefined;
}

/**
 * 记账：省了就加一次；整份发了、两块原样都在简报里才记下指纹（降级、整块丢了、被截断都不算发过），否则清掉——下一次照旧整份。
 */
function recordStyle(memo: Map<string, unknown>, style: { fp: string; texts: string[] }, no: number, out: string, reused?: StyleSent): void {
  if (reused) {
    memo.set(STYLE_SENT_KEY, { ...reused, reused: reused.reused + 1 } satisfies StyleSent);
  } else if (style.texts.every((t) => out.includes(t))) {
    memo.set(STYLE_SENT_KEY, { fp: style.fp, chapter: no, reused: 0 } satisfies StyleSent);
  } else {
    memo.delete(STYLE_SENT_KEY);
  }
}

/** 省掉的那两层记为 excluded（同 `sections` 没要的层：不占预算、不进「相关对象」），重排时空出来的回填给别的块。 */
function withoutStyle(built: BuiltContext, chapter: number): BuiltContext {
  const note = `同本会话第 ${chapter} 章简报已整份给过、未变`;
  return {
    ...built,
    items: built.items.map((i) =>
      i.layer && SECTION_LAYERS.style.includes(i.layer) ? { ...i, text: '', tokens: 0, status: 'excluded' as const, note } : i
    ),
  };
}

/** 省掉时切片头末尾那一行：说清在哪一章给过、怎么补看（第 2 条：不静默）。 */
function styleReusedLine(chapter: number, no: number): string {
  return (
    `文风指南与全局要求：同本会话第 ${chapter} 章简报已整份给过、之后没改，这次不重发；` +
    `上下文里找不到了（压缩过、清过或换了子代理）就 brief chapter=${no} sections=style 补看。`
  );
}

// ---------------------------------------------------------------- 切片头

function headLines(index: PipelineIndex, no: number, plot: Plot | undefined, allPlots: readonly Plot[], globalThrough: number): string[] {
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
  const lag = globalLagLine(before, globalThrough);
  if (lag) {
    lines.push(lag);
  }
  return lines;
}

/**
 * 全文大纲落后的温和提示：本章之前从第 1 章起连续同步到的那一章领先全文大纲覆盖到的章超过 {@link GLOBAL_LAG_HINT} 章时说一句。
 * 只提示、不调模型（第 4 条）：单章同步不更新全文大纲，落后的那几章在简报里由前情梗概一章一行补着。
 */
function globalLagLine(before: readonly PipelineIndex['rows'][number][], globalThrough: number): string | undefined {
  let synced = 0;
  for (const r of before) {
    if (!(r.chapter.words > 0 && r.summary.exists && !r.summary.stale)) {
      break;
    }
    synced = r.no;
  }
  const lag = synced - globalThrough;
  if (lag <= GLOBAL_LAG_HINT) {
    return undefined;
  }
  const from = globalThrough + 1;
  return (
    `提示：第 ${from}–${synced} 章（${lag} 章）已同步、还没进全文大纲（这次由前情梗概一章一行补着）。` +
    `方便时请作者在工程页「重建全文大纲」，或用 write target=global mode=append 追加一段「## 第 ${from}–${synced} 章」的阶段大纲。`
  );
}

// ---------------------------------------------------------------- 渲染

interface RenderCtx {
  project: NovelProject;
  index: PipelineIndex;
  tindex: TargetIndex;
  no: number;
  maxChars: number;
  clamped?: string;
}

const RELATED_TITLE = '## 相关对象（按需补查，一轮并发 read）';
const OMITTED_TITLE = '## 省略';

/** 「省略」怎么写：`full` 一块一行写明降级 / 丢了几条与补查；`compact` 压成一行（逐条写放不下时）。 */
type OmitStyle = 'full' | 'compact';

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

interface Pass extends Rendered {
  /** 留下的条目里最短的一条（连分隔符）；一条都没留是 0。 */
  minKept: number;
  /** 有块降级或丢了条目。 */
  lossy: boolean;
  /** 0 级那几块（本章细纲、禁止提前登场）用了多少字、是不是都放全了。 */
  firstUsed: number;
  firstFull: boolean;
}

/**
 * 按预算渲染，**保证不超 maxChars**（前文正文与它的省略说明在预算之外，按输出顺序插入）：
 *
 * 1. 先按 {@link FOOTER_RESERVE} 留位排一轮，超了就加大留位重排（{@link settle}）；
 * 2. 逐条写的「省略」写不下（块全丢了还超，或者为了它挤掉了本章细纲 / 禁止提前登场）：压成一行，按压紧后那一行连同「相关对象」
 *    的长度重排，空出来的回填给各块；
 * 3. 出循环再兜一道必不超的检查（{@link enforceCap}）。
 */
function renderBrief(rc: RenderCtx, headText: string, built: BuiltContext): string {
  const { maxChars } = rc;
  const pass = (style: OmitStyle, reserve: number): Pass =>
    renderPass(rc, headText, repackContext(built, Math.max(0, maxChars - headText.length - reserve)), style);
  const full = settle(pass, 'full', FOOTER_RESERVE, maxChars);
  let res: Rendered = full;
  if (full.budgeted.length > maxChars || !full.firstFull) {
    // 留位给满（块全丢）时的尾巴最长，按它排；放进块之后尾巴只会变短，settle 再回填一次。压成一行保住的本章任务更多才换。
    const compact = settle(pass, 'compact', pass('compact', maxChars).footer, maxChars);
    if (full.budgeted.length > maxChars || (compact.budgeted.length <= maxChars && compact.firstUsed > full.firstUsed)) {
      res = compact;
    }
  }
  res = enforceCap(res, maxChars);
  // 前文正文：独立预算槽里的条目，按章号正序；截断与没附的写进「省略」。
  const prevItems = built.items.filter((i) => i.layer === 'manuscriptFull' && i.status !== 'excluded');
  const multi = prevItems.length > 1;
  const prevSections: string[] = [];
  const prevNotes: string[] = [];
  for (const i of prevItems) {
    const target = formatTarget(rc.project, i.source ?? '', rc.tindex);
    if (i.status !== 'dropped') {
      prevSections.push(`## ${i.label}（${target}）\n${i.text}`);
    }
    if (i.note) {
      prevNotes.push(`- ${multi ? `${i.label}（${target}）` : i.label}：${i.note}；补查：read ${target}`);
    }
  }
  const omitted = [...res.omitted, ...prevNotes];
  return [
    res.headText,
    ...res.beforePrev,
    ...prevSections,
    ...res.afterPrev,
    ...(res.relatedText ? [res.relatedText] : []),
    ...(omitted.length > 0 ? [`${OMITTED_TITLE}\n${omitted.join('\n')}`] : []),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * 逐轮加大留位直到不超 maxChars，不设轮数上限：每轮至少多留超出的字数，也至少多留一条留下的条目的长度——条目整条进出，
 * 只多留两三个字挤不掉任何一条。涨到块一条不留就停（还超就是尾巴本身放不下，交给调用方）。不超之后，留位比实际的尾巴多出来的
 * 再回填（只认不超的结果）：按实际的尾巴回填超了，就按回填那一轮自己的尾巴再试——放进的块不同尾巴也不同（本章细纲放进来，
 * 「省略」与「相关对象」就少一条；按设计没列的说明是固定开销），只差几个字时这一步把本章细纲找回来。最多试 {@link REFILL_TRIES} 次。
 */
function settle(pass: (style: OmitStyle, reserve: number) => Pass, style: OmitStyle, reserve: number, maxChars: number): Pass {
  let res = pass(style, reserve);
  while (res.budgeted.length > maxChars && res.minKept > 0) {
    reserve += Math.max(res.budgeted.length - maxChars, res.minKept);
    res = pass(style, reserve);
  }
  if (res.budgeted.length <= maxChars && res.lossy && res.footer < reserve) {
    let next = res.footer;
    for (let k = 0; k < REFILL_TRIES && next < reserve; k++) {
      const refill = pass(style, next);
      if (refill.budgeted.length <= maxChars) {
        if (refill.budgeted.length > res.budgeted.length) {
          res = refill;
        }
        break;
      }
      next = Math.max(next + 1, refill.footer);
    }
  }
  return res;
}

/** 回填最多试几次（{@link settle}）。 */
const REFILL_TRIES = 3;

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

function compose(headText: string, beforePrev: string[], afterPrev: string[], relatedText: string, omitted: string[]): Rendered {
  const omittedText = omitted.length > 0 ? `${OMITTED_TITLE}\n${omitted.join('\n')}` : '';
  const budgeted = [headText, ...beforePrev, ...afterPrev, relatedText, omittedText].filter(Boolean).join('\n\n');
  const footer = (relatedText ? relatedText.length + 2 : 0) + (omittedText ? omittedText.length + 2 : 0);
  return { headText, beforePrev, afterPrev, relatedText, omitted, budgeted, footer };
}

/** 块名（标题去掉括号里的说明）。 */
function blockLabel(b: PackedBlock): string {
  return b.title.replace(/（.*$/u, '');
}

const isKept = (i: ContextItem): boolean => i.status === 'included' || i.status === 'degraded';
/** 完整内联：留下的是最完整那一档。 */
const isFull = (i: ContextItem): boolean => isKept(i) && i.level === i.variants?.[0]?.level;

/** 按一次装箱的结果拼各块，逐块写「省略」，再生成「相关对象」。 */
function renderPass(rc: RenderCtx, headText: string, packed: BuiltContext, style: OmitStyle): Pass {
  const { maxChars } = rc;
  const blocks = new Map((packed.blocks ?? []).map((b) => [b.layers[0], b]));
  const beforePrev: string[] = [];
  const afterPrev: string[] = [];
  const omitted: string[] = [];
  const lossy: PackedBlock[] = [];
  const designed: PackedBlock[] = [];
  let minKept = 0;
  let firstUsed = 0;
  let firstFull = true;
  for (const key of [...BEFORE_PREV, ...AFTER_PREV]) {
    const b = blocks.get(key);
    if (!b) {
      continue;
    }
    const inBlock = packed.items.filter((i) => !!i.layer && b.layers.includes(i.layer));
    const entries = inBlock.filter((i) => i.variants && i.status !== 'excluded');
    const kept = entries.filter(isKept);
    const dropped = entries.length - kept.length;
    const down = (level: string) => kept.filter((k) => k.level === level && k.variants![0].level !== level).length;
    const [degEssential, degState, degLine] = [down('essential'), down('state'), down('line')];
    const degraded = degEssential + degState + degLine > 0;
    for (const k of kept) {
      const len = k.text.length + b.sep.length;
      minKept = minKept === 0 ? len : Math.min(minKept, len);
    }
    if (kept.length > 0) {
      (BEFORE_PREV.includes(key) ? beforePrev : afterPrev).push(`## ${b.title}\n${kept.map((k) => k.text).join(b.sep)}`);
    }
    if (dropped > 0 || degraded) {
      lossy.push(b);
    }
    // 按设计没列的（更早的连续性事实）：不是截断，也写进「省略」（第 2 条）。
    const design = inBlock.find((i) => i.id.startsWith('design:') && i.note);
    if (design) {
      designed.push(b);
    }
    if (b.priority === 0) {
      firstUsed += b.used;
      firstFull &&= dropped === 0 && !degraded;
    }
    if (style === 'compact') {
      continue;
    }
    const why = b.need > b.cap ? `这一块最多占 ${b.cap} 字（字数预算 ${maxChars} 的 ${Math.round((b.share ?? 1) * 100)}%）` : `超出字数预算 ${maxChars}`;
    const howTo = HOW_TO[key] ?? `read plot:${rc.no}`;
    if (b.whole && dropped > 0) {
      omitted.push(`- ${blockLabel(b)}：整块没放下（${why}）；补查：${howTo}，或调大 maxChars`);
    } else if (b.whole && degraded) {
      omitted.push(`- ${blockLabel(b)}：整份放不下，降为精简版（各节标题加首句）（${why}）；补查：${howTo}，或调大 maxChars`);
    } else if (dropped > 0 || degraded) {
      const detail = [
        degEssential > 0 ? `${degEssential} 条降级为要点` : '',
        degState > 0 ? `${degState} 条降级为处境一行` : '',
        degLine > 0 ? `${degLine} 条降级为一句话` : '',
        dropped > 0 ? `${dropped} 条没放下` : '',
      ]
        .filter(Boolean)
        .join('、');
      omitted.push(`- ${blockLabel(b)}：${detail}（${why}）；补查：${howTo}，或调大 maxChars`);
    }
    if (design) {
      omitted.push(`- ${design.note}`);
    }
    // 按设计的说明（`supplement:`：连带、检索补的条目是怎么来的，只因前几章出场的人只给处境一行、全文大纲和窗口重叠只给一行）：
    // 内容在简报里或在「相关对象」里找得到，不是截断，只在逐条写时出，压成一行时不占位。
    const supplement = inBlock.find((i) => i.id.startsWith('supplement:') && i.note);
    if (supplement) {
      omitted.push(`- ${supplement.note}`);
    }
  }
  if (style === 'compact') {
    omitted.push(...compactOmitted(lossy, designed, maxChars));
  }
  if (rc.clamped) {
    omitted.unshift(`- ${rc.clamped}`);
  }
  const related = relatedLines(rc, packed.items);
  const relatedText = related.length > 0 ? `${RELATED_TITLE}\n${related.join('\n')}` : '';
  return { ...compose(headText, beforePrev, afterPrev, relatedText, omitted), minKept, lossy: lossy.length > 0, firstUsed, firstFull };
}

/**
 * 压成一行的「省略」：没放全的块全列名字（十来个块名，不到 80 字），补查按块写 `sections=`（故事时间、叙事线这些在
 * 「相关对象」里没有条目）；按设计没列的另起一行，不和超预算混在一起。越界提示由调用方单独一行放在最前。
 */
function compactOmitted(lossy: readonly PackedBlock[], designed: readonly PackedBlock[], maxChars: number): string[] {
  const sectionsOf = (list: readonly PackedBlock[]) =>
    BRIEF_SECTIONS.filter((s) => list.some((b) => b.layers.some((l) => SECTION_OF.get(l) === s))).join(',');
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
 * 「相关对象」（瘦身版）：已完整内联进简报的不再重复列；只列被降级 / 丢弃 / 没要的块里的对象、细纲点名但还没建条目的设定、
 * 叙事线全文、远期伏笔种子所在章（总是给，不受 `sections` 影响：没要的层照常取数，条目记为 excluded）。
 *
 * 对象名一律经 `formatTarget`（带两份列表：同号多份正文、孤儿细纲退回路径，章号点不准的不冒充对象名）。
 */
function relatedLines(rc: RenderCtx, items: readonly ContextItem[]): string[] {
  const name = (rel: string) => formatTarget(rc.project, rel, rc.tindex);
  const of = (layer: LayerId) => items.filter((i) => i.layer === layer);
  const lines: string[] = [];
  const wholeState = (layer: LayerId): string =>
    of(layer).some((i) => i.status === 'dropped') ? '超出预算未内联' : of(layer).some((i) => i.status === 'degraded') ? '只内联了精简版' : '';
  if (wholeState('style')) {
    lines.push(`- style（文风指南，${wholeState('style')}）`);
  }
  if (wholeState('guidance')) {
    lines.push(`- config#全局要求（全局要求，${wholeState('guidance')}）`);
  }
  if (of('globalSummary').some((i) => i.variants && i.status !== 'excluded' && !isFull(i) && !i.id.endsWith(':none'))) {
    lines.push('- global（全文大纲，没完整内联）');
  }
  const self = of('plotSelf')[0];
  if (self?.source && self.status !== 'included') {
    lines.push(`- ${name(self.source)}（本章细纲）`);
  }
  const ahead = of('plotAhead').filter((i) => i.source);
  if (ahead.length > 0 && !ahead.every((i) => i.status === 'included')) {
    lines.push(`- ${ahead.map((i) => name(i.source!)).join('、')}（后几章计划，别写穿）`);
  }
  const inlined = new Set(of('manuscriptFull').filter(isKept).map((i) => i.source));
  const before = rc.index.rows.filter((r) => r.no < rc.no);
  const prev = before[before.length - 1];
  if (prev && prev.chapter.exists && prev.chapter.words > 0 && !inlined.has(prev.chapter.relPath)) {
    lines.push(`- ${name(prev.chapter.relPath)}（上一章正文，接住结尾）`);
  }

  // 后文才登场的人不列卡（别引读的人去翻）；底稿含到本章或更晚的标提醒（`baseThrough`）。有卡却只给了处境一行（降档的，或只因
  // 前几章出场、按设计只给一行的）都列。
  const cards = of('characters')
    .filter((i) => i.source && (!isFull(i) || i.level === 'state') && !i.meta?.later)
    .map((i) => `${name(i.source!)}${i.meta?.baseThrough !== undefined ? `（⚠ 待查：底稿含到第 ${i.meta.baseThrough} 章，暂不放出底稿）` : ''}`);
  if (cards.length > 0) {
    lines.push(`- ${capped(cards, RELATED_CARDS)}`);
  }
  const loreItems = of('lore').filter((i) => i.source);
  const loreLabel = (i: ContextItem): string =>
    `${name(i.source!)}${i.meta?.baseThrough !== undefined ? `（⚠ 待查：底稿含到第 ${i.meta.baseThrough} 章，暂不放出底稿）` : ''}`;
  const lore = unique([
    ...loreItems.filter((i) => i.meta?.ranked && !isFull(i)).map(loreLabel),
    ...loreItems.filter((i) => i.status === 'dropped').map(loreLabel),
  ]);
  if (lore.length > 0) {
    lines.push(`- ${capped(lore, RELATED_LORE)}`);
  }
  const unfiled = of('lore')
    .filter((i) => i.meta?.unfiled)
    .map((i) => `${i.meta!.unfiled}（还没有条目）`);
  if (unfiled.length > 0) {
    lines.push(`- 未建条目设定：${capped(unfiled, RELATED_LORE)}`);
  }
  const threads = unique([...of('threads'), ...of('threadAlerts')].filter((i) => i.source).map((i) => name(i.source!)));
  if (threads.length > 0) {
    lines.push(`- ${capped(threads, RELATED_THREADS)}`);
  }
  const seeds: string[] = [];
  const seen = new Set<string>();
  for (const i of of('threadAlerts')) {
    const seed = i.meta?.seed;
    const key = seed ? `${seed.chapter}:${threadKey(seed.name)}` : '';
    if (!seed || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const row = rc.index.byNo.get(seed.chapter);
    if (row?.chapter.exists && row.chapter.words > 0 && !inlined.has(row.chapter.relPath)) {
      seeds.push(`${name(row.chapter.relPath)}（伏笔〈${seed.name}〉种子所在章）`);
    }
  }
  if (seeds.length > 0) {
    lines.push(`- ${seeds.join('、')}`);
  }
  return lines;
}

// ---------------------------------------------------------------- 小工具

function unique(list: readonly string[]): string[] {
  return [...new Set(list)];
}

/** 最多列 max 个，多了说「等 N 个」（第 2 条）。 */
function capped(list: readonly string[], max: number): string {
  const head = list.slice(0, max).join('、');
  return list.length > max ? `${head} 等 ${list.length} 个` : head;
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
