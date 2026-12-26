/**
 * `novelwarden mcp stdio` 桥接器（mcpStdio.ts）的单测：地址怎么拼、每一行怎么转、出错时回什么。
 * 对着真实服务跑通一整轮（进度通知、关会话）在 tests/integration/shells/mcpGrants.test.js。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const { resolveMcpEndpointUrl, runMcpStdio } = loadModule('src/shells/standalone/mcpStdio.ts');

const json = (body, headers = {}, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** 把几段输入喂给桥接器，跑到输入结束。`reply(报文, 请求)` 给出服务端的应答；关会话那一下只记账。 */
async function run(chunks, reply, { env = {}, url = 'http://127.0.0.1:3680', project, signal } = {}) {
  const requests = [];
  const out = [];
  let err = '';
  const code = await runMcpStdio(
    { url, project },
    {
      env,
      signal,
      stdin: (async function* () {
        yield* chunks;
      })(),
      stdout: (s) => out.push(s),
      stderr: (s) => (err += s),
      fetch: async (target, init) => {
        const req = { url: String(target), method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) };
        requests.push(req);
        return init.method === 'DELETE' ? new Response(null, { status: 204 }) : reply(req.body, req);
      },
    }
  );
  assert.ok(out.every((s) => s.endsWith('\n') && s.indexOf('\n') === s.length - 1), '标准输出每次正好一行');
  return { code, requests, out: out.map((s) => JSON.parse(s)), err };
}

const line = (msg) => `${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`;

describe('resolveMcpEndpointUrl', () => {
  test('补上 /mcp、不重复补，工程目录进 ?project=', () => {
    assert.equal(resolveMcpEndpointUrl('http://127.0.0.1:3680'), 'http://127.0.0.1:3680/mcp');
    assert.equal(resolveMcpEndpointUrl(' http://127.0.0.1:3680/mcp/ '), 'http://127.0.0.1:3680/mcp');
    assert.equal(resolveMcpEndpointUrl('https://novel.example/base/'), 'https://novel.example/base/mcp');
    const u = new URL(resolveMcpEndpointUrl('http://127.0.0.1:3680', '/书/雪 夜'));
    assert.equal(u.searchParams.get('project'), '/书/雪 夜');
  });
});

describe('runMcpStdio', () => {
  test('地址不对：说一句、退出码 2，不发请求', async () => {
    const r = await run([line({ id: 1, method: 'ping' })], () => json({}), { url: '不是地址' });
    assert.equal(r.code, 2);
    assert.match(r.err, /无效的服务地址/);
    assert.deepEqual([r.requests, r.out], [[], []]);
  });

  test('一行拆成几段到、汉字从中间断开、最后一行没有换行：照样一条条转', async () => {
    const bytes = Buffer.from(line({ id: 1, method: 'a', params: { 名: '雪夜' } }) + line({ id: 2, method: 'b' }).trimEnd());
    const cut = bytes.indexOf(Buffer.from('雪')) + 1;
    const r = await run([bytes.subarray(0, cut), bytes.subarray(cut)], (m) => json({ jsonrpc: '2.0', id: m.id, result: m.params ?? {} }));
    assert.equal(r.code, 0);
    assert.deepEqual(r.out.map((m) => m.id).sort(), [1, 2]);
    assert.deepEqual(r.out.find((m) => m.id === 1).result, { 名: '雪夜' });
  });

  test('initialize 没回来之前后面的先等着，之后带上会话号；结束时关会话', async () => {
    const r = await run(
      [line({ id: 1, method: 'initialize' }) + line({ method: 'notifications/initialized' }) + line({ id: 2, method: 'tools/list' })],
      async (m) => {
        if (m.method === 'initialize') {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return json({ jsonrpc: '2.0', id: 1, result: {} }, { 'mcp-session-id': 's-1' });
        }
        return m.id === undefined ? new Response(null, { status: 202 }) : json({ jsonrpc: '2.0', id: m.id, result: {} });
      },
      { env: { NOVELWARDEN_TOKEN: 'tok' } }
    );
    assert.deepEqual(r.requests.map((q) => q.body?.method ?? q.method), ['initialize', 'notifications/initialized', 'tools/list', 'DELETE']);
    assert.deepEqual(r.requests.map((q) => q.headers['mcp-session-id']), [undefined, 's-1', 's-1', 's-1']);
    assert.ok(r.requests.every((q) => q.headers.authorization === 'Bearer tok'));
    assert.deepEqual(r.out.map((m) => m.id), [1, 2]);
  });

  test('SSE：进度与最终回复逐条写出，注释行、读不懂的块跳过', async () => {
    const sse = [
      ': 心跳\n\n',
      'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n',
      'data: 不是 JSON\n\n',
      'data: {"jsonrpc":"2.0",\ndata: "id":3,"result":{}}',
    ].join('');
    const r = await run([line({ id: 3, method: 'tools/call' })], () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } }));
    assert.deepEqual(r.out, [
      { jsonrpc: '2.0', method: 'notifications/progress' },
      { jsonrpc: '2.0', id: 3, result: {} },
    ]);
    assert.match(r.err, /无法解析的 SSE/);
  });

  test('坏行回解析错误，不影响后面的', async () => {
    const r = await run(['{半截\n\n[1]\n', line({ id: 4, method: 'ping' })], (m) => json({ jsonrpc: '2.0', id: m.id, result: {} }));
    assert.deepEqual(r.out.map((m) => m.error?.code ?? m.id), [-32700, -32700, 4]);
    assert.equal(r.requests.length, 1);
  });

  test('服务连不上、回错误码：请求都有回话，通知不回', async () => {
    const down = await run([line({ id: 5, method: 'ping' }) + line({ method: 'notifications/x' })], () => {
      throw new Error('ECONNREFUSED');
    });
    assert.equal(down.code, 0);
    assert.equal(down.out.length, 1);
    assert.deepEqual([down.out[0].id, down.out[0].error.code], [5, -32000]);
    assert.match(down.out[0].error.message, /ECONNREFUSED/);

    const denied = await run([line({ id: 6, method: 'ping' })], () => new Response('Unauthorized', { status: 401 }));
    assert.deepEqual([denied.out[0].id, denied.out[0].error.message], [6, 'Unauthorized']);

    // 服务端自己回了 JSON-RPC 错误：原样带过去，缺的 id 补上
    const rpc = await run([line({ id: 7, method: 'ping' })], () => json({ error: { code: -32001, message: '会话不在了' } }, {}, 404));
    assert.deepEqual(rpc.out[0], { jsonrpc: '2.0', id: 7, error: { code: -32001, message: '会话不在了' } });
  });

  test('外面叫停：在途的请求跟着断，不再写输出，退出码 0', async () => {
    const ctrl = new AbortController();
    const out = [];
    const code = await runMcpStdio(
      { url: 'http://127.0.0.1:3680' },
      {
        env: {},
        signal: ctrl.signal,
        stdin: (async function* () {
          yield line({ id: 8, method: 'tools/call' });
        })(),
        stdout: (s) => out.push(s),
        stderr: () => undefined,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            ctrl.abort();
          }),
      }
    );
    assert.equal(code, 0);
    assert.deepEqual(out, []);
  });
});
