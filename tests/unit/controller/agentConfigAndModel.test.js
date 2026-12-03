/**
 * 托管 ACP agent 的纯逻辑单元测试：
 * - 设置项 `agents` 的容错归一与 `readAgentRuntimeConfig`
 * - 旧会话兼容与 `isBuiltinAgentTurn` 不误判托管 agent 轮次
 * - 序列化（`thought` / `plan` / `native` / `agent` / `agentUsage` / `agentError` / `agentNotes`）
 * - 续不上时的前情摘要截断说明（第 2 条）与思考深度映射（第 26 条）
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, hasAcpAddon, ACP_SKIP } = require('../../helpers/load');
const { makeTempDir } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const fs = require('fs');
const path = require('path');

let bundle;
let tmp;

before(() => {
  const entries = {
    host: './src/core/host.ts',
    config: './src/core/config.ts',
    project: './src/core/model/project.ts',
    session: './src/core/model/session.ts',
    serialize: './src/core/controller/serialize.ts',
  };
  if (hasAcpAddon) {
    entries.acpConfig = './extensions/acp/config.ts';
    entries.agent = './extensions/acp/controller.ts';
    entries.acp = './extensions/acp/core/types.ts';
  }
  bundle = loadBundle(entries);
  tmp = makeTempDir('agentUnit');
});

after(() => {
  if (tmp) cleanup(tmp.dir);
});

describe('config.ts · 托管 agent 设置容错归一', { skip: ACP_SKIP }, () => {
  test('空值或非对象退回完整缺省值', () => {
    for (const bad of [undefined, null, 'bad', 123, []]) {
      const s = bundle.acpConfig.normalizeAgentsSettings(bad);
      assert.deepEqual(s, {
        overrides: {},
        custom: [],
        startTimeoutMs: 60000,
        idleMinutes: 15,
        maxLive: 3,
        extraMcpServers: [],
      });
    }
  });

  test('清洗非法 overrides / custom / extraMcpServers，越界数值 clamp，剔除保留名 novelwarden-project', () => {
    const s = bundle.acpConfig.normalizeAgentsSettings({
      overrides: {
        claude: { command: ' /opt/claude-acp ', args: ['--flag', 123, '--ok'], env: { FOO: 'bar', BAD: 1 } },
        '': { command: 'ignored' },
        empty: { command: '   ' },
      },
      custom: [
        { id: 'my-bot', name: '我的代理', command: 'my-bot-acp', args: ['-a', 42], env: { K: 'V' }, selfLocked: true },
        { id: 'my-bot', command: 'duplicate-ignored', selfLocked: true },
        { id: 'unlocked', command: 'foo', selfLocked: 'true' },
        {
          id: 'remote-acp',
          name: '远程代理',
          connect: { url: ' tcp://127.0.0.1:7790 ', tokenFile: '/tmp/t', tokenMetaPath: 'auth.token', meta: { a: 1 } },
          toolsVia: 'external',
        },
        { id: 'bad-connect', connect: { url: '   ' } },
        { id: '', command: 'no-id', selfLocked: true },
        { id: 'no-cmd', command: '   ', selfLocked: true },
      ],
      startTimeoutMs: 100,
      idleMinutes: 99999,
      maxLive: 0,
      extraMcpServers: [
        { type: 'http', name: bundle.acp.PROJECT_MCP_NAME, url: 'http://127.0.0.1:1/mcp', headers: [] },
        { type: 'http', name: 'wiki', url: 'https://example.com/mcp', headers: [{ name: 'Auth', value: 'x' }, { name: '', value: 'bad' }] },
        { type: 'http', name: 'wiki', url: 'https://dup.example.com/mcp', headers: [] },
        { type: 'stdio', name: 'local-tool', command: 'node', args: ['srv.js', 99], env: [{ name: 'A', value: '1' }] },
        { type: 'http', name: 'no-url', url: '' },
        { type: 'unknown', name: 'bad' },
      ],
    });

    assert.deepEqual(s.overrides, {
      claude: { command: '/opt/claude-acp', args: ['--flag', '--ok'], env: { FOO: 'bar' } },
    });
    assert.deepEqual(s.custom, [
      { id: 'my-bot', name: '我的代理', command: 'my-bot-acp', args: ['-a'], env: { K: 'V' }, selfLocked: true },
      { id: 'unlocked', name: 'unlocked', command: 'foo', args: [], env: {}, selfLocked: false },
      {
        id: 'remote-acp',
        name: '远程代理',
        connect: { url: 'tcp://127.0.0.1:7790', tokenFile: '/tmp/t', tokenMetaPath: 'auth.token', meta: { a: 1 } },
        selfLocked: false,
        toolsVia: 'external',
      },
    ]);
    assert.equal(s.startTimeoutMs, 5000);
    assert.equal(s.idleMinutes, 1440);
    assert.equal(s.maxLive, 1);
    assert.deepEqual(s.extraMcpServers, [
      { type: 'http', name: 'wiki', url: 'https://example.com/mcp', headers: [{ name: 'Auth', value: 'x' }] },
      { type: 'stdio', name: 'local-tool', command: 'node', args: ['srv.js'], env: [{ name: 'A', value: '1' }] },
    ]);
  });

  test('readAgentRuntimeConfig 只导出 runtime 需要的字段', () => {
    const settings = {
      agents: {
        overrides: { codex: { command: '/usr/local/bin/codex-acp' } },
        custom: [{ id: 'c1', name: 'C1', command: 'c1-bin', selfLocked: true }],
        startTimeoutMs: 45000,
        idleMinutes: 30,
        maxLive: 5,
        extraMcpServers: [{ type: 'http', name: 'ext', url: 'http://localhost:9/mcp', headers: [] }],
      },
    };
    const h = makeFakeHost({ settings: () => settings });
    bundle.host.initHost(h.host);
    const rt = bundle.acpConfig.readAgentRuntimeConfig();
    assert.deepEqual(rt, {
      overrides: { codex: { command: '/usr/local/bin/codex-acp' } },
      custom: [{ id: 'c1', name: 'C1', command: 'c1-bin', args: [], env: {}, selfLocked: true }],
      startTimeoutMs: 45000,
    });
  });
});

describe('session.ts & serialize.ts · 旧会话兼容与托管段序列化', () => {
  test('isBuiltinAgentTurn 不误判托管 agent 轮次', () => {
    const segs = [{ kind: 'text', text: '好的' }];
    assert.equal(bundle.session.isBuiltinAgentTurn({ id: '1', role: 'assistant', content: '好的', at: 'x', segments: segs }), true);
    assert.equal(bundle.session.isBuiltinAgentTurn({ id: '2', role: 'assistant', content: '好的', at: 'x', segments: segs, mcp: true }), false);
    assert.equal(bundle.session.isBuiltinAgentTurn({ id: '3', role: 'assistant', content: '好的', at: 'x', segments: segs, agent: true }), false);
  });

  test('旧会话文件（无 agent 字段或带未知字段）照读不崩', async () => {
    const proj = bundle.project.NovelProject.open(tmp.dir);
    const store = new bundle.session.SessionStore(proj);
    const dir = proj.sessionsDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'legacy-1.json'),
      JSON.stringify({
        id: 'legacy-1',
        title: '老会话',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        target: { kind: 'outline' },
        stage: 'outline',
        capability: 'discuss',
        unknownFutureField: { a: 1 },
        turns: [{ id: 't1', role: 'user', content: '你好', at: '2026-01-01T00:00:00.000Z' }],
        drafts: [],
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, 'bad-agent.json'),
      JSON.stringify({
        id: 'bad-agent',
        title: '坏 agent 字段',
        agent: { harnessId: '   ', options: 'not-an-obj' },
        turns: [],
        drafts: [],
      }),
      'utf8'
    );

    const legacy = await store.read('legacy-1');
    assert.ok(legacy);
    assert.equal(legacy.title, '老会话');
    assert.equal(legacy.agent, undefined);
    assert.equal(legacy.turns.length, 1);

    const badAgent = await store.read('bad-agent');
    assert.ok(badAgent);
    assert.equal(badAgent.agent, undefined);
  });

  test('serializeTurn 保留 thought / plan / native tool / agentUsage / agentError / agentNotes', () => {
    const turn = {
      id: 'a1',
      role: 'assistant',
      content: '正文回复',
      at: '2026-11-29T00:00:00.000Z',
      agent: true,
      agentUsage: { inputTokens: 100, outputTokens: 50, usedTokens: 150, contextSize: 200000 },
      agentNotes: ['截掉了最早的 2 轮'],
      segments: [
        { kind: 'thought', text: '先查大纲' },
        { kind: 'plan', entries: [{ content: '读大纲', status: 'completed', priority: 'high' }] },
        { kind: 'tool', call: { callId: 'nt1', name: 'read', title: '读文件', ok: true, summary: '完成', elapsedMs: 0, native: true, toolKind: 'read' } },
        { kind: 'text', text: '正文回复' },
      ],
    };
    const out = bundle.serialize.serializeTurn(turn);
    assert.equal(out.agent, true);
    assert.equal(out.builtinAgent, undefined);
    assert.deepEqual(out.agentUsage, turn.agentUsage);
    assert.deepEqual(out.agentNotes, turn.agentNotes);
    assert.equal(out.segments.length, 4);
    assert.equal(out.segments[0].kind, 'thought');
    assert.equal(out.segments[1].kind, 'plan');
    assert.equal(out.segments[2].call.native, true);
    assert.equal(out.segments[2].call.toolKind, 'read');
  });
});

describe('agent.ts · 纯函数：前情摘要与思考深度映射', { skip: ACP_SKIP }, () => {
  test('buildHistoryRecap 超出字符上限时从最老轮次丢弃并给出截断说明（第 2 条）', () => {
    const turns = [
      { id: 'u1', role: 'user', content: '第一轮：' + '甲'.repeat(120), at: 'x' },
      { id: 'a1', role: 'assistant', content: '回复一：' + '乙'.repeat(120), at: 'x' },
      { id: 'u2', role: 'user', content: '第二轮：最新问题', at: 'x' },
      { id: 'a2', role: 'assistant', content: '回复二：最新结论', at: 'x' },
    ];
    const recap = bundle.agent.buildHistoryRecap(turns, 160, 100);
    assert.ok(recap.droppedTurns >= 1);
    assert.ok(recap.note && recap.note.includes('截掉了最早的'));
    assert.ok(recap.text.includes('最新结论'));
  });

  test('mapThinkingToOption 只映射 category === thought_level 的选项（第 26 条）', () => {
    const thoughtOpt = {
      id: 'reasoning',
      name: '思考深度',
      category: 'thought_level',
      current: 'medium',
      values: [
        { value: 'none', name: '关闭' },
        { value: 'low', name: '低' },
        { value: 'medium', name: '中' },
        { value: 'high', name: '高' },
      ],
    };
    const modelOpt = {
      id: 'model',
      name: '模型',
      category: 'model',
      current: 'm1',
      values: [{ value: 'high', name: 'high' }],
    };
    assert.equal(bundle.agent.mapThinkingToOption('off', thoughtOpt), 'none');
    assert.equal(bundle.agent.mapThinkingToOption('high', thoughtOpt), 'high');
    assert.equal(bundle.agent.mapThinkingToOption('max', thoughtOpt), 'high');
    assert.equal(bundle.agent.mapThinkingToOption('high', modelOpt), undefined);
  });
});
