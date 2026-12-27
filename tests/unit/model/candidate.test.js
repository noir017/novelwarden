/**
 * 候选稿的纯函数（model/candidate.ts）：引用的认法、索引的容错解析、写回能不能写、差异的行号，以及改完放回原来的 BOM 与换行。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const c = loadModule('src/core/model/candidate.ts');

const H = (ch) => ch.repeat(16);
const version = (n, extra = {}) => ({ n, op: 'edit', at: `t${n}`, textHash: H('a'), fileHash: H(String(n)), sha: 'f'.repeat(64), words: 3, ...extra });
const index = (extra = {}) => ({
  v: 1,
  id: 'abc123',
  mode: 'copy',
  createdAt: 't0',
  base: { no: 12, title: '雨夜', relPath: 'chapters/012-雨夜.txt', fileHash: H('b'), textHash: H('c'), sync: 'fresh' },
  state: 'open',
  versions: [version(1), version(2)],
  ...extra,
});
const parse = (obj, id = 'abc123') => c.parseCandidateIndex(JSON.stringify(obj), id);

describe('引用 candidate:编号@版本', () => {
  test('认得的写法：大小写、全角冒号与 ＠、空白', () => {
    for (const raw of ['candidate:abc123@2', ' Candidate：ABC123＠２ ', 'candidate: abc123 @ 2']) {
      assert.deepEqual(c.parseCandidateRef(raw), { id: 'abc123', version: 2 }, raw);
    }
    assert.deepEqual(c.parseCandidateRef('candidate:abc123'), { id: 'abc123' });
  });

  test('认不出的回一句话，不抛；带路径的编号到不了磁盘', () => {
    for (const raw of ['candidate:', 'candidate:abc123@0', 'candidate:abc123@x', 'candidate:../sessions@1', 'candidate:a/b@1', 'candidate:ab@1', 'chapter:1', undefined, 3]) {
      assert.equal(typeof c.parseCandidateRef(raw).error, 'string', String(raw));
    }
    assert.match(c.parseCandidateRef('candidate:abc123@1#梗概').error, /不分小节/);
  });

  test('只认前缀就算候选稿目标：写歪的也由候选稿那一支报错', () => {
    assert.equal(c.isCandidateTarget('candidate:???'), true);
    assert.equal(c.isCandidateTarget('chapter:12'), false);
    assert.equal(c.isCandidateTarget(undefined), false);
  });
});

describe('索引的容错解析', () => {
  test('完好的原样读回；最近一次操作写坏了只当没有', () => {
    const full = index({ applied: { version: 2, at: 't', relPath: 'chapters/012-雨夜.txt', fileHash: H('2'), textHash: H('a') } });
    assert.deepEqual(parse(full), { ok: true, index: full });
    assert.equal(parse({ ...full, last: { op: '乱写' } }).ok, true);
  });

  test('任何一处要紧的坏了都算坏，读得出的部分留在 partial', () => {
    const cases = {
      '版本缺一条': index({ versions: [version(1), { n: 2 }] }),
      '版本号倒着': index({ versions: [version(2), version(1)] }),
      '一版都没有': index({ versions: [] }),
      '原稿指纹没了': index({ base: { ...index().base, fileHash: '' } }),
      '新章却绑着原稿': index({ mode: 'new' }),
      '路径跑到工程外': index({ base: { ...index().base, relPath: '../外面/012.txt' } }),
      '编号对不上': index({ id: 'zzz999' }),
      '写回记录坏了': index({ applied: { version: 2 } }),
    };
    for (const [name, obj] of Object.entries(cases)) {
      const r = parse(obj);
      assert.equal(r.ok, false, name);
      assert.ok(r.reason, name);
    }
    assert.equal(parse(cases['版本缺一条']).partial.versions.length, 1);
    assert.equal(parse(cases['版本缺一条']).partial.base.no, 12);
    assert.equal(c.parseCandidateIndex('{ 半截', 'abc123').ok, false);
    assert.equal(c.parseCandidateIndex('[]', 'abc123').ok, false);
  });
});

describe('写回只看正文此刻是什么', () => {
  const v2 = version(2);
  test('已有的章：基线照写、已是这一版不写、其余冲突', () => {
    assert.equal(c.applyVerdict(index(), v2, H('b')), 'write');
    assert.equal(c.applyVerdict(index(), v2, H('2')), 'already');
    assert.match(c.applyVerdict(index(), v2, H('9')).conflict, /之后改过/);
    assert.match(c.applyVerdict(index(), v2, undefined).conflict, /不在了/);
  });

  test('写回之后被撤销：有回执也照样能再写', () => {
    const applied = { version: 2, at: 't', relPath: 'x', fileHash: H('2'), textHash: H('a') };
    assert.equal(c.applyVerdict(index({ applied }), v2, H('b')), 'write');
    assert.equal(c.candidateStatus(index({ applied }), c.originState(index({ applied }), H('2'))), 'applied');
    assert.equal(c.candidateStatus(index({ applied }), c.originState(index({ applied }), H('b'))), 'open');
  });

  test('写回的是旧版、之后又出了新版：不算已写回，再写是冲突；正文还是原稿时排在前面', () => {
    const applied = { version: 1, at: 't', relPath: 'x', fileHash: H('1'), textHash: H('a') };
    const later = index({ applied });
    assert.equal(c.originState(later, H('1')), 'earlier');
    assert.equal(c.candidateStatus(later, 'earlier'), 'open');
    assert.match(c.applyVerdict(later, v2, H('1')).conflict, /现在是写回的第 1 版/);
    const untouched = index({ applied: { ...applied, fileHash: H('b') } });
    assert.equal(c.originState(untouched, H('b')), 'same');
    assert.equal(c.applyVerdict(untouched, v2, H('b')), 'write');
  });

  test('新章：还没有就写，已经有了就冲突（空文件也算有）', () => {
    const base = { no: 13, title: '', relPath: 'chapters/013.txt', fileHash: c.CANDIDATE_ABSENT };
    assert.equal(c.applyVerdict(index({ mode: 'new', base }), v2, undefined), 'write');
    assert.match(c.applyVerdict(index({ mode: 'new', base }), v2, H('e')).conflict, /已经被创建/);
  });
});

describe('差异', () => {
  test('改前改后行号、字数比例、专名', () => {
    const before = '第一段。\n\n林默走了过去。\n第四段。\n';
    const after = '第一段。\n\n新加的一段。\n林默走过去。\n第四段。\n';
    const d = c.diffTexts(before, after, ['林默', '沈青']);
    assert.equal(d.hunks.length, 1);
    assert.deepEqual(d.hunks[0].before, [3, 3]);
    assert.deepEqual(d.hunks[0].after, [3, 4]);
    assert.ok(d.ratio > 0 && d.ratio < 1);
    assert.deepEqual(c.diffTexts('他走了。', '沈青走了。', ['林默', '沈青']).names, ['沈青']);
  });

  test('后面一处的改后行号跟着前面的增删走', () => {
    const d = c.diffTexts('甲\n乙\n丙\n丁\n', '甲\n加\n加\n乙\n丙\n戊\n', []);
    assert.deepEqual(d.hunks.map((h) => [h.before, h.after]), [[[2, 2], [2, 3]], [[4, 4], [6, 6]]]);
  });

  test('空基线不报比例', () => {
    assert.equal('ratio' in c.diffTexts('', '新写的一章。', []), false);
  });

  test('只变了 BOM、换行、首尾空白也说得出来', () => {
    assert.deepEqual(c.diffTexts('\uFEFF甲\r\n乙\r\n', '甲\n乙\n', []).shape, ['少了 BOM', '换行符从 CRLF 变成 LF']);
    assert.deepEqual(c.diffTexts('甲\n乙\n', '\n甲\n乙', []).shape, ['开头的空白变了', '末尾的空白变了']);
  });
});

describe('保真：没动的地方一个字节都不变', () => {
  const edit = (raw, from, to) => c.keepShape(raw, c.toLf(raw).replace(from, to));

  test('BOM、CRLF、首尾空白原样', () => {
    assert.equal(edit('\uFEFF\r\n　甲走了过去。\r\n\r\n乙。\r\n\r\n', '走了过去', '走过去'), '\uFEFF\r\n　甲走过去。\r\n\r\n乙。\r\n\r\n');
  });

  test('混用换行的稿子不被抹平，新写的换行照用得多的那一种', () => {
    assert.equal(edit('甲\r\n乙\n丙\r\n丁\r\n', '丙', '丙一\n丙二'), '甲\r\n乙\n丙一\r\n丙二\r\n丁\r\n');
  });

  test('改动跨过换行：删掉的换行连同它的 \\r 一起走', () => {
    assert.equal(edit('甲\r\n乙\r\n丙\r\n', '乙\n', ''), '甲\r\n丙\r\n');
    assert.equal(edit('甲\r\n乙\r\n', '甲\n乙', '甲乙'), '甲乙\r\n');
  });

  test('随机改动：放回去再归一，与直接在 LF 上改的一样', () => {
    // 固定种子的线性同余，跑出来的例子每次都一样。
    let seed = 20261227;
    const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const pick = () => ['甲', '乙', '丙。', '\n', '\r\n', '　'][rnd(6)];
    for (let i = 0; i < 300; i++) {
      const raw = (rnd(2) ? '\uFEFF' : '') + Array.from({ length: rnd(14) }, pick).join('');
      const lf = c.toLf(raw);
      const at = rnd(lf.length + 1);
      const next = lf.slice(0, at) + ['', '丁\n', '戊'][rnd(3)] + lf.slice(at + rnd(4));
      const out = c.keepShape(raw, next);
      assert.equal(c.toLf(out), next, JSON.stringify({ raw, next, out }));
      assert.equal(c.keepShape(raw, lf), raw, JSON.stringify(raw));
    }
  });

  test('整份新写的照原稿的 BOM 与换行收尾', () => {
    assert.equal(c.dressLike('甲\n乙\n', '\uFEFF旧\r\n稿\r\n'), '\uFEFF甲\r\n乙\r\n');
    assert.equal(c.dressLike('甲\n乙\n', ''), '甲\n乙\n');
  });
});
