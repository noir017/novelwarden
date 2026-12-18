/**
 * `write` 的落盘计划：**磁盘原文 + 入参 → 要落盘的全文**（MCP 领域抽象设计稿 6.1、6.2、9.1）。纯函数、零 I/O、绝不抛。
 *
 * 为什么在工具层重新拼全文：`Workspace.write` 的 handler 契约里已经没有「按产物渲染」这一步（handlers/types.ts），
 * 网关收什么就落什么。agent 整份覆盖一份已同步的细纲时，content 里没有 `sourceHash` / `cast` / `writtenFrom`，
 * 直接落盘这一章就退回「待同步」；content 里写了 `sourceHash` 又会原样落盘、等于伪造同步。所以这里先读盘，
 * **只换动到的小节与白名单字段**，其余（机器字段、作者的自定义字段、标题行）沿用磁盘那份，整份交回 `ws.write`
 * 一次落盘（第 7 条）。
 *
 * | mode | 整个对象 | `#小节` | `#字段` |
 * |---|---|---|---|
 * | create | 新建：模板 + content 的各节（缺的节按模板留占位）；已存在交给网关报「已存在」 | 这一节不存在或为空才写 | 字段不在或为空才写 |
 * | overwrite | 保留磁盘 frontmatter（与旧文件开头的标题行），正文换成 content 的；细纲的设定 / 叙事线 / 故事时间 / 连续性事实 content 没写就沿用磁盘那份 | 换掉这一节 | 设新值，空串删掉 |
 * | append | 正文、文风、审核指南、全文大纲、普通文件接在末尾；**结构化对象拒写**，指路 `#小节` | 接在这一节末尾（故事时间拒） | 只有数组字段：并集去重 |
 *
 * 细纲的档案区（连续性事实，writeRules.ts 的 `ARCHIVE_SECTIONS`）只由 sync 生成：按节写一律拒；整份覆盖时 content 里那一节与磁盘
 * 一字不差（读回来原样写回）照收，改了、删了、新建时写了字都拒，没写就沿用磁盘那份。
 *
 * 审核指南（`review`）整份读写同文风指南（原样落盘，不校验）；按节写同别的对象（`review#逻辑审核`），只是节里的 `###` 子标题
 * 是作者的条目分组，不算「另一节」。
 *
 * 名字就是文件名（名字只存一处）：content 里写的 `name` / `title` 字段与开头的 `# 标题` 行一律不落盘（回执里说一句），
 * 改名用 `rename`。
 *
 * 格式校验与文案在 writeRules.ts；对象不存在时的起点是 {@link templateOf}。
 */
import type { ObjectKind, TargetKind } from './locator';
import { EDITOR_FIELDS, MACHINE_FIELDS, fieldsOf, sectionMatchOf, sectionsOf } from './locator';
import {
  ARCHIVE_SECTIONS,
  ARRAY_FIELDS,
  FRONTMATTER_EXAMPLE,
  type FieldValue,
  type WriteFacts,
  archiveSectionProblem,
  emptySectionProblem,
  isRuleError,
  validateField,
  validateFrontmatterShape,
  validateSection,
} from './writeRules';
import {
  type SectionMatch,
  appendToSection,
  hasContent,
  inspectFrontmatter,
  sectionSpan,
  setFrontmatterField,
  spliceSection,
  stripSectionHeading,
} from '../../model/markdown';
import { emptyPlotSections, renderPlotFile } from '../../model/plotFile';
import { emptyCharacterSections, renderCharacterCard, renderLoreEntry } from '../../model/project';
import { LORE_BODY_KEYS, PLOT_LORE_KEY } from '../../model/loreFile';
import { PLOT_THREADS_KEY } from '../../model/plotThreads';
import { PLOT_TIME_KEY } from '../../model/plotFile';
import { UNFILED_TEMPLATE, isUnfiledName, renderThreadFile } from '../../model/threadFile';
import { settingTemplate } from '../../model/settingFile';
import { REVIEW_TEMPLATE } from '../../model/reviewFile';

export type WriteMode = 'create' | 'overwrite' | 'append';

export interface PlanInput {
  kind: TargetKind;
  /** thread 的线名（「未归属的伏笔」的小节表不一样）。 */
  name?: string;
  /** 规范小节名或字段名（locator 已对过白名单）。 */
  section?: string;
  field?: boolean;
  mode: WriteMode;
  exists: boolean;
  /** 磁盘原文（exists 时），已去 BOM、换行统一成 `\n`。 */
  disk?: string;
  /** 对象不存在时的起点（{@link templateOf}）；正文、文风、全文大纲、普通文件是空串，审核指南只在按节写时用得上。 */
  template: string;
  /** agent 给的 content：已去批注标记、换行统一成 `\n`。 */
  content: string;
  facts: WriteFacts;
}

export interface Plan {
  /** 要落盘的全文（`\n` 换行，不带 BOM；append 时是要接上去的那一段）。 */
  text: string;
  /** 交给 `ws.write` 的 mode。 */
  wsMode: WriteMode;
  /** 「认出了什么」，一节一行。 */
  recognized: string[];
  /** 回执里的说明：忽略了哪些字段、沿用了磁盘上哪几节、程序不读的小节。 */
  notes: string[];
  /** 这次写到的小节（规范名）：后果提示按它说。 */
  touched: string[];
  /** 这次真正写进去的那段文字（数字数、查「第 N 章」用）。 */
  written: string;
}

export type PlanResult = Plan | { error: string };

export const isPlanError = (x: PlanResult): x is { error: string } => 'error' in x;

/**
 * 节里可以有 `###` 子标题的种类：按节写时 content 里的 `###` 不算「另一节」（只拦 `#` / `##`）。审核指南的条目按主题分组是常态，
 * 子标题在 `sectionSpan` 里本来就算这一节的（到下一个 `##` 为止），读、改、写认的是同一段。
 */
const NESTED_HEADINGS: ReadonlySet<TargetKind> = new Set<TargetKind>(['review']);

/** 小节以外不许有散文字的种类（设定条目的正文本来就是自由文本，放行）。引用块（`>` 开头，模板里的说明）不算散文字。 */
const NO_PROSE: ReadonlySet<TargetKind> = new Set<TargetKind>(['plot', 'character', 'thread', 'config', 'premise']);

/**
 * 整份覆盖时 content 没写就沿用磁盘那份的细纲小节：「设定」「叙事线」「故事时间」三节「在不在」本身是记号（同步时判过没有，
 * plotFile.ts）；档案区（连续性事实）agent 改不了，content 没写不等于要删。
 */
const PLOT_KEEP_ON_OVERWRITE: readonly string[] = [PLOT_LORE_KEY, PLOT_THREADS_KEY, PLOT_TIME_KEY, ...ARCHIVE_SECTIONS];

/** 比较一节有没有改：逐行去首尾空白、去空行（只差空白算没改）。 */
function sameLines(a: string | undefined, b: string | undefined): boolean {
  const norm = (t: string | undefined) =>
    (t ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
  return norm(a) === norm(b);
}

// ---------------------------------------------------------------- 模板

/**
 * 对象还不存在时的起点：与工程页新建、机器生成的是同一份渲染（不带名字：名字就是文件名）。
 * 正文、文风、全文大纲没有模板（整份读写），是空串。设定条目的两节写「（未交代）」：`loreThin` 认得它（还只有一句话）。
 */
export function templateOf(kind: ObjectKind, opts: { no?: number; title?: string; name?: string; slug?: string }): string {
  switch (kind) {
    case 'plot':
      return renderPlotFile({
        no: opts.no ?? 0,
        title: opts.title ?? '',
        upstreamHash: '',
        done: false,
        sections: emptyPlotSections(),
      });
    case 'character':
      return renderCharacterCard({
        slug: opts.slug ?? opts.name ?? '',
        aliases: [],
        tags: [],
        sections: emptyCharacterSections(),
      });
    case 'lore':
      return renderLoreEntry({
        slug: opts.slug ?? opts.name ?? '',
        keywords: [],
        body: LORE_BODY_KEYS.map((k) => `## ${k}\n\n（未交代）`).join('\n\n'),
      });
    case 'thread':
      return opts.name !== undefined && isUnfiledName(opts.name)
        ? UNFILED_TEMPLATE
        : renderThreadFile({ name: opts.name ?? '', kind: '支线', origin: '计划', intent: '', foreshadowing: [] });
    case 'config':
    case 'premise':
      return settingTemplate(kind).replace(/\r\n/g, '\n');
    case 'review':
      return REVIEW_TEMPLATE;
    default:
      return '';
  }
}

// ---------------------------------------------------------------- 拆文件

const FENCE = /^---\n[\s\S]*?\n---(?:\n|$)/;
const H1 = /^#[ \t]+\S.*$/;
const SECTION_HEADING = /^(#{2,3})\s+(.+?)\s*$/;

/** frontmatter 那一段（含两道 `---`，不含其后的换行）与其余部分。没有 frontmatter 时 fm 是空串。 */
function splitFm(text: string): { fm: string; rest: string } {
  const m = FENCE.exec(text);
  return m ? { fm: m[0].replace(/\n$/, ''), rest: text.slice(m[0].length) } : { fm: '', rest: text };
}

/** 正文开头（跳过空行）的 `# 标题` 那一行与其后的正文。 */
function takeH1(rest: string): { h1?: string; body: string } {
  const lines = rest.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) {
    i++;
  }
  return i < lines.length && H1.test(lines[i]) ? { h1: lines[i].trimEnd(), body: lines.slice(i + 1).join('\n') } : { body: rest };
}

interface Block {
  heading: string;
  text: string;
}

/** 正文按 `##` / `###` 切开（与解析器 `pickSections` 同一个认法）：小节之前的是前言。 */
function outline(body: string): { preface: string[]; blocks: Block[] } {
  const preface: string[] = [];
  const blocks: { heading: string; lines: string[] }[] = [];
  for (const line of body.split('\n')) {
    const h = SECTION_HEADING.exec(line);
    if (h) {
      blocks.push({ heading: h[2].replace(/[:：]\s*$/, ''), lines: [] });
    } else if (blocks.length > 0) {
      blocks[blocks.length - 1].lines.push(line);
    } else {
      preface.push(line);
    }
  }
  return { preface, blocks: blocks.map((b) => ({ heading: b.heading, text: b.lines.join('\n').trim() })) };
}

function assemble(fm: string, h1: string | undefined, body: string): string {
  return `${[fm, h1 ?? '', body.trim()].filter(Boolean).join('\n\n')}\n`;
}

/** 这一节现在的正文（不含标题）；没有这一节是 undefined，同名两节是 `'dup'`。 */
function sectionTextOf(text: string, key: string, match: SectionMatch): string | 'dup' | undefined {
  const span = sectionSpan(text, key, match);
  if (span === undefined || span === 'dup') {
    return span;
  }
  return text.split('\n').slice(span.start + 1, span.end).join('\n').trim();
}

/** 空白、占位与「无」都算空（与 `appendToSection` 同一个口径）：mode=create 只往空节里写。 */
function isBlank(text: string | undefined): boolean {
  const t = (text ?? '').trim();
  return !hasContent(t) || t === '无' || t === '（无）' || t === '(无)';
}

/** 对象怎么称呼（报错文案用）。 */
function labelOf(kind: ObjectKind): string {
  return FRONTMATTER_EXAMPLE[kind].label;
}

// ---------------------------------------------------------------- 入口

export function planWrite(input: PlanInput): PlanResult {
  const { kind } = input;
  if (kind === 'file' || kind === 'chapter' || kind === 'style' || (kind === 'review' && input.section === undefined)) {
    return plain(input);
  }
  if (kind === 'global') {
    return planGlobal(input);
  }
  if (input.section !== undefined) {
    return input.field ? planField(input, kind, input.section) : planSection(input, kind, input.section);
  }
  return planWhole(input, kind);
}

function plan(text: string, wsMode: WriteMode, written: string, more: Partial<Plan> = {}): Plan {
  return { text, wsMode, written, recognized: [], notes: [], touched: [], ...more };
}

/** 正文、文风、整份的审核指南、普通文件：原样落盘（追加时的拼接规则在网关里，正文按句读接）。已存在却 create 交给网关报「已存在」。 */
function plain(input: PlanInput): PlanResult {
  return plan(input.content, input.mode, input.content);
}

/**
 * 全文大纲：不分小节，整份读写。frontmatter（`through` / `generatedBy`）只沿用磁盘那份，content 里的一律忽略：
 * `through` 是水位，由 write.ts 按连续同步到的最后一章记（设计稿 6.5），不经 content 改。
 */
function planGlobal(input: PlanInput): PlanResult {
  if (input.mode === 'append' || (input.mode === 'create' && input.exists)) {
    return plan(input.content, input.mode, input.content);
  }
  const shape = validateFrontmatterShape(labelOf('global'), FRONTMATTER_EXAMPLE.global.example, input.content);
  if (shape) {
    return { error: shape };
  }
  const { fm: cfm, rest } = splitFm(input.content);
  const notes = ignoredFieldNotes(fieldKeysOf(input.content, cfm), [], input.exists);
  const disk = input.exists && input.disk !== undefined ? splitFm(input.disk) : { fm: '', rest: '' };
  const { h1, body } = takeH1(rest);
  const diskH1 = takeH1(disk.rest).h1;
  return plan(assemble(disk.fm, diskH1 ?? h1, body), input.mode, body, { notes });
}

// ---------------------------------------------------------------- 整份

function planWhole(input: PlanInput, kind: ObjectKind): PlanResult {
  if (input.mode === 'append') {
    const sections = sectionsOf(kind, input.name);
    return {
      error:
        `${labelOf(kind)}是分小节的，不能整份追加（会写进最后一节、绕过校验）。` +
        `接着写某一节用 #小节 加 mode=append，如 ${exampleTarget(kind, input.name)}#${sections[sections.length - 1] ?? sections[0]}；可用的小节：${sections.join('、')}。未落盘。`,
    };
  }
  if (input.mode === 'create' && input.exists) {
    // 已存在：交给网关报「已存在」并照常记失败（同一份文案，指路 overwrite / #小节）。
    return plan(input.content, 'create', input.content);
  }
  const shape = validateFrontmatterShape(labelOf(kind), FRONTMATTER_EXAMPLE[kind].example, input.content);
  if (shape) {
    return { error: shape };
  }
  const { fm: cfm, rest } = splitFm(input.content);
  const { h1: contentH1, body } = takeH1(rest);
  const fields = fieldsOf(kind, input.name);
  const keys = fieldKeysOf(input.content, cfm);
  const accepted: [string, FieldValue, string][] = [];
  const contentFm = cfm ? inspectFrontmatter(input.content).frontmatter : {};
  for (const key of keys.filter((k) => fields.includes(k))) {
    const v = contentFm[key];
    const raw = Array.isArray(v) ? `[${v.join(', ')}]` : (v ?? '');
    if (!raw.trim() || raw === '[]') {
      continue;
    }
    const chk = validateField(key, raw);
    if (isRuleError(chk)) {
      return chk;
    }
    accepted.push([key, chk.value, chk.shown]);
  }
  const notes = ignoredFieldNotes(keys, fields, input.exists);

  // 正文的结构：小节以外的散文字、认不出的小节、同一节写两次，都在落盘前拦下。
  const order = sectionsOf(kind, input.name);
  const match = sectionMatchOf(kind);
  const { preface, blocks } = outline(body);
  if (NO_PROSE.has(kind)) {
    const prose = preface.find((l) => l.trim() && !l.trim().startsWith('>'));
    if (prose !== undefined) {
      return {
        error: `${labelOf(kind)}的内容只写在小节里（${order.join('、')}），「${clipLine(prose)}」不在任何一节下。按小节写用 #小节。未落盘。`,
      };
    }
  }
  const recognized: string[] = [];
  const touched: string[] = [];
  const custom: string[] = [];
  for (const b of blocks) {
    const key = order.find((k) => match(k, b.heading));
    if (!key) {
      if (kind === 'character') {
        custom.push(b.heading);
        continue;
      }
      if (kind === 'lore') {
        continue;
      }
      return { error: unknownSection(kind, b.heading, order) };
    }
    if (touched.includes(key)) {
      return { error: `content 里「${key}」写了两次：一节只写一次。未落盘。` };
    }
    const archive = archiveSectionProblem(kind, key, input.facts.chapter);
    if (archive) {
      // 档案区：与磁盘一字不差（read 回来原样写回）照收、也不算这次写到的；新建时只能是空的占位。
      const onDisk = input.exists && input.disk !== undefined ? sectionTextOf(input.disk, key, match) : undefined;
      const same = typeof onDisk === 'string' ? sameLines(onDisk, b.text) || (isBlank(onDisk) && isBlank(b.text)) : isBlank(b.text);
      if (!same) {
        return { error: archive };
      }
      continue;
    }
    touched.push(key);
    const empty = hasContent(b.text) ? undefined : emptySectionProblem(kind, key);
    if (empty) {
      return { error: empty };
    }
    const chk = validateSection(kind, key, b.text, input.facts);
    if (isRuleError(chk)) {
      return chk;
    }
    if (chk.recognized) {
      recognized.push(chk.recognized);
    }
  }
  if (custom.length > 0) {
    notes.push(`「${custom.join('」「')}」不是角色卡的标准小节，原样写进去了，但程序不读它（标准小节：${order.join('、')}）。`);
  }

  let text: string;
  if (input.exists && input.disk !== undefined) {
    // 覆盖：frontmatter 与标题行沿用磁盘那份，正文换成 content 的。
    const disk = splitFm(input.disk);
    const diskH1 = takeH1(disk.rest).h1;
    let newBody = body;
    if (kind === 'plot') {
      for (const key of PLOT_KEEP_ON_OVERWRITE.filter((k) => !touched.includes(k))) {
        const kept = sectionTextOf(input.disk, key, match);
        if (typeof kept === 'string') {
          const inContent = blocks.some((b) => match(key, b.heading));
          const spliced = spliceSection(newBody, key, kept, order, match);
          if (spliced !== 'dup') {
            newBody = spliced;
            if (!inContent) {
              notes.push(
                ARCHIVE_SECTIONS.includes(key)
                  ? `content 没写「${key}」，沿用磁盘上那一节（档案区只由 sync 照正文生成，agent 删不掉）。`
                  : `content 没写「${key}」，沿用磁盘上那一节（这一节在不在表示同步时判过没有）。`
              );
            }
          }
        }
      }
    }
    if (contentH1 && contentH1 !== diskH1) {
      notes.push(`content 开头的「${contentH1}」没写进去：名字就是文件名，改名用 rename。`);
    }
    // 旧文件开头留着的标题行（名字的副本）原样留着，由工程页「整理名字副本」统一删；content 里的不写进去。
    text = assemble(disk.fm, diskH1, newBody);
  } else {
    // 新建：模板的 frontmatter 与标题行（名字由对象名生成）；content 没写的节按模板留占位（设定条目的正文是自由文本，不补）。
    const tpl = splitFm(input.template);
    const tplDoc = takeH1(tpl.rest);
    // 设定条目只给了字段、没写正文：用模板的两节「（未交代）」（认得出是「还只有一句话」）。
    let newBody = kind === 'lore' && !body.trim() ? tplDoc.body : body;
    if (kind !== 'lore') {
      for (const key of order.filter((k) => !touched.includes(k))) {
        const placeholder = sectionTextOf(tplDoc.body, key, match);
        if (typeof placeholder === 'string') {
          const spliced = spliceSection(newBody, key, placeholder, order, match);
          if (spliced !== 'dup') {
            newBody = spliced;
          }
        }
      }
    }
    if (contentH1) {
      notes.push(`content 开头的「${contentH1}」没写进去：名字就是文件名（就是对象名）。`);
    }
    text = assemble(tpl.fm, undefined, newBody);
  }
  for (const [key, value] of accepted) {
    text = setFrontmatterField(text, key, value);
  }
  for (const [key, , shown] of accepted) {
    recognized.push(`${key}：${shown}`);
  }
  return plan(text, input.exists ? 'overwrite' : 'create', body, { recognized, notes, touched });
}

/** content 的 frontmatter 里出现的键（按出现顺序，去重）。 */
function fieldKeysOf(content: string, fm: string): string[] {
  if (!fm) {
    return [];
  }
  const out: string[] = [];
  for (const e of inspectFrontmatter(content).entries) {
    if (!out.includes(e.key)) {
      out.push(e.key);
    }
  }
  return out;
}

/** content 里白名单以外的字段：机器字段、名字、别的，各说一句「已忽略」（第 2 条：丢掉的要说出来）。 */
function ignoredFieldNotes(keys: readonly string[], fields: readonly string[], exists: boolean): string[] {
  const machine = keys.filter((k) => MACHINE_FIELDS.includes(k) || EDITOR_FIELDS.includes(k));
  const named: string[] = keys.filter((k) => k === 'name' || k === 'title');
  const other = keys.filter((k) => !fields.includes(k) && !machine.includes(k) && !named.includes(k));
  const notes: string[] = [];
  if (machine.length > 0) {
    notes.push(`content 里的 ${machine.join('、')} 是程序记的账，已忽略${exists ? '（沿用磁盘那份）' : ''}。`);
  }
  if (named.length > 0) {
    notes.push(`content 里的 ${named.join('、')} 没写进去：名字就是文件名，改名用 rename。`);
  }
  if (other.length > 0) {
    notes.push(`content 里的 ${other.join('、')} 不是可写字段，已忽略${fields.length > 0 ? `（可写：${fields.join('、')}）` : ''}。`);
  }
  return notes;
}

function unknownSection(kind: ObjectKind, heading: string, order: readonly string[]): string {
  if (kind === 'plot') {
    return `细纲只有这几节：${order.join('、')}；「${heading}」这类自定义小节同步时会被抹掉，写进「关键事件」或正文。未落盘。`;
  }
  return `${labelOf(kind)}没有「${heading}」这一节，可用的小节：${order.join('、')}。未落盘。`;
}

function exampleTarget(kind: ObjectKind, name?: string): string {
  switch (kind) {
    case 'plot':
      return 'plot:N';
    case 'character':
    case 'lore':
    case 'thread':
      return `${kind}:${name ?? '名'}`;
    default:
      return kind;
  }
}

function clipLine(line: string): string {
  const one = line.trim();
  return one.length > 40 ? `${one.slice(0, 40)}…` : one;
}

// ---------------------------------------------------------------- 一节

function planSection(input: PlanInput, kind: ObjectKind, key: string): PlanResult {
  const archive = archiveSectionProblem(kind, key, input.facts.chapter);
  if (archive) {
    return { error: archive };
  }
  const order = sectionsOf(kind, input.name);
  const match = sectionMatchOf(kind);
  const base = input.exists && input.disk !== undefined ? input.disk : input.template;
  const wsMode: WriteMode = input.exists ? 'overwrite' : 'create';
  const value = stripSectionHeading(input.content, key, match);
  const stray = (NESTED_HEADINGS.has(kind) ? /^#{1,2}\s+(.+?)\s*$/m : /^#{1,3}\s+(.+?)\s*$/m).exec(value);
  if (stray) {
    return { error: `一次只写一节：content 里出现了另一节「${stray[1]}」。要写好几节，分几次写，或者不带 #小节 整份覆盖。未落盘。` };
  }
  const current = sectionTextOf(base, key, match);
  if (current === 'dup') {
    return { error: `「${key}」在文件里出现了两次，先请作者合并（不猜改哪一节）。未落盘。` };
  }
  let text: string | 'dup';
  let checked: ReturnType<typeof validateSection>;
  if (input.mode === 'append') {
    if (key === PLOT_TIME_KEY) {
      return { error: '「故事时间」只有一行，不能追加；要改用 mode=overwrite。未落盘。' };
    }
    if (!value.trim()) {
      return { error: '没有要追加的内容：content 是空的。未落盘。' };
    }
    const merged = isBlank(current) ? value : `${current ?? ''}\n${value}`;
    const fresh = new Set(value.split('\n'));
    checked = validateSection(kind, key, merged, input.facts, (raw) => fresh.has(raw));
    text = appendToSection(base, key, value, order, match);
  } else {
    if (input.mode === 'create' && current !== undefined && !isBlank(current)) {
      return { error: `「${key}」一节已经有内容。替换用 mode=overwrite，接着写用 mode=append。未落盘。` };
    }
    if (!hasContent(value)) {
      const p = emptySectionProblem(kind, key);
      if (p) {
        return { error: p };
      }
    }
    checked = validateSection(kind, key, value, input.facts);
    text = spliceSection(base, key, value, order, match);
  }
  if (isRuleError(checked)) {
    return checked;
  }
  if (text === 'dup') {
    return { error: `「${key}」在文件里出现了两次，先请作者合并（不猜改哪一节）。未落盘。` };
  }
  return plan(text, wsMode, value, { recognized: checked.recognized ? [checked.recognized] : [], touched: [key] });
}

// ---------------------------------------------------------------- 一个字段

function planField(input: PlanInput, kind: ObjectKind, field: string): PlanResult {
  const base = input.exists && input.disk !== undefined ? input.disk : input.template;
  const wsMode: WriteMode = input.exists ? 'overwrite' : 'create';
  const raw = input.content.trim();
  const fm = inspectFrontmatter(base);
  const current = fm.frontmatter[field];
  const currentList = Array.isArray(current) ? current : current ? [current] : [];
  const hasCurrent = currentList.some((v) => v.trim());
  const notes: string[] = [];
  if (!fm.hasFence && kind === 'plot') {
    notes.push('这份细纲原来没有 frontmatter（作者手写的），补了一段；从此它和正文之间记指纹，改细纲后正文会提示与细纲对不上。');
  }
  if (!raw) {
    if (input.mode !== 'overwrite') {
      return { error: `${field} 没给值。要删掉这个字段用 mode=overwrite 加空的 content。未落盘。` };
    }
    if (!hasCurrent) {
      return plan(base, wsMode, '', { recognized: [`${field} 本来就没写`], touched: [field] });
    }
    return plan(setFrontmatterField(base, field, undefined), wsMode, '', { recognized: [`删掉了 ${field}`], touched: [field] });
  }
  const chk = validateField(field, raw);
  if (isRuleError(chk)) {
    return chk;
  }
  let value: FieldValue = chk.value;
  let shown = chk.shown;
  if (input.mode === 'create' && hasCurrent) {
    return { error: `${field} 已经有值（${currentList.join('、')}）。替换用 mode=overwrite${ARRAY_FIELDS.includes(field) ? '，加几项用 mode=append' : ''}。未落盘。` };
  }
  if (input.mode === 'append') {
    if (!ARRAY_FIELDS.includes(field) || !Array.isArray(value)) {
      return { error: `${field} 只有一个值，不能追加；替换用 mode=overwrite。未落盘。` };
    }
    const merged = [...currentList.filter((v) => v.trim())];
    for (const v of value) {
      if (!merged.includes(v)) {
        merged.push(v);
      }
    }
    value = merged;
    shown = merged.join('、');
  }
  return plan(setFrontmatterField(base, field, value), wsMode, raw, { recognized: [`${field} 改为：${shown}`], notes, touched: [field] });
}
