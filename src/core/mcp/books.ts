/**
 * 多书寻址：**一条 MCP 连接访问作者的全部小说。**
 *
 * 壳给出书单（{@link McpBookList}）时，这一层做三件事，`tools/novel/` 一行不改：
 *
 * - `tools/list` 给每个工具补一个可选参数 `project`（{@link withProjectParam}），并多出只读工具 `books`；
 * - `tools/call` 先取走 `project`（{@link takeProjectArg}）选书（{@link selectBook}），剩下的参数原样交给那本书的执行端；
 * - 状态简报与会话小本子按书分开记（[server.ts](server.ts)），换书不串。
 *
 * 不带 `project` 的老规矩不变：地址上的 `?project=`，再不然作者最近在网页上操作的那本；
 * 都没有而书单里只有一本就用它，好几本就回书单让 agent 自己挑。
 * 授权令牌锁定了工程（托管 ACP 会话）时只认那一本，`project` 指向别的书一律拒绝。
 * 没给书单的壳（VS Code）维持单书，什么也不加。
 */
import * as path from 'node:path';
import type { ToolSpec } from '../tools/types';
import { describeError, scoped } from '../runtime/logger';
import type { McpBackend } from './server';

const log = scoped('MCP');

/** 选书参数名。与地址上的 `?project=`、CLI 的 `--project` 同名。 */
export const PROJECT_ARG = 'project';
/** 列书工具名。 */
export const BOOKS_TOOL = 'books';

/** 书单里的一本。 */
export interface McpBook {
  /** 书名（工程目录名）。 */
  name: string;
  /** 服务端上的工程根目录。 */
  root: string;
  /** 服务端此刻是否已加载。 */
  open: boolean;
}

/** 壳给出的书单：这条连接能访问的全部已初始化小说工程。 */
export type McpBookList = () => readonly McpBook[] | Promise<readonly McpBook[]>;

/** 壳给出的执行端：`project` 是工程根目录，不给由壳决定（见 `McpServerOptions.backend`）。 */
export type McpBackendSource = (project?: string) => McpBackend | undefined | Promise<McpBackend | undefined>;

export const BOOKS_TOOL_SPEC: ToolSpec = {
  name: BOOKS_TOOL,
  description:
    '列出这条连接能访问的全部小说：书名、工程目录、是否已加载，并标出不带 `project` 时默认落到哪本。其余工具都可带 `project`（书名或工程目录）指定读写哪本书。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

const PROJECT_PARAM = {
  type: 'string',
  description: '读写哪本书：书名，同名时用工程目录（`books` 列出）。不填落在作者最近在网页上操作的那本；只有一本书时就是它。',
};

/** 给一条工具声明补上可选参数 `project`。不改原对象。 */
export function withProjectParam(spec: ToolSpec): ToolSpec {
  const params = spec.parameters ?? {};
  const props =
    params.properties && typeof params.properties === 'object' ? (params.properties as Record<string, unknown>) : {};
  return {
    ...spec,
    parameters: { ...params, type: params.type ?? 'object', properties: { ...props, [PROJECT_ARG]: PROJECT_PARAM } },
  };
}

/** 从调用参数里取走 `project`，剩下的原样交给工具。空串当没给。 */
export function takeProjectArg(args: Record<string, unknown>): { project?: string; rest: Record<string, unknown> } {
  if (!(PROJECT_ARG in args)) {
    return { rest: args };
  }
  const { [PROJECT_ARG]: raw, ...rest } = args;
  const project = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
  return { ...(project ? { project } : {}), rest };
}

export interface BookSelectDeps {
  backend: McpBackendSource;
  books?: McpBookList;
}

export type BookSelection =
  | { ok: true; backend: McpBackend; /** 按书分账（简报、小本子）用的键。 */ key: string }
  | { ok: false; error: string };

/**
 * 选书。`requested` 是这一次调用点名的书（参数 `project` 或地址 `?project=`，书名或工程目录），
 * `locked` 是授权令牌锁定的工程根。**绝不抛**：书单取不到就当空书单。
 */
export async function selectBook(
  deps: BookSelectDeps,
  requested?: string,
  locked?: string
): Promise<BookSelection> {
  let cached: readonly McpBook[] | undefined;
  const books = async (): Promise<readonly McpBook[]> => (cached ??= await safeBooks(deps.books));

  let target: string | undefined;
  if (requested) {
    const hit = resolveBook(requested, await books());
    if ('error' in hit) {
      return { ok: false, error: hit.error };
    }
    target = hit.root;
  }
  if (locked) {
    if (target && !samePath(target, locked)) {
      return { ok: false, error: `这条连接只能访问绑定的小说工程（${path.basename(locked)}），不能换到「${requested}」。` };
    }
    target = locked;
  }

  let backend = await deps.backend(target);
  if (!backend && !target && deps.books) {
    const all = await books();
    if (all.length === 1) {
      target = all[0].root;
      backend = await deps.backend(target);
    } else if (all.length > 1) {
      return {
        ok: false,
        error: `没有指定哪本书，作者也还没在网页上打开任何一本。请带上 \`${PROJECT_ARG}\` 参数，可选的书：\n${bookLines(all)}`,
      };
    }
  }
  if (!backend) {
    if (!target) {
      return { ok: false, error: 'Novelwarden 现在没有打开任何小说工程。请作者先在 Novelwarden 里打开一个工程。' };
    }
    const all = deps.books ? await books() : [];
    const hint = all.length > 0 ? `\n可选的书：\n${bookLines(all)}` : '';
    return {
      ok: false,
      error: `Novelwarden 里没有打开这个小说工程：${requested ?? target}。请确认目录存在且已初始化，或先在 Novelwarden 里打开它。${hint}`,
    };
  }
  return { ok: true, backend, key: backend.root ?? target ?? '' };
}

/**
 * `books` 工具的回复。`defaultRoot` 是不带 `project` 时落到的那本；`locked` 给了只列那一本。
 */
export async function describeBooks(deps: BookSelectDeps, locked?: string): Promise<string> {
  let all = await safeBooks(deps.books);
  let defaultRoot: string | undefined;
  try {
    defaultRoot = (await deps.backend(locked))?.root ?? locked;
  } catch (err) {
    log.warn('取默认工程失败', describeError(err));
  }
  if (locked) {
    const mine = all.filter((b) => samePath(b.root, locked));
    all = mine.length > 0 ? mine : [{ name: path.basename(locked), root: locked, open: true }];
  }
  if (all.length === 0) {
    return '这条连接现在访问不到任何小说工程。请作者先在 Novelwarden 里打开一个工程，或在服务端配置书库目录。';
  }
  if (!defaultRoot && all.length === 1) {
    defaultRoot = all[0].root;
  }
  const names = new Map<string, number>();
  for (const b of all) {
    names.set(b.name, (names.get(b.name) ?? 0) + 1);
  }
  const lines = all.map((b) => {
    const tags = [b.open ? '已加载' : '', defaultRoot && samePath(b.root, defaultRoot) ? '默认' : '']
      .filter(Boolean)
      .join('、');
    return `- ${b.name} · ${b.root}${tags ? `（${tags}）` : ''}`;
  });
  const head = `共 ${all.length} 本。其余工具带 \`${PROJECT_ARG}=书名\` 指定读写哪本${
    defaultRoot ? '，不带就是标「默认」的那本' : '，不带时须指定'
  }。`;
  const dup = [...names.values()].some((n) => n > 1) ? '\n有同名的书，指定时改用工程目录。' : '';
  return `${head}\n${lines.join('\n')}${dup}`;
}

/** 书名、目录名或工程目录 → 工程根。认不出就原样当目录交给壳（壳会按需加载已初始化的目录）。 */
function resolveBook(requested: string, books: readonly McpBook[]): { root: string } | { error: string } {
  const byRoot = books.find((b) => samePath(b.root, requested));
  if (byRoot) {
    return { root: byRoot.root };
  }
  const byName = books.filter((b) => b.name === requested || path.basename(b.root) === requested);
  if (byName.length === 1) {
    return { root: byName[0].root };
  }
  if (byName.length > 1) {
    return { error: `有 ${byName.length} 本书都叫「${requested}」，请改用工程目录指定：\n${bookLines(byName)}` };
  }
  return { root: requested };
}

async function safeBooks(list?: McpBookList): Promise<readonly McpBook[]> {
  if (!list) {
    return [];
  }
  try {
    return await list();
  } catch (err) {
    log.warn('取书单失败', describeError(err));
    return [];
  }
}

function bookLines(books: readonly McpBook[]): string {
  return books.map((b) => `- ${b.name} · ${b.root}`).join('\n');
}

/** 两个工程目录是不是同一个（Windows 不分大小写）。 */
export function samePath(a: string, b: string): boolean {
  const na = path.resolve(a).replace(/[\\/]+$/, '');
  const nb = path.resolve(b).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}
