/**
 * 编辑器侧的独立候选稿轻量索引缓存（B1.2）。
 *
 * 与 `chapterIndex.ts` 同构：监听后端推送的 `candidateIndex`，按工程内单调递增 `seq` 丢弃迟到快照；
 * 供标题栏「正文｜细纲｜草稿｜候选稿」与审阅视图共同查询，避免循环依赖。
 */
import type { CandidateReviewTarget } from '../globals';
import type { CandidateIndexEntry, CandidateReviewIndex, ChapterIndexEntry } from '../protocol';
import { onMessage } from '../vscodeApi';

let lastSeq = 0;
let currentIndex: CandidateReviewIndex | undefined;
let lastError: string | undefined;
let installed = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) {
    fn();
  }
}

/** 安装编辑器侧候选稿索引监听（在 createPane 之前安装，供 titleBar 订阅）。 */
export function installCandidateReviewIndex(): void {
  if (installed) {
    return;
  }
  installed = true;

  onMessage((msg) => {
    if (msg.type !== 'candidateIndex') {
      return;
    }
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
    lastSeq = 0;
    currentIndex = undefined;
    lastError = undefined;
    notify();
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
