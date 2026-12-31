/**
 * 工程页的装配：把树、分组、横幅拼成五个页签（概览 / 章节 / 角色 / 设定 / 叙事线，见 tabs.ts）。
 *
 * 折叠等 UI 状态完全留在前端（treeState.ts），切一下折叠走 `rerenderProject`
 * 拿最近那份快照重画，不必往后端要一次数据。「设定」组的筛选也一样（loreFilter.ts）。
 */
import { el as mk, setHidden, syncChildren } from '../../dom';
import { commandChapterLedger, commandStats, queryChapterLedger, queryStats } from '../../globals';
import type { ProjectTree } from '../../protocol';
import { linkBtn } from '../buttons';
import { formatWords } from '../format';
import { el } from '../refs';
import { SECTIONS, characterAction, projectAction } from './actions';
import {
  buildGlobalSummaryRow,
  buildGroup,
  buildGuideRows,
  buildInitPrompt,
  buildMetaRows,
  buildSummaryBanner,
  countLabel,
  refreshGroup,
  summaryGroupLabel,
} from './groups';
import {
  bindRerender,
  buildArchitectureRows,
  buildCastRow,
  buildChapterRows,
  buildConflictRow,
  buildLoreThinRows,
  buildLoreUnfiledRows,
  emptyRow,
  renderNodes,
} from './rows';
import { openCheckpoints } from '../checkpoints';
import { openTrash } from '../trash';
import { openExportBook } from '../exportBook';
import { installCurrentChapter, revealCurrentChapter } from './current';
import { chaptersEmptyRow, charactersEmptyRow, loreEmptyRow } from './nextSteps';
import { hideDetailTip, installDetailTip } from './detailTip';
import {
  buildChapterFilter,
  buildChapterNoMatchRow,
  captureChapterFilterFocus,
  chapterFilterComposing,
  chapterMatcher,
  restoreChapterFilterFocus,
} from './chapterFilter';
import { hideFailureTip, installFailureTip } from './errorTip';
import { buildReviewSummary } from './reviewSummary';
import { installContinuityReview, markContinuityTreeUpdated } from './continuityReview';
import {
  buildLoreFilter,
  captureLoreFilterFocus,
  filterUnfiled,
  loreFilterComposing,
  loreMatcher,
  restoreLoreFilterFocus,
} from './loreFilter';
import { keepRowFocus } from './rowKeys';
import { hideSummaryTip, installSummaryTip } from './summaryTip';
import { buildPanel, currentProjectTab, installProjectTabs, projectTabsInNav } from './tabs';
import { buildThreadRows, buildTimelineRows, threadsGroupLabel, threadsHead, threadsMenuItems, timelineGroupLabel, timelineGroupTip, timelineHead, timelineMenuItems } from './threads';
import { lastTree, loreView, setLastTree } from './treeState';
import { installProjectCandidates } from './candidates';

export function renderProject(tree: ProjectTree): void {
  const isNewTree = tree !== lastTree;
  setLastTree(tree);
  if (isNewTree) {
    markContinuityTreeUpdated();
  }
  // 筛选框里正在用输入法组字：这时重画会换掉输入框、打了一半的字就没了。树先记下，
  // 组字结束时（loreFilter.ts 的 compositionend）按最新的这一份重画。
  if (loreFilterComposing() || chapterFilterComposing()) {
    return;
  }
  // 整页重建会换掉筛选框：焦点在里面（正打着字、旁边又推来一棵树）就把焦点与光标放回去。
  const focus = captureLoreFilterFocus();
  const chapterFocus = captureChapterFilterFocus();
  const restoreRow = keepRowFocus();
  buildProjectPage(tree);
  restoreLoreFilterFocus(focus);
  restoreChapterFilterFocus(chapterFocus);
  restoreRow();
  // 编辑器先换了章、这一章的行这会儿才画出来（刚连上树才到、新建的章、展开了那一卷）：补滚一次。
  revealCurrentChapter();
}

/** 章节那一页与里面的章节组：建一次一直用，推来新树只对一遍行（{@link refreshGroup}）。别的几页每次重建。 */
let chaptersPage: { panel: HTMLElement; group: HTMLElement; syncFilter: (tree: ProjectTree) => void } | undefined;

/** 「正文」分组标题旁常显的「统计」「履历」与「导出」按钮。 */
function chaptersHead(): HTMLElement | undefined {
  const hasLedger = queryChapterLedger();
  const hasStats = queryStats().available;
  const box = mk('span', 'chapters-head');
  if (hasStats) {
    const statsBtn = linkBtn('统计', () => commandStats('openOverview'));
    statsBtn.classList.add('chapters-stats-btn');
    statsBtn.title = '查看全书、分卷与章节篇幅及每日实际码字趋势';
    box.appendChild(statsBtn);
  }
  if (hasLedger) {
    const btn = linkBtn('履历', () => commandChapterLedger());
    btn.classList.add('chapters-ledger-btn');
    btn.title = '查看全书章节履历（只读，不写盘、不调模型）';
    box.appendChild(btn);
  }
  const exportBtn = linkBtn('导出', () => openExportBook({ kind: 'all' }));
  exportBtn.classList.add('chapters-export-btn');
  exportBtn.title = '按全书、单卷或起止章号预览并导出 TXT（零调用）';
  box.appendChild(exportBtn);
  return box;
}

function chaptersPageOf(tree: ProjectTree, inNav: boolean): { panel: HTMLElement; group: HTMLElement } {
  const description = `${tree.chapterCount} 章 · ${formatWords(tree.totalWords)}`;
  if (chaptersPage) {
    chaptersPage.panel.hidden = currentProjectTab() !== 'chapters';
    refreshGroup(chaptersPage.group, description);
    chaptersPage.syncFilter(tree);
    return chaptersPage;
  }
  const panel = buildPanel('chapters');
  const filterBar = buildChapterFilter(rerenderProject);
  const syncFilter = (current: ProjectTree) => {
    const match = chapterMatcher(current);
    const matchedCount = match ? current.plots.filter(match).length : current.plots.length;
    filterBar.sync(current, matchedCount);
  };
  // 一个章号一行（细纲号 = 章号）。细纲与正文是同一行的两面。分了卷的书按卷分段，卷里照旧按章号。
  const group = buildGroup('plots', inNav ? '正文' : '章节', description, {
    panel,
    head: chaptersHead(),
    toolbar: filterBar.el,
    extraItems: () => [
      { label: '新建细纲（接在最后一章之后）', run: () => projectAction('newPlot') },
      { label: '新建章节文件（直接粘正文用）', run: () => projectAction('newChapter') },
      // 卷 = 章节根下的一级目录（2026-10-23）。建好就在下面多一段空卷，接下来新建的章默认落进最新的一卷。
      { label: '新建卷…', run: () => projectAction('newFolder', undefined, lastTree!.chaptersRoot) },
      // 整本 txt 放进工程之后切成章（零调用；后端弹框挑文件、报切分结果）。
      { label: '导入原稿（选一本 txt）…', run: () => projectAction('importManuscript') },
      // 零调用：默认以全书范围打开导出预览弹窗，可切换单卷或起止章号并确认覆盖后写到「导出/」。
      { label: '导出全文（txt）', run: () => openExportBook({ kind: 'all' }) },
      // 零调用：名字只认文件名，删掉旧版本在卡、设定、细纲、叙事线里另记的、与文件名一致的那份名字（先确认、先存存档点）。
      { label: '整理名字副本', run: () => projectAction('tidyNames') },
      // 零调用：外部 agent 另开的候选稿越攒越多，写回了的、放弃了的（或全部）搬进回收站（后端弹框问清哪些）。
      { label: '清理候选稿…', run: () => projectAction('cleanCandidates') },
      { sep: true },
    ],
    build: () => {
      const current = lastTree!;
      const match = chapterMatcher(current);
      const rows = buildChapterRows(current, match);
      filterBar.sync(current, match ? current.plots.filter(match).length : current.plots.length);
      if (current.plots.length === 0) {
        if (match) {
          return rows.length > 0 ? rows : [buildChapterNoMatchRow(rerenderProject)];
        }
        const hasCandidates = rows.some(
          (r) =>
            r.classList.contains('row-candidate-only') ||
            r.classList.contains('row-candidate-unmatched') ||
            r.classList.contains('row-candidate-damaged'),
        );
        return hasCandidates ? rows : [...rows, chaptersEmptyRow(current)];
      }
      return match && rows.length === 0 ? [buildChapterNoMatchRow(rerenderProject)] : rows;
    },
  });
  syncFilter(tree);
  chaptersPage = { panel, group, syncFilter };
  return chaptersPage;
}

function buildProjectPage(tree: ProjectTree): void {
  // 行多半要换掉，开着的浮窗指向的可能是已丢弃的节点。
  hideSummaryTip();
  hideDetailTip();
  hideFailureTip();
  // 还不是小说工程时，页签切过去都是空的。
  setHidden(el.projectTabs, !tree.initialized);

  if (!tree.initialized) {
    syncChildren(el.projectBody, [buildInitPrompt()]);
    return;
  }

  // 子页签摆在活动栏上（独立版工作台）时没有「概览」一页：横幅与「全书」那几行放在章节页最上面，
  // 角色图谱、设定清单就是角色、设定两组本身（它们没有自己的文件，从前那两行只是指向这两组）。
  const inNav = projectTabsInNav();
  const overview = inNav ? undefined : buildPanel('overview');
  const { panel: chapters, group: plots } = chaptersPageOf(tree, inNav);
  const characters = buildPanel('characters');
  const lore = buildPanel('lore');
  const threads = buildPanel('threads');
  syncChildren(el.projectBody, [...(overview ? [overview] : []), chapters, characters, lore, threads]);
  /** 全书那几样：有「概览」就在那一页，没有就排在章节页的章节组上面。 */
  const book: HTMLElement[] = [];

  if (tree.staleCount > 0) {
    book.push(buildSummaryBanner(tree));
  }

  const review = buildReviewSummary(tree, rerenderProject);
  if (review) {
    book.push(review);
  }

  // 已经有正文（导入的原稿、老工程）：照正文整理，不从一句话重新编。两次确认，次数在框里。
  const deriveItems = () => [
    { label: '从已写正文补齐（细纲、角色卡、设定、全文大纲、叙事线）…', run: () => projectAction('deriveFromText') },
    { sep: true as const },
  ];
  if (inNav) {
    // 全书：小说配置、全书走向（架构里有自己文件的那两件）与文风指南、审核指南、全文大纲。
    const own = tree.architecture.filter((a) => a.key === 'config' || a.key === 'premise');
    book.push(
      buildGroup('book', '全书', `${own.filter((a) => a.filled).length}/${own.length}`, {
        extraItems: deriveItems,
        // 两份指南排在全文大纲前面（线框稿的顺序），审核指南紧挨文风指南。
        build: () => [...buildArchitectureRows(own), ...buildGuideRows(tree), buildGlobalSummaryRow(tree)],
      })
    );
  } else {
    // 故事架构：后面一切的上游，排在最前面。
    const filled = tree.architecture.filter((a) => a.filled).length;
    book.push(
      buildGroup('architecture', '故事架构', `${filled}/${tree.architecture.length}`, {
        extraItems: deriveItems,
        build: () => buildArchitectureRows(tree.architecture),
      })
    );

    book.push(
      buildGroup('meta', '文风与摘要', summaryGroupLabel(tree), {
        build: () => buildMetaRows(tree),
      })
    );
  }

  overview?.append(...book);
  syncChildren(chapters, [...(overview ? [] : book), plots]);

  characters.appendChild(
    buildGroup('characters', inNav ? '角色图谱' : '角色', countLabel(tree.characters, '人'), {
      section: SECTIONS.characters,
      root: tree.charactersRoot,
      panel: characters,
      extraItems: () => [
        { label: '更新所有角色卡', run: () => characterAction('updateAllCards') },
        { label: '从头重建所有角色卡', run: () => characterAction('rebuildAllCards') },
        // 挑几章正文一次提一批（新角色直接建，已有的走对比）。不依赖定稿，上面两条依赖。
        { label: '提取/更新角色卡（挑几章正文）…', run: () => projectAction('extractCharacters') },
        { sep: true },
        { label: '清理别名（删掉「她」「姐姐」这类泛称）', run: () => characterAction('cleanAliases') },
        { label: '查找并合并重复角色卡', run: () => characterAction('mergeDuplicates') },
        { sep: true },
      ],
      build: () => [
        // 冲突排在最前面：它说明这棵树上的出场统计有一处是错的。
        ...tree.castConflicts.map(buildConflictRow),
        ...(tree.characters.length === 0
          ? [charactersEmptyRow(tree)]
          : renderNodes(tree.characters, 0, SECTIONS.characters, tree)),
      ],
    })
  );

  // 定稿过的细纲里出现、但还没建卡的人物。单独一组而不是混进角色树——
  // 那棵是文件树（能改名/移动/删除），这些人还没有文件。
  if (tree.cast.length > 0) {
    characters.appendChild(
      buildGroup('cast', '出场人物 · 未建卡', `${tree.cast.length} 人`, {
        extraItems: () => [
          { label: `给全部 ${tree.cast.length} 人建卡`, run: () => characterAction('createAllCards') },
          { sep: true },
        ],
        build: () => tree.cast.map(buildCastRow),
      })
    );
  }

  // 设定名录（「设定」一节攒出来的）：已建条目是按目录（= 分类）分组的树，每行带出现章与待整合；
  // 标题旁一个筛选框，几百条时不用一层层翻目录。
  const unfiledAll = tree.loreUnfiled;
  const thinAll = tree.loreThin;
  const match = loreMatcher(tree);
  // 没东西可筛就不摆框；正筛着的时候哪怕条目都没了也留着，不然筛选串看不见、也清不掉。
  const showFilter = tree.lore.length > 0 || unfiledAll.length > 0 || thinAll.length > 0 || loreView.filter !== '';
  lore.appendChild(
    buildGroup('lore', inNav ? '设定清单' : '设定', countLabel(tree.lore, '条'), {
      section: SECTIONS.lore,
      root: tree.loreRoot,
      panel: lore,
      // 设定名录的三件维护（第三期）。次数都在后端的确认框里报，这里只说有几件待办。
      extraItems: () => {
        const unrecorded = tree.loreUnrecorded;
        const pending = Object.values(tree.loreByEntry).filter((s) => s.pending > 0).length;
        const items = [
          ...(unrecorded > 0
            ? [{ label: `补记设定（${unrecorded} 章同步过、还没记）`, run: () => projectAction('recordLore') }]
            : []),
          ...(pending > 0
            ? [{ label: `整合设定（${pending} 条有新内容）`, run: () => projectAction('integrateLore') }]
            : []),
          ...(tree.lore.length > 0 ? [{ label: '按目录整理…', run: () => projectAction('organizeLore') }] : []),
        ];
        return items.length > 0 ? [...items, { sep: true as const }] : [];
      },
      head: showFilter ? buildLoreFilter(rerenderProject) : undefined,
      build: () => {
        if (tree.lore.length === 0) {
          return [loreEmptyRow(tree)];
        }
        const rows = renderNodes(tree.lore, 0, SECTIONS.lore, tree, match);
        if (rows.length === 0 && match) {
          const none = emptyRow('没有匹配的设定');
          none.classList.add('row-no-match');
          return [none];
        }
        return rows;
      },
    })
  );

  // 待完善（完善设定，2026-10-19）：还没写的几章细纲「设定」一节点名、却还没有条目或条目还只有一句话的设定。
  // 往前看的一组，排在往回记的「出现过 · 未建条目」前面；一个都没有就整组不画，筛选时同未建条目。
  // 标题右键「全部展开」（三期）：次数与后端确认框同一个数，只算批量会写的（作者写过的跳过，`authored`）。
  const thin = filterUnfiled(thinAll);
  if (thin.length > 0) {
    lore.appendChild(
      buildGroup('loreThin', '待完善', `${thinAll.length} 个`, {
        build: () => buildLoreThinRows(thin),
      })
    );
  }

  // 定稿过的细纲「设定」一节里出现、但还没有条目的名字。与「出场人物 · 未建卡」同一个道理单独一组：
  // 设定那棵是文件树（能改名/移动/删除），这些还没有文件。筛选时一个都没匹配上就整组不画。
  const unfiled = filterUnfiled(unfiledAll);
  if (unfiled.length > 0) {
    const frequent = unfiledAll.filter((u) => u.chapters.length >= 1).length;
    lore.appendChild(
      buildGroup('loreUnfiled', '出现过 · 未建条目', `${unfiledAll.length} 个`, {
        extraItems: () =>
          frequent > 0
            ? [{ label: `给全部 ${frequent} 个建条目`, run: () => projectAction('buildLore') }, { sep: true }]
            : [],
        build: () => buildLoreUnfiledRows(unfiled, tree.loreRoot),
      })
    );
  }

  // 时间线（故事时间，2026-10-24 重做）：叙事线页签里单独一组，排在叙事线组前面。一行故事时间都没有、也没有要补推的章时不画。
  // 历法与起点在标题的悬停里（同日时间线总览：原来是组里第一行、点了就改，作者嫌反人类），改走右键。
  if (tree.threads.timeline) {
    threads.appendChild(
      buildGroup('timeline', '时间线', timelineGroupLabel(tree), {
        extraItems: () => timelineMenuItems(tree),
        head: timelineHead(tree),
        tip: timelineGroupTip(tree),
        build: () => buildTimelineRows(tree, rerenderProject),
      })
    );
  }

  // 叙事线（叙事线重做第 8 个提交）：一条线一行，作者一眼看出各条线走到哪。标题旁「从大纲排出 / 补充」（排线失败的
  // 红 ❗ 也在那里），页里空白处右键同一项。
  threads.appendChild(
    buildGroup('threads', '叙事线', threadsGroupLabel(tree), {
      panel: threads,
      extraItems: () => threadsMenuItems(tree),
      head: threadsHead(tree),
      build: () => buildThreadRows(tree),
    })
  );
}

/** 折叠状态变了：拿最近一次收到的树重画，不往后端要数据。 */
function rerenderProject(): void {
  if (lastTree) {
    renderProject(lastTree);
  }
}

export function installProject(): void {
  bindRerender(rerenderProject);
  installProjectCandidates(rerenderProject);
  installContinuityReview(rerenderProject);
  installSummaryTip();
  installDetailTip();
  installFailureTip();
  installProjectTabs();
  installCurrentChapter();

  // 页签条上除了页签只剩「刷新」与存档点（⚑）。
  el.projectTabs.querySelector('[data-action="refresh"]')?.addEventListener('click', () => projectAction('refresh'));
  // 存档点（2026-10-20）：不要树，列表向后端现要。
  el.projectTabs.querySelector('[data-form="checkpoints"]')?.addEventListener('click', () => openCheckpoints());
  el.projectTabs.querySelector('[data-form="trash"]')?.addEventListener('click', () => openTrash());
}

export { applySummary, invalidateSummaries } from './summaryTip';
