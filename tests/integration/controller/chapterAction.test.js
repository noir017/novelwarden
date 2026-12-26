/**
 * 编辑区标题栏的主按钮（`chapterAction`）：正文是 `.txt` 也认得出是哪一章。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 给正文路径点「同步」：同步的就是那一章 | 标题栏给的是正文路径，只按细纲的 `.md` 文件名认章号的话，`.txt`（新章缺省就是它）永远「还没有正文」 |
 * | 给正文路径点「接着写」：生成的那段接在那一章后面 | 落盘按目标里的细纲路径找章，拿正文路径去找就报「认不出章号」，模型白跑一趟 |
 * | 给细纲路径（工程页右键）照旧 | 那边给的一直是细纲路径 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const CHAPTER = 'chapters/002-长安.txt';
const PLOT = '.novelwarden/summaries/002-长安.md';
const TEXT = '林昭进了长安城，天色已晚，他在城门口站了一会儿。\n';

let bundle;
let h;
let t;
let controller;
let posted = [];

function reply(messages) {
  const system = messages[0]?.content ?? '';
  if (system.includes('建立可检索的章节档案')) {
    return JSON.stringify({ 梗概: '林昭进城。', 出场人物: [], 时间地点: '长安', 关键事件: [], 状态变更: '', 连续性事实: [] });
  }
  if (system.includes('你是小说定稿事实审查员')) {
    return JSON.stringify({ events: [], newThreads: [], newForeshadowing: [] });
  }
  if (system.includes('你是小说的时间校对员')) {
    return JSON.stringify({ times: [{ chapter: 2, days: 0, reason: '紧接上一章' }] });
  }
  return '他抬脚往里走去。';
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    registry: './src/core/llm/registry.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  h = makeFakeHost({ supportsVscodeLm: true, settings });
  bundle.host.initHost(h.host);
  installFakeProvider(bundle.registry, { reply });
  t = await makeTempProject(bundle.project, { prefix: 'chapter-action', title: '青云剑录' });
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'editor', post: (m) => posted.push(m), reveal() {} });
});

beforeEach(async () => {
  t.write(CHAPTER, TEXT);
  t.write(PLOT, '## 梗概\n\n进城。\n');
  t.project.invalidate();
  await controller.handle({ type: 'ready' });
  posted = [];
  h.expect('开始');
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('chapterAction', () => {
  for (const [what, given] of [['正文路径', CHAPTER], ['细纲路径', PLOT]]) {
    test(`给${what}点「同步」：同步的就是那一章`, async () => {
      await controller.handle({ type: 'chapterAction', plotRelPath: given, action: 'finalize' });
      assert.match(t.read(PLOT), /^sourceHash: /m, h.toasts.join('｜'));
    });

    test(`给${what}点「接着写」：生成的那段接在那一章后面`, async () => {
      const running = controller.handle({ type: 'chapterAction', plotRelPath: given, action: 'continue' });
      let gate;
      for (let i = 0; i < 1000 && !(gate = posted.find((m) => m.type === 'gate')); i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(gate, `没有问写不写：${posted.map((m) => m.type).join(' ')}`);
      await controller.handle({ type: 'gateResult', requestId: gate.requestId, verdict: 'proceed' });
      await running;
      assert.equal(t.read(CHAPTER).replace(/\s+/g, ''), `${TEXT}他抬脚往里走去。`.replace(/\s+/g, ''));
    });
  }
});
