/**
 * 架构不变式：**章节履历不进写手的上下文**（model/ledgerFile.ts）。
 *
 * 履历记的是外部工具对一章做过什么（AI 率、改写参数、高疑似段的引文）。写手那一侧照着它写，就会对着检测器的打分去改字，
 * 或者把引文当成正文的一部分。写手那一侧 = 装配器（`src/core/context/`）、单章生成与写作体检（`src/core/generation/`）、
 * `brief` 工具、写作体检的禁用词——同 tests/contract/reviewIsolation.test.js 那一张表。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT } = require('../helpers/load');

const WRITER_SIDE = [
  'src/core/context',
  'src/core/generation',
  'src/core/tools/novel/brief.ts',
  'src/core/model/manuscriptCheck.ts',
  'src/core/views/checkTerms.ts',
];

/** 履历的一切出口：路径 getter、格式模块、读写模块、常量与称呼。 */
const LEDGER_REFS = /ledgerDir|ledgerMirrorOf|ledgerFile|views\/ledger|features\/ledger|LEDGER_[A-Z]|章节履历/;

function listTs(abs) {
  const st = fs.statSync(abs);
  if (st.isFile()) return /\.ts$/.test(abs) ? [abs] : [];
  return fs.readdirSync(abs).flatMap((name) => listTs(path.join(abs, name)));
}

describe('写手那一侧不读章节履历', () => {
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
      const hits = lines.map((l, i) => (LEDGER_REFS.test(l) ? `${i + 1}: ${l.trim()}` : '')).filter(Boolean);
      assert.deepEqual(hits, [], `${rel} 引用了章节履历（model/ledgerFile.ts）`);
    });
  }
});
