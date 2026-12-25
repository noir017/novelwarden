/**
 * 作者的文字文件是什么编码、怎么解成文字。**纯函数，绝不抛**（第 1 条）。
 *
 * 读工程里的文件一律经 {@link decodeFileText}（`fs.ts` 的 `readText` / `readTextIfExists` 就是它，手里已经是字节的直接调）：
 * 作者丢进 `chapters/` 的 txt 常是 GBK，按 UTF-8 读出来是一屏乱码，而写盘一律 UTF-8——哪条写回的路读错了，原文就没了。
 * 内容指纹（乐观锁、同步）也都算在解出来的文字上，读的一边与写的一边才对得上。
 */

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030';

/**
 * 字节 → 文本。BOM 说了算；没有 BOM 时先按 UTF-8 严格解，解不了就当 GB18030（中文 txt 小说
 * 最常见的另一种编码，GBK 是它的子集）——只是坏了几个字节的 UTF-8 除外（{@link isDamagedUtf8}）。换行统一成 `\n`。
 */
export function decodeTextBytes(bytes: Uint8Array): { text: string; encoding: TextEncodingName } {
  const decode = (encoding: TextEncodingName, from: number, fatal = false): string =>
    new TextDecoder(encoding, { fatal }).decode(bytes.subarray(from));
  let text: string;
  let encoding: TextEncodingName;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8';
    text = decode('utf-8', 3);
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le';
    text = decode('utf-16le', 2);
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be';
    text = decode('utf-16be', 2);
  } else {
    try {
      text = decode('utf-8', 0, true);
      encoding = 'utf-8';
    } catch {
      text = decode('utf-8', 0);
      encoding = 'utf-8';
      if (!isDamagedUtf8(text)) {
        text = decode('gb18030', 0);
        encoding = 'gb18030';
      }
    }
  }
  return { text: text.replace(/\r\n?/g, '\n'), encoding };
}

/**
 * 按 UTF-8 宽松解出来的 `text` 是一份坏了几个字节的 UTF-8（末尾断在半个字上、中间丢了一个字节），而不是别的编码。
 * 把它整份当成 GBK，一写回就全毁了。看解得出的字是不是远多于解不出的：GBK 的中文按 UTF-8 解，二十字以上的实测没有一段
 * 解得出的多过解不出的；坏了几个字节的 UTF-8 是几十上百倍。
 */
function isDamagedUtf8(text: string): boolean {
  const bad = text.match(/\ufffd/g)?.length ?? 0;
  const good = text.match(/[^\x00-\x7f\ufffd]/g)?.length ?? 0;
  return good > bad * 4;
}

/**
 * 读工程里的文件：UTF-8 原样返回（不动换行与 BOM），不是 UTF-8 才走 {@link decodeTextBytes}。
 * 每次扫全书都要过这里，所以先宽松解一遍，没有解不出的就不再严格解第二遍。
 */
export function decodeFileText(bytes: Uint8Array): string {
  const utf8 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  if (!utf8.includes('\ufffd')) {
    return utf8;
  }
  const decoded = decodeTextBytes(bytes);
  return decoded.encoding === 'utf-8' ? utf8 : decoded.text;
}

/** 确认框里怎么称呼这种编码。 */
export const ENCODING_LABEL: Record<TextEncodingName, string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16',
  'utf-16be': 'UTF-16',
  gb18030: 'GBK / GB18030',
};
