/**
 * 托管 ACP agent 会话控制（`controller/agent.ts` + `controller/mcp.ts` origin 路由）集成测试。
 *
 * 用手写的假 `AgentRuntime`（按剧本发事件）覆盖：
 * - 未 attach 时功能不出现
 * - 懒启动、存 `acpSessionId`、续上与续不上时的前情摘要与截断说明
 * - 事件落成 segments 且顺序正确（thought / plan / text / native tool / 带 origin 的 MCP 工具条交替）
 * - `ownMcp=true` 不重复画
 * - 带 `origin` 的 MCP 调用挂进对应会话（含非当前会话：不推流、照样落盘；origin 对不上时落回普通 MCP 气泡）
 * - prompt 构造：状态简报变了才带、`@` 附件（含显式 `@` drafts/）、编辑器选区、斜杠命令原样发送
 * - 权限与 elicitation 卡片答、超时与停止取消
 * - 选项修改与持久化、思考深度映射（仅 `thought_level`）
 * - 崩溃后在那一轮记错并 revoke 令牌，下一句重新起
 * - `open` 失败（AgentStartError：missing / auth / stderrTail）留在那一轮上
 * - 空闲回收与 `maxLive` 上限回收最久未用
 * - 撤销这一轮（`undoAgentTurn` 倒序撤多个 MCP 写盘步骤，跳过之后被改过的）
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;

function makeSendPayload(text, extra = {}) {
  return {
    text,
    stage: 'outline',
    capability: 'discuss',
    target: { kind: 'outline' },
    targetNo: 1,
    attachments: [],
    excludedIds: [],
    ...extra,
  };
}

/** 造一个按剧本运行的假 AgentRuntime + 可追踪 revoke 次数的 endpoint 工厂。 */
function makeFakeRuntime(opts = {}) {
  const launches = [];
  const handles = [];
  const revokedOrigins = [];
  let openSeq = 0;

  const harnessesList = opts.harnesses ?? [
    {
      id: 'claude',
      name: 'Claude Code',
      custom: false,
      available: true,
      commandLine: 'claude-agent-acp',
      installHint: 'npm i -g claude-agent-acp',
    },
    {
      id: 'codex',
      name: 'Codex',
      custom: false,
      available: false,
      reason: '没装',
      commandLine: 'codex-acp',
      installHint: 'npm i -g codex-acp',
    },
  ];

  const runtime = {
    async harnesses() {
      return harnessesList;
    },
    async open(launch, handlers, signal) {
      launches.push(launch);
      openSeq += 1;
      const idx = openSeq;
      if (opts.onOpen) {
        const custom = await opts.onOpen(launch, handlers, signal, idx);
        if (custom) {
          handles.push(custom);
          return custom;
        }
      }

      let resolveExit;
      const exited = new Promise((r) => {
        resolveExit = r;
      });
      const setOptionCalls = [];
      const prompts = [];
      let closed = false;

      const handle = {
        sessionId: opts.sessionId ? opts.sessionId(launch, idx) : `acp-s-${idx}`,
        resumed: opts.resumed ? opts.resumed(launch, idx) : Boolean(launch.resumeId),
        agentName: `FakeAgent ${idx}.0`,
        options: opts.options ?? [
          {
            id: 'model',
            name: '模型',
            category: 'model',
            current: 'sonnet',
            values: [
              { value: 'sonnet', name: 'Sonnet' },
              { value: 'opus', name: 'Opus' },
            ],
          },
          {
            id: 'effort',
            name: '思考深度',
            category: 'thought_level',
            current: 'low',
            values: [
              { value: 'off', name: '关闭' },
              { value: 'low', name: '低' },
              { value: 'medium', name: '中' },
              { value: 'high', name: '高' },
            ],
          },
        ],
        commands: opts.commands ?? [{ name: 'plan', description: '规划下一章' }],
        prompts,
        setOptionCalls,
        get closed() {
          return closed;
        },
        crash(stderrTail = 'segfault in agent') {
          resolveExit({ code: 139, signal: null, stderrTail, expected: false });
        },
        async prompt(blocks, promptSignal) {
          prompts.push(blocks);
          if (opts.onPrompt) {
            return await opts.onPrompt({ blocks, signal: promptSignal, handlers, launch, handle, idx, promptIndex: prompts.length });
          }
          handlers.onEvent({ kind: 'text', text: `回复 #${prompts.length}` });
          return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 } };
        },
        async setOption(id, value) {
          setOptionCalls.push({ id, value });
        },
        async close() {
          if (!closed) {
            closed = true;
            resolveExit({ code: 0, signal: null, stderrTail: '', expected: true });
          }
        },
        exited,
      };
      handles.push(handle);
      return handle;
    },
  };

  const mcpEndpoint = async (origin) => ({
    http: { type: 'http', name: 'novelwarden-project', url: 'http://127.0.0.1:1/mcp', headers: [] },
    revoke() {
      revokedOrigins.push(origin.sessionId);
    },
  });

  return { runtime, mcpEndpoint, launches, handles, revokedOrigins };
}

async function setupEnv(opts = {}) {
  const settings = opts.settings ?? {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    agents: { idleMinutes: 15, maxLive: 3, ...(opts.agentsSettings ?? {}) },
  };
  let currentSelection = opts.selection;
  const h = makeFakeHost({
    name: 'standalone',
    supportsVscodeLm: true,
    settings: () => settings,
  });
  if (opts.selection !== undefined) {
    h.host.selectionAttachment = async () => currentSelection;
  }
  bundle.host.initHost(h.host);

  const t = await makeTempProject(bundle.project, { prefix: 'agentSess', title: '青云剑录' });
  const ws = new bundle.ws.Workspace(t.project);
  await ws.writePlot({
    no: 1,
    title: '夜入青云',
    upstreamHash: '',
    done: false,
    sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '主角夜探青云宗' },
  });
  await t.project.syncManifest();

  const controller = new bundle.controller.ChatController(t.project);
  const posted = [];
  controller.attach({
    kind: 'sidebar',
    post: (m) => posted.push(m),
    reveal() {},
  });
  const backend = bundle.controller.createMcpBackend(controller);

  return {
    t,
    ws,
    controller,
    backend,
    posted,
    setSelection(s) {
      currentSelection = s;
    },
    dispose() {
      controller.dispose();
      cleanup(t.dir, bundle.db);
    },
  };
}

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    controller: './src/core/controller/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    acp: './src/core/acp/types.ts',
    db: './src/core/runtime/db.ts',
  });
});

describe('托管 ACP agent 会话控制（集成）', () => {
  test('未 attachAgents 时功能不出现，建托管会话被拒', async () => {
    const env = await setupEnv();
    try {
      const state = await env.controller.buildState();
      assert.deepEqual(state.agents, []);

      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      assert.equal(env.controller.current.agent, undefined);
      assert.ok(env.posted.some((m) => m.type === 'toast' && m.level === 'error' && m.message.includes('未启用')));
    } finally {
      env.dispose();
    }
  });

  test('开会话、续上与续不上时的前情摘要及截断说明（第 2 条）', async () => {
    let allowResume = true;
    const fake = makeFakeRuntime({
      resumed: (launch) => Boolean(launch.resumeId) && allowResume,
    });
    const env = await setupEnv();
    try {
      env.controller.attachAgents({ runtime: fake.runtime, mcpEndpoint: fake.mcpEndpoint });
      const state = await env.controller.buildState();
      assert.equal(state.agents.length, 2);

      // 建绑定 claude 的会话：此时懒启动，尚未 open
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      assert.equal(fake.launches.length, 0);
      assert.equal(env.controller.current.agent?.harnessId, 'claude');

      // 发第一句才 open，记录 acpSessionId
      await env.controller.handle({ type: 'send', payload: makeSendPayload('第一句：' + '甲'.repeat(1500)) });
      assert.equal(fake.launches.length, 1);
      assert.equal(fake.launches[0].resumeId, undefined);
      assert.equal(env.controller.current.agent?.acpSessionId, 'acp-s-1');

      // 关闭进程再发第二句：允许续上 -> 带 resumeId，resumed=true，不注前情摘要
      await env.controller.handle({ type: 'closeAgentSession' });
      assert.equal(fake.revokedOrigins.length, 1);
      await env.controller.handle({ type: 'send', payload: makeSendPayload('第二句') });
      assert.equal(fake.launches.length, 2);
      assert.equal(fake.launches[1].resumeId, 'acp-s-1');
      assert.ok(!fake.handles[1].prompts[0].some((b) => b.type === 'text' && b.text.includes('# 前情摘要')));

      // 再关进程并模拟续不上（resumed=false）：第一轮 prompt 注入前情摘要且本轮写明截断说明
      allowResume = false;
      await env.controller.handle({ type: 'closeAgentSession' });
      await env.controller.handle({ type: 'send', payload: makeSendPayload('第三句') });
      assert.equal(fake.launches.length, 3);
      assert.equal(fake.launches[2].resumeId, 'acp-s-2');
      const recapBlock = fake.handles[2].prompts[0].find((b) => b.type === 'text' && b.text.includes('# 前情摘要'));
      assert.ok(recapBlock, '续不上时应注入前情摘要');
      const lastTurn = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.ok(lastTurn.agentNotes?.some((n) => n.includes('未能续接') && n.includes('截')), '截断说明必须记在这一轮上');
    } finally {
      env.dispose();
    }
  });

  test('事件落段顺序正确（含与带 origin 的 MCP 工具条交替）、ownMcp 不重复画、后台会话不推流照样落盘', async () => {
    const env = await setupEnv();
    let releaseSecondTurn;
    const secondTurnGate = new Promise((r) => {
      releaseSecondTurn = r;
    });
    const fake = makeFakeRuntime({
      async onPrompt({ handlers, promptIndex }) {
        if (promptIndex === 1) {
          handlers.onEvent({ kind: 'thought', text: '先思考一下' });
          handlers.onEvent({ kind: 'plan', entries: [{ content: '写世界观', status: 'in_progress', priority: 'high' }] });
          handlers.onEvent({ kind: 'text', text: '我来写设定。' });
          // 原生工具：应画成 native 行
          handlers.onEvent({ kind: 'tool', id: 'nat-1', title: '读笔记', toolKind: 'read', status: 'in_progress', ownMcp: false });
          handlers.onEvent({ kind: 'tool', id: 'nat-1', title: '读笔记', toolKind: 'read', status: 'completed', detail: '已读 10 行', ownMcp: false });
          // ownMcp=true：不画，由 controller/mcp.ts 画
          handlers.onEvent({ kind: 'tool', id: 'mcp-dup', title: 'write', status: 'completed', ownMcp: true });
          // 真正经 MCP 调本工程写盘（带 origin）
          const res = await env.backend.call(
            'write',
            { path: '.novelwarden/world.md', content: '# 世界观\n\n灵气复苏。', mode: 'overwrite' },
            new AbortController().signal,
            { sessionId: env.controller.current.id }
          );
          assert.equal(res.isError, false);
          handlers.onEvent({ kind: 'text', text: '写完了。' });
          handlers.onEvent({ kind: 'usage', usedTokens: 500, contextSize: 100000, cost: { amount: 0.01, currency: 'USD' } });
          return { stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 200, totalTokens: 500 } };
        }
        // 第二轮：等主测试切走会话后再调 MCP，验证后台会话不推流照样落盘
        await secondTurnGate;
        const bgId = fake.handles[0].bgSessionId;
        handlers.onEvent({ kind: 'text', text: '后台开始写。' });
        const res = await env.backend.call(
          'write',
          { path: '.novelwarden/premise.md', content: '# 故事前提\n\n少年入宗。', mode: 'overwrite' },
          new AbortController().signal,
          { sessionId: bgId }
        );
        assert.equal(res.isError, false);
        handlers.onEvent({ kind: 'text', text: '后台完成。' });
        return { stopReason: 'end_turn' };
      },
    });

    try {
      env.controller.attachAgents({ runtime: fake.runtime, mcpEndpoint: fake.mcpEndpoint });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      const agentSessionId = env.controller.current.id;

      await env.controller.handle({ type: 'send', payload: makeSendPayload('帮我写世界观') });
      const turn = env.controller.current.turns[1];
      assert.equal(turn.agent, true);
      assert.deepEqual(
        turn.segments.map((s) => (s.kind === 'tool' ? `tool:${s.call.native ? 'native' : 'mcp'}` : s.kind)),
        ['thought', 'plan', 'text', 'tool:native', 'tool:mcp', 'text']
      );
      // ownMcp=true 没有重复画
      assert.equal(turn.segments.filter((s) => s.kind === 'tool' && s.call.callId === 'mcp-dup').length, 0);
      assert.equal(turn.agentUsage?.usedTokens, 500);
      assert.equal(turn.agentUsage?.cost?.currency, 'USD');

      // 启动第二轮但不 await，立即切到一个新会话，再放行第二轮
      fake.handles[0].bgSessionId = agentSessionId;
      const bgPromise = env.controller.handle({ type: 'send', payload: makeSendPayload('后台写前提') });
      // 等待第二轮进入 running
      await new Promise((r) => setTimeout(r, 20));
      await env.controller.handle({ type: 'newSession' });
      const otherSessionId = env.controller.current.id;
      assert.notEqual(otherSessionId, agentSessionId);

      const beforeLen = env.posted.length;
      releaseSecondTurn();
      await bgPromise;

      // 当前会话没有收到后台会话的 delta / toolCall / toolResult
      const leaked = env.posted.slice(beforeLen).filter((m) => m.type === 'delta' || m.type === 'toolCall' || m.type === 'toolResult');
      assert.deepEqual(leaked, []);
      assert.equal(env.controller.current.turns.length, 0);

      // 后台会话落了盘，且包含文字 + MCP 工具条
      const saved = await env.controller.store.read(agentSessionId);
      assert.ok(saved);
      const bgTurn = saved.turns[saved.turns.length - 1];
      assert.deepEqual(
        bgTurn.segments.map((s) => (s.kind === 'tool' ? 'tool:mcp' : s.kind)),
        ['text', 'tool:mcp', 'text']
      );

      // origin 对不上任何正在跑的托管会话时，回落到当前会话的 MCP 气泡
      const fallbackRes = await env.backend.call(
        'write',
        { path: '.novelwarden/world.md', content: '# 世界观\n\n改写。', mode: 'overwrite' },
        new AbortController().signal,
        { sessionId: 'non-existent-session' }
      );
      assert.equal(fallbackRes.isError, false);
      assert.equal(env.controller.current.turns.length, 1);
      assert.equal(env.controller.current.turns[0].mcp, true);
    } finally {
      env.dispose();
    }
  });

  test('prompt 构造：状态简报变了才带、@ 附件（含显式 @ drafts/）、选区、斜杠命令原样发送', async () => {
    const fake = makeFakeRuntime();
    const env = await setupEnv();
    try {
      // 建一章正文和草稿
      await env.ws.write('chapters/001-夜入青云.txt', { text: '正文第一段。' }, { mode: 'create' });
      const draftRel = env.t.project.draftRelPathFor('chapters/001-夜入青云.txt');
      await env.ws.write(draftRel, { text: '草稿内容：未定稿思路。' }, { mode: 'create' });

      env.controller.attachAgents({ runtime: fake.runtime, mcpEndpoint: fake.mcpEndpoint });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });

      // 第一轮：带显式 @ 的草稿 + 选区附件 + 状态简报 + 斜杠命令
      env.controller.addAttachment({ id: `file:${draftRel}`, kind: 'file', label: '第1章草稿', relPath: draftRel });
      env.controller.addAttachment({
        id: 'sel:chapters/001.txt:1-2',
        kind: 'selection',
        label: '001.txt:1-2',
        relPath: 'chapters/001.txt',
        range: { start: 1, end: 2 },
        text: '选中的句子',
      });
      await env.controller.handle({ type: 'send', payload: makeSendPayload('/plan 讨论一下') });
      const blocks1 = fake.handles[0].prompts[0];
      assert.ok(blocks1.some((b) => b.type === 'text' && b.text.includes('# 当前工程')), '首次应带状态简报');
      assert.ok(blocks1.some((b) => b.type === 'resource' && b.text.includes('草稿内容：未定稿思路')), '显式 @ 草稿应带入');
      assert.ok(blocks1.some((b) => b.type === 'resource' && b.text.includes('选中的句子')), '编辑器选区应带入');
      assert.equal(blocks1[blocks1.length - 1].text, '/plan 讨论一下', '斜杠命令应原样作为文本发给 agent');

      // 第二轮：工程没变、不 @ 草稿 -> 不重复带状态简报，也不带草稿（第 10 / 20 条）
      env.setSelection(undefined);
      await env.controller.handle({ type: 'send', payload: makeSendPayload('继续') });
      const blocks2 = fake.handles[0].prompts[1];
      assert.ok(!blocks2.some((b) => b.type === 'text' && b.text.includes('# 当前工程')), '简报没变不重复带');
      assert.ok(!blocks2.some((b) => b.type === 'resource' && b.text.includes('草稿内容')), '未 @ 草稿不带入');
    } finally {
      env.dispose();
    }
  });

  test('权限与 elicitation 卡片：正常回答、超时取消、停止取消', async () => {
    const answers = [];
    const fake = makeFakeRuntime({
      async onPrompt({ handlers, promptIndex }) {
        if (promptIndex === 1) {
          const perm = await handlers.onPermission({
            title: '访问外部链接',
            toolKind: 'fetch',
            options: [
              { id: 'allow', name: '允许一次', kind: 'allow_once' },
              { id: 'deny', name: '拒绝', kind: 'reject_once' },
            ],
          });
          const elic = await handlers.onElicitation({
            message: '请填写主角小名',
            schema: { type: 'object', properties: { nick: { type: 'string' } } },
          });
          answers.push({ perm, elic });
          handlers.onEvent({ kind: 'text', text: '收到回答' });
          return { stopReason: 'end_turn' };
        }
        // 第二轮：不回答，等超时
        const perm = await handlers.onPermission({
          title: '超时测试',
          options: [{ id: 'allow', name: '允许', kind: 'allow_once' }],
        });
        const elic = await handlers.onElicitation({
          message: '超时表单',
          schema: {},
        });
        answers.push({ perm, elic });
        return { stopReason: 'end_turn' };
      },
    });
    const env = await setupEnv();
    try {
      env.controller.attachAgents({
        runtime: fake.runtime,
        mcpEndpoint: fake.mcpEndpoint,
        cardTimeoutMs: 40,
      });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });

      // 监听前端收到的卡片并立即回答第一轮
      const origPost = env.controller.post.bind(env.controller);
      let autoAnswer = true;
      env.controller.post = (m) => {
        origPost(m);
        if (autoAnswer && m.type === 'agentPermission') {
          void env.controller.handle({ type: 'agentPermissionResult', requestId: m.request.requestId, optionId: 'allow' });
        }
        if (autoAnswer && m.type === 'agentElicitation') {
          void env.controller.handle({ type: 'agentElicitationResult', requestId: m.request.requestId, action: 'accept', content: { nick: '阿昭' } });
        }
      };

      await env.controller.handle({ type: 'send', payload: makeSendPayload('第一问') });
      assert.deepEqual(answers[0].perm, { optionId: 'allow' });
      assert.deepEqual(answers[0].elic, { action: 'accept', content: { nick: '阿昭' } });

      // 第二轮关闭自动回答，等 40ms 超时按取消处理
      autoAnswer = false;
      await env.controller.handle({ type: 'send', payload: makeSendPayload('第二问') });
      assert.deepEqual(answers[1].perm, { cancelled: true });
      assert.deepEqual(answers[1].elic, { action: 'cancel' });
    } finally {
      env.dispose();
    }
  });

  test('停止、崩溃后重起、open 失败提示（AgentStartError）', async () => {
    const env = await setupEnv();
    let mode = 'missing';
    let abortSeen = false;
    const fake = makeFakeRuntime({
      async onOpen(_launch, _handlers, _signal, idx) {
        if (mode === 'missing') {
          throw new bundle.acp.AgentStartError('missing', '找不到 claude-agent-acp', undefined, 'ENOENT');
        }
        if (mode === 'auth') {
          throw new bundle.acp.AgentStartError('auth', '未登录', undefined, '401 Unauthorized');
        }
        return undefined;
      },
      async onPrompt({ signal, handle }) {
        if (mode === 'stop') {
          await new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              abortSeen = true;
              resolve();
            });
          });
          return { stopReason: 'cancelled' };
        }
        if (mode === 'crash') {
          handle.crash('fatal: out of memory');
          throw new Error('pipe closed');
        }
        return { stopReason: 'end_turn' };
      },
    });
    try {
      env.controller.attachAgents({ runtime: fake.runtime, mcpEndpoint: fake.mcpEndpoint });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });

      // 1. open 失败：missing -> 自动带上 installHint 与 stderrTail，并 revoke 令牌
      await env.controller.handle({ type: 'send', payload: makeSendPayload('试启动1') });
      const t1 = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.equal(t1.agentError?.kind, 'missing');
      assert.equal(t1.agentError?.hint, 'npm i -g claude-agent-acp');
      assert.equal(t1.agentError?.stderrTail, 'ENOENT');
      assert.equal(fake.revokedOrigins.length, 1);

      // 2. open 失败：auth -> 带登录提示
      mode = 'auth';
      await env.controller.handle({ type: 'send', payload: makeSendPayload('试启动2') });
      const t2 = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.equal(t2.agentError?.kind, 'auth');
      assert.ok(t2.agentError?.hint?.includes('登录'));
      assert.equal(fake.revokedOrigins.length, 2);

      // 3. 停止正在跑的轮次
      mode = 'stop';
      const p = env.controller.handle({ type: 'send', payload: makeSendPayload('长任务') });
      await new Promise((r) => setTimeout(r, 20));
      await env.controller.handle({ type: 'stop' });
      await p;
      assert.equal(abortSeen, true);
      const t3 = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.equal(t3.interrupted, true);

      // 4. 崩溃 -> 在那一轮记错、revoke，下一句重新起
      mode = 'crash';
      await env.controller.handle({ type: 'send', payload: makeSendPayload('触发崩溃') });
      const t4 = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.equal(t4.agentError?.kind, 'crash');
      assert.ok(t4.agentError?.stderrTail?.includes('out of memory'));
      assert.equal(fake.revokedOrigins.length, 3);

      mode = 'ok';
      await env.controller.handle({ type: 'send', payload: makeSendPayload('重起恢复') });
      const t5 = env.controller.current.turns[env.controller.current.turns.length - 1];
      assert.equal(t5.agentError, undefined);
      assert.equal(fake.handles.length, 2, '崩溃后下一句应重新 open 新进程');
    } finally {
      env.dispose();
    }
  });

  test('选项修改与持久化、思考深度映射、空闲回收与 maxLive 上限回收', async () => {
    const fake = makeFakeRuntime();
    const env = await setupEnv({ agentsSettings: { maxLive: 2 } });
    try {
      env.controller.attachAgents({
        runtime: fake.runtime,
        mcpEndpoint: fake.mcpEndpoint,
        idleTimeoutMs: 60,
      });

      // 会话 1：发消息、改选项、改思考深度
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      const s1 = env.controller.current.id;
      await env.controller.handle({ type: 'send', payload: makeSendPayload('s1') });
      await env.controller.handle({ type: 'setAgentOption', optionId: 'model', value: 'opus' });
      assert.equal(env.controller.current.agent?.options?.model, 'opus');
      assert.deepEqual(fake.handles[0].setOptionCalls[0], { id: 'model', value: 'opus' });

      await env.controller.handle({ type: 'setThinking', depth: 'high' });
      assert.equal(env.controller.current.agent?.options?.effort, 'high');
      assert.deepEqual(fake.handles[0].setOptionCalls[1], { id: 'effort', value: 'high' });

      // 连续开会话 2 和会话 3（maxLive=2）-> 最久未用的会话 1 应被回收并 revoke
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      await env.controller.handle({ type: 'send', payload: makeSendPayload('s2') });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      await env.controller.handle({ type: 'send', payload: makeSendPayload('s3') });
      assert.equal(fake.handles[0].closed, true, '超出 maxLive 时应回收最久未用的会话 1');
      assert.ok(fake.revokedOrigins.includes(s1));

      // 等空闲回收（60ms）-> 会话 2 和 3 都自动回收
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(fake.handles[1].closed, true);
      assert.equal(fake.handles[2].closed, true);
    } finally {
      env.dispose();
    }
  });

  test('撤销这一轮（undoAgentTurn）：倒序撤多个 MCP 写盘步骤，跳过之后被改过的', async () => {
    const env = await setupEnv();
    const fake = makeFakeRuntime({
      async onPrompt({ handlers }) {
        // 先写 world.md，再改 world.md，再新建 premise.md
        const sid = env.controller.current.id;
        await env.backend.call('write', { path: '.novelwarden/world.md', content: '# 世界观\n\n第一版。', mode: 'overwrite' }, new AbortController().signal, { sessionId: sid });
        await env.backend.call('write', { path: '.novelwarden/world.md', content: '# 世界观\n\n第二版。', mode: 'overwrite' }, new AbortController().signal, { sessionId: sid });
        await env.backend.call('write', { path: '.novelwarden/premise.md', content: '# 故事前提\n\n新建内容。', mode: 'overwrite' }, new AbortController().signal, { sessionId: sid });
        // 原生工具不参与撤销
        handlers.onEvent({ kind: 'tool', id: 'nat-r', title: '读', toolKind: 'read', status: 'completed', ownMcp: false });
        return { stopReason: 'end_turn' };
      },
    });
    try {
      await env.ws.write('.novelwarden/world.md', { text: '# 世界观\n\n原始版。' }, { mode: 'overwrite', review: false });
      env.controller.attachAgents({ runtime: fake.runtime, mcpEndpoint: fake.mcpEndpoint });
      await env.controller.handle({ type: 'newSession', agentHarnessId: 'claude' });
      await env.controller.handle({ type: 'send', payload: makeSendPayload('连改两份文件') });

      assert.equal((await env.ws.read('.novelwarden/world.md')).text.trim(), '# 世界观\n\n第二版。');
      assert.equal((await env.ws.read('.novelwarden/premise.md')).text.trim(), '# 故事前提\n\n新建内容。');

      // 作者手改了 premise.md，撤销这一轮应跳过 premise.md，但把 world.md 倒序退回「原始版」
      await env.ws.write('.novelwarden/premise.md', { text: '# 故事前提\n\n作者后来手改的。' }, { mode: 'overwrite', review: false });
      const turn = env.controller.current.turns[1];
      const beforeUndoCount = env.posted.filter((m) => m.type === 'turnDone' && m.turn?.id === turn.id).length;
      await env.controller.handle({ type: 'undoAgentTurn', turnId: turn.id });

      assert.equal((await env.ws.read('.novelwarden/world.md')).text.trim(), '# 世界观\n\n原始版。');
      assert.equal((await env.ws.read('.novelwarden/premise.md')).text.trim(), '# 故事前提\n\n作者后来手改的。');
      const mcpRows = turn.segments.filter((s) => s.kind === 'tool' && !s.call.native);
      assert.equal(mcpRows.length, 3);
      assert.ok(mcpRows.every((s) => Boolean(s.call.undone)));
      const afterUndo = env.posted.filter((m) => m.type === 'turnDone' && m.turn?.id === turn.id);
      assert.equal(afterUndo.length, beforeUndoCount + 1, 'undoAgentTurn 完成后应重推 turnDone 以更新轮尾按钮');
    } finally {
      env.dispose();
    }
  });
});
