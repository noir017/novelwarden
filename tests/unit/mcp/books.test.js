/**
 * 多书寻址（`src/core/mcp/books.ts` 接进 `server.ts` / `rest.ts`）：一条连接访问全部小说。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | tools/list | 给了书单才多 `books`、每个工具多可选 `project`；不给维持十二个工具不变 |
 * | 选书 | `project` 认书名与工程目录、取走后再交给工具；不带落默认；只有一本就用它；好几本回书单 |
 * | 同名 | 同名的书要改用工程目录 |
 * | 锁定 | 授权令牌锁定的会话只认那一本，`books` 也只列那一本 |
 * | 分账 | 简报、会话小本子一本书一份 |
 * | REST | `GET /api/tools` 多 `books`；请求体 `project` 优先于地址；`/api/status` 回书单 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');

const URL_ = 'http://127.0.0.1:5000/mcp';

/** 几本书各一个假执行端；`defaultRoot` 模拟作者最近在网页上操作的那本。 */
function library(roots, defaultRoot) {
  const lib = { calls: [], briefs: new Map(), defaultRoot };
  const backends = new Map(
    roots.map((root) => [
      root,
      {
        root,
        call: async (name, args, signal, origin, client, memo) => {
          lib.calls.push({ root, name, args, memo });
          return { text: `ran ${name} on ${root}`, isError: false };
        },
        brief: async () => lib.briefs.get(root) ?? `# 当前工程\n《${root}》`,
      },
    ])
  );
  lib.source = (project) => (project ? backends.get(project) : lib.defaultRoot ? backends.get(lib.defaultRoot) : undefined);
  lib.books = () => roots.map((root) => ({ name: root.split('/').pop(), root, open: root === lib.defaultRoot }));
  return lib;
}

async function post(handler, body, headers = {}) {
  const res = await handler.handle(
    new Request(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  );
  return res;
}

let nextId = 1;
const rpc = (method, params = {}) => ({ jsonrpc: '2.0', id: nextId++, method, params });

async function open(h) {
  const res = await post(h, rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test' } }));
  return res.headers.get('mcp-session-id');
}

async function call(h, sid, name, args = {}) {
  const res = await post(h, rpc('tools/call', { name, arguments: args }), sid ? { 'mcp-session-id': sid } : {});
  return (await res.json()).result;
}

describe('tools/list', () => {
  test('给了书单：多一个 books，每个工具多一个可选的 project', async () => {
    const lib = library(['/books/a']);
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const body = await (await post(h, rpc('tools/list'))).json();
    const tools = body.result.tools;
    assert.equal(tools.length, 13);
    const books = tools.find((t) => t.name === 'books');
    assert.ok(books);
    assert.equal(books.annotations.readOnlyHint, true);
    for (const t of tools.filter((t) => t.name !== 'books')) {
      assert.equal(t.inputSchema.properties.project.type, 'string', t.name);
      assert.ok(!(t.inputSchema.required ?? []).includes('project'), t.name);
    }
  });

  test('没给书单：维持十二个工具，不加 project', async () => {
    const lib = library(['/books/a'], '/books/a');
    const h = mcp.createNovelMcp(lib.source);
    const body = await (await post(h, rpc('tools/list'))).json();
    assert.equal(body.result.tools.length, 12);
    assert.ok(body.result.tools.every((t) => !t.inputSchema.properties?.project));
  });

  test('多书说明只在给了书单时接上', async () => {
    const lib = library(['/books/a']);
    const multi = await (await post(mcp.createNovelMcp(lib.source, { books: lib.books }), rpc('initialize', {}))).json();
    const single = await (await post(mcp.createNovelMcp(lib.source), rpc('initialize', {}))).json();
    assert.ok(multi.result.instructions.includes('## 多本书'));
    assert.ok(!single.result.instructions.includes('## 多本书'));
  });
});

describe('选书', () => {
  test('project 认书名，取走后再交给工具', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'read', { target: 'chapter:1', project: 'b' });
    assert.equal(r.isError, false);
    assert.equal(lib.calls[0].root, '/books/b');
    assert.deepEqual(lib.calls[0].args, { target: 'chapter:1' });
  });

  test('project 也认工程目录', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    await call(h, await open(h), 'catalog', { project: '/books/b/' });
    assert.equal(lib.calls[0].root, '/books/b');
  });

  test('不带 project 落在默认那本', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/b');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    await call(h, await open(h), 'catalog');
    assert.equal(lib.calls[0].root, '/books/b');
  });

  test('没有默认、书单里只有一本：就用它', async () => {
    const lib = library(['/books/only']);
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'catalog');
    assert.equal(r.isError, false);
    assert.equal(lib.calls[0].root, '/books/only');
  });

  test('没有默认、好几本：回书单让 agent 挑', async () => {
    const lib = library(['/books/a', '/books/b']);
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'catalog');
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /project/);
    assert.match(r.content[0].text, /\/books\/a/);
    assert.match(r.content[0].text, /\/books\/b/);
    assert.equal(lib.calls.length, 0);
  });

  test('点名的书打不开：说清是哪本，并附书单', async () => {
    const lib = library(['/books/a'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'catalog', { project: '/elsewhere/x' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /没有打开这个小说工程：\/elsewhere\/x/);
    assert.match(r.content[0].text, /\/books\/a/);
  });

  test('同名的书要改用工程目录', async () => {
    const lib = library(['/one/same', '/two/same'], '/one/same');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'catalog', { project: 'same' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /2 本书都叫「same」/);
    await call(h, undefined, 'catalog', { project: '/two/same' });
    assert.equal(lib.calls[0].root, '/two/same');
  });

  test('books 列出全部书，标出默认与已加载', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/b');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const r = await call(h, await open(h), 'books');
    assert.equal(r.isError, false);
    const text = r.content[0].text;
    assert.match(text, /共 2 本/);
    assert.match(text, /- a · \/books\/a\n/);
    assert.match(text, /- b · \/books\/b（已加载、默认）/);
    assert.equal(lib.calls.length, 0);
  });
});

describe('授权令牌锁定的会话', () => {
  test('只认绑定的那一本：点名别的书拒绝，点名自己照常', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const ctx = { project: '/books/b', origin: { sessionId: 's1' } };
    const req = (args) =>
      new Request(URL_, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(rpc('tools/call', { name: 'catalog', arguments: args })),
      });
    const denied = (await (await h.handle(req({ project: 'a' }), ctx)).json()).result;
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /只能访问绑定的小说工程/);
    const own = (await (await h.handle(req({ project: 'b' }), ctx)).json()).result;
    assert.equal(own.isError, false);
    const plain = (await (await h.handle(req({}), ctx)).json()).result;
    assert.equal(plain.isError, false);
    assert.deepEqual(
      lib.calls.map((c) => c.root),
      ['/books/b', '/books/b']
    );
  });

  test('books 只列绑定的那一本', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const res = await h.handle(
      new Request(URL_, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(rpc('tools/call', { name: 'books', arguments: {} })),
      }),
      { project: '/books/b', origin: { sessionId: 's1' } }
    );
    const text = (await res.json()).result.content[0].text;
    assert.match(text, /共 1 本/);
    assert.ok(!text.includes('/books/a'), text);
  });
});

describe('按书分账', () => {
  test('简报一本书一份：换书必贴，换回来没变不贴', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const sid = await open(h);
    const t1 = (await call(h, sid, 'catalog')).content[0].text;
    const t2 = (await call(h, sid, 'catalog', { project: 'b' })).content[0].text;
    const t3 = (await call(h, sid, 'catalog', { project: 'a' })).content[0].text;
    assert.ok(t1.includes('《/books/a》'), t1);
    assert.ok(t2.includes('《/books/b》'), t2);
    assert.ok(!t3.includes('# 当前工程'), t3);
  });

  test('会话小本子一本书一份', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const sid = await open(h);
    await call(h, sid, 'catalog');
    await call(h, sid, 'catalog', { project: 'b' });
    await call(h, sid, 'catalog', { project: 'a' });
    const [ma, mb, ma2] = lib.calls.map((c) => c.memo);
    assert.ok(ma instanceof Map);
    assert.notEqual(ma, mb);
    assert.equal(ma, ma2);
  });
});

describe('REST 多书', () => {
  const rest = (lib) => mcp.createNovelRest(lib.source, { books: lib.books });

  test('GET /api/tools 多一个 books', async () => {
    const lib = library(['/books/a'], '/books/a');
    const body = await (await rest(lib).handle(new Request('http://127.0.0.1:36800/api/tools'))).json();
    assert.equal(body.tools.length, 13);
    assert.ok(body.tools.some((t) => t.name === 'books'));
  });

  test('请求体里的 project 优先于地址，且不交给工具', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const res = await rest(lib).handle(
      new Request('http://127.0.0.1:36800/api/tools/read?project=a', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target: 'chapter:1', project: 'b' }),
      })
    );
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(lib.calls[0].root, '/books/b');
    assert.deepEqual(lib.calls[0].args, { target: 'chapter:1' });
  });

  test('地址上的 ?project= 认书名', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    await rest(lib).handle(new Request('http://127.0.0.1:36800/api/tools/catalog?project=b', { method: 'POST' }));
    assert.equal(lib.calls[0].root, '/books/b');
  });

  test('POST /api/tools/books 回书单；/api/status 带 books', async () => {
    const lib = library(['/books/a', '/books/b'], '/books/a');
    const h = rest(lib);
    const listed = await (await h.handle(new Request('http://127.0.0.1:36800/api/tools/books', { method: 'POST' }))).json();
    assert.equal(listed.ok, true);
    assert.match(listed.text, /共 2 本/);
    const status = await (await h.handle(new Request('http://127.0.0.1:36800/api/status?project=b'))).json();
    assert.equal(status.connected, true);
    assert.equal(status.project, '/books/b');
    assert.deepEqual(
      status.books.map((b) => b.root),
      ['/books/a', '/books/b']
    );
  });
});
