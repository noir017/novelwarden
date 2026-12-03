/**
 * 设置页「托管 Agent」一节：
 * - 已探测的 harness 列表（状态、版本、命令行、不可用原因、安装提示、刷新按钮）
 * - 内置几家的命令行覆盖（command / args / env）
 * - 自定义 agent 的增删改（id / name / command / args / env / selfLocked）
 * - 额外 MCP 服务（http / stdio 两种形状）
 * - 运行参数（startTimeoutMs / idleMinutes / maxLive）
 */
import { clear, el as mk, maybeById } from '../../../media/src/dom';
import { vscode } from '../../../media/src/view/store';
import { touch } from '../../../media/src/view/settings/draft';
import type { AgentMcpServer } from '../core/types';
import type { AgentsSettings } from '../config';
import { stateAgents } from './state';

function defaultAgentsSettings(): AgentsSettings {
  return {
    overrides: {},
    custom: [],
    startTimeoutMs: 60000,
    idleMinutes: 15,
    maxLive: 3,
    extraMcpServers: [],
  };
}

const draft: { agents: AgentsSettings; hasAgents: boolean } = {
  agents: defaultAgentsSettings(),
  hasAgents: false,
};

export function hasAgentsSettingsDraft(): boolean {
  return draft.hasAgents;
}

export function setHasAgentsSettingsDraft(value: boolean): void {
  draft.hasAgents = value;
}

function touchAgents(): void {
  draft.hasAgents = true;
  touch();
}

const BUILTIN_HARNESS_IDS = ['claude', 'codex', 'gemini', 'opencode', 'agy'] as const;

const SELF_LOCKED_LABEL = '勾上表示你已在它自己的配置里关掉原生写盘与执行；未勾上仍可使用，但界面会标「不受控」';

/** 前端编辑态里保存自定义 agent 远程 meta 文本框的原始 JSON 字符串（避免打字中途被清空）。 */
const metaDraftText = new WeakMap<object, string>();

const AGENT_NUMERIC_FIELDS = {
  startTimeoutMs: 'setAgentStartTimeoutMs',
  idleMinutes: 'setAgentIdleMinutes',
  maxLive: 'setAgentMaxLive',
} as const;

type AgentNumericField = keyof typeof AGENT_NUMERIC_FIELDS;

// ---------------------------------------------------------------- 解析与序列化

function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function formatLines(items?: string[]): string {
  return (items ?? []).join('\n');
}

function parseEnvRecord(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const idx = trimmed.indexOf('=');
    if (idx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function formatEnvRecord(env?: Record<string, string>): string {
  if (!env) {
    return '';
  }
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseNameValuePairs(text: string, sep: '=' | ':'): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    let idx = trimmed.indexOf(sep);
    if (idx <= 0 && sep === ':') {
      idx = trimmed.indexOf('=');
    }
    if (idx <= 0) {
      continue;
    }
    const name = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (name) {
      out.push({ name, value });
    }
  }
  return out;
}

function formatNameValuePairs(items: { name: string; value: string }[], sep: '=' | ':'): string {
  return items.map((i) => `${i.name}${sep === ':' ? ': ' : '='}${i.value}`).join('\n');
}

// ---------------------------------------------------------------- 安装与渲染

export function installAgentsSettings(): void {
  maybeById<HTMLButtonElement>('refreshAgentsBtn')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'refreshAgents' });
  });
  maybeById<HTMLButtonElement>('addCustomAgentBtn')?.addEventListener('click', () => {
    draft.agents.custom.push({
      id: '',
      name: '',
      command: '',
      args: [],
      env: {},
      selfLocked: false,
    });
    touchAgents();
    renderCustomAgents();
  });
  maybeById<HTMLButtonElement>('addAgentMcpBtn')?.addEventListener('click', () => {
    draft.agents.extraMcpServers.push({
      type: 'http',
      name: '',
      url: '',
      headers: [],
    });
    touchAgents();
    renderExtraMcp();
  });

  for (const [key, id] of Object.entries(AGENT_NUMERIC_FIELDS) as [AgentNumericField, string][]) {
    const input = maybeById<HTMLInputElement>(id);
    if (!input) {
      continue;
    }
    input.addEventListener('input', () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) {
        draft.agents[key] = n;
      }
      touchAgents();
    });
  }

  renderAgentHarnessList();
  renderAgentsSettings(defaultAgentsSettings());
}

/** 根据后端推来的 SettingsPayload.agents 刷新托管 Agent 设置表单。 */
export function renderAgentsSettings(agents?: AgentsSettings): void {
  const src = agents ?? defaultAgentsSettings();
  draft.agents = {
    overrides: JSON.parse(JSON.stringify(src.overrides || {})),
    custom: JSON.parse(JSON.stringify(src.custom || [])),
    startTimeoutMs: src.startTimeoutMs ?? 60000,
    idleMinutes: src.idleMinutes ?? 15,
    maxLive: src.maxLive ?? 3,
    extraMcpServers: JSON.parse(JSON.stringify(src.extraMcpServers || [])),
  };

  for (const [key, id] of Object.entries(AGENT_NUMERIC_FIELDS) as [AgentNumericField, string][]) {
    const input = maybeById<HTMLInputElement>(id);
    if (input) {
      input.value = String(draft.agents[key]);
    }
  }

  renderAgentHarnessList();
  renderOverrides();
  renderCustomAgents();
  renderExtraMcp();
}

/** 渲染已探测的托管 Agent 状态列表（随 ViewState.agents 更新，不覆盖用户未保存编辑）。 */
export function renderAgentHarnessList(): void {
  const box = maybeById('agentHarnessList');
  if (!box) {
    return;
  }
  clear(box);
  const agents = stateAgents();
  if (agents.length === 0) {
    box.appendChild(mk('div', 'hint', '当前未探测到托管 Agent，或此环境未启用托管 Agent。'));
    return;
  }
  for (const h of agents) {
    const card = mk('div', 'skill-card agent-harness-card');
    card.dataset.harnessId = h.id;

    const head = mk('div', 'skill-head');
    head.appendChild(mk('span', 'skill-name', h.name));
    head.appendChild(mk('span', 'meta', h.id));
    if (h.version) {
      head.appendChild(mk('span', 'skill-tag', h.version));
    }
    if (h.custom) {
      head.appendChild(mk('span', 'skill-tag', '自定义'));
    }
    head.appendChild(
      mk('span', `skill-tag ${h.available ? 'ok' : 'bad'}`, h.available ? '可用' : '不可用')
    );
    if (h.available && h.uncontrolled) {
      const unc = mk('span', 'skill-tag warn', '不受控');
      if (h.uncontrolledReason) {
        unc.title = h.uncontrolledReason;
      }
      head.appendChild(unc);
    }
    card.appendChild(head);

    if (h.commandLine) {
      const cmdRow = mk('div', 'skill-meta agent-harness-cmd');
      cmdRow.appendChild(mk('code', undefined, h.commandLine));
      card.appendChild(cmdRow);
    }
    if (!h.available && h.reason) {
      card.appendChild(mk('div', 'skill-error agent-harness-reason', h.reason));
    }
    if (h.available && h.uncontrolled && h.uncontrolledReason) {
      card.appendChild(mk('div', 'hint agent-harness-uncontrolled', h.uncontrolledReason));
    }
    if (h.installHint) {
      card.appendChild(mk('div', 'hint agent-harness-hint', h.installHint));
    }
    box.appendChild(card);
  }
}

function renderOverrides(): void {
  const box = maybeById('agentOverridesList');
  if (!box) {
    return;
  }
  clear(box);

  const customIds = new Set(draft.agents.custom.map((c) => c.id));
  const ids = new Set<string>(BUILTIN_HARNESS_IDS);
  for (const h of stateAgents()) {
    if (!h.custom) {
      ids.add(h.id);
    }
  }
  for (const key of Object.keys(draft.agents.overrides)) {
    if (!customIds.has(key)) {
      ids.add(key);
    }
  }

  for (const id of ids) {
    const existing = draft.agents.overrides[id];
    const hasValue = Boolean(
      existing &&
        (existing.command ||
          (existing.args && existing.args.length > 0) ||
          (existing.env && Object.keys(existing.env).length > 0))
    );
    const harnessName = stateAgents().find((h) => h.id === id)?.name ?? id;

    const det = mk('details', 'agent-override-card');
    det.dataset.overrideId = id;
    det.open = hasValue;

    const sum = mk('summary', 'agent-override-head');
    sum.appendChild(mk('span', 'skill-name', harnessName));
    sum.appendChild(mk('span', 'meta', id));
    if (hasValue) {
      sum.appendChild(mk('span', 'skill-tag ok', '已覆盖'));
    }
    det.appendChild(sum);

    const body = mk('div', 'agent-override-body');
    const cmdInput = mk('input');
    cmdInput.type = 'text';
    cmdInput.dataset.overrideField = 'command';
    cmdInput.placeholder = '留空使用默认命令';
    cmdInput.value = existing?.command ?? '';

    const argsInput = mk('textarea');
    argsInput.rows = 2;
    argsInput.dataset.overrideField = 'args';
    argsInput.placeholder = '每行一个参数（留空使用默认参数）';
    argsInput.value = formatLines(existing?.args);

    const envInput = mk('textarea');
    envInput.rows = 2;
    envInput.dataset.overrideField = 'env';
    envInput.placeholder = '每行一项，格式 KEY=VALUE';
    envInput.value = formatEnvRecord(existing?.env);

    const sync = () => {
      const command = cmdInput.value.trim();
      const args = parseLines(argsInput.value);
      const env = parseEnvRecord(envInput.value);
      const entry: { command?: string; args?: string[]; env?: Record<string, string> } = {};
      if (command) entry.command = command;
      if (args.length > 0) entry.args = args;
      if (Object.keys(env).length > 0) entry.env = env;
      if (Object.keys(entry).length > 0) {
        draft.agents.overrides[id] = entry;
      } else {
        delete draft.agents.overrides[id];
      }
      touchAgents();
    };

    cmdInput.addEventListener('input', sync);
    argsInput.addEventListener('input', sync);
    envInput.addEventListener('input', sync);

    body.appendChild(labeledField('命令', cmdInput));
    body.appendChild(labeledField('参数（每行一个）', argsInput));
    body.appendChild(labeledField('环境变量（KEY=VALUE）', envInput));
    det.appendChild(body);
    box.appendChild(det);
  }
}

function renderCustomAgents(): void {
  const box = maybeById('agentCustomList');
  if (!box) {
    return;
  }
  clear(box);

  if (draft.agents.custom.length === 0) {
    box.appendChild(mk('div', 'hint', '还没有自定义 Agent。'));
    return;
  }

  draft.agents.custom.forEach((item, idx) => {
    const card = mk('div', 'provider-block agent-custom-card');
    card.dataset.customIndex = String(idx);

    const head = mk('div', 'provider-head');
    head.appendChild(mk('span', 'provider-title', item.name || item.id || `自定义 Agent #${idx + 1}`));
    const del = mk('button', 'link danger', '删除');
    del.type = 'button';
    del.addEventListener('click', () => {
      draft.agents.custom.splice(idx, 1);
      touchAgents();
      renderCustomAgents();
    });
    head.appendChild(del);
    card.appendChild(head);

    const grid = mk('div', 'grid');

    const idInput = mk('input');
    idInput.type = 'text';
    idInput.dataset.customField = 'id';
    idInput.placeholder = '如 my-agent';
    idInput.value = item.id;
    idInput.addEventListener('input', () => {
      item.id = idInput.value.trim();
      touchAgents();
    });
    grid.appendChild(labeledField('ID', idInput));

    const nameInput = mk('input');
    nameInput.type = 'text';
    nameInput.dataset.customField = 'name';
    nameInput.placeholder = '展示名称';
    nameInput.value = item.name;
    nameInput.addEventListener('input', () => {
      item.name = nameInput.value.trim();
      touchAgents();
    });
    grid.appendChild(labeledField('名称', nameInput));

    const isConnect = Boolean(item.connect);
    const modeSelect = mk('select');
    modeSelect.dataset.customField = 'transport';
    for (const [val, label] of [
      ['command', '本地命令'],
      ['connect', '远程 TCP'],
    ] as const) {
      const opt = mk('option', undefined, label);
      opt.value = val;
      modeSelect.appendChild(opt);
    }
    modeSelect.value = isConnect ? 'connect' : 'command';
    modeSelect.addEventListener('change', () => {
      if (modeSelect.value === 'connect') {
        item.connect = item.connect ?? { url: '' };
        delete item.command;
        delete item.args;
        delete item.env;
      } else {
        delete item.connect;
        item.command = item.command ?? '';
        item.args = item.args ?? [];
        item.env = item.env ?? {};
      }
      touchAgents();
      renderCustomAgents();
    });
    grid.appendChild(labeledField('连接方式', modeSelect));

    const toolsSelect = mk('select');
    toolsSelect.dataset.customField = 'toolsVia';
    for (const [val, label] of [
      ['acp', 'ACP 注入'],
      ['external', '外部连接器'],
    ] as const) {
      const opt = mk('option', undefined, label);
      opt.value = val;
      toolsSelect.appendChild(opt);
    }
    toolsSelect.value = item.toolsVia === 'external' ? 'external' : 'acp';
    toolsSelect.addEventListener('change', () => {
      if (toolsSelect.value === 'external') {
        item.toolsVia = 'external';
      } else {
        delete item.toolsVia;
      }
      touchAgents();
    });
    grid.appendChild(labeledField('工具来源', toolsSelect));
    card.appendChild(grid);

    if (isConnect && item.connect) {
      const conn = item.connect;
      const urlInput = mk('input');
      urlInput.type = 'text';
      urlInput.dataset.customField = 'connectUrl';
      urlInput.placeholder = 'tcp://host:port';
      urlInput.value = conn.url;
      urlInput.addEventListener('input', () => {
        conn.url = urlInput.value.trim();
        touchAgents();
      });
      card.appendChild(labeledField('远程地址', urlInput));

      const tokGrid = mk('div', 'grid');
      const tokenFileInput = mk('input');
      tokenFileInput.type = 'text';
      tokenFileInput.dataset.customField = 'tokenFile';
      tokenFileInput.placeholder = '可选：令牌文件路径';
      tokenFileInput.value = conn.tokenFile ?? '';
      tokenFileInput.addEventListener('input', () => {
        const v = tokenFileInput.value.trim();
        if (v) conn.tokenFile = v;
        else delete conn.tokenFile;
        touchAgents();
      });
      tokGrid.appendChild(labeledField('令牌文件', tokenFileInput));

      const tokenEnvInput = mk('input');
      tokenEnvInput.type = 'text';
      tokenEnvInput.dataset.customField = 'tokenEnv';
      tokenEnvInput.placeholder = '可选：令牌环境变量名';
      tokenEnvInput.value = conn.tokenEnv ?? '';
      tokenEnvInput.addEventListener('input', () => {
        const v = tokenEnvInput.value.trim();
        if (v) conn.tokenEnv = v;
        else delete conn.tokenEnv;
        touchAgents();
      });
      tokGrid.appendChild(labeledField('令牌环境变量', tokenEnvInput));

      const tokenPathInput = mk('input');
      tokenPathInput.type = 'text';
      tokenPathInput.dataset.customField = 'tokenMetaPath';
      tokenPathInput.placeholder = '缺省 auth.token';
      tokenPathInput.value = conn.tokenMetaPath ?? '';
      tokenPathInput.addEventListener('input', () => {
        const v = tokenPathInput.value.trim();
        if (v) conn.tokenMetaPath = v;
        else delete conn.tokenMetaPath;
        touchAgents();
      });
      tokGrid.appendChild(labeledField('令牌写入路径', tokenPathInput));
      card.appendChild(tokGrid);

      const metaInput = mk('textarea');
      metaInput.rows = 3;
      metaInput.dataset.customField = 'connectMeta';
      metaInput.placeholder = '可选：initialize _meta 附加 JSON 对象';
      metaInput.value =
        metaDraftText.get(item) ?? (conn.meta ? JSON.stringify(conn.meta, null, 2) : '');
      metaInput.addEventListener('input', () => {
        const raw = metaInput.value;
        metaDraftText.set(item, raw);
        const trimmed = raw.trim();
        if (!trimmed) {
          delete conn.meta;
        } else {
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              conn.meta = parsed as Record<string, unknown>;
            }
          } catch {
            /* 保存时由 validateAgentsSettings 提示 */
          }
        }
        touchAgents();
      });
      card.appendChild(labeledField('握手元数据（JSON）', metaInput));
    } else {
      const cmdInput = mk('input');
      cmdInput.type = 'text';
      cmdInput.dataset.customField = 'command';
      cmdInput.placeholder = '可执行命令或路径';
      cmdInput.value = item.command ?? '';
      cmdInput.addEventListener('input', () => {
        item.command = cmdInput.value.trim();
        touchAgents();
      });
      card.appendChild(labeledField('命令', cmdInput));

      const argsInput = mk('textarea');
      argsInput.rows = 2;
      argsInput.dataset.customField = 'args';
      argsInput.placeholder = '每行一个参数';
      argsInput.value = formatLines(item.args);
      argsInput.addEventListener('input', () => {
        item.args = parseLines(argsInput.value);
        touchAgents();
      });
      card.appendChild(labeledField('参数（每行一个）', argsInput));

      const envInput = mk('textarea');
      envInput.rows = 2;
      envInput.dataset.customField = 'env';
      envInput.placeholder = '每行一项，格式 KEY=VALUE';
      envInput.value = formatEnvRecord(item.env);
      envInput.addEventListener('input', () => {
        item.env = parseEnvRecord(envInput.value);
        touchAgents();
      });
      card.appendChild(labeledField('环境变量（KEY=VALUE）', envInput));
    }

    const lockRow = mk('label', 'agent-self-locked');
    const lockChk = mk('input');
    lockChk.type = 'checkbox';
    lockChk.dataset.customField = 'selfLocked';
    lockChk.checked = item.selfLocked === true;
    lockChk.addEventListener('change', () => {
      item.selfLocked = lockChk.checked;
      touchAgents();
    });
    lockRow.appendChild(lockChk);
    lockRow.appendChild(mk('span', undefined, SELF_LOCKED_LABEL));
    card.appendChild(lockRow);

    box.appendChild(card);
  });
}

function renderExtraMcp(): void {
  const box = maybeById('agentMcpList');
  if (!box) {
    return;
  }
  clear(box);

  if (draft.agents.extraMcpServers.length === 0) {
    box.appendChild(mk('div', 'hint', '还没有配置额外 MCP 服务。'));
    return;
  }

  draft.agents.extraMcpServers.forEach((srv, idx) => {
    const card = mk('div', 'provider-block agent-mcp-card');
    card.dataset.mcpIndex = String(idx);
    card.dataset.mcpType = srv.type;

    const head = mk('div', 'provider-head');
    head.appendChild(mk('span', 'provider-title', srv.name || `MCP 服务 #${idx + 1}`));
    const del = mk('button', 'link danger', '删除');
    del.type = 'button';
    del.addEventListener('click', () => {
      draft.agents.extraMcpServers.splice(idx, 1);
      touchAgents();
      renderExtraMcp();
    });
    head.appendChild(del);
    card.appendChild(head);

    const grid = mk('div', 'grid');

    const typeSelect = mk('select');
    typeSelect.dataset.mcpField = 'type';
    for (const kind of ['http', 'stdio'] as const) {
      const opt = mk('option', undefined, kind === 'http' ? 'HTTP' : 'stdio');
      opt.value = kind;
      typeSelect.appendChild(opt);
    }
    typeSelect.value = srv.type;
    typeSelect.addEventListener('change', () => {
      const next: AgentMcpServer =
        typeSelect.value === 'stdio'
          ? { type: 'stdio', name: srv.name, command: '', args: [], env: [] }
          : { type: 'http', name: srv.name, url: '', headers: [] };
      draft.agents.extraMcpServers[idx] = next;
      touchAgents();
      renderExtraMcp();
    });
    grid.appendChild(labeledField('类型', typeSelect));

    const nameInput = mk('input');
    nameInput.type = 'text';
    nameInput.dataset.mcpField = 'name';
    nameInput.placeholder = '服务名称（不可为 novelwarden-project）';
    nameInput.value = srv.name;
    nameInput.addEventListener('input', () => {
      srv.name = nameInput.value.trim();
      touchAgents();
    });
    grid.appendChild(labeledField('名称', nameInput));
    card.appendChild(grid);

    if (srv.type === 'http') {
      const urlInput = mk('input');
      urlInput.type = 'url';
      urlInput.dataset.mcpField = 'url';
      urlInput.placeholder = 'http://127.0.0.1:8080/mcp';
      urlInput.value = srv.url;
      urlInput.addEventListener('input', () => {
        srv.url = urlInput.value.trim();
        touchAgents();
      });
      card.appendChild(labeledField('地址（URL）', urlInput));

      const headersInput = mk('textarea');
      headersInput.rows = 2;
      headersInput.dataset.mcpField = 'headers';
      headersInput.placeholder = '每行一项，格式 Header-Name: Value';
      headersInput.value = formatNameValuePairs(srv.headers, ':');
      headersInput.addEventListener('input', () => {
        srv.headers = parseNameValuePairs(headersInput.value, ':');
        touchAgents();
      });
      card.appendChild(labeledField('请求头（Name: Value）', headersInput));
    } else {
      const cmdInput = mk('input');
      cmdInput.type = 'text';
      cmdInput.dataset.mcpField = 'command';
      cmdInput.placeholder = '可执行命令';
      cmdInput.value = srv.command;
      cmdInput.addEventListener('input', () => {
        srv.command = cmdInput.value.trim();
        touchAgents();
      });
      card.appendChild(labeledField('命令', cmdInput));

      const argsInput = mk('textarea');
      argsInput.rows = 2;
      argsInput.dataset.mcpField = 'args';
      argsInput.placeholder = '每行一个参数';
      argsInput.value = formatLines(srv.args);
      argsInput.addEventListener('input', () => {
        srv.args = parseLines(argsInput.value);
        touchAgents();
      });
      card.appendChild(labeledField('参数（每行一个）', argsInput));

      const envInput = mk('textarea');
      envInput.rows = 2;
      envInput.dataset.mcpField = 'env';
      envInput.placeholder = '每行一项，格式 KEY=VALUE';
      envInput.value = formatNameValuePairs(srv.env, '=');
      envInput.addEventListener('input', () => {
        srv.env = parseNameValuePairs(envInput.value, '=');
        touchAgents();
      });
      card.appendChild(labeledField('环境变量（KEY=VALUE）', envInput));
    }

    box.appendChild(card);
  });
}

function labeledField(label: string, control: HTMLElement): HTMLElement {
  const wrap = mk('label', 'field');
  wrap.appendChild(mk('span', undefined, label));
  wrap.appendChild(control);
  return wrap;
}

// ---------------------------------------------------------------- 校验与读取

export function validateAgentsSettings(agents: AgentsSettings): string {
  const ids = new Set<string>();
  for (let i = 0; i < agents.custom.length; i += 1) {
    const item = agents.custom[i];
    const id = item.id.trim();
    if (!id) {
      return '自定义 Agent 的 ID 不能为空。';
    }
    if (ids.has(id)) {
      return `自定义 Agent 的 ID「${id}」重复了。`;
    }
    ids.add(id);
    if (item.connect) {
      if (!item.connect.url.trim()) {
        return `自定义 Agent「${id}」的远程地址不能为空。`;
      }
      const rawItem = draft.agents.custom[i];
      const rawMeta = rawItem ? metaDraftText.get(rawItem) : undefined;
      if (rawMeta !== undefined && rawMeta.trim()) {
        try {
          const parsed = JSON.parse(rawMeta.trim());
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return `自定义 Agent「${id}」的握手元数据必须是 JSON 对象。`;
          }
        } catch {
          return `自定义 Agent「${id}」的握手元数据不是合法的 JSON。`;
        }
      }
    } else if (!(item.command ?? '').trim()) {
      return `自定义 Agent「${id}」的命令不能为空。`;
    }
  }
  for (const srv of agents.extraMcpServers) {
    const name = srv.name.trim();
    if (!name) {
      return '额外 MCP 服务的名称不能为空。';
    }
    if (name === 'novelwarden-project') {
      return '额外 MCP 服务名称不能使用保留名 novelwarden-project。';
    }
    if (srv.type === 'http' && !srv.url.trim()) {
      return `MCP 服务「${name}」的地址不能为空。`;
    }
    if (srv.type === 'stdio' && !srv.command.trim()) {
      return `MCP 服务「${name}」的命令不能为空。`;
    }
  }
  return '';
}

export function collectAgentsSettings(): AgentsSettings {
  const startTimeoutMs = Number(maybeById<HTMLInputElement>('setAgentStartTimeoutMs')?.value ?? draft.agents.startTimeoutMs);
  const idleMinutes = Number(maybeById<HTMLInputElement>('setAgentIdleMinutes')?.value ?? draft.agents.idleMinutes);
  const maxLive = Number(maybeById<HTMLInputElement>('setAgentMaxLive')?.value ?? draft.agents.maxLive);
  return {
    overrides: JSON.parse(JSON.stringify(draft.agents.overrides)),
    custom: draft.agents.custom.map((c) => {
      const id = c.id.trim();
      const name = c.name.trim() || id;
      const toolsVia = c.toolsVia === 'external' ? ('external' as const) : undefined;
      if (c.connect) {
        const conn = c.connect;
        return {
          id,
          name,
          connect: {
            url: conn.url.trim(),
            ...(conn.tokenFile?.trim() ? { tokenFile: conn.tokenFile.trim() } : {}),
            ...(conn.tokenEnv?.trim() ? { tokenEnv: conn.tokenEnv.trim() } : {}),
            ...(conn.tokenMetaPath?.trim() ? { tokenMetaPath: conn.tokenMetaPath.trim() } : {}),
            ...(conn.meta ? { meta: JSON.parse(JSON.stringify(conn.meta)) } : {}),
          },
          selfLocked: c.selfLocked === true,
          ...(toolsVia ? { toolsVia } : {}),
        };
      }
      return {
        id,
        name,
        command: (c.command ?? '').trim(),
        args: [...(c.args ?? [])],
        env: { ...(c.env ?? {}) },
        selfLocked: c.selfLocked === true,
        ...(toolsVia ? { toolsVia } : {}),
      };
    }),
    extraMcpServers: JSON.parse(JSON.stringify(draft.agents.extraMcpServers)),
    startTimeoutMs: Number.isFinite(startTimeoutMs) ? startTimeoutMs : 60000,
    idleMinutes: Number.isFinite(idleMinutes) ? idleMinutes : 15,
    maxLive: Number.isFinite(maxLive) ? maxLive : 3,
  };
}
