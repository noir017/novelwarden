/**
 * 采纳：把单章正文草稿写进磁盘（经 `workspace/` 网关，守第 3 / 7 / 19 条）。
 *
 * Wave 3 去掉架构文档、角色图谱、设定清单、设定条目、情节大纲、细纲、细纲批次 7 条落盘分派，
 * 只保留正文落盘（新建 / 追加 / 覆盖 diff 对比 + 记 `writtenFrom`）。
 */
import { scoped } from '../runtime/logger';
import { NovelProject } from '../model/project';
import { plotContentHash } from '../model/plotFile';
import { CreationTarget, WriteMode, plotOfTarget } from '../model/pipeline';
import { chapterTargetOf } from '../views/pipeline';
import { Workspace } from '../workspace';

const log = scoped('创作');

/** 采纳的结果。`relPath` 是落盘位置，`skipped` 表示用户在审阅时放弃了。 */
export interface AcceptResult {
  relPath?: string;
  skipped?: boolean;
  message: string;
}

export interface AcceptOptions {
  /** `continue` 追加；其余在已有正文时覆盖并弹 diff 审阅。 */
  writeMode?: WriteMode;
}

/**
 * 采纳正文草稿，写进同号章节。
 *
 * - 章节还没有：新建章节并把细纲同步改名镜像；
 * - `continue` 且章节已有正文：追加在末尾（不覆盖任何内容）；
 * - 其余（`write` / `rewrite` 且章节已有正文）：走网关覆盖 diff 审阅（第 3 条），保留原文件标题行；
 * - 落盘后在细纲上记 `writtenFrom` 并同步 manifest。
 */
export async function acceptManuscript(
  project: NovelProject,
  target: CreationTarget,
  text: string,
  opts: AcceptOptions = {}
): Promise<AcceptResult> {
  const plotRelPath = plotOfTarget(target);
  if (!plotRelPath) {
    throw new Error('这段正文不属于任何章。');
  }
  const ws = new Workspace(project);
  const dest = await chapterTargetOf(project, plotRelPath);
  let rel: string;
  let how: string;
  if (!dest.exists) {
    rel = await ws.createChapterAt(dest.rel, text, dest.plotRelPath);
    how = '新建';
  } else {
    const chapter = await project.getChapter(dest.no);
    const body = chapter ? await project.readChapterText(chapter) : '';
    const raw = chapter ? await project.readChapterRaw(chapter) : '';
    if (body.trim() && opts.writeMode === 'continue') {
      rel = (await ws.write(dest.rel, { text }, { mode: 'append' })).rel;
      how = '追加';
    } else {
      const r = await ws.write(dest.rel, { text: withHeading(raw, body, text) }, {
        mode: 'overwrite',
        what: `第 ${dest.no} 章的正文`,
        review: !!body.trim(),
      });
      if (r.skipped) {
        return { skipped: true, message: `没有改动第 ${dest.no} 章。` };
      }
      rel = r.rel;
      how = body.trim() ? '覆盖' : '写入';
    }
  }

  const plot = await project.resolvePlot(plotRelPath);
  if (plot) {
    await ws.recordWrittenFrom(plot.relPath, plotContentHash(plot));
  }
  await project.syncManifest();

  log.info(`已${how}第 ${dest.no} 章：${text.length} 字`, `${rel}｜同步过的话要重新同步`);
  return { relPath: rel, message: how === '追加' ? `已追加到 ${rel}` : `已写入 ${rel}` };
}

function withHeading(raw: string, body: string, text: string): string {
  const head = raw.trim() !== body.trim() ? /^[^\n]*\n?/.exec(raw.trimStart())?.[0].trim() : undefined;
  return head ? `${head}\n\n${text.trim()}\n` : `${text.trim()}\n`;
}
