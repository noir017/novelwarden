/**
 * 引文归一与定位：批注、叙事线与时间线原文证据、编辑器跳转共用的纯文本匹配工具。
 * 零外部依赖，前后端均可直接打包。
 */

/** 一条引文归一后至少要有这么多字才算有效，太短的片段在整章里随处撞得到。 */
export const MIN_QUOTE_CHARS = 4;

/**
 * 一个字符的归一形：NFKC、小写、去掉空白与标点符号。**逐个码点做**——定位时要把归一形里的
 * 位置映射回原文，整串 NFKC 之后就对不回去了。中文不受影响（NFKC 对汉字是恒等的）。
 */
function normChar(ch: string): string {
  return ch.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

/** 一段文字的归一形（引文校验与定位共用这一个）。 */
export function normalizeQuote(text: string): string {
  let out = '';
  for (const ch of text ?? '') {
    out += normChar(ch);
  }
  return out;
}

/** 一份正文的归一形与「归一形第 k 个字在原文里从哪开始、到哪结束」。 */
export interface QuoteIndex {
  norm: string;
  starts: number[];
  ends: number[];
}

export function indexText(text: string): QuoteIndex {
  let norm = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of text ?? '') {
    const n = normChar(ch);
    for (let k = 0; k < n.length; k++) {
      starts.push(i);
      ends.push(i + ch.length);
    }
    norm += n;
    i += ch.length;
  }
  return { norm, starts, ends };
}

/** 引文在这份正文里找不找得到（归一之后，至少 {@link MIN_QUOTE_CHARS} 个字）。 */
export function quoteFound(index: QuoteIndex, quote: string): boolean {
  const q = normalizeQuote(quote);
  return q.length >= MIN_QUOTE_CHARS && index.norm.includes(q);
}

/**
 * 引文在原文里的位置 `{ start, end }`（UTF-16 下标，`end` 不含）。找不到是 undefined。
 */
export function locateQuote(text: string, quote: string): { start: number; end: number } | undefined {
  return locateAllQuotes(text, quote)[0];
}

/**
 * 引文在原文里的全部不重叠匹配位置 `{ start, end }`（UTF-16 下标，`end` 不含）。
 * 用于区分「唯一定位」与「重复引文无法唯一定位」；引文过短或找不到时返回空数组。
 */
export function locateAllQuotes(text: string, quote: string): { start: number; end: number }[] {
  const q = normalizeQuote(quote);
  if (q.length < MIN_QUOTE_CHARS) {
    return [];
  }
  const index = indexText(text);
  const out: { start: number; end: number }[] = [];
  for (let from = 0; ; ) {
    const at = index.norm.indexOf(q, from);
    if (at < 0) {
      break;
    }
    out.push({ start: index.starts[at], end: index.ends[at + q.length - 1] });
    from = at + q.length;
  }
  return out;
}
