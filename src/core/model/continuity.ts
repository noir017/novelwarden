/**
 * 定稿过的细纲里的「连续性事实」：后面各章必须保持一致的事实，每条挂一句正文里的证据原文（D18）。
 *
 * ```markdown
 * ## 连续性事实
 * - 林昭左臂被青鳞划伤，未愈 〔证据：「血顺着左臂往下淌，他把袖子扎紧了」〕
 * ```
 *
 * 两头都是**确定性**的，不调模型：
 *
 * - 定稿时（{@link attachEvidence}）：模型只给事实陈述，证据句用 bigram 在正文里找。
 *   移植自 AI-Novel-Writer（GPL-3.0，源自 AI_NovelGenerator）`finalize-chapter.command.ts`
 *   的 `textBigrams` / `evidenceExcerpt` / `buildFinalizedContinuityFacts`（FC:161-230）。
 * - 外部 agent 不用内置模型同步时（{@link verifyFacts}）：事实由 agent 交，每条自带正文原句，程序回正文核对，对不上整批不收。
 * - 写正文时（{@link locateEvidence}）：拿证据原句回到那一章的正文里逐字定位，取所在段落
 *   与前后各一段。移植自 `chapter-materials.ts` 的 `adjacentEvidencePassages`（CM:47-86）。
 *
 * 为什么绕这一圈而不是直接把事实塞给模型：事实是模型对正文的**转述**，转述会走样；
 * 原文段落才是作者认可过的那一版（上游 CM:225：「索引、摘要和 currentState 都不是作者事实」）。
 */

import { indexText, locateAllQuotes, locateQuote, normalizeQuote, quoteFound, MIN_QUOTE_CHARS } from './quote';
import { StateClause, StateSource, parseStateLines, stateLineIsFor } from './castState';
import { createLexIndex } from './lexSearch';
import { measureEdit } from './syncFresh';
import { applyHunks, TextChange } from './textHunks';

/** 一条连续性事实。`evidence` 是正文里的一句原文；手改的细纲里可能没有。 */
export interface ContinuityFact {
  statement: string;
  evidence?: string;
}

/** 定稿过的一章留下的连续性事实（`NovelProject.finalizedFacts`）。 */
export interface FinalizedFacts {
  no: number;
  title: string;
  /** 细纲文件的相对路径。 */
  relPath: string;
  facts: ContinuityFact[];
}

/** 一章最多留几条（上游 `CONTINUITY_FACT_LIMIT`）。 */
export const CONTINUITY_FACT_LIMIT = 12;
/** 一条事实最长多少字（上游 `CONTINUITY_STATEMENT_LIMIT`）。 */
const STATEMENT_LIMIT = 280;
/** 证据句最长多少字（上游 `CONTINUITY_EVIDENCE_LIMIT`）。 */
const EVIDENCE_LIMIT = 240;

// ---------------------------------------------------------------- 渲染与解析

/** `- 陈述 〔证据：「原文」〕`，没有证据就只有陈述。 */
export function renderContinuityFacts(facts: readonly ContinuityFact[]): string {
  return facts
    .map((f) => `- ${f.statement.trim()}${f.evidence?.trim() ? ` 〔证据：「${f.evidence.trim()}」〕` : ''}`)
    .join('\n');
}

const EVIDENCE_TAIL = /\s*[〔\[【(（]\s*证据\s*[:：]\s*(.*?)\s*[〕\]】)）]\s*$/u;
const BULLET = /^\s*(?:[-*•·]|\d+[.)、])\s*/u;

/**
 * 读回「连续性事实」这一节。作者会手改（第 1 条），这几种写法都认：`〔证据：…〕` 用了半角或
 * 别的括号、证据没带引号、整行没写 `- `。认不出证据的行照样是一条事实，只是没有证据——
 * 写正文时降级成事实原句。空行与占位文字（`（待补充）`）跳过。
 */
export function parseContinuityFacts(text: string): ContinuityFact[] {
  const out: ContinuityFact[] = [];
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(BULLET, '').trim();
    if (!line || /^[（(]待补充[）)]$/.test(line)) {
      continue;
    }
    const m = EVIDENCE_TAIL.exec(line);
    const statement = (m ? line.slice(0, m.index) : line).trim();
    const evidence = m ? unquote(m[1]) : '';
    if (!statement) {
      continue;
    }
    out.push(evidence ? { statement, evidence } : { statement });
  }
  return out;
}

function unquote(s: string): string {
  const t = s.trim();
  const pairs: [string, string][] = [['「', '」'], ['“', '”'], ['"', '"'], ["'", "'"], ['『', '』']];
  for (const [a, b] of pairs) {
    if (t.length >= 2 && t.startsWith(a) && t.endsWith(b)) {
      return t.slice(a.length, -b.length).trim();
    }
  }
  return t;
}

// ---------------------------------------------------------------- 定稿：挂证据

/** 一段文字的 bigram 集合（只看字母与数字，标点与空白切开）。model/manuscriptCheck.ts 找钩子落在哪一段也用它。 */
export function textBigrams(value: string): Set<string> {
  const groups = value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    groups.flatMap((group) => {
      const chars = [...group];
      return chars.length < 2 ? chars : chars.slice(0, -1).map((c, i) => c + chars[i + 1]);
    })
  );
}

function sentencesOf(content: string): string[] {
  return content
    .split(/(?<=[。！？.!?])|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 给一条事实在正文里找一句证据。找不到返回空串。
 *
 * 事实里提到了出场人物时先只在含那个人名的句子里找，而且算 bigram 之前先把人名去掉——
 * 不然「林昭」两个字就能让任何一句提到林昭的话「命中」。命中还要**有独立支撑**：要么
 * 事实的 bigram 全中，要么命中的 bigram 在事实里不是挨着的（挨着的只是同一个词）。
 *
 * **比上游多一步**：含人名的句子里找不到时，再在全部句子里按「没有人名」的门槛（至少两处
 * 命中）找一遍。中文正文里人名出现一次之后多半就换成「他」「她」了——上游只在含人名的句子
 * 里找，「血顺着左臂往下淌」这种最该当证据的句子反而永远找不到。
 */
function evidenceExcerpt(content: string, statement: string, entities: readonly string[]): string {
  const sentences = sentencesOf(content);
  const factEntities = entities.filter((e) => statement.includes(e));
  const withoutEntities = [...factEntities]
    .sort((a, b) => b.length - a.length)
    .reduce((text, e) => text.split(e).join(' '), statement);
  const signalList = [...textBigrams(withoutEntities)];
  const best = (candidates: string[], minimum: number): string | undefined =>
    candidates
      .map((sentence) => {
        const own = textBigrams(sentence);
        const matched = signalList.map((sig, i) => (own.has(sig) ? i : -1)).filter((i) => i >= 0);
        const independent = matched.some((index, k) => k > 0 && index - matched[k - 1] > 1);
        return {
          sentence,
          score: matched.length,
          supported: signalList.length > 0 && (matched.length === signalList.length || independent),
        };
      })
      .sort((a, b) => b.score - a.score)
      .find((c) => c.score >= minimum && c.supported)?.sentence;
  const hit =
    factEntities.length > 0
      ? (best(sentences.filter((s) => factEntities.some((e) => s.includes(e))), 1) ?? best(sentences, 2))
      : best(sentences, 2);
  return (hit ?? '').slice(0, EVIDENCE_LIMIT).trim();
}

/**
 * 定稿时给每条事实挂证据。**找不到证据的事实丢掉**（与上游同）：没有原文撑着的「事实」
 * 多半是模型编的，留在细纲里会被后面几章当真。丢了哪几条交给调用方写进日志（第 2 条）。
 *
 * `entities` 是本章出场人物的名字与别名（定稿时模型给的「出场人物」）。
 */
export function attachEvidence(
  statements: readonly string[],
  content: string,
  entities: readonly string[] = []
): { facts: ContinuityFact[]; dropped: string[] } {
  const names = [...new Set(entities.map((e) => e.trim()).filter((e) => e.length >= 2))].slice(0, 8);
  const facts: ContinuityFact[] = [];
  const dropped: string[] = [];
  for (const raw of statements) {
    const statement = raw.replace(BULLET, '').trim().slice(0, STATEMENT_LIMIT);
    if (!statement) {
      continue;
    }
    const evidence = evidenceExcerpt(content, statement, names);
    if (!evidence) {
      dropped.push(statement);
      continue;
    }
    if (facts.length < CONTINUITY_FACT_LIMIT) {
      facts.push({ statement, evidence });
    } else {
      dropped.push(statement);
    }
  }
  return { facts, dropped };
}

// ---------------------------------------------------------------- 引文逐字找不到时：找最接近的原句

/**
 * 最接近的原句要多像才收（⚑ 复跑之后，叙事线定稿 a 的证据）：引文与那一句（或连着的两句）的两字词按 Dice 系数算，
 * `2 × 共有 ÷ (两边之和)`。复跑里逐字找不到的 7 条：代词换人名、删了几个字、两句拼成一句的在 0.71–0.94，意译、编的在 0.4
 * 以下，取 0.6。
 */
export const NEAR_QUOTE_MIN = 0.6;
/** 太短的引文不找近似的（归一之后不到这么多字）：几个字的近似句到处都有。 */
export const NEAR_QUOTE_MIN_CHARS = 10;

/** 两字词，按出现次数（同 {@link textBigrams} 的切法，但不去重：Dice 要数次数）。 */
function bigramCounts(value: string): { counts: Map<string, number>; total: number } {
  const counts = new Map<string, number>();
  let total = 0;
  for (const group of value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = [...group];
    const grams = chars.length < 2 ? chars : chars.slice(0, -1).map((c, i) => c + chars[i + 1]);
    for (const g of grams) {
      counts.set(g, (counts.get(g) ?? 0) + 1);
      total++;
    }
  }
  return { counts, total };
}

/** 句子：句末标点（连同紧跟着的右引号）与换行处切开。比 {@link sentencesOf} 多认一层引号：「“你怕火。”沈默说」切在引号后面。 */
function quoteSentences(content: string): string[] {
  return content
    .split(/(?<=[。！？!?])(?![”」』"'’])|(?<=[。！？!?][”」』"'’])|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 引文逐字找不到时，正文里最接近的一句（或连着的两句，模型常把两句拼成一句）：两字词的 Dice 系数最高、而且到了
 * {@link NEAR_QUOTE_MIN} 的那一段原文；引文太短（{@link NEAR_QUOTE_MIN_CHARS}）、或者都不够像时 undefined。超过 `maxChars`
 * 的那一段不要（证据有长度上限，截了就不是一句完整的话）。
 *
 * 照定稿挂连续性事实证据那一套（{@link attachEvidence}：模型的话 → 用 bigram 在正文里找原句）。叙事线定稿 a 的证据是模型
 * 「照抄」的原文，复跑里逐字找不到的 7 条多半只是把「他」换成了人名、删了几个字、两句拼成一句（model/threadFile.ts 的
 * `verifyFinds`）：找得到够像的原句就换成原句收下，不够像照旧丢。
 */
export function nearestSentence(content: string, quote: string, maxChars = EVIDENCE_LIMIT): { sentence: string; score: number } | undefined {
  const q = bigramCounts(quote);
  const plain = (quote.match(/[\p{L}\p{N}]/gu) ?? []).length;
  if (plain < NEAR_QUOTE_MIN_CHARS || q.total === 0) {
    return undefined;
  }
  const sentences = quoteSentences(content);
  let best: { sentence: string; score: number } | undefined;
  for (let i = 0; i < sentences.length; i++) {
    for (const span of [1, 2]) {
      if (i + span > sentences.length) {
        continue;
      }
      const sentence = sentences.slice(i, i + span).join('');
      if ([...sentence].length > maxChars) {
        continue;
      }
      const s = bigramCounts(sentence);
      let shared = 0;
      for (const [g, n] of q.counts) {
        shared += Math.min(n, s.counts.get(g) ?? 0);
      }
      const score = (2 * shared) / (q.total + s.total);
      if (!best || score > best.score) {
        best = { sentence, score };
      }
    }
  }
  return best && best.score >= NEAR_QUOTE_MIN ? best : undefined;
}

// ---------------------------------------------------------------- 写正文：定位原文

function paragraphsOf(content: string): string[] {
  return content
    .split(/\r?\n\s*\r?\n/u)
    .map((p) => p.trim())
    .filter(Boolean);
}

const squash = (s: string): string => s.replace(/\s+/g, '');

// ---------------------------------------------------------------- agent 交来的事实：核对原句

/** 单条事实增量操作：新增、替换或撤回。 */
export type FactEdit =
  | { op: 'add'; statement: string; evidence: string }
  | { op: 'replace'; match: string; statement: string; evidence: string }
  | { op: 'remove'; match: string };

/** {@link applyFactEdits} 的结果：整批先校验再改，`problems` 非空时不写入。 */
export interface FactEditResult {
  /** 变更后的「连续性事实」整节文本（空串表示清空，由调用方写占位）；未动过的原行逐字保留。 */
  section: string;
  beforeCount: number;
  afterCount: number;
  added: number;
  replaced: number;
  removed: number;
  skippedDuplicates: number;
  /** 是否有实际变更（全部为重复新增跳过或替换成相同内容时为 false）。 */
  changed: boolean;
  problems: string[];
}

const PLACEHOLDER_RE = /^[（(]待补充[）)]$/;

function parseFactLine(raw: string): ContinuityFact | undefined {
  const line = raw.replace(BULLET, '').trim();
  if (!line || PLACEHOLDER_RE.test(line)) {
    return undefined;
  }
  const m = EVIDENCE_TAIL.exec(line);
  const statement = (m ? line.slice(0, m.index) : line).trim();
  const evidence = m ? unquote(m[1]) : '';
  if (!statement) {
    return undefined;
  }
  return evidence ? { statement, evidence } : { statement };
}

function verifyOneFact(rawStatement: string, rawEvidence: string, content: string): { fact: ContinuityFact } | { problem: string } {
  const statement = oneLine(rawStatement).replace(BULLET, '').trim();
  const evidence = oneLine(rawEvidence);
  const found = factProblem(statement, evidence) ?? settleEvidence(content, evidence);
  if (typeof found === 'string') {
    return { problem: found };
  }
  const fact = { statement, evidence: found.evidence };
  // 写下去再读回来必须还是这一条：陈述里自带「〔证据：…」之类的写法会把一条切坏。
  const [back, ...more] = parseContinuityFacts(renderContinuityFacts([fact]));
  if (more.length > 0 || back?.statement !== fact.statement || back.evidence !== fact.evidence) {
    return { problem: '陈述里别写「证据：」这类记号，原句只放进 evidence' };
  }
  return { fact };
}

/**
 * 外部 agent 交来的事实（MCP `sync` 的 `markSynced` + `facts`）→ 可以落盘的事实，或者一条一条说哪里不对。
 * **全收或全不收**：`problems` 不空时调用方什么都不写——只收一半，agent 会以为整批都记下了。
 *
 * 程序只核对得了「这句原文在不在」，核对不了「陈述是不是这句的意思」，那一半靠审核。原句的标点与空白不计；
 * 落盘的一律是正文里的写法，而且落在同一段里——写正文与简报回原文定位都按段找（{@link locateEvidence}），跨段的存下来就再也找不到。
 */
export function verifyFacts(raw: readonly ContinuityFact[], content: string): { facts: ContinuityFact[]; problems: string[] } {
  if (raw.length > CONTINUITY_FACT_LIMIT) {
    return { facts: [], problems: [`一章最多 ${CONTINUITY_FACT_LIMIT} 条，这次交了 ${raw.length} 条：只留后面各章必须保持一致的`] };
  }
  const facts: ContinuityFact[] = [];
  const problems: string[] = [];
  raw.forEach((item, i) => {
    const statement = oneLine(item.statement).replace(BULLET, '').trim();
    const checked = verifyOneFact(item.statement, item.evidence ?? '', content);
    if ('problem' in checked) {
      problems.push(`第 ${i + 1} 条${statement ? `「${clip(statement)}」` : ''}：${checked.problem}`);
      return;
    }
    facts.push(checked.fact);
  });
  return problems.length > 0 ? { facts: [], problems } : { facts, problems };
}

/**
 * 对细纲「连续性事实」一节做增量维护（新增、替换、撤回）：
 * - 所有 `replace` / `remove` 都在改之前的同一份原记录里唯一定位（先精确、再子串），0 命中、多命中或同批撞同一条均整批拒绝；
 * - 所有 `add` / `replace` 按 {@link verifyFacts} 同一口径核对陈述与正文原句；
 * - 重复请求（陈述与证据均已存在）幂等跳过、不追加两遍；同陈述不同证据提示改用 `replace`；
 * - 未动过的原行（含作者手写格式）逐字保留，整批全部校验通过且不超 {@link CONTINUITY_FACT_LIMIT} 才产出新节文本。
 */
export function applyFactEdits(
  existingSection: string,
  edits: readonly FactEdit[],
  content: string,
  opts: { chapterNo?: number } = {}
): FactEditResult {
  const rawLines = existingSection ? existingSection.split(/\r?\n/) : [];
  interface FactLine {
    raw: string;
    fact?: ContinuityFact;
    placeholder?: boolean;
    removed?: boolean;
  }
  const lines: FactLine[] = rawLines.map((raw) => {
    const stripped = raw.replace(BULLET, '').trim();
    if (!stripped) {
      return { raw };
    }
    if (PLACEHOLDER_RE.test(stripped)) {
      return { raw, placeholder: true };
    }
    return { raw, fact: parseFactLine(raw) };
  });
  const beforeCount = lines.filter((l) => l.fact !== undefined).length;
  const fail = (problems: string[]): FactEditResult => ({
    section: existingSection,
    beforeCount,
    afterCount: beforeCount,
    added: 0,
    replaced: 0,
    removed: 0,
    skippedDuplicates: 0,
    changed: false,
    problems,
  });

  const plotHint = opts.chapterNo !== undefined ? `，先 read plot:${opts.chapterNo}#连续性事实 核对现有条目` : '';
  const chapterHint = opts.chapterNo !== undefined ? `（先 read chapter:${opts.chapterNo} 核对正文原句）` : '';

  const problems: string[] = [];
  const targeted = new Map<number, number>();
  const resolved: { edit: FactEdit; targetIndex?: number; nextFact?: ContinuityFact; itemIndex: number }[] = [];

  const locateFactLine = (matchRaw: string): { index: number } | { kind: 'missing' } | { kind: 'ambiguous'; hits: ContinuityFact[] } => {
    const needle = oneLine(matchRaw);
    const factIndices: number[] = [];
    for (let idx = 0; idx < lines.length; idx++) {
      if (lines[idx].fact) {
        factIndices.push(idx);
      }
    }
    const exact = factIndices.filter((idx) => {
      const l = lines[idx];
      return (
        oneLine(l.fact!.statement) === needle ||
        oneLine(l.raw) === needle ||
        oneLine(l.raw.replace(BULLET, '')) === needle
      );
    });
    if (exact.length === 1) {
      return { index: exact[0] };
    }
    if (exact.length > 1) {
      return { kind: 'ambiguous', hits: exact.map((idx) => lines[idx].fact!) };
    }
    const sub = factIndices.filter((idx) => {
      const l = lines[idx];
      return oneLine(l.fact!.statement).includes(needle) || oneLine(l.raw).includes(needle);
    });
    if (sub.length === 1) {
      return { index: sub[0] };
    }
    if (sub.length > 1) {
      return { kind: 'ambiguous', hits: sub.map((idx) => lines[idx].fact!) };
    }
    return { kind: 'missing' };
  };

  // 第一阶段：逐项校验定位与证据，整批汇总问题，不修改 lines。
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    let targetIndex: number | undefined;
    if (edit.op === 'replace' || edit.op === 'remove') {
      const label = edit.op === 'replace' ? '替换' : '撤回';
      const needle = oneLine(edit.match);
      if (!needle) {
        problems.push(`第 ${i + 1} 项（${label}）：match 不能为空${plotHint}`);
      } else {
        const found = locateFactLine(needle);
        if ('kind' in found) {
          if (found.kind === 'missing') {
            problems.push(`第 ${i + 1} 项（${label}「${clip(needle)}」）：在现有连续性事实里找不到匹配的记录${plotHint}`);
          } else {
            const preview = found.hits.slice(0, 3).map((h) => `「${clip(h.statement)}」`).join('、');
            problems.push(
              `第 ${i + 1} 项（${label}「${clip(needle)}」）：命中了 ${found.hits.length} 条记录（${preview}），请改用能唯一定位的文字${plotHint}`
            );
          }
        } else {
          const prev = targeted.get(found.index);
          if (prev !== undefined) {
            problems.push(
              `第 ${i + 1} 项与第 ${prev + 1} 项命中了同一条原记录「${clip(lines[found.index].fact!.statement)}」，请合并为一次操作${plotHint}`
            );
          } else {
            targeted.set(found.index, i);
            targetIndex = found.index;
          }
        }
      }
    }
    let nextFact: ContinuityFact | undefined;
    if (edit.op === 'add' || edit.op === 'replace') {
      const stmt = oneLine(edit.statement).replace(BULLET, '').trim();
      const checked = verifyOneFact(edit.statement, edit.evidence, content);
      if ('problem' in checked) {
        problems.push(`第 ${i + 1} 项${stmt ? `「${clip(stmt)}」` : ''}：${checked.problem}${chapterHint}`);
      } else {
        nextFact = checked.fact;
      }
    }
    resolved.push({ edit, targetIndex, nextFact, itemIndex: i });
  }
  if (problems.length > 0) {
    return fail(problems);
  }

  // 第二阶段：应用到工作副本，检查重复与条数上限。
  const sameFact = (a: ContinuityFact, b: ContinuityFact): boolean =>
    oneLine(a.statement) === oneLine(b.statement) && normalizeQuote(a.evidence ?? '') === normalizeQuote(b.evidence ?? '');
  const sameStatement = (a: ContinuityFact, b: ContinuityFact): boolean => oneLine(a.statement) === oneLine(b.statement);

  let added = 0;
  let replaced = 0;
  let removed = 0;
  let skippedDuplicates = 0;

  // 先执行撤回与替换，这样同批「先撤回旧条再新增同陈述」或「12 条里撤 1 增 1」都能一次通过。
  for (const r of resolved) {
    if (r.edit.op === 'remove' && r.targetIndex !== undefined) {
      lines[r.targetIndex].removed = true;
      removed++;
    }
  }
  for (const r of resolved) {
    if (r.edit.op === 'replace' && r.targetIndex !== undefined && r.nextFact) {
      const cur = lines[r.targetIndex].fact!;
      if (sameFact(cur, r.nextFact)) {
        skippedDuplicates++;
        continue;
      }
      const dup = lines.some((l, idx) => idx !== r.targetIndex && !l.removed && l.fact && sameStatement(l.fact, r.nextFact!));
      if (dup) {
        problems.push(`第 ${r.itemIndex + 1} 项「${clip(r.nextFact.statement)}」：替换后的陈述与另一条现有记录重复${plotHint}`);
        continue;
      }
      lines[r.targetIndex] = { raw: renderContinuityFacts([r.nextFact]), fact: r.nextFact };
      replaced++;
    }
  }
  for (const r of resolved) {
    if (r.edit.op === 'add' && r.nextFact) {
      const active = lines.filter((l) => !l.removed && l.fact);
      if (active.some((l) => sameFact(l.fact!, r.nextFact!))) {
        skippedDuplicates++;
        continue;
      }
      if (active.some((l) => sameStatement(l.fact!, r.nextFact!))) {
        problems.push(
          `第 ${r.itemIndex + 1} 项「${clip(r.nextFact.statement)}」：已有相同陈述但证据不同的记录，要替换请改用 op="replace"${plotHint}`
        );
        continue;
      }
      lines.push({ raw: renderContinuityFacts([r.nextFact]), fact: r.nextFact });
      added++;
    }
  }
  if (problems.length > 0) {
    return fail(problems);
  }

  const afterCount = lines.filter((l) => !l.removed && l.fact).length;
  if (afterCount > CONTINUITY_FACT_LIMIT) {
    return fail([
      `变更后共 ${afterCount} 条，超过每章最多 ${CONTINUITY_FACT_LIMIT} 条的上限（原有 ${beforeCount} 条）${plotHint}，请先撤回或合并多余条目`,
    ]);
  }

  const kept = lines.filter((l) => !l.removed && !(afterCount > 0 && l.placeholder));
  // 去掉首尾空行；全部清空时返回空串，由 replaceSectionText 写回占位文字。
  while (kept.length > 0 && !kept[0].raw.trim()) {
    kept.shift();
  }
  while (kept.length > 0 && !kept[kept.length - 1].raw.trim()) {
    kept.pop();
  }
  const section = afterCount === 0 && kept.every((l) => !l.fact) ? '' : kept.map((l) => l.raw).join('\n');
  const changed = added > 0 || replaced > 0 || removed > 0;
  return { section, beforeCount, afterCount, added, replaced, removed, skippedDuplicates, changed, problems: [] };
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const clip = (s: string): string => ([...s].length > 20 ? `${[...s].slice(0, 20).join('')}…` : s);

function factProblem(statement: string, evidence: string): string | undefined {
  if (!statement) {
    return '没写陈述（statement）';
  }
  if (statement.length > STATEMENT_LIMIT) {
    return `陈述 ${statement.length} 字，最多 ${STATEMENT_LIMIT} 字`;
  }
  if (normalizeQuote(evidence).length < MIN_QUOTE_CHARS) {
    return `原句（evidence）太短，至少 ${MIN_QUOTE_CHARS} 个字，照正文抄一句`;
  }
  return evidence.length > EVIDENCE_LIMIT ? `原句 ${evidence.length} 字，最多 ${EVIDENCE_LIMIT} 字，挑最要紧的一句` : undefined;
}

/** 原句按段逐字找得到就照收；只差标点、空白的换成正文里的写法；都不是就说原因，附上正文里最接近的一句。 */
function settleEvidence(content: string, evidence: string): { evidence: string } | string {
  const inParagraph = (quote: string): boolean => locateEvidence(content, [quote]).hits[0];
  if (inParagraph(evidence)) {
    return { evidence };
  }
  const at = locateQuote(content, evidence);
  if (at) {
    const own = oneLine(content.slice(at.start, at.end));
    return inParagraph(own) ? { evidence: own } : '原句跨了段，只抄同一段里的';
  }
  const near = nearestSentence(content, evidence);
  return `原句在正文里找不到${near ? `，最接近的是「${near.sentence}」` : ''}`;
}

/**
 * 拿证据原句回到正文里逐字定位（空白不计），取命中那一段与前后各一段，相邻的窗口合并。
 *
 * `hits[i]` 说第 i 句找没找到——找不到多半是作者改过正文，调用方把那一条降级成事实原句
 * 并写进明细（D18、第 2 条）。
 */
export function locateEvidence(
  content: string,
  quotes: readonly string[]
): { passages: string[]; hits: boolean[] } {
  const paragraphs = paragraphsOf(content);
  const squashed = paragraphs.map(squash);
  const windows: [number, number][] = [];
  const hits = quotes.map((quote) => {
    const q = squash(quote);
    if (!q) {
      return false;
    }
    const index = squashed.findIndex((p) => p.includes(q));
    if (index < 0) {
      return false;
    }
    windows.push([Math.max(0, index - 1), Math.min(paragraphs.length - 1, index + 1)]);
    return true;
  });
  const merged: [number, number][] = [];
  for (const w of windows.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (!last || w[0] > last[1] + 1) {
      merged.push([w[0], w[1]]);
    } else {
      last[1] = Math.max(last[1], w[1]);
    }
  }
  return { passages: merged.map(([a, b]) => paragraphs.slice(a, b + 1).join('\n\n')), hits };
}

/** 证据原句还在不在这份正文里：逐字找不到时标点、空白不计再找一遍——润色只动了标点，不算原句没了。 */
export function evidenceStands(content: string, quote: string): boolean {
  return locateEvidence(content, [quote]).hits[0] || quoteFound(indexText(content), quote);
}

// ---------------------------------------------------------------- 微改后的原文对照（A4）

/** 单条原句在微改章节里的基线对照结果状态。 */
export type MinorEditEvidenceStatus =
  | 'changed'
  | 'unchanged'
  | 'missingBaseline'
  | 'ambiguousQuote'
  | 'quoteMissingInBase';

/** 原句附近的一处文本增删片段。 */
export interface MinorEditTextChange {
  removed: string;
  inserted: string;
}

/** 微改章节里单条带原句事实的原文对照结论（只读、零模型调用）。 */
export interface MinorEditEvidenceCheck {
  /** 原句是否仍在当前正文里（与 {@link evidenceStands} 同口径）。 */
  evidenceStands: boolean;
  /** 基线对照结论：原句附近有改 / 仅远处微调 / 基线缺失 / 重复引文无法唯一定位 / 基线缺原句。 */
  status: MinorEditEvidenceStatus;
  /** 修改前的同步基线句段（`status === 'changed'` 时提供）。 */
  before?: string;
  /** 修改后的当前正文句段（`status === 'changed'` 时提供）。 */
  after?: string;
  /** 原句附近的具体增删片段（`status === 'changed'` 时提供）。 */
  changes?: MinorEditTextChange[];
  /** 重复引文时的出现次数（`status === 'ambiguousQuote'` 时提供）。 */
  matchCount?: number;
  /** 基线缺失或无法唯一定位时的说明。 */
  unverifiedReason?: string;
}

const EXCERPT_MAX_CHARS = 360;

function clipExcerpt(text: string): string {
  const chars = [...text];
  if (chars.length <= EXCERPT_MAX_CHARS) {
    return text;
  }
  return `${chars.slice(0, EXCERPT_MAX_CHARS).join('')}…`;
}

function paragraphBounds(text: string, start: number, end: number): { paraStart: number; paraEnd: number; nextParaStart: number } {
  const prevNl = text.lastIndexOf('\n', Math.max(0, start - 1));
  const paraStart = prevNl < 0 ? 0 : prevNl + 1;
  const nextNl = text.indexOf('\n', end);
  const paraEnd = nextNl < 0 ? text.length : nextNl;
  let nextParaStart = paraEnd;
  while (nextParaStart < text.length && /\s/.test(text[nextParaStart])) {
    nextParaStart += 1;
  }
  return { paraStart, paraEnd, nextParaStart };
}

/**
 * 核对微改章节（`freshness === 'minor'`）里某条证据原句的改动情况：
 * - 复用 `evidenceStands` 判断原句是否仍在；
 * - 复用 `locateAllQuotes` 核对原句能否在同步基线与当前正文中唯一定位（重复引文或基线缺失均明确标为无法核实）；
 * - 复用 `measureEdit`（底层 `diffHunks` + 逐行细化）判断原句所在段（含紧接段尾/新起段追加）是否有改动，
 *   远处无关段落的标点或措辞微调不判为本条原句附近改动或证据失效。
 */
export function inspectMinorEditEvidence(
  base: string | undefined,
  current: string,
  quote: string,
  precomputedHunks?: readonly TextChange[]
): MinorEditEvidenceCheck {
  const stands = evidenceStands(current, quote);
  if (base === undefined) {
    return {
      evidenceStands: stands,
      status: 'missingBaseline',
      unverifiedReason: '同步基线缺失，无法核实原句附近改动，请打开正文对照原文。',
    };
  }

  const baseHits = locateAllQuotes(base, quote);
  if (baseHits.length === 0) {
    return {
      evidenceStands: stands,
      status: 'quoteMissingInBase',
      unverifiedReason: '同步基线中找不到该原句，无法核实原句附近改动，请打开正文对照原文。',
    };
  }
  if (baseHits.length > 1) {
    return {
      evidenceStands: stands,
      status: 'ambiguousQuote',
      matchCount: baseHits.length,
      unverifiedReason: `原句在同步基线中出现 ${baseHits.length} 次，无法唯一定位，请打开正文核实。`,
    };
  }

  const currentHits = locateAllQuotes(current, quote);
  if (currentHits.length > 1) {
    return {
      evidenceStands: stands,
      status: 'ambiguousQuote',
      matchCount: currentHits.length,
      unverifiedReason: `原句在当前正文中出现 ${currentHits.length} 次，无法唯一定位，请打开正文核实。`,
    };
  }

  const hit = baseHits[0];
  const { paraStart, paraEnd, nextParaStart } = paragraphBounds(base, hit.start, hit.end);
  const hunks = precomputedHunks ?? measureEdit(base, current, []).hunks;
  const nearby = hunks.filter((h) => {
    if (h.removed.length > 0) {
      return h.at < paraEnd && h.at + h.removed.length > paraStart;
    }
    if (h.at >= paraStart && h.at <= paraEnd) {
      return true;
    }
    return h.at > paraEnd && h.at <= nextParaStart && h.inserted.includes('\n');
  });

  if (nearby.length === 0) {
    return { evidenceStands: stands, status: 'unchanged' };
  }

  const spanStart = Math.min(paraStart, ...nearby.map((h) => h.at));
  const spanEnd = Math.max(paraEnd, ...nearby.map((h) => h.at + h.removed.length));
  const rawBefore = base.slice(spanStart, spanEnd);
  const localHunks = nearby.map((h) => ({
    at: h.at - spanStart,
    removed: h.removed,
    inserted: h.inserted,
  }));
  const rawAfter = applyHunks(rawBefore, localHunks);
  const changes: MinorEditTextChange[] = nearby.map((h) => {
    const removed = h.removed.trim();
    const inserted = h.inserted.trim();
    return removed || inserted ? { removed, inserted } : { removed: h.removed, inserted: h.inserted };
  });

  return {
    evidenceStands: stands,
    status: 'changed',
    before: clipExcerpt(rawBefore.trim()),
    after: clipExcerpt(rawAfter.trim()),
    changes,
  };
}

// ---------------------------------------------------------------- 后文变化：状态变更检索

/** 一条旧事实后面最多接几句后来的变化（简报与全书核对共用同一上限）。 */
export const FACT_FOLLOW_UP_MAX = 2;
/** 后文状态变更词法检索至少命中几个有区分度的二元（与 `select.ts` 的 `LEX_MIN_TERMS` 保持同口径）。 */
export const FACT_FOLLOW_UP_MIN_TERMS = 2;

/** 一条命中的后文状态变更子句，连同它来自哪一份细纲源。 */
export interface FactFollowUpHit<S extends StateSource = StateSource> extends StateClause {
  source: S;
}

/** 后文状态变更检索结果：命中项按章序排列，附已匹配总条数与省略条数（第 2 条）。 */
export interface FactFollowUpResult<S extends StateSource = StateSource> {
  checked: boolean;
  hits: FactFollowUpHit<S>[];
  total: number;
  omitted: number;
}

/**
 * 一条旧事实（第 `since` 章）之后、第 `before` 章之前，同步细纲「状态变更」里讲同一件事的那几句。
 *
 * 写前简报（`context/layers/brief.ts`）与全书连续性事实核对（`views/continuityReview.ts`）共用这一份纯函数，
 * 保证两处判定一致：
 * - 事实提到已知角色时只看写他们的行，没提到人（地点、物件）全看、门槛高一档；
 * - 去掉人名再做二元 BM25 检索；在已匹配候选中优先保留相关度最高与章序最近的各一句
 *   （同分按章号及出现顺序从近到远；同章多句时最近一句取靠后那一句），若同一句同时满足两项，
 *   去重后按相关度补位，最后按章序展示并如实回报 `total` / `omitted`（第 2 条）；
 * - `checked` 为 false 表示后文根本没有涉及该角色/范围的「状态变更」子句，供简报区分「不用补」与「查了没查到」。
 */
export function findFactFollowUps<S extends StateSource>(
  statement: string,
  since: number,
  before: number,
  people: readonly { names: readonly string[] }[],
  sources: readonly S[],
  options: { max?: number; minTerms?: number } = {}
): FactFollowUpResult<S> {
  const max = Math.max(0, options.max ?? FACT_FOLLOW_UP_MAX);
  const minTerms = options.minTerms ?? FACT_FOLLOW_UP_MIN_TERMS;
  const about = people
    .map((p) => p.names.filter((n) => n.trim().length >= 2))
    .filter((names) => names.some((n) => statement.includes(n)));
  const clauses: FactFollowUpHit<S>[] = sources
    .filter((p) => p.no > since && p.no < before)
    .sort((a, b) => a.no - b.no)
    .flatMap((p) =>
      parseStateLines(p.sections.状态变更).flatMap((line) =>
        line.text
          .split(/[；;。]/u)
          .map((text) => text.trim())
          .filter(Boolean)
          .map((text) => ({
            chapter: p.no,
            ...(line.name !== undefined ? { name: line.name } : {}),
            text,
            source: p,
          }))
      )
    );
  const theirs = (c: FactFollowUpHit<S>): boolean => about.length === 0 || about.some((names) => stateLineIsFor(c, names));
  if (!clauses.some(theirs)) {
    return { checked: false, hits: [], total: 0, omitted: 0 };
  }
  const names = people.flatMap((p) => p.names).filter((n) => n.trim().length >= 2);
  const query = [...names].sort((x, y) => y.length - x.length).reduce((text, n) => text.split(n).join('，'), statement);
  const matched = createLexIndex(clauses.map((c, i) => ({ id: String(i), text: c.text })))
    .search(query, { minTerms: about.length > 0 ? minTerms : minTerms + 1 })
    .map((h) => ({ idx: Number(h.id), score: h.score }))
    .filter((m) => theirs(clauses[m.idx]));
  if (matched.length === 0 || max === 0) {
    return { checked: true, hits: [], total: matched.length, omitted: matched.length };
  }

  const byRelevance = [...matched].sort(
    (a, b) => b.score - a.score || clauses[b.idx].chapter - clauses[a.idx].chapter || b.idx - a.idx
  );
  const latest = matched.reduce((best, cur) =>
    clauses[cur.idx].chapter > clauses[best.idx].chapter ||
    (clauses[cur.idx].chapter === clauses[best.idx].chapter && cur.idx > best.idx)
      ? cur
      : best
  );

  const chosen: number[] = [];
  const add = (idx: number): void => {
    if (chosen.length < max && !chosen.includes(idx)) {
      chosen.push(idx);
    }
  };
  add(byRelevance[0].idx);
  add(latest.idx);
  for (const m of byRelevance) {
    if (chosen.length >= max) {
      break;
    }
    add(m.idx);
  }

  const hits = chosen.sort((x, y) => x - y).map((i) => clauses[i]);
  return { checked: true, hits, total: matched.length, omitted: matched.length - hits.length };
}
