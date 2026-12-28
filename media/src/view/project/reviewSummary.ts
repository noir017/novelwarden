/**
 * 工程页「需核对」汇总区（GH-9）：集中呈现全书待核对事项，并提供一键跳回原处或联动筛选入口。
 *
 * - 只读现算（数据聚合在 `reviewSummaryCore.ts`），零模型调用、不写盘。
 * - 全书无待核对项时返回 `null`，不留空占位或残留红点。
 * - 独立版工作台（`projectNav` 活动栏模式）放进章节页顶部 `book` 区；VS Code 侧栏放进「概览」页，两者共用同一份组件。
 */
import { el as mk } from '../../dom';
import { commandAnnotations, commandTimelineOverview, queryAnnotations, queryTimelineOverview } from '../../globals';
import { openChapterMessage } from '../../narrow';
import type { ProjectTree } from '../../protocol';
import { openPath, vscode } from '../store';
import { filterChaptersByStage } from './chapterFilter';
import { collectReviewSummary } from './reviewSummaryCore';
import type { ReviewItem, ReviewTarget } from './reviewSummaryCore';
import { showProjectTab } from './tabs';
import { openGroups, reviewView } from './treeState';

/** 默认展示的最多明细条数；超出时提供展开/收起切换，避免长篇工程挤占侧栏。 */
const DEFAULT_VISIBLE_ITEMS = 8;

function navigateTo(target: ReviewTarget, rerender: () => void): void {
  switch (target.kind) {
    case 'filterUnsynced':
      showProjectTab('chapters');
      filterChaptersByStage('unsynced', rerender);
      document.querySelector<HTMLElement>('#projectBody [data-group="plots"]')?.scrollIntoView({ block: 'nearest' });
      break;
    case 'chapter':
      vscode.postMessage(openChapterMessage(target.relPath, false));
      break;
    case 'file':
      openPath(target.path);
      break;
    case 'annotation':
      if (queryAnnotations().available) {
        commandAnnotations('openForFile', target.path);
      } else {
        openPath(target.path);
      }
      break;
    case 'tab':
      if (target.group) {
        openGroups[target.group] = true;
      }
      if (target.tab === 'threads') {
        openGroups.threads = true;
        openGroups.timeline = true;
      }
      showProjectTab(target.tab);
      rerender();
      break;
    case 'timeline':
      openGroups.timeline = true;
      openGroups.threads = true;
      showProjectTab('threads');
      rerender();
      if (queryTimelineOverview()) {
        commandTimelineOverview(target.chapter);
      } else if (target.fallbackPath && target.chapter === undefined) {
        openPath(target.fallbackPath);
      }
      break;
  }
}

function buildItemRow(item: ReviewItem, rerender: () => void): HTMLButtonElement {
  const btn = mk('button', `review-item review-cat-${item.category}`);
  btn.type = 'button';
  btn.dataset.reviewCategory = item.category;
  btn.dataset.reviewId = item.id;
  btn.title = item.detail ? `${item.tag}：${item.label}（${item.detail}）` : `${item.tag}：${item.label}`;

  btn.appendChild(mk('span', `review-tag review-tag-${item.category}`, item.tag));
  btn.appendChild(mk('span', 'review-label', item.label));
  if (item.detail) {
    btn.appendChild(mk('span', 'meta review-detail', item.detail));
  }
  btn.addEventListener('click', () => navigateTo(item.target, rerender));
  return btn;
}

/**
 * 构造工程页「需核对」汇总卡片；全书无待核对事项时返回 `null`。
 *
 * 独立使用 `.review-summary` 容器（不借 `.group` / `.group-name`），与 `.banner-summary` 一样作为
 * 排在结构分组（「全书」/「故事架构」）之上的状态汇总区，不改变结构分组的顺序契约。
 */
export function buildReviewSummary(tree: ProjectTree, rerender: () => void): HTMLElement | null {
  const summary = collectReviewSummary(tree);
  if (summary.total === 0) {
    return null;
  }

  const box = mk('section', 'review-summary');
  box.dataset.group = 'review';
  box.setAttribute('aria-label', '需核对');

  const head = mk('div', 'review-head');
  const toggle = mk('button', 'review-toggle');
  toggle.type = 'button';
  const caret = mk('span', 'caret');
  caret.setAttribute('aria-hidden', 'true');
  toggle.appendChild(caret);
  toggle.appendChild(mk('span', 'review-title', '需核对'));
  toggle.appendChild(mk('span', 'meta review-meta', `${summary.total} 项`));
  head.appendChild(toggle);
  box.appendChild(head);

  const body = mk('div', 'review-body');

  const buildBody = (): void => {
    body.replaceChildren();
    const chips = mk('div', 'review-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', '需核对事项分类汇总');
    for (const cat of summary.categories) {
      const chip = mk('button', `chip-btn review-chip review-cat-${cat.key}`);
      chip.type = 'button';
      chip.dataset.reviewCat = cat.key;
      chip.appendChild(mk('span', 'review-chip-label', cat.label));
      chip.appendChild(mk('span', 'review-chip-count', `${cat.count}`));
      chip.title =
        cat.key === 'stale'
          ? `筛选 ${cat.count} 章待同步章节`
          : `查看 ${cat.label}（${cat.count} ${cat.unit}）`;
      chip.addEventListener('click', () => navigateTo(cat.target, rerender));
      chips.appendChild(chip);
    }
    body.appendChild(chips);

    const allItems = summary.categories.flatMap((c) => c.items);
    const truncated = !reviewView.expanded && allItems.length > DEFAULT_VISIBLE_ITEMS;
    const visible = truncated ? allItems.slice(0, DEFAULT_VISIBLE_ITEMS) : allItems;

    const list = mk('div', 'review-list');
    for (const item of visible) {
      list.appendChild(buildItemRow(item, rerender));
    }
    body.appendChild(list);

    if (allItems.length > DEFAULT_VISIBLE_ITEMS) {
      const more = mk(
        'button',
        'link review-toggle-more',
        reviewView.expanded ? '收起多余条目' : `展开其余 ${allItems.length - DEFAULT_VISIBLE_ITEMS} 项`
      );
      more.type = 'button';
      more.addEventListener('click', () => {
        reviewView.expanded = !reviewView.expanded;
        rerender();
      });
      body.appendChild(more);
    }
  };

  let built = false;
  const syncOpen = (): void => {
    const open = openGroups.review !== false;
    caret.textContent = open ? '▾' : '▸';
    toggle.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    if (open && !built) {
      built = true;
      buildBody();
    }
  };
  toggle.addEventListener('click', () => {
    openGroups.review = openGroups.review === false;
    syncOpen();
  });
  syncOpen();

  box.appendChild(body);
  return box;
}
