/**
 * 各层共用的挑选口径：挑人、人物此刻处境与断档、设定分档（R0–R2）与 `brief` 补的一层连带、词法检索兜底、提前登场名单，
 * 以及几层都要读的那几份数据。
 *
 * `write` / `discuss` 与 `brief` 同一套函数（brief 二期，设计稿 (f)）：从前 `brief` 另写了一遍挑人与设定扫描源，两边各自演进。
 * 一次装配里同一份只算一次（{@link Assembly.share}）。
 */
import { SourcedCastState, sourcedStateOf } from '../../model/castState';
import { takeLast } from '../../model/contextDetail';
import { createLexIndex } from '../../model/lexSearch';
import { LinkedLore, RankedLore, cascadeLore, createLoreLookup, rankLore } from '../../model/loreFile';
import { NotYet, notYetFor } from '../../model/manuscriptCheck';
import { sanitizeAliases } from '../../model/naming';
import { Plot } from '../../model/plotFile';
import { RevealIndex, Slice, SliceDoc, bodyDoc, cardDoc, chapterNosIn, isLoreVisibleAt, parseHiddenItems, renderSliceBody, revealIndexOf, sliceDoc } from '../../model/slice';
import { ThreadBook, threadKey } from '../../model/threadFile';
import { Chapter, CharacterCard, LoreEntry } from '../../model/types';
import { CastIndex, buildCastIndex, cardLookup, stateSourcesOf } from '../../views/cast';
import { LoreIndex, buildLoreIndex } from '../../views/lore';
import type { Assembly } from './assembly';
import { readPrevManuscript } from './focus';
import { isProseMode } from '../types';
import { cardVisibleText, continuationTail, isLeadCard, matchesKeywords, sliceLoreBrief } from './render';

/** 挑人时看前几章出场：配方那一档的 `castSummaries`（brief 固定 2）。出场几章以上算高频（给断档）。 */
const FREQUENT_CHAPTERS = 3;
/** 设定 R1 关键词扫描额外看的上一章正文末尾字数（跨章连续的场景里，上一章末尾提到的设定本章多半还在用）。 */
export const PREV_LORE_TAIL_CHARS = 1500;
/** 词法检索兜底至少命中几个有区分度的二元（`LexSearchOptions.minTerms`）。设定与连续性事实同一个口径。 */
export const LEX_MIN_TERMS = 2;

export const WHY_EXTRA = '你点名';
export const WHY_PLANNED = '本章细纲计划出场';
export const WHY_LEAD = '主角';
const WHY_ASK = '这一轮的要求里提到';

/** 挑中的一个人：有卡的带卡；没卡的（细纲计划出场、点名的）只有名字。`why` 按挑中的先后。 */
export interface CastPick {
  label: string;
  /** 名字与别名（查事实、查处境都认）。 */
  names: string[];
  card?: CharacterCard;
  why: string[];
}

/**
 * 这一章要看的人，有序并集：点名的（`extraCharacters`）→ 本章细纲计划出场 → 这一轮的要求里提到的（只认有卡的）
 * → 前 `window` 份细纲的出场（同步过的取实际出场 `cast`，没同步的取计划、标「未同步」）→ 主角。同一个人只出现一次，理由累加。
 *
 * 本章细纲的计划出场只在**这里**用（D13）：出场统计只认定稿过的细纲（第 14 条）。
 */
export function pickCast(
  cards: readonly CharacterCard[],
  o: { extra: readonly string[]; ask: string; plot?: Pick<Plot, 'characters'>; plots: readonly Plot[]; no: number; window: number }
): CastPick[] {
  const find = cardLookup(cards);
  const out = new Map<string, CastPick>();
  const add = (name: string, why: string, aliases: readonly string[] = []): void => {
    if (!name.trim()) {
      return;
    }
    const card = find({ name, aliases: [...aliases] });
    const key = card ? `card:${card.slug}` : `name:${name.trim()}`;
    const had = out.get(key);
    if (had) {
      if (!had.why.includes(why)) had.why.push(why);
      return;
    }
    out.set(key, {
      label: card?.name ?? name.trim(),
      names: card ? [card.name, ...sanitizeAliases(card.aliases, card.name)] : [name.trim(), ...sanitizeAliases([...aliases], name)],
      ...(card ? { card } : {}),
      why: [why],
    });
  };
  for (const name of o.extra) {
    add(name, WHY_EXTRA);
  }
  for (const name of o.plot?.characters ?? []) {
    add(name, WHY_PLANNED);
  }
  for (const card of cards) {
    if (card.archived) {
      continue;
    }
    const hit = o.ask ? matchesKeywords(o.ask, [card.name, ...card.aliases]) : undefined;
    if (hit) {
      add(card.name, `${WHY_ASK}「${hit}」`);
    }
  }
  for (const p of takeLast(o.plots.filter((x) => x.no < o.no), o.window).reverse()) {
    if (p.sourceHash && p.cast.length > 0) {
      for (const c of p.cast) add(c.name, `第 ${p.no} 章出场`, c.aliases);
    } else {
      for (const name of p.characters) add(name, `第 ${p.no} 章计划出场（未同步）`);
    }
  }
  for (const card of cards.filter(isLeadCard)) {
    add(card.name, WHY_LEAD);
  }
  return [...out.values()];
}

/**
 * 挑中的人在 `brief` 人物块里的轻重（块内排序与升档，`write` 不用）：
 *
 * - `core`：你点名的；主角（本章细纲排了他，或细纲没排人）——全员先拿最精简形态之后最先直接升整卡。主角本章没排出场就不抢先，
 *   按 `onstage` 待遇；
 * - `onstage`：本章细纲计划出场的、这一轮要求提到的——整卡或要点；
 * - `background`：只因前几章出场带上的——最多处境一行（DOC 每人限额、webnovel-writer 近度优先，竞品调研 B、C；`pickCast` 已按
 *   近到远挑，近的排前）。本章没细纲、或细纲没排人时，前几章出场的就是对本章出场的最好猜测，算 `onstage`。
 *
 * `planned`：本章细纲排了出场人物。
 */
export type CastWeight = 'core' | 'onstage' | 'background';
export const CAST_WEIGHT_ORDER: Record<CastWeight, number> = { core: 0, onstage: 1, background: 2 };

export function castWeightOf(p: Pick<CastPick, 'why'>, planned: boolean): CastWeight {
  const onPlan = !planned || p.why.includes(WHY_PLANNED);
  if (p.why.includes(WHY_EXTRA) || (p.why.includes(WHY_LEAD) && onPlan)) {
    return 'core';
  }
  if (onPlan || p.why.includes(WHY_LEAD) || p.why.some((w) => w.startsWith(WHY_ASK))) {
    return 'onstage';
  }
  return 'background';
}

/** 一个人在本章开始时的处境与断档（只看第 `no` 章之前）。卡上底稿含不含后文的事看切片（{@link cardSliceOf}）。 */
export interface CastNow {
  /** 同步过的细纲优先，没有才退到计划。 */
  best?: SourcedCastState;
  /** 比 `best` 更晚、还没同步的计划里另写的处境。 */
  newerPlan?: SourcedCastState;
  /** 上次出场第几章（同步过的章里）。 */
  last?: number;
  /** 断档几章（只对主角或出场多的人算）。 */
  gap?: number;
  /** 前文同步过的章里有没有出过场。 */
  seen: boolean;
}

export function castNowOf(p: CastPick, sources: ReturnType<typeof stateSourcesOf>, index: CastIndex, no: number): CastNow {
  const member = p.card
    ? index.known.find((m) => m.card?.slug === p.card!.slug)
    : index.unknown.find((m) => [m.name, ...m.aliases].some((n) => p.names.includes(n)));
  const { best, newerPlan } = sourcedStateOf(p.names, sources, no);
  const last = member?.plots[member.plots.length - 1];
  const frequent = (!!p.card && isLeadCard(p.card)) || (member?.plots.length ?? 0) >= FREQUENT_CHAPTERS;
  return {
    ...(best ? { best } : {}),
    ...(newerPlan ? { newerPlan } : {}),
    ...(last !== undefined ? { last } : {}),
    ...(frequent && member?.gap !== undefined ? { gap: member.gap } : {}),
    seen: last !== undefined,
  };
}

/** 本章细纲全文（标题 + 各节）：设定关键词、叙事线「提到」都看它。 */
export function plotTextOf(plot: Pick<Plot, 'title' | 'sections'> | undefined): string {
  return plot ? [plot.title, ...Object.values(plot.sections)].join('\n') : '';
}

// ---------------------------------------------------------------- 一次装配里共用的几份

/** 全部细纲与正文、每个章号认下的那一份细纲（`pairPlots`，孤儿不算）。 */
export function plotsOf(a: Assembly): Promise<{ all: Plot[]; chapters: Chapter[]; paired: Plot[] }> {
  return a.share('plots', async () => {
    const [all, chapters] = await Promise.all([a.project.listPlots(), a.project.listChapters()]);
    return { all, chapters, paired: a.project.pairPlots(all, chapters) };
  });
}

/** 这一章要看的人（{@link pickCast}）。 */
export function castOf(a: Assembly): Promise<CastPick[]> {
  return a.share('cast', async () =>
    pickCast(a.cards, {
      extra: a.request.extraCharacters ?? [],
      ask: a.request.ask,
      plot: a.focus.plot,
      plots: (await plotsOf(a)).paired,
      no: a.focus.no,
      window: a.limits.castSummaries,
    })
  );
}

/** 算人物处境的原料（`stateSourcesOf`），「相关人物」与「连续性事实」的〔后来〕共用一份。 */
export function stateSourcesIn(a: Assembly): Promise<ReturnType<typeof stateSourcesOf>> {
  return a.share('stateSources', async () => {
    const { all, chapters } = await plotsOf(a);
    return stateSourcesOf(a.project, all, chapters);
  });
}

/** 每个人的处境与断档：只看本章之前（出场统计 `beforeNo`、处境 `sourcedStateOf(…, no)`）。 */
export function castNowsOf(a: Assembly): Promise<Map<CastPick, CastNow>> {
  return a.share('castNow', async () => {
    const [people, { all }, sources] = await Promise.all([castOf(a), plotsOf(a), stateSourcesIn(a)]);
    const index = await buildCastIndex(a.project, all, { beforeNo: a.focus.no, cards: a.cards });
    return new Map(people.map((p) => [p, castNowOf(p, sources, index, a.focus.no)]));
  });
}

/**
 * 后文才首次登场、本章不该露脸的人：请求带了名单（对话页生成交过来的，与写完查的同源）就用它；没带就全书往后看
 * （`notYetFor` 不限窗口：补写旧章时后面二十章才登场的人也不该露脸）。
 */
export function notYetOf(a: Assembly): Promise<NotYet[]> {
  return a.share('notYet', async () => {
    if (a.request.notYet) {
      return a.request.notYet.map((x) => ({ ...x }));
    }
    const no = Number.isFinite(a.focus.no) ? a.focus.no : undefined;
    return notYetFor(a.focus.plot, no, (await plotsOf(a)).paired, a.cards);
  });
}

export function threadBookOf(a: Assembly): Promise<ThreadBook> {
  return a.share('threads', () => a.project.readThreads());
}

// ---------------------------------------------------------------- 按章切片（model/slice.ts）

/** 揭开表：各章细纲「叙事线」里同步过的「收〈伏笔〉」（`revealIndexOf`）。一次装配算一次。 */
export function revealsOf(a: Assembly): Promise<RevealIndex> {
  return a.share('reveals', async () => {
    const book = await threadBookOf(a);
    return revealIndexOf([...book.threads.flatMap((t) => t.events), ...book.unfiled.events]);
  });
}

/** 条首挂了伏笔的暗设才要揭开表：一条都没挂的不读叙事线。 */
const LINKED = /(?:^|\n)\s*(?:[-*+·•]\s*)?[〈<]/u;

/**
 * 按这次装配的场合切一份：正文阶段（{@link isProseMode}）切到第 N 章之前，讨论（`discuss`）不切、原样带并逐条标揭开没有。
 */
export async function sliceOf(a: Assembly, doc: SliceDoc): Promise<Slice> {
  const reveals: RevealIndex = LINKED.test(doc.hidden) ? await revealsOf(a) : new Map();
  return sliceDoc(doc, { mode: isProseMode(a.request.mode) ? 'prose' : 'plan', no: a.focus.no, reveals });
}

/** 一张角色卡按这次装配切好的样子（{@link sliceOf}）。 */
export function cardSliceOf(a: Assembly, card: CharacterCard): Promise<Slice> {
  return sliceOf(a, cardDoc(card));
}

/** 一条设定按这次装配切好的样子（{@link sliceOf}）。 */
export function loreSliceOf(a: Assembly, entry: LoreEntry): Promise<Slice> {
  return sliceOf(a, bodyDoc(entry.body, entry.baseThrough));
}

/**
 * 挂着伏笔的暗设真相：伏笔（`threadKey` 归一）→ 「谁的暗设：真相」。本章细纲计划「收」这条伏笔时，写这一章的人要知道真相才揭得开
 * （第 27 条放宽），`brief` 接在叙事线告警「本章计划收〈X〉」那一行、`write` 接在那条线的「本章计划」后面。
 */
export function hiddenTruthsOf(a: Assembly): Promise<Map<string, string[]>> {
  return a.share('hiddenTruths', async () => {
    const { entries } = await loreIndexOf(a);
    const out = new Map<string, string[]>();
    const add = (owner: string, hidden: string): void => {
      for (const item of parseHiddenItems(hidden)) {
        if (item.foreshadowing) {
          const key = threadKey(item.foreshadowing);
          const list = out.get(key) ?? out.set(key, []).get(key)!;
          list.push(`${owner}：${item.text.replace(/\s*\n\s*/g, ' ')}`);
        }
      }
    };
    for (const card of a.cards) {
      add(card.name, card.sections.暗设 ?? '');
    }
    for (const entry of entries) {
      add(entry.title, bodyDoc(entry.body).hidden);
    }
    return out;
  });
}

/** 每条设定切好之后的明面（一句话 + 切片正文）：连带扫描与词法检索只看它，不看第 N 章及之后的变化与没揭开的暗设。 */
function loreVisibleOf(a: Assembly): Promise<Map<string, string>> {
  return a.share('loreVisible', async () => {
    const { entries } = await loreIndexOf(a);
    const out = new Map<string, string>();
    for (const e of entries) {
      const slice = await loreSliceOf(a, e);
      const brief = sliceLoreBrief(e, slice, a.focus.no);
      out.set(e.slug, [brief, renderSliceBody(slice.mode === 'plan' ? { ...slice, revealed: [], hidden: [] } : slice)].filter(Boolean).join('\n'));
    }
    return out;
  });
}

/** 正文阶段写第 N 章时可参与隐式召回（R1 / 连带 / BM25）的设定集合，排除纯后文条目。 */
function loreVisibleSetOf(a: Assembly): Promise<Set<string>> {
  return a.share('loreVisibleSet', async () => {
    const { entries, index } = await loreIndexOf(a);
    const prose = isProseMode(a.request.mode);
    if (!prose || !Number.isFinite(a.focus.no)) {
      return new Set(entries.map((e) => e.slug));
    }
    const chaptersBySlug = new Map(index.known.map((r) => [r.entry.slug, r.chapters]));
    const out = new Set<string>();
    for (const e of entries) {
      const slice = await loreSliceOf(a, e);
      if (isLoreVisibleAt(e, slice, a.focus.no, chaptersBySlug.get(e.slug) ?? [], false)) {
        out.add(e.slug);
      }
    }
    return out;
  });
}

/** 上一章（实际存在的那一章）有字的正文，去掉首尾空白；没有是空串。 */
export function prevBodyOf(a: Assembly): Promise<string> {
  return a.share('prevBody', async () => ((await readPrevManuscript(a.project, a.focus).catch(() => undefined))?.text ?? '').trim());
}

/** 设定条目与设定索引（水位之后的新事实、细纲点名还没条目的名字）。 */
export function loreIndexOf(a: Assembly): Promise<{ entries: LoreEntry[]; index: LoreIndex }> {
  return a.share('loreIndex', async () => {
    const entries = await a.project.listLore();
    const index = await buildLoreIndex(a.project, { entries, cards: a.cards, plots: (await plotsOf(a)).all });
    return { entries, index };
  });
}

/**
 * 设定分档（常驻 → 细纲点名 → 关键词命中，`rankLore`，最长匹配）。关键词命中依次看：
 *
 * 1. 这一轮的要求（写正文、讨论；`brief` 没有）；
 * 2. 本章细纲全文；
 * 3. 本章出场的人（细纲计划出场、点名的）角色卡**明面**——暗设里的词不会把条目牵进来；前几章出场与主角不看（每章都在，扫了只会召回一堆常驻词）；
 * 4. 上一章正文末尾 {@link PREV_LORE_TAIL_CHARS} 字（只对某一章）；
 * 5. 接着写时本章已写的末尾。
 */
export function rankedLoreOf(a: Assembly): Promise<RankedLore[]> {
  return a.share('rankedLore', async () => {
    const [{ entries, index }, visibleSet, people, prev, soFar] = await Promise.all([
      loreIndexOf(a),
      loreVisibleSetOf(a),
      castOf(a),
      prevLoreTail(a),
      soFarTail(a),
    ]);
    const onStage = people.filter(
      (p): p is CastPick & { card: CharacterCard } => !!p.card && p.why.some((w) => w === WHY_PLANNED || w === WHY_EXTRA)
    );
    // 正文阶段按章切过的明面：第 N 章及之后的变化、没揭开的暗设里的词不会把条目牵进来（讨论时同样只扫明面，不扫暗设）。
    const cardTexts = await Promise.all(
      onStage.map(async (p) => {
        const slice = await cardSliceOf(a, p.card);
        return cardVisibleText(p.card, slice.mode === 'plan' ? { ...slice, revealed: [], hidden: [] } : slice, a.focus.no);
      })
    );
    return rankLore(entries, {
      named: a.focus.plot?.lore ?? [],
      haystacks: [
        ...(a.request.ask.trim() ? [{ text: a.request.ask, where: '这一轮的要求' }] : []),
        { text: plotTextOf(a.focus.plot), where: '本章细纲' },
        ...onStage.map((p, i) => ({ text: cardTexts[i], where: `${p.card.name}的角色卡` })),
        ...(prev ? [{ text: prev, where: '上一章正文末尾' }] : []),
        ...(soFar ? [{ text: soFar, where: '本章已写的末尾' }] : []),
      ],
      names: loreNamesOf(a, index),
      implicitFilter: (e) => visibleSet.has(e.slug),
    });
  });
}

/** 最长匹配时另算进来的名字：名录里记着、还没建条目的，与本章细纲「设定」一节点的。 */
function loreNamesOf(a: Assembly, index: LoreIndex): string[] {
  const prose = isProseMode(a.request.mode);
  const unknown =
    prose && Number.isFinite(a.focus.no)
      ? index.unknown.filter((u) => u.chapters.some((c) => c < a.focus.no))
      : index.unknown;
  return [...unknown.map((u) => u.name), ...(a.focus.plot?.lore ?? []).map((l) => l.name)];
}

/**
 * 一层连带（{@link cascadeLore}）：R0 点名与 R1 命中的条目，拿它们的明面再扫一遍别的条目的名字，只扩一层。常驻底盘不当连带源——
 * 它每章都在，明面里提到的东西与这一章无关，当源的话每章都拖进同一批条目。目前只有 `brief` 用（一句话档、写进「省略」）。
 */
export function linkedLoreOf(a: Assembly): Promise<LinkedLore[]> {
  return a.share('linkedLore', async () => {
    const [{ entries, index }, visibleSet, ranked, visible] = await Promise.all([
      loreIndexOf(a),
      loreVisibleSetOf(a),
      rankedLoreOf(a),
      loreVisibleOf(a),
    ]);
    const candidates = entries.filter((e) => visibleSet.has(e.slug));
    return cascadeLore(
      candidates,
      ranked.filter((r) => r.rank !== 'always').map((r) => r.entry),
      { taken: new Set(ranked.map((r) => r.entry.slug)), names: loreNamesOf(a, index), visible: (e) => visible.get(e.slug) ?? '' }
    );
  });
}

/** 词法检索兜底的查询：本章细纲去掉「连续性事实」（重写时那是从旧稿摘的原句，与正文阶段本章细纲不带它同一个道理）。 */
export function plotQueryOf(plot: Pick<Plot, 'title' | 'sections'> | undefined): string {
  if (!plot) {
    return '';
  }
  const { 连续性事实: _facts, ...rest } = plot.sections;
  return [plot.title, ...Object.values(rest)].join('\n');
}

/**
 * 字面没认出、但跟本章细纲讲的是同一件事的设定：拿本章细纲（{@link plotQueryOf}）对全部条目按章切过的明面（{@link loreVisibleOf}）
 * 做 BM25（`model/lexSearch.ts`），`exclude` 里的（已经带上的）不参与，取前 `limit` 条。没有本章细纲就不查。
 */
export async function relatedLoreOf(a: Assembly, exclude: ReadonlySet<string>, limit: number): Promise<{ entry: LoreEntry; phrases: string[] }[]> {
  const query = plotQueryOf(a.focus.plot);
  if (!query.trim() || limit <= 0) {
    return [];
  }
  const [{ entries: allEntries }, visibleSet, visible] = await Promise.all([loreIndexOf(a), loreVisibleSetOf(a), loreVisibleOf(a)]);
  // 归档条目与纯后文条目不参与兜底检索——同 R1/cascade，只走显式点名或手动引用。
  const entries = allEntries.filter((e) => !e.archived && visibleSet.has(e.slug));
  const prose = isProseMode(a.request.mode);
  const no = a.focus.no;
  const docs = await Promise.all(
    entries.map(async (e) => {
      const slice = prose ? await loreSliceOf(a, e) : undefined;
      const kws =
        slice?.baseThrough !== undefined
          ? []
          : prose && Number.isFinite(no)
            ? e.keywords.filter((k) => !chapterNosIn(k).some((n) => n >= no))
            : e.keywords;
      return { id: e.slug, text: [e.title, ...kws, visible.get(e.slug) ?? ''].join('\n') };
    })
  );
  const index = createLexIndex(docs);
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  return index
    .search(query, { limit, minTerms: LEX_MIN_TERMS, exclude })
    .map((h) => ({ entry: bySlug.get(h.id)!, phrases: h.phrases }));
}

/**
 * R2：前 `castSummaries` 份同步过、有「设定」一节的细纲里出现过的条目（近的在前），一句话带。
 */
export async function recentLoreOf(a: Assembly): Promise<{ entry: LoreEntry; no: number }[]> {
  const { entries } = await loreIndexOf(a);
  const seen = new Set<string>();
  const find = createLoreLookup(entries);
  const out: { entry: LoreEntry; no: number }[] = [];
  const recent = a.focus.previous.filter((r) => r.plot?.sourceHash && r.plot.lore).slice(-a.limits.castSummaries);
  for (const ref of recent.reverse()) {
    for (const line of ref.plot?.lore ?? []) {
      const entry = find.find(line.name);
      if (entry && !seen.has(entry.slug)) {
        seen.add(entry.slug);
        out.push({ entry, no: ref.no });
      }
    }
  }
  return out;
}

async function prevLoreTail(a: Assembly): Promise<string> {
  if (!Number.isFinite(a.focus.no)) {
    return '';
  }
  const body = await prevBodyOf(a);
  return body.length > PREV_LORE_TAIL_CHARS ? body.slice(-PREV_LORE_TAIL_CHARS) : body;
}

/** 接着写时本章已写的末尾（续写那几轮是 step 里那一截）：关键词命中也看它。 */
async function soFarTail(a: Assembly): Promise<string> {
  if (a.request.writeMode === 'continue' && a.focus.chapter) {
    return continuationTail(await a.project.readChapterText(a.focus.chapter));
  }
  return '';
}

// ---------------------------------------------------------------- 跨层便签

/**
 * 这一章的正文全文（或降级成的整份细纲）已经在前文正文那一块带上：前几章细纲里它那一条只留一行梗概，不重复塞关键事件。
 * `commit` 为假时只算能退回多少预算（逐层扣的配方判放不放得下时先算上），为真时改条目、退预算；公平装箱的配方（`brief`）
 * 只换候选，装箱时再挑。
 */
export function collapsePlotPrev(a: Assembly, no: number, commit: boolean, why = '这一章正文全文已带上，细纲只留一行梗概'): number {
  const item = a.scratch.plotPrev.get(no);
  const line = item?.variants?.find((v) => v.level === 'line');
  if (!item || !line || item.status === 'excluded' || item.status === 'dropped' || item.level === 'line') {
    return 0;
  }
  if (a.fair) {
    if (commit) {
      item.variants = [line];
      item.text = line.text;
      item.note = [item.note, why].filter(Boolean).join('；');
    }
    return 0;
  }
  const tokens = a.measure(line.text);
  const refund = Math.max(0, item.tokens - tokens);
  if (commit) {
    a.remaining += refund;
    item.text = line.text;
    item.tokens = tokens;
    item.level = 'line';
    item.status = 'degraded';
    item.note = [item.note, why].filter(Boolean).join('；');
  }
  return refund;
}
