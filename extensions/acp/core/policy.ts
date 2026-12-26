/**
 * ACP 权限与表单询问（elicitation）策略。
 *
 * 写盘边界（设计决定 2）：
 * 1. 本工程 MCP（ownMcp=true，判据见 harness.ts：先认结构化字段，标题里夹着名字不算）→ 自动放行（选 allow_once）；写盘照旧走 controller/mcp.ts 的代答+改动账+撤销。
 * 2. 只读/检索/思考/抓取（read / search / think / fetch）→ 自动放行（选 allow_once）。
 * 3. 原生写盘/删除/移动/执行（edit / delete / move / execute）→ 直接拒绝并发 warn 级 notice。
 * 4. 其余未知类型 → 交给 handlers.onPermission 问作者；问不到或异常一律拒绝。
 */
import type {
  AgentElicitationAnswer,
  AgentEvent,
  AgentHandlers,
  AgentPermissionRequest,
} from './types.js';
import type { ToolProbe } from './harness.js';
import { scoped } from '../../../src/core/runtime/logger.js';

const log = scoped('ACP');

const AUTO_ALLOW_KINDS = new Set(['read', 'search', 'think', 'fetch']);
const AUTO_DENY_KINDS = new Set(['edit', 'delete', 'move', 'execute']);

interface RawPermissionOption {
  optionId?: unknown;
  name?: unknown;
  kind?: unknown;
}

export interface RawPermissionRequest {
  sessionId?: unknown;
  toolCall?: {
    toolCallId?: unknown;
    title?: unknown;
    kind?: unknown;
    name?: unknown;
    rawInput?: unknown;
    locations?: unknown;
    _meta?: Record<string, unknown>;
  };
  options?: unknown;
}

export interface PermissionOutcomeResponse {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
}

export async function handlePermissionRequest(
  raw: unknown,
  lookupTool: (toolCallId: string) => ToolProbe | undefined,
  isOwnMcp: (tool: ToolProbe) => boolean,
  handlers: AgentHandlers
): Promise<PermissionOutcomeResponse> {
  const req = (raw && typeof raw === 'object' ? raw : {}) as RawPermissionRequest;
  const tc = req.toolCall ?? {};
  const toolCallId = typeof tc.toolCallId === 'string' ? tc.toolCallId : '';
  const known = toolCallId ? lookupTool(toolCallId) : undefined;

  const probe: ToolProbe = {
    name: (typeof tc.name === 'string' ? tc.name : undefined) ?? known?.name,
    title: (typeof tc.title === 'string' ? tc.title : undefined) ?? known?.title,
    kind: (typeof tc.kind === 'string' ? tc.kind : undefined) ?? known?.kind,
    rawInput: tc.rawInput !== undefined ? tc.rawInput : known?.rawInput,
    meta: tc._meta ?? known?.meta,
  };

  const options = parseOptions(req.options);
  const title = probe.title || probe.name || '未命名工具';
  const toolKind = probe.kind;

  // 1. 本工程 MCP 优先放行（含 agy 以 kind="execute" 上报的 call_mcp_tool）。
  if (isOwnMcp(probe)) {
    return selectByKinds(options, ['allow_once', 'allow_always']);
  }

  // 2. 只读类工具放行。
  if (toolKind && AUTO_ALLOW_KINDS.has(toolKind)) {
    return selectByKinds(options, ['allow_once', 'allow_always']);
  }

  // 3. 原生写盘与执行直接拒绝并发 warn notice。
  if (toolKind && AUTO_DENY_KINDS.has(toolKind)) {
    log.warn(`已拦截 agent 原生写盘/执行请求（kind=${toolKind}）`);
    safeEmit(handlers.onEvent, {
      kind: 'notice',
      level: 'warn',
      text: `已拦截外部 agent 的原生${kindLabel(toolKind)}操作「${title}」（工程修改须经 Novelwarden 工具完成）`,
    });
    return rejectFromOptions(options);
  }

  // 4. 其余类型交由作者决定；问不到或抛错一律拒绝。
  const askReq: AgentPermissionRequest = {
    title,
    ...(toolKind ? { toolKind } : {}),
    ...(formatPermissionDetail(tc) ? { detail: formatPermissionDetail(tc) } : {}),
    options,
  };
  try {
    const answer = await handlers.onPermission(askReq);
    if (answer && 'optionId' in answer && typeof answer.optionId === 'string' && answer.optionId) {
      return { outcome: { outcome: 'selected', optionId: answer.optionId } };
    }
    return rejectFromOptions(options);
  } catch (err) {
    log.warn(`询问作者权限失败，默认拒绝：${err instanceof Error ? err.message : String(err)}`);
    return rejectFromOptions(options);
  }
}

export async function handleElicitationRequest(
  raw: unknown,
  handlers: AgentHandlers
): Promise<AgentElicitationAnswer> {
  if (!raw || typeof raw !== 'object') return { action: 'cancel' };
  const req = raw as { mode?: unknown; message?: unknown; requestedSchema?: unknown };
  if (req.mode !== 'form') {
    return { action: 'cancel' };
  }
  const message = typeof req.message === 'string' ? req.message : '';
  const schema =
    req.requestedSchema && typeof req.requestedSchema === 'object' && !Array.isArray(req.requestedSchema)
      ? (req.requestedSchema as Record<string, unknown>)
      : {};
  try {
    const ans = await handlers.onElicitation({ message, schema });
    if (ans && ans.action === 'accept' && ans.content && typeof ans.content === 'object') {
      return { action: 'accept', content: ans.content };
    }
    if (ans && (ans.action === 'decline' || ans.action === 'cancel')) {
      return { action: ans.action };
    }
    return { action: 'cancel' };
  } catch (err) {
    log.warn(`处理 elicitation 失败，返回 cancel：${err instanceof Error ? err.message : String(err)}`);
    return { action: 'cancel' };
  }
}

function parseOptions(raw: unknown): AgentPermissionRequest['options'] {
  if (!Array.isArray(raw)) return [];
  const out: AgentPermissionRequest['options'] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as RawPermissionOption;
    if (typeof o.optionId !== 'string' || !o.optionId) continue;
    const kind = o.kind;
    if (kind !== 'allow_once' && kind !== 'allow_always' && kind !== 'reject_once' && kind !== 'reject_always') {
      continue;
    }
    out.push({
      id: o.optionId,
      name: typeof o.name === 'string' && o.name ? o.name : o.optionId,
      kind,
    });
  }
  return out;
}

function selectByKinds(
  options: AgentPermissionRequest['options'],
  preferredKinds: readonly AgentPermissionRequest['options'][number]['kind'][]
): PermissionOutcomeResponse {
  for (const k of preferredKinds) {
    const hit = options.find((o) => o.kind === k);
    if (hit) return { outcome: { outcome: 'selected', optionId: hit.id } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

function rejectFromOptions(options: AgentPermissionRequest['options']): PermissionOutcomeResponse {
  for (const k of ['reject_once', 'reject_always'] as const) {
    const hit = options.find((o) => o.kind === k);
    if (hit) return { outcome: { outcome: 'selected', optionId: hit.id } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

function kindLabel(kind: string): string {
  switch (kind) {
    case 'edit':
      return '写盘/编辑';
    case 'delete':
      return '删除';
    case 'move':
      return '移动';
    case 'execute':
      return '命令执行';
    default:
      return kind;
  }
}

function formatPermissionDetail(tc: NonNullable<RawPermissionRequest['toolCall']>): string | undefined {
  if (Array.isArray(tc.locations) && tc.locations.length > 0) {
    const p = (tc.locations[0] as { path?: unknown })?.path;
    if (typeof p === 'string' && p) return p;
  }
  if (tc.rawInput && typeof tc.rawInput === 'object' && !Array.isArray(tc.rawInput)) {
    const r = tc.rawInput as Record<string, unknown>;
    for (const k of ['path', 'file_path', 'command', 'url']) {
      if (typeof r[k] === 'string' && r[k]) return String(r[k]);
    }
  }
  return undefined;
}

function safeEmit(onEvent: (e: AgentEvent) => void, event: AgentEvent): void {
  try {
    onEvent(event);
  } catch {
    /* 回调异常不影响权限应答 */
  }
}
