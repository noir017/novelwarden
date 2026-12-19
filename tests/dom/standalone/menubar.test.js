/**
 * 独立版的「文件 / 编辑 / 视图 / 帮助」：活动栏顶上的「≡」（2026-12-14 改版，原来的标题栏收进这一颗）。
 * 点开、鼠标移上去在旁边级联、点一下换成那一份；状态栏书名的「最近打开 / 换书」。「视图」里那几项在
 * previewTabs.test.js（临时标签）、look.test.js（外观）、focus.test.js（专注）与 workbenchLayout.test.js（布局）。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP } = require('../../helpers/dom');

describe('独立版「≡」菜单', { skip: JSDOM_SKIP }, () => {
  let ui;
  const drops = () => [...ui.doc.querySelectorAll('.wb-menu-drop')];
  const labelsOf = (drop) => [...drop.querySelectorAll('.wb-menu-item')].map((b) => b.querySelector('.wb-menu-label').textContent);
  const item = (drop, label) => [...drop.querySelectorAll('.wb-menu-item')].find((b) => b.querySelector('.wb-menu-label').textContent === label);

  before(() => {
    ui = mount({
      body: 'standalone',
      scripts: ['view.js'],
      shims: ['clipboard', 'scrollIntoView'],
    });
  });

  test('没有标题栏；「≡」在活动栏顶上，排在全部导航项前面', () => {
    assert.equal(ui.doc.querySelector('.wb-title'), null);
    const bar = ui.doc.getElementById('wbMenubar');
    assert.ok(bar);
    assert.equal(bar.parentElement.id, 'tabbar');
    assert.equal(bar.parentElement.firstElementChild, bar);
    // 「≡」是线框稿那套内联 SVG（2026-12-14 P2），名字在 aria-label 上。
    const buttons = [...bar.querySelectorAll('.wb-menu-btn')];
    assert.deepEqual(buttons.map((b) => b.getAttribute('aria-label')), ['菜单']);
    assert.ok(buttons[0].querySelector('svg.nf-icon'));
  });

  test('状态栏上的书名带版本号（「帮助 → 关于」用）', () => {
    const title = ui.doc.getElementById('wbTitle');
    assert.ok(title?.closest('#wbStatus'));
    assert.ok(title.dataset.version);
  });

  test('点「≡」：四个菜单与「命令面板…」「转到…」「全书查找替换…」「最近打开的书」（命令面板写着 Ctrl+K）', () => {
    ui.clickEl(ui.doc.getElementById('wbMenuBtn'));
    assert.equal(drops().length, 1);
    assert.deepEqual(labelsOf(drops()[0]), ['文件', '编辑', '视图', '帮助', '命令面板…', '转到…', '全书查找替换…', '最近打开的书']);
    assert.equal(item(drops()[0], '命令面板…').querySelector('.wb-menu-kbd').textContent, 'Ctrl+K');
    assert.equal(item(drops()[0], '最近打开的书').querySelector('.wb-menu-arrow')?.textContent, '›');
  });

  test('鼠标移到「视图」：旁边展开它的整份菜单，最前面是「布局」一组；移到「帮助」换成帮助的', () => {
    const root = drops()[0];
    item(root, '视图').dispatchEvent(new ui.window.MouseEvent('mouseenter'));
    let cascade = ui.doc.querySelector('.wb-menu-cascade');
    assert.ok(cascade);
    assert.equal(cascade.querySelector('.wb-menu-head')?.textContent, '布局');
    assert.deepEqual(labelsOf(cascade).slice(0, 3), ['左侧栏', '对话栏', '底部面板（日志）']);
    assert.equal(item(root, '视图').classList.contains('open'), true);
    item(root, '帮助').dispatchEvent(new ui.window.MouseEvent('mouseenter'));
    cascade = ui.doc.querySelector('.wb-menu-cascade');
    assert.ok(labelsOf(cascade).some((t) => t.includes('欢迎')));
    assert.ok(labelsOf(cascade).some((t) => t.includes('关于')));
    assert.equal(drops().length, 2, '「≡」那一层还开着');
    // 移到不是菜单的一项上：级联收起
    item(root, '转到…').dispatchEvent(new ui.window.MouseEvent('mouseenter'));
    assert.equal(ui.doc.querySelector('.wb-menu-cascade'), null);
    ui.closeMenu();
    assert.equal(drops().length, 0);
  });

  test('点「文件」（没先移上去）：下拉换成文件菜单', () => {
    const drop = ui.openMenu('file');
    assert.equal(drops().length, 1);
    const labels = labelsOf(drop);
    assert.ok(labels.includes('打开文件夹…'));
    assert.ok(labels.includes('关闭文件夹'));
    ui.closeMenu();
  });

  test('「≡」→「最近打开的书」：旁边列出最近打开的书，这本打 ✓；点别的一本在新窗口里开，这个窗口不动', () => {
    ui.post({
      type: 'workspaces',
      currentId: '/书/青云剑录',
      items: [{ id: '/书/青云剑录', root: '/书/青云剑录', name: '青云剑录' }],
      recents: [
        { root: '/书/青云剑录', name: '青云剑录' },
        { root: '/书/雪夜', name: '雪夜' },
      ],
    });
    const opened = [];
    const realOpen = ui.window.open;
    ui.window.open = (url) => (opened.push(String(url)), {});
    try {
      ui.clickEl(ui.doc.getElementById('wbMenuBtn'));
      item(drops()[0], '最近打开的书').dispatchEvent(new ui.window.MouseEvent('mouseenter'));
      const cascade = ui.doc.querySelector('.wb-menu-cascade');
      assert.ok(cascade);
      const labels = labelsOf(cascade);
      assert.deepEqual(labels.slice(0, 2), ['青云剑录', '雪夜']);
      assert.ok(labels.includes('打开文件夹…'));
      assert.equal(item(cascade, '青云剑录').getAttribute('aria-checked'), 'true');
      assert.equal(item(cascade, '雪夜').getAttribute('aria-checked'), 'false');
      ui.sent.length = 0;
      ui.clickEl(item(cascade, '雪夜'));
      assert.equal(opened.length, 1);
      assert.equal(new URL(opened[0]).searchParams.get('project'), '/书/雪夜');
      assert.equal(ui.last('openFolder'), undefined, '这个窗口不换书');
      assert.equal(drops().length, 0, '点完菜单收起');
    } finally {
      ui.window.open = realOpen;
      ui.post({ type: 'workspaces', currentId: null, items: [], recents: [] });
    }
  });

  test('点状态栏的书名：最近打开与换书', () => {
    ui.clickEl(ui.doc.getElementById('wbTitle'));
    const labels = labelsOf(drops()[0]);
    assert.ok(labels.includes('没有最近打开的工程'));
    assert.ok(labels.includes('打开文件夹…'));
    assert.ok(labels.includes('新建一本书…'));
    ui.clickEl(ui.doc.getElementById('wbTitle'));
    assert.equal(drops().length, 0);
  });
});
