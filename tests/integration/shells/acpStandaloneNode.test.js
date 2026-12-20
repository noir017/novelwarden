/**
 * 独立版 node 回落（nodeServe.ts）托管 ACP agent 端到端测试。
 *
 * 在 Node 运行时下经 startStandaloneServer → serveNode + ws + fakeAcpAgent.js 验证：
 * - 服务监听前 WorkspaceHub 不挂托管入口；监听后自动挂载；
 * - 经 WebSocket 开托管会话 → 假 agent 通过 HTTP MCP + 授权令牌调 write → 工具条落在 agent 轮、可撤销；
 * - 授权令牌被 /api/* 与 / 拒绝，agent 子进程环境不含 NOVELWARDEN_TOKEN；
 * - 服务 stop() 收掉所有子进程并作废授权令牌。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { loadBundle, ROOT, ACP_SKIP } = require('../../helpers/load');
const { cleanup } = require('../../helpers/teardown');

// 打进同一个 bundle：收尾时 db.resetDatabases() 关的才是服务那份连接。分开载入各有一份 db 模块，
// 关不到服务开着的库，Windows 上删临时目录报 EBUSY。
const { server, hubMod, stores, db } = loadBundle({
  server: './src/shells/standalone/server.ts',
  hubMod: './src/shells/standalone/workspaceHub.ts',
  stores: './src/core/stores.ts',
  db: './src/core/runtime/db.ts',
});
const { startStandaloneServer } = server;
const { WorkspaceHub } = hubMod;
const { FileConfigStore } = stores;

const FAKE_AGENT = path.join(ROOT, 'tests', 'fixtures', 'fakeAcpAgent.js');
const SAMPLE_NOVEL = path.join(ROOT, 'sample-novel');
const GLOBAL_TOKEN = 'node-e2e-secret-token-1234567890';

function connectWs(port, project, headers) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?project=${encodeURIComponent(project)}`, { headers });
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const idx = waiters.findIndex((w) => w.match(msg));
    if (idx >= 0) waiters.splice(idx, 1)[0].resolve(msg);
    else inbox.push(msg);
  });
  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const waitFor = (match, label, timeoutMs = 6000) =>
    new Promise((resolve, reject) => {
      const idx = inbox.findIndex(match);
      if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]);
      const t = setTimeout(() => reject(new Error(`等不到 ${label}`)), timeoutMs);
      waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
      });
    });
  return {
    ws,
    ready,
    waitFor,
    send: (m) => ws.send(JSON.stringify(m)),
    drain: () => (inbox.length = 0),
  };
}

describe('独立版 nodeServe 托管 ACP agent 接线与收尾', { skip: ACP_SKIP }, () => {
  let tmpDir;
  let projectDir;
  let homeDir;
  let windowDir;
  let recordFile;
  let prevHome;
  let prevToken;
  let handle;
  let conn;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-acp-node-'));
    projectDir = path.join(tmpDir, 'book');
    homeDir = path.join(tmpDir, 'home');
    windowDir = path.join(tmpDir, 'win');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(windowDir, { recursive: true });
    fs.cpSync(SAMPLE_NOVEL, projectDir, { recursive: true });

    prevHome = process.env.NOVELWARDEN_HOME;
    prevToken = process.env.NOVELWARDEN_TOKEN;
    process.env.NOVELWARDEN_HOME = homeDir;
    process.env.NOVELWARDEN_TOKEN = GLOBAL_TOKEN;

    recordFile = path.join(tmpDir, 'node-record.json');
    const scriptFile = path.join(tmpDir, 'script.json');
    fs.writeFileSync(
      scriptFile,
      JSON.stringify({
        agentInfo: { name: 'FakeNode', version: '1.0.0' },
        sessionId: 'fake-node-sess-1',
        capabilities: { loadSession: false, mcpCapabilities: { http: true } },
        recordFile,
        turns: [
          {
            callHttpMcp: {
              name: 'write',
              arguments: {
                target: 'thread:Node回落测试线',
                mode: 'create',
                content: '## 意图\n\nNode 回落测试：正文内容。\n',
              },
            },
          },
        ],
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      JSON.stringify({
        agents: {
          custom: [
            {
              id: 'fake-node',
              name: '假代理-Node',
              command: process.execPath,
              args: [FAKE_AGENT, '--script-file', scriptFile],
              env: {},
              selfLocked: true,
            },
          ],
        },
      }),
      'utf8'
    );
  });

  after(async () => {
    try {
      conn?.ws?.close();
    } catch {
      /* 忽略 */
    }
    if (handle) await handle.stop();
    if (prevHome === undefined) delete process.env.NOVELWARDEN_HOME;
    else process.env.NOVELWARDEN_HOME = prevHome;
    if (prevToken === undefined) delete process.env.NOVELWARDEN_TOKEN;
    else process.env.NOVELWARDEN_TOKEN = prevToken;
    if (tmpDir) cleanup(tmpDir, db);
  });

  test('未监听时 WorkspaceHub 不挂托管入口', async () => {
    const hub = new WorkspaceHub({ config: new FileConfigStore(), windowDir });
    await hub.bootstrap(projectDir);
    const ctrl = hub.controllerOf(projectDir);
    assert.ok(ctrl, '应打开工程控制器');
    assert.equal(ctrl.addon('acp').manager.attached, false, '未设 mcpEndpointProvider 时不应挂托管入口');
    await hub.closeAll();
  });

  test('nodeServe 下完整走通托管写入、撤销、令牌隔离与 stop 清理', async () => {
    handle = await startStandaloneServer({
      root: projectDir,
      port: 0,
      token: GLOBAL_TOKEN,
      windowDir,
    });
    const base = `http://127.0.0.1:${handle.port}`;
    const loginRes = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: GLOBAL_TOKEN }).toString(),
      redirect: 'manual',
    });
    assert.equal(loginRes.status, 303);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

    conn = connectWs(handle.port, projectDir, { cookie, origin: base });
    await conn.ready;
    const init = await conn.waitFor((m) => m.type === 'init' || m.type === 'state', 'init');
    assert.ok(init.state.agents.some((a) => a.id === 'fake-node' && a.available), '自定义 selfLocked agent 应可用');

    conn.drain();
    conn.send({ type: 'newSession', agentHarnessId: 'fake-node' });
    const sessMsg = await conn.waitFor(
      (m) => m.type === 'agentSession' && m.session?.agent?.harnessId === 'fake-node',
      'newSession'
    );
    const sessionId = sessMsg.session.id;

    conn.drain();
    conn.send({
      type: 'agentSend',
      text: '写入一篇 Node 笔记',
      attachments: [],
      sessionId,
    });
    const finished = await conn.waitFor(
      (m) => m.type === 'turnDone' && m.sessionId === sessionId && m.turn.role === 'assistant' && Boolean(m.turn.content || m.turn.segments?.length || m.turn.error),
      'turn finished'
    );
    const turn = finished.turn;
    assert.ok(turn && !turn.error, `不应报错：${turn?.error}`);
    const calls = (turn.segments ?? []).filter((s) => s.kind === 'tool').map((s) => s.call);
    assert.equal(calls[0]?.name, 'write');
    const notePath = path.join(projectDir, '.novelwarden', 'threads', 'Node回落测试线.md');
    assert.ok(fs.readFileSync(notePath, 'utf8').includes('Node 回落测试'));

    const rec = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    assert.ok(!rec.envKeys.includes('NOVELWARDEN_TOKEN'));
    const mcpSrv = rec.sessionNew.mcpServers.find((s) => s.name === 'novelwarden-project');
    const grantHeader = mcpSrv.headers.find((h) => h.name.toLowerCase() === 'authorization')?.value;
    assert.equal((await fetch(`${base}/api/status`, { headers: { authorization: grantHeader } })).status, 401);
    assert.equal((await fetch(`${base}/`, { headers: { authorization: grantHeader }, redirect: 'manual' })).status, 401);

    // 撤回。先等「Agent：」那个任务退出：上面拿到的会话快照可能是这一轮途中推的，任务还在跑时
    // 撤销会以「有任务在跑」拒绝，CI 机器慢就偶发失败。
    await conn.waitFor(
      (m) => m.type === 'tasks' && !(m.tasks ?? []).some((t) => String(t.title).startsWith('Agent：')),
      'agent task exited'
    );
    conn.drain();
    conn.send({ type: 'undoAgentTurn', turnId: turn.id, sessionId });
    const undoToast = await conn.waitFor((m) => m.type === 'toast' && /撤销|撤回/.test(m.message), 'undo toast');
    assert.equal(fs.existsSync(notePath), false, `新建文件撤回后应移入回收站（toast: ${undoToast.message}）`);

    // stop() 应清掉全部授权令牌并关掉托管子进程
    assert.ok(handle.grants.size > 0, '关服前应有活跃授权令牌');
    await handle.stop();
    assert.equal(handle.grants.size, 0, '关服后授权令牌应全部作废');
    handle = undefined;
  });
});
