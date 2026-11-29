/**
 * 托管 ACP agent 前端界面（media/src/view/agent.ts、settings/agents.ts 及对话页集成）：
 * 1. 新建会话选择器（agents 为空不渲染；非空列出普通会话与各 agent，不可用置灰并指去设置页）
 * 2. 托管会话头部（名称、状态、停止、关闭进程）、动态选项（按 category 排序、发 setAgentOption）与用量
 * 3. 轮次渲染（文字、thought 折叠、plan 就地更新、原生工具与 MCP 工具交替、轮尾用量/撤销这一轮/错误/notice）
 * 4. 待答卡片（权限卡与扁平 JSON Schema elicitation 表单卡、刷新后从 agentState 还原）
 * 5. 输入框斜杠补全切换为 agent commands、@ 附件照旧、阶段命令隐藏
 * 6. 会话列表带 agent 标记
 * 7. 设置页「托管 Agent」一节（harness 列表与刷新、内置覆盖、自定义增删改含 selfLocked、额外 MCP、运行参数）
 * 8. 独立版与窄屏挂载可用
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, turn, toolSeg, emptySession, viewState } = require('../../helpers/dom');

const plain = (x) => JSON.parse(JSON.stringify(x));

const HARNESSES = [
  {
    id: 'claude',
    name: 'Claude Code',
    custom: false,
    available: true,
    version: '0.81.2',
    commandLine: 'claude-agent-acp',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    custom: false,
    available: false,
    reason: '未找到可执行命令',
    installHint: '运行 npm i -g @google/gemini-cli 安装',
    commandLine: 'gemini --acp',
  },
];

function agentSession(extra) {
  return emptySession(
    Object.assign(
      {
        id: 's-agent',
        title: '托管对话',
        agent: { harnessId: 'claude' },
      },
      extra
    )
  );
}

function agentStateView(extra) {
  return Object.assign(
    {
      sessionId: 's-agent',
      harnessId: 'claude',
      phase: 'idle',
      agentName: 'Claude Code 0.81.2',
      options: [
        {
          id: 'opt-other',
          name: '自定义项',
          category: 'zzz',
          current: 'a',
          values: [{ value: 'a', name: 'A' }],
        },
        {
          id: 'opt-think',
          name: '思考深度',
          category: 'thought_level',
          current: 'medium',
          values: [
            { value: 'low', name: '低' },
            { value: 'medium', name: '中' },
            { value: 'high', name: '高' },
          ],
        },
        {
          id: 'opt-mode',
          name: '模式',
          category: 'mode',
          current: 'default',
          values: [
            { value: 'default', name: '默认' },
            { value: 'plan', name: '计划' },
          ],
        },
        {
          id: 'opt-model',
          name: '模型',
          category: 'model',
          current: 'sonnet',
          values: [
            { value: 'sonnet', name: 'Sonnet' },
            { value: 'opus', name: 'Opus' },
          ],
        },
      ],
      commands: [
        { name: 'compact', description: '压缩当前对话上下文', hint: '可选说明' },
        { name: 'status', description: '查看当前状态' },
      ],
      pendingPermissions: [],
      pendingElicitations: [],
    },
    extra
  );
}

describe('1. 新建会话选择器', { skip: JSDOM_SKIP }, () => {
  test('ViewState.agents 为空时直接发 newSession，不渲染选择器', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: [] }) });
    ui.post({ type: 'session', session: emptySession() });

    ui.clickEl(ui.doc.getElementById('newSessionBtn'));
    assert.equal(ui.doc.querySelector('.new-session-menu'), null);
    assert.deepEqual(plain(ui.last('newSession')), { type: 'newSession' });
  });

  test('ViewState.agents 非空时弹出菜单：可选普通会话或可用 agent，不可用置灰并指向设置页', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession() });

    ui.clickEl(ui.doc.getElementById('newSessionBtn'));
    const menu = ui.doc.querySelector('.new-session-menu');
    assert.ok(menu, '应渲染新建会话菜单');

    const normal = menu.querySelector('[data-new-session="normal"]');
    const claude = menu.querySelector('[data-agent-harness="claude"]');
    const gemini = menu.querySelector('[data-agent-harness="gemini"]');
    assert.ok(normal && claude && gemini);
    assert.ok(gemini.classList.contains('is-disabled'));
    assert.equal(gemini.hasAttribute('aria-disabled'), false);
    assert.equal(gemini.querySelector('.new-session-settings-link').disabled, false);
    assert.ok(gemini.textContent.includes('未找到可执行命令'));
    assert.ok(gemini.textContent.includes('npm i -g @google/gemini-cli'));

    // 点击不可用项的「前往设置」切到设置页「托管 Agent」
    ui.clickEl(gemini.querySelector('.new-session-settings-link'));
    assert.equal(ui.doc.querySelector('.new-session-menu'), null);
    assert.equal(ui.doc.getElementById('settingsTabAgents').getAttribute('aria-selected'), 'true');
    assert.equal(ui.last('switchTab').tab, 'settings');

    // 重新点开选可用 agent
    ui.clickEl(ui.doc.getElementById('newSessionBtn'));
    ui.clickEl(ui.doc.querySelector('[data-agent-harness="claude"]'));
    assert.deepEqual(plain(ui.last('newSession')), { type: 'newSession', agentHarnessId: 'claude' });
  });
});

describe('2. 托管会话头部、动态选项与停止/关闭进程', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'idle' }) });
  });

  test('显示 agent 名称与状态，隐藏普通会话下拉与下一步条', () => {
    const bar = ui.doc.getElementById('agentBar');
    assert.equal(bar.classList.contains('hidden'), false);
    assert.ok(bar.textContent.includes('Claude Code 0.81.2'));
    assert.equal(bar.querySelector('.agent-phase').textContent, '空闲');
    assert.equal(ui.doc.getElementById('modelSelect').classList.contains('hidden'), true);
    assert.equal(ui.doc.getElementById('thinkSelect').classList.contains('hidden'), true);
    assert.equal(ui.doc.getElementById('targetSelect').classList.contains('hidden'), true);
    assert.equal(ui.doc.getElementById('nextStep').classList.contains('hidden'), true);
    assert.ok(ui.doc.querySelector('.agent-empty-hint'), '空托管会话应显示托管引导而非单步引导');
    assert.equal(ui.doc.getElementById('emptyHint'), null);

    // 收到 pipeline + workbench 推送后，托管会话头部仍保持隐藏「当前产物」入口
    ui.post({
      type: 'pipeline',
      pipeline: null,
      next: null,
      workbench: { layer: '情节大纲', title: '情节大纲', text: '测试', empty: false },
    });
    assert.equal(ui.doc.getElementById('workbench').classList.contains('hidden'), true);
  });

  test('AgentOption 按 category 排（model → mode → thought_level → 其他），改了发 setAgentOption', () => {
    const selects = [...ui.doc.querySelectorAll('#agentOptions .agent-option-select')];
    assert.deepEqual(
      selects.map((s) => s.dataset.optionId),
      ['opt-model', 'opt-mode', 'opt-think', 'opt-other']
    );
    selects[0].value = 'opus';
    selects[0].dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    assert.deepEqual(plain(ui.last('setAgentOption')), {
      type: 'setAgentOption',
      optionId: 'opt-model',
      value: 'opus',
    });
  });

  test('运行中显示停止按钮（发 stop），空闲/运行中可关闭进程（发 closeAgentSession）', () => {
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'running' }) });
    assert.equal(ui.doc.getElementById('agentBar').querySelector('.agent-phase').textContent, '运行中');
    assert.equal(ui.doc.getElementById('stopBtn').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('sendBtn').classList.contains('hidden'), true);
    // 托管 agent 运行在后台，不禁用「新建会话」按钮，允许作者切去开普通会话
    assert.equal(ui.doc.getElementById('newSessionBtn').disabled, false);
    ui.clickEl(ui.doc.getElementById('newSessionBtn'));
    assert.ok(ui.doc.querySelector('.new-session-menu'), '托管 agent 运行中也应能打开新建会话菜单');
    ui.clickEl(ui.doc.querySelector('[data-new-session="normal"]'));
    assert.deepEqual(plain(ui.last('newSession')), { type: 'newSession' });

    ui.clickEl(ui.doc.getElementById('stopBtn'));
    assert.deepEqual(plain(ui.last('stop')), { type: 'stop' });

    ui.clickEl(ui.doc.querySelector('.agent-close-btn'));
    assert.deepEqual(plain(ui.last('closeAgentSession')), {
      type: 'closeAgentSession',
      sessionId: 's-agent',
    });

    ui.post({ type: 'agentState', state: agentStateView({ phase: 'closed' }) });
    assert.equal(ui.doc.getElementById('agentBar').querySelector('.agent-phase').textContent, '未启动');
    assert.equal(ui.doc.querySelector('.agent-close-btn'), null);
  });

  test('切换托管会话时不残留上一个会话的实时用量，切回普通会话恢复当前产物入口', () => {
    ui.post({ type: 'session', session: agentSession({ id: 's-opencode', agent: { harnessId: 'claude' } }) });
    ui.post({ type: 'agentState', state: agentStateView({ sessionId: 's-opencode', phase: 'idle' }) });
    ui.post({
      type: 'agentUsage',
      turnId: 't1',
      usage: { inputTokens: 999, outputTokens: 111, cost: { amount: 0.1234, currency: 'USD' } },
    });
    assert.ok(ui.doc.getElementById('agentBar').textContent.includes('$0.1234'));

    // 切到另一个空托管会话，头部用量必须清空
    ui.post({ type: 'session', session: agentSession({ id: 's-codex', agent: { harnessId: 'claude' } }) });
    ui.post({ type: 'agentState', state: agentStateView({ sessionId: 's-codex', phase: 'running' }) });
    assert.equal(ui.doc.getElementById('agentBar').textContent.includes('$0.1234'), false);

    // 切回普通会话，当前产物入口恢复显示
    ui.post({ type: 'session', session: emptySession({ id: 's-normal' }) });
    assert.equal(ui.doc.getElementById('workbench').classList.contains('hidden'), false);
  });
});

describe('3. 托管轮次渲染：流式段交替、轮尾用量/撤销这一轮/错误/notice', { skip: JSDOM_SKIP }, () => {
  const CHANGES = {
    files: [
      {
        path: 'chapters/001-开篇.txt',
        status: 'modified',
        before: 'snap1.txt',
        after: 'hash2',
        wordsBefore: 100,
        wordsAfter: 500,
      },
    ],
  };

  test('流式 thought（默认收起、显示思考中）、plan 就地更新、原生工具与 MCP 工具交替、用量与 warn notice', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'running' }) });
    ui.post({ type: 'turnDone', turn: turn('a1', 'assistant', '', { agent: true, segments: [] }) });

    ui.post({ type: 'agentThought', turnId: 'a1', text: '先读一下大纲。' });
    const bubble = ui.bubble('a1');
    const thought = bubble.querySelector('details.agent-thought');
    assert.ok(thought);
    assert.equal(thought.open, false);
    assert.ok(thought.querySelector('summary').textContent.includes('思考中'));

    ui.post({
      type: 'agentPlan',
      turnId: 'a1',
      entries: [
        { content: '读大纲', status: 'in_progress', priority: 'high' },
        { content: '写正文', status: 'pending' },
      ],
    });
    assert.equal(bubble.querySelectorAll('.agent-plan').length, 1);
    assert.equal(bubble.querySelectorAll('.agent-plan-item').length, 2);

    // 就地更新 plan，不新增第二个 .agent-plan
    ui.post({
      type: 'agentPlan',
      turnId: 'a1',
      entries: [
        { content: '读大纲', status: 'completed' },
        { content: '写正文', status: 'in_progress' },
      ],
    });
    assert.equal(bubble.querySelectorAll('.agent-plan').length, 1);
    assert.equal(bubble.querySelector('.agent-plan-head .meta').textContent, '1 / 2');

    // 原生工具（read，无撤销）与本工程 MCP 工具（带 changes，有撤销）交替
    ui.post({
      type: 'toolCall',
      turnId: 'a1',
      callId: 'n1',
      name: 'read',
      title: '读取 outline.md',
      native: true,
      toolKind: 'read',
    });
    ui.post({
      type: 'toolResult',
      turnId: 'a1',
      callId: 'n1',
      name: 'read',
      ok: true,
      summary: '20 行',
      elapsedMs: 12,
      native: true,
      toolKind: 'read',
    });
    ui.post({
      type: 'toolCall',
      turnId: 'a1',
      callId: 'm1',
      name: 'write',
      title: '写入第 1 章',
    });
    ui.post({
      type: 'toolResult',
      turnId: 'a1',
      callId: 'm1',
      name: 'write',
      ok: true,
      summary: '已写入',
      elapsedMs: 80,
      changes: CHANGES,
    });
    ui.post({ type: 'delta', turnId: 'a1', text: '已经为你更新第 1 章。' });
    ui.post({
      type: 'agentUsage',
      turnId: 'a1',
      usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cost: { amount: 0.02, currency: 'USD' } },
    });
    ui.post({ type: 'agentNotice', turnId: 'a1', level: 'warn', text: '前情摘要截断了 2 轮。' });

    const nativeRow = bubble.querySelector('.tool-row[data-call="n1"]');
    const mcpRow = bubble.querySelector('.tool-row[data-call="m1"]');
    assert.ok(nativeRow.classList.contains('tool-native'));
    assert.equal(nativeRow.dataset.toolKind, 'read');
    assert.equal(nativeRow.querySelector('.step-undo'), null);
    assert.ok(mcpRow.querySelector('.step-undo'));

    const notice = bubble.querySelector('.agent-notice.is-warn');
    assert.ok(notice && notice.textContent.includes('前情摘要截断了 2 轮'));
    assert.ok(bubble.querySelector('.agent-usage').textContent.includes('$0.02'));
    assert.ok(ui.doc.getElementById('agentBar').textContent.includes('$0.02'));
  });

  test('回放轮尾：撤销这一轮（有可撤 MCP 步骤才出现）与结构化错误（kind/hint/stderr）', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({
      type: 'session',
      session: agentSession({
        turns: [
          turn('a1', 'assistant', '完成', {
            agent: true,
            segments: [
              { kind: 'thought', text: '思考内容' },
              { kind: 'plan', entries: [{ content: '步骤一', status: 'completed' }] },
              toolSeg({ callId: 'n1', name: 'search', title: '搜索', ok: true, summary: '1 条', elapsedMs: 5, native: true, toolKind: 'search' }),
              toolSeg({ callId: 'm1', name: 'write', title: '写盘', ok: true, summary: 'ok', elapsedMs: 30, changes: CHANGES }),
              { kind: 'text', text: '完成' },
            ],
            agentUsage: { usedTokens: 4000, contextSize: 200000 },
          }),
          turn('a2', 'assistant', '', {
            agent: true,
            segments: [
              toolSeg({ callId: 'n2', name: 'read', title: '只读', ok: true, summary: 'ok', elapsedMs: 5, native: true, toolKind: 'read' }),
            ],
            agentError: {
              kind: 'crash',
              message: '进程异常退出',
              hint: '请检查命令行配置',
              stderrTail: 'Error: ECONNREFUSED',
            },
          }),
        ],
      }),
    });

    // a1 有可撤 MCP 步骤 → 显示「撤销这一轮」，两段式确认后发 undoAgentTurn
    const undoBtn = ui.bubble('a1').querySelector('.agent-undo-turn');
    assert.ok(undoBtn);
    ui.clickEl(undoBtn);
    assert.equal(ui.last('undoAgentTurn'), undefined);
    ui.clickEl(undoBtn);
    assert.deepEqual(plain(ui.last('undoAgentTurn')), {
      type: 'undoAgentTurn',
      turnId: 'a1',
      dirty: [],
    });

    // a2 只有原生工具，无「撤销这一轮」；展示结构化 agentError
    assert.equal(ui.bubble('a2').querySelector('.agent-undo-turn'), null);
    const errBox = ui.bubble('a2').querySelector('.agent-error');
    assert.ok(errBox);
    assert.equal(errBox.dataset.errorKind, 'crash');
    assert.ok(errBox.textContent.includes('进程异常退出'));
    assert.ok(errBox.textContent.includes('请检查命令行配置'));
    const stderr = errBox.querySelector('details.agent-error-stderr');
    assert.ok(stderr && stderr.open === false);
    assert.ok(stderr.textContent.includes('ECONNREFUSED'));
  });
});

describe('4. 待答卡片：权限卡、Elicitation 表单卡与刷新还原', { skip: JSDOM_SKIP }, () => {
  const PERM = {
    requestId: 'ap1',
    sessionId: 's-agent',
    turnId: 'a1',
    title: '允许联网抓取参考资料',
    toolKind: 'fetch',
    detail: 'https://example.com/ref',
    options: [
      { id: 'allow-once', name: '仅本次允许', kind: 'allow_once' },
      { id: 'reject-once', name: '拒绝', kind: 'reject_once' },
    ],
  };

  const ELICIT = {
    requestId: 'ae1',
    sessionId: 's-agent',
    turnId: 'a1',
    message: '请确认本章写作参数',
    schema: {
      type: 'object',
      required: ['title', 'words', 'tone'],
      properties: {
        title: { type: 'string', title: '章名', description: '本章标题' },
        words: { type: 'integer', title: '字数', default: 3000 },
        temp: { type: 'number', title: '节奏值', default: 1.5 },
        keepPov: { type: 'boolean', title: '保持第一人称', default: true },
        tone: { type: 'string', title: '基调', enum: ['冷峻', '明快'] },
      },
    },
  };

  test('权限卡点选后发 agentPermissionResult 并在气泡显示结果', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'session', session: agentSession({ turns: [turn('a1', 'assistant', '', { agent: true })] }) });
    ui.post({ type: 'agentPermission', request: PERM });

    const card = ui.doc.querySelector('.agent-perm-card[data-request-id="ap1"]');
    assert.ok(card);
    assert.ok(card.textContent.includes('允许联网抓取参考资料'));
    assert.ok(card.textContent.includes('https://example.com/ref'));

    ui.clickEl(card.querySelector('button[data-option-id="allow-once"]'));
    assert.deepEqual(plain(ui.last('agentPermissionResult')), {
      type: 'agentPermissionResult',
      requestId: 'ap1',
      optionId: 'allow-once',
    });
    assert.equal(ui.doc.querySelector('.agent-perm-card[data-request-id="ap1"]'), null);
    assert.ok(ui.bubble('a1').querySelector('.agent-card-note').textContent.includes('仅本次允许'));
  });

  test('Elicitation 表单卡按扁平 JSON Schema 渲染、校验必填、提交类型化结果并支持拒绝/取消', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'session', session: agentSession({ turns: [turn('a1', 'assistant', '', { agent: true })] }) });
    ui.post({ type: 'agentElicitation', request: ELICIT });

    const card = ui.doc.querySelector('.agent-elicit-card[data-request-id="ae1"]');
    assert.ok(card);

    // 必填项 title 为空时拦截提交
    ui.clickEl(card.querySelector('button[data-action="accept"]'));
    assert.equal(ui.last('agentElicitationResult'), undefined);
    assert.equal(card.querySelector('.elicit-error').classList.contains('hidden'), false);

    // 填写后提交
    card.querySelector('[data-field="title"]').value = '夜访';
    card.querySelector('[data-field="words"]').value = '3500';
    card.querySelector('[data-field="temp"]').value = '2.25';
    card.querySelector('[data-field="keepPov"]').checked = false;
    card.querySelector('[data-field="tone"]').value = '明快';
    ui.clickEl(card.querySelector('button[data-action="accept"]'));

    assert.deepEqual(plain(ui.last('agentElicitationResult')), {
      type: 'agentElicitationResult',
      requestId: 'ae1',
      action: 'accept',
      content: {
        title: '夜访',
        words: 3500,
        temp: 2.25,
        keepPov: false,
        tone: '明快',
      },
    });
    assert.equal(ui.doc.querySelector('.agent-elicit-card[data-request-id="ae1"]'), null);

    // 测试拒绝按钮
    ui.post({ type: 'agentElicitation', request: Object.assign({}, ELICIT, { requestId: 'ae2' }) });
    ui.clickEl(ui.doc.querySelector('.agent-elicit-card[data-request-id="ae2"] button[data-action="decline"]'));
    assert.deepEqual(plain(ui.last('agentElicitationResult')), {
      type: 'agentElicitationResult',
      requestId: 'ae2',
      action: 'decline',
    });
  });

  test('刷新页面后从 agentState.pendingPermissions / pendingElicitations 还原待答卡片', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'session', session: agentSession() });
    ui.post({
      type: 'agentState',
      state: agentStateView({
        phase: 'running',
        pendingPermissions: [PERM],
        pendingElicitations: [ELICIT],
      }),
    });

    assert.ok(ui.doc.querySelector('.agent-perm-card[data-request-id="ap1"]'));
    assert.ok(ui.doc.querySelector('.agent-elicit-card[data-request-id="ae1"]'));
    assert.equal(ui.doc.getElementById('gateDock').classList.contains('hidden'), false);
  });
});

describe('5. 输入框斜杠补全与 @ 附件；6. 会话列表 agent 标记', { skip: JSDOM_SKIP }, () => {
  test('托管会话斜杠补全换成 agent commands、不出现阶段命令、@ 照旧', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView() });

    const input = ui.doc.getElementById('input');
    input.value = '/';
    input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));

    const panel = ui.doc.querySelector('.cmd-panel');
    assert.ok(panel);
    const cmds = [...panel.querySelectorAll('.cmd-item')].map((n) => n.dataset.agentCommand);
    assert.deepEqual(cmds, ['compact', 'status']);
    // 普通阶段命令不出现
    assert.equal(panel.querySelector('[data-capability]'), null);

    // 选中后写入输入框
    ui.clickEl(panel.querySelector('[data-agent-command="compact"]'));
    assert.equal(input.value, '/compact ');

    // @ 附件照旧
    ui.clickEl(ui.doc.getElementById('atBtn'));
    assert.deepEqual(plain(ui.last('pickAttachment')), { type: 'pickAttachment' });

    // commands 为空时 / 按钮禁用
    ui.post({ type: 'agentState', state: agentStateView({ commands: [] }) });
    assert.equal(ui.doc.getElementById('cmdBtn').disabled, true);
  });

  test('会话列表托管会话带 agent 标记，普通会话不带', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({
      type: 'sessions',
      list: [
        { id: 's1', title: '托管讨论', updatedAt: '2026-11-29T10:00:00Z', turnCount: 2, preview: '你好', active: true, agent: 'claude' },
        { id: 's2', title: '普通讨论', updatedAt: '2026-11-29T09:00:00Z', turnCount: 1, preview: '大纲', active: false },
      ],
    });
    const rows = [...ui.doc.querySelectorAll('#sessionList > li')];
    assert.equal(rows.length, 2);
    const tag = rows[0].querySelector('.s-agent-tag');
    assert.ok(tag);
    assert.equal(tag.textContent, 'Claude Code');
    assert.equal(rows[1].querySelector('.s-agent-tag'), null);
  });
});

describe('7. 设置页「托管 Agent」与 8. 窄屏挂载', { skip: JSDOM_SKIP }, () => {
  test('harness 列表与刷新、覆盖、自定义（含 selfLocked 提示）、额外 MCP（http/stdio）、运行参数存取走 SettingsPayload.agents', () => {
    const ui = mount({ body: 'standalone', shims: ['narrow'] });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({
      type: 'settings',
      settings: {
        providers: [{ id: 'p', kind: 'openai', models: [{ name: 'm1' }] }],
        models: ['p/m1'],
        tierModels: { fast: [], balanced: [], quality: [] },
        taskTiers: {},
        temperature: 0.8,
        contextDetail: 3,
        summaryBatchSize: 15,
        requestTimeoutMs: 300000,
        concurrency: 3,
        fallbackAttempts: 2,
        trimModifiers: false,
        agents: {
          overrides: { claude: { command: '/usr/local/bin/claude-acp', args: ['--verbose'], env: { FOO: 'bar' } } },
          custom: [],
          extraMcpServers: [],
          startTimeoutMs: 45000,
          idleMinutes: 20,
          maxLive: 4,
        },
      },
      keys: {},
    });

    // 切到「托管 Agent」设置页
    ui.clickEl(ui.doc.getElementById('settingsTabAgents'));
    assert.equal(ui.doc.getElementById('settingsPanelAgents').hidden, false);

    // Harness 列表展示状态、版本、命令行、不可用原因、安装提示
    const harnessCards = [...ui.doc.querySelectorAll('.agent-harness-card')];
    assert.equal(harnessCards.length, 2);
    assert.ok(harnessCards[0].textContent.includes('0.81.2'));
    assert.ok(harnessCards[0].textContent.includes('claude-agent-acp'));
    assert.ok(harnessCards[1].textContent.includes('未找到可执行命令'));
    assert.ok(harnessCards[1].textContent.includes('npm i -g @google/gemini-cli'));

    // 刷新按钮发 refreshAgents
    ui.clickEl(ui.doc.getElementById('refreshAgentsBtn'));
    assert.deepEqual(plain(ui.last('refreshAgents')), { type: 'refreshAgents' });

    // 添加自定义 agent 并核对 selfLocked 提示文案
    ui.clickEl(ui.doc.getElementById('addCustomAgentBtn'));
    const customCard = ui.doc.querySelector('.agent-custom-card');
    assert.ok(
      customCard.textContent.includes('勾上表示你已在它自己的配置里关掉原生写盘与执行，否则 Novelwarden 不提供它')
    );
    const setVal = (sel, val) => {
      const node = customCard.querySelector(sel);
      node.value = val;
      node.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    };
    setVal('[data-custom-field="id"]', 'my-acp');
    setVal('[data-custom-field="name"]', '我的代理');
    setVal('[data-custom-field="command"]', '/bin/my-acp');
    setVal('[data-custom-field="args"]', '--stdio\n--safe');
    setVal('[data-custom-field="env"]', 'TOKEN_ENV=1');
    const lock = customCard.querySelector('[data-custom-field="selfLocked"]');
    lock.checked = true;
    lock.dispatchEvent(new ui.window.Event('change', { bubbles: true }));

    // 添加额外 MCP（先 HTTP 再加一个 stdio）
    ui.clickEl(ui.doc.getElementById('addAgentMcpBtn'));
    ui.clickEl(ui.doc.getElementById('addAgentMcpBtn'));
    const mcpCards = [...ui.doc.querySelectorAll('.agent-mcp-card')];
    const fillMcp = (card, sel, val, ev = 'input') => {
      const n = card.querySelector(sel);
      n.value = val;
      n.dispatchEvent(new ui.window.Event(ev, { bubbles: true }));
    };
    fillMcp(mcpCards[0], '[data-mcp-field="name"]', 'docs');
    fillMcp(mcpCards[0], '[data-mcp-field="url"]', 'http://127.0.0.1:9000/mcp');
    fillMcp(mcpCards[0], '[data-mcp-field="headers"]', 'X-Key: abc');

    fillMcp(mcpCards[1], '[data-mcp-field="type"]', 'stdio', 'change');
    const stdioCard = ui.doc.querySelectorAll('.agent-mcp-card')[1];
    fillMcp(stdioCard, '[data-mcp-field="name"]', 'local-tool');
    fillMcp(stdioCard, '[data-mcp-field="command"]', 'npx');
    fillMcp(stdioCard, '[data-mcp-field="args"]', '-y\n@example/mcp');
    fillMcp(stdioCard, '[data-mcp-field="env"]', 'DEBUG=1');

    // 修改运行参数
    const maxLive = ui.doc.getElementById('setAgentMaxLive');
    maxLive.value = '5';
    maxLive.dispatchEvent(new ui.window.Event('input', { bubbles: true }));

    // 保存设置并校验 SettingsPayload.agents
    ui.clickEl(ui.doc.getElementById('saveSettingsBtn'));
    const saved = plain(ui.last('saveSettings'));
    assert.ok(saved && saved.settings && saved.settings.agents);
    assert.deepEqual(saved.settings.agents.overrides.claude, {
      command: '/usr/local/bin/claude-acp',
      args: ['--verbose'],
      env: { FOO: 'bar' },
    });
    assert.deepEqual(saved.settings.agents.custom, [
      {
        id: 'my-acp',
        name: '我的代理',
        command: '/bin/my-acp',
        args: ['--stdio', '--safe'],
        env: { TOKEN_ENV: '1' },
        selfLocked: true,
      },
    ]);
    assert.deepEqual(saved.settings.agents.extraMcpServers, [
      {
        type: 'http',
        name: 'docs',
        url: 'http://127.0.0.1:9000/mcp',
        headers: [{ name: 'X-Key', value: 'abc' }],
      },
      {
        type: 'stdio',
        name: 'local-tool',
        command: 'npx',
        args: ['-y', '@example/mcp'],
        env: [{ name: 'DEBUG', value: '1' }],
      },
    ]);
    assert.equal(saved.settings.agents.startTimeoutMs, 45000);
    assert.equal(saved.settings.agents.idleMinutes, 20);
    assert.equal(saved.settings.agents.maxLive, 5);
  });
});
