/**
 * 匿名取稿接进两种传输（`mcp/server.ts` 的 `tools/call`、`mcp/rest.ts` 的 `POST /api/tools/:name`）：
 * 设计稿 docs/design/specs/2026-12-27-chapter-candidates-design.md 验收第 5 条，MCP 与 REST 各跑一遍。
 *
 * 判据是**整份响应正文**里找不到任何一处身份信息，并且书单、执行端一次都没被问过：
 * 只比 `text` 会漏掉 REST 的 `brief` 字段。登记表自己的分页与失效细节在 `tests/unit/runtime/blindShares.test.js`。
 */
const { describe, test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

// 登记表是模块级状态：必须与 mcp 打进同一个 bundle。
const { mcp, blind, logger } = loadBundle({
  mcp: './src/core/mcp/index.ts',
  blind: './src/core/runtime/blindShares.ts',
  logger: './src/core/runtime/logger.ts',
});

const OWNER = 'draft-1';
const TEXT = '雨停了。\n\n他推开门。';
const NUMBERED = '1\t雨停了。\n2\t\n3\t他推开门。';
/** 工程的身份信息：书名、目录、章号、批注、简报。哪一样都不许出现在匿名取稿的响应里。 */
const IDENTITY = /书甲|书乙|\/books|第 ?\d+ ?章|批注|当前工程|chapter:/;

/** 两本书的书库；`touched` 记下书单、执行端、简报被问过几次。 */
function library(defaultRoot = '/books/书甲') {
  const lib = { touched: [], defaultRoot };
  const backendOf = (root) => ({
    root,
    call: async (name, args) => {
      lib.touched.push(`call ${name}`);
      return { text: `ran ${name} ${JSON.stringify(args)}（作者在第 3 章留了批注）`, isError: false };
    },
    brief: async () => {
      lib.touched.push('brief');
      return `# 当前工程\n《${root.split('/').pop()}》写到第 3 章`;
    },
  });
  lib.source = (project) => {
    lib.touched.push(`backend ${project ?? ''}`);
    const root = project ?? lib.defaultRoot;
    return ['/books/书甲', '/books/书乙'].includes(root) ? backendOf(root) : undefined;
  };
  lib.books = () => {
    lib.touched.push('books');
    return ['书甲', '书乙'].map((name) => ({ name, root: `/books/${name}`, open: true }));
  };
  return lib;
}

/** 引用写歪了的样子（`r` 是 `blind:` 开头的完整引用）：哪一种都不许漏到选书那一步。 */
const MANGLED = {
  反引号: (r) => ['read', { target: `\`${r}\`` }],
  中文引号: (r) => ['read', { target: `“${r}”` }],
  直角引号: (r) => ['read', { target: `「${r}」` }],
  尖括号: (r) => ['read', { target: `<${r}>` }],
  圆括号: (r) => ['read', { target: `(${r})` }],
  零宽字符开头: (r) => ['read', { target: `\u200b${r}` }],
  漏了前缀: (r) => ['read', { target: r.slice('blind:'.length) }],
  '漏了前缀还带行号': (r) => ['read', { target: `${r.slice('blind:'.length)}#48` }],
  '把 target= 也抄进来': (r) => ['read', { target: `target=${r}` }],
  整句抄进来: (r) => ['read', { target: `read(target=${r})` }],
  等号代替冒号: (r) => ['read', { target: r.replace(':', '=') }],
  冒号被转义: (r) => ['read', { target: r.replace(':', '%3A') }],
  对象数组: (r) => ['read', { targets: [{ target: r }] }],
  '逗号拼成一串': (r) => ['read', { targets: `chapter:1,${r}` }],
  嵌套对象: (r) => ['read', { target: { blind: r } }],
  参数名写错: (r) => ['read', { path: r }],
  '参数名写错、引用截短': (r) => ['read', { path: r.slice(0, 9) }],
  '整句抄进来、引用是编的': () => ['read', { target: 'read(target=blind:nope)' }],
  引用当成参数名: (r) => ['read', { [r]: true }],
  当成书名: (r) => ['read', { target: 'chapter:1', project: r }],
  别的工具的正文里: (r) => ['ledger', { action: 'append', target: 'chapter:1', summary: `盲审用的是 ${r}` }],
};

const query = (project) => (project ? `?project=${encodeURIComponent(project)}` : '');

/** 两种传输收成同一个口：`call()` 回 `{ raw, text, isError }`，`raw` 是整份响应正文。 */
const TRANSPORTS = {
  MCP: async (lib) => {
    const h = mcp.createNovelMcp(lib.source, { books: lib.books });
    const send = (body, { urlProject, stream, context, sid } = {}) =>
      h.handle(
        new Request(`http://127.0.0.1:5000/mcp${query(urlProject)}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: stream ? 'application/json, text/event-stream' : 'application/json',
            ...(sid ? { 'mcp-session-id': sid } : {}),
          },
          body: JSON.stringify(body),
        }),
        context
      );
    const init = await send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { clientInfo: { name: 't' } } });
    const sid = init.headers.get('mcp-session-id');
    return async (name, args, opts = {}) => {
      const res = await send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { sid, ...opts });
      const raw = await res.text();
      const { result } = JSON.parse(opts.stream ? /^data: (.+)$/m.exec(raw)[1] : raw);
      return { raw, text: result.content.map((c) => c.text).join(''), isError: result.isError };
    };
  },
  REST: async (lib) => {
    const h = mcp.createNovelRest(lib.source, { books: lib.books });
    return async (name, args, { urlProject, stream } = {}) => {
      const res = await h.handle(
        new Request(`http://127.0.0.1:5000/api/tools/${name}${query(urlProject)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json' },
          body: JSON.stringify(args),
        })
      );
      assert.equal(res.status, 200);
      const raw = await res.text();
      const body = JSON.parse(stream ? /^event: result\ndata: (.+)$/m.exec(raw)[1] : raw);
      return { raw, text: body.text, isError: !body.ok, keys: Object.keys(body) };
    };
  },
};

for (const [label, connect] of Object.entries(TRANSPORTS)) {
  describe(`${label} 匿名取稿`, () => {
    let lib;
    let call;
    let ref;
    let shareId;

    beforeEach(async () => {
      lib = library();
      call = await connect(lib);
      ({ ref, shareId } = blind.createShare({ text: TEXT, owner: OWNER }));
    });
    afterEach(() => {
      mock.timers.reset();
      blind.revokeSharesOf(OWNER);
    });

    /** 响应里没有身份信息，工程一次都没碰。 */
    const assertAnonymous = (r) => {
      assert.doesNotMatch(r.raw, IDENTITY);
      assert.deepEqual(lib.touched, []);
    };

    test('会话第一次调用就是匿名取稿：只有行号和正文，不贴简报', async () => {
      const r = await call('read', { target: ref });
      assert.equal(r.text, NUMBERED);
      assert.equal(r.isError, false);
      assertAnonymous(r);
    });

    test('之后的普通调用照旧带简报：匿名取稿不算贴过', async () => {
      await call('read', { target: ref });
      const r = await call('catalog', {});
      assert.match(r.raw, /当前工程/);
      assert.match(r.text, /^ran catalog/);
    });

    test('收 SSE 的客户端拿到同样的内容', async () => {
      const r = await call('read', { target: ref }, { stream: true });
      assert.equal(r.text, NUMBERED);
      assertAnonymous(r);
    });

    test('带了 project 忽略：参数里的、地址上的、打不开的都一样', async () => {
      for (const project of ['书乙', '/elsewhere/x']) {
        const inArgs = await call('read', { target: ref, project });
        const inUrl = await call('read', { target: ref }, { urlProject: project });
        assert.equal(inArgs.text, NUMBERED);
        assert.equal(inUrl.text, NUMBERED);
        assertAnonymous(inArgs);
        assertAnonymous(inUrl);
      }
    });

    test('切书、没打开任何书：同一个引用取到同一份', async () => {
      for (const root of ['/books/书乙', undefined]) {
        lib.defaultRoot = root;
        const r = await call('read', { target: ref });
        assert.equal(r.text, NUMBERED);
        assertAnonymous(r);
      }
    });

    test('分页：offset、limit 生效，写明从哪一行接着读', async () => {
      const r = await call('read', { target: ref, limit: 1 });
      assert.equal(r.text, '1\t雨停了。\n（第 2–3 行未读，共 3 行。用 offset=2 接着读）');
      assert.equal((await call('read', { target: ref, offset: 2 })).text, '2\t\n3\t他推开门。');
      const over = await call('read', { target: ref, offset: 9 });
      assert.equal(over.isError, true);
      assertAnonymous(r);
      assertAnonymous(over);
    });

    test('不存在、过期、已撤销：整份响应逐字相同', async () => {
      const missing = await call('read', { target: 'blind:nope', project: '书甲' });
      blind.revokeShare(OWNER, shareId);
      const revoked = await call('read', { target: ref });
      mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const short = blind.createShare({ text: TEXT, owner: OWNER, ttlMinutes: 1 });
      mock.timers.tick(60_000);
      const expired = await call('read', { target: short.ref });
      assert.equal(missing.isError, true);
      assert.equal(revoked.raw, missing.raw);
      assert.equal(expired.raw, missing.raw);
      assertAnonymous(missing);
    });

    test('用在别的工具、targets、混读里：选书之前就拒绝', async () => {
      // 没有默认工程、又有好几本书：晚一步分流，报错里就是整份书单。
      lib.defaultRoot = undefined;
      for (const [name, args] of [
        ['edit', { target: ref, old: 'a', new: 'b' }],
        ['impact', { target: ref, project: '书甲' }],
        ['books', { target: ref }],
        ['read', { targets: ['chapter:1', ref] }],
        ['read', { target: ref, targets: ['chapter:1'] }],
      ]) {
        const r = await call(name, args);
        assert.equal(r.isError, true, name);
        assert.ok(!r.raw.includes('雨停了'), name);
        assertAnonymous(r);
      }
    });

    for (const [how, make] of Object.entries(MANGLED)) {
      test(`引用写歪了也不漏：${how}`, async () => {
        const [name, args] = make(ref);
        // 没有默认书时漏的是书单，有默认书时漏的是简报。
        for (const root of [undefined, '/books/书甲']) {
          lib.defaultRoot = root;
          const r = await call(name, args);
          assert.equal(r.isError, true);
          assert.ok(!r.raw.includes('雨停了'), r.raw);
          assertAnonymous(r);
        }
      });
    }

    test('日志里没有引用和正文', async () => {
      logger.clearLogs();
      await call('read', { target: ref });
      await call('edit', { target: ref });
      await call('read', { target: 'blind:AAAAAAAAAAAAAAAAAAAAAA' });
      const dump = JSON.stringify(logger.recentLogs());
      assert.ok(!dump.includes(ref.slice('blind:'.length)), dump);
      assert.ok(!dump.includes('AAAAAAAAAA'), dump);
      assert.ok(!dump.includes('雨停了'), dump);
    });

    test('普通 read 不受影响：照旧选书、取走 project、带简报', async () => {
      const r = await call('read', { target: 'chapter:1', project: '书乙' });
      assert.match(r.text, /^ran read \{"target":"chapter:1"\}/);
      assert.match(r.raw, /《书乙》/);
    });
  });
}

describe('传输各自的细节', () => {
  afterEach(() => blind.revokeSharesOf(OWNER));

  test('REST 的响应体只有 ok 与 text', async () => {
    const { ref } = blind.createShare({ text: TEXT, owner: OWNER });
    const call = await TRANSPORTS.REST(library());
    assert.deepEqual((await call('read', { target: ref })).keys, ['ok', 'text']);
    assert.deepEqual((await call('read', { target: 'blind:nope' })).keys, ['ok', 'text']);
  });

  test('MCP：授权令牌锁定工程的会话也不带出那本书', async () => {
    const { ref } = blind.createShare({ text: TEXT, owner: OWNER });
    const lib = library();
    const call = await TRANSPORTS.MCP(lib);
    const context = { project: '/books/书甲', origin: { sessionId: 's1' } };
    const ok = await call('read', { target: ref, project: '书乙' }, { context });
    const bad = await call('edit', { target: ref, project: '书乙' }, { context });
    const mangled = await call('read', { target: `\`${ref}\``, project: '书乙' }, { context });
    assert.equal(ok.text, NUMBERED);
    assert.equal(bad.isError, true);
    assert.equal(mangled.isError, true);
    assert.doesNotMatch(ok.raw + bad.raw + mangled.raw, IDENTITY);
    assert.deepEqual(lib.touched, []);
  });

  test('MCP：arguments 传成 JSON 字符串或数组、引用写进工具名，都不当成空参数往下走', async () => {
    const { ref } = blind.createShare({ text: TEXT, owner: OWNER });
    const lib = library(undefined);
    const call = await TRANSPORTS.MCP(lib);
    for (const [name, args] of [
      ['read', JSON.stringify({ target: ref })],
      ['read', JSON.stringify({ target: 'blind:nope' })],
      ['edit', JSON.stringify({ target: ref })],
      ['read', [ref]],
      [ref, {}],
    ]) {
      const r = await call(name, args);
      assert.equal(r.isError, true, name);
      assert.doesNotMatch(r.raw, IDENTITY);
    }
    assert.deepEqual(lib.touched, []);
  });

  test('REST：参数写在地址上也走同一个分流', async () => {
    const { ref } = blind.createShare({ text: TEXT, owner: OWNER });
    const lib = library(undefined);
    const h = mcp.createNovelRest(lib.source, { books: lib.books });
    const post = async (tool, search) =>
      (await h.handle(new Request(`http://127.0.0.1:5000/api/tools/${tool}?${new URLSearchParams(search)}`, { method: 'POST' }))).json();
    assert.deepEqual(await post('read', { target: ref, limit: '1', project: '书甲' }), {
      ok: true,
      text: '1\t雨停了。\n（第 2–3 行未读，共 3 行。用 offset=2 接着读）',
    });
    assert.equal((await post('edit', { target: ref })).ok, false);
    assert.equal((await post('read', { project: ref })).ok, false);
    assert.deepEqual(lib.touched, []);
  });
});
