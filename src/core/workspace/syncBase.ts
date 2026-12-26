/**
 * 同步基线：同步（或标为未改剧情）那一刻的正文原样，存在 `.novelwarden/checkpoints/syncbase/<同步指纹>.txt`
 * （落点与读法在 `NovelProject.syncBaseDir` / `readSyncBase`）。扫章节时拿它与现在的正文比，判微改
 * （第 18 条 (c)，model/syncFresh.ts）；同步前先问模型「影不影响剧情」时拿它出改动清单（features/editJudge.ts）。
 *
 * - **按指纹命名**：细纲记的 `sourceHash` 就是文件名，章节改名、搬家不用跟着挪；内容对不上文件名的当没有。
 * - **什么时候存**：同步写细纲时（`Workspace.finalizePlot`）、标为未改剧情时（`Workspace.markPlotUnchanged`）、
 *   以及网关第一次覆盖一章已同步的正文之前（{@link keepSyncBaseBeforeWrite}：这个功能之前同步的老章、
 *   全书替换刷过指纹的章，都在第一次改它时补上）。
 * - **怎么清**：存的时候顺手清一遍，一个工程一天最多一遍——没有哪份细纲还记着它、而且放了 {@link SYNC_BASE_KEEP_DAYS} 天以上的删掉
 *   （留这几天是为了撤销：退回旧细纲时旧基线还在，微改照样认得出）。这是 Novelwarden 自己的缓存，不进回收站。
 * - 与存档点同一个目录：界面与检索看不见、写不进（guard.ts 的内部路径），不进 git、不进存档点。
 *
 * 全部绝不抛（第 1 条）：存不下、读不出只是这一章认不出微改，照常走同步。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { scoped } from '../runtime/logger';
import { hash } from '../model/fs';
import { NovelProject } from '../model/project';
import { Chapter } from '../model/types';
import { ensureRoot } from './checkpoints';
import { listSnapshots, readSnapshot } from './history';

const log = scoped('同步');

/** 没人记着的基线放几天再清。 */
export const SYNC_BASE_KEEP_DAYS = 30;

const DAY_MS = 24 * 3600 * 1000;

/**
 * 基线目录 → 上一次清是什么时候。清一遍要列全书的细纲，而满三十天才清得掉的东西一天看一遍就够——每存一份都清的话，
 * 批量标几十章未改剧情就要把全书细纲列几十遍。
 */
const prunedAt = new Map<string, number>();

/** 存一份基线（`text` 是正文原样，含标题行），返回它的指纹。已经有了就不再写。 */
export async function storeSyncBase(project: NovelProject, text: string): Promise<string | undefined> {
  const body = text.trim();
  if (!body) {
    return undefined;
  }
  const sourceHash = hash(body);
  try {
    if ((await project.readSyncBase(sourceHash)) === undefined) {
      await ensureRoot(project);
      await fs.mkdir(project.syncBaseDir, { recursive: true });
      const abs = path.join(project.syncBaseDir, `${sourceHash}.txt`);
      const tmp = `${abs}.${process.pid}.tmp`;
      await fs.writeFile(tmp, body, 'utf8');
      await fs.rename(tmp, abs);
    }
    await pruneSyncBases(project, sourceHash);
    return sourceHash;
  } catch (err) {
    log.warn('没能存同步基线（这一章之后认不出微改，照常同步）', err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

/**
 * 网关覆盖一章正文之前：这一章同步过、要被盖掉的正好是同步那一版、还没有基线，就先存一份。
 * `rel` 是章节路径，`old` 是磁盘上要被盖掉的内容。
 */
export async function keepSyncBaseBeforeWrite(project: NovelProject, rel: string, old: string): Promise<void> {
  try {
    const body = old.trim();
    if (!body) {
      return;
    }
    const plot = await project.readPlot(project.plotPathForChapter(rel));
    const sourceHash = plot?.sourceHash;
    if (!sourceHash || sourceHash !== hash(body) || (await project.readSyncBase(sourceHash)) !== undefined) {
      return;
    }
    await storeSyncBase(project, body);
  } catch {
    // 第 1 条：补不上就算了，写盘照常。
  }
}

/**
 * 同步指纹为 `sourceHash` 的那一版正文：先找基线，没有就在这一章的历史版本里找内容对得上的那一版
 * （找到顺手存成基线）。都没有是 undefined。
 */
export async function findSyncBase(project: NovelProject, chapter: Chapter, sourceHash: string): Promise<string | undefined> {
  const stored = await project.readSyncBase(sourceHash);
  if (stored !== undefined) {
    return stored;
  }
  try {
    for (const snap of await listSnapshots(project, chapter.relPath)) {
      const text = (await readSnapshot(project, chapter.relPath, snap.id)).trim();
      if (hash(text) === sourceHash) {
        await storeSyncBase(project, text);
        return text;
      }
    }
  } catch {
    // 历史版本读不出：当没有。
  }
  return undefined;
}

/** 清掉没人记着、放久了的基线（`keep` 是刚存的那一份，不清）。 */
async function pruneSyncBases(project: NovelProject, keep: string, now = Date.now()): Promise<void> {
  const last = prunedAt.get(project.syncBaseDir);
  if (last !== undefined && now - last < DAY_MS) {
    return;
  }
  prunedAt.set(project.syncBaseDir, now);
  let names: string[];
  try {
    names = (await fs.readdir(project.syncBaseDir)).filter((n) => /^[0-9a-f]{16}\.txt$/.test(n));
  } catch {
    return;
  }
  const referenced = new Set((await project.listPlots()).map((p) => p.sourceHash).filter(Boolean));
  referenced.add(keep);
  const cutoff = now - SYNC_BASE_KEEP_DAYS * DAY_MS;
  for (const name of names) {
    if (referenced.has(name.slice(0, 16))) {
      continue;
    }
    const abs = path.join(project.syncBaseDir, name);
    try {
      if ((await fs.stat(abs)).mtimeMs < cutoff) {
        await fs.unlink(abs);
      }
    } catch {
      // 另一个进程刚清掉：不要紧。
    }
  }
}
