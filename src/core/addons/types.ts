/**
 * 通用可选扩展槽契约：主工程只认这几个接口，零静态依赖任何 `extensions/*` 目录。
 * 构建期由 `scripts/detect-addons.js` 生成 `generated.ts` 装配当前存在的扩展；
 * 扩展目录被删掉时生成空注册表，主工程照常编译与运行。
 */
import type { ChatController, ViewHost } from '../controller';
import type { Attachment, ChatSession, ChatTurn } from '../model/session';
import type { InMessage, OutMessage, Tab, ViewState } from '../protocol';

/** 注入给外部/托管扩展的本工程 MCP 服务保留名。 */
export const PROJECT_MCP_NAME = 'novelwarden-project' as const;

/** 扩展自定义消息的通用信封（前后端按 `type` 分派，不污染核心协议联合）。 */
export type AddonMessage = { readonly type: string; readonly [key: string]: unknown };

/** 壳提供的本工程 MCP 端点形状（HTTP 必给，stdio 可选）。 */
export interface AddonMcpEndpoint {
  http: {
    type: 'http';
    name: string;
    url: string;
    headers: { name: string; value: string }[];
  };
  stdio?: {
    type: 'stdio';
    name: string;
    command: string;
    args: string[];
    env: { name: string; value: string }[];
  };
  revoke(): void;
}

/** 壳向已注册扩展注入的运行时能力（与具体扩展解耦）。 */
export interface AddonShellDeps {
  /** 为指定会话颁发本工程 `/mcp` 端点与一次性授权令牌。 */
  mcpEndpoint?: (origin: { sessionId: string }) => Promise<AddonMcpEndpoint | undefined>;
  /** 可选覆盖（如测试注入假运行时或自定义超时），按扩展 id 键控。 */
  overrides?: Record<string, Record<string, unknown>>;
}

/** 扩展向壳声明的能力位（页面模板据此决定是否渲染对应页签与设置面板）。 */
export interface AddonCapabilities {
  hostedAgents?: boolean;
}

/** MCP 工具调用归属到某个扩展会话轮次的解析结果。 */
export interface AddonMcpTurnBinding {
  session: ChatSession;
  turn: ChatTurn;
  isVisible(): boolean;
  agentName?: string;
  onSessionUpdated?(session: ChatSession): void;
}

/** 挂载在单个 `ChatController` 实例上的扩展控制器。 */
export interface ControllerAddon {
  readonly id: string;
  /** 壳在就绪后注入运行时依赖（如本工程 MCP 端点提供器）。 */
  attach?(deps: AddonShellDeps): void;
  /** 处理前端发来的消息；返回 true 表示已认领并处理。 */
  handleMessage?(msg: InMessage | AddonMessage): Promise<boolean> | boolean;
  /** 首次连接/刷新前归页与恢复会话。 */
  restoreSessions?(): Promise<void>;
  /** `resendFullState` 时补推本扩展的会话、附件与运行态。给了 `to` 就只推给它（`c.post(msg, to)`）。 */
  resendFullState?(to?: ViewHost['post']): Promise<void>;
  /** 切页或刷新当前页签数据时回调。`to` 同上。 */
  pushTabData?(tab: Tab, to?: ViewHost['post']): Promise<void>;
  /** 往 `ViewState` 合并本扩展字段。 */
  enrichViewState?(state: ViewState): Promise<void>;
  /** 刷新外部探测状态（如设置保存后）。 */
  refresh?(): Promise<void>;
  /** 拦截新建会话（如指定了扩展参数）；返回 true 表示已接管。 */
  onNewSession?(agentHarnessId?: string): Promise<boolean>;
  /** 拦截打开会话（如会话归本扩展管）；返回 true 表示已接管。 */
  onOpenSession?(session: ChatSession): Promise<boolean>;
  /** 查找内存中活着的会话（读/删/重命名会话时优先取）。 */
  liveSession?(sessionId: string): ChatSession | undefined;
  /** 删除会话前清理后台进程/资源。 */
  onBeforeDeleteSession?(sessionId: string): Promise<void>;
  /** 删除会话后更新列表；返回 true 表示该会话归本扩展管。 */
  onAfterDeleteSession?(sessionId: string, target: ChatSession | undefined): Promise<boolean>;
  /** 重命名会话后同步；返回 true 表示该会话归本扩展管。 */
  onRenameSession?(sessionId: string, target: ChatSession, nextTitle: string): Promise<boolean>;
  /** 会话落盘后回调；返回 true 表示该会话归本扩展管。 */
  onPersistSession?(session: ChatSession): Promise<boolean>;
  /** 拦截删除轮次（如带 `sessionId`）；返回 true 表示已接管。 */
  onDeleteTurn?(turnId: string, sessionId?: string): Promise<boolean>;
  /** 拦截非对话页目标的附件追加；返回 true 表示已接管。 */
  onAddAttachment?(att: Attachment, target: string): boolean;
  /** 命令添加选区时若当前页签归本扩展管，返回 true 表示已接管。 */
  onAddSelection?(att: Attachment, tab: Tab): boolean;
  /** 供 `controller/mcp.ts` 查找当前 MCP 调用应归属的扩展轮次。 */
  resolveMcpTurn?(origin?: { sessionId: string }): AddonMcpTurnBinding | undefined;
  /** 供 `controller/mcp.ts` 查找可撤销的目标会话与轮次。 */
  findUndoTarget?(turnId: string, sessionId?: string): { session: ChatSession; turn: ChatTurn } | undefined;
  /** 优雅关闭全部后台资源（等待子进程退出）。 */
  closeAll?(reason?: string): Promise<void>;
  /** 同步释放全部资源（控制器 dispose / 工作区切换）。 */
  dispose?(): void;
}

/** 单个后端可选扩展的静态描述。 */
export interface CoreAddon {
  readonly id: string;
  /** 向壳声明的能力位。 */
  readonly capabilities?: AddonCapabilities;
  /** 页面 `<head>` 需要额外引入的样式文件名（位于 `dist/media/`，如 `acp.css`）。 */
  readonly mediaStyles?: readonly string[];
  /** 读取需要并入 `SettingsPayload` 的设置字段。 */
  readSettings?(): Record<string, unknown>;
  /** 清洗前端提交的设置字段，返回应落盘的补丁。 */
  normalizeSettings?(incoming: Record<string, unknown>): Record<string, unknown>;
  /** 为指定 `ChatController` 创建扩展控制器实例。 */
  createControllerAddon(controller: ChatController): ControllerAddon;
}

export type CoreMessageSink = {
  post(message: OutMessage | AddonMessage): void;
};
