/**
 * 文字 → GBK 字节。Node 只会解不会编，所以把双字节区整个解一遍，倒过来查。
 * 只管测试里用得到的：ASCII 与 GBK 里有的汉字、标点；没有的直接报错。
 */
let table;

function gbk(text) {
  if (!table) {
    table = new Map();
    const decoder = new TextDecoder('gb18030');
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        const ch = trail === 0x7f ? '' : decoder.decode(Uint8Array.of(lead, trail));
        if ([...ch].length === 1 && !table.has(ch)) table.set(ch, [lead, trail]);
      }
    }
  }
  return Buffer.from(
    [...text].flatMap((ch) => {
      if (ch.charCodeAt(0) < 0x80) return [ch.charCodeAt(0)];
      const bytes = table.get(ch);
      if (!bytes) throw new Error(`GBK 里没有「${ch}」`);
      return bytes;
    })
  );
}

module.exports = { gbk };
