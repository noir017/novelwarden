/**
 * 一章正文的硬伤体检（generation/chapterCheck.ts）：`check` 单章与 `write` 落盘之后那一句提示共用的五项。
 *
 * 钉的是：五项各自认得出、全过时一句话都不说（write 那边据此零噪音），提前登场名单的口径（`notYetFor`）。
 * 读盘那一半（`chapterCheckMaterial`）在 tests/integration/tools/queryTools.test.js。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let K;
before(() => {
  K = loadModule('src/core/generation/chapterCheck.ts');
});

const EMPTY = { banned: [], sensitive: [], notYet: [] };
const PREV_TAIL =
  '沈青把剑收回鞘里，转身走到窗边，雨水顺着瓦檐一串一串往下掉，打在青石板上溅起细碎的水花。林昭坐在桌边一动不动，盯着那盏快要燃尽的油灯，灯芯噼啪响了一声，屋里暗了一半。' +
  '远处传来打更的梆子声，一下，两下，三下。沈青回过头来看了他很久，终于开口问他到底是从哪里来的，林昭只是摇头，把怀里的玉佩又往里按了按。';

describe('hardHits：五项', () => {
  test('全过：一项都没命中，describe 是空数组', () => {
    const h = K.hardHits('雨停了。他推门出去。', EMPTY);
    assert.equal(K.hasHardHits(h), false);
    assert.deepEqual(K.describeHardHits(h), []);
  });

  test('停在半句上：引结尾那几个字', () => {
    const h = K.hardHits('他推门出去，沈秋站在', EMPTY);
    assert.ok(h.midSentence.endsWith('沈秋站在'), h.midSentence);
    assert.ok(K.describeHardHits(h)[0].includes('停在半句'));
  });

  test('禁用词数次数', () => {
    const h = K.hardHits('他的能量快用完了。能量在流失。', { ...EMPTY, banned: ['能量', '神经'] });
    assert.deepEqual(h.banned, [{ term: '能量', count: 2 }]);
  });

  test('敏感词不分大小写，带替换词', () => {
    const h = K.hardHits('他们在后院赌博，喊着 VIP。', {
      ...EMPTY,
      sensitive: [{ term: '赌博', replacement: '博戏', line: 1 }, { term: 'vip', line: 2 }, { term: '没出现', line: 3 }],
    });
    assert.deepEqual(h.sensitive, [{ term: '赌博', count: 1, replacement: '博戏' }, { term: 'vip', count: 1 }]);
    assert.ok(K.describeHardHits(h).join('').includes('可换「博戏」'));
  });

  test('后几章才登场的人提前露脸（别名也认），引那一句', () => {
    const h = K.hardHits('巷口站着一个人。秋娘朝他点了点头。', {
      ...EMPTY,
      notYet: [{ name: '沈秋', no: 7, aliases: ['秋娘'] }],
    });
    assert.equal(h.early.length, 1);
    assert.equal(h.early[0].no, 7);
    assert.ok(h.early[0].quote.includes('秋娘'), h.early[0].quote);
  });

  test('开头重演上一章结尾', () => {
    const h = K.hardHits(`${PREV_TAIL}\n\n第二天一早，他出了门。`, { ...EMPTY, previous: { no: 4, tail: PREV_TAIL } });
    assert.equal(h.replay.no, 4);
    assert.ok(K.describeHardHits(h).some((l) => l.includes('重演第 4 章结尾')));
  });

  test('与上一章结尾不重合不报', () => {
    const h = K.hardHits('天亮了，渡口没有人。他把船推进水里。', { ...EMPTY, previous: { no: 4, tail: PREV_TAIL } });
    assert.equal(h.replay, undefined);
  });
});

describe('notYetFor：本章不出场的名单', () => {
  const plot = (no, characters, extra = {}) => ({
    no,
    title: `第${no}章`,
    characters,
    sections: { 梗概: '', 出场人物: characters.join('、'), 时间地点: '', 关键事件: '- 有事', 看点: '', 状态变更: '', 连续性事实: '', ...extra },
  });
  const plots = [plot(1, ['林昭']), plot(2, ['林昭', '沈青']), plot(5, ['沈秋']), plot(9, ['陈老爷'])];

  test('缺省往后不限：后面才第一次排进细纲的都在，按章号排，带卡上的别名', () => {
    const list = K.notYetFor(plots[1], 2, plots, [{ name: '沈秋', aliases: ['秋娘'] }]);
    assert.deepEqual(list, [
      { name: '沈秋', no: 5, aliases: ['秋娘'] },
      { name: '陈老爷', no: 9, aliases: [] },
    ]);
  });

  test('ahead 限窗：对话页单章生成只看后 3 章', () => {
    assert.deepEqual(K.notYetFor(plots[1], 2, plots, [], 3).map((x) => x.name), ['沈秋']);
  });

  test('前面排过的不算；本章细纲自己提到的不算', () => {
    const self = plot(4, ['林昭'], { 梗概: '有人提起陈老爷在找他' });
    const list = K.notYetFor(self, 4, [...plots, self], []);
    assert.deepEqual(list.map((x) => x.name), ['沈秋']);
  });

  test('只有骨架（关键事件空着）的后文细纲不算', () => {
    const skeleton = plot(6, ['路人甲'], { 关键事件: '' });
    assert.ok(!K.notYetFor(plots[1], 2, [...plots, skeleton], []).some((x) => x.name === '路人甲'));
  });

  test('章号缺席是空名单', () => {
    assert.deepEqual(K.notYetFor(undefined, undefined, plots, []), []);
  });
});

describe('compareHardHits：改之前与改之后对着看', () => {
  const hits = (text, m) => K.hardHits(text, { ...EMPTY, ...m });
  const words = { banned: ['能量'], sensitive: [{ term: '赌博', replacement: '博戏', line: 1 }], notYet: [{ name: '沈秋', no: 7 }] };

  test('词按次数分：2 次变 3 次是原有 2、新增 1；变 1 次是原有 1、消除 1', () => {
    const [two, three, one] = ['能量能量。', '能量能量能量。', '能量。'].map((x) => hits(x, words));
    const up = K.compareHardHits(two, three);
    assert.deepEqual([up.kept.banned, up.added.banned, up.removed.banned], [[{ term: '能量', count: 2 }], [{ term: '能量', count: 1 }], []]);
    const down = K.compareHardHits(two, one);
    assert.deepEqual([down.kept.banned, down.added.banned, down.removed.banned], [[{ term: '能量', count: 1 }], [], [{ term: '能量', count: 1 }]]);
  });

  test('五项都分得开，替换词跟着走', () => {
    const before = hits('他在赌博。沈秋来了，他推门出去，站在', words);
    const after = hits('能量。沈秋又来了。', words);
    const d = K.compareHardHits(before, after);
    assert.deepEqual(K.describeHardHits(d.added), ['禁用词：「能量」1 次']);
    assert.deepEqual(d.kept.early.map((e) => e.quote), ['沈秋又来了。']);
    assert.deepEqual(d.removed.sensitive, [{ term: '赌博', count: 1, replacement: '博戏' }]);
    assert.ok(d.removed.midSentence);
    assert.equal(d.added.midSentence, undefined);
  });

  test('重演上一章结尾：改掉了算消除，新犯的算新增', () => {
    const m = { previous: { no: 4, tail: PREV_TAIL } };
    const [bad, good] = [`${PREV_TAIL}\n\n第二天。`, '第二天一早，他出了门。'].map((x) => hits(x, m));
    assert.equal(K.compareHardHits(bad, good).removed.replay.no, 4);
    assert.equal(K.compareHardHits(good, bad).added.replay.no, 4);
    assert.equal(K.compareHardHits(bad, bad).kept.replay.no, 4);
  });
});

describe('describeUnread：原料没读全', () => {
  test('说是哪几样、不能当作没有命中；都读到了不说', () => {
    assert.match(K.describeUnread({ unread: ['敏感词表', '禁用词表'] }), /检查失败：敏感词表、禁用词表读不出来.*不能当作没有命中/);
    assert.equal(K.describeUnread({}), undefined);
  });
});
