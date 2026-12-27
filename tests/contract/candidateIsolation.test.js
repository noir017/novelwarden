/**
 * 架构不变式：**候选稿不进写手的上下文**（model/candidate.ts）。
 *
 * 候选稿是还没核准的正文。装配器、单章生成、`brief` 要是读到它，下一章就会照着一份可能被放弃的稿子往下写，盲写的一方也会看到
 * 别人的稿。写手那一侧的那张表同 tests/contract/ledgerIsolation.test.js；磁盘那一侧（列目录、搜索、存档点、Git）由
 * tests/integration/workspace/candidates.test.js 守。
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

/** 候选稿的一切出口：路径 getter、格式、存储、业务与工具模块、常量与称呼。 */
const CANDIDATE_REFS = /candidatesDir|\/candidates?'|\/candidateTarget'|CANDIDATE_[A-Z]|候选稿/;

function listTs(abs) {
  const st = fs.statSync(abs);
  if (st.isFile()) return /\.ts$/.test(abs) ? [abs] : [];
  return fs.readdirSync(abs).flatMap((name) => listTs(path.join(abs, name)));
}

describe('写手那一侧不读候选稿', () => {
  const files = WRITER_SIDE.flatMap((p) => listTs(path.join(ROOT, p)));

  test('写手那一侧的文件都在（目录改名了要同步这张表）', () => {
    for (const p of WRITER_SIDE) {
      assert.ok(fs.existsSync(path.join(ROOT, p)), p);
    }
    assert.ok(files.length > 10, `只找到 ${files.length} 个文件`);
  });

  test('守卫认得出那几种引用', () => {
    for (const line of ["import { x } from '../workspace/candidates';", "from '../model/candidate'", 'project.candidatesDir', '读一份候选稿']) {
      assert.match(line, CANDIDATE_REFS);
    }
  });

  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    test(rel, () => {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      const hits = lines.map((l, i) => (CANDIDATE_REFS.test(l) ? `${i + 1}: ${l.trim()}` : '')).filter(Boolean);
      assert.deepEqual(hits, [], `${rel} 引用了候选稿（model/candidate.ts）`);
    });
  }
});
