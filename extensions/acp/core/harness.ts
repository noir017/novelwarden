/**
 * 各家托管 ACP agent 的配方：命令与参数、版本探测、安装提示、锁写盘策略、
 * 系统提示注入方式与本工程 MCP 工具归属判定（ownMcp）。
 */
import {
  PROJECT_MCP_NAME,
  type AgentConnectConfig,
  type AgentHarnessStatus,
  type AgentRuntimeConfig,
  type AgentToolsVia,
} from './types.js';
import { buildSafeEnv, DEFAULT_AGENT_ENV_PREFIXES, probeCommandVersion, resolveCommand } from './process.js';
import { parseTcpUrl } from './transport.js';

/** 传给 ownMcp 判定的最小工具快照（兼容 tool_call / tool_call_update / request_permission）。 */
export interface ToolProbe {
  name?: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  meta?: Record<string, unknown>;
}

export interface ResolvedHarness {
  id: string;
  name: string;
  custom: boolean;
  command: string;
  args: string[];
  env: Record<string, string>;
  /** 远程 TCP 连接配置（设置时走 socket 传输，不启本地子进程）。 */
  connect?: AgentConnectConfig;
  /** 获取本工程工具的方式（默认 'acp'；'external' 表示工具走外部连接器）。 */
  toolsVia: AgentToolsVia;
  versionArgs: string[];
  installHint?: string;
  loginHint: string;
  /** 若锁不住写盘或执行，填「不受控」原因；undefined 表示已锁住。 */
  uncontrolledReason?: string;
  /** true = 经 session/new _meta.systemPrompt 注入；false = 由运行时并进首轮 prompt 开头。 */
  supportsSystemPrompt: boolean;
  /** 拼进 session/new（以及 session/load）的 _meta。 */
  buildSessionMeta(systemAppend: string): Record<string, unknown> | undefined;
  /** 判断一次工具调用是否属于本工程注入的 novelwarden-project MCP。 */
  isOwnMcp(tool: ToolProbe): boolean;
}

/** Claude Code 原生写盘/执行/后台任务工具，以及可能指向其它实例的用户级 novelwarden MCP。 */
export const CLAUDE_DISALLOWED_TOOLS = [
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'KillShell',
  'BashOutput',
  'TaskStop',
  'mcp__novelwarden',
] as const;

interface BuiltinRecipe {
  id: string;
  name: string;
  command: string;
  args: string[];
  versionArgs: string[];
  installHint: string;
  loginHint: string;
  uncontrolledReason?: string;
  supportsSystemPrompt: boolean;
  extraEnv?: (baseEnv: Record<string, string | undefined>, overrideEnv?: Record<string, string>) => Record<string, string>;
  buildSessionMeta?: (systemAppend: string) => Record<string, unknown> | undefined;
  isOwnMcp: (tool: ToolProbe) => boolean;
}

const PROJECT_PREFIX_UNDERSCORE = PROJECT_MCP_NAME.replace(/-/g, '_');

/** 标题整个就是一个本工程工具名的几种写法（`mcp__服务__工具`、`服务_工具`、`服务:工具`、`工具 (服务)`）。 */
const OWN_TOOL_TITLE = new RegExp(
  `^(?:[\\w.:/-]*mcp__?(?:${PROJECT_MCP_NAME}|${PROJECT_PREFIX_UNDERSCORE})__?[\\w-]+|${PROJECT_MCP_NAME}[_:/][\\w-]+|[\\w-]+ \\(${PROJECT_MCP_NAME}\\))$`
);
/** 原生写盘与执行：标题多半就是命令、文件名，是模型（或它读到的网页、文件）写的字，不能当凭据。 */
const NATIVE_WRITE_KINDS = new Set(['edit', 'delete', 'move', 'execute']);

/**
 * 是不是本工程注入的 MCP 工具——是就自动放行，所以先认结构化字段（工具名、`_meta`、`rawInput` 里的服务名）。
 * 有的 agent 只在标题里给工具名：没说是写盘或执行、且整个标题就是一个工具名时才认，标题里夹着我们的名字不算。
 */
function matchesGenericOwnMcp(tool: ToolProbe): boolean {
  if (tool.title && !NATIVE_WRITE_KINDS.has(tool.kind ?? '') && OWN_TOOL_TITLE.test(tool.title)) {
    return true;
  }
  const candidates: string[] = [];
  if (typeof tool.name === 'string') candidates.push(tool.name);

  // 检查 _meta 里常见的 MCP 服务名字段。
  if (tool.meta) {
    const cc = tool.meta.claudeCode as Record<string, unknown> | undefined;
    if (cc && typeof cc === 'object') {
      const srv = cc.mcpServer as Record<string, unknown> | undefined;
      if (srv && srv.name === PROJECT_MCP_NAME) return true;
      if (typeof cc.toolName === 'string') candidates.push(cc.toolName);
    }
    if (tool.meta.mcpServer === PROJECT_MCP_NAME || tool.meta.serverName === PROJECT_MCP_NAME) {
      return true;
    }
  }

  // 检查 rawInput.ServerName（agy 的 call_mcp_tool 及类似代理格式）。
  if (tool.rawInput && typeof tool.rawInput === 'object' && !Array.isArray(tool.rawInput)) {
    const ri = tool.rawInput as Record<string, unknown>;
    if (ri.ServerName === PROJECT_MCP_NAME || ri.serverName === PROJECT_MCP_NAME || ri.server === PROJECT_MCP_NAME) {
      return true;
    }
  }

  for (const s of candidates) {
    if (
      s.startsWith(`mcp__${PROJECT_MCP_NAME}__`) ||
      s.startsWith(`mcp__${PROJECT_PREFIX_UNDERSCORE}__`) ||
      s.startsWith(`mcp_${PROJECT_MCP_NAME}_`) ||
      s.startsWith(`mcp_${PROJECT_PREFIX_UNDERSCORE}_`) ||
      s.startsWith(`${PROJECT_MCP_NAME}_`) ||
      s.startsWith(`${PROJECT_MCP_NAME}:`) ||
      s.startsWith(`${PROJECT_MCP_NAME}/`) ||
      s.includes(`mcp__${PROJECT_MCP_NAME}__`)
    ) {
      return true;
    }
  }
  return false;
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const BUILTINS: readonly BuiltinRecipe[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude-agent-acp',
    args: [],
    versionArgs: ['--version'],
    installHint: 'npm install -g @agentclientprotocol/claude-agent-acp',
    loginHint: '在终端执行 `claude /login` 完成登录，或配置 ANTHROPIC_API_KEY',
    supportsSystemPrompt: true,
    buildSessionMeta: (systemAppend) => {
      const meta: Record<string, unknown> = {
        claudeCode: {
          options: {
            disallowedTools: [...CLAUDE_DISALLOWED_TOOLS],
          },
        },
      };
      if (systemAppend.trim()) {
        // claude-agent-acp 对象形式会锁定 claude_code 预设并透传 append。
        meta.systemPrompt = { append: systemAppend };
      }
      return meta;
    },
    isOwnMcp: matchesGenericOwnMcp,
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex-acp',
    args: [],
    versionArgs: ['--version'],
    installHint: 'npm install -g @agentclientprotocol/codex-acp',
    loginHint: '在终端执行 `codex login` 完成登录，或配置 OPENAI_API_KEY',
    supportsSystemPrompt: false,
    extraEnv: (baseEnv, overrideEnv) => {
      const own = parseJsonObject(overrideEnv?.CODEX_CONFIG ?? baseEnv.CODEX_CONFIG);
      const ownFeatures =
        own.features && typeof own.features === 'object' && !Array.isArray(own.features)
          ? (own.features as Record<string, unknown>)
          : {};
      // 关掉 shell_tool / unified_exec，且初始模式锁定 read-only，强制任何补丁写盘都必须经权限审批并被拒绝。
      return {
        CODEX_CONFIG: JSON.stringify({
          ...own,
          features: { ...ownFeatures, shell_tool: false, unified_exec: false },
        }),
        INITIAL_AGENT_MODE: 'read-only',
      };
    },
    isOwnMcp: matchesGenericOwnMcp,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    versionArgs: ['--version'],
    installHint: 'curl -fsSL https://opencode.ai/install | bash',
    loginHint: '在终端执行 `opencode auth login` 完成登录',
    supportsSystemPrompt: false,
    extraEnv: (baseEnv, overrideEnv) => {
      const own = parseJsonObject(overrideEnv?.OPENCODE_CONFIG_CONTENT ?? baseEnv.OPENCODE_CONFIG_CONTENT);
      const ownPerm =
        own.permission && typeof own.permission === 'object' && !Array.isArray(own.permission)
          ? (own.permission as Record<string, unknown>)
          : {};
      // OPENCODE_CONFIG_CONTENT 覆盖用户配置；仅拒绝原生写盘与执行工具，保留本工程 MCP 调用能力。
      return {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          ...own,
          permission: {
            ...ownPerm,
            edit: 'deny',
            write: 'deny',
            bash: 'deny',
            patch: 'deny',
            multiedit: 'deny',
          },
        }),
      };
    },
    isOwnMcp: matchesGenericOwnMcp,
  },
  {
    id: 'agy',
    name: 'Antigravity (agy)',
    command: 'agy',
    args: ['acp'],
    versionArgs: ['--version'],
    installHint: '安装 Antigravity CLI（agy >= 1.5）',
    loginHint: '在终端执行 `agy acp --login` 完成 Google 登录',
    // 实测 2026-11-29（agy 1.5.20）：agy acp 不支持 --settings，且默认模式下 write_file
    // 不经过 session/request_permission 直接落盘；第 29 条放宽后照常提供，界面标「不受控」。
    uncontrolledReason: 'agy acp 不支持启动期禁用原生写盘，且 write_file 不经权限审批直接落盘',
    supportsSystemPrompt: false,
    isOwnMcp: matchesGenericOwnMcp,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    args: ['--experimental-acp', '--approval-mode=default'],
    versionArgs: ['--version'],
    installHint: 'npm install -g @google/gemini-cli',
    loginHint: '在终端执行 `gemini` 完成登录，或配置 GEMINI_API_KEY',
    supportsSystemPrompt: false,
    isOwnMcp: matchesGenericOwnMcp,
  },
];

/** 按当前配置解析某个 harness 的启动配方（供 open() 与 harnesses() 共用）。 */
export function resolveHarness(
  harnessId: string,
  config: AgentRuntimeConfig,
  baseEnv: Record<string, string | undefined> = process.env
): ResolvedHarness | undefined {
  const builtin = BUILTINS.find((b) => b.id === harnessId);
  if (builtin) {
    const ov = config.overrides?.[harnessId];
    const command = ov?.command?.trim() || builtin.command;
    const args = ov?.args ? [...ov.args] : [...builtin.args];
    const lockedExtra = builtin.extraEnv?.(baseEnv, ov?.env);
    const mergedExtra = { ...(ov?.env ?? {}), ...(lockedExtra ?? {}) };
    const env = buildSafeEnv(baseEnv, DEFAULT_AGENT_ENV_PREFIXES, mergedExtra);
    return {
      id: builtin.id,
      name: builtin.name,
      custom: false,
      command,
      args,
      env,
      toolsVia: 'acp',
      versionArgs: builtin.versionArgs,
      installHint: builtin.installHint,
      loginHint: builtin.loginHint,
      uncontrolledReason: builtin.uncontrolledReason,
      supportsSystemPrompt: builtin.supportsSystemPrompt,
      buildSessionMeta: (s) => builtin.buildSessionMeta?.(s),
      isOwnMcp: builtin.isOwnMcp,
    };
  }

  const custom = config.custom?.find((c) => c.id === harnessId);
  if (custom) {
    const env = buildSafeEnv(baseEnv, DEFAULT_AGENT_ENV_PREFIXES, custom.env);
    const toolsVia: AgentToolsVia = custom.toolsVia === 'external' ? 'external' : 'acp';
    return {
      id: custom.id,
      name: custom.name || custom.id,
      custom: true,
      command: custom.command ?? '',
      args: [...(custom.args ?? [])],
      env,
      ...(custom.connect ? { connect: custom.connect } : {}),
      toolsVia,
      versionArgs: ['--version'],
      loginHint: `请确认自定义 agent（${custom.name || custom.id}）已完成认证`,
      uncontrolledReason: custom.selfLocked
        ? undefined
        : '未声明关闭原生写盘与执行，该 Agent 可能绕过 Novelwarden 工具直接写盘',
      supportsSystemPrompt: false,
      buildSessionMeta: () => undefined,
      isOwnMcp: matchesGenericOwnMcp,
    };
  }

  return undefined;
}

/** 列出全部内置 + 自定义 harness 的可用状态与版本。 */
export async function listHarnessStatuses(
  config: AgentRuntimeConfig,
  baseEnv: Record<string, string | undefined> = process.env
): Promise<AgentHarnessStatus[]> {
  const ids = [
    ...BUILTINS.map((b) => b.id),
    ...(config.custom ?? []).map((c) => c.id).filter((id) => !BUILTINS.some((b) => b.id === id)),
  ];

  const probes = ids.map(async (id): Promise<AgentHarnessStatus> => {
    const h = resolveHarness(id, config, baseEnv)!;
    const uncontrolledFields = h.uncontrolledReason
      ? { uncontrolled: true as const, uncontrolledReason: h.uncontrolledReason }
      : {};
    const toolsViaFields = h.toolsVia === 'external' ? { toolsVia: 'external' as const } : {};

    if (h.connect) {
      const parsed = parseTcpUrl(h.connect.url);
      if (!parsed) {
        return {
          id: h.id,
          name: h.name,
          custom: h.custom,
          available: false,
          reason: `无效的远程连接地址：${h.connect.url}`,
          commandLine: h.connect.url,
          ...toolsViaFields,
        };
      }
      return {
        id: h.id,
        name: h.name,
        custom: h.custom,
        available: true,
        commandLine: h.connect.url,
        ...uncontrolledFields,
        ...toolsViaFields,
      };
    }

    const commandLine = [h.command, ...h.args].join(' ');
    const resolved = resolveCommand(h.command, h.env);

    if (!resolved) {
      return {
        id: h.id,
        name: h.name,
        custom: h.custom,
        available: false,
        reason: `未在 PATH 中找到命令 ${h.command}`,
        installHint: h.installHint,
        commandLine,
        ...toolsViaFields,
      };
    }

    const version = await probeCommandVersion(resolved, h.versionArgs, h.env);

    return {
      id: h.id,
      name: h.name,
      custom: h.custom,
      available: true,
      installHint: h.installHint,
      commandLine,
      ...(version ? { version } : {}),
      ...uncontrolledFields,
      ...toolsViaFields,
    };
  });

  return Promise.all(probes);
}
