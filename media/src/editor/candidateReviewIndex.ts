/**
 * 编辑器侧的独立候选稿轻量索引缓存与连读导航顺序（B1.2 / B1.4）。
 *
 * 与 `chapterIndex.ts` 同构：监听后端推送的 `candidateIndex`，按工程内单调递增 `seq` 丢弃迟到快照；
 * 回前台与窗口重新聚焦时合并请求核对索引；供标题栏「正文｜细纲｜草稿｜候选稿」与审阅视图共同查询。
 */
import type { CandidateReviewTarget } from '../globals';
import type { CandidateIndexEntry, CandidateReviewIndex, ChapterIndexEntry, InMessage } from '../protocol';
import { onMessage } from '../vscodeApi';
import { newRequestId } from './replace';

/** 回前台 / 聚焦触发索引核对的去抖间隔（毫秒），合并同刻触发的 visibilitychange 与 focus。 */
const FOREGROUND_REFRESH_DELAY_MS = 300;

/** 按章节列表顺序排好的一站待审章节（连读上一章 / 下一章用）。 */
export interface CandidateReviewStop {
  key: string;
  no: number;
  title: string;
  volume: string;
  target: CandidateReviewTarget;
  entries: CandidateIndexEntry[];
}

let lastSeq = 0;
let currentIndex: CandidateReviewIndex | undefined;
let lastError: string | undefined;
let installed = false;
let hasReceivedIndex = false;
let post: ((msg: InMessage) => void) | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) {
    fn();
  }
}

/** 主动向后端请求重新核对候选稿索引（回前台、手动刷新或重试）。 */
export function requestCandidateIndexRefresh(): void {
  if (!post) {
    return;
  }
  post({ type: 'requestCandidateIndex', requestId: newRequestId('cand-idx') });
}

function scheduleForegroundRefresh(): void {
  // 未收到过 candidateIndex（旧服务不支持或尚未连上）时不主动探询，避免把协议缺失误当空列表。
  if (!hasReceivedIndex || !post) {
    return;
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    requestCandidateIndexRefresh();
  }, FOREGROUND_REFRESH_DELAY_MS);
}

/** 安装编辑器侧候选稿索引监听（在 createPane 之前安装，供 titleBar 订阅）。 */
export function installCandidateReviewIndex(postMessage?: (msg: InMessage) => void): void {
  if (postMessage) {
    post = postMessage;
  }
  if (installed) {
    return;
  }
  installed = true;

  onMessage((msg) => {
    if (msg.type !== 'candidateIndex') {
      return;
    }
    hasReceivedIndex = true;
    if (typeof msg.seq === 'number' && msg.seq <= lastSeq) {
      return;
    }
    if (typeof msg.seq === 'number') {
      lastSeq = msg.seq;
    }
    if (msg.index) {
      currentIndex = msg.index;
      lastError = undefined;
    } else if (msg.error) {
      lastError = msg.error;
    }
    notify();
  });

  window.addEventListener('nf-workspace-reset', () => {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    lastSeq = 0;
    currentIndex = undefined;
    lastError = undefined;
    notify();
  });

  // 断线重连后服务端可能已重启或空闲回收重建了控制器，其 candidateIndex.seq 会从 1 重新计数；
  // 在 restored（由 socket.onopen 同步派发、早于新连接首包）重置 lastSeq，保留当前界面缓存避免闪烁，
  // 让重连首推及后续更新立即生效，同时继续屏蔽同一连接内的乱序旧包。
  window.addEventListener('nf-connection', (e) => {
    const state = (e as CustomEvent<{ state?: string }>).detail?.state;
    if (state === 'restored') {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      lastSeq = 0;
    }
  });

  window.addEventListener('focus', scheduleForegroundRefresh);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      scheduleForegroundRefresh();
    }
  });
}

export function onCandidateReviewIndex(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function candidateReviewIndex(): CandidateReviewIndex | undefined {
  return currentIndex;
}

export function candidateReviewIndexError(): string | undefined {
  return lastError;
}

/** 精确匹配某正式章节（正文路径优先，否则镜像细纲路径）的待审候选稿。 */
export function candidatesForChapterEntry(entry: ChapterIndexEntry): CandidateIndexEntry[] {
  if (!currentIndex?.initialized) {
    return [];
  }
  if (entry.chapterPath) {
    return currentIndex.items.filter(
      (e) => e.binding.kind === 'chapter' && e.binding.chapterPath === entry.chapterPath
    );
  }
  if (entry.plotExists && entry.plotPath) {
    return currentIndex.items.filter(
      (e) => e.binding.kind === 'plot' && e.binding.plotPath === entry.plotPath
    );
  }
  return [];
}

/** 按打开目标筛出待审候选稿列表（保留后端排序：时间倒序、同刻按稿号升序）。 */
export function candidatesForTarget(target: CandidateReviewTarget): CandidateIndexEntry[] {
  if (!currentIndex?.initialized) {
    return [];
  }
  if (target.kind === 'chapter') {
    if (target.chapterPath) {
      return currentIndex.items.filter(
        (e) => e.binding.kind === 'chapter' && e.binding.chapterPath === target.chapterPath
      );
    }
    if (target.plotPath) {
      return currentIndex.items.filter(
        (e) => e.binding.kind === 'plot' && e.binding.plotPath === target.plotPath
      );
    }
    return [];
  }
  if (target.kind === 'candidateOnly') {
    return currentIndex.items.filter(
      (e) => e.binding.kind === 'candidateOnly' && e.volume === target.volume && e.no === target.no
    );
  }
  const found =
    currentIndex.items.find((e) => e.id === target.candidateId) ??
    currentIndex.ambiguous.find((e) => e.id === target.candidateId);
  return found ? [found] : [];
}

/** 按稿号查找轻量索引条目（含待核对组）。 */
export function findCandidateEntry(id: string): CandidateIndexEntry | undefined {
  if (!currentIndex?.initialized) {
    return undefined;
  }
  return currentIndex.items.find((e) => e.id === id) ?? currentIndex.ambiguous.find((e) => e.id === id);
}

/** 稳定标识一站审阅目标（用于定位当前站与记忆同章上次选过的稿件/版本）。 */
export function stopKeyOfTarget(target: CandidateReviewTarget): string {
  if (target.kind === 'chapter') {
    return target.chapterPath ? `ch:${target.chapterPath}` : `plot:${target.plotPath ?? ''}`;
  }
  if (target.kind === 'candidateOnly') {
    return `only:${target.volume}\0${target.no}`;
  }
  return `cand:${target.candidateId}`;
}

function entriesForChapterInIndex(entry: ChapterIndexEntry, index: CandidateReviewIndex): CandidateIndexEntry[] {
  if (entry.chapterPath) {
    return index.items.filter((e) => e.binding.kind === 'chapter' && e.binding.chapterPath === entry.chapterPath);
  }
  if (entry.plotExists && entry.plotPath) {
    return index.items.filter((e) => e.binding.kind === 'plot' && e.binding.plotPath === entry.plotPath);
  }
  return [];
}

function groupCandidateOnly(index: CandidateReviewIndex): CandidateReviewStop[] {
  const map = new Map<string, CandidateReviewStop>();
  for (const e of index.items) {
    if (e.binding.kind !== 'candidateOnly') {
      continue;
    }
    const key = `only:${e.volume}\0${e.no}`;
    let stop = map.get(key);
    if (!stop) {
      stop = {
        key,
        no: e.no,
        title: e.title,
        volume: e.volume,
        target: { kind: 'candidateOnly', volume: e.volume, no: e.no, title: e.title },
        entries: [],
      };
      map.set(key, stop);
    } else if (!stop.title && e.title) {
      stop.title = e.title;
      if (stop.target.kind === 'candidateOnly') {
        stop.target = { ...stop.target, title: e.title };
      }
    }
    stop.entries.push(e);
  }
  return [...map.values()].sort((a, b) => a.no - b.no || a.volume.localeCompare(b.volume));
}

function mergeByChapterNo(formal: CandidateReviewStop[], only: CandidateReviewStop[]): CandidateReviewStop[] {
  const out: CandidateReviewStop[] = [];
  let fi = 0;
  let oi = 0;
  while (fi < formal.length || oi < only.length) {
    if (oi >= only.length || (fi < formal.length && formal[fi].no <= only[oi].no)) {
      out.push(formal[fi]);
      fi += 1;
    } else {
      out.push(only[oi]);
      oi += 1;
    }
  }
  return out;
}

/**
 * 按章节列表顺序派生「有待审候选稿的章节」连读序列，跳过无稿章节。
 * 分卷时按卷顺序在各卷内按章号合并正式章与仅候选稿章；未归卷的仅候选稿与待核对稿排在末尾。
 */
export function candidateReviewStops(
  chapters: readonly ChapterIndexEntry[],
  index: CandidateReviewIndex | undefined = currentIndex
): CandidateReviewStop[] {
  if (!index?.initialized) {
    return [];
  }
  const onlyGroups = groupCandidateOnly(index);
  const hasVolumes = chapters.some((c) => c.volume !== '');
  const stops: CandidateReviewStop[] = [];

  if (hasVolumes) {
    const volumeOrder: string[] = [];
    const seenVol = new Set<string>();
    for (const c of chapters) {
      if (!seenVol.has(c.volume)) {
        seenVol.add(c.volume);
        volumeOrder.push(c.volume);
      }
    }
    const usedOnly = new Set<string>();
    for (const vol of volumeOrder) {
      const formalStops: CandidateReviewStop[] = [];
      for (const c of chapters) {
        if (c.volume !== vol) {
          continue;
        }
        const entries = entriesForChapterInIndex(c, index);
        if (entries.length === 0) {
          continue;
        }
        const target: CandidateReviewTarget = {
          kind: 'chapter',
          chapterPath: c.chapterPath || undefined,
          plotPath: c.plotExists ? c.plotPath : undefined,
          no: c.no,
          volume: c.volume,
          title: c.title,
        };
        formalStops.push({ key: stopKeyOfTarget(target), no: c.no, title: c.title, volume: c.volume, target, entries });
      }
      const volOnly = onlyGroups.filter((g) => g.volume === vol);
      for (const g of volOnly) {
        usedOnly.add(g.key);
      }
      stops.push(...mergeByChapterNo(formalStops, volOnly));
    }
    for (const g of onlyGroups) {
      if (!usedOnly.has(g.key)) {
        stops.push(g);
      }
    }
  } else {
    const formalStops: CandidateReviewStop[] = [];
    for (const c of chapters) {
      const entries = entriesForChapterInIndex(c, index);
      if (entries.length === 0) {
        continue;
      }
      const target: CandidateReviewTarget = {
        kind: 'chapter',
        chapterPath: c.chapterPath || undefined,
        plotPath: c.plotExists ? c.plotPath : undefined,
        no: c.no,
        volume: c.volume,
        title: c.title,
      };
      formalStops.push({ key: stopKeyOfTarget(target), no: c.no, title: c.title, volume: c.volume, target, entries });
    }
    const flatOnly = onlyGroups.filter((g) => g.volume === '');
    const extraOnly = onlyGroups.filter((g) => g.volume !== '');
    stops.push(...mergeByChapterNo(formalStops, flatOnly), ...extraOnly);
  }

  for (const amb of index.ambiguous) {
    const target: CandidateReviewTarget = { kind: 'candidate', candidateId: amb.id };
    stops.push({
      key: stopKeyOfTarget(target),
      no: amb.no,
      title: amb.title,
      volume: amb.volume,
      target,
      entries: [amb],
    });
  }

  return stops;
}
