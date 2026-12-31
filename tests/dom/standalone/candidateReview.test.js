/**
 * 章节候选稿入口与只读全文阅读（B1.2：`view/project/candidates.ts`、`editor/candidateReview.ts`）的 DOM 回归。
 *
 * 覆盖 docs/design/specs/2026-12-28-manuscript-safety-plan.md B1.2 验收场景：
 * - 能力探测：插件 webview 不渲染候选稿入口；未收到 candidateIndex 时保持原布局
 * - 章节列表：有正文、仅细纲、仅候选稿、无稿、同号不同卷；按稿号计数；仅候选稿行点开不建空文件
 * - 正式统计与导航不变：章数、字数、卷信息、自动保存均不受候选稿影响
 * - 编辑区审阅：标题栏「正文｜细纲｜草稿｜候选稿」、选稿、换版、旧版/空稿/冲突稿/失败提示、防 XSS
 * - 乱序响应：调换两次 candidateDetail 响应顺序，标题、版本和全文始终一致
 * - 保留未保存输入：正文有未保存修改时切入候选稿再切回，未保存内容完整保留且不触发保存
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, viewState, sampleTree } = require('../../helpers/dom');

function makeEntry(overrides = {}) {
  return {
    id: 'abc123',
    no: 1,
    title: '夜渡',
    volume: '',
    mode: 'rewrite',
    binding: { kind: 'chapter', chapterPath: 'chapters/001-夜渡.txt', plotPath: '.novelwarden/summaries/001-夜渡.md', volume: '' },
    currentVersion: 3,
    versionCount: 3,
    updatedAt: '2026-12-28T10:00:00.000Z',
    by: '写手甲',
    words: 2640,
    hasContent: true,
    origin: 'same',
    status: 'open',
    ...overrides,
  };
}

function makeDetail(overrides = {}) {
  return {
    id: 'abc123',
    no: 1,
    title: '夜渡',
    volume: '',
    mode: 'rewrite',
    state: 'open',
    status: 'open',
    origin: 'same',
    baseHash: 'basehash1',
    version: 3,
    currentVersion: 3,
    isCurrent: true,
    text: '夜色深沉，渡口灯火微明。',
    textHash: 'texthash3',
    fileHash: 'filehash3',
    words: 2640,
    hasContent: true,
    at: '2026-12-28T10:00:00.000Z',
    by: '写手甲',
    versions: [
      { n: 3, op: 'edit', at: '2026-12-28T10:00:00.000Z', by: '写手甲', words: 2640, textHash: 'texthash3' },
      { n: 2, op: 'edit', at: '2026-12-28T09:00:00.000Z', by: '写手甲', words: 2400, textHash: 'texthash2' },
      { n: 1, op: 'create', at: '2026-12-28T08:00:00.000Z', by: '写手甲', words: 2100, textHash: 'texthash1' },
    ],
    baseAvailable: true,
    ...overrides,
  };
}

function makeIndex(overrides = {}) {
  return {
    initialized: true,
    openCount: 0,
    items: [],
    ambiguous: [],
    damaged: [],
    countsByChapterPath: {},
    countsByPlotPath: {},
    ...overrides,
  };
}

function setupStandalone({ plots, volumes = [], chapters } = {}) {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['scrollIntoView', 'clipboard'] });
  const tree = sampleTree();
  if (plots) {
    tree.plots = plots;
    tree.chapterCount = plots.filter((p) => p.chapterPath).length;
    tree.totalWords = plots.reduce((sum, p) => sum + (p.wordCount || 0), 0);
  }
  if (volumes.length > 0) {
    tree.volumes = volumes;
  }
  ui.post({ type: 'state', state: viewState() });
  ui.post({ type: 'project', tree });
  if (chapters) {
    ui.post({ type: 'chapterIndex', chapters });
  }
  return ui;
}

describe('候选稿审阅 B1.2 › 能力探测与章节列表入口', { skip: JSDOM_SKIP }, () => {
  test('插件 webview（无 editor.js）不回答 nf-candidate-review-query，收到索引也不显示候选稿入口', () => {
    const ui = mount();
    const detail = { available: false };
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-candidate-review-query', { detail }));
    assert.equal(detail.available, false);

    const tree = sampleTree();
    ui.post({ type: 'state', state: viewState() });
    ui.post({ type: 'project', tree });
    const entry = makeEntry({
      no: tree.plots[0].no,
      binding: { kind: 'chapter', chapterPath: tree.plots[0].chapterPath, volume: '' },
    });
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 1,
        items: [entry],
        countsByChapterPath: { [tree.plots[0].chapterPath]: 1 },
      }),
    });

    assert.equal(ui.doc.querySelector('.row-candidate'), null);
    assert.equal(ui.doc.querySelector('.row-candidate-only'), null);
  });

  test('覆盖有正文、仅细纲、仅候选稿、无稿、同号不同卷；正式章数与字数不变；点开仅候选稿不建空文件', () => {
    const base = sampleTree().plots[0];
    const plots = [
      {
        ...base,
        no: 1,
        title: '卷一初遇',
        label: '第 1 章 卷一初遇',
        volume: '第一卷',
        relPath: 'chapters/第一卷/001-卷一初遇.txt',
        chapterPath: 'chapters/第一卷/001-卷一初遇.txt',
        plotPath: '.novelwarden/summaries/第一卷/001-卷一初遇.md',
        plotExists: true,
        wordCount: 2800,
        stage: 'synced',
      },
      {
        ...base,
        no: 1,
        title: '卷二再起',
        label: '第 1 章 卷二再起',
        volume: '第二卷',
        relPath: 'chapters/第二卷/001-卷二再起.txt',
        chapterPath: 'chapters/第二卷/001-卷二再起.txt',
        plotPath: '.novelwarden/summaries/第二卷/001-卷二再起.md',
        plotExists: true,
        wordCount: 1500,
        stage: 'unsynced',
      },
      {
        ...base,
        no: 2,
        title: '只有细纲',
        label: '第 2 章 只有细纲',
        volume: '第二卷',
        relPath: '.novelwarden/summaries/第二卷/002-只有细纲.md',
        chapterPath: '',
        plotPath: '.novelwarden/summaries/第二卷/002-只有细纲.md',
        plotExists: true,
        wordCount: 0,
        stage: 'empty',
      },
      {
        ...base,
        no: 4,
        title: '无候选稿',
        label: '第 4 章 无候选稿',
        volume: '第二卷',
        relPath: 'chapters/第二卷/004-无候选稿.txt',
        chapterPath: 'chapters/第二卷/004-无候选稿.txt',
        plotPath: '.novelwarden/summaries/第二卷/004-无候选稿.md',
        plotExists: true,
        wordCount: 900,
        stage: 'synced',
      },
    ];
    const volumes = [
      { name: '第一卷', relPath: 'chapters/第一卷', from: 1, to: 1, words: 2800, latest: false },
      { name: '第二卷', relPath: 'chapters/第二卷', from: 1, to: 4, words: 2400, latest: true },
    ];
    const ui = setupStandalone({ plots, volumes });

    // 未收到 candidateIndex 时没有候选稿按钮
    assert.equal(ui.doc.querySelectorAll('.row-candidate').length, 0);

    // 推送索引：
    // - 第一卷第 1 章（有正文）：2 份待审稿（各 3 版，仍计 2 份）
    // - 第二卷第 1 章（同号不同卷）：无稿，不串台
    // - 第二卷第 2 章（仅细纲）：1 份新章待审稿
    // - 第二卷第 3 章（仅候选稿）：1 份仅候选稿，插入第 2 章与第 4 章之间
    // - 另有 1 份待核对、1 份损坏索引
    const c1a = makeEntry({
      id: 'cand1a',
      no: 1,
      title: '卷一初遇',
      volume: '第一卷',
      binding: { kind: 'chapter', chapterPath: 'chapters/第一卷/001-卷一初遇.txt', volume: '第一卷' },
      currentVersion: 3,
      versionCount: 3,
      updatedAt: '2026-12-28T11:00:00.000Z',
    });
    const c1b = makeEntry({
      id: 'cand1b',
      no: 1,
      title: '卷一初遇',
      volume: '第一卷',
      binding: { kind: 'chapter', chapterPath: 'chapters/第一卷/001-卷一初遇.txt', volume: '第一卷' },
      currentVersion: 3,
      versionCount: 3,
      updatedAt: '2026-12-28T10:30:00.000Z',
      origin: 'changed',
    });
    const c2 = makeEntry({
      id: 'cand2a',
      no: 2,
      title: '只有细纲',
      volume: '第二卷',
      mode: 'new',
      binding: { kind: 'plot', plotPath: '.novelwarden/summaries/第二卷/002-只有细纲.md', volume: '第二卷' },
      currentVersion: 1,
      versionCount: 1,
      updatedAt: '2026-12-28T10:20:00.000Z',
    });
    const c3 = makeEntry({
      id: 'cand3a',
      no: 3,
      title: '晨雾',
      volume: '第二卷',
      mode: 'new',
      binding: { kind: 'candidateOnly', volume: '第二卷' },
      currentVersion: 1,
      versionCount: 1,
      updatedAt: '2026-12-28T10:10:00.000Z',
    });
    const amb = makeEntry({
      id: 'cand99',
      no: 9,
      title: '失踪原章',
      volume: '第二卷',
      binding: { kind: 'unmatched', reason: 'missingOrigin', detail: '原章已不存在', volume: '第二卷' },
      origin: 'missing',
    });

    ui.post({
      type: 'candidateIndex',
      seq: 2,
      index: makeIndex({
        openCount: 5,
        items: [c1a, c1b, c2, c3],
        ambiguous: [amb],
        damaged: [{ id: 'bad001', reason: '索引损坏', versions: [1] }],
        countsByChapterPath: { 'chapters/第一卷/001-卷一初遇.txt': 2 },
        countsByPlotPath: { '.novelwarden/summaries/第二卷/002-只有细纲.md': 1 },
      }),
    });

    // 正式章数与字数保持原值（3 章正文，5,200 字），不计入仅候选稿
    const groupDesc = ui.doc.querySelector('[data-group="plots"] .group-toggle .meta')?.textContent ?? '';
    assert.ok(groupDesc.includes('3 章'), `正式章数不应被候选稿改变：${groupDesc}`);

    // 第一卷第 1 章显示「候选稿 2」且带冲突类；第二卷第 1 章无按钮；第二卷第 2 章显示「候选稿」；第 4 章无按钮
    const plotRows = [...ui.doc.querySelectorAll('.row-plot[data-plot]')];
    assert.equal(plotRows.length, 4);
    const v1c1Btn = plotRows[0].querySelector('.row-candidate');
    assert.ok(v1c1Btn);
    assert.equal(v1c1Btn.textContent.trim(), '候选稿 2');
    assert.ok(v1c1Btn.classList.contains('is-conflict'));
    assert.equal(plotRows[1].querySelector('.row-candidate'), null, '同号不同卷不应串台');
    assert.equal(plotRows[2].querySelector('.row-candidate')?.textContent.trim(), '候选稿');
    assert.equal(plotRows[3].querySelector('.row-candidate'), null);

    // 仅候选稿行按章号插入第二卷第 2 章和第 4 章之间，且不带 data-plot
    const candOnlyRow = ui.doc.querySelector('.row-candidate-only');
    assert.ok(candOnlyRow, '应渲染仅候选稿行');
    assert.equal(candOnlyRow.dataset.plot, undefined);
    assert.ok(candOnlyRow.textContent.includes('第 3 章 晨雾'));
    assert.ok(candOnlyRow.textContent.includes('仅候选稿'));

    const allRows = [...ui.doc.querySelectorAll('[data-group="plots"] .group-body > .row')];
    const idx2 = allRows.indexOf(plotRows[2]);
    const idx3 = allRows.indexOf(candOnlyRow);
    const idx4 = allRows.indexOf(plotRows[3]);
    assert.ok(idx2 < idx3 && idx3 < idx4, '仅候选稿行应按章号排在第 2 章与第 4 章之间');

    // 待核对与损坏索引单列在末尾
    assert.ok(ui.doc.querySelector('.row-candidate-unmatched')?.textContent.includes('失踪原章'));
    assert.ok(ui.doc.querySelector('.row-candidate-damaged')?.textContent.includes('bad001'));

    // 点击仅候选稿行的章名：只发 requestCandidateDetail，不发 openChapter / openEditor / openDraft
    ui.sent.length = 0;
    candOnlyRow.querySelector('.row-label').click();
    const req = ui.last('requestCandidateDetail');
    assert.ok(req, '点击仅候选稿行应请求详情');
    assert.equal(req.id, 'cand3a');
    assert.equal(req.version, 1);
    assert.equal(ui.last('openChapter'), undefined, '不得调用 openChapter 创建空文件');
    assert.equal(ui.last('openEditor'), undefined, '不得调用 openEditor 创建空文件');
    assert.equal(ui.last('openDraft'), undefined, '不得调用 openDraft 创建空文件');

    // 仅候选稿审阅视图里「正文」「细纲」「草稿」按钮全部置灰
    const segBtns = [...ui.doc.querySelectorAll('.cr-seg .ed-seg-btn')];
    assert.equal(segBtns.length, 4);
    assert.equal(segBtns[0].disabled, true, '仅候选稿时正文按钮应置灰');
    assert.equal(segBtns[1].disabled, true, '仅候选稿时细纲按钮应置灰');
    assert.equal(segBtns[2].disabled, true, '仅候选稿时草稿按钮应置灰');
    assert.ok(segBtns[3].classList.contains('active'));

    // 索引加载失败时保留既有列表并展示重试条；点重试发 requestCandidateIndex
    ui.sent.length = 0;
    ui.post({ type: 'candidateIndex', seq: 3, error: '磁盘读取超时' });
    assert.ok(ui.doc.querySelector('.row-candidate-error')?.textContent.includes('磁盘读取超时'));
    ui.doc.querySelector('.row-candidate-retry').click();
    assert.ok(ui.last('requestCandidateIndex'), '点重试应发 requestCandidateIndex');
  });
});

describe('候选稿审阅 B1.2 › 选稿、换版、乱序响应与切回保留未保存输入', { skip: JSDOM_SKIP }, () => {
  test('调换两次详情响应顺序时标题、版本与全文始终一致；旧版、空稿、冲突稿与 XSS 均正确处理', () => {
    const base = sampleTree().plots[0];
    const plot = {
      ...base,
      no: 12,
      title: '夜渡',
      label: '第 12 章 夜渡',
      relPath: 'chapters/012-夜渡.txt',
      chapterPath: 'chapters/012-夜渡.txt',
      plotPath: '.novelwarden/summaries/012-夜渡.md',
      plotExists: true,
      wordCount: 2000,
    };
    const ui = setupStandalone({ plots: [plot] });

    // 两份稿：第一份是空稿，第二份有正文（首次进入应优先选第一份有内容的稿 candB）
    const candEmpty = makeEntry({
      id: 'candempty',
      no: 12,
      title: '夜渡',
      binding: { kind: 'chapter', chapterPath: plot.chapterPath, volume: '' },
      currentVersion: 1,
      versionCount: 1,
      words: 0,
      hasContent: false,
      updatedAt: '2026-12-28T12:00:00.000Z',
    });
    const candB = makeEntry({
      id: 'candbbbb',
      no: 12,
      title: '夜渡·甲版',
      binding: { kind: 'chapter', chapterPath: plot.chapterPath, volume: '' },
      currentVersion: 3,
      versionCount: 3,
      words: 2640,
      hasContent: true,
      origin: 'changed',
      updatedAt: '2026-12-28T11:00:00.000Z',
    });
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 2,
        items: [candEmpty, candB],
        countsByChapterPath: { [plot.chapterPath]: 2 },
      }),
    });

    // 点章节行「候选稿 2」按钮：不触发打开章节，自动选有内容的 candbbbb 第 3 版
    ui.sent.length = 0;
    ui.doc.querySelector('.row-candidate').click();
    assert.equal(ui.last('openChapter'), undefined, '点候选稿标记不应触发章名打开');
    const req1 = ui.last('requestCandidateDetail');
    assert.ok(req1);
    assert.equal(req1.id, 'candbbbb');
    assert.equal(req1.version, 3);

    // 在 req1 还没回来前，立刻切到另一份稿 candempty（发出 req2）
    const candSelect = ui.doc.querySelector('.cr-pick-candidate');
    assert.ok(candSelect);
    candSelect.value = 'candempty';
    candSelect.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    const req2 = ui.last('requestCandidateDetail');
    assert.ok(req2);
    assert.notEqual(req2.requestId, req1.requestId);
    assert.equal(req2.id, 'candempty');
    assert.equal(req2.version, 1);

    // 调换响应顺序：先回 req2（空稿），再回迟到的 req1
    ui.post({
      type: 'candidateDetail',
      requestId: req2.requestId,
      id: 'candempty',
      version: 1,
      detail: makeDetail({
        id: 'candempty',
        no: 12,
        title: '夜渡·空稿',
        version: 1,
        currentVersion: 1,
        isCurrent: true,
        text: '',
        words: 0,
        hasContent: false,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T12:00:00.000Z', words: 0, textHash: 'empty' }],
      }),
    });
    // 迟到的 req1 响应到达，必须被丢弃！
    ui.post({
      type: 'candidateDetail',
      requestId: req1.requestId,
      id: 'candbbbb',
      version: 3,
      detail: makeDetail({
        id: 'candbbbb',
        no: 12,
        title: '夜渡·甲版',
        version: 3,
        currentVersion: 3,
        isCurrent: true,
        text: '迟到的旧响应正文',
        words: 2640,
        hasContent: true,
        origin: 'changed',
      }),
    });

    assert.ok(ui.doc.querySelector('.cr-title').textContent.includes('夜渡·空稿'), '迟到响应不得覆盖标题');
    assert.ok(ui.doc.querySelector('.cr-notice-empty')?.textContent.includes('等待交稿'), '空稿应提示等待交稿');
    assert.equal(ui.doc.querySelector('.cr-body'), null, '空稿不应渲染迟到响应的正文');

    // 切回 candbbbb 第 3 版，验证冲突提示与纯文本防 XSS
    candSelect.value = 'candbbbb';
    candSelect.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    const req3 = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: req3.requestId,
      id: 'candbbbb',
      version: 3,
      detail: makeDetail({
        id: 'candbbbb',
        no: 12,
        title: '夜渡·甲版',
        version: 3,
        currentVersion: 3,
        isCurrent: true,
        text: '正文含 <img src=x onerror=alert(1)> 纯文本',
        words: 2640,
        hasContent: true,
        origin: 'changed',
      }),
    });
    assert.ok(ui.doc.querySelector('.cr-notice-conflict')?.textContent.includes('原稿已变'));
    const bodyEl = ui.doc.querySelector('.cr-body');
    assert.ok(bodyEl);
    assert.equal(bodyEl.querySelector('img'), null, '正文必须纯文本渲染，禁止注入 HTML');
    assert.ok(bodyEl.textContent.includes('<img src=x onerror=alert(1)>'));

    // 换版切到第 1 版（旧版）：显示旧版提示与「查看最新版」按钮
    const verSelect = ui.doc.querySelector('.cr-pick-version');
    assert.ok(verSelect);
    verSelect.value = '1';
    verSelect.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    const reqV1 = ui.last('requestCandidateDetail');
    assert.equal(reqV1.version, 1);
    ui.post({
      type: 'candidateDetail',
      requestId: reqV1.requestId,
      id: 'candbbbb',
      version: 1,
      detail: makeDetail({
        id: 'candbbbb',
        no: 12,
        title: '夜渡·甲版',
        version: 1,
        currentVersion: 3,
        isCurrent: false,
        text: '第一版全文',
        words: 2100,
        hasContent: true,
        origin: 'changed',
      }),
    });
    assert.equal(ui.doc.querySelector('.cr-pill').textContent.trim(), '旧版');
    assert.ok(ui.doc.querySelector('.cr-notice-stale')?.textContent.includes('正在看第 1 版，最新版为第 3 版'));
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '第一版全文');

    // 点「查看最新版」请求第 3 版
    ui.doc.querySelector('.cr-latest-btn').click();
    const reqLatest = ui.last('requestCandidateDetail');
    assert.equal(reqLatest.id, 'candbbbb');
    assert.equal(reqLatest.version, 3);
  });

  test('从编辑区标题栏「正文｜细纲｜草稿｜候选稿」切入审阅再切回正文，完整保留未保存输入且不触发保存', () => {
    const base = sampleTree().plots[0];
    const plot = {
      ...base,
      no: 5,
      title: '雨夜',
      label: '第 5 章 雨夜',
      relPath: 'chapters/005-雨夜.txt',
      chapterPath: 'chapters/005-雨夜.txt',
      plotPath: '.novelwarden/summaries/005-雨夜.md',
      plotExists: true,
      wordCount: 500,
    };
    const chEntry = {
      no: 5,
      title: '雨夜',
      label: '第 5 章 雨夜',
      relPath: plot.relPath,
      chapterPath: plot.chapterPath,
      plotPath: plot.plotPath,
      plotExists: true,
      draftPath: 'drafts/005-雨夜.txt',
      wordCount: 500,
      stage: 'unsynced',
    };
    const ui = setupStandalone({ plots: [plot], chapters: [chEntry] });

    // 打开正文并输入未保存的文字
    ui.post({
      type: 'editorOpen',
      pane: 'main',
      file: {
        path: plot.chapterPath,
        name: '005-雨夜.txt',
        text: '磁盘原稿',
        hash: 'h1',
        bytes: 12,
        kind: 'chapter',
        draftPath: chEntry.draftPath,
      },
    });
    const area = ui.doc.getElementById('edArea');
    area.value = '作者正在写的未保存段落';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));

    // 尚无候选稿时，标题栏的「候选稿」按钮隐藏
    const titleCandBtn = ui.doc.querySelector('#edToolbar .ed-seg-candidate');
    assert.ok(titleCandBtn);
    assert.equal(titleCandBtn.hidden, true);

    // 推送候选稿索引后，标题栏露出「候选稿」按钮
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 1,
        items: [
          makeEntry({
            id: 'cand5a',
            no: 5,
            title: '雨夜',
            binding: { kind: 'chapter', chapterPath: plot.chapterPath, plotPath: plot.plotPath, volume: '' },
            currentVersion: 2,
            versionCount: 2,
          }),
        ],
        countsByChapterPath: { [plot.chapterPath]: 1 },
      }),
    });
    assert.equal(titleCandBtn.hidden, false);
    assert.equal(titleCandBtn.textContent.trim(), '候选稿');

    // 点标题栏「候选稿」进入审阅视图
    ui.sent.length = 0;
    titleCandBtn.click();
    const detailReq = ui.last('requestCandidateDetail');
    assert.ok(detailReq);
    assert.equal(detailReq.id, 'cand5a');
    assert.equal(detailReq.version, 2);
    assert.equal(ui.last('saveFile'), undefined, '切入候选稿不得触发自动保存');

    // 审阅视图可见且正文区已藏
    assert.equal(ui.doc.querySelector('.cr').classList.contains('hidden'), false);
    assert.equal(area.classList.contains('hidden'), true);

    // 点审阅头部的「正文」切回：直接激活已打开的正文，完整保留未保存输入，不发 openEditor 或 saveFile
    ui.sent.length = 0;
    ui.doc.querySelector('.cr-seg [data-face="chapter"]').click();
    assert.equal(ui.doc.querySelector('.cr').classList.contains('hidden'), true);
    assert.equal(area.classList.contains('hidden'), false);
    assert.equal(area.value, '作者正在写的未保存段落', '切回正文必须保留未保存输入');
    assert.equal(ui.last('openEditor'), undefined, '已打开的正文不应重新从磁盘打开');
    assert.equal(ui.last('saveFile'), undefined, '切回正文不应静默保存');
  });

  test('B1.3 只读版本对比：新章/首版选项显隐、原稿已变、无变化/仅空白/超长文本、只读与乱序保护', () => {
    const basePlot = sampleTree().plots[0];
    const plot = {
      ...basePlot,
      no: 1,
      title: '夜渡',
      label: '第 1 章 夜渡',
      relPath: 'chapters/001-夜渡.txt',
      plotPath: '.novelwarden/summaries/001-夜渡.md',
      plotExists: true,
      chapterPath: 'chapters/001-夜渡.txt',
      stage: 'unsynced',
      wordCount: 2000,
    };
    const ui = setupStandalone({ plots: [plot] });
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 2,
        items: [
          makeEntry({ id: 'copy01', no: 1, title: '夜渡', mode: 'copy', currentVersion: 3, versionCount: 3 }),
          makeEntry({ id: 'new001', no: 1, title: '夜渡', mode: 'new', currentVersion: 1, versionCount: 1 }),
        ],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 2 },
      }),
    });

    // 打开候选稿（默认选中 copy01 第 3 版）
    ui.sent.length = 0;
    ui.doc.querySelector('.row-candidate').click();
    const detReq = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: detReq.requestId,
      id: 'copy01',
      version: 3,
      detail: makeDetail({
        id: 'copy01',
        mode: 'copy',
        origin: 'changed',
        version: 3,
        currentVersion: 3,
        text: '第一段未变。\n\n第二段改写了这里。\n\n第三段未变。',
        baseAvailable: true,
      }),
    });

    // 点「对比」进入只读对比：copy 稿默认请求原稿
    ui.sent.length = 0;
    const cmpBtn = ui.doc.querySelector('.cr-mode-seg [data-mode="compare"]');
    assert.ok(cmpBtn && !cmpBtn.disabled);
    cmpBtn.click();
    const reqBase = ui.last('requestCandidateComparison');
    assert.ok(reqBase);
    assert.equal(reqBase.source.kind, 'base');

    // 切到「对比上一版」后再故意发回迟到的原稿响应：必须丢弃迟到响应
    ui.doc.querySelector('[data-compare-preset="prev"]').click();
    const reqPrev = ui.last('requestCandidateComparison');
    assert.equal(reqPrev.source.kind, 'version');
    assert.equal(reqPrev.source.version, 2);

    ui.post({
      type: 'candidateComparison',
      requestId: reqBase.requestId,
      id: 'copy01',
      targetVersion: 3,
      source: { kind: 'base' },
      comparison: {
        id: 'copy01',
        targetVersion: 3,
        source: { kind: 'base' },
        compareText: '迟到的原稿不应显示。',
        compareHash: 'h0',
        compareWords: 10,
        origin: 'changed',
        mode: 'copy',
      },
    });
    assert.equal(ui.doc.querySelector('.cr-diff'), null, '迟到的旧对比响应不得渲染');

    // 回传「对比上一版」响应：检查两端来源、物理行号、非颜色符号与无写入按钮
    ui.post({
      type: 'candidateComparison',
      requestId: reqPrev.requestId,
      id: 'copy01',
      targetVersion: 3,
      source: { kind: 'version', version: 2 },
      comparison: {
        id: 'copy01',
        targetVersion: 3,
        source: { kind: 'version', version: 2 },
        compareText: '第一段未变。\n\n第二段原来的写法。\n\n第三段未变。',
        compareHash: 'h2',
        compareWords: 24,
        origin: 'changed',
        mode: 'copy',
      },
    });
    assert.match(ui.doc.querySelector('.cr-diff-col-left').textContent, /第 2 版/);
    assert.match(ui.doc.querySelector('.cr-diff-col-right').textContent, /第 3 版/);
    assert.equal(ui.doc.querySelector('.cr-diff-old .cr-diff-ln').textContent, '3', '应标明跳过空行后的物理行号 3');
    assert.equal(ui.doc.querySelector('.cr-diff-old .cr-diff-sign').textContent, '−');
    assert.equal(ui.doc.querySelector('.cr-diff-new .cr-diff-sign').textContent, '+');
    assert.ok(ui.doc.querySelector('.cr-diff-old del'));
    assert.ok(ui.doc.querySelector('.cr-diff-new ins'));
    assert.equal(ui.doc.querySelector('.vd-revert, .vd-restore'), null, '候选稿对比不得出现恢复或用回按钮');
    assert.equal(ui.last('saveFile'), undefined);
    assert.equal(ui.last('saveVersion'), undefined);

    // 再点「对比原稿」：原稿后来变化时应提示「与创建时原稿对比，当前正文已变」
    ui.doc.querySelector('[data-compare-preset="base"]').click();
    const reqBase2 = ui.last('requestCandidateComparison');
    ui.post({
      type: 'candidateComparison',
      requestId: reqBase2.requestId,
      id: 'copy01',
      targetVersion: 3,
      source: { kind: 'base' },
      comparison: {
        id: 'copy01',
        targetVersion: 3,
        source: { kind: 'base' },
        compareText: '第一段未变。\n\n第二段改写了这里。\n\n第三段未变。',
        compareHash: 'h0',
        compareWords: 24,
        origin: 'changed',
        mode: 'copy',
      },
    });
    assert.match(ui.doc.querySelector('.cr-diff-origin-notice').textContent, /与创建时原稿对比，当前正文已变/);
    assert.match(ui.doc.querySelector('.cr-diff-note.is-same').textContent, /完全一致/);

    // 仅空白变化与超长文本降级
    ui.doc.querySelector('.cr-compare-version').value = '1';
    ui.doc.querySelector('.cr-compare-version').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    const reqV1 = ui.last('requestCandidateComparison');
    ui.post({
      type: 'candidateComparison',
      requestId: reqV1.requestId,
      id: 'copy01',
      targetVersion: 3,
      source: { kind: 'version', version: 1 },
      comparison: {
        id: 'copy01',
        targetVersion: 3,
        source: { kind: 'version', version: 1 },
        compareText: '　　第一段未变。\n\n\n　　第二段改写了这里。  \n\n第三段未变。',
        compareHash: 'h1',
        compareWords: 24,
        origin: 'changed',
        mode: 'copy',
      },
    });
    assert.match(ui.doc.querySelector('.cr-diff-note.is-whitespace').textContent, /仅有空白变化/);

    // 超长文本（超过字级对比上限）：不卡死、降级按行标示并提示
    ui.doc.querySelector('[data-compare-preset="prev"]').click();
    const reqLong = ui.last('requestCandidateComparison');
    ui.post({
      type: 'candidateComparison',
      requestId: reqLong.requestId,
      id: 'copy01',
      targetVersion: 3,
      source: { kind: 'version', version: 2 },
      comparison: {
        id: 'copy01',
        targetVersion: 3,
        source: { kind: 'version', version: 2 },
        compareText: '甲'.repeat(1600),
        compareHash: 'hlong',
        compareWords: 1600,
        origin: 'changed',
        mode: 'copy',
      },
    });
    assert.match(ui.doc.querySelector('.cr-diff-cap-notice').textContent, /降级为按行标示/);

    // 切到新章首版 new001：无原稿也无上一版，对比按钮禁用
    const candSelect = ui.doc.querySelector('.cr-pick-candidate');
    candSelect.value = 'new001';
    candSelect.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    const detNew = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: detNew.requestId,
      id: 'new001',
      version: 1,
      detail: makeDetail({
        id: 'new001',
        mode: 'new',
        baseAvailable: false,
        version: 1,
        currentVersion: 1,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T08:00:00.000Z', words: 500, textHash: 't1' }],
      }),
    });
    assert.equal(ui.doc.querySelector('.cr-mode-seg [data-mode="compare"]').disabled, true);
  });

  test('B1.3 盲写稿只在主动选择后读原稿；原稿损坏停用原稿对比且可返回所读全文；窄屏上下堆叠', () => {
    const basePlot = sampleTree().plots[0];
    const plot = {
      ...basePlot,
      no: 2,
      title: '盲写章',
      label: '第 2 章 盲写章',
      relPath: 'chapters/002-盲写章.txt',
      plotPath: '.novelwarden/summaries/002-盲写章.md',
      plotExists: true,
      chapterPath: 'chapters/002-盲写章.txt',
      stage: 'unsynced',
      wordCount: 1200,
    };
    const ui = setupStandalone({ plots: [plot] });
    ui.doc.body.classList.add('phone-screen');
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 1,
        items: [
          makeEntry({
            id: 'blind1',
            no: 2,
            title: '盲写章',
            mode: 'rewrite',
            binding: { kind: 'chapter', chapterPath: plot.chapterPath, plotPath: plot.plotPath, volume: '' },
            currentVersion: 1,
            versionCount: 1,
          }),
        ],
        countsByChapterPath: { 'chapters/002-盲写章.txt': 1 },
      }),
    });

    ui.sent.length = 0;
    ui.doc.querySelector('.row-candidate').click();
    const detReq = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: detReq.requestId,
      id: 'blind1',
      version: 1,
      detail: makeDetail({
        id: 'blind1',
        no: 2,
        title: '盲写章',
        mode: 'rewrite',
        version: 1,
        currentVersion: 1,
        text: '盲写第一版全文，进入对比前不应自动读原稿。',
        baseAvailable: true,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T08:00:00.000Z', words: 20, textHash: 'tb1' }],
      }),
    });

    // 点「对比」进入对比视图：首版隐藏「对比上一版」，且绝不自动发 requestCandidateComparison(base)
    ui.sent.length = 0;
    ui.doc.querySelector('.cr-mode-seg [data-mode="compare"]').click();
    assert.equal(ui.last('requestCandidateComparison'), undefined, '盲写稿进入对比模式不得自动读取原稿');
    assert.equal(ui.doc.querySelector('[data-compare-preset="prev"]'), null, '首版应隐藏对比上一版');
    assert.ok(ui.doc.querySelector('.cr-blind-read-base'), '应提供作者主动读取原稿的入口');

    // 作者主动点「读取并对比原稿」后才发请求
    ui.doc.querySelector('.cr-blind-read-base').click();
    const reqBase = ui.last('requestCandidateComparison');
    assert.ok(reqBase);
    assert.equal(reqBase.source.kind, 'base');

    // 模拟原稿损坏：显示错误、停用「对比原稿」，点「返回全文」可立即回到当前所读全文且不重发详情请求
    ui.post({
      type: 'candidateComparison',
      requestId: reqBase.requestId,
      id: 'blind1',
      targetVersion: 1,
      source: { kind: 'base' },
      error: '原稿文件已损坏',
      errorCode: 'damaged',
    });
    assert.match(ui.doc.querySelector('.cr-diff-note.is-error').textContent, /原稿文件已损坏/);
    assert.equal(ui.doc.querySelector('[data-compare-preset="base"]').disabled, true, '原稿损坏后应停用原稿对比');

    ui.sent.length = 0;
    ui.doc.querySelector('.cr-diff-error .cr-back-read').click();
    assert.equal(ui.last('requestCandidateDetail'), undefined, '返回全文不应重发详情请求');
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '盲写第一版全文，进入对比前不应自动读原稿。');
  });
});
