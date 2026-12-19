/**
 * MCP 的 `rename`（`tools/novel/rename.ts` + `features/rename.ts`）：名字只存一处——名字就是文件名，改名只改文件名。
 * 经 MCP 执行端（`controller/mcp.ts`）调：改动记进改动账，作者在对话页撤销这一步就是改回原名。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 一章 | 正文与细纲一起改名、内容一个字节不动、章号不变；回执列出全书还写着旧名字的地方；撤销 = 两份都改回原名 |
 * | 还没有正文的章 | `plot:N` 改的是细纲的文件名；无标题细纲留着 `title: []` 先拒，整理掉之后放行 |
 * | 角色卡 / 设定 / 叙事线 | 改文件名；设定可挪到已有的分类，不存在的分类拒 |
 * | 拒、什么都不动 | 撞别的卡的名字或别名、撞别的设定的关键词、名字不能原样当文件名、保留名、文件里还留着旧版本的名字副本、带 #小节 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-雪夜.txt';
const CH1_TEXT = '林昭在雪夜进了青崖镇。\n';
const P1 = '.novelwarden/summaries/001-雪夜.md';
const P1_TEXT = '---\ngeneratedBy: novelwarden\n---\n\n## 梗概\n\n林昭进镇。\n\n## 出场人物\n\n林昭\n';
const P5 = '.novelwarden/summaries/005-北行.md';
const P7 = '.novelwarden/summaries/007.md';
const P7_TEXT = '---\ntitle: []\nupstreamHash: abc\n---\n\n## 梗概\n\n北归。\n';
const CARD = '.novelwarden/characters/林昭.md';
const CARD_TEXT = '---\naliases: [阿昭]\n---\n\n## 身份\n\n北地少年。\n';
const LORE = '.novelwarden/lore/地点/青崖镇.md';
const LORE_TEXT = '---\nkeywords: [青崖]\n---\n\n偏僻小镇。\n';
const THREAD = '.novelwarden/threads/玉佩的来历.md';

let bundle;
let t;
let project;
let controller;
let backend;
let posted = [];

const signal = () => new AbortController().signal;
const call = (name, args) => backend.call(name, args, signal());
const lastRow = () => controller.current.turns.filter((x) => x.mcp).at(-1).segments.at(-1).call;
const lastTurn = () => controller.current.turns.filter((x) => x.mcp).at(-1);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    ws: './src/core/workspace/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'rename-tool', title: '改名' });
  project = t.project;
  t.write(CH1, CH1_TEXT);
  t.write(P1, P1_TEXT);
  t.write(P5, '## 梗概\n\n北行。\n');
  t.write(P7, P7_TEXT);
  t.write(CARD, CARD_TEXT);
  t.write('.novelwarden/characters/沈青.md', '---\naliases: []\n---\n\n## 身份\n\n剑客。\n');
  t.write('.novelwarden/characters/老周.md', '---\nname: 老周\n---\n\n# 老周\n\n## 身份\n\n掌柜。\n');
  t.write(LORE, LORE_TEXT);
  t.write('.novelwarden/lore/物品/玉佩.md', '---\nkeywords: [半只鹤]\n---\n\n雕着半只鹤。\n');
  t.write(THREAD, '---\nkind: 主线\n---\n\n## 意图\n\n查清玉佩。\n');
  project.invalidate();
  await project.syncManifest();

  controller = new bundle.controller.ChatController(project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
  backend = bundle.controller.createMcpBackend(controller);
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('一章：正文与细纲一起改名', () => {
  let r;
  let changes;
  before(async () => {
    r = await call('rename', { target: 'chapter:1', name: '大雪' });
    changes = lastRow().changes;
  });

  test('正文与细纲都改了名，内容一个字节不动', () => {
    assert.equal(r.isError, false, r.text);
    assert.equal(t.has(CH1), false);
    assert.equal(t.read('chapters/001-大雪.txt'), CH1_TEXT);
    assert.equal(t.read('.novelwarden/summaries/001-大雪.md'), P1_TEXT);
  });

  test('章号不变，章名取新文件名', async () => {
    project.invalidate();
    const ch = await project.getChapter(1);
    assert.equal(ch.title, '大雪');
    assert.equal((await project.getPlot(1)).relPath, '.novelwarden/summaries/001-大雪.md');
  });

  test('改动账记成两条「改名」，都没改内容', () => {
    assert.deepEqual(
      changes.files.map((f) => [f.status, f.from, f.path, f.edited]),
      [
        ['moved', P1, '.novelwarden/summaries/001-大雪.md', undefined],
        ['moved', CH1, 'chapters/001-大雪.txt', undefined],
      ]
    );
  });

  test('回执说清改成了什么，列出正文里还写着「雪夜」的那一行（不替换）', () => {
    assert.ok(r.text.includes('已改名：第 1 章「雪夜」 → chapter:1'), r.text);
    assert.ok(r.text.includes('chapter:1#1  林昭在雪夜进了青崖镇。'), r.text);
  });

  test('作者撤销这一步：两份都改回原名，内容不变', async () => {
    const row = lastRow();
    await controller.handle({ type: 'undoAgentStep', turnId: lastTurn().id, callId: row.callId });
    assert.ok(row.undone && row.undone.summary.includes('已放回 2 份'), JSON.stringify(row.undone));
    assert.equal(t.read(CH1), CH1_TEXT);
    assert.equal(t.read(P1), P1_TEXT);
    assert.equal(t.has('chapters/001-大雪.txt'), false);
    assert.equal(t.has('.novelwarden/summaries/001-大雪.md'), false);
  });
});

describe('还没有正文的章：plot:N 改细纲的文件名', () => {
  test('改了名，内容不动', async () => {
    const r = await call('rename', { target: 'plot:5', name: '远行' });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.has(P5), false);
    assert.equal(t.read('.novelwarden/summaries/005-远行.md'), '## 梗概\n\n北行。\n');
  });

  test('无标题细纲留着 title: []：先拒、指路整理；整理掉之后放行', async () => {
    const r1 = await call('rename', { target: 'plot:7', name: '北归' });
    assert.equal(r1.isError, true);
    assert.ok(r1.text.includes('title: []') && r1.text.includes('整理名字副本'), r1.text);
    assert.equal(t.read(P7), P7_TEXT);
    assert.equal(await new bundle.ws.Workspace(project).dropNameCopies(P7, 'plot'), true);
    const r2 = await call('rename', { target: 'plot:7', name: '北归' });
    assert.equal(r2.isError, false, r2.text);
    assert.equal(t.has(P7), false);
    assert.equal(t.read('.novelwarden/summaries/007-北归.md'), P7_TEXT.replace('title: []\n', ''));
  });
});

describe('角色卡', () => {
  let r;
  before(async () => {
    r = await call('rename', { target: 'character:林昭', name: '林朝' });
  });

  test('改了文件名，卡的内容不动，名字跟着文件名', async () => {
    assert.equal(r.isError, false, r.text);
    assert.equal(t.has(CARD), false);
    assert.equal(t.read('.novelwarden/characters/林朝.md'), CARD_TEXT);
    project.invalidate();
    assert.ok((await project.listCharacters()).some((c) => c.name === '林朝' && c.aliases.includes('阿昭')));
  });

  test('回执列出全书还写着旧名字的地方（不替换）', () => {
    assert.ok(r.text.includes('还有这些地方写着旧名字「林昭」，没替换'), r.text);
    assert.ok(r.text.includes('chapter:1#1  林昭在雪夜进了青崖镇。'), r.text);
    assert.ok(r.text.includes('plot:1#'), r.text);
    assert.equal(t.read(CH1), CH1_TEXT);
  });

  test('新名字是别的卡的别名：拒，什么都不动', async () => {
    const before_ = t.read('.novelwarden/characters/沈青.md');
    const r2 = await call('rename', { target: 'character:沈青', name: '阿昭' });
    assert.equal(r2.isError, true);
    assert.ok(r2.text.includes('「阿昭」是「林朝」的别名'), r2.text);
    assert.equal(t.read('.novelwarden/characters/沈青.md'), before_);
    assert.equal(t.has('.novelwarden/characters/阿昭.md'), false);
  });

  test('新名字是别的卡的名字：拒', async () => {
    const r2 = await call('rename', { target: 'character:沈青', name: '林朝' });
    assert.equal(r2.isError, true);
    assert.ok(r2.text.includes('已经有一张卡叫「林朝」'), r2.text);
  });

  test('名字不能原样当文件名：拒', async () => {
    const r2 = await call('rename', { target: 'character:沈青', name: '沈/青' });
    assert.equal(r2.isError, true);
    assert.ok(r2.text.includes('名字就是文件名'), r2.text);
    assert.ok(t.has('.novelwarden/characters/沈青.md'));
  });

  test('卡里还留着旧版本的名字副本：拒，指路整理名字副本', async () => {
    const r2 = await call('rename', { target: 'character:老周', name: '周掌柜' });
    assert.equal(r2.isError, true);
    assert.ok(r2.text.includes('整理名字副本'), r2.text);
    assert.ok(t.has('.novelwarden/characters/老周.md'));
    assert.equal(t.has('.novelwarden/characters/周掌柜.md'), false);
  });
});

describe('设定与叙事线', () => {
  test('设定挪到已有的分类、顺便改名', async () => {
    const r = await call('rename', { target: 'lore:地点/青崖镇', name: '物品/青崖镇志' });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.has(LORE), false);
    assert.equal(t.read('.novelwarden/lore/物品/青崖镇志.md'), LORE_TEXT);
  });

  test('不存在的分类：拒', async () => {
    const r = await call('rename', { target: 'lore:物品/玉佩', name: '法宝/玉佩' });
    assert.equal(r.isError, true);
    assert.ok(r.text.includes('没有「法宝」这个分类'), r.text);
    assert.ok(t.has('.novelwarden/lore/物品/玉佩.md'));
  });

  test('新名字是别的设定的关键词：拒', async () => {
    const r = await call('rename', { target: 'lore:物品/青崖镇志', name: '半只鹤' });
    assert.equal(r.isError, true);
    assert.ok(r.text.includes('是设定「玉佩」的关键词'), r.text);
  });

  test('叙事线改名；保留名拒', async () => {
    const r = await call('rename', { target: 'thread:玉佩的来历', name: '玉佩之谜' });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.has(THREAD), false);
    assert.ok(t.has('.novelwarden/threads/玉佩之谜.md'));
    const r2 = await call('rename', { target: 'thread:玉佩之谜', name: '未归属的伏笔' });
    assert.equal(r2.isError, true);
    assert.ok(t.has('.novelwarden/threads/玉佩之谜.md'));
  });
});

describe('参数', () => {
  test('带 #小节、改固定文件、缺 name：拿锁之前就拒', async () => {
    for (const [args, word] of [
      [{ target: 'character:林朝#身份', name: '甲' }, '#小节'],
      [{ target: 'style', name: '甲' }, '固定文件名'],
      [{ target: 'character:林朝' }, 'name 必填'],
    ]) {
      const r = await call('rename', args);
      assert.equal(r.isError, true, JSON.stringify(args));
      assert.ok(r.text.includes(word), r.text);
    }
  });
});
