/**
 * 托管 ACP agent 设置的容错归一与读取（挂在全局 `config.json` 的 `agents` 字段下）。
 */
import { readRawSettings } from '../../src/core/config';
import { scoped } from '../../src/core/runtime/logger';
import { AgentMcpServer, AgentRuntimeConfig, PROJECT_MCP_NAME } from './core/types';

const log = scoped('配置');

/** 托管 ACP agent 相关数值项的合法范围与缺省值。 */
export const AGENT_START_TIMEOUT_RANGE = { min: 5000, max: 600000, def: 60000 };
export const AGENT_IDLE_MINUTES_RANGE = { min: 1, max: 1440, def: 15 };
export const AGENT_MAX_LIVE_RANGE = { min: 1, max: 20, def: 3 };

/** 托管 ACP agent 的完整设置（落盘并经容错归一）。 */
export interface AgentsSettings extends AgentRuntimeConfig {
  /** 托管进程空闲多久后自动回收（分钟），缺省 15。 */
  idleMinutes: number;
  /** 同时允许存活的托管进程上限，超了回收最久未用的，缺省 3。 */
  maxLive: number;
  /** 作者在设置里另配的外部 MCP 服务（本工程 `novelwarden-project` 由运行时自动注入）。 */
  extraMcpServers: AgentMcpServer[];
}

const clampWarned = new Map<string, unknown>();

function clamp(label: string, value: unknown, range: { min: number; max: number; def: number }): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return range.def;
  }
  const n = Math.floor(value);
  const bounded = Math.min(range.max, Math.max(range.min, n));
  if (bounded !== n && clampWarned.get(label) !== n) {
    clampWarned.set(label, n);
    log.warn(`${label} 设为 ${n}，超出 ${range.min}~${range.max}，按 ${bounded} 生效`);
  }
  return bounded;
}

/**
 * 托管 ACP agent 设置的容错归一（第 1 条）：字段缺失、类型不对、越界或非法条目一律清洗，绝不抛。
 * - `overrides`：忽略空键与非法字段；`args` 只留字符串，`env` 只留字符串键值对。
 * - `custom`：要求非空 `id`，且 `command` 或 `connect.url` 二选一，重复 `id` 保留首个，`selfLocked` 严格要求布尔 `true`。
 * - `extraMcpServers`：按 http / stdio 形状校验，自动剔除与本工程保留名 `novelwarden-project` 冲突的项。
 */
export function normalizeAgentsSettings(raw: unknown): AgentsSettings {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

  const overrides: AgentRuntimeConfig['overrides'] = {};
  if (src.overrides && typeof src.overrides === 'object' && !Array.isArray(src.overrides)) {
    for (const [key, val] of Object.entries(src.overrides as Record<string, unknown>)) {
      const id = key.trim();
      if (!id || !val || typeof val !== 'object' || Array.isArray(val)) {
        continue;
      }
      const item = val as Record<string, unknown>;
      const command = typeof item.command === 'string' && item.command.trim() ? item.command.trim() : undefined;
      const args = Array.isArray(item.args)
        ? item.args.filter((a): a is string => typeof a === 'string')
        : undefined;
      const env = normalizeStringMap(item.env);
      if (command !== undefined || args !== undefined || env !== undefined) {
        overrides[id] = {
          ...(command !== undefined ? { command } : {}),
          ...(args !== undefined ? { args } : {}),
          ...(env !== undefined ? { env } : {}),
        };
      }
    }
  }

  const custom: AgentRuntimeConfig['custom'] = [];
  const seenCustom = new Set<string>();
  if (Array.isArray(src.custom)) {
    for (const entry of src.custom) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        continue;
      }
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const command = typeof item.command === 'string' ? item.command.trim() : '';
      const connect = normalizeAgentConnect(item.connect);
      if (!id || (!command && !connect) || seenCustom.has(id)) {
        continue;
      }
      seenCustom.add(id);
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
      const toolsVia = item.toolsVia === 'external' ? ('external' as const) : undefined;
      if (connect) {
        custom.push({
          id,
          name,
          connect,
          selfLocked: item.selfLocked === true,
          ...(toolsVia ? { toolsVia } : {}),
        });
      } else {
        const args = Array.isArray(item.args) ? item.args.filter((a): a is string => typeof a === 'string') : [];
        const env = normalizeStringMap(item.env) ?? {};
        custom.push({
          id,
          name,
          command,
          args,
          env,
          selfLocked: item.selfLocked === true,
          ...(toolsVia ? { toolsVia } : {}),
        });
      }
    }
  }

  const extraMcpServers: AgentMcpServer[] = [];
  const seenMcp = new Set<string>([PROJECT_MCP_NAME]);
  if (Array.isArray(src.extraMcpServers)) {
    for (const entry of src.extraMcpServers) {
      const parsed = normalizeMcpServer(entry);
      if (!parsed || seenMcp.has(parsed.name)) {
        continue;
      }
      seenMcp.add(parsed.name);
      extraMcpServers.push(parsed);
    }
  }

  return {
    overrides,
    custom,
    startTimeoutMs: clamp('Agent 启动超时(ms)', src.startTimeoutMs, AGENT_START_TIMEOUT_RANGE),
    idleMinutes: clamp('Agent 空闲回收(分钟)', src.idleMinutes, AGENT_IDLE_MINUTES_RANGE),
    maxLive: clamp('Agent 最大同时进程数', src.maxLive, AGENT_MAX_LIVE_RANGE),
    extraMcpServers,
  };
}

/** 读出完整的托管 ACP agent 设置（含空闲回收、上限与额外 MCP）。 */
export function readAgentsSettings(): AgentsSettings {
  return normalizeAgentsSettings(readRawSettings().agents);
}

/** 读出给 `acp` 运行时（`createAcpRuntime`）使用的配置子集。 */
export function readAgentRuntimeConfig(): AgentRuntimeConfig {
  const s = readAgentsSettings();
  return {
    overrides: s.overrides,
    custom: s.custom,
    startTimeoutMs: s.startTimeoutMs,
  };
}

function normalizeStringMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k.trim() && typeof v === 'string') {
      out[k.trim()] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeAgentConnect(raw: unknown): AgentRuntimeConfig['custom'][number]['connect'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  const url = typeof o.url === 'string' ? o.url.trim() : '';
  if (!url) {
    return undefined;
  }
  const tokenFile = typeof o.tokenFile === 'string' && o.tokenFile.trim() ? o.tokenFile.trim() : undefined;
  const tokenEnv = typeof o.tokenEnv === 'string' && o.tokenEnv.trim() ? o.tokenEnv.trim() : undefined;
  const tokenMetaPath =
    typeof o.tokenMetaPath === 'string' && o.tokenMetaPath.trim() ? o.tokenMetaPath.trim() : undefined;
  const meta =
    o.meta && typeof o.meta === 'object' && !Array.isArray(o.meta)
      ? (JSON.parse(JSON.stringify(o.meta)) as Record<string, unknown>)
      : undefined;
  return {
    url,
    ...(tokenFile ? { tokenFile } : {}),
    ...(tokenEnv ? { tokenEnv } : {}),
    ...(tokenMetaPath ? { tokenMetaPath } : {}),
    ...(meta ? { meta } : {}),
  };
}

function normalizeNameValueList(raw: unknown): { name: string; value: string }[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: { name: string; value: string }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const o = item as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!name || typeof o.value !== 'string') {
      continue;
    }
    out.push({ name, value: o.value });
  }
  return out;
}

function normalizeMcpServer(raw: unknown): AgentMcpServer | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name) {
    return undefined;
  }
  if (o.type === 'http') {
    const url = typeof o.url === 'string' ? o.url.trim() : '';
    if (!url) {
      return undefined;
    }
    return { type: 'http', name, url, headers: normalizeNameValueList(o.headers) };
  }
  if (o.type === 'stdio') {
    const command = typeof o.command === 'string' ? o.command.trim() : '';
    if (!command) {
      return undefined;
    }
    const args = Array.isArray(o.args) ? o.args.filter((a): a is string => typeof a === 'string') : [];
    return { type: 'stdio', name, command, args, env: normalizeNameValueList(o.env) };
  }
  return undefined;
}
