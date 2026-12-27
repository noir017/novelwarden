/**
 * MCP 工具的普通 HTTP REST 传输。**只用标准的 `Request` / `Response`**，Bun 与 Node 都跑得动。
 *
 * 与 [http.ts](http.ts)（JSON-RPC 2.0 Streamable HTTP）并行挂载，共用同一份 `ToolSpec[]` 与
 * `McpBackend`，给 curl、脚本和 CLI 直接调用：
 *
 * - `GET  /api/guide`                     → 工作流、单源规范与文件格式指引（同 MCP `instructions`）
 * - `GET  /api/status[?project=DIR]`      → 已打开工程、默认工程、当前状态简报与使用指引
 * - `GET  /api/tools`                     → 全部工具清单（名称、说明、参数 schema、只读/写盘标记）
 * - `GET  /api/tools/:name`               → 单个工具的完整声明
 * - `POST /api/tools/:name[?project=DIR]` → 请求体为工具参数 JSON；`Accept: text/event-stream` 时走 SSE 保活，
 *                                           其余回 JSON `{ ok, text, brief? }`
 *
 * 给了书单（多书模式，见 [books.ts](books.ts)）时与 MCP 一样：工具多一个 `project` 参数（请求体里给优先于地址），
 * 多一个 `books` 工具，`/api/status` 多回一份 `books`。
 *
 * 匿名取稿（`blind:引用`）与 MCP 同一个分流：选书之前先问 `blindRead`，它认了就直接回 `{ ok, text }`，不带 `brief`。
 *
 * 鉴权归壳管，这里只管 `Origin`（规则同 [http.ts](http.ts)）。
 */
import type { ToolSpec } from '../tools/types';
import { blindRead } from '../runtime/blindShares';
import { describeError, scoped } from '../runtime/logger';
import {
  BOOKS_TOOL,
  BOOKS_TOOL_SPEC,
  describeBooks,
  McpBook,
  McpBookList,
  selectBook,
  takeProjectArg,
  withProjectParam,
} from './books';
import { HEARTBEAT_MS } from './http';
import type { McpBackend } from './server';

const log = scoped('HTTP-API');

/** 挂在独立版服务上的前缀。 */
export const API_PREFIX = '/api';

export interface RestToolInfo {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  readOnly: boolean;
  mutating: boolean;
  costly: boolean;
}

export interface McpRestOptions {
  /** 工具清单。与工程无关，没打开工程时 `GET /api/tools` 照样回得出来。 */
  tools: ToolSpec[];
  /** 工程的执行端，同 `McpServerOptions.backend`。 */
  backend(project?: string): McpBackend | undefined | Promise<McpBackend | undefined>;
  /** 可选：当前打开的所有工程与默认工程（供 `GET /api/status` 返回）。 */
  projects?(): { open: string[]; default?: string };
  /** 可选：可访问的全部小说。给了就是多书模式（见文件头）。 */
  books?: McpBookList;
  /** 外部 agent 使用指引（同 MCP `initialize.instructions`），供 `GET /api/guide` 与 `GET /api/status` 返回。 */
  instructions?: string;
  /** 浏览器发来的 `Origin` 认不认。不给就一律放过（测试用）。 */
  allowOrigin?(origin: string | null, req: Request): boolean;
  /** SSE 保活间隔，缺省 `HEARTBEAT_MS`（测试调小）。 */
  heartbeatMs?: number;
}

export class McpRestHandler {
  private readonly tools: ToolSpec[];
  private readonly toolMap: Map<string, ToolSpec>;
  private readonly inflight = new Set<AbortController>();

  constructor(private readonly opts: McpRestOptions) {
    this.tools = opts.books ? [...opts.tools.map(withProjectParam), BOOKS_TOOL_SPEC] : opts.tools;
    this.toolMap = new Map(this.tools.map((t) => [t.name, t]));
  }

  async handle(req: Request): Promise<Response> {
    if (this.opts.allowOrigin && !this.opts.allowOrigin(req.headers.get('origin'), req)) {
      log.warn('拒绝了一个跨源 HTTP API 请求', `Origin: ${req.headers.get('origin')}`);
      return new Response('Forbidden origin', { status: 403 });
    }
    const url = new URL(req.url);
    const sub = stripPrefix(url.pathname, API_PREFIX);
    if (sub === undefined) {
      return json({ ok: false, error: 'Not Found' }, 404);
    }

    if (sub === '/guide') {
      if (req.method !== 'GET') {
        return methodNotAllowed('GET');
      }
      return json({ ok: true, instructions: this.opts.instructions ?? '' }, 200);
    }
    if (sub === '/status') {
      if (req.method !== 'GET') {
        return methodNotAllowed('GET');
      }
      return this.status(url);
    }
    if (sub === '/tools') {
      if (req.method !== 'GET') {
        return methodNotAllowed('GET');
      }
      return json({ tools: this.tools.map(toRestTool) }, 200);
    }
    if (sub.startsWith('/tools/')) {
      const rawName = sub.slice('/tools/'.length);
      if (!rawName || rawName.includes('/')) {
        return json({ ok: false, error: 'Not Found' }, 404);
      }
      let name: string;
      try {
        name = decodeURIComponent(rawName);
      } catch {
        return json({ ok: false, error: '工具名不是合法的 URL 编码。' }, 400);
      }
      if (req.method === 'GET') {
        const spec = this.toolMap.get(name);
        if (!spec) {
          return json({ ok: false, error: `没有叫 ${name} 的工具。` }, 404);
        }
        return json({ tool: toRestTool(spec) }, 200);
      }
      if (req.method === 'POST') {
        return this.callTool(name, req, url);
      }
      return methodNotAllowed('GET, POST');
    }

    return json({ ok: false, error: 'Not Found' }, 404);
  }

  /** 服务停掉时调：还在跑的调用全中断。 */
  closeAll(): void {
    for (const ctrl of this.inflight) {
      ctrl.abort();
    }
    this.inflight.clear();
  }

  private async status(url: URL): Promise<Response> {
    const requested = url.searchParams.get('project')?.trim() || undefined;
    const picked = await selectBook({ backend: this.opts.backend, books: this.opts.books }, requested);
    const backend = picked.ok ? picked.backend : undefined;
    const updated = this.opts.projects ? this.opts.projects() : { open: [], default: undefined };
    let books: readonly McpBook[] | undefined;
    if (this.opts.books) {
      try {
        books = await this.opts.books();
      } catch (err) {
        log.warn('HTTP API 取书单失败', describeError(err));
      }
    }
    let brief: string | null = null;
    if (backend) {
      try {
        brief = (await backend.brief()) || null;
      } catch (err) {
        log.warn('HTTP API 状态简报生成失败', describeError(err));
      }
    }
    return json(
      {
        ok: true,
        projects: updated,
        project: backend?.root ?? requested ?? updated.default ?? null,
        connected: !!backend,
        brief,
        ...(books ? { books } : {}),
        ...(this.opts.instructions ? { instructions: this.opts.instructions } : {}),
      },
      200
    );
  }

  private async callTool(name: string, req: Request, url: URL): Promise<Response> {
    if (!this.toolMap.has(name)) {
      const available = this.tools.map((t) => t.name).join(', ');
      return json({ ok: false, error: `没有叫 ${name} 的工具，可用的是：${available}` }, 404);
    }

    let args: Record<string, unknown> = {};
    const raw = (await req.text()).trim();
    if (raw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return json({ ok: false, error: '请求体不是合法的 JSON。' }, 400);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return json({ ok: false, error: '请求体必须是 JSON 对象。' }, 400);
      }
      args = parsed as Record<string, unknown>;
    }

    // 匿名取稿：必须在取 project、选书之前（理由见 server.ts 文件头）。写在地址上的参数一起看，请求体里的优先。
    const blind = blindRead(name, { ...Object.fromEntries(url.searchParams), ...args });
    if (blind) {
      const payload = { ok: !blind.isError, text: blind.text };
      return wantsStream(req) ? sse(`: open\n\n${sseEvent('result', payload)}`) : json(payload, 200);
    }

    const deps = { backend: this.opts.backend, books: this.opts.books };
    let project = url.searchParams.get('project')?.trim() || undefined;
    if (this.opts.books) {
      if (name === BOOKS_TOOL) {
        return json({ ok: true, text: await describeBooks(deps) }, 200);
      }
      const taken = takeProjectArg(args);
      args = taken.rest;
      project = taken.project ?? project;
    }
    const picked = await selectBook(deps, project);
    if (!picked.ok) {
      return json({ ok: false, error: picked.error }, 400);
    }
    const { backend } = picked;

    if (wantsStream(req)) {
      return this.streamCall(name, args, backend, req.signal);
    }

    const payload = await this.execute(name, args, backend, req.signal);
    return json(payload, 200);
  }

  private streamCall(
    name: string,
    args: Record<string, unknown>,
    backend: McpBackend,
    signal: AbortSignal
  ): Response {
    const encoder = new TextEncoder();
    const gone = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;

    const body = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const send = (chunk: string) => {
          if (!gone.signal.aborted) {
            controller.enqueue(encoder.encode(chunk));
          }
        };
        send(': open\n\n');
        let beat = 0;
        timer = setInterval(() => {
          beat++;
          send(sseEvent('progress', { beat, message: '仍在运行' }));
        }, this.opts.heartbeatMs ?? HEARTBEAT_MS);
        try {
          const payload = await this.execute(name, args, backend, AbortSignal.any([signal, gone.signal]));
          send(sseEvent('result', payload));
        } finally {
          clearInterval(timer);
          if (!gone.signal.aborted) {
            controller.close();
          }
        }
      },
      cancel: () => {
        clearInterval(timer);
        gone.abort();
      },
    });

    return sse(body);
  }

  private async execute(
    name: string,
    args: Record<string, unknown>,
    backend: McpBackend,
    signal: AbortSignal
  ): Promise<{ ok: boolean; text: string; brief?: string }> {
    const ctrl = new AbortController();
    const relay = () => ctrl.abort();
    if (signal.aborted) {
      ctrl.abort();
    } else {
      signal.addEventListener('abort', relay, { once: true });
    }
    this.inflight.add(ctrl);
    try {
      const result = await backend.call(name, args, ctrl.signal);
      let brief: string | undefined;
      try {
        brief = (await backend.brief()) || undefined;
      } catch (err) {
        log.warn('HTTP API 状态简报生成失败', describeError(err));
      }
      return {
        ok: !result.isError,
        text: result.text,
        ...(brief ? { brief } : {}),
      };
    } catch (err) {
      const message = describeError(err);
      log.error(`HTTP API 调用 ${name} 失败：${message}`, err);
      return { ok: false, text: `执行失败：${message}` };
    } finally {
      this.inflight.delete(ctrl);
      signal.removeEventListener('abort', relay);
    }
  }
}

export function toRestTool(spec: ToolSpec): RestToolInfo {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    readOnly: !spec.costly && !spec.mutating,
    mutating: !!spec.mutating,
    costly: !!spec.costly,
  };
}

function stripPrefix(pathname: string, prefix: string): string | undefined {
  if (pathname === prefix) {
    return '/';
  }
  if (pathname.startsWith(`${prefix}/`)) {
    return pathname.slice(prefix.length);
  }
  return undefined;
}

function wantsStream(req: Request): boolean {
  return (req.headers.get('accept') ?? '').includes('text/event-stream');
}

function sse(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  });
}

function sseEvent(name: string, payload: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function methodNotAllowed(allow: string): Response {
  return new Response('Method Not Allowed', { status: 405, headers: { allow } });
}

function json(payload: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}
