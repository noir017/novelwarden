/**
 * ACP `session/update` → `AgentEvent` 翻译器。
 *
 * 关键规则：
 * - `tool_call` 与后续 `tool_call_update` 按 `toolCallId` 合并成最新状态再发事件。
 * - `ownMcp` 由当前 harness 的配方判定，并在首次命中后沿用到后续 update。
 * - `user_message_chunk` 与认不出的 update 类型一律忽略不崩（第 1 条）。
 */
import type { AgentCommand, AgentEvent, AgentPlanEntry } from './types.js';
import type { ToolProbe } from './harness.js';
import { applyConfigOptionUpdate, applyCurrentModeUpdate, type NormalizedOptions } from './options.js';

interface ToolState {
  id: string;
  name?: string;
  title: string;
  toolKind?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: unknown[];
  meta?: Record<string, unknown>;
  ownMcp: boolean;
}

export interface TranslateContext {
  isOwnMcp(tool: ToolProbe): boolean;
  getOptions(): NormalizedOptions;
  setOptions(next: NormalizedOptions): void;
  setCommands(commands: AgentCommand[]): void;
}

export class UpdateTranslator {
  private readonly tools = new Map<string, ToolState>();

  constructor(private readonly ctx: TranslateContext) {}

  /** 供权限策略查询已知 tool_call 的上下文（如 ownMcp / kind / title）。 */
  getTool(toolCallId: string): ToolState | undefined {
    return this.tools.get(toolCallId);
  }

  translate(rawUpdate: unknown): AgentEvent[] {
    if (!rawUpdate || typeof rawUpdate !== 'object' || Array.isArray(rawUpdate)) {
      return [];
    }
    const u = rawUpdate as Record<string, unknown>;
    const kind = u.sessionUpdate;
    if (typeof kind !== 'string') return [];

    switch (kind) {
      case 'user_message_chunk':
        return [];

      case 'agent_message_chunk': {
        const text = extractChunkText(u.content);
        return text ? [{ kind: 'text', text }] : [];
      }

      case 'agent_thought_chunk': {
        const text = extractChunkText(u.content);
        return text ? [{ kind: 'thought', text }] : [];
      }

      case 'tool_call':
      case 'tool_call_update': {
        const ev = this.mergeTool(u);
        return ev ? [ev] : [];
      }

      case 'plan': {
        const entries = parsePlanEntries(u.entries);
        return [{ kind: 'plan', entries }];
      }

      case 'available_commands_update': {
        const commands = parseCommands(u.availableCommands);
        this.ctx.setCommands(commands);
        return [{ kind: 'commands', commands }];
      }

      case 'config_option_update': {
        const next = applyConfigOptionUpdate(this.ctx.getOptions(), u.configOptions);
        this.ctx.setOptions(next);
        return [{ kind: 'options', options: next.options }];
      }

      case 'current_mode_update': {
        if (typeof u.currentModeId !== 'string' || !u.currentModeId) return [];
        const next = applyCurrentModeUpdate(this.ctx.getOptions(), u.currentModeId);
        this.ctx.setOptions(next);
        return [{ kind: 'options', options: next.options }];
      }

      case 'usage_update': {
        const usedTokens = typeof u.used === 'number' ? u.used : undefined;
        const contextSize = typeof u.size === 'number' ? u.size : undefined;
        const rawCost = u.cost as { amount?: unknown; currency?: unknown } | null | undefined;
        const cost =
          rawCost && typeof rawCost === 'object' && typeof rawCost.amount === 'number' && typeof rawCost.currency === 'string'
            ? { amount: rawCost.amount, currency: rawCost.currency }
            : undefined;
        return [{
          kind: 'usage',
          ...(usedTokens !== undefined ? { usedTokens } : {}),
          ...(contextSize !== undefined ? { contextSize } : {}),
          ...(cost ? { cost } : {}),
        }];
      }

      default:
        // 认不出的 update 类型容错忽略（第 1 条）。
        return [];
    }
  }

  private mergeTool(u: Record<string, unknown>): AgentEvent | undefined {
    const id = typeof u.toolCallId === 'string' ? u.toolCallId : '';
    if (!id) return undefined;

    const prev = this.tools.get(id);
    const name = typeof u.name === 'string' && u.name ? u.name : prev?.name;
    const title = typeof u.title === 'string' && u.title ? u.title : prev?.title ?? name ?? id;
    const toolKind = typeof u.kind === 'string' && u.kind ? u.kind : prev?.toolKind;
    const status = parseToolStatus(u.status) ?? prev?.status ?? 'pending';
    const rawInput = u.rawInput !== undefined ? u.rawInput : prev?.rawInput;
    const rawOutput = u.rawOutput !== undefined ? u.rawOutput : prev?.rawOutput;
    const locations = Array.isArray(u.locations) ? u.locations : prev?.locations;
    const meta =
      u._meta && typeof u._meta === 'object' && !Array.isArray(u._meta)
        ? { ...(prev?.meta ?? {}), ...(u._meta as Record<string, unknown>) }
        : prev?.meta;

    const ownMcp =
      prev?.ownMcp ||
      this.ctx.isOwnMcp({ name, title, kind: toolKind, rawInput, meta });

    // agy 的 call_mcp_tool 会以 title="Bash" / kind="execute" 出现，把可读标题矫正为实际工具名。
    const displayTitle = formatAgyMcpTitle(rawInput) ?? title;

    const state: ToolState = {
      id,
      name,
      title: displayTitle,
      toolKind,
      status,
      rawInput,
      rawOutput,
      locations,
      meta,
      ownMcp,
    };
    this.tools.set(id, state);

    const detail = formatToolDetail(state);
    return {
      kind: 'tool',
      id: state.id,
      title: state.title,
      ...(state.toolKind ? { toolKind: state.toolKind } : {}),
      status: state.status,
      ...(detail ? { detail } : {}),
      ownMcp: state.ownMcp,
    };
  }
}

function formatAgyMcpTitle(rawInput: unknown): string | undefined {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return undefined;
  const r = rawInput as Record<string, unknown>;
  if (typeof r.ServerName === 'string' && typeof r.ToolName === 'string' && r.ServerName && r.ToolName) {
    return `${r.ServerName}:${r.ToolName}`;
  }
  return undefined;
}

function extractChunkText(content: unknown): string {
  if (!content || typeof content !== 'object') return '';
  const c = content as { type?: unknown; text?: unknown };
  return c.type === 'text' && typeof c.text === 'string' ? c.text : '';
}

function parseToolStatus(raw: unknown): ToolState['status'] | undefined {
  if (raw === 'pending' || raw === 'in_progress' || raw === 'completed' || raw === 'failed') {
    return raw;
  }
  return undefined;
}

function parsePlanEntries(raw: unknown): AgentPlanEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentPlanEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as { content?: unknown; status?: unknown; priority?: unknown };
    if (typeof e.content !== 'string') continue;
    const status: AgentPlanEntry['status'] =
      e.status === 'pending' || e.status === 'in_progress' || e.status === 'completed' ? e.status : 'pending';
    const priority: AgentPlanEntry['priority'] | undefined =
      e.priority === 'high' || e.priority === 'medium' || e.priority === 'low' ? e.priority : undefined;
    out.push(priority ? { content: e.content, status, priority } : { content: e.content, status });
  }
  return out;
}

function parseCommands(raw: unknown): AgentCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const c = item as { name?: unknown; description?: unknown; input?: { hint?: unknown } };
    if (typeof c.name !== 'string' || !c.name) continue;
    const description = typeof c.description === 'string' && c.description ? c.description : undefined;
    const hint = typeof c.input?.hint === 'string' && c.input.hint ? c.input.hint : undefined;
    out.push({
      name: c.name,
      ...(description ? { description } : {}),
      ...(hint ? { hint } : {}),
    });
  }
  return out;
}

function formatToolDetail(state: ToolState): string | undefined {
  if (state.locations && state.locations.length > 0) {
    const first = state.locations[0] as { path?: unknown };
    if (typeof first?.path === 'string' && first.path) {
      return clip(first.path, 160);
    }
  }
  if (state.rawInput && typeof state.rawInput === 'object' && !Array.isArray(state.rawInput)) {
    const input = state.rawInput as Record<string, unknown>;
    const argSource =
      typeof input.ServerName === 'string' && input.Arguments && typeof input.Arguments === 'object'
        ? (input.Arguments as Record<string, unknown>)
        : input;
    for (const key of ['path', 'file_path', 'filePath', 'pattern', 'query', 'command', 'url']) {
      if (typeof argSource[key] === 'string' && argSource[key]) {
        return clip(String(argSource[key]), 160);
      }
    }
  }
  return undefined;
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
