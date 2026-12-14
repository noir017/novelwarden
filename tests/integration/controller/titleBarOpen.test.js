/**
 * 独立版标题栏与对话栏「跟随编辑器」用到的两处后端改动（2026-12-14 P2，只加不改）：
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | `openPlot` / `openDraft` 带 `pane`：开在那一块、`replace` 原样带上，不经「并排」 | 标题栏「正文｜细纲｜草稿」在同一个标签里换 |
 * | 带 `pane` 打开的草稿不改「旁边开哪一份」（`companion`） | 那是并排的事；点章节照旧并排开细纲 |
 * | 不带 `pane` 照旧并排开 | 插件、「⋯ → 并排打开细纲」 |
 * | `selectPlot` / `setTarget` 带 `follow`：换了会话的目标，但不推 `tab`、不改 `c.tab` | 作者没点对话栏，不该替他打开收起的对话栏 |
 * | 不带 `follow` 照旧切到对话页 | 点「写这一章」、插件的下拉 |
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
let inEditor = [];
let beside = [];

const CH = 'chapters/001-雨夜.md';

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  const fakeHost = makeFakeHost({
    name: 'standalone',
    settings: () => settings,
    overrides: {
      openInEditor: async (rel, pane, intent) => {
        inEditor.push({ rel, pane, ...(intent ? { intent } : {}) });
      },
      openBeside: async (rel) => {
        beside.push(rel);
      },
    },
  });
  bundle.host.initHost(fakeHost.host);
  t = await makeTempProject(bundle.project, { prefix: 'title-bar-open', title: '青云剑录' });
  t.write(CH, '# 雨夜\n\n他推开门。\n');
  t.project.invalidate();
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

function reset() {
  posted = [];
  inEditor = [];
  beside = [];
}

describe('openPlot / openDraft 带 pane：开在那一块，原位换', () => {
  test('还没有细纲：按模板建一份，开在主区、带 replace，不并排', async () => {
    reset();
    await controller.handle({ type: 'openPlot', path: CH, pane: 'main', replace: CH });
    assert.deepEqual(beside, []);
    assert.equal(inEditor.length, 1);
    assert.equal(inEditor[0].pane, 'main');
    assert.match(inEditor[0].rel, /summaries\/001-雨夜\.md$/);
    assert.deepEqual(inEditor[0].intent, { replace: CH });
  });

  test('草稿：开在主区（不带 replace 就不带）；之后点章节，旁边照旧开细纲', async () => {
    reset();
    await controller.handle({ type: 'openDraft', path: CH, pane: 'main' });
    assert.deepEqual(beside, []);
    assert.equal(inEditor.length, 1);
    assert.match(inEditor[0].rel, /drafts\/001-雨夜\.md$/);
    assert.equal(inEditor[0].intent, undefined);
    reset();
    await controller.handle({ type: 'openChapter', plotRelPath: CH });
    assert.equal(beside.length, 1);
    assert.match(beside[0], /summaries\/001-雨夜\.md$/);
  });

  test('不带 pane：照旧并排开', async () => {
    reset();
    await controller.handle({ type: 'openDraft', path: CH });
    assert.equal(beside.length, 1);
    assert.match(beside[0], /drafts\/001-雨夜\.md$/);
    // 换回细纲，免得后面的用例并排开的是草稿。
    await controller.handle({ type: 'openPlot', path: CH });
  });
});

describe('selectPlot / setTarget 带 follow：只换目标，不切页签', () => {
  before(async () => {
    await controller.handle({ type: 'switchTab', tab: 'project' });
  });

  test('selectPlot follow：会话的目标换成这一章，没有 tab', async () => {
    reset();
    await controller.handle({ type: 'selectPlot', plotRelPath: CH, follow: true });
    assert.equal(posted.filter((m) => m.type === 'tab').length, 0);
    assert.equal(controller.tab, 'project');
    const session = posted.filter((m) => m.type === 'session').pop();
    assert.equal(session.session.target.kind, 'manuscript');
    assert.match(session.session.target.plotRelPath, /summaries\/001-雨夜\.md$/);
  });

  test('setTarget follow：回到全书，没有 tab', async () => {
    reset();
    await controller.handle({ type: 'setTarget', target: { kind: 'book' }, follow: true });
    assert.equal(posted.filter((m) => m.type === 'tab').length, 0);
    assert.equal(posted.filter((m) => m.type === 'session').pop().session.target.kind, 'book');
  });

  test('不带 follow：照旧切到对话页', async () => {
    reset();
    await controller.handle({ type: 'selectPlot', plotRelPath: CH });
    assert.deepEqual(posted.filter((m) => m.type === 'tab').map((m) => m.tab), ['chat']);
    assert.equal(controller.tab, 'chat');
  });
});
