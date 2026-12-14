/**
 * 托管 ACP agent 独立页前端界面（media/src/view/agent.ts、settings/agents.ts、对话页隔离与窄屏入口）：
 * 1. 对话页回归纯普通会话 & Agent 页签/新建选择器（全部不可用时页签仍在、展示原因与设置页入口）
 * 2. Agent 页头部（托管会话切换、agent 名称与状态、关闭进程）、动态选项（按 category 排序）与停止/用量
 * 3. 轮次渲染与按页隔离（托管流只进 #agentMessages、外部 MCP 气泡只进 #messages、轮尾用量/撤销这一轮/错误/notice）
 * 4. 待答卡片（权限卡与扁平 JSON Schema elicitation 表单卡在 #agentGateDock、刷新后从 agentState 还原）
 * 5. Agent 页输入框斜杠补全与 @ 附件、历史页不列托管会话
 * 6. 刷新还原两页各自会话 & 窄屏「更多」菜单进入 Agent 页
 * 7. 设置页「托管 Agent」一节（harness 列表与刷新、内置覆盖、自定义增删改含 selfLocked、额外 MCP、运行参数）
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, turn, toolSeg, emptySession, viewState } = require('../../helpers/dom');
const { ACP_SKIP } = require('../../helpers/load');
const UI_SKIP = JSDOM_SKIP || ACP_SKIP;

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

function agentBubble(ui, turnId) {
  return ui.doc.querySelector(`#agentMessages .msg[data-turn="${turnId}"]`);
}

describe('1. 对话页回归纯普通会话 & Agent 页签/新建选择器', { skip: UI_SKIP }, () => {
  test('对话页不含 agent 元素，点 #newSessionBtn 直接发 newSession 不弹菜单', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession() });

    const chatPane = ui.doc.getElementById('pane-chat');
    assert.equal(chatPane.querySelector('#agentBar'), null);
    assert.equal(chatPane.querySelector('#agentOptions'), null);

    ui.clickEl(ui.doc.getElementById('newSessionBtn'));
    assert.equal(ui.doc.querySelector('.new-session-menu'), null);
    assert.deepEqual(plain(ui.last('newSession')), { type: 'newSession' });
  });

  test('独立版与 VS Code 都渲染 Agent 页签，且全部不可用时页签照样在并给出原因与设置入口', () => {
    for (const body of ['standalone', 'vscode']) {
      const ui = mount({ body });
      // 独立版的 Agent 在右侧对话栏头上的分段里（2026-12-14 改版），插件形态仍是标签栏上的一项。
      const tab = ui.doc.querySelector('#tabbar button[data-tab="agent"], #wbChatHead [data-chat-seg="agent"]');
      assert.ok(tab, `${body} 应渲染 Agent 页签`);
      assert.ok(ui.doc.getElementById('pane-agent'), `${body} 应渲染 #pane-agent`);

      ui.post({ type: 'init', state: viewState({ agents: [HARNESSES[1]] }) });
      ui.post({ type: 'agentSessions', list: [] });
      ui.post({ type: 'agentSession', session: null });

      const guide = ui.doc.getElementById('agentMessages').textContent;
      assert.ok(guide.includes('Gemini CLI'));
      assert.ok(guide.includes('未找到可执行命令'));
      assert.ok(guide.includes('npm i -g @google/gemini-cli'));
    }
  });

  test('Agent 页点新建弹出菜单：可用直接建，不可用置灰并指向设置页', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession() });
    ui.post({ type: 'agentSessions', list: [] });
    ui.post({ type: 'agentSession', session: null });

    ui.clickEl(ui.doc.getElementById('newAgentSessionBtn'));
    const menu = ui.doc.querySelector('.new-session-menu');
    assert.ok(menu, '应渲染新建托管会话菜单');

    assert.equal(menu.querySelector('[data-new-session="normal"]'), null, 'Agent 页新建菜单不含普通会话');
    const claude = menu.querySelector('[data-agent-harness="claude"]');
    const gemini = menu.querySelector('[data-agent-harness="gemini"]');
    assert.ok(claude && gemini);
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
    ui.clickEl(ui.doc.getElementById('newAgentSessionBtn'));
    ui.clickEl(ui.doc.querySelector('.new-session-menu [data-agent-harness="claude"]'));
    assert.deepEqual(plain(ui.last('newSession')), { type: 'newSession', agentHarnessId: 'claude' });
  });
});

describe('2. Agent 页头部、会话切换、动态选项与停止/关闭进程', { skip: UI_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession({ id: 's-normal' }) });
    ui.post({
      type: 'agentSessions',
      list: [
        { id: 's-agent', title: '托管对话', updatedAt: '2026-11-29T10:00:00Z', turnCount: 0, preview: '', active: true, agent: 'claude' },
        { id: 's-agent-2', title: '第二托管', updatedAt: '2026-11-29T09:00:00Z', turnCount: 1, preview: 'hi', active: false, agent: 'claude' },
      ],
    });
    ui.post({ type: 'agentSession', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'idle' }) });
  });

  test('Agent 页显示会话切换器、agent 名称与状态，对话页控件完整保留不受影响', () => {
    const sel = ui.doc.getElementById('agentSessionSelect');
    assert.equal(sel.options.length, 2);
    assert.ok(sel.options[0].textContent.includes('Claude Code'));

    const bar = ui.doc.getElementById('agentBar');
    assert.equal(bar.classList.contains('hidden'), false);
    assert.ok(bar.textContent.includes('Claude Code 0.81.2'));
    assert.equal(bar.querySelector('.agent-phase').textContent, '空闲');
    assert.ok(ui.doc.querySelector('#agentMessages .agent-empty-hint'), '空托管会话应显示托管引导');

    // 对话页的模型 / 思考下拉保持显示；独立版没有「当前章」下拉（P2：对话页头上那一行上下文代替它）。
    assert.equal(ui.doc.getElementById('modelSelect').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('thinkSelect').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('targetSelect'), null);
    assert.ok(ui.doc.getElementById('chatCtxBtn'));

    // 切换托管会话发 openSession
    sel.value = 's-agent-2';
    sel.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    assert.deepEqual(plain(ui.last('openSession')), { type: 'openSession', id: 's-agent-2' });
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
      sessionId: 's-agent',
    });
  });

  test('运行中显示 Agent 停止按钮（发 agentStop），不影响对话页发送按钮；可关闭进程（发 closeAgentSession）', () => {
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'running' }) });
    assert.equal(ui.doc.getElementById('agentBar').querySelector('.agent-phase').textContent, '运行中');
    assert.equal(ui.doc.getElementById('agentStopBtn').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('agentSendBtn').classList.contains('hidden'), true);
    // 对话页发送按钮不受 Agent 运行态影响
    assert.equal(ui.doc.getElementById('sendBtn').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('stopBtn').classList.contains('hidden'), true);

    ui.clickEl(ui.doc.getElementById('agentStopBtn'));
    assert.deepEqual(plain(ui.last('agentStop')), { type: 'agentStop', sessionId: 's-agent' });

    ui.clickEl(ui.doc.querySelector('.agent-close-btn'));
    assert.deepEqual(plain(ui.last('closeAgentSession')), {
      type: 'closeAgentSession',
      sessionId: 's-agent',
    });

    ui.post({ type: 'agentState', state: agentStateView({ phase: 'closed' }) });
    assert.equal(ui.doc.getElementById('agentBar').querySelector('.agent-phase').textContent, '未启动');
    assert.equal(ui.doc.querySelector('.agent-close-btn'), null);
  });

  test('切换托管会话时不残留上一个会话的实时用量', () => {
    ui.post({ type: 'agentSession', session: agentSession({ id: 's-opencode', agent: { harnessId: 'claude' } }) });
    ui.post({ type: 'agentState', state: agentStateView({ sessionId: 's-opencode', phase: 'idle' }) });
    ui.post({
      type: 'agentUsage',
      sessionId: 's-opencode',
      turnId: 't1',
      usage: { inputTokens: 999, outputTokens: 111, cost: { amount: 0.1234, currency: 'USD' } },
    });
    assert.ok(ui.doc.getElementById('agentBar').textContent.includes('$0.1234'));

    // 切到另一个空托管会话，头部用量必须清空
    ui.post({ type: 'agentSession', session: agentSession({ id: 's-codex', agent: { harnessId: 'claude' } }) });
    ui.post({ type: 'agentState', state: agentStateView({ sessionId: 's-codex', phase: 'running' }) });
    assert.equal(ui.doc.getElementById('agentBar').textContent.includes('$0.1234'), false);
  });
});

describe('3. 托管轮次渲染与按页隔离：流式段交替、轮尾用量/撤销这一轮/错误/notice', { skip: UI_SKIP }, () => {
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

  test('托管流只进 #agentMessages，外部 MCP 气泡只进 #messages，两者互不串', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession({ id: 's-normal' }) });
    ui.post({ type: 'agentSession', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView({ phase: 'running' }) });
    ui.post({ type: 'turnDone', sessionId: 's-agent', turn: turn('a1', 'assistant', '', { agent: true, segments: [] }) });

    ui.post({ type: 'agentThought', sessionId: 's-agent', turnId: 'a1', text: '先读一下大纲。' });
    const bubble = agentBubble(ui, 'a1');
    const thought = bubble.querySelector('details.agent-thought');
    assert.ok(thought);
    assert.equal(thought.open, false);
    assert.ok(thought.querySelector('summary').textContent.includes('思考中'));

    ui.post({
      type: 'agentPlan',
      sessionId: 's-agent',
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
      sessionId: 's-agent',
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
      sessionId: 's-agent',
      turnId: 'a1',
      callId: 'n1',
      name: 'read',
      title: '读取 outline.md',
      native: true,
      toolKind: 'read',
    });
    ui.post({
      type: 'toolResult',
      sessionId: 's-agent',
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
      sessionId: 's-agent',
      turnId: 'a1',
      callId: 'm1',
      name: 'write',
      title: '写入第 1 章',
    });
    ui.post({
      type: 'toolResult',
      sessionId: 's-agent',
      turnId: 'a1',
      callId: 'm1',
      name: 'write',
      ok: true,
      summary: '已写入',
      elapsedMs: 80,
      changes: CHANGES,
    });
    ui.post({ type: 'delta', sessionId: 's-agent', turnId: 'a1', text: '已经为你更新第 1 章。' });
    ui.post({
      type: 'agentUsage',
      sessionId: 's-agent',
      turnId: 'a1',
      usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cost: { amount: 0.02, currency: 'USD' } },
    });
    ui.post({ type: 'agentNotice', sessionId: 's-agent', turnId: 'a1', level: 'warn', text: '前情摘要截断了 2 轮。' });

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
    // 对话页没有任何托管气泡
    assert.equal(ui.doc.querySelector('#messages .msg[data-turn="a1"]'), null);

    // 外部 MCP 气泡（不带 sessionId）只进对话页 #messages，不进 #agentMessages
    ui.post({
      type: 'turnDone',
      turn: turn('ext1', 'assistant', '', {
        mcp: true,
        segments: [toolSeg({ callId: 'ext-c1', name: 'write', title: '外部写入', ok: true, summary: 'ok', elapsedMs: 10 })],
      }),
    });
    assert.ok(ui.doc.querySelector('#messages .msg[data-turn="ext1"]'));
    assert.equal(ui.doc.querySelector('#agentMessages .msg[data-turn="ext1"]'), null);
  });

  test('回放轮尾：撤销这一轮（有可撤 MCP 步骤才出现）与结构化错误（kind/hint/stderr）', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({
      type: 'agentSession',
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
    const undoBtn = agentBubble(ui, 'a1').querySelector('.agent-undo-turn');
    assert.ok(undoBtn);
    ui.clickEl(undoBtn);
    assert.equal(ui.last('undoAgentTurn'), undefined);
    ui.clickEl(undoBtn);
    assert.deepEqual(plain(ui.last('undoAgentTurn')), {
      type: 'undoAgentTurn',
      turnId: 'a1',
      sessionId: 's-agent',
      dirty: [],
    });

    // a2 只有原生工具，无「撤销这一轮」；展示结构化 agentError
    assert.equal(agentBubble(ui, 'a2').querySelector('.agent-undo-turn'), null);
    const errBox = agentBubble(ui, 'a2').querySelector('.agent-error');
    assert.ok(errBox);
    assert.equal(errBox.dataset.errorKind, 'crash');
    assert.ok(errBox.textContent.includes('进程异常退出'));
    assert.ok(errBox.textContent.includes('请检查命令行配置'));
    const stderr = errBox.querySelector('details.agent-error-stderr');
    assert.ok(stderr && stderr.open === false);
    assert.ok(stderr.textContent.includes('ECONNREFUSED'));
  });
});

describe('4. 待答卡片（#agentGateDock）：权限卡、Elicitation 表单卡与刷新还原', { skip: UI_SKIP }, () => {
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
    ui.post({ type: 'agentSession', session: agentSession({ turns: [turn('a1', 'assistant', '', { agent: true })] }) });
    ui.post({ type: 'agentPermission', request: PERM });

    const card = ui.doc.querySelector('#agentGateDock .agent-perm-card[data-request-id="ap1"]');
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
    assert.ok(agentBubble(ui, 'a1').querySelector('.agent-card-note').textContent.includes('仅本次允许'));
  });

  test('Elicitation 表单卡按扁平 JSON Schema 渲染、校验必填、提交类型化结果并支持拒绝/取消', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'agentSession', session: agentSession({ turns: [turn('a1', 'assistant', '', { agent: true })] }) });
    ui.post({ type: 'agentElicitation', request: ELICIT });

    const card = ui.doc.querySelector('#agentGateDock .agent-elicit-card[data-request-id="ae1"]');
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
    ui.post({ type: 'agentSession', session: agentSession() });
    ui.post({
      type: 'agentState',
      state: agentStateView({
        phase: 'running',
        pendingPermissions: [PERM],
        pendingElicitations: [ELICIT],
      }),
    });

    assert.ok(ui.doc.querySelector('#agentGateDock .agent-perm-card[data-request-id="ap1"]'));
    assert.ok(ui.doc.querySelector('#agentGateDock .agent-elicit-card[data-request-id="ae1"]'));
    assert.equal(ui.doc.getElementById('agentGateDock').classList.contains('hidden'), false);
    assert.equal(ui.doc.getElementById('gateDock').classList.contains('hidden'), true);
  });
});

describe('5. Agent 输入框斜杠补全与 @ 附件；6. 刷新还原与窄屏入口', { skip: UI_SKIP }, () => {
  test('Agent 页斜杠补全展示 agent commands、不出现阶段命令、@ 附件带 target=agent', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'agentSession', session: agentSession() });
    ui.post({ type: 'agentState', state: agentStateView() });

    const input = ui.doc.getElementById('agentInput');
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

    // @ 附件带 target: 'agent'
    ui.clickEl(ui.doc.getElementById('agentAtBtn'));
    assert.deepEqual(plain(ui.last('pickAttachment')), { type: 'pickAttachment', target: 'agent' });

    // commands 为空时 / 按钮禁用
    ui.post({ type: 'agentState', state: agentStateView({ commands: [] }) });
    assert.equal(ui.doc.getElementById('agentCmdBtn').disabled, true);
  });

  test('刷新同时还原两页各自会话，历史页不含托管会话', () => {
    const ui = mount({ body: 'standalone' });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES, chatSessionId: 's-chat', agentSessionId: 's-agent' }) });
    ui.post({
      type: 'session',
      session: emptySession({
        id: 's-chat',
        turns: [turn('c1', 'user', '普通会话提问'), turn('c2', 'assistant', '普通会话回答')],
      }),
    });
    ui.post({
      type: 'agentSession',
      session: agentSession({
        id: 's-agent',
        turns: [turn('a1', 'user', '托管提问'), turn('a2', 'assistant', '托管回答', { agent: true })],
      }),
    });
    ui.post({
      type: 'sessions',
      list: [
        { id: 's-chat', title: '普通讨论', updatedAt: '2026-11-29T09:00:00Z', turnCount: 2, preview: '大纲', active: true },
      ],
    });

    assert.ok(ui.doc.querySelector('#messages .msg[data-turn="c2"]'));
    assert.equal(ui.doc.querySelector('#messages .msg[data-turn="a2"]'), null);
    assert.ok(ui.doc.querySelector('#agentMessages .msg[data-turn="a2"]'));
    assert.equal(ui.doc.querySelector('#agentMessages .msg[data-turn="c2"]'), null);

    const rows = [...ui.doc.querySelectorAll('#sessionList > li')];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].querySelector('.s-agent-tag'), null);
  });

  test('窄屏下底栏「更多」菜单包含 Agent 入口并可切入 #pane-agent', () => {
    const ui = mount({ body: 'standalone', shims: ['narrow'] });
    ui.post({ type: 'init', state: viewState({ agents: HARNESSES }) });
    ui.post({ type: 'session', session: emptySession() });
    ui.post({ type: 'agentSession', session: agentSession() });

    const moreBtn = ui.doc.querySelector('#tabbar button[data-nav="more"]');
    assert.ok(moreBtn, '窄屏应有「更多」入口');
    ui.clickEl(moreBtn);

    const menuItems = [...ui.doc.querySelectorAll('.ctx-menu button, .menu-item, .more-sheet button, [role="menuitem"]')];
    const agentItem = menuItems.find((b) => b.textContent.trim().includes('Agent'));
    assert.ok(agentItem, '「更多」菜单应包含 Agent 项');
    ui.clickEl(agentItem);
    assert.equal(ui.doc.getElementById('pane-agent').classList.contains('active'), true);
    assert.equal(ui.last('switchTab')?.tab, 'agent');
  });
});

describe('7. 设置页「托管 Agent」与 8. 窄屏挂载', { skip: UI_SKIP }, () => {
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
      customCard.textContent.includes('勾上表示你已在它自己的配置里关掉原生写盘与执行；未勾上仍可使用，但界面会标「不受控」')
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
