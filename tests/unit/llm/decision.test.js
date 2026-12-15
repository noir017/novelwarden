/**
 * 决策接口（llm/decision.ts）：请求怎么发、回答怎么读、错怎么报。假 fetch，不连网。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | baseUrl 带不带 `/v1`、`/v1beta`、末尾斜杠 | 都拼成同一个 `/v1beta/decisions` |
 * | 请求体 | 只有 model / input / questions（上游不认多余字段） |
 * | 三种题型的回答 | `noul` 读成 `yes`，`choice` / `score` 带概率 |
 * | 少答一题、答案缺关键数 | 整个判错，不拿半份答案下结论 |
 * | HTTP 400 / 404 | 上游的话原样带出；404 提示地址填到网关的根 |
 * | 取消 | 抛 CancelledError |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

let m;
let real;
let sent;

before(() => {
  m = loadBundle({ decision: './src/core/llm/decision.ts', provider: './src/core/llm/provider.ts' });
  real = globalThis.fetch;
});

after(() => {
  globalThis.fetch = real;
});

/** 记下请求、回一段 JSON。 */
function reply(status, body) {
  globalThis.fetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

const NOUL = { type: 'noul', instructions: '有猫吗？' };

describe('llm/decision · 请求', () => {
  test('baseUrl 的几种写法拼成同一个地址', async () => {
    reply(200, { answers: { q: { type: 'noul', noul: 0.9, confidence: 0.9 } } });
    for (const base of ['http://gw:3000', 'http://gw:3000/', 'http://gw:3000/v1', 'http://gw:3000/v1beta/']) {
      await new m.decision.HttpDecisionModel(base, 'gemini-decision-1', 'k').decide('x', { q: NOUL }, { timeoutMs: 5000 });
      assert.equal(sent.url, 'http://gw:3000/v1beta/decisions', base);
    }
  });

  test('请求体只带 model / input / questions', async () => {
    reply(200, { answers: { q: { type: 'noul', noul: 0.9, confidence: 0.9 } } });
    await new m.decision.HttpDecisionModel('http://gw:3000', 'gemini-decision-1', 'k').decide('一只猫', { q: NOUL }, {
      timeoutMs: 5000,
    });
    assert.deepEqual(sent.body, { model: 'gemini-decision-1', input: '一只猫', questions: { q: NOUL } });
    assert.equal(sent.auth, 'Bearer k');
  });
});

describe('llm/decision · 读回答', () => {
  const read = (answers, keys) => m.decision.readAnswers(JSON.stringify({ answers }), keys, '假模型');

  test('三种题型', () => {
    const out = read(
      {
        cat: { type: 'noul', noul: 0.97, confidence: 0.97 },
        weather: { type: 'choice', choice: 'sunny', confidence: 0.99, probabilities: { sunny: 0.99, rainy: 0.01 } },
        mood: { type: 'score', score: 1.7, confidence: 0.71, legend: { 0: '差' }, probabilities: { 0: 0.02, 1: 0.27, 2: 0.71 } },
      },
      ['cat', 'weather', 'mood']
    );
    assert.deepEqual(out.cat, { type: 'noul', yes: 0.97, confidence: 0.97 });
    assert.equal(out.weather.choice, 'sunny');
    assert.equal(out.weather.probabilities.rainy, 0.01);
    assert.equal(out.mood.score, 1.7);
    assert.equal(out.mood.probabilities['2'], 0.71);
  });

  test('noul 没给 confidence 就自己算', () => {
    assert.equal(read({ q: { type: 'noul', noul: 0.1 } }, ['q']).q.confidence, 0.9);
  });

  test('少答一题、缺关键数、没有 answers：整个判错', () => {
    assert.throws(() => read({ a: { type: 'noul', noul: 0.5 } }, ['a', 'b']), /没有答「b」/);
    assert.throws(() => read({ a: { type: 'noul' } }, ['a']), /没有答「a」/);
    assert.throws(() => read({ a: { type: 'noul', noul: 1.5 } }, ['a']), /没有答「a」/);
    assert.throws(() => m.decision.readAnswers('<html>', ['a'], '假模型'), /没有 answers/);
  });
});

describe('llm/decision · 出错', () => {
  const decide = () =>
    new m.decision.HttpDecisionModel('http://gw:3000', 'nope', 'k').decide('x', { q: NOUL }, { timeoutMs: 5000 });

  test('400：上游的话原样带出', async () => {
    reply(400, { error: { code: 400, message: 'model "nope" is not allowed on this route' } });
    await assert.rejects(decide(), (err) => err.name === 'LlmError' && /HTTP 400.*not allowed/.test(err.message));
  });

  test('404：提示接口地址填到网关的根', async () => {
    reply(404, { error: { message: 'not found' } });
    await assert.rejects(decide(), (err) => err.name === 'LlmError' && /网关的根/.test(err.message));
  });

  test('取消：CancelledError', async () => {
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    const abort = new AbortController();
    const pending = new m.decision.HttpDecisionModel('http://gw:3000', 'm', 'k').decide('x', { q: NOUL }, {
      timeoutMs: 5000,
      signal: abort.signal,
    });
    abort.abort(new m.provider.CancelledError());
    await assert.rejects(pending, (err) => err.name === 'CancelledError');
  });
});
