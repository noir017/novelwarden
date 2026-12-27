/**
 * `applyEditsAtOnce`（model/textEdits.ts）：一批替换都在同一份原文里定位，一项不对整批不动。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 几处一起换，与给的先后无关；首尾相接不算重叠 | 每一项照的都是同一份原文 |
 * | 空、找不到、不唯一、重叠各报各的，index 从 0 起、话里从 1 数 | 调用方要能只改那一项再整批重发 |
 * | 只在前一项 new 里出现的 old 拒，并说清为什么 | 逐条接着改的写法在这里不成立（与网关的 applyTextEdits 相反） |
 * | 自己与自己重叠的 old 也算不唯一 | 「哈哈」在「哈哈哈」里有两个起点，改哪一个说不清 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

const { edits: M, ws: W } = loadBundle({ edits: './src/core/model/textEdits.ts', ws: './src/core/workspace/index.ts' });
const at = (text, ...pairs) => M.applyEditsAtOnce(text, pairs.map(([old, neu]) => ({ old, new: neu })));

describe('都对得上：一起换', () => {
  const text = '雨下了三天。\n\n林默走了过去。\n他没有说话，灯灭了。';

  test('几处一起换，未改的一字不动', () => {
    assert.deepEqual(at(text, ['三天', '三夜'], ['走了过去', '走过去'], ['灯灭了', '灯还亮着']), {
      text: '雨下了三夜。\n\n林默走过去。\n他没有说话，灯还亮着。',
    });
  });

  test('结果与给的先后无关', () => {
    const pairs = [['灯灭了', '灯还亮着'], ['三天', '三夜'], ['走了过去', '走过去']];
    assert.deepEqual(at(text, ...pairs), at(text, ...[...pairs].reverse()));
  });

  test('首尾相接不算重叠；new 空串是删掉', () => {
    assert.deepEqual(at('甲乙丙丁', ['甲乙', '子'], ['丙', '']), { text: '子丁' });
  });

  test('new 里的 $& $1 原样写进去', () => {
    assert.deepEqual(at('价格乙', ['乙', '$& 与 $1']), { text: '价格$& 与 $1' });
  });

  test('两处互换：换上来的字不再被别的项改一遍', () => {
    assert.deepEqual(at('甲和乙', ['甲', '乙'], ['乙', '甲']), { text: '乙和甲' });
  });

  test('空数组原样返回', () => {
    assert.deepEqual(at('甲'), { text: '甲' });
  });
});

describe('一项不对：整批不动，说清第几项、为什么', () => {
  const failed = (r, index, ...wants) => {
    assert.equal(r.text, undefined, JSON.stringify(r));
    assert.equal(r.index, index, r.error);
    for (const want of [`第 ${index + 1} 项`, ...wants]) {
      assert.ok(r.error.includes(want), `${want}｜${r.error}`);
    }
  };

  test('第 3 项找不到', () => {
    failed(at('甲乙丙丁', ['甲', '1'], ['乙', '2'], ['戊', '3'], ['丁', '4']), 2, '共 4 项', '找不到', '戊');
  });

  test('old 是空的', () => {
    failed(at('甲乙', ['甲', '1'], ['', '2']), 1, 'old 是空的');
  });

  test('不唯一：说出几处', () => {
    failed(at('他走。他停。他坐。', ['他', '她']), 0, '3 处', '写长一点');
  });

  test('自己与自己重叠的也算不唯一', () => {
    failed(at('哈哈哈', ['哈哈', '呵']), 0, '2 处');
  });

  test('两项重叠：说出与哪一项撞了，靠前靠后、包含都算', () => {
    failed(at('甲乙丙丁', ['乙丙', '1'], ['丙丁', '2']), 1, '与第 1 项');
    failed(at('甲乙丙丁', ['丙丁', '1'], ['乙丙', '2']), 1, '与第 1 项');
    failed(at('甲乙丙丁', ['丁', '1'], ['甲乙丙', '2'], ['乙', '3']), 2, '与第 2 项');
    failed(at('甲乙', ['乙', '1'], ['乙', '2']), 1, '与第 1 项');
  });

  test('接着前一项改完的字再改：拒，并说清每一项都在原文里找', () => {
    const chain = [['走了过去', '慢慢走过去'], ['慢慢走', '快步走']];
    failed(at('他走了过去。', ...chain), 1, '只在第 1 项的 new 里', '改之前的原文');
    // 网关那一份是逐条接着改的，同样的两条它放行——两个函数不能互相替代。
    assert.equal(W.applyTextEdits('他走了过去。', chain.map(([old, neu]) => ({ old, new: neu })), 'x').text, '他快步走过去。');
  });

  test('几项都不对：报排在最前面的那一项', () => {
    failed(at('甲乙乙', ['乙', '1'], ['丁', '2']), 0, '不唯一');
  });
});
