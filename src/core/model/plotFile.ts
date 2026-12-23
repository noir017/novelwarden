/**
 * 一章的细纲（`.novelwarden/summaries/<与正文相同的相对路径>.md`）的格式定义。
 *
 * **纯函数、零 I/O**，与 chapterFile.ts / settingFile.ts 同类；
 * 路径规则与读写在 model/project.ts，解析与渲染只在这里定义一次。
 *
 * ## 一份细纲 = 一章，前后两个阶段是同一份文件
 *
 * 细纲**镜像正文在章节根下的相对路径**，扩展名换成 `.md`：`chapters/第一卷/003-深处.txt` 的细纲是
 * `summaries/第一卷/003-深处.md`（与草稿同一套镜像，规则在 `NovelProject.plotPathForChapter`）。
 * 文件名前缀就是章号；还没有正文的章，正文照细纲的路径反推着落。
 *
 * - **写正文之前它是计划**：正文照它写。
 * - **定稿之后它是档案**：作者点「定稿」，模型拿着它与正文把它改成正文实际写成的样子
 *   （反向更新，features/summarize.ts）——正文写偏的改掉、没写到的删掉、一致的保留原措辞。
 *
 * 从前计划（`plots/` 三节）与档案（单章摘要）各存一份。作者的原则是相似的东西不留两份，
 * 摘要那一套更完善，于是细纲换成了摘要的八节；`plots/` 不再读（老工程里那个目录判成
 * `other`，一个字节都不动）。叙事线重做二期又删了「新增伏笔」一节，剩七节。
 *
 * ## 它可以写具体场面
 *
 * 旧版明文禁止细纲写画面、动作、台词，只许写抽象的因果链。那是让模型去「扩写」
 * 一条梗概，写出来就是流水账。现在「关键事件」按发生的顺序一条一件事、合计 100–300 字，
 * 每条**可以写具体场面**——谁在哪、对谁做了什么、结果怎样；它仍然不是正文（不写成段的描写
 * 与对白）。计划与定稿都是一条一行的列表，定稿时才能逐条改，而不是把一整段重写一遍。
 * 「看点」写爽点，也写章末吊着读者的那一下（从前单列的「章末钩子」并进了这里）。
 *
 * ## frontmatter
 *
 * - `targetWords`：这一章写多少字。没写就用 `config.md` 的每章字数。
 * - `upstreamHash`：排这份细纲（写下其余几节）时**这一章梗概**的指纹（{@link plotSynopsisHash}）。梗概就是情节大纲里
 *   这一章那一条（大纲是各章梗概的汇总，model/outlineFile.ts）：在大纲里改了它、其余几节没跟，这一章挂 ⟳（{@link isPlotUpstreamStale}）。
 * - `writtenFrom`：**正文据以写成的细纲指纹**，正文落盘那一步记，定稿时刷成反向更新之后的指纹。
 *   记在细纲这一侧，是因为章节是作者的文件、可以是 `.txt`、没有 frontmatter
 *   （第 9 条），这条链只能从这边指过去。与当前内容指纹对不上 = 细纲在正文（或定稿）之后
 *   改过，正文挂 ⟳。从没记过（作者手写的正文）就永不标脏（第 18a 条）。
 * - `sourceHash`：定稿时正文的 `contentHash`。**有它就表示这份细纲反向更新过**；与正文现在的
 *   指纹对得上才算这一章写完（第 23 条）。
 * - `cast`：定稿时记的**实际**出场，`林昭(阿昭)` 一项一人，给出场统计读（第 14 条）。定稿之前
 *   「出场人物」一节写的是**计划**出场，只给装配器挑角色卡、算「后几章才出场的人」、做一致性预检，
 *   **不进出场统计**——计划与实际混在一起会污染它（D13）。
 * - `status: done`：作者手工宣布这一章过了。只允许向前覆盖推导值。
 * - `preflightOk`：一致性预检的**永久放行**（五期补遗 §2），一行一条「名字：理由」——作者说过
 *   「这一章里他出场是刻意的安排（回忆、幻象……）」的那几个人，写这一章之前不再为他们亮卡。
 *   按章记：第 8 章是回忆，不代表第 12 章再排他也是。**重新生成这一章的细纲会丢掉它**（handlers/plot.ts
 *   的渲染不带它）：重排过的出场是新的安排，要再问一次。改名、记账、定稿都原样留着。作者要撤销就删掉那一行。
 *   不进内容指纹（{@link PLOT_SECTION_KEYS} 之外的都不进），记下它不会让正文变成「细纲改过」。
 * - `factCheckOk: true`：批量写章写前冲突检查（features/plotCheck.ts）的放行。检查说本章细纲与前面
 *   定稿的事实矛盾、作者看过认为是刻意安排时手写这一行；与 `preflightOk` 一样不进内容指纹。
 *
 * 老工程 `summaries/` 下的单章摘要（`001-楔子.md`、`第一卷/003-深处.md`）本来就是这几节、本来就镜像
 * 正文的路径，带着 `sourceHash` 与 `cast`，直接当成定稿过的细纲读；它 frontmatter 里的 `chapter:`
 * 不认，章号取文件名前缀。
 *
 * ## 删掉的「新增伏笔」（叙事线二期）
 *
 * 老细纲里那一节当认不出的小节留在文件里，**不读**（不进 `sections`、不进上下文、不进内容指纹），一个字节不动
 * （第 1 条；设计稿「删掉什么、不兼容什么」）。⚑ 内容指纹因此变了（定案 A）：写过正文的章都会挂一次 ⟳
 * （「细纲在写正文之后改过」），重新定稿才消；⟳ 只是一个记号，不把章拉回「待写」，不做迁移。
 *
 * ## 「设定」一节
 *
 * 七节之后另有一节「设定」（`Plot.lore`，从前是第九节，删了「新增伏笔」之后成了第八节；代码里的标识符没改），
 * 一行一个东西：`- 名〔分类〕：本章确立的定义或规则`（格式在 model/loreFile.ts）。写之前是**计划**用到、要引入的设定，
 * 定稿后是正文里**实际**出现的。
 *
 * - **不进内容指纹**（{@link plotContentHash} 只算七节），与 frontmatter 的 `cast` 一样当机器读的旁注：
 *   给老章节补记设定时要往定稿过的细纲里加这一节，算进指纹会把这些章全挂上 ⟳；只改了「计划用到
 *   哪些设定」也不值得把正文标成过期。
 * - **有没有记过看标题在不在**：`lore` 为 undefined = 文件里没有这一节（老细纲、还没补记）；
 *   空数组 = 记过、这一章没有设定（落盘写「（无）」）。
 *
 * ## 「叙事线」「故事时间」两节（一类信息一个写入处，2026-12-02）
 *
 * 这一章在各条线上发生了什么、这一章的故事时间，只记在这一章的细纲里（`Plot.threads`、`Plot.storyTime`）；线文件只放
 * 定义，时间线页从这里现算。格式在 model/plotThreads.ts 与 model/timelineFile.ts。与「设定」一样不进内容指纹，标题在不在
 * 就是记没记过。
 *
 * ## 派生数据一律不写进这份文件
 *
 * 「这一章写了几个字」「写到几成」都是别处算得出来的东西，写进来就会漂移。
 * 要看就现算（core/views/pipeline.ts）。
 */
import * as path from 'node:path';
import { hash } from './fs';
import {
  asArray,
  asNumber,
  asString,
  hasContent,
  parseMarkdown,
  pickSections,
  SECTION_PLACEHOLDER,
  stringifyFrontmatter,
  stringifySections,
} from './markdown';
import { castFromText, parseCast, parseCastEntry, renderCastEntry } from './castParse';
import { LoreLine, PLOT_LORE_KEY, parseLoreLines, renderLoreLines } from './loreFile';
import { PLOT_THREADS_KEY, PlotThreadLine, parsePlotThreadLines, renderPlotThreadLines } from './plotThreads';
import type { SummaryCast } from './types';

/**
 * 七节，照单章摘要原来的那八节去掉「新增伏笔」（叙事线二期：伏笔并进了叙事线）。顺序即「读它们的顺序」：先知道这一章
 * 发生了什么、谁在、在哪，再看落在哪些事件上，然后是吊着读者的看点、人物变成了什么样，最后是后面各章必须保持一致的
 * 事实。判「排过没有」只看「关键事件」，见 {@link isPlotFilled}。
 */
export const PLOT_SECTION_KEYS = [
  '梗概',
  '出场人物',
  '时间地点',
  '关键事件',
  '看点',
  '状态变更',
  '连续性事实',
] as const;

export type PlotSectionKey = (typeof PLOT_SECTION_KEYS)[number];

/**
 * 七节的内容。缺失的小节为空串。
 *
 * - 「看点」：读者最爽、最想往下看的地方（爽点与章末吊着读者的东西）。拆书整理架构与大纲时靠它提炼卖点。
 * - 「连续性事实」：后面各章必须保持一致的事实，一条一行，每条挂一句正文里的证据原文（D18）：
 *   `- 林昭左臂被划伤，未愈 〔证据：「血顺着左臂往下淌」〕`。格式与解析在 model/continuity.ts。
 *   计划时是空的（证据句要回原文定位，没有正文就没法定位），定稿时才生成；写正文时不拿这一节
 *   当事实，而是拿证据原句回到那一章的正文里取原文段落（`evidence` 层）。
 */
export type PlotSections = Record<PlotSectionKey, string>;

/**
 * 模型排一章细纲时各字段的长度上限（字）。提示词里的合同（context/prompts.ts）与
 * 解码（features/blueprint.ts）共用这一份。
 *
 * 标题会变成文件名（`012-<标题>.md`），所以比上游（AI-Novel-Writer 的
 * `blueprint-semantic-contract.ts`，60 字）紧得多。关键事件是一条一件事的列表（与定稿时
 * 写出来的一样），合同要 3–6 条、合计 100–300 字；条数硬上限 8，总字数硬上限沿用上游的 1200。
 * 看点是一条一句的列表。
 */
export const BLUEPRINT_LIMITS = {
  title: 18,
  /** 梗概就是情节大纲里这一章那一条：一句话，最多再补两句。 */
  synopsis: 150,
  timePlace: 120,
  /** 关键事件所有条目加起来最多几个字。 */
  keyEvents: 1200,
  /** 关键事件最多几条。 */
  keyEventItems: 8,
  /** 看点最多几条。 */
  listItems: 5,
  /** 看点每条最多几个字。 */
  listItem: 120,
  stateChange: 400,
  characters: 12,
  name: 32,
} as const;

export interface Plot {
  /** 细纲文件的工作区相对路径（镜像正文的相对路径，见文件头）。 */
  relPath: string;
  /** 章号，来自文件名数字前缀。**文件名是身份**，与发布章节同一套规则。 */
  no: number;
  title: string;
  /**
   * 这一章出场的人（只有名字）。定稿过（有 `sourceHash`）取 `cast`——实际出场；没定稿取
   * 「出场人物」一节——**计划**出场，只给装配器挑角色卡、预检用（见文件头）。
   */
  characters: string[];
  /**
   * 结构化的出场人物：frontmatter 的 `cast`，没有就从「出场人物」一节反解（手写的老摘要）。
   * **只有定稿过的细纲**这一份才是实际出场，出场统计据此过滤（`sourceHash`）。
   */
  cast: SummaryCast[];
  /** 这一章预计写多少字正文。 */
  targetWords?: number;
  /** 排这份细纲时梗概（情节大纲里这一章那一条）的指纹。与现在的梗概对不上 = 大纲改了、细纲没跟。 */
  upstreamHash: string;
  /** 正文据以写成的细纲指纹。见文件头。 */
  writtenFrom: string;
  /** 定稿时正文的 contentHash。空串 = 从没定稿过。见文件头。 */
  sourceHash: string;
  /** 作者手工宣布这一章过了（frontmatter `status: done`）。只允许向前覆盖推导值。 */
  done: boolean;
  /** 一致性预检的永久放行（frontmatter `preflightOk`）。见文件头。 */
  preflightOk: PreflightOk[];
  /** 写前冲突检查的放行（frontmatter `factCheckOk: true`）。见文件头。 */
  factCheckOk?: boolean;
  sections: PlotSections;
  /**
   * 「设定」一节（见文件头）。undefined = 文件里没有这一节（老细纲、还没记过）；
   * 空数组 = 记过、没有设定。
   */
  lore?: LoreLine[];
  /**
   * 「叙事线」一节：这一章在各条线上的事（见文件头）。undefined = 还没判（没有这一节，或这一节是待判的，见
   * {@link threadsPending}）；空数组 = 判过、没有事。
   */
  threads?: PlotThreadLine[];
  /**
   * 同步的第一步（更新细纲）写完了、叙事线那一步还没写成：「叙事线」一节还是同步之前的原文，等那一步重判。
   * frontmatter 记 `threadsPending`。有它时 `threads` 是 undefined——旧内容不能当成这一版正文实际发生的事。
   */
  threadsPending?: PendingThreads;
  /** 「故事时间」一节那一行（不带「第 N 章：」，格式在 model/timelineFile.ts）。undefined = 没有这一节（还没推）。 */
  storyTime?: string;
  /** frontmatter 之外的正文全文。作者可能加了自定义小节，读回来时保留。 */
  body: string;
}

/** 待判的「叙事线」一节（{@link Plot.threadsPending}）。 */
export interface PendingThreads {
  /** 原文是哪来的：`plan` = 第一次同步之前的计划；`synced` = 上一次同步写下的（带着作者手写的行与〔未发生〕）。 */
  from: 'plan' | 'synced';
  /** 那一节的原文，一字不动。 */
  text: string;
}

/** 预检永久放行的一条：谁、为什么（作者没写理由时是空串）。 */
export interface PreflightOk {
  name: string;
  reason: string;
}

/**
 * 写盘时需要的字段（relPath / body 由调用方与渲染决定）。出场的人写在「出场人物」一节里，
 * `characters` 是读回来时推出来的，不写。`preflightOk` 不给就不写（见文件头）。
 */
export type WritablePlot = Omit<
  Plot,
  'relPath' | 'body' | 'characters' | 'cast' | 'writtenFrom' | 'sourceHash' | 'preflightOk' | 'factCheckOk'
> & {
  writtenFrom?: string;
  sourceHash?: string;
  cast?: SummaryCast[];
  preflightOk?: PreflightOk[];
  factCheckOk?: boolean;
};

/** `沈秋：回忆里的一场` ↔ `{ name, reason }`。全角半角冒号都认；没有冒号就整行是名字。 */
export function parsePreflightOk(lines: readonly string[]): PreflightOk[] {
  const out: PreflightOk[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const at = line.search(/[：:]/u);
    const name = (at >= 0 ? line.slice(0, at) : line).trim();
    if (name && !out.some((x) => x.name === name)) {
      out.push({ name, reason: at >= 0 ? line.slice(at + 1).trim() : '' });
    }
  }
  return out;
}

export function renderPreflightOk(entries: readonly PreflightOk[]): string[] {
  return entries.map((e) => (e.reason.trim() ? `${e.name}：${e.reason.trim()}` : e.name));
}

export interface PlotFileName {
  no: number;
  /** 去掉序号前缀与扩展名后的词干，可能为空（如 `007.md`）。 */
  stem: string;
}

/** 细纲文件只认 markdown 家族——它是插件自己的数据格式，与角色卡一致。 */
const PLOT_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.markdown']);

/**
 * 文件名 → 章号与词干。不是 `.md`、或没有数字前缀，返回 undefined。
 *
 * 与 parseChapterFileName 一样**先剥扩展名再匹配前缀**：分隔符集合里含 `.`，
 * 直接对整个文件名跑正则的话 `007.md` 会被吃成「第 007 章 + 词干 md」。
 * 前缀位数也与章节一致（1–5 位）：细纲镜像正文的文件名，正文认得出的号这里必须也认得出。
 * `global.md`（全文大纲）没有数字前缀，天然不是细纲。
 */
export function parsePlotFileName(fileName: string): PlotFileName | undefined {
  const ext = path.extname(fileName).toLowerCase();
  if (!PLOT_EXTENSIONS.has(ext)) {
    return undefined;
  }
  const base = fileName.slice(0, fileName.length - ext.length);
  const m = /^(\d{1,5})[-_.\s]*(.*)$/.exec(base);
  if (!m) {
    return undefined;
  }
  const no = Number(m[1]);
  // 0 号章没有意义，且会让序号文案错位。
  return no > 0 ? { no, stem: m[2] } : undefined;
}

export function isPlotFileName(fileName: string): boolean {
  return parsePlotFileName(fileName) !== undefined;
}

/**
 * 章号 + 标题 → 文件名。三位数前缀，与发布章节对齐——一本书几百章是常态，
 * 两位数不够用。
 *
 * `sanitize` 由调用方（project.ts 的 sanitizeFileName）负责；这里只管拼，
 * 保持零 I/O 与零跨层依赖。
 */
export function plotFileName(no: number, safeTitle: string): string {
  const prefix = String(Math.max(1, Math.trunc(no))).padStart(3, '0');
  return safeTitle ? `${prefix}-${safeTitle}.md` : `${prefix}.md`;
}

export function emptyPlotSections(): PlotSections {
  return {
    梗概: '',
    出场人物: '',
    时间地点: '',
    关键事件: '',
    看点: '',
    状态变更: '',
    连续性事实: '',
  };
}

/**
 * 这一章有没有真的排过。
 *
 * 判据是**「关键事件」非空**，只有它。「梗概」一句话就能写，拿它当判据的话
 * 只起了个头的空壳会立刻显示「已规划」，紧接着的批量写正文还会照着空壳往下写。
 * 占位文字（`（待补充）`）不算内容。
 *
 * `manuscriptCheck.ts` 的 `notYetFor` 照抄了这一行判据（它要打进浏览器产物，不能 import 本文件——这里带着 node 模块），
 * 改判据两处一起改。
 */
export function isPlotFilled(sections: PlotSections): boolean {
  return hasContent(sections.关键事件);
}

/**
 * 梗概的指纹——细纲的上游（`upstreamHash`）。梗概空着给空串：没有上游就不记、不标脏（第 18a 条）。
 * 换行与行尾空白不算改动。
 */
export function plotSynopsisHash(synopsis: string | undefined): string {
  const text = normalizeSynopsis(synopsis ?? '');
  return hasContent(text) ? hash(text) : '';
}

/** 梗概比较前的归一：换行统一、行尾空白去掉、首尾空行去掉。 */
export function normalizeSynopsis(text: string): string {
  return (text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .trim();
}

/**
 * 大纲改了、细纲没跟：记过上游指纹、这一章排过细纲（「关键事件」非空——空壳没有可跟的东西）、梗概现在的指纹对不上。
 * 没记过（作者手写的）永不标脏（第 18a 条）。
 */
export function isPlotUpstreamStale(plot: Pick<Plot, 'upstreamHash' | 'sections'> | undefined): boolean {
  if (!plot?.upstreamHash || !isPlotFilled(plot.sections)) {
    return false;
  }
  const current = plotSynopsisHash(plot.sections.梗概);
  return current !== '' && current !== plot.upstreamHash;
}

/** 行首的列表记号：`- ` `* ` `· ` `• ` `1.` `1、` `1)`。 */
const LIST_MARKER = /^\s*(?:[-*·•]|\d+[.、)．])\s*/u;

/**
 * 一条一行的那几节（关键事件、看点）→ 一条一项：按行切，去掉行首的列表记号，
 * 空行与占位文字（`（待补充）`）不算。**只按换行切**——一条里本来就可以有分号；
 * 作者手写成一整段的就是一项。
 */
export function sectionItems(text: string): string[] {
  return (text ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(LIST_MARKER, '').trim())
    .filter((line) => hasContent(line));
}

/**
 * 一条一行的那几节压成一行，条与条之间用「；」接。给一章一行的一览用（前序细纲一览、
 * 写正文的边界、排叙事线）：直接把换行换成空格会得到「- 甲 - 乙」。
 */
export function sectionLine(text: string): string {
  return sectionItems(text).join('；');
}

/**
 * 细纲的内容指纹——**这一章正文的上游**。
 *
 * 只哈希**七个小节**，不含 frontmatter：`upstreamHash` / `writtenFrom` / `sourceHash` / `cast`
 * 自己就在 frontmatter 里，把它算进去会让「排一次细纲」「定稿一次」立刻使刚写好的正文过期。
 * 同理不含 `status`、`preflightOk`、`factCheckOk` 与标题——作者把这一章标成 done、记一条预检放行、
 * 改个标题，都不该让它的正文标脏。「设定」一节也不进；老细纲里认不出的「新增伏笔」也不进（见文件头）。
 */
export function plotContentHash(plot: Pick<Plot, 'sections'>): string {
  return hash(PLOT_SECTION_KEYS.map((key) => plot.sections[key]).join('\n---\n'));
}

/**
 * 「出场人物」一节 → 计划出场的名字。按顿号、逗号、斜杠、分号、换行切开，去掉列表符号，
 * `林昭(阿昭)` 只取名字。括号里的斜杠不切（那是别名的分隔）。
 *
 * 与 `castFromText` 不同，这里**不按长度与虚词过滤**：那两条是为了挡住模型把定稿的这一节
 * 写成句子，计划里的名单是作者与排细纲的模型写的，「沈从文」这种名字不该因为带个「从」就漏掉。
 */
export function plannedNames(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cleaned = line.replace(/^\s*(?:[-*·•]|\d+[.、)])\s*/, '').trim();
    if (!hasContent(cleaned)) {
      continue;
    }
    for (const part of splitOutsideBrackets(cleaned)) {
      const name = parseCastEntry(part)?.name.trim().slice(0, BLUEPRINT_LIMITS.name);
      if (name && !/^(无|暂无|没有|未知)$/.test(name) && !out.includes(name)) {
        out.push(name);
      }
    }
  }
  return out;
}

/** 按顶层的分隔符切开：括号里的 `、` `/` 是别名分隔，不切。 */
function splitOutsideBrackets(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(' || ch === '（') {
      depth++;
    } else if ((ch === ')' || ch === '）') && depth > 0) {
      depth--;
    }
    if (depth === 0 && /[、,，/;；]/.test(ch)) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * 解析细纲文件。**绝不抛**：作者会手改，frontmatter 写坏、小节改名、
 * 整份文件被换成大白话都只该退化为「解析出来的少一点」。
 *
 * 章号与标题只认文件名（`NNN-标题.md`，名字只存一处）：文件名是身份（作者重排顺序的方式就是改文件名前缀，
 * 改标题就是改文件名）。旧细纲 frontmatter 的 `no` / `title`、`# 第N章 标题` 那一行都不读（工程页「整理名字副本」删掉它们）；
 * 老摘要的 `chapter:` 同样不认。占位文字读回来是空串，免得「（待补充）」被当成内容送进 prompt。
 */
export function parsePlotFile(text: string, relPath: string): Plot {
  const { frontmatter, body } = parseMarkdown(text);
  const raw = pickSections<PlotSectionKey>(body, PLOT_SECTION_KEYS) as PlotSections;
  const sections = emptyPlotSections();
  for (const key of PLOT_SECTION_KEYS) {
    sections[key] = hasContent(raw[key]) ? raw[key] : '';
  }
  const fromName = parsePlotFileName(path.basename(relPath));
  const sourceHash = asString(frontmatter.sourceHash);
  // frontmatter 的 cast 是结构化真相；没有它（作者手写的老摘要）就从「出场人物」小节反解。
  const cast = parseCast(frontmatter.cast) ?? castFromText(sections.出场人物);
  const lore = LORE_HEADING.test(body)
    ? parseLoreLines(pickSections(body, [PLOT_LORE_KEY])[PLOT_LORE_KEY])
    : undefined;
  const threadsText = THREADS_HEADING.test(body) ? pickSections(body, [PLOT_THREADS_KEY])[PLOT_THREADS_KEY] : undefined;
  const pendingFrom = asString(frontmatter[THREADS_PENDING_KEY]);
  const threadsPending: PendingThreads | undefined =
    threadsText !== undefined && (pendingFrom === 'plan' || pendingFrom === 'synced') ? { from: pendingFrom, text: threadsText } : undefined;
  const threads = threadsText !== undefined && !threadsPending ? parsePlotThreadLines(threadsText) : undefined;
  const timeText = TIME_HEADING.test(body) ? pickSections(body, [PLOT_TIME_KEY])[PLOT_TIME_KEY] : undefined;
  const storyTime = timeText === undefined ? undefined : firstLine(timeText);
  return {
    relPath,
    no: fromName?.no ?? 0,
    title: fromName?.stem ?? '',
    characters: sourceHash ? cast.map((c) => c.name) : plannedNames(sections.出场人物),
    cast,
    targetWords: positive(asNumber(frontmatter.targetWords)),
    upstreamHash: asString(frontmatter.upstreamHash),
    writtenFrom: asString(frontmatter.writtenFrom),
    sourceHash,
    done: asString(frontmatter.status).toLowerCase() === 'done',
    preflightOk: parsePreflightOk(asArray(frontmatter.preflightOk)),
    ...(asString(frontmatter.factCheckOk).toLowerCase() === 'true' ? { factCheckOk: true } : {}),
    sections,
    ...(lore ? { lore } : {}),
    ...(threads ? { threads } : {}),
    ...(threadsPending ? { threadsPending } : {}),
    ...(storyTime !== undefined ? { storyTime } : {}),
    body,
  };
}

/** 一节里第一行有字的（去掉项目符号）；占位、空的是空串。 */
function firstLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*•]\s+/u, '').trim())
    .find((l) => l && hasContent(l));
  return line ?? '';
}

/** 「叙事线」一节还没重判的记号（{@link Plot.threadsPending}）：frontmatter 里的键。 */
export const THREADS_PENDING_KEY = 'threadsPending';

/** 「故事时间」一节的小节名。 */
export const PLOT_TIME_KEY = '故事时间';

const heading = (key: string) => new RegExp(`^#{2,3}[ \\t]*${key}[ \\t]*$`, 'm');
const THREADS_HEADING = heading(PLOT_THREADS_KEY);
const TIME_HEADING = heading(PLOT_TIME_KEY);

/** 「设定」一节的标题行（`##` 或 `###`，前后空白不计）。 */
const LORE_HEADING = new RegExp(`^#{2,3}[ \\t]*${PLOT_LORE_KEY}[ \\t]*$`, 'm');

/**
 * 渲染成落盘的 Markdown。空小节保留占位，作者手改时知道该往哪填。
 *
 * **不写章号与标题**：它们就是文件名（`NNN-标题.md`，名字只存一处），frontmatter 没有 `no` / `title`，也没有
 * `# 第N章 标题` 那一行。`plot.no` / `plot.title` 只给网关算落点（{@link plotFileName}）。
 */
export function renderPlotFile(plot: WritablePlot): string {
  const fm = stringifyFrontmatter({
    targetWords: plot.targetWords,
    upstreamHash: plot.upstreamHash || undefined,
    writtenFrom: plot.writtenFrom || undefined,
    sourceHash: plot.sourceHash || undefined,
    // 机器可读的实际出场，只在定稿时写。别名跟在名字后的括号里：`林昭(阿昭)`——
    // frontmatter 解析器只认字符串数组，不要为此引入嵌套 YAML。
    cast: plot.sourceHash && plot.cast ? plot.cast.map(renderCastEntry) : undefined,
    status: plot.done ? 'done' : undefined,
    preflightOk: plot.preflightOk?.length ? renderPreflightOk(plot.preflightOk) : undefined,
    factCheckOk: plot.factCheckOk ? 'true' : undefined,
    [THREADS_PENDING_KEY]: plot.threadsPending?.from,
    generatedBy: 'novelwarden',
  });
  const body = stringifySections(plot.sections as unknown as Record<string, string>, PLOT_SECTION_KEYS, {
    keepEmpty: true,
  });
  const lore = plot.lore ? `\n\n## ${PLOT_LORE_KEY}\n\n${renderLoreLines(plot.lore)}` : '';
  const threadsText = plot.threadsPending?.text.trim() ?? (plot.threads ? renderPlotThreadLines(plot.threads) : undefined);
  const threads = threadsText !== undefined ? `\n\n## ${PLOT_THREADS_KEY}\n\n${threadsText}` : '';
  const time = plot.storyTime !== undefined ? `\n\n## ${PLOT_TIME_KEY}\n\n${plot.storyTime.trim() || SECTION_PLACEHOLDER}` : '';
  return `${fm}\n\n${body}${lore}${threads}${time}\n`;
}

function positive(n: number | undefined): number | undefined {
  return n !== undefined && n > 0 ? n : undefined;
}
