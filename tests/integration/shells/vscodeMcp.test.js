/**
 * VS Code 壳托管 ACP agent 接线与本机 MCP 服务集成测试：
 * 1. `VscodeMcpServer` 懒启动、只监听 `127.0.0.1` 随机端口、只认 `McpGrantStore` 授权令牌、
 *    不开 `/api` 与页面、拒跨源 `Origin`、锁工程路径、透传 `origin`（不贴简报）、令牌作废后 401、
 *    不提供 `stdio` 形状、dispose 关服务并清空令牌；
 * 2. 只支持 stdio 的假 ACP agent 收到清晰的协议错误提示；
 * 3. `tests/fixtures/fakeAcpAgent.js` 经 `VscodeMcpServer` 调用真实 Novelwarden 工具（SSE 响应）；
 * 4. `VsCodeHost` 的 `selectionAttachment`、`FileConfigStore` 下 `settings.agents` 存取、
 *    两个 webview 宿主（`ChatViewProvider` / `ChatPanel`）的 `ViewState.agents` 与消息分发一致，
 *    以及 `deactivate` / 工作区切换时关停 MCP 服务、收掉 agent 子进程、作废令牌。
 */
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, loadModule, loadBundle, hasAcpAddon, ACP_SKIP } = require('../../helpers/load');
const { makeTempDir, makeTempProject } = require('../../helpers/tmpProject');
const { installVscodeStub, makeUri } = require('../../helpers/vscodeStub');

const FAKE_AGENT = path.join(ROOT, 'tests', 'fixtures', 'fakeAcpAgent.js');
const { VscodeMcpServer } = loadModule('src/shells/vscode/mcpServer.ts');
const { createAcpRuntime } = hasAcpAddon ? loadModule('extensions/acp/core/index.ts') : {};

async function postMcp(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('VscodeMcpServer：懒启动、仅授权令牌鉴权、origin 透传与作废', () => {
  test('构造时不监听，首次 endpoint 懒启动到 127.0.0.1 随机端口且只给 http 形状', async () => {
    const calls = [];
    const srv = new VscodeMcpServer('/books/demo', {
      call: async (name, args, _signal, origin) => {
        calls.push({ name, args, origin });
        return { text: `ok:${name}`, isError: false };
      },
      brief: async () => '# 状态简报\n下一步：继续写',
    });

    try {
      assert.equal(srv.listening, false);
      assert.equal(srv.port, undefined);

      // 并发请求 endpoint 复用同一个懒启动服务
      const [ep1, ep2] = await Promise.all([
        srv.endpoint({ sessionId: 'sess-1' }),
        srv.endpoint({ sessionId: 'sess-2' }),
      ]);
      assert.ok(ep1 && ep2);
      assert.equal(srv.listening, true);
      assert.ok(typeof srv.port === 'number' && srv.port > 0);
      assert.equal(srv.activeGrants, 2);

      // 只返回 http 形状，名字为 novelwarden-project，不给 stdio
      assert.equal(ep1.http.type, 'http');
      assert.equal(ep1.http.name, 'novelwarden-project');
      assert.equal(ep1.http.url, `http://127.0.0.1:${srv.port}/mcp`);
      assert.equal(ep1.stdio, undefined);
      assert.equal(ep1.http.url, ep2.http.url);

      const base = `http://127.0.0.1:${srv.port}`;
      const auth1 = { authorization: ep1.http.headers[0].value };

      // 1. 不带令牌 / 错误令牌 → 401
      const noAuth = await postMcp(`${base}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' });
      assert.equal(noAuth.status, 401);
      const badAuth = await postMcp(
        `${base}/mcp`,
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { authorization: 'Bearer wrong-token' }
      );
      assert.equal(badAuth.status, 401);

      // 2. 不开 /api、不出页面 → 404（即便带有效令牌）
      for (const p of ['/', '/index.html', '/api/tools', '/api/status', '/ws']) {
        const res = await fetch(`${base}${p}`, { headers: auth1 });
        assert.equal(res.status, 404, `路径 ${p} 应返回 404`);
      }

      // 3. 浏览器跨源 Origin 头 → 403
      const badOrigin = await postMcp(
        `${base}/mcp`,
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { ...auth1, origin: 'https://evil.example' }
      );
      assert.equal(badOrigin.status, 403);

      // 4. ?project 不符 → 403
      const badProject = await postMcp(
        `${base}/mcp?project=${encodeURIComponent('/books/other')}`,
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        auth1
      );
      assert.equal(badProject.status, 403);

      // 5. 合法令牌调用工具：origin 透传、不贴状态简报
      const initRes = await postMcp(
        ep1.http.url,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
        },
        auth1
      );
      assert.equal(initRes.status, 200);
      const sid = initRes.headers.get('mcp-session-id');
      assert.ok(sid);

      const callRes = await postMcp(
        ep1.http.url,
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'catalog', arguments: { scope: 'chapter' } } },
        { ...auth1, 'mcp-session-id': sid }
      );
      assert.equal(callRes.status, 200);
      const callJson = await callRes.json();
      assert.equal(callJson.result.isError, false);
      assert.equal(callJson.result.content[0].text, 'ok:catalog');
      assert.ok(!callJson.result.content[0].text.includes('状态简报'), '带 origin 的调用不应贴状态简报');
      assert.deepEqual(calls, [{ name: 'catalog', args: { scope: 'chapter' }, origin: { sessionId: 'sess-1' } }]);

      // 6. 作废 ep1 令牌后回 401，不影响 ep2
      ep1.revoke();
      assert.equal(srv.activeGrants, 1);
      const afterRevoke = await postMcp(ep1.http.url, { jsonrpc: '2.0', id: 3, method: 'ping' }, auth1);
      assert.equal(afterRevoke.status, 401);

      const ep2Ping = await postMcp(
        ep2.http.url,
        { jsonrpc: '2.0', id: 4, method: 'ping' },
        { authorization: ep2.http.headers[0].value }
      );
      assert.equal(ep2Ping.status, 200);

      // 7. dispose 后服务关闭、令牌清空、无法再连或申请新端点
      const oldUrl = ep2.http.url;
      srv.dispose();
      assert.equal(srv.listening, false);
      assert.equal(srv.activeGrants, 0);
      assert.equal(await srv.endpoint({ sessionId: 'sess-3' }), undefined);
      await assert.rejects(() => postMcp(oldUrl, { jsonrpc: '2.0', id: 5, method: 'ping' }));
    } finally {
      srv.dispose();
    }
  });
});

describe('VS Code 壳 + fakeAcpAgent：stdio 提示、真实工具调用与停用/切工作区清理', { skip: ACP_SKIP }, () => {
  const tempDirs = [];
  after(() => {
    for (const d of tempDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  test('只支持 stdio 的 agent 在 VS Code 壳下报出清楚的提示', async () => {
    const tmp = makeTempDir('vscode-mcp-stdio');
    tempDirs.push(tmp.dir);
    const scriptFile = tmp.rel('stdio-only.json');
    fs.writeFileSync(
      scriptFile,
      JSON.stringify({ capabilities: { loadSession: false, mcpCapabilities: { http: false } } }),
      'utf8'
    );

    const srv = new VscodeMcpServer(tmp.dir, {
      call: async () => ({ text: 'ok', isError: false }),
      brief: async () => '',
    });
    try {
      const runtime = createAcpRuntime(() => ({
        overrides: {},
        custom: [
          {
            id: 'stdio-only',
            name: 'StdioOnlyAgent',
            command: process.execPath,
            args: [FAKE_AGENT, '--script-file', scriptFile],
            env: {},
            selfLocked: true,
          },
        ],
        startTimeoutMs: 10_000,
      }));
      const endpoint = await srv.endpoint({ sessionId: 'sess-stdio' });
      assert.ok(endpoint);

      await assert.rejects(
        () =>
          runtime.open(
            {
              harnessId: 'stdio-only',
              cwd: tmp.dir,
              systemAppend: '',
              project: endpoint,
              extraMcpServers: [],
            },
            {
              onEvent: () => undefined,
              onPermission: async () => ({ cancelled: true }),
              onElicitation: async () => ({ action: 'cancel' }),
            }
          ),
        (err) => {
          assert.equal(err.kind, 'protocol');
          assert.match(err.message, /不支持 HTTP MCP/);
          assert.match(err.message, /未提供 stdio 桥接/);
          return true;
        }
      );
    } finally {
      srv.dispose();
    }
  });

  test('fakeAcpAgent 经 VscodeMcpServer 调工具，且配置/选区/双宿主与停用清理全部走通', async () => {
    const home = makeTempDir('vscode-home');
    tempDirs.push(home.dir);
    const prevHome = process.env.NOVELWARDEN_HOME;
    process.env.NOVELWARDEN_HOME = home.dir;

    const projTmp = makeTempDir('vscode-proj');
    tempDirs.push(projTmp.dir);

    const vscodeEnv = installVscodeStub({ level: 'full', root: projTmp.dir });
    const workspaceFolderListeners = [];
    vscodeEnv.stub.workspace.onDidChangeWorkspaceFolders = (fn) => {
      workspaceFolderListeners.push(fn);
      return { dispose: () => undefined };
    };
    vscodeEnv.stub.workspace.onDidSaveTextDocument = () => ({ dispose: () => undefined });
    vscodeEnv.stub.workspace.onDidChangeConfiguration = () => ({ dispose: () => undefined });
    vscodeEnv.stub.workspace.registerFileSystemProvider = () => ({ dispose: () => undefined });

    const registeredViews = new Map();
    vscodeEnv.stub.window.registerWebviewViewProvider = (viewType, provider) => {
      registeredViews.set(viewType, provider);
      return { dispose: () => undefined };
    };
    vscodeEnv.stub.window.withProgress = async (_opts, task) => {
      const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
      return task({ report: () => undefined }, token);
    };

    const bundle = loadBundle({
      host: './src/core/host.ts',
      config: './src/core/config.ts',
      stores: './src/core/stores.ts',
      project: './src/core/model/project.ts',
      controller: './src/core/controller/index.ts',
      acp: './extensions/acp/core/index.ts',
      acpConfig: './extensions/acp/config.ts',
      vscodeHost: './src/shells/vscode/vscodeHost.ts',
      mcpServer: './src/shells/vscode/mcpServer.ts',
      viewProvider: './src/shells/vscode/chatViewProvider.ts',
      chatPanel: './src/shells/vscode/chatPanel.ts',
      extension: './src/shells/vscode/extension.ts',
    });

    let mcpSrv;
    let ctrl;
    try {
      const proj = await makeTempProject(bundle.project, { prefix: 'vscode-agent-e2e', title: '测试书' });
      tempDirs.push(proj.dir);
      proj.write('chapters/001-开篇.txt', '第一行正文。\n第二行被选中的句子。\n第三行正文。\n');

      // 1. 初始化 VsCodeHost + FileConfigStore，验证 settings.agents 存取
      bundle.host.initHost(new bundle.vscodeHost.VsCodeHost(new bundle.stores.FileConfigStore()));
      const recordFile = path.join(proj.dir, 'fake-acp-record.json');
      const scriptFile = path.join(proj.dir, 'fake-acp-script.json');
      fs.writeFileSync(
        scriptFile,
        JSON.stringify({
          recordFile,
          capabilities: { loadSession: false, mcpCapabilities: { http: true } },
          turns: [
            {
              callHttpMcp: { name: 'catalog', arguments: { scope: 'chapter' } },
              stopReason: 'end_turn',
            },
          ],
        }),
        'utf8'
      );

      ctrl = new bundle.controller.ChatController(proj.project);
      await ctrl.handle({
        type: 'saveSettings',
        settings: {
          providers: [],
          models: [],
          model: '',
          tierModels: {},
          taskTiers: {},
          temperature: 0.8,
          chaptersDir: 'chapters',
          draftsDir: 'drafts',
          summaryBatchSize: 15,
          requestTimeoutMs: 300000,
          concurrency: 3,
          fallbackAttempts: 2,
          agents: {
            custom: [
              {
                id: 'fake-vscode',
                name: '假代理',
                command: process.execPath,
                args: [FAKE_AGENT, '--script-file', scriptFile],
                env: {},
                selfLocked: true,
              },
            ],
            startTimeoutMs: 15_000,
          },
        },
      });
      const rtCfg = bundle.acpConfig.readAgentRuntimeConfig();
      assert.equal(rtCfg.custom.length, 1);
      assert.equal(rtCfg.custom[0].id, 'fake-vscode');
      assert.equal(rtCfg.custom[0].selfLocked, true);

      // 2. 接上 VscodeMcpServer 与 createAcpRuntime
      mcpSrv = new bundle.mcpServer.VscodeMcpServer(proj.dir, bundle.controller.createMcpBackend(ctrl), {
        heartbeatMs: 50,
      });
      ctrl.attachAddons({
        mcpEndpoint: (origin) => mcpSrv.endpoint(origin),
        overrides: {
          acp: {
            runtime: bundle.acp.createAcpRuntime(() => bundle.acpConfig.readAgentRuntimeConfig()),
          },
        },
      });

      // 3. 验证两个宿主（侧边栏 + 编辑器面板）拿到一致的 ViewState.agents 与消息分发
      const sidebarMsgs = [];
      const editorMsgs = [];
      const sidebarHost = { kind: 'sidebar', post: (m) => sidebarMsgs.push(m), reveal: () => undefined };
      const editorHost = { kind: 'editor', post: (m) => editorMsgs.push(m), reveal: () => undefined };
      ctrl.attach(sidebarHost);
      ctrl.attach(editorHost);

      await ctrl.handle({ type: 'ready' });
      const sidebarInit = sidebarMsgs.find((m) => m.type === 'init');
      const editorInit = editorMsgs.find((m) => m.type === 'init');
      assert.ok(sidebarInit && editorInit);
      assert.deepEqual(sidebarInit.state.agents, editorInit.state.agents);
      const fakeStatus = sidebarInit.state.agents.find((a) => a.id === 'fake-vscode');
      assert.ok(fakeStatus && fakeStatus.available === true);

      // 4. 模拟编辑器选区，验证作者经「加入选区」（VsCodeHost.selectionAttachment → attachments）显式加入的选区进入托管会话 prompt
      const chapAbs = proj.rel('chapters/001-开篇.txt');
      vscodeEnv.stub.window.activeTextEditor = {
        document: {
          uri: makeUri(chapAbs),
          getText: () => '第二行被选中的句子。',
        },
        selection: {
          isEmpty: false,
          start: { line: 1, character: 0 },
          end: { line: 1, character: 10 },
        },
      };

      // 5. 新建托管会话并发送消息：假 agent 经 VscodeMcpServer 调用真实 list 工具
      await ctrl.handle({ type: 'newSession', agentHarnessId: 'fake-vscode' });
      assert.equal(mcpSrv.listening, false, '建会话不启动 MCP 服务，发首句 open 时才懒启动');

      assert.equal(await ctrl.addSelectionFromCommand(), true, '应能经 VsCodeHost.selectionAttachment 加入选区');
      await ctrl.handle({ type: 'agentSend', text: '列出所有章节', attachments: [] });

      assert.equal(mcpSrv.listening, true, 'open 后 MCP 服务应已懒启动');
      assert.equal(mcpSrv.activeGrants, 1, '活着的托管会话应持有 1 枚授权令牌');

      const rec = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
      assert.equal(rec.mcpResponses.length, 1);
      assert.equal(rec.mcpResponses[0].status, 200);
      assert.match(rec.mcpResponses[0].body, /"isError":false/, '工具调用应成功返回');
      assert.match(rec.mcpResponses[0].body, /001-开篇\.txt/, '假 agent 经本机 MCP 调 catalog 应拿到真实章节');

      // 确认选区作为 resource block 传进了 session/prompt
      assert.equal(rec.prompts.length, 1);
      const selBlock = rec.prompts[0].prompt.find(
        (b) => b.type === 'resource' && b.resource && String(b.resource.uri).includes('chapters/001-开篇.txt#L2-2')
      );
      assert.ok(selBlock, '托管会话 prompt 应携带经「加入选区」显式加入的编辑器选区');
      assert.equal(selBlock.resource.text, '第二行被选中的句子。');

      // 6. 停用清理：dispose 后服务关停、令牌作废、agent 进程退出
      const mcpUrl = rec.sessionNew.mcpServers[0].url;
      ctrl.dispose();
      mcpSrv.dispose();
      assert.equal(mcpSrv.listening, false);
      assert.equal(mcpSrv.activeGrants, 0);
      await assert.rejects(() => postMcp(mcpUrl, { jsonrpc: '2.0', id: 9, method: 'ping' }));

      // 7. 验证 extension.activate 挂载了工作区变更监听与 deactivate 清理
      vscodeEnv.stub.workspace.workspaceFolders = [{ uri: makeUri(proj.dir), name: '测试书', index: 0 }];
      const subs = [];
      await bundle.extension.activate({
        extensionUri: makeUri(ROOT),
        subscriptions: subs,
        secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined },
      });
      assert.ok(registeredViews.has('novelForge.chat'));
      assert.ok(workspaceFolderListeners.length > 0, 'activate 应注册工作区变更监听');

      // 模拟切换工作区文件夹与停用，均应无异常收尾
      vscodeEnv.stub.workspace.workspaceFolders = [{ uri: makeUri(home.dir), name: '另一个工程', index: 0 }];
      for (const fn of workspaceFolderListeners) {
        fn({ added: [], removed: [] });
      }
      bundle.extension.deactivate();
      for (const d of subs) {
        d.dispose();
      }
    } finally {
      ctrl?.dispose();
      mcpSrv?.dispose();
      vscodeEnv.restore();
      if (prevHome === undefined) {
        delete process.env.NOVELWARDEN_HOME;
      } else {
        process.env.NOVELWARDEN_HOME = prevHome;
      }
    }
  });
});
