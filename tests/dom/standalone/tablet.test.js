/**
 * 平板（640–1023px，2026-12-14 工作台改版 P3，`media/src/view/layout.ts`）：左侧栏、对话栏是盖在编辑区上的抽屉。
 * 样式那一半（抽屉的位置、遮罩、状态栏藏哪几格）在 touch.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 一进来 | 两只抽屉都收着（宽屏记着的「开着」不作数），活动栏上照旧亮着当前那一颗 |
 * | 左抽屉 | 点活动栏的导航项拉开、遮罩露出来；再点亮着的那一颗、点遮罩、按 Esc 收起；在抽屉里点开一份文件之后自己收起 |
 * | 右抽屉 | 状态栏的对话开关拉开，左抽屉同时收起（一次只开一只）；标题栏主按钮的生成要在对话栏看时拉开它 |
 * | Esc | 抽屉上盖着菜单时先收菜单，抽屉不动 |
 * | 返回键 | 抽屉开着算一层：按返回收起 |
 * | 不记 | 开关抽屉不写 localStorage；宽了（跨到宽屏）照宽屏记着的样子开 |
 * | 一块编辑区 | 要开在第二块的（并排的细纲、草稿）开在主区 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, sampleChapterIndex, sampleTree, viewState } = require('../../helpers/dom');

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) {
    await wait(10);
  }
}
const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm', 'tablet'];

function tablet(scripts = ['view.js', 'editor.js'], storage) {
  const ui = mount({ body: 'standalone', scripts, shims: SHIMS, url: URL, ...(storage ? { storage } : {}) });
  ui.post({ type: 'init', state: viewState() });
  ui.post({ type: 'project', tree: sampleTree() });
  return ui;
}

const side = (ui) => ui.doc.getElementById('wbSide');
const chat = (ui) => ui.doc.getElementById('wbChat');
const backdrop = (ui) => ui.doc.getElementById('wbBackdrop');
const chapters = (ui) => ui.doc.querySelector('.tab[data-project-tab="chapters"]');
const depth = (ui) => ui.window.history.state?.nfLayer ?? 0;
const esc = (ui) => ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

describe('平板：抽屉', { skip: JSDOM_SKIP }, () => {
  test('一进来两只抽屉都收着（宽屏记着「开着」也不作数），活动栏照旧亮着当前那一颗', () => {
    const ui = tablet(['view.js'], { 'novelwarden.layout': JSON.stringify({ side: true, chat: true }) });
    assert.equal(side(ui).hidden, true);
    assert.equal(chat(ui).hidden, true);
    assert.equal(backdrop(ui).hidden, true);
    assert.equal(chapters(ui).classList.contains('active'), true);
  });

  test('点活动栏的「章节」：左抽屉拉开、遮罩露出来；再点它收起；点遮罩、按 Esc 也收起', () => {
    const ui = tablet(['view.js']);
    ui.clickEl(chapters(ui));
    assert.equal(side(ui).hidden, false);
    assert.equal(backdrop(ui).hidden, false);
    assert.equal(ui.doc.body.classList.contains('drawer-open'), true);
    ui.clickEl(chapters(ui));
    assert.equal(side(ui).hidden, true);
    assert.equal(backdrop(ui).hidden, true);
    ui.clickEl(ui.doc.querySelector('.tab[data-project-tab="characters"]'));
    assert.equal(side(ui).hidden, false);
    ui.clickEl(backdrop(ui));
    assert.equal(side(ui).hidden, true);
    ui.clickEl(chapters(ui));
    esc(ui);
    assert.equal(side(ui).hidden, true);
    assert.equal(ui.doc.body.classList.contains('drawer-open'), false);
  });

  test('右抽屉：状态栏的对话开关拉开，左抽屉同时收起（一次只开一只）', () => {
    const ui = tablet(['view.js']);
    ui.clickEl(chapters(ui));
    ui.clickEl(ui.doc.getElementById('wbChatBtn'));
    assert.equal(chat(ui).hidden, false);
    assert.equal(side(ui).hidden, true);
    assert.equal(ui.doc.getElementById('wbChatBtn').classList.contains('on'), true);
    ui.clickEl(ui.doc.getElementById('wbChatBtn'));
    assert.equal(chat(ui).hidden, true);
  });

  test('抽屉上盖着菜单时按 Esc：先收菜单，抽屉不动；再按才收抽屉', () => {
    const ui = tablet(['view.js']);
    ui.clickEl(chapters(ui));
    ui.clickEl(ui.doc.getElementById('wbMenuBtn'));
    assert.ok(ui.doc.querySelector('.wb-menu-drop'));
    esc(ui);
    assert.equal(ui.doc.querySelector('.wb-menu-drop'), null);
    assert.equal(side(ui).hidden, false);
    esc(ui);
    assert.equal(side(ui).hidden, true);
  });

  test('在左抽屉里点开一份文件：打开之后抽屉自己收起、露出编辑区', () => {
    const ui = tablet();
    ui.clickEl(chapters(ui));
    const label = [...ui.doc.querySelectorAll('#projectBody .row-plot:not(.row-architecture) .row-label')].find((l) => l.textContent.includes('入镇'));
    ui.clickEl(label);
    assert.equal(ui.last('openChapter').beside, false, '平板上不并排');
    assert.equal(side(ui).hidden, false, '文件还没到');
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '第二章', { kind: 'chapter' }) });
    assert.equal(side(ui).hidden, true);
  });

  test('后端推来的打开文件（不是在抽屉里点的）：抽屉不收', () => {
    const ui = tablet();
    ui.clickEl(chapters(ui));
    ui.post({ type: 'editorOpen', file: file('chapters/001-楔子.md', '第一章', { kind: 'chapter' }) });
    // 抽屉里那一下点击（拉开它的那一下点的是活动栏，不在抽屉里）。
    assert.equal(side(ui).hidden, false);
  });

  test('标题栏主按钮的生成要在对话栏看：点「同步」拉开对话抽屉', () => {
    const ui = tablet();
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '# 入镇\n\n正文', { kind: 'chapter' }) });
    ui.clickEl(ui.doc.querySelector('#edToolbar .ed-primary-main'));
    assert.equal(ui.last('chapterAction').action, 'finalize');
    assert.equal(chat(ui).hidden, false);
  });

  test('返回键：抽屉开着算一层，按返回收起', async () => {
    const ui = tablet(['view.js']);
    ui.clickEl(chapters(ui));
    await until(() => depth(ui) === 1);
    assert.equal(depth(ui), 1);
    ui.window.history.back();
    await until(() => side(ui).hidden);
    assert.equal(side(ui).hidden, true);
    assert.equal(ui.window.nfBack(), false, '都收完了');
  });

  test('开关抽屉不写 localStorage；宽了（跨到宽屏）照宽屏记着的样子开', () => {
    const ui = tablet(['view.js'], { 'novelwarden.layout': JSON.stringify({ side: true, chat: false }) });
    ui.clickEl(ui.doc.getElementById('wbChatBtn'));
    assert.equal(JSON.parse(ui.window.localStorage.getItem('novelwarden.layout')).chat, false);
    Object.defineProperty(ui.window, 'innerWidth', { configurable: true, get: () => 1280 });
    ui.window.dispatchEvent(new ui.window.Event('resize'));
    assert.equal(side(ui).hidden, false);
    assert.equal(chat(ui).hidden, true);
    assert.equal(backdrop(ui).hidden, true);
  });

  test('要开在第二块的（并排的细纲、草稿）开在主区', () => {
    const ui = tablet();
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '第二章', { kind: 'chapter' }) });
    ui.post({ type: 'editorOpen', pane: 'draft', file: file('.novelwarden/summaries/002-入镇.md', '# 细纲', { kind: 'plot' }) });
    assert.equal(ui.doc.querySelector('.wb-editor-draft'), null);
    assert.equal(ui.doc.querySelectorAll('#edTabs .ed-tab').length, 2);
  });
});
