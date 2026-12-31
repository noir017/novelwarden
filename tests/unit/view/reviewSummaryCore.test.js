/**
 * GH-9 全书需核对事项汇总纯数据聚合单元测试（`media/src/view/project/reviewSummaryCore.ts`）。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');
const { sampleTree } = require('../../helpers/dom');

const { collectReviewSummary, relatedAlertsForContinuity } = loadModule('media/src/view/project/reviewSummaryCore.ts');

function cleanTree(overrides = {}) {
  const base = sampleTree();
  return {
    ...base,
    staleCount: 0,
    plots: base.plots.map((p) => ({ ...p, stale: false, upstreamStale: false, stage: p.wordCount > 0 ? 'synced' : 'empty' })),
    pendingAnnotations: { total: 0, files: [] },
    castConflicts: [],
    failures: {},
    threads: {
      lines: [],
      current: 10,
      through: 10,
      watch: { lines: [], foreshadowing: [], unplanted: [] },
    },
    ...overrides,
  };
}

describe('collectReviewSummary (GH-9)', () => {
  test('未初始化或全书无待核对项时返回空汇总', () => {
    assert.deepEqual(collectReviewSummary({ ...cleanTree(), initialized: false }), { total: 0, categories: [] });
    assert.deepEqual(collectReviewSummary(cleanTree()), { total: 0, categories: [] });
  });

  test('汇总六类需核对事项并生成准确的跳回目标', () => {
    const base = cleanTree();
    const plots = [
      { ...base.plots[0], stale: true, stage: 'unsynced', upstreamStale: false },
      { ...base.plots[1], stale: false, stage: 'synced', upstreamStale: true, plotExists: true },
    ];
    const tree = cleanTree({
      staleCount: 1,
      plots,
      pendingAnnotations: {
        total: 3,
        files: [
          { target: 'chapters/001-初遇.txt', label: '第 1 章 初遇', open: 2 },
          { target: '.novelwarden/characters/林昭.md', label: '角色 · 林昭', open: 1 },
          { target: 'chapters/002-夜访.txt', label: '第 2 章 夜访', open: 0 },
        ],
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
          { name: '主线追查', relPath: '.novelwarden/threads/主线追查.md', kind: '主线', status: '进行中', detail: '', warnings: [], tip: '' },
          { name: '正常支线', relPath: '.novelwarden/threads/正常支线.md', kind: '支线', status: '进行中', detail: '', warnings: [], tip: '' },
        ],
        current: 12,
        through: 12,
        watch: {
          lines: [
            { name: '主线追查', kind: '主线', lastActive: 4, stall: 5, planned: [] },
            { name: '正常支线', kind: '支线', lastActive: 11, stall: 8, planned: [] },
          ],
          foreshadowing: [
            { name: '断剑下落', resolve: 10, planned: [] },
            { name: '远期伏笔', resolve: 20, planned: [] },
          ],
          unplanted: [
            { name: '密信来源', plant: 9, planned: [] },
            { name: '断剑下落', plant: 3, planned: [] },
          ],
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
    });

    const summary = collectReviewSummary(tree);
    assert.deepEqual(
      summary.categories.map((c) => [c.key, c.count]),
      [
        ['stale', 1],
        ['upstream', 1],
        ['annotations', 3],
        ['conflicts', 1],
        ['threads', 5],
        ['failures', 2],
      ]
    );
    assert.equal(summary.total, 13);

    const stale = summary.categories.find((c) => c.key === 'stale');
    assert.deepEqual(stale.target, { kind: 'filterUnsynced' });
    assert.deepEqual(stale.items[0].target, { kind: 'chapter', relPath: plots[0].relPath });

    const upstream = summary.categories.find((c) => c.key === 'upstream');
    assert.deepEqual(upstream.items[0].target, { kind: 'file', path: plots[1].plotPath });

    const ann = summary.categories.find((c) => c.key === 'annotations');
    assert.equal(ann.items.length, 2, 'open=0 的文件不计入待处理批注列表');
    assert.deepEqual(ann.items[0].target, { kind: 'annotation', path: 'chapters/001-初遇.txt' });

    const threads = summary.categories.find((c) => c.key === 'threads');
    assert.equal(threads.items.length, 5, '仅统计真正超阈值的断线/逾期伏笔/未埋伏笔 + 节奏 + 时间线');
    assert.deepEqual(threads.items[0].target, { kind: 'file', path: '.novelwarden/threads/主线追查.md' });
    assert.equal(threads.items[4].target.kind, 'timeline');
    assert.equal(threads.items[4].target.chapter, 10);

    const failures = summary.categories.find((c) => c.key === 'failures');
    assert.deepEqual(failures.items[0].target, { kind: 'file', path: plots[0].chapterPath });
    assert.deepEqual(failures.items[1].target, { kind: 'tab', tab: 'threads', group: 'threads' });
  });

  test('叙事线水位 through=0 时不误报断线或逾期伏笔', () => {
    const tree = cleanTree({
      threads: {
        lines: [],
        current: 5,
        through: 0,
        watch: {
          lines: [{ name: '主线', kind: '主线', lastActive: 1, stall: 3, planned: [] }],
          foreshadowing: [{ name: '旧玉佩', resolve: 2, planned: [] }],
          unplanted: [{ name: '新线索', plant: 2, planned: [] }],
        },
      },
    });
    assert.deepEqual(collectReviewSummary(tree), { total: 0, categories: [] });
  });

  test('relatedAlertsForContinuity 互通既有冲突/提醒且不重复计次', () => {
    const base = cleanTree();
    const ch2 = base.plots[1];
    const tree = cleanTree({
      plots: base.plots.map((p, i) => (i === 1 ? { ...p, upstreamStale: true, plotExists: true } : p)),
      pendingAnnotations: {
        total: 1,
        files: [{ target: ch2.chapterPath, label: ch2.label, open: 1 }],
      },
      threads: {
        lines: [],
        current: 5,
        through: 5,
        watch: { lines: [], foreshadowing: [], unplanted: [] },
        timeline: {
          relPath: '.novelwarden/config.md',
          exists: true,
          label: '推到第 5 章',
          calendar: { text: '简单历', tip: '', calendarName: '简单历', start: '' },
          issues: [{ text: '第 2 章时间倒退', chapter: ch2.no }],
          segments: [],
          machine: 1,
          last: 5,
        },
      },
      failures: {
        [ch2.plotPath]: [{ at: '2026-12-28T00:00:00Z', severity: 'warn', message: '部分同步失败' }],
      },
    });

    const summary = collectReviewSummary(tree);
    assert.equal(summary.total, 4, '总计只算原有四条提醒，不因连续性互通重复计次');
    const related = relatedAlertsForContinuity(summary, ch2.chapterPath, ch2.plotPath, ch2.no);
    assert.deepEqual(
      related.map((r) => r.category),
      ['upstream', 'annotations', 'threads', 'failures'],
      '应按精确路径与章号互通上游变更、待处理批注、时间线与失败记录'
    );
  });
});
