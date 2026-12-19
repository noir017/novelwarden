/**
 * 对象文件里**名字的副本**：名字只存一处——角色卡、设定、叙事线、章的名字就是文件名
 * （docs/design/specs/2026-12-18-name-from-filename-design.md）。纯函数、零 I/O、绝不抛。
 *
 * 旧版本在文件里另记了一份名字：角色卡 frontmatter 的 `name`、设定的 `title`、细纲的 `no` / `title`，以及开头那一行标题
 * （`# 林昭`、`# 第12章 雪夜`、叙事线的 `# 线名`）。新版本只认文件名，这些副本不再读、不再写。{@link scanNameCopies}
 * 把它们分成两组：
 *
 * - **与文件名一致**（`same`）：删掉不丢任何东西（名字还在文件名里），`stripped` 是删掉之后的全文——只删那几行，
 *   别的字节一个不动（BOM、换行符、别的字段的写法与顺序）。
 * - **与文件名对不上**（`differ`）：一份不动，原样报出来，由作者决定哪个才是名字（不猜）。
 *
 * 不算副本的：`.md` 正文开头的 `# 标题`（那是正文里的一行字，算进章节指纹）、「未归属的伏笔」那份固定文件的标题行。
 */
import { asNumber, asString, inspectFrontmatter, setFrontmatterField } from './markdown';

export type NameCopyKind = 'character' | 'lore' | 'plot' | 'thread';

/** 一份副本：frontmatter 的哪个字段，或 `#`（开头的标题行），与它写的值。 */
export interface NameCopy {
  where: 'name' | 'title' | 'no' | '#';
  value: string;
}

export interface NameCopyScan {
  same: NameCopy[];
  differ: NameCopy[];
  /** 删掉 `same` 之后的全文；没有可删的是 undefined。 */
  stripped?: string;
}

/** 文件名给出的身份：角色卡、设定、叙事线只有名字；细纲是章号与标题（纯序号名的标题是空串）。 */
export interface FileIdentity {
  name: string;
  no?: number;
}

/** 各种类在 frontmatter 里记过名字的字段。 */
const FIELDS: Readonly<Record<NameCopyKind, readonly ('name' | 'title' | 'no')[]>> = {
  character: ['name'],
  lore: ['title'],
  plot: ['no', 'title'],
  thread: [],
};

/**
 * 细纲的标题行：`# 第12章`、`# 第12章 雪夜`、`# 第12章：雪夜`，以及更早版本的 `# 第12章 雪夜 · 摘要`。
 * 章号与标题都要与文件名一致才算副本；写成别的样子（作者手改过）的一律算对不上。
 */
const PLOT_TITLE_LINE = /^第[ \t]*(\d+)[ \t]*章(?:[ \t]*[：:][ \t]*|[ \t]+)?(.*?)(?:[ \t]*·[ \t]*摘要)?[ \t]*$/u;

export function scanNameCopies(kind: NameCopyKind, text: string, id: FileIdentity): NameCopyScan {
  const same: NameCopy[] = [];
  const differ: NameCopy[] = [];
  const fm = inspectFrontmatter(text);
  for (const key of FIELDS[kind]) {
    if (!fm.hasFence || !(key in fm.frontmatter)) {
      continue;
    }
    const raw = fm.frontmatter[key];
    const value = Array.isArray(raw) ? `[${raw.join(', ')}]` : asString(raw).trim();
    (fieldMatches(key, raw, id) ? same : differ).push({ where: key, value });
  }
  const h1 = leadingH1(text);
  if (h1 !== undefined) {
    const copy: NameCopy = { where: '#', value: h1.value };
    (h1Matches(kind, h1.value, id) ? same : differ).push(copy);
  }
  if (same.length === 0) {
    return { same, differ };
  }
  // 先删标题行、再删字段：字段删光了 frontmatter 就成了空的 `---` `---`，解析器不认它，再找标题行就找不到了。
  let out = same.some((c) => c.where === '#') ? dropLeadingH1(text) : text;
  for (const c of same) {
    if (c.where !== '#') {
      out = setFrontmatterField(out, c.where, undefined);
    }
  }
  return { same, differ, stripped: dropEmptyFence(out) };
}

/**
 * frontmatter 字段里的副本与文件名一致吗。写成数组的一律算对不上（不猜哪一项才是名字），只有空数组例外：
 * 旧版本无标题细纲写过空的 `title:`，解析器把空值占位成空数组，`rewriteFrontmatter` 改别的字段（`upstreamHash`、
 * `sourceHash`）时再把它写回成 `title: []`。它什么都没记，与空标题（纯序号名）一致，删了不丢东西。
 */
function fieldMatches(key: 'name' | 'title' | 'no', raw: string | string[], id: FileIdentity): boolean {
  if (key === 'no') {
    return !Array.isArray(raw) && asNumber(raw) === id.no;
  }
  if (Array.isArray(raw)) {
    return raw.length === 0 && id.name.trim() === '';
  }
  return raw.trim() === id.name.trim();
}

function h1Matches(kind: NameCopyKind, value: string, id: FileIdentity): boolean {
  if (kind !== 'plot') {
    return value === id.name.trim();
  }
  const m = PLOT_TITLE_LINE.exec(value);
  return !!m && Number(m[1]) === id.no && m[2].trim() === id.name.trim();
}

// ---------------------------------------------------------------- 标题行

const BOM = '﻿';
const FENCE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/** frontmatter（若有）之后、跳过空行的第一行是 `# 标题`（只认一个 `#`）：那一行在全文里的行号与 `#` 之后的字。 */
function leadingH1(text: string): { line: number; value: string } | undefined {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  const fence = FENCE.exec(body);
  const lines = body.split(/\r?\n/);
  let i = fence ? (fence[0].replace(/\r?\n$/, '').match(/\n/g) ?? []).length + 1 : 0;
  while (i < lines.length && !lines[i].trim()) {
    i++;
  }
  const m = i < lines.length ? /^#[ \t]+(\S.*?)[ \t]*$/.exec(lines[i]) : null;
  return m ? { line: i, value: m[1] } : undefined;
}

/** 删掉开头的标题行与紧跟它的空行；它前面的空行（与 frontmatter 隔开的那一行）留着。 */
function dropLeadingH1(text: string): string {
  const h1 = leadingH1(text);
  if (!h1) {
    return text;
  }
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = bom ? text.slice(1) : text;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = body.split(/\r?\n/);
  let end = h1.line + 1;
  while (end < lines.length - 1 && !lines[end].trim()) {
    end++;
  }
  lines.splice(h1.line, end - h1.line);
  return `${bom}${lines.join(eol)}`;
}

/**
 * 删光了字段的 frontmatter（`---` 紧跟着 `---`）连同后面的空行一起去掉：解析器不认空的 frontmatter，留着它两道 `---`
 * 会被当成正文。
 */
function dropEmptyFence(text: string): string {
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = bom ? text.slice(1) : text;
  const m = /^---[ \t]*\r?\n---[ \t]*(?:\r?\n)*/.exec(body);
  return m ? `${bom}${body.slice(m[0].length)}` : text;
}
