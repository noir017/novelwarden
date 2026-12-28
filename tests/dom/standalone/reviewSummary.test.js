/**
 * GH-9 工程页需核对事项汇总与跳回原处 DOM 回归测试：
 * - 独立版工作台（projectNav 活动栏模式）与 VS Code 侧栏（「概览」页）双模式展示
 * - 联动 GH-8 章节筛选（stage='unsynced'）、打开单章/上游变更、打开文件并展开批注面板（桌面 + 移动）
 * - 角色冲突、叙事线/时间线告警、失败记录跳回对应页签或打开目标文件
 * - 推树后计数与明细即时刷新；全书清零后整组消失、无残留占位
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree, viewState } = require('../../helpers/dom');

const URL = `http://localhost/?project=${encodeURIComponent('/书/合成测试长篇')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'];
const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function richReviewTree() {
  const base = sampleTree();
  const plots = base.plots.map((p, idx) => {
    if (idx === 0) {
      return { ...p, stale: true, stage: 'unsynced', upstreamStale: false };
    }
    if (idx === 1) {
      return { ...p, stale: false, stage: 'synced', upstreamStale: true };
    }
    return { ...p, stale: false, stage: p.wordCount > 0 ? 'synced' : 'empty', upstreamStale: false };
  });
  return {
    ...base,
    staleCount: 1,
    plots,
    pendingAnnotations: {
      total: 2,
      files: [{ target: plots[0].chapterPath, label: plots[0].label, open: 2 }],
    },
    castConflicts: [
      {
        name: '林昭',
        kind: 'alias',
        cards: [
          { name: '林昭', relPath: '.novelwarden/characters/林昭.md' },
          { name: '林二', relPath: '.novelwarden/characters/林二.md' },
        ],
      },
    ],
    threads: {
      lines: [
        { name: '主线追查', relPath: '.novelwarden/threads/主线追查.md', kind: '主线', status: '进行中', detail: '', warnings: ['断了 8 章'], tip: '' },
      ],
      current: 12,
      through: 12,
      watch: {
        lines: [{ name: '主线追查', kind: '主线', lastActive: 4, stall: 5, planned: [] }],
        foreshadowing: [{ name: '断剑下落', resolve: 10, planned: [] }],
        unplanted: [],
        rhythm: [{ kind: 'noHook', from: 9, to: 11, planned: false }],
      },
      timeline: {
        relPath: '.novelwarden/config.md',
        exists: true,
        label: '推到第 12 章',
        calendar: { text: '简单历', tip: '', calendarName: '简单历', start: '' },
        issues: [{ text: '第 10 章时间倒退 2 天', chapter: 10 }],
        segments: [],
        machine: 2,
        last: 12,
      },
    },
    failures: {
      [plots[0].chapterPath]: [{ at: '2026-12-28T00:00:00Z', severity: 'error', message: '同步解析失败' }],
      [base.threadsPath]: [{ at: '2026-12-28T00:00:00Z', severity: 'warn', message: '排线超时' }],
    },
  };
}

function cleanReviewTree() {
  const base = sampleTree();
  return {
    ...base,
    staleCount: 0,
    plots: base.plots.map((p) => ({ ...p, stale: false, upstreamStale: false, stage: p.wordCount > 0 ? 'synced' : 'empty' })),
    pendingAnnotations: { total: 0, files: [] },
    castConflicts: [],
    failures: {},
    threads: { lines: [], current: 3, through: 3, watch: { lines: [], foreshadowing: [], unplanted: [] } },
  };
}

describe('GH-9 独立版工作台需核对汇总与跳回联动', { skip: JSDOM_SKIP }, () => {
  test('展示全部维度、联动 GH-8 筛选、打开批注面板与页签跳转，清零后无残留', async () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], url: URL, shims: SHIMS });
    const document = ui.doc;
    const tree = richReviewTree();
    ui.post({ type: 'init', state: viewState(), session: { id: 's1', title: '新对话', target: { kind: 'book' }, turns: [] } });
    ui.post({ type: 'project', tree });
    await wait();

    // 1. 独立版 projectNav 模式：挂在章节页顶部
    const reviewGroup = document.querySelector('#projectBody [data-project-panel="chapters"] .review-summary[data-group="review"]');
    assert.ok(reviewGroup, '独立版章节页应显示需核对分组');
    const chips = [...reviewGroup.querySelectorAll('.review-chip')].map((n) => n.dataset.reviewCat);
    assert.deepEqual(chips, ['stale', 'upstream', 'annotations', 'conflicts', 'threads', 'failures']);

    // 2. 点击「待同步章节」筹码 -> 联动 GH-8 章节筛选（stage='unsynced'）
    reviewGroup.querySelector('.review-chip[data-review-cat="stale"]').click();
    await wait();
    const unsyncedBtn = document.querySelector('.chapter-stage-chip[data-stage="unsynced"]');
    assert.ok(unsyncedBtn.classList.contains('is-active'), '应激活 GH-8 待同步筛选');
    const visibleChapterRows = document.querySelectorAll('[data-group="plots"] .row-plot:not(.row-architecture)');
    assert.equal(visibleChapterRows.length, 1, '筛选后只保留 1 章待同步章节');

    // 清空筛选以便后续检查
    document.querySelector('.chapter-filter-reset')?.click();
    await wait();

    // 3. 点击「待处理批注」明细 -> 发 openEditor 打开文件并展开批注面板（editorOpen 到达后切到本文件 · 待处理并 revealSide）
    ui.sent.length = 0;
    const annPath = tree.plots[0].chapterPath;
    document.querySelector('#projectBody .review-item[data-review-category="annotations"]').click();
    await wait();
    assert.ok(
      ui.sent.some((m) => m.type === 'openEditor' && m.path === annPath),
      '应请求打开对应批注文件'
    );
    // 模拟手机端在 editorOpen 时先切到 editor-open，再由批注面板回调 revealSide 回到面板视图
    ui.post({
      type: 'editorOpen',
      pane: 'main',
      file: { path: annPath, text: '　　第一段。\n\n　　第二段。', hash: 'h1', kind: 'chapter' },
    });
    ui.post({
      type: 'annotations',
      path: annPath,
      sig: 's1',
      items: [
        { id: 'a1', mode: 'edit', quote: '第一段。', note: '改具体些', time: '2026-12-28 00:00', status: 'open' },
      ],
    });
    await wait();
    const annPanel = document.querySelector('#wbSide .ann-panel');
    assert.ok(annPanel && !annPanel.classList.contains('hidden'), '批注面板应保持展开');
    assert.ok(!document.body.classList.contains('editor-open'), '移动端切回侧栏以展示批注面板');
    const activeViewBtn = annPanel.querySelector('.ann-view.active');
    assert.equal(activeViewBtn?.textContent, '本文件', '文件到达后应切到本文件批注视图');

    // 4. 点击「角色冲突」-> 跳到角色页签
    document.querySelector('#projectBody .review-chip[data-review-cat="conflicts"]').click();
    await wait();
    assert.equal(document.querySelector('[data-project-panel="characters"]').hidden, false, '应切到角色页签');

    // 5. 点击「叙事线与时间线」筹码 -> 跳到叙事线页签
    document.querySelector('#projectBody .review-chip[data-review-cat="threads"]').click();
    await wait();
    assert.equal(document.querySelector('[data-project-panel="threads"]').hidden, false, '应切到叙事线页签');

    // 6. 点击失败记录（章节文件）-> 打开目标文件
    ui.sent.length = 0;
    const toggleMore = document.querySelector('#projectBody .review-toggle-more');
    assert.ok(toggleMore, '超出默认 8 项时应显示展开更多按钮');
    toggleMore.click();
    await wait();
    document.querySelector('#projectBody .review-item[data-review-category="failures"]').click();
    await wait();
    assert.ok(
      ui.sent.some((m) => m.type === 'openEditor' && m.path === annPath),
      '失败记录为文件时应直接打开目标文件'
    );

    // 7. 全书待核对事项清零后推树 -> 整组消失、无残留占位
    ui.post({ type: 'project', tree: cleanReviewTree() });
    await wait();
    assert.equal(document.querySelector('#projectBody .review-summary[data-group="review"]'), null, '无待核对项时不渲染需核对分组');
  });
});

describe('GH-9 VS Code 侧栏概览页适配', { skip: JSDOM_SKIP }, () => {
  test('侧栏模式下展示在概览页，点击待同步切到章节页并激活 GH-8 筛选', async () => {
    const ui = mount({ body: 'webview', scripts: ['view.js'], shims: SHIMS });
    const document = ui.doc;
    const tree = richReviewTree();
    ui.post({ type: 'init', state: viewState(), session: { id: 's1', title: '新对话', target: { kind: 'book' }, turns: [] } });
    ui.post({ type: 'project', tree });
    await wait();

    const overviewReview = document.querySelector('#projectBody [data-project-panel="overview"] .review-summary[data-group="review"]');
    assert.ok(overviewReview, 'VS Code 侧栏模式下需核对分组应位于概览页');
    assert.equal(document.querySelector('[data-project-panel="overview"]').hidden, false);

    overviewReview.querySelector('.review-chip[data-review-cat="stale"]').click();
    await wait();
    assert.equal(document.querySelector('[data-project-panel="chapters"]').hidden, false, '点击待同步应切到章节页');
    assert.ok(
      document.querySelector('.chapter-stage-chip[data-stage="unsynced"]').classList.contains('is-active'),
      '同时激活 GH-8 待同步筛选'
    );

    // 侧栏无内置编辑器时点击待处理批注退回 openFile
    ui.sent.length = 0;
    overviewReview.querySelector('.review-item[data-review-category="annotations"]').click();
    await wait();
    assert.ok(
      ui.sent.some((m) => m.type === 'openFile' && m.path === tree.plots[0].chapterPath),
      'VS Code 侧栏点击待处理批注应通过 openFile 打开目标文件'
    );
  });
});
