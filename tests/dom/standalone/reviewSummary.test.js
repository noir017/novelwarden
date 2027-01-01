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

describe('C1 连续性事实按需核对交互与无击键重扫回归', { skip: JSDOM_SKIP }, () => {
  test('日常推树不自动全书重扫；点击按需核对展示三类结果、支持正文/细纲跳转、关联提醒互通与修完刷新', async () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], url: URL, shims: SHIMS });
    const document = ui.doc;
    const base = cleanReviewTree();
    const ch2 = base.plots[1];
    const tree = {
      ...base,
      plots: base.plots.map((p, i) => (i === 1 ? { ...p, upstreamStale: true, plotExists: true } : p)),
      continuityFacts: { syncedChapters: 3, gapCount: 1, withFactsChapters: 2, factCount: 2 },
    };

    ui.post({ type: 'init', state: viewState(), session: { id: 's1', title: '新对话', target: { kind: 'book' }, turns: [] } });
    ui.post({ type: 'project', tree });
    await wait();

    // 1. 模拟日常打字/保存连续推树：面板未展开时绝不发 requestContinuityReview
    ui.sent.length = 0;
    ui.post({ type: 'project', tree: { ...tree, totalWords: tree.totalWords + 5 } });
    ui.post({ type: 'project', tree: { ...tree, totalWords: tree.totalWords + 10 } });
    await wait();
    assert.equal(
      ui.sent.filter((m) => m.type === 'requestContinuityReview').length,
      0,
      '日常推树时绝不自动触发全书连续性重扫'
    );

    // 2. 点击「连续性事实」筹码 -> 发一次按需 requestContinuityReview
    const contChip = document.querySelector('#projectBody .review-chip[data-review-cat="continuity"]');
    assert.ok(contChip, '存在已同步章节时应显示连续性事实按需入口');
    assert.equal(
      document.querySelector('#projectBody .review-meta')?.textContent,
      '1 项',
      '总计不因连续性空缺或互通提醒重复计次'
    );
    contChip.click();
    await wait();

    const reqs = ui.sent.filter((m) => m.type === 'requestContinuityReview');
    assert.equal(reqs.length, 1, '点击后应发送一次按需核对请求');
    const reqId = reqs[0].requestId;

    // 3. 回传报告（含原句失效、无事实、后文变化、同号不同卷与关联提醒）
    ui.post({
      type: 'continuityReview',
      requestId: reqId,
      report: {
        syncedChapters: 3,
        totalFacts: 2,
        standingEvidenceCount: 1,
        note: '缺少记录不代表剧情矛盾；本视图只读核对，不会自动补写、调用模型或更改同步状态。',
        brokenEvidence: [
          {
            id: `${ch2.chapterPath}#0`,
            no: ch2.no,
            label: ch2.label,
            volume: '第二卷',
            chapterPath: ch2.chapterPath,
            plotPath: ch2.plotPath,
            factIndex: 0,
            statement: '阿禾左腕缠着白布',
            evidence: '白布渗出暗红血迹',
            followUpsOmitted: 2,
            followUps: [
              {
                chapter: 4,
                plotPath: '.novelwarden/summaries/004-单飞.md',
                chapterPath: 'chapters/004-单飞.txt',
                volume: '',
                name: '阿禾',
                text: '左腕痊愈拆掉白布',
              },
            ],
          },
        ],
        gaps: [
          {
            id: 'chapters/第一卷/001-雨夜.txt',
            no: 1,
            label: '第 1 章 雨夜',
            volume: '第一卷',
            chapterPath: 'chapters/第一卷/001-雨夜.txt',
            plotPath: '.novelwarden/summaries/第一卷/001-雨夜.md',
            freshness: 'fresh',
          },
        ],
        followUpChanges: [],
      },
    });
    await wait();

    const panel = document.querySelector('#projectBody .review-continuity[data-continuity-panel="open"]');
    assert.ok(panel, '应渲染连续性核对展开面板');
    assert.match(panel.textContent, /缺少记录不代表剧情矛盾/, '面板应明确说明缺少记录不代表剧情矛盾');
    assert.ok(panel.querySelector('[data-continuity-section="broken"]'), '应渲染原句失效分区');
    assert.match(panel.textContent, /另有 2 条候选省略，核实请回正文/, '后文状态变更存在省略候选时应注明条数并提示回正文核实');
    assert.ok(panel.querySelector('[data-continuity-section="gaps"]'), '应渲染无事实分区');

    // 4. 点「正文」与「细纲」分别跳回对应精确路径
    ui.sent.length = 0;
    const brokenCard = panel.querySelector('[data-continuity-section="broken"] .review-continuity-card');
    brokenCard.querySelector('.review-jump-btn[data-jump="chapter"]').click();
    brokenCard.querySelector('.review-jump-btn[data-jump="plot"]').click();
    await wait();
    assert.ok(ui.sent.some((m) => m.type === 'openEditor' && m.path === ch2.chapterPath), '点正文应打开精确正文路径');
    assert.ok(ui.sent.some((m) => m.type === 'openEditor' && m.path === ch2.plotPath), '点细纲应打开精确细纲路径');

    // 5. 互通关联提醒（ch2 有 upstreamStale）
    const relPill = brokenCard.querySelector('.review-related-pill[data-related-category="upstream"]');
    assert.ok(relPill, '应互通该章既有的上游变更提醒');

    // 6. 面板开着时推新树 -> 只标过期、不自动发请求；点「重新核对」才刷新
    ui.sent.length = 0;
    ui.post({ type: 'project', tree: { ...tree, totalWords: tree.totalWords + 20 } });
    await wait();
    assert.equal(ui.sent.filter((m) => m.type === 'requestContinuityReview').length, 0, '面板展开时推树也不应自动重扫');
    assert.ok(document.querySelector('#projectBody .review-continuity-outdated'), '推树后应提示结果可能已过期');

    document.querySelector('#projectBody [data-continuity-action="refresh"]').click();
    await wait();
    const refreshReqs = ui.sent.filter((m) => m.type === 'requestContinuityReview');
    assert.equal(refreshReqs.length, 1, '点重新核对才发新请求');
    ui.post({
      type: 'continuityReview',
      requestId: refreshReqs[0].requestId,
      report: {
        syncedChapters: 3,
        totalFacts: 3,
        standingEvidenceCount: 3,
        note: '缺少记录不代表剧情矛盾；本视图只读核对，不会自动补写、调用模型或更改同步状态。',
        brokenEvidence: [],
        gaps: [],
        followUpChanges: [],
      },
    });
    await wait();
    assert.equal(document.querySelector('#projectBody [data-continuity-section="broken"]'), null, '修完刷新后失效条目应消失');
    assert.ok(document.querySelector('#projectBody .review-continuity-clean'), '全部正常时应显示通过提示');
  });

  test('A4 微改后原文对照分区展示版本、原句存废、改前改后、无法核实与原文入口', async () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], url: URL, shims: SHIMS });
    const document = ui.doc;
    const ch19 = {
      no: 19,
      label: '第 19 章 宣布资格',
      chapterPath: 'chapters/019-宣布资格.txt',
      plotPath: '.novelwarden/summaries/019-宣布资格.md',
    };
    const ch20 = {
      no: 20,
      label: '第 20 章 重复引文',
      chapterPath: 'chapters/020-重复引文.txt',
      plotPath: '.novelwarden/summaries/020-重复引文.md',
    };
    const tree = {
      ...cleanReviewTree(),
      continuityFacts: { syncedChapters: 2, gapCount: 0, withFactsChapters: 2, factCount: 2 },
    };
    ui.post({ type: 'init', state: viewState(), session: { id: 's2', title: '新对话', target: { kind: 'book' }, turns: [] } });
    ui.post({ type: 'project', tree });
    await wait();

    ui.sent.length = 0;
    document.querySelector('#projectBody .review-chip[data-review-cat="continuity"]').click();
    await wait();
    const reqId = ui.sent.find((m) => m.type === 'requestContinuityReview').requestId;

    ui.post({
      type: 'continuityReview',
      requestId: reqId,
      report: {
        syncedChapters: 2,
        totalFacts: 2,
        standingEvidenceCount: 2,
        note: '缺少记录不代表剧情矛盾；本视图只读核对，不会自动补写、调用模型或更改同步状态。',
        brokenEvidence: [],
        gaps: [],
        followUpChanges: [],
        minorEditChecks: [
          {
            id: `${ch19.chapterPath}#0`,
            no: ch19.no,
            label: ch19.label,
            volume: '',
            chapterPath: ch19.chapterPath,
            plotPath: ch19.plotPath,
            factIndex: 0,
            statement: '小林取得独自开北库的资格',
            evidence: '管事当众宣布，准许独自入库的人里添上小林。',
            freshness: 'minor',
            sourceHash: '1111111111111111',
            currentHash: '2222222222222222',
            minorChars: 17,
            evidenceStands: true,
            status: 'changed',
            before: '管事当众宣布，准许独自入库的人里添上小林。',
            after: '管事当众宣布，准许独自入库的人里添上小林。管事笑了笑，说刚才只是演练，作不得数。',
            changes: [{ removed: '', inserted: '管事笑了笑，说刚才只是演练，作不得数。' }],
          },
          {
            id: `${ch20.chapterPath}#0`,
            no: ch20.no,
            label: ch20.label,
            volume: '',
            chapterPath: ch20.chapterPath,
            plotPath: ch20.plotPath,
            factIndex: 0,
            statement: '重复原句事实',
            evidence: '门外的钟敲了三下。',
            freshness: 'minor',
            sourceHash: '3333333333333333',
            currentHash: '4444444444444444',
            minorChars: 3,
            evidenceStands: true,
            status: 'ambiguousQuote',
            matchCount: 2,
            unverifiedReason: '原句在同步基线中出现 2 次，无法唯一定位，请打开正文核实。',
          },
        ],
      },
    });
    await wait();

    const minorSec = document.querySelector('#projectBody [data-continuity-section="minor"]');
    assert.ok(minorSec, '应渲染微改后原文对照分区');
    assert.match(minorSec.textContent, /1111111 → 2222222/, '应展示正文版本指纹变化');
    assert.match(minorSec.textContent, /原句：仍在正文/, '应标明原句是否仍在');
    assert.match(minorSec.textContent, /改前：.*准许独自入库/, '应展示修改前句段');
    assert.match(minorSec.textContent, /改后：.*刚才只是演练/, '应展示修改后句段');
    assert.match(minorSec.textContent, /无法核实：.*出现 2 次/, '无法唯一定位时应标明无法核实原因');

    ui.sent.length = 0;
    minorSec.querySelector('.review-jump-btn[data-jump="chapter"]').click();
    await wait();
    assert.ok(ui.sent.some((m) => m.type === 'openEditor' && m.path === ch19.chapterPath), '点击正文应跳转到精确原文入口');
  });
});
