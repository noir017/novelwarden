/**
 * 角色卡与设定条目**按章切片**（设计稿 docs/design/specs/2026-12-16-chapter-sliced-cards-design.md）：写第 N 章时只看第 N 章之前的样子。
 * **纯函数、零 I/O**；`brief`、`write`、正文期 `@` 引用、`discuss`、工程页「按章看」都经这里（context/layers/select.ts 的 `sliceOf`）。
 *
 * 一张卡（一条设定）= 底稿 + 「变化」一节 + 「暗设」一节：
 *
 * ```markdown
 * ## 人物关系
 * - 与沈氏：客栈初遇，彼此试探
 *
 * ## 变化
 * - 第 12 章 · 外貌：左臂留下一道刀疤
 * - 第 40 章 · 身份〔替换〕：青云宗宗主
 * - 第 41 章 · 人物关系〔替换〕：与沈氏：结为夫妻
 *
 * ## 暗设
 * - 〈名册上的人〉他自己就是那份烧毁的名册上的人
 * ```
 *
 * - **变化**：第 K 章发生的长期改变，写第 N 章时 K < N 才带（与「状态变更」的「第 K 章之后」同一个口径）。缺省追加到那一节末尾；
 *   `〔替换〕` 从第 K 章起换掉整节，「人物关系」按行首「与谁」逐条换。没写节名、节名认不出的进「其他变化」。
 * - **暗设**：一条一条认（有列表记号按行，没有按段），条首 `〈伏笔名〉` 挂到叙事线的伏笔；那条伏笔在第 N 章之前**实际**「收」过，
 *   这一条就当明面带（第 27 条放宽）。没挂的永不按章揭开。
 * - **底稿**：写着「第 M 章」（M ≥ N）的行不带；`baseThrough ≥ N` 时无法区分哪句属于第 N 章之前，正文视角暂不放出底稿并标「待查」
 *   （`< N` 的「变化」与已揭开暗设照常带；全量阅读与 `discuss` 照旧可读）。
 *
 * 没有「变化」一节的卡照样是这个格式（整张就是底稿），不为旧格式另写分支。认不出的行不带、不抛（第 1 条），计数交给调用方写进明细。
 */
import { asNumber, hasContent, parseMarkdown } from './markdown';
import { threadKey } from './threadFile';
import type { ThreadEvent } from './threadFile';
import { parseNumber } from './timelineFile';
import { CHANGES_KEY, CHARACTER_BASE_KEYS } from './types';
import type { CharacterCard, CharacterSections } from './types';

// ---------------------------------------------------------------- 章号

/** 文字里的「第 N 章」：阿拉伯、全角、中文数字都认。写入回执（tools/novel/writeRules.ts）与切片共用这一条。 */
export const CHAPTER_REF = /第\s*([0-9０-９〇零一二两三四五六七八九十百千]+)\s*章/gu;

/** 一行里写到的章号（认不出数字的不算）。 */
export function chapterNosIn(text: string): number[] {
  const out: number[] = [];
  for (const m of (text ?? '').matchAll(CHAPTER_REF)) {
    const n = parseNumber(m[1]);
    if (n !== undefined && n > 0) {
      out.push(n);
    }
  }
  return out;
}

/** 文字里写了「第 N 章」的行：`{ line（1 基）, text }`。 */
export function chapterNoRefs(text: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  (text ?? '').split(/\r?\n/).forEach((l, i) => {
    if (chapterNosIn(l).length > 0) {
      out.push({ line: i + 1, text: l.trim() });
    }
  });
  return out;
}

// ---------------------------------------------------------------- 「变化」一节

/** 「变化」一节的一行。 */
export interface ChangeLine {
  /** 这件事发生在第几章。 */
  chapter: number;
  /** 节名，没写是空串（也可能是认不出的节，应用时进「其他变化」）。 */
  section: string;
  /** `〔替换〕`：从第 K 章起换掉整节；缺省追加。 */
  replace: boolean;
  text: string;
}

/** 认不出的一行（`check` 与写入校验列出）。 */
export interface ChangeIssue {
  /** 这一节里的第几行（1 基）。 */
  line: number;
  text: string;
}

/** 一行变化最多几个字（机器写的截到这么长；作者写的照收）。 */
export const CHANGE_TEXT_MAX = 80;

const LIST_MARKER = /^\s*(?:[-*+·•]|\d+[.、)．])\s*/u;
const NOTHING = /^[（(]?\s*(?:无|暂无|没有)\s*[)）]?$/u;
const CHANGE_HEAD = /^第\s*([0-9０-９〇零一二两三四五六七八九十百千]+)\s*章(?:起|之后|以后|后)?/u;
const SEPARATORS = /^[\s·・\-—｜|]+|[\s·・\-—｜|]+$/gu;
const MODE_TAG = /[〔【[（(]\s*(替换|追加)\s*[〕】\]）)]/u;
const MODE_TAG_TAIL = /\s*[〔【[（(]\s*(替换|追加)\s*[〕】\]）)]\s*$/u;

/** 空行、占位、「（无）」：不算一行，也不算认不出。 */
function blankLine(raw: string): boolean {
  const line = raw.replace(LIST_MARKER, '').trim();
  return !hasContent(line) || NOTHING.test(line);
}

/**
 * 读一行变化：`第 K 章 · 节名〔替换〕：内容`。分隔写 `·` `・` `-` `｜` 空格都认，括号 `〔〕` `【】` `[]` `（）` 都认，冒号全角半角都认；
 * `〔替换〕` 写在行尾也认。不是「第 K 章」开头、或冒号后面没字的返回 undefined。**绝不抛。**
 */
export function parseChangeLine(raw: string): ChangeLine | undefined {
  const line = (raw ?? '').replace(LIST_MARKER, '').trim();
  const head = CHANGE_HEAD.exec(line);
  if (!head) {
    return undefined;
  }
  const chapter = parseNumber(head[1]);
  if (chapter === undefined || !(chapter > 0)) {
    return undefined;
  }
  const rest = line.slice(head[0].length).replace(SEPARATORS, '');
  const colon = rest.search(/[：:]/u);
  let pre = colon >= 0 ? rest.slice(0, colon) : '';
  let text = colon >= 0 ? rest.slice(colon + 1) : rest;
  let replace = false;
  const tag = MODE_TAG.exec(pre);
  if (tag) {
    replace = tag[1] === '替换';
    pre = pre.replace(MODE_TAG, '');
  } else {
    const tail = MODE_TAG_TAIL.exec(text);
    if (tail) {
      replace = tail[1] === '替换';
      text = text.slice(0, tail.index);
    }
  }
  text = text.trim();
  if (!text) {
    return undefined;
  }
  return { chapter, section: pre.replace(SEPARATORS, '').trim(), replace, text };
}

/** 读「变化」一节：认得出的按出现顺序，认不出的另列（空行、占位、「（无）」两边都不算）。 */
export function parseChanges(text: string): { changes: ChangeLine[]; issues: ChangeIssue[] } {
  const changes: ChangeLine[] = [];
  const issues: ChangeIssue[] = [];
  (text ?? '').split(/\r?\n/).forEach((raw, i) => {
    if (blankLine(raw)) {
      return;
    }
    const c = parseChangeLine(raw);
    if (c) {
      changes.push(c);
    } else {
      issues.push({ line: i + 1, text: raw.trim() });
    }
  });
  return { changes, issues };
}

/** 写回去的样子：`- 第 K 章 · 节名〔替换〕：内容`（没写节名就是 `- 第 K 章：内容`）。 */
export function renderChangeLine(c: ChangeLine): string {
  const mode = c.replace ? '〔替换〕' : '';
  return c.section ? `- 第 ${c.chapter} 章 · ${c.section}${mode}：${c.text}` : `- 第 ${c.chapter} 章${mode}：${c.text}`;
}

/** 认「同一行变化」用：章号、节名、模式与内容归一后相同（去掉空白与标点）。 */
export function changeKey(c: ChangeLine): string {
  const norm = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, '');
  return `${c.chapter}|${norm(c.section)}|${c.replace ? 1 : 0}|${norm(c.text)}`;
}

/**
 * 整理任务（更新角色卡、整合设定）交回来的变化行并进已有的：**已有的一个字不改**，新的接在后面、同一行（原样重抄的）不重复。新行的
 * 章号不在 `chapters`（这一批读的章）里就记成这一批最后一章（宁晚勿早：晚了只是少带，早了就是剧透）；内容截到 {@link CHANGE_TEXT_MAX} 字。
 * 返回新的「变化」一节全文与这次加了几行。
 */
export function mergeChanges(current: string, proposed: string, batch: { chapters: readonly number[] }): { text: string; added: ChangeLine[] } {
  const known = new Set(parseChanges(current).changes.map(changeKey));
  const last = batch.chapters.length > 0 ? Math.max(...batch.chapters) : undefined;
  const allowed = new Set(batch.chapters);
  const added: ChangeLine[] = [];
  for (const c of parseChanges(proposed).changes) {
    if (last === undefined) {
      break;
    }
    // 原样重抄的旧行先挡掉，再把落不进这一批的挪到批末。
    if (known.has(changeKey(c))) {
      continue;
    }
    const chapter = allowed.has(c.chapter) ? c.chapter : last;
    const line = { ...c, chapter, text: Array.from(c.text).slice(0, CHANGE_TEXT_MAX).join('') };
    const key = changeKey(line);
    if (!known.has(key)) {
      known.add(key);
      added.push(line);
    }
  }
  const kept = hasContent(current) && !NOTHING.test(current.trim()) ? current.trim() : '';
  const text = [kept, ...added.map(renderChangeLine)].filter(Boolean).join('\n');
  return { text, added };
}

/**
 * 整理任务（更新角色卡、提取角色）交回来的底稿五节并进已有的：真写了东西的才换；漏写、占位、只写「无」的照留原来的（`kept`）——
 * 模型一次只看得见几章正文，没提到不等于没有，换成空的就是把作者写的丢了（第 3 条）。`changed`：底稿变了没有，只差空白不算。
 */
export function mergeBase(current: CharacterSections, proposed: CharacterSections): { sections: CharacterSections; changed: boolean; kept: string[] } {
  const written = (text: string | undefined) => (text ?? '').split(/\r?\n/).some((line) => !blankLine(line));
  const bare = (text: string | undefined) => (hasContent(text) ? (text ?? '').replace(/\s+/g, '') : '');
  const sections = { ...current };
  const kept: string[] = [];
  let changed = false;
  for (const key of CHARACTER_BASE_KEYS) {
    if (written(proposed[key])) {
      changed ||= bare(proposed[key]) !== bare(current[key]);
      sections[key] = proposed[key].trim();
    } else if (written(current[key])) {
      kept.push(key);
    }
  }
  return { sections, changed, kept };
}

// ---------------------------------------------------------------- 「暗设」一节

/** 暗设的一条。 */
export interface HiddenItem {
  /** 去掉条首 `〈伏笔名〉` 之后的真相。 */
  text: string;
  /** 条首挂的伏笔名。 */
  foreshadowing?: string;
}

const LINK_HEAD = /^[〈<]\s*([^〉>]+?)\s*[〉>]\s*/u;

/**
 * 暗设一条一条认：有列表记号按行分（续行归上一条），没有按空行分段，只有一段就是一条。条首 `〈伏笔名〉`（`<>` 也认；书名号《》不认，
 * 那常是真相里写到的书名）是挂的伏笔。
 * 空的、占位、「无」不算。**绝不抛。**
 */
export function parseHiddenItems(text: string): HiddenItem[] {
  const t = (text ?? '').trim();
  if (!hasContent(t) || NOTHING.test(t)) {
    return [];
  }
  const lines = t.split(/\r?\n/);
  const listed = lines.some((l) => LIST_MARKER.test(l) && !/^\s/.test(l) && l.trim() !== '');
  const raws: string[] = [];
  if (listed) {
    for (const l of lines) {
      if (!l.trim()) {
        continue;
      }
      if (LIST_MARKER.test(l) && !/^\s/.test(l)) {
        raws.push(l.replace(LIST_MARKER, '').trim());
      } else if (raws.length > 0) {
        raws[raws.length - 1] += `\n${l.trim()}`;
      } else {
        raws.push(l.trim());
      }
    }
  } else {
    raws.push(...t.split(/\r?\n\s*\r?\n/).map((p) => p.trim()));
  }
  const out: HiddenItem[] = [];
  for (const raw of raws) {
    const link = LINK_HEAD.exec(raw);
    const body = (link ? raw.slice(link[0].length) : raw).trim();
    if (!hasContent(body) || NOTHING.test(body)) {
      continue;
    }
    out.push({ text: body, ...(link && link[1].trim() ? { foreshadowing: link[1].trim() } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------- 揭开表

/** 伏笔（`threadKey` 归一）→ 实际「收」它的章（升序）。各章细纲「叙事线」一节里同步过的「收」，计划的不算，「弃」不算。 */
export type RevealIndex = ReadonlyMap<string, readonly number[]>;

/** 从叙事线事件（`ThreadBook` 各线与「未归属的伏笔」的 `events`）建揭开表。 */
export function revealIndexOf(events: Iterable<Pick<ThreadEvent, 'chapter' | 'planned' | 'type' | 'foreshadowing'>>): RevealIndex {
  const out = new Map<string, number[]>();
  for (const e of events) {
    if (e.planned || e.type !== '收' || !e.foreshadowing) {
      continue;
    }
    const key = threadKey(e.foreshadowing);
    const list = out.get(key) ?? out.set(key, []).get(key)!;
    if (!list.includes(e.chapter)) {
      list.push(e.chapter);
    }
  }
  for (const list of out.values()) {
    list.sort((a, b) => a - b);
  }
  return out;
}

/** 这条伏笔在第 `before` 章之前最早「收」在第几章；没收过是 undefined。`before` 给 `Infinity` 就是全书。 */
export function revealedBefore(index: RevealIndex, foreshadowing: string, before: number): number | undefined {
  const first = index.get(threadKey(foreshadowing))?.[0];
  return first !== undefined && first < before ? first : undefined;
}

// ---------------------------------------------------------------- 切片

/** 要切的一份：底稿各节（按文件里的顺序）、「变化」与「暗设」原文、`baseThrough`。 */
export interface SliceDoc {
  /** 底稿各节：`key` 是节名，设定条目第一个 `##` 之前那一段是空串。 */
  base: { key: string; text: string }[];
  changes: string;
  hidden: string;
  baseThrough?: number;
}

/**
 * 怎么切：
 *
 * - `prose`（正文阶段：`write`、`brief`、正文期 `@` 引用、「按章看」）：第 `no` 章之前的变化应用进底稿，底稿里写着第 `no` 章及之后
 *   的行不带，暗设只带挂的伏笔在 `no` 之前收过的；`no` 不是有限数时变化全带、底稿不筛、暗设带收过的。
 * - `plan`（讨论、规划）：不切——底稿原样，变化行原样列出，暗设全带、逐条标揭开没有。
 */
export interface SliceOptions {
  mode: 'prose' | 'plan';
  no: number;
  reveals: RevealIndex;
}

/** 当明面带的一条暗设：第 `chapter` 章揭开（它挂的伏笔收在那一章）。 */
export interface RevealedItem extends HiddenItem {
  chapter: number;
}

export interface Slice {
  mode: 'prose' | 'plan';
  /** 底稿各节：`prose` 时应用过变化、去掉了写着后文章号的行；`plan` 时原样。 */
  base: { key: string; text: string }[];
  /** `prose`：没写节名或节名认不出的变化（带「第 K 章起」）；`plan`：全部变化行原样。一条一行，不带项目符号。 */
  others: string[];
  /** 当明面带的暗设（`prose`），或已揭开的（`plan`）。 */
  revealed: RevealedItem[];
  /** 没揭开的暗设：`prose` 时剥掉（只计数），`plan` 时照带。 */
  hidden: HiddenItem[];
  /** 按设计没带的：第 N 章及之后的变化几条。 */
  later: number;
  /** 按设计没带的：底稿里写着第 N 章及之后章号的行数。 */
  refLines: number;
  /** 「变化」一节里认不出的行（不带）。 */
  issues: number;
  /** N ≤ `baseThrough` 时是 `baseThrough`：底稿可能含第 N 章及之后的事。 */
  baseThrough?: number;
}

const RELATIONS_KEY = '人物关系';

/** 认节名用的写法：去掉空白与常见标点（与 model/markdown.ts 的 `normalizeSectionKey` 同一个口径）。 */
function sectionKey(s: string): string {
  return s.replace(/[\s·・、,，.。:：/-]/g, '').toLowerCase();
}

/** 「人物关系」一行是关于谁的：去掉项目符号与开头的「与 / 和 / 跟」，冒号前那一截。没有冒号是 undefined。 */
function relationOf(line: string): string | undefined {
  const t = line.replace(LIST_MARKER, '').trim().replace(/^(?:与|和|跟|同)/u, '');
  const at = t.search(/[：:]/u);
  return at > 0 ? sectionKey(t.slice(0, at)) : undefined;
}

function isList(text: string): boolean {
  return text.split(/\r?\n/).some((l) => /^\s*[-*+]\s/.test(l));
}

/** 把一条变化接到一节末尾：列表接成新的一条，散文另起一行。 */
function appendTo(text: string, addition: string): string {
  const t = text.trim();
  if (!hasContent(t)) {
    return addition;
  }
  return isList(t) ? `${t}\n- ${addition}` : `${t}\n${addition}`;
}

/**
 * 按章切一份（{@link SliceOptions}）。**纯函数、绝不抛**：认不出的变化行不带，只计数。
 */
export function sliceDoc(doc: SliceDoc, opts: SliceOptions): Slice {
  const { changes, issues } = parseChanges(doc.changes);
  const items = parseHiddenItems(doc.hidden);
  const finite = Number.isFinite(opts.no);
  const revealOf = (item: HiddenItem): number | undefined =>
    item.foreshadowing ? revealedBefore(opts.reveals, item.foreshadowing, opts.mode === 'plan' ? Infinity : opts.no) : undefined;
  const revealed: RevealedItem[] = [];
  const hidden: HiddenItem[] = [];
  for (const item of items) {
    const at = revealOf(item);
    if (at !== undefined) {
      revealed.push({ ...item, chapter: at });
    } else {
      hidden.push(item);
    }
  }
  const baseThrough = finite && opts.mode === 'prose' && doc.baseThrough !== undefined && opts.no <= doc.baseThrough ? doc.baseThrough : undefined;

  if (opts.mode === 'plan') {
    return {
      mode: 'plan',
      base: doc.base.map((s) => ({ key: s.key, text: s.text.trim() })),
      others: [
        ...changes.map((c) => renderChangeLine(c).replace(/^- /, '')),
        ...issues.map((x) => x.text.replace(LIST_MARKER, '')),
      ],
      revealed,
      hidden,
      later: 0,
      refLines: 0,
      issues: 0,
    };
  }

  // 底稿：baseThrough ≥ N 时无法区分哪句属于第 N 章之前，正文视角扣留底稿（只保留节壳承接 < N 的变化）；
  // 否则仅去掉写着第 N 章及之后章号的行。
  let refLines = 0;
  const base = doc.base.map((s) => {
    if (baseThrough !== undefined) {
      return { key: s.key, text: '' };
    }
    if (!finite) {
      return { key: s.key, text: s.text.trim() };
    }
    const kept = s.text.split(/\r?\n/).filter((l) => {
      const late = chapterNosIn(l).some((n) => n >= opts.no);
      if (late) {
        refLines++;
      }
      return !late;
    });
    return { key: s.key, text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
  });

  // 变化：K < N 的按章号升序应用（同一章按写的顺序）。
  const applicable = changes
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => !finite || c.chapter < opts.no)
    .sort((x, y) => x.c.chapter - y.c.chapter || x.i - y.i)
    .map(({ c }) => c);
  const later = changes.length - applicable.length;
  const others: string[] = [];
  for (const c of applicable) {
    const label = `（第 ${c.chapter} 章起）`;
    const target = c.section ? base.find((s) => s.key !== '' && sectionKey(s.key) === sectionKey(c.section)) : undefined;
    if (!target) {
      others.push(`${label}${c.section ? `${c.section}：` : ''}${c.text}`);
      continue;
    }
    if (!c.replace) {
      target.text = appendTo(target.text, `${label}${c.text}`);
      continue;
    }
    const who = sectionKey(target.key) === sectionKey(RELATIONS_KEY) ? relationOf(c.text) : undefined;
    if (who === undefined) {
      target.text = `${label}${c.text}`;
      continue;
    }
    const lines = target.text.split(/\r?\n/);
    const at = lines.findIndex((l) => relationOf(l) === who);
    const replacement = `- ${label}${c.text}`;
    if (at < 0) {
      target.text = appendTo(target.text, `${label}${c.text}`);
    } else {
      target.text = lines
        .map((l, i) => (i === at ? replacement : l))
        .filter((l, i) => i === at || relationOf(l) !== who)
        .join('\n');
    }
  }

  return {
    mode: 'prose',
    base,
    others,
    revealed,
    hidden,
    later,
    refLines,
    issues: issues.length,
    ...(baseThrough !== undefined ? { baseThrough } : {}),
  };
}

// ---------------------------------------------------------------- 两种文件 → SliceDoc

/** 角色卡：底稿五节、「变化」、「暗设」。 */
export function cardDoc(card: Pick<CharacterCard, 'sections' | 'baseThrough'>): SliceDoc {
  return {
    base: CHARACTER_BASE_KEYS.map((key) => ({ key, text: card.sections[key] ?? '' })),
    changes: card.sections[CHANGES_KEY] ?? '',
    hidden: card.sections.暗设 ?? '',
    ...(card.baseThrough !== undefined ? { baseThrough: card.baseThrough } : {}),
  };
}

const H2 = /^##(?!#)\s*(.+?)\s*$/u;
const HIDDEN_PREFIX = '暗设';

/**
 * 设定条目（或 `@` 引用的整份文件）的正文 → {@link SliceDoc}：按二级标题分节，第一个 `##` 之前那一段是空串那一节；以「暗设」开头的标题
 * （`## 暗设（未揭示）` 也算，与 model/loreFile.ts 拆暗设同一个口径）进 `hidden`，有几节都收；「变化」进 `changes`；其余是底稿。
 */
export function bodyDoc(body: string, baseThrough?: number): SliceDoc {
  const base: { key: string; text: string }[] = [];
  const changes: string[] = [];
  const hidden: string[] = [];
  let current: { kind: 'base' | 'changes' | 'hidden'; key: string; lines: string[] } = { kind: 'base', key: '', lines: [] };
  const flush = (): void => {
    const text = current.lines.join('\n').trim();
    if (current.kind === 'changes') {
      changes.push(text);
    } else if (current.kind === 'hidden') {
      hidden.push(text);
    } else if (current.key !== '' || text) {
      base.push({ key: current.key, text });
    }
  };
  for (const line of (body ?? '').split(/\r?\n/)) {
    const h = H2.exec(line.trim());
    if (h) {
      flush();
      const title = h[1].replace(/[:：]\s*$/u, '').trim();
      const kind = sectionKey(title).startsWith(HIDDEN_PREFIX) ? 'hidden' : sectionKey(title) === sectionKey(CHANGES_KEY) ? 'changes' : 'base';
      current = { kind, key: title, lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  flush();
  return {
    base,
    changes: changes.filter(Boolean).join('\n'),
    hidden: hidden.filter(Boolean).join('\n\n'),
    ...(baseThrough !== undefined ? { baseThrough } : {}),
  };
}

const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u;

/**
 * 一份文件的原文（正文期 `@` 引用的整张角色卡、整条设定）→ frontmatter 那一段原样（`head`）+ 正文的 {@link SliceDoc}（{@link bodyDoc}，
 * `baseThrough` 取自 frontmatter）。
 */
export function rawFileDoc(text: string): { head: string; doc: SliceDoc } {
  const m = FRONTMATTER.exec(text ?? '');
  const head = m ? m[0].trimEnd() : '';
  const n = asNumber(parseMarkdown(text ?? '').frontmatter.baseThrough);
  return { head, doc: bodyDoc(m ? (text ?? '').slice(m[0].length) : (text ?? ''), n !== undefined && n > 0 ? Math.floor(n) : undefined) };
}

const SENSITIVE_HEAD_KEY = /^(brief|aliases|keywords)\s*:/i;
const ANY_HEAD_KEY = /^[A-Za-z0-9_-]+\s*:/;

/**
 * 正文期 `@` 引用整份文件时清洗 frontmatter：
 * - `baseThrough ≥ N`（底稿已暂扣）时剥掉可能藏有后文信息的 `brief` / `aliases` / `keywords`；
 * - 否则仅去掉这些字段里写了第 N 章及之后章号的行。
 * 讨论（`plan`）或未传有限章号时原样返回。
 */
export function sanitizeSliceHead(head: string, slice: Slice, no: number): string {
  if (!head || slice.mode !== 'prose') {
    return head;
  }
  const withholdAll = slice.baseThrough !== undefined;
  const finite = Number.isFinite(no);
  if (!withholdAll && !finite) {
    return head;
  }
  const lines = head.split(/\r?\n/);
  const out: string[] = [];
  let inSensitiveList = false;
  let dropSensitiveList = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '---') {
      inSensitiveList = false;
      dropSensitiveList = false;
      out.push(line);
      continue;
    }
    if (SENSITIVE_HEAD_KEY.test(trimmed)) {
      if (withholdAll) {
        inSensitiveList = true;
        dropSensitiveList = true;
        continue;
      }
      if (chapterNosIn(line).some((n) => n >= no)) {
        inSensitiveList = true;
        dropSensitiveList = true;
        continue;
      }
      inSensitiveList = true;
      dropSensitiveList = false;
      out.push(line);
      continue;
    }
    if (inSensitiveList && (/^\s+-\s/.test(line) || /^\s+/.test(line))) {
      if (dropSensitiveList) {
        continue;
      }
      if (chapterNosIn(line).some((n) => n >= no)) {
        continue;
      }
      out.push(line);
      continue;
    }
    if (ANY_HEAD_KEY.test(trimmed)) {
      inSensitiveList = false;
      dropSensitiveList = false;
    }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * 正文阶段写第 `no` 章时，这条设定能否参与隐式召回（R1 关键词、一层连带、词法兜底）：
 * - 明确适用于开篇的基础设定（无 `baseThrough` 且有开篇明面内容，或 `baseThrough < no`）保留；
 * - 前文（`< no`）定稿里已出现、或有 `< no` 的变化 / 已揭开暗设的保留；
 * - 仅在后文整理且前文无任何可见依据的纯后文条目（`baseThrough ≥ no` 且前文未出场、无 `< no` 变化/揭开，或空底稿仅有 `≥ no` 变化）
 *   在第 `no` 章不可见，避免标题、关键词或连带关系提前剧透。
 */
export function isLoreVisibleAt(
  entry: { brief: string; baseThrough?: number },
  slice: Slice,
  no: number,
  priorChapters: readonly number[],
  explicit = false
): boolean {
  if (slice.mode !== 'prose' || !Number.isFinite(no) || explicit) {
    return true;
  }
  if (priorChapters.some((c) => c < no)) {
    return true;
  }
  if (slice.others.length > 0 || slice.revealed.length > 0) {
    return true;
  }
  if (slice.baseThrough !== undefined) {
    // 底稿已扣留：slice.base 里非空的内容只能来自 < N 的变化行。
    return slice.base.some((s) => hasContent(s.text));
  }
  if (slice.base.some((s) => hasContent(s.text))) {
    return true;
  }
  const brief = (entry.brief ?? '').trim();
  return hasContent(brief) && !chapterNosIn(brief).some((n) => n >= no);
}

// ---------------------------------------------------------------- 渲染

/** 正文阶段「其他变化」与讨论时「变化」两节的标题。 */
export const OTHER_CHANGES_TITLE = '其他变化';
/** 正文阶段当明面带的暗设那一节的标题。 */
export const REVEALED_TITLE = '已揭开的暗设';

/** 一条已揭开的暗设：`第 R 章揭开：真相`。 */
export function describeRevealed(item: RevealedItem): string {
  return `第 ${item.chapter} 章揭开：${oneLine(item.text)}`;
}

/** 讨论、规划时暗设的一条：`真相（第 R 章已揭开 / 未揭开）`。 */
export function describeHiddenForPlan(item: HiddenItem | RevealedItem): string {
  const at = 'chapter' in item ? `（第 ${item.chapter} 章已揭开${item.foreshadowing ? `，伏笔〈${item.foreshadowing}〉` : ''}）` : `（未揭开${item.foreshadowing ? `，挂伏笔〈${item.foreshadowing}〉` : ''}）`;
  return `${oneLine(item.text)}${at}`;
}

function oneLine(text: string): string {
  return (text ?? '').replace(/\s*\n\s*/g, ' ').trim();
}

/**
 * 切好的一份写回 Markdown（设定条目、`@` 引用的整份文件、工程页「按章看」）：底稿各节（第一段没有标题）、「其他变化」/「变化」、
 * 已揭开的暗设；`plan` 时最后是 `hiddenTitle`（缺省「暗设」）一节，逐条标揭开没有。
 */
export function renderSliceBody(slice: Slice, opts: { hiddenTitle?: string } = {}): string {
  const parts: string[] = [];
  for (const s of slice.base) {
    if (!hasContent(s.text)) {
      continue;
    }
    parts.push(s.key ? `## ${s.key}\n\n${s.text.trim()}` : s.text.trim());
  }
  if (slice.others.length > 0) {
    parts.push(`## ${slice.mode === 'plan' ? CHANGES_KEY : OTHER_CHANGES_TITLE}\n\n${slice.others.map((l) => `- ${l}`).join('\n')}`);
  }
  if (slice.mode === 'prose') {
    if (slice.revealed.length > 0) {
      parts.push(`## ${REVEALED_TITLE}\n\n${slice.revealed.map((r) => `- ${describeRevealed(r)}`).join('\n')}`);
    }
  } else {
    const all = [...slice.revealed, ...slice.hidden];
    if (all.length > 0) {
      parts.push(`## ${opts.hiddenTitle ?? HIDDEN_PREFIX}\n\n${all.map((r) => `- ${describeHiddenForPlan(r)}`).join('\n')}`);
    }
  }
  return parts.join('\n\n');
}

/**
 * 按设计没带的那几样，一句话（进 `brief` 的「省略」与 `write` 的明细，第 2 条）。都没有是空串。`hidden: false`：不数没揭开的暗设
 * （`write` 的明细另有一句「暗设没带」说怎么揭开）。
 */
export function describeSliceCut(slice: Slice, no: number, opts: { hidden?: boolean } = {}): string {
  if (slice.mode !== 'prose') {
    return '';
  }
  return [
    slice.later > 0 ? `第 ${Number.isFinite(no) ? no : 'N'} 章及之后的变化 ${slice.later} 条` : '',
    opts.hidden !== false && slice.hidden.length > 0 ? `未揭开的暗设 ${slice.hidden.length} 条` : '',
    slice.refLines > 0 ? `底稿里写着后文章号的 ${slice.refLines} 行` : '',
    slice.issues > 0 ? `认不出的变化行 ${slice.issues} 行` : '',
  ]
    .filter(Boolean)
    .join('、');
}

/** 底稿待查那一句：`⚠ 待查：底稿含到第 B 章，无法区分第 N 章之前的内容，暂不放出底稿`。不用提醒是空串。 */
export function describeBaseThrough(slice: Slice, no: number): string {
  return slice.baseThrough !== undefined
    ? `⚠ 待查：底稿含到第 ${slice.baseThrough} 章，无法区分第 ${no} 章之前的内容，暂不放出底稿（核对全量请用 read）`
    : '';
}
