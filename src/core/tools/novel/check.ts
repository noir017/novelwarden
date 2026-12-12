/**
 * `check` —— 零成本的确定性体检。**只读、不调模型、不写盘**（第 4 / 18 条），结论只是提示、不拦任何一步（第 20 条已废止的
 * 「主按钮」不回来：这里不推荐下一步）。
 *
 * - **单章**（给 `path`，一章正文）：`generation/chapterCheck.ts` 的五项硬伤（停在半句、禁用词、敏感词、提前登场、重演上一章结尾），
 *   外加字数与目标的偏差、英文缩写（弱提示）、这一章同步了没有。`write` 落盘之后跑的是同一份五项。
 * - **全书**（不给 `path`）：待同步与上游改过的章（`buildPipelineIndex`）、细纲节奏（`rhythmOf`）、定稿里出场却没建卡的人物、
 *   重名与别名冲突、核心与常驻角色的断档（`buildCastIndex`）。
 *
 * 每组最多 {@link CHECK_LIST_LIMIT} 条，多出来的说「另有 N 条」（第 2 条）。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { objectSchema, str } from '../schema';
import { resolveToolPath, text } from './naming';
import { kindOfPath, normalizeRel } from '../../workspace';
import { latinAcronyms } from '../../model/manuscriptCheck';
import { describeRhythmIssue } from '../../model/pipeline';
import { NovelProject } from '../../model/project';
import { isLeadCard } from '../../context/layers/render';
import { chapterCheckMaterial, describeHardHits, hardHits } from '../../generation/chapterCheck';
import { buildCastIndex, describePlots } from '../../views/cast';
import { buildPipelineIndex } from '../../views/pipeline';
import { rhythmOf } from '../../views/threads';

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
    '给 path（一章正文的路径，如 chapters/012-入宗.txt）查这一章的硬伤：结尾停在半句、全书禁用词、平台敏感词、' +
    '后文才登场的人提前露脸、开头重演上一章结尾，外加字数与目标的偏差、英文缩写、这一章同步了没有。' +
    '不给 path 做全书体检：待同步与细纲改过的章、细纲节奏问题、定稿里出场却还没建卡的人物、重名与别名冲突、核心角色断档。' +
    `每组最多列 ${CHECK_LIST_LIMIT} 条，多出来的会说还有几条。`,
  parameters: objectSchema({
    path: str('一章正文的路径（工程内相对路径）。留空做全书体检。'),
  }),

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const raw = text(args.path);
    if (!raw) {
      const out = await bookCheck(ctx.project);
      return { text: out, display: { title: 'check 全书', detail: '全书体检' } };
    }
    const rel = normalizeRel(resolveToolPath(ctx.project, raw));
    const kind = rel ? kindOfPath(ctx.project, rel) : undefined;
    if (!rel || kind?.kind !== 'chapter') {
      return {
        text: '',
        error: `check 的 path 只认一章正文（章节根下以章号开头的文件），收到的是「${raw}」。查全书就不给 path。`,
      };
    }
    const chapter = (await ctx.project.listChapters()).find((c) => c.relPath === rel);
    if (!chapter) {
      return { text: '', error: `没有这份正文：${rel}（先用 list 看看章节目录）。` };
    }
    const out = await chapterCheck(ctx.project, chapter.relPath, chapter.order);
    return { text: out, display: { title: `check ${chapter.relPath}`, detail: '单章体检' } };
  },
};

async function chapterCheck(project: NovelProject, rel: string, no: number): Promise<string> {
  const chapter = (await project.listChapters()).find((c) => c.relPath === rel)!;
  const body = await project.readChapterText(chapter);
  const m = await chapterCheckMaterial(project, no);
  const hits = describeHardHits(hardHits(body, m));
  const lines = [`# 体检：第 ${no} 章${chapter.title ? `《${chapter.title}》` : ''}（${rel}）`];

  const words = chapter.wordCount;
  if (m.targetWords) {
    const delta = (words - m.targetWords) / m.targetWords;
    const pct = `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`;
    const far = Math.abs(delta) > WORDS_TOLERANCE ? (delta < 0 ? '，偏短' : '，偏长') : '';
    lines.push(`字数：${words}（目标 ${m.targetWords}，${pct}${far}）`);
  } else {
    lines.push(`字数：${words}（细纲与 config.md 都没写目标字数）`);
  }
  const mirror = await project.plotOfChapter(chapter);
  const synced = !!mirror?.sourceHash && mirror.sourceHash === chapter.contentHash;
  lines.push(
    `同步：${
      words === 0
        ? '还没写'
        : synced
          ? '已同步'
          : mirror?.sourceHash
            ? '同步之后正文又改过（summary finalize 重新同步）'
            : '还没同步（summary finalize 同步）'
    }`
  );
  lines.push(hits.length > 0 ? `硬伤：\n${hits.map((h) => `- ${h}`).join('\n')}` : '硬伤：无（五项全过）');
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
          `待同步（${unsynced.length} 章，summary sync 可一并同步）`,
          unsynced.map((r) => `- 第 ${r.no} 章${r.title ? `《${r.title}》` : ''}：${r.summary.exists ? '同步之后正文又改过' : '还没同步'}`)
        )
      : '待同步：无'
  );
  const upstream = index.rows.filter((r) => r.chapter.upstreamStale);
  if (upstream.length > 0) {
    lines.push(section('正文写完之后细纲又改过（正文可能与细纲对不上）', upstream.map((r) => `- 第 ${r.no} 章`)));
  }

  const rhythm = rhythmOf(project, index.plots, index.chapters);
  lines.push(rhythm.length > 0 ? section('细纲节奏', rhythm.map((r) => `- ${describeRhythmIssue(r)}`)) : '细纲节奏：没发现问题');

  const cast = await buildCastIndex(project, index.plots);
  if (cast.summaryCount === 0) {
    lines.push('人物：还没有同步过的章，出场统计无从算起。');
  } else {
    lines.push(
      cast.unknown.length > 0
        ? section('定稿里出场、还没有角色卡', cast.unknown.map((m) => `- ${m.name}${m.aliases.length > 0 ? `（又称 ${m.aliases.join('、')}）` : ''}：${describePlots(m.plots)}`))
        : '没建卡的人物：无'
    );
    if (cast.conflicts.length > 0) {
      lines.push(
        section(
          '重名与别名冲突（出场统计里必有一张是错的）',
          cast.conflicts.map((c) => `- 「${c.name}」同时被 ${c.slugs.join('、')} ${c.kind === 'name' ? '当正式名' : '当别名'}`)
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
          gaps.map((m) => `- ${m.name}：上次出场第 ${m.plots[m.plots.length - 1]} 章，已断 ${m.gap} 章（共出场 ${m.plots.length} 章）`)
        )
      );
    }
  }
  return lines.join('\n\n');
}

/** 一组：标题 + 最多 {@link CHECK_LIST_LIMIT} 行，多出来的说一句。 */
function section(title: string, items: string[]): string {
  const shown = items.slice(0, CHECK_LIST_LIMIT);
  const more = items.length > shown.length ? [`- 另有 ${items.length - shown.length} 条没列`] : [];
  return `## ${title}\n${[...shown, ...more].join('\n')}`;
}
