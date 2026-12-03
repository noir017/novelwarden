/**
 * VS Code 壳的本机 MCP 服务（懒启动）。
 *
 * 仅在首个托管 ACP 会话准备 `open` 时绑定 `127.0.0.1` 随机端口：
 * - 只处理 `/mcp`，不开 `/api`、不出页面、不接其他鉴权方式；
 * - 强制要求 `McpGrantStore` 颁发的一次性 Bearer 授权令牌，并把令牌绑定的 `origin` 透传给控制器；
 * - 不提供 `stdio` 桥接（VS Code 扩展没有独立 CLI；只支持 stdio 的 agent 会由 ACP 运行时直接报明原因）；
 * - 扩展停用或工作区切换时关闭服务、中断在途调用并作废全部令牌。
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { PROJECT_MCP_NAME, type AddonMcpEndpoint } from '../../core/addons/types';
import {
  MCP_PATH,
  McpGrantStore,
  createNovelMcp,
  type McpBackend,
  type McpCallOrigin,
  type McpHttpHandler,
} from '../../core/mcp';
import { createNodeHttpListener } from '../../core/mcp/nodeHttp';
import { describeError, scoped } from '../../core/runtime/logger';

const log = scoped('MCP');

export interface VscodeMcpServerOptions {
  /** SSE 保活间隔（测试可调小）。 */
  heartbeatMs?: number;
}

export class VscodeMcpServer {
  private readonly grants = new McpGrantStore();
  private readonly mcp: McpHttpHandler;
  private server: http.Server | undefined;
  private boundPort: number | undefined;
  private starting: Promise<number> | undefined;
  private disposed = false;

  constructor(
    private readonly projectRoot: string,
    backend: McpBackend,
    opts: VscodeMcpServerOptions = {}
  ) {
    this.mcp = createNovelMcp(() => backend, {
      // 只给本机托管 agent 子进程用，拒绝任何带浏览器 Origin 头的跨源请求。
      allowOrigin: (origin) => !origin,
      heartbeatMs: opts.heartbeatMs,
    });
  }

  /** 服务是否正在监听。 */
  get listening(): boolean {
    return this.server?.listening === true;
  }

  /** 当前绑定的本机端口；尚未启动或已关闭时为 undefined。 */
  get port(): number | undefined {
    return this.boundPort;
  }

  /** 当前有效授权令牌数。 */
  get activeGrants(): number {
    return this.grants.size;
  }

  /**
   * 为指定托管会话颁发一枚授权令牌并返回 HTTP 形状的 MCP 端点。
   * 首次调用时懒启动本机 HTTP 服务；已 dispose 时返回 undefined。
   */
  async endpoint(origin: McpCallOrigin): Promise<AddonMcpEndpoint | undefined> {
    if (this.disposed) {
      return undefined;
    }
    const port = await this.ensureStarted();
    if (this.disposed) {
      return undefined;
    }
    const token = this.grants.mint({ project: this.projectRoot, sessionId: origin.sessionId });
    const url = `http://127.0.0.1:${port}${MCP_PATH}`;
    return {
      http: {
        type: 'http',
        name: PROJECT_MCP_NAME,
        url,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      },
      revoke: () => {
        this.grants.revoke(token);
      },
    };
  }

  /** 关闭 HTTP 服务、中断全部在途 MCP 调用并作废全部令牌（幂等）。 */
  dispose(): void {
    this.disposed = true;
    this.grants.clear();
    this.mcp.closeAll();
    const srv = this.server;
    this.server = undefined;
    this.boundPort = undefined;
    this.starting = undefined;
    if (srv) {
      srv.close();
      srv.closeAllConnections();
    }
  }

  private ensureStarted(): Promise<number> {
    if (this.boundPort !== undefined && this.server?.listening) {
      return Promise.resolve(this.boundPort);
    }
    if (this.starting) {
      return this.starting;
    }
    const promise = this.startServer().finally(() => {
      if (this.starting === promise) {
        this.starting = undefined;
      }
    });
    this.starting = promise;
    return promise;
  }

  private startServer(): Promise<number> {
    const server = http.createServer(
      createNodeHttpListener((req) => this.handleRequest(req), () => this.boundPort ?? 0)
    );
    // 写章等长调用可能跑几分钟，关掉 Node 缺省的请求超时，防止连接中途被掐。
    server.timeout = 0;
    server.requestTimeout = 0;

    return new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        server.on('error', (err) => log.error(`本机 MCP 服务出错：${describeError(err)}`, err));
        const port = (server.address() as AddressInfo).port;
        if (this.disposed) {
          server.close();
          server.closeAllConnections();
          resolve(port);
          return;
        }
        this.server = server;
        this.boundPort = port;
        log.info(`VS Code 托管 MCP 服务已就绪：http://127.0.0.1:${port}${MCP_PATH}`);
        resolve(port);
      });
    });
  }

  private handleRequest(req: Request): Response | Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== MCP_PATH) {
      return new Response('Not Found', { status: 404 });
    }
    const grant = this.grants.verify(bearerToken(req));
    if (!grant) {
      return new Response('Unauthorized', {
        status: 401,
        headers: { 'www-authenticate': 'Bearer realm="novelwarden"' },
      });
    }
    const requested = url.searchParams.get('project')?.trim();
    if (requested && !sameProjectPath(requested, grant.project)) {
      return new Response('Forbidden project', { status: 403 });
    }
    return this.mcp.handle(req, {
      project: grant.project,
      origin: { sessionId: grant.sessionId },
    });
  }
}

function bearerToken(req: Request): string | undefined {
  const auth = req.headers.get('authorization');
  if (!auth) {
    return undefined;
  }
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  const token = m?.[1]?.trim();
  return token || undefined;
}

function sameProjectPath(a: string, b: string): boolean {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}
