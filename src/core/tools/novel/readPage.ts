/**
 * `read` 取一页原文的那几步：切行、定起点、按两条上限取、排成带行号或纯文字。书里的对象（read.ts）与候选稿（candidateTarget.ts）
 * 共用，行号与续读位置才对得上。匿名取稿另有一份（runtime/blindShares.ts，`runtime/` 不能 import 这一层），由
 * tests/integration/mcp/blindRead.test.js 逐字比着。纯函数。
 */
import { READ_CHAR_LIMIT, READ_LINE_LIMIT } from '../../model/readLimits';

/**
 * 按行切，口径同 `Workspace.read`（`/\r?\n/`）。文件以换行结尾时最后那个空串不算一行：编辑器里看到的就是这么多行，
 * 前面各行的行号也不因此错位（空串只可能在最后）。
 */
export function splitLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export function range(lo: number, hi: number): string {
  return lo === hi ? `第 ${lo} 行` : `第 ${lo}–${hi} 行`;
}

/**
 * 起读的行号。缺省是窗口起点；负数从窗口末尾倒数（`-10` 是最后 10 行，绝对值超了落到窗口起点，不报错）；
 * 正数是文件的真实行号：落在窗口前面抬到起点，落在后面报错并写明窗口的范围。0 当 1。
 */
export function startOf(offset: number | undefined, lo: number, hi: number, what: string, total: number): number | string {
  if (offset === undefined || total === 0 || hi < lo) {
    return lo;
  }
  if (offset < 0) {
    return Math.max(lo, hi + offset + 1);
  }
  const n = Math.max(1, offset);
  if (n > hi) {
    return lo === 1 && hi === total ? `第 ${n} 行超出了：${what} 共 ${total} 行。` : `第 ${n} 行不在 ${what}（${range(lo, hi)}）里。`;
  }
  return Math.max(lo, n);
}

/** 从 `start` 起、到 `hi` 为止取一页，行数与字符数先到哪个算哪个。 */
export function takePage(lines: readonly string[], start: number, hi: number, limit?: number): string[] {
  const want = Math.min(READ_LINE_LIMIT, Math.max(1, limit ?? READ_LINE_LIMIT));
  // 字符上限：逐行累加，超了就停在上一行——切在行中间会让最后一行看起来像是原文就那么短。
  const kept: string[] = [];
  let chars = 0;
  for (let n = start; n <= hi && kept.length < want; n++) {
    const line = lines[n - 1];
    if (chars + line.length > READ_CHAR_LIMIT && kept.length > 0) {
      break;
    }
    kept.push(line);
    chars += line.length + 1;
  }
  return kept;
}

export function showLines(kept: readonly string[], start: number, plain: boolean): string {
  return plain ? kept.join('\n') : kept.map((line, i) => `${start + i}\t${line}`).join('\n');
}

/** 首行、正文、末尾说明拼成一份。不带行号时分不出哪里是说明、哪里开始是正文，前后各隔一个空行。 */
export function layoutPage(head: string, body: string, tail: readonly string[], plain: boolean): string {
  return plain ? [head, body, ...(tail.length > 0 ? [tail.join('\n')] : [])].join('\n\n') : [head, body, ...tail].join('\n');
}

export function toInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : undefined;
}
