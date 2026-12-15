import { plotLabel } from '../../model/pipeline';
import { freshnessOf } from '../../model/syncFresh';
import { hasContent, stringifySections } from '../../model/markdown';
import { Plot, sectionLine } from '../../model/plotFile';
import { SETTING_DOC_HEADING, SETTING_FILE_DOCS, SETTING_SECTION_KEYS, SettingFileDoc } from '../../model/settingFile';
import type { Assembly, LayerFn } from './assembly';
import { LayerSpec } from '../types';
import { briefPlotAhead, briefPlotPrev, briefWhole } from './brief';
import { clipLine, renderPlot, renderPlotBrief } from './render';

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
    briefWhole(a, spec, { id: 'guidance', kind: 'guidance', label: '全局要求', source: parsed.relPath, text });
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

/** 目标章自己的细纲。 */
export const plotSelf: LayerFn = async (a, spec) => {
  const plot = a.focus.plot;
  if (!plot) {
    return;
  }
  if (a.request.mode === 'brief') {
    briefWhole(a, spec, { id: `plot:${plot.relPath}`, kind: 'plot', label: `${plotLabel(plot.no, plot.title)} · 细纲`, source: plot.relPath, text: renderPlot(plot) });
    return;
  }
  a.admit(
    {
      id: `plot:${plot.relPath}`,
      kind: 'plot',
      priority: spec.priority,
      label: `${plotLabel(plot.no, plot.title)} · 细纲`,
      source: plot.relPath,
      text: renderPlot(plot),
    },
    { force: spec.force }
  );
};

/** 前几章的细纲（上文）。 */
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
    a.admit({
      id: `plot:${plot.relPath}`,
      kind: 'plotSummary',
      priority: spec.priority,
      label: `${plotLabel(plot.no, plot.title)} · 细纲（上文）`,
      source: plot.relPath,
      text: renderPlotBrief(plot, '上文', planned ? '计划' : undefined),
      note: planned ? '还没同步：带的是写之前的计划' : drifted ? '⚠ 同步之后正文又改过，这份细纲可能没跟上' : undefined,
    });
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
