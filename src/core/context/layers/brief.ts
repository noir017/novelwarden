/**
 * 写前简报（`brief` 配方）那一份：交给外部 agent 的是一节一节的 Markdown，按字数公平装箱（`pack.ts`），所以这里的层
 * **只交候选**（{@link Assembly.offer}：一条几档形态，正文就是最终渲染的那一段，字数才算得准），不自己扣预算。
 *
 * 挑什么与 `write` 同一套（`select.ts`）：挑人、处境与断档、设定分档与扫描源、提前登场名单、叙事线。这里只管 `brief` 的样子：
 * 内联的 Markdown 标题下移两级（{@link demoteHeadings}）、人物一行写明理由 / 处境 / 断档 / 底稿提醒、设定带本章说明与底稿提醒、
 * 没内容的块说一句「没有」（块总要占个位，读的人才知道查过了）。
 *
 * `onstage` / `facts` / `threadAlerts` 三层是通用的（逐层扣的配方里交候选当场挑档），只是现在只有 `brief` 配方用：
 * 单次出稿的模型看到断线 / 逾期容易硬塞细纲没写的线，「本章不出场」由系统提示点名，前情用定稿原文片段（`evidence`）。
 */
import { describeSourcedState, stateClausesBetween, stateLineIsFor } from '../../model/castState';
import { takeLast } from '../../model/contextDetail';
import { evidenceStands, locateEvidence, parseContinuityFacts } from '../../model/continuity';
import { loreBrief, createLoreLookup } from '../../model/loreFile';
import { plotLabel } from '../../model/pipeline';
import { freshnessOf, isSynced } from '../../model/syncFresh';
import {
  ThreadFileBase,
  ThreadBook,
  asOf,
  describeChapterRuns,
  foreshadowingOf,
  isClosed,
  isForeshadowClosed,
  plannedFor,
  seedText,
  threadKey,
  threadPlanSpan,
  threadStateAt,
  threadStatus,
} from '../../model/threadFile';
import { STORY_TIME_LABEL, timeContextText } from '../../model/timelineFile';
import { LoreEntry } from '../../model/types';
import { LayerSpec } from '../types';
import type { Assembly, LayerFn } from './assembly';
import { ChapterText, readChapterText } from './focus';
import { demoteHeadings, outlineOf, plotPrevVariants, renderCharacter, renderLoreFull, renderLoreLine, squeeze, tailByChars } from './render';
import { describeBaseThrough, describeSliceCut } from '../../model/slice';
import { createLexIndex } from '../../model/lexSearch';
import {
  LEX_MIN_TERMS,
  WHY_EXTRA,
  WHY_LEAD,
  WHY_PLANNED,
  CAST_WEIGHT_ORDER,
  cardSliceOf,
  castNowsOf,
  castOf,
  castWeightOf,
  collapsePlotPrev,
  hiddenTruthsOf,
  linkedLoreOf,
  loreIndexOf,
  loreSliceOf,
  notYetOf,
  plotQueryOf,
  plotsOf,
  rankedLoreOf,
  recentLoreOf,
  relatedLoreOf,
  stateSourcesIn,
  threadBookOf,
} from './select';

/** 一行里引的处境、原文最多几个字。 */
const STATE_CHARS = 120;
const EVIDENCE_CHARS = 160;
/** 「按设计只给处境一行」那句说明里最多点几个名字，多了说「等」（总数照写）。 */
const CAPPED_NAMES = 5;
/** 独立预算只剩这么点时，更早的章整章不附（附几十个字没用）。 */
const PREV_MIN_CHARS = 200;
/** 词法检索兜底：相关设定最多补几条、「更早·相关」的连续性事实最多补几条（都受各自那一块的预算管）。 */
export const LORE_RELATED = 3;
export const FACTS_RELATED = 5;
/** 「更早·相关」的标记：按设计窗口之外、按本章细纲与出场人名检索补列的连续性事实。 */
export const FACTS_RELATED_TAG = '〔更早·相关〕';
/** 一条旧事实后面最多接几句后来的变化、一句最多几个字：预算紧时事实这一块只分得到几百字，长了就一条都放不下。 */
export const FOLLOW_UP_MAX = 2;
const FOLLOW_UP_CHARS = 50;
/** 没有连续性事实的章最多分几段列（连着的算一段）。 */
const GAP_RUNS = 6;

type Spec = LayerSpec;

/** 一条只有一档的候选。 */
function plain(a: Assembly, spec: Spec, item: { id: string; kind: Parameters<Assembly['offer']>[0]['kind']; label: string; source?: string; text: string; note?: string; packOrder?: number; meta?: Parameters<Assembly['offer']>[0]['meta'] }): void {
  const { text, ...rest } = item;
  a.offer({ ...rest, priority: spec.priority, variants: [{ level: 'full', text }] });
}

// ---------------------------------------------------------------- 文风 / 全局要求 / 本章与前后细纲

/**
 * 整块一条（文风指南、全局要求、本章细纲）。`outline` 时另交一档精简版（{@link outlineOf}：各节标题加首句）：文风指南、全局要求
 * 放不下整份时降到它，而不是整块丢（「省略」照实写降级）。本章细纲不交：那是任务本身，0 级先扣。
 */
export function briefWhole(
  a: Assembly,
  spec: Spec,
  item: { id: string; kind: 'style' | 'guidance' | 'plot'; label: string; source?: string; text: string; note?: string },
  outline = false
): void {
  const { text, ...rest } = item;
  const full = demoteHeadings(text.trim());
  const brief = outline ? demoteHeadings(outlineOf(text.trim())) : full;
  a.offer({
    ...rest,
    priority: spec.priority,
    variants: [{ level: 'full', text: full }, ...(brief.length < full.length ? [{ level: 'essential' as const, text: brief }] : [])],
  });
}

/**
 * 前几章细纲：梗概 + 关键事件 → 一行梗概两档（公平装箱放不下先降档，不整章丢），标「计划」「已同步」「同步后改过」。人物处境由
 * 「相关人物」现算，这里不列状态变更。这一章的正文全文也附上了时，前文正文那一层把它收成一行梗概（`collapsePlotPrev`）。
 */
export async function briefPlotPrev(a: Assembly, spec: Spec): Promise<void> {
  for (const { plot, chapter } of a.focus.prevPlots) {
    if (!plot) {
      continue;
    }
    const tag = !plot.sourceHash ? '计划' : chapter && freshnessOf(plot.sourceHash, chapter) === 'stale' ? '同步后改过' : '已同步';
    const item = a.offer({
      id: `plot:${plot.relPath}`,
      kind: 'plotSummary',
      priority: spec.priority,
      label: `${plotLabel(plot.no, plot.title)} · 细纲（上文）`,
      source: plot.relPath,
      variants: plotPrevVariants(plot, tag),
    });
    a.scratch.plotPrev.set(plot.no, item);
  }
}

/** 后几章关键事件边界：一章一条（放不下整行丢）。 */
export function briefPlotAhead(a: Assembly, spec: Spec, lines: readonly string[]): void {
  a.focus.aheadPlots.forEach((ref, k) => {
    plain(a, spec, { id: `plotAhead:${ref.no}`, kind: 'boundary', label: `第 ${ref.no} 章 · 细纲（边界）`, source: ref.plot?.relPath, text: lines[k] });
  });
}

// ---------------------------------------------------------------- 人物

/**
 * 相关人物：按章切好的角色卡三档（整张 → 要点 → 只剩处境一行；model/slice.ts：第 N 章之前的变化应用进底稿，没揭开的暗设不带），
 * 写明为什么带、处境取自哪一章（同步过的优先，之后没同步的计划另列）、上次出场与断档、底稿含到本章或更晚时的提醒（`baseThrough`）。
 * 按切片没带的（第 N 章及之后的变化、底稿里写着后文章号的行）合成一条写进「省略」（第 2 条，`design:`；暗设只带揭开过的写在块标题里）。
 * 没卡的人只有处境一行。
 *
 * 分主次（{@link castWeightOf}）：你点名的与主角排最前、最先升整卡；本章细纲计划出场的其次，整卡或要点；只因前几章出场带上的
 * 排最后、只交处境一行（卡列进「相关对象」，按设计没给整卡写进「省略」，`supplement:` 条目：卡找得到，压成一行时不占位）。从前块内按挑中顺序均匀降档，十几个人挤的时候主角也只剩要点。
 *
 * 整张、要点两档里处境另起「此刻处境」一节（与 `write` 同一个标题），不接在卡的最后一节后面——那常是「人物关系」列表，
 * 处境一行接上去读起来像关系的最后一条。
 */
export async function briefCharacters(a: Assembly, spec: Spec): Promise<void> {
  const [picked, nows, later] = await Promise.all([castOf(a), castNowsOf(a), notYetOf(a)]);
  const laterNames = new Set(later.map((x) => x.name));
  const planned = (a.focus.plot?.characters.length ?? 0) > 0;
  const weights = new Map(picked.map((p) => [p, castWeightOf(p, planned)]));
  const people = [...picked].sort((x, y) => CAST_WEIGHT_ORDER[weights.get(x)!] - CAST_WEIGHT_ORDER[weights.get(y)!]);
  const capped: string[] = [];
  const cuts: string[] = [];
  for (const p of people) {
    const now = nows.get(p)!;
    const weight = weights.get(p)!;
    const slice = p.card ? await cardSliceOf(a, p.card) : undefined;
    const seen = !now.seen
      ? p.card
        ? '前文同步过的章里没出过场'
        : '没有角色卡，前文同步过的章里也没出过场（本章新登场？）'
      : `上次出场第 ${now.last} 章${now.gap !== undefined ? `（断档 ${now.gap} 章）` : ''}`;
    const state = now.best ? squeeze(describeSourcedState(now.best), STATE_CHARS) : '处境：前文细纲「状态变更」没写到';
    const extra = [
      now.newerPlan ? `第 ${now.newerPlan.chapter} 章计划（未同步）另写：${squeeze(now.newerPlan.text, STATE_CHARS / 2)}` : '',
      slice ? describeBaseThrough(slice, a.focus.no) : '',
    ].filter(Boolean);
    const why = `〔${p.why.join('；')}〕${state}。${seen}`;
    const stateLine = `- ${p.label}${why}${extra.length > 0 ? `\n  ${extra.join('；')}` : ''}`;
    const meta = {
      ...(p.names.some((n) => laterNames.has(n)) ? { later: true } : {}),
      ...(slice?.baseThrough !== undefined ? { baseThrough: slice.baseThrough } : {}),
    };
    if (!p.card || !slice) {
      a.offer({ id: `castName:${p.label}`, kind: 'character', priority: spec.priority, label: `角色 · ${p.label}`, meta, variants: [{ level: 'state', text: stateLine }] });
      continue;
    }
    const base = { id: `character:${p.card.slug}`, kind: 'character' as const, priority: spec.priority, label: `角色 · ${p.card.name}`, source: p.card.relPath, meta };
    if (weight === 'background') {
      capped.push(p.card.name);
      a.offer({ ...base, variants: [{ level: 'state', text: stateLine }] });
      continue;
    }
    // 暗设与变化按章切（第 27 条）：brief 交给写正文的 agent，和 write 同一份切片。
    const cut = describeSliceCut(slice, a.focus.no, { hidden: false });
    if (cut) {
      cuts.push(`${p.card.name}（${cut}）`);
    }
    const nowText = [why, ...extra].join('\n');
    const full = demoteHeadings(renderCharacter(p.card, false, slice, nowText));
    const essential = demoteHeadings(renderCharacter(p.card, true, slice, nowText));
    a.offer({
      ...base,
      ...(weight === 'core' ? { core: true } : {}),
      variants: [
        { level: 'full', text: full },
        ...(essential !== full ? [{ level: 'essential' as const, text: essential }] : []),
        { level: 'state', text: stateLine },
      ],
    });
  }
  if (capped.length > 0) {
    a.reject(
      { id: 'supplement:characters', kind: 'character', priority: spec.priority, label: '相关人物', text: '' },
      'excluded',
      `相关人物按设计只给处境一行：只因前几章出场带上的 ${capped.length} 人（${capped.slice(0, CAPPED_NAMES).join('、')}${capped.length > CAPPED_NAMES ? ' 等' : ''}）；` +
        '要看整卡用 characters 点名，或 read character:名'
    );
  }
  if (cuts.length > 0) {
    a.reject(
      { id: 'design:characters', kind: 'character', priority: spec.priority, label: '相关人物', text: '' },
      'excluded',
      `相关人物按章切片没带：${cuts.join('；')}；要看全量用 read character:名（写正文以简报为准）`
    );
  }
  if (people.length === 0) {
    plain(a, spec, {
      id: 'character:none',
      kind: 'character',
      label: '相关人物',
      text: '（本章细纲没排人、前两章也没人出场，又没有标「主角」的卡：用 characters 参数点名）',
    });
  }
}

/** 后文才首次登场、本章不该露脸的人（`notYetFor`，全书往后看；与 `check` 查正文同一份名单）。 */
export const onstage: LayerFn = async (a, spec) => {
  if (!Number.isFinite(a.focus.no)) {
    return;
  }
  const list = await notYetOf(a);
  for (const x of list) {
    plain(a, spec, { id: `onstage:${x.name}`, kind: 'onstage', label: x.name, text: `- ${x.name}（第 ${x.no} 章才登场）` });
  }
  if (list.length === 0) {
    plain(a, spec, { id: 'onstage:none', kind: 'onstage', label: '禁止提前登场', text: '（没有）' });
  }
};

// ---------------------------------------------------------------- 设定

/**
 * 相关设定：常驻置顶；细纲点名的按细纲顺序（还没有条目的也在这里说一句）；再是关键词命中的——这三档整条（按章切好的正文 + 水位之后的
 * 新事实尾巴，model/slice.ts）放不下降一句话；再是近几章定稿出现过的，一句话；最后补两档一句话：点名与命中的条目明面里提到的别的条目（一层连带，
 * `linkedLoreOf`），与字面没提到、按本章细纲词法检索相关的前 {@link LORE_RELATED} 条（`relatedLoreOf`）。补的这两档写进「省略」
 * 说明是怎么来的（第 2 条；`supplement:` 条目，不是截断，压成一行的「省略」里不出）。暗设不出，也不拿暗设里的词去连带或检索。
 */
export async function briefLore(a: Assembly, spec: Spec): Promise<void> {
  const [{ entries, index }, ranked, recent] = await Promise.all([loreIndexOf(a), rankedLoreOf(a), recentLoreOf(a)]);
  const no = a.focus.no;
  const records = new Map(index.known.map((r) => [r.entry.slug, r]));
  const lookup = createLoreLookup(entries);
  const cuts: string[] = [];
  const offerRanked = async (r: (typeof ranked)[number]): Promise<void> => {
    const { entry } = r;
    const tags = [
      r.rank === 'always' ? '常驻底盘' : '',
      r.line?.note ? `本章：${r.line.note}` : '',
      r.rank === 'mentioned' ? `${r.where ?? '上下文'}提到「${r.hit}」` : '',
    ].filter(Boolean);
    const slice = await loreSliceOf(a, entry);
    const spoiler = describeBaseThrough(slice, no);
    const cut = describeSliceCut(slice, no, { hidden: false });
    if (cut) {
      cuts.push(`${entry.title}（${cut}）`);
    }
    const rec = records.get(entry.slug);
    const tail = rec ? takeLast(rec.pending.filter((f) => f.no < no), a.limits.loreTail) : [];
    const full = [demoteHeadings(renderLoreFull(entry, slice, tail)), tags.length > 0 ? `（${tags.join('｜')}）` : '', spoiler].filter(Boolean).join('\n');
    const line = `- ${entry.title}${entry.category ? `〔${entry.category}〕` : ''}：${loreBrief(entry) || '（条目只有标题）'}${tags.map((t) => `｜${t}`).join('')}${spoiler ? `\n  ${spoiler}` : ''}`;
    a.offer({
      id: `lore:${entry.slug}`,
      kind: 'lore',
      priority: spec.priority,
      label: `设定 · ${entry.title}`,
      source: entry.relPath,
      meta: { ranked: true },
      variants: [
        { level: 'full', text: full },
        { level: 'line', text: line },
      ],
    });
  };
  let count = 0;
  for (const r of ranked.filter((x) => x.rank === 'always')) {
    await offerRanked(r);
    count++;
  }
  for (const line of a.focus.plot?.lore ?? []) {
    const entry = lookup.find(line.name);
    if (!entry) {
      const name = `${line.name}${line.category ? `〔${line.category}〕` : ''}`;
      plain(a, spec, {
        id: `loreUnfiled:${line.name}`,
        kind: 'lore',
        label: `设定 · ${line.name}`,
        meta: { unfiled: name },
        text: `- ${name}：还没有条目${line.note ? `｜本章：${line.note}` : ''}`,
      });
      count++;
      continue;
    }
    const r = ranked.find((x) => x.entry.slug === entry.slug);
    if (r?.rank === 'named' && r.line === line) {
      await offerRanked(r);
      count++;
    }
  }
  for (const r of ranked.filter((x) => x.rank === 'mentioned')) {
    await offerRanked(r);
    count++;
  }
  const taken = new Set(ranked.map((r) => r.entry.slug));
  const offerLine = async (entry: LoreEntry, why: string): Promise<void> => {
    const spoiler = describeBaseThrough(await loreSliceOf(a, entry), no);
    taken.add(entry.slug);
    plain(a, spec, {
      id: `lore:${entry.slug}`,
      kind: 'lore',
      label: `设定 · ${entry.title}`,
      source: entry.relPath,
      text: `${renderLoreLine(entry)}｜${why}${spoiler ? `\n  ${spoiler}` : ''}`,
    });
    count++;
  };
  for (const { entry, no: at } of recent) {
    if (!taken.has(entry.slug)) {
      await offerLine(entry, `第 ${at} 章出现过`);
    }
  }
  // 连带与词法兜底排在最后：一块里排在前面的先保，预算紧时先丢新补的这两档，原有几档不受影响。
  const linked: string[] = [];
  for (const { entry, via, hit } of await linkedLoreOf(a)) {
    if (!taken.has(entry.slug)) {
      await offerLine(entry, `由「${via.title}」连带（它提到「${hit}」）`);
      linked.push(`${entry.title}（「${via.title}」提到「${hit}」）`);
    }
  }
  const related: string[] = [];
  for (const { entry, phrases } of await relatedLoreOf(a, taken, LORE_RELATED)) {
    const words = phrases.slice(0, 3).map((p) => squeeze(p, 12)).join('、');
    await offerLine(entry, `字面没提到，与本章细纲相关（${words}）`);
    related.push(entry.title);
  }
  if (linked.length > 0 || related.length > 0) {
    a.reject(
      { id: 'supplement:lore', kind: 'lore', priority: spec.priority, label: '相关设定', text: '' },
      'excluded',
      `相关设定按设计补列了一句话档：${[
        linked.length > 0 ? `连带带出（已带条目的明面里提到，只扩一层）${linked.join('、')}` : '',
        related.length > 0 ? `检索补列（字面没提到、与本章细纲相关，至多 ${LORE_RELATED} 条）${related.join('、')}` : '',
      ]
        .filter(Boolean)
        .join('；')}`
    );
  }
  if (cuts.length > 0) {
    a.reject(
      { id: 'design:lore', kind: 'lore', priority: spec.priority, label: '相关设定', text: '' },
      'excluded',
      `相关设定按章切片没带：${cuts.join('；')}；要看全量用 read lore:名（写正文以简报为准）`
    );
  }
  if (count === 0) {
    plain(a, spec, {
      id: 'lore:none',
      kind: 'lore',
      label: '相关设定',
      text:
        a.focus.plot?.lore === undefined
          ? '（本章细纲没有「设定」一节，细纲、出场角色卡与上一章末尾也没提到已有条目）'
          : '（本章细纲没点名设定，也没提到已有条目）',
    });
  }
}

// ---------------------------------------------------------------- 连续性事实

/**
 * 近期连续性事实（`finalizedFacts(N)`，只有第 N 章之前定稿过的章）：近 `factsAll` 章全列，再往前 `factsByCast` 章只列提到本章角色的；
 * 其余（窗口里与本章角色无关的、更早的）按本章细纲加出场人名做查询、BM25 排名（`model/lexSearch.ts`），取前 {@link FACTS_RELATED} 条
 * 排在最后、标「更早·相关」，同受这一块的预算封顶管。`factsEvidence` 时每条回正文取原文段落。还是没列的记一条 excluded 说明，不算截断。
 *
 * **预算紧时两头都留**：这一块常常只分得到几百字，从近到远装的话，最近一两章的流水就占满了，早先的转折（第 19 章当众说明了来历）
 * 一条都进不来——而上一章的正文本来就附在简报里。所以装箱时（`packOrder`）近 `factsAll` 章的与早期里和本章细纲相关的
 * （{@link rankFacts}）一条隔一条占位，相关的在前；剩下的早期事实排最后。显示仍按 近 → 远 → 更早·相关 分组。
 *
 * **旧事实不能单独摆着**（第 9 章写着要教练接管，第 19 章已经单飞）：
 *
 * - 近 `factsAll` 章以前的事实，后面接上它之后「状态变更」里讲同一件事的那几句（{@link followUpOf}，标「后来」），写在同一条里——预算再紧
 *   也不会只剩旧的。前面十章里的只在之后有缺口时才接：章章都有事实的书，后来的变化本来就列着；
 * - 每条事实都回正文核一遍原句，找不到的标「待核」：改过剧情又直接标同步的章，旧事实会跟着重新算数；
 * - 开头一行说清哪些章同步过却没有连续性事实（{@link factGaps}）：不调模型标同步的章没人补交就是空的，不说的话读的人会以为那几章没变化。
 *
 * 为什么补「更早·相关」：按人名筛只看近 13 章，几百章的书里最容易写错的那批事实（ConStory-Bench：多在全书 15–30% 处立下、
 * 40–60% 处被写错）一条都进不来；按人名子串筛又漏掉写成代词、称呼的事实。与 `evidence` 层口径不同（那边是原文片段、按有正文的章
 * 计数、跳过没同步的章），所以另立一层。
 */
export const facts: LayerFn = async (a, spec) => {
  const no = a.focus.no;
  if (!Number.isFinite(no)) {
    return;
  }
  const [all, people, { chapters }] = await Promise.all([a.project.finalizedFacts(no), castOf(a), plotsOf(a)]);
  const names = [...new Set(people.flatMap((p) => p.names))].filter((n) => n.trim().length >= 2);
  const recentFrom = no - a.limits.factsAll;
  const earlierFrom = recentFrom - a.limits.factsByCast;
  type Fact = { ch: (typeof all)[number]; k: number };
  const listed: Fact[] = [];
  const rest: (Fact & { older: boolean })[] = [];
  for (const ch of [...all].reverse()) {
    ch.facts.forEach((f, k) => {
      if (ch.no >= recentFrom || (ch.no >= earlierFrom && names.some((n) => f.statement.includes(n)))) {
        listed.push({ ch, k });
      } else {
        rest.push({ ch, k, older: ch.no < earlierFrom });
      }
    });
  }
  const early = listed.filter((x) => x.ch.no < recentFrom);
  const recent = listed.filter((x) => x.ch.no >= recentFrom);
  const older = new Set<Fact>(rest);
  const ranked = rankFacts(a, people, [...early, ...rest]);
  const related = ranked.filter((x) => older.has(x)).slice(0, FACTS_RELATED) as typeof rest;
  const relevant = ranked.filter((x) => !older.has(x) || related.includes(x as (typeof rest)[number]));
  const order = new Map<Fact, number>([...relevant.map((x, i) => [x, 2 * i + 1] as const), ...recent.map((x, i) => [x, 2 * i + 2] as const)]);
  const gaps = await factGaps(a);
  if (gaps.length > 0) {
    plain(a, spec, {
      id: 'fact:gap',
      kind: 'fact',
      label: '没有连续性事实的章',
      text: `- 〔缺口〕${describeChapterRuns(gaps, GAP_RUNS)}已同步但没有连续性事实，不等于没变化：用到的旧事先 search kinds=chapter to=${no - 1}`,
    });
  }
  const bodies = new Map<number, Promise<string>>();
  const bodyOf = (chNo: number): Promise<string> => {
    if (!bodies.has(chNo)) {
      const chapter = chapters.find((c) => c.order === chNo && c.wordCount > 0);
      bodies.set(chNo, chapter ? a.project.readChapterText(chapter).catch(() => '') : Promise.resolve(''));
    }
    return bodies.get(chNo)!;
  };
  const sources = (await stateSourcesIn(a)).filter((x) => x.synced);
  for (const x of [...listed, ...related]) {
    const { ch, k } = x;
    const tag = older.has(x) ? FACTS_RELATED_TAG : '';
    const f = ch.facts[k];
    const body = f.evidence ? await bodyOf(ch.no) : '';
    let line = `- ${tag}第 ${ch.no} 章：${f.statement}`;
    if (f.evidence && !evidenceStands(body, f.evidence)) {
      line += `〔待核：原句已不在第 ${ch.no} 章正文里〕`;
    }
    if (tag || (ch.no < recentFrom && gaps.some((n) => n > ch.no))) {
      line += followUpOf(f.statement, ch.no, no, people, sources);
    }
    if (a.limits.factsEvidence) {
      const passage = f.evidence ? locateEvidence(body, [f.evidence]).passages[0] : undefined;
      line += `\n  原文：${passage ? squeeze(passage, EVIDENCE_CHARS) : f.evidence ? '（正文里找不到这句证据，以正文为准）' : '（这条没附原句）'}`;
    }
    plain(a, spec, {
      id: `fact:${ch.no}:${k}`,
      kind: 'fact',
      label: `${plotLabel(ch.no, ch.title)} · 连续性事实`,
      source: ch.relPath,
      text: line,
      packOrder: order.get(x) ?? Number.MAX_SAFE_INTEGER,
    });
  }
  if (listed.length + related.length === 0) {
    plain(a, spec, { id: 'fact:none', kind: 'fact', label: '近期连续性事实', text: '（前面没有同步过、带连续性事实的章）' });
  }
  const picked = new Set(related);
  const unrelated = rest.filter((x) => !x.older && !picked.has(x)).length;
  const farther = rest.filter((x) => x.older && !picked.has(x)).length;
  const notes = [
    unrelated > 0 ? `第 ${Math.max(1, earlierFrom)}–${recentFrom - 1} 章里与本章角色无关的 ${unrelated} 条` : '',
    farther > 0 ? `第 ${earlierFrom - 1} 章及更早的 ${farther} 条` : '',
  ].filter(Boolean);
  const relatedNote = related.length > 0 ? `另按本章细纲与出场人名检索、补列了 ${related.length} 条「更早·相关」` : '';
  if (notes.length > 0) {
    a.reject(
      { id: 'design:facts', kind: 'fact', priority: spec.priority, label: '近期连续性事实', text: '' },
      'excluded',
      `连续性事实按设计没列：${notes.join('；')}（${relatedNote ? `${relatedNote}；` : ''}要查用 search to=${no - 1}，或 read plot:N#连续性事实）`
    );
  } else if (relatedNote) {
    a.reject({ id: 'supplement:facts', kind: 'fact', priority: spec.priority, label: '近期连续性事实', text: '' }, 'excluded', `连续性事实${relatedNote}`);
  }
};

/** 本章之前同步过（只有微改的也算）、却一条连续性事实都没有的章。 */
async function factGaps(a: Assembly): Promise<number[]> {
  const { chapters, paired } = await plotsOf(a);
  const plots = new Map(paired.map((p) => [p.no, p]));
  return chapters
    .filter((c) => c.order < a.focus.no && c.wordCount > 0)
    .filter((c) => {
      const plot = plots.get(c.order);
      return !!plot && isSynced(plot.sourceHash, c) && parseContinuityFacts(plot.sections.连续性事实).length === 0;
    })
    .map((c) => c.order);
}

/**
 * 一条旧事实（第 `since` 章）之后、本章（第 `no` 章）之前，「状态变更」里讲同一件事的那几句，拼成接在它后面的「〔后来〕…」。
 *
 * 只看同步过的细纲。事实提到本章的人时只看写他们的行，没提到人的（地点、物件）全看、门槛高一档。按句做词法检索（人名去掉再比：谁都提到主角，
 * 不说明讲的是一件事；哪些词有区分度在所有人的句子里算，只在他的几句里算，讲得最多的那件事反而成了常见词），取前 {@link FOLLOW_UP_MAX} 句、按章号排。最近一次的处境不在这里补——「相关人物」已经写着。一句都没找到时照实说：
 * 换了说法的转折（「单飞」对「教练接管」）词法认不出，不能让人当成没变。
 */
function followUpOf(
  statement: string,
  since: number,
  no: number,
  people: readonly { names: string[] }[],
  sources: Parameters<typeof stateClausesBetween>[0]
): string {
  const about = people.map((p) => p.names.filter((n) => n.trim().length >= 2)).filter((names) => names.some((n) => statement.includes(n)));
  const clauses = stateClausesBetween(sources, since, no);
  const theirs = (c: (typeof clauses)[number]): boolean => about.length === 0 || about.some((names) => stateLineIsFor(c, names));
  if (!clauses.some(theirs)) {
    return '';
  }
  const names = people.flatMap((p) => p.names).filter((n) => n.trim().length >= 2);
  const query = names.sort((x, y) => y.length - x.length).reduce((text, n) => text.split(n).join('，'), statement);
  const hits = createLexIndex(clauses.map((c, i) => ({ id: String(i), text: c.text })))
    .search(query, { minTerms: about.length > 0 ? LEX_MIN_TERMS : LEX_MIN_TERMS + 1 })
    .map((h) => Number(h.id))
    .filter((i) => theirs(clauses[i]))
    .slice(0, FOLLOW_UP_MAX)
    .sort((x, y) => x - y);
  return hits.length > 0
    ? `〔后来〕${hits.map((i) => `第 ${clauses[i].chapter} 章${clauses[i].name ? ` ${clauses[i].name}` : ''}：${squeeze(clauses[i].text, FOLLOW_UP_CHARS)}`).join('；')}`
    : '〔后来有没有变没查到，用之前查正文〕';
}

/**
 * 早期事实按与本章的相关程度排名：拿本章细纲（去掉连续性事实，`plotQueryOf`）加本章出场的人（计划出场、点名的与主角，连同别名）
 * 做查询，BM25 从高到低，不相关的不在结果里（都在第 N 章之前）。按设计没列的取前 {@link FACTS_RELATED} 条补成「更早·相关」，
 * 已经列着的靠它决定装箱先后。没有本章细纲时不查（光凭人名检索出来的就是那个人的随便几条）。同分按章号从近到远。
 */
function rankFacts<T extends { ch: { no: number; facts: { statement: string }[] }; k: number }>(
  a: Assembly,
  people: readonly { names: string[]; why: string[] }[],
  rest: readonly T[]
): T[] {
  const plotQuery = plotQueryOf(a.focus.plot);
  if (rest.length === 0 || !plotQuery.trim()) {
    return [];
  }
  const onStage = people.filter((p) => p.why.some((w) => w === WHY_PLANNED || w === WHY_EXTRA || w === WHY_LEAD));
  const query = [plotQuery, ...onStage.flatMap((p) => p.names)].join('\n');
  const key = (x: { ch: { no: number }; k: number }) => `${x.ch.no}:${x.k}`;
  const pool = new Map(rest.map((x) => [key(x), x]));
  const docs = [...pool.values()].map((x) => ({ id: key(x), text: x.ch.facts[x.k].statement }));
  return createLexIndex(docs)
    .search(query, { minTerms: LEX_MIN_TERMS })
    .map((h) => pool.get(h.id)!);
}

// ---------------------------------------------------------------- 故事时间

/** 故事时间：按写到这一章时现算；第 1 章或之前没记时间时给 `config.md` 的历法与起点。 */
export async function briefStoryTime(a: Assembly, spec: Spec): Promise<void> {
  const no = a.focus.no;
  const tl = (await threadBookOf(a)).timeline;
  const ctx = tl?.exists ? timeContextText(tl, no, 'write') : undefined;
  const lines = ctx ? ctx.split('\n').filter(Boolean) : [];
  if (no === 1 || !ctx) {
    const calendar = a.book.calendar?.trim() || '简单历（缺省）';
    const start = a.book.storyStart?.trim();
    lines.push(`历法：${calendar}；故事起点（第 1 章那天）：${start || '没写'}（在 config 的 frontmatter 里）`);
    if (no > 1) {
      lines.push('前面各章细纲还没记「故事时间」：本章的时间按「时间地点」一节与前文正文自己接。');
    }
  }
  lines.forEach((text, k) => plain(a, spec, { id: `timeline:${k}`, kind: 'thread', label: STORY_TIME_LABEL, source: tl?.relPath, text }));
}

// ---------------------------------------------------------------- 叙事线告警

/** 计划事件挂在哪条线上：写了线名找那条线，没写是未归线的那一份。 */
function threadFileOf(book: ThreadBook, line: string | undefined): ThreadFileBase | undefined {
  return line ? book.threads.find((t) => threadKey(t.name) === threadKey(line)) : book.unfiled;
}

/** 伏笔最早埋在第几章（第 `no` 章之前实际发生的「埋」，计划的不算）；没埋过是 undefined。 */
function plantChapterOf(file: ThreadFileBase, foreshadowing: string, no: number): number | undefined {
  const key = threadKey(foreshadowing);
  const chapters = file.events
    .filter((e) => !e.planned && e.chapter < no && e.type === '埋' && e.foreshadowing && threadKey(e.foreshadowing) === key)
    .map((e) => e.chapter);
  return chapters.length > 0 ? Math.min(...chapters) : undefined;
}

/**
 * 给规划方看的叙事线告警：断线、逾期、伏笔逾期，本章计划埋 / 收 / 强化的伏笔（收的附种子原句与种子章号）。只按「写到第 N 章时」算。
 * 本章计划挂在哪条线上也记下来（excluded、不占预算），读的人要补查那条线全文。
 */
export const threadAlerts: LayerFn = async (a, spec) => {
  const no = a.focus.no;
  if (!Number.isFinite(no)) {
    return;
  }
  const book = await threadBookOf(a);
  const alert = (id: string, text: string, extra: { source?: string; meta?: { seed: { name: string; chapter: number } } } = {}) =>
    plain(a, spec, { id: `threadAlert:${id}`, kind: 'threadAlert', label: '叙事线告警', text, ...extra });
  for (const full of book.threads) {
    const t = asOf(full, no);
    if (isClosed(threadStatus(t))) {
      continue;
    }
    const st = threadStateAt(t, no - 1);
    if (st.stalled) {
      alert(`stalled:${t.relPath}`, `⚠ 断线：「${t.name}」（${t.kind}）已 ${st.gap} 章没动（最近第 ${st.lastActive} 章）`);
    }
    if (st.overdue) {
      alert(`overdue:${t.relPath}`, `⚠ 逾期：「${t.name}」过了计划收束的第 ${threadPlanSpan(t).to} 章还没收束`);
    }
  }
  for (const file of [...book.threads, book.unfiled]) {
    for (const f of foreshadowingOf(asOf(file, no), no - 1, file.events)) {
      if (!isForeshadowClosed(f.status) && f.overdue) {
        alert(`fore:${file.relPath}:${f.name}`, `⚠ 伏笔〈${f.name}〉过了计划回收的第 ${f.resolveBy} 章还没收`);
      }
    }
  }
  const files = new Set<string>();
  const planned = plannedFor(book, no);
  // 本章计划收的伏笔挂着暗设：真相接在这一行（第 27 条放宽：写这一章要揭开它，得知道真相是什么）。
  const truths = planned.some((p) => p.event.type === '收' && p.event.foreshadowing) ? await hiddenTruthsOf(a) : new Map<string, string[]>();
  planned.forEach(({ line, event }, k) => {
    const file = threadFileOf(book, line);
    if (!event.foreshadowing || (event.type !== '埋' && event.type !== '收' && event.type !== '强化')) {
      if (file && !files.has(file.relPath)) {
        files.add(file.relPath);
        a.reject({ id: `threadAlert:file:${file.relPath}`, kind: 'threadAlert', priority: spec.priority, label: '本章计划', source: file.relPath, text: '' }, 'excluded', '本章计划挂在这条线上');
      }
      return;
    }
    const def = file?.foreshadowing.find((f) => threadKey(f.name) === threadKey(event.foreshadowing!));
    const seed = event.type === '收' && file ? seedText({ name: event.foreshadowing, what: def?.what ?? '' }, file.events) : '';
    const plant = event.type === '收' && file ? plantChapterOf(file, event.foreshadowing, no) : undefined;
    const seedNoNote = plant !== undefined && !seed.includes(`第 ${plant} 章`) ? `（种子在第 ${plant} 章）` : '';
    const truth = event.type === '收' ? (truths.get(threadKey(event.foreshadowing)) ?? []) : [];
    if (file) {
      files.add(file.relPath);
    }
    alert(
      `plan:${k}`,
      `本章计划${event.type}〈${event.foreshadowing}〉${line ? `（「${line}」）` : ''}${event.what ? `——${event.what}` : ''}${seed ? `；种子：${seed}` : ''}${seedNoNote}` +
        (truth.length > 0 ? `；本章揭开的真相（暗设）：${truth.join('；')}` : ''),
      {
        ...(file ? { source: file.relPath } : {}),
        ...(plant !== undefined ? { meta: { seed: { name: event.foreshadowing, chapter: plant } } } : {}),
      }
    );
  });
};

/** 叙事线：写正文挑线同一个函数（`manuscriptThreads`），一条一行；这一块连同告警一条都没有时说一句。 */
export function briefThreads(a: Assembly, spec: Spec, list: readonly { relPath: string; name: string; line: string }[]): void {
  for (const c of list) {
    plain(a, spec, { id: `thread:${c.relPath}`, kind: 'thread', label: `叙事线 · ${c.name}`, source: c.relPath, text: c.line });
  }
  if (list.length === 0 && !a.items.some((i) => i.layer === 'threadAlerts' && i.variants)) {
    plain(a, spec, { id: 'thread:none', kind: 'thread', label: '叙事线与伏笔', text: '（没有进行中、与本章有关的叙事线）' });
  }
}

// ---------------------------------------------------------------- 前文正文（独立预算槽）

/**
 * 独立预算槽里的前文正文（`LayerSpec.ownBudget`）：前 `fullTextChapters` 章（按实际存在的章往前数，跳号也认）有字的正文，
 * 几章共享这一份预算，从最新一章往前分、最新一章先拿满；剩下的给更早的，放不下的从开头略，剩得太少就整章不附——
 * 都写进 note（第 2 条）。上一章标「上一章全文」，更早的标「前文正文」。整章附上的，前几章细纲里它那一条只留一行梗概。
 */
export async function slotManuscript(a: Assembly, spec: Spec): Promise<void> {
  const previous = a.focus.previous;
  const last = previous[previous.length - 1];
  const picked: { ref: (typeof previous)[number]; body: ChapterText }[] = [];
  for (const ref of takeLast(previous, a.limits.fullTextChapters)) {
    const body = await readChapterText(a.project, ref).catch(() => undefined);
    if (body?.text.trim()) {
      picked.push({ ref, body: { ...body, text: body.text.trim() } });
    }
  }
  const slot = spec.ownBudget ?? 0;
  const limit = picked.length > 1 ? `前 ${picked.length} 章共享的独立上限 ${slot} 字（先保最新一章）` : `独立上限 ${slot} 字`;
  const out: Parameters<Assembly['accept']>[0][] = [];
  const tokens: number[] = [];
  for (let i = picked.length - 1; i >= 0; i--) {
    const { ref, body } = picked[i];
    const text = body.text;
    const base = {
      id: `manuscriptFull:${ref.no}`,
      kind: 'manuscriptFull' as const,
      priority: spec.priority,
      label: ref === last ? '上一章全文' : '前文正文',
      source: body.relPath,
    };
    if (a.excluded.has(base.id)) {
      out.unshift({ ...base, text: '', status: 'excluded', note: '已被手动排除' });
      tokens.unshift(0);
      continue;
    }
    if (a.remaining < Math.min(PREV_MIN_CHARS, text.length)) {
      out.unshift({ ...base, text: '', status: 'dropped', note: `正文 ${text.length} 字，${limit}已被后面的章用完，没附` });
      tokens.unshift(0);
      continue;
    }
    const shown = tailByChars(text, a.remaining);
    const kept = shown.replace(/^……（前略）\n\n/u, '').length;
    a.remaining -= kept;
    const lost = text.length - kept;
    if (lost === 0) {
      // 整章都附上了：前几章细纲里它那一条只留一行梗概（附了一截的照旧，开头的事还要靠细纲）。
      collapsePlotPrev(a, ref.no, true);
    }
    out.unshift({
      ...base,
      text: shown,
      status: lost > 0 ? 'degraded' : 'included',
      ...(lost > 0 ? { note: `正文 ${text.length} 字超出${limit}，只附末尾，前面略了 ${lost} 字` } : {}),
    });
    tokens.unshift(kept);
  }
  // 按章号正序登记（预算已经在上面扣过了）。
  out.forEach((item, k) => a.items.push({ ...item, tokens: tokens[k] }));
}
