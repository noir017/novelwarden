/**
 * Novelwarden 的 MCP 入口：工具清单 + 说明 + HTTP 传输，壳只要给出「当前工程的执行端」。
 *
 * ```ts
 * const mcp = createNovelMcp((project) => hub.mcpBackend(project));
 * // fetch 里：if (url.pathname === '/mcp') return mcp.handle(req);
 * ```
 */
import { NOVEL_TOOLS } from '../tools/novel';
import { specOf } from '../tools/registry';
import { McpHttpHandler, McpHttpOptions } from './http';
import { MCP_INSTRUCTIONS } from './instructions';
import { McpRestHandler, McpRestOptions } from './rest';
import { McpBackend, McpServer } from './server';

export { McpHttpHandler } from './http';
export type { McpHttpOptions, McpRequestContext } from './http';
export { McpGrantStore } from './grants';
export type { McpGrant } from './grants';
export { API_PREFIX, McpRestHandler } from './rest';
export type { McpRestOptions, RestToolInfo } from './rest';
export { McpServer, McpSession, PROTOCOL_VERSIONS } from './server';
export type { McpBackend, McpCallOrigin, McpCallResult, McpDispatchContext, McpSessionMemo } from './server';
export { MCP_INSTRUCTIONS } from './instructions';

/** 挂在独立版服务上的路径。 */
export const MCP_PATH = '/mcp';

/** `serverInfo.version`。只给客户端日志看，不参与任何判断。 */
const SERVER_VERSION = '0.1.0';

export function createNovelMcp(
  backend: (project?: string) => McpBackend | undefined | Promise<McpBackend | undefined>,
  opts: McpHttpOptions = {}
): McpHttpHandler {
  const server = new McpServer({
    tools: NOVEL_TOOLS.map(specOf),
    backend,
    version: SERVER_VERSION,
    instructions: MCP_INSTRUCTIONS,
  });
  return new McpHttpHandler(server, opts);
}

export function createNovelRest(
  backend: (project?: string) => McpBackend | undefined | Promise<McpBackend | undefined>,
  opts: Omit<McpRestOptions, 'tools' | 'backend'> = {}
): McpRestHandler {
  return new McpRestHandler({
    tools: NOVEL_TOOLS.map(specOf),
    backend,
    instructions: MCP_INSTRUCTIONS,
    ...opts,
  });
}
