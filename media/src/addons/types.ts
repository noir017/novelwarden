/**
 * 前端可选扩展槽契约：主工程 `media/src/` 只认这组接口，不静态 import 任何 `extensions/*`。
 */
import type { AddonMessage, OutMessage, SettingsPayload, ViewState } from '../protocol';

export interface MediaSettingsCollectResult {
  patch?: Record<string, unknown>;
  error?: string;
}

export interface MediaAddon {
  readonly id: string;
  /** 面板启动时安装 DOM 监听与子模块。 */
  install?(): void;
  /** 处理后端推来的消息；返回 true 表示已认领并处理。 */
  onMessage?(msg: OutMessage | AddonMessage): boolean;
  /** 收到新的 `ViewState` 后同步界面。 */
  onStateUpdated?(state: ViewState): void;
  /** 切到指定页签后回调（如聚焦输入框）。 */
  onTabShown?(tab: string): void;
  /** 设置页初始化时绑定本扩展的设置区块。 */
  installSettings?(): void;
  /** 渲染后端推来的设置。 */
  renderSettings?(settings: SettingsPayload): void;
  /** 保存设置前校验并收集要合并进 `SettingsPayload` 的补丁。 */
  collectSettings?(): MediaSettingsCollectResult | undefined;
  /** 判断某条轮次当前是否正在本扩展会话里流式接收。 */
  isStreaming?(turnId: string, sessionId?: string): boolean;
  /** 解析托管 agent 的展示名称。 */
  agentDisplayName?(harnessId?: string): string | undefined;
}
