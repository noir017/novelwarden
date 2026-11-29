/**
 * 托管 ACP agent 的对话页 UI：
 * - 新建会话选择器（ViewState.agents 非空时弹出「普通会话」+ 各托管 agent，不可用的置灰并给原因与安装提示）
 * - 托管会话头部状态栏（名称、阶段、用量、关闭进程）与输入区动态选项（按 category 排序）
 * - 待答卡片：权限询问卡（agentPermission）与扁平 JSON Schema 表单卡（agentElicitation），挂在 #gateDock
 */
import { clear, el as mk, setHidden, spacer } from '../dom';
import type {
  AgentElicitationCard,
  AgentOption,
  AgentPermissionCard,
  AgentSessionPhase,
  AgentSessionStateView,
  AgentTurnUsage,
} from '../protocol';
import { syncCommandsAvailability } from './commands';
import { clearPendingCommand } from './composer';
import { fmt } from './format';
import { syncDock } from './gate';
import { placeAtPoint, visibleArea } from './menuPlace';
import { bubbleOf, scrollToBottom } from './messages';
import { el } from './refs';
import { showSettingsCategory } from './settings';
import { syncBusyUI } from './state';
import { agentDisplayName, hasWorkspace, isAgentSession, store, vscode } from './store';
import { showTab } from './tabs';
import { syncWorkbenchVisibility } from './workbench';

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

function latestSessionUsage(): AgentTurnUsage | undefined {
  for (let i = store.session.turns.length - 1; i >= 0; i -= 1) {
    const u = store.session.turns[i].agentUsage;
    if (u) {
      return u;
    }
  }
  return liveUsageSessionId === store.session.id ? liveUsage : undefined;
}

/** 当前会话正在流式更新的用量（还没写进 session.turns 时用于在头部回显）。 */
let liveUsage: AgentTurnUsage | undefined;
let liveUsageSessionId: string | null = null;

export function updateHeaderAgentUsage(usage: AgentTurnUsage): void {
  liveUsage = usage;
  liveUsageSessionId = store.session.id || null;
  if (isAgentSession()) {
    renderAgentBar();
    renderAgentMeta();
  }
}

// ---------------------------------------------------------------- 运行态与头部/选项

export function applyAgentState(state: AgentSessionStateView | null): void {
  if (state && store.session.id && state.sessionId !== store.session.id && store.session.agent) {
    // 忽略过期会话推来的状态
    return;
  }
  store.agentState = state;
  syncAgentChrome();
  syncPendingAgentCards(state);
  syncBusyUI();
  syncCommandsAvailability();
}

/** 会话切换或 ViewState 刷新后同步托管会话的头部、输入框控件与用量条。 */
export function syncAgentChrome(): void {
  const active = isAgentSession();
  const pane = document.getElementById('pane-chat');
  pane?.classList.toggle('is-agent-session', active);

  setHidden(el.agentBar, !active);
  setHidden(el.agentOptions, !active);
  setHidden(el.modelSelect, active);
  setHidden(el.thinkSelect, active);
  setHidden(el.targetSelect, active);
  syncWorkbenchVisibility();

  if (!active) {
    liveUsage = undefined;
    liveUsageSessionId = null;
    clearAgentCards();
    return;
  }

  if (liveUsageSessionId && liveUsageSessionId !== store.session.id) {
    liveUsage = undefined;
    liveUsageSessionId = null;
  }
  clearPendingCommand();
  renderAgentBar();
  renderAgentOptions();
  renderAgentMeta();
}

function renderAgentBar(): void {
  clear(el.agentBar);
  if (!isAgentSession()) {
    return;
  }
  const phase: AgentSessionPhase = store.agentState?.phase ?? 'closed';
  const name = agentDisplayName();

  const left = mk('div', 'agent-bar-info');
  left.appendChild(mk('span', 'agent-bar-name', name));
  const badge = mk('span', `agent-phase phase-${phase}`, PHASE_LABEL[phase]);
  badge.dataset.phase = phase;
  left.appendChild(badge);

  const usageText = formatAgentUsage(latestSessionUsage());
  if (usageText) {
    left.appendChild(mk('span', 'agent-bar-usage', usageText));
  }
  el.agentBar.appendChild(left);

  if (phase !== 'closed') {
    const closeBtn = mk('button', 'secondary small agent-close-btn', '关闭进程');
    closeBtn.type = 'button';
    closeBtn.title = '关闭当前托管 Agent 的后台进程并回收授权令牌';
    closeBtn.addEventListener('click', () => {
      vscode.postMessage({
        type: 'closeAgentSession',
        ...(store.session.id ? { sessionId: store.session.id } : {}),
      });
    });
    el.agentBar.appendChild(closeBtn);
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

function renderAgentOptions(): void {
  clear(el.agentOptions);
  const options = sortOptions(store.agentState?.options ?? []);
  if (options.length === 0) {
    setHidden(el.agentOptions, true);
    return;
  }
  setHidden(el.agentOptions, false);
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
      vscode.postMessage({ type: 'setAgentOption', optionId: opt.id, value: select.value });
    });
    el.agentOptions.appendChild(select);
  }
}

export function renderAgentMeta(): void {
  if (!isAgentSession()) {
    return;
  }
  const phase: AgentSessionPhase = store.agentState?.phase ?? 'closed';
  const usageText = formatAgentUsage(latestSessionUsage());
  const parts = [`托管 Agent：${agentDisplayName()}`, PHASE_LABEL[phase]];
  if (usageText) {
    parts.push(usageText);
  }
  el.providerMeta.textContent = parts.join(' · ');
  el.providerMeta.classList.remove('warn');
}

// ---------------------------------------------------------------- 新建会话选择器

let newSessionMenu: HTMLElement | null = null;

export function closeNewSessionMenu(): void {
  if (!newSessionMenu) {
    return;
  }
  newSessionMenu.remove();
  newSessionMenu = null;
  document.removeEventListener('click', onNewSessionDocClick);
  document.removeEventListener('keydown', onNewSessionKeyDown);
}

function onNewSessionDocClick(e: MouseEvent): void {
  if (!newSessionMenu) {
    return;
  }
  const target = e.target as Node | null;
  if (target && (newSessionMenu.contains(target) || el.newSessionBtn.contains(target))) {
    return;
  }
  closeNewSessionMenu();
}

function onNewSessionKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    closeNewSessionMenu();
  }
}

function openAgentsSettings(): void {
  closeNewSessionMenu();
  showTab('settings');
  vscode.postMessage({ type: 'switchTab', tab: 'settings' });
  showSettingsCategory('agents');
}

/** 弹出新建会话选择器：普通会话 + ViewState.agents 里的托管 agent。 */
export function toggleNewSessionMenu(anchor: HTMLElement): void {
  if (newSessionMenu) {
    closeNewSessionMenu();
    return;
  }
  const agents = store.state?.agents ?? [];
  if (agents.length === 0) {
    vscode.postMessage({ type: 'newSession' });
    return;
  }

  const menu = mk('div', 'new-session-menu');
  menu.setAttribute('role', 'menu');

  const normalBtn = mk('button', 'new-session-item');
  normalBtn.type = 'button';
  normalBtn.dataset.newSession = 'normal';
  normalBtn.appendChild(mk('span', 'new-session-name', '普通会话'));
  normalBtn.appendChild(mk('span', 'new-session-desc', '单步创作与讨论'));
  normalBtn.addEventListener('click', () => {
    closeNewSessionMenu();
    vscode.postMessage({ type: 'newSession' });
  });
  menu.appendChild(normalBtn);

  menu.appendChild(mk('div', 'menu-sep'));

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
      btn.appendChild(head);
      btn.addEventListener('click', () => {
        closeNewSessionMenu();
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

  menu.appendChild(mk('div', 'menu-sep'));
  const foot = mk('button', 'new-session-item new-session-foot', '管理托管 Agent 设置…');
  foot.type = 'button';
  foot.addEventListener('click', openAgentsSettings);
  menu.appendChild(foot);

  menu.style.left = '0px';
  menu.style.top = '0px';
  document.body.appendChild(menu);
  newSessionMenu = menu;

  const rect = anchor.getBoundingClientRect();
  const place = placeAtPoint(rect.left, rect.bottom + 4, menu.offsetWidth, menu.offsetHeight, visibleArea());
  menu.style.left = `${place.left}px`;
  menu.style.top = `${place.top}px`;
  if (place.maxHeight !== undefined) {
    menu.style.maxHeight = `${place.maxHeight}px`;
  }

  setTimeout(() => {
    document.addEventListener('click', onNewSessionDocClick);
    document.addEventListener('keydown', onNewSessionKeyDown);
  }, 0);
}

// ---------------------------------------------------------------- 待答卡片：权限与表单

function clearAgentCards(): void {
  for (const node of el.gateDock.querySelectorAll('.agent-perm-card, .agent-elicit-card')) {
    node.remove();
  }
  syncDock();
}

function syncPendingAgentCards(state: AgentSessionStateView | null): void {
  if (!state) {
    clearAgentCards();
    return;
  }
  const permIds = new Set(state.pendingPermissions.map((p) => p.requestId));
  const elicitIds = new Set(state.pendingElicitations.map((e) => e.requestId));

  for (const node of el.gateDock.querySelectorAll<HTMLElement>('.agent-perm-card')) {
    if (!permIds.has(node.dataset.requestId ?? '')) {
      node.remove();
    }
  }
  for (const node of el.gateDock.querySelectorAll<HTMLElement>('.agent-elicit-card')) {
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
  syncDock();
}

/** 权限卡片信息缓存：用于 agentPermissionDone 到达时展示选项名。 */
const permMeta = new Map<string, { turnId: string; title: string; options: Map<string, string> }>();
const elicitMeta = new Map<string, { turnId: string; message: string }>();

export function showAgentPermission(card: AgentPermissionCard): void {
  if (el.gateDock.querySelector(`.agent-perm-card[data-request-id="${card.requestId}"]`)) {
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
    const isAllow = opt.kind === 'allow_once' || opt.kind === 'allow_always';
    const cls = opt.kind === 'allow_once' ? 'primary' : isAllow ? 'secondary' : 'secondary';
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
  el.gateDock.appendChild(box);
  syncDock();
  scrollToBottom();
}

export function settleAgentPermission(requestId: string, optionId?: string, cancelled?: boolean): boolean {
  const card = el.gateDock.querySelector<HTMLElement>(`.agent-perm-card[data-request-id="${requestId}"]`);
  const meta = permMeta.get(requestId);
  if (!card) {
    permMeta.delete(requestId);
    return false;
  }
  card.remove();
  permMeta.delete(requestId);
  syncDock();

  if (meta) {
    const label = cancelled || !optionId ? '已取消' : meta.options.get(optionId) ?? optionId;
    appendCardResultNote(meta.turnId, `权限请求「${meta.title}」：${label}`, Boolean(cancelled || !optionId));
  }
  return true;
}

// ---------------------------------------------------------------- Elicitation 扁平 JSON Schema 表单卡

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
  if (el.gateDock.querySelector(`.agent-elicit-card[data-request-id="${card.requestId}"]`)) {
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
  el.gateDock.appendChild(box);
  syncDock();
  scrollToBottom();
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
  const card = el.gateDock.querySelector<HTMLElement>(`.agent-elicit-card[data-request-id="${requestId}"]`);
  const meta = elicitMeta.get(requestId);
  if (!card) {
    elicitMeta.delete(requestId);
    return false;
  }
  card.remove();
  elicitMeta.delete(requestId);
  syncDock();

  if (meta) {
    appendCardResultNote(meta.turnId, `表单询问「${meta.message}」：${ELICIT_SETTLED[action]}`, action !== 'accept');
  }
  return true;
}

function appendCardResultNote(turnId: string, text: string, declined: boolean): void {
  const bubble = turnId ? bubbleOf(turnId) : null;
  if (!bubble) {
    return;
  }
  const note = mk('div', `gate-note agent-card-note${declined ? ' declined' : ''}`);
  note.appendChild(mk('span', 'gate-note-icon', declined ? '⊘' : '✓'));
  note.appendChild(mk('span', 'gate-note-text', text));
  bubble.insertBefore(note, bubble.querySelector('.agent-notices, .agent-usage, .agent-error, .ctx, .msg-actions'));
}
