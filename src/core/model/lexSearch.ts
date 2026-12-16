/**
 * 词法检索：BM25 打分 + 汉字二元切分。**纯函数、零 import、零 I/O**，浏览器里也能跑；索引只建在内存里、用完即弃，
 * 不写盘（第 7 条），不调模型（第 4 条）。同一份文档、同一个查询，结果一字不差（同分按文档顺序排）。
 *
 * 用在字面认不出、但跟本章细纲讲的是同一件事的地方（`brief` 写前简报的「相关设定」兜底与「更早·相关」的连续性事实）：
 * 字面认名字（`loreMentionsIn`、按人名筛事实）只认得写全了的名字，事实里写「他」、设定里换了说法就漏。
 *
 * ## 切分
 *
 * - 连续的汉字按相邻两字切成二元：「祠堂枯井」→ 祠堂 / 堂枯 / 枯井；只有一个字的汉字段整字算一个词。不用分词词典——
 *   网文里生造的人名、地名、功法名词典里没有，二元照样认得（inkos `retrieval/local-search.ts:226`、NstAgent
 *   `agent_core.py:975` 同一个思路）。
 * - 「的」与句末语气词（{@link SPLIT_CHARS}）当断开处：「林昭的令牌」切成 林昭 / 令牌，不出「昭的」「的令」这种跨词的二元。
 * - 最常见的虚词二元（{@link STOP_TERMS}）不进索引也不进查询：两段文字都有「没有」「知道」不说明讲的是一件事。
 * - 字母与数字按连续段算一个词（转小写，全角半角归一）。
 *
 * ## 打分
 *
 * 标准 BM25（k1 = 1.5、b = 0.75，idf 取 `ln(1 + (N − n + 0.5) / (n + 0.5))`，恒为正）；查询里的词去重后算，
 * 一个词在查询里出现几次不加权（细纲里人名反复出现，不该盖过别的词）。`minTerms` 要求文档至少命中几个不同的、有区分度的
 * 查询词（不超过一半文档都有的）：只撞上一个二元（「七年」）或只同提了主角多半是巧合。
 */

/** 二元切分时当断开处的字：结构助词「的」与句末语气词，几乎不出现在名字里。 */
const SPLIT_CHARS = new Set(['的', '吗', '呢', '吧', '啊', '呀']);

/** 不进索引的虚词二元（两段文字都有它，不说明讲的是同一件事）。 */
const STOP_TERMS = new Set(
  (
    '一个 一下 一样 一起 一直 不是 不会 不能 不要 什么 怎么 为什么 他们 她们 我们 你们 它们 自己 这个 那个 这些 那些 ' +
    '这样 那样 这里 那里 就是 还是 也是 都是 只是 可是 但是 因为 所以 如果 已经 没有 知道 时候 起来 出来 下来 上来 ' +
    '过来 回来 现在 然后 可以 只有 还有 一种 这种 那种 之后 之前 以后 以前'
  ).split(' ')
);

const RUN = /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu;
const HAN = /^\p{Script=Han}/u;

/** 一段文字切出的词，按出现顺序（含重复）。`at` 是词在归一后文字里的起点，拼「命中的说法」用。 */
interface Term {
  term: string;
  at: number;
}

function normalize(text: string): string {
  return (text ?? '').normalize('NFKC').toLocaleLowerCase('zh-Hans-CN');
}

function termsOf(text: string): Term[] {
  const out: Term[] = [];
  const s = normalize(text);
  for (const m of s.matchAll(RUN)) {
    const run = m[0];
    const start = m.index ?? 0;
    if (!HAN.test(run)) {
      out.push({ term: run, at: start });
      continue;
    }
    // 汉字段再按断开字切成几小段，每小段切二元。按码点切（扩展区汉字占两个 UTF-16 单元），位置记 UTF-16 下标。
    const chars: { ch: string; at: number }[] = [];
    let offset = start;
    for (const ch of run) {
      chars.push({ ch, at: offset });
      offset += ch.length;
    }
    let from = 0;
    for (let i = 0; i <= chars.length; i++) {
      if (i < chars.length && !SPLIT_CHARS.has(chars[i].ch)) {
        continue;
      }
      const piece = chars.slice(from, i);
      if (piece.length === 1) {
        out.push({ term: piece[0].ch, at: piece[0].at });
      }
      for (let k = 0; k + 1 < piece.length; k++) {
        const term = piece[k].ch + piece[k + 1].ch;
        if (!STOP_TERMS.has(term)) {
          out.push({ term, at: piece[k].at });
        }
      }
      from = i + 1;
    }
  }
  return out;
}

/** 一段文字切出的词（按出现顺序、含重复）。测试与调试用。 */
export function lexTerms(text: string): string[] {
  return termsOf(text).map((t) => t.term);
}

export interface LexDoc {
  id: string;
  text: string;
}

export interface LexHit {
  id: string;
  score: number;
  /** 命中的不同查询词，按查询里第一次出现的顺序。 */
  matched: string[];
  /** 查询里命中的说法（相邻的命中二元连成一段，「祠堂枯井」而不是三个二元），按查询里的顺序、去重，被更长一段包住的不列。 */
  phrases: string[];
}

export interface LexSearchOptions {
  /** 最多返回几条（缺省不限）。 */
  limit?: number;
  /**
   * 至少命中几个不同的**有区分度**的查询词（缺省 1）：超过一半文档都有的词（主角的名字）照样计分，但不算数——
   * 否则只要提到主角、再撞上一个二元就算相关。
   */
  minTerms?: number;
  /** 不参与排名的文档 id。 */
  exclude?: ReadonlySet<string>;
}

export interface LexIndex {
  readonly size: number;
  search(query: string, opts?: LexSearchOptions): LexHit[];
}

const K1 = 1.5;
const B = 0.75;

/** 在内存里给一组文档建 BM25 索引。文档 id 重复时各算各的（调用方保证唯一）。 */
export function createLexIndex(docs: readonly LexDoc[]): LexIndex {
  const tfs = docs.map((d) => {
    const tf = new Map<string, number>();
    for (const { term } of termsOf(d.text)) {
      tf.set(term, (tf.get(term) ?? 0) + 1);
    }
    return tf;
  });
  const lengths = tfs.map((tf) => [...tf.values()].reduce((s, n) => s + n, 0));
  const avg = lengths.length > 0 ? lengths.reduce((s, n) => s + n, 0) / lengths.length || 1 : 1;
  const df = new Map<string, number>();
  for (const tf of tfs) {
    for (const term of tf.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const n = docs.length;
  const idf = (term: string): number => {
    const k = df.get(term) ?? 0;
    return Math.log(1 + (n - k + 0.5) / (k + 0.5));
  };

  return {
    size: n,
    search(query, opts = {}) {
      const qTerms = termsOf(query);
      const unique = [...new Set(qTerms.map((t) => t.term))].filter((t) => df.has(t));
      const minTerms = Math.max(1, opts.minTerms ?? 1);
      const commonDf = Math.max(1, Math.floor(n / 2));
      const hits: (LexHit & { idx: number })[] = [];
      docs.forEach((doc, idx) => {
        if (opts.exclude?.has(doc.id)) {
          return;
        }
        const tf = tfs[idx];
        const norm = K1 * (1 - B + (B * lengths[idx]) / avg);
        let score = 0;
        let telling = 0;
        const matched: string[] = [];
        for (const term of unique) {
          const f = tf.get(term);
          if (!f) {
            continue;
          }
          matched.push(term);
          score += (idf(term) * f * (K1 + 1)) / (f + norm);
          if ((df.get(term) ?? 0) <= commonDf) {
            telling++;
          }
        }
        if (telling >= minTerms && score > 0) {
          hits.push({ id: doc.id, score, matched, phrases: phrasesOf(query, qTerms, new Set(matched)), idx });
        }
      });
      hits.sort((x, y) => y.score - x.score || x.idx - y.idx);
      const limit = opts.limit ?? hits.length;
      return hits.slice(0, Math.max(0, limit)).map(({ idx: _idx, ...hit }) => hit);
    },
  };
}

/**
 * 查询里命中的说法：命中的词按在查询里的位置连起来（二元起点相邻的并成一段），切回原文那一截。单字与字母数字词照原样。
 */
function phrasesOf(query: string, qTerms: readonly Term[], matched: ReadonlySet<string>): string[] {
  const s = normalize(query);
  const out: string[] = [];
  const push = (from: number, to: number): void => {
    const p = s.slice(from, to);
    if (p && !out.includes(p)) {
      out.push(p);
    }
  };
  let from = -1;
  let to = -1;
  for (const t of qTerms) {
    if (!matched.has(t.term)) {
      continue;
    }
    const end = t.at + t.term.length;
    if (from >= 0 && t.at <= to) {
      to = Math.max(to, end);
      continue;
    }
    if (from >= 0) {
      push(from, to);
    }
    from = t.at;
    to = end;
  }
  if (from >= 0) {
    push(from, to);
  }
  // 被更长的一段包住的不再单列（「七年前大火那夜」在了，「大火那夜」不重复）。
  return out.filter((p) => !out.some((q) => q !== p && q.includes(p)));
}
