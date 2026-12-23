/**
 * 独立版入口：`bun run src/shells/standalone/main.ts [dir]` 或
 * `bun build --compile` 出的单文件可执行文件。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dirBaseName, initProjectFlow } from '../../core/actions';
import { initHost } from '../../core/host';
import { NovelProject } from '../../core/model/project';
import { FileConfigStore } from '../../core/stores';
import { tokenFromEnv, exposureError } from './auth';
import { parseArgs } from './cli';
import { runMcpCli } from './mcpCli';
import { startStandaloneServer, type StandaloneServerHandle } from './server';
import { openWithSystem } from './systemOpen';
import { TerminalHost } from './terminalHost';

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === 'mcp') {
    process.exit(await runMcpCli(rawArgs.slice(1)));
  }

  const opts = parseArgs(rawArgs);

  if (opts.init) {
    // CLI 交互式 init：终端问答后写盘，不开服务。
    // 流程本身**复用 core 的 initProjectFlow**——插件命令、网页按钮走的是同一条，
    // 这里只是换了个把问答接到终端上的 Host。
    const host = new TerminalHost(new FileConfigStore());
    initHost(host);
    const root = opts.root ?? path.resolve('.');
    const project = NovelProject.open(root);
    try {
      if (await initProjectFlow(project, dirBaseName(project))) {
        console.log(`已初始化：${path.join(root, '.novelwarden')}`);
      }
    } finally {
      host.close();
    }
    process.exit(0);
  }

  if (opts.root && !hasProject(opts.root)) {
    console.log(`提示：目录还不是小说工程：${opts.root}`);
    console.log('可先跑 novelwarden init，或在网页上点「初始化工程」。');
  }

  // 绑非回环地址却没配令牌：宁可起不来，也不要让别的机器免密连进来。
  const token = tokenFromEnv();
  const exposure = exposureError(opts.host, token);
  if (exposure) {
    console.error(exposure);
    process.exit(1);
  }

  // 端口被占时顺延，最多试 20 次。
  let port = opts.port;
  let handle: StandaloneServerHandle;
  for (let i = 0; ; i++) {
    try {
      handle = await startStandaloneServer({
        root: opts.root,
        port,
        host: opts.host,
        token,
        verbose: opts.verbose,
        ...(opts.library.length > 0 ? { libraryDirs: opts.library } : {}),
      });
      port = handle.port;
      break;
    } catch (err) {
      if (i >= 20) {
        throw err;
      }
      port++;
    }
  }

  // 退出信号：收掉所有工程、托管 agent 子进程与授权令牌后再退出。
  let shuttingDown = false;
  const shutdown = (signal: 'SIGINT' | 'SIGTERM'): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void handle.stop().finally(() => {
      process.exit(signal === 'SIGINT' ? 130 : 0);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (opts.open) {
    void openWithSystem(`http://127.0.0.1:${port}/`);
  }
}

void main();

/** 三个元数据目录都算小说工程：新名 `.novelwarden/`，旧名 `.novelforge/` 与 `.novel/` 继续能打开。 */
function hasProject(root: string): boolean {
  return ['.novelwarden', '.novelforge', '.novel'].some((dir) =>
    fs.existsSync(path.join(root, dir, 'project.json'))
  );
}
