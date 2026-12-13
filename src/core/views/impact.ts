/**
 * 改动影响面：改了第 N 章（正文或细纲）、一张角色卡或一条设定之后，**后文哪几章、哪几份档案可能要跟着动**。
 * 纯读盘、不调模型、不落盘（第 4 / 18 条），外部 agent 的 `impact` 工具用它，编辑器日后也可以直接用这份结构。
 *
 * 认「有关」只看细纲里已经结构化的那几节，不猜正文：
 *
 * | 改的是 | 强信号（伏笔 / 设定 / 状态继承） | 弱信号 |
 * |---|---|---|
 * | 第 N 章 | 同一条线、同一条伏笔的后续事件；「设定」一节点名同一个设定的后续章；第 N 章「状态变更」里那几个人，直到各自下一次变更为止的出场章与那一次变更 | 第 N 章的人后面又出场 |
 * | 角色卡 | 后文细纲「状态变更」写到她的章 | 定稿出场（`buildCastIndex`）、没定稿细纲的计划出场 |
 * | 设定 | 「设定」一节点名并记了新东西的章、连续性事实提到它的章（`loreMentionsIn`） | 只是点名出现 |
 *
 * 结果分两区（外部 agent 只对第一区起草联动修改）：**还没写正文的计划细纲**（可调整）与**已经写了正文的章**（只读核对，
 * 改正文是作者的事）；另列档案水位滞后（角色卡、设定条目整合到的章、全文大纲覆盖到的章不早于 N）与盲区（正文里的隐性提及
 * 只能全文搜）。每组最多 `limit` 条，强信号在前，丢了几条写在 `dropped` 里（第 2 条）。
 *
 * 给 agent 看的提示一律用对象名（`chapter:N`、`character:名`，设计稿 3.4）：档案带上种类与路径，由调用方经 `formatTarget`
 * 换成对象名；这里的文案要点名一个对象时也用同一个 `formatTarget`（workspace 层，views 可以用）。
 */
import { parseStateLines, stateLineIsFor } from '../model/castState';
import { parseContinuityFacts } from '../model/continuity';
import { createLoreLookup, loreMentionsIn, normalizeLoreName } from '../model/loreFile';
import { normalizeName, sanitizeAliases } from '../model/naming';
import { Plot } from '../model/plotFile';
import { freshnessOf, isSynced } from '../model/syncFresh';
import { NovelProject } from '../model/project';
import { threadKey } from '../model/threadFile';
import { Chapter, CharacterCard, LoreEntry } from '../model/types';
import { formatTarget } from '../workspace/target';
import { buildCastIndex, cardLookup } from './cast';
import { buildLoreIndex } from './lore';

/** 认得的目标种类。 */
export type ImpactKind = 'chapter' | 'plot' | 'character' | 'lore';

/** 要查的那一份：种类、工程内相对路径、章号（正文与细纲才有）；`ref` 是调用方给的对象名，报错时用它说话。 */
export interface ImpactTarget {
  kind: ImpactKind;
  relPath: string;
  no?: number;
  ref?: string;
}

/** 一组默认最多几条。 */
export const IMPACT_LIMIT = 30;
/** 盲区那一行最多给几个建议关键词。 */
const KEYWORD_MAX = 12;
/** 说明里引原文最多几个字。 */
const NOTE_CHARS = 40;

/** 可能受影响的一章。 */
export interface ImpactHit {
  no: number;
  title: string;
  /** 正文写了是正文路径，否则是细纲路径。 */
  relPath: string;
  /** `planned`：还没写正文（计划细纲，可调整）；`written`：已经写了正文（只读核对）。 */
  zone: 'planned' | 'written';
  /** 「计划」「已同步」「待同步」「同步后改过」。 */
  state: string;
  /** 有伏笔、设定、状态继承这类强信号。 */
  strong: boolean;
  reasons: string[];
}

/** 一条档案水位滞后或关联档案。`kind` / `name` 是哪一张卡、哪一条设定、还是全文大纲；对象名由调用方按 `relPath` 换算。 */
export interface ImpactArchive {
  kind: 'character' | 'lore' | 'global';
  /** 卡上的名字、条目标题；全文大纲是「全文大纲」。 */
  name: string;
  label: string;
  relPath: string;
  note: string;
}

export interface ImpactGroup<T> {
  items: T[];
  /** 超出 `limit` 没列的条数。 */
  dropped: number;
}

export interface ImpactReport {
  /** `title`：章的标题（细纲上的），角色卡的名字、设定的标题；没有是空串。 */
  target: { kind: ImpactKind; relPath: string; label: string; title: string; no?: number; ref?: string };
  /** 只看这一章之后。 */
  after: number;
  limit: number;
  /** 置顶的告警（旧快照、撞名……）。 */
  warnings: string[];
  /** 「关联：…」一行：这一份牵出了哪些人、线、设定。 */
  links: string[];
  planned: ImpactGroup<ImpactHit>;
  written: ImpactGroup<ImpactHit>;
  archives: ImpactGroup<ImpactArchive>;
  blind: { facts: number; keywords: string[] };
}

/** 一章在这次查询里的样子（细纲 + 正文）。 */
interface Row {
  no: number;
  plot: Plot;
  chapter?: Chapter;
}

/** 一个人：显示名与认他的全部称呼。 */
interface Person {
  label: string;
  names: string[];
  card?: CharacterCard;
}

/**
 * 算影响面。目标认不出（路径上没有这张卡 / 这一条设定、章号缺席）回 `{ error }`，绝不抛（第 1 条）。
 * `after` 缺省：正文与细纲是它自己的章号，角色卡与设定是 0（全书）。
 */
export async function buildImpact(
  project: NovelProject,
  target: ImpactTarget,
  opts: { after?: number; limit?: number } = {}
): Promise<ImpactReport | { error: string }> {
  const limit = Math.max(1, Math.trunc(opts.limit ?? IMPACT_LIMIT));
  const [allPlots, chapters, cards, entries, manifest] = await Promise.all([
    project.listPlots(),
    project.listChapters(),
    project.listCharacters(),
    project.listLore(),
    project.readManifest(),
  ]);
  const written = new Map<number, Chapter>();
  for (const c of chapters) {
    if (c.wordCount > 0 && !written.has(c.order)) {
      written.set(c.order, c);
    }
  }
  const rows: Row[] = project
    .pairPlots(allPlots, chapters)
    .map((plot) => ({ no: plot.no, plot, ...(written.has(plot.no) ? { chapter: written.get(plot.no) } : {}) }));
  const ctx: Ctx = { project, rows, cards, entries, limit, hits: new Map() };

  if (target.kind === 'chapter' || target.kind === 'plot') {
    if (target.no === undefined) {
      return { error: `认不出 ${target.ref ?? target.relPath} 是第几章（文件名要以章号开头）。` };
    }
    return chapterImpact(ctx, target, target.no, opts.after ?? target.no, manifest.globalSummaryThrough);
  }
  if (target.kind === 'character') {
    const card = cards.find((c) => c.relPath === target.relPath);
    if (!card) {
      return { error: `找不到这张角色卡：${target.ref ?? target.relPath}（catalog scope=character 看有哪些）。` };
    }
    return characterImpact(ctx, target, card, opts.after ?? 0, allPlots);
  }
  const entry = entries.find((e) => e.relPath === target.relPath);
  if (!entry) {
    return { error: `找不到这一条设定：${target.ref ?? target.relPath}（catalog scope=lore 看有哪些）。` };
  }
  return loreImpact(ctx, target, entry, opts.after ?? 0, allPlots);
}

interface Ctx {
  project: NovelProject;
  rows: Row[];
  cards: CharacterCard[];
  entries: LoreEntry[];
  limit: number;
  hits: Map<number, ImpactHit>;
}

// ---------------------------------------------------------------- 改了第 N 章

async function chapterImpact(
  ctx: Ctx,
  target: ImpactTarget,
  no: number,
  after: number,
  globalThrough: number | undefined
): Promise<ImpactReport> {
  const self = ctx.rows.find((r) => r.no === no);
  const title = self?.plot.title ?? '';
  const label = `第 ${no} 章${title ? `《${title}》` : ''}`;
  const warnings: string[] = [];
  const archives: ImpactArchive[] = [];
  if (!self) {
    warnings.push(`第 ${no} 章还没有细纲：认不出它牵出了哪些人、线与设定，只能用 search 在后文里搜。`);
    return report(ctx, { ...target, label, title }, after, warnings, [], archives, { facts: 0, keywords: [] });
  }
  const plot = self.plot;
  const synced = !!self.chapter && isSynced(plot.sourceHash, self.chapter);
  if (self.chapter && !synced) {
    warnings.push(
      plot.sourceHash
        ? `⚠ 第 ${no} 章正文同步之后又改过、还没重新同步：下面基于上次同步的旧细纲快照，先 sync chapter=${no} 再查更准。`
        : `⚠ 第 ${no} 章正文还没同步：下面基于写之前的计划细纲，先 sync chapter=${no} 再查更准。`
    );
  } else if (!self.chapter) {
    warnings.push(`第 ${no} 章还没写正文：下面按它的计划细纲算。`);
  }

  const people = peopleOf(plot, ctx.cards);
  const lookup = createLoreLookup(ctx.entries);
  const loreKey = (name: string): string => {
    const entry = lookup.find(name);
    return entry ? `entry:${entry.slug}` : `name:${normalizeLoreName(name)}`;
  };
  const lines = plot.threads ?? [];
  const lineKeys = new Set(lines.filter((l) => l.line).map((l) => threadKey(l.line!)));
  const foreKeys = new Set(lines.filter((l) => l.foreshadowing).map((l) => threadKey(l.foreshadowing!)));
  const loreNames = (plot.lore ?? []).map((l) => l.name);
  const loreKeys = new Set(loreNames.map(loreKey));
  const later = ctx.rows.filter((r) => r.no > no);

  // 状态继承：第 N 章「状态变更」写到的人，直到他下一次变更为止。
  const stateLines = parseStateLines(plot.sections.状态变更);
  const changed = people.filter((p) => stateLines.some((l) => stateLineIsFor(l, p.names)));
  for (const p of changed) {
    for (const r of later) {
      const next = parseStateLines(r.plot.sections.状态变更).filter((l) => stateLineIsFor(l, p.names));
      if (next.length > 0) {
        if (r.no > after) {
          addHit(ctx, r, `「${p.label}」下一次状态变更（以第 ${no} 章之后的处境为起点）：${clip(next.map((l) => l.text).join('；'))}`, true);
        }
        break;
      }
      if (r.no > after && appearsIn(r.plot, p.names)) {
        addHit(ctx, r, `继承「${p.label}」第 ${no} 章之后的处境`, true);
      }
    }
  }

  for (const r of later.filter((x) => x.no > after)) {
    for (const l of r.plot.threads ?? []) {
      if (l.line && lineKeys.has(threadKey(l.line))) {
        addHit(ctx, r, `同线「${l.line}」${l.type}${l.what ? `：${clip(l.what)}` : ''}`, true);
      } else if (l.foreshadowing && foreKeys.has(threadKey(l.foreshadowing))) {
        addHit(ctx, r, `同伏笔〈${l.foreshadowing}〉${l.type}${l.what ? `：${clip(l.what)}` : ''}`, true);
      }
    }
    for (const l of r.plot.lore ?? []) {
      if (loreKeys.has(loreKey(l.name))) {
        addHit(ctx, r, `同设定「${l.name}」${l.note ? `：${clip(l.note)}` : ''}`, true);
      }
    }
    const met = people.filter((p) => appearsIn(r.plot, p.names)).map((p) => p.label);
    if (met.length > 0) {
      addHit(ctx, r, `出场：${met.join('、')}`, false);
    }
  }

  for (const p of people) {
    if (p.card && (p.card.updatedThrough ?? 0) >= no) {
      archives.push({
        kind: 'character',
        name: p.card.name,
        label: `角色卡「${p.card.name}」`,
        relPath: p.card.relPath,
        note: `已读到第 ${p.card.updatedThrough} 章（不早于第 ${no} 章）：卡里可能写着按改动之前算的结论`,
      });
    }
  }
  const seenLore = new Set<string>();
  for (const name of loreNames) {
    const entry = lookup.find(name);
    if (entry && !seenLore.has(entry.slug) && (entry.updatedThrough ?? 0) >= no) {
      seenLore.add(entry.slug);
      archives.push({
        kind: 'lore',
        name: entry.title,
        label: `设定「${entry.title}」`,
        relPath: entry.relPath,
        note: `整合到第 ${entry.updatedThrough} 章（不早于第 ${no} 章）：条目里可能写着按改动之前算的结论`,
      });
    }
  }
  if ((globalThrough ?? 0) >= no) {
    archives.push({
      kind: 'global',
      name: '全文大纲',
      label: '全文大纲',
      relPath: ctx.project.relPath(ctx.project.globalSummaryPath),
      note: `覆盖到第 ${globalThrough} 章（不早于第 ${no} 章）：主线进展可能要跟着改，用 edit 改 global 里对应的段落`,
    });
  }

  const links = [
    people.length > 0 ? `出场：${people.map((p) => p.label).join('、')}` : '',
    changed.length > 0 ? `状态变更：${changed.map((p) => p.label).join('、')}` : '',
    lineKeys.size + foreKeys.size > 0
      ? `叙事线：${[...new Set(lines.map((l) => (l.line ? `「${l.line}」` : `〈${l.foreshadowing}〉`)))].join('、')}`
      : '',
    loreNames.length > 0 ? `设定：${loreNames.join('、')}` : '',
  ].filter(Boolean);
  const keywords = unique([
    ...people.map((p) => p.label),
    ...loreNames,
    ...lines.filter((l) => l.foreshadowing).map((l) => l.foreshadowing!),
  ]);
  const facts = parseContinuityFacts(plot.sections.连续性事实).length;
  return report(ctx, { ...target, label, title }, after, warnings, links, archives, { facts, keywords });
}

// ---------------------------------------------------------------- 改了一张角色卡

async function characterImpact(
  ctx: Ctx,
  target: ImpactTarget,
  card: CharacterCard,
  after: number,
  allPlots: readonly Plot[]
): Promise<ImpactReport> {
  const names = unique([card.name, ...sanitizeAliases(card.aliases, card.name)]);
  const warnings: string[] = [];
  const index = await buildCastIndex(ctx.project, allPlots);
  for (const c of index.conflicts.filter((x) => x.slugs.includes(card.slug))) {
    warnings.push(
      `⚠ 称呼「${c.name}」同时被 ${c.slugs.join('、')} ${c.kind === 'name' ? '当正式名' : '当别名'}：出场统计里有一张是错的，改名、改别名前先理清。`
    );
  }
  const finalized = new Set(index.known.find((m) => m.card?.slug === card.slug)?.plots ?? []);
  for (const r of ctx.rows.filter((x) => x.no > after)) {
    const states = parseStateLines(r.plot.sections.状态变更).filter((l) => stateLineIsFor(l, names));
    if (states.length > 0) {
      addHit(ctx, r, `状态变更：${clip(states.map((l) => l.text).join('；'))}`, true);
    }
    if (finalized.has(r.no)) {
      addHit(ctx, r, '定稿出场', false);
    } else if (!r.plot.sourceHash && appearsIn(r.plot, names)) {
      addHit(ctx, r, '细纲计划出场', false);
    }
  }
  const archives: ImpactArchive[] = [];
  const last = [...finalized].sort((a, b) => b - a)[0];
  const through = card.updatedThrough ?? 0;
  if (last !== undefined && last > through) {
    const fresh = [...finalized].filter((n) => n > through).length;
    archives.push({
      kind: 'character',
      name: card.name,
      label: `角色卡「${card.name}」`,
      relPath: card.relPath,
      note: `${through > 0 ? `只读到第 ${through} 章，之后又` : '还没照同步过的细纲更新过，已'}同步出场 ${fresh} 章（需要的话自己用 write / edit 按小节补 ${formatTarget(ctx.project, card.relPath)}）`,
    });
  }
  archives.push(...mentionedBy(ctx, names, card.relPath));
  const facts = countFacts(ctx.rows, (s) => names.some((n) => n.length >= 2 && s.includes(n)), after);
  return report(
    ctx,
    { ...target, label: `角色卡「${card.name}」`, title: card.name },
    after,
    warnings,
    [`称呼：${names.join('、')}`],
    archives,
    { facts, keywords: names }
  );
}

// ---------------------------------------------------------------- 改了一条设定

async function loreImpact(
  ctx: Ctx,
  target: ImpactTarget,
  entry: LoreEntry,
  after: number,
  allPlots: readonly Plot[]
): Promise<ImpactReport> {
  const lookup = createLoreLookup(ctx.entries);
  const index = await buildLoreIndex(ctx.project, { plots: allPlots, entries: ctx.entries, cards: ctx.cards });
  const others = index.unknown.map((u) => u.name);
  const record = index.known.find((r) => r.entry.slug === entry.slug);
  for (const r of ctx.rows.filter((x) => x.no > after)) {
    for (const l of r.plot.lore ?? []) {
      if (lookup.find(l.name)?.slug === entry.slug) {
        addHit(ctx, r, l.note ? `「设定」一节记了：${clip(l.note)}` : '「设定」一节点名', !!l.note);
      }
    }
    if (r.plot.sourceHash) {
      for (const f of parseContinuityFacts(r.plot.sections.连续性事实)) {
        if (loreMentionsIn(f.statement, ctx.entries, others).has(entry)) {
          addHit(ctx, r, `连续性事实提到：${clip(f.statement)}`, true);
        }
      }
    }
  }
  const archives: ImpactArchive[] = [];
  const pending = record?.pending.length ?? 0;
  if (pending > 0) {
    archives.push({
      kind: 'lore',
      name: entry.title,
      label: `设定「${entry.title}」`,
      relPath: entry.relPath,
      note: `整合到第 ${entry.updatedThrough ?? 0} 章，之后同步过的细纲里还有 ${pending} 条新记录没并进来（需要的话自己用 write / edit 按小节补 ${formatTarget(ctx.project, entry.relPath)}）`,
    });
  }
  const words = unique([entry.title, ...entry.keywords]).filter((w) => w.trim().length >= 2);
  archives.push(...mentionedBy(ctx, words, entry.relPath));
  const facts = countFacts(ctx.rows, (s) => loreMentionsIn(s, ctx.entries, others).has(entry), after);
  return report(
    ctx,
    { ...target, label: `设定「${entry.title}」`, title: entry.title },
    after,
    [],
    [words.length > 0 ? `关键词：${words.join('、')}` : ''].filter(Boolean),
    archives,
    { facts, keywords: words }
  );
}

// ---------------------------------------------------------------- 共用

function report(
  ctx: Ctx,
  target: ImpactReport['target'],
  after: number,
  warnings: string[],
  links: string[],
  archives: ImpactArchive[],
  blind: ImpactReport['blind']
): ImpactReport {
  const all = [...ctx.hits.values()];
  const order = (a: ImpactHit, b: ImpactHit) => Number(b.strong) - Number(a.strong) || a.no - b.no;
  const group = <T>(list: T[]): ImpactGroup<T> => ({ items: list.slice(0, ctx.limit), dropped: Math.max(0, list.length - ctx.limit) });
  return {
    target,
    after,
    limit: ctx.limit,
    warnings,
    links,
    planned: group(all.filter((h) => h.zone === 'planned').sort(order)),
    written: group(all.filter((h) => h.zone === 'written').sort(order)),
    archives: group(archives),
    blind: { facts: blind.facts, keywords: blind.keywords.slice(0, KEYWORD_MAX) },
  };
}

function addHit(ctx: Ctx, row: Row, reason: string, strong: boolean): void {
  let hit = ctx.hits.get(row.no);
  if (!hit) {
    const ch = row.chapter;
    const freshness = ch ? freshnessOf(row.plot.sourceHash, ch) : 'none';
    const state = !ch
      ? '计划'
      : freshness === 'fresh' || freshness === 'minor'
        ? '已同步'
        : freshness === 'stale'
          ? '同步后改过'
          : '待同步';
    hit = {
      no: row.no,
      title: row.plot.title || ch?.title || '',
      relPath: ch ? ch.relPath : row.plot.relPath,
      zone: ch ? 'written' : 'planned',
      state,
      strong: false,
      reasons: [],
    };
    ctx.hits.set(row.no, hit);
  }
  if (!hit.reasons.includes(reason)) {
    hit.reasons.push(reason);
  }
  hit.strong = hit.strong || strong;
}

/** 一章细纲里的人，按角色卡合并称呼（卡上的别名先过泛称过滤，同 `buildCastIndex`）。 */
function peopleOf(plot: Plot, cards: readonly CharacterCard[]): Person[] {
  const find = cardLookup(cards);
  const out = new Map<string, Person>();
  const entries = plot.cast.length > 0 && plot.sourceHash ? plot.cast : plot.characters.map((name) => ({ name, aliases: [] }));
  for (const entry of entries) {
    const card = find(entry);
    const key = card ? `card:${card.slug}` : `name:${normalizeName(entry.name)}`;
    const names = card
      ? [card.name, ...sanitizeAliases(card.aliases, card.name)]
      : [entry.name, ...sanitizeAliases(entry.aliases, entry.name)];
    const had = out.get(key);
    out.set(key, {
      label: card?.name ?? had?.label ?? entry.name,
      names: unique([...(had?.names ?? []), ...names]),
      ...(card ? { card } : {}),
    });
  }
  return [...out.values()];
}

/** 这一章细纲排了这个人（计划出场或定稿出场的名字与别名）。 */
function appearsIn(plot: Plot, names: readonly string[]): boolean {
  const set = new Set(names.map((n) => normalizeName(n)).filter(Boolean));
  return (
    plot.characters.some((n) => set.has(normalizeName(n))) ||
    plot.cast.some((c) => set.has(normalizeName(c.name)) || c.aliases.some((a) => set.has(normalizeName(a))))
  );
}

/** 正文里提到这几个词的其它角色卡与设定条目（人物关系、设定正文里写着它）。 */
function mentionedBy(ctx: Ctx, words: readonly string[], self: string): ImpactArchive[] {
  const keys = words.filter((w) => w.trim().length >= 2);
  const out: ImpactArchive[] = [];
  for (const c of ctx.cards) {
    const hit = c.relPath !== self ? keys.find((k) => c.body.includes(k)) : undefined;
    if (hit) {
      out.push({ kind: 'character', name: c.name, label: `角色卡「${c.name}」`, relPath: c.relPath, note: `正文提到「${hit}」` });
    }
  }
  for (const e of ctx.entries) {
    const hit = e.relPath !== self ? keys.find((k) => e.body.includes(k)) : undefined;
    if (hit) {
      out.push({ kind: 'lore', name: e.title, label: `设定「${e.title}」`, relPath: e.relPath, note: `正文提到「${hit}」` });
    }
  }
  return out;
}

/** 第 `after` 章之后、定稿过的细纲里有几条连续性事实满足 `test`。 */
function countFacts(rows: readonly Row[], test: (statement: string) => boolean, after: number): number {
  let n = 0;
  for (const r of rows) {
    if (r.no > after && r.plot.sourceHash) {
      n += parseContinuityFacts(r.plot.sections.连续性事实).filter((f) => test(f.statement)).length;
    }
  }
  return n;
}

function unique(list: readonly string[]): string[] {
  return [...new Set(list.map((s) => s.trim()).filter(Boolean))];
}

function clip(text: string, max = NOTE_CHARS): string {
  const one = (text ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}
