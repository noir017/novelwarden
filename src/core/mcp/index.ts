/**
 * Novelwarden 的 MCP 入口：工具清单 + 说明 + HTTP 传输，壳只要给出「当前工程的执行端」。
 *
 * ```ts
 * const mcp = createNovelMcp((project) => hub.mcpBackend(project));
 * // fetch 里：if (url.pathname === '/mcp') return mcp.handle(req);
 * ```
 *
 * 再给 `books`（书单）就是多书模式：一条连接访问全部小说（[books.ts](books.ts)）。
 */
import { NOVEL_TOOLS } from '../tools/novel';
import { specOf } from '../tools/registry';
import type { McpBackendSource, McpBookList } from './books';
import { McpHttpHandler, McpHttpOptions } from './http';
import { MCP_INSTRUCTIONS, MULTI_BOOK_INSTRUCTIONS } from './instructions';
import { McpRestHandler, McpRestOptions } from './rest';
import { McpServer } from './server';

export { McpHttpHandler } from './http';
export type { McpHttpOptions, McpRequestContext } from './http';
export { McpGrantStore } from './grants';
export type { McpGrant } from './grants';
export { API_PREFIX, McpRestHandler } from './rest';
export type { McpRestOptions, RestToolInfo } from './rest';
export { McpServer, McpSession, PROTOCOL_VERSIONS } from './server';
export type { McpBackend, McpCallOrigin, McpCallResult, McpDispatchContext, McpSessionMemo } from './server';
export { MCP_INSTRUCTIONS, MULTI_BOOK_INSTRUCTIONS } from './instructions';
export { BOOKS_TOOL, BOOKS_TOOL_SPEC, PROJECT_ARG, samePath } from './books';
export type { McpBackendSource, McpBook, McpBookList } from './books';

/** 挂在独立版服务上的路径。 */
export const MCP_PATH = '/mcp';

/** `serverInfo.version`。只给客户端日志看，不参与任何判断。 */
const SERVER_VERSION = '0.1.0';

/** 多书模式在单书说明后面接一节「多本书」。 */
function instructionsFor(books?: McpBookList): string {
  return books ? `${MCP_INSTRUCTIONS}\n\n${MULTI_BOOK_INSTRUCTIONS}` : MCP_INSTRUCTIONS;
}

export function createNovelMcp(
  backend: McpBackendSource,
  opts: McpHttpOptions & { books?: McpBookList } = {}
): McpHttpHandler {
  const { books, ...http } = opts;
  const server = new McpServer({
    tools: NOVEL_TOOLS.map(specOf),
    backend,
    books,
    version: SERVER_VERSION,
    instructions: instructionsFor(books),
  });
  return new McpHttpHandler(server, http);
}

export function createNovelRest(
  backend: McpBackendSource,
  opts: Omit<McpRestOptions, 'tools' | 'backend'> = {}
): McpRestHandler {
  return new McpRestHandler({
    tools: NOVEL_TOOLS.map(specOf),
    backend,
    instructions: instructionsFor(opts.books),
    ...opts,
  });
}
