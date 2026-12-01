/**
 * 两份文字之间改了哪几处（字级、按位置）：批注跟着正文挪用它（`annotation.ts` 的 {@link followTextChange}）。
 *
 * **纯函数，零 import**：前端也打包它，单测直接跑。
 *
 * ## 为什么先按行对齐、再在行里取公共前后缀
 *
 * 只取整份的公共前后缀，改了第 2 段和第 30 段就成了「第 2–30 段整个换掉」，中间每一条批注都会被认成「压在改动上」。
 * 先按行做 LCS（一行通常就是一段），没动的段原样对上，只有真改过的那几行算一处改动；一处改动里再去掉两头相同的字，
 * 得到的就是实际换掉的那几个字。整章重写也照样对得上没动的段。
 *
 * 行数乘积超过 {@link HUNK_MAX_CELLS} 不做 LCS，退回整份一处改动（防御，章节到不了这个数）。
 */

/** 一处改动：在旧文字的 `at` 处，把 `removed` 换成 `inserted`。 */
export interface TextChange {
  at: number;
  removed: string;
  inserted: string;
}

/** 行级 LCS 表的格子数上限。 */
export const HUNK_MAX_CELLS = 4_000_000;

/** 按行切，换行符留在行尾（拼回去一字不差）。 */
function splitLines(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  while (from < text.length) {
    const nl = text.indexOf('\n', from);
    const end = nl < 0 ? text.length : nl + 1;
    out.push(text.slice(from, end));
    from = end;
  }
  return out;
}

/** 一处改动去掉两头相同的字。一个字都没换（两边一样）时 undefined。 */
function refine(at: number, removed: string, inserted: string): TextChange | undefined {
  if (removed === inserted) {
    return undefined;
  }
  const max = Math.min(removed.length, inserted.length);
  let head = 0;
  while (head < max && removed.charCodeAt(head) === inserted.charCodeAt(head)) {
    head++;
  }
  let tail = 0;
  while (
    tail < max - head &&
    removed.charCodeAt(removed.length - 1 - tail) === inserted.charCodeAt(inserted.length - 1 - tail)
  ) {
    tail++;
  }
  return {
    at: at + head,
    removed: removed.slice(head, removed.length - tail),
    inserted: inserted.slice(head, inserted.length - tail),
  };
}

/**
 * `a` 改成 `b` 的几处改动，按 `at` 从前到后、互不重叠（坐标都是 `a` 里的）。两份一样是空数组。
 * 把它们**从后往前**依次应用到 `a` 上就得到 `b`。
 */
export function diffHunks(a: string, b: string): TextChange[] {
  if (a === b) {
    return [];
  }
  // 先去掉整份的公共前后缀：多数改动只有一处，到这里就完了。
  const whole = refine(0, a, b)!;
  const am = whole.removed;
  const bm = whole.inserted;
  if (!am || !bm || (!am.includes('\n') && !bm.includes('\n'))) {
    return [whole];
  }
  const al = splitLines(am);
  const bl = splitLines(bm);
  const n = al.length;
  const m = bl.length;
  if ((n + 1) * (m + 1) > HUNK_MAX_CELLS) {
    return [whole];
  }
  // lcs[i][j]：al[i..] 与 bl[j..] 的最长公共行数。
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = al[i] === bl[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out: TextChange[] = [];
  let i = 0;
  let j = 0;
  let pos = whole.at;
  let run: { at: number; removed: string; inserted: string } | undefined;
  const flush = () => {
    if (run) {
      const c = refine(run.at, run.removed, run.inserted);
      if (c) {
        out.push(c);
      }
      run = undefined;
    }
  };
  while (i < n || j < m) {
    if (i < n && j < m && al[i] === bl[j]) {
      flush();
      pos += al[i].length;
      i++;
      j++;
      continue;
    }
    run ??= { at: pos, removed: '', inserted: '' };
    if (j >= m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      run.removed += al[i];
      pos += al[i].length;
      i++;
    } else {
      run.inserted += bl[j];
      j++;
    }
  }
  flush();
  return out;
}

/** 把几处改动（{@link diffHunks} 的结果）应用到 `a` 上。单测与自检用。 */
export function applyHunks(a: string, hunks: readonly TextChange[]): string {
  let out = a;
  for (let k = hunks.length - 1; k >= 0; k--) {
    const h = hunks[k];
    out = out.slice(0, h.at) + h.inserted + out.slice(h.at + h.removed.length);
  }
  return out;
}
