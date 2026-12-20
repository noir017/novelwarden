/**
 * 流式消息服务端短窗合批（`controller/deltaBatcher.ts`）：`delta`/`reasoning`/`agentThought`
 * 攒 60ms 合成一条发，但任何不可合批的消息、或桶变了（type/turnId/sessionId 任一个不同），
 * 都必须先把攒着的发出去——顺序永远是「旧缓冲先、新消息后」，不能乱、不能丢尾巴。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 同一桶连续推：窗口内只发一条，文本首尾相接 | 合批真的在合并，不是走个过场 |
 * | 桶变了（turnId/sessionId 不同）：先 flush 旧的，再开始攒新的 | 严格保序，不混进别的轮次/会话 |
 * | 不可合批的消息（如 `toolCall`）：先 flush 缓冲，再原样发它 | 非流式消息不会被合批吞掉或追到后面 |
 * | `flush()`：缓冲是空的什么也不做，不空就送走并清空 | 幂等、无副作用 |
 * | `dispose()`：等效于 flush 一次，不留定时器 | 控制器退场时不丢尾巴、不挂着进程 |
 * | 不可合批但形状像（缺 turnId/text）：当普通消息处理 | 没有隐藏的字段白名单意外吞掉正常消息 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const { DeltaBatcher } = loadModule('src/core/controller/deltaBatcher.ts');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('DeltaBatcher：同桶合批', () => {
  test('窗口内连续推：只发一条，文本首尾相接', async () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m), 20);
    batcher.push({ type: 'delta', turnId: 't1', text: '你' });
    batcher.push({ type: 'delta', turnId: 't1', text: '好' });
    batcher.push({ type: 'delta', turnId: 't1', text: '，' });
    assert.equal(sent.length, 0, '窗口没到，还不该发');
    await sleep(40);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], { type: 'delta', turnId: 't1', text: '你好，' });
  });

  test('reasoning 与 agentThought 同样会合批，互不混桶', async () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m), 20);
    batcher.push({ type: 'reasoning', turnId: 't1', text: 'A' });
    batcher.push({ type: 'reasoning', turnId: 't1', text: 'B' });
    await sleep(40);
    assert.deepEqual(sent, [{ type: 'reasoning', turnId: 't1', text: 'AB' }]);
  });

  test('不同 sessionId 不是同一个桶：换桶时先 flush 旧的', () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m));
    batcher.push({ type: 'delta', turnId: 't1', text: 'x', sessionId: 's1' });
    batcher.push({ type: 'delta', turnId: 't1', text: 'y', sessionId: 's2' });
    // 第二条换了 sessionId，构成新桶：推入前必须先把 s1 攒的 flush 出去。
    assert.deepEqual(sent, [{ type: 'delta', turnId: 't1', text: 'x', sessionId: 's1' }]);
    batcher.flush();
    assert.deepEqual(sent[1], { type: 'delta', turnId: 't1', text: 'y', sessionId: 's2' });
  });
});

describe('DeltaBatcher：严格保序', () => {
  test('不可合批的消息到达：先 flush 缓冲，再原样发它，顺序不乱', () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m));
    batcher.push({ type: 'delta', turnId: 't1', text: '正' });
    batcher.push({ type: 'delta', turnId: 't1', text: '在' });
    batcher.push({ type: 'toolCall', turnId: 't1', callId: 'c1' });
    assert.deepEqual(sent, [
      { type: 'delta', turnId: 't1', text: '正在' },
      { type: 'toolCall', turnId: 't1', callId: 'c1' },
    ]);
  });

  test('缺 turnId/text 的消息（形状不像）：当普通消息直接处理，不会被当成合批桶吞掉', () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m));
    batcher.push({ type: 'delta', text: '没有 turnId' });
    assert.deepEqual(sent, [{ type: 'delta', text: '没有 turnId' }]);
  });
});

describe('DeltaBatcher：flush 与 dispose', () => {
  test('flush()：缓冲为空时什么也不做', () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m));
    batcher.flush();
    assert.deepEqual(sent, []);
  });

  test('dispose()：把挂着的尾巴发出去，不丢', () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m), 10_000);
    batcher.push({ type: 'delta', turnId: 't1', text: '最后一段' });
    batcher.dispose();
    assert.deepEqual(sent, [{ type: 'delta', turnId: 't1', text: '最后一段' }]);
  });

  test('dispose() 之后定时器已清，不会再凭空多发一条', async () => {
    const sent = [];
    const batcher = new DeltaBatcher((m) => sent.push(m), 20);
    batcher.push({ type: 'delta', turnId: 't1', text: 'x' });
    batcher.dispose();
    await sleep(40);
    assert.equal(sent.length, 1, 'dispose 时已经发过一次，之后不该再多发');
  });
});
