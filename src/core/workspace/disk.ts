/**
 * 网关落盘的那几个动作：**写、改名、复制、删**。每个都先记账（`journal.ts`：外部 agent 的这一步动了哪份文件、改之前是哪一版），
 * 再动磁盘。
 *
 * `workspace/` 里改作者文件的地方只调这里，不直接调 `fs` 的改盘方法——漏一处，agent 经那条路改的文件就撤销不了，而且
 * 界面上看不出来。`tests/contract/gatewayWrites.test.js` 数着：除了这里、`history.ts`（网关自己的副本）与
 * `checkpoints.ts`（存档点），`workspace/` 下出现直接改盘的 `fs` 调用就红。建目录不算改动（不进账）。
 */
import { renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isMissingFile, writeFileAtomic } from '../model/fs';
import type { NovelProject } from '../model/project';
import { writeFollowingAnnotations } from './annotationFollow';
import { noteChange, noteMove } from './journal';

/**
 * 写一份文件（字符串按 utf8），写到一半失败时原来那份不动（`writeFileAtomic`）。`mkdir`：父目录不在就补齐。
 * `flag` 原样交给 `writeFile`（`wx`：已经有了就失败；本来就没有旧稿可毁，不走临时文件）。
 * 这份有批注的话，批注跟着改动挪（`annotationFollow.ts`）。
 * `check` 在换上去的前一刻同步核一遍（`writeFileAtomic` 的 `beforeSwap`），抛出来就什么都没写，也不算这一步动过它。
 */
export async function writeOnDisk(
  project: NovelProject,
  abs: string,
  data: string | Buffer,
  opts: { mkdir?: boolean; flag?: string; check?: () => void } = {}
): Promise<void> {
  const withdraw = await noteChange(project, abs);
  let refused = false;
  const { check } = opts;
  const beforeSwap =
    check &&
    (() => {
      refused = true;
      check();
      refused = false;
    });
  await writeFollowingAnnotations(
    project,
    abs,
    data,
    async () => {
      try {
        // 补目录之前也核一遍：作者刚把整个分卷改了名，别在旧名字上又建出一个空分卷来。
        beforeSwap?.();
        if (opts.mkdir) {
          await fs.mkdir(path.dirname(abs), { recursive: true });
        }
        if (opts.flag) {
          await fs.writeFile(abs, data, { encoding: 'utf8', flag: opts.flag });
        } else {
          await writeFileAtomic(abs, data, beforeSwap ? { beforeSwap } : {});
        }
      } catch (err) {
        // 核没过、独占创建撞到已有文件、或目录半路上没了：一个字节都没写进去。
        if (refused || isMissingFile(err) || (err as NodeJS.ErrnoException)?.code === 'EEXIST') {
          withdraw();
        }
        throw err;
      }
    },
    (annAbs, text) => writeOnDisk(project, annAbs, text, { mkdir: true })
  );
}

/**
 * 改名 / 搬家（一份文件或整个目录），父目录不在就补齐。搬进回收站也是它。
 * 改名那一下用同步的：异步的派出去之后何时执行说不准，会夹在 {@link writeOnDisk} 的「核对」与「换上去」之间，
 * 刚改走的文件又在旧名字上被写出一份。
 */
export async function renameOnDisk(project: NovelProject, fromAbs: string, toAbs: string): Promise<void> {
  await noteMove(project, fromAbs, toAbs);
  await fs.mkdir(path.dirname(toAbs), { recursive: true });
  renameSync(fromAbs, toAbs);
}

/** 复制一份文件，字节原样。`mode` 原样交给 `copyFile`（`COPYFILE_EXCL`：落点已有就失败）。 */
export async function copyOnDisk(project: NovelProject, fromAbs: string, toAbs: string, mode?: number): Promise<void> {
  await noteChange(project, toAbs);
  await fs.copyFile(fromAbs, toAbs, mode);
}

/** 删掉一份文件（网关自己换了文件名、旧名那一份）。作者的文件不走这里删——删除一律进回收站（第 6 条）。 */
export async function unlinkOnDisk(project: NovelProject, abs: string): Promise<void> {
  await noteChange(project, abs);
  await fs.unlink(abs);
}
