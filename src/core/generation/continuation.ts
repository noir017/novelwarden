/**
 * 正文续写拼接与写后确定性体检（零模型调用）。
 *
 * Wave 3 砍掉 7 轮自动续写、早收尾切尾（rewindPoint）与无进展恢复链；
 * 保留手动「接着写」去重叠拼接（`joinContinuation`）与写后体检（`checkManuscriptNotes`）。
 */
import { StopSignal } from '../llm/provider';
import { MANUSCRIPT_DONE_RATIO } from '../model/pipeline';
import {
  CLICHE_LIMIT,
  COLLOQUIAL_SIMILE_LIMIT,
  DIALOGUE_FLOOR,
  EarlyEntrance,
  NotYet,
  SEMICOLON_LIMIT,
  SIMILE_LIMIT,
  countBanned,
  countCliches,
  countColloquialSimiles,
  countSemicolons,
  countSimiles,
  describeBanned,
  describeCliches,
  describeSimiles,
  dialogueShare,
  endsMidSentence,
  findEarlyEntrances,
  latinAcronyms,
} from '../model/manuscriptCheck';
import { detectReplay } from '../context/replay';

export { CONTINUE_TAIL_CHARS, continuationTail } from '../context/layers/render';

/** 续写开头与已写末尾重合至少这么多非空白字符才算重叠。 */
export const MIN_OVERLAP_CHARS = 48;
const OVERLAP_WINDOW = 1600;
const DUPLICATE_PARAGRAPH_CHARS = 40;

/** 目标字数的八成：到了这个数就算写够。 */
export function lowerBound(target: number): number {
  return Math.floor(target * MANUSCRIPT_DONE_RATIO);
}

/** 去掉模型自己加的界面话术与多余空行。 */
export function sanitizeAddition(text: string): string {
  return text
    .replace(/^\s*(?:点我继续生成后续内容|继续生成后续内容|请点击继续|未完待续)[。.！!…]*\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 去掉续写开头与已写末尾重叠的一截（按非空白字符比，≥ MIN_OVERLAP_CHARS）。 */
export function stripOverlap(existing: string, addition: string): string {
  const tail = existing.slice(-OVERLAP_WINDOW).replace(/\s+/g, '');
  const head = addition.slice(0, OVERLAP_WINDOW).replace(/\s+/g, '');
  const maximum = Math.min(tail.length, head.length);
  let overlap = 0;
  for (let length = maximum; length >= MIN_OVERLAP_CHARS; length--) {
    if (tail.slice(-length) === head.slice(0, length)) {
      overlap = length;
      break;
    }
  }
  if (overlap === 0) {
    return addition;
  }
  let consumed = 0;
  for (let i = 0; i < addition.length; i++) {
    if (!/\s/.test(addition[i])) {
      consumed++;
    }
    if (consumed >= overlap) {
      return addition.slice(i + 1).trimStart();
    }
  }
  return '';
}

function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function paragraphKey(p: string): string {
  return p.replace(/\s+/g, '');
}

/**
 * 把手动「接着写」的新增正文接到已写末尾：去话术、去重叠、去整段重复。
 */
export function joinContinuation(existing: string, addition: string): { text: string; added: string } {
  const base = existing.trim();
  const trimmed = stripOverlap(base, sanitizeAddition(addition));
  const seen = new Set(paragraphsOf(base).map(paragraphKey).filter((k) => k.length >= DUPLICATE_PARAGRAPH_CHARS));
  const kept: string[] = [];
  for (const p of paragraphsOf(trimmed)) {
    const key = paragraphKey(p);
    if (key.length >= DUPLICATE_PARAGRAPH_CHARS) {
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
    }
    kept.push(p);
  }
  const added = kept.join('\n\n');
  return { text: [base, added].filter(Boolean).join('\n\n'), added };
}

export interface ManuscriptCheckInput {
  /** 整章文本（或本次生成文本，用于检查全章指标）。 */
  fullText: string;
  /** 本次刚生成的新增文本（用于检查结尾截断与上一章重演）。 */
  addedText: string;
  stop?: StopSignal;
  targetWords?: number;
  totalWords: number;
  previousTail?: string;
  notYet?: readonly NotYet[];
  banned?: readonly string[];
}

export interface ManuscriptCheckOutput {
  notes: string[];
  replay?: string;
  earlyEntrances: EarlyEntrance[];
  truncated: boolean;
}

/**
 * 写后零模型确定性体检：禁词、比喻词、口语明喻、分号、高频套话、对白占比、英文缩写、提前登场、停在半句上、重演上一章结尾。
 * 只出提示说明，不改动正文。
 */
export function checkManuscriptNotes(input: ManuscriptCheckInput): ManuscriptCheckOutput {
  const notes: string[] = [];
  const { fullText, addedText, stop, targetWords, totalWords, previousTail, notYet, banned } = input;

  const midSentence = endsMidSentence(addedText);
  const truncated = stop === 'maxTokens' || midSentence;
  if (stop === 'maxTokens') {
    notes.push('这次输出撞上了长度上限（可能未写完），可写入后点「接着写」补完。');
  } else if (midSentence) {
    notes.push('结尾停在半句上（没有句末标点），可写入后点「接着写」接完。');
  } else if (stop === 'other') {
    notes.push('模型提前结束了输出（可能触发服务商限制），请检查结尾。');
  }

  if (targetWords && targetWords > 0 && totalWords < lowerBound(targetWords)) {
    notes.push(`目前共 ${totalWords} / ${targetWords} 字（不到目标的八成），写入后可点「接着写」追加。`);
  }

  let replay: string | undefined;
  if (previousTail) {
    const verdict = detectReplay(previousTail, addedText);
    if (verdict.hit && verdict.quote) {
      replay = verdict.quote;
      notes.push('开头与上一章结尾存在明显重合，请检查是否重演了上一章结尾。');
    }
  }

  const bannedHits = banned?.length ? countBanned(fullText, banned) : [];
  if (bannedHits.length > 0) {
    notes.push(`命中禁用词：${describeBanned(bannedHits)}。`);
  }

  const similes = countSimiles(fullText);
  if (similes > SIMILE_LIMIT) {
    notes.push(`比喻词偏多：${describeSimiles(fullText)}（上限 ${SIMILE_LIMIT} 次）。`);
  }

  const colloquial = countColloquialSimiles(fullText);
  if (colloquial > COLLOQUIAL_SIMILE_LIMIT) {
    notes.push(`口语明喻（「像……一样/似的/般」）用了 ${colloquial} 次（建议 ≤ ${COLLOQUIAL_SIMILE_LIMIT} 次）。`);
  }

  const semicolons = countSemicolons(fullText);
  if (semicolons > SEMICOLON_LIMIT) {
    notes.push(`中文分号用了 ${semicolons} 次（建议 ≤ ${SEMICOLON_LIMIT} 次，避免对称排比句）。`);
  }

  const cliches = countCliches(fullText);
  if (cliches > CLICHE_LIMIT) {
    notes.push(`高频网文套话偏多：${describeCliches(fullText)}（建议 ≤ ${CLICHE_LIMIT} 次）。`);
  }

  const share = dialogueShare(fullText);
  if (share !== undefined && share < DIALOGUE_FLOOR) {
    notes.push(`对白段占比约 ${Math.round(share * 100)}%（低于 ${Math.round(DIALOGUE_FLOOR * 100)}%），偏旁白叙述。`);
  }

  const acronyms = latinAcronyms(fullText);
  if (acronyms.length > 0) {
    notes.push(`出现英文缩写：${acronyms.join('、')}（注意贴合故事年代用词）。`);
  }

  const earlyEntrances = notYet?.length ? findEarlyEntrances(fullText, notYet) : [];
  if (earlyEntrances.length > 0) {
    notes.push(
      `疑似提前登场：${earlyEntrances.map((e) => `${e.name}（计划第 ${e.no} 章）`).join('、')}。`
    );
  }

  return { notes, replay, earlyEntrances, truncated };
}
