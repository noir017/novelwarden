/**
 * 工程页「章节」列表的独立候选稿索引状态（B1.2）。
 *
 * - 只读、零模型调用；独立于 `ProjectTree` 的正式章节统计，不改变正式章数、字数、卷进度与下一章推荐；
 * - 按 `seq` 单调递增守卫，丢弃乱序到达的旧快照；切书（`nf-workspace-reset`）清空状态；
 * - 未收到任何 `candidateIndex`（旧服务不支持）时不展示入口，不把协议缺失解释成「没有候选稿」。
 */
import type {
  CandidateDamagedEntry,
  CandidateIndexEntry,
  CandidateReviewIndex,
  OriginState,
  ProjectPlotNode,
} from '../../protocol';
import { onMessage } from '../../vscodeApi';
import { vscode } from '../store';
import { chapterView } from './treeState';

export interface CandidateOnlyGroup {
  volume: string;
  no: number;
  title: string;
  entries: CandidateIndexEntry[];
}

let lastSeq = 0;
let currentIndex: CandidateReviewIndex | undefined;
let lastError: string | undefined;
let installed = false;
let onChange: () => void = () => {};

/** 安装工程页候选稿索引监听（仅安装一次）。 */
export function installProjectCandidates(rerender: () => void): void {
  onChange = rerender;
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
    onChange();
  });

  window.addEventListener('nf-workspace-reset', () => {
    lastSeq = 0;
    currentIndex = undefined;
    lastError = undefined;
    onChange();
  });

  // 断线重连后服务端可能已重启或重建控制器，seq 会从 1 重新计数；重置 lastSeq（保留当前缓存防闪烁）。
  window.addEventListener('nf-connection', (e) => {
    const state = (e as CustomEvent<{ state?: string }>).detail?.state;
    if (state === 'restored') {
      lastSeq = 0;
    }
  });
}

export function candidateIndexSnapshot(): CandidateReviewIndex | undefined {
  return currentIndex;
}

export function candidateIndexError(): string | undefined {
  return lastError;
}

/** 请求后端重新读取候选稿索引（索引加载失败时点重试）。 */
export function retryCandidateIndex(): void {
  vscode.postMessage({ type: 'requestCandidateIndex' });
}

/** 精确匹配某正式章节行（正文路径或镜像细纲路径）的待审候选稿；绝不凭章号合并。 */
export function candidatesForPlot(p: ProjectPlotNode): CandidateIndexEntry[] {
  if (!currentIndex?.initialized) {
    return [];
  }
  if (p.chapterPath) {
    return currentIndex.items.filter(
      (e) => e.binding.kind === 'chapter' && e.binding.chapterPath === p.chapterPath
    );
  }
  if (p.plotExists && p.plotPath) {
    return currentIndex.items.filter(
      (e) => e.binding.kind === 'plot' && e.binding.plotPath === p.plotPath
    );
  }
  return [];
}

/** 无正式正文与细纲的「仅候选稿」条目，按（卷名，章号）分组并按章号升序。 */
export function candidateOnlyGroups(): CandidateOnlyGroup[] {
  if (!currentIndex?.initialized) {
    return [];
  }
  const map = new Map<string, CandidateOnlyGroup>();
  for (const entry of currentIndex.items) {
    if (entry.binding.kind !== 'candidateOnly') {
      continue;
    }
    const key = `${entry.volume}\0${entry.no}`;
    let group = map.get(key);
    if (!group) {
      group = { volume: entry.volume, no: entry.no, title: entry.title, entries: [] };
      map.set(key, group);
    } else if (!group.title && entry.title) {
      group.title = entry.title;
    }
    group.entries.push(entry);
  }
  return [...map.values()].sort((a, b) => a.no - b.no || a.volume.localeCompare(b.volume));
}

export function ambiguousCandidates(): CandidateIndexEntry[] {
  return currentIndex?.initialized ? currentIndex.ambiguous : [];
}

export function damagedCandidates(): CandidateDamagedEntry[] {
  return currentIndex?.initialized ? currentIndex.damaged : [];
}

export function isConflictOrigin(origin: OriginState): boolean {
  return origin === 'changed' || origin === 'missing' || origin === 'created';
}

export function hasConflictCandidate(entries: readonly CandidateIndexEntry[]): boolean {
  return entries.some((e) => isConflictOrigin(e.origin));
}

export function describeOriginShort(origin: OriginState, mode?: CandidateIndexEntry['mode']): string {
  switch (origin) {
    case 'same':
      return mode === 'new' ? '新章' : '原稿未变';
    case 'applied':
      return '已是当前版';
    case 'earlier':
      return '旧版曾采纳';
    case 'changed':
      return '原稿已变';
    case 'missing':
      return '原稿已消失';
    case 'created':
      return '同号已有正文';
  }
}

/** 仅候选稿行是否命中当前章节筛选条件（筛正式同步状态时不混入仅候选稿行）。 */
export function matchesCandidateOnlyFilter(group: CandidateOnlyGroup): boolean {
  if (chapterView.stage !== '') {
    return false;
  }
  if (chapterView.volume !== null && group.volume !== chapterView.volume) {
    return false;
  }
  const q = chapterView.query.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const noStr = String(group.no);
  const padded = noStr.padStart(3, '0');
  const compact = `第${noStr}章`;
  const label = group.title ? `第 ${group.no} 章 ${group.title}` : `第 ${group.no} 章`;
  return (
    label.toLowerCase().includes(q) ||
    group.title.toLowerCase().includes(q) ||
    noStr.includes(q) ||
    padded.includes(q) ||
    compact.includes(q)
  );
}
