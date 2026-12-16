/**
 * 百章实验复盘写进提示词的几条约束：大纲一章一条、终局级事件只发生一次、境界有变化写明；细纲以既成事实为准；
 * 摘要记境界变化与毁掉的东西、每条事实写明主体；正文以定稿事实为准。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const p = loadModule('src/core/context/prompts.ts');
const sp = loadModule('src/core/features/summarizePrompt.ts');

describe('长篇约束 · 提示词', () => {
  test('摘要：境界变化、毁掉的东西都记进连续性事实', () => {
    assert.match(sp.SUMMARY_SYSTEM, /境界、等级或能力在本章有变化/);
    assert.match(sp.SUMMARY_SYSTEM, /已经毁掉的地方、阵法、法宝也要记/);
  });

  // brief 按人名筛事实、按名字做词法检索：写成「他」「那人」就查不到（DOME 抽取时消解代词）。同步那一次调用里一并要求，不加调用。
  test('摘要：每条连续性事实写明主体，不用代词与泛称；定稿核对版一字不差地继承', () => {
    assert.match(sp.SUMMARY_SYSTEM, /每条都写明主体：人写「出场人物」里的姓名，物件、地点、门派写它的名字/);
    assert.match(sp.SUMMARY_SYSTEM, /不要写「他」「她」「那人」「少女」这类代词或泛称/);
    assert.ok(sp.REFINE_SYSTEM.startsWith(sp.SUMMARY_SYSTEM));
  });
});

describe('长篇约束 · 本章边界里的禁用词', () => {
  test('第一次调用：点名不许用的词', () => {
    const c = p.buildOutputContract('write', { banned: ['能量', '神经'] });
    assert.match(c, /- 禁用词：「能量」「神经」一个都不用/);
  });

  test('接着写那一轮：照样点名不许用的词', () => {
    const c = p.buildOutputContract('write', { writeMode: 'continue', written: 700, targetWords: 2000, banned: ['能量'] });
    assert.match(c, /- 禁用词：「能量」一个都不用/);
    assert.match(c, /无缝续写当前章节正文/);
  });

  test('比喻词上限把「如同」也算进去', () => {
    assert.ok(p.ANTI_AI_RULES.some((r) => r.includes('「如同」') && r.includes('全章合计不超过 3 次')));
  });
});
