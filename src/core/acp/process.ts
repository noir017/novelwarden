/**
 * ACP 子进程管理：PATH 解析（含 Windows PATHEXT / .cmd 安全垫片）、环境变量白名单、
 * stderr 尾部缓冲（约 4KB）、进程树清理。
 */
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** 绝不透传给子进程的本程序敏感令牌（第 11 条 / 安全边界）。 */
const BLOCKED_ENV_KEYS = new Set(['NOVELWARDEN_TOKEN', 'NOVELFORGE_TOKEN']);

/** 系统运行所必需的基础环境变量（精确名，大小写不敏感匹配以兼容 Windows）。 */
const SYSTEM_ENV_EXACT = new Set([
  'PATH',
  'PATHEXT',
  'HOME',
  'USER',
  'LOGNAME',
  'USERNAME',
  'SHELL',
  'LANG',
  'TERM',
  'COLORTERM',
  'FORCE_COLOR',
  'NO_COLOR',
  'TMPDIR',
  'TMP',
  'TEMP',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'SSH_AUTH_SOCK',
  'DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'COMPUTERNAME',
  'OS',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'NODE_OPTIONS',
]);

/** 系统前缀白名单（区域设置与 XDG 目录）。 */
const SYSTEM_ENV_PREFIXES = ['LC_', 'XDG_'];

/** 各家 agent 认证与配置所需的环境变量前缀（大写比较）。 */
export const DEFAULT_AGENT_ENV_PREFIXES = [
  'ANTHROPIC_',
  'CLAUDE_',
  'OPENAI_',
  'CODEX_',
  'GEMINI_',
  'GOOGLE_',
  'OPENCODE_',
  'AGY_',
  'ANTIGRAVITY_',
  'VERTEX_',
  'AZURE_OPENAI_',
  'AWS_',
  'OPENROUTER_',
  'DEEPSEEK_',
  'OLLAMA_',
];

/**
 * 在 PATH 上解析命令路径。
 * - 命令本身带路径分隔符时直接检查该路径（Windows 上若无扩展名则按 PATHEXT 补齐）。
 * - Windows 上按 PATHEXT 顺序查找（默认 `.COM;.EXE;.BAT;.CMD`），识别 npm 全局安装的 `.cmd` 垫片。
 * 抽成纯函数，便于在 Linux 上单测 Windows 路径解析逻辑。
 */
export function resolveCommand(
  command: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
  isFile: (p: string) => boolean = defaultIsExecutable
): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) return undefined;

  const isWin = platform === 'win32';
  const pathMod = isWin ? path.win32 : path.posix;
  const exts = isWin ? parsePathext(env.PATHEXT ?? env.Pathext) : [''];
  const hasSep = trimmed.includes('/') || (isWin && trimmed.includes('\\'));

  const tryCandidates = (base: string): string | undefined => {
    if (!isWin) {
      return isFile(base) ? base : undefined;
    }
    const ext = pathMod.extname(base);
    if (ext) {
      return isFile(base) ? base : undefined;
    }
    for (const e of exts) {
      const candidate = base + e;
      if (isFile(candidate)) return candidate;
      const lower = base + e.toLowerCase();
      if (lower !== candidate && isFile(lower)) return lower;
    }
    return isFile(base) ? base : undefined;
  };

  if (hasSep) {
    return tryCandidates(trimmed);
  }

  const pathVal = isWin ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '');
  const sep = isWin ? ';' : ':';
  for (const rawDir of pathVal.split(sep)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    const hit = tryCandidates(pathMod.join(dir, trimmed));
    if (hit) return hit;
  }
  return undefined;
}

function parsePathext(raw: string | undefined): string[] {
  const list = (raw || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? s : `.${s}`));
  return list.length > 0 ? list : ['.COM', '.EXE', '.BAT', '.CMD'];
}

function defaultIsExecutable(p: string): boolean {
  try {
    const stat = fs.statSync(p);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface SpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/**
 * 构造安全的 spawn 参数。
 * 新版 Node（>=20.12）在 Windows 上不带 shell 直接 spawn `.cmd`/`.bat` 会抛 EINVAL；
 * 但直接开 `shell: true` 又容易因为未转义的元字符导致命令注入。
 * 这里显式走 `cmd.exe /d /s /c` + `windowsVerbatimArguments: true`，并对全部 cmd 元字符逐一转义，
 * 同时拒绝参数中的控制字符（\r / \n / \0）。
 */
export function buildSpawnSpec(
  resolvedCommand: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe'
): SpawnSpec {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(resolvedCommand)) {
    return { command: resolvedCommand, args: [...args] };
  }
  const cmdLine = [quoteForCmdExe(resolvedCommand), ...args.map(quoteForCmdExe)].join(' ');
  return {
    command: comspec,
    args: ['/d', '/s', '/c', `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * 把单个参数安全转义给 `cmd.exe /s /c "..."`。
 * 拒绝换行与 NUL（cmd.exe 会把换行当新命令执行，无法安全转义）。
 */
export function quoteForCmdExe(arg: string): string {
  if (/[\r\n\0]/.test(arg)) {
    throw new Error('Windows 命令参数不允许包含换行或空字符');
  }
  // 先按 Windows C 运行时规则处理双引号与反斜杠，再用 ^ 转义 cmd 元字符。
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1');
  const quoted = `"${escaped}"`;
  // 在 cmd.exe 解析阶段，%VAR% 和 !VAR! 即使在引号内也会展开，需用 ^ 或拆分阻断；
  // 其余元字符 & | < > ( ) ^ 在双引号外会被解释，全部用 ^ 转义确保不会逃逸。
  return quoted.replace(/[()%!^"<>&|]/g, '^$&');
}

/**
 * 构造白名单环境变量：只留系统必需项 + 允许的 agent 认证前缀 + 显式传入的 extraEnv，
 * 并强制剔除 NOVELWARDEN_TOKEN / NOVELFORGE_TOKEN。
 */
export function buildSafeEnv(
  baseEnv: Record<string, string | undefined>,
  allowedPrefixes: readonly string[] = DEFAULT_AGENT_ENV_PREFIXES,
  extraEnv?: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  const upperPrefixes = [...SYSTEM_ENV_PREFIXES, ...allowedPrefixes.map((p) => p.toUpperCase())];

  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (BLOCKED_ENV_KEYS.has(upper)) continue;
    if (SYSTEM_ENV_EXACT.has(upper) || upperPrefixes.some((p) => upper.startsWith(p))) {
      out[k] = v;
    }
  }

  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (BLOCKED_ENV_KEYS.has(k.toUpperCase())) continue;
      out[k] = v;
    }
  }

  return out;
}

/** 固定上限的 stderr 尾部环形缓冲（默认 4KB）。 */
export class StderrTail {
  private chunks: Buffer[] = [];
  private totalBytes = 0;

  constructor(private readonly maxBytes = 4096) {}

  push(chunk: Buffer | string): void {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buf.length === 0) return;
    if (buf.length >= this.maxBytes) {
      this.chunks = [buf.subarray(buf.length - this.maxBytes)];
      this.totalBytes = this.maxBytes;
      return;
    }
    this.chunks.push(buf);
    this.totalBytes += buf.length;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const head = this.chunks[0];
      const excess = this.totalBytes - this.maxBytes;
      if (head.length <= excess) {
        this.chunks.shift();
        this.totalBytes -= head.length;
      } else {
        this.chunks[0] = head.subarray(excess);
        this.totalBytes -= excess;
      }
    }
  }

  text(): string {
    if (this.chunks.length === 0) return '';
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

export interface SpawnedProcess {
  child: ChildProcessWithoutNullStreams;
  stderrTail: StderrTail;
  killTree: () => Promise<void>;
}

/** 拉起 ACP 子进程（POSIX 上 detached 成独立进程组以便整树清理）。 */
export function spawnAcpProcess(
  resolvedCommand: string,
  args: string[],
  cwd: string,
  env: Record<string, string>
): SpawnedProcess {
  const spec = buildSpawnSpec(resolvedCommand, args);
  const isPosix = process.platform !== 'win32';
  const child = spawn(spec.command, spec.args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: isPosix,
    windowsHide: true,
    ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });

  const stderrTail = new StderrTail(4096);
  child.stderr.on('data', (chunk: Buffer) => stderrTail.push(chunk));

  const killTree = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const pid = child.pid;
    if (!pid) return;

    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });

    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
      });
      try {
        child.kill();
      } catch {
        /* 进程可能已退出 */
      }
      await Promise.race([exited, delay(2000)]);
      return;
    }

    // POSIX：先给整个进程组发 SIGTERM，2 秒未退再发 SIGKILL。
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        return;
      }
    }
    const done = await Promise.race([exited.then(() => true), delay(2000).then(() => false)]);
    if (!done) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 已退 */
        }
      }
      await Promise.race([exited, delay(1000)]);
    }
  };

  return { child, stderrTail, killTree };
}

/** 探测命令版本（带超时，stdin 走 ignore 防止交互式 CLI 挂死）。 */
export function probeCommandVersion(
  resolvedCommand: string,
  versionArgs: string[],
  env: Record<string, string>,
  timeoutMs = 3000
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const spec = buildSpawnSpec(resolvedCommand, versionArgs);
    const child = spawn(spec.command, spec.args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    let out = '';
    const onChunk = (c: Buffer) => {
      if (out.length < 512) out += c.toString('utf8');
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    let settled = false;
    const finish = (v: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 忽略 */
      }
      finish(undefined);
    }, timeoutMs);
    child.once('error', () => finish(undefined));
    child.once('exit', (code) => {
      if (code !== 0) {
        finish(undefined);
        return;
      }
      const line = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      finish(line);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
