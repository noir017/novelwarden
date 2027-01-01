/**
 * MCP 协议层（`src/core/mcp/server.ts` + `http.ts`）：**只测协议，不碰工程。**
 *
 * 执行端是一个假的 `McpBackend`——真的那一份（绑在 `ChatController` 上）在
 * `tests/integration/mcp/backend.test.js`。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | initialize | 版本协商、回会话 id、带上使用说明 |
 * | tools/list | 十三个工具；`costly` / `mutating` 落成 readOnlyHint / destructiveHint |
 * | tools/call | 参数原样转给执行端；出错走 `isError`，不走 JSON-RPC 错误 |
 * | 没打开工程 | 回一句能照着做的话，`isError` |
 * | 状态简报 | 第一次必贴；没变不贴；变了再贴 |
 * | 取消 | `notifications/cancelled` 与连接断开都中断那一次调用 |
 * | HTTP | 通知 202、坏 JSON 400、认不出的会话 404、DELETE 结束会话、GET 405、跨源 403 |
 * | 会话空闲回收 | 一天没动静的清掉；用过的、还有调用在跑的留着 |
 * | 长调用 | `tools/call` 回 SSE：响应头先回、跑的期间发进度、读的一方走了就中断；只收 JSON 的照旧 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');

const URL_ = 'http://127.0.0.1:5000/mcp';

/** 可编程的执行端。`calls` 记下每一次调用，`brief` 可随时改。 */
function fakeBackend() {
  const b = {
    calls: [],
    brief: '# 当前工程\n下一步：写第 1 章细纲',
    reply: (name) => ({ text: `ran ${name}`, isError: false }),
    /** 给了就在调用里等它（测取消）。 */
    hold: undefined,
    backend: {
      call: async (name, args, signal, origin, client, memo) => {
        b.calls.push({ name, args, signal, memo });
        if (b.hold) {
          await b.hold(signal);
        }
        return b.reply(name, args);
      },
      brief: async () => b.brief,
    },
  };
  return b;
}

function makeHandler({ backend, allowOrigin, heartbeatMs } = {}) {
  return mcp.createNovelMcp(() => backend, { ...(allowOrigin ? { allowOrigin } : {}), ...(heartbeatMs ? { heartbeatMs } : {}) });
}

/** SSE 正文 → 逐条事件（只认 `data:` 行）。 */
function sseEvents(text) {
  return text
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)));
}

/**
 * `tools/call` 回的是 SSE：把其中的回复（不含进度通知）重新包成一份 JSON 响应，
 * 其余用例照旧 `res.json()`。
 */
async function post(handler, body, headers = {}) {
  const res = await handler.handle(
    new Request(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );
  if (!(res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    return res;
  }
  const replies = sseEvents(await res.text()).filter((m) => m.method === undefined);
  return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]), { status: res.status, headers: res.headers });
}

let nextId = 1;
const rpc = (method, params = {}) => ({ jsonrpc: '2.0', id: nextId++, method, params });

/** initialize 一次，返回会话 id。 */
async function open(handler) {
  const res = await post(handler, rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test' } }));
  return res.headers.get('mcp-session-id');
}

async function call(handler, sid, name, args = {}) {
  const res = await post(handler, rpc('tools/call', { name, arguments: args }), sid ? { 'mcp-session-id': sid } : {});
  return (await res.json()).result;
}

describe('initialize', () => {
  test('认得的版本原样回，带会话 id 与说明', async () => {
    const h = makeHandler({ backend: fakeBackend().backend });
    const res = await post(h, rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'x' } }));
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('mcp-session-id'));
    const body = await res.json();
    assert.equal(body.result.protocolVersion, '2025-03-26');
    assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
    assert.equal(body.result.serverInfo.name, 'novelwarden');
    assert.ok(body.result.instructions.includes('write'), body.result.instructions);
  });

  test('认不出的版本回我们最新的那个', async () => {
    const h = makeHandler({ backend: fakeBackend().backend });
    const body = await (await post(h, rpc('initialize', { protocolVersion: '1999-01-01' }))).json();
    assert.equal(body.result.protocolVersion, mcp.PROTOCOL_VERSIONS[0]);
  });
});

describe('tools/list', () => {
  let tools;
  test('十三个工具，按模型看到的顺序', async () => {
    const h = makeHandler({ backend: fakeBackend().backend });
    const sid = await open(h);
    const body = await (await post(h, rpc('tools/list'), { 'mcp-session-id': sid })).json();
    tools = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));
    assert.deepEqual(Object.keys(tools), [
      'catalog',
      'read',
      'search',
      'brief',
      'check',
      'impact',
      'write',
      'edit',
      'rename',
      'sync',
      'annotations',
      'ledger',
      'candidate',
    ]);
  });

  test('参数 schema 原样给成 inputSchema', () => {
    assert.equal(tools.read.inputSchema.type, 'object');
    assert.ok(tools.read.inputSchema.properties.target, JSON.stringify(tools.read.inputSchema));
  });

  test('查询只读，写盘有破坏性', () => {
    assert.equal(tools.read.annotations.readOnlyHint, true);
    assert.equal(tools.read.annotations.destructiveHint, false);
    assert.equal(tools.write.annotations.readOnlyHint, false);
    assert.equal(tools.write.annotations.destructiveHint, true);
  });

  // 工具级的两个标记由动作表推出来：有一个动作不是 auto 就 mutating（批注的 reply 写盘）。
  test('带 action 的工具：标记由动作表推出', () => {
    assert.equal(tools.annotations.annotations.readOnlyHint, false);
    assert.equal(tools.annotations.annotations.destructiveHint, true);
  });

  test('带 action 的工具：action 必填且是枚举', () => {
    const schema = tools.annotations.inputSchema;
    assert.deepEqual(schema.required, ['action']);
    assert.deepEqual(schema.properties.action.enum, ['list', 'open', 'resolve', 'reopen', 'done']);
  });

  // 唯一调模型的那一个：写盘、必填整数章号，另有可选的「未改剧情」「标为已同步」开关与配它们用的正文指纹。
  test('sync：写盘，必填的整数 chapter 与可选的 plotUnchanged / markSynced / facts / factEdits / expectedTextHash / expectedPlotHash', () => {
    assert.equal(tools.sync.annotations.readOnlyHint, false);
    assert.equal(tools.sync.annotations.destructiveHint, true);
    assert.deepEqual(tools.sync.inputSchema.required, ['chapter']);
    assert.deepEqual(Object.keys(tools.sync.inputSchema.properties), [
      'chapter',
      'plotUnchanged',
      'markSynced',
      'facts',
      'factEdits',
      'expectedTextHash',
      'expectedPlotHash',
    ]);
    assert.equal(tools.sync.inputSchema.properties.chapter.type, 'integer');
    assert.equal(tools.sync.inputSchema.properties.plotUnchanged.type, 'boolean');
    assert.equal(tools.sync.inputSchema.properties.markSynced.type, 'boolean');
    assert.deepEqual(tools.sync.inputSchema.properties.facts.items.required, ['statement', 'evidence']);
    assert.deepEqual(tools.sync.inputSchema.properties.factEdits.items.required, ['op']);
    assert.deepEqual(tools.sync.inputSchema.properties.factEdits.items.properties.op.enum, ['add', 'replace', 'remove']);
    assert.equal(tools.sync.inputSchema.properties.expectedTextHash.type, 'string');
    assert.equal(tools.sync.inputSchema.properties.expectedPlotHash.type, 'string');
  });

  test('没打开工程也列得出来', async () => {
    const h = makeHandler({ backend: undefined });
    const body = await (await post(h, rpc('tools/list'))).json();
    assert.equal(body.result.tools.length, 13);
  });
});

describe('tools/call', () => {
  test('参数原样转给执行端，结果放进 text 内容块', async () => {
    const b = fakeBackend();
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const r = await call(h, sid, 'read', { path: 'a.md' });
    assert.deepEqual(b.calls.map((c) => [c.name, c.args]), [['read', { path: 'a.md' }]]);
    assert.equal(r.isError, false);
    assert.equal(r.content[0].type, 'text');
    assert.ok(r.content[0].text.startsWith('ran read'), r.content[0].text);
  });

  test('执行端报错走 isError，不是 JSON-RPC 错误', async () => {
    const b = fakeBackend();
    b.reply = () => ({ text: '没有这个文件', isError: true });
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const res = await post(h, rpc('tools/call', { name: 'read', arguments: {} }), { 'mcp-session-id': sid });
    const body = await res.json();
    assert.equal(body.error, undefined);
    assert.equal(body.result.isError, true);
    assert.ok(body.result.content[0].text.startsWith('没有这个文件'));
  });

  test('没打开工程：说清楚，isError', async () => {
    const h = makeHandler({ backend: undefined });
    const r = await call(h, undefined, 'read', { path: 'a.md' });
    assert.equal(r.isError, true);
    assert.ok(r.content[0].text.includes('打开'), r.content[0].text);
  });

  test('缺 name 是参数错误', async () => {
    const h = makeHandler({ backend: fakeBackend().backend });
    const body = await (await post(h, rpc('tools/call', {}))).json();
    assert.equal(body.error.code, -32602);
  });

  test('地址上的 ?project= 交给壳挑工程；那个工程没开着时说出是哪个', async () => {
    const asked = [];
    const b = fakeBackend();
    const h = mcp.createNovelMcp((project) => {
      asked.push(project);
      return project === 'D:/books/a' ? b.backend : undefined;
    });
    const at = (query, body) =>
      h.handle(
        new Request(`${URL_}${query}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      );
    const ok = (await (await at('?project=D%3A%2Fbooks%2Fa', rpc('tools/call', { name: 'read', arguments: {} }))).json()).result;
    assert.equal(ok.isError, false);
    const miss = (await (await at('?project=D%3A%2Fbooks%2Fb', rpc('tools/call', { name: 'read', arguments: {} }))).json()).result;
    assert.equal(miss.isError, true);
    assert.ok(miss.content[0].text.includes('D:/books/b'), miss.content[0].text);
    await at('', rpc('tools/call', { name: 'read', arguments: {} }));
    assert.deepEqual(asked, ['D:/books/a', 'D:/books/b', undefined]);
  });
});

describe('状态简报：变了才贴', () => {
  const b = fakeBackend();
  const h = makeHandler({ backend: b.backend });
  let sid;

  test('会话的第一次调用必贴', async () => {
    sid = await open(h);
    const r = await call(h, sid, 'catalog');
    assert.ok(r.content[0].text.endsWith(b.brief), r.content[0].text);
  });

  test('没变不贴', async () => {
    const r = await call(h, sid, 'read');
    assert.equal(r.content[0].text, 'ran read');
  });

  test('变了再贴', async () => {
    b.brief = '# 当前工程\n下一步：写第 1 章正文';
    const r = await call(h, sid, 'generate');
    assert.ok(r.content[0].text.endsWith('写第 1 章正文'), r.content[0].text);
  });

  test('另一条会话从头算', async () => {
    const other = await open(h);
    const r = await call(h, other, 'catalog');
    assert.ok(r.content[0].text.endsWith(b.brief), r.content[0].text);
  });
});

describe('取消', () => {
  test('notifications/cancelled 中断那一次调用', async () => {
    const b = fakeBackend();
    let aborted = false;
    b.hold = (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          resolve();
        });
      });
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const req = rpc('tools/call', { name: 'generate', arguments: {} });
    const pending = post(h, req, { 'mcp-session-id': sid });
    while (b.calls.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const note = await post(
      h,
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: req.id } },
      { 'mcp-session-id': sid }
    );
    assert.equal(note.status, 202);
    await pending;
    assert.ok(aborted);
  });

  test('连接断开也中断', async () => {
    const b = fakeBackend();
    let aborted = false;
    b.hold = (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          resolve();
        });
      });
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const ctrl = new AbortController();
    const pending = h.handle(
      new Request(URL_, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'mcp-session-id': sid },
        body: JSON.stringify(rpc('tools/call', { name: 'generate', arguments: {} })),
        signal: ctrl.signal,
      })
    );
    while (b.calls.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }
    ctrl.abort();
    await pending;
    assert.ok(aborted);
  });
});

describe('HTTP', () => {
  const h = makeHandler({ backend: fakeBackend().backend });

  test('只有通知：202，没有正文', async () => {
    const sid = await open(h);
    const res = await post(h, { jsonrpc: '2.0', method: 'notifications/initialized' }, { 'mcp-session-id': sid });
    assert.equal(res.status, 202);
    assert.equal(await res.text(), '');
  });

  test('坏 JSON：400 + parse error', async () => {
    const res = await post(h, '{oops');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, -32700);
  });

  test('认不出的会话：404（客户端会重新 initialize）', async () => {
    const res = await post(h, rpc('ping'), { 'mcp-session-id': 'gone' });
    assert.equal(res.status, 404);
  });

  test('批量：一条请求一条回复', async () => {
    const sid = await open(h);
    const res = await post(h, [rpc('ping'), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('ping')], {
      'mcp-session-id': sid,
    });
    const body = await res.json();
    assert.ok(Array.isArray(body));
    assert.equal(body.length, 2);
    assert.deepEqual(body[0].result, {});
  });

  test('认不出的方法：-32601', async () => {
    const body = await (await post(h, rpc('resources/list'))).json();
    assert.equal(body.error.code, -32601);
  });

  test('DELETE 结束会话，之后它就认不出了', async () => {
    const sid = await open(h);
    const del = await h.handle(new Request(URL_, { method: 'DELETE', headers: { 'mcp-session-id': sid } }));
    assert.equal(del.status, 200);
    const res = await post(h, rpc('ping'), { 'mcp-session-id': sid });
    assert.equal(res.status, 404);
  });

  test('GET（服务端推送流）不支持：405', async () => {
    const res = await h.handle(new Request(URL_, { method: 'GET' }));
    assert.equal(res.status, 405);
  });

  test('跨源请求：403；命令行客户端不带 Origin，放过', async () => {
    const guarded = makeHandler({ backend: fakeBackend().backend, allowOrigin: (o) => !o || o === 'http://127.0.0.1:5000' });
    const evil = await post(guarded, rpc('ping'), { origin: 'http://evil.example' });
    assert.equal(evil.status, 403);
    const cli = await post(guarded, rpc('ping'));
    assert.equal(cli.status, 200);
  });
});

// 不发 DELETE 就走掉的客户端（关终端、崩了）每连一次就留下一个会话，长跑的服务只增不减。
describe('会话空闲回收', () => {
  const HOUR = 3600_000;
  const alive = async (h, sid) => (await post(h, rpc('ping'), { 'mcp-session-id': sid })).status === 200;

  test('一天没动静的会话，下一个客户端连上来时清掉；期间用过的留着', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const h = makeHandler({ backend: fakeBackend().backend });
    const [gone, used] = [await open(h), await open(h)];
    t.mock.timers.tick(20 * HOUR);
    assert.ok(await alive(h, used));
    t.mock.timers.tick(5 * HOUR);
    const fresh = await open(h);
    assert.ok(await alive(h, used));
    assert.ok(await alive(h, fresh));
    // 与服务重启过一样回 404，客户端照规范重新 initialize。
    assert.equal(await alive(h, gone), false);
  });

  test('隔了一夜（不到一天）再用：会话还在', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const h = makeHandler({ backend: fakeBackend().backend });
    const sid = await open(h);
    t.mock.timers.tick(14 * HOUR);
    await open(h);
    assert.ok(await alive(h, sid));
  });

  test('还有调用在跑的不清，也不中断那次调用', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const b = fakeBackend();
    let release;
    b.hold = () => new Promise((r) => (release = r));
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const call = post(h, rpc('tools/call', { name: 'catalog', arguments: {} }), { 'mcp-session-id': sid });
    while (!release) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(30 * HOUR);
    await open(h);
    assert.equal(b.calls[0].signal.aborted, false);
    release();
    assert.match((await (await call).json()).result.content[0].text, /ran catalog/);
    assert.ok(await alive(h, sid));
  });
});

describe('长调用走 SSE', () => {
  const raw = (h, body, headers = {}) =>
    h.handle(
      new Request(URL_, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      })
    );

  test('tools/call：先回响应头，跑的期间带 progressToken 发进度，跑完发回复', async () => {
    const b = fakeBackend();
    let release;
    b.hold = () => new Promise((r) => (release = r));
    const h = makeHandler({ backend: b.backend, heartbeatMs: 10 });
    const sid = await open(h);
    // 调用还没跑完，响应头已经回来了
    const res = await raw(h, rpc('tools/call', { name: 'generate', arguments: {}, _meta: { progressToken: 'p1' } }), { 'mcp-session-id': sid });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(res.headers.get('mcp-session-id'), sid);
    await new Promise((r) => setTimeout(r, 60));
    release();
    const events = sseEvents(await res.text());
    const progress = events.filter((e) => e.method === 'notifications/progress');
    assert.ok(progress.length >= 2, `进度只有 ${progress.length} 条`);
    assert.ok(progress.every((e) => e.params.progressToken === 'p1'));
    assert.ok(progress[1].params.progress > progress[0].params.progress, '进度要递增');
    const last = events[events.length - 1];
    assert.equal(last.result.content[0].text.startsWith('ran generate'), true);
  });

  test('没带 progressToken：只发 SSE 注释保活', async () => {
    const b = fakeBackend();
    b.hold = () => new Promise((r) => setTimeout(r, 40));
    const h = makeHandler({ backend: b.backend, heartbeatMs: 10 });
    const sid = await open(h);
    const text = await (await raw(h, rpc('tools/call', { name: 'catalog', arguments: {} }), { 'mcp-session-id': sid })).text();
    assert.match(text, /^: running$/m);
    assert.equal(sseEvents(text).length, 1);
  });

  test('客户端只收 JSON：照旧回整份 JSON', async () => {
    const h = makeHandler({ backend: fakeBackend().backend });
    const sid = await open(h);
    const res = await raw(h, rpc('tools/call', { name: 'catalog', arguments: {} }), { 'mcp-session-id': sid, accept: 'application/json' });
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal((await res.json()).result.isError, false);
  });

  test('读流的一方走了：中断那一次调用', async () => {
    const b = fakeBackend();
    let aborted = false;
    b.hold = (signal) => new Promise((r) => signal.addEventListener('abort', () => ((aborted = true), r())));
    const h = makeHandler({ backend: b.backend });
    const sid = await open(h);
    const res = await raw(h, rpc('tools/call', { name: 'generate', arguments: {} }), { 'mcp-session-id': sid });
    while (b.calls.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await res.body.cancel();
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(aborted);
  });
});

describe('会话小本子：执行端跨调用记事的地方', () => {
  test('同一会话的几次调用拿到同一份；换会话是另一份', async () => {
    const f = fakeBackend();
    const h = makeHandler({ backend: f.backend });
    const a = await open(h);
    const b = await open(h);
    await call(h, a, 'brief', { chapter: 1 });
    await call(h, a, 'write', {});
    await call(h, b, 'write', {});
    const [m1, m2, m3] = f.calls.map((c) => c.memo);
    assert.ok(m1 instanceof Map);
    assert.equal(m1, m2);
    assert.notEqual(m1, m3);
  });

  test('不带会话 id 的请求不给（记了也白记）', async () => {
    const f = fakeBackend();
    const h = makeHandler({ backend: f.backend });
    await call(h, undefined, 'write', {});
    assert.equal(f.calls[0].memo, undefined);
  });
});
