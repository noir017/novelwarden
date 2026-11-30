/**
 * 批注：作者在内置编辑器里选中一段、标上「删除 / 修改 / 增加 / 讨论 / 其它」，外部 agent 读了去改，改完回一句话。
 *
 * **纯类型 + 纯函数**（与 review.ts 同类，只 import 同样零 import 的 review.ts）：前端要拿同一份模式表画菜单、拿同一个
 * 定位函数在编辑区里找批注，MCP 工具给 agent 的「该做的事」也出自这里——界面上悬停看到的提示与 agent 收到的是同一句。
 *
 * ## 存在哪
 *
 * 一份被批的文件一份批注文件：`.novelwarden/annotations/<被批文件的工程相对路径>.md`（文件名原样、再加 `.md`，
 * 与历史版本同一种镜像；`.novelwarden/` 里的文件同样原样镜像）。批注**不进正文**：正文是唯一真相，字数、指纹、同步状态
 * 都不该因为作者标了一句话而变；也不进上下文（同草稿，第 10 条）。路径换算在 `NovelProject.annotationPathFor`。
 *
 * ## 长什么样
 *
 * ```markdown
 * ---
 * nextId: 4
 * ---
 *
 * # 批注：chapters/第一卷/003-夜访.txt
 *
 * ## a3 · 修改 · 待处理
 * > 他缓缓抬起头，眼中闪过一丝复杂的情绪。
 * - 前文：推门进来的时候，
 * - 后文：「你还是来了。」
 * - 时间：2026-11-30 14:32
 *
 * 太套路，换成一个具体动作。
 *
 * ### 回复 · Claude Code · 2026-11-30 14:40
 * 改成「他把茶碗往桌上一磕」，删了「复杂的情绪」。
 * ```
 *
 * - **一条一节**：`## 编号 · 模式 · 状态`，三样认得出几样算几样（模式认不出当「其它」，状态认不出当「待处理」，没有编号
 *   就按顺序补一个）。作者手改坏了也不抛（第 1 条），认不出的段落算进说明里，不丢字。
 * - **原文**：`>` 开头的几行，多行原样拼回。前文 / 后文是定位用的上下文（换行写成 `↵`），时间是加批注的那一刻。
 * - **说明**：其余的字，作者随手改。以 `#` 开头的行写盘时前面加 `\`，免得被认成下一条。
 * - **回复**：`### 回复 · 谁 · 时间`。谁是「作者」就是作者自己的回复，其余是 agent 的。
 * - `nextId`：编号只增不减。删掉最后一条再加一条不会撞上旧编号——agent 手里可能还拿着那个旧编号来回话。
 *
 * ## 状态只有两种：轮到谁
 *
 * 「待处理」轮到 agent；agent 回了话变成「等你看」（删改增其它是改完了等验收，讨论是回了看法等你接话）。作者点「完成」
 * 这一条就从文件里移掉（旧版在历史版本里），点「回复 / 重开」补一句又回到「待处理」。「原文已改动」不是状态，是定位的结果
 * （{@link locateAnnotation}），每次现算。
 */
import { locateQuote } from './review';

// ---------------------------------------------------------------- 模式

export type AnnotationMode = 'delete' | 'modify' | 'add' | 'discuss' | 'other';

export interface AnnotationModeSpec {
  mode: AnnotationMode;
  /** 界面与文件里的叫法。 */
  label: string;
  /** 不写说明时 agent 收到的那句（悬停提示也是它）。 */
  brief: string;
  /** 这一种要不要改文件。讨论只回话。 */
  edits: boolean;
  /** 说明必填（其它）。 */
  needsNote: boolean;
}

/**
 * 预设模式。**这张表是唯一的一份**：右键菜单的子项、加批注小框上的几颗按钮、编辑区里的颜色（`ann-<mode>`）、
 * agent 收到的「该做的事」都从这里来，加一种只改这里。
 */
export const ANNOTATION_MODES: readonly AnnotationModeSpec[] = [
  {
    mode: 'delete',
    label: '删除',
    brief: '删掉批注的这段，前后接顺，不另写新内容。',
    edits: true,
    needsNote: false,
  },
  {
    mode: 'modify',
    label: '修改',
    brief: '保留这段原来的作用，换个写法；批注里写了怎么改就照着改。',
    edits: true,
    needsNote: false,
  },
  {
    mode: 'add',
    label: '增加',
    brief: '在批注的这段之后补写；批注里写了补什么就照着补，没写就按上下文补一笔，不超过一段。',
    edits: true,
    needsNote: false,
  },
  {
    mode: 'discuss',
    label: '讨论',
    brief: '不改文件，只回复你的看法或回答作者的问题。',
    edits: false,
    needsNote: false,
  },
  {
    mode: 'other',
    label: '其它',
    brief: '照批注里写的做。',
    edits: true,
    needsNote: true,
  },
];

/** 每一种模式都要守的那条：只动这一处。牵连的说出来，由作者定。 */
export const ANNOTATION_SCOPE_RULE =
  '只改批注的这一处，别的文件不动；牵连到别处（后文、细纲、叙事线、角色卡）的写进回复，由作者决定。';

export function modeSpec(mode: AnnotationMode): AnnotationModeSpec {
  return ANNOTATION_MODES.find((m) => m.mode === mode) ?? ANNOTATION_MODES[ANNOTATION_MODES.length - 1];
}

/** 文件里、参数里写的模式（中文叫法或英文标识都认）。认不出 undefined。 */
export function parseMode(raw: string | undefined): AnnotationMode | undefined {
  const t = (raw ?? '').trim();
  if (!t) {
    return undefined;
  }
  const lower = t.toLowerCase();
  const hit = ANNOTATION_MODES.find((m) => m.mode === lower || m.label === t);
  if (hit) {
    return hit.mode;
  }
  // 「其他」与「其它」都是常见写法。
  return t === '其他' ? 'other' : undefined;
}

// ---------------------------------------------------------------- 状态

export type AnnotationStatus = 'open' | 'answered';

export const ANNOTATION_STATUS_LABEL: Record<AnnotationStatus, string> = {
  open: '待处理',
  answered: '等你看',
};

function parseStatus(raw: string): AnnotationStatus | undefined {
  const t = raw.trim();
  if (t === '待处理' || t === 'open') {
    return 'open';
  }
  if (t === '等你看' || t === '已处理' || t === '已回复' || t === 'answered') {
    return 'answered';
  }
  return undefined;
}

// ---------------------------------------------------------------- 数据

/** 回复里「谁」写这两个字就是作者自己。 */
export const AUTHOR_NAME = '作者';

export interface AnnotationReply {
  /** `作者`，或 agent 的名字。 */
  who: string;
  time: string;
  text: string;
}

/** 定位用的三样：批的那段原文、它前后紧挨着的几个字。 */
export interface AnnotationAnchor {
  quote: string;
  before: string;
  after: string;
}

export interface Annotation extends AnnotationAnchor {
  id: string;
  mode: AnnotationMode;
  status: AnnotationStatus;
  /** 加批注的那一刻（本地时间 `YYYY-MM-DD HH:mm`）。 */
  time: string;
  note: string;
  replies: AnnotationReply[];
}

export interface AnnotationDoc {
  /** 下一条用几号（只增不减）。 */
  nextId: number;
  items: Annotation[];
}

/** 前文 / 后文各留几个字。 */
export const ANCHOR_CONTEXT_CHARS = 20;
/** 一条批注的原文最长多少字。选了半章去批，定位与 agent 那边都没法用。 */
export const ANNOTATION_QUOTE_MAX = 4000;
/** 说明与一条回复最长多少字。 */
export const ANNOTATION_NOTE_MAX = 2000;

export function isAuthorReply(reply: AnnotationReply): boolean {
  return reply.who.trim() === AUTHOR_NAME;
}

// ---------------------------------------------------------------- 解析

const SEP_RE = /\s*[·・|｜]\s*/u;
const ID_RE = /^a(\d+)$/i;
const META_RE = /^-\s*(前文|后文|时间)\s*[：:]\s?(.*)$/u;

/** 解析一份批注文件。**绝不抛**：认不出的当说明收着，没有编号的按顺序补。 */
export function parseAnnotationDoc(text: string): AnnotationDoc {
  const lines = (text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  let i = 0;
  let declaredNext = 0;
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
    if (close > 0) {
      for (const l of lines.slice(1, close)) {
        const m = /^nextId\s*:\s*(\d+)/.exec(l.trim());
        if (m) {
          declaredNext = Number(m[1]);
        }
      }
      i = close + 1;
    }
  }

  const items: Annotation[] = [];
  let cur: { item: Annotation; phase: 'head' | 'note' | 'reply'; body: string[]; reply?: AnnotationReply } | undefined;
  const flush = () => {
    if (!cur) {
      return;
    }
    closeBody(cur);
    items.push(cur.item);
    cur = undefined;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    const h2 = /^##(?!#)\s*(.*)$/.exec(line);
    if (h2) {
      flush();
      cur = { item: headOf(h2[1]), phase: 'head', body: [] };
      continue;
    }
    if (!cur) {
      // 标题行与说明之前的东西：不是任何一条批注，不认。
      continue;
    }
    const h3 = /^###(?!#)\s*(.*)$/.exec(line);
    if (h3 && /^回复/.test(h3[1].trim())) {
      closeBody(cur);
      const parts = h3[1].trim().split(SEP_RE);
      cur.reply = { who: (parts[1] ?? '').trim() || 'agent', time: (parts[2] ?? '').trim(), text: '' };
      cur.phase = 'reply';
      cur.body = [];
      continue;
    }
    if (cur.phase === 'head') {
      const quote = /^>\s?(.*)$/.exec(line);
      if (quote) {
        cur.item.quote = cur.item.quote === undefined ? quote[1] : `${cur.item.quote}\n${quote[1]}`;
        continue;
      }
      const meta = META_RE.exec(line.trim());
      if (meta) {
        const value = meta[2].replace(/↵/g, '\n');
        if (meta[1] === '前文') {
          cur.item.before = value;
        } else if (meta[1] === '后文') {
          cur.item.after = value;
        } else {
          cur.item.time = meta[2].trim();
        }
        continue;
      }
      if (!line.trim()) {
        continue;
      }
      cur.phase = 'note';
    }
    cur.body.push(ESCAPED_RE.test(line) ? line.slice(1) : line);
  }
  flush();

  // 编号：缺的、重复的按顺序补新号（写回去之后就固定了）。
  const seen = new Set<string>();
  let max = 0;
  for (const item of items) {
    const m = ID_RE.exec(item.id);
    if (m) {
      max = Math.max(max, Number(m[1]));
    }
  }
  let next = Math.max(max + 1, declaredNext);
  for (const item of items) {
    const key = item.id.toLowerCase();
    if (!ID_RE.test(item.id) || seen.has(key)) {
      item.id = `a${next++}`;
    } else {
      item.id = key;
    }
    seen.add(item.id);
  }
  return { nextId: next, items };
}

function headOf(raw: string): Annotation {
  const item: Annotation = {
    id: '',
    mode: 'other',
    status: 'open',
    quote: undefined as unknown as string,
    before: '',
    after: '',
    time: '',
    note: '',
    replies: [],
  };
  let modeSeen = false;
  for (const token of raw.trim().split(SEP_RE)) {
    if (!token) {
      continue;
    }
    if (!item.id && ID_RE.test(token)) {
      item.id = token;
      continue;
    }
    const mode = parseMode(token);
    if (mode && !modeSeen) {
      item.mode = mode;
      modeSeen = true;
      continue;
    }
    const status = parseStatus(token);
    if (status) {
      item.status = status;
    }
  }
  return item;
}

function closeBody(cur: { item: Annotation; phase: string; body: string[]; reply?: AnnotationReply }): void {
  const text = trimBlankLines(cur.body).join('\n');
  if (cur.phase === 'reply' && cur.reply) {
    cur.reply.text = text;
    cur.item.replies.push(cur.reply);
    cur.reply = undefined;
  } else if (cur.phase === 'note') {
    cur.item.note = text;
  }
  cur.item.quote ??= '';
  cur.body = [];
}

function trimBlankLines(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) {
    a++;
  }
  while (b > a && !lines[b - 1].trim()) {
    b--;
  }
  return lines.slice(a, b);
}

// ---------------------------------------------------------------- 渲染

/** 写回磁盘的样子。`target` 是被批文件的工程相对路径，只写在标题里给人看。 */
export function renderAnnotationDoc(target: string, doc: AnnotationDoc): string {
  const out: string[] = ['---', `nextId: ${doc.nextId}`, '---', '', `# 批注：${target}`];
  for (const item of doc.items) {
    out.push('', `## ${item.id} · ${modeSpec(item.mode).label} · ${ANNOTATION_STATUS_LABEL[item.status]}`);
    if (item.quote) {
      for (const l of item.quote.split('\n')) {
        out.push(l ? `> ${l}` : '>');
      }
    }
    if (item.before) {
      out.push(`- 前文：${oneLine(item.before)}`);
    }
    if (item.after) {
      out.push(`- 后文：${oneLine(item.after)}`);
    }
    if (item.time) {
      out.push(`- 时间：${item.time}`);
    }
    if (item.note.trim()) {
      out.push('', ...escapeBody(item.note));
    }
    for (const reply of item.replies) {
      out.push('', `### 回复 · ${reply.who || 'agent'}${reply.time ? ` · ${reply.time}` : ''}`);
      if (reply.text.trim()) {
        out.push(...escapeBody(reply.text));
      }
    }
  }
  return `${out.join('\n')}\n`;
}

function oneLine(text: string): string {
  return text.replace(/\r?\n/g, '↵');
}

/** 说明里这几种行开头的字会被认成结构（下一条、原文、前后文），写盘时前面加 `\\`，读回来去掉。 */
const STRUCTURAL_RE = /^(\s*#|>|\s*-\s*(前文|后文|时间)\s*[：:]|\\)/u;
const ESCAPED_RE = /^\\(\s*#|>|\s*-\s*(前文|后文|时间)\s*[：:]|\\)/u;

function escapeBody(text: string): string[] {
  return text
    .trim()
    .split(/\r?\n/)
    .map((l) => (STRUCTURAL_RE.test(l) ? `\\${l}` : l));
}

// ---------------------------------------------------------------- 增删改

/** 本地时间 `YYYY-MM-DD HH:mm`（文件里给人看的）。 */
export function stampOf(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

export function findAnnotation(doc: AnnotationDoc, id: string): Annotation | undefined {
  const key = (id ?? '').trim().toLowerCase();
  return doc.items.find((item) => item.id === key);
}

/** 加一条，返回它。原文的长短由调用方先查过（{@link makeAnchor}）。 */
export function addAnnotation(
  doc: AnnotationDoc,
  input: AnnotationAnchor & { mode: AnnotationMode; note?: string },
  now: Date
): Annotation {
  const item: Annotation = {
    id: `a${doc.nextId}`,
    mode: input.mode,
    status: 'open',
    quote: input.quote,
    before: input.before,
    after: input.after,
    time: stampOf(now),
    note: clip(input.note ?? '', ANNOTATION_NOTE_MAX),
    replies: [],
  };
  doc.nextId += 1;
  doc.items.push(item);
  return item;
}

/**
 * 回一句话。作者回的：回到「待处理」（轮到 agent）；agent 回的：变成「等你看」。空话不记。
 */
export function replyAnnotation(item: Annotation, who: string, text: string, now: Date): void {
  const body = clip(text, ANNOTATION_NOTE_MAX).trim();
  if (body) {
    item.replies.push({ who: who.trim() || 'agent', time: stampOf(now), text: body });
  }
  item.status = who.trim() === AUTHOR_NAME ? 'open' : 'answered';
}

export function removeAnnotation(doc: AnnotationDoc, id: string): boolean {
  const before = doc.items.length;
  const key = (id ?? '').trim().toLowerCase();
  doc.items = doc.items.filter((item) => item.id !== key);
  return doc.items.length !== before;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

// ---------------------------------------------------------------- 定位

/** 批注的定位结果：`exact` 原文还在；`moved` 原文被改过、前后文夹得住；`fuzzy` 差几个标点空格。 */
export type AnchorState = 'exact' | 'moved' | 'fuzzy';

export interface AnchorHit {
  start: number;
  end: number;
  state: AnchorState;
}

/** 一次定位最多看几处同样的字（「他笑了」能出现上百次）。 */
const MAX_CANDIDATES = 400;

function occurrences(text: string, needle: string, from = 0): number[] {
  const out: number[] = [];
  if (!needle) {
    return out;
  }
  let at = text.indexOf(needle, from);
  while (at >= 0 && out.length < MAX_CANDIDATES) {
    out.push(at);
    at = text.indexOf(needle, at + 1);
  }
  return out;
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) {
    n++;
  }
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) {
    n++;
  }
  return n;
}

/**
 * 批注现在落在这份文字的哪一段。找不到 undefined（界面上叫「原文已改动」）。
 *
 * 1. **原文还在**：同样的字出现几处时挑前后文对得最多的那一处（一样多挑前面的）。
 * 2. **原文被改过**：前文与后文都还在、中间隔着的字数说得过去，中间那段就是它——作者在批过的句子里改了几个字，
 *    批注照样贴着。
 * 3. **差几个标点空格**：与审稿引文同一个归一化（`review.ts` 的 `locateQuote`）。
 *
 * 原文是空的（手写的整份批注）不定位。
 */
export function locateAnnotation(text: string, anchor: AnnotationAnchor): AnchorHit | undefined {
  const quote = anchor.quote ?? '';
  if (!quote || !text) {
    return undefined;
  }
  const exact = occurrences(text, quote);
  if (exact.length > 0) {
    let best = exact[0];
    let bestScore = -1;
    for (const at of exact) {
      const head = text.slice(Math.max(0, at - anchor.before.length), at);
      const tail = text.slice(at + quote.length, at + quote.length + anchor.after.length);
      const score = commonSuffix(head, anchor.before) + commonPrefix(tail, anchor.after);
      if (score > bestScore) {
        best = at;
        bestScore = score;
      }
    }
    return { start: best, end: best + quote.length, state: 'exact' };
  }

  const before = anchor.before ?? '';
  const after = anchor.after ?? '';
  if (before.trim().length >= 2 && after.trim().length >= 2) {
    const maxGap = Math.max(200, quote.length * 2 + 50);
    let pick: { start: number; end: number; off: number } | undefined;
    for (const b of occurrences(text, before)) {
      const start = b + before.length;
      const a = text.indexOf(after, start);
      if (a < 0 || a - start > maxGap) {
        continue;
      }
      // 中间一个字都不剩：这段已经被删掉了，不算找到。
      if (!text.slice(start, a).trim()) {
        continue;
      }
      const off = Math.abs(a - start - quote.length);
      if (!pick || off < pick.off) {
        pick = { start, end: a, off };
      }
    }
    if (pick) {
      return { start: pick.start, end: pick.end, state: 'moved' };
    }
  }

  const loose = locateQuote(text, quote);
  return loose ? { ...loose, state: 'fuzzy' } : undefined;
}

/** 选区 → 批注的定位三样。选区是空的就批光标所在的那一行（一段），首尾的空白（含全角空格缩进）不算。 */
export function makeAnchor(
  text: string,
  start: number,
  end: number
): { ok: true; anchor: AnnotationAnchor; start: number; end: number } | { ok: false; reason: string } {
  let a = Math.max(0, Math.min(text.length, Math.min(start, end)));
  let b = Math.max(0, Math.min(text.length, Math.max(start, end)));
  if (a === b) {
    a = text.lastIndexOf('\n', a - 1) + 1;
    const nl = text.indexOf('\n', b);
    b = nl < 0 ? text.length : nl;
  }
  while (a < b && /\s/u.test(text[a])) {
    a++;
  }
  while (b > a && /\s/u.test(text[b - 1])) {
    b--;
  }
  if (a >= b) {
    return { ok: false, reason: '这里是空行，没有可批的字。选中一段再批。' };
  }
  if (b - a > ANNOTATION_QUOTE_MAX) {
    return { ok: false, reason: `选中的太长了（${b - a} 字），一条批注最多批 ${ANNOTATION_QUOTE_MAX} 字。分几段批。` };
  }
  return {
    ok: true,
    start: a,
    end: b,
    anchor: {
      quote: text.slice(a, b),
      before: text.slice(Math.max(0, a - ANCHOR_CONTEXT_CHARS), a),
      after: text.slice(b, b + ANCHOR_CONTEXT_CHARS),
    },
  };
}

/** 这个位置在第几段（空行不算一段，从 1 数）。给 agent 与界面看的，不用来定位。 */
export function paragraphAt(text: string, offset: number): number {
  let n = 0;
  let lineStart = 0;
  const end = Math.max(0, Math.min(text.length, offset));
  while (lineStart <= end) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? text.length : nl;
    if (text.slice(lineStart, lineEnd).trim()) {
      n++;
    }
    if (nl < 0 || nl >= end) {
      break;
    }
    lineStart = nl + 1;
  }
  return Math.max(1, n);
}

/** 原文太长时给人看的样子：头尾各留一截。 */
export function clipQuoteText(text: string, max = 60): string {
  const flat = text.replace(/\s*\n\s*/g, ' ').trim();
  if (flat.length <= max) {
    return flat;
  }
  const head = Math.ceil((max - 1) * 0.6);
  return `${flat.slice(0, head)}…${flat.slice(flat.length - (max - 1 - head))}`;
}
