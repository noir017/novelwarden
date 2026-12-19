/**
 * 工程页章节列表的滚动位置（长书几百章时，切一次章就得从头往下翻）：切子页签不冲掉位置，列表跟着编辑区当前那一章走。
 * 代码在 media/src/view/project/tabs.ts（各页的位置）与 current.ts（当前章）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 手机 | 滚到中段、进正文再点底栏「章节」回来（或本来就在章节页再点一下）：列表还在原处，不跳回顶上 |
 * | 宽屏 | 章节滚到中段 → 文件 → 角色 → 正文：工程页藏着时切的子页签，回来时章节列表在原处 |
 * | 当前章 | 编辑区开着哪一章（正文、细纲、草稿都算）那一行标 `.is-current`；换章那一行不在视野里就滚到列表中间，看得见就不动；列表藏着、树还没到时换的章，露出来 / 画出来再滚 |
 *
 * jsdom 没有排版：`fakeLayout` 装一套——工程页露着时视口 400px、一行 30px；藏着时照 Chrome 实测的样子，clientHeight 是 0、
 * scrollTop 读出来 0、写进去不算数，再露出来还是藏起来之前的偏移。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree, viewState } = require('../../helpers/dom');

const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'];
const VIEW = 400;
const ROW = 30;
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** 80 章的书：章节列表比视口长得多。 */
function bigTree() {
  const tree = sampleTree();
  tree.plots = Array.from({ length: 80 }, (_, i) => {
    const no = i + 1;
    const name = `${String(no).padStart(3, '0')}-第${no}章`;
    return {
      no, label: `第 ${no} 章`, title: `第${no}章`, volume: '',
      relPath: `chapters/${name}.md`,
      plotPath: `.novelwarden/summaries/${name}.md`, plotExists: true,
      chapterPath: `chapters/${name}.md`,
      wordCount: 3000, stale: false, stage: 'synced', upstreamStale: false,
      draftPath: `drafts/${name}.md`, hasDraft: false,
      progress: { plot: 1, manuscript: 1, summary: 1 },
    };
  });
  tree.plotCount = 80;
  tree.chapterCount = 80;
  tree.nextChapterNo = 81;
  return tree;
}

const chapterPath = (no) => bigTree().plots[no - 1].chapterPath;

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
  // 一行 30px，按露着的那一页里的先后排下来。
  ui.window.HTMLElement.prototype.getBoundingClientRect = function () {
    const rows = [...body.querySelectorAll('.project-panel:not([hidden]) .row')];
    const top = rows.indexOf(this) * ROW - body.scrollTop;
    return { top, bottom: top + ROW, height: ROW, left: 0, right: 300, width: 300 };
  };
  return {
    body,
    /** 作者自己滚。 */
    scroll(top) {
      body.scrollTop = top;
      body.dispatchEvent(new ui.window.Event('scroll'));
    },
    /** 某一章那一行在视口里的上沿。 */
    rowTop(no) {
      return ui.doc.querySelector(`#projectBody .row-plot[data-plot="${chapterPath(no)}"]`).getBoundingClientRect().top;
    },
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

const navTab = (ui, sel) => ui.doc.querySelector(`#tabbar .tab${sel}`);
const editorActive = (ui, path) =>
  ui.window.dispatchEvent(new ui.window.CustomEvent('nf-editor-active', { detail: { path } }));
const currentRows = (ui) =>
  [...ui.doc.querySelectorAll('#projectBody .row-plot.is-current')].map((r) => r.querySelector('.row-label').textContent);

describe('手机：回到章节页，列表还在原处', { skip: JSDOM_SKIP }, () => {
  test('滚到中段，进正文再点底栏「章节」回来；本来就在章节页再点一下：都不跳回顶上', async () => {
    const ui = phone();
    ui.post({ type: 'project', tree: bigTree() });
    const layout = fakeLayout(ui);
    layout.scroll(900);
    ui.clickEl(ui.doc.querySelector('.tab[data-nav="editor"]'));
    assert.ok(ui.doc.body.classList.contains('editor-open'));
    ui.clickEl(navTab(ui, '[data-project-tab="chapters"]'));
    await wait();
    assert.equal(ui.doc.body.classList.contains('editor-open'), false);
    assert.equal(layout.body.scrollTop, 900);
    ui.clickEl(navTab(ui, '[data-project-tab="chapters"]'));
    await wait();
    assert.equal(layout.body.scrollTop, 900);
  });
});

describe('宽屏：工程页藏着时切子页签', { skip: JSDOM_SKIP }, () => {
  test('章节滚到中段 → 文件 → 角色 → 正文：章节列表回到原处', async () => {
    const ui = wide();
    ui.post({ type: 'project', tree: bigTree() });
    const layout = fakeLayout(ui);
    layout.scroll(900);
    ui.clickEl(navTab(ui, '[data-tab="files"]'));
    ui.clickEl(navTab(ui, '[data-project-tab="characters"]'));
    await wait();
    assert.equal(layout.body.scrollTop, 0, '角色页没滚过，从顶上开始');
    ui.clickEl(navTab(ui, '[data-project-tab="chapters"]'));
    await wait();
    assert.equal(layout.body.scrollTop, 900);
  });
});

describe('当前章：列表跟着编辑区走', { skip: JSDOM_SKIP }, () => {
  test('编辑区开着哪一章那一行标出来；细纲、草稿也认；换到不是章节的文件就不标', () => {
    const ui = wide();
    ui.post({ type: 'project', tree: bigTree() });
    fakeLayout(ui);
    const p = bigTree().plots[2];
    editorActive(ui, p.chapterPath);
    assert.deepEqual(currentRows(ui), ['第 3 章']);
    editorActive(ui, bigTree().plots[4].plotPath);
    assert.deepEqual(currentRows(ui), ['第 5 章']);
    editorActive(ui, bigTree().plots[5].draftPath);
    assert.deepEqual(currentRows(ui), ['第 6 章']);
    // 重推树（文件监视）之后照样标着。
    ui.post({ type: 'project', tree: bigTree() });
    assert.deepEqual(currentRows(ui), ['第 6 章']);
    editorActive(ui, '.novelwarden/characters/林昭.md');
    assert.deepEqual(currentRows(ui), []);
  });

  test('换章时那一行不在视野里：滚到列表中间；已经看得见就不动', () => {
    const ui = wide();
    ui.post({ type: 'project', tree: bigTree() });
    const layout = fakeLayout(ui);
    editorActive(ui, chapterPath(50));
    assert.equal(layout.rowTop(50), (VIEW - ROW) / 2);
    const top = layout.body.scrollTop;
    editorActive(ui, chapterPath(51));
    assert.equal(layout.body.scrollTop, top, '下一章本来就看得见');
    // 作者自己滚开之后，编辑区没换章就不拽回来（重推树也不）。
    layout.scroll(0);
    ui.post({ type: 'project', tree: bigTree() });
    assert.equal(layout.body.scrollTop, 0);
  });

  test('侧栏收着时换的章：再打开侧栏时滚过去', async () => {
    const ui = wide();
    ui.post({ type: 'project', tree: bigTree() });
    const layout = fakeLayout(ui);
    ui.clickEl(navTab(ui, '[data-project-tab="chapters"]'));
    assert.equal(ui.doc.getElementById('wbSide').hidden, true, '点亮着的那一颗收起侧栏');
    editorActive(ui, chapterPath(60));
    ui.clickEl(navTab(ui, '[data-project-tab="chapters"]'));
    await wait();
    assert.equal(layout.rowTop(60), (VIEW - ROW) / 2);
  });

  test('先换了章、树才到：画出来就滚过去', () => {
    const ui = wide();
    const layout = fakeLayout(ui);
    editorActive(ui, chapterPath(70));
    ui.post({ type: 'project', tree: bigTree() });
    assert.deepEqual(currentRows(ui), ['第 70 章']);
    assert.equal(layout.rowTop(70), (VIEW - ROW) / 2);
  });
});
