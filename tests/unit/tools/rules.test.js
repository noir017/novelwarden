/**
 * 「一类信息只写一处」（`tools/novel/rules.ts`）：catalog 与 MCP instructions 共用的五行。
 * 只用对象名说话：不出现元数据目录、路径，「卷」只以「分卷」出现（与 tests/contract/toolText.test.js 同一个口径）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const { SINGLE_SOURCE_RULES } = loadModule('src/core/tools/novel/rules.ts');

test('五行，一行一条，不带列表记号', () => {
  assert.equal(SINGLE_SOURCE_RULES.length, 5);
  for (const line of SINGLE_SOURCE_RULES) {
    assert.ok(line.trim() === line && line.length > 0, line);
    assert.ok(!line.includes('\n'), line);
    assert.ok(!/^[-*•]/.test(line), line);
  }
});

test('不出现元数据目录与路径', () => {
  for (const line of SINGLE_SOURCE_RULES) {
    assert.doesNotMatch(line, /\.novel(warden|forge)?\b|summaries\/|characters\/|lore\/|threads\/|chapters\//, line);
  }
});

test('「卷」只以「分卷」出现', () => {
  for (const line of SINGLE_SOURCE_RULES) {
    assert.doesNotMatch(line, /(^|[^入试答画书分])卷(?![入])/, line);
  }
});

test('十类对象里该点名的都点到了', () => {
  const text = SINGLE_SOURCE_RULES.join('\n');
  for (const name of ['config', 'style', 'review', 'premise', 'character:', 'lore:', 'thread:', 'plot:N', 'global', 'chapter:N', 'sync']) {
    assert.ok(text.includes(name), name);
  }
});
