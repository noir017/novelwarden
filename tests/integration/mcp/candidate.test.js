/**
 * 候选稿走 MCP 执行端（controller/mcp.ts）的样子：几个写手同时交稿、只有写回进改动账。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 生成位被占时，两个写手照样同时向两份稿交稿 | 候选稿的改动报 `auto`，不排全局那把锁 |
 * | 候选稿的改动不进对话页、不记账、不存历史、不通知 Git 同步 | 第 25 条的例外 |
 * | 写回占生成位、记进改动账、撤销得了；撤销后同一版还能再写回 | 撤销退的是章节，候选稿的记录不在账上 |
 * | 写回途中作者存了盘：拒写，账上不把作者的字算成这一步的改动 | 算进去的话，撤销会把作者的字退掉 |
 * | 写回之后丢了响应再提交：不多一份历史、账上没有改动 | 重试不重复写 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const { AsyncResource } = require('node:async_hooks');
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
/** 作者那一侧的保存：在 agent 这一步的异步作用域之外跑，与编辑器发来的消息一样。 */
const outside = new AsyncResource('author');
const author = (rel, text, base) =>
  outside.runInAsyncScope(() => new b.ws.Workspace(project).write(rel, { text }, { mode: 'overwrite', review: false, baseHash: b.fsm.hash(base) }));
const rows = () => controller.current.turns.filter((x) => x.mcp).flatMap((turn) => turn.segments.map((s) => ({ turnId: turn.id, ...s.call })));

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    controller: './src/core/controller/index.ts',
    history: './src/core/workspace/history.ts',
    ws: './src/core/workspace/index.ts',
    mcp: './src/core/mcp/index.ts',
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

describe('写手从两种传输同时交稿', () => {
  /** MCP 与 REST 的处理器都接在同一个执行端上，与独立版一样。 */
  const clients = async () => {
    const at = (p) => `http://127.0.0.1:5000${p}`;
    const post = (url, body, headers = {}) =>
      new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body) });
    const mcp = b.mcp.createNovelMcp(() => backend);
    const rest = b.mcp.createNovelRest(() => backend);
    const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
    const init = await mcp.handle(post(at('/mcp'), rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: '甲' } })));
    const sid = { 'mcp-session-id': init.headers.get('mcp-session-id') };
    return {
      async mcp(name, args) {
        const raw = await (await mcp.handle(post(at('/mcp'), rpc('tools/call', { name, arguments: args }), sid))).text();
        const body = raw.startsWith('{') ? raw : raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).find((l) => l.includes('"result"'));
        const { result } = JSON.parse(body);
        return { text: result.content[0].text, isError: result.isError === true };
      },
      async rest(name, args) {
        const body = await (await rest.handle(post(at(`/api/tools/${name}`), args))).json();
        return { text: body.text, isError: !body.ok };
      },
    };
  };

  test('生成位被占着：一个走 MCP、一个走 REST，各向自己那份稿交一批 edits，都成', async () => {
    const via = await clients();
    const [x, y] = [await open('chapter:1'), await open('chapter:1')];
    const lease = controller.beginGeneration('对话页的生成');
    try {
      const [a, z] = await Promise.all([
        via.mcp('edit', { target: x, edits: [{ old: '走了过去', new: '走过去' }, { old: '雨停了', new: '雨住了' }] }),
        via.rest('edit', { target: y, edits: [{ old: '走了过去', new: '跑过去' }, { old: '雨停了', new: '雨歇了' }] }),
      ]);
      for (const r of [a, z]) {
        assert.equal(r.isError, false, r.text);
        assert.match(r.text, /@2（.*替换 2 处）/);
      }
      assert.match((await via.rest('read', { target: refOf(a.text) })).text, /他走过去。[\s\S]*雨住了/);
      assert.match((await via.mcp('read', { target: refOf(z.text) })).text, /他跑过去。[\s\S]*雨歇了/);
      // 写盘档的照旧要等：占着位的人看得见。
      assert.match((await via.rest('edit', { target: 'chapter:1', old: '雨停了', new: 'x' })).text, /对话页的生成/);
    } finally {
      lease.release();
    }
    assert.equal(t.read(CH1), TEXT1);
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

  test('写回途中作者存了盘：拒写，这一步账上没有改动，作者的字撤销不掉', async () => {
    const base = t.read(CH2);
    const mine = `${base}作者刚加的一句。\n`;
    const edited = await ok('edit', { target: await open('chapter:2'), old: '走了过去', new: '走过去' });
    const { open: real } = fsp;
    let fired = false;
    fsp.open = async (...args) => {
      if (!fired && /chapters[\\/][^\\/]*\.nwtmp$/.test(String(args[0]))) {
        fired = true;
        // 作者在编辑器里按保存：走消息，不占生成位，也不在 agent 那一步的账里。
        await author(CH2, mine, base);
      }
      return real(...args);
    };
    let r;
    try {
      r = await call('candidate', { action: 'apply', target: refOf(edited), baseHash: b.fsm.hash(base), expectedTextHash: textHash(edited) });
    } finally {
      fsp.open = real;
    }
    assert.ok(fired);
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /刚刚又被改过，不覆盖/);
    assert.doesNotMatch(r.text, /这一步的改动/);
    assert.equal(t.read(CH2), mine);
    assert.equal(rows().at(-1).changes, undefined);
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
