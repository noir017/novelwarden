/**
 * 远程 TCP ACP 传输与握手元数据构造。
 *
 * 每会话拨一次 TCP 连接：连接本身代表会话生命周期，结束靠半关闭 socket，
 * 避免 peer.close() 直接 destroy socket 丢弃刚发出的 `session/cancel`。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable, type Readable } from 'node:stream';
import { StderrTail } from './process.js';
import type { AgentConnectConfig } from './types.js';

const TOKEN_MAX_BYTES = 4096;

export interface ParsedTcpUrl {
  host: string;
  port: number;
}

/** 解析 `tcp://host:port`（支持 IPv6 `[::1]:port`），非法返回 undefined。 */
export function parseTcpUrl(raw: string): ParsedTcpUrl | undefined {
  const trimmed = raw.trim();
  if (!/^tcp:\/\//i.test(trimmed)) return undefined;
  const addr = trimmed.slice('tcp://'.length);
  if (!addr || /[\s/\\]/.test(addr)) return undefined;

  let host = '';
  let portStr = '';
  if (addr.startsWith('[')) {
    const close = addr.indexOf(']');
    if (close === -1 || addr[close + 1] !== ':') return undefined;
    host = addr.slice(1, close);
    portStr = addr.slice(close + 2);
  } else {
    const colon = addr.lastIndexOf(':');
    if (colon <= 0) return undefined;
    host = addr.slice(0, colon);
    portStr = addr.slice(colon + 1);
  }

  if (!host || !/^\d+$/.test(portStr)) return undefined;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return { host, port };
}

export interface AcpTransport {
  readonly readable: Readable;
  readonly writable: Writable;
  readonly stderrTail: StderrTail;
  readonly exitCode: () => number | null;
  readonly signalCode: () => NodeJS.Signals | null;
  onExit: (cb: (code: number | null, signal: NodeJS.Signals | null) => void) => void;
  close: () => Promise<void>;
}

/** 建立远程 TCP ACP 连接并包装成统一传输层。 */
export function connectAcpSocket(url: string): AcpTransport {
  const parsed = parseTcpUrl(url);
  if (!parsed) {
    throw new Error(`无效的远程 ACP 地址：${url}`);
  }
  const socket = net.connect({ host: parsed.host, port: parsed.port });
  const readable = new PassThrough();
  const stderrTail = new StderrTail(4096);
  let closedCode: number | null = null;
  let failed = false;
  const listeners: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];

  const writable = new Writable({
    write: (chunk: Buffer, _enc, cb) => {
      if (socket.destroyed) cb();
      else socket.write(chunk, () => cb());
    },
    final: (cb) => {
      if (!socket.destroyed) socket.end();
      cb();
    },
  });

  socket.on('data', (chunk: Buffer) => {
    if (!readable.destroyed) readable.write(chunk);
  });
  socket.on('end', () => {
    if (!readable.writableEnded) readable.end();
  });
  socket.on('error', (err) => {
    failed = true;
    stderrTail.push(`TCP 错误（${url}）：${err.message}\n`);
  });
  socket.once('close', (hadError) => {
    closedCode = hadError || failed ? 1 : 0;
    if (!readable.writableEnded) readable.end();
    for (const cb of listeners.splice(0)) {
      cb(closedCode, null);
    }
  });

  const exitedPromise = new Promise<void>((resolve) => {
    if (closedCode !== null) {
      resolve();
      return;
    }
    listeners.push(() => resolve());
  });

  const close = async (): Promise<void> => {
    if (closedCode !== null) return;
    if (!socket.destroyed) {
      socket.end();
    }
    const done = await Promise.race([
      exitedPromise.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 2000)),
    ]);
    if (!done && !socket.destroyed) {
      socket.destroy();
      await Promise.race([exitedPromise, new Promise<void>((r) => setTimeout(r, 1000))]);
    }
  };

  return {
    readable,
    writable,
    stderrTail,
    exitCode: () => closedCode,
    signalCode: () => null,
    onExit: (cb) => {
      if (closedCode !== null) {
        cb(closedCode, null);
      } else {
        listeners.push(cb);
      }
    },
    close,
  };
}

/** 读取 connect 配置中的令牌（优先 tokenFile，其次 tokenEnv）。未配置返回 undefined；配置但读取失败抛错。 */
export function readConnectToken(
  connect: AgentConnectConfig,
  baseEnv: Record<string, string | undefined> = process.env
): string | undefined {
  const file = connect.tokenFile?.trim();
  if (file) {
    const resolved = file.startsWith('~/') ? path.join(os.homedir(), file.slice(2)) : file;
    let raw: Buffer;
    try {
      const stat = fs.statSync(resolved);
      if (stat.size > TOKEN_MAX_BYTES) {
        throw new Error(`文件超过 ${TOKEN_MAX_BYTES} 字节`);
      }
      raw = fs.readFileSync(resolved);
    } catch (err) {
      throw new Error(`无法读取令牌文件 ${file}：${err instanceof Error ? err.message : String(err)}`);
    }
    const token = raw.toString('utf8').trim();
    if (!token) {
      throw new Error(`令牌文件 ${file} 为空`);
    }
    return token;
  }

  const envKey = connect.tokenEnv?.trim();
  if (envKey) {
    const val = baseEnv[envKey]?.trim();
    if (!val) {
      throw new Error(`环境变量 ${envKey} 未设置或为空`);
    }
    return val;
  }

  return undefined;
}

/** 构造远程连接 `initialize` 的 `_meta`：深拷贝 `connect.meta`，并在有令牌时写入指定点分路径。 */
export function buildConnectInitMeta(
  connect: AgentConnectConfig,
  baseEnv: Record<string, string | undefined> = process.env
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> = connect.meta ? deepCloneObject(connect.meta) : {};
  const token = readConnectToken(connect, baseEnv);
  if (token !== undefined) {
    const metaPath = connect.tokenMetaPath?.trim() || 'auth.token';
    setNestedPath(base, metaPath, token);
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

function deepCloneObject(obj: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(obj)) as Record<string, unknown>;
}

function setNestedPath(target: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath
    .split('.')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return;
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    const next = cur[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}
