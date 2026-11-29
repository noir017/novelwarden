/**
 * 对话页的运行时状态，以及输入框草稿的存取。
 *
 * **前端无状态**是这套界面的基本盘：一切数据来自 `ViewState` / `ProjectTree`
 * 的全量推送，webview 销毁重建后一条 `ready` 就能完整恢复。这里留下的只是
 * 纯 UI 的东西——没发出去的草稿、正在流式接收的是哪一条。
 */
import { DEFAULT_THINKING_DEPTH } from '../protocol';
import type {
  AgentSessionStateView,
  SerializedAttachment,
  SerializedSession,
  SessionListItem,
  ViewState,
} from '../protocol';
import { acquireApi } from '../vscodeApi';
import { el } from './refs';

/** 侧边栏折叠再展开时不丢草稿，网页刷新同理（独立版落 localStorage）。 */
interface PersistedDraft {
  draft: string;
}

export const vscode = acquireApi<PersistedDraft>();

export const store: {
  state: ViewState | null;
  session: SerializedSession;
  attachments: SerializedAttachment[];
  busy: boolean;
  /** 正在流式接收的那条消息 id。 */
  streamingId: string | null;
  /** turnId -> 该轮被取消勾选的上下文条目 id 集合。 */
  excluded: Set<string>;
  /**
   * 当前工作区 id。`null` 是独立版空窗口；`undefined` 是还没收到
   * `workspaces`（插件永远不会发这条，当成「有工程」）。
   */
  currentId: string | null | undefined;
  recents: { root: string; name: string }[];
  /** 设置「新窗口中打开项目」（独立版，随 `workspaces` 推来）。 */
  openInNewWindow: boolean;
  /** 「新建一本书」的「放在」缺省值（独立版，随 `workspaces` 推来）。 */
  newProjectParent?: string;
  /** Agent 页当前托管会话（未选中或尚无托管会话时为 null）。 */
  agentSession: SerializedSession | null;
  /** Agent 页会话切换列表（仅托管会话，按更新时间倒序）。 */
  agentSessions: SessionListItem[];
  /** Agent 页待发送附件（与对话页 `attachments` 独立）。 */
  agentAttachments: SerializedAttachment[];
  /** Agent 页正在流式接收的那条消息 id。 */
  agentStreamingId: string | null;
  /** Agent 页当前托管 ACP agent 会话的运行态（无当前托管会话或未启用时为 null）。 */
  agentState: AgentSessionStateView | null;
  /** 流式 notice 的级别记录（`${turnId}\0${text}` → level），用于 turnDone 重建后保留 warn 醒目样式。 */
  agentNoticeLevels: Map<string, 'info' | 'warn'>;
} = {
  state: null,
  // 会话的初值与后端 `SessionStore.create()` 对齐：情节大纲 · 讨论。
  // 它一定会被第一条 `session` 消息覆盖，这里只是让首帧有东西可画。
  session: {
    id: '',
    title: '',
    target: { kind: 'outline' },
    stage: 'outline',
    capability: 'discuss',
    thinking: DEFAULT_THINKING_DEPTH,
    turns: [],
  },
  attachments: [],
  busy: false,
  streamingId: null,
  excluded: new Set(),
  currentId: undefined,
  recents: [],
  openInNewWindow: true,
  agentSession: null,
  agentSessions: [],
  agentAttachments: [],
  agentStreamingId: null,
  agentState: null,
  agentNoticeLevels: new Map(),
};

/** 独立版空窗口为 false；插件与已打开的工程为 true。 */
export function hasWorkspace(): boolean {
  return store.currentId !== null;
}

/** Agent 页当前托管会话是否正在启动或执行一轮。 */
export function isAgentBusy(): boolean {
  return store.agentState?.phase === 'starting' || store.agentState?.phase === 'running';
}

/** 托管 agent 的展示名称（优先运行时 agentName，其次 harness 表里的 name，最后 harnessId）。 */
export function agentDisplayName(harnessId?: string): string {
  const id = harnessId ?? store.agentState?.harnessId ?? store.agentSession?.agent?.harnessId ?? '';
  if (!harnessId && store.agentState?.agentName) {
    return store.agentState.agentName;
  }
  const found = store.state?.agents?.find((a) => a.id === id);
  return found?.name || id || '托管 Agent';
}

export function restoreDraft(): void {
  const saved = vscode.getState();
  if (!saved) {
    return;
  }
  el.input.value = saved.draft || '';
}

export function persistDraft(): void {
  vscode.setState({ draft: el.input.value });
}

/**
 * 「打开某个文件」。独立版有内置编辑器，走 openEditor 在右侧开标签页；
 * 插件里没有这块 DOM，仍走 openFile 开 VS Code 的编辑器 tab。
 *
 * 用能力探测而不是判断环境字符串——`#wbEditor` 在不在，就是唯一的判据。
 */
const hasBuiltInEditor = !!document.getElementById('wbEditor');

export function openPath(path: string, opts?: { preview?: boolean }): void {
  if (!path) {
    return;
  }
  // 单击工程页的一行：内置编辑器里开成临时标签（`preview`，后端原样带回，编辑器的开关关着时当正常标签）。
  // 插件那边 openFile 开的是 VS Code 自己的编辑器，它有自己的预览规矩，不带这个标记。
  vscode.postMessage(
    hasBuiltInEditor
      ? { type: 'openEditor', path, ...(opts?.preview ? { preview: true } : {}) }
      : { type: 'openFile', path }
  );
}
