/** 操作记录的分析（`scripts/usage-report.js`）：每一种别扭认得准，正常操作不误报。 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { analyze, parse, render } = require('../../../scripts/usage-report');

const click = (t, at, over = {}) => ({ t, s: 'a', k: 'click', at, ctl: true, r: 10, ...over });
const counts = (rows) => rows.map((r) => [r.key, r.count]);

describe('认别扭', () => {
  test('连点：同一颗 1 秒内 3 下；列表里点不同的行不算', () => {
    const a = analyze([
      ...[0, 300, 600, 900].map((t) => click(t, '#save')),
      ...[0, 1, 2].map((n) => click(5000 + n * 300, 'div.row', { n })),
    ]);
    assert.deepEqual(a.rage.map((r) => [r.key, r.values]), [['#save', [4]]]);
  });

  test('没反应、置灰、点了不能点的分开算；慢的单列', () => {
    const a = analyze([
      click(0, '#x', { r: -1 }),
      click(2000, '#y', { r: -1, dis: true }),
      click(4000, 'p.hint', { r: -1, ctl: undefined, near: '#z' }),
      click(6000, '#slow', { r: 900 }),
      click(8000, '#cut', { r: undefined }),
    ]);
    assert.deepEqual([a.dead, a.disabled, a.notControl, a.slow, a.missed].map(counts), [
      [['#x', 1]], [['#y', 1]], [['p.hint', 1]], [['#slow', 1]], [['#z', 1]],
    ]);
  });

  test('弹层：马上关掉算，点过的、看了一阵的不算，打了字没选另算', () => {
    const layer = (t, over) => ({ t, s: 'a', k: 'layer', at: 'div.qo-panel', ms: 1000, acts: 0, ...over });
    const a = analyze([layer(1), layer(2, { acts: 1 }), layer(3, { ms: 9000 }), layer(4, { typed: true, ms: 9000 })]);
    assert.equal(a.bounce[0].count, 1);
    assert.equal(analyze([click(0, '#menu'), layer(1100)]).bounce[0].key, 'div.qo-panel，从「#menu」打开');
    assert.equal(a.typedOnly[0].count, 1);
  });

  test('来回切：A→B→A→B 算一次，只切过去再切回来不算', () => {
    const tab = (t, v) => click(t, `[data-tab=${v}]`);
    assert.equal(analyze([tab(0, 'a'), tab(1000, 'b'), tab(2000, 'a')]).pingpong.length, 0);
    assert.equal(analyze([tab(0, 'a'), tab(1000, 'b'), tab(2000, 'a'), tab(3000, 'b')]).pingpong[0].count, 1);
  });

  test('步数从上一件事之后算起，隔了一分钟重新数；做完就撤销记在那件事上', () => {
    const a = analyze([
      click(0, '#old'),
      click(100_000, '#menu'),
      click(101_000, '#item'),
      { t: 101_050, s: 'a', k: 'send', at: 'chapterAction', act: 'finalize' },
      { t: 103_000, s: 'a', k: 'key', at: 'undo' },
      { t: 110_000, s: 'a', k: 'send', at: 'selectPlot' },
    ]);
    assert.equal(a.tasks.length, 1, '点完好一会儿才发的是页面自己发的');
    assert.deepEqual(a.tasks[0].values, [{ steps: 2, ms: 1050 }]);
    assert.deepEqual(counts(a.regret), [['chapterAction › finalize', 1]]);
  });

  test('「这里不好用」带上前 30 秒，别的窗口的不掺进来', () => {
    const a = analyze([
      click(0, '#早'), click(50_000, '#刚才'), { ...click(50_500, '#别的窗口'), s: 'b' },
      { t: 60_000, s: 'a', k: 'note', text: '找不到同步' },
    ]);
    assert.deepEqual(a.notes[0].before.map((e) => e.at), ['#刚才']);
    assert.match(render(a), /> 找不到同步[\s\S]*−10 秒 点 #刚才/);
  });
});

test('写坏的行跳过', () => {
  assert.equal(parse('{"t":1,"s":"a","k":"click"}\n{"t":2,"s"\n\nnull\n').length, 1);
});
