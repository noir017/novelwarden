/**
 * 操作记录的落盘（协议见 `protocol/usage.ts`）：`<配置目录>/usage/YYYY-MM-DD.jsonl`，一行一条，留 30 天。
 *
 * - 放在配置目录而不是书里：它说的是界面，不是哪本书，也免得被 Git 自动同步提交出去。
 * - **写之前在这里过一遍**（{@link cleanUsageEvent}），只留认识的字段；界面上的字只留源码里本来就写着的
 *   （{@link usageTextFilter}）：按钮上可能是章名、人名，前端分不清，这里是唯一的关口。
 * - 可丢弃：写不进去只记一条日志，不打扰作者。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { USAGE_KINDS, USAGE_NOTE_MAX, type UsageEvent, type UsageStatus } from '../protocol/usage';
import { homeDir } from '../stores';
import { describeError, scoped } from './logger';

const log = scoped('操作记录');

const KEEP_DAYS = 30;
/** 一天最多写这么多，防着哪里失控把盘写满。 */
const MAX_DAY_BYTES = 10 * 1024 * 1024;
const MAX_BATCH = 500;
const FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/** 控件名、弹层名这些：只认代码里会出现的字符，带中文、空格、斜杠的一律不要。 */
const NAME = /^[\w.#[\]=:+-]{1,80}$/;
const NAME_KEYS = ['at', 'in', 'near', 'act', 'via', 'ver', 'screen'] as const;
const NUMBER_KEYS = ['n', 'r', 'w', 'h', 'ms', 'acts'] as const;
const FLAG_KEYS = ['ctl', 'dis', 'typed', 'ok', 'unknown'] as const;

/** 界面上的一段字 → 能记的样子；认不出就是 undefined。 */
export type UsageTextFilter = (text: string) => string | undefined;

/**
 * 按源码里的固定文案放行。`texts` 里带 `\0` 的是模板（`第 ${no} 章` → `第 \0 章`），对得上时记成「第 … 章」，
 * 填进去的那部分不记。几个模板都对得上用固定字最多的那个。
 */
export function usageTextFilter(texts: readonly string[]): UsageTextFilter {
  const fixed = new Set(texts.filter((t) => !t.includes('\0')));
  const patterns = texts
    .filter((t) => t.includes('\0'))
    .map((t) => ({
      size: t.replaceAll('\0', '').length,
      shown: t.replaceAll('\0', '…'),
      re: new RegExp(`^${t.split('\0').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's'),
    }))
    .sort((a, b) => b.size - a.size);
  return (text) => {
    const t = text.trim();
    return fixed.has(t) ? t : patterns.find((p) => p.re.test(t))?.shown;
  };
}

/** 网页送来的一条：只留认识的字段，认不出种类的整条不要。 */
export function cleanUsageEvent(raw: unknown, filter: UsageTextFilter): UsageEvent | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined;
  }
  const from = raw as Record<string, unknown>;
  const kind = USAGE_KINDS.find((k) => k === from.k);
  if (!kind || typeof from.t !== 'number' || !Number.isFinite(from.t) || typeof from.s !== 'string' || !/^\w{1,16}$/.test(from.s)) {
    return undefined;
  }
  const out: Record<string, unknown> = { t: Math.round(from.t), s: from.s, k: kind };
  for (const key of NAME_KEYS) {
    const v = from[key];
    if (typeof v === 'string' && NAME.test(v)) {
      out[key] = v;
    }
  }
  for (const key of NUMBER_KEYS) {
    const v = from[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.round(v);
    }
  }
  for (const key of FLAG_KEYS) {
    if (from[key] === true || (key === 'ok' && from.ok === false)) {
      out[key] = from[key];
    }
  }
  const label = typeof from.label === 'string' ? filter(from.label) : undefined;
  if (label) {
    out.label = label;
  }
  if (kind === 'note' && typeof from.text === 'string') {
    out.text = from.text.slice(0, USAGE_NOTE_MAX);
  }
  return out as unknown as UsageEvent;
}

export function usageDir(): string {
  return path.join(homeDir(), 'usage');
}

function dayOf(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

async function listFiles(): Promise<string[]> {
  const names = await fs.readdir(usageDir()).catch(() => [] as string[]);
  return names.filter((n) => FILE.test(n)).sort();
}

/** 读、写、清空排一条队：清空之后不该又冒出清空之前那一批。 */
let queue: Promise<unknown> = Promise.resolve();
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn);
  queue = run.catch(() => undefined);
  return run;
}

/** 追加一批。写不进去不抛。 */
export function appendUsage(raw: unknown, filter: UsageTextFilter, now = new Date()): Promise<void> {
  const events = (Array.isArray(raw) ? raw.slice(0, MAX_BATCH) : []).flatMap((e) => cleanUsageEvent(e, filter) ?? []);
  if (events.length === 0) {
    return Promise.resolve();
  }
  return queued(async () => {
    const file = path.join(usageDir(), `${dayOf(now)}.jsonl`);
    const size = await fs.stat(file).then((s) => s.size, () => undefined);
    if (size === undefined) {
      await fs.mkdir(usageDir(), { recursive: true });
      await prune(now);
    } else if (size > MAX_DAY_BYTES) {
      return;
    }
    await fs.appendFile(file, events.map((e) => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 });
  }).catch((err) => log.warn('没写进去', describeError(err)));
}

/** 每天第一次写时清掉过期的。 */
async function prune(now: Date): Promise<void> {
  const oldest = `${dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS + 1))}.jsonl`;
  for (const name of await listFiles()) {
    if (name < oldest) {
      await fs.rm(path.join(usageDir(), name), { force: true });
    }
  }
}

export function usageStatus(enabled: boolean): Promise<UsageStatus> {
  return queued(async () => {
    const files = await listFiles();
    let bytes = 0;
    for (const name of files) {
      bytes += await fs.stat(path.join(usageDir(), name)).then((s) => s.size, () => 0);
    }
    return { enabled, days: files.length, bytes, dir: usageDir() };
  });
}

/** 全部记录接成一份（JSONL）。 */
export function readUsage(): Promise<string> {
  return queued(async () => {
    const parts = await Promise.all((await listFiles()).map((n) => fs.readFile(path.join(usageDir(), n), 'utf8').catch(() => '')));
    return parts.join('');
  });
}

export function clearUsage(): Promise<void> {
  return queued(async () => {
    for (const name of await listFiles()) {
      await fs.rm(path.join(usageDir(), name), { force: true });
    }
  });
}
