/**
 * 公平装箱（`Recipe.fair`，`brief` 用）：层先交候选（{@link Assembly.offer}，一条几档形态），全部交完再统一分预算。
 *
 * 逐层扣（`write` / `discuss`）是谁先来谁先拿，预算一紧排在后面的整层没了；交给外部 agent 的简报要的是「每一块都有点」：
 *
 * 1. 配方里同一个块标题（`LayerSpec.block`）的几层并成一块，一块按 `## 标题` 一节渲染，标题与块间空行也算钱（{@link blockOverhead}）；
 * 2. 0 级的块（本章细纲、禁止提前登场）按顺序先整块扣——只平分的话短块先满足，最要紧的本章细纲反而整块丢；整块的放不下就不扣；
 * 3. 其余各块 max-min 平分（先满足需要少的，剩下的平分，{@link waterFill}）；`LayerSpec.cap` 给的单块上限只在还有别的块时管；
 * 4. 块内先全员用最精简形态保住更多条，再按剩余预算两趟升级（先到中间档如要点，再到整张整条，{@link fillBlock}）——
 *    第一位的长卡不会吃光预算让后排的人整张丢掉；
 * 5. 整条放不下剩下的零头，按配方顺序补给还没满配的块。
 *
 * 纯函数、不读盘：调用方要按不同预算重排（`brief` 的「相关对象」与「省略」留位逐轮加大）就拿同一份候选再跑一遍。
 */
import { ContextItem, LayerSpec, PackedBlock } from './types';

type Measure = (text: string) => number;

/** 一块的标题开销：`## ` + 标题 + 换行，加上与前一块之间的空行（各块以 `\n\n` 相接）。 */
export function blockOverhead(title: string, measure: Measure = (t) => t.length): number {
  return measure(`## ${title}\n`) + measure('\n\n');
}

/** 配方里的分块定义：同一个标题的几层并成一块，按第一次出现的顺序。 */
export function defineBlocks(specs: readonly LayerSpec[]): PackedBlock[] {
  const out: PackedBlock[] = [];
  for (const spec of specs) {
    const block = spec.block;
    if (!block) {
      continue;
    }
    const had = out.find((b) => b.title === block.title);
    if (had) {
      had.layers.push(spec.layer);
      continue;
    }
    out.push({
      title: block.title,
      layers: [spec.layer],
      sep: block.sep ?? '\n',
      whole: !!block.whole,
      first: spec.priority === 0,
      ...(spec.cap !== undefined ? { share: spec.cap } : {}),
      need: 0,
      cap: Number.POSITIVE_INFINITY,
      used: 0,
    });
  }
  return out;
}

interface Block {
  def: PackedBlock;
  entries: ContextItem[];
  overhead: number;
  sep: number;
}

interface Filled {
  kept: { entry: ContextItem; idx: number }[];
  used: number;
  dropped: number;
}

/**
 * 按 `total` 分预算并就地改写候选条目：挑中的写上那一档的正文、`level` 与 `status`（第一档 included，降了档 degraded），
 * 没放下的 dropped（不静默：调用方按块的账写明，第 2 条）。返回有条目的那几块的账。
 */
export function packItems(items: ContextItem[], defs: readonly PackedBlock[], total: number, measure: Measure = (t) => t.length): PackedBlock[] {
  const blocks: Block[] = defs
    .map((def) => ({
      def,
      entries: items.filter((i) => i.variants && i.variants.length > 0 && i.status !== 'excluded' && !!i.layer && def.layers.includes(i.layer)),
      overhead: blockOverhead(def.title, measure),
      sep: measure(def.sep),
    }))
    .filter((b) => b.entries.length > 0);
  const budget = Math.max(0, total);
  const full = blocks.map((b) => b.overhead + bodyOf(b, b.entries.map(() => 0), measure));
  const cap = blocks.map((b) =>
    b.def.share !== undefined && blocks.length > 1 ? Math.floor(budget * b.def.share) : Number.POSITIVE_INFINITY
  );
  const need = full.map((n, i) => Math.min(n, cap[i]));
  const allot = allotBudget(blocks, need, budget);
  const filled = blocks.map((b, i) => fillBlock(b, allot[i], measure));

  // 整条放不下剩出来的零头，按配方顺序补给还没满配的块。
  let spare = budget - filled.reduce((n, f) => n + f.used, 0);
  for (let i = 0; i < blocks.length && spare > 0; i++) {
    const f = filled[i];
    const fullyLoaded = f.dropped === 0 && f.kept.every((k) => k.idx === 0);
    if (!fullyLoaded) {
      const retry = fillBlock(blocks[i], Math.min(f.used + spare, cap[i]), measure);
      if (retry.used > f.used) {
        spare -= retry.used - f.used;
        filled[i] = retry;
      }
    }
  }

  return blocks.map((b, i) => {
    const kept = new Map(filled[i].kept.map((k) => [k.entry, k.idx]));
    for (const entry of b.entries) {
      const idx = kept.get(entry);
      const variants = entry.variants!;
      if (idx === undefined) {
        entry.text = '';
        entry.tokens = 0;
        entry.status = 'dropped';
        delete entry.level;
        continue;
      }
      const v = variants[idx];
      entry.text = v.text;
      entry.tokens = measure(v.text);
      entry.level = v.level;
      entry.status = v.level === variants[0].level ? 'included' : 'degraded';
    }
    return { ...b.def, layers: [...b.def.layers], need: full[i], cap: cap[i], used: filled[i].used };
  });
}

function bodyOf(b: Block, idx: readonly number[], measure: Measure): number {
  return b.entries.reduce((n, e, k) => n + measure(e.variants![idx[k]].text), 0) + b.sep * (b.entries.length - 1);
}

/**
 * 在 `cap` 以内填一块：全员最完整形态放得下就全放；放不下先按顺序用最精简形态尽量多保条目，再按剩余空间分两趟从精简往完整
 * 升级（先升到中间档，再升到最完整档）。
 */
function fillBlock(b: Block, cap: number, measure: Measure): Filled {
  if (b.entries.length === 0 || cap < b.overhead) {
    return { kept: [], used: 0, dropped: b.entries.length };
  }
  const avail = cap - b.overhead;
  const fullBody = bodyOf(b, b.entries.map(() => 0), measure);
  if (fullBody <= avail) {
    return { kept: b.entries.map((entry) => ({ entry, idx: 0 })), used: b.overhead + fullBody, dropped: 0 };
  }
  const len = (e: ContextItem, idx: number) => measure(e.variants![idx].text);
  const picked: { entry: ContextItem; idx: number }[] = [];
  let bodyUsed = 0;
  for (const entry of b.entries) {
    const idx = entry.variants!.length - 1;
    const add = (picked.length > 0 ? b.sep : 0) + len(entry, idx);
    if (bodyUsed + add > avail) {
      break;
    }
    picked.push({ entry, idx });
    bodyUsed += add;
  }
  for (let target = 1; target >= 0; target--) {
    for (const item of picked) {
      const want = Math.min(target, item.entry.variants!.length - 1);
      if (item.idx <= want) {
        continue;
      }
      const delta = len(item.entry, want) - len(item.entry, item.idx);
      if (bodyUsed + delta <= avail) {
        item.idx = want;
        bodyUsed += delta;
      }
    }
  }
  return { kept: picked, used: picked.length > 0 ? b.overhead + bodyUsed : 0, dropped: b.entries.length - picked.length };
}

/** 0 级的块按顺序先整块扣（整块的放不下就不扣，留给别的块），其余块 {@link waterFill} 平分剩下的。 */
function allotBudget(blocks: readonly Block[], need: readonly number[], total: number): number[] {
  const out = need.map(() => 0);
  let left = total;
  blocks.forEach((b, i) => {
    if (b.def.first && !(b.def.whole && need[i] > left)) {
      out[i] = Math.min(need[i], left);
      left -= out[i];
    }
  });
  const rest = blocks.map((_, i) => i).filter((i) => !blocks[i].def.first);
  waterFill(rest.map((i) => need[i]), left).forEach((n, k) => (out[rest[k]] = n));
  return out;
}

/** 先满足需要少的，剩下的平分（max-min 公平）。 */
function waterFill(need: readonly number[], total: number): number[] {
  const out = need.map(() => 0);
  let left = total;
  let open = need.map((_, i) => i);
  while (open.length > 0) {
    const share = Math.floor(left / open.length);
    const small = open.filter((i) => need[i] <= share);
    if (small.length === 0) {
      open.forEach((i) => (out[i] = share));
      break;
    }
    for (const i of small) {
      out[i] = need[i];
      left -= need[i];
    }
    open = open.filter((i) => need[i] > share);
  }
  return out;
}
