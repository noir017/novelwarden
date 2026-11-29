/**
 * 托管 ACP 的 MCP 端点提供（`src/shells/standalone/mcpEndpoint.ts`）与 CLI `stdio` 解析单测。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const mcp = loadModule('src/core/mcp/index.ts');
const endpoint = loadModule('src/shells/standalone/mcpEndpoint.ts');
const serverMod = loadModule('src/shells/standalone/server.ts');
const hubMod = loadModule('src/shells/standalone/workspaceHub.ts');
const cli = loadModule('src/shells/standalone/mcpCli.ts');

describe('loopbackBaseUrl', () => {
  test('0.0.0.0 / :: / 空地址统一折算成 127.0.0.1', () => {
    assert.equal(endpoint.loopbackBaseUrl('0.0.0.0', 36800), 'http://127.0.0.1:36800');
    assert.equal(endpoint.loopbackBaseUrl('::', 36800), 'http://127.0.0.1:36800');
    assert.equal(endpoint.loopbackBaseUrl('', 36800), 'http://127.0.0.1:36800');
  });

  test('显式环回地址原样保留（IPv6 加方括号且不重复加）', () => {
    assert.equal(endpoint.loopbackBaseUrl('127.0.0.1', 4000), 'http://127.0.0.1:4000');
    assert.equal(endpoint.loopbackBaseUrl('localhost', 4000), 'http://localhost:4000');
    assert.equal(endpoint.loopbackBaseUrl('::1', 4000), 'http://[::1]:4000');
    assert.equal(endpoint.loopbackBaseUrl('[::1]', 4000), 'http://[::1]:4000');
  });
});

describe('resolveSelfCommand', () => {
  test('bun 跑源码入口', () => {
    assert.deepEqual(
      endpoint.resolveSelfCommand({
        execPath: '/home/user/.bun/bin/bun',
        argv: ['/home/user/.bun/bin/bun', '/repo/src/shells/standalone/main.ts', '--no-open'],
      }),
      { command: '/home/user/.bun/bin/bun', args: ['/repo/src/shells/standalone/main.ts'] }
    );
  });

  test('node 跑打包产物', () => {
    assert.deepEqual(
      endpoint.resolveSelfCommand({
        execPath: '/usr/bin/node',
        argv: ['/usr/bin/node', '/opt/novelwarden/dist/server.js', '--port', '36800'],
      }),
      { command: '/usr/bin/node', args: ['/opt/novelwarden/dist/server.js'] }
    );
  });

  test('bun --compile 单文件（Linux $bunfs、Windows ~BUN、无脚本参数）', () => {
    assert.deepEqual(
      endpoint.resolveSelfCommand({
        execPath: '/usr/local/bin/novelwarden',
        argv: ['bun', '/$bunfs/root/novelwarden', '--port', '36800'],
      }),
      { command: '/usr/local/bin/novelwarden', args: [] }
    );

    assert.deepEqual(
      endpoint.resolveSelfCommand({
        execPath: 'C:\\Program Files\\Novelwarden\\novelwarden.exe',
        argv: ['bun', 'B:/~BUN/root/novelwarden.exe'],
      }),
      { command: 'C:\\Program Files\\Novelwarden\\novelwarden.exe', args: [] }
    );

    assert.deepEqual(
      endpoint.resolveSelfCommand({
        execPath: '/app/novelwarden',
        argv: ['/app/novelwarden'],
      }),
      { command: '/app/novelwarden', args: [] }
    );
  });

  test('无法确定入口（node REPL / -e）返回 undefined', () => {
    assert.equal(
      endpoint.resolveSelfCommand({
        execPath: '/usr/bin/node',
        argv: ['/usr/bin/node'],
      }),
      undefined
    );
    assert.equal(
      endpoint.resolveSelfCommand({
        execPath: '/usr/bin/bun',
        argv: ['/usr/bin/bun', '-e', 'console.log(1)'],
      }),
      undefined
    );
  });
});

describe('buildMcpEndpoint 与 mcpEndpointFor', () => {
  test('生成 http + stdio 端点，使用保留名 novelwarden-project，revoke 作废令牌', () => {
    const grants = new mcp.McpGrantStore();
    const ep = endpoint.buildMcpEndpoint(
      { host: '0.0.0.0', port: 36812 },
      grants,
      '/data/my-novel',
      { sessionId: 'sess-9' },
      { execPath: '/usr/local/bin/novelwarden', argv: ['bun', '/$bunfs/root/novelwarden'] }
    );

    assert.equal(ep.http.type, 'http');
    assert.equal(ep.http.name, 'novelwarden-project');
    assert.equal(ep.http.url, 'http://127.0.0.1:36812/mcp?project=%2Fdata%2Fmy-novel');
    assert.equal(ep.http.headers.length, 1);
    assert.equal(ep.http.headers[0].name, 'Authorization');
    const token = ep.http.headers[0].value.replace(/^Bearer /, '');
    assert.deepEqual(grants.verify(token), { project: '/data/my-novel', sessionId: 'sess-9' });

    assert.ok(ep.stdio);
    assert.equal(ep.stdio.type, 'stdio');
    assert.equal(ep.stdio.name, 'novelwarden-project');
    assert.equal(ep.stdio.command, '/usr/local/bin/novelwarden');
    assert.deepEqual(ep.stdio.args, [
      'mcp',
      'stdio',
      '--url',
      'http://127.0.0.1:36812',
      '--project',
      '/data/my-novel',
    ]);
    assert.deepEqual(ep.stdio.env, [{ name: 'NOVELWARDEN_TOKEN', value: token }]);

    ep.revoke();
    assert.equal(grants.verify(token), undefined);
  });

  test('无法推导自调用命令时省略 stdio 字段', () => {
    const grants = new mcp.McpGrantStore();
    const ep = endpoint.buildMcpEndpoint(
      { host: '127.0.0.1', port: 36812 },
      grants,
      '/data/my-novel',
      { sessionId: 'sess-10' },
      { execPath: '/usr/bin/node', argv: ['/usr/bin/node'] }
    );
    assert.equal('stdio' in ep, false);
    ep.revoke();
  });

  test('服务未监听时 server.mcpEndpointFor 与 hub.mcpEndpointFor 返回 undefined', async () => {
    assert.equal(await serverMod.mcpEndpointFor('/data/book', { sessionId: 's1' }), undefined);
    const hub = new hubMod.WorkspaceHub({ config: { read: () => ({}), write: async () => undefined } });
    assert.equal(await hub.mcpEndpointFor('/data/book', { sessionId: 's1' }), undefined);
  });

  test('parseMcpArgs 识别 stdio 子命令', () => {
    const c = cli.parseMcpArgs(['stdio', '--url', 'http://127.0.0.1:36800/', '--project', '/books/a']);
    assert.equal(c.kind, 'stdio');
    assert.equal(c.url, 'http://127.0.0.1:36800');
    assert.equal(c.project, '/books/a');
  });
});
