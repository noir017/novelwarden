/**
 * 角色此刻的处境：**现算、不落盘**（一类信息一个写入处，docs/design/specs/2026-12-02-single-source-design.md）。
 *
 * 某一章之后谁变成什么样，只写在那一章细纲的「状态变更」里，一人一行：
 *
 * ```markdown
 * ## 状态变更
 * - 林昭：左臂骨折未愈，已与沈青结盟
 * - 沈青：暴露了沈家旧部的身份
 * ```
 *
 * 写的是这一章**之后**她处于什么样子（结果，不是增量），所以截至某一章的处境就是更早各章里提到她的最近那一行。
 * 角色卡上没有这一节：卡的底稿只放不随章节变的事，长期改变记在卡上的「变化」一节（model/slice.ts）。
 *
 * 认人：行首写了「名字：」的按名字（或别名）认；没写的整行里出现了名字（或别名）就算她的。手改的、模型写成一段话的
 * 都按这条认，认不出就不算（第 1 条，绝不抛）。纯函数、零 I/O。
 */
import { hasContent } from './markdown';

/** 「状态变更」里的一行。`name` 是行首「名字：」里的名字，没写是 undefined。 */
export interface StateLine {
  name?: string;
  text: string;
}

/** 某个人截至某章的处境：第几章之后、那一行写的什么（同一章提到她好几行时用「；」连起来）。 */
export interface CastState {
  chapter: number;
  text: string;
}

/** 行首的名字最长几个字：再长就是一句话了，不当名字。 */
const NAME_MAX = 12;
const NAME_HEAD = /^([^：:，。,；;、\s][^：:，。,；;]{0,11})[：:]\s*(.+)$/u;

/** 把「状态变更」一节拆成一行一条。空的、「无」不算。 */
export function parseStateLines(section: string | undefined): StateLine[] {
  if (!hasContent(section)) {
    return [];
  }
  const out: StateLine[] = [];
  for (const raw of (section ?? '').split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*+]|\d+[.、)])\s*/, '').trim();
    if (!line || line === '无' || line === '（无）') {
      continue;
    }
    const m = NAME_HEAD.exec(line);
    if (m && m[1].trim().length <= NAME_MAX) {
      out.push({ name: m[1].trim(), text: m[2].trim() });
    } else {
      out.push({ text: line });
    }
  }
  return out;
}

/** 一行算不算这个人的：行首名字是她的名字或别名；没写名字的，整行里出现了（两个字以上的）名字或别名。 */
export function stateLineIsFor(line: StateLine, names: readonly string[]): boolean {
  const known = names.map((n) => n.trim()).filter(Boolean);
  if (line.name !== undefined) {
    return known.includes(line.name);
  }
  return known.some((n) => n.length >= 2 && line.text.includes(n));
}

/** 细纲里算处境要用的那一点：章号与「状态变更」一节。 */
export interface StateSource {
  no: number;
  sections: { 状态变更: string };
}

/**
 * 这个人在第 `before` 章开始时的处境：章号小于 `before` 的细纲里，最近一章提到她的那几行。
 * `before` 给 `Infinity` 就是全书写到哪算到哪。一行都没提到过她是 undefined。
 */
export function stateOf(names: readonly string[], plots: readonly StateSource[], before: number): CastState | undefined {
  let best: CastState | undefined;
  for (const plot of plots) {
    if (plot.no >= before || (best && plot.no <= best.chapter)) {
      continue;
    }
    const lines = parseStateLines(plot.sections.状态变更).filter((l) => stateLineIsFor(l, names));
    if (lines.length > 0) {
      best = { chapter: plot.no, text: lines.map((l) => l.text).join('；') };
    }
  }
  return best;
}

/** 「状态变更」里的一句：哪一章、行首写的是谁（没写是 undefined）、说了什么。 */
export interface StateClause {
  chapter: number;
  name?: string;
  text: string;
}

/**
 * 第 `after` 章之后、第 `before` 章之前「状态变更」里的每一句，按章号升序、一句一条（「；」「。」处切开）。{@link stateOf} 只给最近一次，
 * 中间的转折（通过考核、伤好了）会被后来的盖住；一行里常写着好几件事，拿整行去比也比不出哪一件讲的是同一件事。
 */
export function stateClausesBetween(plots: readonly StateSource[], after: number, before: number): StateClause[] {
  return plots
    .filter((p) => p.no > after && p.no < before)
    .sort((a, b) => a.no - b.no)
    .flatMap((p) =>
      parseStateLines(p.sections.状态变更).flatMap((line) =>
        line.text
          .split(/[；;。]/u)
          .map((text) => text.trim())
          .filter(Boolean)
          .map((text) => ({ chapter: p.no, ...(line.name !== undefined ? { name: line.name } : {}), text }))
      )
    );
}

/** 「第 5 章之后：左臂骨折未愈」。界面与装配共用这一个说法。 */
export function describeCastState(state: CastState | undefined): string {
  return state ? `第 ${state.chapter} 章之后：${state.text}` : '';
}

/** 处境取自哪一种细纲：同步过的（`finalized`，正文写成之后照正文反推的实际）或还没同步的（`planned`，写之前的计划）。 */
export type CastStateSource = 'finalized' | 'planned';

/** 算处境的细纲，带它同步过没有（取数那一半判：有 `sourceHash`、正文还在）。 */
export interface SyncedStateSource extends StateSource {
  synced: boolean;
}

/** 带来源的处境。 */
export interface SourcedCastState extends CastState {
  source: CastStateSource;
}

/**
 * 第 `before` 章开始时的处境，**同步过的优先**（第 14 条：定稿过的细纲才是真相）：
 *
 * - `best`：同步过的细纲里最近一章提到她的；同步过的一行都没提到她时，退到没同步的计划里最近那一章。
 * - `newerPlan`：比 `best` 更晚、还没同步的计划里也写了她的处境（第 N−1 章写了没同步时最常见），单列出来，调用方决定说不说。
 *
 * 孤儿细纲由调用方先经 `pairPlots` 滤掉。纯函数，一行都没提到过她时两项都缺席。
 */
export function sourcedStateOf(
  names: readonly string[],
  plots: readonly SyncedStateSource[],
  before: number
): { best?: SourcedCastState; newerPlan?: SourcedCastState } {
  const finalized = stateOf(names, plots.filter((p) => p.synced), before);
  const planned = stateOf(names, plots.filter((p) => !p.synced), before);
  if (finalized) {
    return {
      best: { ...finalized, source: 'finalized' },
      ...(planned && planned.chapter > finalized.chapter ? { newerPlan: { ...planned, source: 'planned' } } : {}),
    };
  }
  return planned ? { best: { ...planned, source: 'planned' } } : {};
}

/** 「第 5 章之后（已同步）：左臂骨折未愈」。 */
export function describeSourcedState(state: SourcedCastState | undefined): string {
  return state ? `第 ${state.chapter} 章之后（${state.source === 'finalized' ? '已同步' : '未同步计划'}）：${state.text}` : '';
}
