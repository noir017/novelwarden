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
import type {
  ChapterLedgerDetail,
  LedgerLatestItem,
  LedgerOverview,
  LedgerVersionState,
} from '../protocol/chapterLedger';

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
  /** `fresh: true` 重读正文失败时的原因；存在时说明 `textHash` 只是缓存值，不可用于可靠判断版本关系。 */
  textError?: string;
}

/** 这一条对着的是不是此刻的正文。没记 textHash（作者手写的行）时是 undefined：说不清。 */
export function isCurrent(e: LedgerEvent, textHash: string): boolean | undefined {
  return e.textHash ? e.textHash === textHash : undefined;
}

/** 计算一条记录相对可靠正文指纹的版本关系：缺记录指纹或正文指纹不可靠时一律判为无法判断。 */
export function versionStateOf(e: LedgerEvent, reliableTextHash?: string): LedgerVersionState {
  if (!reliableTextHash || !e.textHash) {
    return 'unknown';
  }
  return e.textHash === reliableTextHash ? 'current' : 'changed';
}

/** 一章的履历。没有履历就是空的 `events`，不报错（第 1 条）。`fresh`：现读正文算指纹（单章看时用；一览用缓存的）。 */
export async function readChapterLedger(
  ws: Workspace,
  project: NovelProject,
  chapter: Chapter,
  opts: { fresh?: boolean } = {}
): Promise<ChapterLedger> {
  let textHash = chapter.contentHash;
  let textError: string | undefined;
  if (opts.fresh) {
    try {
      textHash = hash((await ws.read(chapter.relPath)).text.trim());
    } catch (err) {
      // 读不出正文时保留列表指纹兼容既有调用方（第 1 条），同时记录 textError 让 WebUI 判为「无法判断」并允许重试。
      textError = err instanceof Error ? err.message : String(err);
    }
  }
  const rel = project.ledgerMirrorOf(chapter.relPath);
  const out: ChapterLedger = {
    chapter,
    events: [],
    bad: [],
    textHash,
    ...(rel ? { rel } : {}),
    ...(textError ? { textError } : {}),
  };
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

function toLatestItem(e: LedgerEvent, reliableTextHash?: string): LedgerLatestItem {
  return {
    kind: e.kind,
    ...(e.status !== undefined ? { status: e.status } : {}),
    at: e.at,
    ...(e.summary !== undefined ? { summary: e.summary } : {}),
    versionState: versionStateOf(e, reliableTextHash),
  };
}

/** 全书履历总览：按章号升序，沿用章节列表的正文指纹，只传各类最新摘要与异常提示（不写盘、不调模型）。 */
export async function buildLedgerOverview(ws: Workspace, project: NovelProject): Promise<LedgerOverview> {
  if (!(await project.isInitialized())) {
    return { initialized: false, chapters: [] };
  }
  const list = await listChapterLedgers(ws, project);
  return {
    initialized: true,
    chapters: list.map((one) => {
      const reliableHash = one.textHash || undefined;
      return {
        no: one.chapter.order,
        title: one.chapter.title,
        chapterPath: one.chapter.relPath,
        latest: latestByKind(one.events).map((e) => toLatestItem(e, reliableHash)),
        bad: one.bad,
        ...(one.error ? { error: one.error } : {}),
      };
    }),
  };
}

/** 单章履历详情：只读该章履历并重读正文算指纹；正文重读失败时返回 textError 并将全部版本关系判为无法判断。 */
export async function buildChapterLedgerDetail(
  ws: Workspace,
  project: NovelProject,
  chapterNo: number
): Promise<ChapterLedgerDetail> {
  if (!(await project.isInitialized())) {
    return { initialized: false, no: chapterNo, title: '', chapterPath: '', bad: [], latest: [], events: [] };
  }
  const chapter = (await project.listChapters()).find((c) => c.order === chapterNo);
  if (!chapter) {
    return { initialized: true, notFound: true, no: chapterNo, title: '', chapterPath: '', bad: [], latest: [], events: [] };
  }
  const one = await readChapterLedger(ws, project, chapter, { fresh: true });
  const reliableHash = one.textError ? undefined : one.textHash || undefined;
  const latest = latestByKind(one.events).map((e) => toLatestItem(e, reliableHash));
  const events = one.events
    .map((e, index) => ({
      index,
      v: e.v,
      at: e.at,
      kind: e.kind,
      ...(e.status !== undefined ? { status: e.status } : {}),
      ...(e.textHash !== undefined ? { textHash: e.textHash } : {}),
      ...(e.chars !== undefined ? { chars: e.chars } : {}),
      ...(e.summary !== undefined ? { summary: e.summary } : {}),
      ...(e.run !== undefined ? { run: e.run } : {}),
      ...(e.by !== undefined ? { by: e.by } : {}),
      ...(e.data !== undefined ? { data: e.data } : {}),
      versionState: versionStateOf(e, reliableHash),
    }))
    .reverse();
  return {
    initialized: true,
    no: chapter.order,
    title: chapter.title,
    chapterPath: chapter.relPath,
    ...(reliableHash ? { textHash: reliableHash } : {}),
    ...(one.textError ? { textError: one.textError } : {}),
    ...(one.error ? { error: one.error } : {}),
    bad: one.bad,
    latest,
    events,
  };
}

export { latestByKind };
