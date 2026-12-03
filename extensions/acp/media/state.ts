/**
 * 托管 ACP agent 前端运行时状态（与主工程 `media/src/view/store.ts` 解耦）。
 */
import type {
  SerializedAttachment,
  SerializedSession,
  SessionListItem,
} from '../../../media/src/protocol';
import { store } from '../../../media/src/view/store';
import type { AgentHarnessStatus } from '../core/types';
import type { AgentSessionStateView } from '../protocol';

export const agentStore: {
  agentSession: SerializedSession | null;
  agentSessions: SessionListItem[];
  agentAttachments: SerializedAttachment[];
  agentStreamingId: string | null;
  agentState: AgentSessionStateView | null;
} = {
  agentSession: null,
  agentSessions: [],
  agentAttachments: [],
  agentStreamingId: null,
  agentState: null,
};

/** 从 `store.state.agents` 读取探测到的托管 agent 列表。 */
export function stateAgents(): AgentHarnessStatus[] {
  return (store.state?.agents as AgentHarnessStatus[] | undefined) ?? [];
}

/** Agent 页当前托管会话是否正在启动或执行一轮。 */
export function isAgentBusy(): boolean {
  return agentStore.agentState?.phase === 'starting' || agentStore.agentState?.phase === 'running';
}

/** 托管 agent 的展示名称（优先运行时 agentName，其次 harness 表里的 name，最后 harnessId）。 */
export function agentDisplayName(harnessId?: string): string {
  const id = harnessId ?? agentStore.agentState?.harnessId ?? agentStore.agentSession?.agent?.harnessId ?? '';
  if (!harnessId && agentStore.agentState?.agentName) {
    return agentStore.agentState.agentName;
  }
  const found = stateAgents().find((a) => a.id === id);
  return found?.name || id || '托管 Agent';
}
