/**
 * 一批文件的解析结果，文件没动就不重读、不重解析（章节、细纲、角色卡、设定的列表用它，model/project.ts）。
 *
 * 作者每存一次盘就要把这几份列表重新列一遍，而动过的通常只有一份。这里每次仍然去看磁盘（每份一次 `stat`），大小、mtime、
 * ctime 都和上次一样才用上次的结果，所以在外面手改、Git 切分支照样当场认得出：
 *
 * - **先 `stat` 再读**：两步之间被改了，记下的是旧的戳，下次对不上就会重读。
 * - **刚动过的不记**（{@link SETTLE_MS}）：文件系统的时刻有粒度（几毫秒到两秒），同一格里改两次、大小又一样，戳看不出来。
 * - **交出去的是副本**：调用方在上面改了什么，不会留到下一次。
 */
import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import { fileStamp, isMissingFile, readTextIfExists } from './fs';

/** 最后一次改动离现在不到这么久的不记。FAT 的 mtime 两秒一格，留一点余量。 */
export const SETTLE_MS = 3000;

export class FileCache<T> {
  private readonly entries = new Map<string, { stamp: string; value: T }>();

  /** 这份文件的解析结果；读不到（刚被删、是个目录）是 undefined，其余读盘错误照抛（同 `readTextIfExists`）。 */
  async read(absPath: string, parse: (raw: string) => T): Promise<T | undefined> {
    const now = Date.now();
    let st: Stats;
    try {
      st = await fs.stat(absPath);
    } catch (err) {
      this.entries.delete(absPath);
      if (isMissingFile(err)) {
        return undefined;
      }
      throw err;
    }
    const stamp = fileStamp(st);
    const known = this.entries.get(absPath);
    if (known?.stamp === stamp) {
      return copyOf(known.value);
    }
    this.entries.delete(absPath);
    const raw = await readTextIfExists(absPath);
    if (raw === undefined) {
      return undefined;
    }
    const value = parse(raw);
    if (now - Math.max(st.mtimeMs, st.ctimeMs) >= SETTLE_MS) {
      this.entries.set(absPath, { stamp, value });
      return copyOf(value);
    }
    return value;
  }

  /** 只留这几份：删了、搬走的不再占着内存。每列完一遍调一次。 */
  keepOnly(absPaths: readonly string[]): void {
    const seen = new Set(absPaths);
    for (const key of this.entries.keys()) {
      if (!seen.has(key)) {
        this.entries.delete(key);
      }
    }
  }
}

/** 数组与普通对象逐层复制（字符串不可变，共用同一份），别的原样。 */
function copyOf<V>(value: V): V {
  if (Array.isArray(value)) {
    return value.map(copyOf) as V;
  }
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyOf(v)])) as V;
  }
  return value;
}
