/**
 * ACP 会话生命周期：拉起子进程 → initialize → session/load 或 session/new →
 * prompt / cancel / setOption / close。
 */
import {
  AgentStartError,
  type AgentCommand,
  type AgentExit,
  type AgentHandlers,
  type AgentLaunch,
  type AgentMcpServer,
  type AgentOption,
  type AgentPromptBlock,
  type AgentRuntimeConfig,
  type AgentSessionHandle,
  type AgentStopReason,
  type AgentTurnEnd,
} from './types.js';
import { resolveHarness, type ResolvedHarness } from './harness.js';
import { JsonRpcError, JsonRpcPeer } from './jsonrpc.js';
import {
  applyConfigOptionUpdate,
  normalizeSessionOptions,
  updateOptionCurrent,
  type NormalizedOptions,
} from './options.js';
import { handleElicitationRequest, handlePermissionRequest } from './policy.js';
import { resolveCommand, spawnAcpProcess, type SpawnedProcess } from './process.js';
import { UpdateTranslator } from './translate.js';
import { scoped } from '../runtime/logger.js';

const log = scoped('ACP');

const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_START_TIMEOUT_MS = 60_000;
const DEFAULT_CANCEL_GRACE_MS = 10_000;

interface InitResult {
  protocolVersion?: unknown;
  agentInfo?: { name?: unknown; version?: unknown };
  agentCapabilities?: {
    loadSession?: unknown;
    mcpCapabilities?: { http?: unknown; sse?: unknown };
  };
  authMethods?: { id?: unknown; name?: unknown; description?: unknown }[];
}

export interface OpenSessionInternals {
  baseEnv?: Record<string, string | undefined>;
  cancelGraceMs?: number;
}

/** 启动并完成握手与会话建立；任何阶段失败均清理子进程并抛 AgentStartError。 */
export async function openSession(
  launch: AgentLaunch,
  config: AgentRuntimeConfig,
  handlers: AgentHandlers,
  signal?: AbortSignal,
  internals: OpenSessionInternals = {}
): Promise<AgentSessionHandle> {
  const harness = resolveHarness(launch.harnessId, config, internals.baseEnv);
  if (!harness) {
    throw new AgentStartError('missing', `未知的 agent：${launch.harnessId}`);
  }
  if (harness.lockError) {
    throw new AgentStartError('locked', harness.lockError);
  }
  const resolvedBin = resolveCommand(harness.command, harness.env);
  if (!resolvedBin) {
    throw new AgentStartError(
      'missing',
      `未找到命令 ${harness.command}`,
      harness.installHint ? `安装方式：${harness.installHint}` : undefined
    );
  }

  const startTimeoutMs = config.startTimeoutMs > 0 ? config.startTimeoutMs : DEFAULT_START_TIMEOUT_MS;
  const proc = spawnAcpProcess(resolvedBin, harness.args, launch.cwd, harness.env);
  const peer = new JsonRpcPeer(proc.child.stdout, proc.child.stdin);

  let expectedExit = false;
  let exitInfo: AgentExit | undefined;
  const exited = new Promise<AgentExit>((resolve) => {
    const finish = (code: number | null, sig: NodeJS.Signals | null) => {
      if (exitInfo) return;
      exitInfo = {
        code,
        signal: sig,
        stderrTail: proc.stderrTail.text(),
        expected: expectedExit,
      };
      peer.close('ACP 子进程已退出');
      resolve(exitInfo);
    };
    proc.child.once('exit', (code, sig) => finish(code, sig));
    proc.child.once('error', () => finish(null, null));
  });

  const cleanupOnStartFailure = async () => {
    expectedExit = true;
    peer.close('ACP 启动失败');
    await proc.killTree();
  };

  // 启动阶段统一超时与外部取消。
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let startAborted = false;
  const onStartAbort = () => {
    startAborted = true;
    expectedExit = true;
    peer.close('启动已取消');
    void proc.killTree();
  };
  if (signal?.aborted) {
    await cleanupOnStartFailure();
    throw new AgentStartError('timeout', '启动已取消');
  }
  signal?.addEventListener('abort', onStartAbort, { once: true });
  startTimer = setTimeout(() => {
    timedOut = true;
    expectedExit = true;
    peer.close(`启动超时（${startTimeoutMs}ms）`);
    void proc.killTree();
  }, startTimeoutMs);

  let optionState: NormalizedOptions = { options: [], routes: new Map() };
  let commands: AgentCommand[] = [];
  let replaying = false;

  const translator = new UpdateTranslator({
    isOwnMcp: (tool) => harness.isOwnMcp(tool),
    getOptions: () => optionState,
    setOptions: (next) => {
      optionState = next;
    },
    setCommands: (next) => {
      commands = next;
    },
  });

  peer.onNotification('session/update', (params) => {
    // session/load 回放期间吞掉全部历史事件，避免重复刷屏。
    if (replaying) return;
    if (!params || typeof params !== 'object') return;
    const update = (params as { update?: unknown }).update;
    for (const ev of translator.translate(update)) {
      try {
        handlers.onEvent(ev);
      } catch (err) {
        log.warn(`onEvent 异常：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });

  peer.onRequest('session/request_permission', (params) =>
    handlePermissionRequest(
      params,
      (id) => translator.getTool(id),
      (tool) => harness.isOwnMcp(tool),
      handlers
    )
  );

  peer.onRequest('elicitation/create', (params) => handleElicitationRequest(params, handlers));

  let initResult: InitResult | undefined;
  try {
    // 1. initialize：写盘与终端能力一律报 false，elicitation 报 form。
    initResult = (await peer.request<InitResult>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
      },
      clientInfo: { name: 'novelwarden', version: '1.0.0' },
    })) as InitResult;

    // 2. 选择本工程 MCP 传输形状并拼装 mcpServers。
    const supportsHttp = initResult?.agentCapabilities?.mcpCapabilities?.http === true;
    const projectServer = supportsHttp ? launch.project.http : launch.project.stdio;
    if (!projectServer) {
      throw new AgentStartError(
        'protocol',
        `agent「${harness.name}」不支持 HTTP MCP，且宿主未提供 stdio 桥接`,
        undefined,
        proc.stderrTail.text()
      );
    }
    const wireMcpServers = [projectServer, ...launch.extraMcpServers].map(toWireMcpServer);

    // 3. session/load（若给了 resumeId 且 agent 支持 loadSession）或 session/new。
    const sessionMeta = harness.buildSessionMeta(launch.systemAppend);
    const baseSessionParams: Record<string, unknown> = {
      cwd: launch.cwd,
      mcpServers: wireMcpServers,
      ...(sessionMeta ? { _meta: sessionMeta } : {}),
    };

    let sessionId = '';
    let resumed = false;
    let sessionResp: Record<string, unknown> | undefined;

    const canLoad = Boolean(launch.resumeId) && initResult?.agentCapabilities?.loadSession === true;
    if (canLoad && launch.resumeId) {
      replaying = true;
      try {
        sessionResp = (await peer.request<Record<string, unknown>>('session/load', {
          ...baseSessionParams,
          sessionId: launch.resumeId,
        })) as Record<string, unknown> | undefined;
        sessionId = launch.resumeId;
        resumed = true;
      } catch (err) {
        if (isAuthRequiredError(err)) {
          throw buildAuthError(harness, initResult, proc.stderrTail.text());
        }
        // load 失败回落 session/new，resumed=false。
        log.warn(`session/load 失败，回落到 session/new：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        replaying = false;
      }
    }

    if (!resumed) {
      try {
        sessionResp = (await peer.request<Record<string, unknown>>('session/new', baseSessionParams)) as
          | Record<string, unknown>
          | undefined;
      } catch (err) {
        if (isAuthRequiredError(err)) {
          throw buildAuthError(harness, initResult, proc.stderrTail.text());
        }
        throw err;
      }
      const sid = typeof sessionResp?.sessionId === 'string' ? sessionResp.sessionId : '';
      if (!sid) {
        throw new AgentStartError('protocol', 'session/new 未返回有效的 sessionId', undefined, proc.stderrTail.text());
      }
      sessionId = sid;
    }

    optionState = normalizeSessionOptions(sessionResp);
    clearTimeout(startTimer);
    startTimer = undefined;
    signal?.removeEventListener('abort', onStartAbort);

    const agentName = formatAgentName(initResult, harness);
    const session = new AcpSession({
      sessionId,
      resumed,
      agentName,
      harness,
      launch,
      peer,
      proc,
      exited,
      handlers,
      markExpectedExit: () => {
        expectedExit = true;
      },
      getOptionState: () => optionState,
      setOptionState: (next) => {
        optionState = next;
      },
      getCommands: () => commands,
      cancelGraceMs: internals.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS,
    });

    // 4. 恢复上次选项：设不上的忽略并发 warn notice，不阻断启动。
    if (launch.options) {
      for (const [id, value] of Object.entries(launch.options)) {
        try {
          await session.setOption(id, value);
        } catch (err) {
          handlers.onEvent({
            kind: 'notice',
            level: 'warn',
            text: `未能恢复选项 ${id}=${value}：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    }

    return session;
  } catch (err) {
    if (startTimer) clearTimeout(startTimer);
    signal?.removeEventListener('abort', onStartAbort);
    await cleanupOnStartFailure();

    if (err instanceof AgentStartError) throw err;
    const tail = proc.stderrTail.text();
    if (timedOut) {
      throw new AgentStartError('timeout', `启动 ${harness.name} 超时（${startTimeoutMs}ms）`, undefined, tail);
    }
    if (startAborted) {
      throw new AgentStartError('timeout', `启动 ${harness.name} 已取消`, undefined, tail);
    }
    if (isAuthRequiredError(err)) {
      throw buildAuthError(harness, initResult, tail);
    }
    if (exitInfo || proc.child.exitCode !== null || proc.child.signalCode !== null) {
      throw new AgentStartError(
        'crash',
        `${harness.name} 启动期间异常退出（code=${proc.child.exitCode ?? 'null'}）`,
        undefined,
        tail
      );
    }
    throw new AgentStartError(
      'protocol',
      `${harness.name} 握手失败：${err instanceof Error ? err.message : String(err)}`,
      undefined,
      tail
    );
  }
}

interface AcpSessionInit {
  sessionId: string;
  resumed: boolean;
  agentName: string;
  harness: ResolvedHarness;
  launch: AgentLaunch;
  peer: JsonRpcPeer;
  proc: SpawnedProcess;
  exited: Promise<AgentExit>;
  handlers: AgentHandlers;
  markExpectedExit: () => void;
  getOptionState: () => NormalizedOptions;
  setOptionState: (next: NormalizedOptions) => void;
  getCommands: () => AgentCommand[];
  cancelGraceMs: number;
}

class AcpSession implements AgentSessionHandle {
  readonly sessionId: string;
  readonly resumed: boolean;
  readonly agentName: string;
  readonly exited: Promise<AgentExit>;

  private systemAppendSent: boolean;
  private closed = false;

  constructor(private readonly deps: AcpSessionInit) {
    this.sessionId = deps.sessionId;
    this.resumed = deps.resumed;
    this.agentName = deps.agentName;
    this.exited = deps.exited;
    // 支持原生 systemPrompt 或续会话时无需再并进首轮 prompt。
    this.systemAppendSent = deps.harness.supportsSystemPrompt || deps.resumed || !deps.launch.systemAppend.trim();
  }

  get options(): AgentOption[] {
    return this.deps.getOptionState().options;
  }

  get commands(): AgentCommand[] {
    return this.deps.getCommands();
  }

  async prompt(blocks: AgentPromptBlock[], signal: AbortSignal): Promise<AgentTurnEnd> {
    if (signal.aborted) {
      return { stopReason: 'cancelled' };
    }

    const wireBlocks = blocks.map(toWireContentBlock);
    if (!this.systemAppendSent && this.deps.launch.systemAppend.trim()) {
      wireBlocks.unshift({ type: 'text', text: this.deps.launch.systemAppend });
      this.systemAppendSent = true;
    }

    let cancelTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelSent = false;
    const onAbort = () => {
      if (cancelSent) return;
      cancelSent = true;
      this.deps.peer.notify('session/cancel', { sessionId: this.sessionId });
      cancelTimer = setTimeout(() => {
        log.warn(`session/cancel 超过 ${this.deps.cancelGraceMs}ms 未返回，强制结束子进程`);
        void this.close();
      }, this.deps.cancelGraceMs);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const resp = (await this.deps.peer.request<Record<string, unknown>>('session/prompt', {
        sessionId: this.sessionId,
        prompt: wireBlocks,
      })) as Record<string, unknown> | undefined;

      const stopReason = parseStopReason(resp?.stopReason);
      const usage = parsePromptUsage(resp?.usage);
      return usage ? { stopReason, usage } : { stopReason };
    } catch (err) {
      // 如果因取消超时被我们强杀，按 cancelled 收尾。
      if (cancelSent) {
        return { stopReason: 'cancelled' };
      }
      throw err;
    } finally {
      if (cancelTimer) clearTimeout(cancelTimer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async setOption(id: string, value: string): Promise<void> {
    const state = this.deps.getOptionState();
    const route = state.routes.get(id);
    if (!route) {
      throw new Error(`选项不存在：${id}`);
    }

    if (route === 'config_option') {
      const resp = (await this.deps.peer.request<Record<string, unknown>>('session/set_config_option', {
        sessionId: this.sessionId,
        configId: id,
        value,
      })) as Record<string, unknown> | undefined;
      if (resp && Array.isArray(resp.configOptions)) {
        const next = applyConfigOptionUpdate(this.deps.getOptionState(), resp.configOptions);
        this.deps.setOptionState(next);
        this.deps.handlers.onEvent({ kind: 'options', options: next.options });
      } else {
        const next = updateOptionCurrent(this.deps.getOptionState(), id, value);
        this.deps.setOptionState(next);
      }
      return;
    }

    if (route === 'mode') {
      await this.deps.peer.request('session/set_mode', {
        sessionId: this.sessionId,
        modeId: value,
      });
      const next = updateOptionCurrent(this.deps.getOptionState(), id, value);
      this.deps.setOptionState(next);
      return;
    }

    await this.deps.peer.request('session/set_model', {
      sessionId: this.sessionId,
      modelId: value,
    });
    const next = updateOptionCurrent(this.deps.getOptionState(), id, value);
    this.deps.setOptionState(next);
  }

  async close(): Promise<void> {
    if (this.closed) {
      await this.exited;
      return;
    }
    this.closed = true;
    this.deps.markExpectedExit();
    try {
      this.deps.launch.project.revoke();
    } catch {
      /* revoke 异常不阻断清理 */
    }
    this.deps.peer.close('会话已关闭');
    await this.deps.proc.killTree();
    await this.exited;
  }
}

/**
 * 转换成 ACP 线格式的 McpServer：
 * - http 保留 `type: 'http'`；
 * - stdio 在 ACP 规范中不带 `type` 字段（claude-agent-acp 会按 `!("type" in server)` 识别 stdio）。
 */
function toWireMcpServer(server: AgentMcpServer): Record<string, unknown> {
  if (server.type === 'http') {
    return {
      type: 'http',
      name: server.name,
      url: server.url,
      headers: server.headers,
    };
  }
  return {
    name: server.name,
    command: server.command,
    args: server.args,
    env: server.env,
  };
}

function toWireContentBlock(block: AgentPromptBlock): Record<string, unknown> {
  if (block.type === 'text') {
    return { type: 'text', text: block.text };
  }
  if (block.type === 'resource') {
    return {
      type: 'resource',
      resource: {
        uri: block.uri,
        text: block.text,
        ...(block.mimeType ? { mimeType: block.mimeType } : {}),
      },
    };
  }
  return { type: 'resource_link', uri: block.uri, name: block.name };
}

function parseStopReason(raw: unknown): AgentStopReason {
  if (
    raw === 'end_turn' ||
    raw === 'max_tokens' ||
    raw === 'max_turn_requests' ||
    raw === 'refusal' ||
    raw === 'cancelled'
  ) {
    return raw;
  }
  return 'end_turn';
}

function parsePromptUsage(raw: unknown): AgentTurnEnd['usage'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown };
  const inputTokens = typeof u.inputTokens === 'number' ? u.inputTokens : undefined;
  const outputTokens = typeof u.outputTokens === 'number' ? u.outputTokens : undefined;
  const totalTokens = typeof u.totalTokens === 'number' ? u.totalTokens : undefined;
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function isAuthRequiredError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof JsonRpcError) {
    const dataCode = (err.data as { code?: unknown } | undefined)?.code;
    if (dataCode === 'auth_required' || err.code === -32000 && /auth/i.test(err.message)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /auth[_-]?required|authentication\s+required|not\s+logged\s*in|unauthorized/i.test(msg);
}

function buildAuthError(
  harness: ResolvedHarness,
  initResult: InitResult | undefined,
  stderrTail: string
): AgentStartError {
  const methods = (initResult?.authMethods ?? [])
    .map((m) => (typeof m.name === 'string' && m.name ? m.name : typeof m.id === 'string' ? m.id : ''))
    .filter(Boolean);
  const methodText = methods.length > 0 ? `可用登录方式：${methods.join(' / ')}。` : '';
  const hint = `${methodText}${harness.loginHint}`;
  return new AgentStartError('auth', `${harness.name} 尚未登录，请先完成认证`, hint, stderrTail);
}

function formatAgentName(initResult: InitResult | undefined, harness: ResolvedHarness): string {
  const name = typeof initResult?.agentInfo?.name === 'string' && initResult.agentInfo.name
    ? initResult.agentInfo.name
    : harness.name;
  const version = typeof initResult?.agentInfo?.version === 'string' && initResult.agentInfo.version
    ? initResult.agentInfo.version
    : '';
  return version ? `${name} ${version}` : name;
}
