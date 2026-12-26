/**
 * 独立版 `/mcp` 授权令牌鉴权、工程锁定、origin 透传与 `novelwarden mcp stdio` 桥接集成测试。
 *
 * 直接通过 `serveNode` + `createStandaloneFetch` 起真实本机 HTTP 服务，覆盖：
 * 1. 配了 `NOVELWARDEN_TOKEN` 时：授权令牌对 `/mcp` 放行、透传 origin、不贴简报、`?project` 不符回 403、
 *    作废后回 401、`/api/*` 与页面和 `/ws` 一律不认授权令牌；
 * 2. 未配 `NOVELWARDEN_TOKEN` 时：授权令牌照样生效（透传 origin、不贴简报、`?project` 不符回 403）；
 * 3. `novelwarden mcp stdio` 桥接器对着真实服务跑 `initialize` / `notifications/initialized` /
 *    `tools/list` / `tools/call`（含 SSE 进度通知与最终回复），stdin 关闭后自动 `DELETE` 会话退出。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { PassThrough } = require('node:stream');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');
const { serveNode } = loadModule('src/shells/standalone/nodeServe.ts');
const { createStandaloneFetch } = loadModule('src/shells/standalone/server.ts');
const { buildMcpEndpoint } = loadModule('src/shells/standalone/mcpEndpoint.ts');
const { runMcpCli } = loadModule('src/shells/standalone/mcpCli.ts');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startFixture({ token, heartbeatMs = 15 } = {}) {
  const port = await freePort();
  const grants = new mcp.McpGrantStore();
  const calls = [];
  const methods = [];
  let holdCall;

  const backendOf = (project) => ({
    call: async (name, args, signal, origin) => {
      calls.push({ name, args, project, origin });
      if (holdCall) {
        await holdCall(signal);
      }
      return { text: `ran:${name}:${project}`, isError: false };
    },
    brief: async () => '# 状态简报\n下一步：继续写',
  });

  const mcpHandler = mcp.createNovelMcp((project) => backendOf(project), { heartbeatMs });
  const restHandler = mcp.createNovelRest((project) => backendOf(project), {
    projects: () => ({ open: ['/books/a'], default: '/books/a' }),
    heartbeatMs,
  });

  const baseFetch = createStandaloneFetch({
    token,
    grants,
    mcp: mcpHandler,
    rest: restHandler,
    defaultRoot: () => '/books/a',
    getPort: () => port,
  });

  const served = await serveNode({
    port,
    hostname: '127.0.0.1',
    fetch: (req, ctl) => {
      methods.push({ method: req.method, path: new URL(req.url).pathname, sid: req.headers.get('mcp-session-id') });
      return baseFetch(req, ctl);
    },
    websocket: {
      open: () => undefined,
      message: () => undefined,
      close: () => undefined,
    },
  });

  return {
    port: served.port,
    base: `http://127.0.0.1:${served.port}`,
    grants,
    calls,
    methods,
    setHold: (fn) => {
      holdCall = fn;
    },
    stop: () => {
      mcpHandler.closeAll();
      restHandler.closeAll();
      served.stop();
    },
  };
}

async function postMcp(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('独立版 /mcp 授权令牌（开启 NOVELWARDEN_TOKEN）', () => {
  const GLOBAL_TOKEN = 'global-secret-token-0123456789';
  let fx;

  before(async () => {
    fx = await startFixture({ token: GLOBAL_TOKEN });
  });

  after(() => fx?.stop());

  test('/mcp 带授权令牌视为已鉴权、锁定工程、透传 origin、不贴简报', async () => {
    const ep = buildMcpEndpoint({ host: '0.0.0.0', port: fx.port }, fx.grants, '/books/a', { sessionId: 'sess-auth' });
    const authHeader = { authorization: ep.http.headers[0].value };

    // 1. 不带 ?project 也落到令牌绑定的工程
    const r1 = await postMcp(
      `${fx.base}/mcp`,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'catalog', arguments: {} } },
      authHeader
    );
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.result.content[0].text, 'ran:catalog:/books/a');
    assert.ok(!b1.result.content[0].text.includes('状态简报'));
    assert.deepEqual(fx.calls[fx.calls.length - 1].origin, { sessionId: 'sess-auth' });

    // 2. 带匹配的 ?project（含末尾斜杠）照常通过
    const r2 = await postMcp(
      `${fx.base}/mcp?project=${encodeURIComponent('/books/a/')}`,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read', arguments: { path: 'x.md' } } },
      authHeader
    );
    assert.equal(r2.status, 200);

    // 3. ?project 与令牌绑定不符回 403
    const r3 = await postMcp(
      `${fx.base}/mcp?project=${encodeURIComponent('/books/b')}`,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'catalog', arguments: {} } },
      authHeader
    );
    assert.equal(r3.status, 403);

    // 4. 授权令牌只认 /mcp：/api/*、/、/ws 一律不认
    assert.equal((await fetch(`${fx.base}/api/status`, { headers: authHeader })).status, 401);
    assert.equal((await fetch(`${fx.base}/api/tools`, { headers: authHeader })).status, 401);
    assert.equal((await fetch(`${fx.base}/`, { headers: authHeader })).status, 401);
    assert.equal((await fetch(`${fx.base}/ws`, { headers: authHeader })).status, 401);

    // 全局令牌访问 /api/tools 仍正常
    assert.equal(
      (await fetch(`${fx.base}/api/tools`, { headers: { authorization: `Bearer ${GLOBAL_TOKEN}` } })).status,
      200
    );

    // 5. revoke 后授权令牌失效回 401
    ep.revoke();
    const r4 = await postMcp(
      `${fx.base}/mcp`,
      { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
      authHeader
    );
    assert.equal(r4.status, 401);
  });
});

describe('独立版 /mcp 授权令牌（未设 NOVELWARDEN_TOKEN）', () => {
  let fx;

  before(async () => {
    fx = await startFixture({ token: undefined });
  });

  after(() => fx?.stop());

  test('未设 NOVELWARDEN_TOKEN 时授权令牌照样生效，无令牌调用仍贴简报', async () => {
    const token = fx.grants.mint({ project: '/books/local', sessionId: 'sess-local' });
    const authHeader = { authorization: `Bearer ${token}` };

    const granted = await postMcp(
      `${fx.base}/mcp`,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'catalog', arguments: {} } },
      authHeader
    );
    assert.equal(granted.status, 200);
    const gb = await granted.json();
    assert.equal(gb.result.content[0].text, 'ran:catalog:/books/local');
    assert.deepEqual(fx.calls[fx.calls.length - 1].origin, { sessionId: 'sess-local' });

    const mismatch = await postMcp(
      `${fx.base}/mcp?project=${encodeURIComponent('/books/other')}`,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'catalog', arguments: {} } },
      authHeader
    );
    assert.equal(mismatch.status, 403);

    // 不带授权令牌的普通调用：无 origin，照旧贴状态简报
    const plain = await postMcp(`${fx.base}/mcp?project=${encodeURIComponent('/books/plain')}`, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'catalog', arguments: {} },
    });
    assert.equal(plain.status, 200);
    const pb = await plain.json();
    assert.ok(pb.result.content[0].text.includes('状态简报'));
    assert.equal(fx.calls[fx.calls.length - 1].origin, undefined);
  });
});

describe('独立版：别的网站冒充本机、把页面嵌进去', () => {
  /** `fetch` 不许自己改 Host，用 node:http 发。 */
  const get = (port, path, headers = {}) =>
    new Promise((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path, headers }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
        })
        .on('error', reject);
    });

  test('没设令牌：Host 不是本机地址的一律不答（DNS 重绑定的页面读不到书），并说怎么办', async () => {
    const fx = await startFixture({ token: undefined });
    try {
      for (const path of ['/', '/api/status', '/api/tools', '/media/view.js', '/mcp']) {
        const res = await get(fx.port, path, { host: `evil.example:${fx.port}` });
        assert.equal(res.status, 403, path);
        assert.match(res.body, /NOVELWARDEN_TOKEN/);
      }
      for (const host of [`127.0.0.1:${fx.port}`, `localhost:${fx.port}`, `[::1]:${fx.port}`, 'LOCALHOST']) {
        assert.equal((await get(fx.port, '/api/status', { host })).status, 200, host);
      }
    } finally {
      fx.stop();
    }
  });

  test('设了令牌：经域名、反代访问照旧', async () => {
    const token = 'global-secret-token-0123456789';
    const fx = await startFixture({ token });
    try {
      const host = 'novel.example';
      assert.equal((await get(fx.port, '/api/status', { host, authorization: `Bearer ${token}` })).status, 200);
      assert.equal((await get(fx.port, '/login', { host })).status, 200);
    } finally {
      fx.stop();
    }
  });

  test('主页面与登录页不许别的网站嵌', async () => {
    const open = await startFixture({ token: undefined });
    const locked = await startFixture({ token: 'global-secret-token-0123456789' });
    try {
      const pages = [
        await get(open.port, '/?project=%2Fbooks%2Fa'),
        await get(locked.port, '/'),
        await get(locked.port, '/login'),
      ];
      assert.deepEqual(pages.map((p) => p.status), [200, 401, 200]);
      for (const page of pages) {
        assert.equal(page.headers['content-security-policy'], "frame-ancestors 'self'");
      }
    } finally {
      open.stop();
      locked.stop();
    }
  });
});

describe('novelwarden mcp stdio 桥接器', () => {
  const GLOBAL_TOKEN = 'global-secret-token-for-stdio-01';
  let fx;

  before(async () => {
    fx = await startFixture({ token: GLOBAL_TOKEN, heartbeatMs: 15 });
  });

  after(() => fx?.stop());

  test('跑通 initialize / 通知 / tools/list / tools/call（SSE 进度+回复）与 stdin 关闭 DELETE 会话', async () => {
    const ep = buildMcpEndpoint({ host: '127.0.0.1', port: fx.port }, fx.grants, '/books/stdio', {
      sessionId: 'sess-stdio',
    });
    const token = ep.http.headers[0].value.replace(/^Bearer /, '');

    const stdin = new PassThrough();
    const outLines = [];
    let outBuf = '';
    let errText = '';
    const waiters = [];

    const nextLine = () =>
      new Promise((resolve) => {
        if (outLines.length > 0) {
          resolve(outLines.shift());
          return;
        }
        waiters.push(resolve);
      });

    const stdout = (chunk) => {
      outBuf += chunk;
      let nl;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl);
        outBuf = outBuf.slice(nl + 1);
        const parsed = JSON.parse(line);
        if (waiters.length > 0) {
          waiters.shift()(parsed);
        } else {
          outLines.push(parsed);
        }
      }
    };

    const bridgePromise = runMcpCli(['stdio', '--url', fx.base, '--project', '/books/stdio'], {
      env: { NOVELWARDEN_TOKEN: token },
      stdin,
      stdout,
      stderr: (s) => {
        errText += s;
      },
    });

    const send = (msg) => stdin.write(`${JSON.stringify(msg)}\n`);

    // 1. initialize
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', clientInfo: { name: 'stdio-test' } },
    });
    const initReply = await nextLine();
    assert.equal(initReply.id, 1);
    assert.equal(initReply.result.serverInfo.name, 'novelwarden');

    // 2. 通知（无 id）
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    // 3. tools/list
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const listReply = await nextLine();
    assert.equal(listReply.id, 2);
    assert.ok(Array.isArray(listReply.result.tools));
    assert.equal(listReply.result.tools.length, 12);

    // 4. tools/call（带 progressToken，触发 SSE 进度通知 + 最终回复）
    let release;
    fx.setHold(() => new Promise((r) => (release = r)));
    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'read', arguments: { path: 'premise.md' }, _meta: { progressToken: 'pt-1' } },
    });

    const progressMsg = await nextLine();
    assert.equal(progressMsg.method, 'notifications/progress');
    assert.equal(progressMsg.params.progressToken, 'pt-1');
    release();

    // 之后可能还有一两条在途进度通知，一直读到 id === 3 的最终回复
    let callReply = await nextLine();
    while (callReply.id !== 3) {
      assert.equal(callReply.method, 'notifications/progress');
      callReply = await nextLine();
    }
    assert.equal(callReply.result.isError, false);
    assert.equal(callReply.result.content[0].text, 'ran:read:/books/stdio');
    assert.deepEqual(fx.calls[fx.calls.length - 1].origin, { sessionId: 'sess-stdio' });

    // 5. 关闭 stdin → 自动 DELETE 会话并退出 0
    stdin.end();
    const exitCode = await bridgePromise;
    assert.equal(exitCode, 0, errText);

    const deletes = fx.methods.filter((m) => m.method === 'DELETE' && m.path === '/mcp');
    assert.equal(deletes.length, 1);
    assert.ok(deletes[0].sid);

    // 会话已被删除：再用同一个 Mcp-Session-Id 应该回 404
    const afterDel = await postMcp(
      `${fx.base}/mcp`,
      { jsonrpc: '2.0', id: 4, method: 'ping' },
      { authorization: `Bearer ${token}`, 'mcp-session-id': deletes[0].sid }
    );
    assert.equal(afterDel.status, 404);
    ep.revoke();
  });
});
