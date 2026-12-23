/**
 * 叙事线的事件**只记在各章细纲的「叙事线」一节里**（一类信息一个写入处，docs/design/specs/2026-12-02-single-source-design.md）。
 * 线文件（`threads/<线名>.md`）只放不随章节变的定义：种类、计划区间、意图、每条伏笔是什么。
 *
 * ```markdown
 * ## 叙事线
 * - 林昭与沈青 · 推进：两人在镇口初遇 〔证据：「她的剑停在他喉前三寸」〕
 * - 埋〈玉佩的来历〉：打斗中玉佩露出来 〔证据：「…」〕
 * - 林昭与沈青 · 关系：沈青认出了玉佩 〔未发生〕
 * ```
 *
 * - 线上的事写线名；伏笔的事不写线名，挂在哪条线由线文件的「伏笔」一节定义（没定义的归「未归属的伏笔」）。
 * - 没定稿的细纲里这些是**计划**，定稿过的是**实际**；定稿时计划了却没发生的那一行留着，行尾标〔未发生〕，仍当计划算。
 * - 这一节在不在就是这一章判没判过：「无」= 判过、没有事；没有这一节 = 还没判。
 *
 * 纯函数、零 I/O：读在 `model/project.ts` 的 `readThreads`（把各章的行按线分好，拼回 {@link ThreadBook}），写在网关。
 */
import { hasContent } from './markdown';
import {
  Thread,
  ThreadBook,
  ThreadEvent,
  ThreadEventType,
  UnfiledForeshadowing,
  eventTypeOf,
  isForeshadowEvent,
  parseEventLine,
  threadKey,
} from './threadFile';

/** 细纲里这一节的小节名。 */
export const PLOT_THREADS_KEY = '叙事线';

/** 细纲「叙事线」一节的一行。 */
export interface PlotThreadLine {
  /** 线上的事件写线名；伏笔的事件不写（缺席）。 */
  line?: string;
  type: ThreadEventType;
  foreshadowing?: string;
  what: string;
  evidence?: string;
  /** 定稿过的细纲里，计划了却没发生的那一行（行尾〔未发生〕）。 */
  missed?: boolean;
}

const BULLET = /^\s*(?:[-*•]|\d+[.)、])\s+/u;
const MISSED_TAIL = /\s*[〔\[【（(]\s*未发生\s*[〕\]】）)]\s*$/u;
/** `线名 · 推进：…`：线名与类型之间的分隔。 */
const LINE_SPLIT = /^(.+?)\s*[·・|｜]\s*(.+)$/u;

/** 读一行（项目符号可有可无）。认不出类型的不算一行（返回 undefined）：作者的笔记不当事件。 */
export function parsePlotThreadLine(raw: string): PlotThreadLine | undefined {
  let s = raw.replace(BULLET, '').trim();
  if (!s || !hasContent(s) || s === '无') {
    return undefined;
  }
  const missed = MISSED_TAIL.test(s);
  if (missed) {
    s = s.replace(MISSED_TAIL, '').trim();
  }
  let line: string | undefined;
  let rest = s;
  const head = /^([^\s〈<《:：·・（(〔\[【]+)/u.exec(s);
  if (!head || !eventTypeOf(head[1])) {
    const m = LINE_SPLIT.exec(s);
    if (!m) {
      return undefined;
    }
    line = m[1].replace(/^[〈<《「]\s*|\s*[〉>》」]$/gu, '').trim();
    rest = m[2];
  }
  const token = /^([^\s〈<《:：·・（(〔\[【]+)/u.exec(rest);
  if (!token || !eventTypeOf(token[1])) {
    return undefined;
  }
  const e = parseEventLine(`第 1 章 · ${rest}`);
  if (!e) {
    return undefined;
  }
  return {
    ...(line ? { line } : {}),
    type: e.type,
    ...(e.foreshadowing ? { foreshadowing: e.foreshadowing } : {}),
    what: e.what,
    ...(e.evidence ? { evidence: e.evidence } : {}),
    ...(missed ? { missed: true } : {}),
  };
}

/** 读一节。认不出的行跳过（第 1 条）；「无」是空数组。 */
export function parsePlotThreadLines(section: string | undefined): PlotThreadLine[] {
  const out: PlotThreadLine[] = [];
  for (const raw of (section ?? '').split(/\r?\n/)) {
    const l = parsePlotThreadLine(raw);
    if (l) {
      out.push(l);
    }
  }
  return out;
}

/**
 * 同步重写定稿细纲「叙事线」一节时原样保留的作者手写行：
 * - (a) 定稿细纲里认得出类型、但不带证据、也不是〔未发生〕的行；
 * - (b) 认不出类型的行（作者自己的备注，例如 `- 作者自己加的备注`）。
 * 机器写的行（带证据）与计划行（未定稿细纲里认得出的行，或定稿细纲里的〔未发生〕行）由同步重算，不在这里保留。
 */
export function extractKeptThreadLines(section: string | undefined, finalized: boolean): string[] {
  const out: string[] = [];
  for (const raw of (section ?? '').split(/\r?\n/)) {
    const stripped = raw.replace(BULLET, '').trim();
    if (!stripped || stripped === '无' || !hasContent(stripped)) {
      continue;
    }
    const parsed = parsePlotThreadLine(raw);
    if (!parsed) {
      out.push(raw.trimEnd());
    } else if (finalized && !parsed.evidence && !parsed.missed) {
      out.push(raw.trimEnd());
    }
  }
  return out;
}

/** 一行的写法（不带项目符号）。伏笔的事件不写线名。 */
export function renderPlotThreadLine(l: PlotThreadLine): string {
  const fore = l.foreshadowing?.trim() ? `〈${l.foreshadowing.trim()}〉` : '';
  const head = l.line && !isForeshadowEvent(l.type) ? `${l.line.trim()} · ` : '';
  const what = l.what.replace(/\s+/g, ' ').trim();
  const evidence = l.evidence?.trim() ? ` 〔证据：「${l.evidence.replace(/\s+/g, ' ').trim()}」〕` : '';
  return `${head}${l.type}${fore}：${what}${evidence}${l.missed ? ' 〔未发生〕' : ''}`;
}

/** 一节的写法：保留的作者行统一排在最前，其余一行一条；一条都没有写「无」（判过、没有事）。 */
export function renderPlotThreadLines(lines: readonly PlotThreadLine[], kept: readonly string[] = []): string {
  const rows = [...kept, ...lines.map((l) => `- ${renderPlotThreadLine(l)}`)];
  return rows.length > 0 ? rows.join('\n') : '无';
}

/** 在一节原文末尾接一行，前面的一字不动。原来没有字、只有占位或「无」的，换成只有这一行。 */
export function appendPlotThreadLine(section: string | undefined, line: PlotThreadLine): string {
  const text = (section ?? '').trim();
  const row = `- ${renderPlotThreadLine(line)}`;
  return text && text !== '无' && hasContent(text) ? `${text}\n${row}` : row;
}

/** 细纲里拼叙事线要用的那一点。 */
export interface PlotThreadsSource {
  no: number;
  sourceHash: string;
  threads?: PlotThreadLine[];
}

/**
 * 线文件（只有定义）+ 各章细纲的「叙事线」一节 → 完整的 {@link ThreadBook}（每条线带上它的事件，按章号排）。
 *
 * 一行归哪条线：伏笔的事件归定义了这条伏笔的那份文件；没定义的，写了线名就归那条线，否则归「未归属的伏笔」。
 * 线上的事件按线名归；线名对不上任何一条线的不收（线文件被删了，细纲里那一行原样留着）。
 * 「当前进度」现算：这条线最近一条实际事件。
 */
export function assembleThreadBook(
  files: { threads: Thread[]; unfiled: UnfiledForeshadowing },
  plots: readonly PlotThreadsSource[]
): Pick<ThreadBook, 'threads' | 'unfiled'> {
  const byLine = new Map<string, Thread>();
  const byFore = new Map<string, Thread | UnfiledForeshadowing>();
  for (const t of files.threads) {
    byLine.set(threadKey(t.name), t);
  }
  for (const f of files.unfiled.foreshadowing) {
    byFore.set(threadKey(f.name), files.unfiled);
  }
  for (const t of files.threads) {
    for (const f of t.foreshadowing) {
      byFore.set(threadKey(f.name), t);
    }
  }
  const events = new Map<Thread | UnfiledForeshadowing, ThreadEvent[]>();
  const add = (owner: Thread | UnfiledForeshadowing, e: ThreadEvent): void => {
    events.set(owner, [...(events.get(owner) ?? []), e]);
  };
  for (const plot of [...plots].sort((a, b) => a.no - b.no)) {
    for (const l of plot.threads ?? []) {
      const e: ThreadEvent = {
        chapter: plot.no,
        planned: !plot.sourceHash || !!l.missed,
        type: l.type,
        ...(l.foreshadowing ? { foreshadowing: l.foreshadowing } : {}),
        what: l.what,
        ...(l.evidence ? { evidence: l.evidence } : {}),
      };
      const owner =
        (l.foreshadowing ? byFore.get(threadKey(l.foreshadowing)) : undefined) ??
        (l.line ? byLine.get(threadKey(l.line)) : undefined) ??
        (l.foreshadowing ? files.unfiled : undefined);
      if (owner) {
        add(owner, e);
      }
    }
  }
  const threads = files.threads.map((t) => {
    const mine = events.get(t) ?? [];
    const last = [...mine].reverse().find((e) => !e.planned);
    return {
      ...t,
      events: mine,
      progress: last ? `第 ${last.chapter} 章：${last.what}` : '',
    };
  });
  return { threads, unfiled: { ...files.unfiled, events: events.get(files.unfiled) ?? [] } };
}

/**
 * 把第 `no` 章的几行当计划事件加进一份已经拼好的 {@link ThreadBook}（同步时用：定稿第一步照正文重写细纲时把这一章的计划拿了出来，
 * 认事件要知道「这一章本来要干什么」）。归哪条线同 {@link assembleThreadBook}。
 */
export function withPlannedLines<T extends Pick<ThreadBook, 'threads' | 'unfiled'>>(book: T, no: number, lines: readonly PlotThreadLine[]): T {
  if (lines.length === 0) {
    return book;
  }
  const extra = new Map<string, ThreadEvent[]>();
  const fores = new Map<string, string>();
  for (const f of book.unfiled.foreshadowing) {
    fores.set(threadKey(f.name), '');
  }
  for (const t of book.threads) {
    for (const f of t.foreshadowing) {
      fores.set(threadKey(f.name), threadKey(t.name));
    }
  }
  const lineKeys = new Set(book.threads.map((t) => threadKey(t.name)));
  for (const l of lines) {
    const e: ThreadEvent = {
      chapter: no,
      planned: true,
      type: l.type,
      ...(l.foreshadowing ? { foreshadowing: l.foreshadowing } : {}),
      what: l.what,
    };
    const byFore = l.foreshadowing ? fores.get(threadKey(l.foreshadowing)) : undefined;
    const key = byFore ?? (l.line && lineKeys.has(threadKey(l.line)) ? threadKey(l.line) : l.foreshadowing ? '' : undefined);
    if (key !== undefined) {
      extra.set(key, [...(extra.get(key) ?? []), e]);
    }
  }
  return {
    ...book,
    threads: book.threads.map((t) => {
      const more = extra.get(threadKey(t.name));
      return more ? { ...t, events: [...t.events, ...more] } : t;
    }),
    unfiled: extra.has('') ? { ...book.unfiled, events: [...book.unfiled.events, ...extra.get('')!] } : book.unfiled,
  };
}

/** 判过叙事线的章：定稿过、而且细纲里有「叙事线」一节（「无」也算）。 */
export function judgedThreadChapters(plots: readonly PlotThreadsSource[]): number[] {
  return plots.filter((p) => !!p.sourceHash && p.threads !== undefined).map((p) => p.no);
}
