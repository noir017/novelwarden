/**
 * 角色此刻的处境（model/castState.ts）：现算自各章细纲的「状态变更」，卡上不存（一类信息一个写入处）。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let C;
before(() => {
  C = loadModule('src/core/model/castState.ts');
});

const plot = (no, text) => ({ no, sections: { 状态变更: text } });

describe('parseStateLines', () => {
  test('一人一行：「- 名字：处境」认出名字', () => {
    assert.deepEqual(C.parseStateLines('- 林昭：左臂骨折未愈\n- 沈青：暴露了身份'), [
      { name: '林昭', text: '左臂骨折未愈' },
      { name: '沈青', text: '暴露了身份' },
    ]);
  });

  test('「无」、空的、占位都不算', () => {
    assert.deepEqual(C.parseStateLines('无'), []);
    assert.deepEqual(C.parseStateLines(''), []);
    assert.deepEqual(C.parseStateLines('（待补充）'), []);
  });

  test('写成一段话的不认名字，整句留着', () => {
    const lines = C.parseStateLines('林昭在镇上落脚，与沈氏彼此戒备。');
    assert.equal(lines.length, 1);
    assert.equal(lines[0].name, undefined);
  });
});

describe('stateOf', () => {
  const plots = [
    plot(1, '- 林昭：进了青崖镇'),
    plot(2, '- 沈氏：住进客栈\n- 林昭：在客栈落脚'),
    plot(3, '林昭的令牌被第二个人看见了。'),
    plot(5, '- 林昭：左臂中刀'),
  ];

  test('取本章之前最近一章提到她的那一行', () => {
    assert.deepEqual(C.stateOf(['林昭'], plots, 3), { chapter: 2, text: '在客栈落脚' });
    assert.deepEqual(C.stateOf(['林昭'], plots, 5), { chapter: 3, text: '林昭的令牌被第二个人看见了。' });
    assert.deepEqual(C.stateOf(['林昭'], plots, Infinity), { chapter: 5, text: '左臂中刀' });
  });

  test('别名也认；行首写了别人的名字不算她的', () => {
    assert.deepEqual(C.stateOf(['阿昭', '林昭'], plots, 2), { chapter: 1, text: '进了青崖镇' });
    assert.deepEqual(C.stateOf(['沈氏'], plots, Infinity), { chapter: 2, text: '住进客栈' });
  });

  test('一行都没提到过是 undefined', () => {
    assert.equal(C.stateOf(['李叔'], plots, Infinity), undefined);
    assert.equal(C.stateOf(['林昭'], plots, 1), undefined);
  });

  test('describeCastState 给一句「第 N 章之后：……」', () => {
    assert.equal(C.describeCastState({ chapter: 5, text: '左臂中刀' }), '第 5 章之后：左臂中刀');
    assert.equal(C.describeCastState(undefined), '');
  });
});

describe('stateClausesBetween：两章之间「状态变更」的每一句', () => {
  const plots = [
    plot(33, '- 学徒：独自落地，手臂酸痛；机翼没坏。'),
    plot(9, '- 学徒：要教练在后座接管'),
    plot(19, '- 学徒：通过单飞考核\n教练离队了。'),
    plot(38, '- 学徒：试飞新机翼'),
  ];

  test('不含两头，按章号从早到晚，一句一条，带行首的名字', () => {
    assert.deepEqual(C.stateClausesBetween(plots, 9, 38), [
      { chapter: 19, name: '学徒', text: '通过单飞考核' },
      { chapter: 19, text: '教练离队了' },
      { chapter: 33, name: '学徒', text: '独自落地，手臂酸痛' },
      { chapter: 33, name: '学徒', text: '机翼没坏' },
    ]);
  });

  test('没写的、两章挨着的是空的', () => {
    assert.deepEqual(C.stateClausesBetween([plot(5, '无')], 1, 9), []);
    assert.deepEqual(C.stateClausesBetween(plots, 9, 10), []);
  });
});

describe('sourcedStateOf：同步过的优先，注明来源', () => {
  const src = (no, text, synced) => ({ no, sections: { 状态变更: text }, synced });
  const plots = [
    src(1, '- 林昭：进了青崖镇', true),
    src(2, '- 林昭：在客栈落脚', true),
    src(3, '- 林昭：左臂中刀（计划）', false),
    src(4, '- 沈青：只在计划里写过', false),
  ];

  test('有同步过的就取同步过的那一章，标 finalized', () => {
    const r = C.sourcedStateOf(['林昭'], plots, 3);
    assert.deepEqual(r.best, { chapter: 2, text: '在客栈落脚', source: 'finalized' });
    assert.equal(r.newerPlan, undefined);
  });

  test('比它更晚、还没同步的计划单列成 newerPlan，不顶掉同步过的', () => {
    const r = C.sourcedStateOf(['林昭'], plots, 5);
    assert.deepEqual(r.best, { chapter: 2, text: '在客栈落脚', source: 'finalized' });
    assert.deepEqual(r.newerPlan, { chapter: 3, text: '左臂中刀（计划）', source: 'planned' });
  });

  test('同步过的一行都没写到她：退到计划，标 planned', () => {
    const r = C.sourcedStateOf(['沈青'], plots, 9);
    assert.deepEqual(r.best, { chapter: 4, text: '只在计划里写过', source: 'planned' });
    assert.equal(r.newerPlan, undefined);
  });

  test('按 before 切片：第 before 章及以后的都看不见', () => {
    assert.deepEqual(C.sourcedStateOf(['沈青'], plots, 4), {});
    assert.deepEqual(C.sourcedStateOf(['林昭'], plots, 1), {});
  });

  test('describeSourcedState 写明「已同步 / 未同步计划」', () => {
    assert.equal(C.describeSourcedState({ chapter: 2, text: '落脚', source: 'finalized' }), '第 2 章之后（已同步）：落脚');
    assert.equal(C.describeSourcedState({ chapter: 3, text: '中刀', source: 'planned' }), '第 3 章之后（未同步计划）：中刀');
    assert.equal(C.describeSourcedState(undefined), '');
  });
});
