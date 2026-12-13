/**
 * 工程页的「未改剧情」：同步之后作者只改了文字、没改剧情，**不调模型**，把这一章标回已同步
 * （`Workspace.markPlotUnchanged`：细纲一个字不动，只刷同步指纹、存同步基线）。
 *
 * - 单章：章节右键。作者亲手点的就是确认，不再弹框；细纲改之前存一版历史。
 * - 批量：工程页黄条上的「标为未改剧情」，对象是**同步过、之后正文又改过**的全部章（没同步过的不算：
 *   那份细纲还是计划，标了等于伪造同步）。先弹框列出是哪几章，再存一个存档点，整本退得回去。
 *
 * MCP 那条路在 tools/novel/sync.ts 的 `plotUnchanged`。
 */
import { getHost } from '../host';
import { scoped } from '../runtime/logger';
import { NovelProject } from '../model/project';
import { freshnessOf } from '../model/syncFresh';
import { describeChapterRuns } from '../model/threadFile';
import { Chapter } from '../model/types';
import { Workspace } from '../workspace';
import { checkpointBefore } from './checkpoint';

const log = scoped('同步');

/** 能标为未改剧情的章：同步过、之后正文又改过（不止微改）。按章号排好。 */
export async function markableChapters(project: NovelProject): Promise<Chapter[]> {
  const out: Chapter[] = [];
  for (const chapter of await project.listChapters()) {
    if (chapter.wordCount <= 0) {
      continue;
    }
    const plot = await project.plotOfChapter(chapter);
    if (freshnessOf(plot?.sourceHash, chapter) === 'stale') {
      out.push(chapter);
    }
  }
  return out.sort((a, b) => a.order - b.order);
}

/** 右键单章。返回标上了没有。 */
export async function markChapterUnchanged(project: NovelProject, chapter: Chapter): Promise<boolean> {
  const rel = await new Workspace(project).markPlotUnchanged(chapter);
  if (!rel) {
    getHost().toast(`第 ${chapter.order} 章还没同步过，不能标为未改剧情：先同步一次。`, 'error');
    return false;
  }
  log.info(`第 ${chapter.order} 章标为未改剧情（没调用模型）`, rel);
  getHost().toast(`第 ${chapter.order} 章标为未改剧情：细纲照旧，按已同步算（没调用模型）。`);
  return true;
}

/** 黄条上的批量。返回标了几章（取消是 0）。 */
export async function markAllUnchanged(project: NovelProject): Promise<number> {
  const chapters = await markableChapters(project);
  if (chapters.length === 0) {
    getHost().toast('没有同步之后又改过正文的章。');
    return 0;
  }
  const nos = chapters.map((c) => c.order);
  const action = '全部标为未改剧情';
  const answer = await getHost().confirm(
    `${describeChapterRuns(nos, 12)}同步之后正文又改过。确认这些章只改了文字、没改剧情？标了之后按已同步算，细纲照旧，不调用模型。`,
    [action],
    {
      modal: true,
      detail: '改了剧情的章别标：它的连续性事实、人物处境、叙事线与故事时间会停在上一次同步。标之前先存一个存档点，可以整本退回。',
    }
  );
  if (answer !== action) {
    return 0;
  }
  await checkpointBefore(project, `标为未改剧情之前（${chapters.length} 章）`);
  const ws = new Workspace(project);
  let done = 0;
  for (const chapter of chapters) {
    if (await ws.markPlotUnchanged(chapter)) {
      done++;
    }
  }
  log.info(`${done} 章标为未改剧情（没调用模型）`, describeChapterRuns(nos, 50));
  getHost().toast(`${done} 章标为未改剧情：按已同步算（没调用模型）。`);
  return done;
}
