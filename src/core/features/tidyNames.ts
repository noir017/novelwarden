/**
 * 整理名字副本（工程页章节组右键「整理名字副本」，零调用）：名字只存一处——名字就是文件名
 * （docs/design/specs/2026-12-18-name-from-filename-design.md）。旧版本在角色卡、设定、细纲、叙事线文件里另记的那份名字
 * 新版本不读不写，这里把它们删掉。
 *
 * 一份副本删不删只看一条：**与文件名一致才删**（`model/nameCopies.ts`）——删掉不丢任何东西，名字还在文件名里。
 * 对不上的一份不动，列给作者（工程页的确认框、`check` 的全书体检），由作者决定哪个才是名字：改文件名（重命名）或者手删副本。
 *
 * 落盘：
 *
 * - 动手之前确认一次（第 3 条），确认框上写明删几份、几份对不上；先存一个存档点（整本退得回来）。
 * - 每份经网关的 `restoreBytes` 原样写回：**不跑 handler**——经 `write` 写细纲会顺手按此刻的大纲重记 `upstreamHash`，
 *   把作者那几章的 ⟳ 记号抹掉或挂上；这里只删名字那几行，指纹链一个字节不动（第 18 条）。乐观锁带着扫描时的指纹，
 *   扫描之后被改过的不盖、跳过。覆盖之前网关照样存一版历史。
 */
import * as path from 'node:path';
import { NovelProject, listFilesDeep, listMarkdownDeep } from '../model/project';
import { hash, readTextIfExists } from '../model/fs';
import { isPlotFileName, parsePlotFileName } from '../model/plotFile';
import { NameCopy, NameCopyKind, scanNameCopies } from '../model/nameCopies';
import { getHost } from '../host';
import { describeError, scoped } from '../runtime/logger';
import { Workspace, WsConflictError } from '../workspace';
import { checkpointBefore } from './checkpoint';
import { describeCopy } from './rename';

const log = scoped('整理名字副本');

export interface NameCopyFile {
  rel: string;
  kind: NameCopyKind;
  same: NameCopy[];
  differ: NameCopy[];
  /** 读到的原文的指纹（乐观锁）。 */
  hash: string;
  /** 删掉 `same` 之后的全文；没有可删的是 undefined。 */
  stripped?: string;
}

/** 全书扫一遍：每份带名字副本的文件一条（没有副本的不列）。只读、绝不抛（读不动的文件跳过）。 */
export async function scanBookNameCopies(project: NovelProject): Promise<NameCopyFile[]> {
  const out: NameCopyFile[] = [];
  const visit = async (kind: NameCopyKind, abs: string, id: { name: string; no?: number }) => {
    const text = await readTextIfExists(abs).catch(() => undefined);
    if (text === undefined) {
      return;
    }
    const scan = scanNameCopies(kind, text, id);
    if (scan.same.length > 0 || scan.differ.length > 0) {
      out.push({ rel: project.relPath(abs), kind, same: scan.same, differ: scan.differ, hash: hash(text), stripped: scan.stripped });
    }
  };
  for (const abs of await listMarkdownDeep(project.charactersDir)) {
    await visit('character', abs, { name: stemOf(abs) });
  }
  for (const abs of await listMarkdownDeep(project.loreDir)) {
    await visit('lore', abs, { name: stemOf(abs) });
  }
  for (const abs of await listFilesDeep(project.plotsDir, isPlotFileName)) {
    const parsed = parsePlotFileName(path.basename(abs));
    if (parsed) {
      await visit('plot', abs, { name: parsed.stem, no: parsed.no });
    }
  }
  const unfiled = project.relPath(project.unfiledPath);
  for (const rel of await project.listThreadPaths().catch(() => [] as string[])) {
    if (rel !== unfiled) {
      await visit('thread', project.pathOf(rel), { name: stemOf(rel) });
    }
  }
  return out;
}

/**
 * 全书体检（`check`）那一组：标题与逐条（与文件名一致、可以直接删的合成一条，对不上的逐份列）。没有副本给 undefined。
 */
export function nameCopyIssues(files: readonly NameCopyFile[]): { title: string; items: string[] } | undefined {
  if (files.length === 0) {
    return undefined;
  }
  const removable = files.filter((f) => f.same.length > 0 && f.differ.length === 0).length;
  const differ = files.filter((f) => f.differ.length > 0);
  return {
    title: `名字副本（${files.length} 份文件里还留着旧版本另记的名字；名字只认文件名，请作者在工程页章节组右键「整理名字副本」）`,
    items: [
      ...(removable > 0 ? [`- ${removable} 份与文件名一致：整理时直接删，别的字一个不动`] : []),
      ...differ.map((f) => `- ${f.rel}：${f.differ.map(describeCopy).join('、')}（与文件名对不上，整理时不动；改文件名用 rename，或请作者手删）`),
    ],
  };
}

/** 工程页「整理名字副本」：扫 → 确认 → 存档点 → 逐份删掉与文件名一致的副本 → 报结果。 */
export async function tidyNameCopies(project: NovelProject): Promise<void> {
  const host = getHost();
  const files = await scanBookNameCopies(project);
  const todo = files.filter((f) => f.stripped !== undefined);
  const differ = files.filter((f) => f.differ.length > 0);
  if (files.length === 0) {
    host.toast('没有名字副本：名字都只在文件名里。');
    return;
  }
  const differNote =
    differ.length > 0
      ? [
          `另有 ${differ.length} 份里的名字与文件名对不上，一份不动（要改就重命名文件，或手删那份副本）：`,
          ...differ.slice(0, 10).map((f) => `· ${f.rel}：${f.differ.map(describeCopy).join('、')}`),
          ...(differ.length > 10 ? [`· 另有 ${differ.length - 10} 份，明细在日志里`] : []),
        ]
      : [];
  for (const f of differ) {
    log.info(`名字与文件名对不上，不动：${f.rel}`, f.differ.map(describeCopy).join('、'));
  }
  if (todo.length === 0) {
    host.toast(`没有可以直接删的名字副本。${differNote.join('\n')}`);
    return;
  }
  const pick = await host.confirm(`删掉 ${todo.length} 份文件里与文件名一致的名字副本？`, ['整理'], {
    modal: true,
    detail: [
      '名字现在只认文件名。旧版本在角色卡、设定、细纲、叙事线里另记的名字（frontmatter 的 name / title / no、开头的标题行）不再读，',
      '只删与文件名一致的那几行，别的一个字不动，同步状态不变。动手前先存一个存档点，每份也各存一版历史。',
      ...differNote,
    ].join('\n'),
  });
  if (pick !== '整理') {
    return;
  }
  await checkpointBefore(project, `整理名字副本之前（${todo.length} 份）`);
  const ws = new Workspace(project);
  let done = 0;
  const skipped: string[] = [];
  for (const f of todo) {
    try {
      await ws.restoreBytes(f.rel, Buffer.from(f.stripped!, 'utf8'), { baseHash: f.hash });
      done++;
    } catch (err) {
      skipped.push(f.rel);
      log.warn(
        `没整理 ${f.rel}`,
        err instanceof WsConflictError ? '扫描之后又被改过，没盖' : describeError(err)
      );
    }
  }
  project.invalidate();
  await project.syncManifest().catch((err) => log.warn('整理之后同步章节清单失败', describeError(err)));
  log.info('整理名字副本', `删了 ${done} 份｜跳过 ${skipped.length} 份｜对不上没动 ${differ.length} 份`);
  host.toast(
    `已整理 ${done} 份文件的名字副本` +
      (skipped.length > 0 ? `；${skipped.length} 份扫描之后又被改过，没动（再点一次整理）` : '') +
      (differ.length > 0 ? `；${differ.length} 份与文件名对不上，没动（明细在日志里）` : '') +
      '。'
  );
}

function stemOf(p: string): string {
  return path.basename(p).replace(/\.md$/i, '');
}
