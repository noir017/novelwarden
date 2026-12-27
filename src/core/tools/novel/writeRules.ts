/**
 * `write` / `edit` 落盘前的**当场校验**（MCP 领域抽象设计稿 6.3、6.4、第 7 节）：外部 agent 看到的拒写文案与「认出了什么」的
 * 回执都集中在这里。**纯函数、零 I/O、绝不抛**：要读盘的事实（角色卡名单、线名、第 N 章正文……）由调用方读好放进
 * {@link WriteFacts}，这里只判。
 *
 * 为什么不直接用 model 层的解析器：那些解析器照第 1 条「什么都收」——认不出的行悄悄跳过、超长的悄悄截断（设定的说明、
 * 叙事线里对不上线名的事件）。作者手改时这是对的，agent 写进来时这等于「写了但程序没认」，它还以为记上了。所以这一层
 * 复用同一批解析器与常量，只把「解析器会悄悄丢掉或改掉的那一行」挑出来拒写，并给出标准写法。
 *
 * 两条原则（设计稿 6.4）：
 *
 * - **格式认不出就拒写**（确定判断）：哪一节第几行、原文、标准写法、例句，结尾一律「未落盘。」；
 * - **内容疑似越界只提示**（启发式）：角色卡、设定、线文件里写了「第 N 章」照常落盘，回执里说一句该写到哪
 *   （会误伤「《剑经》第三章」这类书中书的章回）。
 *
 * 写入方（writePlan.ts / write.ts / edit.ts）按「这次新出现的行」调用（`fresh`）：老文件里原有的不规范行不挡这次修改，
 * 条数上限按改完的整节算。
 */
import type { LoreEntry } from '../../model/types';
import type { ObjectKind } from './locator';
import { hasContent, inspectFrontmatter, asBoolean, asString } from '../../model/markdown';
import { parseStateLines } from '../../model/castState';
import { LORE_ENTRY_LIMITS, LORE_LINE_LIMITS, PLOT_LORE_KEY, createLoreLookup, normalizeLoreName } from '../../model/loreFile';
import { PLOT_THREADS_KEY, parsePlotThreadLine } from '../../model/plotThreads';
import { PLOT_TIME_KEY } from '../../model/plotFile';
import { FORESHADOW_WHAT_MAX, THREAD_KINDS, nameProblem, parseForeshadowLine, threadKey, threadKindOf } from '../../model/threadFile';
import { TIMELINE_CALENDARS, type Timeline, isMachineEntry, parseDate, parseTimelineLine } from '../../model/timelineFile';
import { normalizeGender } from '../../model/gender';
import { chapterNoRefs, parseChangeLine } from '../../model/slice';
import { CHANGES_KEY } from '../../model/types';
import {
  NARRATIVE_POVS,
  NARRATIVE_POV_LABEL,
  PLOT_STRUCTURES,
  PLOT_STRUCTURE_LABEL,
  pickEnum,
  positiveInt,
} from '../../model/settingFile';
import { clip } from './naming';

// ---------------------------------------------------------------- 入参与结果

/** 校验要用的事实，由写入方按这次碰到的小节读好（{@link factsNeeded}）。没读的就是缺席，对应的那项检查跳过。 */
export interface WriteFacts {
  /** 这一章的章号（文案与故事时间的解析用）。 */
  chapter?: number;
  /** 角色卡的名字与别名：「状态变更」认人、「设定」里不许写人。 */
  people?: readonly { name: string; aliases: readonly string[] }[];
  /** 设定条目：「设定」一节回执里说「还没有条目」。 */
  lore?: readonly LoreEntry[];
  /** 已有的线名：「叙事线」里线上的事件必须挂在已有的线上。 */
  threads?: readonly string[];
  /** 各线文件与「未归属的伏笔」里登记过的伏笔名：「叙事线」回执说「还没有定义」。 */
  foreshadowDefined?: readonly string[];
  /** 这份线文件以外、全书已有的伏笔名：线文件「伏笔」一节查重名。 */
  foreshadowElsewhere?: readonly string[];
  /** 小说配置里的历法与起点：「故事时间」写日期时要有起点。 */
  timeline?: Pick<Timeline, 'calendar' | 'start'>;
}

/** 一节的校验结果：拒写的那一句，或者「认出了什么」与附带的提示。 */
export type SectionCheck = { error: string } | { recognized: string };

export const isRuleError = (x: SectionCheck | FieldCheck): x is { error: string } => 'error' in x;

/**
 * 细纲的协作区：同步照正文生成、agent 也可以写计划与勘误的事实小节（设计稿第 7 节）。同步更新机器写的行，「叙事线」不带〔证据〕、
 * 「故事时间」不带〔依据〕的行算手写、原样保留。
 */
export const FACT_SECTIONS: readonly string[] = ['状态变更', PLOT_LORE_KEY, PLOT_THREADS_KEY, PLOT_TIME_KEY];

/**
 * 细纲的档案区：只由 `sync` 落盘（模型照正文生成，或 `markSynced` 时 agent 用 `facts` 交、逐条核对过原句；每条带正文证据，写正文时
 * 回原文取段落），经 `write` / `edit` 一律不能写、不能改、不能删——agent 手改的事实没有证据、也对不上正文，进了上下文就是一份「看起来已同步」的假档案。frontmatter 的 `cast` /
 * `sourceHash` 同属档案区，由机器字段守卫拦（locator.ts 的 `MACHINE_FIELDS`）。
 */
export const ARCHIVE_SECTIONS: readonly string[] = ['连续性事实'];

/** 写到档案区时的拒写文案（{@link ARCHIVE_SECTIONS}）；不是档案区是 undefined。 */
export function archiveSectionProblem(kind: ObjectKind, key: string, no?: number): string | undefined {
  if (kind !== 'plot' || !ARCHIVE_SECTIONS.includes(key)) {
    return undefined;
  }
  const n = no ?? 'N';
  return (
    `「${key}」是档案区：只由 sync 照正文生成（每条带正文证据），agent 不能写、改或删。` +
    `要改这里的事实，先改正文（chapter:${n}），再 sync(chapter=${n})；不用内置模型、或只是补记，` +
    `用 sync(chapter=${n}, markSynced=true, facts=[…]) 交陈述加正文原句。未落盘。`
  );
}

/** 要读哪些事实。 */
export type FactNeed = 'people' | 'lore' | 'threads' | 'foreshadowElsewhere' | 'timeline';

/** 写这一节要读哪些事实（写入方据此按需读盘，不为一次写小节把全书读一遍）。 */
export function factsNeeded(kind: ObjectKind, section: string): FactNeed[] {
  if (kind === 'plot') {
    switch (section) {
      case '状态变更':
        return ['people'];
      case PLOT_LORE_KEY:
        return ['people', 'lore'];
      case PLOT_THREADS_KEY:
        return ['threads'];
      case PLOT_TIME_KEY:
        return ['timeline'];
      default:
        return [];
    }
  }
  return kind === 'thread' && section === '伏笔' ? ['foreshadowElsewhere'] : [];
}

// ---------------------------------------------------------------- 逐行

interface Item {
  /** 这一节里的第几行（1 基，空行也算，与 agent 交来的 content 对得上）。 */
  no: number;
  raw: string;
  /** 去掉项目符号、首尾空白之后。 */
  body: string;
}

/** 项目符号。`+` 后面要跟空白才算：「+1 天」是故事时间的写法，不是列表。 */
const BULLET = /^\s*(?:[-*•·]|\+(?=\s)|\d+[.、)．])\s*/u;
const NOTHING = /^[（(]?\s*(?:无|暂无|没有|本章无)\s*[)）]?$/u;

/** 有字的行（空行、占位不算），带行号。 */
function itemsOf(text: string): Item[] {
  const out: Item[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const body = raw.replace(BULLET, '').trim();
    if (body && hasContent(body)) {
      out.push({ no: i + 1, raw, body });
    }
  });
  return out;
}

const isNothing = (it: Item) => NOTHING.test(it.body);

/** 「这一行是这次新写的吗」：写整节时都是；追加、edit 时由调用方给（老行不挡这次修改）。 */
export type FreshLine = (raw: string) => boolean;

const ALL_FRESH: FreshLine = () => true;

function rejected(error: string): SectionCheck {
  return { error };
}

// ---------------------------------------------------------------- 各结构小节

/**
 * 校验一节。`text` 是写完之后这一节的全文（不含标题）；`fresh` 挑出这次新写的行，格式只查这些行，条数上限按整节算。
 * 不是结构小节（梗概、角色卡的身份……）一律放行、不报「认出」。
 */
export function validateSection(
  kind: ObjectKind,
  key: string,
  text: string,
  facts: WriteFacts = {},
  fresh: FreshLine = ALL_FRESH
): SectionCheck {
  if (kind === 'plot') {
    switch (key) {
      case '状态变更':
        return checkState(text, facts, fresh);
      case '连续性事实':
        // 档案区：写入方先拦（带章号的文案），这里再兜一道，谁绕过来都不收。
        return rejected(archiveSectionProblem(kind, key, facts.chapter)!);
      case PLOT_LORE_KEY:
        return checkLore(text, facts, fresh);
      case PLOT_THREADS_KEY:
        return checkThreads(text, facts, fresh);
      case PLOT_TIME_KEY:
        return checkTime(text, facts);
      default:
        return { recognized: '' };
    }
  }
  if (kind === 'thread' && key === '伏笔') {
    return checkForeshadow(text, facts, fresh);
  }
  if ((kind === 'character' || kind === 'lore') && key === CHANGES_KEY) {
    return checkChanges(text, fresh);
  }
  return { recognized: '' };
}

/**
 * 这一节能不能写成空的。细纲的「设定」「叙事线」「故事时间」三节**在不在本身就是记号**（同步时判过没有，plotFile.ts）：
 * 空着写进去会被当成「判过、什么都没有」，所以要明说。返回拒写的那一句，能空是 undefined。
 */
export function emptySectionProblem(kind: ObjectKind, key: string): string | undefined {
  if (kind !== 'plot') {
    return undefined;
  }
  switch (key) {
    case PLOT_LORE_KEY:
      return '「设定」不能写空：这一节在不在表示同步时判过没有。本章没有设定就写「（无）」。未落盘。';
    case PLOT_THREADS_KEY:
      return '「叙事线」不能写空：这一节在不在表示同步时判过没有。本章没有线上的事就写「无」。未落盘。';
    case PLOT_TIME_KEY:
      return `「故事时间」不能写空：写一行这一章开头的时间，如「${TIME_EXAMPLE}」。未落盘。`;
    default:
      return undefined;
  }
}

const TIME_EXAMPLE = '+1 天，傍晚 → 深夜';

function checkState(text: string, facts: WriteFacts, fresh: FreshLine): SectionCheck {
  const names: string[] = [];
  for (const it of itemsOf(text)) {
    if (isNothing(it) || !fresh(it.raw)) {
      continue;
    }
    const [line] = parseStateLines(it.body);
    if (it.body.startsWith('#') || !line || line.name === undefined) {
      return rejected(
        `「状态变更」第 ${it.no} 行认不出是谁的：「${clip(it.body)}」。一人一行，写成「- 名字：这一章之后的处境」，如「- 林默：左臂骨折未愈」。未落盘。`
      );
    }
    names.push(line.name);
  }
  if (names.length === 0) {
    return { recognized: '' };
  }
  const people = facts.people;
  const missing = people ? names.filter((n) => !people.some((p) => p.name === n || p.aliases.includes(n))) : [];
  return {
    recognized: `认出 ${names.length} 条状态变更：${names.join('、')}${missing.length > 0 ? `（${missing.join('、')}还没有角色卡）` : ''}`,
  };
}

/** 「设定」一行的写法：`名〔分类〕：说明`（与 model/loreFile.ts 的 `parseLoreLines` 同一个认法，那边没有导出）。 */
const LORE_BRACKETED = /^(.+?)\s*[〔【[]\s*([^〕】\]]*?)\s*[〕】\]]\s*(?:[：:]\s*(.*))?$/u;
const LORE_LINE_FORMAT = '一行一个东西：「- 名〔分类〕：本章确立的定义或规则」，分类和说明可以不写。未落盘。';

function checkLore(text: string, facts: WriteFacts, fresh: FreshLine): SectionCheck {
  const items = itemsOf(text).filter((it) => !isNothing(it));
  if (items.length > LORE_LINE_LIMITS.lines) {
    return rejected(`「设定」最多 ${LORE_LINE_LIMITS.lines} 行，写完是 ${items.length} 行。只记这一章确立或用到的东西。未落盘。`);
  }
  const people = new Set((facts.people ?? []).flatMap((p) => [p.name, ...p.aliases]).map(normalizeLoreName).filter(Boolean));
  const lookup = facts.lore ? createLoreLookup(facts.lore) : undefined;
  const seen = new Set<string>();
  const shown: string[] = [];
  const missing: string[] = [];
  for (const it of items) {
    const m = LORE_BRACKETED.exec(it.body);
    const colon = it.body.search(/[：:]/u);
    const name = (m ? m[1] : colon >= 0 ? it.body.slice(0, colon) : it.body).trim();
    const category = (m ? m[2] : '').trim();
    const note = (m ? m[3] ?? '' : colon >= 0 ? it.body.slice(colon + 1) : '').trim();
    const key = normalizeLoreName(name);
    const isFresh = fresh(it.raw);
    if (seen.has(key) && key && isFresh) {
      return rejected(`「设定」第 ${it.no} 行：「${name}」前面已经写过一行，一个东西只写一行。未落盘。`);
    }
    seen.add(key);
    if (!isFresh) {
      continue;
    }
    if (it.body.startsWith('#') || !key) {
      return rejected(`「设定」第 ${it.no} 行认不出：「${clip(it.body)}」。${LORE_LINE_FORMAT}`);
    }
    if ([...name].length > LORE_LINE_LIMITS.name) {
      return rejected(`「设定」第 ${it.no} 行认不出：「${clip(it.body)}」——名字超过 ${LORE_LINE_LIMITS.name} 字，像是一句话。${LORE_LINE_FORMAT}`);
    }
    if ([...category].length > LORE_LINE_LIMITS.category) {
      return rejected(`「设定」第 ${it.no} 行的分类超过 ${LORE_LINE_LIMITS.category} 字：「${clip(category)}」。${LORE_LINE_FORMAT}`);
    }
    if ([...note].length > LORE_LINE_LIMITS.note) {
      return rejected(
        `「设定」第 ${it.no} 行的说明超过 ${LORE_LINE_LIMITS.note} 字：只写本章确立的那一点，展开的写进设定条目（lore:${name}）。未落盘。`
      );
    }
    if (people.has(key)) {
      return rejected(`「设定」第 ${it.no} 行：「${name}」是角色卡上的人，人不记在设定里（人物这一章之后的处境写「状态变更」）。未落盘。`);
    }
    shown.push(`${name}${category ? `〔${category}〕` : ''}`);
    if (lookup && !lookup.find(name)) {
      missing.push(name);
    }
  }
  if (shown.length === 0) {
    return { recognized: '' };
  }
  return {
    recognized: `认出 ${shown.length} 条设定：${shown.join('、')}${missing.length > 0 ? `（${missing.join('、')}还没有条目）` : ''}`,
  };
}

function checkThreads(text: string, facts: WriteFacts, fresh: FreshLine): SectionCheck {
  const shown: string[] = [];
  const undefinedFore: string[] = [];
  const known = facts.threads?.map(threadKey);
  for (const it of itemsOf(text)) {
    if (isNothing(it) || !fresh(it.raw)) {
      continue;
    }
    const l = parsePlotThreadLine(it.raw);
    if (!l) {
      return rejected(
        `「叙事线」第 ${it.no} 行认不出：「${clip(it.body)}」。写成「- 线名 · 推进/关系/收束/放弃：一句话」或「- 埋/强化/收/弃〈伏笔名〉：一句话」。未落盘。`
      );
    }
    if (l.line && !l.foreshadowing && known && !known.includes(threadKey(l.line))) {
      const have = facts.threads && facts.threads.length > 0 ? `，或用已有的线：${facts.threads.join('、')}` : '';
      return rejected(`「叙事线」第 ${it.no} 行：线「${l.line}」还没有。先 write(target="thread:${l.line}") 建线${have}。未落盘。`);
    }
    shown.push(l.foreshadowing ? `${l.type}〈${l.foreshadowing}〉` : `${l.line}·${l.type}`);
    if (l.foreshadowing && facts.foreshadowDefined && !facts.foreshadowDefined.some((n) => threadKey(n) === threadKey(l.foreshadowing ?? ''))) {
      undefinedFore.push(l.foreshadowing);
    }
  }
  if (shown.length === 0) {
    return { recognized: '' };
  }
  const tail = undefinedFore.length > 0 ? `（${undefinedFore.map((n) => `〈${n}〉`).join('、')}还没有定义，算进未归属的伏笔）` : '';
  return { recognized: `认出 ${shown.length} 条叙事线：${shown.join('、')}${tail}` };
}

function checkTime(text: string, facts: WriteFacts): SectionCheck {
  const items = itemsOf(text);
  if (items.length === 0) {
    return { recognized: '' };
  }
  if (items.length > 1) {
    return rejected(`「故事时间」只写一行（这一章开头的时间），收到 ${items.length} 行。未落盘。`);
  }
  // 与 plotFile.ts 读这一节同一个口径：只去掉 `- ` 这类项目符号（「+1 天」的加号是值的一部分）。
  const body = items[0].raw.replace(/^\s*[-*•]\s+/u, '').trim();
  const got = parseTimelineLine(`第 ${facts.chapter ?? 1} 章：${body}`, facts.timeline?.calendar);
  if (!got || !('entry' in got)) {
    return rejected(
      `「故事时间」认不出「${clip(body)}」：写「${TIME_EXAMPLE}」「同日」「次日」「第 12 天」「八月十五」「回忆」这几种，行尾可加〔依据：「原文」〕。未落盘。`
    );
  }
  if (got.entry.value.kind === 'date' && facts.timeline && !facts.timeline.start) {
    return rejected('「故事时间」写了日期，但小说配置里还没有起点，算不出是第几天：先写 config#start，或者写「第 N 天」「+N 天」。未落盘。');
  }
  const whose = isMachineEntry(got.entry)
    ? '（带〔依据〕〔推测〕〔推不出〕，算机器写的：重新同步时照正文重推）'
    : '（不带〔依据〕〔推测〕〔推不出〕，算作者写的：同步不改）';
  return { recognized: `认出故事时间：${body}${whose}` };
}

/**
 * 角色卡、设定条目的「变化」一节（按章切片，model/slice.ts）：一行一条「第 K 章 · 节名：内容」，认不出的拒写并给写法——认不出的行切片时
 * 不带，写进去等于白写。「（无）」照收。
 */
function checkChanges(text: string, fresh: FreshLine): SectionCheck {
  const format =
    '一行一条写成「- 第 K 章 · 节名：内容」（K 是发生那件事的章，写第 K+1 章起才带），从第 K 章起整节换掉写「- 第 K 章 · 节名〔替换〕：内容」。未落盘。';
  const lines: string[] = [];
  for (const it of itemsOf(text)) {
    if (!fresh(it.raw) || isNothing(it)) {
      continue;
    }
    const c = parseChangeLine(it.body);
    if (!c) {
      return rejected(`「${CHANGES_KEY}」第 ${it.no} 行认不出：「${clip(it.body)}」。${format}`);
    }
    lines.push(`第 ${c.chapter} 章${c.section ? ` · ${c.section}` : ''}${c.replace ? '（替换）' : ''}`);
  }
  return lines.length === 0 ? { recognized: '' } : { recognized: `认出 ${lines.length} 条变化：${lines.join('、')}` };
}

function checkForeshadow(text: string, facts: WriteFacts, fresh: FreshLine): SectionCheck {
  const elsewhere = new Set((facts.foreshadowElsewhere ?? []).map(threadKey));
  const seen = new Set<string>();
  const names: string[] = [];
  const format = '写成「- 伏笔名：它是什么」；哪章埋、哪章收写进那一章的 plot:N#叙事线。未落盘。';
  for (const it of itemsOf(text)) {
    const isFresh = fresh(it.raw);
    const f = parseForeshadowLine(it.body);
    const key = f ? threadKey(f.name) : '';
    if (!isFresh) {
      if (key) {
        seen.add(key);
      }
      continue;
    }
    if (isNothing(it)) {
      return rejected(`「伏笔」第 ${it.no} 行：没有伏笔就让这一节空着，不写「${it.body}」（它会被当成一条叫「${it.body}」的伏笔）。未落盘。`);
    }
    if (/^第\s*[0-9０-９]+\s*章/u.test(it.body)) {
      return rejected(`「伏笔」第 ${it.no} 行是一条事件：「${clip(it.body)}」。线文件只放定义，${format}`);
    }
    if (it.body.search(/[:：]/u) < 0 || !f || it.body.startsWith('#')) {
      return rejected(`「伏笔」第 ${it.no} 行认不出：「${clip(it.body)}」。${format}`);
    }
    const problem = nameProblem(f.name);
    if (problem) {
      return rejected(`「伏笔」第 ${it.no} 行：伏笔名${problem}。${format}`);
    }
    if ([...f.what].length > FORESHADOW_WHAT_MAX) {
      return rejected(`「伏笔」第 ${it.no} 行的「是什么」超过 ${FORESHADOW_WHAT_MAX} 字：一句话说清它是什么。未落盘。`);
    }
    if (seen.has(key)) {
      return rejected(`「伏笔」第 ${it.no} 行：「${f.name}」在这一节里已经有了，一条伏笔只写一行。未落盘。`);
    }
    if (elsewhere.has(key)) {
      return rejected(`「伏笔」第 ${it.no} 行：全书已经有叫「${f.name}」的伏笔（在别的线或未归属的伏笔里），同名伏笔只留一条。未落盘。`);
    }
    seen.add(key);
    names.push(f.name);
  }
  return names.length === 0 ? { recognized: '' } : { recognized: `认出 ${names.length} 条伏笔：${names.join('、')}` };
}

// ---------------------------------------------------------------- 字段

export type FieldValue = string | number | boolean | string[];
export type FieldCheck = { error: string } | { value: FieldValue; shown: string };

/** 数组字段（追加时取并集、去重）。 */
export const ARRAY_FIELDS: readonly string[] = ['aliases', 'tags', 'keywords'];

/** 「甲、乙」「[甲, 乙]」「- 甲」逐行，三种都认。去掉引号、空项与重复。认不出（方括号没闭合）是 undefined。 */
function listOf(raw: string): string[] | undefined {
  const s = raw.trim();
  let parts: string[];
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) {
      return undefined;
    }
    parts = s.slice(1, -1).split(/[,，、]/);
  } else if (/^\s*-\s+/m.test(s) && s.split(/\r?\n/).every((l) => !l.trim() || /^\s*-\s+/.test(l))) {
    parts = s.split(/\r?\n/).map((l) => l.replace(/^\s*-\s+/, ''));
  } else if (/\r?\n/.test(s)) {
    return undefined;
  } else {
    parts = s.split(/[,，、]/);
  }
  const out: string[] = [];
  for (const p of parts) {
    const v = p.trim().replace(/^(["'「])(.*)(["'」])$/u, '$2').trim();
    if (v && !out.includes(v)) {
      out.push(v);
    }
  }
  return out;
}

function oneLine(field: string, raw: string): string | { error: string } {
  const s = raw.trim();
  return /\r?\n/.test(s) ? { error: `${field} 只写一行。未落盘。` } : s;
}

/**
 * 校验一个可写字段的值（`raw` 是 agent 给的原样，非空；清空由写入方处理）。`value` 是要写进 frontmatter 的值，
 * `shown` 进回执。各字段的认法与读的那一侧一致（settingFile.ts、threadFile.ts、gender.ts），认不出就拒写，不猜、不截断。
 */
export function validateField(field: string, raw: string): FieldCheck {
  const s = raw.trim();
  switch (field) {
    case 'aliases':
    case 'tags':
    case 'keywords': {
      const list = listOf(s);
      if (!list) {
        return { error: `${field} 认不出「${clip(s)}」：写成「甲、乙」或「[甲, 乙]」。未落盘。` };
      }
      return { value: list, shown: list.length > 0 ? list.join('、') : '（空）' };
    }
    case 'gender': {
      const g = normalizeGender(s);
      if (!g) {
        return { error: `gender 认不出「${clip(s)}」：写「男」「女」，或照原样写一个不超过 8 个字的说法（如「无性别」）。未落盘。` };
      }
      if (g !== '男' && g !== '女' && [...s].length > 8) {
        return { error: `gender 最多 8 个字，收到「${clip(s)}」。未落盘。` };
      }
      return { value: g, shown: g };
    }
    case 'brief': {
      const line = oneLine('brief', s);
      if (typeof line !== 'string') {
        return line;
      }
      if ([...line].length > LORE_ENTRY_LIMITS.brief) {
        return { error: `brief 是一句话简介，最多 ${LORE_ENTRY_LIMITS.brief} 字，收到 ${[...line].length} 字。展开的写进正文。未落盘。` };
      }
      return { value: line, shown: line };
    }
    case 'baseThrough': {
      const n = /^\d+$/.test(s) ? positiveInt(s) : undefined;
      return n === undefined
        ? { error: `baseThrough 只写正整数（底稿含到第几章），收到「${clip(s)}」；底稿里没有后文的事就删掉这个字段。未落盘。` }
        : { value: n, shown: `${n}（写第 ${n} 章及之前时提醒底稿可能含之后的事）` };
    }
    case 'alwaysInclude': {
      // 与读的那一侧同一把尺子（`listLore` 用 asBoolean）：认不出就拒写，不猜。
      const on = asBoolean(s);
      return on === undefined
        ? { error: `alwaysInclude 只写 true 或 false，收到「${clip(s)}」。未落盘。` }
        : { value: on, shown: on ? 'true（常驻底盘：写前简报与写正文总带上）' : 'false' };
    }
    case 'archived': {
      // 同一把尺子，lore 与 character 共用（locator.ts 的 FIELDS_OF 两边都有）：认不出就拒写，不猜。
      const on = asBoolean(s);
      return on === undefined
        ? { error: `archived 只写 true 或 false，收到「${clip(s)}」。未落盘。` }
        : { value: on, shown: on ? 'true（归档：关键词/一层连带/检索兜底等隐式命中跳过它，点名、@ 引用、search 不受影响）' : 'false' };
    }
    case 'kind': {
      const kind = threadKindOf(s);
      return kind ? { value: kind, shown: kind } : { error: `kind 只能是 ${THREAD_KINDS.join(' / ')}，收到「${clip(s)}」。未落盘。` };
    }
    case 'targetWords':
    case 'totalChapters':
    case 'wordsPerChapter': {
      const n = /^\d+$/.test(s) ? positiveInt(s) : undefined;
      return n === undefined ? { error: `${field} 只写正整数（阿拉伯数字），收到「${clip(s)}」。未落盘。` } : { value: n, shown: String(n) };
    }
    case 'structure': {
      const v = pickEnum(s, PLOT_STRUCTURES, PLOT_STRUCTURE_LABEL);
      return v
        ? { value: v, shown: `${v}（${PLOT_STRUCTURE_LABEL[v]}）` }
        : { error: `structure 认不出「${clip(s)}」，可用：${PLOT_STRUCTURES.map((x) => `${x}（${PLOT_STRUCTURE_LABEL[x]}）`).join('、')}。未落盘。` };
    }
    case 'pov': {
      const v = pickEnum(s, NARRATIVE_POVS, NARRATIVE_POV_LABEL);
      return v
        ? { value: v, shown: `${v}（${NARRATIVE_POV_LABEL[v]}）` }
        : { error: `pov 认不出「${clip(s)}」，可用：${NARRATIVE_POVS.map((x) => `${x}（${NARRATIVE_POV_LABEL[x]}）`).join('、')}。未落盘。` };
    }
    case 'calendar':
      return (TIMELINE_CALENDARS as readonly string[]).includes(s)
        ? { value: s, shown: s }
        : { error: `calendar 只能是 ${TIMELINE_CALENDARS.join(' / ')}，收到「${clip(s)}」。未落盘。` };
    case 'start':
      return parseDate(s)
        ? { value: s, shown: s }
        : { error: `start 认不出「${clip(s)}」：写第 1 章那一天，如「大衍三年三月初七」「2024-03-07」。未落盘。` };
    default: {
      const line = oneLine(field, s);
      return typeof line === 'string' ? { value: line, shown: line } : line;
    }
  }
}

// ---------------------------------------------------------------- 单源边界：只提示

export { chapterNoRefs };

/** 整份文字里「变化」一节的行换成空行（行号不变）：那一节本来就该写章号。 */
function blankChanges(text: string): string {
  let inside = false;
  return text
    .split(/\r?\n/)
    .map((l) => {
      const h = /^#{1,2}(?!#)\s*(.+?)\s*$/u.exec(l.trim());
      if (h) {
        inside = h[1].replace(/[:：]\s*$/u, '').trim() === CHANGES_KEY;
        return l;
      }
      return inside ? '' : l;
    })
    .join('\n');
}

const REF_HOME: Partial<Record<ObjectKind, { what: string; home: string }>> = {
  character: {
    what: '角色卡',
    home: '长期的改变写进本卡「变化」一节（「- 第 K 章 · 节名：…」，写第 K+1 章起才带），一时的处境写进那一章的 plot:N#状态变更；底稿只放不随章节变的事（写第 N 章时，底稿里写着第 N 章及之后章号的行不带）',
  },
  lore: {
    what: '设定条目',
    home: '某一章新确立、改变的规则写进本条「变化」一节（「- 第 K 章 · 节名：…」），或那一章的 plot:N#设定；底稿只放跨章不变的定义（写第 N 章时，底稿里写着第 N 章及之后章号的行不带）',
  },
  thread: { what: '线文件', home: '哪章埋、哪章收写进那一章的 plot:N#叙事线（「- 埋〈伏笔名〉：…」）；线文件只放定义' },
};

/**
 * 角色卡、设定、线文件里写了「第 N 章」时附在回执里的那一句（设计稿 6.4：只提示、不拒写）。不是这三种、没写章号是 undefined。
 * 「变化」一节本来就带章号（`section` 是它、或整份里那一节的行），不提示。
 */
export function chapterRefHint(kind: ObjectKind, text: string, section?: string): string | undefined {
  const home = REF_HOME[kind];
  if (section === CHANGES_KEY) {
    return undefined;
  }
  const refs = chapterNoRefs(kind === 'character' || kind === 'lore' ? blankChanges(text) : text);
  if (!home || refs.length === 0) {
    return undefined;
  }
  const first = refs[0];
  return (
    `提示：${home.what}里写了「第 N 章」这类章号（第 ${first.line} 行：「${clip(first.text, 40)}」）。${home.home}。` +
    '已照常落盘；若是书里提到的书的章回，不用管。'
  );
}

// ---------------------------------------------------------------- 重新同步时这一节的命运（设计稿第 7 节）

/**
 * 已同步的那一章，agent 改了细纲协作区的小节：重新同步时这一节会怎样。只对 {@link FACT_SECTIONS} 有话说（档案区根本写不进来）。
 */
export function syncFateOf(section: string, no: number): string | undefined {
  const head = `第 ${no} 章同步过；正文再改并重新同步时，`;
  switch (section) {
    case '状态变更':
    case PLOT_LORE_KEY:
      return `${head}「${section}」照正文重新生成（现在的内容交给模型作参考）。`;
    case PLOT_THREADS_KEY:
      return `${head}「叙事线」里不带〔证据〕的行原样保留，带证据的照正文重算。`;
    case PLOT_TIME_KEY:
      return `${head}「故事时间」带〔依据〕〔推测〕〔推不出〕的照正文重推，不带的算作者写的、不动。`;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- frontmatter 的形状

const HEADING_FM_RE = /^#{1,3}\s+(?:name|title)\s*:/i;
const SQUASHED_NO_FENCE_RE =
  /^(?:name|title)\s*:\s*.*\s+(?:name|title|aliases|tags|gender|firstAppear|lastSeen|appearsIn|keywords|brief|alwaysInclude|archived)\s*:/i;
const SQUASHED_FIELD_RE =
  /\s+(?:name|title|aliases|tags|gender|firstAppear|lastSeen|appearsIn|updatedThrough|baseThrough|keywords|brief|alwaysInclude|archived|bodyHash)\s*:/;

/**
 * content 里 YAML frontmatter 的轻量形状校验（从 write.ts 的 `validateCardFrontmatter` 泛化来，各种类共用）：未闭合的 `---`、
 * 开头 `---` 与字段写在一行、`---` 前有空行、被压成标题行或一行塞多个字段、数组没闭合、认不出的行。合格是 undefined。
 * 第 1 条容错：不带 frontmatter 的手写 Markdown 照常放行。`label` 是对象的叫法，`example` 是给它照着改的那一段。
 */
export function validateFrontmatterShape(label: string, example: string, content: string): string | undefined {
  const normalized = content.replace(/^\uFEFF/, '');
  const firstLine = normalized.trimStart().split(/\r?\n/, 1)[0] ?? '';

  if (HEADING_FM_RE.test(firstLine)) {
    return (
      `${label}的 YAML frontmatter 被压成了标题行（${clip(firstLine, 60)}），未落盘。` +
      `请用单独的 --- 包裹并逐行写字段，例如：\n${example}`
    );
  }

  const inspected = inspectFrontmatter(normalized);
  if (inspected.brokenFence) {
    if (inspected.brokenFence === 'inlineOpen') {
      return (
        `${label}的 YAML frontmatter 开头 --- 必须单独占一行，不要把字段和 --- 写在同一行（${clip(firstLine, 60)}），未落盘。` +
        `正确写法：\n${example}`
      );
    }
    if (inspected.brokenFence === 'leadingSpace') {
      return `${label}的 YAML frontmatter 开头 --- 必须在文件第一行，前面不要留空行或空格，未落盘。`;
    }
    return `${label}的 YAML frontmatter 开头 --- 没有成对闭合，未落盘。请在元数据末尾单独加一行 ---，再接正文，例如：\n${example}`;
  }

  if (!inspected.hasFence) {
    if (SQUASHED_NO_FENCE_RE.test(firstLine)) {
      return `${label}的 YAML frontmatter 缺少 --- 包裹且多个字段被压在同一行（${clip(firstLine, 60)}），未落盘。请改写成：\n${example}`;
    }
    return undefined;
  }

  if (inspected.unclosedArrays.length > 0) {
    const first = inspected.unclosedArrays[0];
    return (
      `${label}的 YAML frontmatter 中「${first.key}」的数组未闭合（${clip(first.line, 60)}），未落盘。` +
      `行内数组请写在同一行「${first.key}: [甲, 乙]」，或改用多行「- 项」写法。`
    );
  }

  if (inspected.invalidLines.length > 0) {
    return (
      `${label}的 YAML frontmatter 中存在无法解析的行（可能是非法断行或缺少冒号）：「${clip(inspected.invalidLines[0], 60)}」，未落盘。` +
      '每行应为「键: 值」格式，或接在空值键后的「- 列表项」。'
    );
  }

  for (const entry of inspected.entries) {
    const v = entry.rawValue;
    const quoted = v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")));
    if (!quoted && SQUASHED_FIELD_RE.test(v)) {
      return `${label}的 YAML frontmatter 中多个字段被压在同一行（「${clip(entry.line, 60)}」），未落盘。请将每个「键: 值」拆成单独一行。`;
    }
  }
  return undefined;
}

/** 各种类的叫法与 frontmatter 示例（{@link validateFrontmatterShape} 的文案）。 */
export const FRONTMATTER_EXAMPLE: Readonly<Record<ObjectKind, { label: string; example: string }>> = {
  config: { label: '小说配置', example: '---\ngenre: 玄幻\ntotalChapters: 300\n---' },
  premise: { label: '全书走向', example: '---\ngeneratedBy: novelwarden\n---' },
  style: { label: '文风指南', example: '---\n---' },
  review: { label: '审核指南', example: '---\n---' },
  global: { label: '全文大纲', example: '---\nthrough: 12\n---' },
  chapter: { label: '正文', example: '---\n---' },
  plot: { label: '细纲', example: '---\ntargetWords: 3000\n---' },
  character: { label: '角色卡', example: '---\naliases: []\ntags: []\n---' },
  lore: { label: '设定条目', example: '---\nkeywords: []\n---' },
  thread: { label: '叙事线', example: '---\nkind: 支线\n---' },
};

/** frontmatter 里一个字段现在的值（读回执、比对 edit 前后用）。 */
export function frontmatterValue(text: string, key: string): string {
  const fm = inspectFrontmatter(text).frontmatter;
  const v = fm[key];
  return Array.isArray(v) ? v.join('、') : asString(v);
}
