// src/core/acp/types.ts —— 托管 ACP agent 的契约：acp/（实现）与 controller/agent.ts（消费）之间唯一的接口。
/** 给 agent 的一个 MCP 服务（ACP session/new 的 mcpServers 一项）。 */
export type AgentMcpServer =
  | { type: 'http'; name: string; url: string; headers: { name: string; value: string }[] }
  | { type: 'stdio'; name: string; command: string; args: string[]; env: { name: string; value: string }[] };
/** 注入的本工程 MCP 的保留名。 */
export const PROJECT_MCP_NAME = 'novelwarden-project';
/** 托管 agent 获取本工程工具的方式：acp = 经 ACP session/new 注入；external = 走外部连接器。 */
export type AgentToolsVia = 'acp' | 'external';
/** 远程 TCP ACP 连接配置（与 command 二选一）。 */
export interface AgentConnectConfig {
  /** 远程 ACP TCP 地址，如 `tcp://host:port`。 */
  url: string;
  /** 从该文件读取认证令牌（首尾去空白）。 */
  tokenFile?: string;
  /** 从该环境变量读取认证令牌（与 tokenFile 并存时优先 tokenFile）。 */
  tokenEnv?: string;
  /** 令牌写入 initialize `_meta` 的点分路径（缺省 `auth.token`）。 */
  tokenMetaPath?: string;
  /** 透传到 initialize `_meta` 的附加对象。 */
  meta?: Record<string, unknown>;
}
/** 作者自己加的 agent：command（本地子进程）与 connect（远程 TCP）二选一。 */
export interface CustomAgentConfig {
  id: string;
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  connect?: AgentConnectConfig;
  selfLocked?: boolean;
  toolsVia?: AgentToolsVia;
}
/** 壳给的本工程 MCP 入口：两种形状都给，运行时按 agent 的 mcpCapabilities.http 挑；revoke 作废这枚授权令牌。 */
export interface AgentMcpEndpoint {
  http: Extract<AgentMcpServer, { type: 'http' }>;
  stdio?: Extract<AgentMcpServer, { type: 'stdio' }>;
  revoke(): void;
}
export interface AgentRuntimeConfig {
  /** 内置几家的命令行覆盖（装在 PATH 以外、要加参数）。键是 harness id。 */
  overrides: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
  /** 作者自己加的 agent。selfLocked = 作者声明已在它自己的配置里关掉原生写盘与执行；未声明仍提供，界面标「不受控」。 */
  custom: CustomAgentConfig[];
  /** 启动（到 session/new 回来）超时，缺省 60000。 */
  startTimeoutMs: number;
}
export interface AgentHarnessStatus {
  id: string;            // 'claude' | 'codex' | 'gemini' | 'opencode' | 'agy' | 自定义 id
  name: string;
  custom: boolean;
  available: boolean;    // 找得到命令（或远程地址合法）即可用
  reason?: string;       // 不可用的原因：没装 / 地址无效
  uncontrolled?: boolean;        // 无法锁住原生写盘或执行时标 true
  uncontrolledReason?: string;   // 标「不受控」的原因
  toolsVia?: AgentToolsVia;      // 缺省 'acp'；'external' 表示工具走外部连接器
  installHint?: string;
  commandLine: string;   // 展示用
  version?: string;
}
export interface AgentLaunch {
  harnessId: string;
  cwd: string;                         // 工程根（绝对路径）
  systemAppend: string;                // 托管说明：追加到系统提示；harness 不支持就由运行时并进第一轮 prompt 开头
  project: AgentMcpEndpoint;           // 注入的本工程 MCP
  extraMcpServers: AgentMcpServer[];   // 作者在设置里另配的
  resumeId?: string;                   // 上次的 ACP sessionId；agent 支持 loadSession 才续
  options?: Record<string, string>;    // 上次作者选的选项，起来后照设；设不上的忽略并发 notice
}
export interface AgentOptionValue { value: string; name: string; description?: string }
export interface AgentOption { id: string; name: string; category?: string /* 'model' | 'mode' | 'thought_level' | 其他 */; current: string; values: AgentOptionValue[] }
export interface AgentCommand { name: string; description?: string; hint?: string }
export interface AgentPlanEntry { content: string; status: 'pending' | 'in_progress' | 'completed'; priority?: 'high' | 'medium' | 'low' }
export type AgentEvent =
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string }
  | { kind: 'tool'; id: string; title: string; toolKind?: string; status: 'pending' | 'in_progress' | 'completed' | 'failed'; detail?: string; ownMcp: boolean }
  | { kind: 'plan'; entries: AgentPlanEntry[] }
  | { kind: 'commands'; commands: AgentCommand[] }
  | { kind: 'options'; options: AgentOption[] }
  | { kind: 'usage'; usedTokens?: number; contextSize?: number; cost?: { amount: number; currency: string } }
  | { kind: 'notice'; level: 'info' | 'warn'; text: string };
export type AgentPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'resource'; uri: string; text: string; mimeType?: string }
  | { type: 'resource_link'; uri: string; name: string };
export interface AgentPermissionRequest {
  title: string; toolKind?: string; detail?: string;
  options: { id: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }[];
}
export type AgentPermissionAnswer = { optionId: string } | { cancelled: true };
export interface AgentElicitation { message: string; schema: Record<string, unknown> }   // form 型 elicitation 的 requestedSchema
export type AgentElicitationAnswer = { action: 'accept'; content: Record<string, unknown> } | { action: 'decline' } | { action: 'cancel' };
export interface AgentHandlers {
  onEvent(e: AgentEvent): void;
  /** 只有策略判成「问作者」的才到这里：本工程 MCP 放行、读放行、写盘/执行/删除/移动直接拒，都不经过它。 */
  onPermission(req: AgentPermissionRequest): Promise<AgentPermissionAnswer>;
  onElicitation(req: AgentElicitation): Promise<AgentElicitationAnswer>;
}
export type AgentStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled';
export interface AgentTurnEnd { stopReason: AgentStopReason; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }
export interface AgentExit { code: number | null; signal: string | null; stderrTail: string; expected: boolean }
export interface AgentSessionHandle {
  readonly sessionId: string;          // ACP sessionId，存进 ChatSession 供下次续
  readonly resumed: boolean;
  readonly agentName: string;          // initialize 回的 agentInfo：name + version
  readonly options: AgentOption[];
  readonly commands: AgentCommand[];
  /** 一轮。signal abort → session/cancel，等 agent 回 cancelled。 */
  prompt(blocks: AgentPromptBlock[], signal: AbortSignal): Promise<AgentTurnEnd>;
  setOption(id: string, value: string): Promise<void>;
  /** 杀进程（含子进程树）。 */
  close(): Promise<void>;
  readonly exited: Promise<AgentExit>;
}
export type AgentStartErrorKind = 'missing' | 'locked' | 'auth' | 'timeout' | 'crash' | 'protocol';
export class AgentStartError extends Error {
  constructor(readonly kind: AgentStartErrorKind, message: string, readonly hint?: string, readonly stderrTail?: string) {
    super(message);
    this.name = 'AgentStartError';
  }
}
export interface AgentRuntime {
  harnesses(): Promise<AgentHarnessStatus[]>;
  /** 起进程、握手、开（或续）会话。失败抛 AgentStartError。 */
  open(launch: AgentLaunch, handlers: AgentHandlers, signal?: AbortSignal): Promise<AgentSessionHandle>;
}
