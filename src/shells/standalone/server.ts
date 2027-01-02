/**
 * 独立版 Web 服务：静态页 + /ws WebSocket。Bun 下是 `Bun.serve`，没有 Bun 的地方（Android 壳里的 node）
 * 走 `node:http` + `ws`，两边的差别收在 [serve.ts](serve.ts)，路由与收发只在这里写一份。
 * 缺省只绑 127.0.0.1、无鉴权——服务本机作者。部署到服务器时绑别的地址、配上令牌，
 * 规则与理由见 [auth.ts](auth.ts)。
 *
 * 工程由 WorkspaceHub 持有：一个进程同时开着几个，每个窗口（WebSocket）各绑一个或者空着，
 * 窗口网址上的 `?project=` 说它开的是哪个。ChatController 仍然一对一绑一份 NovelProject，
 * 没有工程时不造假实例。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { initHost } from '../../core/host';
import { setTaskOwnerResolver } from '../../core/runtime/progress';
import { initSecrets } from '../../core/llm/registry';
import {
  addLogSink,
  describeError,
  formatLogEntry,
  scoped,
  setSinkLevel,
} from '../../core/runtime/logger';
import { AddonMessage, InMessage, OutMessage } from '../../core/protocol';
import {
  API_PREFIX,
  MCP_PATH,
  McpGrantStore,
  McpHttpHandler,
  McpRestHandler,
  createNovelMcp,
  createNovelRest,
  type McpCallOrigin,
} from '../../core/mcp';
import { FileConfigStore, FileSecretStore } from '../../core/stores';
import { CachedAsset, PRODUCT_VERSION, UI_TEXTS, assetBytes, faviconAsset, packDynamicAsset, prewarmAssets } from './assets';
import {
  LEGACY_TOKEN_ENV,
  LOGIN_PATH,
  PAGE_HEADERS,
  TOKEN_ENV,
  bearerToken,
  foreignHost,
  handleLogin,
  isAllowedOrigin,
  isAuthorized,
  loginRequired,
} from './auth';
import { FileHost } from './fileHost';
import { libraryDirsFromEnv } from './cli';
import { buildMcpEndpoint, type McpEndpoint, type McpHttpEndpoint, type McpStdioEndpoint } from './mcpEndpoint';
import { standalonePage } from './page';
import { canOpenWithSystem } from './systemOpen';
import { currentScope, ScopedHost } from './scopedHost';
import { serve, ServeControl, ServerSocket } from './serve';
import { WindowConn, WorkspaceHub } from './workspaceHub';

export type { McpEndpoint, McpHttpEndpoint, McpStdioEndpoint };

const log = scoped('服务');

/** 终端 sink 只挂一次：端口被占时 main.ts 会重试着调 startServer，
 *  每次都挂会让同一条日志打印好几遍。 */
let consoleSinkAttached = false;

/** 当前正在监听的独立版服务的端点颁发器；未监听时为 undefined。 */
let activeEndpointProvider:
  | ((projectRoot: string, origin: McpCallOrigin) => Promise<McpEndpoint | undefined>)
  | undefined;

/** 为指定工程与托管会话颁发本机 `/mcp` 端点与一次性授权令牌；服务未监听时返回 undefined。 */
export async function mcpEndpointFor(
  projectRoot: string,
  origin: McpCallOrigin
): Promise<McpEndpoint | undefined> {
  return activeEndpointProvider ? activeEndpointProvider(projectRoot, origin) : undefined;
}

/** 比较两个工程目录路径是否指向同一目录（兼容末尾斜杠、相对段与符号链接）。 */
export function sameProjectPath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const resolved = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  if (norm(a) === norm(b)) {
    return true;
  }
  try {
    return norm(fs.realpathSync.native(path.resolve(a))) === norm(fs.realpathSync.native(path.resolve(b)));
  } catch {
    return false;
  }
}

export interface StandaloneFetchDeps {
  token?: string;
  grants: McpGrantStore;
  mcp: McpHttpHandler;
  rest: McpRestHandler;
  defaultRoot(): string | undefined;
  getPort(): number;
}

/** 独立版 HTTP 路由（抽出来便于单测/集成测试直接挂到 `serveNode` 上测鉴权与授权令牌）。 */
export function createStandaloneFetch(
  deps: StandaloneFetchDeps
): (req: Request, server: ServeControl) => Response | undefined | Promise<Response | undefined> {
  const { token, grants, mcp, rest } = deps;
  return (req, server) => {
    const url = new URL(req.url);
    const foreign = token ? undefined : foreignHost(url);
    if (foreign) {
      return foreign;
    }
    const isMcp = url.pathname === MCP_PATH;
    // 授权令牌只认 `/mcp`；`/api/*`、页面、WebSocket 一律不认。
    const grant = isMcp ? grants.verify(bearerToken(req)) : undefined;

    if (token && !grant) {
      // 静态资源与登录本身不设防：登录页要用 favicon，资源里也没有作者的东西。
      if (url.pathname === LOGIN_PATH) {
        return handleLogin(req, token);
      }
      const open = url.pathname.startsWith('/media/') || url.pathname === '/favicon.ico';
      if (!open && !isAuthorized(req, token)) {
        if (url.pathname === '/' || url.pathname === '/index.html') {
          return loginRequired(url);
        }
        return new Response('Unauthorized', {
          status: 401,
          headers: { 'www-authenticate': 'Bearer realm="novelwarden"' },
        });
      }
    }
    if (isMcp) {
      if (grant) {
        const requested = url.searchParams.get('project')?.trim();
        if (requested && !sameProjectPath(requested, grant.project)) {
          return new Response('Forbidden project', { status: 403 });
        }
      }
      // 一次工具调用可能跑几分钟（写一章），期间连接上一个字节都没有。Bun 缺省 10 秒
      // 空闲就断，这里对这一个请求关掉。
      server.timeout(req, 0);
      return mcp.handle(
        req,
        grant ? { project: grant.project, origin: { sessionId: grant.sessionId } } : undefined
      );
    }
    if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
      server.timeout(req, 0);
      return rest.handle(req);
    }
    if (url.pathname === '/ws') {
      // 没配令牌时只靠「仅绑 127.0.0.1」保护。恶意网页无法读跨源
      // WebSocket 的响应，但能发消息（WS 不受同源策略约束），
      // 所以这里显式校验 Origin，把 DNS rebinding 一类的写入攻击挡在外面。
      if (!isAllowedOrigin(req.headers.get('origin'), req, deps.getPort(), !!token)) {
        log.warn('拒绝了一个跨源 WebSocket 连接', `Origin: ${req.headers.get('origin')}`);
        return new Response('Forbidden origin', { status: 403 });
      }
      // 窗口开的是哪个工程：网址上的 `?project=` 原样带过来。
      const project = url.searchParams.get('project')?.trim() || undefined;
      // 前端告诉后端「先别急着推全量，等我发 ready」；裸 WS 客户端（e2e 测试等）不带这个参数，
      // 维持「连上就主动推一轮全量」的老行为，向后 100% 兼容。
      const deferReady = url.searchParams.get('deferReady') === '1';
      if (server.upgrade(req, { data: { project, deferReady } })) {
        return undefined;
      }
      return new Response('WebSocket upgrade failed', { status: 400 });
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const project = url.searchParams.get('project')?.trim();
      // 不带工程的网址落到最近操作的那个工程上，并把它写进网址：之后刷新、重连都认这一个，
      // 别的窗口换了「最近操作」也不会把这个窗口带走。
      // 只写路径：反代（https 终结在 nginx）后面 req.url 是 http，写全了会跳到 http 去，
      // Android 壳看到源变了就当外链交给系统浏览器。
      const fallback = project ? undefined : deps.defaultRoot();
      if (fallback) {
        const target = new URL(url);
        target.searchParams.set('project', fallback);
        return new Response(null, { status: 302, headers: { location: target.pathname + target.search } });
      }
      const html = standalonePage(project, PRODUCT_VERSION, { systemOpen: canOpenWithSystem() });
      return conditionalResponse(req, packDynamicAsset(PAGE_HEADERS['content-type'], html), 'no-cache', PAGE_HEADERS);
    }
    if (url.pathname.startsWith('/media/')) {
      const asset = assetBytes(url.pathname.slice('/media/'.length));
      if (asset) {
        return conditionalResponse(req, asset, 'no-cache');
      }
    }
    // 浏览器会自动请求 /favicon.ico；不接住的话每次加载都在控制台留一条 404。
    // icon.svg 用 currentColor（活动栏里要跟随主题），单独当 favicon 时没有
    // 继承色可用，这里替换成品牌蓝，深浅色标签栏上都看得见。
    if (url.pathname === '/favicon.ico') {
      const icon = faviconAsset();
      if (icon) {
        return conditionalResponse(req, icon, 'no-cache');
      }
    }
    return new Response('Not Found', { status: 404 });
  };
}

/**
 * `/media/*`、`/favicon.ico`、首屏 HTML 统一走的条件缓存 + 压缩响应：
 * `If-None-Match` 命中就回 304（省掉整个响应体，弱网下这一跳最值钱）；
 * 没命中按 `Accept-Encoding` 决定发 gzip 还是原始字节。
 * 统一用 `Cache-Control: no-cache`（不是不缓存，是每次都要带 ETag 回源校验一遍）——
 * 开发期资源内容会变但版本号不一定变（见 page.ts 对 `PRODUCT_VERSION` 的注释），
 * 没有强缓存就不会吃到脏内容，304 本身已经把重复下载的成本降到了响应头那几十字节。
 */
function conditionalResponse(req: Request, asset: CachedAsset, cacheControl: string, extra: Record<string, string> = {}): Response {
  const ifNoneMatch = req.headers.get('if-none-match');
  if (ifNoneMatch && etagMatches(ifNoneMatch, asset.etag)) {
    return new Response(null, {
      status: 304,
      // 附带的头 304 也要给：浏览器拿它更新缓存里那一份，升级前缓存下来的页面才补得上。
      headers: { ...extra, etag: asset.etag, 'cache-control': cacheControl, vary: 'accept-encoding' },
    });
  }
  const acceptsGzip = (req.headers.get('accept-encoding') ?? '').includes('gzip');
  const useGzip = acceptsGzip && asset.raw.byteLength > 512;
  const headers: Record<string, string> = {
    ...extra,
    'content-type': asset.mime,
    etag: asset.etag,
    'cache-control': cacheControl,
    vary: 'accept-encoding',
  };
  if (useGzip) {
    headers['content-encoding'] = 'gzip';
  }
  return new Response(useGzip ? asset.gzip : asset.raw, { headers });
}

/** `If-None-Match` 可能是逗号分隔的多个 ETag，也可能带弱校验前缀 `W/`；两种都认。 */
function etagMatches(header: string, etag: string): boolean {
  return header.split(',').some((part) => part.trim().replace(/^W\//, '') === etag);
}

export interface ServeOptions {
  /** 小说工程目录。不传则按 window.json 恢复，或进空窗口。 */
  root?: string;
  port: number;
  /** 监听地址，缺省 127.0.0.1。安不安全由调用方先过 `exposureError`。 */
  host?: string;
  /** 访问令牌。给了就所有页面、WS、MCP 都要鉴权。 */
  token?: string;
  /** 终端里也打 debug 级日志。网页的日志页始终收全量，不受这里影响。 */
  verbose?: boolean;
  /** window.json 所在目录。测试注入，缺省为 ~/.novelwarden。 */
  windowDir?: string;
  /** 托管 ACP agent 运行时。仅测试注入。 */
  agentRuntime?: unknown;
  /** 托管 agent 空闲回收时长（毫秒）。仅测试注入。 */
  agentIdleTimeoutMs?: number;
  /**
   * 书库目录（MCP 书单从这里扫，见 `WorkspaceHub.listBooks`）。不传读环境变量
   * `NOVELWARDEN_LIBRARY`（按系统路径分隔符分开的多个目录，见 cli.ts）。
   */
  libraryDirs?: readonly string[];
}

/** 独立版服务句柄：用于优雅关闭（收掉全部工程与托管 agent 子进程、作废授权令牌、停监听）。 */
export interface StandaloneServerHandle {
  readonly port: number;
  readonly hub: WorkspaceHub;
  readonly grants: McpGrantStore;
  stop(): Promise<void>;
}

/** 超过这个长度的才压：短消息压了省不下几个字节，流式的一小段一小段白费 CPU。 */
const COMPRESS_FROM = 1024;

function sendText(ws: ServerSocket, text: string): void {
  ws.send(text, text.length >= COMPRESS_FROM);
}

export async function startStandaloneServer(opts: ServeOptions): Promise<StandaloneServerHandle> {
  // 终端只转 info 及以上（--verbose 时放开 debug）：debug 里有逐章进度，
  // 跑一次同步会刷屏，而网页的日志页本来就看得到那些。
  setSinkLevel(opts.verbose ? 'debug' : 'info');
  if (!consoleSinkAttached) {
    consoleSinkAttached = true;
    addLogSink((entry) => console.log(formatLogEntry(entry)));
  }

  // 预热静态资源缓存：弱网下第一个请求也不该现算 gzip/sha256。
  prewarmAssets();

  const clients = new Map<ServerSocket, WindowConn>();

  const broadcast = (msg: OutMessage | AddonMessage) => {
    const text = JSON.stringify(msg);
    for (const ws of clients.keys()) {
      sendText(ws, text);
    }
  };

  // 不在任何窗口上下文里的 getHost()（启动期）落到这一份，广播给所有网页。
  const config = new FileConfigStore();
  initHost(new ScopedHost(new FileHost(config, broadcast)));
  initSecrets(new FileSecretStore());
  setTaskOwnerResolver(() => currentScope()?.owner);
  const hub = new WorkspaceHub({
    config,
    windowDir: opts.windowDir,
    agentRuntime: opts.agentRuntime,
    agentIdleTimeoutMs: opts.agentIdleTimeoutMs,
    libraryDirs: opts.libraryDirs ?? libraryDirsFromEnv(),
    uiTexts: UI_TEXTS,
  });
  await hub.bootstrap(opts.root);

  // 外部 agent（Claude Code 之类）从这里接进来，一条连接访问全部小说：书单是开着的、最近打开的与书库目录里的，
  // 每次调用带 `project`（书名或工程目录）落到那本，不带落到作者最近操作的那个窗口的工程（core/mcp/books.ts）。
  let port = opts.port;
  const host = opts.host ?? '127.0.0.1';
  const token = opts.token;
  const grants = new McpGrantStore();
  const allowOrigin = (origin: string | null, req: Request) => isAllowedOrigin(origin, req, port, !!token);
  const books = () => hub.listBooks();
  const mcp = createNovelMcp((project) => hub.ensureMcpBackend(project), { allowOrigin, books });
  const rest = createNovelRest((project) => hub.ensureMcpBackend(project), {
    allowOrigin,
    books,
    projects: () => ({ open: hub.openRoots(), default: hub.defaultRoot() }),
  });

  const server = await serve({
    port: opts.port,
    hostname: host,

    fetch: createStandaloneFetch({
      token,
      grants,
      mcp,
      rest,
      defaultRoot: () => hub.defaultRoot(),
      getPort: () => port,
    }),

    websocket: {
      open(ws) {
        // 重连时 view.js 不会再发 ready，connect 里主动推一遍全量状态；
        // 首次加载时前端还没挂监听，view.js 加载完会发 ready 再推一遍——
        // 带 deferReady=1 时这一步交给前端用 ready 触发，不在这里重复推。
        const data = ws.data as { project?: string; deferReady?: boolean } | undefined;
        clients.set(ws, hub.connect((msg) => sendText(ws, JSON.stringify(msg)), data?.project, { deferReady: data?.deferReady }));
        log.debug(`网页已连接（当前 ${clients.size} 个客户端）`);
      },
      async message(ws, raw) {
        const conn = clients.get(ws);
        if (!conn) {
          return;
        }
        let msg: InMessage | AddonMessage;
        try {
          msg = JSON.parse(raw) as InMessage | AddonMessage;
        } catch (err) {
          log.error(`处理网页消息失败：${describeError(err)}`, err);
          return;
        }
        await hub.receive(conn, msg);
      },
      close(ws) {
        const conn = clients.get(ws);
        clients.delete(ws);
        if (conn) {
          hub.disconnect(conn);
        }
        log.debug(`网页已断开（剩 ${clients.size} 个客户端）`);
      },
    },
  });

  port = server.port;
  const provider = async (projectRoot: string, origin: McpCallOrigin): Promise<McpEndpoint | undefined> =>
    buildMcpEndpoint({ host, port }, grants, projectRoot, origin);
  activeEndpointProvider = provider;
  hub.setMcpEndpointProvider(provider);

  // 走日志而不是裸 console.log：终端 sink 会把它打出来，网页的日志页也留一条。
  // 令牌本身绝不进日志（网页日志页、docker logs 都看得到）。带令牌的请求头写法也不打：
  // 日志脱敏（logger.ts 的 redact）见到 Bearer / Authorization 就整段抹掉，打出来也只剩省略号。
  const rootLabel = hub.defaultRoot() ?? '未打开工程';
  const wildcard = host === '0.0.0.0' || host === '::';
  const shown = wildcard ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  const base = `http://${shown}:${server.port}`;
  log.info(`服务已启动：${base}/`, `工程根 ${rootLabel}${wildcard ? `；监听 ${host}（所有网卡）` : ''}`);
  if (token) {
    log.info('已开启令牌鉴权', `令牌取自环境变量 ${TOKEN_ENV}（旧名 ${LEGACY_TOKEN_ENV} 也认）；网页先登录，MCP 客户端在请求头里带上它`);
  }
  const addCmd = `claude mcp add --transport http novelwarden ${base}${MCP_PATH}`;
  log.info(`MCP 已就绪：${base}${MCP_PATH}`, token ? `${addCmd}（另加 --header 带令牌，写法见 README「Docker 部署」）` : addCmd);
  log.info(`HTTP API 已就绪：${base}${API_PREFIX}/tools`, `CLI：novelwarden mcp status --url ${base}`);

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (activeEndpointProvider === provider) {
      activeEndpointProvider = undefined;
    }
    hub.setMcpEndpointProvider(undefined);
    await hub.closeAll();
    grants.clear();
    mcp.closeAll();
    rest.closeAll();
    server.stop();
  };

  return { port: server.port, hub, grants, stop };
}

export async function startServer(opts: ServeOptions): Promise<number> {
  const handle = await startStandaloneServer(opts);
  return handle.port;
}
