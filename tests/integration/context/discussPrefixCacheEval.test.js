/**
 * D1 · 讨论页前缀缓存离线对照实验的契约与可复跑验证：
 *   - 重放同主题（A1/B1）、跨角色追问（A2/B2）、紧预算滑窗（B3）固定合成场景；
 *   - 校验三组比较臂输入内容完全一致、生产消息顺序未变、外部调用为零；
 *   - 校验连续两次运行结果逐字段一致，无临时目录残留；
 *   - 校验服务商缓存用量、费用与质量评分等未知项保持 null / 留空。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const {
  ARMS,
  runDiscussPrefixCacheEval,
  renderMarkdownReport,
} = require('../../../scripts/eval-discuss-prefix-cache');

describe('D1 讨论页前缀缓存离线对照实验', () => {
  test('重放三类固定合成场景：输入内容一致、外部调用为零、未知项留空且可复跑', async () => {
    const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('nw-discuss-cache-eval-')));

    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetchCalls++;
      throw new Error('离线对照实验禁止外部网络调用');
    };

    let run1;
    let run2;
    try {
      run1 = await runDiscussPrefixCacheEval();
      run2 = await runDiscussPrefixCacheEval();
    } finally {
      globalThis.fetch = origFetch;
    }

    assert.equal(fetchCalls, 0);
    assert.equal(run1.externalCalls, 0);
    assert.equal(run1.productionMessageOrderUnchanged, true);
    assert.equal(run1.productionModelConfigUnchanged, true);
    assert.equal(run1.allParityOk, true);

    // 两次运行结果完全一致（可复跑）
    assert.deepEqual(run1, run2);

    // 覆盖三类场景：同主题、跨角色追问、紧预算滑窗
    const categories = new Set(run1.scenarios.map((s) => s.category));
    assert.deepEqual(categories, new Set(['steady_topic', 'cross_character', 'tight_budget_window']));

    const byId = new Map(run1.scenarios.map((s) => [s.id, s]));
    for (const id of ['A1', 'A2', 'B1', 'B2', 'B3']) {
      const sc = byId.get(id);
      assert.ok(sc, `缺少场景 ${id}`);
      assert.equal(sc.parityOk, true, `${id} 输入内容一致性校验应通过`);
      assert.deepEqual(sc.arms.map((a) => a.arm), ARMS);
      for (const arm of sc.arms) {
        assert.ok(arm.totalInputTokensEst > 0);
        assert.ok(arm.reusableInputTokensEst > 0);
        // 未知项（服务商返回缓存用量、费用、质量评分）一律保持 null
        assert.equal(arm.providerUsage.inputTokens, null);
        assert.equal(arm.providerUsage.cachedInputTokens, null);
        assert.equal(arm.providerUsage.cacheCreationInputTokens, null);
        assert.equal(arm.providerUsage.outputTokens, null);
        assert.equal(arm.cost.currency, null);
        assert.equal(arm.cost.totalCost, null);
        assert.equal(arm.quality.overallScore, null);
        assert.equal(arm.quality.constraintAdherence, null);
      }
    }

    // 跨角色追问（A2 / B2）：动态触发生效，且 split 消息边界稳定前缀显著高于 naive
    for (const id of ['A2', 'B2']) {
      const sc = byId.get(id);
      assert.ok(sc.totalDynamicTriggerTurns > 0, `${id} 应触发动态角色/设定`);
      const naive = sc.arms.find((a) => a.arm === 'naive');
      const split = sc.arms.find((a) => a.arm === 'split');
      assert.ok(
        split.msgBoundaryStablePrefixTokens > naive.msgBoundaryStablePrefixTokens,
        `${id} split 稳定前缀应高于 naive`
      );
    }

    // 紧预算滑窗（B3）：确实触发历史滑窗挤出
    const b3 = byId.get('B3');
    assert.ok(b3.maxDroppedHistoryTurns > 0, 'B3 紧预算场景应触发历史滑窗挤出');

    // Markdown 结果模板：服务商缓存用量、费用、质量评分三列均留空
    const md = renderMarkdownReport(run1);
    const dataRows = md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| 场景 ') && !l.startsWith('|---'));
    assert.equal(dataRows.length, run1.scenarios.length * ARMS.length);
    for (const row of dataRows) {
      const cells = row.split('|').slice(1, -1).map((c) => c.trim());
      assert.equal(cells.length, 8);
      assert.equal(cells[5], '', '服务商返回缓存用量列应留空');
      assert.equal(cells[6], '', '费用列应留空');
      assert.equal(cells[7], '', '质量评分列应留空');
    }

    // 临时合成工程目录已全部清理
    const tmpAfter = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('nw-discuss-cache-eval-'));
    const leaked = tmpAfter.filter((n) => !tmpBefore.has(n));
    assert.deepEqual(leaked, [], `不应残留临时目录：${leaked.join(', ')}`);
  });
});
