/**
 * 批注在编辑区里的那一半的纯函数（`media/src/editor/annotationsCore.ts`，零 DOM）。图层、小框、面板那一整条链路在
 * tests/dom/standalone/annotations.test.js，这里钉口径：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 跟着改动挪 | 前面改了平移、后面改了不动；压在上面就撑开 / 缩小（不像镜像层那几层压上就丢）；整段删掉才没了；紧挨着两头的插入算外面 |
 * | 保存时跟上 | 原文或前后文与记的不一样的才给；整段没了的不给 |
 * | 交给 Agent | 一份文件 / 全书两种说法，都指路 annotations list 与 reply |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const c = loadModule('media/src/editor/annotationsCore.ts');

const ch = (at, removed, inserted) => ({ at, removed, inserted });

describe('mapLiveRange', () => {
  const r = { start: 10, end: 20 };

  test('前面改了平移，后面改了不动', () => {
    assert.deepEqual(c.mapLiveRange(r, ch(2, 'ab', 'xyz')), { start: 11, end: 21 });
    assert.deepEqual(c.mapLiveRange(r, ch(25, '', '字')), r);
  });

  test('紧挨着两头的插入算外面', () => {
    assert.deepEqual(c.mapLiveRange(r, ch(10, '', '新')), { start: 11, end: 21 });
    assert.deepEqual(c.mapLiveRange(r, ch(20, '', '新')), r);
  });

  test('压在上面：撑开、缩小，跨过开头的也接住', () => {
    assert.deepEqual(c.mapLiveRange(r, ch(15, '', '很')), { start: 10, end: 21 });
    assert.deepEqual(c.mapLiveRange(r, ch(12, 'abc', '')), { start: 10, end: 17 });
    assert.deepEqual(c.mapLiveRange(r, ch(8, 'abcd', 'X')), { start: 9, end: 17 });
    assert.deepEqual(c.mapLiveRange(r, ch(18, 'abcd', 'XY')), { start: 10, end: 20 });
  });

  test('整段删掉就没了', () => {
    assert.equal(c.mapLiveRange(r, ch(5, 'x'.repeat(20), '')), undefined);
    assert.equal(c.mapLiveRange(r, ch(10, 'x'.repeat(10), '')), undefined);
  });
});

describe('reanchorUpdates', () => {
  const text = '甲。他把茶碗往桌上一磕。乙。';
  const item = { id: 'a1', quote: '他缓缓抬起头。', before: '甲。', after: '乙。' };

  test('原文改过的给出现在那一段与前后文', () => {
    const start = text.indexOf('他');
    const end = text.indexOf('乙');
    const out = c.reanchorUpdates(text, [item], new Map([['a1', { start, end }]]));
    assert.equal(out.length, 1);
    assert.equal(out[0].quote, '他把茶碗往桌上一磕。');
    assert.equal(out[0].before, '甲。');
    assert.equal(out[0].after, '乙。');
  });

  test('一样的、找不到的都不给', () => {
    const same = { ...item, quote: '他把茶碗往桌上一磕。' };
    const start = text.indexOf('他');
    assert.deepEqual(c.reanchorUpdates(text, [same], new Map([['a1', { start, end: start + same.quote.length }]])), []);
    assert.deepEqual(c.reanchorUpdates(text, [item], new Map()), []);
  });
});

describe('agentPrompt', () => {
  test('一份文件：指路 list path 与 reply', () => {
    const s = c.agentPrompt({ path: 'chapters/003-夜访.txt', count: 3 });
    assert.match(s, /^处理 chapters\/003-夜访\.txt 上的 3 条待处理批注：/);
    assert.match(s, /annotations list path=chapters\/003-夜访\.txt/);
    assert.match(s, /annotations reply/);
  });

  test('全书', () => {
    assert.match(c.agentPrompt({ count: 7 }), /^处理全书 7 条待处理批注：先用 annotations list 看/);
  });
});
