/**
 * 一章正文的**硬伤体检**：零模型调用、只读、绝不抛（第 1 / 4 条）。外部 agent 的 `check` 工具（单章模式）与 `write`
 * 落盘之后那一句「体检提示」共用这一份，对话页单章生成的提前登场名单（`generate.ts` 的 `planWriting`）也从这里取。
 *
 * 只查五件「写错了就是错」的事，全是 O(正文长度) 的确定性检查，复用已有的那几个函数：
 *
 * | 项 | 用的函数 |
 * |---|---|
 * | 结尾停在半句上 | `model/manuscriptCheck.ts` 的 `endsMidSentence` |
 * | 全书禁用词 | `views/checkTerms.ts` 的 `readBannedTerms` + `countBanned`（与写正文、编辑器体检同一份词表） |
 * | 平台敏感词 | `.novelwarden/sensitive.txt`（`model/sensitiveWords.ts` 解析，英文不分大小写，同编辑器体检） |
 * | 后几章才登场的人提前露脸 | `notYetOnStage` + `dropMentioned` + `findEarlyEntrances` |
 * | 开头重演上一章结尾 | `context/replay.ts` 的 `detectReplay` |
 *
 * **不在这里**：比喻词、分号、套话、对白占比这些文风微操（那是作者的口味，不是硬伤，编辑器体检与对话页生成的说明里有）；
 * 也不拿正则从正文里抓「新人物」（认人只认细纲与角色卡，第 14 条）。
 */
import { detectReplay, previousEnding } from '../context/replay';
import {
  EarlyEntrance,
  NotYet,
  countBanned,
  dropMentioned,
  endsMidSentence,
  findEarlyEntrances,
  locateTerms,
  notYetOnStage,
} from '../model/manuscriptCheck';
import { readTextIfExists } from '../model/fs';
import { Plot, isPlotFilled } from '../model/plotFile';
import { NovelProject } from '../model/project';
import { SensitiveTerm, parseSensitiveWords } from '../model/sensitiveWords';
import type { CharacterCard } from '../model/types';
import { readBannedTerms } from '../views/checkTerms';

/** 引一句原文时最多几个字。 */
const QUOTE_CHARS = 60;
/** 停在半句上时引结尾几个字。 */
const TAIL_CHARS = 20;

/**
 * 写第 `no` 章时「本章不出场」的名单：章号大于 `no`、`ahead` 章之内、排过的细纲里排了，而本章与前面各章细纲都没排过的人；
 * 本章细纲自己提到的不算（`dropMentioned`）。名字带上角色卡的别名，查正文时一起认。
 *
 * `ahead` 缺省不限（补写旧章时后面二十章才登场的人也不该露脸）；对话页单章生成传 `PLOT_AHEAD`，与执行卡点名的一致。
 * `plots` 由调用方给（外部 agent 这条路先经 `pairPlots` 滤掉孤儿）。纯函数。
 */
export function notYetFor(
  selfPlot: Plot | undefined,
  no: number | undefined,
  plots: readonly Plot[],
  cards: readonly Pick<CharacterCard, 'name' | 'aliases'>[],
  ahead = Number.POSITIVE_INFINITY
): NotYet[] {
  if (no === undefined) {
    return [];
  }
  const previous = plots.filter((p) => p.no < no).map((p) => ({ no: p.no, characters: p.characters ?? [] }));
  const later = plots
    .filter((p) => p.no > no && p.no <= no + ahead && isPlotFilled(p.sections))
    .map((p) => ({ no: p.no, characters: p.characters ?? [] }));
  const raw = notYetOnStage({ self: selfPlot?.characters ?? [], previous, ahead: later });
  const aliasMap = new Map(cards.map((c) => [c.name, c.aliases]));
  const enriched: NotYet[] = raw.map((item) => ({ ...item, aliases: aliasMap.get(item.name) ?? [] }));
  const selfText = selfPlot ? [selfPlot.title, ...Object.values(selfPlot.sections)].join('\n') : '';
  return selfText ? dropMentioned(enriched, selfText) : enriched;
}

/** 体检一章要的原料（{@link chapterCheckMaterial} 读盘取，测试可以手搭）。 */
export interface ChapterCheckMaterial {
  no: number;
  /** 这一章认下的细纲（`plotFor`）；没有是 undefined。 */
  plot?: Plot;
  /** 目标字数：细纲的 `targetWords`，没写取 `config.md` 的每章字数。 */
  targetWords?: number;
  /** 往前最近一章有字的正文：章号与结尾（`previousEnding`）。第 1 章、前面都没写时缺席。 */
  previous?: { no: number; tail: string };
  banned: string[];
  sensitive: SensitiveTerm[];
  notYet: NotYet[];
}

/** 读盘取第 `no` 章的体检原料。读不到的一样当没有（第 1 条：绝不抛）。 */
export async function chapterCheckMaterial(project: NovelProject, no: number): Promise<ChapterCheckMaterial> {
  const [plots, chapters, cards, banned, book, sensitiveRaw] = await Promise.all([
    project.listPlots().catch(() => []),
    project.listChapters().catch(() => []),
    project.listCharacters().catch(() => []),
    readBannedTerms(project).catch(() => [] as string[]),
    project.readBookConfig().catch(() => undefined),
    readTextIfExists(project.sensitivePath).catch(() => undefined),
  ]);
  const plot = project.plotFor(no, plots, chapters);
  const prev = chapters.filter((c) => c.order < no && c.wordCount > 0).sort((a, b) => b.order - a.order)[0];
  const tail = prev ? previousEnding(await project.readChapterText(prev).catch(() => '')) : '';
  const targetWords = plot?.targetWords ?? book?.wordsPerChapter;
  return {
    no,
    ...(plot ? { plot } : {}),
    ...(targetWords ? { targetWords } : {}),
    ...(prev && tail ? { previous: { no: prev.order, tail } } : {}),
    banned,
    sensitive: parseSensitiveWords(sensitiveRaw).terms,
    notYet: notYetFor(plot, no, project.pairPlots(plots, chapters), cards),
  };
}

/** 五项硬伤的命中。全空 = 全过。 */
export interface HardHits {
  /** 停在半句上：结尾那几个字。 */
  midSentence?: string;
  banned: { term: string; count: number }[];
  sensitive: { term: string; count: number; replacement?: string }[];
  early: EarlyEntrance[];
  /** 开头重演上一章结尾：上一章章号与重合的那一段。 */
  replay?: { no: number; quote: string };
}

/** 跑五项硬伤检查。纯函数。 */
export function hardHits(text: string, m: Pick<ChapterCheckMaterial, 'previous' | 'banned' | 'sensitive' | 'notYet'>): HardHits {
  const body = text ?? '';
  const trimmed = body.replace(/\s+$/u, '');
  const sensitive = locateTerms(
    body,
    m.sensitive.map((t) => t.term),
    { foldCase: true }
  )
    .map((h, i) => ({ term: h.term, count: h.offsets.length, replacement: m.sensitive[i].replacement }))
    .filter((x) => x.count > 0)
    .map((x) => (x.replacement !== undefined ? x : { term: x.term, count: x.count }));
  const verdict = m.previous ? detectReplay(m.previous.tail, body) : undefined;
  return {
    ...(endsMidSentence(body) ? { midSentence: Array.from(trimmed).slice(-TAIL_CHARS).join('') } : {}),
    banned: m.banned.length > 0 ? countBanned(body, m.banned) : [],
    sensitive,
    early: m.notYet.length > 0 ? findEarlyEntrances(body, m.notYet) : [],
    ...(verdict?.hit && verdict.quote && m.previous ? { replay: { no: m.previous.no, quote: verdict.quote } } : {}),
  };
}

/** 有没有命中任何一项。 */
export function hasHardHits(h: HardHits): boolean {
  return !!h.midSentence || h.banned.length > 0 || h.sensitive.length > 0 || h.early.length > 0 || !!h.replay;
}

/** 一项一句，全过是空数组。 */
export function describeHardHits(h: HardHits): string[] {
  const out: string[] = [];
  if (h.midSentence) {
    out.push(`结尾停在半句上（…${h.midSentence}）`);
  }
  if (h.banned.length > 0) {
    out.push(`禁用词：${h.banned.map((x) => `「${x.term}」${x.count} 次`).join('、')}`);
  }
  if (h.sensitive.length > 0) {
    out.push(
      `敏感词：${h.sensitive.map((x) => `「${x.term}」${x.count} 次${x.replacement !== undefined ? `（可换「${x.replacement}」）` : ''}`).join('、')}`
    );
  }
  if (h.early.length > 0) {
    out.push(`提前登场：${h.early.map((e) => `${e.name}（计划第 ${e.no} 章才登场）：「${e.quote}」`).join('；')}`);
  }
  if (h.replay) {
    out.push(`开头疑似重演第 ${h.replay.no} 章结尾：「${clip(h.replay.quote, QUOTE_CHARS)}」`);
  }
  return out;
}

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}
