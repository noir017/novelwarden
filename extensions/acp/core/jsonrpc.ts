/**
 * 双向 NDJSON JSON-RPC 2.0 传输（stdio）。
 *
 * 约定：
 * - 每行一条完整 JSON，行内不含换行（ACP stdio 传输规范）。
 * - 坏报文（非 JSON、缺字段、未知 id）记录 debug 日志后忽略，绝不抛崩（第 1 条）。
 * - 连接断开或显式 close() 时，所有挂起请求一律以错误收尾，防止调用方永久悬挂。
 * - 日志只记方法名、字节长度与耗时，绝不记录报文正文与密钥（第 11 条）。
 */
import type { Readable, Writable } from 'node:stream';
import { elapsed, scoped } from '../../../src/core/runtime/logger.js';

const log = scoped('ACP');

export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
    this.name = 'JsonRpcError';
  }
}

export type RpcRequestHandler = (params: unknown) => Promise<unknown> | unknown;
export type RpcNotificationHandler = (params: unknown) => void;

interface PendingCall {
  method: string;
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** 双向 NDJSON JSON-RPC 2.0 客户端/端点。 */
export class JsonRpcPeer {
  private nextId = 1;
  private buffer = '';
  private closed = false;
  private readonly pending = new Map<number, PendingCall>();
  private readonly requestHandlers = new Map<string, RpcRequestHandler>();
  private readonly notificationHandlers = new Map<string, RpcNotificationHandler>();

  constructor(
    input: Readable,
    private readonly output: Writable
  ) {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => this.onData(chunk));
    input.on('end', () => this.failAll(new Error('ACP 连接已关闭')));
    input.on('close', () => this.failAll(new Error('ACP 连接已关闭')));
    input.on('error', (err: Error) => this.failAll(new Error(`ACP 读取失败：${err.message}`)));
    output.on('error', (err: Error) => this.failAll(new Error(`ACP 写入失败：${err.message}`)));
  }

  onRequest(method: string, handler: RpcRequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: RpcNotificationHandler): void {
    this.notificationHandlers.set(method, handler);
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`ACP 连接已关闭，无法发送 ${method}`));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;
    const line = JSON.stringify(payload);
    const startedAt = Date.now();
    log.debug(`→ ${method} (${line.length}B)`);

    return new Promise<T>((resolve, reject) => {
      const entry: PendingCall = {
        method,
        startedAt,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          log.warn(`× ${method} 超时 (${timeoutMs}ms)`);
          reject(new Error(`ACP 请求 ${method} 超时（${timeoutMs}ms）`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.writeLine(line, (err) => {
        if (!err) return;
        if (this.pending.delete(id)) {
          if (entry.timer) clearTimeout(entry.timer);
          reject(new Error(`ACP 发送 ${method} 失败：${err.message}`));
        }
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const payload: Record<string, unknown> = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    const line = JSON.stringify(payload);
    log.debug(`→ notify ${method} (${line.length}B)`);
    this.writeLine(line);
  }

  close(reason = 'ACP 连接已关闭'): void {
    this.failAll(new Error(reason));
  }

  private writeLine(line: string, onError?: (err: Error) => void): void {
    if (this.closed) {
      onError?.(new Error('连接已关闭'));
      return;
    }
    try {
      this.output.write(`${line}\n`, 'utf8', (err) => {
        if (err) onError?.(err);
      });
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const raw = this.buffer.slice(0, idx).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!raw) continue;
      this.handleLine(raw);
    }
  }

  private handleLine(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      // 某些 agent 偶发往 stdout 打非 JSON 杂音，容错忽略不崩（第 1 条）。
      log.debug(`忽略非 JSON 行 (${line.length}B)`);
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      log.debug(`忽略非对象 JSON-RPC 报文 (${line.length}B)`);
      return;
    }
    const rec = msg as Record<string, unknown>;
    const hasMethod = typeof rec.method === 'string';
    const hasId = rec.id !== undefined && rec.id !== null;

    if (hasMethod && hasId) {
      // 对端发来的请求：须按同一 id 回 result 或 error。
      void this.dispatchRequest(rec.id as string | number, rec.method as string, rec.params, line.length);
      return;
    }
    if (hasMethod && !hasId) {
      this.dispatchNotification(rec.method as string, rec.params, line.length);
      return;
    }
    if (!hasMethod && hasId) {
      this.dispatchResponse(rec.id, rec.result, rec.error, line.length);
      return;
    }
    log.debug(`忽略无 method/id 的报文 (${line.length}B)`);
  }

  private async dispatchRequest(id: string | number, method: string, params: unknown, bytes: number): Promise<void> {
    const startedAt = Date.now();
    log.debug(`← req ${method} (${bytes}B)`);
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.sendError(id, -32601, `Method not found: ${method}`);
      return;
    }
    try {
      const result = await handler(params);
      const reply = JSON.stringify({ jsonrpc: '2.0', id, result: result === undefined ? null : result });
      log.debug(`→ res ${method} (${reply.length}B, ${elapsed(startedAt)})`);
      this.writeLine(reply);
    } catch (err) {
      const code = err instanceof JsonRpcError ? err.code : -32000;
      const message = err instanceof Error ? err.message : String(err);
      const data = err instanceof JsonRpcError ? err.data : undefined;
      log.warn(`→ err ${method} (${code}, ${elapsed(startedAt)})`);
      this.sendError(id, code, message, data);
    }
  }

  private sendError(id: string | number, code: number, message: string, data?: unknown): void {
    const error: Record<string, unknown> = { code, message };
    if (data !== undefined) error.data = data;
    this.writeLine(JSON.stringify({ jsonrpc: '2.0', id, error }));
  }

  private dispatchNotification(method: string, params: unknown, bytes: number): void {
    log.debug(`← notify ${method} (${bytes}B)`);
    const handler = this.notificationHandlers.get(method);
    if (!handler) return;
    try {
      handler(params);
    } catch (err) {
      log.warn(`处理通知 ${method} 异常：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private dispatchResponse(id: unknown, result: unknown, error: unknown, bytes: number): void {
    if (typeof id !== 'number') return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);

    if (error && typeof error === 'object') {
      const e = error as { code?: unknown; message?: unknown; data?: unknown };
      const code = typeof e.code === 'number' ? e.code : -32000;
      const message = typeof e.message === 'string' ? e.message : 'JSON-RPC error';
      log.debug(`← err ${entry.method} (code=${code}, ${bytes}B, ${elapsed(entry.startedAt)})`);
      entry.reject(new JsonRpcError(code, message, e.data));
      return;
    }
    log.debug(`← res ${entry.method} (${bytes}B, ${elapsed(entry.startedAt)})`);
    entry.resolve(result);
  }

  private failAll(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }
}
