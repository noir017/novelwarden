/**
 * `visibleTabs`（2026-12-14 工作台改版）：独立版同时摆着好几页，后端按「此刻看得见的几页」推数据。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 报上来新露出来的几页各补一份（工程树、全量日志、设置、会话列表），一直开着的不重推 | 左侧栏的工程页与右侧的对话、底部的日志同时开着，从前只认一页 |
 * | 磁盘变了（`pushState`）重推工程树，不重推同时开着的设置与日志 | 设置页正改着的东西会被盖掉，日志全量重画会把滚动拽走 |
 * | `switchTab` 只补切过去的那一页 | 别的看得见的页数据本来就在前端手上 |
 * | 会话下拉开着（history 看得见）时存一轮就推会话列表 | 从前只认 `tab === 'history'` |
 * | 不发 `visibleTabs`（插件形态）时一切照旧只看 `switchTab` 那一页 | 插件壳不受影响 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let controller;
let posted = [];

const types = () => posted.map((m) => m.type);
const count = (type) => posted.filter((m) => m.type === type).length;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  const fakeHost = makeFakeHost({ name: 'standalone', settings: () => settings });
  bundle.host.initHost(fakeHost.host);
  t = await makeTempProject(bundle.project, { prefix: 'visible-tabs', title: '青云剑录' });
  t.write('chapters/001-雨夜.md', '# 雨夜\n\n他推开门。\n');
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('visibleTabs：同时看得见的几页各推各的', () => {
  test('不发 visibleTabs：只认 switchTab 那一页', async () => {
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'logs' });
    assert.deepEqual(types(), ['logs']);
    assert.equal(controller.isShowing('project'), false);
  });

  test('报上来工程、对话、日志：新露出来的工程树补一份，日志（switchTab 那一页）不重推', async () => {
    posted = [];
    await controller.handle({ type: 'visibleTabs', tabs: ['project', 'chat', 'logs'] });
    assert.equal(count('project'), 1);
    assert.equal(count('logs'), 0);
    assert.deepEqual(controller.showingTabs().sort(), ['chat', 'logs', 'project']);
  });

  test('再报一次多了设置与会话下拉：只补这两页', async () => {
    posted = [];
    await controller.handle({ type: 'visibleTabs', tabs: ['project', 'chat', 'logs', 'settings', 'history'] });
    assert.equal(count('project'), 0);
    assert.equal(count('settings'), 1);
    assert.equal(count('sessions'), 1);
  });

  test('磁盘变了（pushState）：工程树重推，同时开着的设置不重推；switchTab 那一页（日志）照旧', async () => {
    posted = [];
    await controller.pushState();
    assert.equal(count('project'), 1);
    assert.equal(count('settings'), 0);
    assert.equal(count('logs'), 1);
  });

  test('switchTab 到已经看得见的工程页：只补工程树', async () => {
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'project' });
    assert.deepEqual(types(), ['project']);
  });

  test('收起日志面板、会话下拉：不再算看得见', async () => {
    await controller.handle({ type: 'visibleTabs', tabs: ['project', 'chat'] });
    assert.equal(controller.isShowing('history'), false);
    assert.equal(controller.isShowing('logs'), false);
    assert.equal(controller.isShowing('project'), true, 'switchTab 的那一页总算');
  });
});
