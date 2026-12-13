import * as path from 'node:path';

/**
 * 避开 Windows 的动态端口段（Hyper-V / WinNAT 会在里面随机整段保留，被保留的端口
 * listen 直接报 EADDRINUSE，顺延 20 个也可能跳不出去）：默认 49152 起，改过的机器常是 1024 起。
 */
export const DEFAULT_PORT = 36800;

/** 书库目录的环境变量：多个目录按系统路径分隔符（POSIX `:`、Windows `;`）分开。 */
export const LIBRARY_ENV = 'NOVELWARDEN_LIBRARY';

/** 从 {@link LIBRARY_ENV} 读书库目录，去空。 */
export function libraryDirsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  return (env[LIBRARY_ENV] ?? '')
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d));
}

export interface CliOptions {
  /** 小说工程目录。不带位置参数且不是 `init` 时为空——进空窗口。 */
  root: string | undefined;
  port: number;
  /** 监听地址。缺省只绑本机；绑别的地址必须配令牌（见 auth.ts 的 `exposureError`）。 */
  host: string;
  open: boolean;
  init: boolean;
  /** 终端里连 debug 级日志一起打（逐章进度等）。网页的日志页始终收全量。 */
  verbose: boolean;
  /** `--library DIR`（可重复）：书库目录。为空时由服务读 {@link LIBRARY_ENV}。 */
  library: string[];
}

/**
 * novelwarden [dir] [--port N] [--host ADDR] [--library DIR ...] [--no-open] [--verbose]
 * novelwarden init [dir]
 * novelwarden mcp <status|tools|call|toolName> [...]
 *
 * 不带目录起服务时 `root` 为 undefined（不再把 cwd 当成工程）。
 * `init` 不带目录时仍默认当前目录，与原来一致。
 * 令牌不走参数（会出现在 `ps` 里），只认环境变量 `NOVELWARDEN_TOKEN`（旧名 `NOVELFORGE_TOKEN` 兼容），由 main.ts 读。
 */
export function parseArgs(argv: string[]): CliOptions {
  let port = DEFAULT_PORT;
  let host = '127.0.0.1';
  let open = true;
  let init = false;
  let verbose = false;
  const library: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') {
      port = Number(argv[++i]) || DEFAULT_PORT;
    } else if (a === '--host') {
      host = argv[++i]?.trim() || '127.0.0.1';
    } else if (a === '--library') {
      const dir = argv[++i]?.trim();
      if (dir) {
        library.push(path.resolve(dir));
      }
    } else if (a === '--no-open') {
      open = false;
    } else if (a === '--verbose' || a === '-v') {
      verbose = true;
    } else if (a === 'init') {
      init = true;
    } else if (!a.startsWith('-')) {
      rest.push(a);
    }
  }
  let root: string | undefined;
  if (rest.length > 0) {
    root = path.resolve(rest[0]);
  } else if (init) {
    root = path.resolve('.');
  }
  return { root, port, host, open, init, verbose, library };
}
