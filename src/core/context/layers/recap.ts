/**
 * 「近—中—远」三层剧情回顾里的远景与中景（近景是前几章细纲 `plotPrev` 与前文正文 `manuscriptFull`），严格只看第 N 章之前：
 *
 * - **远景 `globalSummary`**：分段的全文大纲（model/globalSummary.ts 的 `sliceGlobalSummary`），只带区间整段在 N 之前的段；跨过或
 *   晚于 N 的段不带，老文件（没有区间头）覆盖到的章不早于 N 时整份不带——都记一条 excluded 说明原因（第 2 条：按设计没列）。
 *   一段一条，两档（整段 → 一句话），近的先交（预算紧时先保近的；`write` 拼消息时按章号排回去）。
 * - **中景 `recap`**（前情梗概带）：早于前几章细纲窗口、又没被已带上的那几段覆盖的章——包括跨过 N 被跳过的那一段里 N 之前的章——
 *   从近到远读细纲「梗概」现拼一章一行，**不调模型**（第 4 条），最多 `recapChapters` 章；更早没列的、没写梗概的写进说明。
 *
 * 单章同步不自动更新全文大纲（第 4 条）；落后多了由写前简报的切片头提示（tools/novel/brief.ts）。
 */
import { CONTEXT_DETAIL_LABEL } from '../../model/contextDetail';
import { hasContent } from '../../model/markdown';
import { GlobalSlice, parseGlobalSummary, rangeLabel, renderGlobalSegment, sliceGlobalSummary } from '../../model/globalSummary';
import type { Assembly, LayerFn } from './assembly';
import { PLOT_LINE_CHARS, demoteHeadings, squeeze } from './render';

/** 一段大纲降成一句话时留几个字。 */
const SEGMENT_LINE_CHARS = 120;

interface GlobalView {
  slice: GlobalSlice;
  source: string;
}

/** 一次装配共用的全文大纲切片；没有全文大纲（或只是占位）是 undefined。 */
function globalSliceOf(a: Assembly): Promise<GlobalView | undefined> {
  return a.share('globalSlice', async () => {
    const body = await a.project.readGlobalSummary().catch(() => '');
    const doc = parseGlobalSummary(body);
    if (!doc.legacy && doc.segments.length === 0) {
      return undefined;
    }
    const manifest = await a.project.readManifest().catch(() => undefined);
    return { slice: sliceGlobalSummary(doc, a.focus.no, manifest?.globalSummaryThrough), source: a.project.relPath(a.project.globalSummaryPath) };
  });
}

/** 前几章细纲窗口从哪一章起（没有窗口就是本章）：中景只看它之前的章。 */
function windowStartOf(a: Assembly): number {
  return a.focus.prevPlots[0]?.no ?? a.focus.no;
}

/** 前几章细纲窗口之前还有没有章：一章都没有时 `brief` 不出「没有」占位（前几章细纲就是全部前情）。 */
function hasEarlier(a: Assembly): boolean {
  const start = windowStartOf(a);
  return a.focus.previous.some((r) => r.no < start);
}

/** 去掉标题行，压成一行截短。 */
function lineOf(text: string, max: number): string {
  return squeeze(
    text
      .split('\n')
      .filter((l) => !/^#{1,6}\s/.test(l.trim()))
      .join(' '),
    max
  );
}

export const globalSummary: LayerFn = async (a, spec) => {
  const view = await globalSliceOf(a);
  const no = a.focus.no;
  const brief = a.request.mode === 'brief';
  const source = view?.source ?? a.project.relPath(a.project.globalSummaryPath);
  const base = { kind: 'globalSummary' as const, priority: spec.priority, source };
  if (!view) {
    if (brief && hasEarlier(a)) {
      a.offer({ ...base, id: 'globalSummary:none', label: '全文大纲', variants: [{ level: 'full', text: '（还没有全文大纲：更早的章见前情梗概）' }] });
    }
    return;
  }
  const { slice } = view;
  const shown = (text: string) => (brief ? demoteHeadings(text) : text);
  // 近的先交：预算紧时先保住离本章近的段（id 尾巴是区间末章，`write` 拼消息时据此排回章号顺序）。
  for (const seg of [...slice.segments].reverse()) {
    const range = rangeLabel(seg);
    a.offer({
      ...base,
      id: `globalSummary:${seg.from}:${seg.to}`,
      label: `全文大纲 · ${range}${seg.title ? ` · ${seg.title}` : ''}`,
      variants: [
        { level: 'full', text: shown(renderGlobalSegment(seg)) },
        { level: 'line', text: `- ${range}${seg.title ? ` · ${seg.title}` : ''}：${lineOf(seg.text, SEGMENT_LINE_CHARS)}` },
      ],
    });
  }
  if (slice.legacy) {
    const unknown = slice.legacyThrough === undefined && Number.isFinite(no);
    a.offer({
      ...base,
      id: 'globalSummary',
      label: slice.legacyThrough !== undefined ? `全文大纲（截至第 ${slice.legacyThrough} 章）` : '全文大纲',
      ...(unknown ? { note: '全文大纲没记覆盖到第几章：可能写着本章之后的事，别照搬' } : {}),
      variants: [
        { level: 'full', text: shown(slice.legacy) },
        { level: 'line', text: `- 全文大纲${slice.legacyThrough !== undefined ? `（截至第 ${slice.legacyThrough} 章）` : ''}：${lineOf(slice.legacy, SEGMENT_LINE_CHARS)}` },
      ],
    });
  }
  const notes: string[] = [];
  if (slice.skipped.length > 0) {
    const crossing = slice.skipped.filter((s) => s.from < no);
    const from = crossing.length > 0 ? Math.min(...crossing.map((s) => s.from)) : undefined;
    notes.push(
      `全文大纲的 ${slice.skipped.map(rangeLabel).join('、')} 跨过或晚于第 ${no} 章，按防剧透没带` +
        (from !== undefined ? `（第 ${from}–${no - 1} 章由前情梗概一章一行补上）` : '')
    );
  }
  if (slice.legacySkipped) {
    notes.push(`全文大纲旧版（没有章号区间）覆盖到第 ${slice.legacyThrough} 章、不早于第 ${no} 章，按防剧透整份没带（重建全文大纲会按章号分段）`);
  }
  if (notes.length > 0) {
    a.reject({ ...base, id: 'design:globalSummary', label: '全文大纲', text: '' }, 'excluded', notes.join('；'));
  }
  if (brief && slice.segments.length === 0 && !slice.legacy) {
    a.offer({ ...base, id: 'globalSummary:none', label: '全文大纲', variants: [{ level: 'full', text: '（全文大纲里没有整段在本章之前的阶段：更早的章见前情梗概）' }] });
  }
};

export const recap: LayerFn = async (a, spec) => {
  const view = await globalSliceOf(a);
  const covers = view ? view.slice.covers : () => false;
  const windowStart = windowStartOf(a);
  const candidates = a.focus.previous.filter((r) => r.no < windowStart && !covers(r.no)).reverse();
  const cap = a.limits.recapChapters;
  const lines: { no: number; text: string }[] = [];
  let blank = 0;
  let i = 0;
  for (; i < candidates.length && lines.length < cap; i++) {
    const ref = candidates[i];
    const synopsis = ref.plot?.sections.梗概?.trim() ?? '';
    if (!ref.plot || !hasContent(synopsis)) {
      blank++;
      continue;
    }
    const tag = ref.plot.sourceHash ? '' : ref.chapter && ref.chapter.wordCount > 0 ? '（计划，未同步）' : '（计划）';
    lines.push({ no: ref.no, text: `- 第 ${ref.no} 章${ref.title ? `《${ref.title}》` : ''}${tag}：${squeeze(synopsis, PLOT_LINE_CHARS)}` });
  }
  const beyond = candidates.length - i;
  const notes = [
    beyond > 0 ? `更早还有 ${beyond} 章没进全文大纲、也没列（前情梗概最多 ${cap} 章，上下文详细度「${CONTEXT_DETAIL_LABEL[a.detail]}」）` : '',
    blank > 0 ? `${blank} 章细纲没写梗概，没列` : '',
  ].filter(Boolean);
  const base = { kind: 'recap' as const, priority: spec.priority, label: '前情梗概' };

  if (a.request.mode === 'brief') {
    for (const l of lines) {
      a.offer({ ...base, id: `recap:${l.no}`, label: `前情梗概 · 第 ${l.no} 章`, variants: [{ level: 'full', text: l.text }] });
    }
    if (lines.length === 0 && hasEarlier(a)) {
      a.offer({ ...base, id: 'recap:none', variants: [{ level: 'full', text: '（更早的章都已在全文大纲里）' }] });
    }
    if (notes.length > 0) {
      a.reject({ ...base, id: 'design:recap', text: '' }, 'excluded', `前情梗概按设计没列：${notes.join('；')}`);
    }
    return;
  }

  if (lines.length === 0) {
    return;
  }
  const id = 'recap';
  if (a.excluded.has(id)) {
    a.admit({ ...base, id, text: '' });
    return;
  }
  // 近的先占预算：放不下从最早的那几行去掉；给模型看时按章号从早到晚。
  const textOf = (k: number) =>
    lines
      .slice(0, k)
      .reverse()
      .map((l) => l.text)
      .join('\n');
  let keep = lines.length;
  while (keep > 0 && a.measure(textOf(keep)) > a.remaining) {
    keep--;
  }
  const span = `第 ${lines[lines.length - 1].no}–${lines[0].no} 章里没进全文大纲的 ${lines.length} 章，读细纲梗概现拼`;
  if (keep === 0) {
    a.reject({ ...base, id, text: '' }, 'dropped', [span, '预算不足', ...notes].join('；'));
    return;
  }
  const text = textOf(keep);
  a.accept(
    {
      ...base,
      id,
      text,
      status: keep < lines.length ? 'degraded' : 'included',
      note: [span, keep < lines.length ? `预算不足，只带最近 ${keep} 章` : '', ...notes].filter(Boolean).join('；'),
    },
    a.measure(text)
  );
};
