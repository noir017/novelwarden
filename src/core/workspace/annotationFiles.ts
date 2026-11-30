/**
 * 批注跟着被批的文件搬家（格式见 model/annotation.ts）。
 *
 * 批注按被批文件的路径存（`.novelwarden/annotations/<路径>.md`），所以文件一改名、一搬家，批注就得跟过去——不跟的话
 * 那份文件在新路径上一条批注都没有，旧路径下躺着一份没人认的。跟历史版本（`history.ts` 的 `moveHistory`）同一个口径：
 *
 * - 网关 `move` 搬的那一份（或整个目录：分卷改名，下面每一章的批注整棵跟着走）、章节带走的草稿与细纲
 *   （`handlers/chapter.ts` 的 `carryMirror`）、细纲改标题换了文件名（`writePlot`）都调这里。
 * - **新路径上已经有批注不覆盖**（第 3 条）：两份都留着，说一句。
 * - **删除不搬**：进回收站时批注留在原路径，作者从 `.trash/` 搬回来，批注也就回来了。
 * - **绝不抛**：搬不成只记 warn，搬家本身照常（与搬快照一样）。
 *
 * 批注文件是作者的东西，所以经 `disk.ts` 改名（外部 agent 那一步的改动账记得到）。
 */
import * as fs from 'node:fs/promises';
import { scoped } from '../runtime/logger';
import type { NovelProject } from '../model/project';
import { renameOnDisk } from './disk';
import { normalizeRel } from './kind';

const log = scoped('workspace');

function inside(rel: string, root: string): boolean {
  return rel === root || rel.startsWith(`${root}/`);
}

async function exists(abs: string): Promise<boolean> {
  try {
    await fs.stat(abs);
    return true;
  } catch {
    return false;
  }
}

/** `from` 搬到了 `to`（一份文件或一个目录）：它的批注跟过去。返回说给作者听的几句（没有批注就是空的）。 */
export async function moveAnnotations(project: NovelProject, from: string, to: string): Promise<string[]> {
  const fromRel = normalizeRel(from);
  const toRel = normalizeRel(to);
  if (fromRel === undefined || toRel === undefined || fromRel === toRel) {
    return [];
  }
  const root = project.relPath(project.annotationsDir);
  // 搬的是批注自己（文件页上挪了一份批注文件）、或者搬进 / 搬出回收站与历史版本：不再套一层。
  const skip = [root, project.relPath(project.historyDir), project.relPath(project.trashDir)];
  if (skip.some((dir) => inside(fromRel, dir) || inside(toRel, dir))) {
    return [];
  }
  const out: string[] = [];
  const pairs: [string, string][] = [
    [project.annotationPathFor(fromRel), project.annotationPathFor(toRel)],
    [`${root}/${fromRel}`, `${root}/${toRel}`],
  ];
  for (const [src, dst] of pairs) {
    try {
      if (!(await exists(project.pathOf(src)))) {
        continue;
      }
      if (await exists(project.pathOf(dst))) {
        log.warn(`新位置已有批注，旧批注没动`, `目标 ${dst}｜旧批注仍在 ${src}`);
        out.push(`新位置已有批注 ${dst}，旧批注留在 ${src} 未动`);
        continue;
      }
      await renameOnDisk(project, project.pathOf(src), project.pathOf(dst));
      out.push(`批注 ${src} → ${dst}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`没能把 ${src} 的批注搬到 ${dst}，搬家照常`, message);
      out.push(`批注没能跟过去，留在 ${src}`);
    }
  }
  return out;
}
