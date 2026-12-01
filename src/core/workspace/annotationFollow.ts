/**
 * 批注跟着正文走（格式与挪法见 model/annotation.ts 的 `followTextChange`）。
 *
 * 网关每写一份文件（`disk.ts` 的 `writeOnDisk`：编辑器保存、agent 的 `edit` / `write`、退回版本、撤销 agent 那一步、
 * 细纲 frontmatter 记账……全从这一个口子过）都先问一句：这份有批注吗？有就写之前读下旧的字，写完比对改前改后，把每条批注的
 * 位置挪过去、原文换成挪过去之后圈住的字，再写回批注文件。所以 agent 改过的那段，作者验收时高亮的正是改后的字。
 *
 * - **一个口子**：前端保存后不再另发「跟上改过的字」，网关这里统一挪；绕过网关改的（外部编辑器、git pull）挪不到，
 *   读的时候按原文找（`locateAnnotation`）。
 * - **排队**：同一份批注文件的读-改-写都经 {@link withAnnotationLock}（作者点完成、agent 回话、正文写盘挪位置三条路），
 *   正文那一下写盘也在锁里，读到的旧字就是这一次写之前的。
 * - **绝不挡写盘**：落盘那一下出错照抛；挪批注出错只记 warn。
 * - 批注文件经调用方给的 `writeAnn` 写（就是 `writeOnDisk` 自己），外部 agent 那一步的改动账记得到，撤销那一步时批注一起回去。
 *
 * 不 import `disk.ts`（它 import 这里）。
 */
import * as fs from 'node:fs/promises';
import type { NovelProject } from '../model/project';
import { followTextChange, parseAnnotationDoc, renderAnnotationDoc } from '../model/annotation';
import { decodeFileText } from '../model/importText';
import { describeError, scoped } from '../runtime/logger';
import { normalizeRel } from './kind';

const log = scoped('批注');

// ---------------------------------------------------------------- 排队

const queues = new Map<string, Promise<unknown>>();

/** 同一份批注文件（`key` 是它的绝对路径）的读-改-写排队：前一个写完，后一个才读。 */
export function withAnnotationLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) {
      queues.delete(key);
    }
  });
  return next;
}

// ---------------------------------------------------------------- 跟着写盘挪

function inside(rel: string, root: string): boolean {
  return rel === root || rel.startsWith(`${root}/`);
}

/**
 * 一批文件要按旧版放回去（撤销 agent 那一步、退回存档点）：**批注文件排在最前面**。先放回正文的话，跟着挪那一下会改写批注文件，
 * 轮到它时乐观锁对不上、被当成「之后又改过」跳过；先放回批注文件，再放回正文时位置已经对得上新（旧）的字，不再改写。其余顺序不变。
 */
export function annotationFilesFirst<T>(project: NovelProject, items: readonly T[], relOf: (item: T) => string): T[] {
  const root = project.relPath(project.annotationsDir);
  const isAnn = (item: T) => inside(relOf(item).replace(/\\/g, '/'), root);
  return [...items.filter(isAnn), ...items.filter((item) => !isAnn(item))];
}

function asText(data: string | Uint8Array): string {
  return (typeof data === 'string' ? data : decodeFileText(data)).replace(/\r\n?/g, '\n');
}

/**
 * 写 `abs`（`write` 是真正落盘的那一下）；它有批注就让批注跟过去。没有批注时只多一次 `stat`。
 */
export async function writeFollowingAnnotations(
  project: NovelProject,
  abs: string,
  data: string | Uint8Array,
  write: () => Promise<void>,
  writeAnn: (annAbs: string, text: string) => Promise<void>
): Promise<void> {
  const rel = normalizeRel(project.relPath(abs));
  // 批注文件自己、工程之外的：不跟。
  if (!rel || inside(rel, project.relPath(project.annotationsDir))) {
    return write();
  }
  const annAbs = project.pathOf(project.annotationPathFor(rel));
  try {
    await fs.stat(annAbs);
  } catch {
    return write();
  }
  await withAnnotationLock(annAbs, async () => {
    let before: string | undefined;
    try {
      before = asText(await fs.readFile(abs));
    } catch {
      before = undefined;
    }
    await write();
    // 新建出来的（原来没有这份）：批注的位置是那份旧文件的，没有可比的，读的时候按原文找。
    if (before === undefined) {
      return;
    }
    try {
      const raw = await fs.readFile(annAbs, 'utf8');
      const doc = parseAnnotationDoc(raw);
      if (doc.items.length === 0) {
        return;
      }
      const moved = followTextChange(doc.items, before, asText(data));
      if (moved > 0) {
        await writeAnn(annAbs, renderAnnotationDoc(rel, doc));
        log.debug(`${rel} 改了，${moved} 条批注跟着挪了`);
      }
    } catch (err) {
      log.warn(`${rel} 的批注没能跟上这次改动，写盘照常`, describeError(err));
    }
  });
}
