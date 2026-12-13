/**
 * `applyTextEdits`：网关 `Workspace.edit` 与 MCP `edit` 工具（只在一节里匹配）共用的纯函数。
 * 要么全成要么全不成；`new` 里的 `$&` 是作者的字，不是替换模式。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let ws;
before(() => {
  ws = loadModule('src/core/workspace/index.ts');
});

describe('applyTextEdits', () => {
  test('唯一命中就换，报替换了几处', () => {
    assert.deepEqual(ws.applyTextEdits('甲乙丙', [{ old: '乙', new: '丁' }], 'x.md'), { text: '甲丁丙', replaced: 1 });
  });

  test('all=true 全换，replaced 是命中数', () => {
    assert.deepEqual(ws.applyTextEdits('乙甲乙', [{ old: '乙', new: '丁', all: true }], 'x.md'), { text: '丁甲丁', replaced: 2 });
  });

  test('找不到 → notFound；多处没给 all → notUnique，文案里有路径与处数', () => {
    assert.throws(() => ws.applyTextEdits('甲', [{ old: '乙', new: '丁' }], 'x.md'), (e) => e.code === 'notFound');
    assert.throws(
      () => ws.applyTextEdits('乙乙', [{ old: '乙', new: '丁' }], 'plot:3'),
      (e) => e.code === 'notUnique' && e.message.includes('plot:3') && e.message.includes('2 处')
    );
  });

  test('有一条对不上就整批不改（抛出、不返回半截）', () => {
    assert.throws(() => ws.applyTextEdits('甲乙', [{ old: '甲', new: '丙' }, { old: '丁', new: '戊' }], 'x.md'));
  });

  test('new 里的 $& $1 原样写进去', () => {
    assert.equal(ws.applyTextEdits('价格乙', [{ old: '乙', new: '$& 与 $1' }], 'x.md').text, '价格$& 与 $1');
  });
});
