/**
 * MCP 授权令牌（`src/core/mcp/grants.ts`）与 `origin` 透传、简报省略行为单测。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');

describe('McpGrantStore', () => {
  test('mint 生成 ≥32 字节随机 base64url 令牌且每次不重复', () => {
    const store = new mcp.McpGrantStore();
    const t1 = store.mint({ project: '/books/a', sessionId: 's1' });
    const t2 = store.mint({ project: '/books/a', sessionId: 's1' });
    assert.notEqual(t1, t2);
    assert.match(t1, /^[A-Za-z0-9_-]+$/);
    assert.ok(Buffer.from(t1, 'base64url').length >= 32, `decoded bytes=${Buffer.from(t1, 'base64url').length}`);
    assert.equal(store.size, 2);
  });

  test('verify 返回绑定的 { project, sessionId } 副本；未知/空/篡改令牌返回 undefined', () => {
    const store = new mcp.McpGrantStore();
    const token = store.mint({ project: '/books/a', sessionId: 'sess-1' });
    const verified = store.verify(token);
    assert.deepEqual(verified, { project: '/books/a', sessionId: 'sess-1' });

    // 修改返回值不影响库内记录
    verified.project = '/books/tampered';
    assert.deepEqual(store.verify(token), { project: '/books/a', sessionId: 'sess-1' });

    assert.equal(store.verify(''), undefined);
    assert.equal(store.verify(undefined), undefined);
    assert.equal(store.verify(null), undefined);
    assert.equal(store.verify('wrong-token'), undefined);
    assert.equal(store.verify(`${token}x`), undefined);
    assert.equal(store.verify(token.slice(0, -1)), undefined);
  });

  test('revoke 只作废指定令牌，不影响其它有效令牌', () => {
    const store = new mcp.McpGrantStore();
    const t1 = store.mint({ project: '/books/a', sessionId: 's1' });
    const t2 = store.mint({ project: '/books/b', sessionId: 's2' });

    assert.equal(store.revoke(t1), true);
    assert.equal(store.revoke(t1), false);
    assert.equal(store.verify(t1), undefined);
    assert.deepEqual(store.verify(t2), { project: '/books/b', sessionId: 's2' });

    store.clear();
    assert.equal(store.size, 0);
    assert.equal(store.verify(t2), undefined);
  });
});

describe('McpServer / McpHttpHandler origin 透传与状态简报', () => {
  function makeHarness() {
    const calls = [];
    let briefCalls = 0;
    const askedProjects = [];
    const handler = mcp.createNovelMcp((project) => {
      askedProjects.push(project);
      return {
        call: async (name, args, signal, origin) => {
          calls.push({ name, args, signal, origin, project });
          return { text: `ok:${name}`, isError: false };
        },
        brief: async () => {
          briefCalls++;
          return '# 当前工程\n下一步：写第 1 章';
        },
      };
    });
    return { handler, calls, askedProjects, getBriefCalls: () => briefCalls };
  }

  test('带 origin 时透传给 backend.call，且不贴状态简报、不调用 brief()', async () => {
    const h = makeHarness();
    const req = new Request('http://127.0.0.1:5000/mcp?project=%2Fbooks%2Fother', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list', arguments: {} } }),
    });
    const res = await h.handler.handle(req, { project: '/books/locked', origin: { sessionId: 'acp-42' } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.isError, false);
    assert.equal(body.result.content[0].text, 'ok:list');
    assert.equal(h.getBriefCalls(), 0);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].origin, { sessionId: 'acp-42' });
    assert.deepEqual(h.askedProjects, ['/books/locked']);
  });

  test('带 origin 走 SSE 时同样透传 origin 且不贴状态简报', async () => {
    const h = makeHarness();
    const req = new Request('http://127.0.0.1:5000/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read', arguments: { path: 'a.md' } } }),
    });
    const res = await h.handler.handle(req, { project: '/books/locked', origin: { sessionId: 'acp-99' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    const text = await res.text();
    const events = text
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice(6)));
    assert.equal(events.length, 1);
    assert.equal(events[0].result.content[0].text, 'ok:read');
    assert.equal(h.getBriefCalls(), 0);
    assert.deepEqual(h.calls[0].origin, { sessionId: 'acp-99' });
  });

  test('不带 origin 时照旧贴状态简报且 origin 为 undefined', async () => {
    const h = makeHarness();
    const req = new Request('http://127.0.0.1:5000/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list', arguments: {} } }),
    });
    const res = await h.handler.handle(req);
    const body = await res.json();
    assert.ok(body.result.content[0].text.includes('下一步：写第 1 章'));
    assert.equal(h.getBriefCalls(), 1);
    assert.equal(h.calls[0].origin, undefined);
  });
});
