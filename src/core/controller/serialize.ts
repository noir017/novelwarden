import { readConfig } from '../config';
import { BuiltContext, ContextItem } from '../context/builder';
import { Attachment, ChatSession, ChatTurn, contextMessagesOf, isBuiltinAgentTurn } from '../model/session';
import { NovelConfig } from '../model/types';
import { modelLabel, providerLabel } from '../model/providers';
import { DEFAULT_THINKING_DEPTH } from '../model/thinking';
import {
  SerializedAttachment,
  SerializedDigest,
  SerializedSession,
  SerializedTurn,
} from '../protocol';

export function serializeSession(s: ChatSession): SerializedSession {
  return {
    id: s.id,
    title: s.title,
    target: s.target,
    targetNo: s.targetNo,
    // 前端只回显，不猜默认值：缺席归一成「不思考」这件事在后端做一次。
    thinking: s.thinking ?? DEFAULT_THINKING_DEPTH,
    ...(s.agent ? { agent: s.agent } : {}),
    turns: s.turns.map(serializeTurn),
  };
}

export function serializeTurn(t: ChatTurn): SerializedTurn {
  return {
    id: t.id,
    role: t.role,
    content: t.content,
    at: t.at,
    command: t.command,
    attachments: t.attachments?.map(serializeAttachment),
    context: t.context,
    ...(contextMessagesOf(t) ? { fullContext: true } : {}),
    acceptedTo: t.acceptedTo,
    interrupted: t.interrupted,
    error: t.error,
    reasoning: t.reasoning,
    artifact: t.artifact,
    segments: t.segments,
    ...(t.mcp ? { mcp: true } : {}),
    ...(t.agent ? { agent: true } : {}),
    ...(t.agentUsage ? { agentUsage: t.agentUsage } : {}),
    ...(t.agentError ? { agentError: t.agentError } : {}),
    ...(t.agentNotes?.length ? { agentNotes: t.agentNotes } : {}),
    ...(isBuiltinAgentTurn(t) ? { builtinAgent: true } : {}),
  };
}

export function serializeAttachment(a: Attachment): SerializedAttachment {
  return { id: a.id, kind: a.kind, label: a.label, relPath: a.relPath, range: a.range, text: a.text };
}

export function serializeDigest(built: BuiltContext): SerializedDigest {
  return {
    usedTokens: built.usedTokens,
    budget: built.budget,
    clamped: built.budgetClampedByProvider,
    detail: built.detail,
    items: built.items.map(serializeItem),
  };
}

export function serializeItem(i: ContextItem) {
  return {
    id: i.id,
    label: i.label,
    kind: i.kind,
    priority: i.priority,
    tokens: i.tokens,
    status: i.status,
    note: i.note,
    source: i.source,
  };
}

export function describeProvider(config: NovelConfig = readConfig()): string {
  if (!config.active) {
    return config.model || '未选择模型';
  }
  const { profile, model } = config.active;
  return `${providerLabel(profile)} · ${modelLabel(model)}`;
}
