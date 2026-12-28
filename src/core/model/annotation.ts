/**
 * 批注：作者在内置编辑器里选中一段、标上「删除 / 修改 / 增加 / 其它」，外部 agent 读了去改，改完把这一条删掉（`done`）。
 *
 * **纯类型 + 纯函数**（只 import 同样零 import 的 quote.ts、textHunks.ts）：前端要拿同一份模式表画菜单、
 * 拿同一个定位函数在编辑区里找批注，给 agent 看的带标记全文也出自这里——界面上悬停看到的提示与 agent 收到的是同一句。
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
 * ## a3 · 修改
 * > 他缓缓抬起头，眼中闪过一丝复杂的情绪。
 * - 位置：1203-1222
 * - 时间：2026-11-30 14:32
 *
 * 太套路，换成一个具体动作。
 * ```
 *
 * - **一条一节**：`## 编号 · 模式`，认得出几样算几样（模式认不出当「其它」，没有编号就按顺序补一个）。作者手改坏了
 *   也不抛（第 1 条），认不出的段落算进说明里，不丢字。
 * - **原文**：`>` 开头的几行，多行原样拼回，是批注此刻圈住的那段字。**位置**是它在被批文件里的下标（`\r\n` 归一成 `\n`
 *   之后的 UTF-16 下标，`end` 不含）；原文被删光了只剩一个数（一个点）。时间是加批注的那一刻。
 * - **说明**：其余的字，作者随手改。以 `#` 开头的行写盘时前面加 `\`，免得被认成下一条。
 * - `nextId`：编号只增不减。删掉最后一条再加一条不会撞上旧编号——agent 手里可能还拿着那个旧编号来 `done`。
 * - **旧格式**（2026-12 之前）记的是原文前后各 20 字（`- 前文：` / `- 后文：`），没有位置：照样读、照旧法定位一次，
 *   下次写回时换成位置。
 * - **更旧的写法**（2026-12-15 之前）：标题里的状态（待处理 / 等你看）不认、一律当还没处理；`### 回复 · 谁 · 时间`
 *   按「谁：内容」并进说明末尾（不丢字，下次写回就是说明的一部分）；模式「讨论」当「其它」，说明前加「讨论：」。
 *
 * ## 位置怎么跟着正文走
 *
 * 位置是主、原文是校验：位置上的字与原文一样就是它（{@link locateAnnotation}）。正文每次经网关写盘（编辑器保存、agent 的
 * `edit`、退回版本……），网关比对改前改后，按 {@link followTextChange} 把每条的位置挪过去、原文换成挪过去之后圈住的字
 * （`workspace/annotationFiles.ts`）。所以 agent 改过的那段，作者验收时高亮的就是改后的字；绕过网关改的（外部编辑器、
 * git pull）位置会对不上，那时按原文找离旧位置最近的一处，再找不到才算「原文已改动」。
 *
 * ## 状态：待处理（`open`，默认）与已解决（`resolved`）
 *
 * 旧批注文件没有状态字段，一律默认待处理（`open`）。标为已解决（`resolved`）时标题末尾记 `· 已解决`（并可附 `- 解决时间：`），
 * 保留编号、引文与说明，不再算待处理、默认不传给 agent、不计入全书待处理汇总；重开恢复为待处理。删除（`annotations done` / 界面「删掉」）
 * 仍直接从文件移掉并强制存一版历史版本，与解决明确区分。「原文已改动」不是状态，是定位的结果，每次现算。
 *
 * ## 给 agent 看的样子
 *
 * 全文原样、批注处插上编号标记 `<a1>…</a1>`，批注的说明与该怎么处理集中写在末尾（{@link renderAnnotatedView}）。
 * agent 照着全文改，改正文仍用 `edit`；混进 `old` / `new` 里的标记由工具层去掉（{@link stripAnnotationMarkers}）。
 */
import { locateQuote } from './quote';
import { TextChange, diffHunks } from './textHunks';

// ---------------------------------------------------------------- 模式

export type AnnotationMode = 'delete' | 'modify' | 'add' | 'other';

export interface AnnotationModeSpec {
  mode: AnnotationMode;
  /** 界面与文件里的叫法。 */
  label: string;
  /** 不写说明时 agent 照着办的那句（悬停提示也是它）。 */
  brief: string;
  /** 说明必填（其它）。 */
  needsNote: boolean;
}

/**
 * 预设模式。**这张表是唯一的一份**：右键菜单的子项、加批注小框上的几颗按钮、编辑区里的颜色（`ann-<mode>`）、
 * agent 收到的「该做的事」都从这里来，加一种只改这里。
 *
 * agent 手上是全文，所以这里只说意思、不卡篇幅：卡死「只改这几个字」「不超过一段」，改出来前后接不上。
 */
export const ANNOTATION_MODES: readonly AnnotationModeSpec[] = [
  {
    mode: 'delete',
    label: '删除',
    brief: '删掉圈住的字，前后接顺；紧挨着的衔接可以顺手调，不另写新内容。',
    needsNote: false,
  },
  {
    mode: 'modify',
    label: '修改',
    brief: '按作者的说明改写圈住的字；没写说明就保留它在情节里的作用、换个更好的写法。前后衔接可以一起调。',
    needsNote: false,
  },
  {
    mode: 'add',
    label: '增加',
    brief: '在圈住的字后面补写；作者写了补什么就照着补，没写就按上下文补出这里缺的内容，篇幅照需要来。',
    needsNote: false,
  },
  {
    mode: 'other',
    label: '其它',
    brief: '照作者的说明做。',
    needsNote: true,
  },
];

/** 每一种模式都要守的那条：以批注处为中心，别处不借机改，牵连别的文件的说出来由作者定。 */
export const ANNOTATION_SCOPE_RULE =
  '以批注处为中心改，前后衔接可以一起调，别处不借机改；牵连到别的文件（后文、细纲、叙事线、角色卡）的在对话里说出来，由作者决定。';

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
  // 「其他」与「其它」都是常见写法；「讨论」是取消了的旧模式（读成其它，见 {@link LEGACY_DISCUSS_LABEL}）。
  return t === '其他' || isLegacyDiscuss(t) ? 'other' : undefined;
}

/** 取消了的旧模式「讨论」：读成「其它」，说明前加这几个字，agent 看得出作者原本只是想问一句。 */
const LEGACY_DISCUSS_LABEL = '讨论';

function isLegacyDiscuss(t: string): boolean {
  return t === LEGACY_DISCUSS_LABEL || t.toLowerCase() === 'discuss';
}

// ---------------------------------------------------------------- 状态

/** 批注的处理状态：缺省或 `open` 为待处理，`resolved` 为已解决。 */
export type AnnotationStatus = 'open' | 'resolved';

/** 界面与工具按状态筛选的口径。 */
export type AnnotationStatusFilter = 'all' | AnnotationStatus;

export function annotationStatus(item: Pick<Annotation, 'status'>): AnnotationStatus {
  return item.status === 'resolved' ? 'resolved' : 'open';
}

export function isAnnotationOpen(item: Pick<Annotation, 'status'>): boolean {
  return annotationStatus(item) === 'open';
}

export function isAnnotationResolved(item: Pick<Annotation, 'status'>): boolean {
  return annotationStatus(item) === 'resolved';
}

/** 标题或元数据里的状态（认不出的旧写法如「等你看」「已处理」返回 undefined，按默认待处理）。 */
export function parseAnnotationStatus(raw: string | undefined): AnnotationStatus | undefined {
  const t = (raw ?? '').trim();
  if (!t) {
    return undefined;
  }
  const lower = t.toLowerCase();
  if (lower === 'resolved' || t === '已解决') {
    return 'resolved';
  }
  if (lower === 'open' || lower === 'pending' || t === '待处理' || t === '未解决') {
    return 'open';
  }
  return undefined;
}

export function statusLabel(status: AnnotationStatus): string {
  return status === 'resolved' ? '已解决' : '待处理';
}

// ---------------------------------------------------------------- 数据

/** 一段字在一份文件里的位置（`end` 不含）。 */
export interface TextRange {
  start: number;
  end: number;
}

/** 加批注时圈住的那段：原文与它的位置。 */
export interface AnnotationAnchor extends TextRange {
  quote: string;
}

export interface Annotation {
  id: string;
  mode: AnnotationMode;
  /** 处理状态：缺省为待处理（`open`），标为已解决时记 `'resolved'`。 */
  status?: AnnotationStatus;
  /** 此刻圈住的那段字。空串：批的字被删光了，只剩一个点（`start === end`）。 */
  quote: string;
  /** 位置。手写的、旧格式的没有。 */
  start?: number;
  end?: number;
  /** 旧格式的前后文（只用来定位一次，写回时换成位置）。 */
  before?: string;
  after?: string;
  /** 加批注的那一刻（本地时间 `YYYY-MM-DD HH:mm`）。 */
  time: string;
  /** 标为已解决的本地时间（`YYYY-MM-DD HH:mm`），重开时清除。 */
  resolvedTime?: string;
  note: string;
}

export interface AnnotationDoc {
  /** 下一条用几号（只增不减）。 */
  nextId: number;
  items: Annotation[];
}

/** 一条批注的原文最长多少字。选了半章去批，定位与 agent 那边都没法用。 */
export const ANNOTATION_QUOTE_MAX = 4000;
/** 说明最长多少字。 */
export const ANNOTATION_NOTE_MAX = 2000;

/** 这一条有没有可用的位置。 */
export function hasPosition(item: Partial<TextRange>): item is TextRange {
  return (
    Number.isInteger(item.start) && Number.isInteger(item.end) && (item.start as number) >= 0 && (item.end as number) >= (item.start as number)
  );
}

// ---------------------------------------------------------------- 解析

const SEP_RE = /\s*[·・|｜]\s*/u;
const ID_RE = /^a(\d+)$/i;
const META_RE = /^-\s*(前文|后文|时间|位置|状态|解决时间)\s*[：:]\s?(.*)$/u;
const POS_RE = /^(\d+)(?:\s*[-–—~～]\s*(\d+))?$/u;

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
  let cur: Cursor | undefined;
  const flush = () => {
    if (!cur) {
      return;
    }
    closeBody(cur);
    if (cur.discuss) {
      cur.item.note = `${LEGACY_DISCUSS_LABEL}：${cur.item.note}`.replace(/：$/, '');
    }
    items.push(cur.item);
    cur = undefined;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    const h2 = /^##(?!#)\s*(.*)$/.exec(line);
    if (h2) {
      flush();
      cur = { ...headOf(h2[1]), phase: 'head', body: [] };
      continue;
    }
    if (!cur) {
      // 标题行与说明之前的东西：不是任何一条批注，不认。
      continue;
    }
    const h3 = /^###(?!#)\s*(.*)$/.exec(line);
    if (h3 && /^回复/.test(h3[1].trim())) {
      // 旧写法的回复：并进说明末尾（closeBody），不丢字。
      closeBody(cur);
      const parts = h3[1].trim().split(SEP_RE);
      cur.replyWho = (parts[1] ?? '').trim() || 'agent';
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
        applyMeta(cur.item, meta[1], meta[2]);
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

function applyMeta(item: Annotation, key: string, raw: string): void {
  if (key === '时间') {
    item.time = raw.trim();
    return;
  }
  if (key === '状态') {
    const status = parseAnnotationStatus(raw);
    if (status === 'resolved') {
      item.status = 'resolved';
    } else if (status === 'open') {
      delete item.status;
    }
    return;
  }
  if (key === '解决时间') {
    const t = raw.trim();
    if (t) {
      item.resolvedTime = t;
    }
    return;
  }
  if (key === '位置') {
    // 认不出（手改坏了）就当没有位置，按原文找。
    const m = POS_RE.exec(raw.trim());
    if (m) {
      const start = Number(m[1]);
      const end = m[2] === undefined ? start : Number(m[2]);
      if (end >= start) {
        item.start = start;
        item.end = end;
      }
    }
    return;
  }
  const value = raw.replace(/↵/g, '\n');
  if (key === '前文') {
    item.before = value;
  } else {
    item.after = value;
  }
}

interface Cursor {
  item: Annotation;
  /** 旧模式「讨论」（读成其它，说明前加字）。 */
  discuss: boolean;
  phase: 'head' | 'note' | 'reply';
  body: string[];
  /** 正在读的旧回复是谁写的。 */
  replyWho?: string;
}

/** 标题行：编号、模式、可选状态（`已解决` / `resolved`；旧写法如 `等你看` / `已处理` 不认，默认待处理）。 */
function headOf(raw: string): { item: Annotation; discuss: boolean } {
  const item: Annotation = {
    id: '',
    mode: 'other',
    quote: undefined as unknown as string,
    time: '',
    note: '',
  };
  let modeSeen = false;
  let statusSeen = false;
  let discuss = false;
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
      discuss = isLegacyDiscuss(token.trim());
      modeSeen = true;
      continue;
    }
    const status = parseAnnotationStatus(token);
    if (status && !statusSeen) {
      if (status === 'resolved') {
        item.status = 'resolved';
      }
      statusSeen = true;
    }
  }
  return { item, discuss };
}

function closeBody(cur: Cursor): void {
  const text = trimBlankLines(cur.body).join('\n');
  if (cur.phase === 'reply' && cur.replyWho !== undefined) {
    if (text) {
      const line = `${cur.replyWho}：${text}`;
      cur.item.note = cur.item.note ? `${cur.item.note}\n\n${line}` : line;
    }
    cur.replyWho = undefined;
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
    const resolved = isAnnotationResolved(item);
    out.push('', `## ${item.id} · ${modeSpec(item.mode).label}${resolved ? ' · 已解决' : ''}`);
    if (item.quote) {
      for (const l of item.quote.split('\n')) {
        out.push(l ? `> ${l}` : '>');
      }
    }
    if (hasPosition(item)) {
      out.push(`- 位置：${item.start === item.end ? item.start : `${item.start}-${item.end}`}`);
    } else {
      // 旧格式还没换成位置：前后文留着，下次定位还用得上。
      if (item.before) {
        out.push(`- 前文：${oneLine(item.before)}`);
      }
      if (item.after) {
        out.push(`- 后文：${oneLine(item.after)}`);
      }
    }
    if (item.time) {
      out.push(`- 时间：${item.time}`);
    }
    if (resolved && item.resolvedTime) {
      out.push(`- 解决时间：${item.resolvedTime}`);
    }
    if (item.note.trim()) {
      out.push('', ...escapeBody(item.note));
    }
  }
  return `${out.join('\n')}\n`;
}

function oneLine(text: string): string {
  return text.replace(/\r?\n/g, '↵');
}

/** 说明里这几种行开头的字会被认成结构（下一条、原文、位置等），写盘时前面加 `\\`，读回来去掉。 */
const STRUCTURAL_RE = /^(\s*#|>|\s*-\s*(前文|后文|时间|位置|状态|解决时间)\s*[：:]|\\)/u;
const ESCAPED_RE = /^\\(\s*#|>|\s*-\s*(前文|后文|时间|位置|状态|解决时间)\s*[：:]|\\)/u;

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
    quote: input.quote,
    ...(hasPosition(input) ? { start: input.start, end: input.end } : {}),
    time: stampOf(now),
    note: clip(input.note ?? '', ANNOTATION_NOTE_MAX),
  };
  doc.nextId += 1;
  doc.items.push(item);
  return item;
}

/** 改圈住的那段（作者「重新圈定」）。 */
export function setAnchor(item: Annotation, anchor: AnnotationAnchor): void {
  item.quote = anchor.quote;
  if (hasPosition(anchor)) {
    item.start = anchor.start;
    item.end = anchor.end;
  } else {
    delete item.start;
    delete item.end;
  }
  delete item.before;
  delete item.after;
}

export function removeAnnotation(doc: AnnotationDoc, id: string): boolean {
  const before = doc.items.length;
  const key = (id ?? '').trim().toLowerCase();
  doc.items = doc.items.filter((item) => item.id !== key);
  return doc.items.length !== before;
}

/** 标为已解决：保留编号、引文与说明，记录解决时间。已是已解决时返回 false。 */
export function markAnnotationResolved(item: Annotation, now: Date): boolean {
  if (isAnnotationResolved(item)) {
    return false;
  }
  item.status = 'resolved';
  item.resolvedTime = stampOf(now);
  return true;
}

/** 重新打开：恢复为待处理，清除解决时间。已是待处理时返回 false。 */
export function markAnnotationOpen(item: Annotation): boolean {
  if (isAnnotationOpen(item)) {
    return false;
  }
  delete item.status;
  delete item.resolvedTime;
  return true;
}
function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

// ---------------------------------------------------------------- 定位

/**
 * 批注的定位结果：`exact` 位置上就是原文（或没有位置时原文一字不差找到了）；`moved` 位置对不上、原文在别处
 * （绕过网关改了正文），或者旧格式的原文改过、前后文夹得住；`fuzzy` 差几个标点空格。
 */
export type AnchorState = 'exact' | 'moved' | 'fuzzy';

export interface AnchorHit extends TextRange {
  state: AnchorState;
}

/** 定位要的几样（{@link Annotation} 的子集，旧格式多前后文）。 */
export type AnchorLike = Pick<Annotation, 'quote'> & Partial<TextRange> & { before?: string; after?: string };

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

function nearest(candidates: readonly number[], to: number): number {
  let best = candidates[0];
  for (const at of candidates) {
    if (Math.abs(at - to) < Math.abs(best - to)) {
      best = at;
    }
  }
  return best;
}

/**
 * 批注现在落在这份文字的哪一段。找不到 undefined（界面上叫「原文已改动」）。
 *
 * 1. **位置上就是原文**：正常情况——网关每次写盘都把位置挪好了。
 * 2. **原文在别处**：位置对不上（外部编辑器、git pull 改了正文），同样的字出现几处时挑离旧位置最近的一处。
 *    网关外挪动的字数超过两处同样的字之间一半的距离时会挑错——只有绕过网关的改动才走到这里，认这个代价，
 *    作者可以「圈选中的字」重新圈定。旧格式没有位置：挑前后文对得最多的那一处。
 * 3. **旧格式、原文被改过**：前文与后文都还在、中间隔着的字数说得过去，中间那段就是它。
 * 4. **差几个标点空格**：归一化之后再找（`quote.ts` 的 `locateQuote`）。
 *
 * 原文是空的：有位置就是那一个点（批的字被删光了），没有位置（手写的整份批注）不定位。
 */
export function locateAnnotation(text: string, anchor: AnchorLike): AnchorHit | undefined {
  const quote = anchor.quote ?? '';
  const pos = hasPosition(anchor) ? anchor : undefined;
  if (!quote) {
    return pos && pos.start <= (text ?? '').length ? { start: pos.start, end: pos.start, state: 'exact' } : undefined;
  }
  if (!text) {
    return undefined;
  }
  if (pos && text.slice(pos.start, pos.end) === quote) {
    return { start: pos.start, end: pos.end, state: 'exact' };
  }
  const exact = occurrences(text, quote);
  if (exact.length > 0) {
    if (pos) {
      const at = nearest(exact, pos.start);
      return { start: at, end: at + quote.length, state: 'moved' };
    }
    const before = anchor.before ?? '';
    const after = anchor.after ?? '';
    let best = exact[0];
    let bestScore = -1;
    for (const at of exact) {
      const head = text.slice(Math.max(0, at - before.length), at);
      const tail = text.slice(at + quote.length, at + quote.length + after.length);
      const score = commonSuffix(head, before) + commonPrefix(tail, after);
      if (score > bestScore) {
        best = at;
        bestScore = score;
      }
    }
    return { start: best, end: best + quote.length, state: 'exact' };
  }

  const before = anchor.before ?? '';
  const after = anchor.after ?? '';
  if (!pos && before.trim().length >= 2 && after.trim().length >= 2) {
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

/** 选区 → 批注圈住的那段。选区是空的就批光标所在的那一行（一段），首尾的空白（含全角空格缩进）不算。 */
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
  return { ok: true, start: a, end: b, anchor: { quote: text.slice(a, b), start: a, end: b } };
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

// ---------------------------------------------------------------- 跟着正文改动挪

/** 「增加」模式补的字紧挨在批注后面时，中间最多隔几个空白还算紧挨着。 */
const TRAILING_GAP = 4;

/**
 * 正文的一处改动之后，批注圈住的这一段挪到哪里（网关写盘时用，见 {@link followTextChange}）。
 *
 * 与编辑区里打字时的规则（前端 `annotationsCore.ts` 的 `mapLiveRange`）不一样的地方是有意的：这里的改动是 agent 改的、
 * 整份写回的，**压在批注上的改动把换进来的字并进批注**——agent 改了却没删的那条（拿不准、留给作者），作者看到的正是改成了什么。
 *
 * - 整个在前面（含紧挨着开头的插入）：平移。
 * - 整个在后面（含紧挨着末尾的插入）：不动。`trailing`（「增加」模式）时，紧挨末尾（中间只隔几个空白）的插入算进来。
 * - 压在上面：并上换进来的字；整段被删光、什么都没换进来，缩成一个点。
 * - 一个点（批的字早删光了）：插在这个点上、或者改动把它整个盖在中间，换进来的字就是它的新内容；只是挨着它的改动照常平移。
 *
 * `text` 是改动之前的字（`trailing` 看中间隔着什么）。
 */
export function mapAnnotationRange(r: TextRange, change: TextChange, opts: { trailing?: boolean; text?: string } = {}): TextRange {
  const cs = change.at;
  const ce = change.at + change.removed.length;
  const ins = change.inserted.length;
  const delta = ins - change.removed.length;
  if (r.start === r.end) {
    const p = r.start;
    if ((cs === p && ce === p) || (cs < p && p < ce)) {
      return { start: cs, end: cs + ins };
    }
    return ce <= p ? { start: p + delta, end: p + delta } : r;
  }
  if (ce <= r.start) {
    return { start: r.start + delta, end: r.end + delta };
  }
  if (cs >= r.end) {
    const added = change.inserted.trimEnd().length;
    if (opts.trailing && change.removed === '' && added > 0 && cs - r.end <= TRAILING_GAP) {
      const gap = opts.text?.slice(r.end, cs) ?? '';
      if (gap.length === cs - r.end && !gap.trim()) {
        return { start: r.start, end: cs + added };
      }
    }
    return r;
  }
  const start = Math.min(r.start, cs);
  const end = ce >= r.end ? cs + ins : r.end + delta;
  return end > start ? { start, end } : { start, end: start };
}

/**
 * 正文从 `oldText` 改成了 `newText`：每条批注跟过去，返回挪了几条（`items` 原地改）。
 *
 * 每一条先认清它在 `oldText` 里圈的是哪段：
 * 1. 位置上就是原文：从这里跟着改动挪。
 * 2. 位置在 `newText` 里已经对得上（批注按编辑区里还没保存的字加的；批注文件先一步被放回了当时那一版）：不动。
 * 3. 按原文在 `oldText` 里找得到（{@link locateAnnotation}）：从找到的地方挪；只在 `newText` 里找得到：直接用。
 * 都不行就不动（读的时候标「原文已改动」）。挪完原文换成新位置上的字，旧格式的前后文去掉。
 */
export function followTextChange(items: Annotation[], oldText: string, newText: string): number {
  if (items.length === 0 || oldText === newText) {
    return 0;
  }
  const hunks = diffHunks(oldText, newText);
  let moved = 0;
  for (const item of items) {
    const next = followOne(item, oldText, newText, hunks);
    if (!next) {
      continue;
    }
    if (isAnnotationResolved(item) && next.quote !== item.quote) {
      // 已解决批注在原文变化时保留原引文，供回看与定位提示，不用改后的字覆盖历史引文。
      continue;
    }
    const legacy = item.before !== undefined || item.after !== undefined;
    if (legacy || next.start !== item.start || next.end !== item.end || next.quote !== item.quote) {
      setAnchor(item, next);
      moved++;
    }
  }
  return moved;
}

function followOne(item: Annotation, oldText: string, newText: string, hunks: readonly TextChange[]): AnnotationAnchor | undefined {
  const quote = item.quote ?? '';
  const pos = hasPosition(item) ? item : undefined;
  const fits = (t: string) => !!pos && (quote ? t.slice(pos.start, pos.end) === quote : pos.start <= t.length);
  let r: TextRange | undefined;
  if (fits(oldText)) {
    r = { start: pos!.start, end: pos!.end };
  } else if (fits(newText)) {
    return undefined;
  } else {
    const hit = locateAnnotation(oldText, item);
    if (hit) {
      r = { start: hit.start, end: hit.end };
    } else {
      const now = locateAnnotation(newText, item);
      return now ? { quote: newText.slice(now.start, now.end), start: now.start, end: now.end } : undefined;
    }
  }
  const trailing = item.mode === 'add';
  for (let k = hunks.length - 1; k >= 0; k--) {
    r = mapAnnotationRange(r, hunks[k], { trailing, text: oldText });
  }
  return { quote: newText.slice(r.start, r.end), start: r.start, end: r.end };
}

// ---------------------------------------------------------------- 给 agent 看的带标记全文

/** 批注标记：`<a1>` `</a1>`；正文里本来就有这种写法时换成 `<批注a1>`。 */
const MARKER_TOKEN_RE = /<\/?(?:批注)?a\d+>/g;
const PLAIN_MARKER_RE = /<\/?a\d+>/;

interface MarkerStyle {
  open: (id: string) => string;
  close: (id: string) => string;
  sample: string;
}

function markerStyleFor(body: string): MarkerStyle {
  return PLAIN_MARKER_RE.test(body)
    ? { open: (id) => `<批注${id}>`, close: (id) => `</批注${id}>`, sample: '<批注aN>…</批注aN>' }
    : { open: (id) => `<${id}>`, close: (id) => `</${id}>`, sample: '<aN>…</aN>' };
}

/** 这段字里有没有像批注标记的东西（`edit` / `write` 先用它粗筛，有才去读文件比对）。 */
export function hasAnnotationMarker(text: string): boolean {
  return /<\/?(?:批注)?a\d+>/.test(text);
}

/**
 * agent 交回来的字里混进了带标记全文里的标记（照抄了 `<a3>`）：去掉**这份文件里本来没有**的那几个。
 * 正文里真有 `<a3>` 这样的字（罕见），原样留着。
 */
export function stripAnnotationMarkers(text: string, fileText: string): { text: string; removed: number } {
  let removed = 0;
  const out = text.replace(MARKER_TOKEN_RE, (token) => {
    if (fileText.includes(token)) {
      return token;
    }
    removed++;
    return '';
  });
  return { text: out, removed };
}

/** 带标记全文超过这么多字时，只给批注前后的段落（略去的地方写明，第 2 条）。 */
export const ANNOTATED_VIEW_MAX_CHARS = 60_000;
/** 只给批注前后段落时，每条前后各留几行。 */
const VIEW_CONTEXT_LINES = 6;

export interface AnnotatedViewOptions {
  /** 被批文件的工程相对路径。 */
  path: string;
  /** 给人看的称呼（「第 3 章 夜访」），可以不给。 */
  label?: string;
  /** 末尾「怎么处理」那几行（模式的意思之后）：写着「用 edit 改、用 done 删」。 */
  how?: readonly string[];
  /** 全文超过这么多字只给批注前后的段落。缺省 {@link ANNOTATED_VIEW_MAX_CHARS}。 */
  maxChars?: number;
}

export interface AnnotatedView {
  text: string;
  /** 几条批注（标进正文的与找不到位置的都算；在文件里的都是还没处理的）。 */
  open: number;
  /** 找不到位置、只列在末尾的几条。 */
  lost: number;
  /** 全文太长、略去了一部分。 */
  windowed: boolean;
}

/**
 * 一份文件的批注给 agent 看的样子：**全文原样，批注处插上编号标记，说明与该怎么处理集中写在末尾**。
 *
 * - 找不到位置的不硬插，列在末尾、写明批注时圈的是什么（第 2 条）。
 * - 几条重叠、嵌套照样标：标记带编号，交错着也分得清；字被删光的那条是 `<aN></aN>` 一个点。
 * - 全文超过 `maxChars` 只给批注前后各几行，略去的地方写明行号与字数，开头也说一句。
 */
export function renderAnnotatedView(text: string | undefined, items: readonly Annotation[], opts: AnnotatedViewOptions): AnnotatedView {
  const body = (text ?? '').replace(/\r\n?/g, '\n');
  const open = items.filter(isAnnotationOpen);
  const style = markerStyleFor(body);
  const located = open.map((item) => ({ item, hit: text === undefined ? undefined : locateAnnotation(body, item) }));
  const placed = located.filter((l): l is { item: Annotation; hit: AnchorHit } => !!l.hit);
  const lost = located.filter((l) => !l.hit).map((l) => l.item);

  // 插标记：同一个位置先收（里层先收），再放一个点，最后开（外层先开）。
  type Ev = { at: number; order: number; key: number; text: string };
  const events: Ev[] = [];
  for (const { item, hit } of placed) {
    if (hit.end === hit.start) {
      events.push({ at: hit.start, order: 1, key: 0, text: `${style.open(item.id)}${style.close(item.id)}` });
    } else {
      events.push({ at: hit.start, order: 2, key: -hit.end, text: style.open(item.id) });
      events.push({ at: hit.end, order: 0, key: -hit.start, text: style.close(item.id) });
    }
  }
  events.sort((a, b) => a.at - b.at || a.order - b.order || a.key - b.key);
  const parts: string[] = [];
  let from = 0;
  for (const ev of events) {
    parts.push(body.slice(from, ev.at), ev.text);
    from = ev.at;
  }
  parts.push(body.slice(from));
  const marked = parts.join('');

  const label = opts.label && opts.label !== opts.path ? `${opts.label}（${opts.path}）` : opts.path;
  const maxChars = opts.maxChars ?? ANNOTATED_VIEW_MAX_CHARS;
  const windowed = body.length > maxChars && placed.length > 0;
  const out: string[] = [`# 批注：${label}`];
  if (text === undefined) {
    out.push(`待处理 ${open.length} 条。这份文件现在读不到了（删了或搬走了），批注都没法定位，列在下面。`);
  } else {
    out.push(
      `待处理 ${open.length} 条。下面是这份文件的${windowed ? '一部分' : '全文'}，${style.sample} 圈出作者批注的字（编号对应末尾的批注），标记本身不是正文。`
    );
    if (windowed) {
      out.push(`全文 ${body.length} 字，超过 ${maxChars} 字，只给了每条批注前后各 ${VIEW_CONTEXT_LINES} 行，略去的地方标了「……略……」；要看全文用 read。`);
    }
    out.push('', '===== 正文开始 =====', windowed ? windowOf(marked, body, placed.map((p) => p.hit)) : marked, '===== 正文结束 =====');
  }

  out.push('', '===== 批注 =====');
  const byPos = [...placed].sort((a, b) => a.hit.start - b.hit.start);
  for (const { item, hit } of byPos) {
    out.push('', ...describeItem(item, `第 ${paragraphAt(body, hit.start)} 段${hit.start === hit.end ? '（圈的字已经删光了，这里只剩一个点）' : ''}`));
  }
  for (const item of lost) {
    out.push('', ...describeItem(item, '原文找不到了'));
    if (item.quote) {
      out.push(`批注时圈的是：「${clipQuoteText(item.quote, 200)}」——确实不在了就在对话里说一声，这一条留给作者删。`);
    }
  }

  const modes = ANNOTATION_MODES.filter((m) => open.some((i) => i.mode === m.mode));
  out.push('', '===== 怎么处理 =====');
  for (const m of modes) {
    out.push(`- ${m.label}：${m.brief}`);
  }
  for (const line of opts.how ?? []) {
    out.push(`- ${line}`);
  }
  return { text: out.join('\n'), open: open.length, lost: lost.length, windowed };
}

function describeItem(item: Annotation, where: string): string[] {
  const spec = modeSpec(item.mode);
  const out = [`[${item.id}] ${spec.label} · ${where}`];
  out.push(`作者：${item.note.trim() || `（没写说明，按下面「${spec.label}」的意思办）`}`);
  return out;
}

/** 只留批注前后各几行，略去的写明。`marked` 与 `body` 行数一样（标记里没有换行）。 */
function windowOf(marked: string, body: string, hits: readonly TextRange[]): string {
  const lines = marked.split('\n');
  const plainLines = body.split('\n');
  const lineAt = (offset: number) => {
    let n = 0;
    for (let i = 0; i < offset && i < body.length; i++) {
      if (body.charCodeAt(i) === 10) {
        n++;
      }
    }
    return n;
  };
  const keep = new Uint8Array(lines.length);
  for (const h of hits) {
    const a = Math.max(0, lineAt(h.start) - VIEW_CONTEXT_LINES);
    const b = Math.min(lines.length - 1, lineAt(h.end) + VIEW_CONTEXT_LINES);
    for (let i = a; i <= b; i++) {
      keep[i] = 1;
    }
  }
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (keep[i]) {
      out.push(lines[i]);
      i++;
      continue;
    }
    let j = i;
    let chars = 0;
    while (j < lines.length && !keep[j]) {
      chars += plainLines[j].length;
      j++;
    }
    out.push(`……略（第 ${i + 1}–${j} 行，${chars} 字，与批注无关）……`);
    i = j;
  }
  return out.join('\n');
}
