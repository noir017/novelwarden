/**
 * `node:http` 与标准 Web `Request` / `Response` 之间的轻量适配器，供不带 Bun 的宿主
 * （如 VS Code 扩展）把 `node:http` 请求接到 {@link McpHttpHandler}。
 *
 * 保持与独立版一致的流式与取消语义：
 * - 响应尚未写完而客户端断开时，立即 abort `req.signal`，让长耗时 MCP 工具调用及时中止；
 * - 流式响应（SSE）先 flush 响应头再按块写回，处理背压，避免客户端等超时。
 */
import * as http from 'node:http';
import { Readable } from 'node:stream';
import { describeError, scoped } from '../runtime/logger';

const log = scoped('MCP');

export function toWebRequest(req: http.IncomingMessage, port: number, signal?: AbortSignal): Request {
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
  }
  const method = req.method ?? 'GET';
  const url = `http://${req.headers.host ?? `127.0.0.1:${port}`}${req.url ?? '/'}`;
  const hasBody = method !== 'GET' && method !== 'HEAD';
  // 流式请求体在 undici / Node fetch 中需要 `duplex: 'half'`。
  const init = {
    method,
    headers,
    signal,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
    duplex: 'half',
  } as RequestInit;
  return new Request(url, init);
}

export async function sendWebResponse(res: http.ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    if (key !== 'set-cookie') {
      res.setHeader(key, value);
    }
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) {
    res.setHeader('set-cookie', cookies);
  }
  if (!response.body) {
    res.end();
    return;
  }
  res.flushHeaders();
  const reader = response.body.getReader();
  res.on('close', () => {
    reader.cancel().catch(() => undefined);
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || res.destroyed) {
        break;
      }
      if (!res.write(value)) {
        await drained(res);
      }
    }
  } catch {
    // 客户端断开或流关闭，无需继续写。
  }
  res.end();
}

export function createNodeHttpListener(
  handler: (req: Request) => Response | Promise<Response>,
  getPort: () => number
): http.RequestListener {
  return (req, res) => {
    void (async () => {
      const gone = new AbortController();
      res.on('close', () => {
        if (!res.writableFinished) {
          gone.abort();
        }
      });
      let response: Response;
      try {
        response = await handler(toWebRequest(req, getPort(), gone.signal));
      } catch (err) {
        log.error(`处理 MCP 请求失败：${req.method} ${req.url}：${describeError(err)}`, err);
        response = new Response('Internal Server Error', { status: 500 });
      }
      await sendWebResponse(res, response);
    })();
  };
}

function drained(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}
