/**
 * git 被强杀（内存不够、容器硬停、`kill -9`）时会把 `.git/index.lock` 留在仓库里，之后每一条要改暂存区的命令都报「锁已存在」，
 * 自动同步就此停住。这里只清**确认是自己留下、又没人在用**的那一个；差一条都不动，由提示告诉作者是哪个文件、怎么处理
 * （gitSync.ts 的 `classifyGitError`）——删错了正用着的锁，两个 git 同时写暂存区，仓库就坏了。
 *
 * 四条都对上才清：
 *
 * - **条子在**：自己每条会拿锁的命令，跑之前看过没有锁、在 `.git` 里记一张条子，跑完就撕（{@link whileLocking}）。条子还在，
 *   就是那条命令没跑完进程就没了。
 * - **锁是那时候建的**：git 一开始就拿锁，锁的时间要落在条子之后那一小段里。锁是独占着建的，那段时间里别的 git 建不出来。
 * - **条子是这台机器记的**：书放在共享目录、同步盘上时，另一台机器的 git 这里看不见。
 * - **这台机器上没有 git 在用这个仓库**（{@link gitInUse}）。只在 Linux 上查得准，别处一律当作有。
 *
 * 只写 `.git` 里自己那张条子、只删 `index.lock`，不碰作者的文件，所以不经 disk.ts 记账。
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { exists, isMissingFile } from '../model/fs';
import { describeError, scoped } from '../runtime/logger';

const log = scoped('Git同步');

const NOTE = 'novelwarden-git.json';
/** 锁的时间至多比条子晚这么多。提交、暂存最多跑 15 秒，换工作区那条一开始就拿锁。 */
const LOCK_AFTER_MS = 15_000;
/** 文件时间与系统时钟的误差（有的盘只精确到 2 秒）。 */
const CLOCK_SLACK_MS = 2_000;

/** 仓库根 → 真正的 git 目录：`.git` 可能是一份写着去处的文件（工作树、子模块）。 */
async function gitDirOf(root: string): Promise<string> {
  const dot = await fs.realpath(path.join(root, '.git'));
  if ((await fs.stat(dot)).isDirectory()) {
    return dot;
  }
  const to = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(dot, 'utf8'))?.[1] ?? '.git';
  return fs.realpath(path.resolve(root, to));
}

/** 跑一条会拿 `index.lock` 的 git 命令，期间留着条子。条子记不下、撕不掉都不挡这条命令。 */
export async function whileLocking<T>(root: string, run: () => Promise<T>): Promise<T> {
  const note = await leaveNote(root).catch(() => undefined);
  try {
    const result = await run();
    await tear(note);
    return result;
  } catch (err) {
    // 自己退出的（报了错也算）会带走自己的锁；被信号杀掉的不会，条子留着。
    if (!(err as { signal?: string | null }).signal) {
      await tear(note);
    }
    throw err;
  }
}

/** 锁已经在了就不记：不管是谁的，都不是接下来这条命令留下的。 */
async function leaveNote(root: string): Promise<string | undefined> {
  const gitDir = await gitDirOf(root);
  if (await exists(path.join(gitDir, 'index.lock'))) {
    return undefined;
  }
  const note = path.join(gitDir, NOTE);
  await fs.writeFile(note, JSON.stringify({ at: Date.now(), host: os.hostname() }));
  return note;
}

async function tear(note: string | undefined): Promise<void> {
  if (note) {
    await fs.rm(note, { force: true }).catch(() => undefined);
  }
}

/** 清掉自己上一次被强杀留下的 `index.lock`（条件见文件头）。绝不抛：清不了就照常往下走，由 git 自己报。 */
export async function clearOwnLock(root: string): Promise<void> {
  try {
    const gitDir = await gitDirOf(root);
    const lock = path.join(gitDir, 'index.lock');
    const left = await readNote(path.join(gitDir, NOTE));
    if (!left) {
      return;
    }
    const found = await fs.stat(lock).catch(() => undefined);
    if (!found) {
      await tear(path.join(gitDir, NOTE));
      return;
    }
    const after = found.mtimeMs - left.at;
    if (left.host !== os.hostname() || after < -CLOCK_SLACK_MS || after > LOCK_AFTER_MS + CLOCK_SLACK_MS) {
      return;
    }
    if (await gitInUse([await fs.realpath(root), gitDir])) {
      return;
    }
    // 查的这一会儿里锁换成了别的（作者手动删了、又跑了一条 git）：不是那一个了
    const now = await fs.stat(lock);
    if (now.ino !== found.ino || now.mtimeMs !== found.mtimeMs) {
      return;
    }
    await fs.unlink(lock);
    await tear(path.join(gitDir, NOTE));
    log.warn('上一次的 git 被强行结束，留下的锁文件已清掉', lock);
  } catch (err) {
    log.warn('没能检查上一次留下的锁文件', describeError(err));
  }
}

async function readNote(file: string): Promise<{ at: number; host: string } | undefined> {
  try {
    const note = JSON.parse(await fs.readFile(file, 'utf8')) as { at?: unknown; host?: unknown } | null;
    return typeof note?.at === 'number' && typeof note.host === 'string' ? { at: note.at, host: note.host } : undefined;
  } catch {
    return undefined;
  }
}

/** 这台机器上有没有 git 进程在用这几个目录：当前目录在里面、或在它们上级，或命令行里写着它们。看不清的当作有。 */
async function gitInUse(dirs: readonly string[]): Promise<boolean> {
  if (process.platform !== 'linux') {
    return true;
  }
  const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
  for (const pid of (await fs.readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
    const name = await fs.readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '');
    if (!/^git(-|$)/.test(name.trim())) {
      continue;
    }
    try {
      const cwd = await fs.readlink(`/proc/${pid}/cwd`);
      const args = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
      if (dirs.some((dir) => inside(cwd, dir) || inside(dir, cwd) || args.includes(dir))) {
        return true;
      }
    } catch (err) {
      // 刚好退掉了（或只剩个僵尸）的不算；别的用户的进程看不了，当作在用
      if (!isMissingFile(err) && (err as NodeJS.ErrnoException).code !== 'ESRCH') {
        return true;
      }
    }
  }
  return false;
}
