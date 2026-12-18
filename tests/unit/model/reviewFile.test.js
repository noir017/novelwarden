/**
 * 审核指南的格式（`model/reviewFile.ts`）：两节、模板、填写状态。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const R = loadModule('src/core/model/reviewFile.ts');

test('两节按标准顺序：逻辑审核、语感审核', () => {
  assert.deepEqual([...R.REVIEW_SECTION_KEYS], ['逻辑审核', '语感审核']);
  assert.equal(R.REVIEW_FILE_NAME, 'review.md');
  assert.equal(R.REVIEW_DOC_LABEL, '审核指南');
});

test('模板：两节都在、都是占位，状态是「还是空模板」', () => {
  const heads = R.REVIEW_TEMPLATE.split('\n').filter((l) => /^##\s/.test(l));
  assert.deepEqual(heads, ['## 逻辑审核', '## 语感审核']);
  assert.equal(R.reviewState(R.REVIEW_TEMPLATE), 'template');
});

test('reviewState：不在 / 空 / 只有说明 / 至少一节有字', () => {
  assert.equal(R.reviewState(undefined), 'missing');
  assert.equal(R.reviewState(''), 'template');
  assert.equal(R.reviewState('# 审核指南\n\n> 说明不算\n\n随手一句也不算\n'), 'template');
  assert.equal(R.reviewState('## 语感审核\n\n- 别写宛如\n'), 'written');
  assert.equal(R.reviewState('## 逻辑审核：\n\n### 时间线\n\n- 第 7 章伤还没好\n\n## 语感审核\n\n（待补充）\n'), 'written');
  assert.equal(R.reviewState('## 作者自加\n\n- 不是原生两节\n\n## 逻辑审核\n\n(待补充)\n'), 'template');
});
