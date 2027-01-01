import { exists, readText } from '../../model/fs';
import { hasContent, stringifySections } from '../../model/markdown';
import { plotLabel } from '../../model/pipeline';
import { Plot, PLOT_SECTION_KEYS, PlotSectionKey, sectionItems } from '../../model/plotFile';
import { NovelProject } from '../../model/project';
import { Attachment } from '../../model/session';
import type { ItemVariant } from '../types';
import {
  CHANGES_KEY,
  CHARACTER_BASE_KEYS,
  CHARACTER_ESSENTIAL_KEYS,
  CHARACTER_HIDDEN_KEY,
  CharacterCard,
  CharacterSections,
  LoreEntry,
} from '../../model/types';
import { LORE_HIDDEN_MARK, PLOT_LORE_KEY, loreBrief, renderLoreLines, splitLoreHidden } from '../../model/loreFile';
import {
  OTHER_CHANGES_TITLE,
  REVEALED_TITLE,
  RevealIndex,
  Slice,
  SliceDoc,
  cardDoc,
  chapterNosIn,
  describeHiddenForPlan,
  describeRevealed,
  renderSliceBody,
  sliceDoc,
} from '../../model/slice';
import { CastState, describeCastState } from '../../model/castState';

/** 正文阶段的细纲不带的小节：连续性事实是同步从旧稿里摘的原句（档案区），重写这一章时会把旧稿漏给模型；前情事实另有层带。 */
export const PROSE_OMIT_SECTIONS: readonly PlotSectionKey[] = ['连续性事实'];

/**
 * 本章自己的细纲（`plotSelf`）。「设定」一节只在这里带：这一章打算引入什么、用到什么，写的人要知道；
 * 前几章细纲、细纲一览、全文大纲的输入都不带它，免得几十章的细纲一起变长。
 *
 * - `omit`：不带的小节（正文阶段不带 {@link PROSE_OMIT_SECTIONS}）。
 * - `filed`：「设定」一节里这些名字已经有条目、而且设定那一块会连同本章说明整条带上（`brief`）——这里只列名字，不重抄；
 *   还没有条目的照原样列全（那一块只有名字，写的人要从这里知道本章要确立什么）。
 */
export function renderPlot(plot: Plot, opts: { omit?: readonly PlotSectionKey[]; filed?: (name: string) => boolean } = {}): string {
  const head = `【${plotLabel(plot.no, plot.title)} · 细纲】`;
  let lore = '';
  if (plot.lore?.length) {
    const filed = opts.filed ? plot.lore.filter((l) => opts.filed!(l.name)) : [];
    const open = plot.lore.filter((l) => !filed.includes(l));
    const lines = [
      open.length > 0 ? renderLoreLines(open) : '',
      filed.length > 0
        ? `- 已有条目（条目与本章说明见「相关设定」）：${filed.map((l) => `${l.name}${l.category ? `〔${l.category}〕` : ''}`).join('、')}`
        : '',
    ].filter(Boolean);
    lore = `\n\n## ${PLOT_LORE_KEY}\n\n${lines.join('\n')}`;
  }
  return `${head}\n${renderPlotSections(plot, opts.omit) || '（尚未填写）'}${lore}`;
}

/** 细纲有内容的那几节，`## 小节` 一节一段（`omit` 里的不带）。一节都没填是空串。 */
export function renderPlotSections(plot: Plot, omit: readonly PlotSectionKey[] = []): string {
  const keys = PLOT_SECTION_KEYS.filter((k) => !omit.includes(k));
  return stringifySections(plot.sections as unknown as Record<string, string>, keys as readonly string[]);
}

/**
 * 前后章只注入几节——够让排这一章的人知道上文停在哪个局面、下文要接到哪：都给「梗概 / 关键事件」（发生了什么、要发生什么）。
 * 上文从前还给「状态变更」，人物落在什么处境已由角色那一层现算「此刻处境」带上（第 14 条），再列一遍只是重复。其余几节是那一章
 * 自己的账，摊在这里只会挤掉本章的预算，还容易被误当成本章要处理的东西。
 */
export function renderPlotBrief(plot: Plot, relation: '上文' | '下文', tag?: string): string {
  const lines = [`【${plotLabel(plot.no, plot.title)} · ${relation}${tag ? ` · ${tag}` : ''}】`];
  for (const key of ['梗概', '关键事件'] as const) {
    const value = plot.sections[key]?.trim();
    if (value) {
      lines.push(labeledSection(key, value));
    }
  }
  return lines.join('\n');
}

/** 前几章细纲一章一行的形态（只有梗概；没写梗概取关键事件的第一行），超过 {@link PLOT_LINE_CHARS} 字截短。 */
export const PLOT_LINE_CHARS = 150;

export function renderPlotLine(plot: Plot, relation: '上文' | '下文', tag?: string): string {
  const synopsis = plot.sections.梗概?.trim() || sectionItems(plot.sections.关键事件 ?? '')[0] || '（没写梗概）';
  return `【${plotLabel(plot.no, plot.title)} · ${relation}${tag ? ` · ${tag}` : ''}】${squeeze(synopsis, PLOT_LINE_CHARS)}`;
}

/** 前几章细纲的两档：梗概 + 关键事件 → 一行梗概（两档一样时只有一档）。 */
export function plotPrevVariants(plot: Plot, tag?: string): ItemVariant[] {
  const full = renderPlotBrief(plot, '上文', tag);
  const line = renderPlotLine(plot, '上文', tag);
  return line === full ? [{ level: 'full', text: full }] : [{ level: 'full', text: full }, { level: 'line', text: line }];
}

/**
 * 「小节：内容」一行。内容是一条一行的列表（关键事件、看点……）时另起一行照原样列，
 * 不然第一条会挤在冒号后面（「关键事件：- 甲」）；只有一条就去掉列表记号接在冒号后面。
 */
export function labeledSection(key: string, value: string): string {
  const v = value.trim();
  if (v.includes('\n')) {
    return `${key}：\n${v}`;
  }
  return `${key}：${sectionItems(v)[0] ?? v}`;
}

/** 设定名后面的 `〔分类〕`（分类就是目录，根目录下的不写）。 */
function loreHead(entry: LoreEntry): string {
  return `${entry.title}${entry.category ? `〔${entry.category}〕` : ''}`;
}

/**
 * 写正文时去掉了一条设定（或一张角色卡）的暗设，明细里注的那一句（第 2 条）。lore 层、`characters` 层与 @ 引用共用。
 */
export const LORE_HIDDEN_DROPPED_NOTE =
  '暗设没带：写正文只带条首挂了〈伏笔名〉、那条伏笔在本章之前收过的；要让这一章揭开，就在本章细纲「叙事线」计划收它挂的伏笔';

/**
 * 不按章切的整份（没有焦点章的规划、测试）：`withHidden` 为真是讨论 / 规划的样子（变化原样列、暗设逐条标揭开没有），为假是正文阶段
 * 写到全书最后的样子（变化全带、只带揭开过的暗设——没有揭开表时一条都不带）。
 */
export function wholeSlice(doc: SliceDoc, withHidden: boolean, reveals: RevealIndex = new Map()): Slice {
  return sliceDoc(doc, { mode: withHidden ? 'plan' : 'prose', no: Infinity, reveals });
}

/** 一张角色卡不按章切的整份（{@link wholeSlice}）。 */
export function wholeCardSlice(card: Pick<CharacterCard, 'sections' | 'baseThrough'>, withHidden: boolean): Slice {
  return wholeSlice(cardDoc(card), withHidden);
}

/**
 * 设定条目在当前切片下的一句话摘要：
 * - `plan`（讨论/全量）：照旧用 `loreBrief(entry)`；
 * - `prose` 且 `baseThrough ≥ N`（底稿已暂扣）：摘要可能含后文，返回空串；
 * - `prose` 且写了 `entry.brief`：含第 N 章及之后章号的返回空串，否则用 `entry.brief`；
 * - `prose` 且没写 `entry.brief`：只从切好的明面正文取首句，不回落到未切片原文。
 */
export function sliceLoreBrief(
  entry: Pick<LoreEntry, 'brief' | 'body'>,
  slice: Slice,
  no = Infinity
): string {
  if (slice.mode === 'plan') {
    return loreBrief(entry);
  }
  if (slice.baseThrough !== undefined) {
    return '';
  }
  if (entry.brief.trim()) {
    if (Number.isFinite(no) && chapterNosIn(entry.brief).some((n) => n >= no)) {
      return '';
    }
    return loreBrief({ brief: entry.brief, body: '' });
  }
  return loreBrief({ brief: '', body: renderSliceBody(slice) });
}

/**
 * 整条带的设定：`【名〔分类〕】一句话`，下面是按章切好的正文（model/slice.ts：底稿应用了第 N 章之前的变化、已揭开的暗设当明面；
 * 讨论时原样带、暗设换成 {@link LORE_HIDDEN_MARK} 一节逐条标揭开没有），最后是还没整合进条目的新事实（带章号）。
 * 尾巴是条目落后于正文时的那几句——没有它，模型拿到的是整合那时候的样子。
 */
export function renderLoreFull(
  entry: LoreEntry,
  slice: Slice,
  tail: readonly { no: number; text: string }[],
  no = Infinity
): string {
  // 没写 brief 时一句话就是正文第一句，下面整份正文还会再带一遍，标题行上不重复。
  const brief = entry.brief.trim() ? sliceLoreBrief(entry, slice, no) : '';
  const lines = [`【${loreHead(entry)}】${brief}`];
  const body = renderSliceBody(slice, { hiddenTitle: LORE_HIDDEN_MARK });
  if (body) {
    lines.push(body);
  } else if (slice.baseThrough !== undefined && tail.length === 0) {
    lines.push('（底稿待查，暂不放出）');
  }
  if (tail.length > 0) {
    const since = entry.updatedThrough ? `第 ${entry.updatedThrough} 章之后` : '定稿里';
    lines.push(`${since}新出现的（还没整合进这一条）：`, ...tail.map((f) => `- 第 ${f.no} 章：${f.text}`));
  }
  return lines.join('\n');
}

/** 只带一句话的设定：`- 名〔分类〕：一句话`。 */
export function renderLoreLine(entry: LoreEntry, slice?: Slice, no = Infinity): string {
  const brief = slice ? sliceLoreBrief(entry, slice, no) : loreBrief(entry);
  if (!brief && slice?.baseThrough !== undefined) {
    return `- ${loreHead(entry)}：（底稿待查，暂不放出）`;
  }
  return `- ${loreHead(entry)}${brief ? `：${brief}` : ''}`;
}

/** 压成一行并截短：换行变空格，超过 `max` 字截断并补省略号。 */
export function clipLine(text: string, max: number): string {
  const one = (text ?? '').replace(/\s*\n+\s*/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}

/** 压成一行并截短：连续空白（含换行）变一个空格，超过 `max` 字截断并补省略号。 */
export function squeeze(text: string, max: number): string {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}

/** 句末：中英文句号、问号、叹号，连同紧跟的收引号与右括号。 */
const SENTENCE_END = /[。！？!?][」』”’）)]*/u;
const LIST_ITEM = /^([-*+]|\d+[.、)])\s/u;

/** 一行的第一句；没有句末标点就是整行。 */
function firstSentence(line: string): string {
  const m = SENTENCE_END.exec(line);
  return m ? line.slice(0, m.index + m[0].length) : line;
}

/**
 * 精简档：各节标题加首句（`brief` 的文风指南、全局要求放不下整份时用，确定性、不调模型）。一节的正文以段落开头取这一段的首句；
 * 以列表开头取这一串列表里每一条的首句——并列的规矩只留第一条等于悄悄丢规矩，每条首句才是「要点」。后面的段、嵌套的列表与续行不带；
 * 这一节有截掉的，末尾补「……」，读的人知道没给全。
 */
export function outlineOf(text: string): string {
  const out: string[] = [];
  let mode: 'start' | 'list' | 'done' = 'start';
  let cut = false;
  const close = (): void => {
    if (cut && out.length > 0) {
      out[out.length - 1] += '……';
    }
    cut = false;
  };
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (/^#{1,6}\s/.test(t)) {
      close();
      out.push(t);
      mode = 'start';
      continue;
    }
    if (!t) {
      continue;
    }
    const item = LIST_ITEM.test(t) && !/^\s/.test(raw);
    if (mode === 'done' || (mode === 'list' && !item)) {
      // 列表之后的段、嵌套的列表、续行。
      mode = mode === 'list' && !/^\s/.test(raw) ? 'done' : mode;
      cut = true;
      continue;
    }
    const s = firstSentence(t);
    cut ||= s.length < t.length;
    out.push(s);
    mode = item ? 'list' : 'done';
  }
  close();
  return out.join('\n');
}

/**
 * 内联 Markdown 文本里的标题整体下移两级（`#` → `###`、`##` → `####`……，最深到六级），保住原有层级，又不和 `brief` 本身的
 * `##` 分区标题撞级。只动行首的 `#` + 空格；在剥暗设之后调（暗设那一节早已不在文本里）。
 */
export function demoteHeadings(text: string): string {
  return text.replace(/^(#{1,6}) /gm, (_, marks: string) => `${'#'.repeat(Math.min(6, marks.length + 2))} `);
}

/** 名字后面那对括号：性别与别名，「（女；又称 清河）」。两样都没有就是空串。 */
export function cardNote(
  card: Pick<CharacterCard, 'gender' | 'aliases'>,
  opts: { hideAliases?: boolean; beforeNo?: number } = {}
): string {
  const aliases = opts.hideAliases
    ? []
    : opts.beforeNo !== undefined && Number.isFinite(opts.beforeNo)
      ? card.aliases.filter((a) => !chapterNosIn(a).some((n) => n >= opts.beforeNo!))
      : card.aliases;
  const parts = [card.gender, aliases.length > 0 ? `又称 ${aliases.join('、')}` : ''].filter(Boolean);
  return parts.length > 0 ? `（${parts.join('；')}）` : '';
}

/**
 * 角色图谱一览里的一个人：名字、性别与别名、定位，下面缩进三行身份 / 关系 / 此刻处境的开头。
 * 完整角色卡由 `characters` 层按需带（正文层）。处境不在卡上，由调用方从细纲现算（model/castState.ts）。
 */
export function renderRosterLine(card: CharacterCard, state?: CastState): string {
  const tags = card.tags.length > 0 ? `［${card.tags.join('、')}］` : '';
  const parts = [`- ${card.name}${cardNote(card)}${tags}`];
  const add = (label: string, text: string, max: number) => {
    if (text?.trim()) {
      parts.push(`  ${label}：${clipLine(text, max)}`);
    }
  };
  add('身份', card.sections.身份, 120);
  add('人物关系', card.sections.人物关系, 160);
  add('此刻处境', describeCastState(state), 80);
  return parts.join('\n');
}

/**
 * 角色卡「暗设」那一节写了什么（叙事线重做：原「未收伏笔」）。「无」也算没写：角色图谱的提示词让模型没有就写「无」，
 * 带进上下文只是一个空标题、写正文时还会白注一句「暗设没带」。
 */
export function cardHidden(card: Pick<CharacterCard, 'sections'>): string {
  const t = (card.sections[CHARACTER_HIDDEN_KEY] ?? '').trim();
  return hasContent(t) && t !== '无' ? t : '';
}

/**
 * 一份文件（@ 引用的整张角色卡）里「暗设」那一节有没有字：空的、占位的、「无」都算没有。
 * 判法同 {@link cardHidden}，只是从原文里拆（`splitLoreHidden`，以「暗设」开头的二级标题）。
 */
export function hiddenTextIn(raw: string): string {
  const t = splitLoreHidden(raw).hidden.trim();
  return hasContent(t) && t !== '无' ? t : '';
}

/**
 * 只带要点时带哪几节（`essentialOnly`）：{@link CHARACTER_ESSENTIAL_KEYS}，写正文时去掉「暗设」。明细里那句
 * 「只带身份/暗设」也照它写。此刻处境不是卡上的一节，整张、要点都带（{@link renderCharacter}）。
 */
export function essentialCardKeys(withHidden: boolean): (keyof CharacterSections)[] {
  return CHARACTER_ESSENTIAL_KEYS.filter((k) => withHidden || k !== CHARACTER_HIDDEN_KEY);
}

/**
 * 一张角色卡（`characters` 层），按切片（model/slice.ts 的 `sliceDoc`）渲染：`essentialOnly` 只带要点（{@link essentialCardKeys}，预算不足或
 * 上下文详细度「精简」）。
 *
 * - 正文阶段（`slice.mode === 'prose'`：写、接着写、重写，`brief`，续写）：底稿已应用第 N 章之前的变化，没写节名的变化在「其他变化」
 *   （只整张带）；暗设只带挂的伏笔在 N 之前收过的，放在「已揭开的暗设」（整张、要点都带）——与设定条目同一个口径（第 27 条）。
 * - 讨论、规划（`plan`）：底稿原样，「变化」原样列（只整张带），暗设全带，放在最后、标题换成 {@link LORE_HIDDEN_MARK}，逐条标揭开没有。
 *
 * `now`：此刻处境那一节（不在卡上，调用方从细纲现算，连同断档与底稿提醒），整张、要点都带；空着就不出这一节。
 */
export function renderCharacter(
  card: CharacterCard,
  essentialOnly: boolean,
  slice: Slice,
  now?: string,
  no = Infinity
): string {
  const keys: readonly string[] = essentialOnly ? CHARACTER_ESSENTIAL_KEYS.filter((k) => k !== CHARACTER_HIDDEN_KEY) : CHARACTER_BASE_KEYS;
  // 性别跟着名字走，预算再紧只带几节时也在。底稿暂扣（baseThrough ≥ N）时正文视角不带别名，防后文称号剧透。
  const header = `【${card.name}${cardNote(card, { hideAliases: slice.mode === 'prose' && slice.baseThrough !== undefined, beforeNo: slice.mode === 'prose' ? no : undefined })}】`;
  const visible = slice.base
    .filter((sec) => keys.includes(sec.key) && hasContent(sec.text))
    .map((sec) => `## ${sec.key}\n\n${sec.text.trim()}`);
  const others =
    !essentialOnly && slice.others.length > 0
      ? `## ${slice.mode === 'plan' ? CHANGES_KEY : OTHER_CHANGES_TITLE}\n\n${slice.others.map((l) => `- ${l}`).join('\n')}`
      : '';
  const state = now?.trim() ? `## ${CAST_STATE_HEADING}\n\n${now.trim()}` : '';
  const truths =
    slice.mode === 'prose'
      ? slice.revealed.length > 0
        ? `## ${REVEALED_TITLE}\n\n${slice.revealed.map((r) => `- ${describeRevealed(r)}`).join('\n')}`
        : ''
      : [...slice.revealed, ...slice.hidden].length > 0
        ? `## ${LORE_HIDDEN_MARK}\n\n${[...slice.revealed, ...slice.hidden].map((r) => `- ${describeHiddenForPlan(r)}`).join('\n')}`
        : '';
  const body = [...visible, others, state, truths].filter(Boolean).join('\n\n');
  return `${header}\n${body || (slice.baseThrough !== undefined ? '（底稿待查，暂不放出）' : '（暂无设定）')}`;
}

/** 正文阶段这张卡切片后的明面文字（底稿、其他变化、已揭开的暗设）：设定关键词命中扫它（暗设里的词不会把条目牵进来）。 */
export function cardVisibleText(card: CharacterCard, slice: Slice, no = Infinity): string {
  return renderCharacter(card, false, slice, undefined, no);
}

/** 角色卡带进上下文时，现算的处境那一节的标题。 */
export const CAST_STATE_HEADING = '此刻处境';

/** 按字符数取结尾，并对齐到段落边界。 */
export function tailByChars(text: string, chars: number): string {
  if (text.length <= chars) {
    return text;
  }
  let slice = text.slice(-chars);
  const br = slice.indexOf('\n');
  if (br !== -1 && br < chars * 0.25) {
    slice = slice.slice(br + 1);
  }
  return `……（前略）\n\n${slice.trimStart()}`;
}

/** 续写时带已写正文的最后多少字（AI-Novel-Writer 的 `CONTINUE_PROMPT_MAX_CHARS`）。 */
export const CONTINUE_TAIL_CHARS = 1600;

/**
 * 已写正文的最后 {@link CONTINUE_TAIL_CHARS} 字，开头对齐到段落边界。
 *
 * 与 {@link tailByChars} 的差别是**不加「（前略）」**：这一段是要让模型从末尾接着写的，
 * 开头多一行说明，模型会以为那也是正文的一部分、跟着学。
 */
export function continuationTail(text: string, max = CONTINUE_TAIL_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) {
    return trimmed;
  }
  const slice = trimmed.slice(-max);
  const br = slice.indexOf('\n');
  return (br !== -1 && br < max * 0.25 ? slice.slice(br + 1) : slice).trimStart();
}

export function isPlaceholder(text: string): boolean {
  return /尚未生成|（待补充）/.test(text) && text.replace(/[#\s（）()]/g, '').length < 80;
}

export const ATTACHMENT_NOTE: Record<Attachment['kind'], string> = {
  selection: '编辑器选中片段',
  file: '整文件引用',
  chapter: '章节原文引用',
  character: '角色卡引用',
  lore: '设定条目引用',
  summary: '摘要引用',
  annotations: '批注（带标记的全文）',
};

/** 选区使用快照，整文件引用每次读取最新内容。 */
export async function resolveAttachment(project: NovelProject, att: Attachment): Promise<string> {
  if (att.text !== undefined) {
    return att.text;
  }
  if (!att.relPath) {
    return '';
  }
  const abs = project.pathOf(att.relPath);
  if (!(await exists(abs))) {
    return '';
  }
  try {
    return (await readText(abs)).trim();
  } catch {
    return '';
  }
}

/** 主角（标签里有「主角」「主要人物」或 main）：角色卡层始终带，规划时角色图谱也始终给一段。 */
export function isLeadCard(card: Pick<CharacterCard, 'tags'>): boolean {
  return card.tags.some((t) => /主角|主要人物|main/i.test(t));
}

/** 返回命中的关键词，未命中返回 undefined。 */
export function matchesKeywords(text: string, keywords: string[]): string | undefined {
  const haystack = text.toLowerCase();
  for (const kw of keywords) {
    const needle = kw.trim().toLowerCase();
    if (needle.length >= 2 && haystack.includes(needle)) {
      return kw.trim();
    }
  }
  return undefined;
}
