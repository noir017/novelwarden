/**
 * 工程页的按章切片（model/slice.ts）：角色、设定行副标题的两个数（`castByCard` / `loreByEntry` 的 `SliceCounts`），与右键「按章看…」的
 * 后端一半（`requestSlicePreview` → `slicePreview`，`views/slicePreview.ts`）。夹具是 tests/helpers/sliceNovel.js。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 副标题的数：变化几行、暗设几条、揭开了几条（挂的伏笔实际收过） | 作者一眼看出哪张卡切过、哪条暗设已经是明面 |
 * | 回 `slicePreview`，带回 `requestId`；切好的全文与 `brief` 带的同一个口径；不写盘 | 预览的就是写那一章时带进上下文的 |
 * | 设定条目连同水位之后的细纲尾巴 | 同 `brief` |
 * | 章号不对、不是卡也不是设定回 `error`，不抛 | 前端开着的弹窗要有个交代 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');
const { writeSliceNovel, LIN } = require('../../helpers/sliceNovel');

let bundle;
let t;
let controller;
let posted = [];

const CARD = '.novelwarden/characters/林昭.md';
const TOWN = '.novelwarden/lore/地域/青崖镇.md';

async function ask(relPath, chapter, requestId = 'r1') {
  posted = [];
  await controller.handle({ type: 'requestSlicePreview', requestId, relPath, chapter });
  return posted.filter((m) => m.type === 'slicePreview');
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    views: './src/core/views/projectView.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = await makeTempProject(bundle.project, { prefix: 'slicePreview', title: '按章切片' });
  writeSliceNovel(t);
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('工程页副标题的数', () => {
  test('角色卡：变化 3 行，暗设 3 条、揭开 1 条', async () => {
    const tree = await bundle.views.buildProjectTree(t.project);
    const lin = tree.castByCard[CARD];
    assert.deepEqual({ changes: lin.changes, hidden: lin.hidden, revealed: lin.revealed }, { changes: 3, hidden: 3, revealed: 1 });
  });

  test('设定条目：认不出的变化行不算；挂的伏笔叙事线里没有的不算揭开', async () => {
    const tree = await bundle.views.buildProjectTree(t.project);
    const town = tree.loreByEntry[TOWN];
    assert.deepEqual({ changes: town.changes, hidden: town.hidden, revealed: town.revealed }, { changes: 1, hidden: 1, revealed: 1 });
    const hill = tree.loreByEntry['.novelwarden/lore/后山.md'];
    assert.deepEqual({ changes: hill.changes, hidden: hill.hidden, revealed: hill.revealed }, { changes: 0, hidden: 1, revealed: 0 });
  });
});

describe('按章看', () => {
  test('角色卡第 3 章：只带第 2 章的变化，说明没带的；不写盘', async () => {
    const before = t.read(CARD);
    const [msg] = await ask(CARD, 3, 'req-3');
    assert.equal(msg.requestId, 'req-3');
    assert.equal(msg.preview.kind, 'character');
    assert.ok(msg.preview.text.startsWith('【林昭（又称 阿昭）】'), msg.preview.text);
    assert.ok(msg.preview.text.includes(LIN.SCAR) && !msg.preview.text.includes(LIN.SECT), msg.preview.text);
    assert.equal(msg.preview.cut, '第 3 章及之后的变化 2 条、未揭开的暗设 3 条、底稿里写着后文章号的 1 行');
    assert.equal(msg.preview.hidden, 3);
    assert.equal(t.read(CARD), before);
  });

  test('角色卡第 6 章：第 3 章揭开的当明面', async () => {
    const [msg] = await ask(CARD, 6);
    assert.deepEqual(msg.preview.revealed, [`第 3 章揭开：${LIN.REVEALED}`]);
    assert.ok(msg.preview.text.includes('## 已揭开的暗设'), msg.preview.text);
  });

  test('设定条目：切好的正文', async () => {
    const [msg] = await ask(TOWN, 6);
    assert.equal(msg.preview.kind, 'lore');
    assert.ok(msg.preview.text.includes('（第 4 章起）封镇了') && msg.preview.text.includes('第 3 章揭开：镇长烧了名册'), msg.preview.text);
  });

  test('章号不对、不是卡也不是设定：回 error', async () => {
    assert.match((await ask(CARD, 0))[0].error, /章号要是 ≥ 1 的整数/);
    assert.match((await ask('chapters/001-入镇.txt', 2))[0].error, /不是角色卡，也不是设定条目/);
  });
});
