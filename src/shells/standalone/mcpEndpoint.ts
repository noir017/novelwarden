/**
 * 托管 ACP agent 接入本机 `/mcp` 的端点拼装（HTTP + stdio 桥自调用命令）。
 *
 * 保留服务名 `novelwarden-project`（避开作者用户级配置里常见的同名 `novelwarden`）。
 * URL 构造与自调用命令行推导都抽成纯函数，便于在单测里覆盖 bun 跑源码、node 跑打包产物、
 * `bun --compile` 单文件三种形态。
 */
import { MCP_PATH, type McpCallOrigin, type McpGrantStore } from '../../core/mcp';
import { TOKEN_ENV } from './auth';

/** 注入给托管 ACP agent 的本工程 MCP 服务保留名。 */
export const MANAGED_MCP_SERVER_NAME = 'novelwarden-project' as const;

export interface McpHttpEndpoint {
  type: 'http';
  name: typeof MANAGED_MCP_SERVER_NAME;
  url: string;
  headers: { name: string; value: string }[];
}

export interface McpStdioEndpoint {
  type: 'stdio';
  name: typeof MANAGED_MCP_SERVER_NAME;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

export interface McpEndpoint {
  http: McpHttpEndpoint;
  stdio?: McpStdioEndpoint;
  revoke(): void;
}

export interface McpServerAddress {
  host: string;
  port: number;
}

export interface SelfInvocationInput {
  execPath: string;
  argv: readonly string[];
}

export interface SelfCommand {
  command: string;
  args: string[];
}

const RUNTIME_BIN_RE = /^(bun|node)(\.exe)?$/i;
const BUNFS_RE = /^(\/\$bunfs\/|[a-z]:[\\/]~bun[\\/])/i;
const SCRIPT_EXT_RE = /\.(c|m)?(j|t)sx?$/i;

/**
 * 把监听地址折算成本机可直连的环回基准地址（不含末尾斜杠）。
 * 监听 `0.0.0.0` 或 `::` 时统一给 `127.0.0.1`。
 */
export function loopbackBaseUrl(host: string, port: number): string {
  const trimmed = host.trim().replace(/^\[(.*)\]$/, '$1');
  let connectHost: string;
  if (!trimmed || trimmed === '0.0.0.0' || trimmed === '::') {
    connectHost = '127.0.0.1';
  } else if (trimmed.includes(':')) {
    connectHost = `[${trimmed}]`;
  } else {
    connectHost = trimmed;
  }
  return `http://${connectHost}:${port}`;
}

/**
 * 推导「如何重新调起当前程序自己」的命令行前缀：
 * - `bun --compile` 单文件：`execPath` 本身即可执行（`argv[1]` 为 `$bunfs`/`~BUN` 虚拟路径或无脚本参数）；
 * - `bun` 跑源码：`[execPath, scriptPath]`；
 * - `node` 跑打包产物：`[execPath, scriptPath]`；
 * - 无法确定入口（如 REPL / `node -e`）：返回 undefined，由调用方省略 `stdio`。
 */
export function resolveSelfCommand(
  input: SelfInvocationInput = { execPath: process.execPath, argv: process.argv }
): SelfCommand | undefined {
  const execPath = input.execPath?.trim();
  if (!execPath) {
    return undefined;
  }
  const argv1 = input.argv[1]?.trim();
  // 同时兼容 POSIX 与 Windows 路径分隔符（Linux 上单测也会测 Windows 路径）
  const binName = execPath.split(/[\\/]/).pop() ?? '';
  const isRuntime = RUNTIME_BIN_RE.test(binName);

  if ((argv1 && BUNFS_RE.test(argv1)) || (!isRuntime && (!argv1 || !SCRIPT_EXT_RE.test(argv1)))) {
    return { command: execPath, args: [] };
  }

  if (argv1 && SCRIPT_EXT_RE.test(argv1)) {
    return { command: execPath, args: [argv1] };
  }

  return undefined;
}

/** 为指定工程与会话颁发一枚授权令牌并拼装 HTTP / stdio 端点描述。 */
export function buildMcpEndpoint(
  addr: McpServerAddress,
  grants: McpGrantStore,
  projectRoot: string,
  origin: McpCallOrigin,
  selfInput?: SelfInvocationInput
): McpEndpoint {
  const token = grants.mint({ project: projectRoot, sessionId: origin.sessionId });
  const baseUrl = loopbackBaseUrl(addr.host, addr.port);
  const mcpUrl = new URL(MCP_PATH, baseUrl);
  mcpUrl.searchParams.set('project', projectRoot);

  const self = resolveSelfCommand(selfInput);
  const stdio: McpStdioEndpoint | undefined = self
    ? {
        type: 'stdio',
        name: MANAGED_MCP_SERVER_NAME,
        command: self.command,
        args: [...self.args, 'mcp', 'stdio', '--url', baseUrl, '--project', projectRoot],
        env: [{ name: TOKEN_ENV, value: token }],
      }
    : undefined;

  return {
    http: {
      type: 'http',
      name: MANAGED_MCP_SERVER_NAME,
      url: mcpUrl.toString(),
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    },
    ...(stdio ? { stdio } : {}),
    revoke: () => {
      grants.revoke(token);
    },
  };
}
