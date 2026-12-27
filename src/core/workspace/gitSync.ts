/**
 * 工程目录的 Git 自动同步（工程级设置 `project.json` 的 `gitAutoSync`，默认关闭）。
 *
 * - **节流合并**：保存文件或完成一次「同步章节」后，按节流窗口（默认 30 秒，可用 `NOVELWARDEN_GIT_SYNC_MS` 覆盖）
 *   把多次改动合并为一次 `git add -A && git commit`，提交说明列出变更文件。
 * - **空闲推送**：配了远端时，若当前无长任务在跑则先拉取、把远端的新提交合进来，再 `git push`；忙碌时延后到空闲再推。
 * - **不丢数据、不卡编辑器**：所有 git 命令异步执行并带超时与 `GIT_TERMINAL_PROMPT=0`。合并**不在作者的工作区里做**：先在 `.git`
 *   里的临时工作树合好（{@link mergeAside}），合得上才一步换过去（{@link takeTheirs}）；合不上只是扔掉那个工作树，在界面上说明。
 * - **单飞排队**：同一工程同一时刻只跑一轮同步，同步期间又有新保存则记下待续跑，结束后按节流再跑一轮。
 * - **只管自己的仓库**：工程根必须就是仓库根。在大仓库的子目录里时，`git add -A` 会把别处没写完的改动一起提交推送，别处有没提交的
 *   改动时又次次合不进远端的新提交——所以拒绝开启；以前就开着的停在 `subdir`、只提示一次，作者在工程里自己建了仓库就接着同步。
 * - **内部文件不进 Git**：工程库每记一条日志就变，会话（`sessions/`）、回收站（`.trash/`）与候选稿（`candidates/`）也不应进版本库。每轮提交之前先补
 *   忽略规则、把已跟踪的移出跟踪（{@link keepInternalsOut}），保留本地内容与既有历史；远端带来的那份在合并时就摘掉，本地文件不会被换。
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exists, readText, TMP_FILE_GLOB } from '../model/fs';
import type { NovelProject } from '../model/project';
import { scoped } from '../runtime/logger';
import { writeOnDisk } from './disk';
import { clearOwnLock, whileLocking } from './gitLock';
import { DB_FILES } from './guard';

const log = scoped('Git同步');

/** 默认节流窗口：30 秒内的多次保存/同步合并成一次提交。 */
export const DEFAULT_GIT_SYNC_THROTTLE_MS = 30_000;
/** 编辑器忙碌时等待空闲的重试间隔。 */
export const DEFAULT_GIT_SYNC_IDLE_RETRY_MS = 5_000;

const LOCAL_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 60_000;
/** 往工作区里写文件那一步：半路掐掉就剩一半新一半旧，给足时间。 */
const CHECKOUT_TIMEOUT_MS = 10 * 60_000;
const MAX_BUFFER = 4 * 1024 * 1024;

export type GitSyncPhase =
  | 'off'
  | 'idle'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'localOnly'
  | 'notRepo'
  /** 工程只是某个仓库里的一个子目录：不提交、不推送。 */
  | 'subdir'
  | 'conflict'
  | 'error';

export type GitSyncTrigger = 'save' | 'finalize' | 'manual';

export interface GitSyncStatus {
  enabled: boolean;
  phase: GitSyncPhase;
  /** 简短状态标签（标题栏指示器与设置页显示）。 */
  label: string;
  /** 详细说明（悬停提示、错误/冲突指引、最近一次提交摘要）。 */
  detail?: string;
  /** 最近一次成功提交或同步的时间戳（ms）。 */
  lastSyncAt?: number;
  /** 最近一次提交的短 hash。 */
  lastCommit?: string;
  /** 最近一次提交说明的首行。 */
  lastMessage?: string;
  /** 是否配置了远端。 */
  hasRemote?: boolean;
}

export interface GitRemoteInfo {
  /** 当前分支名；游离 HEAD 时为 undefined。 */
  branch?: string;
  /** 游离 HEAD。 */
  detached: boolean;
  /** 已配置的上游跟踪分支（如 `origin/main`）。 */
  upstream?: string;
  /** 远端名（优先上游所属远端，其次 `origin`，再次第一个远端）。 */
  remote?: string;
}

export interface GitSyncOptions {
  /** 节流窗口（毫秒），默认 30 秒。 */
  throttleMs?: number;
  /** 忙碌时等待空闲的重试间隔（毫秒），默认 5 秒。 */
  idleRetryMs?: number;
  /** 当前是否有生成/批量任务在跑（忙碌时延后 pull/push 到空闲）。 */
  isBusy?: () => boolean;
  /** 状态变化回调（用于推送到前端）。 */
  onStatus?: (status: GitSyncStatus) => void;
  /** 需要主动弹出提示时回调（冲突、错误、非仓库等）。 */
  onNotify?: (message: string, level: 'info' | 'error') => void;
  /** 合进了远端的新提交、磁盘文件变了时回调（用于刷新界面状态）。 */
  onExternalChange?: () => void;
}

interface GitExecError extends Error {
  code?: string | number;
  killed?: boolean;
  signal?: string;
  stdout?: string;
  stderr?: string;
}

// ---------------------------------------------------------------- 纯函数

/**
 * 解析 `git status --porcelain -uall`（配合 `-c core.quotepath=off`）的输出，返回变更文件路径列表。
 * 注意：不能先对整段输出 `.trim()`，第一行可能以空格开头（如 ` M chapters/001.txt`）。
 */
export function parsePorcelainPaths(out: string): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.length < 4) {
      continue;
    }
    const xy = line.slice(0, 2);
    let raw = line.slice(3);
    if ((xy.includes('R') || xy.includes('C')) && raw.includes(' -> ')) {
      raw = raw.slice(raw.lastIndexOf(' -> ') + 4);
    }
    const cleaned = unquoteGitPath(raw).trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      files.push(cleaned);
    }
  }
  return files;
}

function unquoteGitPath(p: string): string {
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) {
    return p.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return p;
}

/** 构造清晰的中文提交说明，列出改了哪些文件。不带 AI 署名。 */
export function buildCommitMessage(files: readonly string[], trigger: GitSyncTrigger = 'save'): string {
  const prefix = trigger === 'finalize' ? '自动同步（同步章节）' : '自动同步';
  if (files.length === 0) {
    return `${prefix}：更新工程文件`;
  }
  if (files.length <= 3) {
    return `${prefix}：更新 ${files.join('、')}`;
  }
  const head = `${prefix}：更新 ${files.slice(0, 3).join('、')} 等 ${files.length} 个文件`;
  const listed = files.slice(0, 50).map((f) => `- ${f}`);
  if (files.length > 50) {
    listed.push(`- ……其余 ${files.length - 50} 个文件`);
  }
  return `${head}\n\n变更文件：\n${listed.join('\n')}`;
}

/** 两边改了同一处。 */
const MERGE_CONFLICT = {
  phase: 'conflict' as const,
  label: '同步冲突',
  detail:
    '远端与本地改了同一处，自动合不上。本地文件没有动，本地提交也都在。请在终端用 git pull --no-rebase 合并、解决冲突并提交，之后会接着同步。',
};

function blockedByIgnored(files: readonly string[]): typeof MERGE_CONFLICT {
  const names = `${files.slice(0, 3).join('、')}${files.length > 3 ? ` 等 ${files.length} 份` : ''}`;
  return {
    ...MERGE_CONFLICT,
    detail: `远端新增了 ${names}，本地同一个位置上已经有一份没进 Git 的（被忽略规则挡着），内容不一样。为了不盖掉它，这次没有合并；请先把本地那份改名或移走。`,
  };
}

function unwritable(why: string): { phase: 'error'; label: string; detail: string } {
  return {
    phase: 'error',
    label: '写不进工程目录',
    detail: `远端的新内容写不进工程目录，已经退回原样，本地提交都在。请检查目录权限和磁盘空间。（${why}）`,
  };
}

/** 将常见 git 报错翻译成简明人话，并区分冲突与普通错误。 */
export function classifyGitError(
  stderr: string,
  phase: 'commit' | 'pull' | 'push'
): { phase: 'conflict' | 'error'; label: string; detail: string } {
  const raw = stderr.trim();
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // git 先打进度再报错：优先挑报错那一行
  const firstLine = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? '';

  if (/CONFLICT|could not apply|Merge conflict|rebase in progress|needs merge/i.test(raw)) {
    return MERGE_CONFLICT;
  }
  if (/Please tell me who you are|unable to auto-detect email|Author identity unknown/i.test(raw)) {
    return {
      phase: 'error',
      label: '提交失败',
      detail: '未配置 Git 用户名或邮箱，请先运行 git config user.name 与 user.email。',
    };
  }
  if (/Authentication failed|Permission denied|could not read Username|Host key verification failed|terminal prompts disabled/i.test(raw)) {
    return {
      phase: 'error',
      label: phase === 'pull' ? '拉取失败' : '推送失败',
      detail: '远端认证失败，请检查 SSH 密钥或凭据配置（本地提交已保留）。',
    };
  }
  if (/Could not resolve host|Failed to connect|Connection refused|Connection timed out|Network is unreachable|unable to access|timed out|ETIMEDOUT/i.test(raw)) {
    return {
      phase: 'error',
      label: phase === 'pull' ? '拉取失败' : '推送失败',
      detail: '无法连接远端仓库，请检查网络后重试（本地提交已保留）。',
    };
  }
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(raw)) {
    return {
      phase: 'error',
      label: '推送被拒',
      detail: '远端有尚未合并的新提交，请稍后重试或在终端检查冲突（本地提交已保留）。',
    };
  }
  if (/index\.lock|Unable to create .*\.lock/i.test(raw)) {
    const lock = /Unable to create '(.+?\.lock)'/.exec(raw)?.[1];
    return {
      phase: 'error',
      label: '仓库被占用',
      detail:
        `仓库里有锁文件${lock ? ` ${lock}` : ''}：可能另一个 Git 正在操作，也可能是上次被强行结束时留下的。你的文件没有动，下次存盘会再试。` +
        '一直这样的话，先确认没有别的 Git 在用这个仓库（终端、别的编辑器、另一台机器打开的同一个目录），再手动删掉这个文件。',
    };
  }

  const label = phase === 'commit' ? '提交失败' : phase === 'pull' ? '拉取失败' : '推送失败';
  const suffix = phase === 'commit' ? '' : '（本地提交已保留）';
  return {
    phase: 'error',
    label,
    detail: firstLine ? `${label}：${firstLine}${suffix}` : `${label}${suffix}`,
  };
}

// ---------------------------------------------------------------- git 执行

function runGit(cwd: string, args: string[], timeoutMs = LOCAL_TIMEOUT_MS, input?: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    };
    if (!env.GIT_SSH_COMMAND) {
      env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
    }
    const child = execFile(
      'git',
      ['-c', 'core.quotepath=off', ...args],
      {
        cwd,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        env,
      },
      (err, stdout, stderr) => {
        if (err) {
          const gitErr = err as GitExecError;
          gitErr.stdout = stdout;
          gitErr.stderr = stderr;
          reject(gitErr);
        } else {
          resolve({ stdout, stderr });
        }
      }
    );
    if (input !== undefined) {
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}

/** 会改暂存区、要拿 `index.lock` 的那几条走这里：被强杀时认得出锁是自己留下的（gitLock.ts）。 */
const runLocking: typeof runGit = (cwd, ...rest) => whileLocking(cwd, () => runGit(cwd, ...rest));

function errorText(err: unknown): string {
  const e = err as GitExecError | undefined;
  if (!e) {
    return '';
  }
  if (e.signal) {
    return e.killed ? 'timed out' : `git 被强行结束了（${e.signal}）`;
  }
  return [e.stderr, e.stdout, e.message].filter((s) => typeof s === 'string' && s.trim()).join('\n');
}

type GitRepoProbe = { ok: true } | { ok: false; reason: 'notInstalled' | 'notRepo' } | { ok: false; reason: 'subdir'; top: string };

export async function probeGitRepo(root: string): Promise<GitRepoProbe> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--is-inside-work-tree']);
    if (stdout.trim() !== 'true') {
      return { ok: false, reason: 'notRepo' };
    }
    // 仓库根到这里的相对路径：在仓库根上是空的。不拿 --show-toplevel 跟工程根比字符串，符号链接、Windows 的盘符与斜杠都会对不上。
    if (!(await runGit(root, ['rev-parse', '--show-prefix'])).stdout.trim()) {
      return { ok: true };
    }
    const top = await runGit(root, ['rev-parse', '--show-toplevel']);
    return { ok: false, reason: 'subdir', top: top.stdout.trim() };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return { ok: false, reason: code === 'ENOENT' ? 'notInstalled' : 'notRepo' };
  }
}

function subdirDetail(top: string): string {
  return `这本书在另一个 Git 仓库（${top}）的子目录里，自动同步会把仓库别处的改动一起提交推送，所以不启用。请在工程目录里单独 git init，或把工程搬出那个仓库。`;
}

export async function probeGitRemote(root: string): Promise<GitRemoteInfo> {
  let branch: string | undefined;
  let detached = false;
  try {
    const { stdout } = await runGit(root, ['symbolic-ref', '--short', 'HEAD']);
    branch = stdout.trim() || undefined;
  } catch {
    // 可能是游离 HEAD，也可能是尚未有任何提交的新仓库（symbolic-ref 在无提交仓库里仍返回分支名，失败则多半是游离 HEAD）
    try {
      const { stdout } = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
      const name = stdout.trim();
      if (name === 'HEAD') {
        detached = true;
      } else if (name) {
        branch = name;
      }
    } catch {
      detached = false;
    }
  }

  let upstream: string | undefined;
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    upstream = stdout.trim() || undefined;
  } catch {
    upstream = undefined;
  }

  let remote: string | undefined;
  if (upstream) {
    remote = upstream.split('/')[0];
  } else {
    try {
      const { stdout } = await runGit(root, ['remote']);
      const remotes = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      remote = remotes.includes('origin') ? 'origin' : remotes[0];
    } catch {
      remote = undefined;
    }
  }

  return { branch, detached, upstream, remote };
}

async function headRev(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', 'HEAD']);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function shortHead(root: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--short', 'HEAD']);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

async function aheadCount(root: string, upstream: string): Promise<number> {
  try {
    const { stdout } = await runGit(root, ['rev-list', '--count', `${upstream}..HEAD`]);
    const n = Number(stdout.trim());
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** 引用（`@{u}`、`refs/remotes/…`）指着哪个提交；没有这个引用给 undefined。 */
async function resolveCommit(root: string, ref: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** 元数据目录下默认排除进 Git 的内部目录：对话会话、回收站与章节候选稿。 */
const EXCLUDED_META_DIRS = ['sessions', '.trash', 'candidates'] as const;
/** 写进元数据目录 `.gitignore` 的规则：工程库（连同 `-wal` / `-shm`）、覆盖写临时文件、会话、回收站与候选稿。 */
const IGNORE_RULES = [...DB_FILES.map((name) => `/${name}*`), '.*.nwtmp', ...EXCLUDED_META_DIRS.map((dir) => `/${dir}/`)];

/**
 * 要提交的范围：整个工程，除了覆盖写到一半进程没了留下的临时文件（正文目录里也会有）。用 pathspec 排除，不往作者的 `.gitignore` 里写。
 */
const EVERYTHING = ['.', `:(exclude,glob)${TMP_FILE_GLOB}`];
/** 本程序原子写临时文件名：`.` + 12 位十六进制 + `.nwtmp`（与 `TMP_FILE_GLOB` 对齐）。 */
const OWN_TMP_NAME_RE = /^\.[0-9a-f]{12}\.nwtmp$/;
/** 元数据目录下的临时文件名（与 `.novelwarden/.gitignore` 的 `.*.nwtmp` 对齐）。 */
const META_TMP_NAME_RE = /^\..*\.nwtmp$/;
/** 扫描元数据目录实存禁入文件时跳过的大对象目录（自带忽略规则且文件极多）。 */
const SKIP_SCAN_DIRS = new Set(['checkpoints', 'history']);

class InternalExcludeError extends Error {
  constructor(
    readonly label: string,
    readonly detail: string,
    readonly raw: string
  ) {
    super(detail);
  }
}

function firstErrorLine(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? '未知错误';
}

function formatSamplePaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join('、');
  return paths.length > 3 ? `${shown} 等 ${paths.length} 份` : shown;
}

/**
 * 判定一条仓库相对路径是否属于禁止进入 Git 的内部文件：
 * - 元数据目录根下的工程库（`novelwarden.db*` / `novelforge.db*`）；
 * - 元数据目录下的会话、回收站与候选稿（`sessions/`、`.trash/`、`candidates/`）；
 * - 元数据目录下任意层级的 `.*.nwtmp`；
 * - 工程任意位置的原子写临时文件（`.[0-9a-f]{12}.nwtmp`）。
 */
export function isForbiddenInternalPath(novelDirName: string, relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const base = path.posix.basename(norm);
  if (OWN_TMP_NAME_RE.test(base)) {
    return true;
  }
  const prefix = `${novelDirName}/`;
  if (!norm.startsWith(prefix)) {
    return false;
  }
  const inside = norm.slice(prefix.length);
  if (META_TMP_NAME_RE.test(base)) {
    return true;
  }
  if (EXCLUDED_META_DIRS.some((dir) => inside === dir || inside.startsWith(`${dir}/`))) {
    return true;
  }
  return !inside.includes('/') && DB_FILES.some((name) => inside.startsWith(name));
}

/** 独立扫描当前 Git 暂存区（索引），返回仍包含的禁入数据库或临时文件路径。 */
export async function findForbiddenStagedPaths(project: NovelProject): Promise<string[]> {
  const cached = await gitPaths(project.root, ['ls-files', '--cached', '-z']);
  return cached.filter((rel) => isForbiddenInternalPath(project.novelDirName, rel));
}

async function collectExistingForbiddenInNovelDir(project: NovelProject): Promise<string[]> {
  const found: string[] = [];
  const walk = async (absDir: string, relDir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      throw err;
    }
    for (const entry of entries) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth === 0 && SKIP_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        await walk(path.join(absDir, entry.name), rel, depth + 1);
      } else if (isForbiddenInternalPath(project.novelDirName, rel)) {
        found.push(rel);
      }
    }
  };
  await walk(project.novelDir, project.novelDirName, 0);
  return found;
}

/** 补齐 `.novelwarden/.gitignore` 并用 `git check-ignore --no-index` 验证规则实际生效；任一异常立刻抛出，不碰暂存区。 */
async function ensureIgnoreRules(project: NovelProject): Promise<void> {
  const file = path.join(project.novelDir, '.gitignore');
  const displayFile = `${project.novelDirName}/.gitignore`;
  let text = '';
  try {
    text = await readText(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      const raw = errorText(err);
      throw new InternalExcludeError(
        '排除规则读取失败',
        `无法读取 ${displayFile}，自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。请检查该路径是否被改成目录或权限受限。（${firstErrorLine(raw)}）`,
        raw
      );
    }
  }

  const have = new Set(text.split(/\r?\n/).map((line) => line.trim()));
  const missing = IGNORE_RULES.filter((rule) => !have.has(rule));
  if (missing.length > 0) {
    const head = text === '' || text.endsWith('\n') ? text : `${text}\n`;
    try {
      await writeOnDisk(project, file, `${head}# Novelwarden 的内部文件（日志库、临时文件、会话、回收站与候选稿），不用进 Git\n${missing.join('\n')}\n`);
    } catch (err) {
      const raw = errorText(err);
      throw new InternalExcludeError(
        '排除规则写入失败',
        `无法将内部文件排除规则写入 ${displayFile}，自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。请检查目录与文件权限。（${firstErrorLine(raw)}）`,
        raw
      );
    }
  }

  const probeSet = new Set<string>([
    ...DB_FILES.flatMap((name) => [
      `${project.novelDirName}/${name}`,
      `${project.novelDirName}/${name}-wal`,
      `${project.novelDirName}/${name}-shm`,
    ]),
    `${project.novelDirName}/.000000000000.nwtmp`,
    `${project.novelDirName}/.probe.nwtmp`,
    `${project.novelDirName}/sessions/probe.json`,
    `${project.novelDirName}/.trash/probe.txt`,
    `${project.novelDirName}/candidates/probe/index.json`,
  ]);
  try {
    for (const rel of await collectExistingForbiddenInNovelDir(project)) {
      probeSet.add(rel);
    }
  } catch (err) {
    const raw = errorText(err);
    throw new InternalExcludeError(
      '排除规则检查失败',
      `无法扫描 ${project.novelDirName}/ 检查排除规则，自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。（${firstErrorLine(raw)}）`,
      raw
    );
  }

  const probes = [...probeSet];
  let ignored: Set<string>;
  try {
    const { stdout } = await runGit(project.root, ['check-ignore', '--no-index', '-z', '--stdin'], LOCAL_TIMEOUT_MS, probes.join('\0'));
    ignored = new Set(stdout.split('\0').filter(Boolean));
  } catch (err) {
    const gitErr = err as GitExecError;
    // `git check-ignore` 返回 1 且无 stderr 表示「没有任何路径被忽略」
    if (gitErr.code === 1 && !(gitErr.stderr ?? '').trim()) {
      ignored = new Set();
    } else {
      const raw = errorText(err);
      throw new InternalExcludeError(
        '排除规则检查失败',
        `无法验证 ${displayFile} 是否生效，自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。（${firstErrorLine(raw)}）`,
        raw
      );
    }
  }

  const unignored = probes.filter((p) => !ignored.has(p));
  if (unignored.length > 0) {
    throw new InternalExcludeError(
      '排除规则未生效',
      `内部文件的 Git 忽略规则未生效（${formatSamplePaths(unignored)} 未被忽略），自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。请检查 ${displayFile} 及相关忽略规则中是否存在否定规则（!）。`,
      unignored.join('\n')
    );
  }
}

/**
 * 提交之前把内部文件挡在 Git 外面：元数据目录的 `.gitignore` 缺哪条规则补哪条（作者写的留着），
 * 工程库、临时文件、会话（`sessions/`）、回收站（`.trash/`）与候选稿（`candidates/`）若已被跟踪则移出跟踪、保留本地文件与既有历史。
 * 没跟踪过、规则也齐时什么都不改。
 * 以前提交进去的临时文件（{@link EVERYTHING}）一起移出。返回这次有没有移出东西。
 * 任何一步失败或规则未生效都会抛出异常、停止本轮同步，不静默放行。
 * `-f`：上一次 `add` 进暂存区、没提交成的那一版跟现在的库对不上，不加会拒绝；配着 `--cached` 只动暂存区。
 */
async function keepInternalsOut(
  project: NovelProject,
  beforeTouchIndex: () => Promise<void>,
  markIndexTouched: () => void
): Promise<boolean> {
  await ensureIgnoreRules(project);
  const trackedForbidden = await findForbiddenStagedPaths(project);
  if (trackedForbidden.length === 0) {
    return false;
  }
  await beforeTouchIndex();
  try {
    await gitOnPaths(project.root, ['rm', '--cached', '-f'], trackedForbidden);
    markIndexTouched();
    log.info('内部文件已移出 Git 跟踪（本地文件还在）', trackedForbidden.join(', '));
  } catch (err) {
    const raw = errorText(err);
    if (/index\.lock|Unable to create .*\.lock/i.test(raw)) {
      throw err;
    }
    throw new InternalExcludeError(
      '移出跟踪失败',
      `无法将 ${formatSamplePaths(trackedForbidden)} 移出 Git 跟踪，自动同步已停止（未提交、未推送，本地文件与原暂存均未改动）。（${firstErrorLine(raw)}）`,
      raw
    );
  }
  const stillTracked = await findForbiddenStagedPaths(project);
  if (stillTracked.length > 0) {
    throw new InternalExcludeError(
      '暂存区仍含禁入文件',
      `移出跟踪后，暂存区仍包含禁入内部文件（${formatSamplePaths(stillTracked)}），自动同步已停止（未提交、未推送，本地文件与原暂存均已保留）。`,
      stillTracked.join('\n')
    );
  }
  return true;
}

/** 合并远端时顺手摘出跟踪的内部路径（工程库与 {@link EXCLUDED_META_DIRS}），写成 git 的 pathspec。 */
function excludedInternalSpecs(project: NovelProject): string[] {
  return [
    ...DB_FILES.map((name) => `:(glob)${project.novelDirName}/${name}*`),
    ...EXCLUDED_META_DIRS.map((dir) => `:(literal)${project.novelDirName}/${dir}`),
  ];
}

/**
 * 仓库里有没做完的合并、变基、拣选或还原。这时 `git add -A` 会把还带着冲突标记的正文当成处理好了提交、推上去；变基停在半路上时，
 * 之后写的字又都提交在游离 HEAD 上，作者一中止变基就跟着没了。所以整轮不做，等作者在终端做完。
 */
async function hasUnfinishedMerge(root: string): Promise<boolean> {
  const gitDir = (await runGit(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
  const marks = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
  return (await Promise.all(marks.map((name) => exists(path.join(gitDir, name))))).includes(true);
}

const UNFINISHED = {
  phase: 'conflict' as const,
  label: '合并没做完',
  detail:
    '仓库里有一次没做完的合并或变基，自动同步先停着，新写的只存在本地、没有提交。请在终端把冲突解决完（git status 会写下一步怎么做）。要放弃的话，先把这之后写的内容另存一份：放弃会把文件退回原样。',
};

/** 临时工作树的目录名前缀（在 `.git` 里）。 */
const ASIDE_PREFIX = 'novelwarden-sync-';
/** 这么久还在的临时工作树是上次进程被杀留下的（另一个窗口正用着的不会这么老）。 */
const ASIDE_STALE_MS = 60 * 60_000;

/**
 * 把远端的新提交与本地还没推的合成一版，返回合好的提交；两边改了同一处、合不上时返回 undefined。
 *
 * **在 `.git` 里另开一个临时工作树做，作者的工作区一个字节不碰。** 从前直接在工程里 `pull --rebase`：变基先把整个工作区换成远端
 * 那一版再一个个重放，中途作者存的字会让它停下，`rebase --abort` 又把工作区整个退回去，刚存的就没了；进程死在半路，正文里就
 * 留着冲突标记。放到旁边做，这几种都不存在：没合成就扔掉，本地还是原样。
 *
 * - 本地没有要合的（`ahead` 为 0）也照走一遍：临时工作树与书在同一块盘上，整本先写得下，换过去时才不会写到一半没了空间。
 * - 本地没推的提交里有合并（作者在终端处理过冲突）时改用 `merge`：变基会丢掉合并提交，连同作者在里面手写的内容。
 * - `--no-fork-point`：远端被退回旧版（强推、从备份恢复）时，缺省的算法会把已经推过的本地提交当成「远端不要了」一起丢掉。
 * - 远端带着工程库（另一台还是旧版本）时在这里就摘掉，换过去时碰不到本地那一份。
 */
async function mergeAside(project: NovelProject, before: string, theirs: string, ahead: number): Promise<string | undefined> {
  const { root } = project;
  const gitDir = (await runGit(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
  await dropStaleAsides(root, gitDir);
  const dir = path.join(gitDir, `${ASIDE_PREFIX}${randomBytes(4).toString('hex')}`);
  const aside = (args: string[]) => runGit(dir, args, NETWORK_TIMEOUT_MS);
  try {
    await runGit(root, ['worktree', 'add', '--detach', dir, ahead > 0 ? before : theirs], NETWORK_TIMEOUT_MS);
    if (ahead > 0) {
      const merges = (await aside(['rev-list', '--merges', '--max-count=1', `${theirs}..HEAD`])).stdout.trim();
      try {
        await aside(merges ? ['merge', '--no-edit', theirs] : ['-c', 'rebase.updateRefs=false', 'rebase', '--no-fork-point', theirs]);
      } catch (err) {
        if ((await aside(['ls-files', '--unmerged'])).stdout.trim()) {
          log.info('远端与本地改了同一处，没合上', errorText(err));
          return undefined;
        }
        throw err;
      }
    }
    if ((await aside(['rm', '--cached', '-r', '-f', '--ignore-unmatch', '--', ...excludedInternalSpecs(project)])).stdout.trim()) {
      await aside(['commit', '-m', '自动同步：内部文件移出跟踪']);
    }
    return await headRev(dir);
  } finally {
    await removeAside(root, dir);
  }
}

/** 两个 `--force`：建到一半被杀的带着锁。删不掉的留给下次（{@link dropStaleAsides}）。 */
async function removeAside(root: string, dir: string): Promise<void> {
  await runGit(root, ['worktree', 'remove', '--force', '--force', dir]).catch((err) => log.warn('临时工作树没删掉', errorText(err)));
}

async function dropStaleAsides(root: string, gitDir: string): Promise<void> {
  for (const name of await fs.readdir(gitDir)) {
    const dir = path.join(gitDir, name);
    if (name.startsWith(ASIDE_PREFIX) && Date.now() - (await fs.stat(dir)).mtimeMs > ASIDE_STALE_MS) {
      await removeAside(root, dir);
    }
  }
}

/** 「正在换到哪一版」的记号：`refs/novelwarden/applying/<换之前的提交>` 指着要换到的提交。 */
const APPLYING = 'refs/novelwarden/applying/';

/**
 * 把工作区与当前分支从 `before` 换到 `target`。`moved`：要换的文件里有作者刚存、还没提交的，git 整个拒绝了，一个字节没动。
 *
 * git 是先删旧的再写新的、一份份来。写到一半不成（目录只读、磁盘满、进程被杀）时，HEAD 没动，工作区里却有的已经换了、有的已经
 * 删了——下一轮 `add -A` 会把那些「删除」当成作者的改动提交并推走。所以先留个记号，没换成就退回去（{@link undoHalfApplied}）；
 * 进程死在半路的，记号还在，下一轮开头再退。
 */
async function applyTarget(root: string, before: string, target: string): Promise<'ok' | 'moved' | { unwritable: string }> {
  const mark = `${APPLYING}${before}`;
  await runGit(root, ['update-ref', mark, target]);
  try {
    await runLocking(root, ['reset', '--keep', target], CHECKOUT_TIMEOUT_MS);
  } catch (err) {
    if (/not uptodate|would be overwritten/i.test(errorText(err))) {
      await runGit(root, ['update-ref', '-d', mark]);
      return 'moved';
    }
    log.error('远端的新内容没写完，退回去', errorText(err));
    await undoHalfApplied(root);
    return { unwritable: errorText(err).split('\n')[0] };
  }
  await runGit(root, ['update-ref', '-d', mark]);
  return 'ok';
}

/**
 * 上一次换到一半没换成的，退回换之前那一版：只动 git 写过的——跟要换到的那版一字不差的、没了的、只写了个开头的。这之后作者
 * 存过的留着。返回退了几份。远端新增、已经写出来的那几份收掉（下次合并时会再来）。没有记号时什么都不做。退不回去就抛，记号留着：这一轮不能往下提交。
 */
async function undoHalfApplied(root: string): Promise<number> {
  let undone = 0;
  const { stdout } = await runGit(root, ['for-each-ref', '--format=%(refname) %(objectname)', APPLYING]);
  for (const line of stdout.split('\n').filter(Boolean)) {
    const [mark, target] = line.split(' ');
    const before = mark.slice(APPLYING.length);
    // HEAD 不在换之前那一版上：已经换成了，只是记号没来得及删；或作者自己在终端处理过了。
    if ((await headRev(root)) === before) {
      await runLocking(root, ['reset', '-q']);
      const between = (filter: string) => gitPaths(root, ['diff', '--name-only', '-z', '--no-renames', `--diff-filter=${filter}`, before, target]);
      const notTarget = new Set(await gitPaths(root, ['diff', '--name-only', '-z', '--no-renames', target]));
      const back: string[] = [];
      for (const rel of await between('MTD')) {
        if (!notTarget.has(rel) || (await isWrittenByGit(root, rel, target))) {
          back.push(rel);
        }
      }
      const added: string[] = [];
      for (const rel of await between('A')) {
        if ((await exists(path.join(root, rel))) && (await isWrittenByGit(root, rel, target))) {
          added.push(rel);
        }
      }
      await gitOnPaths(root, ['checkout', before], back);
      await gitOnPaths(root, ['clean', '-f', '-q'], added);
      undone += back.length + added.length;
      log.warn(`上一次合进远端的改动没写完，已退回 ${undone} 份文件`);
    }
    await runGit(root, ['update-ref', '-d', mark]);
  }
  return undone;
}

/** 这份文件是换到一半时 git 弄成这样的：没了，或内容是 `target` 那一版的全部或开头一截（磁盘满了、进程死了）。 */
async function isWrittenByGit(root: string, rel: string, target: string): Promise<boolean> {
  const now = await fs.readFile(path.join(root, rel), 'utf8').catch(() => '');
  const full = await runGit(root, ['cat-file', '--filters', `${target}:${rel}`]).catch(() => undefined);
  // 末尾可能断在一个字的中间
  return now === '' || (full?.stdout ?? '').startsWith(now.replace(/\uFFFD+$/, ''));
}

/** 对一批路径跑一条 git 命令，分批给：Windows 的命令行放不下几百个长文件名。一条也没有就不跑。 */
async function gitOnPaths(root: string, args: string[], rels: readonly string[]): Promise<void> {
  for (let i = 0; i < rels.length; i += 100) {
    await runLocking(root, [...args, '--', ...rels.slice(i, i + 100).map((rel) => `:(literal)${rel}`)], CHECKOUT_TIMEOUT_MS);
  }
}

/** 一条带 `-z` 的命令列出的路径：中文、空格、引号都原样。 */
async function gitPaths(root: string, args: string[], input?: string): Promise<string[]> {
  return (await runGit(root, args, LOCAL_TIMEOUT_MS, input)).stdout.split('\0').filter(Boolean);
}

/**
 * 换过去会被盖掉的本地文件：远端新增了它，本地这个位置上却有一份被忽略规则挡在 Git 外面、内容又不一样的。
 * git 把被忽略的当成随手可以扔的，`reset` / `checkout` / `rebase` 都一声不吭地盖过去（没被忽略的会拒绝）。
 */
async function ignoredInTheWay(root: string, before: string, target: string): Promise<string[]> {
  const inPlace: string[] = [];
  for (const rel of await gitPaths(root, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', before, target])) {
    // 上级目录的位置上是一份文件，同样会被换掉
    for (let at = rel; at !== '.'; at = path.posix.dirname(at)) {
      const st = await fs.lstat(path.join(root, at)).catch(() => undefined);
      if (st) {
        if (at === rel || !st.isDirectory()) {
          inPlace.push(at);
        }
        break;
      }
    }
  }
  if (inPlace.length === 0) {
    return [];
  }
  // 一份都没被忽略时 check-ignore 以 1 退出
  const ignored = await gitPaths(root, ['check-ignore', '-z', '--stdin'], inPlace.join('\0')).catch(() => [] as string[]);
  const blob = async (args: string[]) => (await runGit(root, args).catch(() => undefined))?.stdout.trim();
  const differs = await Promise.all(
    ignored.map(async (rel) => (await blob(['hash-object', '--', rel])) !== ((await blob(['rev-parse', `${target}:${rel}`])) ?? ''))
  );
  return ignored.filter((_, i) => differs[i]);
}

/** `conflict`：两边改了同一处；`moved`：这期间作者又存了要换的那几份（或另一个进程提交过），下一轮再来；
 * `blocked`：会盖掉本地没进 Git 的这几份；`unwritable`：写到一半不成（git 说的原因），已经退回去。四种工作区都还是原样。 */
type TakeResult = 'ok' | 'conflict' | 'moved' | { blocked: string[] } | { unwritable: string };

/**
 * 让工作区与当前分支跟上远端的 `theirs`（一个提交）。`before` 是现在的 HEAD，工作区刚提交过。
 *
 * 换过去用 `reset --keep`：只写两版之间不一样的文件，其中有作者刚存过、还没提交的就整个拒绝，一个字节不动。
 */
async function takeTheirs(project: NovelProject, before: string, theirs: string): Promise<TakeResult> {
  const { root } = project;
  const counts = (await runGit(root, ['rev-list', '--left-right', '--count', `${theirs}...${before}`])).stdout.trim();
  const [behind, ahead] = counts.split(/\s+/).map(Number);
  if (behind === 0) {
    return 'ok';
  }
  const target = await mergeAside(project, before, theirs, ahead);
  if (!target) {
    return 'conflict';
  }
  const blocked = await ignoredInTheWay(root, before, target);
  if (blocked.length > 0) {
    return { blocked };
  }
  if ((await headRev(root)) !== before) {
    return 'moved';
  }
  // 内容没变、只有时间或 inode 变了的（NAS 的共享目录常见）先对一遍，不然会被当成改过。真有改动时它以非 0 退出，不管。
  await runLocking(root, ['update-index', '-q', '--refresh']).catch(() => undefined);
  return applyTarget(root, before, target);
}

function defaultThrottleMs(explicit?: number): number {
  if (explicit !== undefined) {
    return Math.max(0, explicit);
  }
  const raw = process.env.NOVELWARDEN_GIT_SYNC_MS;
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      return n;
    }
  }
  return DEFAULT_GIT_SYNC_THROTTLE_MS;
}

function offStatus(): GitSyncStatus {
  return { enabled: false, phase: 'off', label: '已关闭' };
}

// ---------------------------------------------------------------- GitSyncManager

export class GitSyncManager {
  private readonly throttleMs: number;
  private readonly idleRetryMs: number;
  private status: GitSyncStatus = offStatus();
  private enabled = false;
  private running = false;
  private rerunAfterSync = false;
  private pendingPaths = new Set<string>();
  private pendingTrigger: GitSyncTrigger = 'save';
  private throttleTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private subdirNotified = false;
  /** 「合并没做完」说过了：一直没做完时，存一次盘弹一次就成了骚扰。 */
  private unfinishedNotified = false;

  constructor(
    private readonly project: NovelProject,
    private readonly opts: GitSyncOptions = {}
  ) {
    this.throttleMs = defaultThrottleMs(opts.throttleMs);
    this.idleRetryMs = opts.idleRetryMs ?? DEFAULT_GIT_SYNC_IDLE_RETRY_MS;
  }

  getStatus(): GitSyncStatus {
    return { ...this.status };
  }

  /** 启动时从 `project.json` 读工程级开关；若开启则异步探测仓库与远端状态。 */
  async init(): Promise<GitSyncStatus> {
    const on = (await this.project.isInitialized()) && (await this.project.readGitAutoSync());
    if (this.disposed) {
      return this.getStatus();
    }
    this.enabled = on;
    if (!on) {
      this.setStatus(offStatus());
      return this.getStatus();
    }
    return this.probeInitialStatus(false);
  }

  /** 切换工程级「自动同步」开关并写回 `project.json`。 */
  async setEnabled(enabled: boolean): Promise<GitSyncStatus> {
    if (!(await this.project.isInitialized())) {
      this.opts.onNotify?.('当前目录还不是小说工程，请先初始化小说工程。', 'error');
      this.enabled = false;
      this.setStatus(offStatus());
      return this.getStatus();
    }
    if (enabled) {
      const repo = await probeGitRepo(this.project.root);
      if (!repo.ok && repo.reason === 'subdir') {
        const detail = subdirDetail(repo.top);
        this.enabled = false;
        this.setStatus({ ...offStatus(), detail });
        this.opts.onNotify?.(detail, 'error');
        return this.getStatus();
      }
    }
    await this.project.setGitAutoSync(enabled);
    if (this.disposed) {
      return this.getStatus();
    }
    this.enabled = enabled;
    if (!enabled) {
      this.clearTimers();
      this.pendingPaths.clear();
      this.rerunAfterSync = false;
      this.setStatus(offStatus());
      log.info('已关闭 Git 自动同步');
      return this.getStatus();
    }
    log.info('已开启 Git 自动同步');
    return this.probeInitialStatus(true);
  }

  /**
   * 收到保存文件或同步章节事件：记录变更并在节流窗口内合并为一次提交与推送。
   * 绝不阻塞调用方。
   */
  notifyChange(trigger: GitSyncTrigger, relPath?: string): void {
    if (!this.enabled || this.disposed) {
      return;
    }
    if (relPath) {
      this.pendingPaths.add(relPath);
    }
    if (trigger === 'finalize') {
      this.pendingTrigger = 'finalize';
    }
    if (this.running) {
      this.rerunAfterSync = true;
      return;
    }
    this.clearIdleTimer();
    const count = this.pendingPaths.size;
    // 停在子目录里的不说「待同步」：到点只是再看一眼仓库建好了没有，不会提交。
    if (this.status.phase !== 'subdir') {
      this.setStatus({
        ...this.status,
        enabled: true,
        phase: 'pending',
        label: '待同步',
        detail: count > 0 ? `已记录 ${count} 处改动，将在节流窗口结束后自动提交` : '已记录改动，将在节流窗口结束后自动提交',
      });
    }
    if (!this.throttleTimer) {
      this.throttleTimer = setTimeout(() => {
        this.throttleTimer = undefined;
        void this.runSync(false);
      }, this.throttleMs);
      this.throttleTimer.unref?.();
    }
  }

  /** 立即执行一次提交与推送（跳过节流等待）。 */
  async syncNow(): Promise<GitSyncStatus> {
    if (!this.enabled || this.disposed) {
      return this.getStatus();
    }
    this.clearTimers();
    return this.runSync(true);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
  }

  // ---------------------------------------------------------------- 内部流程

  private async probeInitialStatus(notify: boolean): Promise<GitSyncStatus> {
    const repo = await probeGitRepo(this.project.root);
    if (this.disposed || !this.enabled) {
      return this.getStatus();
    }
    if (!repo.ok && repo.reason === 'subdir') {
      return this.stopInSubdir(repo.top, notify);
    }
    if (!repo.ok) {
      const detail =
        repo.reason === 'notInstalled'
          ? '未检测到 git 命令，无法自动同步。'
          : '当前工程目录不是 Git 仓库，无法自动同步。请先在目录中执行 git init。';
      this.setStatus({
        enabled: true,
        phase: 'notRepo',
        label: repo.reason === 'notInstalled' ? '未安装 Git' : '非 Git 仓库',
        detail,
        hasRemote: false,
      });
      if (notify) {
        this.opts.onNotify?.(detail, 'error');
      }
      return this.getStatus();
    }

    await clearOwnLock(this.project.root);
    // 上次换到一半进程就没了的：打开工程就退回去，不等下一次存盘——在那之前作者看到的是缺了几章的书。
    const undone = await undoHalfApplied(this.project.root).catch((err) => {
      log.error('上一次合进远端的改动没写完，也没能退回去，下一轮再试', errorText(err));
      return 0;
    });
    if (undone > 0) {
      this.opts.onExternalChange?.();
    }

    const remote = await probeGitRemote(this.project.root);
    if (this.disposed || !this.enabled) {
      return this.getStatus();
    }
    if (!remote.remote) {
      const detail = '已开启自动同步（当前仓库未配置远端，将仅自动提交到本地）。';
      this.setStatus({
        enabled: true,
        phase: 'localOnly',
        label: '仅本地提交',
        detail,
        hasRemote: false,
      });
      if (notify) {
        this.opts.onNotify?.(detail, 'info');
      }
      return this.getStatus();
    }

    this.setStatus({
      enabled: true,
      phase: 'idle',
      label: '自动同步已开启',
      detail: `远端 ${remote.remote}${remote.branch ? `（分支 ${remote.branch}）` : ''}，保存文件或同步章节后自动提交并推送`,
      hasRemote: true,
    });
    return this.getStatus();
  }

  /**
   * 以前就开着、工程却在大仓库的子目录里：什么都不做，说一次为什么（每存一次盘都弹就成了骚扰）。
   * 刚打开工程时 `notify` 是假的：那时窗口还没连上来，弹了也没人看见，留到第一次存盘再说；状态徽标一直挂着。
   */
  private stopInSubdir(top: string, notify: boolean): GitSyncStatus {
    const detail = subdirDetail(top);
    this.setStatus({ enabled: true, phase: 'subdir', label: '已停用', detail });
    if (notify && !this.subdirNotified) {
      this.subdirNotified = true;
      log.warn('Git 自动同步已停用', detail);
      this.opts.onNotify?.(detail, 'error');
    }
    return this.getStatus();
  }

  private async runSync(manual: boolean): Promise<GitSyncStatus> {
    if (this.disposed || !this.enabled) {
      return this.getStatus();
    }
    if (this.running) {
      this.rerunAfterSync = true;
      return this.getStatus();
    }
    this.running = true;
    const prevPhase = this.status.phase;
    const trigger: GitSyncTrigger = manual ? 'manual' : this.pendingTrigger;
    this.pendingPaths.clear();
    this.pendingTrigger = 'save';

    if (prevPhase !== 'subdir') {
      this.setStatus({
        ...this.status,
        enabled: true,
        phase: 'syncing',
        label: '同步中…',
        detail: '正在检查变更并同步到 Git…',
      });
    }

    try {
      // 1. 检查是否为 git 仓库
      const repo = await probeGitRepo(this.project.root);
      if (this.disposed || !this.enabled) {
        return this.getStatus();
      }
      if (!repo.ok && repo.reason === 'subdir') {
        return this.stopInSubdir(repo.top, true);
      }
      if (!repo.ok) {
        const detail =
          repo.reason === 'notInstalled'
            ? '未检测到 git 命令，无法自动同步。'
            : '当前工程目录不是 Git 仓库，无法自动同步。';
        this.setStatus({
          enabled: true,
          phase: 'notRepo',
          label: repo.reason === 'notInstalled' ? '未安装 Git' : '非 Git 仓库',
          detail,
          hasRemote: false,
        });
        if (manual || prevPhase !== 'notRepo') {
          this.opts.onNotify?.(detail, 'error');
        }
        return this.getStatus();
      }

      await clearOwnLock(this.project.root);
      if (await hasUnfinishedMerge(this.project.root)) {
        this.setStatus({ ...this.status, enabled: true, ...UNFINISHED });
        if (manual || !this.unfinishedNotified) {
          this.unfinishedNotified = true;
          this.opts.onNotify?.(UNFINISHED.detail, 'error');
        }
        return this.getStatus();
      }
      this.unfinishedNotified = false;

      // 上一轮换到一半进程就没了的，先退回去，别把那一半当成作者的改动提交
      await undoHalfApplied(this.project.root);

      // 2. 检查变更并自动 git add -A && git commit
      let committed = false;
      let commitHash = this.status.lastCommit;
      let commitSubject = this.status.lastMessage;
      let savedTree: string | undefined;
      let indexTouched = false;
      const saveOriginalIndex = async () => {
        if (savedTree === undefined) {
          savedTree = (await runGit(this.project.root, ['write-tree'])).stdout.trim();
        }
      };
      const restoreIndex = async () => {
        if (!committed && indexTouched && savedTree) {
          await runLocking(this.project.root, ['read-tree', savedTree]).catch((restoreErr) => {
            log.error('恢复原暂存区失败', errorText(restoreErr));
          });
          indexTouched = false;
        }
      };

      try {
        const movedOut = await keepInternalsOut(
          this.project,
          saveOriginalIndex,
          () => {
            indexTouched = true;
          }
        );
        const statusRes = await runLocking(this.project.root, ['status', '--porcelain', '-uall', '--', ...EVERYTHING]);
        const changedFiles = parsePorcelainPaths(statusRes.stdout);
        if (changedFiles.length > 0 || movedOut) {
          await saveOriginalIndex();
          const message = buildCommitMessage(changedFiles, trigger);
          try {
            await runLocking(this.project.root, ['add', '-A', '--', ...EVERYTHING]);
            indexTouched = true;

            // 提交前独立核验暂存区：绝不让数据库、临时文件、会话、回收站或候选稿进入提交与推送
            const forbiddenStaged = await findForbiddenStagedPaths(this.project);
            if (forbiddenStaged.length > 0) {
              await restoreIndex();
              throw new InternalExcludeError(
                '暂存区仍含禁入文件',
                `提交前核验发现暂存区仍包含禁入内部文件（${formatSamplePaths(forbiddenStaged)}），自动同步已停止（未提交、未推送，本地文件与原暂存均已保留）。`,
                forbiddenStaged.join('\n')
              );
            }

            await runLocking(this.project.root, ['commit', '-m', message]);
            committed = true;
            commitHash = await shortHead(this.project.root);
            commitSubject = message.split('\n')[0];
            log.info(`已自动提交 ${commitHash ?? ''}`, commitSubject);
          } catch (err) {
            if (err instanceof InternalExcludeError) {
              throw err;
            }
            const stderr = errorText(err);
            // 极少数情况下 git add -A 后发现全是已忽略或无实际改动，git commit 返回 nothing to commit
            if (!/nothing to commit|no changes added/i.test(stderr)) {
              await restoreIndex();
              const classified = classifyGitError(stderr, 'commit');
              log.error(`Git 自动提交失败：${classified.detail}`, stderr);
              this.setStatus({
                ...this.status,
                enabled: true,
                phase: classified.phase,
                label: classified.label,
                detail: classified.detail,
              });
              this.opts.onNotify?.(classified.detail, 'error');
              return this.getStatus();
            }
          }
        }
      } catch (err) {
        await restoreIndex();
        throw err;
      }

      if (this.disposed || !this.enabled) {
        return this.getStatus();
      }

      // 3. 检查远端配置
      const remote = await probeGitRemote(this.project.root);
      if (remote.detached) {
        const detail = committed
          ? `已提交到本地（${commitHash ?? ''}），当前处于游离 HEAD，未推送到远端。`
          : '当前处于游离 HEAD，无法自动推送到远端。';
        this.setStatus({
          enabled: true,
          phase: 'localOnly',
          label: '仅本地提交',
          detail,
          lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
          lastCommit: commitHash,
          lastMessage: commitSubject,
          hasRemote: !!remote.remote,
        });
        return this.getStatus();
      }

      if (!remote.remote) {
        const detail = committed
          ? `已自动提交到本地仓库（${commitHash ?? ''}，未配置远端，未推送）。`
          : '工作区无新改动（当前仓库未配置远端，仅本地提交）。';
        this.setStatus({
          enabled: true,
          phase: 'localOnly',
          label: '仅本地提交',
          detail,
          lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
          lastCommit: commitHash,
          lastMessage: commitSubject,
          hasRemote: false,
        });
        return this.getStatus();
      }

      // 4. 配了远端：空闲时先拉取合并，再 push
      if (!manual && this.opts.isBusy?.()) {
        const detail = committed
          ? `已提交到本地（${commitHash ?? ''}），当前有任务运行，将在空闲后拉取并推送到远端。`
          : '当前有任务运行，将在空闲后同步远端。';
        this.setStatus({
          enabled: true,
          phase: 'pending',
          label: '等待空闲推送',
          detail,
          lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
          lastCommit: commitHash,
          lastMessage: commitSubject,
          hasRemote: true,
        });
        this.scheduleIdleRetry();
        return this.getStatus();
      }

      // 若仓库还没有任何提交，无法 pull/push
      const beforeHead = await headRev(this.project.root);
      if (!beforeHead) {
        this.setStatus({
          enabled: true,
          phase: 'idle',
          label: '已就绪',
          detail: '仓库尚无提交，保存改动后将自动首次提交并推送。',
          hasRemote: true,
        });
        return this.getStatus();
      }

      // 4a. 拉取，把远端的新提交合进来
      let trouble: { phase: GitSyncPhase; label: string; detail: string } | undefined;
      try {
        await runGit(this.project.root, remote.upstream ? ['fetch'] : ['fetch', remote.remote], NETWORK_TIMEOUT_MS);
        const theirs = await resolveCommit(
          this.project.root,
          remote.upstream ? '@{u}' : `refs/remotes/${remote.remote}/${remote.branch}`
        );
        const taken = theirs ? await takeTheirs(this.project, beforeHead, theirs) : 'ok';
        if (taken === 'conflict') {
          trouble = MERGE_CONFLICT;
        } else if (taken === 'moved') {
          this.rerunAfterSync = true;
          this.setStatus({
            enabled: true,
            phase: 'pending',
            label: '待同步',
            detail: '拉取时又存了新内容，先不合并远端的改动，下一轮接着来。',
            lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
            lastCommit: commitHash,
            lastMessage: commitSubject,
            hasRemote: true,
          });
          return this.getStatus();
        } else if (taken !== 'ok') {
          trouble = 'blocked' in taken ? blockedByIgnored(taken.blocked) : unwritable(taken.unwritable);
        }
      } catch (err) {
        trouble = classifyGitError(errorText(err), 'pull');
        log.error(`Git 拉取失败：${trouble.detail}`, errorText(err));
      }
      if (trouble) {
        this.setStatus({
          enabled: true,
          ...trouble,
          lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
          lastCommit: commitHash,
          lastMessage: commitSubject,
          hasRemote: true,
        });
        this.opts.onNotify?.(trouble.detail, 'error');
        return this.getStatus();
      }

      const afterPullHead = await headRev(this.project.root);
      if (afterPullHead && afterPullHead !== beforeHead) {
        commitHash = (await shortHead(this.project.root)) ?? commitHash;
        this.opts.onExternalChange?.();
      }

      if (this.disposed || !this.enabled) {
        return this.getStatus();
      }

      // 4b. push
      const needPush =
        committed ||
        !remote.upstream ||
        (await aheadCount(this.project.root, remote.upstream)) > 0;

      if (needPush) {
        try {
          const pushArgs = remote.upstream
            ? ['push']
            : remote.branch
              ? ['push', '-u', remote.remote, remote.branch]
              : ['push'];
          await runGit(this.project.root, pushArgs, NETWORK_TIMEOUT_MS);
          log.info(`已推送到远端 ${remote.remote}`, commitHash);
        } catch (err) {
          const stderr = errorText(err);
          const classified = classifyGitError(stderr, 'push');
          log.error(`Git 推送失败：${classified.detail}`, stderr);
          this.setStatus({
            enabled: true,
            phase: classified.phase,
            label: classified.label,
            detail: classified.detail,
            lastSyncAt: committed ? Date.now() : this.status.lastSyncAt,
            lastCommit: commitHash,
            lastMessage: commitSubject,
            hasRemote: true,
          });
          this.opts.onNotify?.(classified.detail, 'error');
          return this.getStatus();
        }
      }

      const finalHash = (await shortHead(this.project.root)) ?? commitHash;
      const now = Date.now();
      this.setStatus({
        enabled: true,
        phase: 'synced',
        label: '已同步',
        detail: commitSubject
          ? `已同步到远端 ${remote.remote}（${finalHash ?? ''}：${commitSubject}）`
          : `已与远端 ${remote.remote} 同步`,
        lastSyncAt: now,
        lastCommit: finalHash,
        lastMessage: commitSubject,
        hasRemote: true,
      });
      return this.getStatus();
    } catch (err) {
      if (err instanceof InternalExcludeError) {
        return this.fail({ phase: 'error', label: err.label, detail: err.detail }, err.raw);
      }
      // 前面没单独接的 git 命令（`status` 遇上坏掉的索引、慢盘上超时）。定时器那头没人接这个异常，漏出去独立版（Bun）整个进程就退了。
      return this.fail(classifyGitError(errorText(err), 'commit'), errorText(err));
    } finally {
      this.running = false;
      if (this.rerunAfterSync && this.enabled && !this.disposed) {
        this.rerunAfterSync = false;
        if (!this.throttleTimer) {
          this.throttleTimer = setTimeout(() => {
            this.throttleTimer = undefined;
            void this.runSync(false);
          }, this.throttleMs);
          this.throttleTimer.unref?.();
        }
      }
    }
  }

  /** 这一轮没做成：状态与提示说的是同一句，最近一次提交的信息留着。 */
  private fail(why: { phase: GitSyncPhase; label: string; detail: string }, raw: string): GitSyncStatus {
    log.error(`Git 自动同步没做成：${why.detail}`, raw);
    this.setStatus({ ...this.status, enabled: true, phase: why.phase, label: why.label, detail: why.detail });
    this.opts.onNotify?.(why.detail, 'error');
    return this.getStatus();
  }

  private scheduleIdleRetry(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.runSync(false);
    }, this.idleRetryMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private clearTimers(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = undefined;
    }
    this.clearIdleTimer();
  }

  private setStatus(next: GitSyncStatus): void {
    this.status = next;
    this.opts.onStatus?.({ ...next });
  }
}
