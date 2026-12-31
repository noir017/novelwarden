/**
 * 候选稿只读版本对比（B1.3）：对照选项推导与纯只读差异渲染。
 *
 * - 复用 `versionDiffCore.ts` 的行级（Myers）与字级差异算法及上限；
 * - 严格只读：不提供「用回这一处」「恢复整份」或任何写入/保存入口；
 * - 盲写稿绝不自动选择「原稿」，仅在作者主动选择后才请求原稿；
 * - 两端标明来源、版本与物理行号，增删同时以颜色、符号（`−`/`+`）与 `<del>`/`<ins>` 区分；
 * - 所有正文与元数据一律走 `textContent`，防 XSS。
 */
import { el } from '../dom';
import type {
  CandidateComparisonSource,
  CandidateReviewComparison,
  CandidateReviewDetail,
  CandidateVersionSummary,
} from '../protocol';
import { blockText, charDiff, diffLines, onlyWhitespace } from './versionDiffCore';
import type { DiffBlock, LineDiff } from './versionDiffCore';

/** 每处改动前后各保留几行未改动上下文。 */
const CONTEXT = 1;

export interface CandidateDiffStats {
  changes: number;
  removed: number;
  added: number;
  capped: boolean;
}

export interface RenderCandidateDiffOptions {
  expanded: ReadonlySet<number>;
  currentChange: number;
  onExpand: (leftStart: number) => void;
  formatCount: (words: number) => string;
  formatTime: (iso: string) => string;
}

/** 比较两个对照来源是否一致。 */
export function sameComparisonSource(
  a: CandidateComparisonSource | undefined,
  b: CandidateComparisonSource | undefined
): boolean {
  if (!a || !b || a.kind !== b.kind) {
    return false;
  }
  return a.kind === 'base' ? true : a.version === (b as { kind: 'version'; version: number }).version;
}

/** 当前所读版本的上一版版号（若为首版或没有更早版本，返回 undefined）。 */
export function previousVersionOf(detail: CandidateReviewDetail): number | undefined {
  let prev: number | undefined;
  for (const v of detail.versions) {
    if (v.n < detail.version && (prev === undefined || v.n > prev)) {
      prev = v.n;
    }
  }
  return prev;
}

/** 同稿除当前所读版本外的其他版本摘要（保持倒序）。 */
export function otherVersionsOf(detail: CandidateReviewDetail): CandidateVersionSummary[] {
  return detail.versions.filter((v) => v.n !== detail.version);
}

/** 当前固定版本是否存在至少一种可对比来源。 */
export function hasComparisonOption(detail: CandidateReviewDetail): boolean {
  return detail.baseAvailable || otherVersionsOf(detail).length > 0;
}

/**
 * 进入对比模式时的默认对照来源：
 * - 盲写稿（`rewrite`）绝不默认选原稿，优先上一版或同稿其他版本；若只有首版，返回 undefined 等待作者主动点击「对比原稿」；
 * - 从原稿改（`copy`）优先对比创建时原稿（若原稿未损坏），否则上一版或同稿其他版本；
 * - 新章（`new`）无原稿，优先上一版或同稿其他版本。
 */
export function defaultComparisonSource(
  detail: CandidateReviewDetail,
  baseDamaged: boolean
): CandidateComparisonSource | undefined {
  const prev = previousVersionOf(detail);
  const others = otherVersionsOf(detail);
  if (detail.mode === 'rewrite') {
    if (prev !== undefined) {
      return { kind: 'version', version: prev };
    }
    if (others.length > 0) {
      return { kind: 'version', version: others[0].n };
    }
    return undefined;
  }
  if (detail.baseAvailable && !baseDamaged) {
    return { kind: 'base' };
  }
  if (prev !== undefined) {
    return { kind: 'version', version: prev };
  }
  if (others.length > 0) {
    return { kind: 'version', version: others[0].n };
  }
  return undefined;
}

export function sourceShortLabel(source: CandidateComparisonSource): string {
  return source.kind === 'base' ? '创建时原稿' : `第 ${source.version} 版`;
}

/** 渲染只读候选稿对比视图，返回改动计数与降级标记。 */
export function renderCandidateDiff(
  container: HTMLElement,
  detail: CandidateReviewDetail,
  comparison: CandidateReviewComparison,
  opts: RenderCandidateDiffOptions
): CandidateDiffStats {
  container.replaceChildren();
  const wrap = el('div', 'cr-diff');
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', '候选稿只读版本对比');

  // 对比原稿时，标明当前正式正文是否后来变动或消失。
  if (comparison.source.kind === 'base') {
    if (comparison.origin === 'changed') {
      const notice = el('div', 'cr-notice is-warn cr-diff-origin-notice');
      notice.appendChild(el('span', 'cr-notice-text', '与创建时原稿对比，当前正文已变。'));
      wrap.appendChild(notice);
    } else if (comparison.origin === 'missing') {
      const notice = el('div', 'cr-notice is-warn cr-diff-origin-notice');
      notice.appendChild(el('span', 'cr-notice-text', '与创建时原稿对比，当前原章文件已不在原路径。'));
      wrap.appendChild(notice);
    } else if (comparison.origin === 'applied' || comparison.origin === 'earlier') {
      const notice = el('div', 'cr-notice is-info cr-diff-origin-notice');
      notice.appendChild(el('span', 'cr-notice-text', '与创建时原稿对比（正式正文已采纳过此候选稿）。'));
      wrap.appendChild(notice);
    }
  }

  const leftShort = sourceShortLabel(comparison.source);
  const rightShort = `第 ${detail.version} 版`;

  // 两端来源栏（桌面左右并排，窄屏上下堆叠）。
  const cols = el('div', 'cr-diff-cols');
  const leftHead = el('div', 'cr-diff-col cr-diff-col-left');
  leftHead.appendChild(el('span', 'cr-diff-badge is-del', '− 删'));
  const leftMetaParts = [
    leftShort,
    opts.formatCount(comparison.compareWords),
    comparison.compareBy ?? '',
    comparison.compareAt ? opts.formatTime(comparison.compareAt) : '',
  ].filter(Boolean);
  leftHead.appendChild(el('span', 'cr-diff-col-text', leftMetaParts.join(' · ')));

  const rightHead = el('div', 'cr-diff-col cr-diff-col-right');
  rightHead.appendChild(el('span', 'cr-diff-badge is-add', '+ 增'));
  const rightMetaParts = [
    `${rightShort}${detail.isCurrent ? '（最新）' : '（旧版）'}`,
    opts.formatCount(detail.words),
    detail.by ?? '',
    detail.at ? opts.formatTime(detail.at) : '',
  ].filter(Boolean);
  rightHead.appendChild(el('span', 'cr-diff-col-text', rightMetaParts.join(' · ')));

  cols.append(leftHead, rightHead);
  wrap.appendChild(cols);

  const diff = diffLines(comparison.compareText, detail.text);
  const body = el('div', 'cr-diff-body');
  wrap.appendChild(body);
  container.appendChild(wrap);

  if (diff.changes === 0) {
    if (onlyWhitespace(diff)) {
      body.appendChild(
        el('p', 'cr-diff-note is-whitespace', '仅有空白变化（空行、缩进或行尾空格不同），正文文字完全一致。')
      );
    } else {
      body.appendChild(el('p', 'cr-diff-note is-same', '两端内容完全一致，没有文字变化。'));
    }
    return { changes: 0, removed: 0, added: 0, capped: false };
  }

  let removed = 0;
  let added = 0;
  let changeIndex = 0;
  let capped = !!diff.lineEditCapped;

  diff.blocks.forEach((block, idx) => {
    if (block.kind === 'same') {
      renderSameBlock(body, diff, block, idx === 0, idx === diff.blocks.length - 1, opts);
      return;
    }
    const res = renderChangeBlock(body, diff, block, changeIndex, opts.currentChange, leftShort, rightShort);
    removed += res.removed;
    added += res.added;
    if (res.capped) {
      capped = true;
    }
    changeIndex += 1;
  });

  if (capped) {
    const capNotice = el('div', 'cr-notice is-info cr-diff-cap-notice');
    capNotice.appendChild(
      el('span', 'cr-notice-text', '文本较长或改动幅度较大，部分区域已降级为按行标示。')
    );
    wrap.insertBefore(capNotice, cols);
  }

  return { changes: diff.changes, removed, added, capped };
}

function renderSameBlock(
  body: HTMLElement,
  diff: LineDiff,
  block: DiffBlock,
  first: boolean,
  last: boolean,
  opts: RenderCandidateDiffOptions
): void {
  const leftLines = diff.left.slice(block.left[0], block.left[1]);
  const rightLines = diff.right.slice(block.right[0], block.right[1]);
  const count = leftLines.length;
  const keepHead = first ? 0 : CONTEXT;
  const keepTail = last ? 0 : CONTEXT;
  const box = el('div', 'cr-diff-same');

  const appendLine = (i: number) => {
    const row = el('div', 'cr-diff-line cr-diff-line-same');
    const lNo = leftLines[i]?.lineNo;
    const rNo = rightLines[i]?.lineNo;
    const lnLeft = el('span', 'cr-diff-ln is-left', lNo !== undefined ? String(lNo) : '');
    lnLeft.title = lNo !== undefined ? `对照第 ${lNo} 行` : '';
    const lnRight = el('span', 'cr-diff-ln is-right', rNo !== undefined ? String(rNo) : '');
    lnRight.title = rNo !== undefined ? `当前第 ${rNo} 行` : '';
    const sign = el('span', 'cr-diff-sign', ' ');
    sign.setAttribute('aria-hidden', 'true');
    const txt = el('span', 'cr-diff-text', leftLines[i]?.text ?? '');
    row.append(lnLeft, lnRight, sign, txt);
    box.appendChild(row);
  };

  if (opts.expanded.has(block.left[0]) || count <= keepHead + keepTail + 1) {
    for (let i = 0; i < count; i++) {
      appendLine(i);
    }
  } else {
    for (let i = 0; i < keepHead; i++) {
      appendLine(i);
    }
    const hidden = count - keepHead - keepTail;
    const fold = el('button', 'cr-diff-fold', `⋯ 相同的 ${hidden} 段 ⋯`);
    fold.type = 'button';
    fold.title = '展开未改动段落';
    fold.addEventListener('click', () => opts.onExpand(block.left[0]));
    box.appendChild(fold);
    for (let i = count - keepTail; i < count; i++) {
      appendLine(i);
    }
  }
  body.appendChild(box);
}

function renderChangeBlock(
  body: HTMLElement,
  diff: LineDiff,
  block: DiffBlock,
  index: number,
  currentChange: number,
  leftShort: string,
  rightShort: string
): { removed: number; added: number; capped: boolean } {
  const a = blockText(diff, block, 'left');
  const b = blockText(diff, block, 'right');
  const marks = charDiff(a, b);
  const box = el('div', 'cr-diff-change');
  box.dataset.change = String(index);
  if (index === currentChange) {
    box.classList.add('current');
  }

  const leftSlice = diff.left.slice(block.left[0], block.left[1]);
  const rightSlice = diff.right.slice(block.right[0], block.right[1]);

  const renderSide = (
    cls: string,
    sideLabel: string,
    lines: typeof leftSlice,
    ranges: [number, number][] | undefined,
    tag: 'del' | 'ins'
  ) => {
    const cell = el('div', `cr-diff-side ${cls}`);
    const tagBar = el('div', 'cr-diff-side-tag', sideLabel);
    cell.appendChild(tagBar);
    if (lines.length === 0) {
      cell.appendChild(el('div', 'cr-diff-empty', tag === 'del' ? '（对照端无此段）' : '（此版已删除）'));
      return cell;
    }
    let at = 0;
    const sym = tag === 'del' ? '−' : '+';
    const symLabel = tag === 'del' ? '删除' : '新增';
    for (const line of lines) {
      const row = el('div', 'cr-diff-line');
      const ln = el('span', 'cr-diff-ln', String(line.lineNo));
      ln.setAttribute('aria-label', `${tag === 'del' ? '对照' : '当前'}第 ${line.lineNo} 行`);
      const sign = el('span', `cr-diff-sign ${tag === 'del' ? 'is-del' : 'is-add'}`, sym);
      sign.setAttribute('aria-label', symLabel);
      const txt = el('span', 'cr-diff-text');
      appendMarked(txt, line.text, at, ranges ?? [[at, at + line.text.length]], tag);
      row.append(ln, sign, txt);
      cell.appendChild(row);
      at += line.text.length + 1;
    }
    return cell;
  };

  box.append(
    renderSide('cr-diff-old', `− 删 · ${leftShort}`, leftSlice, marks?.left, 'del'),
    renderSide('cr-diff-new', `+ 增 · ${rightShort}`, rightSlice, marks?.right, 'ins')
  );
  body.appendChild(box);

  const count = (text: string, ranges: [number, number][] | undefined) =>
    (ranges ? ranges.map(([s, e]) => text.slice(s, e)).join('') : text).replace(/\s+/g, '').length;
  return {
    removed: count(a, marks?.left),
    added: count(b, marks?.right),
    capped: marks === undefined,
  };
}

function appendMarked(
  row: HTMLElement,
  text: string,
  offset: number,
  ranges: [number, number][],
  tag: 'del' | 'ins'
): void {
  let pos = 0;
  for (const [s, e] of ranges) {
    const from = Math.max(s - offset, pos);
    const to = Math.min(e - offset, text.length);
    if (to <= from) {
      continue;
    }
    if (from > pos) {
      row.appendChild(document.createTextNode(text.slice(pos, from)));
    }
    row.appendChild(el(tag, undefined, text.slice(from, to)));
    pos = to;
  }
  if (pos < text.length) {
    row.appendChild(document.createTextNode(text.slice(pos)));
  }
}
