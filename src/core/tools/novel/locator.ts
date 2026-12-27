/**
 * 对象名（`target`）→ 磁盘路径：MCP 工具寻址的**唯一入口**（设计稿 docs/design/specs/2026-12-12-mcp-domain-abstraction-design.md
 * 第 3、4、9 节）。`locator` 之于寻址，等同 `Workspace` 之于写盘：外部 agent 只说「第 12 章」「林默这张卡」，元数据目录名、
 * 分卷子目录、前导零、细纲镜像正文这些结构知识只在这里换算一次；落盘仍 100% 经 `Workspace`（第 7 条）。
 *
 * 三步，各管一件事：
 *
 * 1. {@link parseTarget}：零 I/O、不要 project。认写法（全角冒号、前导零、`#小节` 归一、自由写法给出规范写法）。
 * 2. {@link resolveForRead}：读盘认名字与歧义（同号多份、孤儿细纲、别名、跨分类重名）。**歧义不猜**（设计稿 3.3）：报错列候选。
 * 3. {@link resolveForWrite}：在读的认法上叠加写入规则——新建只认对象名、新建落点（镜像另一侧、分卷 `volume`、跟上一章）、
 *    名字能不能进文件名。是否「已存在就不许 create」不在这里判：那是网关守卫与写入规则（writeRules）的事，所以签名里没有 mode。
 *
 * 反方向（路径 → 对象名）的 `formatTarget` / `describeTarget` 在 workspace 层（views 也要用），这里重新导出。
 * 小节与字段表 {@link SECTIONS_OF} / {@link FIELDS_OF} / {@link MACHINE_FIELDS} 全工程只有这一份：parse 校验 `#小节`、
 * 写入按它定插入顺序、搜索按 {@link TargetKind} 限定种类。
 *
 * 错误一律**返回** {@link TargetError}，绝不抛（第 1 条）：agent 的入参什么样都有，抛出去只会变成一条看不懂的工具失败。
 */
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { formatTarget, kindOfPath, nameShapeProblem, normalizeRel } from '../../workspace';
import type { ArtifactKind, NameShapeProblem, PathKind, TargetIndex } from '../../workspace';
import { NOVEL_DIR, type NovelProject, type VolumeLayout, type VolumeSlot } from '../../model/project';
import { CHANGES_KEY, CHARACTER_SECTION_KEYS } from '../../model/types';
import type { Chapter, CharacterCard, LoreEntry } from '../../model/types';
import { BLUEPRINT_LIMITS, PLOT_SECTION_KEYS, PLOT_TIME_KEY, plotFileName } from '../../model/plotFile';
import type { Plot } from '../../model/plotFile';
import { LORE_BODY_KEYS, LORE_HIDDEN_KEY, LORE_LINE_LIMITS, PLOT_LORE_KEY, normalizeLoreName } from '../../model/loreFile';
import { PLOT_THREADS_KEY } from '../../model/plotThreads';
import {
  THREAD_SECTION_KEYS,
  UNFILED_NAME,
  isUnfiledName,
  nameProblem,
  threadFileName,
  threadKey,
  threadSectionOf,
} from '../../model/threadFile';
import { CONFIG_SECTION_KEYS, PREMISE_SECTION_KEYS } from '../../model/settingFile';
import { REVIEW_DOC_LABEL, REVIEW_SECTION_KEYS } from '../../model/reviewFile';
import { isCandidateTarget } from '../../model/candidate';
import { chapterFileName } from '../../model/chapterFile';
import { SETTING_DOC_LABEL, isFallbackChapterTitle } from '../../model/pipeline';
import { parseNumber } from '../../model/timelineFile';
import { isIgnoredDir, sanitizeFileName } from '../../model/fs';
import { exactSectionMatch, normalizeSectionKey, type SectionMatch } from '../../model/markdown';
import { describePath } from './naming';

export { describeTarget, formatTarget } from '../../workspace';
export type { TargetIndex } from '../../workspace';

// ---------------------------------------------------------------- 类型

/** 对象种类。`file` = 对象以外的工程文件，只出现在路径兜底里。 */
export type TargetKind =
  | 'config'
  | 'premise'
  | 'style'
  | 'review'
  | 'global'
  | 'chapter'
  | 'plot'
  | 'character'
  | 'lore'
  | 'thread'
  | 'file';

/** 书里的十类对象（新建只认这十类，设计稿 6.4）。 */
export type ObjectKind = Exclude<TargetKind, 'file'>;

export const OBJECT_KINDS: readonly ObjectKind[] = [
  'config',
  'premise',
  'style',
  'review',
  'global',
  'chapter',
  'plot',
  'character',
  'lore',
  'thread',
];

export interface TargetError {
  error: string;
  /** 歧义时的候选（对象名或路径），原样可以再交给工具。 */
  candidates?: string[];
}

export function isTargetError(x: unknown): x is TargetError {
  return typeof x === 'object' && x !== null && typeof (x as { error?: unknown }).error === 'string';
}

export interface ParsedTarget {
  kind: TargetKind;
  /** chapter / plot 的章号（前导零、全角数字已归一）。 */
  no?: number;
  /** character / lore / thread 的名字：lore 可带分类 `势力/黑雾`，character 可以是子目录里的 slug `主角/林昭`。各段已 trim。 */
  name?: string;
  /** 规范小节名或白名单字段名（已对过 {@link SECTIONS_OF} / {@link FIELDS_OF}，换成了规范写法）。 */
  section?: string;
  /** `section` 是 frontmatter 字段。 */
  field?: boolean;
  /** `#48` 形式的行号锚（搜索命中 `chapter:12#48` 原样交回来）。只有 read 认，见 {@link resolveForWrite}。 */
  line?: number;
  /** kind 为 `file`：规范化后的工程相对路径（还没映射旧元数据目录，那要 project）。 */
  path?: string;
  /** 规范对象名，不含 `#…`；`file` 时就是 path。 */
  canonical: string;
  /** 调用方给的原样。 */
  raw: string;
}

export interface ResolvedTarget {
  kind: TargetKind;
  /** `kindOfPath` 的种类：search 按它排除草稿，annotations 按它判能不能批注。新建时是落点的种类。 */
  artifact: ArtifactKind;
  no?: number;
  /** character：卡的 name；lore：title；thread：线名（文件名词干）。用路径点名时只有 slug / 词干，不读文件。 */
  name?: string;
  /** character / lore：相对各自目录、去掉 `.md` 的 slug。 */
  slug?: string;
  section?: string;
  field?: boolean;
  line?: number;
  /** 工程相对路径（正斜杠）；新建时是将要落盘的路径。 */
  relPath: string;
  /** 对象名；同号多份、孤儿、名字里带 `#` `:` 的退回 relPath（{@link formatTarget}）。 */
  canonical: string;
  /** 给人看的名字：`第 12 章`、`第 12 章的细纲「状态变更」一节`、`角色卡 林默` ……（{@link labelOfParsed} 同一套措辞）。 */
  label: string;
  exists: boolean;
  /** 要写进回执的说明：孤儿细纲、沿用镜像文件名、读时命中了别名或关键词、title 没用上等。 */
  notes: string[];
}

// ---------------------------------------------------------------- 小节与字段（全工程唯一一份）

/**
 * 各类对象认得的小节，**按标准顺序**（`model/markdown.ts` 的 `spliceSection` 按这个顺序把新节插到该在的位置）。
 * 以 model 层常量为准，这里只拼起来；文风指南、全文大纲不分小节（设计稿 9.2 第 5 条），正文没有小节。
 * 审核指南的两节是原生小节（`review#逻辑审核`），节外与节里的 `###` 子标题是作者的自由文本。
 */
export const SECTIONS_OF: Readonly<Record<ObjectKind, readonly string[]>> = {
  config: CONFIG_SECTION_KEYS,
  premise: PREMISE_SECTION_KEYS,
  style: [],
  review: REVIEW_SECTION_KEYS,
  global: [],
  chapter: [],
  // 七节之后依次是 设定 / 叙事线 / 故事时间，与 renderPlotFile 的顺序一致。
  plot: [...PLOT_SECTION_KEYS, PLOT_LORE_KEY, PLOT_THREADS_KEY, PLOT_TIME_KEY],
  character: CHARACTER_SECTION_KEYS,
  lore: [...LORE_BODY_KEYS, CHANGES_KEY, LORE_HIDDEN_KEY],
  thread: THREAD_SECTION_KEYS,
};

/** `thread:未归属的伏笔` 只有这一节，也没有字段（`parseUnfiledFile`）。 */
export const UNFILED_SECTIONS: readonly string[] = ['伏笔'];

/**
 * agent 可写的 frontmatter 字段。`name` / `title` 不在里面：名字由对象名决定，只在新建时生成。
 * config 的九项见设计稿 9.2 第 4 条；`paragraphStyle` / `breakOnPeriod` 另列（{@link EDITOR_FIELDS}）。
 */
export const FIELDS_OF: Readonly<Record<ObjectKind, readonly string[]>> = {
  config: ['genre', 'subGenre', 'audience', 'structure', 'pov', 'totalChapters', 'wordsPerChapter', 'calendar', 'start'],
  premise: [],
  style: [],
  review: [],
  global: [],
  chapter: [],
  plot: ['targetWords'],
  character: ['aliases', 'gender', 'tags', 'baseThrough', 'archived'],
  lore: ['keywords', 'brief', 'alwaysInclude', 'baseThrough', 'archived'],
  thread: ['kind'],
};

/**
 * 机器字段：由 Novelwarden 维护，agent 不能单独读写，整份覆盖时也不许经 content 改（伪造 `sourceHash` 等于伪造同步）。
 * 设计稿 3.5 的九项之外：`no`（文件名是身份）、`generatedBy`、`origin`（线是计划还是正文里长出来的）、`status` /
 * `preflightOk` / `factCheckOk`（作者的放行记号）、`through`（全文大纲覆盖到第几章）。
 */
export const MACHINE_FIELDS: readonly string[] = [
  'sourceHash',
  'writtenFrom',
  'upstreamHash',
  'threadsPending',
  'cast',
  'updatedThrough',
  'bodyHash',
  'appearsIn',
  'firstAppear',
  'lastSeen',
  'no',
  'generatedBy',
  'origin',
  'status',
  'preflightOk',
  'factCheckOk',
  'through',
];

/** 编辑器的排版偏好（小说配置里），由工程页的开关维护（`setConfigParagraphStyle` 等）；agent 不写，整份覆盖时也要原样留着。 */
export const EDITOR_FIELDS: readonly string[] = ['paragraphStyle', 'breakOnPeriod'];

/** 这个对象认得的小节（`thread:未归属的伏笔` 只有「伏笔」）。 */
export function sectionsOf(kind: ObjectKind, name?: string): readonly string[] {
  return kind === 'thread' && name !== undefined && isUnfiledName(name) ? UNFILED_SECTIONS : SECTIONS_OF[kind];
}

/** 这个对象可写的字段（`thread:未归属的伏笔` 没有）。 */
export function fieldsOf(kind: ObjectKind, name?: string): readonly string[] {
  return kind === 'thread' && name !== undefined && isUnfiledName(name) ? [] : FIELDS_OF[kind];
}

/**
 * 认文件里哪个标题是哪一节，交给 `model/markdown.ts` 的 `sectionSpan` / `spliceSection` / `appendToSection`。
 * 设定条目的「暗设」按前缀认（`## 暗设（未揭示）` 也算，与 `loreFile.ts` 拆暗设同一个口径）；线文件认别名「作者意图」
 * （`threadSectionOf`，与解析线文件同一张表）；其余归一后相等。parse 校验 `#小节` 也用它，read 与 write 认的是同一节。
 */
export function sectionMatchOf(kind: ObjectKind): SectionMatch {
  if (kind === 'lore') {
    return (key, heading) =>
      key === LORE_HIDDEN_KEY
        ? normalizeSectionKey(heading).startsWith(normalizeSectionKey(LORE_HIDDEN_KEY))
        : exactSectionMatch(key, heading);
  }
  if (kind === 'thread') {
    return (key, heading) => threadSectionOf(heading) === key;
  }
  return exactSectionMatch;
}

// ---------------------------------------------------------------- parseTarget（零 I/O）

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const DOC_RE = /^(config|premise|style|review|global)\s*(?:#([\s\S]*))?$/i;
const OBJECT_RE = /^(chapter|plot|character|lore|thread)\s*[:：]\s*([\s\S]*)$/i;
/** 章号上限：文件名前缀 1–5 位（`parseChapterFileName` / `parsePlotFileName`）。 */
const MAX_CHAPTER_NO = 99999;

const CHEATSHEET =
  '对象名：config / premise / style / review / global / chapter:N / plot:N / character:名 / lore:[分类/]名 / thread:名，可带 #小节；' +
  '读、搜、批注、改已存在的文件时也可以给工程内相对路径。';
const TARGET_REQUIRED = 'target 是必填的：写对象名，如 chapter:12、plot:12、character:林默、lore:势力/黑雾、thread:主线、config。';

const NAME_WORD: Record<'character' | 'lore' | 'thread', { word: string; example: string }> = {
  character: { word: '角色名', example: 'character:林默' },
  lore: { word: '设定名', example: 'lore:势力/黑雾' },
  thread: { word: '线名', example: 'thread:主线' },
};

/** 中文种类名（`角色:林默`）→ 规范种类。长的写在前面，正则按顺序认。 */
const CN_KIND: ReadonlyArray<[string, ObjectKind]> = [
  ['角色卡', 'character'],
  ['角色', 'character'],
  ['人物', 'character'],
  ['正文', 'chapter'],
  ['章', 'chapter'],
  ['细纲', 'plot'],
  ['设定', 'lore'],
  ['叙事线', 'thread'],
  ['线', 'thread'],
  ['小说配置', 'config'],
  ['配置', 'config'],
  ['全书走向', 'premise'],
  ['走向', 'premise'],
  ['文风', 'style'],
  ['审核指南', 'review'],
  ['审核', 'review'],
  ['全文大纲', 'global'],
  ['大纲', 'global'],
];
const CN_KIND_RE = new RegExp(`^(${CN_KIND.map(([w]) => w).join('|')})\\s*[:：]\\s*([\\s\\S]*)$`, 'u');

const fail = (error: string, candidates?: readonly string[]): TargetError =>
  candidates && candidates.length > 0 ? { error, candidates: [...candidates] } : { error };

/** 全角数字转半角。只对章号、行号用：名字里的全角字符是作者的字，不能动。 */
function asciiNumber(s: string): string {
  return s.normalize('NFKC');
}

/**
 * 认 target 的写法。零 I/O，不要 project：write/edit 的 `intent()`（确认框标题）在动手前就要用它。
 *
 * 顺序：对象名 → 常见的自由写法（`第12章`、`12`、`ch12`、`角色:林默`，给出规范写法）→ 路径（含 `/`、`\`、以 `.` 开头或像带扩展名，
 * 整串都算路径、不切 `#`：名字含 `#` 的文件只能这样点名）→ 通用速查。
 */
export function parseTarget(raw: unknown): ParsedTarget | TargetError {
  if (typeof raw !== 'string' || !raw.trim()) {
    return fail(TARGET_REQUIRED);
  }
  const s = raw.trim();
  if (CONTROL_RE.test(s)) {
    return fail('target 里有控制字符，删掉再试。');
  }
  const doc = DOC_RE.exec(s);
  const docKind = doc ? DOC_KINDS.find((k) => k === doc[1].toLowerCase()) : undefined;
  if (doc && docKind) {
    return withSection({ kind: docKind, canonical: docKind, raw }, doc[2]);
  }
  const obj = OBJECT_RE.exec(s);
  const objKind = obj ? ADDRESSED_KINDS.find((k) => k === obj[1].toLowerCase()) : undefined;
  if (obj && objKind) {
    const rest = obj[2];
    const at = rest.indexOf('#');
    const body = (at < 0 ? rest : rest.slice(0, at)).trim();
    const base = objKind === 'chapter' || objKind === 'plot' ? parseNo(objKind, body) : parseName(objKind, body);
    if (isTargetError(base)) {
      return base;
    }
    return withSection({ ...base, raw }, at < 0 ? undefined : rest.slice(at + 1));
  }
  if (isCandidateTarget(s)) {
    return fail('章节候选稿 candidate:编号@版本 只有 candidate、read、edit、write 与 check（target）认。');
  }
  const hint = freeFormHint(s);
  if (hint) {
    return fail(hint);
  }
  if (/[/\\]/.test(s) || s.startsWith('.') || /\.[A-Za-z0-9]{1,10}$/.test(s)) {
    const rel = normalizeRel(s);
    if (rel === undefined) {
      return fail('只认工程内相对路径：不要绝对路径、盘符或 ../。');
    }
    return { kind: 'file', path: rel, canonical: rel, raw };
  }
  return fail(`认不出「${s}」。${CHEATSHEET}`);
}

/** 基础文档：一本书一份、不带名字的固定文件。不存在时读不报错（`exists:false`），新建按对象名。 */
export type DocKind = 'config' | 'premise' | 'style' | 'review' | 'global';
type NumberedKind = 'chapter' | 'plot';
type NamedKind = 'character' | 'lore' | 'thread';
export const DOC_KINDS: readonly DocKind[] = ['config', 'premise', 'style', 'review', 'global'];

export function isDocKind(kind: TargetKind): kind is DocKind {
  return (DOC_KINDS as readonly TargetKind[]).includes(kind);
}
const ADDRESSED_KINDS: readonly (NumberedKind | NamedKind)[] = ['chapter', 'plot', 'character', 'lore', 'thread'];

/** 认出种类、还没挂小节的那一半。 */
type ParsedBase = Omit<ParsedTarget, 'raw' | 'kind'> & { kind: ObjectKind };

function parseNo(kind: NumberedKind, body: string): ParsedBase | TargetError {
  if (!body) {
    return fail(`${kind}: 后面要写章号，如 ${kind}:12。`);
  }
  const s = asciiNumber(body);
  if (/^\d+$/.test(s)) {
    const no = Number(s);
    if (no > MAX_CHAPTER_NO) {
      return fail('章号最多 5 位（文件名前缀规则）。');
    }
    // 第 0 章：`000-楔子.txt` 是正文认得的序章（parseChapterFileName），细纲却不认 0 号（parsePlotFileName）。
    // 所以 chapter:0 能点名已有的序章，plot:0 没有对应的东西（设计稿 9.2 第 2 条）。
    if (kind === 'plot' && no === 0) {
      return fail('第 0 章（序章文件 000-…）没有细纲。');
    }
    return { kind, no, canonical: `${kind}:${no}` };
  }
  const titled = /^(\d+)[-_.\s]*[^\d\-_.\s]/u.exec(s);
  if (titled) {
    return fail(`章号后面不跟标题：写 ${kind}:${Number(titled[1])}；新建时标题用 title 参数。`);
  }
  const n = parseNumber(s);
  return fail(
    n !== undefined && Number.isInteger(n) && n >= 0
      ? `章号只写阿拉伯数字：写 ${kind}:${n}。`
      : `章号只写阿拉伯数字的正整数，如 ${kind}:12。`
  );
}

const SHAPE_MESSAGE: Record<NameShapeProblem, (kind: NamedKind) => string> = {
  empty: (kind) => `${kind}: 后面要写${NAME_WORD[kind].word}，如 ${NAME_WORD[kind].example}。`,
  backslash: () => '用 / 分隔分类，不要反斜杠。',
  separator: () => '名字里有 : 或 ：的对象请用工程内相对路径点名。',
  slash: () => '叙事线不分子目录，名字里不能有 /。',
  dot: () => '名字和分类里不能有空段或 ..，也不能以 . 开头。',
};

function parseName(kind: NamedKind, body: string): ParsedBase | TargetError {
  const name = body
    .split('/')
    .map((seg) => seg.trim())
    .join('/');
  const problem = nameShapeProblem(name, { slash: kind !== 'thread' });
  if (problem) {
    return fail(SHAPE_MESSAGE[problem](kind));
  }
  return { kind, name, canonical: `${kind}:${name}` };
}

/** `#` 后面那一段：行号、小节或字段。认不出就报错并列出这个对象能用的。 */
function withSection(base: ParsedBase & { raw: string }, rawSection: string | undefined): ParsedTarget | TargetError {
  if (rawSection === undefined) {
    return base;
  }
  const sec = rawSection.trim();
  if (!sec) {
    return fail('# 后面没写小节名：去掉 #，或写成 #小节名。');
  }
  const digits = asciiNumber(sec);
  if (/^\d+$/.test(digits)) {
    const line = Number(digits);
    return line >= 1 ? { ...base, line } : fail('行号从 1 开始。');
  }
  const kind = base.kind;
  if (kind === 'chapter') {
    return fail('正文没有小节：去掉 #…；要读某一段用 read 的 offset，要改一段用 edit。');
  }
  if (kind === 'style' || kind === 'global') {
    return fail(`${objectLabel(kind)}不分小节，整份读写。`);
  }
  const sections = sectionsOf(kind, base.name);
  const fields = fieldsOf(kind, base.name);
  const match = sectionMatchOf(kind);
  const section = sections.find((key) => match(key, sec));
  if (section) {
    return { ...base, section };
  }
  const lower = sec.toLowerCase();
  const field = fields.find((f) => f.toLowerCase() === lower);
  if (field) {
    return { ...base, section: field, field: true };
  }
  const machine = MACHINE_FIELDS.find((f) => f.toLowerCase() === lower);
  if (machine) {
    return fail(`${machine} 是机器字段，由 Novelwarden 维护，不能单独读写（read 整个对象能看到它）。`);
  }
  const editor = EDITOR_FIELDS.find((f) => f.toLowerCase() === lower);
  if (editor) {
    return fail(`${editor} 是编辑器的排版偏好，由工程页的开关维护，不能经这里改。`);
  }
  if (lower === 'name' || lower === 'title') {
    return fail(`${sec} 就是文件名，改名用 rename。`);
  }
  const fieldText = fields.length > 0 ? `；可写字段：${fields.join('、')}` : '';
  const plotText = kind === 'plot' ? '细纲不许加自定义小节（同步会抹掉）。' : '';
  return fail(`${base.canonical} 没有「${sec}」这一节。可用的小节：${sections.join('、')}${fieldText}。${plotText}`);
}

/** 常见的自由写法：认得出意思就给出规范写法，不替 agent 猜着办。 */
function freeFormHint(s: string): string | undefined {
  const free = /^第\s*([0-9０-９零〇一二两三四五六七八九十百千]+)\s*章\s*(?:的?细纲)?$/u.exec(s);
  const digits = /^[0-9０-９]+$/u.test(s) ? s : undefined;
  if (free || digits) {
    const n = parseNumber(free ? free[1] : s);
    const no = n === undefined ? 'N' : String(n);
    return `不认「${s}」这种写法：正文写 chapter:${no}，细纲写 plot:${no}。`;
  }
  const ch = /^(?:ch|chapter)\s*([0-9０-９]+)$/iu.exec(s);
  if (ch) {
    return `写成 chapter:${Number(asciiNumber(ch[1]))}。`;
  }
  const cn = CN_KIND_RE.exec(s);
  if (cn) {
    const kind = CN_KIND.find(([w]) => w === cn[1])?.[1];
    if (!kind) {
      return undefined;
    }
    const rest = cn[2].trim();
    let suggestion: string;
    if (kind === 'chapter' || kind === 'plot') {
      const n = parseNumber(rest);
      suggestion = `${kind}:${n === undefined ? rest || 'N' : n}`;
    } else if (kind === 'character' || kind === 'lore' || kind === 'thread') {
      suggestion = `${kind}:${rest || '名'}`;
    } else {
      suggestion = kind;
    }
    return `不认「${s}」：写 ${suggestion}。`;
  }
  return undefined;
}

// ---------------------------------------------------------------- 给人看的名字

/** 对象本身的名字，措辞与 `naming.describeForReview` 一致（第 12 章 / 第 12 章的细纲 / 小说配置 ……）。 */
function objectLabel(kind: ObjectKind, no?: number, name?: string): string {
  switch (kind) {
    case 'config':
      return SETTING_DOC_LABEL.config;
    case 'premise':
      return SETTING_DOC_LABEL.premise;
    case 'style':
      return '文风指南';
    case 'review':
      return REVIEW_DOC_LABEL;
    case 'global':
      return '全文大纲';
    case 'chapter':
      return `第 ${no ?? '?'} 章`;
    case 'plot':
      return `第 ${no ?? '?'} 章的细纲`;
    case 'character':
      return `角色卡 ${name ?? ''}`.trim();
    case 'lore':
      return `设定 ${name ?? ''}`.trim();
    case 'thread':
      return `叙事线 ${name ?? ''}`.trim();
  }
}

function withPart(base: string, p: Pick<ParsedTarget, 'section' | 'field' | 'line'>): string {
  if (p.section !== undefined) {
    return p.field ? `${base}的 ${p.section} 字段` : `${base}「${p.section}」一节`;
  }
  return p.line !== undefined ? `${base}第 ${p.line} 行起` : base;
}

/** 确认框（工具的 `intent()`）标题用。零 I/O；路径退回 `describePath`（没有 project 时就是路径本身）。 */
export function labelOfParsed(p: ParsedTarget): string {
  if (p.kind === 'file') {
    return describePath(p.path ?? p.canonical);
  }
  return withPart(objectLabel(p.kind, p.no, p.name), p);
}

// ---------------------------------------------------------------- 读盘的小工具

/** 同一轮里要反复用的章节与细纲两份列表（两者都有缓存，并发调用合并成同一次扫描）。 */
export async function loadTargetIndex(project: NovelProject): Promise<TargetIndex> {
  const [chapters, plots] = await Promise.all([project.listChapters(), project.listPlots()]);
  return { chapters, plots };
}

type Stat = 'file' | 'dir' | undefined;

async function statOf(abs: string): Promise<Stat> {
  try {
    const st = await fs.stat(abs);
    return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 旧元数据目录的兼容映射：未迁移的旧工程实际目录是 `.novelforge/` 或 `.novel/`，agent 照旧技能传了 `.novelwarden/...` 时
 * 映射到实际目录——不改磁盘，也绝不因此新建 `.novelwarden/`（第 3 条）。工程根下真有 `.novelwarden/` 时不映射。
 * `rel` 须是归一过的工程相对路径。批注退回原路径时也走这一份（annotations.ts）。
 */
export function mapLegacyMeta(project: NovelProject, rel: string): string {
  const actualDir = project.novelDirName;
  if (actualDir === NOVEL_DIR) {
    return rel;
  }
  if (rel !== NOVEL_DIR && !rel.startsWith(`${NOVEL_DIR}/`)) {
    return rel;
  }
  if (fsSync.existsSync(path.join(project.root, NOVEL_DIR))) {
    return rel;
  }
  return rel === NOVEL_DIR ? actualDir : `${actualDir}${rel.slice(NOVEL_DIR.length)}`;
}

/** 把几段拼成工程相对路径：空段（章节根配成 `.`、根下的卷）跳过。 */
function joinRel(...parts: string[]): string {
  return parts.filter((x) => x !== '').join('/');
}

const ARTIFACT_OF: Record<ObjectKind, ArtifactKind> = {
  config: 'setting',
  premise: 'setting',
  style: 'style',
  review: 'review',
  global: 'globalSummary',
  chapter: 'chapter',
  plot: 'plot',
  character: 'character',
  lore: 'lore',
  thread: 'threads',
};

/** kindOfPath 的种类 → 对象种类；对象以外的是 `file`。 */
function targetKindOf(k: PathKind): TargetKind {
  switch (k.kind) {
    case 'setting':
      return k.doc === 'premise' ? 'premise' : 'config';
    case 'style':
      return 'style';
    case 'review':
      return 'review';
    case 'globalSummary':
      return 'global';
    case 'threads':
      return 'thread';
    case 'chapter':
    case 'plot':
    case 'character':
    case 'lore':
      return k.kind;
    default:
      return 'file';
  }
}

function docPath(project: NovelProject, kind: DocKind): string {
  switch (kind) {
    case 'config':
      return project.configPath;
    case 'premise':
      return project.premisePath;
    case 'style':
      return project.stylePath;
    case 'review':
      return project.reviewPath;
    case 'global':
      return project.globalSummaryPath;
  }
}

interface Found {
  kind: TargetKind;
  relPath: string;
  canonical: string;
  exists: boolean;
  no?: number;
  name?: string;
  slug?: string;
  /** label 里用的名字（角色卡用 name，设定用 slug 带分类，叙事线用线名）。 */
  labelName?: string;
  notes?: string[];
}

function finish(p: ParsedTarget, f: Found, project?: NovelProject): ResolvedTarget {
  const base =
    f.kind === 'file' ? describePath(f.relPath, project) : objectLabel(f.kind, f.no, f.labelName ?? f.name);
  return {
    kind: f.kind,
    artifact: f.kind === 'file' ? 'other' : ARTIFACT_OF[f.kind],
    ...(f.no !== undefined ? { no: f.no } : {}),
    ...(f.name !== undefined ? { name: f.name } : {}),
    ...(f.slug !== undefined ? { slug: f.slug } : {}),
    ...(p.section !== undefined ? { section: p.section } : {}),
    ...(p.field ? { field: true } : {}),
    ...(p.line !== undefined ? { line: p.line } : {}),
    relPath: f.relPath,
    canonical: f.canonical,
    label: withPart(base, p),
    exists: f.exists,
    notes: f.notes ?? [],
  };
}

/** 设定 slug 的最后一段（名字本身）。 */
function leafOf(slug: string): string {
  return slug.slice(slug.lastIndexOf('/') + 1);
}

function stemOfFile(rel: string): string {
  return path.posix.basename(rel).replace(/\.(md|markdown)$/i, '');
}

/** 新建章的文件名词干：回落标题（「第 N 章」、空）不进文件名，其余按 `sanitizeFileName` 清洗（与 `plotPathForNewChapter` 同一个规矩）。 */
function fileStem(no: number, title: string): string {
  return isFallbackChapterTitle(no, title) ? '' : sanitizeFileName(title);
}

function range(from: number, to: number): string {
  return from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`;
}

function where(vol: string): string {
  return vol ? `「${vol}」` : '根下（未分卷）';
}

function dupChapters(no: number, chapters: readonly Chapter[], verb: string): TargetError {
  const paths = chapters.map((c) => c.relPath);
  return fail(
    `第 ${no} 章有 ${paths.length} 份正文：${paths.join('、')}。用路径点名${verb}哪一份；合并或改号请作者在工程页处理。`,
    paths
  );
}

function dupPlots(no: number, plots: readonly Plot[], verb: string): TargetError {
  const paths = plots.map((p) => p.relPath);
  return fail(
    `第 ${no} 章有 ${paths.length} 份细纲：${paths.join('、')}。用路径点名${verb}哪一份；合并或改号请作者在工程页处理。`,
    paths
  );
}

/** 同号多份正文时 plot:N 也有歧义：细纲跟着正文各有一份。候选是各份正文的镜像细纲里已经有的那几份，一份都没有就给正文。 */
function dupPlotsOfChapters(
  project: NovelProject,
  no: number,
  chapters: readonly Chapter[],
  plots: readonly Plot[],
  verb: string
): TargetError {
  const mirrors = chapters.map((c) => project.plotPathForChapter(c.relPath)).filter((m) => plots.some((p) => p.relPath === m));
  const paths = chapters.map((c) => c.relPath);
  return fail(
    `第 ${no} 章有 ${paths.length} 份正文：${paths.join('、')}，细纲跟着正文各有一份。用路径点名${verb}哪一份；合并或改号请作者在工程页处理。`,
    mirrors.length > 0 ? mirrors : paths
  );
}

function orphanNotes(no: number, orphans: readonly Plot[]): string[] {
  return orphans.map(
    (o) => `另有一份没配上正文的细纲 ${o.relPath}（正文改名前留下的），不算第 ${no} 章的；要看就用路径读，要处理请作者在工程页删掉或改名。`
  );
}

// ---------------------------------------------------------------- resolveForRead

/**
 * 读：把 target 换成一份确定的文件。不存在的基础文档（config / premise / style / review / global）与 `thread:未归属的伏笔` 不报错（`exists:false`），
 * 由工具决定怎么说；其余对象不存在、有歧义都报错。路径能换算成对象的按对象处理（`kind` 是对象种类，写入时的小节与机器字段保护
 * 照样生效），但**不改写成对象名再解析**：孤儿细纲、同号正文只能靠路径精确点名。
 */
export async function resolveForRead(project: NovelProject, p: ParsedTarget): Promise<ResolvedTarget | TargetError> {
  switch (p.kind) {
    case 'config':
    case 'premise':
    case 'style':
    case 'review':
    case 'global':
      return resolveDoc(project, p, p.kind);
    case 'chapter':
      return readChapter(project, p, p.no ?? 0);
    case 'plot':
      return readPlot(project, p, p.no ?? 0);
    case 'character':
      return readCharacter(project, p, p.name ?? '');
    case 'lore':
      return readLore(project, p, p.name ?? '');
    case 'thread':
      return resolveThread(project, p, p.name ?? '', 'read');
    case 'file':
      return resolveFile(project, p, 'read', {});
  }
}

async function resolveDoc(project: NovelProject, p: ParsedTarget, kind: DocKind): Promise<ResolvedTarget> {
  const abs = docPath(project, kind);
  return finish(p, { kind, relPath: project.relPath(abs), canonical: kind, exists: (await statOf(abs)) === 'file' });
}

async function readChapter(project: NovelProject, p: ParsedTarget, no: number): Promise<ResolvedTarget | TargetError> {
  const same = (await project.listChapters()).filter((c) => c.order === no);
  if (same.length === 0) {
    return fail(`没有第 ${no} 章正文。catalog scope=chapter 看全书有哪些章。`);
  }
  if (same.length > 1) {
    return dupChapters(no, same, '读');
  }
  return finish(p, { kind: 'chapter', no, relPath: same[0].relPath, canonical: `chapter:${no}`, exists: true });
}

async function readPlot(project: NovelProject, p: ParsedTarget, no: number): Promise<ResolvedTarget | TargetError> {
  const { chapters, plots } = await loadTargetIndex(project);
  const sameCh = chapters.filter((c) => c.order === no);
  const samePl = plots.filter((x) => x.no === no);
  if (sameCh.length > 1) {
    return dupPlotsOfChapters(project, no, sameCh, samePl, '读');
  }
  if (sameCh.length === 1) {
    // 有正文：只认正文镜像的那一份（plotFor 同一个口径），同号的其余细纲是孤儿。
    const mirror = project.plotPathForChapter(sameCh[0].relPath);
    const plot = samePl.find((x) => x.relPath === mirror);
    const orphans = samePl.filter((x) => x.relPath !== mirror);
    if (!plot) {
      const extra = orphans.map((o) => `另有一份没配上正文的细纲 ${o.relPath}（正文改名前留下的），要看就用路径读。`).join('');
      return fail(`第 ${no} 章还没有细纲。${extra}`);
    }
    return finish(p, {
      kind: 'plot',
      no,
      relPath: plot.relPath,
      canonical: `plot:${no}`,
      exists: true,
      notes: orphanNotes(no, orphans),
    });
  }
  if (samePl.length > 1) {
    return dupPlots(no, samePl, '读');
  }
  if (samePl.length === 0) {
    return fail(`没有第 ${no} 章的细纲。catalog scope=chapter 看全书有哪些章。`);
  }
  return finish(p, { kind: 'plot', no, relPath: samePl[0].relPath, canonical: `plot:${no}`, exists: true });
}

/** 一张卡的对象名：slug 换得回来就是 `character:<slug>`，换不回来（名字里带 `:` 等）是路径。 */
function cardTarget(project: NovelProject, card: CharacterCard): string {
  return formatTarget(project, card.relPath);
}

function cardFound(project: NovelProject, card: CharacterCard, notes: string[] = []): Found {
  return {
    kind: 'character',
    relPath: card.relPath,
    canonical: cardTarget(project, card),
    exists: true,
    name: card.name,
    slug: card.slug,
    labelName: card.name,
    notes,
  };
}

type CardMatch =
  | { card: CharacterCard; via: 'slug' | 'name' | 'alias' }
  | { ambiguous: CharacterCard[]; via: 'name' | 'alias' }
  | undefined;

/** 角色卡三级认法：slug 精确 → name → aliases。每一级只命中一张就停，命中多张是歧义。slug 级优先（与 formatTarget 的输出能原样换回来）。 */
function matchCard(cards: readonly CharacterCard[], name: string): CardMatch {
  const bySlug = cards.find((c) => c.slug === name);
  if (bySlug) {
    return { card: bySlug, via: 'slug' };
  }
  const byName = cards.filter((c) => c.name === name);
  if (byName.length === 1) {
    return { card: byName[0], via: 'name' };
  }
  if (byName.length > 1) {
    return { ambiguous: byName, via: 'name' };
  }
  const byAlias = cards.filter((c) => c.aliases.includes(name));
  if (byAlias.length === 1) {
    return { card: byAlias[0], via: 'alias' };
  }
  return byAlias.length > 1 ? { ambiguous: byAlias, via: 'alias' } : undefined;
}

function cardsAmbiguous(project: NovelProject, name: string, cards: readonly CharacterCard[]): TargetError {
  const names = cards.map((c) => cardTarget(project, c));
  return fail(`「${name}」对上了 ${cards.length} 张角色卡：${names.join('、')}。换成准确的名字。`, names);
}

async function readCharacter(project: NovelProject, p: ParsedTarget, name: string): Promise<ResolvedTarget | TargetError> {
  const m = matchCard(await project.listCharacters(), name);
  if (!m) {
    return fail(`没有叫「${name}」的角色卡。catalog scope=character 看全部。`);
  }
  if ('ambiguous' in m) {
    return cardsAmbiguous(project, name, m.ambiguous);
  }
  const notes = m.via === 'alias' ? [`「${name}」是 ${m.card.name} 的别名，读的是 ${cardTarget(project, m.card)}。`] : [];
  return finish(p, cardFound(project, m.card, notes));
}

function loreTarget(project: NovelProject, entry: LoreEntry): string {
  return formatTarget(project, entry.relPath);
}

function loreFound(project: NovelProject, entry: LoreEntry, notes: string[] = []): Found {
  return {
    kind: 'lore',
    relPath: entry.relPath,
    canonical: loreTarget(project, entry),
    exists: true,
    name: entry.title,
    slug: entry.slug,
    labelName: entry.slug,
    notes,
  };
}

interface LoreMatch {
  bySlug?: LoreEntry;
  byName: LoreEntry[];
  byKeyword: LoreEntry[];
  /** 不论分类、名字对得上的全部条目（新建时查「同名设定只留一条」，slug 命中时提示别的分类里还有同名的）。 */
  sameNameAnywhere: LoreEntry[];
}

/**
 * 设定三级认法：① slug 精确（`lore:势力/黑雾`、`lore:黑雾` 对根下那一条）；② 名字（`normalizeLoreName` 之后比 slug 最后一段或
 * title；带分类时只在这个分类里找）；③ 关键词（只在读时用）。
 */
function matchLore(entries: readonly LoreEntry[], name: string): LoreMatch {
  const at = name.lastIndexOf('/');
  const category = at > 0 ? name.slice(0, at) : '';
  const key = normalizeLoreName(at > 0 ? name.slice(at + 1) : name);
  const sameName = (e: LoreEntry) =>
    key !== '' && (normalizeLoreName(leafOf(e.slug)) === key || normalizeLoreName(e.title) === key);
  const pool = category ? entries.filter((e) => e.category === category) : entries;
  return {
    bySlug: entries.find((e) => e.slug === name),
    byName: pool.filter(sameName),
    byKeyword: key === '' ? [] : pool.filter((e) => e.keywords.some((k) => normalizeLoreName(k) === key)),
    sameNameAnywhere: entries.filter(sameName),
  };
}

function loreList(project: NovelProject, entries: readonly LoreEntry[]): string[] {
  return entries.map((e) => loreTarget(project, e));
}

async function readLore(project: NovelProject, p: ParsedTarget, name: string): Promise<ResolvedTarget | TargetError> {
  const m = matchLore(await project.listLore(), name);
  if (m.bySlug) {
    const hit = m.bySlug;
    const others = loreList(project, m.sameNameAnywhere.filter((e) => e !== hit));
    return finish(p, loreFound(project, hit, others.length > 0 ? [`另有同名设定 ${others.join('、')}。`] : []));
  }
  if (m.byName.length === 1) {
    return finish(p, loreFound(project, m.byName[0]));
  }
  if (m.byName.length > 1) {
    const list = loreList(project, m.byName);
    return fail(`「${name}」有 ${list.length} 条设定：${list.join('、')}。写全分类。`, list);
  }
  if (m.byKeyword.length === 1) {
    const hit = m.byKeyword[0];
    return finish(p, loreFound(project, hit, [`「${name}」是 ${loreTarget(project, hit)} 的关键词，读的是这一条。`]));
  }
  if (m.byKeyword.length > 1) {
    const list = loreList(project, m.byKeyword);
    return fail(`「${name}」是 ${list.length} 条设定的关键词：${list.join('、')}。换成正式名。`, list);
  }
  return fail(`没有叫「${name}」的设定。catalog scope=lore 看全部。`);
}

/** 叙事线：`未归属的伏笔` 是固定文件；其余先比文件名词干，再按 `threadKey` 归一比（`主 线` = `主线`），归一后撞车是歧义。 */
async function resolveThread(
  project: NovelProject,
  p: ParsedTarget,
  name: string,
  mode: 'read' | 'write'
): Promise<ResolvedTarget | TargetError> {
  const unfiledRel = project.relPath(project.unfiledPath);
  if (isUnfiledName(name)) {
    return finish(p, {
      kind: 'thread',
      relPath: unfiledRel,
      canonical: `thread:${UNFILED_NAME}`,
      exists: (await statOf(project.unfiledPath)) === 'file',
      name: UNFILED_NAME,
      labelName: UNFILED_NAME,
    });
  }
  const files = (await project.listThreadPaths()).filter((r) => r !== unfiledRel).map((rel) => ({ rel, stem: stemOfFile(rel) }));
  const exact = files.filter((f) => f.stem === name);
  const hits = exact.length > 0 ? exact : files.filter((f) => threadKey(f.stem) === threadKey(name));
  if (hits.length > 1) {
    const list = hits.map((h) => formatTarget(project, h.rel));
    return fail(`「${name}」对上了 ${hits.length} 条叙事线：${list.join('、')}。换成准确的名字。`, list);
  }
  if (hits.length === 1) {
    const hit = hits[0];
    return finish(p, {
      kind: 'thread',
      relPath: hit.rel,
      canonical: formatTarget(project, hit.rel),
      exists: true,
      name: hit.stem,
      labelName: hit.stem,
    });
  }
  if (mode === 'read') {
    return fail(`没有叫「${name}」的叙事线。catalog scope=thread 看全部。`);
  }
  const problem = nameProblem(name);
  if (problem) {
    return fail(`叙事线${problem}。`);
  }
  const clean = sanitizeFileName(name);
  if (clean !== name) {
    return fail(`线名里有不能进文件名的字符（或空白），建议写成「${clean}」。`);
  }
  const rel = joinRel(project.relPath(project.threadsDir), threadFileName(name));
  const guard = landsAs(project, rel, 'threads');
  if (guard) {
    return guard;
  }
  return finish(p, { kind: 'thread', relPath: rel, canonical: `thread:${name}`, exists: false, name, labelName: name });
}

/**
 * 用路径点名：旧元数据目录先映射；能换算成对象的按对象处理（kind 是对象种类），对象名经 `formatTarget` 换（同号、孤儿退回路径）。
 * 写的时候文件必须已存在：新建只认对象名。
 */
async function resolveFile(
  project: NovelProject,
  p: ParsedTarget,
  mode: 'read' | 'write',
  opts: { title?: string; volume?: string }
): Promise<ResolvedTarget | TargetError> {
  const rel = mapLegacyMeta(project, p.path ?? p.canonical);
  const st = await statOf(project.pathOf(rel));
  const k = kindOfPath(project, rel);
  const kind = targetKindOf(k);
  if (st === 'dir') {
    return fail(`${rel} 是目录，不是文件。catalog 看全书有什么。`);
  }
  if (mode === 'write' && k.kind === 'ledger') {
    // 履历只追加、旧行一字不动（model/ledgerFile.ts）：通用的 write / edit 能整份覆盖、改掉旧行，所以只给 ledger 工具。
    return fail('章节履历只经 ledger 工具追加（ledger append target=chapter:N），不能用 write / edit 直接写或改。');
  }
  if (st === undefined) {
    if (mode === 'read') {
      const hint = rel.includes('#') ? '路径不带 #小节，按小节读请用对象名，如 plot:12#状态变更。' : '';
      return fail(`文件不存在：${rel}。${hint}`);
    }
    const guess = formatTarget(project, rel);
    if (kind !== 'file' && guess !== rel) {
      const extra = kind === 'chapter' || kind === 'plot' ? '（分卷用 volume，标题用 title）' : '';
      return fail(`新建只认对象名：写 ${guess}${extra}。`);
    }
    return fail(
      'Novelwarden 只新建书里的对象（chapter / plot / character / lore / thread / config / premise / style / review / global），别的文件请作者自己建。'
    );
  }
  const index = kind === 'chapter' || kind === 'plot' ? await loadTargetIndex(project) : undefined;
  const canonical = formatTarget(project, rel, index);
  const found: Found = { kind, relPath: rel, canonical, exists: true, notes: [] };
  if (k.no !== undefined && (kind === 'chapter' || kind === 'plot')) {
    found.no = k.no;
  }
  if (kind === 'character' || kind === 'lore') {
    const dir = project.relPath(kind === 'character' ? project.charactersDir : project.loreDir);
    const slug = rel.slice(dir.length + 1).replace(/\.md$/i, '');
    found.slug = slug;
    found.name = kind === 'character' ? leafOf(slug) : slug;
    found.labelName = slug;
  }
  if (kind === 'thread') {
    found.name = rel === project.relPath(project.unfiledPath) ? UNFILED_NAME : stemOfFile(rel);
    found.labelName = found.name;
  }
  if (mode === 'write') {
    const extra = existingWriteRules(project, kind, found.no, rel, opts);
    if (isTargetError(extra)) {
      return extra;
    }
    found.notes = extra;
  }
  return finish(p, found, project);
}

// ---------------------------------------------------------------- resolveForWrite

/**
 * 写：在读的认法上叠加写入规则。
 *
 * - 路径：文件必须已存在（新建只认对象名，设计稿 3.2）；能换算成对象的照对象处理，保护不会因为用路径点名就绕过去。
 * - chapter / plot 新建：另一侧在就镜像它（第 8 条：正文与细纲同目录同名）；否则 `volume` 定卷（{@link landingForVolume}），
 *   不给就跟上一章（`subdirForNewChapter`）。落点算出来再经 `kindOfPath` 回验一次：撞上草稿、元数据目录、被当成笔记的标题都拦下。
 * - 角色卡、设定、叙事线新建：名字必须 `sanitizeFileName(名) === 名`，这样「对象名 = 文件名词干」恒成立、能原样换回来
 *   （设计稿 9.2 第 3 条）。别名、关键词命中不当成那张卡：写错对象比报错代价大。
 * - `title` / `volume` 只对 chapter / plot 有意义，用在别的对象上报错，不静默忽略；目标已存在时 title 写进 notes 说没用上。
 * - 行号锚 `#48` 只有 read 认。
 */
export async function resolveForWrite(
  project: NovelProject,
  p: ParsedTarget,
  opts: { title?: string; volume?: string } = {}
): Promise<ResolvedTarget | TargetError> {
  if (p.line !== undefined) {
    return fail(`#${p.line} 是行号，只有 read 认；按小节写用 #小节名。`);
  }
  let volume: string | undefined;
  if (opts.volume !== undefined) {
    const v = checkVolume(opts.volume);
    if (isTargetError(v)) {
      return v;
    }
    volume = v;
  }
  const title = (opts.title ?? '').trim();
  if (p.kind === 'file') {
    return resolveFile(project, p, 'write', { title, volume });
  }
  if (p.kind !== 'chapter' && p.kind !== 'plot') {
    if (title) {
      return fail('title 只在新建 chapter:N / plot:N 时用。');
    }
    if (volume !== undefined) {
      return fail('volume 只用于新建 chapter:N / plot:N。');
    }
  }
  switch (p.kind) {
    case 'config':
    case 'premise':
    case 'style':
    case 'review':
    case 'global':
      return resolveDoc(project, p, p.kind);
    case 'chapter':
      return writeChapter(project, p, p.no ?? 0, title, volume);
    case 'plot':
      return writePlot(project, p, p.no ?? 0, title, volume);
    case 'character':
      return writeCharacter(project, p, p.name ?? '');
    case 'lore':
      return writeLore(project, p, p.name ?? '');
    case 'thread':
      return resolveThread(project, p, p.name ?? '', 'write');
  }
}

/**
 * 已存在的目标：`volume` 必须就是它所在的卷（volume 只管新建，挪卷是作者的事，第 25 条）；`title` 没用上，写进 notes。
 * 其余种类给了 title / volume 报错。返回要追加的 notes。
 */
function existingWriteRules(
  project: NovelProject,
  kind: TargetKind,
  no: number | undefined,
  rel: string,
  opts: { title?: string; volume?: string }
): string[] | TargetError {
  const chapterish = kind === 'chapter' || kind === 'plot';
  if (!chapterish) {
    if (opts.title) {
      return fail('title 只在新建 chapter:N / plot:N 时用。');
    }
    if (opts.volume !== undefined) {
      return fail('volume 只用于新建 chapter:N / plot:N。');
    }
    return [];
  }
  const what = kind === 'plot' ? `第 ${no ?? '?'} 章的细纲` : `第 ${no ?? '?'} 章`;
  if (opts.volume !== undefined) {
    const vol = project.volumeOf(rel) ?? '';
    if (opts.volume !== vol) {
      return fail(`${what}已经在${where(vol)}，volume 只管新建；挪卷请作者在工程页做。`);
    }
  }
  return opts.title ? [`${what}已经有了，title 没用上（改名用 rename）。`] : [];
}

/** 另一侧（正文或细纲）已经在某一卷里，新建的这一侧必须跟它一起（第 8 条）。 */
function otherSideVolume(no: number, other: '正文' | '细纲', self: '正文' | '细纲', vol: string): TargetError {
  return vol
    ? fail(`第 ${no} 章的${other}在「${vol}」，${self}必须和它在同一卷；不传 volume 即可。`)
    : fail(`第 ${no} 章的${other}不在分卷里，${self}必须和它放在一起；不传 volume 即可。`);
}

/** 新建落点的安全网：落点必须真的认成这一种（章节、细纲还要同一个章号）。 */
function landsAs(project: NovelProject, rel: string, artifact: ArtifactKind, no?: number): TargetError | undefined {
  const k = kindOfPath(project, rel);
  if (k.kind === artifact && (no === undefined || k.no === no)) {
    return undefined;
  }
  if (artifact === 'chapter' || artifact === 'plot') {
    const what = artifact === 'plot' ? `第 ${no ?? '?'} 章的细纲` : `第 ${no ?? '?'} 章`;
    return fail(
      `落点 ${rel} 认不成${what}：标题不能是「细纲」「笔记」这类词，落点也不能在草稿或元数据目录里。换个 title 或 volume。`
    );
  }
  return fail(`落点 ${rel} 不在该放的目录里，换个名字。`);
}

async function writeChapter(
  project: NovelProject,
  p: ParsedTarget,
  no: number,
  title: string,
  volume: string | undefined
): Promise<ResolvedTarget | TargetError> {
  const { chapters, plots } = await loadTargetIndex(project);
  const same = chapters.filter((c) => c.order === no);
  if (same.length > 1) {
    return dupChapters(no, same, '写');
  }
  if (same.length === 1) {
    const notes = existingWriteRules(project, 'chapter', no, same[0].relPath, { title, volume });
    if (isTargetError(notes)) {
      return notes;
    }
    return finish(p, { kind: 'chapter', no, relPath: same[0].relPath, canonical: `chapter:${no}`, exists: true, notes });
  }
  if (no === 0) {
    return fail('第 0 章只能改已有的序章文件，不能新建。');
  }
  const samePl = plots.filter((x) => x.no === no);
  if (samePl.length > 1) {
    return dupPlots(no, samePl, '照着写');
  }
  const notes: string[] = [];
  let rel: string | undefined;
  if (samePl.length === 1) {
    // 细纲已经排好：正文照它的路径反推着落（第 8 条），文件名沿用细纲的。
    const plot = samePl[0];
    const vol = project.volumeOf(plot.relPath) ?? '';
    if (volume !== undefined && volume !== vol) {
      return otherSideVolume(no, '细纲', '正文', vol);
    }
    rel = project.chapterPathForPlot(plot.relPath);
    if (rel !== undefined && title) {
      notes.push(`沿用细纲的文件名 ${path.posix.basename(rel)}，title 没用上。`);
    }
  }
  if (rel === undefined) {
    const dir =
      volume !== undefined ? landingForVolume(no, volume, await project.volumeLayout()) : await project.subdirForNewChapter(no);
    if (isTargetError(dir)) {
      return dir;
    }
    rel = joinRel(project.relPath(project.chaptersDir), dir, chapterFileName(no, fileStem(no, title)));
  }
  const guard = landsAs(project, rel, 'chapter', no);
  if (guard) {
    return guard;
  }
  return finish(p, { kind: 'chapter', no, relPath: rel, canonical: `chapter:${no}`, exists: false, notes });
}

async function writePlot(
  project: NovelProject,
  p: ParsedTarget,
  no: number,
  title: string,
  volume: string | undefined
): Promise<ResolvedTarget | TargetError> {
  const { chapters, plots } = await loadTargetIndex(project);
  const sameCh = chapters.filter((c) => c.order === no);
  const samePl = plots.filter((x) => x.no === no);
  if (sameCh.length > 1) {
    return dupPlotsOfChapters(project, no, sameCh, samePl, '写');
  }
  const existing = (plot: Plot, notes: string[] = []): ResolvedTarget | TargetError => {
    const extra = existingWriteRules(project, 'plot', no, plot.relPath, { title, volume });
    if (isTargetError(extra)) {
      return extra;
    }
    return finish(p, {
      kind: 'plot',
      no,
      relPath: plot.relPath,
      canonical: `plot:${no}`,
      exists: true,
      notes: [...extra, ...notes],
    });
  };
  let rel: string;
  const notes: string[] = [];
  if (sameCh.length === 1) {
    // 有正文：细纲就是正文的镜像（第 8 条），同号的其余细纲是孤儿，不冒认。
    const chapter = sameCh[0];
    const mirror = project.plotPathForChapter(chapter.relPath);
    const orphans = samePl.filter((x) => x.relPath !== mirror);
    const plot = samePl.find((x) => x.relPath === mirror);
    if (plot) {
      return existing(plot, orphanNotes(no, orphans));
    }
    const vol = project.volumeOf(chapter.relPath) ?? '';
    if (volume !== undefined && volume !== vol) {
      return otherSideVolume(no, '正文', '细纲', vol);
    }
    rel = mirror;
    if (title) {
      notes.push(`沿用正文的文件名 ${path.posix.basename(mirror)}，title 没用上。`);
    }
    notes.push(...orphanNotes(no, orphans));
  } else {
    if (samePl.length > 1) {
      return dupPlots(no, samePl, '写');
    }
    if (samePl.length === 1) {
      return existing(samePl[0]);
    }
    if (volume !== undefined) {
      const dir = landingForVolume(no, volume, await project.volumeLayout());
      if (isTargetError(dir)) {
        return dir;
      }
      rel = joinRel(project.relPath(project.plotsDir), dir, plotFileName(no, fileStem(no, title)));
    } else {
      rel = await project.plotPathOfNo(no, title);
    }
  }
  const guard = landsAs(project, rel, 'plot', no);
  if (guard) {
    return guard;
  }
  return finish(p, { kind: 'plot', no, relPath: rel, canonical: `plot:${no}`, exists: false, notes });
}

async function writeCharacter(project: NovelProject, p: ParsedTarget, name: string): Promise<ResolvedTarget | TargetError> {
  const m = matchCard(await project.listCharacters(), name);
  if (m && 'ambiguous' in m) {
    return cardsAmbiguous(project, name, m.ambiguous);
  }
  if (m && m.via === 'alias') {
    const canon = cardTarget(project, m.card);
    return fail(`「${name}」是 ${m.card.name} 的别名。写这张卡用 ${canon}；确实是另一个人的话，请作者先改掉那张卡的别名。`, [canon]);
  }
  if (m) {
    return finish(p, cardFound(project, m.card));
  }
  if (name.includes('/')) {
    return fail('新建的角色卡直接放在角色目录下，名字里不能有 /；分组目录请作者在工程页建。');
  }
  if ([...name].length > BLUEPRINT_LIMITS.name) {
    return fail(`角色名最多 ${BLUEPRINT_LIMITS.name} 字。`);
  }
  const clean = sanitizeFileName(name);
  if (clean !== name) {
    return fail(`名字里有不能进文件名的字符（或空白），建议写成「${clean}」。`);
  }
  const rel = joinRel(project.relPath(project.charactersDir), `${name}.md`);
  const guard = landsAs(project, rel, 'character');
  if (guard) {
    return guard;
  }
  return finish(p, {
    kind: 'character',
    relPath: rel,
    canonical: `character:${name}`,
    exists: false,
    name,
    slug: name,
    labelName: name,
  });
}

async function writeLore(project: NovelProject, p: ParsedTarget, name: string): Promise<ResolvedTarget | TargetError> {
  const m = matchLore(await project.listLore(), name);
  if (m.bySlug) {
    return finish(p, loreFound(project, m.bySlug));
  }
  if (m.byName.length === 1) {
    return finish(p, loreFound(project, m.byName[0]));
  }
  if (m.byName.length > 1) {
    const list = loreList(project, m.byName);
    return fail(`「${name}」有 ${list.length} 条设定：${list.join('、')}。写全分类。`, list);
  }
  if (m.byKeyword.length > 0) {
    const list = loreList(project, m.byKeyword);
    return fail(`「${name}」是 ${list.join('、')} 的关键词，写它用正式名。`, list);
  }
  // 带分类新建、别的分类里已有同名的：同名设定只留一条（不带分类时上面第②级已经全书找过了）。
  if (m.sameNameAnywhere.length > 0) {
    const list = loreList(project, m.sameNameAnywhere);
    return fail(`已有 ${list.join('、')}；同名设定只留一条。改它就写 ${list[0]}，换分类请作者在工程页移动。`, list);
  }
  const segments = name.split('/');
  for (const seg of segments) {
    const clean = sanitizeFileName(seg);
    if (clean !== seg) {
      return fail(`「${seg}」里有不能进文件名的字符（或空白），建议写成「${clean}」。`);
    }
  }
  const leaf = segments[segments.length - 1];
  const category = segments.slice(0, -1).join('/');
  if ([...leaf].length > LORE_LINE_LIMITS.name) {
    return fail(`设定名最多 ${LORE_LINE_LIMITS.name} 字。`);
  }
  if ([...category].length > LORE_LINE_LIMITS.category) {
    return fail(`分类最多 ${LORE_LINE_LIMITS.category} 字。`);
  }
  const rel = joinRel(project.relPath(project.loreDir), `${name}.md`);
  const guard = landsAs(project, rel, 'lore');
  if (guard) {
    return guard;
  }
  return finish(p, { kind: 'lore', relPath: rel, canonical: `lore:${name}`, exists: false, name: leaf, slug: name, labelName: name });
}

// ---------------------------------------------------------------- 分卷

/**
 * `write` 的 `volume` 参数先过这一道（零 I/O）。没给或空白是 undefined（等于没给）。
 * 卷名只能是章节根下的一级目录名：不带 `/`；扫描会跳过的名字（以 `.` 开头、`node_modules`，`isIgnoredDir`）不行；
 * 要原样能进文件名（`sanitizeFileName`：非法字符、空白、超过 60 字都不行）。
 */
export function checkVolume(raw: unknown): string | TargetError | undefined {
  if (typeof raw !== 'string' || !raw.trim()) {
    return undefined;
  }
  const v = raw.trim();
  if (CONTROL_RE.test(v) || /[/\\]/.test(v)) {
    return fail('volume 只写一级分卷目录名，不带 /。');
  }
  if (isIgnoredDir(v)) {
    return fail('这个分卷名会被扫描跳过，换一个。');
  }
  const clean = sanitizeFileName(v);
  if (clean !== v) {
    return fail(`分卷名里有不能进文件名的字符（或空白、超过 60 字），建议写成「${clean}」。`);
  }
  return v;
}

/**
 * 新建第 N 章（正文与细纲都还没有）时，`volume` 落到哪个子目录（相对章节根与 `summaries/` 的同一段）。
 *
 * 连续性（设计稿第 4 节）：新章只能进前一章或后一章所在的卷（卷里的子目录也跟着走）；开新卷（或复用作者建好的空卷，同名即复用）
 * 只能接在全书最后。否则拒——挪章节是作者的事（第 25 条），放错了 agent 挪不回来。
 *
 * 已知限制：卷名按 readdir 给的名字精确比，大小写不敏感的文件系统上 `Vol2` 与 `vol2` 会被当成两卷（落盘时由文件系统并进同一目录）。
 */
function landingForVolume(no: number, volume: string, layout: VolumeLayout): string | TargetError {
  let prev: VolumeSlot | undefined;
  let next: VolumeSlot | undefined;
  for (const s of layout.slots) {
    if (s.no < no && (!prev || s.no > prev.no)) {
      prev = s;
    }
    if (s.no > no && (!next || s.no < next.no)) {
      next = s;
    }
  }
  const volOf = (s: VolumeSlot) => s.dir.split('/')[0];
  if (prev && volOf(prev) === volume) {
    return prev.dir;
  }
  if (next && volOf(next) === volume) {
    return next.dir;
  }
  if (!next) {
    const span = layout.spans.get(volume);
    if (span) {
      const prevText = prev ? `上一章所在的${where(volOf(prev))}` : '上一章所在的卷';
      return fail(`「${volume}」里已有${range(span.from, span.to)}，第 ${no} 章接在全书最后，只能放进${prevText}，或者开新卷。`);
    }
    return volume;
  }
  const prevText = prev ? `前一章（第 ${prev.no} 章）在${where(volOf(prev))}、` : '';
  const choices = prev && volOf(prev) !== volOf(next) ? '这两处之一' : '那里';
  return fail(`第 ${no} 章的${prevText}后一章（第 ${next.no} 章）在${where(volOf(next))}，只能放进${choices}。挪章节请作者在工程页做。`);
}
