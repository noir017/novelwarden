/**
 * MCP stdio ↔ Streamable HTTP `/mcp` 桥接器。
 *
 * 给只支持 stdio MCP 传输的托管 ACP agent（或外部客户端）用：
 * - 从 `stdin` 逐行读取 NDJSON JSON-RPC 2.0 报文，转发为 `POST /mcp`；
 * - 请求同时接受 `application/json` 与 `text/event-stream`；SSE 流里的 `notifications/progress`
 *   和最终回复逐条实时写回 `stdout`（每条一行 JSON）；
 * - 捕获 `Mcp-Session-Id` 并在后续请求中带上；`initialize` 未完成前排队后续报文，完成之后并发转发
 *   （避免长调用阻塞 `notifications/cancelled`）；
 * - 通知（无 `id`）照常转发；`stdin` 关闭后等待在途请求结束，发 `DELETE /mcp` 关闭会话再退出；
 * - 令牌从 `NOVELWARDEN_TOKEN` 读取；日志只写 `stderr`，`stdout` 只出协议报文。
 */
import { MCP_PATH } from '../../core/mcp';
import { RPC, isRequest, rpcError, type JsonRpcMessage } from '../../core/mcp/server';
import { tokenFromEnv } from './auth';

export interface McpStdioOptions {
  /** 服务基准地址（如 `http://127.0.0.1:36800`；若已带 `/mcp` 路径也能兼容）。 */
  url: string;
  /** 可选工程目录，拼进 `?project=`。 */
  project?: string;
}

export interface McpStdioDeps {
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
  stdin?: AsyncIterable<string | Buffer | Uint8Array>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  signal?: AbortSignal;
}

/** 拼出目标 `/mcp` 地址：避免重复追加 `/mcp`，并按需附带 `?project=`。 */
export function resolveMcpEndpointUrl(baseUrl: string, project?: string): string {
  const cleaned = baseUrl.trim().replace(/\/+$/, '');
  const u = new URL(cleaned);
  if (u.pathname === '' || u.pathname === '/') {
    u.pathname = MCP_PATH;
  } else if (u.pathname !== MCP_PATH && !u.pathname.endsWith(MCP_PATH)) {
    u.pathname = `${u.pathname.replace(/\/+$/, '')}${MCP_PATH}`;
  }
  if (project) {
    u.searchParams.set('project', project);
  }
  return u.toString();
}

export async function runMcpStdio(opts: McpStdioOptions, deps: McpStdioDeps = {}): Promise<number> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const env = deps.env ?? process.env;
  const stdin: AsyncIterable<string | Buffer | Uint8Array> = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? ((s: string) => process.stdout.write(s));
  const stderr = deps.stderr ?? ((s: string) => process.stderr.write(s));

  let targetUrl: string;
  try {
    targetUrl = resolveMcpEndpointUrl(opts.url, opts.project);
  } catch (err) {
    stderr(`无效的服务地址：${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  const token = tokenFromEnv(env);
  const authHeader = token ? `Bearer ${token}` : undefined;

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (deps.signal) {
    if (deps.signal.aborted) {
      ctrl.abort();
    } else {
      deps.signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  const onSignal = () => ctrl.abort();
  if (!deps.signal) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  let sessionId: string | undefined;
  let initGate: Promise<void> | undefined;
  const inflight = new Set<Promise<void>>();

  const emitLine = (payload: unknown) => {
    stdout(`${JSON.stringify(payload)}\n`);
  };

  const forward = async (msg: JsonRpcMessage, waitForInit: Promise<void> | undefined): Promise<void> => {
    if (waitForInit) {
      await waitForInit.catch(() => undefined);
    }
    if (ctrl.signal.aborted) {
      return;
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (authHeader) {
      headers.authorization = authHeader;
    }
    if (sessionId) {
      headers['mcp-session-id'] = sessionId;
    }

    let res: Response;
    try {
      res = await fetchFn(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(msg),
        signal: ctrl.signal,
      });
    } catch (err) {
      if (ctrl.signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      stderr(`MCP stdio 转发失败：${message}\n`);
      if (isRequest(msg)) {
        emitLine(rpcError(msg.id ?? null, -32000, `请求失败：${message}`));
      }
      return;
    }

    const sid = res.headers.get('mcp-session-id');
    if (sid) {
      sessionId = sid;
    }

    if (res.status === 202) {
      // 通知类消息，服务端返回 202 无正文。
      return;
    }

    if (!res.ok) {
      const text = (await res.text().catch(() => '')).trim();
      stderr(`MCP stdio HTTP ${res.status}${text ? `：${text}` : ''}\n`);
      if (isRequest(msg)) {
        const parsed = tryParseJson(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'error' in parsed) {
          const obj = parsed as Record<string, unknown>;
          emitLine({ ...obj, jsonrpc: '2.0', id: obj.id ?? msg.id ?? null });
        } else {
          emitLine(rpcError(msg.id ?? null, -32000, text || `HTTP ${res.status}`));
        }
      }
      return;
    }

    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('text/event-stream')) {
      try {
        await forwardSseStream(res, emitLine, stderr);
      } catch (err) {
        if (!ctrl.signal.aborted) {
          const message = err instanceof Error ? err.message : String(err);
          stderr(`MCP stdio 读取 SSE 失败：${message}\n`);
          if (isRequest(msg)) {
            emitLine(rpcError(msg.id ?? null, -32000, `SSE 读取失败：${message}`));
          }
        }
      }
      return;
    }

    const text = (await res.text()).trim();
    if (!text) {
      return;
    }
    const parsed = tryParseJson(text);
    if (parsed === undefined) {
      stderr(`MCP stdio 收到非法 JSON 响应：${text}\n`);
      return;
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        emitLine(item);
      }
    } else {
      emitLine(parsed);
    }
  };

  const dispatchLine = (rawLine: string) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }
    const parsed = tryParseJson(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      stderr(`MCP stdio 收到非法 JSON-RPC 行\n`);
      emitLine(rpcError(null, RPC.parseError, '输入不是合法的 JSON-RPC 对象。'));
      return;
    }
    const msg = parsed as JsonRpcMessage;
    const isInit = msg.method === 'initialize';
    const wait = isInit ? undefined : initGate;
    const task = forward(msg, wait);
    if (isInit) {
      initGate = task;
    }
    inflight.add(task);
    void task.finally(() => {
      inflight.delete(task);
      if (initGate === task) {
        initGate = undefined;
      }
    });
  };

  try {
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of stdin) {
      if (ctrl.signal.aborted) {
        break;
      }
      buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        dispatchLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    buf += decoder.decode();
    if (buf.trim() && !ctrl.signal.aborted) {
      dispatchLine(buf);
    }

    await Promise.allSettled([...inflight]);

    if (sessionId) {
      const delHeaders: Record<string, string> = { 'mcp-session-id': sessionId };
      if (authHeader) {
        delHeaders.authorization = authHeader;
      }
      try {
        await fetchFn(targetUrl, { method: 'DELETE', headers: delHeaders });
      } catch (err) {
        stderr(`MCP stdio 关闭会话失败：${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
    return 0;
  } catch (err) {
    if (ctrl.signal.aborted) {
      return 0;
    }
    stderr(`MCP stdio 异常：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    deps.signal?.removeEventListener('abort', onAbort);
    if (!deps.signal) {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  }
}

async function forwardSseStream(
  res: Response,
  emitLine: (payload: unknown) => void,
  stderr: (text: string) => void
): Promise<void> {
  if (!res.body) {
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  const consume = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      return;
    }
    const raw = dataLines.join('\n').trim();
    if (!raw) {
      return;
    }
    const parsed = tryParseJson(raw);
    if (parsed === undefined) {
      stderr(`MCP stdio 忽略无法解析的 SSE 数据块\n`);
      return;
    }
    emitLine(parsed);
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buf += decoder.decode(value, { stream: true });
    let m: RegExpExecArray | null;
    while ((m = /\r?\n\r?\n/.exec(buf)) !== null) {
      consume(buf.slice(0, m.index));
      buf = buf.slice(m.index + m[0].length);
    }
  }
  buf += decoder.decode();
  if (buf.trim()) {
    consume(buf);
  }
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
