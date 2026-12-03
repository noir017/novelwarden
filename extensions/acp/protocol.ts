/**
 * 托管 ACP agent 专属前后端协议类型（独立于主工程 `src/core/protocol/`）。
 */
import type {
  AgentCommand,
  AgentOption,
  AgentPermissionRequest,
} from './core/types';
import type { AgentTurnUsage, TurnPlanEntry } from '../../src/core/model/session';
import type {
  SerializedAttachment,
  SerializedSession,
  SessionListItem,
} from '../../src/core/protocol';

/** 托管 ACP agent 会话的运行态：未起进程/已回收、启动握手中、跑一轮中、空闲待命。 */
export type AgentSessionPhase = 'closed' | 'starting' | 'running' | 'idle';

/** 托管 agent 推给前端的权限询问卡片（挂在输入框上方，作者当场答）。 */
export interface AgentPermissionCard extends AgentPermissionRequest {
  requestId: string;
  sessionId: string;
  turnId: string;
}

/** 托管 agent 推给前端的表单（elicitation）待答卡片。 */
export interface AgentElicitationCard {
  requestId: string;
  sessionId: string;
  turnId: string;
  message: string;
  schema: Record<string, unknown>;
}

/** 当前会话绑定的托管 agent 运行态快照（随 `agentState` 消息推送，非托管会话推 `null`）。 */
export interface AgentSessionStateView {
  sessionId: string;
  harnessId: string;
  phase: AgentSessionPhase;
  /** initialize 回的 agentInfo（name + version），未启动过则缺席。 */
  agentName?: string;
  /** 归一后的可选选项（模型、模式、思考深度等）。 */
  options: AgentOption[];
  /** 该 agent 声明的斜杠命令列表（输入框 `/` 提示用，发出时原样作为文本发给 agent）。 */
  commands: AgentCommand[];
  /** 当前会话尚未回答的权限询问卡片（刷新/切回会话时随状态重推）。 */
  pendingPermissions: AgentPermissionCard[];
  /** 当前会话尚未回答的表单询问卡片（刷新/切回会话时随状态重推）。 */
  pendingElicitations: AgentElicitationCard[];
}

/** 前端 → 后端的 ACP 专属消息。 */
export type AcpInMessage =
  | { type: 'agentSend'; text: string; attachments?: SerializedAttachment[]; sessionId?: string }
  | { type: 'agentStop'; sessionId?: string }
  | { type: 'refreshAgents' }
  | { type: 'setAgentOption'; optionId: string; value: string; sessionId?: string }
  | { type: 'closeAgentSession'; sessionId?: string }
  | { type: 'agentPermissionResult'; requestId: string; optionId?: string; cancelled?: boolean }
  | {
      type: 'agentElicitationResult';
      requestId: string;
      action: 'accept' | 'decline' | 'cancel';
      content?: Record<string, unknown>;
    }
  | { type: 'attachAnnotations'; paths: string[] };

/** 后端 → 前端的 ACP 专属消息。 */
export type AcpOutMessage =
  | { type: 'agentSession'; session: SerializedSession | null }
  | { type: 'agentSessions'; list: SessionListItem[] }
  | { type: 'agentAttachments'; items: SerializedAttachment[] }
  | { type: 'agentState'; state: AgentSessionStateView | null }
  | { type: 'agentThought'; turnId: string; text: string; sessionId: string }
  | { type: 'agentPlan'; turnId: string; entries: TurnPlanEntry[]; sessionId: string }
  | { type: 'agentUsage'; turnId: string; usage: AgentTurnUsage; sessionId: string }
  | { type: 'agentNotice'; turnId?: string; level: 'info' | 'warn'; text: string; sessionId?: string }
  | { type: 'agentPermission'; request: AgentPermissionCard }
  | { type: 'agentPermissionDone'; requestId: string; sessionId?: string; optionId?: string; cancelled?: boolean }
  | { type: 'agentElicitation'; request: AgentElicitationCard }
  | { type: 'agentElicitationDone'; requestId: string; sessionId?: string; action: 'accept' | 'decline' | 'cancel' };
