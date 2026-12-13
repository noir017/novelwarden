/**
 * 一章「同步过没有、同步之后正文改了多少」的**唯一判据**（第 18 条）。
 *
 * 细纲的 `sourceHash` 记的是同步那一刻正文的指纹。正文现在的指纹（`Chapter.contentHash`）与它
 * 对得上就是「已同步」；对不上，但正文相对同步那一版只是**微改**（第 18 条 (c)，见 {@link isMinorEdit}），
 * 也按已同步算，只多一个「有微改」的标记——改几个错字、顺几句话不该让一整章退回待同步、
 * 推着作者花 6–8 次调用重新同步一遍。微改是扫章节时现算的（`NovelProject.scanChapters` 把
 * 结果记在 `Chapter.minorOf` 上），不落盘。
 *
 * 判据集中在这里：工程页、批量同步、MCP 的 check / catalog、叙事线与故事时间补记、设定记录、
 * 写作装配……凡是问「这一章的细纲还算不算数」的地方都调 {@link freshnessOf} / {@link isSynced}，
 * 不各自比指纹——口径分叉了，就会出现工程页说已同步、批量同步却又把它算进去。
 *
 * 纯函数，只 import 同为纯函数的 textHunks.ts。
 */
import { diffHunks, TextChange } from './textHunks';

/**
 * 这一章现在的同步状态：
 * - `none`：从没同步过（细纲没有 `sourceHash`，或者没有细纲）；
 * - `fresh`：同步之后正文一个字没改；
 * - `minor`：同步之后正文只有微改，按已同步算；
 * - `stale`：同步之后正文改过、不止微改（或者正文没了）。
 */
export type SyncFreshness = 'none' | 'fresh' | 'minor' | 'stale';

/** 判据要的正文那一半：`Chapter` 本身就满足。 */
export interface SyncChapterRef {
  contentHash: string;
  /** 正文相对这个同步指纹只是微改（扫章节时现算）。 */
  minorOf?: string;
}

/** 唯一判据。`sourceHash` 是细纲记的同步指纹，`chapter` 是这一章现在的正文（没有就是正文不在了）。 */
export function freshnessOf(sourceHash: string | undefined, chapter: SyncChapterRef | undefined): SyncFreshness {
  if (!sourceHash) {
    return 'none';
  }
  if (!chapter) {
    return 'stale';
  }
  if (sourceHash === chapter.contentHash) {
    return 'fresh';
  }
  return chapter.minorOf === sourceHash ? 'minor' : 'stale';
}

/** 细纲还算数：同步过，而且之后正文没改过或只有微改。 */
export function isSynced(sourceHash: string | undefined, chapter: SyncChapterRef | undefined): boolean {
  const f = freshnessOf(sourceHash, chapter);
  return f === 'fresh' || f === 'minor';
}

// ---------------------------------------------------------------- 微改（第 18 条 (c)）

/** 改动不超过这么多字（不计空白）一律算微改…… */
export const MINOR_EDIT_MIN_CHARS = 50;
/** ……长章按比例放宽：不超过同步那一版字数的这个比例。两者取大。 */
export const MINOR_EDIT_RATIO = 0.01;
/** 改动超过同步那一版字数的这个比例，同步前不先问模型「影不影响剧情」，直接完整同步。 */
export const JUDGE_MAX_RATIO = 0.3;
/** 比这短的名字不认（单字别名到处都是，会把每一处改动都认成「碰到了人名」）。 */
export const NAME_MIN_LENGTH = 2;

/** 正文相对同步那一版改了多少。 */
export interface EditMeasure {
  /** 改掉的字数：每一处改动取删掉的与新写的较长的一边，不计空白。 */
  changed: number;
  /** 同步那一版的字数（不计空白）。 */
  total: number;
  /** 改动处出现、消失或改动了的人名、别名、设定条目名。 */
  names: string[];
  /** 几处改动（坐标在同步那一版里）。 */
  hunks: TextChange[];
}

const visibleLength = (s: string): number => s.replace(/\s+/g, '').length;

function countOf(text: string, name: string): number {
  let n = 0;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
    n++;
  }
  return n;
}

/** 去掉两头相同的字；两边都不剩就是没改。 */
function trimCommon(at: number, removed: string, inserted: string): TextChange | undefined {
  const max = Math.min(removed.length, inserted.length);
  let p = 0;
  while (p < max && removed.charCodeAt(p) === inserted.charCodeAt(p)) {
    p++;
  }
  let q = 0;
  while (q < max - p && removed.charCodeAt(removed.length - 1 - q) === inserted.charCodeAt(inserted.length - 1 - q)) {
    q++;
  }
  const r = removed.slice(p, removed.length - q);
  const i = inserted.slice(p, inserted.length - q);
  return r || i ? { at: at + p, removed: r, inserted: i } : undefined;
}

/**
 * `diffHunks` 把挨着的几行改动并成一处、只去掉整处的两头——相邻两段各改一个字会被算成「两段之间全改了」。
 * 删的与写的行数一样时逐行再对一遍（改措辞不改分段，正是润色的样子）；行数不一样（加删了段落）照原样。
 */
function finer(h: TextChange): TextChange[] {
  const removed = h.removed.split(/(?<=\n)/);
  const inserted = h.inserted.split(/(?<=\n)/);
  if (removed.length < 2 || removed.length !== inserted.length) {
    return [h];
  }
  const out: TextChange[] = [];
  let at = h.at;
  for (let k = 0; k < removed.length; k++) {
    const c = trimCommon(at, removed[k], inserted[k]);
    if (c) {
      out.push(c);
    }
    at += removed[k].length;
  }
  return out;
}

/**
 * 量一量 `base`（同步那一版）改成 `current`（现在）改了多少、碰没碰到名字。
 *
 * 碰没碰到名字按**每一处改动的前后文窗口**数：窗口往两边各伸出「最长的名字 − 1」个字，同一个名字在
 * 改动前后的窗口里出现的次数不一样，就算碰到了——「林昭」改成「林晚」（改动只剩一个字）、在一句话里
 * 加上或删掉一个人都认得出；只在名字旁边改措辞则不算。
 */
export function measureEdit(base: string, current: string, names: readonly string[]): EditMeasure {
  const hunks = diffHunks(base, current).flatMap(finer);
  const usable = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= NAME_MIN_LENGTH))];
  const reach = usable.reduce((max, n) => Math.max(max, n.length), 0) - 1;
  let changed = 0;
  const touched = new Set<string>();
  for (const h of hunks) {
    changed += Math.max(visibleLength(h.removed), visibleLength(h.inserted));
    if (reach < 1) {
      continue;
    }
    const left = base.slice(Math.max(0, h.at - reach), h.at);
    const right = base.slice(h.at + h.removed.length, h.at + h.removed.length + reach);
    const before = left + h.removed + right;
    const after = left + h.inserted + right;
    for (const name of usable) {
      if (!touched.has(name) && countOf(before, name) !== countOf(after, name)) {
        touched.add(name);
      }
    }
  }
  return { changed, total: visibleLength(base), names: [...touched], hunks };
}

/** 微改的字数上限（同步那一版有 `total` 个字时）。 */
export function minorEditLimit(total: number): number {
  return Math.max(MINOR_EDIT_MIN_CHARS, Math.ceil(total * MINOR_EDIT_RATIO));
}

/** 微改：改动不超过上限，而且没碰到任何人名、别名、设定条目名。 */
export function isMinorEdit(m: Pick<EditMeasure, 'changed' | 'total' | 'names'>): boolean {
  return m.changed > 0 && m.names.length === 0 && m.changed <= minorEditLimit(m.total);
}

/** 改得太多，同步前不值得先问模型（直接完整同步）。 */
export function tooBigToJudge(m: Pick<EditMeasure, 'changed' | 'total'>): boolean {
  return m.changed > m.total * JUDGE_MAX_RATIO;
}
