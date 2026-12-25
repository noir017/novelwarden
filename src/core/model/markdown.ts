/**
 * 轻量 Markdown 结构工具：YAML frontmatter 与「## 小节」的解析/序列化。
 *
 * 这里刻意不引入 yaml 依赖：frontmatter 只支持 `key: value` 与
 * `key: [a, b]` / `key:\n  - a\n  - b` 两种数组写法，足够角色卡使用，
 * 且解析失败时退化为忽略该行而不是抛错——作者手改文件不该让插件崩掉。
 */

export interface ParsedMarkdown {
  frontmatter: Record<string, string | string[]>;
  body: string;
}

const FM_FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const LIST_ITEM_RE = /^\s*-\s+(.*)$/;
const KV_RE = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/;

export interface FrontmatterInspection {
  /** 是否匹配到规范的 `--- ... ---` frontmatter 块。 */
  hasFence: boolean;
  /** 文件开头是 `---` 却未形成合法 frontmatter 块的原因。 */
  brokenFence?: 'inlineOpen' | 'leadingSpace' | 'unclosed';
  /** frontmatter 内既不是空行/注释、也不是键值对或合法列表项的行。 */
  invalidLines: string[];
  /** frontmatter 内行内数组以 `[` 开头却未以 `]` 闭合的行。 */
  unclosedArrays: Array<{ key: string; line: string }>;
  /** frontmatter 内按顺序解析到的原始键值对。 */
  entries: Array<{ key: string; rawValue: string; line: string }>;
  frontmatter: Record<string, string | string[]>;
  body: string;
}

export function parseMarkdown(text: string): ParsedMarkdown {
  const normalized = text.replace(/^﻿/, '');
  const match = FM_FENCE.exec(normalized);
  if (!match) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  return {
    frontmatter: parseFrontmatterRaw(match[1]).frontmatter,
    body: normalized.slice(match[0].length).trim(),
  };
}

/**
 * 复用与 {@link parseMarkdown} 同一套规则检查 frontmatter 结构，供写盘前置校验使用。
 * 读盘路径仍走容错的 `parseMarkdown`（第 1 条），这里只把被静默跳过的损坏行显式报出来。
 */
export function inspectFrontmatter(text: string): FrontmatterInspection {
  const normalized = text.replace(/^﻿/, '');
  const match = FM_FENCE.exec(normalized);
  if (!match) {
    const trimmedStart = normalized.trimStart();
    let brokenFence: FrontmatterInspection['brokenFence'];
    if (trimmedStart.startsWith('---')) {
      if (/^---[ \t]*\S/.test(trimmedStart)) {
        brokenFence = 'inlineOpen';
      } else if (normalized !== trimmedStart) {
        brokenFence = 'leadingSpace';
      } else {
        brokenFence = 'unclosed';
      }
    }
    return {
      hasFence: false,
      ...(brokenFence ? { brokenFence } : {}),
      invalidLines: [],
      unclosedArrays: [],
      entries: [],
      frontmatter: {},
      body: normalized.trim(),
    };
  }
  const parsed = parseFrontmatterRaw(match[1]);
  return {
    hasFence: true,
    ...parsed,
    body: normalized.slice(match[0].length).trim(),
  };
}

function parseFrontmatterRaw(raw: string): {
  frontmatter: Record<string, string | string[]>;
  invalidLines: string[];
  unclosedArrays: Array<{ key: string; line: string }>;
  entries: Array<{ key: string; rawValue: string; line: string }>;
} {
  const result: Record<string, string | string[]> = {};
  const invalidLines: string[] = [];
  const unclosedArrays: Array<{ key: string; line: string }> = [];
  const entries: Array<{ key: string; rawValue: string; line: string }> = [];
  const lines = raw.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) {
      continue;
    }

    // 缩进的 `- item` 归属于上一个键。
    const listItem = LIST_ITEM_RE.exec(line);
    if (listItem && currentListKey) {
      const arr = result[currentListKey];
      const value = stripQuotes(listItem[1].trim());
      if (Array.isArray(arr)) {
        arr.push(value);
      } else {
        result[currentListKey] = [value];
      }
      continue;
    }

    const kv = KV_RE.exec(line);
    if (!kv) {
      invalidLines.push(line);
      continue;
    }
    const key = kv[1];
    const rawValue = kv[2].trim();
    entries.push({ key, rawValue, line });

    if (rawValue === '') {
      // 可能是块状数组的起始，先占位为空数组。
      result[key] = [];
      currentListKey = key;
      continue;
    }

    currentListKey = null;
    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      result[key] = rawValue
        .slice(1, -1)
        .split(',')
        .map((s) => stripQuotes(s.trim()))
        .filter((s) => s.length > 0);
    } else {
      if (rawValue.startsWith('[')) {
        unclosedArrays.push({ key, line });
      }
      result[key] = stripQuotes(rawValue);
    }
  }
  return { frontmatter: result, invalidLines, unclosedArrays, entries };
}

function stripQuotes(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    // `quoteIfNeeded` 写的时候转义过引号与反斜杠，这里要还原，否则每写一次就多一层。别的转义（`\n`）不认：手写的
    // `"C:\new"` 不该读出一个换行来。
    return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1);
  }
  return s;
}

export function stringifyFrontmatter(data: Record<string, string | number | boolean | string[] | undefined>): string {
  const lines: string[] = ['---'];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map((v) => quoteIfNeeded(v)).join(', ')}]`);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      lines.push(`${key}: ${value}`);
    } else {
      lines.push(`${key}: ${quoteIfNeeded(value)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}

function quoteIfNeeded(value: string): string {
  return /[:#\[\]{},]|^\s|\s$/.test(value) ? JSON.stringify(value) : value;
}

/**
 * 只改 frontmatter 里给出的那几个键，正文与别的行一个字节都不动。
 *
 * 维护类动作（清理别名、合并重复角色卡）改的全是元数据，但作者的正文可能
 * 被手工排过版、加过自定义小节。用 `renderCharacterCard` 整卡重渲染会把这些
 * 悄悄抹平——那是「不静默覆盖」的反面。所以这里只换 `---` 之间那几行（逐键 {@link setFrontmatterField}）：
 * 作者写的 `# 注释`、认不出的行、别的键的写法都留着，后面的内容原样接回去。
 *
 * `patch` 里值为 `undefined` 的键表示**删除**该字段。原有字段的顺序保留，
 * 新字段追加在末尾。没有 frontmatter 的文件返回 undefined（调用方跳过）。
 */
export function rewriteFrontmatter(
  text: string,
  patch: Record<string, string | number | boolean | string[] | undefined>
): string | undefined {
  // BOM 要原样留着——它不属于 frontmatter，抹掉等于偷偷改了文件编码。
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const rest = bom ? text.slice(1) : text;
  const match = FM_FENCE.exec(rest);
  if (!match) {
    return undefined;
  }

  let fence = match[0];
  for (const [key, value] of Object.entries(patch)) {
    // 同一个键手写了两行时解析器认最后一行：先把前面的去掉，剩下那一行才是要换的。
    for (let rest = setFrontmatterField(fence, key, undefined); frontmatterFieldSpan(rest, key); rest = setFrontmatterField(fence, key, undefined)) {
      fence = rest;
    }
    fence = setFrontmatterField(fence, key, value);
  }
  return `${bom}${fence}${rest.slice(match[0].length)}`;
}

/**
 * 只换掉某一节（`## 小节名` 到下一个同级或更高级标题之前）的内容，其余一个字不动。
 *
 * 与 {@link rewriteFrontmatter} 同一个理由：机器只改一节时，
 * 整份重渲染会抹掉作者自加的小节与排版。小节名按 `pickSections` 同一套宽松规则认
 * （忽略空白与常见标点）；没有这一节就追加在末尾，同名两节只换第一节（定稿的老口径；要按标准位置插、
 * 要对同名两节报错的走 {@link spliceSection}）。
 */
export function replaceSection(text: string, key: string, value: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const span = spansIn(text, lines, key, exactSectionMatch)[0];
  const content = value.trim() || SECTION_PLACEHOLDER;
  if (!span) {
    const head = text.replace(/\s+$/, '');
    return `${head}${eol}${eol}## ${key}${eol}${eol}${content.split('\n').join(eol)}${eol}`;
  }
  return replaceSpan(lines, span, content.split('\n'), eol);
}

/** 删掉某一节（标题行到下一个同级或更高级标题之前），其余一个字不动。没有这一节原样返回。 */
export function removeSection(text: string, key: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const span = spansIn(text, lines, key, exactSectionMatch)[0];
  if (!span) {
    return text;
  }
  const { start, end } = span;
  let from = start;
  while (from > 0 && !lines[from - 1].trim()) {
    from--;
  }
  const out = [...lines.slice(0, from), ...(end < lines.length ? ['', ...lines.slice(end)] : [''])];
  return out.join(eol);
}

// ---------------------------------------------------------------- 按小节定位与改写
//
// MCP 按小节读写（`read plot:12#状态变更`、`write character:林默#身份`、`edit` 限定在一节里）与定稿补记共用
// 同一套「哪几行是这一节」：read 报的行号、edit 匹配的范围、write 换掉的那一段必须是同一段，否则 agent 照着
// read 的行号去改会差一截。所以认标题、算节尾都只在 {@link spansIn} 里写一次。

/**
 * 一节在文件里的位置。行号按 `text.split(/\r?\n/)` 的 0 基下标算（含 frontmatter），**下标 + 1 就是文件的真实行号**，
 * 与 `read` 的行号口径一致。
 */
export interface SectionSpan {
  /** 标题那一行。 */
  start: number;
  /** 节尾（不含）：下一个同级或更高级标题那一行；一直到文末时等于行数。 */
  end: number;
  /** 标题级别，2 或 3。 */
  level: number;
  /** 标题文字：去掉 `#`、首尾空白与末尾的冒号，原样大小写。 */
  heading: string;
}

/**
 * 认小节标题：`key` 是要找的小节名，`heading` 是文件里的标题文字（{@link SectionSpan.heading}）。
 * 大多数小节用 {@link exactSectionMatch}；设定条目的「暗设」按前缀认（`## 暗设（未揭示）`）、叙事线的「意图」认别名，
 * 由调用方给（tools/novel/locator.ts 的 `sectionMatchOf`）。
 */
export type SectionMatch = (key: string, heading: string) => boolean;

/** 小节名归一：去掉空白与常见标点、转小写（「语言 习惯」=「语言习惯」）。`pickSections` 与按小节改写共用。 */
export function normalizeSectionKey(s: string): string {
  return s.replace(/[\s·・、,，.。:：/-]/g, '').toLowerCase();
}

/** 缺省的认法：归一之后相等（与 {@link pickSections}、{@link replaceSection} 同一套）。 */
export const exactSectionMatch: SectionMatch = (key, heading) => normalizeSectionKey(heading) === normalizeSectionKey(key);

const SECTION_HEADING = /^(#{2,3})\s+(.+?)\s*$/;
const ANY_HEADING_AT_MOST_3 = /^(#{1,3})\s+/;

/** frontmatter 之后的第一行（0 基）。没有 frontmatter 是 0。 */
function bodyStartLine(text: string): number {
  const match = FM_FENCE.exec(text.replace(/^﻿/, ''));
  if (!match) {
    return 0;
  }
  const newlines = (match[0].match(/\n/g) ?? []).length;
  return match[0].endsWith('\n') ? newlines : newlines + 1;
}

/** 第 i 行如果是 `##` / `###` 标题，给出级别与标题文字。第一行的 BOM 不算进标题。 */
function headingAt(lines: readonly string[], i: number): { level: number; heading: string } | undefined {
  const line = i === 0 ? lines[0].replace(/^﻿/, '') : lines[i];
  const m = SECTION_HEADING.exec(line);
  return m ? { level: m[1].length, heading: m[2].replace(/[:：]\s*$/, '') } : undefined;
}

/** 节尾：从 start 往下找第一个同级或更高级（`#` 到 level 个 `#`）的标题。 */
function sectionEnd(lines: readonly string[], start: number, level: number): number {
  let end = start + 1;
  while (end < lines.length) {
    const h = ANY_HEADING_AT_MOST_3.exec(lines[end]);
    if (h && h[1].length <= level) {
      break;
    }
    end++;
  }
  return end;
}

/**
 * 唯一的「找小节」：frontmatter 里的行不算（YAML 注释 `## x` 不是小节），按文件顺序给出所有对得上的节。
 * `lines` 必须是 `text.split(/\r?\n/)`。
 */
function spansIn(text: string, lines: readonly string[], key: string, match: SectionMatch): SectionSpan[] {
  const out: SectionSpan[] = [];
  for (let i = bodyStartLine(text); i < lines.length; i++) {
    const h = headingAt(lines, i);
    if (h && match(key, h.heading)) {
      out.push({ start: i, end: sectionEnd(lines, i, h.level), level: h.level, heading: h.heading });
    }
  }
  return out;
}

/** 文件里所有叫这个名字的节（按出现顺序）。一节都没有是空数组。 */
export function sectionSpans(text: string, key: string, match: SectionMatch = exactSectionMatch): SectionSpan[] {
  return spansIn(text, text.split(/\r?\n/), key, match);
}

/**
 * 这一节在哪。没有是 undefined；**同名的节出现了两次返回 `'dup'`**——歧义不猜（设计稿 3.3），
 * 由调用方请作者先合并，而不是挑一节去改、让另一节悄悄留着旧内容。
 */
export function sectionSpan(text: string, key: string, match: SectionMatch = exactSectionMatch): SectionSpan | 'dup' | undefined {
  const spans = sectionSpans(text, key, match);
  return spans.length > 1 ? 'dup' : spans[0];
}

/**
 * 把 span 那一节的正文换成 contentLines（标题行原样留着）。节后还有内容时与下一节隔一个空行；
 * 一直到文末时去掉尾部空白、只留一个换行。{@link replaceSection} 与 {@link spliceSection} 共用。
 */
function replaceSpan(lines: readonly string[], span: SectionSpan, contentLines: readonly string[], eol: string): string {
  const { start, end } = span;
  const replaced = [lines[start], '', ...contentLines, ...(end < lines.length ? [''] : [])];
  const joined = [...lines.slice(0, start), ...replaced, ...lines.slice(end)].join(eol);
  return end < lines.length ? joined : `${joined.replace(/\s+$/, '')}${eol}`;
}

/** BOM 不属于正文：改写前摘下、改完原样接回去（{@link rewriteFrontmatter} 同一个理由）。 */
function splitBom(text: string): { bom: string; rest: string } {
  return text.startsWith('﻿') ? { bom: '﻿', rest: text.slice(1) } : { bom: '', rest: text };
}

/** 新节插在哪一行之前（等于行数表示接在文末），以及跟谁用同一级标题。 */
function insertionPoint(
  text: string,
  lines: readonly string[],
  key: string,
  order: readonly string[],
  match: SectionMatch
): { at: number; level: number } {
  const idx = order.findIndex((k) => normalizeSectionKey(k) === normalizeSectionKey(key));
  const after = idx < 0 ? [] : order.slice(idx + 1);
  const before = (idx < 0 ? [...order] : order.slice(0, idx)).reverse();
  // 标准顺序里排在它后面、文件里已有的最近一节：插在那一节前面。
  for (const k of after) {
    const s = spansIn(text, lines, k, match)[0];
    if (s) {
      return { at: s.start, level: s.level };
    }
  }
  // 后面一节都没有：接在前面最近一节的节尾。
  for (const k of before) {
    const s = spansIn(text, lines, k, match)[0];
    if (s) {
      return { at: s.end, level: s.level };
    }
  }
  // 标准顺序里一节都没有：插在前言（H1 与它下面那几行）之后、第一个小节之前，不把前言吞进新节；没有小节就接文末。
  for (let i = bodyStartLine(text); i < lines.length; i++) {
    if (headingAt(lines, i)) {
      return { at: i, level: 2 };
    }
  }
  return { at: lines.length, level: 2 };
}

/**
 * 只换这一节的正文，其余字节不动（BOM、换行符原样）。`value` 为空写占位 {@link SECTION_PLACEHOLDER}。
 *
 * **小节不存在时插在标准位置**（`order` 是这种文件的小节顺序，以 tools/novel/locator.ts 的 `SECTIONS_OF` 为准）：
 * 排在它后面、文件里已有的最近一节之前；后面都没有就接在前面最近一节的节尾；都没有就插在第一个小节之前
 * （前言之后），一个小节都没有接文末。不追加到文末——细纲的「叙事线」接在「故事时间」后面，同步与工程页都认，
 * 但作者打开文件会看到顺序乱了。
 *
 * 同名的节出现两次返回 `'dup'`，不改。
 */
export function spliceSection(
  text: string,
  key: string,
  value: string,
  order: readonly string[],
  match: SectionMatch = exactSectionMatch
): string | 'dup' {
  const { bom, rest } = splitBom(text);
  const eol = rest.includes('\r\n') ? '\r\n' : '\n';
  const lines = rest.split(/\r?\n/);
  const contentLines = (value.trim() || SECTION_PLACEHOLDER).split(/\r?\n/);
  const spans = spansIn(rest, lines, key, match);
  if (spans.length > 1) {
    return 'dup';
  }
  if (spans.length === 1) {
    return `${bom}${replaceSpan(lines, spans[0], contentLines, eol)}`;
  }
  const { at, level } = insertionPoint(rest, lines, key, order, match);
  const block = [`${'#'.repeat(level)} ${key}`, '', ...contentLines];
  if (at >= lines.length) {
    const head = rest.replace(/\s+$/, '');
    return `${bom}${head ? `${head}${eol}${eol}` : ''}${block.join(eol)}${eol}`;
  }
  const prefix = lines.slice(0, at);
  const gap = prefix.length > 0 && prefix[prefix.length - 1].trim() ? [''] : [];
  return `${bom}${[...prefix, ...gap, ...block, '', ...lines.slice(at)].join(eol)}`;
}

/**
 * 换掉这一节**自己的**正文（{@link pickSections} 读出来的那一段），其余字节不动：遇到 `##` / `###` 它就切开，所以节里夹着的
 * `### 童年` 从来没被读进这一节，照着读到的改出新版时也就不能一起换掉（{@link spliceSection} 换的是连下级标题在内的整节）。
 * 节尾碰到 `#` 一级标题也停：同 {@link sectionEnd}。
 *
 * 没有这一节、又有内容可写：同 {@link spliceSection} 插在标准位置。同名的节有几份：读的时候是并在一起读的，
 * 新的写进第一份，其余几份去掉标题与自己的正文。
 */
export function replaceSectionText(text: string, key: string, value: string, order: readonly string[]): string {
  const { bom, rest } = splitBom(text);
  const lines = rest.split(/\r?\n/);
  const [first, ...others] = spansIn(rest, lines, key, exactSectionMatch);
  if (!first) {
    return hasContent(value) ? spliceSection(text, key, value, order) : text;
  }
  const ownEnd = (start: number): number => {
    let end = start + 1;
    while (end < lines.length && !ANY_HEADING_AT_MOST_3.test(lines[end])) {
      end++;
    }
    return end;
  };
  const span = { ...first, end: ownEnd(first.start) };
  // 从后往前删，前面的行号不受影响。
  for (const other of others.reverse()) {
    lines.splice(other.start, ownEnd(other.start) - other.start);
  }
  const eol = rest.includes('\r\n') ? '\r\n' : '\n';
  return `${bom}${replaceSpan(lines, span, (value.trim() || SECTION_PLACEHOLDER).split(/\r?\n/), eol)}`;
}

/** 这一节算不算空：空白、占位（{@link hasContent}）与「无」「（无）」都算——追加时直接换掉，不留着接在后面。 */
function isBlankSection(content: string): boolean {
  const t = content.trim();
  return !hasContent(t) || t === '无' || t === '（无）' || t === '(无)';
}

/**
 * 往这一节末尾追加几行（接在最后一行有字的下面，不另隔空行——列表接着列表）。
 * 「这一节」只算它自己的正文：节里夹着的下级标题（`### 补记`）及其内容不动，追加落在下级标题之前。
 * 自己的正文是空的、占位或「无」时直接换成 `value`；没有这一节同 {@link spliceSection}（按标准位置插）。
 * `value` 为空原样返回；同名的节出现两次返回 `'dup'`。
 */
export function appendToSection(
  text: string,
  key: string,
  value: string,
  order: readonly string[],
  match: SectionMatch = exactSectionMatch
): string | 'dup' {
  if (!value.trim()) {
    return text;
  }
  const { bom, rest } = splitBom(text);
  const lines = rest.split(/\r?\n/);
  const spans = spansIn(rest, lines, key, match);
  if (spans.length > 1) {
    return 'dup';
  }
  const span = spans[0];
  if (!span) {
    return spliceSection(text, key, value, order, match);
  }
  const eol = rest.includes('\r\n') ? '\r\n' : '\n';
  const valueLines = value.trim().split(/\r?\n/);
  let ownEnd = span.start + 1;
  while (ownEnd < span.end && !/^#{1,6}\s/.test(lines[ownEnd])) {
    ownEnd++;
  }
  if (isBlankSection(lines.slice(span.start + 1, ownEnd).join('\n'))) {
    return `${bom}${replaceSpan(lines, { ...span, end: ownEnd }, valueLines, eol)}`;
  }
  let last = ownEnd - 1;
  while (last > span.start && !lines[last].trim()) {
    last--;
  }
  const out = [...lines.slice(0, last + 1), ...valueLines, ...lines.slice(last + 1)];
  return `${bom}${out.join(eol)}`;
}

/**
 * 按小节写时 content 开头那行标题去掉：agent 常把「## 状态变更」连同内容一起交来（照抄 read 的输出），这一行不是这一节的
 * 正文，留着就成了节里套一个同名标题。只认开头（跳过空行）第一行是 `#`–`###` 加这一节的名字（`match` 认，末尾冒号不算）；
 * 别的标题原样留着，交给调用方判「一次只写一节」。返回去掉之后的正文（首尾空行去掉）。
 */
export function stripSectionHeading(content: string, key: string, match: SectionMatch = exactSectionMatch): string {
  const lines = content.replace(/^﻿/, '').split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) {
    i++;
  }
  const m = /^#{1,3}\s+(.+?)\s*$/.exec(lines[i] ?? '');
  const rest = m && match(key, m[1].replace(/[:：]\s*$/, '')) ? lines.slice(i + 1) : lines.slice(i);
  return rest.join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
}

// ---------------------------------------------------------------- 按字段改写 frontmatter
//
// MCP 按字段写（`write character:林默#aliases`）、写入时记水位（`updatedThrough`）只动 frontmatter 里那一行：
// {@link rewriteFrontmatter} 会整段重新序列化（注释、空行、引号写法、块状数组都被抹平），作者手排的 frontmatter
// 不该因为改一个字段就变样。所以这里按行定位、只换那一行（与 settingFile.ts 改 `paragraphStyle` 同一个思路）。

/** 一个字段在文件里占哪几行（0 基，`end` 不含）：键那一行，加上紧跟着的块状数组项（`  - 甲`）。 */
export interface FrontmatterFieldSpan {
  start: number;
  end: number;
}

/** frontmatter 的两道 `---` 在第几行（0 基，按 `text.split(/\r?\n/)`，第一行的 BOM 不算）。认法与 {@link parseMarkdown} 一致。 */
function fenceOf(text: string): { open: number; close: number } | undefined {
  const match = FM_FENCE.exec(text.replace(/^﻿/, ''));
  if (!match) {
    return undefined;
  }
  // match[0] 以 `---` 收尾或以它后面的换行收尾：收尾那道 `---` 所在的行号 = 它前面的换行数。
  const upToClose = match[0].replace(/\r?\n$/, '');
  return { open: 0, close: (upToClose.match(/\n/g) ?? []).length };
}

/**
 * 字段 `key` 在 frontmatter 里的位置（键名区分大小写，与解析器一致）；没有 frontmatter、没有这个键都是 undefined。
 * 键的值为空时，后面紧跟的 `- 项` 行算这个字段的（块状数组，{@link parseMarkdown} 同一个认法）。
 */
export function frontmatterFieldSpan(text: string, key: string): FrontmatterFieldSpan | undefined {
  const fence = fenceOf(text);
  if (!fence) {
    return undefined;
  }
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  for (let i = fence.open + 1; i < fence.close; i++) {
    const kv = KV_RE.exec(lines[i]);
    if (!kv || kv[1] !== key) {
      continue;
    }
    let end = i + 1;
    if (!kv[2].trim()) {
      while (end < fence.close && LIST_ITEM_RE.test(lines[end])) {
        end++;
      }
    }
    return { start: i, end };
  }
  return undefined;
}

/**
 * 设一个 frontmatter 字段，**别的字节一个不动**（BOM、换行符、别的键的写法与顺序）：
 *
 * - 已有这个键：只换它那几行（块状数组收成一行 `key: [甲, 乙]`）；
 * - 没有：加在收尾的 `---` 之前；
 * - 没有 frontmatter：最前面补一段只有这一行的 frontmatter，与正文隔一个空行。
 *
 * `value` 为 undefined 表示删掉这个字段（没有就原样返回）。值的写法与 {@link stringifyFrontmatter} 相同。
 */
export function setFrontmatterField(
  text: string,
  key: string,
  value: string | number | boolean | string[] | undefined
): string {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const rest = bom ? text.slice(1) : text;
  const eol = rest.includes('\r\n') ? '\r\n' : '\n';
  const line = value === undefined ? undefined : stringifyFrontmatter({ [key]: value }).split('\n')[1];
  const fence = fenceOf(rest);
  if (!fence) {
    if (line === undefined) {
      return text;
    }
    return `${bom}---${eol}${line}${eol}---${eol}${rest.startsWith('\n') || rest.startsWith('\r\n') ? '' : eol}${rest}`;
  }
  const lines = rest.split(/\r?\n/);
  const span = frontmatterFieldSpan(rest, key);
  if (span) {
    lines.splice(span.start, span.end - span.start, ...(line === undefined ? [] : [line]));
  } else if (line !== undefined) {
    lines.splice(fence.close, 0, line);
  } else {
    return text;
  }
  return `${bom}${lines.join(eol)}`;
}

// ---------------------------------------------------------------- frontmatter 取值
//
// 解析器只产出 `string | string[]`（见 parseFrontmatterRaw），而调用方要的是
// 字符串/数组/数字。这四个转换函数放在这里而不是各数据模块里，是因为
// **作者会手改 frontmatter**：`targetWords: 三千`、`characters: 林昭`
// （本该是数组）这类写法必须在同一个地方按同一套规则兜住，否则角色卡认
// 一种、场景卡认另一种，同样的手改在两处表现不同。

/** 取字符串；数组取首项；缺席为空串。 */
export function asString(v: string | string[] | undefined): string {
  if (Array.isArray(v)) {
    return v[0] ?? '';
  }
  return v ?? '';
}

/** 取字符串数组；写成 `a、b` 的单行也拆开——作者常常忘了写方括号。 */
export function asArray(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) {
    return v.filter((s) => s.trim().length > 0);
  }
  if (typeof v === 'string' && v.trim()) {
    return v
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/** 取数字；解析不出（空、`三千`、`待定`）返回 undefined 而不是 NaN。 */
export function asNumber(v: string | string[] | undefined): number | undefined {
  const s = asString(v);
  if (!s) {
    return undefined;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

/** 取布尔：中英文常见写法都认（`true/yes/on/是/开`、`false/no/off/否/关`），认不出当没写（第 1 条）。 */
export function asBoolean(v: string | string[] | undefined): boolean | undefined {
  const s = asString(v).trim().toLowerCase();
  if (s === 'true' || s === 'yes' || s === 'on' || s === '是' || s === '开') {
    return true;
  }
  if (s === 'false' || s === 'no' || s === 'off' || s === '否' || s === '关') {
    return false;
  }
  return undefined;
}

/** frontmatter 里的数字数组（如 `appearsIn: [1, 3, 7]`）。去重并升序。 */
export function asNumberArray(v: string | string[] | undefined): number[] {
  const out = new Set<number>();
  for (const s of asArray(v)) {
    const n = Number(s.trim());
    if (Number.isInteger(n) && n > 0) {
      out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * 把正文按 `## 小节名` 切开。返回小节名 → 内容（不含标题行，已 trim）。
 * `##` 之前的前言内容放在 key `''` 下。
 */
export function splitSections(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  const lines = body.split(/\r?\n/);
  let current = '';
  let buffer: string[] = [];

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (current !== '' || content !== '') {
      const existing = sections.get(current);
      sections.set(current, existing ? `${existing}\n${content}` : content);
    }
    buffer = [];
  };

  for (const line of lines) {
    const heading = /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      current = heading[1].replace(/[:：]\s*$/, '').trim();
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * 按给定键顺序抽取小节，缺失的填空串。
 * 小节名匹配时忽略空白与常见标点差异（如「语言习惯」/「语言 习惯」）。
 */
export function pickSections<K extends string>(body: string, keys: readonly K[]): Record<K, string> {
  const found = splitSections(body);
  const normalizedIndex = new Map<string, string>();
  for (const [name, content] of found) {
    normalizedIndex.set(normalizeSectionKey(name), content);
  }

  const result = {} as Record<K, string>;
  for (const key of keys) {
    result[key] = normalizedIndex.get(normalizeSectionKey(key)) ?? '';
  }
  return result;
}

/**
 * 空小节的占位文字。
 *
 * `keepEmpty` 写出的摘要里，没内容的小节仍会留一个 `## 小节名` + 这行字——
 * 文件结构保持完整，作者手改时知道该往哪填。读回来的一侧要认得它：
 * 展示摘要时六个小节全是「（待补充）」不如干脆不显示。
 */
export const SECTION_PLACEHOLDER = '（待补充）';

/**
 * 这一节有没有实质内容：空白与占位文字（`（待补充）`，全角半角括号都认）不算。
 *
 * 「排过没有」「填过没有」这类判断全靠它——模板里带着占位的空壳被当成
 * 「已完成」的话，流水线状态从此撒谎。从前 plotFile / volumeFile 各有一份
 * 同样的私有函数，新文档格式一律用这一份。
 */
export function hasContent(text: string | undefined): boolean {
  const t = (text ?? '').trim();
  return t !== '' && t !== SECTION_PLACEHOLDER && t !== '(待补充)';
}

/** 把小节 Record 序列化回 `## 小节名` 形式，跳过空小节。 */
export function stringifySections(
  sections: Record<string, string>,
  keys: readonly string[],
  opts: { keepEmpty?: boolean } = {}
): string {
  const parts: string[] = [];
  for (const key of keys) {
    const value = (sections[key] ?? '').trim();
    if (!value && !opts.keepEmpty) {
      continue;
    }
    parts.push(`## ${key}\n\n${value || SECTION_PLACEHOLDER}`);
  }
  return parts.join('\n\n');
}

/**
 * 取正文**首行**的 `# 标题`，首行不是标题则返回 undefined。
 *
 * 刻意只看首行，与 stripH1 互为逆运算。早先这里带 `m` 标志扫全文，
 * 于是正文中段任何一行 `# xxx` 都会被当成标题——但 stripH1 只剥开头那行，
 * 结果是标题取自正文中段、那行却还留在正文里。章节可以是 .txt 之后，
 * 「正文里出现一行以 # 开头的字」不再是稀罕事，这个不对称必须堵上。
 */
export function extractH1(body: string): string | undefined {
  const m = /^#[ \t]+(.+?)[ \t]*(?:\r?\n|$)/.exec(body);
  return m ? m[1].trim() : undefined;
}

/** 去掉正文开头的 `# 标题` 行，返回纯正文。 */
export function stripH1(body: string): string {
  return body.replace(/^#\s+.+?(\r?\n|$)/, '').trim();
}
