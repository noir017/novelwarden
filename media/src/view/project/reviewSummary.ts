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
import type {
  ContinuityFollowUpView,
  ContinuityMinorEditEntry,
  ContinuityReviewReport,
  ProjectTree,
} from '../../protocol';
import { openPath, vscode } from '../store';
import { filterChaptersByStage } from './chapterFilter';
import {
  continuityReviewState,
  requestContinuityReview,
  toggleContinuityPanel,
} from './continuityReview';
import { collectReviewSummary, relatedAlertsForContinuity } from './reviewSummaryCore';
import type { ReviewItem, ReviewSummary, ReviewTarget } from './reviewSummaryCore';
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
    case 'continuity':
      toggleContinuityPanel();
      break;
  }
}

function buildJumpActions(chapterPath: string, plotPath: string): HTMLElement {
  const actions = mk('span', 'review-continuity-jumps');
  if (chapterPath) {
    const bodyBtn = mk('button', 'link review-jump-btn', '正文');
    bodyBtn.type = 'button';
    bodyBtn.dataset.jump = 'chapter';
    bodyBtn.dataset.path = chapterPath;
    bodyBtn.title = `打开正文：${chapterPath}`;
    bodyBtn.addEventListener('click', () => openPath(chapterPath));
    actions.appendChild(bodyBtn);
  }
  if (plotPath) {
    const plotBtn = mk('button', 'link review-jump-btn', '细纲');
    plotBtn.type = 'button';
    plotBtn.dataset.jump = 'plot';
    plotBtn.dataset.path = plotPath;
    plotBtn.title = `打开细纲：${plotPath}`;
    plotBtn.addEventListener('click', () => openPath(plotPath));
    actions.appendChild(plotBtn);
  }
  return actions;
}

function buildRelatedAlerts(
  summary: ReviewSummary,
  chapterPath: string,
  plotPath: string,
  chapterNo: number,
  rerender: () => void
): HTMLElement | null {
  const related = relatedAlertsForContinuity(summary, chapterPath, plotPath, chapterNo);
  if (related.length === 0) {
    return null;
  }
  const wrap = mk('div', 'review-continuity-related');
  wrap.appendChild(mk('span', 'meta', '关联提醒：'));
  for (const item of related) {
    const pill = mk('button', `review-related-pill review-tag-${item.category}`, item.tag);
    pill.type = 'button';
    pill.dataset.relatedCategory = item.category;
    pill.title = item.detail ? `${item.tag}：${item.label}（${item.detail}）` : `${item.tag}：${item.label}`;
    pill.addEventListener('click', () => navigateTo(item.target, rerender));
    wrap.appendChild(pill);
  }
  return wrap;
}

function buildFollowUpsBlock(followUps: readonly ContinuityFollowUpView[], omitted = 0): HTMLElement {
  const box = mk('div', 'review-continuity-followups');
  const heading =
    omitted > 0 ? `后文已同步状态变更（另有 ${omitted} 条候选省略，核实请回正文）` : '后文已同步状态变更';
  box.appendChild(mk('div', 'meta review-continuity-subhead', heading));
  for (const fu of followUps) {
    const row = mk('div', 'review-continuity-followup');
    const prefix = `第 ${fu.chapter} 章${fu.volume ? `（${fu.volume}）` : ''}`;
    const text = fu.name ? `${fu.name}：${fu.text}` : fu.text;
    row.appendChild(mk('span', 'review-continuity-followup-text', `${prefix} · ${text}`));
    row.appendChild(buildJumpActions(fu.chapterPath ?? '', fu.plotPath));
    box.appendChild(row);
  }
  return box;
}

function buildMinorEditDiffBlock(entry: ContinuityMinorEditEntry): HTMLElement {
  const box = mk('div', 'review-continuity-diff');
  box.dataset.minorStatus = entry.status;
  const versionText = `版本：微改${entry.minorChars !== undefined ? `（约 ${entry.minorChars} 字）` : ''} · ${entry.sourceHash.slice(0, 7)} → ${entry.currentHash.slice(0, 7)}`;
  const quoteStateText = `原句：${entry.evidenceStands ? '仍在正文' : '已不在正文'}`;
  box.appendChild(mk('div', 'meta review-continuity-diff-meta', `${versionText} · ${quoteStateText}`));

  if (entry.status === 'changed') {
    if (entry.before !== undefined) {
      box.appendChild(mk('div', 'review-continuity-diff-before', `改前：${entry.before}`));
    }
    if (entry.after !== undefined) {
      box.appendChild(mk('div', 'review-continuity-diff-after', `改后：${entry.after}`));
    }
  } else if (entry.status === 'unchanged') {
    box.appendChild(mk('div', 'meta review-continuity-diff-unchanged', '原句附近未改（改动仅在远处段落）。'));
  } else {
    box.appendChild(
      mk(
        'div',
        'review-continuity-diff-unverified',
        `无法核实：${entry.unverifiedReason ?? '请打开正文对照原文。'}`
      )
    );
  }
  return box;
}

function buildContinuityPanel(
  report: ContinuityReviewReport | undefined,
  loading: boolean,
  outdated: boolean,
  error: string | undefined,
  summary: ReviewSummary,
  rerender: () => void
): HTMLElement {
  const panel = mk('div', 'review-continuity');
  panel.dataset.continuityPanel = 'open';

  const bar = mk('div', 'review-continuity-bar');
  const statsText = report
    ? `已同步 ${report.syncedChapters} 章 · ${report.totalFacts} 条事实（${report.standingEvidenceCount} 条原句仍在）`
    : loading
      ? '正在核对连续性事实…'
      : '连续性事实核对';
  bar.appendChild(mk('span', 'meta review-continuity-stats', statsText));

  const barActions = mk('span', 'review-continuity-actions');
  const refreshBtn = mk('button', 'link', loading ? '核对中…' : '重新核对');
  refreshBtn.type = 'button';
  refreshBtn.dataset.continuityAction = 'refresh';
  refreshBtn.disabled = loading;
  refreshBtn.addEventListener('click', () => requestContinuityReview());
  barActions.appendChild(refreshBtn);

  const closeBtn = mk('button', 'link', '收起');
  closeBtn.type = 'button';
  closeBtn.dataset.continuityAction = 'close';
  closeBtn.addEventListener('click', () => toggleContinuityPanel());
  barActions.appendChild(closeBtn);
  bar.appendChild(barActions);
  panel.appendChild(bar);

  if (outdated) {
    panel.appendChild(mk('div', 'review-continuity-outdated', '工程内容已更新，点「重新核对」按最新正文与细纲刷新。'));
  }

  if (loading && !report) {
    panel.appendChild(mk('div', 'meta review-continuity-status', '正在按需核对全书已同步章节的原句与后文变化…'));
    return panel;
  }

  if (error) {
    const errBox = mk('div', 'review-continuity-error');
    errBox.appendChild(mk('span', '', `核对失败：${error}`));
    const retry = mk('button', 'link', '重试');
    retry.type = 'button';
    retry.addEventListener('click', () => requestContinuityReview());
    errBox.appendChild(retry);
    panel.appendChild(errBox);
    return panel;
  }

  if (!report) {
    return panel;
  }

  panel.appendChild(mk('div', 'review-continuity-note', report.note));

  const minorAll = report.minorEditChecks ?? [];
  const minorById = new Map(minorAll.map((m) => [m.id, m]));
  const brokenIds = new Set(report.brokenEvidence.map((b) => b.id));
  const minorStandalone = minorAll.filter((m) => !brokenIds.has(m.id));

  const hasAny =
    report.brokenEvidence.length > 0 ||
    minorStandalone.length > 0 ||
    report.gaps.length > 0 ||
    report.followUpChanges.length > 0;
  if (!hasAny) {
    panel.appendChild(
      mk(
        'div',
        'meta review-continuity-clean',
        report.syncedChapters === 0
          ? '当前没有已同步的章节。'
          : '所有已同步章节均有连续性事实，附带原句均在正文中，且暂无后文状态变更。'
      )
    );
    return panel;
  }

  if (report.brokenEvidence.length > 0) {
    const sec = mk('div', 'review-continuity-section');
    sec.dataset.continuitySection = 'broken';
    sec.appendChild(mk('div', 'review-continuity-sec-title', `原句已失效 · ${report.brokenEvidence.length} 条`));
    for (const entry of report.brokenEvidence) {
      const card = mk('div', 'review-continuity-card is-broken');
      card.dataset.continuityId = entry.id;

      const head = mk('div', 'review-continuity-card-head');
      const chapterName = entry.volume ? `${entry.volume} · ${entry.label}` : entry.label;
      head.appendChild(mk('span', 'review-tag review-tag-broken', '原句失效'));
      head.appendChild(mk('span', 'review-continuity-chapter', chapterName));
      head.appendChild(buildJumpActions(entry.chapterPath, entry.plotPath));
      card.appendChild(head);

      card.appendChild(mk('div', 'review-continuity-statement', entry.statement));
      card.appendChild(mk('div', 'review-continuity-quote', `原句：「${entry.evidence}」（正文中已找不到）`));
      const minor = minorById.get(entry.id);
      if (minor) {
        card.appendChild(buildMinorEditDiffBlock(minor));
      }
      if (entry.followUps.length > 0) {
        card.appendChild(buildFollowUpsBlock(entry.followUps, entry.followUpsOmitted));
      }
      const rel = buildRelatedAlerts(summary, entry.chapterPath, entry.plotPath, entry.no, rerender);
      if (rel) {
        card.appendChild(rel);
      }
      sec.appendChild(card);
    }
    panel.appendChild(sec);
  }

  if (minorStandalone.length > 0) {
    const sec = mk('div', 'review-continuity-section');
    sec.dataset.continuitySection = 'minor';
    const needsCheck = minorStandalone.filter((m) => m.status !== 'unchanged').length;
    const title =
      needsCheck > 0
        ? `微改后原文对照 · ${minorStandalone.length} 条（${needsCheck} 条需核实）`
        : `微改后原文对照 · ${minorStandalone.length} 条（原句附近均未改）`;
    sec.appendChild(mk('div', 'review-continuity-sec-title', title));
    for (const entry of minorStandalone) {
      const card = mk('div', `review-continuity-card${entry.status !== 'unchanged' ? ' is-minor-check' : ''}`);
      card.dataset.continuityId = entry.id;
      card.dataset.minorStatus = entry.status;

      const head = mk('div', 'review-continuity-card-head');
      const chapterName = entry.volume ? `${entry.volume} · ${entry.label}` : entry.label;
      const tagText =
        entry.status === 'changed' ? '附近有改' : entry.status === 'unchanged' ? '远处微调' : '无法核实';
      head.appendChild(mk('span', 'review-tag review-tag-continuity', tagText));
      head.appendChild(mk('span', 'review-continuity-chapter', chapterName));
      head.appendChild(buildJumpActions(entry.chapterPath, entry.plotPath));
      card.appendChild(head);

      card.appendChild(mk('div', 'review-continuity-statement', entry.statement));
      card.appendChild(mk('div', 'meta review-continuity-evidence', `原句：「${entry.evidence}」`));
      card.appendChild(buildMinorEditDiffBlock(entry));
      const rel = buildRelatedAlerts(summary, entry.chapterPath, entry.plotPath, entry.no, rerender);
      if (rel) {
        card.appendChild(rel);
      }
      sec.appendChild(card);
    }
    panel.appendChild(sec);
  }

  if (report.gaps.length > 0) {
    const sec = mk('div', 'review-continuity-section');
    sec.dataset.continuitySection = 'gaps';
    sec.appendChild(
      mk(
        'div',
        'review-continuity-sec-title',
        `已同步但无连续性事实 · ${report.gaps.length} 章（缺少记录不代表剧情矛盾）`
      )
    );
    for (const entry of report.gaps) {
      const row = mk('div', 'review-continuity-row');
      row.dataset.continuityId = entry.id;
      const head = mk('div', 'review-continuity-card-head');
      const chapterName = entry.volume ? `${entry.volume} · ${entry.label}` : entry.label;
      head.appendChild(mk('span', 'review-tag review-tag-continuity', '无事实'));
      head.appendChild(mk('span', 'review-continuity-chapter', chapterName));
      if (entry.freshness === 'minor') {
        head.appendChild(mk('span', 'meta', '微改'));
      }
      head.appendChild(buildJumpActions(entry.chapterPath, entry.plotPath));
      row.appendChild(head);
      const rel = buildRelatedAlerts(summary, entry.chapterPath, entry.plotPath, entry.no, rerender);
      if (rel) {
        row.appendChild(rel);
      }
      sec.appendChild(row);
    }
    panel.appendChild(sec);
  }

  if (report.followUpChanges.length > 0) {
    const sec = mk('div', 'review-continuity-section');
    sec.dataset.continuitySection = 'followups';
    sec.appendChild(mk('div', 'review-continuity-sec-title', `后文状态变化 · ${report.followUpChanges.length} 条`));
    for (const entry of report.followUpChanges) {
      const card = mk('div', 'review-continuity-card');
      card.dataset.continuityId = entry.id;
      const head = mk('div', 'review-continuity-card-head');
      const chapterName = entry.volume ? `${entry.volume} · ${entry.label}` : entry.label;
      head.appendChild(mk('span', 'review-tag review-tag-continuity', entry.evidence ? '原句仍在' : '后文变化'));
      head.appendChild(mk('span', 'review-continuity-chapter', chapterName));
      head.appendChild(buildJumpActions(entry.chapterPath, entry.plotPath));
      card.appendChild(head);

      card.appendChild(mk('div', 'review-continuity-statement', entry.statement));
      card.appendChild(buildFollowUpsBlock(entry.followUps, entry.followUpsOmitted));
      const rel = buildRelatedAlerts(summary, entry.chapterPath, entry.plotPath, entry.no, rerender);
      if (rel) {
        card.appendChild(rel);
      }
      sec.appendChild(card);
    }
    panel.appendChild(sec);
  }

  return panel;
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
  const cont = continuityReviewState();
  const contFacts = tree.continuityFacts;
  const hasContinuityEntry =
    tree.initialized && (((contFacts?.syncedChapters ?? 0) > 0) || cont.open);
  if (summary.total === 0 && !hasContinuityEntry) {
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
  const minorNeedsCheckCount = (r: ContinuityReviewReport): number => {
    const broken = new Set(r.brokenEvidence.map((b) => b.id));
    return (r.minorEditChecks ?? []).filter((m) => m.status !== 'unchanged' && !broken.has(m.id)).length;
  };
  const metaText =
    summary.total > 0
      ? `${summary.total} 项`
      : cont.report
        ? cont.report.brokenEvidence.length > 0
          ? `${cont.report.brokenEvidence.length} 条原句失效`
          : minorNeedsCheckCount(cont.report) > 0
            ? `${minorNeedsCheckCount(cont.report)} 条微改待核`
            : cont.report.gaps.length > 0
              ? `${cont.report.gaps.length} 章无事实`
              : '连续性正常'
        : contFacts && contFacts.gapCount > 0
          ? `${contFacts.gapCount} 章无事实`
          : '连续性核对';
  toggle.appendChild(mk('span', 'meta review-meta', metaText));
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
    if (hasContinuityEntry) {
      const chip = mk('button', `chip-btn review-chip review-cat-continuity${cont.open ? ' is-active' : ''}`);
      chip.type = 'button';
      chip.dataset.reviewCat = 'continuity';
      chip.setAttribute('aria-expanded', String(cont.open));
      chip.appendChild(mk('span', 'review-chip-label', '连续性事实'));
      const badgeText = cont.loading
        ? '核对中'
        : cont.report
          ? cont.report.brokenEvidence.length > 0
            ? `失效 ${cont.report.brokenEvidence.length}`
            : minorNeedsCheckCount(cont.report) > 0
              ? `微改待核 ${minorNeedsCheckCount(cont.report)}`
              : cont.report.gaps.length > 0
                ? `无事实 ${cont.report.gaps.length}`
                : cont.report.followUpChanges.length > 0
                  ? `变化 ${cont.report.followUpChanges.length}`
                  : '正常'
          : contFacts && contFacts.gapCount > 0
            ? `无事实 ${contFacts.gapCount}`
            : '核对';
      chip.appendChild(mk('span', 'review-chip-count', badgeText));
      chip.title = '按需核对全书已同步章节的连续性事实空缺、失效原句与后文变化（只读、不调模型）';
      chip.addEventListener('click', () => toggleContinuityPanel());
      chips.appendChild(chip);
    }
    body.appendChild(chips);

    if (cont.open) {
      body.appendChild(
        buildContinuityPanel(cont.report, cont.loading, cont.outdated, cont.error, summary, rerender)
      );
    }

    const allItems = summary.categories.flatMap((c) => c.items);
    if (allItems.length > 0) {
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
