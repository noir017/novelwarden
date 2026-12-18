/**
 * 章节履历的只读聚合（格式在 model/ledgerFile.ts，追加在 features/ledger.ts）：一章的全部事件、每一类最新的一条、
 * 那一条对着的是不是此刻的正文。**全是现算**：没有索引文件，全书一览就是逐章读一遍履历。
 *
 * 「正文指纹」与工程里别处同一个口径：`hash(正文.trim())`，就是 `Chapter.contentHash`、细纲 `sourceHash` 比的那个数。
 * 一览用章节列表里缓存的指纹（不再逐章读正文）；单章现读一次正文。
 */
import type { NovelProject } from '../model/project';
import type { Chapter } from '../model/types';
import type { Workspace } from '../workspace';
import { WsError } from '../workspace';
import { hash } from '../model/fs';
import { LedgerEvent, latestByKind, parseLedger } from '../model/ledgerFile';

export interface ChapterLedger {
  chapter: Chapter;
  /** 履历文件（工程相对路径）。正文不在章节根下时推导不出，是 undefined。 */
  rel?: string;
  /** 按记下的顺序。 */
  events: LedgerEvent[];
  /** 读不懂、跳过了的行号。 */
  bad: number[];
  /** 读不出来（太大、权限）时的原因；没有履历不算。 */
  error?: string;
  /** 此刻正文的指纹。 */
  textHash: string;
}

/** 这一条对着的是不是此刻的正文。没记 textHash（作者手写的行）时是 undefined：说不清。 */
export function isCurrent(e: LedgerEvent, textHash: string): boolean | undefined {
  return e.textHash ? e.textHash === textHash : undefined;
}

/** 一章的履历。没有履历就是空的 `events`，不报错（第 1 条）。`fresh`：现读正文算指纹（单章看时用；一览用缓存的）。 */
export async function readChapterLedger(
  ws: Workspace,
  project: NovelProject,
  chapter: Chapter,
  opts: { fresh?: boolean } = {}
): Promise<ChapterLedger> {
  let textHash = chapter.contentHash;
  if (opts.fresh) {
    try {
      textHash = hash((await ws.read(chapter.relPath)).text.trim());
    } catch {
      // 读不出正文就用列表里的那个（第 1 条）。
    }
  }
  const rel = project.ledgerMirrorOf(chapter.relPath);
  const out: ChapterLedger = { chapter, events: [], bad: [], textHash, ...(rel ? { rel } : {}) };
  if (!rel) {
    return out;
  }
  try {
    const parsed = parseLedger((await ws.read(rel)).text);
    out.events = parsed.events;
    out.bad = parsed.bad;
  } catch (err) {
    if (!(err instanceof WsError && err.code === 'notFound')) {
      out.error = err instanceof Error ? err.message : String(err);
    }
  }
  return out;
}

/** 全书有履历的章（按章号），可按章号区间限定。只读履历文件在的那几章。 */
export async function listChapterLedgers(
  ws: Workspace,
  project: NovelProject,
  range: { from?: number; to?: number } = {}
): Promise<ChapterLedger[]> {
  const out: ChapterLedger[] = [];
  for (const chapter of await project.listChapters()) {
    if ((range.from !== undefined && chapter.order < range.from) || (range.to !== undefined && chapter.order > range.to)) {
      continue;
    }
    const one = await readChapterLedger(ws, project, chapter);
    if (one.events.length > 0 || one.bad.length > 0 || one.error) {
      out.push(one);
    }
  }
  return out;
}

export { latestByKind };
