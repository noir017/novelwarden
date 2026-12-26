/**
 * 可替换的 token 计数器：注册/切换、`prepare` 抛错时不带崩、实测用量那一句日志。
 * 迁自 scripts/smoke.js 的 `== tokenCounter.ts · 可替换实现 ==` 一节。
 *
 * 这一节改的是模块级单例，用例之间有先后依赖——node:test 同文件内默认串行执行，
 * 顺序与迁移前一致。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

describe('tokenCounter.ts · 可替换实现', () => {
  let tc;
  /** 切换计数器之前，默认实现对同一段文本给出的结果，供「切回来」时比对。 */
  let before默认;

  before(() => {
    tc = loadModule('src/core/context/tokenCounter.ts');
  });

  describe('默认实现', () => {
    test('默认计数器是启发式的', () => {
      assert.equal(tc.activeTokenCounter().id, 'heuristic');
    });

    test('默认计数器自述为估算', () => {
      assert.equal(tc.activeTokenCounter().accuracy, 'estimate');
    });

    test('注册表里有默认实现', () => {
      assert.ok(tc.listTokenCounters().some((c) => c.id === 'heuristic'));
    });
  });

  describe('注册与切换', () => {
    let prepared = 0;

    before(() => {
      before默认 = tc.countTokens('雨下了三天');
      // 注册一个「一个字符一个 token」的假计数器，验证切换真的生效。
      tc.registerTokenCounter({
        id: 'test-exact',
        label: '测试用',
        accuracy: 'exact',
        prepare: async () => { prepared++; },
        count: (t) => t.length,
        charsFor: (n) => n,
      });
    });

    test('注册后出现在列表里', () => {
      assert.ok(tc.listTokenCounters().some((c) => c.id === 'test-exact'));
    });

    test('切换成功', async () => {
      assert.equal(await tc.useTokenCounter('test-exact'), true);
    });

    test('prepare 被调用一次', () => {
      assert.equal(prepared, 1);
    });

    test('切换后计数走新实现', () => {
      assert.equal(tc.countTokens('雨下了三天'), 5);
    });

    test('切换后反推字符数也走新实现', () => {
      assert.equal(tc.charsForTokens(100), 100);
    });

    test('新旧实现给出不同结果（确实切了）', () => {
      assert.notEqual(before默认, tc.countTokens('雨下了三天'));
    });
  });

  describe('计数器坏掉不能让写作流程停下', () => {
    before(() => {
      tc.registerTokenCounter({
        id: 'test-broken',
        label: '坏的',
        accuracy: 'exact',
        prepare: async () => { throw new Error('加载失败'); },
        count: () => 0,
        charsFor: () => 0,
      });
    });

    test('prepare 抛错时切换失败而非抛出', async () => {
      assert.equal(await tc.useTokenCounter('test-broken'), false);
    });

    test('切换失败后仍用原计数器', () => {
      assert.equal(tc.activeTokenCounter().id, 'test-exact');
    });

    test('未注册的 id 返回 false', async () => {
      assert.equal(await tc.useTokenCounter('不存在'), false);
    });
  });

  describe('reset', () => {
    before(() => {
      tc.resetTokenCounter();
    });

    test('reset 回到默认实现', () => {
      assert.equal(tc.activeTokenCounter().id, 'heuristic');
    });

    test('reset 后计数恢复', () => {
      assert.equal(tc.countTokens('雨下了三天'), before默认);
    });
  });

  describe('估算与实测的偏差（日志里那一句）', () => {
    test('describeUsage 报出实测与偏差', () => {
      const note = tc.describeUsage(1200, { inputTokens: 1000, outputTokens: 500 });
      assert.ok(note.includes('实测 1000') && note.includes('+20%'), note);
    });

    test('没有用量时 describeUsage 为空', () => {
      assert.equal(tc.describeUsage(1200, {}), undefined);
    });
  });
});
