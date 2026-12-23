/**
 * Bun 运行时的最小类型声明。不引 bun-types 全量包——独立壳只用
 * Bun.serve 的一小块表面；真装上 bun-types 后可删除本文件。
 */

interface BunServerWebSocket {
  /** `compress` 不给就不压，协商了 permessage-deflate 也一样。 */
  send(text: string, compress?: boolean): number;
  close(): void;
  /** upgrade 时给的 `data`。 */
  readonly data: unknown;
}

interface BunServeOptions {
  port: number;
  hostname?: string;
  fetch(
    req: Request,
    server: {
      port: number;
      upgrade(req: Request, options?: { data?: unknown }): boolean;
      /** 这一个请求的空闲超时（秒），0 = 不限。 */
      timeout(req: Request, seconds: number): void;
    }
  ): Response | undefined | Promise<Response | undefined>;
  websocket?: {
    open?(ws: BunServerWebSocket): void;
    message?(ws: BunServerWebSocket, data: string | Buffer): void | Promise<void>;
    close?(ws: BunServerWebSocket): void;
    /** 协议层压缩（RFC 7692）：弱网下 WS 纯文本 JSON 这块流量收益最直接。 */
    perMessageDeflate?: boolean;
  };
}

declare const Bun: {
  serve(options: BunServeOptions): { port: number; stop(): void };
};
