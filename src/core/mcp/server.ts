/**
 * MCP server：**把 `tools/` 那套工具端给外部 agent**（Claude Code、Codex……）。
 *
 * 这一层只懂协议：JSON-RPC 的那几个方法、会话、取消。它不认识 `Workspace`、
 * `DraftStore`、任何一个具体工具——工具清单是一份 `ToolSpec[]`，执行交给
 * {@link McpBackend}（[controller/mcp.ts](../controller/mcp.ts) 绑在当前工程上的那一份）。
 * 传输在 [http.ts](http.ts)。
 *
 * 唯一在选书之前分流的是匿名取稿（`blind:引用`）：认不认、回什么都由 `runtime/blindShares.ts` 的 `blindRead` 判，
 * 这里只把工具名与参数递过去，它认了就原样回，不取执行端、不贴简报——晚一步，选书的报错与简报就会带出书名。
 *
 * ## 支持的方法
 *
 * | 方法 | 做什么 |
 * |---|---|
 * | `initialize` | 协商版本，回 `instructions`（怎么用这几个工具） |
 * | `ping` | 回 `{}` |
 * | `tools/list` | 全部工具，带 `readOnlyHint` / `destructiveHint` |
 * | `tools/call` | 执行；出错照 MCP 的约定回 `isError`，不回 JSON-RPC 错误 |
 * | `notifications/cancelled` | 中断那一次调用（生成会停在半路） |
 *
 * 没有 resources / prompts / sampling：用不上，多声明一项能力就多一处宿主会来问的东西。
 *
 * ## 状态简报跟着工具结果走（第 20 条）
 *
 * MCP 没有「每回合往 system 里注入」这个口子，于是状态机给出的那份简报贴在工具结果
 * 末尾——**只在它变了的时候贴**：会话的第一次调用必贴，之后与上一次贴出去的那份逐字比，
 * 一样就不贴。连读十份文件不会被同一段简报刷十遍，
 * 而写完一章之后下一次调用一定看得到新的「下一步」。没有 `status` 工具的理由照旧：
 * 状态白送，不给模型「要不要查一下」的选择。
 *
 * ## 多本书（[books.ts](books.ts)）
 *
 * 给了 {@link McpServerOptions.books} 时一条连接访问全部小说：每个工具多一个可选参数 `project`、
 * 多一个只读工具 `books`；简报与小本子按书分开记。
 */
import type { ToolSpec } from '../tools/types';
import { blindRead } from '../runtime/blindShares';
import { describeError, scoped } from '../runtime/logger';
import {
  BOOKS_TOOL,
  BOOKS_TOOL_SPEC,
  describeBooks,
  McpBookList,
  selectBook,
  takeProjectArg,
  withProjectParam,
} from './books';

const log = scoped('MCP');

/** 认得的协议版本，新的在前。客户端要的不在表里时回第一个（规范的协商方式）。 */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** 一次 `tools/call` 的结果。 */
export interface McpCallResult {
  text: string;
  isError: boolean;
}

/** 工具调用来源：仅由宿主颁发的授权令牌注入，客户端无法伪造。 */
export interface McpCallOrigin {
  sessionId: string;
}

/**
 * 一条 MCP 会话自己的小本子：执行端想跨调用记点什么（比如这一会话查过哪几章的写前简报）就记在这里，会话没了它也没了。
 * 这一层只负责递过去，**不认识里面的键**（端口不认识具体工具）。客户端不带会话 id 时不给（每个请求一份新的，记了也白记）。
 */
export type McpSessionMemo = Map<string, unknown>;

/** 单次 dispatch 的附加上下文（由传输层从授权令牌注入）。 */
export interface McpDispatchContext {
  /** 宿主锁定的工程根；给出时优先于会话上的 `session.project`。 */
  project?: string;
  /** 调用来源；给出时透传给 `McpBackend.call` 且不在结果末尾重复贴状态简报。 */
  origin?: McpCallOrigin;
}

/**
 * 绑在某一个工程上的执行端。**每次调用现取**（{@link McpServerOptions.backend}）：
 * 作者可能在网页上换了工程，MCP 会话不跟着重连。
 */
export interface McpBackend {
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    origin?: McpCallOrigin,
    /** MCP 客户端在 `initialize` 里报的名字（`clientInfo.name`），没报是 undefined。回复批注时署这个名。 */
    client?: string,
    /** 这条会话的小本子（{@link McpSessionMemo}）；没有会话 id 的请求不给。 */
    memo?: McpSessionMemo
  ): Promise<McpCallResult>;
  /** 现在这本书走到哪了（第 20 条的那份简报）。 */
  brief(): Promise<string>;
  /** 这个执行端绑的工程根。多书时按它分开记简报与小本子；不给按调用点名的书记。 */
  readonly root?: string;
}

export interface McpServerOptions {
  /** 工具清单。与工程无关，没打开工程时 `tools/list` 照样回得出来。 */
  tools: ToolSpec[];
  /**
   * 工程的执行端。`project` 是客户端在 MCP 地址上写的 `?project=<工程目录>`：给了就落到那个工程，
   * 没给由壳决定（独立版：作者最近操作的那个窗口）。那个工程没打开时回 undefined。
   */
  backend(project?: string): McpBackend | undefined | Promise<McpBackend | undefined>;
  /** 可访问的全部小说。给了就是多书模式（见文件头）；不给维持单书（VS Code 壳）。 */
  books?: McpBookList;
  version: string;
  instructions: string;
}

// ---------------------------------------------------------------- JSON-RPC

export type JsonRpcId = string | number;

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
} as const;

export function rpcError(id: JsonRpcId | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** 带 `id` 和 `method` 的是请求；只有 `method` 的是通知；只有 `id` 的是客户端回的响应。 */
export function isRequest(msg: JsonRpcMessage): boolean {
  return typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null;
}

// ---------------------------------------------------------------- 会话

/** 一条 MCP 会话。`initialize` 时建，DELETE 或服务停掉时没。 */
export class McpSession {
  /** 每本书上一次贴出去的简报。逐字比，一样就不再贴。 */
  readonly briefs = new Map<string, string>();
  /** 还在跑的调用，`notifications/cancelled` 按请求 id 找到它。 */
  readonly inflight = new Map<JsonRpcId, AbortController>();
  clientName = '';
  /** 客户端在地址上指定的工程（`?project=`），每次请求按地址刷新。 */
  project?: string;
  /** 执行端跨调用的小本子（{@link McpSessionMemo}），一本书一份。 */
  private readonly memos = new Map<string, McpSessionMemo>();

  constructor(readonly id: string) {}

  /** 这条会话在某本书上的小本子。 */
  memoFor(key: string): McpSessionMemo {
    let memo = this.memos.get(key);
    if (!memo) {
      memo = new Map();
      this.memos.set(key, memo);
    }
    return memo;
  }

  /** 会话没了：还在跑的一并中断，不留一个没人收结果的生成。 */
  close(): void {
    for (const ctrl of this.inflight.values()) {
      ctrl.abort();
    }
    this.inflight.clear();
  }
}

// ---------------------------------------------------------------- 服务

export class McpServer {
  constructor(private readonly opts: McpServerOptions) {}

  /**
   * 处理一条消息。通知与客户端回的响应返回 undefined（HTTP 那一层据此回 202）。
   * **绝不抛**：任何异常都变成一条 JSON-RPC 错误。
   */
  async dispatch(
    msg: JsonRpcMessage,
    session: McpSession,
    signal?: AbortSignal,
    context?: McpDispatchContext
  ): Promise<JsonRpcResponse | undefined> {
    if (!msg || typeof msg !== 'object' || (msg.jsonrpc !== undefined && msg.jsonrpc !== '2.0')) {
      return rpcError(null, RPC.invalidRequest, '不是一条 JSON-RPC 2.0 消息。');
    }
    if (typeof msg.method !== 'string') {
      // 客户端回给我们的响应。我们从不发请求，收到了也无事可做。
      return undefined;
    }
    if (!isRequest(msg)) {
      this.notify(msg.method, msg.params ?? {}, session);
      return undefined;
    }
    const id = msg.id as JsonRpcId;
    try {
      return {
        jsonrpc: '2.0',
        id,
        result: await this.request(id, msg.method, msg.params ?? {}, session, signal, context),
      };
    } catch (err) {
      if (err instanceof RpcFailure) {
        return rpcError(id, err.code, err.message);
      }
      log.error(`处理 ${msg.method} 失败：${describeError(err)}`, err);
      return rpcError(id, -32603, describeError(err));
    }
  }

  private notify(method: string, params: Record<string, unknown>, session: McpSession): void {
    if (method === 'notifications/cancelled') {
      const requestId = params.requestId as JsonRpcId | undefined;
      const ctrl = requestId === undefined ? undefined : session.inflight.get(requestId);
      if (ctrl) {
        log.info('客户端取消了一次调用', `请求 ${String(requestId)}`);
        ctrl.abort();
      }
    }
    // notifications/initialized 之类：没有要做的事。
  }

  private async request(
    id: JsonRpcId,
    method: string,
    params: Record<string, unknown>,
    session: McpSession,
    signal?: AbortSignal,
    context?: McpDispatchContext
  ): Promise<unknown> {
    switch (method) {
      case 'initialize':
        return this.initialize(params, session);
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: this.listTools().map(toMcpTool) };
      case 'tools/call':
        return this.callTool(id, params, session, signal, context);
      default:
        throw new RpcFailure(RPC.methodNotFound, `不支持 ${method}。`);
    }
  }

  private initialize(params: Record<string, unknown>, session: McpSession): unknown {
    const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const client = params.clientInfo as { name?: unknown; version?: unknown } | undefined;
    session.clientName = typeof client?.name === 'string' ? client.name : '';
    log.info(`MCP 客户端已连接${session.clientName ? `：${session.clientName}` : ''}`, `协议 ${asked || '（未声明）'}`);
    return {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'novelwarden', version: this.opts.version },
      instructions: this.opts.instructions,
    };
  }

  /** 多书模式下每个工具补 `project`，另加 `books`。 */
  private listTools(): ToolSpec[] {
    return this.opts.books ? [...this.opts.tools.map(withProjectParam), BOOKS_TOOL_SPEC] : this.opts.tools;
  }

  private async callTool(
    id: JsonRpcId,
    params: Record<string, unknown>,
    session: McpSession,
    signal?: AbortSignal,
    context?: McpDispatchContext
  ): Promise<unknown> {
    const name = typeof params.name === 'string' ? params.name : '';
    if (!name) {
      throw new RpcFailure(RPC.invalidParams, 'tools/call 缺 name。');
    }
    const given = params.arguments;
    let args = given && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : {};

    // 匿名取稿：必须在取 project、选书之前（见文件头）。参数没传成对象的（有的客户端传 JSON 字符串）原样递过去看一眼，
    // 免得里面写着引用、却当成空参数走到选书。
    const blind = blindRead(name, args === given ? args : { arguments: given });
    if (blind) {
      return toCallResult(blind);
    }

    const locked = context?.project;
    const deps = { backend: this.opts.backend, books: this.opts.books };
    let requested = locked ?? session.project;
    if (this.opts.books) {
      if (name === BOOKS_TOOL) {
        return toCallResult({ text: await describeBooks(deps, locked), isError: false });
      }
      const taken = takeProjectArg(args);
      args = taken.rest;
      requested = taken.project ?? requested;
    }
    const picked = await selectBook(deps, requested, locked);
    if (!picked.ok) {
      return toCallResult({ text: picked.error, isError: true });
    }
    const { backend, key } = picked;

    // 两条取消的路：客户端发 `notifications/cancelled`，或者 HTTP 连接断了。
    const ctrl = new AbortController();
    const relay = () => ctrl.abort();
    if (signal?.aborted) {
      ctrl.abort();
    } else {
      signal?.addEventListener('abort', relay, { once: true });
    }
    session.inflight.set(id, ctrl);
    try {
      const origin = context?.origin;
      const result = await backend.call(
        name,
        args,
        ctrl.signal,
        origin,
        session.clientName || undefined,
        session.id ? session.memoFor(key) : undefined
      );
      // 带 origin 的调用来自托管 ACP 会话，状态简报由宿主每轮注入，此处不重复贴。
      const text = origin ? result.text : await this.withBrief(result.text, backend, session, key);
      return toCallResult({ ...result, text });
    } finally {
      session.inflight.delete(id);
      signal?.removeEventListener('abort', relay);
    }
  }

  /** 简报变了才贴（见文件头）。取简报本身失败不连累这一次调用的结果。 */
  private async withBrief(text: string, backend: McpBackend, session: McpSession, key: string): Promise<string> {
    let brief: string;
    try {
      brief = await backend.brief();
    } catch (err) {
      log.warn('MCP 状态简报生成失败', describeError(err));
      return text;
    }
    if (!brief || brief === session.briefs.get(key)) {
      return text;
    }
    session.briefs.set(key, brief);
    return `${text}\n\n${brief}`;
  }
}

class RpcFailure extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

function toCallResult(r: McpCallResult): unknown {
  return { content: [{ type: 'text', text: r.text }], isError: r.isError };
}

/**
 * `ToolSpec` → MCP 的一条工具声明。`costly` / `mutating` 只是事实（见 `tools/types.ts`），
 * 落成规范里的两条提示：宿主据此决定要不要先问用户。
 */
export function toMcpTool(spec: ToolSpec): unknown {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.parameters,
    annotations: {
      readOnlyHint: !spec.costly && !spec.mutating,
      destructiveHint: !!spec.mutating,
      idempotentHint: false,
      openWorldHint: false,
    },
  };
}
