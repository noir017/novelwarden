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
  endsMidSentence,
  findEarlyEntrances,
  locateTerms,
  notYetFor,
} from '../model/manuscriptCheck';
import { readTextIfExists } from '../model/fs';
import { Plot } from '../model/plotFile';
import { NovelProject } from '../model/project';
import { SensitiveTerm, parseSensitiveWords } from '../model/sensitiveWords';
import type { Chapter, CharacterCard } from '../model/types';
import { describeError, scoped } from '../runtime/logger';
import { readBannedTerms } from '../views/checkTerms';

const log = scoped('体检');

export { notYetFor } from '../model/manuscriptCheck';

/** 引一句原文时最多几个字。 */
const QUOTE_CHARS = 60;
/** 停在半句上时引结尾几个字。 */
const TAIL_CHARS = 20;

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
  /**
   * 读的时候出错的原料（没有这份文件不算出错）。靠它们查的几项没有结论，调用方要说「检查失败」，不能当成没有命中。
   */
  unread?: string[];
}

/**
 * 读盘取第 `no` 章的体检原料。绝不抛（第 1 条）：读不出来的当没有，记进 `unread`。
 * 同号有几份正文时给 `relPath` 点名查的是哪一份，细纲取它镜像的那一份；不给就按章号认。
 */
export async function chapterCheckMaterial(
  project: NovelProject,
  no: number,
  opts: { relPath?: string } = {}
): Promise<ChapterCheckMaterial> {
  const unread: string[] = [];
  const orElse =
    <T>(what: string, fallback: T) =>
    (err: unknown): T => {
      unread.push(what);
      log.warn(`体检第 ${no} 章时读不出${what}`, describeError(err));
      return fallback;
    };
  const [plots, chapters, cards, banned, book, sensitiveRaw] = await Promise.all([
    project.listPlots().catch(orElse('细纲', [] as Plot[])),
    project.listChapters().catch(orElse('章节列表', [] as Chapter[])),
    project.listCharacters().catch(orElse('角色卡', [] as CharacterCard[])),
    readBannedTerms(project).catch(orElse('禁用词表', [] as string[])),
    project.readBookConfig().catch(orElse('小说配置', undefined)),
    readTextIfExists(project.sensitivePath).catch(orElse('敏感词表', undefined)),
  ]);
  const mirror = opts.relPath !== undefined ? project.plotPathForChapter(opts.relPath) : undefined;
  const plot = mirror !== undefined ? plots.find((p) => p.relPath === mirror) : project.plotFor(no, plots, chapters);
  const prev = chapters.filter((c) => c.order < no && c.wordCount > 0).sort((a, b) => b.order - a.order)[0];
  const tail = prev ? previousEnding(await project.readChapterText(prev).catch(orElse('上一章正文', ''))) : '';
  const targetWords = plot?.targetWords ?? book?.wordsPerChapter;
  return {
    no,
    ...(plot ? { plot } : {}),
    ...(targetWords ? { targetWords } : {}),
    ...(prev && tail ? { previous: { no: prev.order, tail } } : {}),
    banned,
    sensitive: parseSensitiveWords(sensitiveRaw).terms,
    notYet: notYetFor(plot, no, project.pairPlots(plots, chapters), cards),
    ...(unread.length > 0 ? { unread: unread.sort() } : {}),
  };
}

/** 原料没读全时的那一句；都读到了是 undefined。 */
export function describeUnread(m: Pick<ChapterCheckMaterial, 'unread'>): string | undefined {
  return m.unread?.length
    ? `检查失败：${m.unread.join('、')}读不出来，靠它们查的几项没有结论，不能当作没有命中。`
    : undefined;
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

/**
 * 改之前与改之后两份命中对着看：`added` 新冒出来的、`kept` 两边都有的、`removed` 改掉了的。词按次数算——原来 2 次、
 * 现在 3 次，是原有 2 次、新增 1 次；其余几项只看有没有（引的原文以改后那份为准）。纯函数。
 */
export function compareHardHits(before: HardHits, after: HardHits): { added: HardHits; kept: HardHits; removed: HardHits } {
  const terms = <T extends { term: string; count: number }>(a: readonly T[], b: readonly T[], pick: (was: number, now: number) => number): T[] => {
    const counts = (list: readonly T[]) => new Map(list.map((x) => [x.term, x.count]));
    const [was, now] = [counts(a), counts(b)];
    const all = new Map([...a, ...b].map((x) => [x.term, x]));
    return [...all.values()].map((x) => ({ ...x, count: pick(was.get(x.term) ?? 0, now.get(x.term) ?? 0) })).filter((x) => x.count > 0);
  };
  const part = (pick: (was: number, now: number) => number, from: HardHits, want: (inBefore: boolean, inAfter: boolean) => boolean): HardHits => {
    const names = (h: HardHits) => new Set(h.early.map((e) => e.name));
    const [was, now] = [names(before), names(after)];
    return {
      ...(from.midSentence && want(!!before.midSentence, !!after.midSentence) ? { midSentence: from.midSentence } : {}),
      banned: terms(before.banned, after.banned, pick),
      sensitive: terms(before.sensitive, after.sensitive, pick),
      early: from.early.filter((e) => want(was.has(e.name), now.has(e.name))),
      ...(from.replay && want(!!before.replay, !!after.replay) ? { replay: from.replay } : {}),
    };
  };
  return {
    added: part((was, now) => now - was, after, (b, a) => a && !b),
    kept: part(Math.min, after, (b, a) => a && b),
    removed: part((was, now) => was - now, before, (b, a) => b && !a),
  };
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
