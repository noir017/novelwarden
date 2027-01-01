/**
 * 全书「需核对」连续性事实空缺与失效原句定位（C1）。
 *
 * - 只读、零模型调用、不写盘、不改变同步状态（第 4 / 7 条）。
 * - 复用 `model/syncFresh.ts` 的 `freshnessOf`（仅核对已同步章 `fresh` / `minor`，未同步与空章不重复提示）。
 * - 严格按镜像路径配对每章与细纲（`project.plotPathForChapter`，第 8 条），同号不同卷各自按自己的正文核对，
 *   不按章号平铺。
 * - `summarizeContinuityFacts` 复用工程树已读的 `plots` 与 `chapters`，零额外读盘；
 *   `buildContinuityReview` 按需执行（点击「需核对 → 连续性事实」或「重新核对」才读正文核对原句）。
 */

import { NovelProject } from '../model/project';
import { Chapter } from '../model/types';
import { Plot } from '../model/plotFile';
import { StateSource } from '../model/castState';
import { chapterLabel } from '../model/pipeline';
import { isMarkdownPath } from '../model/chapterFile';
import { stripH1 } from '../model/markdown';
import { freshnessOf, measureEdit } from '../model/syncFresh';
import { evidenceStands, findFactFollowUps, inspectMinorEditEvidence, parseContinuityFacts } from '../model/continuity';
import { volumeOf } from './quickOpen';
import {
  ContinuityBrokenEvidenceEntry,
  ContinuityFactsSummaryView,
  ContinuityFollowUpEntry,
  ContinuityFollowUpView,
  ContinuityGapEntry,
  ContinuityMinorEditEntry,
  ContinuityReviewReport,
} from '../protocol';

export const CONTINUITY_GAP_NOTE =
  '缺少记录不代表剧情矛盾；本视图只读核对，不会自动补写、调用模型或更改同步状态。';

interface SyncedPair {
  chapter: Chapter;
  plot: Plot;
  freshness: 'fresh' | 'minor';
  volume: string;
}

interface ReviewStateSource extends StateSource {
  plotPath: string;
  chapterPath: string;
  volume: string;
}

function pairSyncedChapters(
  project: NovelProject,
  plots: readonly Plot[],
  chapters: readonly Chapter[]
): SyncedPair[] {
  const plotByPath = new Map<string, Plot>(plots.map((p) => [p.relPath, p]));
  const chaptersRoot = project.relPath(project.chaptersDir);
  const sorted = [...chapters].sort((a, b) => a.order - b.order || a.relPath.localeCompare(b.relPath));
  const out: SyncedPair[] = [];
  for (const chapter of sorted) {
    if (chapter.wordCount <= 0) {
      continue;
    }
    const mirrorPath = project.plotPathForChapter(chapter.relPath);
    const plot = plotByPath.get(mirrorPath);
    if (!plot) {
      continue;
    }
    const freshness = freshnessOf(plot.sourceHash, chapter);
    if (freshness !== 'fresh' && freshness !== 'minor') {
      continue;
    }
    out.push({
      chapter,
      plot,
      freshness,
      volume: volumeOf(chapter.relPath, chaptersRoot).split('/')[0],
    });
  }
  return out;
}

/**
 * 工程树里的轻量连续性事实概览：直接复用 `buildPipelineIndex` 已读的细纲与章节，零额外读盘。
 * 只统计已同步章的「无事实」章数与事实总条数，不在每次保存时扫正文核对原句。
 */
export function summarizeContinuityFacts(
  project: NovelProject,
  plots: readonly Plot[],
  chapters: readonly Chapter[]
): ContinuityFactsSummaryView {
  const pairs = pairSyncedChapters(project, plots, chapters);
  let gapCount = 0;
  let withFactsChapters = 0;
  let factCount = 0;
  for (const { plot } of pairs) {
    const facts = parseContinuityFacts(plot.sections.连续性事实 ?? '');
    if (facts.length === 0) {
      gapCount += 1;
    } else {
      withFactsChapters += 1;
      factCount += facts.length;
    }
  }
  return {
    syncedChapters: pairs.length,
    gapCount,
    withFactsChapters,
    factCount,
  };
}

/**
 * 全书连续性事实按需核对报告：
 * 1. 已同步但无连续性事实的章节（`gaps`）；
 * 2. 原句已不在对应章正文里的记录（`brokenEvidence`，并附带后文相关状态变更）；
 * 3. 原句仍在（或未附原句）但后文已同步章节「状态变更」出现相关变化的记录（`followUpChanges`）。
 *
 * 覆盖全书所有已同步章节，独立于写前简报（`brief`）的条数/字数截断。
 */
export async function buildContinuityReview(project: NovelProject): Promise<ContinuityReviewReport> {
  if (!(await project.isInitialized())) {
    return {
      syncedChapters: 0,
      totalFacts: 0,
      standingEvidenceCount: 0,
      gaps: [],
      brokenEvidence: [],
      followUpChanges: [],
      minorEditChecks: [],
      note: CONTINUITY_GAP_NOTE,
    };
  }

  const [chapters, plots, characters] = await Promise.all([
    project.listChapters(),
    project.listPlots(),
    project.listCharacters(),
  ]);
  const pairs = pairSyncedChapters(project, plots, chapters);
  const people = characters.map((c) => ({ names: [c.name, ...c.aliases] }));
  const stateSources: ReviewStateSource[] = pairs.map(({ chapter, plot, volume }) => ({
    no: chapter.order,
    synced: true,
    sections: plot.sections,
    plotPath: plot.relPath,
    chapterPath: chapter.relPath,
    volume,
  }));

  const gaps: ContinuityGapEntry[] = [];
  const brokenEvidence: ContinuityBrokenEvidenceEntry[] = [];
  const followUpChanges: ContinuityFollowUpEntry[] = [];
  const minorEditChecks: ContinuityMinorEditEntry[] = [];
  let totalFacts = 0;
  let standingEvidenceCount = 0;

  for (const { chapter, plot, freshness, volume } of pairs) {
    const facts = parseContinuityFacts(plot.sections.连续性事实 ?? '');
    const label = chapterLabel(chapter.order, plot.title || chapter.title);
    if (facts.length === 0) {
      gaps.push({
        id: chapter.relPath,
        no: chapter.order,
        label,
        volume,
        chapterPath: chapter.relPath,
        plotPath: plot.relPath,
        freshness,
      });
      continue;
    }

    const body = facts.some((f) => !!f.evidence) ? await project.readChapterText(chapter) : '';
    const hasEvidenceFacts = facts.some((f) => !!f.evidence);
    let minorBase: string | undefined;
    let minorHunks: ReturnType<typeof measureEdit>['hunks'] | undefined;
    let minorChars = chapter.minorChars;
    if (freshness === 'minor' && hasEvidenceFacts && plot.sourceHash) {
      const rawBase = await project.readSyncBase(plot.sourceHash);
      if (rawBase !== undefined) {
        minorBase = isMarkdownPath(chapter.relPath) ? stripH1(rawBase) : rawBase;
        const measured = measureEdit(minorBase, body, []);
        minorHunks = measured.hunks;
        minorChars ??= measured.changed;
      }
    }

    for (let factIndex = 0; factIndex < facts.length; factIndex += 1) {
      const fact = facts[factIndex];
      totalFacts += 1;
      const { hits, omitted } = findFactFollowUps(fact.statement, chapter.order, Infinity, people, stateSources);
      const followUps: ContinuityFollowUpView[] = hits.map((h) => ({
        chapter: h.chapter,
        plotPath: h.source.plotPath,
        chapterPath: h.source.chapterPath,
        volume: h.source.volume,
        ...(h.name !== undefined ? { name: h.name } : {}),
        text: h.text,
      }));
      const omittedPart = omitted > 0 ? { followUpsOmitted: omitted } : {};
      const id = `${chapter.relPath}#${factIndex}`;

      if (fact.evidence) {
        const minorCheck =
          freshness === 'minor' && plot.sourceHash
            ? inspectMinorEditEvidence(minorBase, body, fact.evidence, minorHunks)
            : undefined;
        const stands = minorCheck ? minorCheck.evidenceStands : evidenceStands(body, fact.evidence);
        if (minorCheck && plot.sourceHash) {
          minorEditChecks.push({
            id,
            no: chapter.order,
            label,
            volume,
            chapterPath: chapter.relPath,
            plotPath: plot.relPath,
            factIndex,
            statement: fact.statement,
            evidence: fact.evidence,
            freshness: 'minor',
            sourceHash: plot.sourceHash,
            currentHash: chapter.contentHash,
            ...(minorChars !== undefined ? { minorChars } : {}),
            evidenceStands: minorCheck.evidenceStands,
            status: minorCheck.status,
            ...(minorCheck.before !== undefined ? { before: minorCheck.before } : {}),
            ...(minorCheck.after !== undefined ? { after: minorCheck.after } : {}),
            ...(minorCheck.changes !== undefined ? { changes: minorCheck.changes } : {}),
            ...(minorCheck.matchCount !== undefined ? { matchCount: minorCheck.matchCount } : {}),
            ...(minorCheck.unverifiedReason !== undefined ? { unverifiedReason: minorCheck.unverifiedReason } : {}),
          });
        }
        if (stands) {
          standingEvidenceCount += 1;
          if (followUps.length > 0) {
            followUpChanges.push({
              id,
              no: chapter.order,
              label,
              volume,
              chapterPath: chapter.relPath,
              plotPath: plot.relPath,
              factIndex,
              statement: fact.statement,
              evidence: fact.evidence,
              followUps,
              ...omittedPart,
            });
          }
        } else {
          brokenEvidence.push({
            id,
            no: chapter.order,
            label,
            volume,
            chapterPath: chapter.relPath,
            plotPath: plot.relPath,
            factIndex,
            statement: fact.statement,
            evidence: fact.evidence,
            followUps,
            ...omittedPart,
          });
        }
      } else if (followUps.length > 0) {
        followUpChanges.push({
          id,
          no: chapter.order,
          label,
          volume,
          chapterPath: chapter.relPath,
          plotPath: plot.relPath,
          factIndex,
          statement: fact.statement,
          followUps,
          ...omittedPart,
        });
      }
    }
  }

  return {
    syncedChapters: pairs.length,
    totalFacts,
    standingEvidenceCount,
    gaps,
    brokenEvidence,
    followUpChanges,
    minorEditChecks,
    note: CONTINUITY_GAP_NOTE,
  };
}
