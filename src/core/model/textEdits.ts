/**
 * 一批定点替换**同时**落在同一份原文上：每一项的 `old` 都在改之前的原文里定位，全对得上才一起换，一项不对整批不动。
 * MCP `edit` 的 `edits` 与章节候选稿的返修共用这一份。
 *
 * 与网关的 `applyTextEdits`（workspace/index.ts）**不是一回事**：那边逐条在上一条改完的新文本上找，后一项能接着前一项的新文字改，
 * 换一下顺序结果就可能不同。交稿的人手里只有一份原文，几处修改都是照着它写的，所以这里不认先后。
 *
 * 换行与 BOM 不在这里处理：`old` 按字面比，调用方先把两边归一成 LF，写回时再换回这份文件自己的（tools/novel/write.ts 的
 * `readDisk` / `restoreEol`）。
 *
 * 纯函数、零 import，绝不抛（第 1 条）。
 */

/**
 * 返回改好的全文；有一项不对就是 `{ error, index }`：`index` 从 0 起，`error` 里已经写明是第几项（从 1 数）、为什么，调用方不用再拼。
 *
 * - `old` 为空、找不到、不唯一都算不对。唯一按**起点**数：`哈哈` 在 `哈哈哈` 里有两个起点，改哪一个说不清，也拒。
 * - 两项的范围有一个字重合就算重叠；首尾相接不算。
 * - 几项都不对时报排在最前面的那一项。空数组原样返回，「至少给一项」由调用方说。
 */
export function applyEditsAtOnce(
  text: string,
  edits: readonly { old: string; new: string }[]
): { text: string } | { error: string; index: number } {
  const spans: { start: number; end: number; index: number }[] = [];
  for (let index = 0; index < edits.length; index++) {
    const { old } = edits[index];
    const fail = (why: string): { error: string; index: number } => ({ error: `第 ${index + 1} 项（共 ${edits.length} 项）${why}`, index });
    if (!old) {
      return fail('的 old 是空的：给一段现有的、逐字相同的文字。');
    }
    const start = text.indexOf(old);
    if (start < 0) {
      const from = edits.findIndex((e, i) => i !== index && e.new.includes(old));
      return fail(
        `找不到要替换的内容：「${clip(old)}」。` +
          (from >= 0 ? `它只在第 ${from + 1} 项的 new 里：每一项都在改之前的原文里找，不能接着别的项改完的字再改，把两项并成一项。` : '')
      );
    }
    const count = countStarts(text, old);
    if (count > 1) {
      return fail(`不唯一：「${clip(old)}」出现 ${count} 处，不猜改哪一处。把 old 写长一点，带上前后文。`);
    }
    const end = start + old.length;
    const hit = spans.find((s) => start < s.end && s.start < end);
    if (hit) {
      return fail(`与第 ${hit.index + 1} 项改到了同一段文字：「${clip(old)}」。把两项并成一项。`);
    }
    spans.push({ start, end, index });
  }

  spans.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const s of spans) {
    // 按字面拼接，不走 String.replace：`new` 里的 `$&`、`$1` 是作者的字。
    out += text.slice(at, s.start) + edits[s.index].new;
    at = s.end;
  }
  return { text: out + text.slice(at) };
}

/** 有几个起点（互相重叠的也各算一个）。 */
function countStarts(text: string, needle: string): number {
  let n = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    n++;
  }
  return n;
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 30 ? `${one.slice(0, 30)}…` : one;
}
