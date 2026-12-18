/**
 * 架构不变式：**写审隔离**——审核指南 `.novelwarden/review.md`（model/reviewFile.ts）只给审核 agent 看，写手那一侧一个字都不读。
 *
 * 写手那一侧 = 装配器（`src/core/context/`：三套配方、写前简报的装配）、单章生成与写作体检（`src/core/generation/`）、
 * `brief` 工具本身、写作体检的禁用词（`model/manuscriptCheck.ts`、`views/checkTerms.ts`）。这些文件里出现审核指南的
 * 路径、模板、小节表或称呼，就是有人把它接进了写手的上下文（反例会被模仿，踩坑清单会被拿来对答案）。
 *
 * 运行时的那一半（brief 输出、禁用词表里真的没有审核指南的字）在 tests/integration/tools/reviewGuide.test.js。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../helpers/load');

/** 写手那一侧：目录整棵、单文件各自列。 */
const WRITER_SIDE = [
  'src/core/context',
  'src/core/generation',
  'src/core/tools/novel/brief.ts',
  'src/core/model/manuscriptCheck.ts',
  'src/core/views/checkTerms.ts',
];

/** 审核指南的一切出口：路径 getter、格式模块、常量、文件名、状态与称呼。 */
const REVIEW_REFS = /reviewPath|reviewFile|reviewGuide|REVIEW_(?:TEMPLATE|SECTION_KEYS|FILE_NAME|DOC_LABEL)|review\.md|审核指南|逻辑审核|语感审核/;

function listTs(abs) {
  const st = fs.statSync(abs);
  if (st.isFile()) return /\.ts$/.test(abs) ? [abs] : [];
  return fs.readdirSync(abs).flatMap((name) => listTs(path.join(abs, name)));
}

describe('写审隔离：写手那一侧不读审核指南', () => {
  const files = WRITER_SIDE.flatMap((p) => listTs(path.join(ROOT, p)));

  test('写手那一侧的文件都在（目录改名了要同步这张表）', () => {
    for (const p of WRITER_SIDE) {
      assert.ok(fs.existsSync(path.join(ROOT, p)), p);
    }
    assert.ok(files.length > 10, `只找到 ${files.length} 个文件`);
  });

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    test(rel, () => {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      const hits = lines.map((l, i) => (REVIEW_REFS.test(l) ? `${i + 1}: ${l.trim()}` : '')).filter(Boolean);
      assert.deepEqual(hits, [], `${rel} 引用了审核指南（写审隔离，model/reviewFile.ts）`);
    });
  }
});
