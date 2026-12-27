/**
 * 候选稿走 MCP 执行端（controller/mcp.ts）的样子：几个写手同时交稿、只有写回进改动账。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 生成位被占时，两个写手照样同时向两份稿交稿 | 候选稿的改动报 `auto`，不排全局那把锁 |
 * | 候选稿的改动不进对话页、不记账、不存历史、不通知 Git 同步 | 第 25 条的例外 |
 * | 写回占生成位、记进改动账、撤销得了；撤销后同一版还能再写回 | 撤销退的是章节，候选稿的记录不在账上 |
 * | 写回之后丢了响应再提交：不多一份历史、账上没有改动 | 重试不重复写 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-开端.txt';
const CH2 = 'chapters/002-雨夜.txt';
const TEXT1 = '他走了过去。\r\n\r\n雨停了。\r\n';
const TEXT2 = '她走了过去。\n';

let b;
let t;
let project;
let controller;
let backend;
let posted = [];
let saved = [];

const call = (name, args, client = '写手') => backend.call(name, args, new AbortController().signal, undefined, client);
const ok = async (name, args, client) => {
  const r = await call(name, args, client);
  assert.equal(r.isError, false, r.text);
  return r.text;
};
const refOf = (text) => /candidate:[a-z0-9]{6}@\d+/.exec(text)[0];
const textHash = (text) => /正文指纹 ([0-9a-f]{16})/.exec(text)[1];
const open = async (target) => refOf(await ok('candidate', { action: 'create', target, mode: 'copy' }));
const rows = () => controller.current.turns.filter((x) => x.mcp).flatMap((turn) => turn.segments.map((s) => ({ turnId: turn.id, ...s.call })));

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    controller: './src/core/controller/index.ts',
    history: './src/core/workspace/history.ts',
    db: './src/core/runtime/db.ts',
  });
  b.host.initHost(makeFakeHost({ name: 'standalone', settings: () => ({}) }).host);
  t = await makeTempProject(b.project, { prefix: 'mcp-candidate' });
  project = t.project;
  t.write(CH1, TEXT1);
  t.write(CH2, TEXT2);
  controller = new b.controller.ChatController(project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
  controller.notifyFileSaved = (rel) => saved.push(rel);
  backend = b.controller.createMcpBackend(controller);
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, b?.db);
});

describe('写手同时交稿', () => {
  test('生成位被占着：两份稿（同一章也行）同时交，都成；写回要等', async () => {
    const lease = controller.beginGeneration('对话页的生成');
    try {
      const [x, y, z] = [await open('chapter:1'), await open('chapter:1'), await open('chapter:2')];
      const out = await Promise.all([
        ok('edit', { target: x, old: '走了过去', new: '走过去' }, '甲'),
        ok('write', { target: y, content: '另一种写法。\n' }, '乙'),
        ok('edit', { target: z, old: '走了过去', new: '奔过去' }, '丙'),
      ]);
      assert.ok(out.every((text) => refOf(text).endsWith('@2')), out.join('\n'));
      const busy = await call('candidate', {
        action: 'apply',
        target: refOf(out[0]),
        baseHash: b.fsm.hash(TEXT1),
        expectedTextHash: textHash(out[0]),
      });
      assert.equal(busy.isError, true);
      assert.match(busy.text, /对话页的生成/);
    } finally {
      lease.release();
    }
    assert.equal(t.read(CH1), TEXT1);
    assert.equal(t.read(CH2), TEXT2);
    // 对话页上什么都没多，也没通知过 Git 自动同步。
    assert.deepEqual(rows(), []);
    assert.deepEqual(posted.filter((m) => ['toolCall', 'toolResult', 'busy', 'turnDone'].includes(m.type)), []);
    assert.deepEqual(saved, []);
    assert.deepEqual(await b.history.listSnapshots(project, CH1), []);
  });
});

describe('写回', () => {
  test('进改动账、撤销得了；重复提交不再写；撤销之后同一版还能再写回', async () => {
    const edited = await ok('edit', { target: await open('chapter:1'), old: '走了过去', new: '走过去' });
    const args = { action: 'apply', target: refOf(edited), baseHash: b.fsm.hash(TEXT1), expectedTextHash: textHash(edited) };
    const want = TEXT1.replace('走了过去', '走过去');

    const first = await ok('candidate', args, '统筹');
    assert.match(first, /这一步的改动（作者可以在 Novelwarden 对话页上撤销）：\n- 修改 chapter:1/);
    assert.equal(t.read(CH1), want);
    assert.deepEqual(saved, [CH1]);
    const row = rows().at(-1);
    assert.match(row.title, /把候选稿 candidate:.*@2 写回正式章节/);
    // 账上只有正式章节：候选稿自己的文件不许出现，按文件撤销会把它搬进回收站。
    assert.deepEqual(row.changes.files.map((f) => [f.path, f.status]), [[CH1, 'modified']]);

    const snaps = (await b.history.listSnapshots(project, CH1)).length;
    const again = await ok('candidate', args, '统筹');
    assert.match(again, /没有重复写入/);
    assert.doesNotMatch(again, /这一步的改动/);
    assert.equal((await b.history.listSnapshots(project, CH1)).length, snaps);
    assert.equal(rows().at(-1).changes, undefined);

    await controller.handle({ type: 'undoAgentStep', turnId: row.turnId, callId: row.callId });
    assert.equal(t.read(CH1), TEXT1);
    assert.match(await ok('read', { target: args.target }), /走过去/);

    assert.match(await ok('candidate', args, '统筹'), /已把 .* 写回第 1 章/);
    assert.equal(t.read(CH1), want);
  });

  test('新章写回：撤销把它搬进回收站，之后同一版照样写得回去', async () => {
    const created = await ok('candidate', { action: 'create', target: 'chapter:3', mode: 'new', title: '归途' });
    const text = await ok('write', { target: refOf(created), content: '他回来了。\n' });
    const args = { action: 'apply', target: refOf(text), baseHash: 'absent', expectedTextHash: textHash(text) };
    await ok('candidate', args);
    const row = rows().at(-1);
    assert.deepEqual(row.changes.files.filter((f) => f.path.startsWith('chapters/')).map((f) => f.status), ['created']);
    await controller.handle({ type: 'undoAgentStep', turnId: row.turnId, callId: row.callId });
    assert.equal(t.has('chapters/003-归途.txt'), false);
    await ok('candidate', args);
    assert.equal(t.read('chapters/003-归途.txt'), '他回来了。\n');
  });
});
