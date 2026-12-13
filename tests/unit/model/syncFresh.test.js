/**
 * 同步状态的唯一判据与微改（第 18 条 (c)）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 没 `sourceHash` 是 none，对得上是 fresh，`minorOf` 对得上是 minor，其余 stale | 各处口径都从这一个函数来 |
 * | minor 也算已同步 | 改几个字不退回待同步 |
 * | 改动字数按「删的与写的较长一边、不计空白」累计 | 多处小改加起来照样会超上限 |
 * | 改名字（哪怕只改一个字）、加删一个人都算碰到名字 | 谁做了什么变了，就是剧情变了 |
 * | 只在名字旁边改措辞不算碰到名字 | 否则带名字的句子一律不能润色 |
 * | 上限取 50 字与 1% 中较大的 | 长章按比例放宽 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const s = loadModule('src/core/model/syncFresh.ts');

describe('syncFresh.ts · 判据', () => {
  test('四种状态', () => {
    assert.equal(s.freshnessOf(undefined, { contentHash: 'a' }), 'none');
    assert.equal(s.freshnessOf('', { contentHash: 'a' }), 'none');
    assert.equal(s.freshnessOf('a', undefined), 'stale');
    assert.equal(s.freshnessOf('a', { contentHash: 'a' }), 'fresh');
    assert.equal(s.freshnessOf('a', { contentHash: 'b', minorOf: 'a' }), 'minor');
    assert.equal(s.freshnessOf('a', { contentHash: 'b', minorOf: 'c' }), 'stale');
    assert.equal(s.freshnessOf('a', { contentHash: 'b' }), 'stale');
  });

  test('fresh 与 minor 都算已同步', () => {
    assert.equal(s.isSynced('a', { contentHash: 'a' }), true);
    assert.equal(s.isSynced('a', { contentHash: 'b', minorOf: 'a' }), true);
    assert.equal(s.isSynced('a', { contentHash: 'b' }), false);
    assert.equal(s.isSynced(undefined, { contentHash: 'b' }), false);
  });
});

describe('syncFresh.ts · 量改动', () => {
  const base = '林昭推开门，屋里很暗。\n沈青坐在窗下，没有抬头。\n外面的雨一直没停。\n';

  test('改措辞：字数照实、没碰到名字', () => {
    const m = s.measureEdit(base, base.replace('屋里很暗', '屋里黑得看不清'), ['林昭', '沈青']);
    assert.equal(m.changed, 5);
    assert.deepEqual(m.names, []);
    assert.equal(s.isMinorEdit(m), true);
  });

  test('空白不计', () => {
    const m = s.measureEdit(base, base.replace('\n外面', '\n\n外面'), ['林昭']);
    assert.equal(m.changed, 0);
    assert.equal(s.isMinorEdit(m), false, '一个字都没改不算微改（那是 fresh 的事）');
  });

  test('改名字的一个字也算碰到名字', () => {
    const m = s.measureEdit(base, base.replace('林昭', '林晚'), ['林昭', '沈青']);
    assert.deepEqual(m.names, ['林昭']);
    assert.equal(s.isMinorEdit(m), false);
  });

  test('句子里加一个人算碰到名字', () => {
    const m = s.measureEdit(base, base.replace('没有抬头', '没有看沈青'), ['林昭', '沈青']);
    assert.deepEqual(m.names, ['沈青']);
  });

  test('紧挨着名字改措辞不算', () => {
    const m = s.measureEdit(base, base.replace('林昭推开门', '林昭轻轻推开门'), ['林昭', '沈青']);
    assert.deepEqual(m.names, []);
    assert.equal(m.changed, 2);
  });

  test('单字名不认', () => {
    const m = s.measureEdit(base, base.replace('雨', '雪'), ['雨']);
    assert.deepEqual(m.names, []);
  });

  test('多处小改累计', () => {
    const long = Array.from({ length: 40 }, (_, i) => `第${i}行写的是一些不要紧的描写文字。`).join('\n');
    const edited = long.replace(/不要紧/g, '无关紧要');
    const m = s.measureEdit(long, edited, []);
    assert.equal(m.hunks.length, 40);
    assert.equal(m.changed, 40 * 4);
    assert.equal(s.isMinorEdit(m), false);
  });

  test('相邻两行各改一个字只算两个字', () => {
    const m = s.measureEdit(base, base.replace('很暗', '很黑').replace('没有抬头', '没有回头'), ['林昭', '沈青']);
    assert.equal(m.changed, 2);
    assert.equal(m.hunks.length, 2);
  });

  test('上限取 50 字与 1% 中较大的', () => {
    assert.equal(s.minorEditLimit(1000), 50);
    assert.equal(s.minorEditLimit(8000), 80);
    assert.equal(s.isMinorEdit({ changed: 50, total: 1000, names: [] }), true);
    assert.equal(s.isMinorEdit({ changed: 51, total: 1000, names: [] }), false);
  });

  test('改动超过 30% 不值得先问模型', () => {
    assert.equal(s.tooBigToJudge({ changed: 300, total: 1000 }), false);
    assert.equal(s.tooBigToJudge({ changed: 301, total: 1000 }), true);
  });
});
