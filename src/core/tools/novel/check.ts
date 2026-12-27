/**
 * `check` —— 零成本的确定性体检。**只读、不调模型、不写盘**（第 4 / 18 条），结论只是提示、不拦任何一步（第 20 条已废止的
 * 「主按钮」不回来：这里不推荐下一步）。
 *
 * - **单章**（给 `chapter`，章号）：`generation/chapterCheck.ts` 的五项硬伤（停在半句、禁用词、敏感词、提前登场、重演上一章结尾），
 *   外加字数与目标的偏差、英文缩写（弱提示）、这一章同步了没有。`write` 落盘之后跑的是同一份五项。
 *   同号多份正文时查路径排序的第一份（与流水线同一个口径），并列出全部路径——只收整数的工具报歧义就再也查不了（设计稿 9.2 第 6 条）。
 * - **全书**（不给 `chapter`）：待同步与上游改过的章（`buildPipelineIndex`）、细纲节奏（`rhythmOf`）、同步过的细纲里出场却没建卡的人物、
 *   细纲点名却还没有条目的设定（`buildLoreIndex`：已同步的出现 1 章即列，同 `BUILD_MIN_CHAPTERS`；还没写正文的计划细纲另列）、
 *   重名与别名冲突、核心与常驻角色的断档（`buildCastIndex`）、按章切片的格式问题（`sliceLines`：认不出的变化行、暗设挂了叙事线里没有的伏笔、
 *   底稿里写着章号的行）。
 *
 * - **候选稿**（给 `target=candidate:编号@版本`）：正文与字数取候选稿，规则照它绑定的那一章，命中分新增、原有、消除（candidateTarget.ts）。
 *
 * 每组最多 {@link CHECK_LIST_LIMIT} 条，多出来的说「另有 N 条」（第 2 条）。规则要的原料读不出来时说「检查失败」，不当成没有命中。
 */
import { nameCopyIssues, scanBookNameCopies } from '../../features/tidyNames';
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { int, objectSchema, str } from '../schema';
import { chapterArg, text } from './naming';
import { candidateCheckIssue, checkCandidateTarget } from './candidateTarget';
import { formatTarget } from '../../workspace';
import { latinAcronyms } from '../../model/manuscriptCheck';
import { describeRhythmIssue, isFallbackChapterTitle } from '../../model/pipeline';
import { NovelProject } from '../../model/project';
import { freshnessOf } from '../../model/syncFresh';
import type { Plot } from '../../model/plotFile';
import type { Chapter } from '../../model/types';
import { isLeadCard } from '../../context/layers/render';
import { BUILD_MIN_CHAPTERS } from '../../features/lore';
import { chapterCheckMaterial, describeHardHits, describeUnread, hardHits } from '../../generation/chapterCheck';
import { buildCastIndex, describePlots } from '../../views/cast';
import { buildLoreIndex } from '../../views/lore';
import { buildPipelineIndex } from '../../views/pipeline';
import { rhythmOf } from '../../views/threads';
import { bodyDoc, cardDoc, chapterNoRefs, parseChanges, parseHiddenItems } from '../../model/slice';
import { threadKey } from '../../model/threadFile';
import { CHANGES_KEY } from '../../model/types';
import { clip } from './naming';

/** 每组最多列几条。 */
export const CHECK_LIST_LIMIT = 20;
/** 核心、常驻角色断了几章算断档。 */
export const CAST_GAP_WARN = 5;
/** 出场占定稿章数这个比例以上（且至少 3 章）算常驻。 */
const REGULAR_SHARE = 0.3;
/** 字数偏离目标这么多算偏差大。 */
const WORDS_TOLERANCE = 0.2;

export const checkTool: ToolDef = {
  name: 'check',
  description:
    '零成本的确定性体检（只读、不调模型），结论只是提示、不拦路。' +
    '给 chapter（章号）查那一章正文的硬伤：结尾停在半句、全书禁用词、平台敏感词、' +
    '后文才登场的人提前露脸、开头重演上一章结尾，外加字数与目标的偏差、英文缩写、这一章同步了没有。' +
    '不给 chapter 做全书体检：待同步与细纲改过的章、细纲节奏、同步过的细纲里出场却还没建卡的人物、' +
    '细纲点名却还没有条目的设定、重名与别名冲突、核心角色断档、按章切片的格式问题（「变化」里认不出的行、暗设挂了找不到的伏笔、底稿里写着章号的行）、' +
    '旧版本留在文件里的名字副本（名字只认文件名）。' +
    `每组最多列 ${CHECK_LIST_LIMIT} 条，多出来的会说还有几条。`,
  parameters: objectSchema({
    chapter: int('章号（整数 ≥ 1）。留空做全书体检。'),
    target: str('只收章节候选稿 candidate:编号@版本：查那一版，命中分新增、原有、消除。与 chapter 二选一。'),
  }),

  check(args) {
    if (text(args.target)) {
      return candidateCheckIssue(args);
    }
    return chapterArgIssue(args.chapter);
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    if (text(args.target)) {
      return checkCandidateTarget(ctx, args);
    }
    if (args.chapter === undefined || args.chapter === null) {
      const out = await bookCheck(ctx.project);
      return { text: out, display: { title: 'check 全书', detail: '全书体检' } };
    }
    // 不经注册表直接调也兜一次。
    const issue = chapterArgIssue(args.chapter);
    if (issue || typeof args.chapter !== 'number') {
      return { text: '', error: issue ?? 'chapter 要是 ≥ 1 的整数章号。' };
    }
    const no = args.chapter;
    // 不走 locator：check 只收章号，同号多份正文时报歧义就再也查不了，所以查第一份、把全部路径列出来。
    const same = (await ctx.project.listChapters()).filter((c) => c.order === no);
    if (same.length === 0) {
      return { text: '', error: `第 ${no} 章还没有正文（catalog scope=chapter 看有哪些）。` };
    }
    const dup =
      same.length > 1
        ? `⚠ 第 ${no} 章有 ${same.length} 份正文：${same.map((c) => c.relPath).join('、')}，这里查的是 ${same[0].relPath}；请作者在工程页处理。`
        : undefined;
    const out = await chapterCheck(ctx.project, same[0], dup);
    return { text: out, display: { title: `check chapter:${no}`, detail: '单章体检' } };
  },
};

/** chapter 给了就要是 ≥ 1 的整数。 */
function chapterArgIssue(v: unknown): string | undefined {
  if (v === undefined || v === null) {
    return undefined;
  }
  return chapterArg(v) !== undefined ? undefined : 'chapter 要是 ≥ 1 的整数章号；查全书就不给 chapter。';
}

async function chapterCheck(project: NovelProject, chapter: Chapter, dup?: string): Promise<string> {
  const no = chapter.order;
  const body = await project.readChapterText(chapter);
  const m = await chapterCheckMaterial(project, no);
  const hits = describeHardHits(hardHits(body, m));
  const titled = chapter.title && !isFallbackChapterTitle(no, chapter.title) ? `《${chapter.title}》` : '';
  const lines = [`# 体检：chapter:${no}${titled}`];
  if (dup) {
    lines.push(dup);
  }

  const words = chapter.wordCount;
  if (m.targetWords) {
    const delta = (words - m.targetWords) / m.targetWords;
    const pct = `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`;
    const far = Math.abs(delta) > WORDS_TOLERANCE ? (delta < 0 ? '，偏短' : '，偏长') : '';
    lines.push(`字数：${words}（目标 ${m.targetWords}，${pct}${far}）`);
  } else {
    lines.push(`字数：${words}（plot:${no} 与 config 都没写目标字数）`);
  }
  const mirror = await project.plotOfChapter(chapter);
  const freshness = freshnessOf(mirror?.sourceHash, chapter);
  lines.push(
    `同步：${
      words === 0
        ? '还没写'
        : freshness === 'fresh'
          ? '已同步'
          : freshness === 'minor'
            ? `已同步（之后正文有微改，${chapter.minorChars ?? 0} 字，按已同步算）`
            : freshness === 'stale'
              ? `同步之后正文又改过（sync chapter=${no} 重新同步）`
              : `还没同步（sync chapter=${no} 同步）`
    }`
  );
  const unread = describeUnread(m);
  if (unread) {
    lines.push(unread);
  }
  lines.push(hits.length > 0 ? `硬伤：\n${hits.map((h) => `- ${h}`).join('\n')}` : unread ? '硬伤：查得了的几项里没有命中' : '硬伤：无（五项全过）');
  const acronyms = latinAcronyms(body);
  if (acronyms.length > 0) {
    lines.push(`提示：出现英文缩写 ${acronyms.join('、')}，注意贴合故事年代（都市、科幻题材里正常的可以不管）。`);
  }
  return lines.join('\n');
}

async function bookCheck(project: NovelProject): Promise<string> {
  const index = await buildPipelineIndex(project);
  const lines = ['# 全书体检（只读；以下都只是提示，不作门禁）'];

  const unsynced = index.rows.filter((r) => r.chapter.exists && r.chapter.words > 0 && r.summary.stale);
  lines.push(
    unsynced.length > 0
      ? section(
          `待同步（${unsynced.length} 章，用 sync 逐章同步；章多请作者在工程页批量同步）`,
          unsynced.map((r) => `- chapter:${r.no}${r.title ? `《${r.title}》` : ''}：${r.summary.exists ? '同步之后正文又改过' : '还没同步'}`)
        )
      : '待同步：无'
  );
  const upstream = index.rows.filter((r) => r.chapter.upstreamStale);
  if (upstream.length > 0) {
    lines.push(
      section(
        '正文写完之后细纲又改过（正文可能与细纲对不上）',
        upstream.map((r) => `- chapter:${r.no}（plot:${r.no} 在正文写完之后改过）`)
      )
    );
  }

  const rhythm = rhythmOf(project, index.plots, index.chapters);
  lines.push(rhythm.length > 0 ? section('细纲节奏', rhythm.map((r) => `- ${describeRhythmIssue(r)}`)) : '细纲节奏：没发现问题');

  const cast = await buildCastIndex(project, index.plots);
  // 冲突里只有 slug：换成对象名要卡的路径（formatTarget 零 I/O）。
  const cardTarget = new Map(
    cast.known.flatMap((m) => (m.card ? [[m.card.slug, formatTarget(project, m.card.relPath)] as const] : []))
  );
  if (cast.summaryCount === 0) {
    lines.push('人物：还没有同步过的章，出场统计无从算起。');
  } else {
    lines.push(
      cast.unknown.length > 0
        ? section(
            '同步过的细纲里出场、还没有角色卡（要建就 write target=character:名）',
            cast.unknown.map((m) => `- ${m.name}${m.aliases.length > 0 ? `（又称 ${m.aliases.join('、')}）` : ''}：${describePlots(m.plots)}`)
          )
        : '没建卡的人物：无'
    );
    if (cast.conflicts.length > 0) {
      lines.push(
        section(
          '重名与别名冲突（出场统计里必有一张是错的）',
          cast.conflicts.map(
            (c) =>
              `- 「${c.name}」同时被 ${c.slugs.map((s) => cardTarget.get(s) ?? `character:${s}`).join('、')} ${c.kind === 'name' ? '当正式名' : '当别名'}`
          )
        )
      );
    }
    const regular = Math.max(3, Math.ceil(cast.summaryCount * REGULAR_SHARE));
    const gaps = cast.known.filter(
      (m) => m.card && m.gap !== undefined && m.gap >= CAST_GAP_WARN && (isLeadCard(m.card) || m.plots.length >= regular)
    );
    if (gaps.length > 0) {
      lines.push(
        section(
          `核心与常驻角色断档（≥ ${CAST_GAP_WARN} 章没出场，到第 ${cast.reference} 章为止；仅作提示）`,
          gaps.map(
            (m) =>
              `- ${m.card ? formatTarget(project, m.card.relPath) : m.name}：上次出场第 ${m.plots[m.plots.length - 1]} 章，已断 ${m.gap} 章（共出场 ${m.plots.length} 章）`
          )
        )
      );
    }
  }

  lines.push(...(await loreLines(project, index.plots)));
  lines.push(...(await sliceLines(project)));
  const copies = nameCopyIssues(await scanBookNameCopies(project));
  if (copies) {
    lines.push(section(copies.title, copies.items));
  }
  return lines.join('\n\n');
}

/**
 * 按章切片（model/slice.ts）的格式问题，三组，都只是提示：
 *
 * - 「变化」一节里认不出的行：切片时不带，写了等于白写；
 * - 暗设条首挂的 `〈伏笔名〉` 在叙事线里找不到（线文件「伏笔」一节没定义、各章细纲也没记过它的事件）：这条暗设永远揭不开；
 * - 底稿里写着「第 N 章」的行：写第 N 章及之前的章时这一行不带，长期的改变该挪进「变化」一节。
 */
async function sliceLines(project: NovelProject): Promise<string[]> {
  const [cards, entries, book] = await Promise.all([project.listCharacters(), project.listLore(), project.readThreads()]);
  const docs = [
    ...cards.map((c) => ({ target: formatTarget(project, c.relPath), doc: cardDoc(c) })),
    ...entries.map((e) => ({ target: formatTarget(project, e.relPath), doc: bodyDoc(e.body) })),
  ];
  const known = new Set<string>();
  for (const file of [...book.threads, book.unfiled]) {
    file.foreshadowing.forEach((f) => known.add(threadKey(f.name)));
    file.events.forEach((e) => e.foreshadowing && known.add(threadKey(e.foreshadowing)));
  }
  const bad: string[] = [];
  const unlinked: string[] = [];
  const refs: string[] = [];
  for (const { target, doc } of docs) {
    for (const issue of parseChanges(doc.changes).issues) {
      bad.push(`- ${target}#${CHANGES_KEY} 第 ${issue.line} 行：「${clip(issue.text, 40)}」`);
    }
    for (const item of parseHiddenItems(doc.hidden)) {
      if (item.foreshadowing && !known.has(threadKey(item.foreshadowing))) {
        unlinked.push(`- ${target}：暗设挂的〈${item.foreshadowing}〉叙事线里没有这条伏笔`);
      }
    }
    const lines = doc.base.flatMap((sec) => chapterNoRefs(sec.text).map((r) => `${sec.key ? `「${sec.key}」` : ''}${clip(r.text, 30)}`));
    if (lines.length > 0) {
      refs.push(`- ${target}（${lines.length} 行）：${lines[0]}${lines.length > 1 ? ' 等' : ''}`);
    }
  }
  const out: string[] = [];
  if (bad.length > 0) {
    out.push(section(`「${CHANGES_KEY}」里认不出的行（切片时不带；写成「- 第 K 章 · 节名：内容」）`, bad));
  }
  if (unlinked.length > 0) {
    out.push(section('暗设挂的伏笔在叙事线里找不到（这条暗设永远揭不开：改成已有的伏笔名，或在线文件「伏笔」一节补上）', unlinked));
  }
  if (refs.length > 0) {
    out.push(
      section(
        `底稿里写着「第 N 章」的行（写第 N 章及之前的章时不带；长期的改变挪进「${CHANGES_KEY}」一节，一时的处境写进那一章的 plot:N#状态变更）`,
        refs
      )
    );
  }
  return out;
}

/**
 * 细纲点名、还没有条目的设定（设计稿第 5 节 `check` 一行、9.2 第 6 条）。两组：
 *
 * - 已同步的细纲「设定」一节点名的（`buildLoreIndex` 的 `unknown`：人名已剔除，按出现章数降序）：出现 {@link BUILD_MIN_CHAPTERS}
 *   章即列，与工程页「全部建条目」同一个门槛——作者要改门槛改那一个数，这里跟着走。
 * - 还没写正文的计划细纲点名的（`thin` 里 `kind === 'missing'`）：后面几章要用、现在还空着。
 */
async function loreLines(project: NovelProject, plots: readonly Plot[]): Promise<string[]> {
  const lore = await buildLoreIndex(project, { plots }, { pending: false, thin: true });
  const out: string[] = [];
  if (lore.finalizedCount === 0) {
    out.push('设定：还没有同步过的章，已同步细纲里的设定无从算起。');
  } else {
    const unknown = lore.unknown.filter((u) => u.chapters.length >= BUILD_MIN_CHAPTERS);
    out.push(
      unknown.length > 0
        ? section(
            '已同步的细纲点名、还没有条目的设定（要建就 write target=lore:分类/名）',
            unknown.map((u) => `- ${u.name}${u.category ? `〔${u.category}〕` : ''}：${describePlots(u.chapters)}`)
          )
        : '没建条目的设定：无'
    );
  }
  const planned = lore.thin.filter((x) => x.kind === 'missing');
  if (planned.length > 0) {
    out.push(
      section(
        '后面几章计划要用、还没有条目的设定',
        planned.map((x) => `- ${x.name}${x.category ? `〔${x.category}〕` : ''}：第 ${x.first} 章起（${describePlots(x.chapters)}）`)
      )
    );
  }
  return out;
}

/** 一组：标题 + 最多 {@link CHECK_LIST_LIMIT} 行，多出来的说一句。 */
function section(title: string, items: string[]): string {
  const shown = items.slice(0, CHECK_LIST_LIMIT);
  const more = items.length > shown.length ? [`- 另有 ${items.length - shown.length} 条没列`] : [];
  return `## ${title}\n${[...shown, ...more].join('\n')}`;
}
