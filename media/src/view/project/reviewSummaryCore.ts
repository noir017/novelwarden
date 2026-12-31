/**
 * 全书需核对事项汇总的纯数据聚合（GH-9）：零模型调用、零写盘、零 DOM 依赖。
 *
 * 从 `ProjectTree` 现算六类待核对事项，并附带跳回原处或联动筛选所需的目标描述：
 * 1. 待同步章节（`plots` 中 `stale`）
 * 2. 上游变更章节（`plots` 中 `upstreamStale`）
 * 3. 待处理批注（`pendingAnnotations`，复用 GH-12 `summarizePendingAnnotations`，仅统计 `open` 项）
 * 4. 角色卡冲突（`castConflicts`）
 * 5. 叙事线 / 伏笔 / 节奏 / 时间线告警（`threads.watch`、`threads.watch.rhythm`、`threads.timeline.issues`）
 * 6. 未解决的失败记录（`failures`）
 */
import { describeRhythmIssue } from '../../protocol';
import type { FailureView, ProjectNode, ProjectTree } from '../../protocol';

export type ReviewCategoryKey = 'stale' | 'upstream' | 'annotations' | 'conflicts' | 'threads' | 'continuity' | 'failures';

export type ReviewTarget =
  | { kind: 'filterUnsynced' }
  | { kind: 'chapter'; relPath: string }
  | { kind: 'file'; path: string }
  | { kind: 'annotation'; path: string }
  | { kind: 'tab'; tab: 'chapters' | 'characters' | 'lore' | 'threads'; group?: string }
  | { kind: 'timeline'; chapter?: number; fallbackPath?: string }
  | { kind: 'continuity' };

export interface ReviewItem {
  id: string;
  category: ReviewCategoryKey;
  tag: string;
  label: string;
  detail: string;
  target: ReviewTarget;
}

export interface ReviewCategory {
  key: ReviewCategoryKey;
  label: string;
  /** 汇总计数（待处理批注计总条数，其余计事项条数）。 */
  count: number;
  unit: string;
  target: ReviewTarget;
  items: ReviewItem[];
}

export interface ReviewSummary {
  total: number;
  categories: ReviewCategory[];
}

function findNodeLabel(nodes: readonly ProjectNode[], relPath: string): string | undefined {
  for (const node of nodes) {
    if (node.kind === 'file') {
      if (node.relPath === relPath) {
        return node.label;
      }
    } else {
      const hit = findNodeLabel(node.children, relPath);
      if (hit) {
        return hit;
      }
    }
  }
  return undefined;
}

function resolveFailureEntry(
  tree: ProjectTree,
  relPath: string
): { label: string; target: ReviewTarget } {
  const plot = tree.plots.find((p) => p.chapterPath === relPath || p.plotPath === relPath || p.relPath === relPath);
  if (plot) {
    return { label: plot.label, target: { kind: 'file', path: relPath } };
  }
  const arch = tree.architecture.find((a) => a.relPath === relPath);
  if (arch) {
    return { label: arch.label, target: { kind: 'file', path: relPath } };
  }
  if (relPath === tree.globalSummaryPath) {
    return { label: '全文大纲', target: { kind: 'file', path: relPath } };
  }
  if (relPath === tree.styleGuidePath) {
    return { label: '文风指南', target: { kind: 'file', path: relPath } };
  }
  if (relPath === tree.reviewGuidePath) {
    return { label: '审核指南', target: { kind: 'file', path: relPath } };
  }
  if (relPath === tree.threadsPath) {
    return { label: '叙事线', target: { kind: 'tab', tab: 'threads', group: 'threads' } };
  }
  const charLabel = findNodeLabel(tree.characters, relPath);
  if (charLabel) {
    return { label: charLabel, target: { kind: 'file', path: relPath } };
  }
  const loreLabel = findNodeLabel(tree.lore, relPath);
  if (loreLabel) {
    return { label: loreLabel, target: { kind: 'file', path: relPath } };
  }
  if (/\.(md|txt)$/i.test(relPath)) {
    const base = relPath.slice(relPath.lastIndexOf('/') + 1);
    return { label: base.replace(/\.(md|txt)$/i, '') || relPath, target: { kind: 'file', path: relPath } };
  }
  const tab =
    tree.charactersRoot && relPath.startsWith(tree.charactersRoot)
      ? 'characters'
      : tree.loreRoot && relPath.startsWith(tree.loreRoot)
        ? 'lore'
        : tree.threadsPath && relPath.startsWith(tree.threadsPath)
          ? 'threads'
          : 'chapters';
  return { label: relPath, target: { kind: 'tab', tab } };
}

function failureDetail(list: readonly FailureView[]): string {
  const latest = list[0];
  if (!latest) {
    return '';
  }
  const msg = latest.message.replace(/\s+/g, ' ').trim();
  return list.length > 1 ? `${msg}（共 ${list.length} 条）` : msg;
}

/** 从工程树现算全书需核对事项汇总。未初始化工程或全书无待核对项时返回 `total: 0, categories: []`。 */
export function collectReviewSummary(tree: ProjectTree): ReviewSummary {
  if (!tree.initialized) {
    return { total: 0, categories: [] };
  }

  const categories: ReviewCategory[] = [];

  // 1. 待同步章节（stale）
  const stalePlots = tree.plots.filter((p) => p.stale);
  if (stalePlots.length > 0) {
    categories.push({
      key: 'stale',
      label: '待同步章节',
      count: stalePlots.length,
      unit: '章',
      target: { kind: 'filterUnsynced' },
      items: stalePlots.map((p) => ({
        id: `stale:${p.no}:${p.relPath}`,
        category: 'stale',
        tag: '待同步',
        label: p.label,
        detail: p.minorChars !== undefined ? `已改 ${p.minorChars} 字` : '正文待同步',
        target: { kind: 'chapter', relPath: p.relPath },
      })),
    });
  }

  // 2. 上游变更章节（upstreamStale）
  const upstreamPlots = tree.plots.filter((p) => p.upstreamStale);
  if (upstreamPlots.length > 0) {
    categories.push({
      key: 'upstream',
      label: '上游变更',
      count: upstreamPlots.length,
      unit: '章',
      target: { kind: 'tab', tab: 'chapters', group: 'plots' },
      items: upstreamPlots.map((p) => ({
        id: `upstream:${p.no}:${p.relPath}`,
        category: 'upstream',
        tag: '上游变更',
        label: p.label,
        detail: p.plotExists ? '核对细纲或正文' : '核对正文',
        target: p.plotExists && p.plotPath ? { kind: 'file', path: p.plotPath } : { kind: 'chapter', relPath: p.relPath },
      })),
    });
  }

  // 3. 待处理批注（复用 GH-12 summarizePendingAnnotations，仅统计 open 待处理项）
  const pendingFiles = (tree.pendingAnnotations?.files ?? []).filter((f) => f.open > 0);
  const pendingTotal = pendingFiles.reduce((sum, f) => sum + f.open, 0);
  if (pendingTotal > 0) {
    categories.push({
      key: 'annotations',
      label: '待处理批注',
      count: pendingTotal,
      unit: '条',
      target: { kind: 'annotation', path: pendingFiles[0].target },
      items: pendingFiles.map((f) => ({
        id: `ann:${f.target}`,
        category: 'annotations',
        tag: '批注',
        label: f.label || f.target,
        detail: `${f.open} 条待处理`,
        target: { kind: 'annotation', path: f.target },
      })),
    });
  }

  // 4. 角色卡冲突（castConflicts）
  const conflicts = tree.castConflicts ?? [];
  if (conflicts.length > 0) {
    categories.push({
      key: 'conflicts',
      label: '角色冲突',
      count: conflicts.length,
      unit: '项',
      target: { kind: 'tab', tab: 'characters', group: 'characters' },
      items: conflicts.map((c, idx) => ({
        id: `conflict:${c.kind}:${c.name}:${idx}`,
        category: 'conflicts',
        tag: c.kind === 'name' ? '同名冲突' : '别名冲突',
        label: `「${c.name}」`,
        detail: c.cards.map((card) => card.name).join(' / '),
        target: { kind: 'tab', tab: 'characters', group: 'characters' },
      })),
    });
  }

  // 5. 叙事线 / 伏笔 / 节奏 / 时间线告警
  const threadItems: ReviewItem[] = [];
  const through = tree.threads?.through ?? 0;
  const watch = tree.threads?.watch;
  const linePathByName = new Map((tree.threads?.lines ?? []).map((l) => [l.name, l.relPath]));

  for (const line of watch?.lines ?? []) {
    if (through > 0 && through - line.lastActive >= line.stall) {
      const gap = through - line.lastActive;
      const linePath = linePathByName.get(line.name);
      threadItems.push({
        id: `thread-stall:${line.name}`,
        category: 'threads',
        tag: '叙事线',
        label: line.name,
        detail: `断了 ${gap} 章`,
        target: linePath ? { kind: 'file', path: linePath } : { kind: 'tab', tab: 'threads', group: 'threads' },
      });
    }
  }

  const overdueNames = new Set<string>();
  for (const f of watch?.foreshadowing ?? []) {
    if (through > 0 && through > f.resolve) {
      overdueNames.add(f.name);
      threadItems.push({
        id: `thread-overdue:${f.name}`,
        category: 'threads',
        tag: '伏笔',
        label: f.name,
        detail: `计划第 ${f.resolve} 章前收，已逾期`,
        target: { kind: 'tab', tab: 'threads', group: 'threads' },
      });
    }
  }

  for (const u of watch?.unplanted ?? []) {
    if (through > 0 && through > u.plant && !overdueNames.has(u.name)) {
      threadItems.push({
        id: `thread-unplanted:${u.name}`,
        category: 'threads',
        tag: '伏笔',
        label: u.name,
        detail: `计划第 ${u.plant} 章埋，尚未埋`,
        target: { kind: 'tab', tab: 'threads', group: 'threads' },
      });
    }
  }

  for (const [idx, issue] of (watch?.rhythm ?? []).entries()) {
    threadItems.push({
      id: `thread-rhythm:${issue.kind}:${issue.from}-${issue.to}:${idx}`,
      category: 'threads',
      tag: '节奏',
      label: describeRhythmIssue(issue),
      detail: '',
      target: { kind: 'tab', tab: 'threads', group: 'threads' },
    });
  }

  const tl = tree.threads?.timeline;
  for (const [idx, issue] of (tl?.issues ?? []).entries()) {
    threadItems.push({
      id: `timeline-issue:${issue.chapter ?? 's'}:${idx}`,
      category: 'threads',
      tag: '时间线',
      label: issue.text,
      detail: '',
      target: {
        kind: 'timeline',
        ...(issue.chapter !== undefined ? { chapter: issue.chapter } : {}),
        ...(tl?.exists ? { fallbackPath: tl.relPath } : {}),
      },
    });
  }

  if (threadItems.length > 0) {
    categories.push({
      key: 'threads',
      label: '叙事线与时间线',
      count: threadItems.length,
      unit: '条',
      target: { kind: 'tab', tab: 'threads', group: 'threads' },
      items: threadItems,
    });
  }

  // 6. 未解决的失败记录（failures）
  const failureEntries = Object.entries(tree.failures ?? {}).filter(([, list]) => list.length > 0);
  if (failureEntries.length > 0) {
    const failureItems: ReviewItem[] = failureEntries.map(([relPath, list]) => {
      const resolved = resolveFailureEntry(tree, relPath);
      return {
        id: `failure:${relPath}`,
        category: 'failures',
        tag: '失败',
        label: resolved.label,
        detail: failureDetail(list),
        target: resolved.target,
      };
    });
    const totalFailures = failureEntries.reduce((sum, [, list]) => sum + list.length, 0);
    categories.push({
      key: 'failures',
      label: '失败记录',
      count: totalFailures,
      unit: '条',
      target: failureItems[0].target,
      items: failureItems,
    });
  }

  return {
    total: categories.reduce((sum, c) => sum + c.count, 0),
    categories,
  };
}

/**
 * 找出全书需核对汇总里已存在的、与指定章节（正文/细纲/章号）相关的提醒，供连续性核对条目直接互通跳转，
 * 不另起重复告警、也不重复计次。
 */
export function relatedAlertsForContinuity(
  summary: ReviewSummary,
  chapterPath: string,
  plotPath: string,
  chapterNo: number
): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const cat of summary.categories) {
    if (cat.key === 'stale' || cat.key === 'conflicts' || cat.key === 'continuity') {
      continue;
    }
    for (const item of cat.items) {
      const t = item.target;
      const matched =
        (t.kind === 'file' && (t.path === chapterPath || t.path === plotPath)) ||
        (t.kind === 'chapter' && t.relPath === chapterPath) ||
        (t.kind === 'annotation' && (t.path === chapterPath || t.path === plotPath)) ||
        (t.kind === 'timeline' && t.chapter === chapterNo);
      if (matched) {
        out.push(item);
      }
    }
  }
  return out;
}
