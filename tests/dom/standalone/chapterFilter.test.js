/**
 * GH-8 章节列表组合筛选回归测试（按卷、章号或标题、同步状态组合筛选）。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 组合筛选 | 卷（含未分卷）、章号/标题（含补零与第N章、大小写不敏感）、状态（未写正文/待同步/已同步）可任意组合；无卷时隐藏卷下拉；不发后端消息 |
 * | 卷折叠与列表位置恢复 | 筛选强制展开命中卷但不改 foldedVolumes；无匹配显示「没有匹配的章节」+「清空筛选」，清空后恢复原卷折叠状态与列表 scrollTop |
 * | 桌面与手机往返保留 | 宽屏切页签、手机打开章节进编辑区再点底栏「章节」返回，筛选条件与匹配结果均保留 |
 * | 保存与同步即时更新 | 推来新树时（正文保存 empty→unsynced、同步完成 unsynced→synced），列表与计数即时更新；归零时切到无匹配并可清空 |
 * | 连续输入与组字保焦 | 连续键入、推树打断与 IME 组字期间，输入框不丢焦点与光标 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree, viewState } = require('../../helpers/dom');

const URL = `http://localhost/?project=${encodeURIComponent('/书/合成测试长篇')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'];
const VIEW = 400;
const ROW = 30;
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makePlot({ no, title, volume, stage, wordCount }) {
  const name = `${String(no).padStart(3, '0')}-${title}`;
  const dir = volume ? `chapters/${volume}` : 'chapters';
  const sumDir = volume ? `.novelwarden/summaries/${volume}` : '.novelwarden/summaries';
  const hasText = stage !== 'empty';
  const chapterPath = hasText ? `${dir}/${name}.md` : '';
  const plotPath = `${sumDir}/${name}.md`;
  return {
    no,
    label: `第 ${no} 章《${title}》`,
    title,
    volume,
    relPath: chapterPath || plotPath,
    plotPath,
    plotExists: true,
    chapterPath,
    wordCount: wordCount ?? (hasText ? 2600 : 0),
    targetWords: 3000,
    stale: stage === 'unsynced',
    stage,
    upstreamStale: false,
    hasDraft: false,
    draftPath: hasText ? `drafts/${name}.md` : '',
    progress: { plot: 1, manuscript: hasText ? 1 : 0, summary: stage === 'synced' ? 1 : 0 },
  };
}

/** 合成多卷长篇工程树：覆盖未分卷 + 第一卷 + 第二卷 + 空卷，以及三种同步状态。 */
function syntheticBook(overrides = {}) {
  const base = sampleTree();
  const plots = overrides.plots ?? [
    makePlot({ no: 1, title: '楔子', volume: '', stage: 'synced', wordCount: 1800 }),
    makePlot({ no: 2, title: '入城', volume: '第一卷', stage: 'synced', wordCount: 3100 }),
    makePlot({ no: 3, title: '夜访北街', volume: '第一卷', stage: 'unsynced', wordCount: 2900 }),
    makePlot({ no: 4, title: '雾港来信', volume: '第一卷', stage: 'empty', wordCount: 0 }),
    makePlot({ no: 5, title: '南下风声', volume: '第二卷', stage: 'synced', wordCount: 3200 }),
    makePlot({ no: 6, title: '北塔密谈', volume: '第二卷', stage: 'unsynced', wordCount: 2700 }),
    makePlot({ no: 7, title: 'North Gate', volume: '第二卷', stage: 'unsynced', wordCount: 2500 }),
    makePlot({ no: 8, title: '霜降前夜', volume: '第二卷', stage: 'empty', wordCount: 0 }),
  ];
  const volumes = overrides.volumes ?? [
    { name: '', relPath: 'chapters', from: 1, to: 1, words: 1800, latest: false },
    { name: '第一卷', relPath: 'chapters/第一卷', from: 2, to: 4, words: 6000, latest: false },
    { name: '第二卷', relPath: 'chapters/第二卷', from: 5, to: 8, words: 8400, latest: false },
    { name: '第三卷', relPath: 'chapters/第三卷', words: 0, latest: true },
  ];
  return {
    ...base,
    plots,
    volumes,
    plotCount: plots.length,
    chapterCount: plots.filter((p) => p.wordCount > 0).length,
    totalWords: plots.reduce((sum, p) => sum + p.wordCount, 0),
    summarizedCount: plots.filter((p) => p.stage === 'synced').length,
    staleCount: plots.filter((p) => p.stage === 'unsynced').length,
    nextChapterNo: 4,
    ...overrides,
  };
}

function wide() {
  const ui = mount({ body: 'standalone', scripts: ['view.js'], shims: SHIMS, url: URL });
  ui.post({ type: 'init', state: viewState() });
  ui.post({ type: 'tab', tab: 'chat' });
  return ui;
}

function phone() {
  const ui = mount({ body: 'standalone', scripts: ['view.js'], shims: [...SHIMS, 'narrow'], url: URL });
  ui.post({ type: 'state', state: viewState() });
  return ui;
}

function fakeLayout(ui) {
  const body = ui.doc.getElementById('projectBody');
  const shown = () => {
    const pane = ui.doc.getElementById('pane-project');
    return pane.classList.contains('active') && !pane.closest('.hidden, [hidden]');
  };
  let offset = 0;
  Object.defineProperty(body, 'clientHeight', { configurable: true, get: () => (shown() ? VIEW : 0) });
  Object.defineProperty(body, 'scrollTop', {
    configurable: true,
    get: () => (shown() ? offset : 0),
    set: (value) => {
      if (shown()) {
        offset = Math.max(0, Number(value) || 0);
      }
    },
  });
  body.getBoundingClientRect = () => ({ top: 0, bottom: VIEW, height: VIEW, left: 0, right: 300, width: 300 });
  ui.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const rows = [...body.querySelectorAll('.project-panel:not([hidden]) .row')];
    const top = rows.indexOf(this) * ROW - body.scrollTop;
    return { top, bottom: top + ROW, height: ROW, left: 0, right: 300, width: 300 };
  };
  return {
    body,
    scroll(top) {
      body.scrollTop = top;
      body.dispatchEvent(new ui.window.Event('scroll'));
    },
  };
}

const plotsGroup = (ui) => ui.doc.querySelector('#projectBody [data-group="plots"]');
const filterBar = (ui) => plotsGroup(ui).querySelector('.chapter-filter');
const volumeSelect = (ui) => filterBar(ui).querySelector('.chapter-filter-volume');
const queryInput = (ui) => filterBar(ui).querySelector('.chapter-filter-input');
const stageBtn = (ui, stage) => filterBar(ui).querySelector(`.chapter-stage-chip[data-stage="${stage}"]`);
const filterCount = (ui) => filterBar(ui).querySelector('.chapter-filter-count').textContent;
const visibleChapters = (ui) =>
  [...plotsGroup(ui).querySelectorAll('.group-body .row-plot[data-plot]')].map((r) => r.querySelector('.row-label').textContent);
const visibleVolumes = (ui) =>
  [...plotsGroup(ui).querySelectorAll('.group-body .row-volume')].map((r) => ({
    relPath: r.dataset.volume,
    caret: r.querySelector('.caret').textContent,
    meta: r.querySelector('.meta').textContent,
    forced: r.classList.contains('row-dir-forced'),
  }));

function selectVolume(ui, label) {
  const sel = volumeSelect(ui);
  const opt = [...sel.options].find((o) => o.textContent === label);
  assert.ok(opt, `找不到卷选项：${label}`);
  sel.value = opt.value;
  sel.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}

function typeQuery(ui, value) {
  const input = queryInput(ui);
  input.focus();
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}

describe('GH-8 章节列表组合筛选', { skip: JSDOM_SKIP }, () => {
  test('卷、章号/标题、同步状态（未写正文/待同步/已同步）可任意组合，纯前端不发消息', () => {
    const ui = wide();
    ui.post({ type: 'project', tree: syntheticBook() });
    const sentBefore = ui.sent.length;

    // 三个状态口径按钮都在
    assert.deepEqual(
      [...filterBar(ui).querySelectorAll('.chapter-stage-chip')].map((b) => b.textContent),
      ['全部', '未写正文', '待同步', '已同步']
    );

    // 1. 单独按卷「第二卷」+ 状态「待同步」
    selectVolume(ui, '第二卷');
    ui.clickEl(stageBtn(ui, 'unsynced'));
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》', '第 7 章《North Gate》']);
    assert.equal(filterCount(ui), '匹配 2 / 8 章');

    // 2. 再叠加标题关键词（大小写不敏感）
    typeQuery(ui, 'north');
    assert.deepEqual(visibleChapters(ui), ['第 7 章《North Gate》']);
    assert.equal(filterCount(ui), '匹配 1 / 8 章');

    // 3. 按补零章号与「第N章」匹配
    typeQuery(ui, '006');
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》']);
    typeQuery(ui, '第6章');
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》']);

    // 4. 切回全部卷 + 未写正文
    ui.clickEl(filterBar(ui).querySelector('.chapter-filter-reset'));
    ui.clickEl(stageBtn(ui, 'empty'));
    assert.deepEqual(visibleChapters(ui), ['第 4 章《雾港来信》', '第 8 章《霜降前夜》']);

    // 5. 切到未分卷 + 已同步
    selectVolume(ui, '未分卷');
    ui.clickEl(stageBtn(ui, 'synced'));
    assert.deepEqual(visibleChapters(ui), ['第 1 章《楔子》']);

    // 纯前端筛选不向后端发任何消息
    assert.equal(ui.sent.length, sentBefore);
  });

  test('无卷工程隐藏卷下拉，按章号/标题与状态仍可组合筛选', () => {
    const ui = wide();
    const flat = syntheticBook({
      volumes: [],
      plots: [
        makePlot({ no: 1, title: '开篇', volume: '', stage: 'synced' }),
        makePlot({ no: 2, title: '变故', volume: '', stage: 'unsynced' }),
        makePlot({ no: 3, title: '计划中', volume: '', stage: 'empty' }),
      ],
    });
    ui.post({ type: 'project', tree: flat });
    assert.ok(volumeSelect(ui).classList.contains('hidden'));
    ui.clickEl(stageBtn(ui, 'unsynced'));
    assert.deepEqual(visibleChapters(ui), ['第 2 章《变故》']);
  });

  test('无匹配时可清空，恢复原卷折叠状态与列表滚动位置', () => {
    const ui = wide();
    ui.post({ type: 'project', tree: syntheticBook() });
    const layout = fakeLayout(ui);

    // 先折起第一卷，再滚到中段
    const vol1 = plotsGroup(ui).querySelector('.row-volume[data-volume="chapters/第一卷"]');
    ui.clickEl(vol1.querySelector('.row-label'));
    assert.equal(visibleVolumes(ui).find((v) => v.relPath === 'chapters/第一卷').caret, '▸');
    layout.scroll(240);
    assert.equal(layout.body.scrollTop, 240);

    // 筛选命中第一卷中的待同步章：第一卷被强制展开，但不改 foldedVolumes
    ui.clickEl(stageBtn(ui, 'unsynced'));
    const v1During = visibleVolumes(ui).find((v) => v.relPath === 'chapters/第一卷');
    assert.equal(v1During.caret, '▾');
    assert.equal(v1During.forced, true);
    assert.equal(v1During.meta, '匹配 1 章');

    // 筛选中点强制展开的卷不折叠，右键也没有折叠/展开项
    const forcedRow = plotsGroup(ui).querySelector('.row-volume[data-volume="chapters/第一卷"]');
    ui.clickEl(forcedRow.querySelector('.row-label'));
    assert.ok(visibleChapters(ui).includes('第 3 章《夜访北街》'));
    const menuItems = ui.itemsOf(ui.rightClick(forcedRow));
    assert.ok(!menuItems.includes('折叠') && !menuItems.includes('展开'));
    ui.closeMenu();

    // 再输入不存在的关键词 → 无匹配提示 + 一键清空筛选
    typeQuery(ui, '不存在的章');
    assert.deepEqual(visibleChapters(ui), []);
    const empty = plotsGroup(ui).querySelector('.row-chapter-no-match');
    assert.ok(empty, '应出现无匹配提示行');
    assert.match(empty.textContent, /没有匹配的章节/);

    // 模拟列表缩短后滚动归零
    layout.scroll(0);
    assert.equal(layout.body.scrollTop, 0);

    // 点「清空筛选」：条件清空、第一卷恢复原折起状态、列表滚动位置回到 240
    ui.clickEl(empty.querySelector('.chapter-filter-empty-clear'));
    assert.equal(queryInput(ui).value, '');
    assert.ok(stageBtn(ui, '').classList.contains('is-active'));
    assert.equal(visibleVolumes(ui).find((v) => v.relPath === 'chapters/第一卷').caret, '▸');
    assert.ok(!visibleChapters(ui).includes('第 3 章《夜访北街》'), '第一卷恢复折起');
    assert.equal(layout.body.scrollTop, 240, '列表滚动位置应恢复');
  });

  test('桌面端打开筛选结果并切换页签后返回，保留筛选条件', async () => {
    const ui = wide();
    ui.post({ type: 'project', tree: syntheticBook() });
    selectVolume(ui, '第二卷');
    ui.clickEl(stageBtn(ui, 'unsynced'));
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》', '第 7 章《North Gate》']);

    // 点开第 6 章，再切去文件页、角色页，再切回章节页
    const row6 = plotsGroup(ui).querySelector('.row-plot[data-plot="chapters/第二卷/006-北塔密谈.md"]');
    ui.clickEl(row6.querySelector('.row-label'));
    ui.clickEl(ui.doc.querySelector('#tabbar .tab[data-tab="files"]'));
    ui.clickEl(ui.doc.querySelector('#tabbar .tab[data-project-tab="characters"]'));
    await wait();
    ui.clickEl(ui.doc.querySelector('#tabbar .tab[data-project-tab="chapters"]'));
    await wait();

    assert.equal(volumeSelect(ui).selectedOptions[0].textContent, '第二卷');
    assert.ok(stageBtn(ui, 'unsynced').classList.contains('is-active'));
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》', '第 7 章《North Gate》']);
  });

  test('手机端打开筛选结果进编辑区再返回章节页，保留筛选条件', async () => {
    const ui = phone();
    ui.post({ type: 'project', tree: syntheticBook() });
    selectVolume(ui, '第二卷');
    ui.clickEl(stageBtn(ui, 'unsynced'));
    typeQuery(ui, '北塔');
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》']);

    // 打开章节并切到正文层
    const row6 = plotsGroup(ui).querySelector('.row-plot[data-plot="chapters/第二卷/006-北塔密谈.md"]');
    ui.clickEl(row6.querySelector('.row-label'));
    ui.clickEl(ui.doc.querySelector('.tab[data-nav="editor"]'));
    assert.ok(ui.doc.body.classList.contains('editor-open'));

    // 点底栏「章节」返回
    ui.clickEl(ui.doc.querySelector('#tabbar .tab[data-project-tab="chapters"]'));
    await wait();
    assert.equal(ui.doc.body.classList.contains('editor-open'), false);
    assert.equal(volumeSelect(ui).selectedOptions[0].textContent, '第二卷');
    assert.equal(queryInput(ui).value, '北塔');
    assert.ok(stageBtn(ui, 'unsynced').classList.contains('is-active'));
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》']);
  });

  test('保存正文或同步完成后重推树，列表随最新状态实时更新', () => {
    const ui = wide();
    const initial = syntheticBook();
    ui.post({ type: 'project', tree: initial });
    selectVolume(ui, '第一卷');
    ui.clickEl(stageBtn(ui, 'unsynced'));
    assert.deepEqual(visibleChapters(ui), ['第 3 章《夜访北街》']);
    assert.equal(filterCount(ui), '匹配 1 / 8 章');

    // 第 4 章保存正文（empty → unsynced），第 3 章完成同步（unsynced → synced）
    const updatedPlots = initial.plots.map((p) => {
      if (p.no === 3) return makePlot({ no: 3, title: '夜访北街', volume: '第一卷', stage: 'synced', wordCount: 2900 });
      if (p.no === 4) return makePlot({ no: 4, title: '雾港来信', volume: '第一卷', stage: 'unsynced', wordCount: 2400 });
      return p;
    });
    ui.post({ type: 'project', tree: syntheticBook({ plots: updatedPlots }) });
    assert.deepEqual(visibleChapters(ui), ['第 4 章《雾港来信》']);
    assert.equal(filterCount(ui), '匹配 1 / 8 章');

    // 第 4 章也同步完成 → 当前条件下无匹配，出现清空按钮
    const allSyncedInV1 = updatedPlots.map((p) =>
      p.no === 4 ? makePlot({ no: 4, title: '雾港来信', volume: '第一卷', stage: 'synced', wordCount: 2400 }) : p
    );
    ui.post({ type: 'project', tree: syntheticBook({ plots: allSyncedInV1 }) });
    assert.deepEqual(visibleChapters(ui), []);
    assert.ok(plotsGroup(ui).querySelector('.row-chapter-no-match'));
  });

  test('连续输入、推树与输入法组字期间不丢焦点与光标', () => {
    const ui = wide();
    ui.post({ type: 'project', tree: syntheticBook() });
    const input = queryInput(ui);
    input.focus();

    // 连续输入
    typeQuery(ui, '北');
    assert.equal(ui.doc.activeElement, input);
    assert.equal(input.selectionStart, 1);
    assert.deepEqual(visibleChapters(ui), ['第 3 章《夜访北街》', '第 6 章《北塔密谈》']);

    typeQuery(ui, '北塔');
    assert.equal(ui.doc.activeElement, input);
    assert.equal(input.selectionStart, 2);
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》']);

    // 输入途中后端重推树（如后台自动保存）
    input.setSelectionRange(1, 1);
    ui.post({ type: 'project', tree: syntheticBook() });
    assert.equal(ui.doc.activeElement, input, '推树后焦点仍在输入框');
    assert.equal(input.selectionStart, 1, '推树后光标位置不丢');

    // 输入法组字：compositionstart 后中间态 input 不筛选、推树不打断，compositionend 后一起生效
    input.dispatchEvent(new ui.window.Event('compositionstart', { bubbles: true }));
    input.value = 'shuang';
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    assert.deepEqual(visibleChapters(ui), ['第 6 章《北塔密谈》'], '组字期间不重画');

    ui.post({ type: 'project', tree: syntheticBook() });
    assert.equal(ui.doc.activeElement, input);

    input.value = '霜降';
    input.dispatchEvent(new ui.window.Event('compositionend', { bubbles: true }));
    assert.deepEqual(visibleChapters(ui), ['第 8 章《霜降前夜》']);
    assert.equal(ui.doc.activeElement, input);
  });
});

