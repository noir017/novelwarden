/**
 * 章节履历（`.novelwarden/ledger/…/NNN-标题.jsonl`）的格式：**一章一份、一行一个事件、只追加**。
 *
 * 记的是正文之外的工具对这一章做过什么——朱雀检测、去 AI 改写、保真校准，以后别的质检工具也一样。Novelwarden 只认
 * **信封**（哪一类、什么时候、对着哪一版正文、结论一个词、一句摘要、外部留底的编号），`data` 原样存、不解读：
 * 阈值、流程、「待校准 / 待重跑」这些语义在外部脚本与技能里，换检测工具不用改这里。
 *
 * - **当前状态现算、不落盘**（第 18 条的同一个思路）：某一类的「当前」就是它最新的那一行；那一行的 `textHash` 与此刻
 *   正文的指纹对得上，就是「测的就是现在这一版」，对不上就是「之后正文改过」。所以没有索引文件，也没有 `current` 字段——
 *   存下来的派生数据迟早和事件对不上。退回旧版正文时，那一版当时的记录自动重新算作当前。
 * - **只追加，旧行一字不动**：文件本身就是历史，所以不存历史版本、不进存档点、不进 agent 的改动账（第 25 条的例外）。
 * - **容错**（第 1 条）：作者可以手改这份文件；读不懂的行跳过、记下行号，不抛。
 * - **写审隔离同款**：写手那一侧（装配器、单章生成、写前简报）一个字都不读它（tests/contract/ledgerIsolation.test.js）。
 *
 * 纯函数、零 I/O。读写在 `views/ledger.ts` / `features/ledger.ts`，路径（镜像正文）在 `NovelProject.ledgerPathForChapter`。
 */

/** 元数据目录下的子目录名。 */
export const LEDGER_DIR_NAME = 'ledger';
/** 履历文件的扩展名（JSON Lines）。 */
export const LEDGER_EXT = '.jsonl';
/** 现在这一版的格式号。读的时候不挑：认不出的字段原样留着。 */
export const LEDGER_VERSION = 1;

/** 各字段的上限。`data` 按序列化后的 UTF-8 字节算：明细放外部留底，履历里只放定位与结论。 */
export const LEDGER_LIMITS = {
  kind: 24,
  status: 24,
  summary: 200,
  run: 80,
  requestId: 80,
  by: 40,
  dataBytes: 4096,
} as const;

/** `kind` / `status` 的写法：小写字母开头，小写字母、数字、连字符。 */
const SLUG_RE = /^[a-z][a-z0-9-]*$/;
/** 正文指纹：`model/fs.ts` 的 `hash`（sha1 前 16 位）。 */
export const TEXT_HASH_RE = /^[0-9a-f]{16}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** 一行事件。读出来的时候只保证 `kind` / `at` 在；其余字段可能缺（作者手改过、旧格式）。 */
export interface LedgerEvent {
  v: number;
  /** 记下的时刻（本机时区的 ISO 8601，带偏移）。由 Novelwarden 填。 */
  at: string;
  /** 哪一类事：`zhuque`、`humanize`、`calibrate`……命名空间，Novelwarden 不解读。 */
  kind: string;
  /** 结论一个词：`ok` / `high` / `done` / `needs-rerun`……由写的人定。 */
  status?: string;
  /** 对着哪一版正文（`hash(正文全文)`）。调用方给的是它测的那一版；没给就是记下那一刻的正文。 */
  textHash?: string;
  /** 那一版正文的字数（与工程页同一个数法）。只在 `textHash` 就是记下那一刻的正文时填。 */
  chars?: number;
  /** 一句话摘要，给人与 agent 扫一眼用。 */
  summary?: string;
  /** 外部留底的编号（脚本的产物目录名之类），完整明细到那里找。 */
  run?: string;
  /** 这一次追加的编号，调用方起的：断线后拿同一个编号重发不会多记一行（features/ledger.ts）。旧行没有。 */
  requestId?: string;
  /** 谁记的（MCP 客户端报的名字）。由 Novelwarden 填。 */
  by?: string;
  /** 这一类自己的数据，原样存。 */
  data?: Record<string, unknown>;
}

/** 调用方给的那几样（`at` / `chars` / `by` 由 Novelwarden 填）。 */
export interface LedgerInput {
  kind: string;
  status?: string;
  summary?: string;
  run?: string;
  requestId?: string;
  textHash?: string;
  /** JSON 对象的文本（MCP 的参数只收扁平标量），或已经解析好的对象。 */
  data?: string | Record<string, unknown>;
}

/** 校验过、归一过的调用方输入。 */
export type CheckedLedgerInput = Omit<LedgerInput, 'data'> & { data?: Record<string, unknown> };

/** 校验调用方的输入。不对就是一句给调用方看的话（第 1 条：不抛）。 */
export function checkLedgerInput(input: LedgerInput): CheckedLedgerInput | { error: string } {
  const kind = (input.kind ?? '').trim();
  const slug = checkSlug('kind', kind, LEDGER_LIMITS.kind);
  if (slug) {
    return { error: slug };
  }
  const out: CheckedLedgerInput = { kind };
  const status = (input.status ?? '').trim();
  if (status) {
    const bad = checkSlug('status', status, LEDGER_LIMITS.status);
    if (bad) {
      return { error: bad };
    }
    out.status = status;
  }
  const summary = (input.summary ?? '').replace(/\s*\n\s*/g, ' ').trim();
  if (summary) {
    if ([...summary].length > LEDGER_LIMITS.summary) {
      return { error: `summary 最多 ${LEDGER_LIMITS.summary} 字，明细放 data 或外部留底。` };
    }
    if (CONTROL_RE.test(summary)) {
      return { error: 'summary 里有控制字符。' };
    }
    out.summary = summary;
  }
  const run = (input.run ?? '').trim();
  if (run) {
    if (run.length > LEDGER_LIMITS.run || CONTROL_RE.test(run)) {
      return { error: `run 是外部留底的编号，一行、最多 ${LEDGER_LIMITS.run} 个字符。` };
    }
    out.run = run;
  }
  if (input.requestId !== undefined) {
    // 给了却是空的不当没给：多半是脚本里的变量没赋上值，放过去就悄悄失去防重。
    const requestId = input.requestId.trim();
    if (!requestId || requestId.length > LEDGER_LIMITS.requestId || CONTROL_RE.test(requestId)) {
      return { error: `requestId 是这一次追加的编号，非空、一行、最多 ${LEDGER_LIMITS.requestId} 个字符；用不着就不传。` };
    }
    out.requestId = requestId;
  }
  const textHash = (input.textHash ?? '').trim();
  if (textHash) {
    if (!TEXT_HASH_RE.test(textHash)) {
      return { error: 'textHash 是读正文时首行给的 16 位正文指纹；不知道就不传（按记下那一刻的正文算）。' };
    }
    out.textHash = textHash;
  }
  if (input.data !== undefined && input.data !== '') {
    const data = parseData(input.data);
    if (typeof data === 'string') {
      return { error: data };
    }
    out.data = data;
  }
  return out;
}

function checkSlug(field: string, value: string, max: number): string | undefined {
  if (!value) {
    return `${field} 是必填的。`;
  }
  if (value.length > max || !SLUG_RE.test(value)) {
    return `${field} 只能是小写字母开头的小写字母、数字、连字符，最多 ${max} 个字符（如 zhuque、needs-rerun），收到「${value}」。`;
  }
  return undefined;
}

function parseData(raw: string | Record<string, unknown>): Record<string, unknown> | string {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return 'data 要是一个 JSON 对象的文本，如 {"weighted":0.41}。';
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return 'data 要是一个 JSON 对象（花括号那种），不是数组或单个值。';
  }
  const bytes = new TextEncoder().encode(JSON.stringify(data)).length;
  if (bytes > LEDGER_LIMITS.dataBytes) {
    return `data 有 ${bytes} 字节，超过 ${LEDGER_LIMITS.dataBytes}：履历里只放结论与定位，完整明细留在外部、用 run 对上。`;
  }
  return data as Record<string, unknown>;
}

/** 拼一行事件（字段顺序固定，diff 好读），带换行。 */
export function renderLedgerLine(e: LedgerEvent): string {
  const ordered: Record<string, unknown> = { v: e.v, at: e.at, kind: e.kind };
  for (const key of ['status', 'textHash', 'chars', 'summary', 'run', 'requestId', 'by', 'data'] as const) {
    if (e[key] !== undefined) {
      ordered[key] = e[key];
    }
  }
  return `${JSON.stringify(ordered)}\n`;
}

export interface ParsedLedger {
  /** 按文件里的顺序（就是记下的顺序）。 */
  events: LedgerEvent[];
  /** 读不懂、跳过了的行号（1 基）。 */
  bad: number[];
}

/** 读一份履历。空行跳过；不是 JSON 对象、没有 `kind` / `at` 的行记进 `bad`。绝不抛。 */
export function parseLedger(raw: string): ParsedLedger {
  const events: LedgerEvent[] = [];
  const bad: number[] = [];
  const lines = raw.replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim()) {
      return;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      bad.push(i + 1);
      return;
    }
    const e = obj as Partial<LedgerEvent> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e) || typeof e.kind !== 'string' || !e.kind || typeof e.at !== 'string') {
      bad.push(i + 1);
      return;
    }
    events.push({ ...e, v: typeof e.v === 'number' ? e.v : LEDGER_VERSION } as LedgerEvent);
  });
  return { events, bad };
}

/** 每一类最新的那一行（文件里靠后的算新），最近记的那一类排前面。 */
export function latestByKind(events: readonly LedgerEvent[]): LedgerEvent[] {
  const last = new Map<string, { e: LedgerEvent; i: number }>();
  events.forEach((e, i) => last.set(e.kind, { e, i }));
  return [...last.values()].sort((a, b) => b.i - a.i).map((x) => x.e);
}

/** 本机时区的 ISO 8601（`2026-12-18T23:40:12+08:00`）：履历是给人读的，不用 UTC 的 Z。 */
export function localIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${off >= 0 ? '+' : '-'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}
