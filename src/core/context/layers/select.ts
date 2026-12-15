/**
 * 各层共用的挑选口径：挑人、人物此刻处境与断档、设定分档（R0–R2）、提前登场名单，以及几层都要读的那几份数据。
 *
 * `write` / `discuss` 与 `brief` 同一套函数（brief 二期，设计稿 (f)）：从前 `brief` 另写了一遍挑人与设定扫描源，两边各自演进。
 * 一次装配里同一份只算一次（{@link Assembly.share}）。
 */
import { SourcedCastState, sourcedStateOf } from '../../model/castState';
import { takeLast } from '../../model/contextDetail';
import { RankedLore, createLoreLookup, rankLore } from '../../model/loreFile';
import { NotYet, notYetFor } from '../../model/manuscriptCheck';
import { sanitizeAliases } from '../../model/naming';
import { Plot } from '../../model/plotFile';
import { ThreadBook } from '../../model/threadFile';
import { Chapter, CharacterCard, LoreEntry } from '../../model/types';
import { CastIndex, buildCastIndex, cardLookup, stateSourcesOf } from '../../views/cast';
import { LoreIndex, buildLoreIndex } from '../../views/lore';
import type { Assembly } from './assembly';
import { readPrevManuscript } from './focus';
import { continuationTail, isLeadCard, matchesKeywords, renderCharacter } from './render';

/** 挑人时看前几章出场：配方那一档的 `castSummaries`（brief 固定 2）。出场几章以上算高频（给断档）。 */
const FREQUENT_CHAPTERS = 3;
/** 设定 R1 关键词扫描额外看的上一章正文末尾字数（跨章连续的场景里，上一章末尾提到的设定本章多半还在用）。 */
export const PREV_LORE_TAIL_CHARS = 1500;

export const WHY_EXTRA = '你点名';
export const WHY_PLANNED = '本章细纲计划出场';
export const WHY_LEAD = '主角';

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
    const hit = o.ask ? matchesKeywords(o.ask, [card.name, ...card.aliases]) : undefined;
    if (hit) {
      add(card.name, `这一轮的要求里提到「${hit}」`);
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

/** 一个人在本章开始时的处境、断档与卡片水位（只看第 `no` 章之前）。 */
export interface CastNow {
  /** 同步过的细纲优先，没有才退到计划。 */
  best?: SourcedCastState;
  /** 比 `best` 更晚、还没同步的计划里另写的处境。 */
  newerPlan?: SourcedCastState;
  /** 上次出场第几章（同步过的章里）。 */
  last?: number;
  /** 断档几章（只对主角或出场多的人算）。 */
  gap?: number;
  /** 角色卡读到的章不早于本章：卡上可能写着本章之后的事。 */
  watermark?: number;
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
  const watermark = p.card && Number.isFinite(no) && (p.card.updatedThrough ?? 0) >= no ? p.card.updatedThrough : undefined;
  return {
    ...(best ? { best } : {}),
    ...(newerPlan ? { newerPlan } : {}),
    ...(last !== undefined ? { last } : {}),
    ...(frequent && member?.gap !== undefined ? { gap: member.gap } : {}),
    ...(watermark !== undefined ? { watermark } : {}),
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

/** 每个人的处境与断档：只看本章之前（出场统计 `beforeNo`、处境 `sourcedStateOf(…, no)`）。 */
export function castNowsOf(a: Assembly): Promise<Map<CastPick, CastNow>> {
  return a.share('castNow', async () => {
    const [people, { all, chapters }] = await Promise.all([castOf(a), plotsOf(a)]);
    const index = await buildCastIndex(a.project, all, { beforeNo: a.focus.no, cards: a.cards });
    const sources = stateSourcesOf(a.project, all, chapters);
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
    const [{ entries, index }, people, prev, soFar] = await Promise.all([loreIndexOf(a), castOf(a), prevLoreTail(a), soFarTail(a)]);
    const onStage = people.filter(
      (p): p is CastPick & { card: CharacterCard } => !!p.card && p.why.some((w) => w === WHY_PLANNED || w === WHY_EXTRA)
    );
    const named = a.focus.plot?.lore ?? [];
    return rankLore(entries, {
      named,
      haystacks: [
        ...(a.request.ask.trim() ? [{ text: a.request.ask, where: '这一轮的要求' }] : []),
        { text: plotTextOf(a.focus.plot), where: '本章细纲' },
        ...onStage.map((p) => ({ text: renderCharacter(p.card, false, false), where: `${p.card.name}的角色卡` })),
        ...(prev ? [{ text: prev, where: '上一章正文末尾' }] : []),
        ...(soFar ? [{ text: soFar, where: '本章已写的末尾' }] : []),
      ],
      names: [...index.unknown.map((u) => u.name), ...named.map((l) => l.name)],
    });
  });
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
