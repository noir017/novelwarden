/**
 * 托管 ACP agent 独立页面（`#pane-agent`）：
 * - 头部：托管会话切换列表（按更新时间倒序、带 agent 名）、重命名/删除、新建（选 agent，不可用置灰带原因与安装提示）、
 *   agent 名与运行状态（未启动 / 启动中 / 运行中 / 空闲）、用量、关闭进程
 * - 消息区：托管轮次的全部渲染（复用 messages.ts 的段、思考、计划、原生工具与 MCP 工具条、用量、撤销这一轮、错误与通知），
 *   无会话或无可用 agent 时给清晰引导与设置页入口
 * - 输入区：文字、@ 引用、加入选区、agent 斜杠命令补全、动态选项下拉（按 category 排）、发送/停止、
 *   固定在输入框上方的权限卡与 elicitation 表单卡（#agentGateDock）
 *
 * 遵守壳契约：通过 `maybeById('pane-agent')` 能力探测，不存在时所有导出函数静默跳过。
 */
import { clear, closestFrom, el as mk, maybeById, setHidden, spacer } from '../../../media/src/dom';
import { querySelection } from '../../../media/src/globals';
import type { AgentCommand, AgentOption } from '../core/types';
import type {
  AgentElicitationCard,
  AgentPermissionCard,
  AgentSessionPhase,
  AgentSessionStateView,
} from '../protocol';
import type {
  AgentTurnUsage,
  SerializedSession,
  SerializedToolCall,
  SerializedTurn,
  SessionListItem,
  TurnPlanEntry,
} from '../../../media/src/protocol';
import { fmt } from '../../../media/src/view/format';
import { toggleButtonMenu } from '../../../media/src/view/menu';
import { placeAtPoint, visibleArea } from '../../../media/src/view/menuPlace';
import {
  appendAgentNotice as appendNoticeToBubble,
  appendAgentThought as appendThoughtToBubble,
  bubbleOf,
  buildGenCard,
  buildPendingToolRow,
  buildTextBlock,
  buildToolRow,
  buildTurn,
  dropEmptyText,
  lastSegment,
  segmentAnchor,
  toolStripOf,
  updateAgentPlan as updatePlanInBubble,
  updateAgentUsage as updateUsageInBubble,
} from '../../../media/src/view/messages';
import { showSettingsCategory } from '../../../media/src/view/settings';
import { hasWorkspace, store, vscode } from '../../../media/src/view/store';
import { revealTab, showTab } from '../../../media/src/view/tabs';
import { toast } from '../../../media/src/view/toast';
import { agentDisplayName, agentStore, isAgentBusy, stateAgents } from './state';

// ---------------------------------------------------------------- 标签与格式化

const PHASE_LABEL: Record<AgentSessionPhase, string> = {
  closed: '未启动',
  starting: '启动中',
  running: '运行中',
  idle: '空闲',
};

const CATEGORY_ORDER: Record<string, number> = {
  model: 0,
  mode: 1,
  thought_level: 2,
};

const CATEGORY_LABEL: Record<string, string> = {
  model: '模型',
  mode: '模式',
  thought_level: '思考深度',
};

const TOOL_KIND_META: Record<string, { icon: string; label: string }> = {
  read: { icon: '📄', label: '读取' },
  search: { icon: '🔍', label: '搜索' },
  fetch: { icon: '🌐', label: '联网' },
  web: { icon: '🌐', label: '联网' },
  think: { icon: '💭', label: '思考' },
  edit: { icon: '✏️', label: '编辑' },
  write: { icon: '✏️', label: '写入' },
  delete: { icon: '🗑️', label: '删除' },
  move: { icon: '📦', label: '移动' },
  execute: { icon: '⚙️', label: '执行' },
};

export function toolKindIcon(toolKind?: string): string {
  return (toolKind && TOOL_KIND_META[toolKind]?.icon) || '🔧';
}

export function toolKindLabel(toolKind?: string): string {
  return (toolKind && TOOL_KIND_META[toolKind]?.label) || toolKind || '原生工具';
}

/** 格式化托管 agent 用量（token、上下文占比与费用）。无有效字段时返回空串。 */
export function formatAgentUsage(usage?: AgentTurnUsage): string {
  if (!usage) {
    return '';
  }
  const parts: string[] = [];
  if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    const segs: string[] = [];
    if (usage.inputTokens !== undefined) {
      segs.push(`输入 ${fmt(usage.inputTokens)}`);
    }
    if (usage.outputTokens !== undefined) {
      segs.push(`输出 ${fmt(usage.outputTokens)}`);
    }
    if (usage.totalTokens !== undefined) {
      segs.push(`共 ${fmt(usage.totalTokens)}`);
    }
    parts.push(segs.join(' / '));
  } else if (usage.totalTokens !== undefined) {
    parts.push(`${fmt(usage.totalTokens)} token`);
  }
  if (usage.usedTokens !== undefined && usage.contextSize !== undefined && usage.contextSize > 0) {
    parts.push(`上下文 ${fmt(usage.usedTokens)} / ${fmt(usage.contextSize)}`);
  } else if (usage.usedTokens !== undefined) {
    parts.push(`已用 ${fmt(usage.usedTokens)} token`);
  }
  if (usage.cost && Number.isFinite(usage.cost.amount)) {
    const symbol = usage.cost.currency === 'USD' ? '$' : `${usage.cost.currency} `;
    parts.push(`${symbol}${usage.cost.amount.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`);
  }
  return parts.join(' · ');
}

// ---------------------------------------------------------------- DOM 探测（能力式）

interface AgentDom {
  pane: HTMLElement;
  sessionSelect: HTMLSelectElement;
  sessionMenuBtn: HTMLButtonElement;
  newSessionBtn: HTMLButtonElement;
  bar: HTMLElement;
  messages: HTMLElement;
  gateDock: HTMLElement;
  chips: HTMLElement;
  composerInput: HTMLElement;
  input: HTMLTextAreaElement;
  atBtn: HTMLButtonElement;
  selBtn: HTMLButtonElement;
  cmdBtn: HTMLButtonElement;
  options: HTMLElement;
  sendBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  meta: HTMLElement;
}

function getDom(): AgentDom | null {
  const pane = maybeById('pane-agent');
  if (!pane) {
    return null;
  }
  const sessionSelect = maybeById<HTMLSelectElement>('agentSessionSelect');
  const sessionMenuBtn = maybeById<HTMLButtonElement>('agentSessionMenuBtn');
  const newSessionBtn = maybeById<HTMLButtonElement>('newAgentSessionBtn');
  const bar = maybeById('agentBar');
  const messages = maybeById('agentMessages');
  const gateDock = maybeById('agentGateDock');
  const chips = maybeById('agentChips');
  const composerInput = maybeById('agentComposerInput');
  const input = maybeById<HTMLTextAreaElement>('agentInput');
  const atBtn = maybeById<HTMLButtonElement>('agentAtBtn');
  const selBtn = maybeById<HTMLButtonElement>('agentSelBtn');
  const cmdBtn = maybeById<HTMLButtonElement>('agentCmdBtn');
  const options = maybeById('agentOptions');
  const sendBtn = maybeById<HTMLButtonElement>('agentSendBtn');
  const stopBtn = maybeById<HTMLButtonElement>('agentStopBtn');
  const meta = maybeById('agentMeta');
  if (
    !sessionSelect ||
    !sessionMenuBtn ||
    !newSessionBtn ||
    !bar ||
    !messages ||
    !gateDock ||
    !chips ||
    !composerInput ||
    !input ||
    !atBtn ||
    !selBtn ||
    !cmdBtn ||
    !options ||
    !sendBtn ||
    !stopBtn ||
    !meta
  ) {
    return null;
  }
  return {
    pane,
    sessionSelect,
    sessionMenuBtn,
    newSessionBtn,
    bar,
    messages,
    gateDock,
    chips,
    composerInput,
    input,
    atBtn,
    selBtn,
    cmdBtn,
    options,
    sendBtn,
    stopBtn,
    meta,
  };
}

// ---------------------------------------------------------------- 滚动与用量

const AT_BOTTOM_SLACK = 40;
let agentFollow = true;

function isAgentAtBottom(box: HTMLElement): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight < AT_BOTTOM_SLACK;
}

export function scrollAgentToBottom(force = false): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  if (!force && !agentFollow) {
    return;
  }
  dom.messages.scrollTop = dom.messages.scrollHeight;
  agentFollow = true;
}

let liveUsage: AgentTurnUsage | undefined;
let liveUsageSessionId: string | null = null;

function latestSessionUsage(): AgentTurnUsage | undefined {
  const session = agentStore.agentSession;
  if (!session) {
    return undefined;
  }
  for (let i = session.turns.length - 1; i >= 0; i -= 1) {
    const u = session.turns[i].agentUsage;
    if (u) {
      return u;
    }
  }
  return liveUsageSessionId === session.id ? liveUsage : undefined;
}

// ---------------------------------------------------------------- 会话、列表与状态同步

export function renderAgentSessions(list: SessionListItem[]): void {
  agentStore.agentSessions = list;
  const dom = getDom();
  if (!dom) {
    return;
  }
  clear(dom.sessionSelect);
  if (list.length === 0) {
    const opt = mk('option', undefined, '暂无托管会话');
    opt.value = '';
    opt.disabled = true;
    opt.selected = true;
    dom.sessionSelect.appendChild(opt);
    dom.sessionSelect.disabled = true;
    return;
  }
  dom.sessionSelect.disabled = !hasWorkspace();
  const activeId = agentStore.agentSession?.id ?? list.find((s) => s.active)?.id ?? '';
  for (const s of list) {
    const agentLabel = s.agent ? agentDisplayName(s.agent) : 'Agent';
    const opt = mk('option', undefined, `[${agentLabel}] ${s.title}`);
    opt.value = s.id;
    opt.dataset.agentHarness = s.agent ?? '';
    dom.sessionSelect.appendChild(opt);
  }
  if (activeId && list.some((s) => s.id === activeId)) {
    dom.sessionSelect.value = activeId;
  }
}

export function renderAgentSession(session: SerializedSession | null): void {
  agentStore.agentSession = session;
  if (!session || (agentStore.agentState && agentStore.agentState.sessionId !== session.id)) {
    agentStore.agentState = null;
  }
  if (liveUsageSessionId && liveUsageSessionId !== session?.id) {
    liveUsage = undefined;
    liveUsageSessionId = null;
  }

  const dom = getDom();
  if (!dom) {
    return;
  }
  clear(dom.messages);
  if (!session) {
    dom.messages.appendChild(buildNoSessionGuide());
  } else if (session.turns.length === 0) {
    dom.messages.appendChild(buildAgentEmptyHint());
  } else {
    for (const turn of session.turns) {
      dom.messages.appendChild(buildTurn(turn, { sessionId: session.id }));
    }
  }

  renderAgentSessions(agentStore.agentSessions);
  syncAgentUI();
  scrollAgentToBottom(true);
}

export function applyAgentState(state: AgentSessionStateView | null): void {
  if (state && agentStore.agentSession?.id && state.sessionId !== agentStore.agentSession.id) {
    return;
  }
  agentStore.agentState = state;
  syncAgentUI();
  syncPendingAgentCards(state);
}

export function onAgentViewStateUpdated(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  renderAgentSessions(agentStore.agentSessions);
  if (!agentStore.agentSession) {
    clear(dom.messages);
    dom.messages.appendChild(buildNoSessionGuide());
  }
  syncAgentUI();
}

export function renderAgentChips(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  clear(dom.chips);
  for (const att of agentStore.agentAttachments) {
    const chip = mk('span', 'chip');
    const label = mk('span', 'chip-label', att.label);
    label.title = att.relPath || att.label;
    chip.appendChild(label);

    const x = mk('button', 'chip-x', '×');
    x.type = 'button';
    x.title = '移除';
    x.addEventListener('click', () => {
      agentStore.agentAttachments = agentStore.agentAttachments.filter((a) => a.id !== att.id);
      renderAgentChips();
    });
    chip.appendChild(x);
    dom.chips.appendChild(chip);
  }
}

export function syncAgentUI(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  const session = agentStore.agentSession;
  const hasSession = Boolean(session);
  const initialized = store.state ? store.state.initialized : true;
  const locked = !hasWorkspace() || !initialized;
  const busy = isAgentBusy();

  setHidden(dom.sessionMenuBtn, !hasSession || locked);
  dom.newSessionBtn.disabled = locked;
  dom.sessionSelect.disabled = locked || agentStore.agentSessions.length === 0;

  setHidden(dom.bar, !hasSession);
  if (hasSession) {
    renderAgentBar(dom);
    renderAgentOptions(dom);
    dom.input.placeholder = `向 ${agentDisplayName()} 发消息…（Enter 发送，Shift+Enter 换行，打 / 看命令，@ 引用文件）`;
  } else {
    clear(dom.bar);
    clear(dom.options);
    setHidden(dom.options, true);
    clearAgentCards();
    dom.input.placeholder = '先在上方点「＋」新建一个托管 Agent 会话…';
  }

  dom.input.disabled = locked || !hasSession;
  setHidden(dom.sendBtn, busy);
  setHidden(dom.stopBtn, !busy);
  dom.sendBtn.disabled = locked || !hasSession || busy;
  dom.stopBtn.disabled = !busy;
  dom.atBtn.disabled = locked || !hasSession || busy;
  dom.selBtn.disabled = locked || !hasSession || busy;

  const noCmds = !hasSession || (agentStore.agentState?.commands?.length ?? 0) === 0;
  dom.cmdBtn.disabled = locked || busy || noCmds;
  if (dom.cmdBtn.disabled) {
    closeAgentCommands();
  }

  renderAgentMeta(dom);
}

function renderAgentBar(dom: AgentDom): void {
  clear(dom.bar);
  if (!agentStore.agentSession) {
    return;
  }
  const phase: AgentSessionPhase = agentStore.agentState?.phase ?? 'closed';
  const name = agentDisplayName();

  const left = mk('div', 'agent-bar-info');
  left.appendChild(mk('span', 'agent-bar-name', name));
  const harnessId = agentStore.agentState?.harnessId ?? agentStore.agentSession.agent?.harnessId;
  const harnessStatus = harnessId ? stateAgents().find((a) => a.id === harnessId) : undefined;
  if (harnessStatus?.uncontrolled) {
    const unc = mk('span', 'new-session-badge warn agent-uncontrolled-badge', '不受控');
    if (harnessStatus.uncontrolledReason) {
      unc.title = harnessStatus.uncontrolledReason;
    }
    left.appendChild(unc);
  }
  const badge = mk('span', `agent-phase phase-${phase}`, PHASE_LABEL[phase]);
  badge.dataset.phase = phase;
  left.appendChild(badge);

  const usageText = formatAgentUsage(latestSessionUsage());
  if (usageText) {
    left.appendChild(mk('span', 'agent-bar-usage', usageText));
  }
  dom.bar.appendChild(left);

  if (phase !== 'closed') {
    const closeBtn = mk('button', 'secondary small agent-close-btn', '关闭进程');
    closeBtn.type = 'button';
    closeBtn.title = '关闭当前托管 Agent 的后台进程并回收授权令牌';
    closeBtn.addEventListener('click', () => {
      vscode.postMessage({
        type: 'closeAgentSession',
        ...(agentStore.agentSession?.id ? { sessionId: agentStore.agentSession.id } : {}),
      });
    });
    dom.bar.appendChild(closeBtn);
  }
}

function sortOptions(options: AgentOption[]): AgentOption[] {
  return [...options].sort((a, b) => {
    const oa = a.category !== undefined && a.category in CATEGORY_ORDER ? CATEGORY_ORDER[a.category] : 100;
    const ob = b.category !== undefined && b.category in CATEGORY_ORDER ? CATEGORY_ORDER[b.category] : 100;
    if (oa !== ob) {
      return oa - ob;
    }
    return (a.category ?? '').localeCompare(b.category ?? '');
  });
}

function renderAgentOptions(dom: AgentDom): void {
  clear(dom.options);
  const options = sortOptions(agentStore.agentState?.options ?? []);
  if (options.length === 0) {
    setHidden(dom.options, true);
    return;
  }
  setHidden(dom.options, false);
  for (const opt of options) {
    const select = mk('select', 'agent-option-select');
    select.dataset.optionId = opt.id;
    if (opt.category) {
      select.dataset.category = opt.category;
    }
    const label = (opt.category && CATEGORY_LABEL[opt.category]) || opt.name;
    select.title = opt.name || label;
    select.setAttribute('aria-label', opt.name || label);

    for (const val of opt.values) {
      const o = mk('option', undefined, val.name);
      o.value = val.value;
      if (val.description) {
        o.title = val.description;
      }
      select.appendChild(o);
    }
    if (opt.current && !opt.values.some((v) => v.value === opt.current)) {
      const fallback = mk('option', undefined, opt.current);
      fallback.value = opt.current;
      select.appendChild(fallback);
    }
    select.value = opt.current;
    select.disabled = !hasWorkspace();
    select.addEventListener('change', () => {
      vscode.postMessage({
        type: 'setAgentOption',
        optionId: opt.id,
        value: select.value,
        ...(agentStore.agentSession?.id ? { sessionId: agentStore.agentSession.id } : {}),
      });
    });
    dom.options.appendChild(select);
  }
}

function renderAgentMeta(dom: AgentDom): void {
  if (!hasWorkspace()) {
    dom.meta.textContent = '请先打开一个小说工程。';
    dom.meta.classList.remove('warn');
    return;
  }
  if (store.state && !store.state.initialized) {
    dom.meta.textContent = '当前工作区还不是小说工程。';
    dom.meta.classList.remove('warn');
    return;
  }
  if (!agentStore.agentSession) {
    const agents = stateAgents();
    const avail = agents.filter((a) => a.available).length;
    dom.meta.textContent =
      avail > 0
        ? `已探测到 ${avail} 个可用托管 Agent，点上方「＋」开始对话。`
        : '暂无可用托管 Agent，请安装或在设置页配置。';
    dom.meta.classList.toggle('warn', avail === 0);
    return;
  }
  const phase: AgentSessionPhase = agentStore.agentState?.phase ?? 'closed';
  const usageText = formatAgentUsage(latestSessionUsage());
  const parts = [`托管 Agent：${agentDisplayName()}`, PHASE_LABEL[phase]];
  if (usageText) {
    parts.push(usageText);
  }
  dom.meta.textContent = parts.join(' · ');
  dom.meta.classList.remove('warn');
}

// ---------------------------------------------------------------- 空状态与引导

function openAgentsSettings(): void {
  closeNewAgentMenu();
  showTab('settings');
  vscode.postMessage({ type: 'switchTab', tab: 'settings' });
  showSettingsCategory('agents');
}

function buildNoSessionGuide(): HTMLElement {
  const box = mk('div', 'empty agent-empty-guide');
  const agents = stateAgents();
  const available = agents.filter((a) => a.available);

  const p1 = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent =
    available.length > 0
      ? '托管外部 Agent（ACP）：选择一个 Agent 开始新会话'
      : '当前没有可用的托管 Agent';
  p1.appendChild(strong);
  box.appendChild(p1);

  box.appendChild(
    mk(
      'p',
      undefined,
      available.length > 0
        ? '托管 Agent 与对话页互不干扰；工程文件只经 novelwarden-project 工具读写，每次写盘自动留存快照并支持按步或整轮撤销。'
        : '安装并登录支持的外部 Agent CLI 后即可在此直接对话，或在设置页覆盖命令路径与自定义 Agent。'
    )
  );

  if (agents.length > 0) {
    const list = mk('div', 'agent-guide-list');
    for (const h of agents) {
      const card = mk('div', `agent-guide-card${h.available ? '' : ' is-disabled'}`);
      card.dataset.agentHarness = h.id;
      const head = mk('div', 'agent-guide-card-head');
      head.appendChild(mk('span', 'new-session-name', h.name));
      if (h.available) {
        if (h.version) {
          head.appendChild(mk('span', 'new-session-ver', h.version));
        }
        if (h.custom) {
          head.appendChild(mk('span', 'new-session-badge', '自定义'));
        }
        if (h.uncontrolled) {
          const unc = mk('span', 'new-session-badge warn', '不受控');
          if (h.uncontrolledReason) {
            unc.title = h.uncontrolledReason;
          }
          head.appendChild(unc);
        }
        head.appendChild(spacer());
        const startBtn = mk('button', 'primary small', '新建会话');
        startBtn.type = 'button';
        startBtn.disabled = !hasWorkspace() || (store.state ? !store.state.initialized : false);
        startBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'newSession', agentHarnessId: h.id });
        });
        head.appendChild(startBtn);
      } else {
        head.appendChild(mk('span', 'new-session-badge unavailable', '不可用'));
      }
      card.appendChild(head);
      if (!h.available) {
        if (h.reason) {
          card.appendChild(mk('div', 'new-session-reason', h.reason));
        }
        if (h.installHint) {
          card.appendChild(mk('div', 'new-session-hint', h.installHint));
        }
      } else if (h.uncontrolled && h.uncontrolledReason) {
        card.appendChild(mk('div', 'new-session-hint', h.uncontrolledReason));
      }
      list.appendChild(card);
    }
    box.appendChild(list);
  }

  const actions = mk('div', 'agent-guide-actions');
  const go = mk('button', 'secondary small agent-guide-settings-btn', '前往设置（托管 Agent）');
  go.type = 'button';
  go.addEventListener('click', openAgentsSettings);
  actions.appendChild(go);
  box.appendChild(actions);

  return box;
}

function buildAgentEmptyHint(): HTMLElement {
  const box = mk('div', 'empty-hint agent-empty-hint');
  const p1 = document.createElement('p');
  const strong = document.createElement('strong');
  strong.textContent = `当前是托管 Agent 会话（${agentDisplayName()}）：直接发消息即可让它阅读工程或修改文件`;
  p1.appendChild(strong);
  box.appendChild(p1);
  box.appendChild(
    mk(
      'p',
      undefined,
      '工程内的写盘都经 novelwarden-project 留存修改前快照，可在 Agent 页按步或整轮撤销；原生写盘与 shell 执行已在启动时禁用。'
    )
  );
  box.appendChild(
    mk(
      'p',
      undefined,
      '用 @ 引用正文、角色卡或任意文件；启动后可在输入框旁切换模型与模式，打 / 查看该 Agent 提供的命令。'
    )
  );
  return box;
}

// ---------------------------------------------------------------- 流式更新（按 sessionId 路由）

function matchesCurrent(sessionId: string): boolean {
  return Boolean(agentStore.agentSession && agentStore.agentSession.id === sessionId);
}

export function upsertAgentTurn(sessionId: string, turn: SerializedTurn): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  agentStore.agentStreamingId =
    isAgentBusy() &&
    turn.role === 'assistant' &&
    !turn.content &&
    !(turn.segments && turn.segments.length > 0) &&
    !turn.error &&
    !turn.agentError
      ? turn.id
      : null;

  dom.messages.querySelector('.agent-empty-hint, .agent-empty-guide')?.remove();
  const existing = bubbleOf(turn.id, dom.messages);
  const node = buildTurn(turn, { sessionId });
  if (existing) {
    existing.replaceWith(node);
  } else {
    dom.messages.appendChild(node);
  }
  const turns = agentStore.agentSession!.turns;
  const idx = turns.findIndex((t) => t.id === turn.id);
  if (idx === -1) {
    turns.push(turn);
  } else {
    turns[idx] = turn;
  }
  scrollAgentToBottom();
}

export function appendAgentText(sessionId: string, turnId: string, text: string): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  agentStore.agentStreamingId = turnId;
  const node = bubbleOf(turnId, dom.messages);
  if (!node) {
    return;
  }
  node.classList.add('streaming');
  const blocks = node.querySelectorAll<HTMLElement>('.msg-body[data-seg="text"]');
  const last = blocks[blocks.length - 1];
  if (last && last === lastSegment(node)) {
    last.textContent += text;
  } else {
    node.insertBefore(buildTextBlock(text), segmentAnchor(node));
  }
  scrollAgentToBottom();
}

export function appendAgentGenerated(sessionId: string, turnId: string, callId: string, text: string): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  const body = bubbleOf(turnId, dom.messages)?.querySelector<HTMLElement>(`.gen[data-call="${callId}"] .gen-body`);
  if (!body) {
    return;
  }
  body.textContent += text;
  body.scrollTop = body.scrollHeight;
}

export function appendAgentToolCall(
  sessionId: string,
  turnId: string,
  callId: string,
  name: string,
  title: string,
  detail?: string,
  argsText?: string,
  native?: boolean,
  toolKind?: string
): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  const node = bubbleOf(turnId, dom.messages);
  if (!node) {
    return;
  }
  dropEmptyText(node);
  if (name === 'generate') {
    node.insertBefore(
      buildGenCard({ callId, name, title, ok: true, summary: '', elapsedMs: -1, argsText, output: '' }),
      segmentAnchor(node)
    );
    scrollAgentToBottom();
    return;
  }
  const strip = toolStripOf(turnId, dom.messages);
  if (!strip) {
    return;
  }
  strip.appendChild(buildPendingToolRow(callId, title, detail, argsText, native, toolKind));
  scrollAgentToBottom();
}

export function settleAgentToolCall(
  sessionId: string,
  turnId: string,
  result: Omit<SerializedToolCall, 'title' | 'output'>
): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  const node = bubbleOf(turnId, dom.messages);
  const card = node?.querySelector<HTMLDetailsElement>(`.gen[data-call="${result.callId}"]`);
  if (card) {
    const title = card.querySelector('.gen-title')?.textContent ?? result.name;
    const output = card.querySelector('.gen-body')?.textContent ?? '';
    card.replaceWith(buildGenCard({ ...result, title, output, open: card.open }));
    scrollAgentToBottom();
    return;
  }
  const row = node?.querySelector<HTMLElement>(`.tool-row[data-call="${result.callId}"]`);
  if (!row) {
    return;
  }
  const title = row.querySelector('.tool-title')?.textContent ?? result.name;
  const open = row instanceof HTMLDetailsElement && row.open;
  row.replaceWith(buildToolRow({ ...result, title, open }));
  scrollAgentToBottom();
}

export function onAgentThought(sessionId: string, turnId: string, text: string): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  agentStore.agentStreamingId = turnId;
  appendThoughtToBubble(turnId, text, dom.messages, () => scrollAgentToBottom());
}

export function onAgentPlan(sessionId: string, turnId: string, entries: TurnPlanEntry[]): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  updatePlanInBubble(turnId, entries, dom.messages, () => scrollAgentToBottom());
}

export function onAgentUsage(sessionId: string, turnId: string, usage: AgentTurnUsage): void {
  if (!matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  updateUsageInBubble(turnId, usage, dom.messages);
  liveUsage = usage;
  liveUsageSessionId = sessionId;
  renderAgentBar(dom);
  renderAgentMeta(dom);
}

export function onAgentNotice(
  sessionId: string | undefined,
  turnId: string | undefined,
  level: 'info' | 'warn',
  text: string
): void {
  if (sessionId && !matchesCurrent(sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    toast(text, level === 'warn');
    return;
  }
  appendNoticeToBubble(turnId, level, text, dom.messages, () => scrollAgentToBottom());
}

// ---------------------------------------------------------------- 新建托管会话菜单

let newAgentMenu: HTMLElement | null = null;

export function closeNewAgentMenu(): void {
  if (!newAgentMenu) {
    return;
  }
  newAgentMenu.remove();
  newAgentMenu = null;
  document.removeEventListener('click', onNewAgentDocClick);
  document.removeEventListener('keydown', onNewAgentKeyDown);
}

function onNewAgentDocClick(e: MouseEvent): void {
  if (!newAgentMenu) {
    return;
  }
  const target = e.target as Node | null;
  const btn = maybeById('newAgentSessionBtn');
  if (target && (newAgentMenu.contains(target) || btn?.contains(target))) {
    return;
  }
  closeNewAgentMenu();
}

function onNewAgentKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    closeNewAgentMenu();
  }
}

function toggleNewAgentMenu(anchor: HTMLElement): void {
  if (newAgentMenu) {
    closeNewAgentMenu();
    return;
  }
  const agents = stateAgents();

  const menu = mk('div', 'new-session-menu');
  menu.setAttribute('role', 'menu');

  if (agents.length === 0) {
    const empty = mk('div', 'new-session-item is-disabled');
    empty.appendChild(mk('div', 'new-session-name', '暂无已探测的托管 Agent'));
    empty.appendChild(mk('div', 'new-session-hint', '请先在终端安装支持的 Agent CLI 或在设置页配置自定义 Agent。'));
    menu.appendChild(empty);
  } else {
    for (const h of agents) {
      if (h.available) {
        const btn = mk('button', 'new-session-item');
        btn.type = 'button';
        btn.dataset.agentHarness = h.id;
        const head = mk('div', 'new-session-head');
        head.appendChild(mk('span', 'new-session-name', h.name));
        if (h.version) {
          head.appendChild(mk('span', 'new-session-ver', h.version));
        }
        if (h.custom) {
          head.appendChild(mk('span', 'new-session-badge', '自定义'));
        }
        if (h.uncontrolled) {
          const unc = mk('span', 'new-session-badge warn', '不受控');
          if (h.uncontrolledReason) {
            unc.title = h.uncontrolledReason;
          }
          head.appendChild(unc);
        }
        btn.appendChild(head);
        btn.addEventListener('click', () => {
          closeNewAgentMenu();
          vscode.postMessage({ type: 'newSession', agentHarnessId: h.id });
        });
        menu.appendChild(btn);
      } else {
        const row = mk('div', 'new-session-item is-disabled');
        row.dataset.agentHarness = h.id;
        const head = mk('div', 'new-session-head');
        head.setAttribute('aria-disabled', 'true');
        head.appendChild(mk('span', 'new-session-name', h.name));
        head.appendChild(mk('span', 'new-session-badge unavailable', '不可用'));
        row.appendChild(head);
        if (h.reason) {
          row.appendChild(mk('div', 'new-session-reason', h.reason));
        }
        if (h.installHint) {
          row.appendChild(mk('div', 'new-session-hint', h.installHint));
        }
        const go = mk('button', 'link new-session-settings-link', '前往设置');
        go.type = 'button';
        go.addEventListener('click', (e) => {
          e.stopPropagation();
          openAgentsSettings();
        });
        row.appendChild(go);
        menu.appendChild(row);
      }
    }
  }

  menu.appendChild(mk('div', 'menu-sep'));
  const foot = mk('button', 'new-session-item new-session-foot', '管理托管 Agent 设置…');
  foot.type = 'button';
  foot.addEventListener('click', openAgentsSettings);
  menu.appendChild(foot);

  menu.style.left = '0px';
  menu.style.top = '0px';
  document.body.appendChild(menu);
  newAgentMenu = menu;

  const rect = anchor.getBoundingClientRect();
  const place = placeAtPoint(rect.left, rect.bottom + 4, menu.offsetWidth, menu.offsetHeight, visibleArea());
  menu.style.left = `${place.left}px`;
  menu.style.top = `${place.top}px`;
  if (place.maxHeight !== undefined) {
    menu.style.maxHeight = `${place.maxHeight}px`;
  }

  setTimeout(() => {
    document.addEventListener('click', onNewAgentDocClick);
    document.addEventListener('keydown', onNewAgentKeyDown);
  }, 0);
}

// ---------------------------------------------------------------- Agent 斜杠命令面板

let cmdPanel: HTMLElement | null = null;
let cmdItems: AgentCommand[] = [];
let cmdActive = 0;
let cmdDismissed = false;

function closeAgentCommands(): void {
  cmdPanel?.remove();
  cmdPanel = null;
  cmdActive = 0;
  maybeById('agentCmdBtn')?.classList.remove('active');
}

/** 输入框以 `/` 开头且还没打空格时，返回 `/` 后面的过滤串；否则 null。 */
function slashQuery(text: string): string | null {
  const m = text.match(/^\/([^\s]*)$/);
  return m ? m[1] : null;
}

function syncAgentCommandPalette(dom: AgentDom): void {
  const q = slashQuery(dom.input.value);
  if (q === null) {
    cmdDismissed = false;
    closeAgentCommands();
    return;
  }
  if (cmdDismissed) {
    return;
  }
  if (cmdPanel) {
    redrawAgentCommands(dom);
  } else {
    openAgentCommands(dom);
  }
}

function toggleAgentCommands(dom: AgentDom): void {
  if (cmdPanel) {
    cmdDismissed = true;
    closeAgentCommands();
    return;
  }
  cmdDismissed = false;
  if (dom.input.value === '') {
    dom.input.value = '/';
  }
  dom.input.focus();
  openAgentCommands(dom);
}

function openAgentCommands(dom: AgentDom): void {
  closeAgentCommands();
  const all = agentStore.agentState?.commands ?? [];
  if (all.length === 0) {
    return;
  }
  cmdPanel = mk('div', 'cmd-panel');
  cmdPanel.setAttribute('role', 'listbox');
  dom.composerInput.appendChild(cmdPanel);
  dom.cmdBtn.classList.add('active');
  redrawAgentCommands(dom);
  setTimeout(() => document.addEventListener('click', onAgentCmdDocClick), 0);
}

function onAgentCmdDocClick(e: MouseEvent): void {
  if (!cmdPanel) {
    document.removeEventListener('click', onAgentCmdDocClick);
    return;
  }
  if (!cmdPanel.contains(e.target as Node) && !closestFrom(e.target, '#agentCmdBtn')) {
    cmdDismissed = true;
    closeAgentCommands();
    document.removeEventListener('click', onAgentCmdDocClick);
  }
}

function redrawAgentCommands(dom: AgentDom): void {
  if (!cmdPanel) {
    return;
  }
  clear(cmdPanel);
  const filter = (slashQuery(dom.input.value) ?? '').trim().toLowerCase();
  const all = agentStore.agentState?.commands ?? [];
  cmdItems = filter
    ? all.filter(
        (c) => c.name.toLowerCase().includes(filter) || (c.description?.toLowerCase().includes(filter) ?? false)
      )
    : all;
  cmdActive = Math.min(cmdActive, Math.max(0, cmdItems.length - 1));

  const head = mk('div', 'cmd-head');
  head.appendChild(mk('span', 'cmd-head-title', 'Agent 命令'));
  head.appendChild(mk('span', 'meta', cmdItems.length > 0 ? '↑↓ 选择 · Enter 确认' : '没有匹配的命令'));
  cmdPanel.appendChild(head);

  cmdItems.forEach((cmd, i) => {
    const row = mk('button', `cmd-item${i === cmdActive ? ' active' : ''}`);
    row.type = 'button';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', i === cmdActive ? 'true' : 'false');
    row.dataset.agentCommand = cmd.name;

    const line = mk('span', 'cmd-line');
    line.appendChild(mk('span', 'cmd-label', `/${cmd.name}`));
    if (cmd.hint) {
      line.appendChild(mk('span', 'cmd-tag', cmd.hint));
    }
    row.appendChild(line);
    if (cmd.description) {
      row.appendChild(mk('span', 'cmd-hint', cmd.description));
    }
    row.addEventListener('mouseenter', () => {
      if (cmdActive !== i) {
        cmdActive = i;
        redrawAgentCommands(dom);
      }
    });
    row.addEventListener('click', () => pickAgentCommand(dom, cmd));
    cmdPanel!.appendChild(row);
  });
}

function pickAgentCommand(dom: AgentDom, cmd: AgentCommand): void {
  dom.input.value = `/${cmd.name} `;
  cmdDismissed = false;
  closeAgentCommands();
  document.removeEventListener('click', onAgentCmdDocClick);
  dom.input.focus();
}

function handleAgentCommandKey(dom: AgentDom, e: KeyboardEvent): boolean {
  if (!cmdPanel) {
    return false;
  }
  switch (e.key) {
    case 'Escape':
      cmdDismissed = true;
      closeAgentCommands();
      return true;
    case 'ArrowDown':
      cmdActive = cmdItems.length === 0 ? 0 : (cmdActive + 1) % cmdItems.length;
      redrawAgentCommands(dom);
      return true;
    case 'ArrowUp':
      cmdActive = cmdItems.length === 0 ? 0 : (cmdActive - 1 + cmdItems.length) % cmdItems.length;
      redrawAgentCommands(dom);
      return true;
    case 'Tab':
    case 'Enter':
      if (cmdItems[cmdActive]) {
        pickAgentCommand(dom, cmdItems[cmdActive]);
      }
      return true;
    default:
      return false;
  }
}

// ---------------------------------------------------------------- 待答卡片：权限与表单（挂在 #agentGateDock）

function syncAgentDock(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  const total = dom.gateDock.querySelectorAll('.agent-perm-card, .agent-elicit-card').length;
  setHidden(dom.gateDock, total === 0);
}

function clearAgentCards(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  for (const node of dom.gateDock.querySelectorAll('.agent-perm-card, .agent-elicit-card')) {
    node.remove();
  }
  syncAgentDock();
}

function syncPendingAgentCards(state: AgentSessionStateView | null): void {
  const dom = getDom();
  if (!dom) {
    return;
  }
  if (!state) {
    clearAgentCards();
    return;
  }
  const permIds = new Set(state.pendingPermissions.map((p) => p.requestId));
  const elicitIds = new Set(state.pendingElicitations.map((e) => e.requestId));

  for (const node of dom.gateDock.querySelectorAll<HTMLElement>('.agent-perm-card')) {
    if (!permIds.has(node.dataset.requestId ?? '')) {
      node.remove();
    }
  }
  for (const node of dom.gateDock.querySelectorAll<HTMLElement>('.agent-elicit-card')) {
    if (!elicitIds.has(node.dataset.requestId ?? '')) {
      node.remove();
    }
  }
  for (const p of state.pendingPermissions) {
    showAgentPermission(p);
  }
  for (const e of state.pendingElicitations) {
    showAgentElicitation(e);
  }
  syncAgentDock();
}

const permMeta = new Map<string, { turnId: string; title: string; options: Map<string, string> }>();
const elicitMeta = new Map<string, { turnId: string; message: string }>();

export function showAgentPermission(card: AgentPermissionCard): void {
  if (!matchesCurrent(card.sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  if (dom.gateDock.querySelector(`.agent-perm-card[data-request-id="${card.requestId}"]`)) {
    return;
  }
  permMeta.set(card.requestId, {
    turnId: card.turnId,
    title: card.title,
    options: new Map(card.options.map((o) => [o.id, o.name])),
  });

  const box = mk('div', 'gate agent-perm-card');
  box.dataset.requestId = card.requestId;
  box.dataset.turn = card.turnId;

  const head = mk('div', 'gate-head');
  head.appendChild(mk('span', 'gate-kind', 'Agent 权限请求'));
  if (card.toolKind) {
    head.appendChild(mk('span', 'tool-kind-badge', toolKindLabel(card.toolKind)));
  }
  head.appendChild(spacer());
  box.appendChild(head);

  box.appendChild(mk('div', 'gate-title', card.title));
  if (card.detail) {
    box.appendChild(mk('div', 'gate-detail', card.detail));
  }

  const actions = mk('div', 'gate-actions');
  actions.appendChild(spacer());
  for (const opt of card.options) {
    const cls = opt.kind === 'allow_once' ? 'primary' : 'secondary';
    const btn = mk('button', cls, opt.name);
    btn.type = 'button';
    btn.dataset.optionId = opt.id;
    btn.dataset.optionKind = opt.kind;
    btn.addEventListener('click', () => {
      if (settleAgentPermission(card.requestId, opt.id, false)) {
        vscode.postMessage({ type: 'agentPermissionResult', requestId: card.requestId, optionId: opt.id });
      }
    });
    actions.appendChild(btn);
  }
  const cancelBtn = mk('button', 'secondary', '取消');
  cancelBtn.type = 'button';
  cancelBtn.dataset.action = 'cancel';
  cancelBtn.addEventListener('click', () => {
    if (settleAgentPermission(card.requestId, undefined, true)) {
      vscode.postMessage({ type: 'agentPermissionResult', requestId: card.requestId, cancelled: true });
    }
  });
  actions.appendChild(cancelBtn);

  box.appendChild(actions);
  dom.gateDock.appendChild(box);
  syncAgentDock();
  scrollAgentToBottom();
}

export function settleAgentPermission(requestId: string, optionId?: string, cancelled?: boolean): boolean {
  const dom = getDom();
  const card = dom?.gateDock.querySelector<HTMLElement>(`.agent-perm-card[data-request-id="${requestId}"]`);
  const meta = permMeta.get(requestId);
  if (!card) {
    permMeta.delete(requestId);
    return false;
  }
  card.remove();
  permMeta.delete(requestId);
  syncAgentDock();

  if (meta) {
    const label = cancelled || !optionId ? '已取消' : meta.options.get(optionId) ?? optionId;
    appendCardResultNote(meta.turnId, `权限请求「${meta.title}」：${label}`, Boolean(cancelled || !optionId));
  }
  return true;
}

interface SchemaProp {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

export function showAgentElicitation(card: AgentElicitationCard): void {
  if (!matchesCurrent(card.sessionId)) {
    return;
  }
  const dom = getDom();
  if (!dom) {
    return;
  }
  if (dom.gateDock.querySelector(`.agent-elicit-card[data-request-id="${card.requestId}"]`)) {
    return;
  }
  elicitMeta.set(card.requestId, { turnId: card.turnId, message: card.message });

  const box = mk('div', 'gate agent-elicit-card');
  box.dataset.requestId = card.requestId;
  box.dataset.turn = card.turnId;

  const head = mk('div', 'gate-head');
  head.appendChild(mk('span', 'gate-kind', 'Agent 表单询问'));
  head.appendChild(spacer());
  box.appendChild(head);

  box.appendChild(mk('div', 'gate-title', card.message));

  const schema = card.schema && typeof card.schema === 'object' ? card.schema : {};
  const properties =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, SchemaProp>)
      : {};
  const required = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === 'string') : []
  );

  const form = mk('form', 'elicit-form');
  const controls = new Map<string, { prop: SchemaProp; required: boolean; input: HTMLInputElement | HTMLSelectElement }>();

  for (const [key, prop] of Object.entries(properties)) {
    const isReq = required.has(key);
    const field = mk('label', 'elicit-field');
    const titleRow = mk('span', 'elicit-label');
    titleRow.textContent = prop.title || key;
    if (isReq) {
      titleRow.appendChild(mk('span', 'elicit-req', ' *'));
    }
    field.appendChild(titleRow);

    if (prop.description) {
      field.appendChild(mk('span', 'elicit-desc', prop.description));
    }

    let input: HTMLInputElement | HTMLSelectElement;
    if (Array.isArray(prop.enum) && prop.enum.length > 0) {
      const sel = mk('select', 'elicit-input');
      sel.name = key;
      sel.dataset.field = key;
      if (!isReq) {
        const blank = mk('option', undefined, '（不选）');
        blank.value = '';
        sel.appendChild(blank);
      }
      for (const val of prop.enum) {
        const str = String(val);
        const opt = mk('option', undefined, str);
        opt.value = str;
        sel.appendChild(opt);
      }
      if (prop.default !== undefined) {
        sel.value = String(prop.default);
      } else if (isReq) {
        sel.value = String(prop.enum[0]);
      }
      input = sel;
    } else if (prop.type === 'boolean') {
      field.classList.add('elicit-field-bool');
      const chk = mk('input', 'elicit-checkbox');
      chk.type = 'checkbox';
      chk.name = key;
      chk.dataset.field = key;
      chk.checked = prop.default === true;
      input = chk;
    } else if (prop.type === 'number' || prop.type === 'integer') {
      const num = mk('input', 'elicit-input');
      num.type = 'number';
      num.name = key;
      num.dataset.field = key;
      num.step = prop.type === 'integer' ? '1' : 'any';
      if (typeof prop.minimum === 'number') {
        num.min = String(prop.minimum);
      }
      if (typeof prop.maximum === 'number') {
        num.max = String(prop.maximum);
      }
      if (prop.default !== undefined) {
        num.value = String(prop.default);
      }
      input = num;
    } else {
      const txt = mk('input', 'elicit-input');
      txt.type = 'text';
      txt.name = key;
      txt.dataset.field = key;
      if (prop.default !== undefined) {
        txt.value = String(prop.default);
      }
      if (prop.description) {
        txt.placeholder = prop.description;
      }
      input = txt;
    }

    field.appendChild(input);
    form.appendChild(field);
    controls.set(key, { prop, required: isReq, input });
  }

  const errBox = mk('div', 'elicit-error hidden');
  form.appendChild(errBox);

  const actions = mk('div', 'gate-actions');
  actions.appendChild(spacer());

  const cancelBtn = mk('button', 'secondary', '取消');
  cancelBtn.type = 'button';
  cancelBtn.dataset.action = 'cancel';
  cancelBtn.addEventListener('click', () => {
    if (settleAgentElicitation(card.requestId, 'cancel')) {
      vscode.postMessage({ type: 'agentElicitationResult', requestId: card.requestId, action: 'cancel' });
    }
  });
  actions.appendChild(cancelBtn);

  const declineBtn = mk('button', 'secondary', '拒绝');
  declineBtn.type = 'button';
  declineBtn.dataset.action = 'decline';
  declineBtn.addEventListener('click', () => {
    if (settleAgentElicitation(card.requestId, 'decline')) {
      vscode.postMessage({ type: 'agentElicitationResult', requestId: card.requestId, action: 'decline' });
    }
  });
  actions.appendChild(declineBtn);

  const acceptBtn = mk('button', 'primary', '接受');
  acceptBtn.type = 'submit';
  acceptBtn.dataset.action = 'accept';
  actions.appendChild(acceptBtn);

  form.appendChild(actions);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const content: Record<string, unknown> = {};
    for (const [key, { prop, required: isReq, input }] of controls) {
      const label = prop.title || key;
      if (prop.type === 'boolean' && input instanceof HTMLInputElement) {
        content[key] = input.checked;
        continue;
      }
      const raw = input.value;
      if (Array.isArray(prop.enum) && prop.enum.length > 0) {
        if (!raw) {
          if (isReq) {
            showElicitError(errBox, `请选择「${label}」。`);
            return;
          }
          continue;
        }
        const matched = prop.enum.find((v) => String(v) === raw);
        content[key] = matched !== undefined ? matched : raw;
        continue;
      }
      if (prop.type === 'number' || prop.type === 'integer') {
        const trimmed = raw.trim();
        if (!trimmed) {
          if (isReq) {
            showElicitError(errBox, `请填写「${label}」。`);
            return;
          }
          continue;
        }
        const num = Number(trimmed);
        if (!Number.isFinite(num)) {
          showElicitError(errBox, `「${label}」必须是有效数字。`);
          return;
        }
        if (prop.type === 'integer' && !Number.isInteger(num)) {
          showElicitError(errBox, `「${label}」必须是整数。`);
          return;
        }
        content[key] = num;
        continue;
      }
      if (!raw.trim()) {
        if (isReq) {
          showElicitError(errBox, `请填写「${label}」。`);
          return;
        }
        if (raw !== '') {
          content[key] = raw;
        }
        continue;
      }
      content[key] = raw;
    }

    setHidden(errBox, true);
    if (settleAgentElicitation(card.requestId, 'accept')) {
      vscode.postMessage({
        type: 'agentElicitationResult',
        requestId: card.requestId,
        action: 'accept',
        content,
      });
    }
  });

  box.appendChild(form);
  dom.gateDock.appendChild(box);
  syncAgentDock();
  scrollAgentToBottom();
}

function showElicitError(box: HTMLElement, text: string): void {
  box.textContent = text;
  setHidden(box, false);
}

const ELICIT_SETTLED: Record<'accept' | 'decline' | 'cancel', string> = {
  accept: '已提交',
  decline: '已拒绝',
  cancel: '已取消',
};

export function settleAgentElicitation(requestId: string, action: 'accept' | 'decline' | 'cancel'): boolean {
  const dom = getDom();
  const card = dom?.gateDock.querySelector<HTMLElement>(`.agent-elicit-card[data-request-id="${requestId}"]`);
  const meta = elicitMeta.get(requestId);
  if (!card) {
    elicitMeta.delete(requestId);
    return false;
  }
  card.remove();
  elicitMeta.delete(requestId);
  syncAgentDock();

  if (meta) {
    appendCardResultNote(meta.turnId, `表单询问「${meta.message}」：${ELICIT_SETTLED[action]}`, action !== 'accept');
  }
  return true;
}

function appendCardResultNote(turnId: string, text: string, declined: boolean): void {
  const dom = getDom();
  const bubble = dom && turnId ? bubbleOf(turnId, dom.messages) : null;
  if (!bubble) {
    return;
  }
  const note = mk('div', `gate-note agent-card-note${declined ? ' declined' : ''}`);
  note.appendChild(mk('span', 'gate-note-icon', declined ? '⊘' : '✓'));
  note.appendChild(mk('span', 'gate-note-text', text));
  bubble.insertBefore(note, bubble.querySelector('.agent-notices, .agent-usage, .agent-error, .ctx, .msg-actions'));
}

// ---------------------------------------------------------------- 发送与装配

function sendAgentMessage(dom: AgentDom): void {
  if (isAgentBusy() || !hasWorkspace() || !agentStore.agentSession) {
    return;
  }
  const text = dom.input.value;
  if (!text.trim()) {
    toast('请先输入内容。', true);
    dom.input.focus();
    return;
  }
  vscode.postMessage({
    type: 'agentSend',
    text,
    attachments: agentStore.agentAttachments,
    sessionId: agentStore.agentSession.id,
  });
  dom.input.value = '';
  agentStore.agentAttachments = [];
  closeAgentCommands();
  renderAgentChips();
  scrollAgentToBottom(true);
}

export function installAgentPage(): void {
  const dom = getDom();
  if (!dom) {
    return;
  }

  dom.messages.addEventListener('scroll', () => {
    agentFollow = isAgentAtBottom(dom.messages);
  });

  dom.sessionSelect.addEventListener('change', () => {
    const id = dom.sessionSelect.value;
    if (id && id !== agentStore.agentSession?.id) {
      vscode.postMessage({ type: 'openSession', id });
    }
  });

  dom.sessionMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const sid = agentStore.agentSession?.id;
    if (!sid) {
      return;
    }
    toggleButtonMenu(dom.sessionMenuBtn, [
      { label: '重命名会话', run: () => vscode.postMessage({ type: 'renameSession', id: sid }) },
      { label: '删除会话', danger: true, run: () => vscode.postMessage({ type: 'deleteSession', id: sid }) },
    ]);
  });

  dom.newSessionBtn.addEventListener('click', () => {
    if (!hasWorkspace()) {
      return;
    }
    toggleNewAgentMenu(dom.newSessionBtn);
  });

  dom.sendBtn.addEventListener('click', () => sendAgentMessage(dom));
  dom.stopBtn.addEventListener('click', () =>
    vscode.postMessage({
      type: 'agentStop',
      ...(agentStore.agentSession?.id ? { sessionId: agentStore.agentSession.id } : {}),
    })
  );
  dom.atBtn.addEventListener('click', () => vscode.postMessage({ type: 'pickAttachment', target: 'agent' }));
  dom.selBtn.addEventListener('click', () => {
    const selection = querySelection();
    vscode.postMessage(
      selection
        ? { type: 'addSelection', selection, target: 'agent' }
        : { type: 'addSelection', target: 'agent' }
    );
  });
  dom.cmdBtn.addEventListener('click', () => toggleAgentCommands(dom));

  dom.input.addEventListener('input', () => {
    syncAgentCommandPalette(dom);
  });

  // 批注面板「交给 Agent」（editor/annotationsPanel.ts）：切到这一页，把那句指令接在输入框里已有的字后面。不替作者发。
  window.addEventListener('nf-agent-prefill', (e) => {
    e.detail.handled = true;
    revealTab('agent');
    const before = dom.input.value.replace(/\s+$/, '');
    dom.input.value = before ? `${before}\n${e.detail.text}` : e.detail.text;
    dom.input.dispatchEvent(new Event('input', { bubbles: true }));
    if (!dom.input.disabled) {
      dom.input.focus();
      dom.input.setSelectionRange(dom.input.value.length, dom.input.value.length);
    }
    toast(dom.input.disabled ? '指令已填进 Agent 页的输入框；先选一个 agent 再发。' : '指令已填进 Agent 页的输入框，看一眼再发。');
  });

  dom.input.addEventListener('keydown', (e) => {
    if (cmdPanel && handleAgentCommandKey(dom, e)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendAgentMessage(dom);
      return;
    }
    if (e.key === '@') {
      e.preventDefault();
      vscode.postMessage({ type: 'pickAttachment', target: 'agent' });
    }
  });

  renderAgentSession(null);
}
