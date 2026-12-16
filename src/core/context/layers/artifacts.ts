import { plotLabel } from '../../model/pipeline';
import { freshnessOf } from '../../model/syncFresh';
import { hasContent, stringifySections } from '../../model/markdown';
import { createLoreLookup } from '../../model/loreFile';
import { Plot, sectionLine } from '../../model/plotFile';
import { SETTING_DOC_HEADING, SETTING_FILE_DOCS, SETTING_SECTION_KEYS, SettingFileDoc } from '../../model/settingFile';
import type { Assembly, LayerFn } from './assembly';
import { LayerSpec, isProseMode } from '../types';
import { briefPlotAhead, briefPlotPrev, briefWhole } from './brief';
import { PROSE_OMIT_SECTIONS, clipLine, plotPrevVariants, renderPlot } from './render';
import { loreIndexOf } from './select';

const GUIDANCE_KEY = '全局要求';

/** 写正文与自由讨论用的架构：小说配置（除全局要求）、全书走向，一件一条。 */
export const settingForProse: LayerFn = async (a, spec) => {
  await admitSettingDocs(a, spec, { config: [GUIDANCE_KEY] });
};

async function admitSettingDocs(a: Assembly, spec: LayerSpec, omit: Partial<Record<SettingFileDoc, string[]>> = {}): Promise<void> {
  for (const doc of SETTING_FILE_DOCS) {
    const parsed = await a.project.readSettingDoc(doc);
    const keys = SETTING_SECTION_KEYS[doc].filter((k) => !(omit[doc] ?? []).includes(k));
    const body = stringifySections(parsed.sections, keys);
    if (!body.trim()) {
      continue;
    }
    a.admit(
      {
        id: `setting:${doc}`,
        kind: 'setting',
        priority: spec.priority,
        label: SETTING_DOC_HEADING[doc],
        source: parsed.relPath,
        text: `【${SETTING_DOC_HEADING[doc]}】\n${body}`,
        note: omit[doc]?.length ? `不含${omit[doc]!.map((k) => `「${k}」`).join('')}（单独带）` : undefined,
      },
      { force: spec.force }
    );
  }
}

/** 小说配置里的「全局要求」：写正文时强制带、单独成段。 */
export const guidance: LayerFn = async (a, spec) => {
  const parsed = await a.project.readSettingDoc('config');
  const text = parsed.sections[GUIDANCE_KEY]?.trim() ?? '';
  if (!hasContent(text)) {
    return;
  }
  if (a.request.mode === 'brief') {
    briefWhole(a, spec, { id: 'guidance', kind: 'guidance', label: '全局要求', source: parsed.relPath, text }, true);
    return;
  }
  a.admit(
    {
      id: 'guidance',
      kind: 'guidance',
      priority: spec.priority,
      label: '全局要求',
      source: parsed.relPath,
      text,
    },
    { force: spec.force }
  );
};

/**
 * 目标章自己的细纲。
 *
 * - 正文阶段（{@link isProseMode}：`write`、`brief`）不带「连续性事实」（{@link PROSE_OMIT_SECTIONS}）：那是同步时从旧稿里摘的原句，
 *   重写已同步的章时等于把旧稿漏给模型（`write` 的重写本来就隔离旧稿）；前情事实另有 `evidence` / `facts` 层按章带。去掉了就在
 *   明细里注一句（第 2 条）。讨论照带。
 * - `brief` 里「设定」一节已有条目的只列名字：设定那一块会把条目连同本章说明（「本章：…」）整条带上，这里不重抄；还没有条目的
 *   照原样列全。只要了这一块、没要设定那一块时照原样列全。`write` 的设定层不带本章说明，照原样列全。
 */
export const plotSelf: LayerFn = async (a, spec) => {
  const plot = a.focus.plot;
  if (!plot) {
    return;
  }
  const prose = isProseMode(a.request.mode);
  const omit = prose ? PROSE_OMIT_SECTIONS : [];
  const stripped = omit.filter((k) => hasContent(plot.sections[k]));
  const note = stripped.length > 0 ? `写正文不带${stripped.map((k) => `「${k}」`).join('')}（同步时从旧稿摘的原句，防重写时照抄旧稿；前情事实见前文各章）` : undefined;
  const base = { id: `plot:${plot.relPath}`, kind: 'plot' as const, label: `${plotLabel(plot.no, plot.title)} · 细纲`, source: plot.relPath };
  if (a.request.mode === 'brief') {
    const loreOn = !a.request.onlyLayers || a.request.onlyLayers.includes('lore');
    const lookup = loreOn && plot.lore?.length ? createLoreLookup((await loreIndexOf(a)).entries) : undefined;
    const filed = lookup ? (name: string) => !!lookup.find(name) : undefined;
    briefWhole(a, spec, { ...base, text: renderPlot(plot, { omit, ...(filed ? { filed } : {}) }), ...(note ? { note } : {}) });
    return;
  }
  a.admit({ ...base, priority: spec.priority, text: renderPlot(plot, { omit }), ...(note ? { note } : {}) }, { force: spec.force });
};

/**
 * 前几章的细纲（上文）：梗概 + 关键事件，放不下降成一行梗概（`offer` 两档）。人物处境不在这里（角色层现算「此刻处境」）。
 * 这一章的正文全文后面也带上了（`manuscriptFull`）时，由那一层把它收成一行梗概、退回预算（{@link Assembly.scratch} 的 `plotPrev`）。
 */
export const plotPrev: LayerFn = async (a, spec) => {
  if (a.request.mode === 'brief') {
    return briefPlotPrev(a, spec);
  }
  for (const { plot, chapter } of a.focus.prevPlots) {
    if (!plot) {
      continue;
    }
    const planned = !plot.sourceHash;
    const drifted = !!chapter && freshnessOf(plot.sourceHash, chapter) === 'stale';
    const tag = planned ? '计划' : undefined;
    const item = a.offer({
      id: `plot:${plot.relPath}`,
      kind: 'plotSummary',
      priority: spec.priority,
      label: `${plotLabel(plot.no, plot.title)} · 细纲（上文）`,
      source: plot.relPath,
      variants: plotPrevVariants(plot, tag),
      ...(planned ? { note: '还没同步：带的是写之前的计划' } : drifted ? { note: '⚠ 同步之后正文又改过，这份细纲可能没跟上' } : {}),
    });
    a.scratch.plotPrev.set(plot.no, item);
  }
};

const AHEAD_EVENT_CHARS = 300;

/** 后几章细纲关键事件边界（`plotAhead` 层，`write` 一条、`brief` 一章一条）。 */
export function renderPlotAheadLines(ahead: readonly { no: number; plot?: Pick<Plot, 'title' | 'sections'> }[]): string[] {
  return ahead
    .filter((item): item is { no: number; plot: Pick<Plot, 'title' | 'sections'> } => !!item.plot)
    .map(({ no, plot }) => {
      const title = plot.title ? ` ${plot.title}` : '';
      return `第${no}章${title}：${clipLine(sectionLine(plot.sections.关键事件), AHEAD_EVENT_CHARS)}`;
    });
}

/** 后 2–3 章的细纲边界（窗口与 `PLOT_AHEAD = 3` 对齐）。 */
export const plotAhead: LayerFn = async (a, spec) => {
  const ahead = a.focus.aheadPlots;
  if (ahead.length === 0) {
    return;
  }
  const lines = renderPlotAheadLines(ahead);
  if (a.request.mode === 'brief') {
    briefPlotAhead(a, spec, lines);
    return;
  }
  const first = ahead[0].no;
  const last = ahead[ahead.length - 1].no;
  a.admit(
    {
      id: `plotAhead:${first}-${last}`,
      kind: 'boundary',
      priority: spec.priority,
      label: `后续章节细纲 · ${first === last ? `第 ${first} 章` : `第 ${first}–${last} 章`}（边界）`,
      text: lines.join('\n'),
      note: '只为让模型知道后面要发生什么、不在本章提前写掉',
    },
    { force: spec.force }
  );
};
