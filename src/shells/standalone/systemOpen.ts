import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import * as path from 'node:path';

/**
 * 交给系统默认程序打开（文件、目录或 URL）。
 *
 * 这一句 `explorer | open | xdg-open` 原先在两处各写了一份：`main.ts` 开浏览器、
 * `fileHost.ts` 的「在外部打开」。属于平台机制，所以留在壳里，但只留一份。
 *
 * `detached + unref`：起完就不管，别让子进程拖着服务不退出。
 * `spawn` 在找不到命令时是**异步**报错（ENOENT 走 error 事件；Bun 下直接抛），两种都接住：
 * 免得冒成 unhandled error 把整个服务带崩。返回起没起来——容器里没有 `xdg-open`，要如实告诉作者。
 */
export function openWithSystem(target: string): Promise<boolean> {
  const cmd =
    process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, [target], { detached: true, stdio: 'ignore' });
      child.on('error', () => resolve(false));
      child.on('spawn', () => resolve(true));
      child.unref();
    } catch {
      resolve(false);
    }
  });
}

/**
 * 这台机器上有没有 {@link openWithSystem} 要用的那个程序。Windows、macOS 自带；其余系统看 `PATH` 里有没有能执行的
 * `xdg-open`——容器、手机、没装桌面的服务器上没有。只看几个目录，每次出页面现查，装上之后刷新就有。
 */
export function canOpenWithSystem(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform === 'win32' || platform === 'darwin') {
    return true;
  }
  return (env.PATH ?? '').split(path.delimiter).some((dir) => {
    const file = path.join(dir, 'xdg-open');
    try {
      accessSync(file, constants.X_OK);
      return dir !== '' && statSync(file).isFile();
    } catch {
      return false;
    }
  });
}
