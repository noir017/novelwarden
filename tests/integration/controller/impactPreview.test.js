/**
 * 工程页「查看改动影响」（`requestImpactPreview` → `impactPreview`）后端集成回归。
 * 夹具复用 `tests/helpers/queryNovel.js`（与 `views/impact.ts`、MCP `impact` 共用同一份合成小说）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 章节、细纲、角色卡、设定四类目标与 `buildImpact` 口径一致 | 界面与 MCP impact 同源，不各算一套 |
 * | 区分已写正文、计划细纲、相关档案，强/弱关联与原因完整透传 | 作者修订前先看清影响面再动手 |
 * | 缺少细纲（目标无细纲或后文已写章无细纲）、`limit` 截断、盲区关键词如实回报 | 不静默遗漏、不静默截断（第 2 条） |
 * | 全程只读：不改盘、不调模型；参数或目标非法回 `error` 不抛 | 第 1 / 4 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

let bundle;
let t;
let controller;
let posted = [];

const CH4 = 'chapters/004-交手.txt';
const PLOT4 = '.novelwarden/summaries/004-交手.md';
const PLOT7 = '.novelwarden/summaries/007-沈家.md';
const LIN = '.novelwarden/characters/林昭.md';
const JADE = '.novelwarden/lore/青玉佩.md';

async function ask(target, opts = {}, requestId = 'imp-1') {
  posted = [];
  await controller.handle({ type: 'requestImpactPreview', requestId, target, ...opts });
  return posted.filter((m) => m.type === 'impactPreview');
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    impact: './src/core/views/impact.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = await makeTempProject(bundle.project, { prefix: 'impactPreview', title: '改动影响回归' });
  writeQueryNovel(t, t);
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('requestImpactPreview · 与 MCP impact 口径一致且只读', () => {
  test('已写章节：与 buildImpact 结果完全一致，不改盘', async () => {
    const beforeText = t.read(CH4);
    const target = { kind: 'chapter', relPath: CH4, no: 4 };
    const [msg] = await ask(target, {}, 'req-ch4');
    const direct = await bundle.impact.buildImpact(t.project, target);
    assert.equal(msg.requestId, 'req-ch4');
    assert.equal(msg.error, undefined);
    assert.deepEqual(msg.report, direct);
    assert.deepEqual(msg.report.written.items.map((h) => h.no), [5, 6]);
    assert.deepEqual(msg.report.planned.items.map((h) => h.no), [7, 9]);
    assert.equal(msg.report.planned.items.find((h) => h.no === 7).strong, true);
    assert.equal(msg.report.planned.items.find((h) => h.no === 9).strong, false);
    assert.ok(msg.report.archives.items.some((a) => a.relPath === LIN));
    assert.equal(t.read(CH4), beforeText);
  });

  test('细纲目标（已写章细纲与纯计划细纲）均可查询', async () => {
    const [m4] = await ask({ kind: 'plot', relPath: PLOT4, no: 4 }, {}, 'req-p4');
    assert.deepEqual(m4.report.planned.items.map((h) => h.no), [7, 9]);
    const [m7] = await ask({ kind: 'plot', relPath: PLOT7, no: 7 }, {}, 'req-p7');
    assert.ok(m7.report.warnings.some((w) => w.includes('还没写正文')), m7.report.warnings.join('｜'));
    assert.deepEqual(m7.report.planned.items.map((h) => h.no), [9]);
  });

  test('角色卡：区分直接关联（状态变更）与弱关联（仅出场），并列出关联档案', async () => {
    const [msg] = await ask({ kind: 'character', relPath: LIN }, {}, 'req-char');
    assert.equal(msg.report.after, 0);
    assert.equal(msg.report.written.items.find((h) => h.no === 4).strong, true);
    assert.equal(msg.report.planned.items.find((h) => h.no === 7).strong, false);
    assert.equal(msg.report.planned.items.find((h) => h.no === 9).strong, true);
    assert.ok(msg.report.archives.items.some((a) => a.label === '角色卡「沈青」'));
  });

  test('设定条目：返回直接关联章节、连续性事实计数与补搜关键词', async () => {
    const [msg] = await ask({ kind: 'lore', relPath: JADE }, {}, 'req-lore');
    assert.equal(msg.report.written.items.find((h) => h.no === 2).strong, true);
    assert.ok(msg.report.written.items.find((h) => h.no === 3).reasons.some((x) => x.includes('连续性事实')));
    assert.equal(msg.report.blind.facts, 2);
    assert.ok(msg.report.blind.keywords.includes('青玉佩'));
  });

  test('limit 截断与 after 过滤透传 dropped', async () => {
    const [msg] = await ask({ kind: 'chapter', relPath: CH4, no: 4 }, { after: 4, limit: 1 }, 'req-lim');
    assert.equal(msg.report.planned.items.length, 1);
    assert.equal(msg.report.planned.items[0].no, 7);
    assert.equal(msg.report.planned.dropped, 1);
    assert.equal(msg.report.written.items.length, 1);
    assert.equal(msg.report.written.dropped, 1);
  });

  test('缺少细纲：目标缺细纲告警，后文已写章缺细纲记入 blind.missingPlots', async () => {
    t.write('chapters/008-缺细纲.txt', '林昭在雨夜里独自前行，怀里还揣着那枚青玉佩。');
    t.project.invalidate();

    const [selfMissing] = await ask({ kind: 'chapter', relPath: 'chapters/008-缺细纲.txt', no: 8 }, {}, 'req-m8');
    assert.ok(selfMissing.report.warnings.some((w) => w.includes('还没有细纲')), selfMissing.report.warnings.join('｜'));

    const [fromCh4] = await ask({ kind: 'chapter', relPath: CH4, no: 4 }, {}, 'req-m4');
    assert.deepEqual(fromCh4.report.blind.missingPlots, [8]);
  });

  test('非法参数与不存在目标回 error，不抛异常', async () => {
    assert.match((await ask({ kind: 'chapter', relPath: CH4, no: 4 }, { after: -1 }))[0].error, /≥ 0/);
    assert.match((await ask({ kind: 'chapter', relPath: CH4, no: 4 }, { limit: 0 }))[0].error, /≥ 1/);
    assert.ok((await ask({ kind: 'character', relPath: '.novelwarden/characters/不存在.md' }))[0].error);
    assert.ok((await ask({ kind: 'lore', relPath: '.novelwarden/lore/不存在.md' }))[0].error);
    assert.match((await ask({ kind: 'other', relPath: 'x.md' }))[0].error, /只支持查看/);
  });
});
