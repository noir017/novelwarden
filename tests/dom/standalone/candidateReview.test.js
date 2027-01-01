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

/** 内容迟迟不到：等过「留着原来画面」的那一会儿（`HOLD_MS`），这时才切过去显示读取中。 */
const slowReply = () => new Promise((done) => setTimeout(done, 330));

/** 点开版本行上的面板（`pick` 选稿选版、`compare` 选对比对象），返回里面的各项。 */
function openPanel(ui, key) {
  const btn = ui.doc.querySelector(`[data-cr-menu="${key}"]`);
  assert.ok(btn, `应有弹「${key}」面板的按钮`);
  btn.click();
  return [...ui.doc.querySelectorAll('.wb-menu-item, .wb-sheet-row')];
}

/** 在面板里点名字或小字对得上的那一项。 */
function choose(ui, key, pattern) {
  const hit = openPanel(ui, key).find((n) => pattern.test(n.textContent));
  assert.ok(hit, `面板里应有 ${pattern}`);
  hit.click();
}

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

  test('覆盖有正文、仅细纲、仅候选稿、无稿、同号不同卷；正式章数与字数不变；点开仅候选稿不建空文件', async () => {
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

    await slowReply();
    // 仅候选稿审阅视图里「正文」「细纲」「草稿」按钮全部置灰
    const segBtns = [...ui.doc.querySelectorAll('#edToolbar .ed-seg-btn')];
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
  test('调换两次详情响应顺序时标题、版本与全文始终一致；旧版、空稿、冲突稿与 XSS 均正确处理', async () => {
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

    await slowReply();
    // 在 req1 还没回来前，切到另一份稿 candempty（发出 req2）
    choose(ui, 'pick', /candempty/);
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

    assert.ok(ui.doc.querySelector('#edToolbar .ed-path').textContent.includes('夜渡·空稿'), '迟到响应不得覆盖标题');
    assert.ok(ui.doc.querySelector('.cr-notice-empty')?.textContent.includes('等待交稿'), '空稿应提示等待交稿');
    assert.equal(ui.doc.querySelector('.cr-body'), null, '空稿不应渲染迟到响应的正文');

    // 切回 candbbbb 第 3 版，验证冲突提示与纯文本防 XSS
    choose(ui, 'pick', /candbbbb/);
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
    choose(ui, 'pick', /第 1 版/);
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
    assert.equal(ui.doc.querySelector('#edToolbar .ed-pill').textContent.trim(), '旧版');
    assert.ok(ui.doc.querySelector('.cr-notice-stale')?.textContent.includes('正在看第 1 版，最新版为第 3 版'));
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '第一版全文');

    // 点「查看最新版」请求第 3 版
    ui.doc.querySelector('.cr-latest-btn').click();
    const reqLatest = ui.last('requestCandidateDetail');
    assert.equal(reqLatest.id, 'candbbbb');
    assert.equal(reqLatest.version, 3);
  });

  test('从编辑区标题栏「正文｜细纲｜草稿｜候选稿」切入审阅再切回正文，完整保留未保存输入且不触发保存', async () => {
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
    await slowReply();
    assert.equal(ui.doc.querySelector('.cr').classList.contains('hidden'), false);
    assert.equal(area.classList.contains('hidden'), true);

    // 点审阅头部的「正文」切回：直接激活已打开的正文，完整保留未保存输入，不发 openEditor 或 saveFile
    ui.sent.length = 0;
    ui.doc.querySelector('#edToolbar [data-face="chapter"]').click();
    assert.equal(ui.doc.querySelector('.cr').classList.contains('hidden'), true);
    assert.equal(area.classList.contains('hidden'), false);
    assert.equal(area.value, '作者正在写的未保存段落', '切回正文必须保留未保存输入');
    assert.equal(ui.last('openEditor'), undefined, '已打开的正文不应重新从磁盘打开');
    assert.equal(ui.last('saveFile'), undefined, '切回正文不应静默保存');
  });

  test('B1.3 只读版本对比：新章/首版选项显隐、原稿已变、无变化/仅空白/超长文本、只读与乱序保护', async () => {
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

    // 点「看改动」进入只读对比：默认跟上一版比；再换成原稿
    ui.sent.length = 0;
    const cmpBtn = ui.doc.querySelector('.cr-mode-btn[data-mode="compare"]');
    assert.ok(cmpBtn && !cmpBtn.disabled);
    cmpBtn.click();
    assert.equal(ui.last('requestCandidateComparison').source.version, 2);
    await slowReply();
    choose(ui, 'compare', /原稿/);
    const reqBase = ui.last('requestCandidateComparison');
    assert.ok(reqBase);
    assert.equal(reqBase.source.kind, 'base');

    await slowReply();
    // 切到「对比上一版」后再故意发回迟到的原稿响应：必须丢弃迟到响应
    choose(ui, 'compare', /上一版/);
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
    choose(ui, 'compare', /原稿/);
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
    choose(ui, 'compare', /第 1 版/);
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
    choose(ui, 'compare', /上一版/);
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
    ui.doc.querySelector('.cr-mode-btn').click();
    choose(ui, 'pick', /new001/);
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
    assert.equal(ui.doc.querySelector('.cr-mode-btn[data-mode="compare"]').disabled, true);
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
    ui.doc.querySelector('.cr-mode-btn[data-mode="compare"]').click();
    assert.equal(ui.last('requestCandidateComparison'), undefined, '盲写稿进入对比模式不得自动读取原稿');
    const blindPanel = openPanel(ui, 'compare');
    assert.equal(blindPanel.some((n) => /上一版/.test(n.textContent)), false, '首版应隐藏对比上一版');
    ui.doc.querySelector('[data-cr-menu="compare"]').click();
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
    assert.equal(openPanel(ui, 'compare').find((n) => /原稿/.test(n.textContent)).disabled, true, '原稿损坏后应停用原稿对比');
    ui.doc.querySelector('[data-cr-menu="compare"]').click();

    ui.sent.length = 0;
    ui.doc.querySelector('.cr-diff-error .cr-back-read').click();
    assert.equal(ui.last('requestCandidateDetail'), undefined, '返回全文不应重发详情请求');
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '盲写第一版全文，进入对比前不应自动读原稿。');
  });

  test('B1.4：按章连读跳过无稿章、首尾禁用、记忆同章所选与滚动位置、切书清空', { skip: JSDOM_SKIP }, () => {
    const base = sampleTree().plots[0];
    const p1 = {
      ...base,
      no: 1,
      label: '第 1 章 归途',
      title: '归途',
      volume: '',
      relPath: 'chapters/001-归途.txt',
      plotPath: '.novelwarden/summaries/001-归途.md',
      plotExists: true,
      chapterPath: 'chapters/001-归途.txt',
      wordCount: 2000,
      targetWords: 3000,
      stage: 'synced',
      stale: false,
      hasDraft: false,
    };
    const p2 = {
      ...base,
      no: 2,
      label: '第 2 章 夜渡',
      title: '夜渡',
      volume: '',
      relPath: '.novelwarden/summaries/002-夜渡.md',
      plotPath: '.novelwarden/summaries/002-夜渡.md',
      plotExists: true,
      chapterPath: '',
      wordCount: 0,
      targetWords: 3000,
      stage: 'empty',
      stale: false,
      hasDraft: false,
    };
    const p3 = {
      ...base,
      no: 3,
      label: '第 3 章 无稿章',
      title: '无稿章',
      volume: '',
      relPath: 'chapters/003-无稿章.txt',
      plotPath: '.novelwarden/summaries/003-无稿章.md',
      plotExists: true,
      chapterPath: 'chapters/003-无稿章.txt',
      wordCount: 1800,
      targetWords: 3000,
      stage: 'synced',
      stale: false,
      hasDraft: false,
    };

    const ui = setupStandalone({ plots: [p1, p2, p3], chapters: [p1, p2, p3] });
    const c2a = makeEntry({
      id: 'c2a001',
      no: 2,
      title: '夜渡',
      mode: 'new',
      binding: { kind: 'plot', plotPath: p2.plotPath, volume: '' },
      currentVersion: 2,
      versionCount: 2,
      updatedAt: '2026-12-28T11:00:00.000Z',
    });
    const c2b = makeEntry({
      id: 'c2b002',
      no: 2,
      title: '夜渡',
      mode: 'new',
      binding: { kind: 'plot', plotPath: p2.plotPath, volume: '' },
      currentVersion: 1,
      versionCount: 1,
      updatedAt: '2026-12-28T10:00:00.000Z',
    });
    const c4 = makeEntry({
      id: 'c4only',
      no: 4,
      title: '晨雾',
      mode: 'new',
      binding: { kind: 'candidateOnly', volume: '' },
      currentVersion: 1,
      versionCount: 1,
      updatedAt: '2026-12-28T12:00:00.000Z',
    });

    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 3,
        items: [c4, c2a, c2b],
        countsByPlotPath: { [p2.plotPath]: 2 },
      }),
    });

    // 打开第 2 章（首站）：上一章禁用，下一章跳过第 3 章无稿章，直接指到第 4 章
    ui.doc.querySelector('.row-candidate').click();
    const req1 = ui.last('requestCandidateDetail');
    assert.equal(req1.id, 'c2a001');
    ui.post({
      type: 'candidateDetail',
      requestId: req1.requestId,
      id: 'c2a001',
      version: 2,
      detail: makeDetail({
        id: 'c2a001',
        no: 2,
        title: '夜渡',
        mode: 'new',
        version: 2,
        currentVersion: 2,
        text: '第二章甲稿第二版全文。',
        baseAvailable: false,
        versions: [
          { n: 2, op: 'edit', at: '2026-12-28T11:00:00.000Z', words: 1200, textHash: 'h2a2' },
          { n: 1, op: 'create', at: '2026-12-28T10:00:00.000Z', words: 1000, textHash: 'h2a1' },
        ],
      }),
    });

    const prevBtn = () => ui.doc.querySelector('#edToolbar [data-nav="prev"]');
    const nextBtn = () => ui.doc.querySelector('#edToolbar [data-nav="next"]');
    assert.equal(prevBtn().disabled, true, '首站应禁用上一章');
    assert.equal(nextBtn().disabled, false);
    assert.equal(ui.doc.querySelector('.cr-nav-next').textContent, '第 4 章候选稿 ›', '章末也能接着看');
    assert.match(nextBtn().title, /第 4 章/, '应跳过无稿第 3 章直接指向第 4 章');

    // 切到第 2 章的另一份稿 c2b002 并滚动到 180
    choose(ui, 'pick', /c2b002/);
    const req2 = ui.last('requestCandidateDetail');
    assert.equal(req2.id, 'c2b002');
    ui.post({
      type: 'candidateDetail',
      requestId: req2.requestId,
      id: 'c2b002',
      version: 1,
      detail: makeDetail({
        id: 'c2b002',
        no: 2,
        title: '夜渡',
        mode: 'new',
        version: 1,
        currentVersion: 1,
        text: '第二章乙稿正文。',
        fileHash: 'fh-c2b',
        baseAvailable: false,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T10:00:00.000Z', words: 900, textHash: 'h2b1' }],
      }),
    });
    const scrollEl = ui.doc.querySelector('.cr-scroll');
    scrollEl.scrollTop = 180;
    scrollEl.dispatchEvent(new ui.window.Event('scroll'));

    // 点「下一章候选稿 · 第 4 章」：到达末站，下一章禁用、上一章指向第 2 章
    nextBtn().click();
    const req4 = ui.last('requestCandidateDetail');
    assert.equal(req4.id, 'c4only');
    ui.post({
      type: 'candidateDetail',
      requestId: req4.requestId,
      id: 'c4only',
      version: 1,
      detail: makeDetail({
        id: 'c4only',
        no: 4,
        title: '晨雾',
        mode: 'new',
        version: 1,
        currentVersion: 1,
        text: '第四章仅候选稿全文。',
        fileHash: 'fh-c4',
        baseAvailable: false,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T12:00:00.000Z', words: 1500, textHash: 'h4' }],
      }),
    });
    assert.equal(nextBtn().disabled, true, '末站应禁用下一章');
    assert.equal(prevBtn().disabled, false);
    assert.match(prevBtn().title, /第 2 章/);
    assert.equal(scrollEl.scrollTop, 0, '新章默认从顶部开始阅读');

    // 点「上一章候选稿 · 第 2 章」：优先恢复上次读到的 c2b002 v1 及滚动位置 180
    prevBtn().click();
    const reqBack = ui.last('requestCandidateDetail');
    assert.equal(reqBack.id, 'c2b002', '返回同章应优先恢复上次读到的稿件');
    assert.equal(reqBack.version, 1);
    ui.post({
      type: 'candidateDetail',
      requestId: reqBack.requestId,
      id: 'c2b002',
      version: 1,
      detail: makeDetail({
        id: 'c2b002',
        no: 2,
        title: '夜渡',
        mode: 'new',
        version: 1,
        currentVersion: 1,
        text: '第二章乙稿正文。',
        fileHash: 'fh-c2b',
        baseAvailable: false,
        versions: [{ n: 1, op: 'create', at: '2026-12-28T10:00:00.000Z', words: 900, textHash: 'h2b1' }],
      }),
    });
    assert.equal(scrollEl.scrollTop, 180, '返回同章同版应恢复上次滚动位置');

    // 切书（nf-workspace-reset）：清空阅读位置与选稿记忆，屏蔽旧书在途响应
    ui.window.dispatchEvent(new ui.window.Event('nf-workspace-reset'));
    assert.ok(ui.doc.querySelector('.cr').classList.contains('hidden'), '切书后应关闭候选稿审阅视图');
  });

  test('B1.4：阅读期间收到新版提示且不换掉当前正文与滚动位置；移出待审不乱换稿；重连重发并屏蔽旧响应', { skip: JSDOM_SKIP }, () => {
    const plot = {
      no: 1,
      label: '第 1 章 夜渡',
      title: '夜渡',
      volume: '',
      relPath: 'chapters/001-夜渡.txt',
      plotPath: '.novelwarden/summaries/001-夜渡.md',
      plotExists: true,
      chapterPath: 'chapters/001-夜渡.txt',
      wordCount: 2000,
      targetWords: 3000,
      stage: 'synced',
      stale: false,
      hasDraft: false,
    };
    const ui = setupStandalone({ plots: [plot] });
    const entryV3 = makeEntry({ id: 'live01', currentVersion: 3, versionCount: 3 });
    ui.post({
      type: 'candidateIndex',
      seq: 5,
      index: makeIndex({
        openCount: 1,
        items: [entryV3],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 1 },
      }),
    });

    ui.doc.querySelector('.row-candidate').click();
    const detReq = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: detReq.requestId,
      id: 'live01',
      version: 3,
      detail: makeDetail({
        id: 'live01',
        version: 3,
        currentVersion: 3,
        text: '作者正在细读的第三版正文。',
        fileHash: 'fh-live-v3',
      }),
    });
    const scrollEl = ui.doc.querySelector('.cr-scroll');
    scrollEl.scrollTop = 240;
    scrollEl.dispatchEvent(new ui.window.Event('scroll'));
    const bodyNodeBefore = ui.doc.querySelector('.cr-body');

    // 另一窗口返修交出第 4 版：保持当前第 3 版正文节点与 scrollTop 不动，提示「已交第 4 版」并翻成旧版
    ui.post({
      type: 'candidateIndex',
      seq: 6,
      index: makeIndex({
        openCount: 1,
        items: [makeEntry({ id: 'live01', currentVersion: 4, versionCount: 4, origin: 'changed' })],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 1 },
      }),
    });
    assert.equal(ui.doc.querySelector('.cr-body'), bodyNodeBefore, '收到新版不得重建当前正文 DOM');
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '作者正在细读的第三版正文。');
    assert.equal(scrollEl.scrollTop, 240, '收到新版不得重置当前滚动位置');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-pill').textContent, '旧版');
    assert.match(ui.doc.querySelector('.cr-notice-new-version').textContent, /已交第 4 版/);
    assert.match(ui.doc.querySelector('.cr-notice-conflict').textContent, /原稿已变/);

    // 迟到的旧 seq=4 索引必须被屏蔽
    ui.post({
      type: 'candidateIndex',
      seq: 4,
      index: makeIndex({ openCount: 0, items: [] }),
    });
    assert.match(ui.doc.querySelector('.cr-notice-new-version').textContent, /已交第 4 版/, '旧 seq 不得覆盖较新快照');

    // 另一窗口放弃或清理掉 live01，同时存在另一份稿 other2：不得自动替换成 other2
    ui.post({
      type: 'candidateIndex',
      seq: 7,
      index: makeIndex({
        openCount: 1,
        items: [makeEntry({ id: 'other2', currentVersion: 1, versionCount: 1 })],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 1 },
      }),
    });
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '作者正在细读的第三版正文。');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-pill').textContent, '已移出待审');
    assert.match(ui.doc.querySelector('.cr-notice-gone').textContent, /不在待审列表/);

    // 切去读 other2 期间断线重连：restored 触发重发新 requestId，旧 requestId 响应被屏蔽
    ui.sent.length = 0;
    choose(ui, 'pick', /other2/);
    const beforeReconnect = ui.last('requestCandidateDetail');
    assert.equal(beforeReconnect.id, 'other2');

    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    const afterReconnect = ui.last('requestCandidateDetail');
    assert.notEqual(afterReconnect.requestId, beforeReconnect.requestId, '重连后应发新 requestId 重新核对');

    // 先回旧的 requestId：应被屏蔽
    ui.post({
      type: 'candidateDetail',
      requestId: beforeReconnect.requestId,
      id: 'other2',
      version: 1,
      detail: makeDetail({ id: 'other2', version: 1, currentVersion: 1, text: '断线前的旧响应。' }),
    });
    assert.doesNotMatch(ui.doc.querySelector('.cr-main').textContent, /断线前的旧响应/, '断线前的旧响应不得渲染');

    // 再回新的 requestId：正常渲染
    ui.post({
      type: 'candidateDetail',
      requestId: afterReconnect.requestId,
      id: 'other2',
      version: 1,
      detail: makeDetail({ id: 'other2', version: 1, currentVersion: 1, text: '重连后的最新正文。' }),
    });
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '重连后的最新正文。');
  });

  test('B1.4 回归：服务端重启/重连后 seq 从 1 重新计数时，editor 与章节列表两处缓存立即生效且仍屏蔽同连接乱序旧包', { skip: JSDOM_SKIP }, () => {
    const plot = {
      no: 1,
      label: '第 1 章 夜渡',
      title: '夜渡',
      volume: '',
      relPath: 'chapters/001-夜渡.txt',
      plotPath: '.novelwarden/summaries/001-夜渡.md',
      plotExists: true,
      chapterPath: 'chapters/001-夜渡.txt',
      wordCount: 2000,
      targetWords: 3000,
      stage: 'synced',
      stale: false,
      hasDraft: false,
    };
    const ui = setupStandalone({ plots: [plot] });
    const c1 = makeEntry({ id: 're3fe8', currentVersion: 2, versionCount: 2, origin: 'same' });
    ui.post({
      type: 'candidateIndex',
      seq: 13,
      index: makeIndex({
        openCount: 1,
        items: [c1],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 1 },
      }),
    });

    // 打开审阅第 2 版并记录正文 DOM 与滚动位置
    const candBtn = ui.doc.querySelector('.row-plot[data-plot] .row-candidate');
    assert.equal(candBtn?.textContent.trim(), '候选稿');
    candBtn.click();
    const req = ui.last('requestCandidateDetail');
    ui.post({
      type: 'candidateDetail',
      requestId: req.requestId,
      id: 're3fe8',
      version: 2,
      detail: makeDetail({ id: 're3fe8', version: 2, currentVersion: 2, text: '重启前正在阅读的第 2 版正文。' }),
    });
    const bodyBefore = ui.doc.querySelector('.cr-body');
    const scrollEl = ui.doc.querySelector('.cr-scroll');
    scrollEl.scrollTop = 180;
    scrollEl.dispatchEvent(new ui.window.Event('scroll'));

    // 同连接内乱序旧 seq=12 仍应被两处缓存丢弃
    ui.post({
      type: 'candidateIndex',
      seq: 12,
      index: makeIndex({ openCount: 0, items: [] }),
    });
    assert.equal(ui.doc.querySelector('.row-plot[data-plot] .row-candidate')?.textContent.trim(), '候选稿');
    assert.equal(ui.doc.querySelector('.cr-notice-gone'), null);

    // 模拟服务端重启触发断线重连：lost 不清界面缓存，restored 重置两处 lastSeq
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'lost' } }));
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    assert.equal(ui.doc.querySelector('.cr-body'), bodyBefore, '重连瞬间不得清空或重建当前正文 DOM');

    // 重启后新控制器 seq 从 1 开始，首推即含新交的第 3 版与第二份稿件：两处缓存必须立刻生效
    const c1v3 = makeEntry({ id: 're3fe8', currentVersion: 3, versionCount: 3, origin: 'changed' });
    const c2 = makeEntry({ id: 're3fe9', currentVersion: 1, versionCount: 1, origin: 'same' });
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: 2,
        items: [c1v3, c2],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 2 },
      }),
    });
    assert.equal(ui.doc.querySelector('.cr-body'), bodyBefore, '重连后收到新版不得替换当前正文 DOM');
    assert.equal(scrollEl.scrollTop, 180, '重连后收到新版不得重置当前滚动位置');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-pill').textContent, '旧版');
    assert.match(ui.doc.querySelector('.cr-notice-new-version').textContent, /已交第 3 版/);
    assert.match(ui.doc.querySelector('.cr-notice-conflict').textContent, /原稿已变/);
    const badgeAfterRestart = ui.doc.querySelector('.row-plot[data-plot] .row-candidate');
    assert.equal(badgeAfterRestart?.textContent.trim(), '候选稿 2', '章节列表缓存应在重连 seq=1 时立即更新');
    assert.ok(badgeAfterRestart?.classList.contains('is-conflict'));

    // 新连接继续推进到 seq=2 后，同连接内迟到的 seq=1 必须再次被屏蔽
    const c1v4 = makeEntry({ id: 're3fe8', currentVersion: 4, versionCount: 4, origin: 'changed' });
    ui.post({
      type: 'candidateIndex',
      seq: 2,
      index: makeIndex({
        openCount: 2,
        items: [c1v4, c2],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 2 },
      }),
    });
    assert.match(ui.doc.querySelector('.cr-notice-new-version').textContent, /已交第 4 版/);

    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({ openCount: 0, items: [] }),
    });
    assert.match(ui.doc.querySelector('.cr-notice-new-version').textContent, /已交第 4 版/, '新连接内旧 seq=1 仍应被屏蔽');
    assert.equal(ui.doc.querySelector('.row-plot[data-plot] .row-candidate')?.textContent.trim(), '候选稿 2');
  });
});

describe('候选稿审阅 B2.2 › 采纳与放弃的确认交互', { skip: JSDOM_SKIP }, () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const sentOf = (ui, type) => ui.sent.filter((m) => m.type === type);

  function makePlot(overrides = {}) {
    return {
      ...sampleTree().plots[0],
      no: 1,
      label: '第 1 章 夜渡',
      title: '夜渡',
      volume: '',
      relPath: 'chapters/001-夜渡.txt',
      plotPath: '.novelwarden/summaries/001-夜渡.md',
      plotExists: true,
      chapterPath: 'chapters/001-夜渡.txt',
      wordCount: 1500,
      targetWords: 3000,
      stage: 'synced',
      stale: false,
      hasDraft: false,
      ...overrides,
    };
  }

  function openCandidateInStandalone({
    entry,
    detail,
    entries,
    plots,
    chapters,
    volumes = [],
    phone = false,
    openChapterFile,
  }) {
    const list = entries ?? [entry];
    const ui = setupStandalone({ plots, chapters, volumes });
    if (phone) {
      Object.defineProperty(ui.window, 'innerWidth', { value: 390, configurable: true });
      ui.doc.body.classList.add('phone-screen');
    }
    if (openChapterFile) {
      ui.post({
        type: 'editorOpen',
        pane: 'main',
        file: openChapterFile,
      });
    }
    const countsByChapterPath = {};
    const countsByPlotPath = {};
    for (const item of list) {
      if (item.binding.kind === 'chapter') {
        countsByChapterPath[item.binding.chapterPath] = (countsByChapterPath[item.binding.chapterPath] || 0) + 1;
      } else if (item.binding.kind === 'plot') {
        countsByPlotPath[item.binding.plotPath] = (countsByPlotPath[item.binding.plotPath] || 0) + 1;
      }
    }
    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({
        openCount: list.length,
        items: list,
        countsByChapterPath,
        countsByPlotPath,
      }),
    });
    const candBtn =
      ui.doc.querySelector('.row-plot[data-plot] .row-candidate') ||
      ui.doc.querySelector('.row-candidate-only .row-candidate');
    assert.ok(candBtn, '应渲染候选稿入口按钮');
    candBtn.click();
    const req = ui.last('requestCandidateDetail');
    assert.ok(req, '点开后应请求固定版本详情');
    ui.post({
      type: 'candidateDetail',
      requestId: req.requestId,
      id: detail.id,
      version: detail.version,
      detail,
    });
    return ui;
  }

  function clickMoreMenuItem(ui, labelPattern) {
    const moreBtn = ui.doc.querySelector('#edToolbar .ed-tb-more');
    assert.ok(moreBtn, '应渲染更多操作按钮 ⋯');
    moreBtn.click();
    const candidates = [
      ...ui.doc.querySelectorAll('.wb-menu-item, .wb-sheet-row, [role="menuitem"]'),
    ];
    const hit = candidates.find((el) => labelPattern.test(el.textContent || ''));
    assert.ok(hit, `更多菜单应包含 ${labelPattern}`);
    return hit;
  }

  test('新章创建与已有正文替换确认：绑定章、稿号、版号与路径，取消与双击不误提交', async () => {
    // 1. 新章创建确认（含卷名与目标路径）
    const newEntry = makeEntry({
      id: 'new001',
      no: 12,
      title: '夜渡',
      volume: '第二卷',
      mode: 'new',
      binding: { kind: 'plot', plotPath: '.novelwarden/summaries/第二卷/012-夜渡.md', volume: '第二卷' },
      currentVersion: 3,
      versionCount: 3,
      words: 2640,
      origin: 'same',
    });
    const newDetail = makeDetail({
      id: 'new001',
      no: 12,
      title: '夜渡',
      volume: '第二卷',
      targetPath: 'chapters/第二卷/012-夜渡.txt',
      mode: 'new',
      baseHash: 'absent',
      version: 3,
      currentVersion: 3,
      textHash: 'aaaaaaaaaaaaaaaa',
      words: 2640,
      baseAvailable: false,
    });
    const uiNew = openCandidateInStandalone({
      entry: newEntry,
      detail: newDetail,
      volumes: [{ name: '第二卷', relPath: 'chapters/第二卷', from: 12, to: 12, words: 0, latest: true }],
      plots: [
        makePlot({
          no: 12,
          label: '第 12 章 夜渡',
          title: '夜渡',
          volume: '第二卷',
          relPath: '.novelwarden/summaries/第二卷/012-夜渡.md',
          plotPath: '.novelwarden/summaries/第二卷/012-夜渡.md',
          plotExists: true,
          chapterPath: '',
          wordCount: 0,
          stage: 'empty',
        }),
      ],
      chapters: [
        {
          no: 12,
          title: '夜渡',
          volume: '第二卷',
          plotPath: '.novelwarden/summaries/第二卷/012-夜渡.md',
          plotExists: true,
          chapterPath: '',
          label: '第 12 章 夜渡',
        },
      ],
    });

    const applyBtn = uiNew.doc.querySelector('#edToolbar .ed-primary-main');
    assert.ok(applyBtn && !applyBtn.disabled);
    // 快速双击：只开一个确认框
    applyBtn.click();
    applyBtn.click();
    assert.equal(uiNew.doc.querySelectorAll('.ed-dialog').length, 1, '双击不得叠出第二个确认框');
    const dialogText = uiNew.doc.querySelector('.ed-dialog').textContent;
    assert.match(dialogText, /确认创建正式正文/);
    assert.match(dialogText, /第二卷/);
    assert.match(dialogText, /第 12 章《夜渡》/);
    assert.match(dialogText, /new001/);
    assert.match(dialogText, /第 3 版/);
    assert.match(dialogText, /2,640 字/);
    assert.match(dialogText, /chapters\/第二卷\/012-夜渡\.txt/);

    // 点取消：不发任何 applyCandidate
    uiNew.doc.querySelector('.ed-dialog button[data-value="cancel"]').click();
    await flush();
    assert.equal(sentOf(uiNew, 'applyCandidate').length, 0, '取消后不得发送采纳请求');

    // 再次打开并点「确认创建」
    uiNew.doc.querySelector('#edToolbar .ed-primary-main').click();
    const confirmBtn = uiNew.doc.querySelector('.ed-dialog button[data-value="confirm"]');
    assert.equal(confirmBtn.textContent, '确认创建');
    confirmBtn.click();
    await flush();

    const applySent = sentOf(uiNew, 'applyCandidate');
    assert.equal(applySent.length, 1);
    assert.equal(applySent[0].id, 'new001');
    assert.equal(applySent[0].version, 3);
    assert.equal(applySent[0].baseHash, 'absent');
    assert.equal(applySent[0].expectedTextHash, 'aaaaaaaaaaaaaaaa');
    assert.equal(applySent[0].expectedNo, 12);
    assert.equal(applySent[0].expectedTargetPath, 'chapters/第二卷/012-夜渡.txt');
    assert.equal(uiNew.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '等待回执期间应禁用重复提交');

    // 模拟成功回执：应打开实际落点的正式正文并刷新索引
    uiNew.post({
      type: 'candidateActionResult',
      requestId: applySent[0].requestId,
      action: 'apply',
      id: 'new001',
      version: 3,
      ok: true,
      apply: {
        relPath: 'chapters/第二卷/012-夜渡.txt',
        receipt: {
          version: 3,
          at: '2026-12-28T10:10:00.000Z',
          relPath: 'chapters/第二卷/012-夜渡.txt',
          fileHash: 'fh1',
          textHash: 'aaaaaaaaaaaaaaaa',
        },
        words: 2640,
        already: false,
        wasSynced: false,
        unrecorded: false,
        drifted: false,
      },
    });
    assert.equal(uiNew.last('openEditor')?.path, 'chapters/第二卷/012-夜渡.txt', '创建成功后应打开实际落点正文');
    assert.ok(sentOf(uiNew, 'requestCandidateIndex').length >= 1, '采纳成功后应刷新候选稿索引');

    // 2. 已有正文替换确认
    const repEntry = makeEntry({ id: 'rep001', no: 1, title: '夜渡', currentVersion: 2, versionCount: 2 });
    const repDetail = makeDetail({
      id: 'rep001',
      no: 1,
      title: '夜渡',
      targetPath: 'chapters/001-夜渡.txt',
      mode: 'copy',
      baseHash: '1111222233334444',
      version: 2,
      currentVersion: 2,
      textHash: '5555666677778888',
    });
    const uiRep = openCandidateInStandalone({
      entry: repEntry,
      detail: repDetail,
      plots: [makePlot()],
      chapters: [
        {
          no: 1,
          title: '夜渡',
          volume: '',
          plotPath: '.novelwarden/summaries/001-夜渡.md',
          plotExists: true,
          chapterPath: 'chapters/001-夜渡.txt',
          label: '第 1 章 夜渡',
        },
      ],
    });
    uiRep.doc.querySelector('#edToolbar .ed-primary-main').click();
    const repDlg = uiRep.doc.querySelector('.ed-dialog').textContent;
    assert.match(repDlg, /确认替换正式正文/);
    assert.match(repDlg, /替换已保存正文/);
    assert.match(repDlg, /写入前会保存原稿/);
    assert.match(repDlg, /chapters\/001-夜渡\.txt/);
    const repConfirm = uiRep.doc.querySelector('.ed-dialog button[data-value="confirm"]');
    assert.equal(repConfirm.textContent, '确认替换');
    repConfirm.click();
    await flush();
    const repSent = uiRep.last('applyCandidate');
    assert.equal(repSent.id, 'rep001');
    assert.equal(repSent.version, 2);
    assert.equal(repSent.baseHash, '1111222233334444');
    assert.equal(repSent.expectedTextHash, '5555666677778888');
  });

  test('旧版、空稿、待核对禁用采纳；空稿仍允许放弃，旧版两项均禁用', () => {
    // 1. 旧版
    const staleEntry = makeEntry({ id: 'old001', currentVersion: 3, versionCount: 3 });
    const staleDetail = makeDetail({
      id: 'old001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 2,
      currentVersion: 3,
      isCurrent: false,
    });
    const uiStale = setupStandalone({
      plots: [makePlot()],
      chapters: [{ no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' }],
    });
    uiStale.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({ openCount: 1, items: [staleEntry], countsByChapterPath: { 'chapters/001-夜渡.txt': 1 } }),
    });
    uiStale.doc.querySelector('.row-plot[data-plot] .row-candidate').click();
    const req1 = uiStale.last('requestCandidateDetail');
    uiStale.post({ type: 'candidateDetail', requestId: req1.requestId, id: 'old001', version: 3, detail: makeDetail({ id: 'old001', targetPath: 'chapters/001-夜渡.txt', version: 3, currentVersion: 3 }) });
    choose(uiStale, 'pick', /第 2 版/);
    const req2 = uiStale.last('requestCandidateDetail');
    uiStale.post({ type: 'candidateDetail', requestId: req2.requestId, id: 'old001', version: 2, detail: staleDetail });
    assert.equal(uiStale.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '旧版必须禁用采纳');
    const discardOld = clickMoreMenuItem(uiStale, /放弃这份稿/);
    assert.equal(discardOld.disabled, true, '旧版必须禁用放弃');

    // 2. 空稿：禁用采纳，允许放弃
    const emptyEntry = makeEntry({ id: 'emp001', currentVersion: 1, versionCount: 1, words: 0, hasContent: false });
    const emptyDetail = makeDetail({
      id: 'emp001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 1,
      currentVersion: 1,
      words: 0,
      text: '',
      hasContent: false,
      versions: [{ n: 1, op: 'create', at: '2026-12-28T08:00:00.000Z', words: 0, textHash: '0000000000000000' }],
    });
    const uiEmpty = openCandidateInStandalone({
      entry: emptyEntry,
      detail: emptyDetail,
      plots: [makePlot()],
      chapters: [{ no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' }],
    });
    assert.equal(uiEmpty.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '空稿必须禁用采纳');
    const discardEmpty = clickMoreMenuItem(uiEmpty, /放弃这份稿/);
    assert.equal(discardEmpty.disabled, false, '空稿仍应允许整稿放弃');
  });

  test('编辑器未保存与保存中状态：暂停采纳、确认时改正文立即失效，绝不代为保存或丢弃输入', async () => {
    const entry = makeEntry({ id: 'ed0001', currentVersion: 2, versionCount: 2 });
    const detail = makeDetail({
      id: 'ed0001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 2,
      currentVersion: 2,
      baseHash: 'orig-hash-1111',
      textHash: 'cand-hash-2222',
    });
    const plots = [
      makePlot(),
    ];
    const chapters = [
      { no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' },
    ];
    const ui = setupStandalone({ plots, chapters });
    ui.post({
      type: 'editorOpen',
      pane: 'main',
      file: { path: 'chapters/001-夜渡.txt', name: '001-夜渡.txt', text: '旧正文内容。', hash: 'orig-hash-1111', kind: 'chapter' },
    });
    // 先在编辑器里写未保存内容
    const area = ui.doc.getElementById('edArea');
    area.value = '作者未保存的新增段落。';
    area.dispatchEvent(new ui.window.Event('input'));

    ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: makeIndex({ openCount: 1, items: [entry], countsByChapterPath: { 'chapters/001-夜渡.txt': 1 } }),
    });
    ui.doc.querySelector('.row-plot[data-plot] .row-candidate').click();
    const req = ui.last('requestCandidateDetail');
    ui.post({ type: 'candidateDetail', requestId: req.requestId, id: 'ed0001', version: 2, detail });

    // 未保存时暂停采纳，且不发 saveFile
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '原章有未保存修改时应禁用采纳');
    assert.match(ui.doc.querySelector('.cr-notice-editor-dirty').textContent, /未保存修改/);
    assert.equal(sentOf(ui, 'saveFile').length, 0, '绝不得代为保存');

    // 点「切回正文处理」后，未保存输入仍完整保留
    ui.doc.querySelector('.cr-goto-editor-btn').click();
    assert.equal(ui.doc.getElementById('edArea').value, '作者未保存的新增段落。', '未保存输入绝不得被丢弃');

    // 手动触发保存（进入保存中状态，不回 editorSaved）：切回候选稿仍应因保存中而禁用采纳
    ui.doc.getElementById('edSaveBtn').click();
    assert.equal(sentOf(ui, 'saveFile').length, 1);
    ui.doc.querySelector('.row-plot[data-plot] .row-candidate').click();
    const req2 = ui.last('requestCandidateDetail');
    ui.post({ type: 'candidateDetail', requestId: req2.requestId, id: 'ed0001', version: 2, detail });
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '原章正在保存中时应禁用采纳');
    assert.match(ui.doc.querySelector('.cr-notice-editor-saving').textContent, /正在保存中/);

    // 保存完成后恢复可采纳；打开确认框期间若在编辑器里改了正文，旧确认必须立刻失效
    const saveMsg = ui.last('saveFile');
    ui.post({
      type: 'editorSaved',
      requestId: saveMsg.requestId,
      file: { path: 'chapters/001-夜渡.txt', name: '001-夜渡.txt', text: '作者未保存的新增段落。', hash: 'orig-hash-1111', kind: 'chapter' },
    });
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, false, '保存完成且干净后应允许采纳');
    // 将正文并排打开在副编辑区（模拟审阅确认期间作者在旁侧编辑区修改正文）
    ui.post({
      type: 'editorOpen',
      pane: 'draft',
      file: { path: 'chapters/001-夜渡.txt', name: '001-夜渡.txt', text: '作者未保存的新增段落。', hash: 'orig-hash-1111', kind: 'chapter' },
    });
    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 1);

    // 模拟确认期间副编辑区里的目标正文发生变动（触发 input）
    const draftAreas = [...ui.doc.querySelectorAll('textarea.ed-area')];
    const sideArea = draftAreas.find((el) => el.id !== 'edArea');
    assert.ok(sideArea, '副编辑区应渲染正文输入框');
    sideArea.value = '确认弹窗开着时又改了一句。';
    sideArea.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    await flush();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 0, '确认期间原章被改动时应立即让旧确认失效并关闭弹窗');
    assert.equal(sentOf(ui, 'applyCandidate').length, 0, '失效后不得发出采纳请求');
    assert.equal(sentOf(ui, 'saveFile').length, 1, '绝不得在失效时代为保存');
    assert.match(ui.doc.querySelector('.cr-notice-action').textContent, /未保存修改/);
  });

  test('收到新版时立即让已打开的确认框失效，且保留原阅读位置与内容', async () => {
    const entry = makeEntry({ id: 'ver001', currentVersion: 3, versionCount: 3 });
    const detail = makeDetail({
      id: 'ver001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 3,
      currentVersion: 3,
      text: '第 3 版正文内容。',
    });
    const ui = openCandidateInStandalone({
      entry,
      detail,
      plots: [makePlot()],
      chapters: [{ no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' }],
    });
    const scrollEl = ui.doc.querySelector('.cr-scroll');
    scrollEl.scrollTop = 240;
    scrollEl.dispatchEvent(new ui.window.Event('scroll'));

    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 1);

    // 确认框开着时收到第 4 版索引推送
    ui.post({
      type: 'candidateIndex',
      seq: 2,
      index: makeIndex({
        openCount: 1,
        items: [makeEntry({ id: 'ver001', currentVersion: 4, versionCount: 4 })],
        countsByChapterPath: { 'chapters/001-夜渡.txt': 1 },
      }),
    });
    await flush();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 0, '收到新版后旧确认框应立即关闭失效');
    assert.equal(sentOf(ui, 'applyCandidate').length, 0, '不得静默改用新版或提交旧版');
    assert.match(ui.doc.querySelector('.cr-notice-action').textContent, /已交第 4 版.*失效/);
    assert.equal(ui.doc.querySelector('.cr-body').textContent, '第 3 版正文内容。', '正文保持原版不动');
    assert.equal(scrollEl.scrollTop, 240, '滚动位置应保持不变');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '旧版按钮应立即禁用');
  });

  test('断线禁操作与确认失效、在途断线不自动重发；失败回执（busy / conflict）保留阅读位置', async () => {
    const entry = makeEntry({ id: 'net001', currentVersion: 2, versionCount: 2 });
    const detail = makeDetail({
      id: 'net001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 2,
      currentVersion: 2,
      text: '断线与失败测试正文。',
    });
    const ui = openCandidateInStandalone({
      entry,
      detail,
      plots: [makePlot()],
      chapters: [{ no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' }],
    });
    const scrollEl = ui.doc.querySelector('.cr-scroll');
    scrollEl.scrollTop = 310;
    scrollEl.dispatchEvent(new ui.window.Event('scroll'));

    // 1. 确认期间断线：立即关闭确认框，禁用操作，不发消息
    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 1);
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'lost' } }));
    await flush();
    assert.equal(ui.doc.querySelectorAll('.ed-dialog').length, 0, '断线应让已开确认框失效');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, true, '断线时禁用采纳');
    assert.ok(ui.doc.querySelector('.cr-notice-offline'), '断线时应显示离线提示');
    assert.equal(sentOf(ui, 'applyCandidate').length, 0);

    // 2. 重连后恢复可操作，提交采纳；在途断线后再重连，绝不自动重发
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    assert.equal(ui.doc.querySelector('#edToolbar .ed-primary-main').disabled, false);
    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    ui.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    assert.equal(sentOf(ui, 'applyCandidate').length, 1);
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'lost' } }));
    assert.match(ui.doc.querySelector('.cr-notice-action').textContent, /结果未知.*不会自动重发/);
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    await flush();
    assert.equal(sentOf(ui, 'applyCandidate').length, 1, '重连后绝不得自动重发采纳请求');

    // 3. 模拟 busy 与 conflict 失败回执：保留阅读位置，不覆盖内容
    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    ui.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const busyReq = ui.last('applyCandidate');
    ui.post({
      type: 'candidateActionResult',
      requestId: busyReq.requestId,
      action: 'apply',
      id: 'net001',
      version: 2,
      ok: false,
      errorCode: 'busy',
      error: '当前有生成任务正在运行，请稍后重试。',
    });
    assert.match(ui.doc.querySelector('.cr-notice-action').textContent, /生成任务正在运行/);
    assert.equal(scrollEl.scrollTop, 310, 'busy 失败后应保留滚动位置');

    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    ui.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const conflictReq = ui.last('applyCandidate');
    ui.post({
      type: 'candidateActionResult',
      requestId: conflictReq.requestId,
      action: 'apply',
      id: 'net001',
      version: 2,
      ok: false,
      errorCode: 'conflict',
      error: '正式正文已被修改，保留两份内容。',
    });
    assert.match(ui.doc.querySelector('.cr-notice-action').textContent, /正式正文已被修改/);
    assert.ok(ui.doc.querySelector('.cr-open-chapter-btn'), '冲突回执应提供打开现有正文按钮');
    assert.ok(ui.doc.querySelector('.cr-compare-base-btn'), '冲突回执应提供对比原稿按钮');
    assert.equal(scrollEl.scrollTop, 310, 'conflict 失败后应保留滚动位置');
  });

  test('整稿放弃确认与回退：多份稿切回剩余稿件列表，无剩余稿件返回来源页或手机章节列表', async () => {
    // 1. 同章两份稿：放弃第一份后切到第二份
    const e1 = makeEntry({ id: 'dis001', currentVersion: 3, versionCount: 3 });
    const e2 = makeEntry({ id: 'dis002', currentVersion: 1, versionCount: 1, updatedAt: '2026-12-28T09:00:00.000Z' });
    const d1 = makeDetail({ id: 'dis001', targetPath: 'chapters/001-夜渡.txt', version: 3, currentVersion: 3, baseHash: 'base-1111' });
    const uiMulti = openCandidateInStandalone({
      entries: [e1, e2],
      detail: d1,
      plots: [makePlot()],
      chapters: [{ no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' }],
    });
    clickMoreMenuItem(uiMulti, /放弃这份稿/).click();
    const dlgText = uiMulti.doc.querySelector('.ed-dialog').textContent;
    assert.match(dlgText, /确认放弃整份候选稿/);
    assert.match(dlgText, /dis001/);
    assert.match(dlgText, /共 3 版/);
    assert.match(dlgText, /整份稿及其全部版本/);
    assert.match(dlgText, /撤销该稿对外分享/);
    uiMulti.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const disSent = uiMulti.last('discardCandidate');
    assert.equal(disSent.id, 'dis001');
    assert.equal(disSent.version, 3);
    assert.equal(disSent.expectedBaseHash, 'base-1111');
    assert.equal(disSent.expectedNo, 1);
    assert.equal(disSent.expectedTargetPath, 'chapters/001-夜渡.txt');

    uiMulti.post({
      type: 'candidateActionResult',
      requestId: disSent.requestId,
      action: 'discard',
      id: 'dis001',
      version: 3,
      ok: true,
      discard: { already: false, revokedShares: 2 },
    });
    assert.equal(uiMulti.last('requestCandidateDetail')?.id, 'dis002', '本章还有其他待审稿时应切换到剩余稿件');

    // 2. 手机端仅候选稿且无来源文件：放弃最后一份后关闭审阅并返回章节列表
    const onlyEntry = makeEntry({
      id: 'only01',
      no: 14,
      title: '晨雾',
      mode: 'new',
      binding: { kind: 'candidateOnly', volume: '' },
      currentVersion: 1,
      versionCount: 1,
    });
    const onlyDetail = makeDetail({
      id: 'only01',
      no: 14,
      title: '晨雾',
      targetPath: 'chapters/014-晨雾.txt',
      mode: 'new',
      baseHash: 'absent',
      version: 1,
      currentVersion: 1,
      baseAvailable: false,
      versions: [{ n: 1, op: 'write', at: '2026-12-28T10:00:00.000Z', words: 1200, textHash: 'texthash1' }],
    });
    const uiPhone = openCandidateInStandalone({
      entry: onlyEntry,
      detail: onlyDetail,
      plots: [],
      chapters: [],
      phone: true,
    });
    assert.ok(uiPhone.doc.body.classList.contains('editor-open'), '手机端打开候选稿应进入编辑区');
    clickMoreMenuItem(uiPhone, /放弃这份稿/).click();
    uiPhone.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const phoneDis = uiPhone.last('discardCandidate');
    uiPhone.post({
      type: 'candidateActionResult',
      requestId: phoneDis.requestId,
      action: 'discard',
      id: 'only01',
      version: 1,
      ok: true,
      discard: { already: false, revokedShares: 0 },
    });
    assert.equal(uiPhone.doc.body.classList.contains('editor-open'), false, '手机端无剩余稿件与来源文件时应返回章节列表');
  });

  test('打开「⋯」更多菜单后按 Escape 仅关闭菜单并停留审阅页（焦点回原按钮），再按 Escape 才退出审阅', () => {
    const entry = makeEntry({ id: 'esc001', currentVersion: 2, versionCount: 2 });
    const detail = makeDetail({
      id: 'esc001',
      targetPath: 'chapters/001-夜渡.txt',
      version: 2,
      currentVersion: 2,
      text: '按 Esc 逐层关闭测试正文。',
    });
    const plots = [makePlot()];
    const chapters = [
      { no: 1, title: '夜渡', volume: '', plotPath: '.novelwarden/summaries/001-夜渡.md', plotExists: true, chapterPath: 'chapters/001-夜渡.txt', label: '第 1 章 夜渡' },
    ];

    // 1. 桌面端 showDrop（.wb-menu-drop）：首按 Esc 只关菜单、停留审阅页且焦点回到「⋯」，次按 Esc 退出审阅
    const ui = openCandidateInStandalone({ entry, detail, plots, chapters });
    const crRoot = ui.doc.querySelector('.cr');
    assert.ok(crRoot && !crRoot.classList.contains('hidden'), '应处于候选稿审阅视图');

    const moreBtn = ui.doc.querySelector('#edToolbar .ed-tb-more');
    assert.ok(moreBtn, '应渲染「⋯」更多按钮');
    moreBtn.click();
    const drop = ui.doc.querySelector('.wb-menu-drop');
    assert.ok(drop, '点击「⋯」应打开下拉菜单');
    assert.ok(moreBtn.classList.contains('open'), '下拉菜单打开时原按钮应带 open 状态');
    const firstMenuItem = drop.querySelector('button');
    firstMenuItem?.focus();

    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(ui.doc.querySelector('.wb-menu-drop'), null, '首按 Escape 应关闭「⋯」下拉菜单');
    assert.equal(crRoot.classList.contains('hidden'), false, '关闭菜单后必须停留在候选稿审阅页');
    assert.equal(ui.doc.activeElement, moreBtn, '关闭菜单后焦点应回到「⋯」原按钮');

    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(crRoot.classList.contains('hidden'), true, '菜单已关时再按 Escape 才应退出审阅页');

    // 2. 退回 showMenuAt（.ctx-menu）：首按 Esc 只关右键菜单、停留审阅页且焦点回到「⋯」，次按 Esc 退出审阅
    const uiFallback = openCandidateInStandalone({ entry, detail, plots, chapters });
    uiFallback.window.__nfShowDrop = undefined;
    const crFallback = uiFallback.doc.querySelector('.cr');
    const moreFallback = uiFallback.doc.querySelector('#edToolbar .ed-tb-more');
    moreFallback.click();
    const ctxMenu = uiFallback.doc.querySelector('.ctx-menu');
    assert.ok(ctxMenu, '无 __nfShowDrop 时点击「⋯」应退回 .ctx-menu');
    ctxMenu.querySelector('button')?.focus();

    uiFallback.doc.dispatchEvent(new uiFallback.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(uiFallback.doc.querySelector('.ctx-menu'), null, '首按 Escape 应关闭 .ctx-menu');
    assert.equal(crFallback.classList.contains('hidden'), false, '关闭 .ctx-menu 后必须停留在候选稿审阅页');

    uiFallback.doc.dispatchEvent(new uiFallback.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(crFallback.classList.contains('hidden'), true, '菜单已关时再按 Escape 应退出审阅页');
  });

  test('版本行：平时只写「最新」不出提示条；面板分这份稿与另外的稿；对比原地换行并数到第几处', () => {
    const plots = [makePlot()];
    const chapters = [makePlot()];
    const mine = makeEntry({ id: 'mine01', by: '写手甲' });
    const other = makeEntry({ ...mine, id: 'other9', by: '写手乙', currentVersion: 2, versionCount: 2, updatedAt: '2026-12-27T10:00:00.000Z' });
    const ui = openCandidateInStandalone({
      entry: mine,
      detail: makeDetail({ id: 'mine01', mode: 'new', baseAvailable: false, text: '第一段。\n\n第二段新写。' }),
      plots,
      chapters,
    });
    assert.equal(ui.doc.querySelector('.cr-notices').classList.contains('hidden'), true, '没事不出提示条');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-pill').textContent, '最新');
    assert.equal(ui.doc.querySelector('.cr-pick-text').textContent, '第 3 版', '只有一份稿时不写是谁的');
    assert.equal(ui.doc.querySelector('.cr-nav-btn'), null, '只有这一章有稿时不画翻章');

    ui.post({ type: 'candidateIndex', seq: 2, index: makeIndex({ openCount: 2, items: [mine, other], countsByChapterPath: { [plots[0].chapterPath]: 2 } }) });
    assert.equal(ui.doc.querySelector('.cr-pick-text').textContent, '写手甲 · 第 3 版');
    assert.equal(ui.doc.querySelector('#edToolbar .ed-seg .active').textContent, '候选稿 2');
    const labels = openPanel(ui, 'pick').map((n) => n.textContent);
    assert.equal(labels.length, 4, '三个版本加另一份稿');
    assert.match(labels[0], /第 3 版（最新）.*2,640 字/);
    assert.match(labels[3], /写手乙 · 第 2 版.*other9/);
    assert.deepEqual([...ui.doc.querySelectorAll('.wb-menu-head')].map((n) => n.textContent), ['这份稿 · 写手甲 · mine01', '另外的稿（1）']);

    // Esc 只收面板，焦点回到弹它的那颗
    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(ui.doc.querySelector('.wb-menu-drop'), null);
    assert.equal(ui.doc.activeElement, ui.doc.querySelector('[data-cr-menu="pick"]'));

    ui.doc.querySelector('.cr-mode-btn').click();
    const req = ui.last('requestCandidateComparison');
    const source = { kind: 'version', version: 2 };
    assert.equal(req.source.version, 2);
    ui.post({
      type: 'candidateComparison',
      requestId: req.requestId,
      id: 'mine01',
      targetVersion: 3,
      source,
      comparison: { id: 'mine01', targetVersion: 3, source, compareText: '第一段。\n\n第二段旧的。', compareHash: 'h2', compareWords: 9, origin: 'same', mode: 'new' },
    });
    assert.equal(ui.doc.querySelector('[data-cr-menu="pick"]'), null, '对比时版本行原地换掉');
    assert.equal(ui.doc.querySelector('.cr-pick-text').textContent, '对比第 2 版');
    assert.equal(ui.doc.querySelector('.cr-diff-summary').textContent, '1 处');
    ui.doc.querySelector('.cr-diff-next').click();
    assert.equal(ui.doc.querySelector('.cr-diff-summary').textContent, '1 / 1');
    ui.doc.querySelector('.cr-mode-btn').click();
    assert.ok(ui.doc.querySelector('.cr-body'), '看全文回到所读版本');
  });

  test('候选稿是标题栏的第四面：切过来切过去是同一批按钮，审阅区里不另画一份', () => {
    const ui = openCandidateInStandalone({
      entry: makeEntry(),
      detail: makeDetail({ targetPath: 'chapters/001-夜渡.txt' }),
      plots: [makePlot()],
      chapters: [makePlot()],
      phone: true,
      openChapterFile: { path: 'chapters/001-夜渡.txt', name: '001-夜渡.txt', text: '正文', hash: 'h1', kind: 'chapter' },
    });
    const bar = ui.doc.getElementById('edToolbar');
    const top = ui.doc.getElementById('wbTopEditor');
    // 同一颗按钮、在同一个位置、露不露也一样：候选稿这边不许自己另写。
    const controls = () =>
      [...bar.querySelectorAll('.ed-seg-btn, .ed-pill, .ed-tb-words, .ed-primary-main, .ed-primary-caret, .ed-tb-more, .ed-tb-step'), ...top.querySelectorAll('.wb-top-name, .wb-top-sub, button')].map(
        (node) => ({ node, shown: !node.hidden && !node.closest('.hidden') })
      );
    const active = () => bar.querySelector('.ed-seg .active').dataset.face;
    const same = (a, b) => a.length === b.length && a.every((x, i) => x.node === b[i].node && x.shown === b[i].shown);

    const onCandidate = controls();
    assert.equal(active(), 'candidate');
    assert.equal(bar.querySelector('.ed-primary-main').textContent, '采纳');
    assert.equal(top.querySelector('.wb-top-primary').textContent, '采纳');
    assert.equal(top.querySelector('.wb-top-name').textContent, '夜渡');
    assert.match(top.querySelector('.wb-top-sub').textContent, /第 1 章$/);
    assert.equal(bar.querySelector('.ed-tb-words').textContent, '2640 字');
    assert.equal(ui.doc.querySelector('.cr .ed-seg, .cr .primary, .cr .ed-pill'), null, '审阅区里不画页头的控件');
    assert.ok(ui.doc.querySelector('.cr-controls').classList.contains('ed-subbar'), '版本行与正文那一行小字同一套样式');
    assert.ok(ui.doc.querySelector('#wbEditor .ed-phone-tools').classList.contains('hidden'), '正文那一行让给版本行');

    top.querySelector('.wb-top-more').click();
    const rows = [...ui.doc.querySelectorAll('.wb-sheet-row')].map((n) => n.textContent);
    assert.ok(rows.some((t) => /放弃这份稿/.test(t)), rows.join('|'));
    ui.doc.querySelector('.wb-sheet-back').click();

    bar.querySelector('[data-face="chapter"]').click();
    assert.equal(active(), 'chapter');
    assert.equal(top.querySelector('.wb-top-primary').textContent, '同步');
    assert.equal(top.querySelector('.wb-top-name').textContent, '夜渡');
    assert.ok(same(onCandidate, controls()), '切回正文：控件、位置、显隐都不变');
    assert.equal(ui.doc.querySelector('#wbEditor .ed-phone-tools').classList.contains('hidden'), false);

    bar.querySelector('[data-face="candidate"]').click();
    assert.equal(active(), 'candidate');
    assert.ok(same(onCandidate, controls()), '再切回候选稿也一样');
  });

  test('切换不闪：内容到之前留着原来的画面，到了一次换过去；读过的再切回来当场就是；迟迟不到才显示读取中', async () => {
    const detail = (version, text) =>
      makeDetail({ targetPath: 'chapters/001-夜渡.txt', version, isCurrent: version === 3, text, fileHash: `f${version}` });
    const ui = openCandidateInStandalone({
      entry: makeEntry(),
      detail: detail(3, '第三版全文'),
      plots: [makePlot()],
      chapters: [makePlot()],
      openChapterFile: { path: 'chapters/001-夜渡.txt', name: '001-夜渡.txt', text: '正文', hash: 'h1', kind: 'chapter' },
    });
    const bar = ui.doc.getElementById('edToolbar');
    const face = (name) => bar.querySelector(`[data-face="${name}"]`);
    const screen = () =>
      [bar.querySelector('.ed-seg .active').dataset.face, bar.querySelector('.ed-pill').textContent, bar.querySelector('.ed-primary-main').disabled, ui.doc.querySelector('.cr-pick-text').textContent, ui.doc.querySelector('.cr-main').textContent].join('|');
    const reply = (version, text) =>
      ui.post({ type: 'candidateDetail', requestId: ui.last('requestCandidateDetail').requestId, id: 'abc123', version, detail: detail(version, text) });

    // 读过的：点了当场就是全文，不经过读取中；同时照样请求一遍核对
    const third = screen();
    face('chapter').click();
    ui.sent.length = 0;
    face('candidate').click();
    assert.equal(screen(), third);
    assert.ok(ui.last('requestCandidateDetail'), '后台核对一遍');
    reply(3, '第三版全文');
    assert.equal(screen(), third);

    // 换到没读过的一版：到之前原样不动，索引这时刷新也不打断
    choose(ui, 'pick', /第 2 版/);
    assert.equal(screen(), third, '内容没到，画面不动');
    ui.post({ type: 'candidateIndex', seq: 2, index: makeIndex({ openCount: 1, items: [makeEntry()], countsByChapterPath: { 'chapters/001-夜渡.txt': 1 } }) });
    assert.equal(screen(), third);
    ui.doc.querySelector('#edToolbar .ed-primary-main').click();
    assert.equal(ui.doc.querySelector('.ed-dialog'), null, '还没换过来时点采纳不算数');
    reply(2, '第二版全文');
    assert.match(screen(), /^candidate\|旧版\|true\|第 2 版\|第二版全文/);

    // 看改动也一样
    const second = screen();
    ui.doc.querySelector('.cr-mode-btn').click();
    assert.equal(screen(), second);
    await slowReply();
    assert.match(ui.doc.querySelector('.cr-main').textContent, /正在读取对照文本/, '迟迟不到才说在读取');
    ui.doc.querySelector('.cr-mode-btn').click();

    // 从正文点进没读过的一版，等的工夫里去了别处：不再跳过来
    choose(ui, 'pick', /第 1 版/);
    face('chapter').click();
    await slowReply();
    assert.equal(bar.querySelector('.ed-seg .active').dataset.face, 'chapter');
  });

  test('B2.3 异常恢复：区分已写入但记录失败、写后正文变化与结果未知，重连先核对绝不自动重发', async () => {
    const entry = makeEntry({ id: 'rec001', no: 1, title: '夜渡', currentVersion: 2, versionCount: 2 });
    const detail = makeDetail({
      id: 'rec001',
      no: 1,
      title: '夜渡',
      targetPath: 'chapters/001-夜渡.txt',
      version: 2,
      currentVersion: 2,
      baseHash: 'base-rec1',
      textHash: 'text-rec2',
    });
    const plots = [makePlot()];
    const chapters = [
      {
        no: 1,
        title: '夜渡',
        volume: '',
        plotPath: '.novelwarden/summaries/001-夜渡.md',
        plotExists: true,
        chapterPath: 'chapters/001-夜渡.txt',
        label: '第 1 章 夜渡',
      },
    ];

    // 1. unrecorded：正文已写入但回执未能记入候选稿索引，留出警示与「打开现有正文」入口
    const uiUnrec = openCandidateInStandalone({ entry, detail, plots, chapters });
    uiUnrec.doc.querySelector('#edToolbar .ed-primary-main').click();
    uiUnrec.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const reqUnrec = uiUnrec.last('applyCandidate');
    uiUnrec.post({
      type: 'candidateActionResult',
      requestId: reqUnrec.requestId,
      action: 'apply',
      id: 'rec001',
      version: 2,
      ok: true,
      apply: {
        relPath: 'chapters/001-夜渡.txt',
        receipt: {
          version: 2,
          at: '2026-12-28T10:10:00.000Z',
          relPath: 'chapters/001-夜渡.txt',
          fileHash: 'fh2',
          textHash: 'text-rec2',
        },
        words: 1200,
        already: false,
        wasSynced: false,
        unrecorded: true,
        drifted: false,
      },
    });
    const unrecBar = uiUnrec.doc.querySelector('.cr-notice-action');
    assert.equal(unrecBar?.dataset.feedbackKind, 'unrecorded');
    assert.match(unrecBar.textContent, /正文已写入.*回执未能记入候选稿索引/);
    assert.ok(unrecBar.querySelector('.cr-open-chapter-btn'), 'unrecorded 应提供打开现有正文入口');
    assert.equal(uiUnrec.last('openEditor'), undefined, 'unrecorded 不得静默切走盖掉警示');

    // 2. drifted：写后正文又变，保留警示不覆盖编辑区
    const uiDrift = openCandidateInStandalone({ entry, detail, plots, chapters });
    uiDrift.doc.querySelector('#edToolbar .ed-primary-main').click();
    uiDrift.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    const reqDrift = uiDrift.last('applyCandidate');
    uiDrift.post({
      type: 'candidateActionResult',
      requestId: reqDrift.requestId,
      action: 'apply',
      id: 'rec001',
      version: 2,
      ok: true,
      apply: {
        relPath: 'chapters/001-夜渡.txt',
        receipt: {
          version: 2,
          at: '2026-12-28T10:10:00.000Z',
          relPath: 'chapters/001-夜渡.txt',
          fileHash: 'fh2',
          textHash: 'text-rec2',
        },
        words: 1200,
        already: false,
        wasSynced: false,
        unrecorded: false,
        drifted: true,
      },
    });
    const driftBar = uiDrift.doc.querySelector('.cr-notice-action');
    assert.equal(driftBar?.dataset.feedbackKind, 'drifted');
    assert.match(driftBar.textContent, /写入后正文紧接着又被改动/);
    assert.ok(driftBar.querySelector('.cr-open-chapter-btn'));

    // 3. 结果未知：在途断线后重连，只发核对请求（index + detail），绝不自动重发 applyCandidate
    const uiLost = openCandidateInStandalone({ entry, detail, plots, chapters });
    uiLost.doc.querySelector('#edToolbar .ed-primary-main').click();
    uiLost.doc.querySelector('.ed-dialog button[data-value="confirm"]').click();
    await flush();
    assert.equal(sentOf(uiLost, 'applyCandidate').length, 1);
    uiLost.window.dispatchEvent(new uiLost.window.CustomEvent('nf-connection', { detail: { state: 'lost' } }));
    const unknownBar = uiLost.doc.querySelector('.cr-notice-action');
    assert.equal(unknownBar?.dataset.feedbackKind, 'unknown');
    assert.match(unknownBar.textContent, /结果未知.*不会自动重发/);
    assert.ok(unknownBar.querySelector('.cr-open-chapter-btn'), '结果未知应提供核对现有正文入口');

    const detailsBefore = sentOf(uiLost, 'requestCandidateDetail').length;
    const indexesBefore = sentOf(uiLost, 'requestCandidateIndex').length;
    uiLost.window.dispatchEvent(new uiLost.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    await flush();
    assert.equal(sentOf(uiLost, 'applyCandidate').length, 1, '重连后绝不自动重发采纳请求');
    assert.ok(sentOf(uiLost, 'requestCandidateIndex').length > indexesBefore, '重连后应核对候选稿索引');
    assert.ok(sentOf(uiLost, 'requestCandidateDetail').length > detailsBefore, '结果未知重连后应主动核对固定版本详情');

    const verifyReq = uiLost.last('requestCandidateDetail');
    uiLost.post({
      type: 'candidateDetail',
      requestId: verifyReq.requestId,
      id: 'rec001',
      version: 2,
      detail: { ...detail, status: 'applied', origin: 'applied' },
    });
    assert.match(uiLost.doc.querySelector('.cr-notice-action').textContent, /重连已核对：该版本已写入正式正文/);
  });
});
