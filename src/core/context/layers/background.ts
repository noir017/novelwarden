import { plotLabel } from '../../model/pipeline';
import { isSynced } from '../../model/syncFresh';
import { describeSourcedState } from '../../model/castState';
import { CONTEXT_DETAIL_LABEL, takeLast } from '../../model/contextDetail';
import { ContinuityFact, locateEvidence, parseContinuityFacts } from '../../model/continuity';
import { ContextThread, ThreadBook, fitThreads, manuscriptThreads, threadKey } from '../../model/threadFile';
import { describeBaseThrough, describeSliceCut } from '../../model/slice';
import { STORY_TIME_LABEL, timeContextText } from '../../model/timelineFile';
import { CharacterCard, LoreEntry } from '../../model/types';
import { LoreFact, LoreRecord } from '../../views/lore';
import { ContextItem, isProseMode } from '../types';
import type { LayerFn } from './assembly';
import { briefCharacters, briefLore, briefStoryTime, briefThreads, briefWhole, slotManuscript } from './brief';
import { ChapterRef, readChapterText, readPrevManuscript } from './focus';
import {
  LORE_HIDDEN_DROPPED_NOTE,
  continuationTail,
  essentialCardKeys,
  CAST_STATE_HEADING,
  PROSE_OMIT_SECTIONS,
  renderCharacter,
  renderLoreFull,
  renderLoreLine,
  renderPlotSections,
  tailByChars,
} from './render';
import {
  CastNow,
  cardSliceOf,
  castNowsOf,
  castOf,
  collapsePlotPrev,
  hiddenTruthsOf,
  loreIndexOf,
  loreSliceOf,
  plotTextOf,
  rankedLoreOf,
  recentLoreOf,
  threadBookOf,
} from './select';

export const style: LayerFn = async (a, spec) => {
  const text = await a.project.readStyleGuide().catch(() => '');
  if (!text.trim()) {
    return;
  }
  if (a.request.mode === 'brief') {
    briefWhole(a, spec, { id: 'style', kind: 'style', label: '文风指南', source: a.project.relPath(a.project.stylePath), text }, true);
    return;
  }
  a.admit(
    {
      id: 'style',
      kind: 'style',
      priority: spec.priority,
      label: '文风指南',
      source: a.project.relPath(a.project.stylePath),
      text,
    },
    { force: spec.force }
  );
};

/**
 * 相关角色的卡（`select.ts` 的 `pickCast`：点名的、本章细纲计划出场、这一轮提到的、前几章出场的、主角）。整张带不下就只带要点
 * （{@link essentialCardKeys}），上下文详细度「精简」一律只带要点。没有卡的人不凭空造一条空卡。
 *
 * 「此刻处境」一节从细纲现算（同步过的优先，之后还没同步的计划另起一行），连同断档（主角或常出场的人隔了几章没出场）与底稿含到
 * 本章或更晚时的提醒（`baseThrough`）——与 `brief` 同一个口径（`castNowOf`、`cardSliceOf`）。卡按章切（model/slice.ts）：正文阶段只带
 * 第 N 章之前的变化与揭开过的暗设，按切片没带的写进明细（第 2 条）。
 *
 * 「暗设」（叙事线重做：原「未收伏笔」，设计稿「六、角色卡」⚑ 定案 B）与设定条目的暗设同一个口径（第 27 条，见下面
 * `lore` 层）：正文阶段（{@link isProseMode}：写、接着写、重写、`brief`，连同审稿与修稿）与续写不带，这张卡真有暗设
 * 被去掉才在明细里注一句（第 2 条）；讨论整份带，标题写「暗设（读者还不知道）」（`render.ts` 的 `renderCharacter`）。
 */
export const characters: LayerFn = async (a, spec) => {
  if (a.request.mode === 'brief') {
    return briefCharacters(a, spec);
  }
  const [people, nows] = await Promise.all([castOf(a), castNowsOf(a)]);
  const prose = isProseMode(a.request.mode);
  // 处境不是卡上的一节，只带要点时也带（render.ts 的 renderCharacter）：说法里照实写上。
  const essentialKeys: string[] = essentialCardKeys(!prose);
  const essentialLabel = [essentialKeys[0], CAST_STATE_HEADING, ...essentialKeys.slice(1)].join('/');
  for (const p of people) {
    const card = p.card;
    if (!card) {
      continue;
    }
    const id = `character:${card.slug}`;
    const base = {
      id,
      kind: 'character' as const,
      priority: spec.priority,
      label: `角色 · ${card.name}`,
      source: card.relPath,
    };
    if (a.excluded.has(id)) {
      a.admit({ ...base, text: '' });
      continue;
    }
    const now = nows.get(p)!;
    const slice = await cardSliceOf(a, card);
    const reason = p.why.join('；');
    const cut = describeSliceCut(slice, a.focus.no, { hidden: false });
    const why = [now.best ? `${reason}；处境取自第 ${now.best.chapter} 章细纲` : reason, cut ? `按章切片没带：${cut}` : ''].filter(Boolean).join('；');
    const nowText = describeNow(now, describeBaseThrough(slice, a.focus.no));
    // 写正文时这张卡真有暗设被去掉：注一句（没有暗设的卡注了只是噪音）。
    const hidden = prose && slice.hidden.length > 0 ? `；${LORE_HIDDEN_DROPPED_NOTE}` : '';
    // 上下文详细度「精简」：一律只带要点，不先试整张卡。
    if (!a.limits.essentialCards) {
      const fullText = renderCharacter(card, false, slice, nowText);
      if (a.measure(fullText) <= a.remaining) {
        a.admit({ ...base, text: fullText, note: `${why}${hidden}` });
        continue;
      }
    }
    const essential = renderCharacter(card, true, slice, nowText);
    const essentialTokens = a.measure(essential);
    if (essentialTokens <= a.remaining) {
      a.accept(
        {
          ...base,
          text: essential,
          status: 'degraded',
          note: a.limits.essentialCards
            ? `${why}；上下文详细度「${CONTEXT_DETAIL_LABEL[a.detail]}」只带${essentialLabel}${hidden}`
            : `${why}；预算不足，仅保留${essentialLabel}${hidden}`,
        },
        essentialTokens
      );
    } else {
      a.reject({ ...base, text: '' }, 'dropped', `${why}；预算不足`);
    }
  }
};

/** 「此刻处境」一节：处境（标同步过 / 未同步计划）、之后没同步的计划另写的、断档、底稿提醒，一样一行。 */
function describeNow(now: CastNow, baseWarning: string): string {
  return [
    now.best ? describeSourcedState(now.best) : '',
    now.newerPlan ? `第 ${now.newerPlan.chapter} 章计划（未同步）另写：${now.newerPlan.text}` : '',
    now.gap ? `上次出场第 ${now.last} 章（断档 ${now.gap} 章）` : '',
    baseWarning,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 设定（设定名录，2026-10-18）。几百条的书不能「命中就整条塞」：先排序，再分两种形态装，按上下文
 * 详细度封顶，降级与丢弃都留在明细里（第 2 条）。
 *
 * 顺位：
 * - 常驻底盘：`alwaysInclude: true` 的条目（不靠点名与命中）——整条，排最前；
 * - R0 本章细纲「设定」一节点名的（没定稿是计划，定稿过是实际）——整条；
 * - R1 关键词命中：作者这次的话 + 本章细纲 + 本章出场的人（计划出场、点名的）角色卡明面 + 上一章正文末尾 1500 字（接着写时再加
 *   本章已写的末尾）——整条；最长匹配，被别人更长的名字包住的不算（{@link loreMentionsIn}）；
 *   常驻、R0、R1 三档与扫描源都与 `brief` 同一份口径（`select.ts` 的 `rankedLoreOf`）；
 * - R2 前几章（`castSummaries` 章）定稿细纲「设定」一节出现过的——一行；
 * - R3 只在大纲、细纲阶段：其余条目一行一条，让规划时照抄已有的名字，不另起一个。近几章出现过的在前（{@link catalogOrder}）。
 *
 * 续写那几轮只要 R0、R1：前文那几章的设定第一次调用已经带过了。
 *
 * 整条 = 一句话 + 按章切好的正文（model/slice.ts）+ 尾巴（水位之后、本章之前定稿的章里关于它的新事实，`loreTail` 行）：条目落后于
 * 正文时，模型照样拿得到新的那几句，不必每章定稿都调一次模型去改条目。整条超了 `loreFull`、超了
 * `loreChars` 或预算放不下就降成一行；一行也超了上限就丢。
 *
 * 「暗设」与「变化」（按章切片，2026-12-16）：整条带时，正文阶段与续写只带第 N 章之前的变化与挂的伏笔收过的暗设，按切片没带的
 * 在明细里注一句（第 2 条）；讨论整份带，变化原样列，暗设那一节换成「暗设（读者还不知道）」的标题、逐条标揭开没有。一行带的一句话
 * 本来就跳过暗设与变化。
 *
 * 架构那一层只有**设定清单**用得上它：当规划看（分类表 + 已有条目一行一条，清单要照用目录、照抄
 * 名字）。其余几件（配置、全书走向、角色图谱）一条都不带——它们在设定之前。
 *
 * **单条设定（展开，完善设定 2026-10-19）**：这一条自己是焦点（`loreSelf` 层），这里去掉它、只挑相关的——
 * 关键词命中（来源在作者的话之外，再加上这一条的标题、关键词、一句话与正文，以及已排细纲里用到它的那几句）
 * 整条带；同一个分类目录里的一行带。给分类表（建议拆出的子条目要归类），不给 R2、R3。
 *
 * **落定设定（完善设定二期）**：目标是设定目录，照设定清单那样当规划看（分类表 + 已有条目一行一条）；关键词命中的
 * 来源再加上历史那几轮——讨论里提到的已有条目要合并，就得看得见原文，整条带（含暗设）。整条的名额放宽到一次落定的
 * 上限（{@link LORE_SETTLE_LIMITS}），字数另加这么多条的上限，不受上下文详细度那一档的整条名额限制；预算放不下照样降级、
 * 写进明细。
 */
export const lore: LayerFn = async (a, spec) => {
  if (a.request.mode === 'brief') {
    return briefLore(a, spec);
  }
  const { entries, index } = await loreIndexOf(a);
  if (entries.length === 0) {
    return;
  }
  const records = new Map(index.known.map((r) => [r.entry.slug, r]));
  const prose = isProseMode(a.request.mode);

  const picked = new Map<string, { entry: LoreEntry; full: boolean; reason: string }>();
  const pick = (entry: LoreEntry, full: boolean, reason: string): void => {
    if (!picked.has(entry.slug)) {
      picked.set(entry.slug, { entry, full, reason });
    }
  };

  for (const r of await rankedLoreOf(a)) {
    const reason =
      r.rank === 'always'
        ? '常驻底盘（alwaysInclude）'
        : r.rank === 'named'
          ? `本章细纲的设定里有「${r.line?.name ?? r.entry.title}」`
          : `上下文中出现「${r.hit}」`;
    pick(r.entry, true, reason);
  }
  for (const { entry, no } of await recentLoreOf(a)) {
    pick(entry, false, `第 ${no} 章出现过`);
  }

  const level = `上下文详细度「${CONTEXT_DETAIL_LABEL[a.detail]}」`;
  const fullCap = a.limits.loreFull;
  const charCap = a.limits.loreChars;
  let fullCount = 0;
  let lineCount = 0;
  let chars = 0;
  for (const { entry, full, reason } of picked.values()) {
    const id = `lore:${entry.slug}`;
    const base = {
      id,
      kind: 'lore' as const,
      priority: spec.priority,
      label: `设定 · ${entry.title}`,
      source: entry.relPath,
    };
    if (a.excluded.has(id)) {
      a.admit({ ...base, text: '' });
      continue;
    }
    const slice = await loreSliceOf(a, entry);
    const spoiler = describeBaseThrough(slice, a.focus.no).replace(/^⚠ /u, '');
    const why = spoiler ? `${reason}；${spoiler}` : reason;

    let degraded = '';
    if (full) {
      const text = renderLoreFull(entry, slice, loreTail(records.get(entry.slug), a.focus.no, a.limits.loreTail));
      if (fullCount >= fullCap) {
        degraded = `整条的已带满 ${fullCap} 条（${level}）`;
      } else if (chars + text.length > charCap) {
        degraded = `设定已带 ${chars} 字，整条带会超过 ${charCap} 字（${level}）`;
      } else if (a.measure(text) > a.remaining) {
        degraded = '预算不足';
      } else {
        const cut = describeSliceCut(slice, a.focus.no, { hidden: false });
        const notes = [why, cut ? `按章切片没带：${cut}` : '', prose && slice.hidden.length > 0 ? LORE_HIDDEN_DROPPED_NOTE : ''];
        a.admit({ ...base, text, note: notes.filter(Boolean).join('；') });
        fullCount++;
        chars += text.length;
        continue;
      }
    }

    const line = renderLoreLine(entry);
    const tokens = a.measure(line);
    const over =
      lineCount >= a.limits.loreLines
        ? `一句话的已带满 ${a.limits.loreLines} 条（${level}）`
        : chars + line.length > charCap
          ? `设定已带满 ${charCap} 字（${level}）`
          : tokens > a.remaining
            ? '预算不足'
            : '';
    if (over) {
      a.reject({ ...base, text: '' }, 'dropped', `${why}；${over}`);
      continue;
    }
    if (degraded) {
      a.accept({ ...base, text: line, status: 'degraded', note: `${why}；${degraded}，只带一句话` }, tokens);
    } else {
      a.admit({ ...base, text: line, note: why });
    }
    lineCount++;
    chars += line.length;
  }
};

/** 水位之后、本章之前定稿的章里关于它的新事实，最近的 `max` 条。 */
function loreTail(record: LoreRecord | undefined, beforeNo: number, max: number): LoreFact[] {
  if (!record || max <= 0) {
    return [];
  }
  return takeLast(
    record.pending.filter((f) => f.no < beforeNo),
    max
  );
}

export const prevTail: LayerFn = async (a, spec) => {
  const prev = a.focus.previous[a.focus.previous.length - 1];
  // 「接着写」不带：这一章的开头早就从上一章结尾接过了，要接的是本章已写的末尾
  // （`chapterSoFar`）。两个「从这里接下去」摆在一起，模型会跳回上一章去。
  if (!prev || a.limits.prevTailChars <= 0 || a.request.writeMode === 'continue') {
    return;
  }
  const manuscript = await readPrevManuscript(a.project, a.focus);
  if (!manuscript?.text.trim()) {
    return;
  }
  a.scratch.prevTail = a.admit(
    {
      id: `prevTail:${prev.no}`,
      kind: 'prevTail',
      priority: spec.priority,
      label: `${plotLabel(prev.no, prev.title)} · 结尾原文`,
      source: manuscript.relPath,
      text: tailByChars(manuscript.text, a.limits.prevTailChars),
      note: '原文注入，保证语气与场景衔接',
    },
    { force: spec.force }
  );
};

/**
 * 前面几章的**正文全文**。只有正文阶段带（配方里只有那一张有这一层）。
 *
 * 放不下时降级为该章细纲，再放不下才丢弃——三档都要留在明细里说清原因
 * （AGENTS.md 第 2 条：不静默截断）。
 */
export const manuscriptFull: LayerFn = async (a, spec) => {
  // 独立预算槽（`brief`）：先保最新一章，超了从最早那章开头略（brief.ts 的 `slotManuscript`）。
  if (spec.ownBudget !== undefined) {
    return slotManuscript(a, spec);
  }
  const previous = a.focus.previous;
  const prev = previous[previous.length - 1];
  // 0 就是一章全文都不带（`takeLast` 不踩 `slice(-0)` 等于 `slice(0)` 的坑）。
  const fullTextPlots = takeLast(previous, a.limits.fullTextChapters);

  for (const ref of [...fullTextPlots].reverse()) {
    const plot = ref;
    const id = `manuscriptFull:${plot.no}`;
    const label = plotLabel(plot.no, plot.title);
    const base = {
      id,
      kind: 'manuscriptFull' as const,
      priority: spec.priority,
      label: `${label} · 正文`,
      source: ref.chapter?.relPath ?? ref.plot?.relPath ?? '',
    };
    if (a.excluded.has(id)) {
      a.admit({ ...base, text: '' });
      continue;
    }

    const manuscript = await readChapterText(a.project, ref);
    if (!manuscript?.text.trim()) {
      // 只排了细纲、还没写正文——这不是错误，是这一章还没到那一步。它在前几章之内时
      // 细纲由 `plotPrev` 带。
      continue;
    }
    const block = `【${label}】\n${manuscript.text}`;
    const tokens = a.measure(block);
    // 这一章的定稿原文片段（`evidence` 层先装的）：整章进来了它就多余了，那份预算可以退回来用。
    const ev = a.scratch.evidence.get(plot.no);
    const evTokens = ev && ev.status !== 'dropped' ? ev.tokens : 0;
    // 前几章细纲里这一章那一条（`plotPrev` 先装的）：整章进来了只留一行梗概，退回来的那份也算上。
    const refund = evTokens + collapsePlotPrev(a, plot.no, false);
    const tail = a.scratch.prevTail;
    if (tail && plot.no === prev?.no && tail.status === 'included') {
      if (tokens - tail.tokens - refund <= a.remaining) {
        releaseEvidence(a, ev);
        collapsePlotPrev(a, plot.no, true);
        a.remaining += tail.tokens - tokens;
        tail.status = 'dropped';
        tail.note = '整章正文已完整注入，无需重复结尾片段';
        tail.tokens = 0;
        tail.text = '';
        a.items.push({
          ...base,
          source: manuscript.relPath,
          text: block,
          tokens,
          status: 'included',
          note: '含上一章结尾，续写将从此处接续',
        });
        continue;
      }
    }

    if (tokens <= a.remaining + refund) {
      releaseEvidence(a, ev);
      collapsePlotPrev(a, plot.no, true);
      a.accept({ ...base, source: manuscript.relPath, text: block, status: 'included' }, tokens);
      continue;
    }

    // 退化为细纲：不带连续性事实（旧稿原句，见 render.ts 的 PROSE_OMIT_SECTIONS）。
    const outline = ref.plot ? renderPlotSections(ref.plot, PROSE_OMIT_SECTIONS) : '';
    if (outline) {
      const planned = !ref.plot!.sourceHash;
      const outlineBlock = `【${label} · 细纲${planned ? '（计划，没定稿）' : ''}】\n${outline}`;
      const outlineTokens = a.measure(outlineBlock);
      // 整份细纲带上了，前几章细纲里这一章那一条同样只留一行梗概。
      const merged = '这一章的整份细纲已在前文正文那一块（正文放不下降级）带上，这里只留一行梗概';
      if (outlineTokens <= a.remaining + collapsePlotPrev(a, plot.no, false, merged)) {
        collapsePlotPrev(a, plot.no, true, merged);
        a.accept(
          {
            ...base,
            source: ref.plot!.relPath,
            text: outlineBlock,
            status: 'degraded',
            note: `正文需 ${tokens} token 放不下，已降级为细纲${planned ? '（还没同步，是写之前的计划）' : ''}`,
          },
          outlineTokens
        );
        continue;
      }
    }
    a.reject(
      { ...base, text: '' },
      'dropped',
      outline ? '正文与细纲都放不下' : `正文需 ${tokens} token 放不下，且这一章没有细纲`
    );
  }
};

/** 这一章定稿过、而且定稿之后正文没再改过或只有微改（判据在 model/syncFresh.ts）。 */
function isFinalized(ref: ChapterRef): boolean {
  return !!ref.chapter && isSynced(ref.plot?.sourceHash, ref.chapter);
}

/**
 * 本章已经写好的正文末尾（最后 1600 字）：「接着写」与续写那几轮从这里往下接。
 *
 * 两个来处：续写那几轮由生成链把「已写到哪」直接给过来（`step.tail`，含这一次刚写、
 * 还没落盘的部分）；「接着写」的第一次调用读磁盘上这一章的正文。**只带末尾**——
 * 上游续写也只带 1600 字（GD:998）：接得上靠的是最后那一场，整章塞进去只是贵。
 */
export const chapterSoFar: LayerFn = async (a, spec) => {
  if (a.request.writeMode !== 'continue' || !a.focus.chapter) {
    return;
  }
  const body = await a.project.readChapterText(a.focus.chapter);
  const text = continuationTail(body);
  const written = a.focus.chapter.wordCount;
  const source = a.focus.chapter.relPath;
  if (!text.trim()) {
    return;
  }
  a.admit(
    {
      id: 'chapterSoFar',
      kind: 'chapterSoFar',
      priority: spec.priority,
      label: `本章已写正文 · 末尾（全章已有 ${written} 字）`,
      source,
      text,
      note: '只带最后一段，从这里往下接',
    },
    { force: spec.force }
  );
};

/** 整章正文进来了：它的定稿原文片段改成 dropped、预算退回去（与上一章结尾片段同一个做法）。 */
function releaseEvidence(a: Parameters<LayerFn>[0], ev: ContextItem | undefined): void {
  if (!ev || ev.status === 'dropped' || ev.status === 'excluded') {
    return;
  }
  a.remaining += ev.tokens;
  ev.status = 'dropped';
  ev.note = '整章正文已完整注入，不再单独带片段';
  ev.tokens = 0;
  ev.text = '';
}

/**
 * 前面各章的**定稿原文片段**（D18）：拿定稿过的细纲里每条连续性事实的证据原句回到那一章的正文里
 * 逐字定位，取所在段落与前后各一段（model/continuity.ts 的 `locateEvidence`）。
 *
 * 移植自 AI-Novel-Writer（GPL-3.0，源自 AI_NovelGenerator）`chapter-materials.ts` 的
 * `assembleChapterMaterials`（CM:120-187）：写正文时不拿细纲当事实，按证据回到定稿原文里取段落。
 * 不搬它的定稿收据、来源 hash 与租约（总计划 §1 #14）。
 *
 * 取多少按上下文详细度（`evidenceRecent` / `evidenceChapters` / `evidenceChars`，缺省 5 / 12 / 6000）：
 *
 * | 取哪几章 | 取什么 |
 * |---|---|
 * | 前 `evidenceRecent` 章 | 全部连续性事实 |
 * | 更早的章，一共不超过 `evidenceChapters` 章 | 只取提到本章角色的事实 |
 *
 * - 只认定稿之后正文没再改过的章（细纲的 `sourceHash` 对得上正文）：正文改过的，证据句多半已经
 *   不在原处，事实本身也可能正是改掉的那一处。
 * - 由近及远填，一共不超过 `evidenceChars` 字；放不下的章 dropped 并写原因（第 2 条）。
 * - **定位不到**（作者手改过细纲里的事实或证据句）的那几条换成事实原句，条目标 degraded 并写明几条（第 2 条）。
 * - 上一章有正文却还没定稿（或定稿之后正文又改过）：明细里多一条 dropped，说清没有事实、角色状态截至第几章（D23）。
 *   不挡路——写第 N 章不强制第 N−1 章已定稿——但不静默。
 * - 「精简」整层不带：前面有写好的章时出一条 dropped 说明，不一章一条。
 */
export const evidence: LayerFn = async (a, spec) => {
  const previous = a.focus.previous;
  if (previous.length === 0) {
    return;
  }
  const { evidenceRecent, evidenceChapters, evidenceChars } = a.limits;
  if (evidenceChapters <= 0 || evidenceChars <= 0) {
    if (previous.some((p) => p.chapter && p.chapter.wordCount > 0)) {
      a.reject(
        { id: 'evidence:off', kind: 'evidence', priority: spec.priority, label: '原文片段', text: '' },
        'dropped',
        `上下文详细度「${CONTEXT_DETAIL_LABEL[a.detail]}」不带原文片段`
      );
    }
    return;
  }
  const names = namesOf(a.cards, a.focus.plot?.characters ?? []);
  const recentFrom = previous.length - evidenceRecent;
  const prev = previous[previous.length - 1];
  let budget = evidenceChars;
  let taken = 0;

  for (let i = previous.length - 1; i >= 0 && taken < evidenceChapters; i--) {
    const ref = previous[i];
    if (!ref.chapter || ref.chapter.wordCount <= 0) {
      continue;
    }
    const label = `${plotLabel(ref.no, ref.title)} · 原文片段`;
    const base = { id: `evidence:${ref.no}`, kind: 'evidence' as const, priority: spec.priority, label, source: ref.chapter.relPath };
    const finalized = isFinalized(ref);
    if (ref === prev && !finalized) {
      a.reject(
        { ...base, text: '' },
        'dropped',
        ref.plot?.sourceHash
          ? `第 ${ref.no} 章同步之后正文又改过：连续性事实不作数，人物处境按这一章的细纲算`
          : ref.plot
            ? `第 ${ref.no} 章还没同步：没有连续性事实，人物处境按这一章细纲里的计划算`
            : `第 ${ref.no} 章还没同步：没有连续性事实，这一章也没有细纲，人物处境取自更早的章`
      );
      continue;
    }
    // 只认对得上的定稿：定稿之后正文改过的，证据句多半已经不在原处，事实本身也可能正是改掉的那一处。
    if (!finalized) {
      continue;
    }
    const all = parseContinuityFacts(ref.plot!.sections.连续性事实);
    const facts = i >= recentFrom ? all : all.filter((f) => names.some((n) => f.statement.includes(n)));
    if (facts.length === 0) {
      continue;
    }
    taken++;
    if (a.excluded.has(base.id)) {
      a.admit({ ...base, text: '' });
      continue;
    }
    const text = await a.project.readChapterText(ref.chapter);
    const { block, missing } = renderEvidence(ref.no, ref.title, text, facts);
    if (block.length > budget) {
      a.reject({ ...base, text: '' }, 'dropped', `原文片段一共只带 ${evidenceChars} 字，更近的几章已经用完了`);
      continue;
    }
    const notes = [i >= recentFrom ? `${facts.length} 条连续性事实` : `${facts.length} 条涉及本章角色的连续性事实`];
    const item = a.admit({ ...base, text: block, note: notes.join('；') });
    if (item.status === 'included') {
      budget -= block.length;
      if (missing > 0) {
        item.status = 'degraded';
        item.note = `${notes.join('；')}；${missing} 条证据在正文里找不到（细纲里的事实被手改过），换成事实原句`;
      }
      a.scratch.evidence.set(ref.no, item);
    }
  }
};

/**
 * 写这一章时带哪几条**叙事线**（2026-10-20 重做，设计稿「四」）：没收束的、和本章有关的那几条，一条线一行——现在走到哪、
 * 本章计划干什么、没收的伏笔（没到回收章的写「第 b 章前不要揭开」）。审稿只带伏笔那一半（⚑5）。
 *
 * 移植自 AI-Novel-Writer（GPL-3.0，源自 AI_NovelGenerator）`generate-draft.command.ts` 的
 * `readActiveNarrativeThreads`（GD:1452-1498）。挑哪几条、怎么排、一行怎么写都在
 * model/threadFile.ts（`manuscriptThreads` / `reviewForeshadowing`）；这一层只管登记：
 *
 * - 一条一个条目，按要紧程度排好（本章有计划的在最前）；note 写状态与为什么带它，来源是那条线自己的文件。
 * - 条数与字数按上下文详细度（缺省 6 条 / 1200 字；审稿按 `foreshadowJudge` 条），放不下的 dropped 并写原因（第 2 条）。
 *   本章细纲或计划提到的伏笔一律列在它那条线的一行里（复跑之后，不占每条线 4 条的名额），只受这里的总字数管——那一行
 *   放不下时，原因里点名说这几条伏笔没带上。
 * - 作者在明细里取消勾选的那条不占名额，后面的补上来。
 * - 没有叙事线、或者没有一条有关的：什么都不出（没有东西被截断）。
 * - 写第 N 章一律按「写到第 N 章时」算（`asOf`）：重写前面的章时不带后面的事。
 * - 故事时间另成一层（{@link storyTime}），断线 / 逾期 / 本章埋收的告警也另成一层（`threadAlerts`，只进 `brief`）。
 * - `brief` 不按条数、字数封顶（只受字数预算管），一条线一条候选（brief.ts 的 `briefThreads`）。
 */
/** 本章计划「收」的伏笔挂着的暗设真相，按伏笔所在的线文件分（`write` 的叙事线一行一条线）。没有计划收的不读暗设。 */
async function plannedTruthsByFile(a: Parameters<LayerFn>[0], book: ThreadBook): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const files = [...book.threads, book.unfiled];
  const planned = files.flatMap((f) =>
    f.events.filter((e) => e.planned && e.chapter === a.focus.no && e.type === '收' && e.foreshadowing).map((e) => ({ file: f.relPath, name: e.foreshadowing! }))
  );
  if (planned.length === 0) {
    return out;
  }
  const truths = await hiddenTruthsOf(a);
  for (const { file, name } of planned) {
    const list = truths.get(threadKey(name)) ?? [];
    if (list.length > 0) {
      out.set(file, [...(out.get(file) ?? []), ...list]);
    }
  }
  return out;
}

export const threads: LayerFn = async (a, spec) => {
  if (!Number.isFinite(a.focus.no)) {
    return;
  }
  const book = await threadBookOf(a);
  const list = manuscriptThreads(book, a.focus.no, plotTextOf(a.focus.plot));
  if (a.request.mode === 'brief') {
    briefThreads(a, spec, list);
    return;
  }
  if (list.length === 0) {
    return;
  }
  const idOf = (c: ContextThread): string => `thread:${c.relPath}`;
  const base = (c: ContextThread) => ({
    id: idOf(c),
    kind: 'thread' as const,
    priority: spec.priority,
    label: `叙事线 · ${c.name}`,
    source: c.relPath,
  });
  const limits = { count: a.limits.threadCount, chars: a.limits.threadChars };
  const excluded = list.filter((c) => a.excluded.has(idOf(c)));
  const { picked, dropped } = fitThreads(
    list.filter((c) => !a.excluded.has(idOf(c))),
    limits,
    '叙事线'
  );
  // 本章计划收的伏笔挂着暗设：真相接在那条线这一行后面（第 27 条放宽，与 `brief` 的叙事线告警同一个口径）。
  const truths = await plannedTruthsByFile(a, book);
  for (const c of picked) {
    const truth = truths.get(c.relPath) ?? [];
    a.admit({ ...base(c), text: truth.length > 0 ? `${c.line}；本章揭开的真相（暗设）：${truth.join('；')}` : c.line, note: `${c.status} · ${c.why}` });
  }
  for (const c of excluded) {
    a.admit({ ...base(c), text: '' });
  }
  for (const d of dropped) {
    // 本章细纲提到的伏笔一律列在那一行里（复跑之后），整行放不下时点名说它们没带上（第 2 条）。
    const named = d.mentioned?.length ? `（其中有本章细纲或计划提到的伏笔：${d.mentioned.join('、')}，没带上）` : '';
    a.reject({ ...base(d), text: '' }, 'dropped', `${d.note}${named}`);
  }
};

/**
 * 故事时间（2026-10-24，设计稿 docs/design/plans/2026-10-24-story-timeline.md「三」；brief 二期从 `threads` 层拆出来独立成层）：
 * 写第 N 章时「上一章是哪天」，一条（id `timeline:<时间线文件>`、标签「故事时间」），按「写到这一章时」算（只看之前的行）。
 * 不占叙事线的条数与字数（一行几十个字，不和线抢名额）；消息里单独成一节、排在叙事线前（builder.ts）。没有时间线、
 * 或之前一行都推不出：什么都不出。`brief` 一行一条，第 1 章或之前没记时间时补出历法与起点（brief.ts 的 `briefStoryTime`）。
 */
export const storyTime: LayerFn = async (a, spec) => {
  if (!Number.isFinite(a.focus.no)) {
    return;
  }
  if (a.request.mode === 'brief') {
    return briefStoryTime(a, spec);
  }
  const book: ThreadBook = await threadBookOf(a);
  if (!book.timeline?.exists) {
    return;
  }
  const text = timeContextText(book.timeline, a.focus.no, 'write');
  if (!text) {
    return;
  }
  const item = { id: `timeline:${book.timeline.relPath}`, kind: 'thread' as const, priority: spec.priority, label: STORY_TIME_LABEL, source: book.timeline.relPath };
  a.admit(a.excluded.has(item.id) ? { ...item, text: '' } : { ...item, text, note: '按时间线现算' });
};

function renderEvidence(
  no: number,
  title: string,
  text: string,
  facts: ContinuityFact[]
): { block: string; missing: number } {
  const quoted = facts.filter((f) => f.evidence);
  const { passages, hits } = locateEvidence(text, quoted.map((f) => f.evidence!));
  const lost = [...facts.filter((f) => !f.evidence), ...quoted.filter((_, k) => !hits[k])];
  const parts = [...passages];
  if (lost.length > 0) {
    parts.push(`（下面几条在正文里找不到原句，只有事实本身）\n${lost.map((f) => `- ${f.statement}`).join('\n')}`);
  }
  return { block: `【${plotLabel(no, title)}】\n${parts.join('\n\n')}`, missing: lost.length };
}

/** 本章角色（细纲 `characters[]`）的名字与他们卡上的别名。更早的章按它挑事实。 */
function namesOf(cards: readonly CharacterCard[], planned: readonly string[]): string[] {
  const out = new Set<string>();
  for (const name of planned) {
    out.add(name);
    const card = cards.find((c) => c.name === name || c.aliases.includes(name));
    if (card) {
      out.add(card.name);
      card.aliases.forEach((x) => out.add(x));
    }
  }
  return [...out].filter((n) => n.trim().length >= 2);
}

/**
 * 上一版正文与修改意见：「重写」与「修稿」（五期）。
 *
 * **整章都带。** 从前这里是 `takeTail(…, 3000)`——3000 token 的尾巴，长一点的章前半截直接没了，
 * 模型只能凭空重写开头，明细上还看不出少了什么（第 2 条）。修稿要求「清单没指到的地方一字不改」，
 * 手上没有原文就无从谈起。
 */
