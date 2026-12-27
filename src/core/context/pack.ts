/**
 * 公平装箱（`Recipe.fair`，`brief` 用）：层先交候选（{@link Assembly.offer}，一条几档形态），全部交完再统一分预算。
 *
 * 逐层扣（`write` / `discuss`）是谁先来谁先拿，预算一紧排在后面的整层没了；交给外部 agent 的简报要的是「要紧的先保住，每一块都有点」：
 *
 * 1. 配方里同一个块标题（`LayerSpec.block`）的几层并成一块，一块按 `## 标题` 一节渲染，标题与块间空行也算钱（{@link blockOverhead}）；
 * 2. **按级依次分**（{@link fillTiers}）：0 级的块（本章细纲、禁止提前登场）按顺序先整块扣——平分的话短块先满足，最要紧的本章细纲
 *    反而整块丢；整块的放不下就不扣。再分 1 级（文风指南、全局要求、故事时间、叙事线、后续预告），最后 2 级（人物、设定、前情……）。
 *    从前 1、2 级平分，拥挤的工程里文风指南整块被人物、设定挤掉（inkos 文风受保护、AI Dungeon 必需块先扣，竞品调研 A、B）；
 * 3. **给低一级留保底**（{@link LOWER_FLOOR}）：分第 1 级起，先替更低的各级留出它们第一台阶要的量（全员最精简，列表块第一条，
 *    {@link stepsOf}），但最多留这时剩下的三成——高一级再长也吃不光，低一级每块都有、每人每条至少一行；低一级本来就要得少，
 *    就只留它要的。0 级不留：本章细纲是任务本身；
 * 4. 同一级的各块按台阶 max-min 平分（先满足需要少的，剩下的平分，{@link waterFill}）：先够各块全员最精简，再够全员中间档
 *    （要紧的整张），最后才分整张整条；`LayerSpec.cap` 给的单块上限只在还有别的块时管；一级用剩的（整条进出的零头、整块放不下的）
 *    整份流给下一级；
 * 5. 块内按 `ContextItem.packOrder`（缺省就是登记顺序）先全员用最精简形态保住更多条，再按剩余预算升级（{@link fillBlock}）：要紧的条目（`ContextItem.core`）先直接升到最完整，
 *    其余的两趟（先到中间档如要点，再到整张整条）——第一位的长卡不会吃光预算让后排的人整张丢掉；
 * 6. 整条放不下剩下的零头，按配方顺序补给还没满配的块。
 *
 * 纯函数、不读盘：调用方要按不同预算重排（`brief` 的「相关对象」与「省略」留位逐轮加大）就拿同一份候选再跑一遍。
 */
import { ContextItem, LayerSpec, PackedBlock } from './types';

type Measure = (text: string) => number;

/**
 * 分第 1 级起给更低各级留的保底，最多占这时剩下预算的几成。取三成：AI Dungeon 必需元素合计封顶七成、剩下的给动态块
 * （竞品调研 A §2.1）；实测拥挤工程（文风 3000 字、15 人、12 条点名设定）maxChars=8000 时文风整份放得下，人物、设定也都有一行。
 */
export const LOWER_FLOOR = 0.3;

/** 一块的标题开销：`## ` + 标题 + 换行，加上与前一块之间的空行（各块以 `\n\n` 相接）。 */
export function blockOverhead(title: string, measure: Measure = (t) => t.length): number {
  return measure(`## ${title}\n`) + measure('\n\n');
}

/** 配方里的分块定义：同一个标题的几层并成一块，按第一次出现的顺序；块的级别取第一层的。 */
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
      ...(block.least !== undefined ? { least: block.least } : {}),
      priority: spec.priority,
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
      entries: items
        .filter((i) => i.variants && i.variants.length > 0 && i.status !== 'excluded' && !!i.layer && def.layers.includes(i.layer))
        .sort((x, y) => (x.packOrder ?? 0) - (y.packOrder ?? 0)),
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
  const filled = fillTiers(blocks, stepsOf(blocks, need, measure), budget, measure);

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

/** 列表块前 `n` 条一共多长（单档条目，按装箱先后）。 */
function firstOf(b: Block, n: number | undefined, measure: Measure): number {
  const first = b.entries.slice(0, Math.max(1, n ?? 1));
  return first.reduce((sum, e) => sum + measure(e.variants![0].text), 0) + b.sep * (first.length - 1);
}

function bodyOf(b: Block, idx: readonly number[], measure: Measure): number {
  return b.entries.reduce((n, e, k) => n + measure(e.variants![idx[k]].text), 0) + b.sep * (b.entries.length - 1);
}

/**
 * 同一级的块间按哪几个台阶分（每块到这一台阶要多少，都不超过 `need`），块内 {@link fillBlock} 也是这个顺序：
 *
 * 1. **每块都有、每人每条一行**：有几档的条目取最精简（人物处境一行、设定一句话）；全是单档条目的列表块（连续性事实、前情梗概、
 *    叙事线……）只算前 `LayerSpec.block.least` 条（缺省 1）——一条一行的列表，「最精简」就是少列几条，全算进来长篇里事实、梗概先把
 *    这一台阶吃光；
 * 2. **够用**：要紧的（`core`）整张，有中间档的到中间档（人物要点：处境一行里没有身份），列表块全列；只有两档的仍是最精简
 *    （设定一句话里带着本章说明、前几章一行梗概，已是要点）；
 * 3. **全员最完整**（就是 `need`）。
 *
 * 十几个本章出场的人挤的时候，人物块先够全员要点，设定才轮到整条——两块平分全额需要的话，本章出场的人掉到只剩一行。
 */
function stepsOf(blocks: readonly Block[], need: readonly number[], measure: Measure): number[][] {
  const list = blocks.map((b) => b.entries.every((e) => e.variants!.length === 1));
  const at = (pick: (e: ContextItem) => number) => blocks.map((b, i) => Math.min(need[i], b.overhead + bodyOf(b, b.entries.map(pick), measure)));
  const compact = at((e) => e.variants!.length - 1);
  const least = blocks.map((b, i) => (list[i] ? Math.min(need[i], b.overhead + firstOf(b, b.def.least, measure)) : compact[i]));
  const mid = at((e) => (e.core ? 0 : e.variants!.length > 2 ? 1 : e.variants!.length - 1));
  return [least, mid.map((n, i) => (list[i] ? need[i] : n)), [...need]];
}

/**
 * 按级依次分、依次填（文件头第 2–4 步）：0 级按顺序整块扣；之后每一级先替更低的各级留保底（它们全员最精简要的量，
 * 最多这时剩下的 {@link LOWER_FLOOR}），余下的在这一级里按台阶平分（`steps`：全员最精简 → 全员中间档、要紧的整张 → 全员最完整，
 * 每一级台阶先 max-min 平分到各块，有剩的才上下一级台阶）——块间与块内同一个顺序：人物块全员有了要点，设定块才轮到整条，
 * 不然两块平分全额需要，十几个人挤的时候本章出场的人掉到只剩一行。每一级按实际用掉的扣，用剩的整份留给下一级。
 */
function fillTiers(blocks: readonly Block[], steps: readonly (readonly number[])[], budget: number, measure: Measure): Filled[] {
  const least = steps[0];
  const need = steps[steps.length - 1];
  const filled: Filled[] = blocks.map((b) => ({ kept: [], used: 0, dropped: b.entries.length }));
  const tiers = [...new Set(blocks.map((b) => b.def.priority))].sort((x, y) => x - y);
  let left = budget;
  for (const tier of tiers) {
    const idx = blocks.map((_, i) => i).filter((i) => blocks[i].def.priority === tier);
    if (tier === 0) {
      // 本章任务：按顺序整块扣，整块的（最精简那档也）放不下就不扣，留给别的块。
      for (const i of idx) {
        if (!(blocks[i].def.whole && least[i] > left)) {
          filled[i] = fillBlock(blocks[i], Math.min(need[i], left), measure);
          left -= filled[i].used;
        }
      }
      continue;
    }
    const lower = least.reduce((n, l, i) => (blocks[i].def.priority > tier ? n + l : n), 0);
    let rest = Math.max(0, left - Math.min(lower, Math.floor(left * LOWER_FLOOR)));
    const allot = idx.map(() => 0);
    for (const target of steps) {
      waterFill(idx.map((i, k) => Math.max(0, target[i] - allot[k])), rest).forEach((n, k) => {
        allot[k] += n;
        rest -= n;
      });
    }
    idx.forEach((i, k) => {
      filled[i] = fillBlock(blocks[i], allot[k], measure);
      left -= filled[i].used;
    });
  }
  return filled;
}

/**
 * 在 `cap` 以内填一块：全员最完整形态放得下就全放；放不下先按顺序用最精简形态尽量多保条目，再按剩余空间升级：
 * 要紧的条目（`core`）先直接升到最完整（放不下整张就退到能放下的最完整那档），其余的再分两趟（先升到中间档，再升到最完整档）。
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
  /** 把 `item` 往 `target` 档升（target 越小越完整）：从 target 起找第一档放得下的。 */
  const upgrade = (item: (typeof picked)[number], target: number): void => {
    for (let want = Math.min(target, item.entry.variants!.length - 1); want < item.idx; want++) {
      const delta = len(item.entry, want) - len(item.entry, item.idx);
      if (bodyUsed + delta <= avail) {
        item.idx = want;
        bodyUsed += delta;
        return;
      }
    }
  };
  picked.filter((p) => p.entry.core).forEach((p) => upgrade(p, 0));
  for (const target of [1, 0]) {
    for (const item of picked) {
      upgrade(item, target);
    }
  }
  return { kept: picked, used: picked.length > 0 ? b.overhead + bodyUsed : 0, dropped: b.entries.length - picked.length };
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
