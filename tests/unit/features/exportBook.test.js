/**
 * 导出 TXT 纯函数单元测试（GH-11）：标题格式、范围清洗与分段文件名区分。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

describe('unit/features/exportBook · 文件名与范围清洗', () => {
  let eb;

  before(() => {
    eb = loadBundle({ exportBook: './src/core/features/exportBook.ts' }).exportBook;
  });

  test('sanitizeExportScope 清洗全书、单卷、起止章号与非法输入', () => {
    assert.deepEqual(eb.sanitizeExportScope(undefined), { kind: 'all' });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'unknown' }), { kind: 'all' });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'volume', volume: '第一卷' }), {
      kind: 'volume',
      volume: '第一卷',
    });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'volume', volume: 123 }), {
      kind: 'volume',
      volume: '',
    });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'range', from: 2, to: 5 }), {
      kind: 'range',
      from: 2,
      to: 5,
    });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'range', from: 3 }), {
      kind: 'range',
      from: 3,
    });
    assert.deepEqual(eb.sanitizeExportScope({ kind: 'range', to: 8 }), {
      kind: 'range',
      to: 8,
    });
  });

  test('exportFileName 分段导出文件名与全文导出明确区分', () => {
    const full = eb.exportFileName('雾港夜行', { kind: 'all' });
    const vol = eb.exportFileName('雾港夜行', { kind: 'volume', volume: '第二卷' });
    const rootVol = eb.exportFileName('雾港夜行', { kind: 'volume', volume: '' });
    const range = eb.exportFileName('雾港夜行', { kind: 'range', from: 2, to: 5 });
    const single = eb.exportFileName('雾港夜行', { kind: 'range', from: 3, to: 3 });
    const fromOnly = eb.exportFileName('雾港夜行', { kind: 'range', from: 4 });
    const toOnly = eb.exportFileName('雾港夜行', { kind: 'range', to: 6 });

    assert.equal(full, '雾港夜行.txt');
    assert.equal(vol, '雾港夜行-第二卷.txt');
    assert.equal(rootVol, '雾港夜行-未分卷.txt');
    assert.equal(range, '雾港夜行-第2-5章.txt');
    assert.equal(single, '雾港夜行-第3章.txt');
    assert.equal(fromOnly, '雾港夜行-第4章起.txt');
    assert.equal(toOnly, '雾港夜行-至第6章.txt');

    // 所有分段文件名均与全文导出不同
    for (const name of [vol, rootVol, range, single, fromOnly, toOnly]) {
      assert.notEqual(name, full);
    }
  });
});
