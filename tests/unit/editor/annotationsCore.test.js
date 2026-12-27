/**
 * 批注在编辑区里的那一半的纯函数（`media/src/editor/annotationsCore.ts`，零 DOM）。图层、小框、面板那一整条链路在
 * tests/dom/standalone/annotations.test.js，这里钉口径：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 跟着改动挪 | 前面改了平移、后面改了不动；压在上面就撑开 / 缩小（不像镜像层那几层压上就丢）；整段删掉才没了；紧挨着两头的插入算外面 |
 * | 定位 | 编辑区里按位置与原文找（与 agent 那边同一个函数），找不到的不在结果里 |
 * | 交给 Agent | 一份文件 / 全书两种说法：全文在附件里，没有附件就 annotations open；改完 done id=all 清空 |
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

describe('locateLive', () => {
  test('按位置与原文定位，找不到的不在结果里', () => {
    const text = '甲。他把茶碗往桌上一磕。乙。';
    const start = text.indexOf('他');
    const items = [
      { id: 'a1', quote: '他把茶碗往桌上一磕。', start, end: start + 10 },
      { id: 'a2', quote: '不在里面', start: 0, end: 4 },
    ];
    const out = c.locateLive(text, items);
    assert.deepEqual(out.get('a1'), { start, end: start + 10, state: 'exact' });
    assert.equal(out.has('a2'), false);
  });
});

describe('agentPrompt', () => {
  test('一份文件：附件里是带标记的全文，没有附件就 open；改完 done id=all 清空', () => {
    const s = c.agentPrompt({ path: 'chapters/003-夜访.txt', count: 3 });
    assert.match(s, /^处理 chapters\/003-夜访\.txt 上的 3 条待处理批注。/);
    assert.match(s, /附件/);
    assert.match(s, /annotations open target=chapters\/003-夜访\.txt/);
    assert.match(s, /annotations done id=all 清空/);
    assert.doesNotMatch(s, /reply|回复/);
  });

  test('全书：没挂上的几份 list 找、open 看', () => {
    const s = c.agentPrompt({ count: 7 });
    assert.match(s, /^处理全书 7 条待处理批注。/);
    assert.match(s, /annotations list 找、annotations open 看/);
  });
});
