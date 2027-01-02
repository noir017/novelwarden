import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { MEDIA_ASSETS } from './mediaAssets';

/** 版本号与资源表同在一个生成文件里，编译时写死（见 scripts/embed-media.js）。 */
export { PRODUCT_VERSION, UI_TEXTS } from './mediaAssets';

/**
 * 一份可直接回包的静态资源：原始字节、预压缩好的 gzip 字节、内容哈希算出的 ETag。
 * `gzip` 与 `etag` 只在第一次用到时算一次（见 {@link assetBytes} 的惰性缓存），
 * 弱网下省掉的是「每个请求都重新 gzip 一遍几十 KB 的 JS/CSS」这笔 CPU 账，不是字节数。
 */
export interface CachedAsset {
  mime: string;
  raw: Uint8Array;
  gzip: Uint8Array;
  etag: string;
}

/** sha256 前 16 位 + 引号包好，就是一个标准强 ETag；弱 ETag（`W/"..."`）只在比较时兼容，不在这里生成。 */
function packAsset(mime: string, raw: Uint8Array): CachedAsset {
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16);
  return { mime, raw, gzip: gzipSync(raw), etag: `"${hash}"` };
}

const cache = new Map<string, CachedAsset>();

/**
 * `/media/*` 路由的字节来源：全部取自内嵌资源表，不读磁盘——`bun build --compile`
 * 出来的单文件可执行没有外部资源可读。
 *
 * 与 [page.ts](page.ts) 分开是有意的：页面拼装不该因为要渲染一段 HTML 就依赖
 * 这个几十 MB 的生成文件（`mediaAssets.ts` 由 scripts/embed-media.js 生成）。
 *
 * 按资源名惰性缓存 `{ mime, raw, gzip, etag }`：第一次命中才解码 base64、算 gzip
 * 与哈希，之后原样复用同一份 `Uint8Array`，不重复做这几件事。
 */
export function assetBytes(name: string): CachedAsset | undefined {
  const cached = cache.get(name);
  if (cached) {
    return cached;
  }
  const asset = MEDIA_ASSETS[name];
  if (!asset) {
    return undefined;
  }
  const raw = Uint8Array.from(Buffer.from(asset.base64, 'base64'));
  const built = packAsset(asset.mime, raw);
  cache.set(name, built);
  return built;
}

/** `/favicon.ico` 不在 `MEDIA_ASSETS` 的键名里：它是 `icon.svg` 替换过 `currentColor` 之后的产物，单独缓存一份。 */
const FAVICON_CACHE_KEY = 'favicon.ico';
const FAVICON_COLOR = '#4daafc';

/** `/favicon.ico` 的字节来源：对替换过颜色之后的 SVG 算 raw/gzip/etag，而不是对原始 `icon.svg`。 */
export function faviconAsset(): CachedAsset | undefined {
  const cached = cache.get(FAVICON_CACHE_KEY);
  if (cached) {
    return cached;
  }
  const icon = assetBytes('icon.svg');
  if (!icon) {
    return undefined;
  }
  const svg = new TextDecoder().decode(icon.raw).replaceAll('currentColor', FAVICON_COLOR);
  const built = packAsset(icon.mime, new TextEncoder().encode(svg));
  cache.set(FAVICON_CACHE_KEY, built);
  return built;
}

/**
 * 服务启动时预热：把 `MEDIA_ASSETS` 里的全部资源与 `/favicon.ico` 提前解码、gzip、算好 ETag，
 * 避免「第一个访问的用户」现算这几件事——弱网下首屏往往就是最关心延迟的那一次请求。
 */
export function prewarmAssets(): void {
  for (const name of Object.keys(MEDIA_ASSETS)) {
    assetBytes(name);
  }
  faviconAsset();
}

/** 给 HTML 这类每次动态生成的响应体也走一遍同样的 raw/gzip/etag 打包，不进 `cache`（按工程/版本会变，缓存了也白缓存）。 */
export function packDynamicAsset(mime: string, text: string): CachedAsset {
  return packAsset(mime, new TextEncoder().encode(text));
}
