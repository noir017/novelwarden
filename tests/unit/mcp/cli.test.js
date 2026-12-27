/**
 * MCP CLI 客户端（`src/shells/standalone/mcpCli.ts`）：参数解析、类型还原、鉴权与 SSE/JSON 调用。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');
const cli = loadModule('src/shells/standalone/mcpCli.ts');

describe('parseMcpArgs & parseValue', () => {
  test('parseValue 保留前导零字符串并还原布尔、数字与 JSON', () => {
    assert.equal(cli.parseValue('true'), true);
    assert.equal(cli.parseValue('false'), false);
    assert.equal(cli.parseValue('null'), null);
    assert.equal(cli.parseValue('42'), 42);
    assert.equal(cli.parseValue('-3.5'), -3.5);
    assert.equal(cli.parseValue('001'), '001');
    assert.deepEqual(cli.parseValue('[1,2]'), [1, 2]);
    assert.equal(cli.parseValue('chapters/001.md'), 'chapters/001.md');
  });

  test('解析 call、简写、环境变量与参数合并', () => {
    const env = { NOVELWARDEN_URL: 'http://127.0.0.1:3680/', NOVELWARDEN_PROJECT: '/data/book' };
    const c1 = cli.parseMcpArgs(['call', 'pipeline', '--action', 'batchPlots', '--from', '1', '--to=5', '--review', 'false'], env);
    assert.equal(c1.kind, 'call');
    assert.equal(c1.url, 'http://127.0.0.1:3680');
    assert.equal(c1.project, '/data/book');
    assert.equal(c1.tool, 'pipeline');
    assert.deepEqual(c1.args, { action: 'batchPlots', from: 1, to: 5, review: false });

    const c2 = cli.parseMcpArgs(['read', '--path', 'chapters/001.md', '-a', 'limit=100', '--json', '--no-stream'], env);
    assert.equal(c2.kind, 'call');
    assert.equal(c2.tool, 'read');
    assert.equal(c2.json, true);
    assert.equal(c2.stream, false);
    assert.deepEqual(c2.args, { path: 'chapters/001.md', limit: 100 });
  });

  test('--- 开头的 frontmatter、多行文本与负数不会误判为下一个 flag', () => {
    const fm = '---\nname: test\naliases: [阿测]\n---\n\n# test\n\n正文';
    const c1 = cli.parseMcpArgs(['call', 'write', '--path', '.novelwarden/characters/test.md', '--content', fm]);
    assert.equal(c1.args.path, '.novelwarden/characters/test.md');
    assert.equal(c1.args.content, fm);

    const c2 = cli.parseMcpArgs(['call', 'write', '--path', 'a.md', '--content', '---']);
    assert.equal(c2.args.content, '---');

    const c3 = cli.parseMcpArgs(['call', 'write', '--path', 'a.md', '--content', '- 列表项']);
    assert.equal(c3.args.content, '- 列表项');

    const c4 = cli.parseMcpArgs(['call', 'read', '--path', 'a.md', '--offset', '-5', '--delta', '-3.5']);
    assert.equal(c4.args.offset, -5);
    assert.equal(c4.args.delta, -3.5);
  });

  test('布尔开关在末尾、后接长选项或短选项时仍判为 true', () => {
    const c1 = cli.parseMcpArgs(['call', 'edit', '--path', 'a.md', '--old', 'x', '--new', 'y', '--all']);
    assert.equal(c1.args.all, true);

    const c2 = cli.parseMcpArgs(['call', 'edit', '--all', '--path', 'a.md', '--old', 'x', '--new', 'y']);
    assert.equal(c2.args.all, true);
    assert.equal(c2.args.path, 'a.md');

    const c3 = cli.parseMcpArgs(['call', 'edit', '--all', '-p', '/books/demo', '--path', 'a.md']);
    assert.equal(c3.args.all, true);
    assert.equal(c3.project, '/books/demo');
    assert.equal(c3.args.path, 'a.md');
  });

  test('工具名后面没有参数名的值：两种写法都当场报错，说清怎么写、不回显内容', () => {
    const secret = 'blind:nwb_AbCdEfGhIjKlMnOpQrStUv';
    for (const argv of [
      ['read', secret],
      ['call', 'read', secret],
      ['read', '--offset', '3', secret, '--json'],
      ['call', 'read', '--target', 'chapter:1', secret, '另一个'],
    ]) {
      assert.throws(
        () => cli.parseMcpArgs(argv),
        (err) => {
          assert.match(err.message, /多了 [12] 个没有参数名的值。.*--参数名 值/);
          assert.match(err.message, /mcp tools read$/);
          assert.ok(!err.message.includes('nwb_') && !err.message.includes('另一个'), err.message);
          return true;
        },
        argv.join(' ')
      );
    }
    // 引用写到了工具名的位置上、或 --arg 少写了等号，同样不照抄。
    for (const argv of [[secret, 'x'], ['read', '--arg', secret], ['read', `--arg==${secret}`], ['read', '--arg', ` =${secret}`]]) {
      assert.throws(() => cli.parseMcpArgs(argv), (err) => !err.message.includes('nwb_'), argv.join(' '));
    }
    // 负数、多行文本、开关后面跟别的参数，照旧认成值，不算多余。
    assert.deepEqual(cli.parseMcpArgs(['read', '--target', 'chapter:1', '--offset', '-5', '--plain']).args, { target: 'chapter:1', offset: -5, plain: true });
    assert.equal(cli.parseMcpArgs(['tools', 'read']).tool, 'read');
  });

  test('支持 --<key>-file <路径|-> 与 --<key>-file=<路径>', () => {
    const c1 = cli.parseMcpArgs(['call', 'write', '--path', 'a.md', '--content-file', '/tmp/card.md']);
    assert.deepEqual(c1.fileArgs, { content: '/tmp/card.md' });
    assert.equal('content-file' in c1.args, false);

    const c2 = cli.parseMcpArgs(['call', 'write', '--path', 'a.md', '--content-file=/tmp/card2.md']);
    assert.deepEqual(c2.fileArgs, { content: '/tmp/card2.md' });

    const c3 = cli.parseMcpArgs(['call', 'write', '--path', 'a.md', '--content-file', '-']);
    assert.deepEqual(c3.fileArgs, { content: '-' });

    assert.throws(() => cli.parseMcpArgs(['call', 'write', '--content-file']), /缺少文件路径/);
    assert.throws(() => cli.parseMcpArgs(['call', 'write', '--content-file=']), /缺少文件路径/);
  });
});

describe('runMcpCli 对接 McpRestHandler', () => {
  function harness({ reply, token } = {}) {
    const calls = [];
    const seenHeaders = [];
    const rest = mcp.createNovelRest(
      async (project) => ({
        call: async (name, args) => {
          calls.push({ name, args, project });
          return reply ? reply(name, args) : { text: `ok:${name}`, isError: false };
        },
        brief: async () => '# 当前工程\n下一步：继续写',
      }),
      {
        projects: () => ({ open: ['/books/demo'], default: '/books/demo' }),
        heartbeatMs: 10,
      }
    );

    const run = async (argv, extra = {}) => {
      let out = '';
      let err = '';
      const code = await cli.runMcpCli(argv, {
        env: { ...(token ? { NOVELWARDEN_TOKEN: token } : {}), ...(extra.env ?? {}) },
        stdout: (s) => { out += s; },
        stderr: (s) => { err += s; },
        readFile: extra.readFile,
        readStdin: extra.readStdin,
        fetch: async (input, init) => {
          const req = new Request(String(input), init);
          seenHeaders.push(req.headers.get('authorization'));
          return rest.handle(req);
        },
      });
      return { code, out, err };
    };
    return { run, calls, seenHeaders };
  }

  test('多余的位置参数：退出码 2，一次请求都不发，两路输出里都没有那个值', async () => {
    const h = harness();
    const r = await h.run(['call', 'read', 'blind:nwb_AbCdEfGhIjKlMnOpQrStUv']);
    assert.equal(r.code, 2);
    assert.match(r.err, /^参数错误：多了 1 个没有参数名的值/);
    assert.ok(!(r.out + r.err).includes('nwb_'), r.err);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.seenHeaders, []);
  });

  test('status、tools 与 guide 输出正常并带 Bearer 令牌与指引入口提示', async () => {
    const h = harness({ token: 'secret-token-123456' });
    const st = await h.run(['status']);
    assert.equal(st.code, 0, st.err);
    assert.ok(st.out.includes('/books/demo'));
    assert.ok(st.out.includes('下一步：继续写'));
    assert.ok(st.out.includes('novelwarden mcp guide'));
    assert.equal(h.seenHeaders[0], 'Bearer secret-token-123456');

    const tl = await h.run(['tools']);
    assert.equal(tl.code, 0, tl.err);
    // 列出的是真实的工具表（generate 早已删掉，edit 的说明里也不再提它，所以不再拿它当探针）。
    assert.ok(tl.out.includes('write'));
    assert.ok(tl.out.includes('novelwarden mcp guide'));

    const one = await h.run(['tools', 'read']);
    assert.equal(one.code, 0, one.err);
    assert.ok(one.out.includes('read（只读）'));

    // guide 一次给齐使用说明与工具一览，接入的 agent 不必再单调 tools。
    const gd = await h.run(['guide']);
    assert.equal(gd.code, 0, gd.err);
    assert.ok(gd.out.startsWith(mcp.MCP_INSTRUCTIONS), 'guide 开头是完整的使用说明');
    const listed = gd.out.slice(mcp.MCP_INSTRUCTIONS.length);
    assert.match(listed, /## 工具一览（\d+ 个/);
    assert.ok(listed.includes('write') && listed.includes('[写盘]') && listed.includes('[只读]'), '工具一览带读写标记');

    const gdJson = await h.run(['guide', '--json']);
    assert.equal(gdJson.code, 0, gdJson.err);
    const gdBody = JSON.parse(gdJson.out);
    assert.equal(gdBody.instructions, mcp.MCP_INSTRUCTIONS);
    assert.ok(Array.isArray(gdBody.tools) && gdBody.tools.some((tool) => tool.name === 'write'), 'JSON 也带工具表');

    const help = await h.run(['--help']);
    assert.equal(help.code, 0, help.err);
    assert.ok(help.out.includes('novelwarden mcp guide'));
  });

  test('SSE 与 --no-stream 调用、--data @file、工具报错返回非零退出码', async () => {
    const h = harness({
      reply: (name, args) =>
        name === 'write'
          ? { text: '写入失败：模拟错误', isError: true }
          : { text: `got ${name}:${args.path}`, isError: false },
    });

    const sse = await h.run(['read', '--path', 'chapters/001.md', '--project', '/books/demo']);
    assert.equal(sse.code, 0, sse.err);
    assert.ok(sse.out.includes('got read:chapters/001.md'));
    assert.equal(h.calls[0].project, '/books/demo');

    const plain = await h.run(['call', 'read', '--no-stream', '--json', '--data', '@args.json'], {
      readFile: () => JSON.stringify({ path: 'premise.md' }),
    });
    assert.equal(plain.code, 0, plain.err);
    const parsed = JSON.parse(plain.out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.text, 'got read:premise.md');

    const fail = await h.run(['write', '--path', 'a.md']);
    assert.equal(fail.code, 1);
    assert.ok(fail.err.includes('写入失败'));
  });

  test('--<key>-file 按纯文本读取文件或 stdin，不经类型转换', async () => {
    const h = harness({
      reply: (name, args) => ({ text: `${name}:${typeof args.content}:${args.content}`, isError: false }),
    });

    const fromFile = await h.run(['write', '--path', 'a.md', '--content-file', 'card.md'], {
      readFile: (p) => (p === 'card.md' ? '---\nname: 林汐\n---\n\n正文' : ''),
    });
    assert.equal(fromFile.code, 0, fromFile.err);
    assert.equal(h.calls[0].args.content, '---\nname: 林汐\n---\n\n正文');

    const fromStdin = await h.run(['write', '--path', 'b.md', '--content-file', '-'], {
      readStdin: async () => 'true',
    });
    assert.equal(fromStdin.code, 0, fromStdin.err);
    assert.equal(h.calls[1].args.content, 'true');
  });
});
