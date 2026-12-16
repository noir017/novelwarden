/**
 * 词法检索（model/lexSearch.ts）：BM25 + 汉字二元切分，`brief` 的设定兜底与「更早·相关」事实用它。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 汉字按相邻两字切二元，「的」与句末语气词当断开处，虚词二元不进索引，字母数字一段一个词 | 不用词典也认得生造的人名地名；不出「昭的」这种跨词二元 |
 * | 讲同一件事的排最前；只撞上一个二元、只同提了主角的不算 | 兜底不能把巧合当相关 |
 * | 同输入同输出，同分按文档顺序；exclude 的不参与 | 简报要确定、可复现 |
 * | 命中的说法把相邻二元连回原文 | 简报里写得出「为什么相关」 |
 * | 空文档、空查询、undefined 不崩 | 第 1 条 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const lx = loadModule('src/core/model/lexSearch.ts');

describe('切分', () => {
  test('汉字切二元；一个字的汉字段整字算；字母数字一段一个词、转小写', () => {
    assert.deepEqual(lx.lexTerms('祠堂枯井'), ['祠堂', '堂枯', '枯井']);
    assert.deepEqual(lx.lexTerms('火，ABC-12'), ['火', 'abc', '12']);
    assert.deepEqual(lx.lexTerms('ＡＢ全角'), ['ab', '全角']);
  });

  test('「的」与句末语气词当断开处；虚词二元不进', () => {
    assert.deepEqual(lx.lexTerms('林昭的令牌'), ['林昭', '令牌']);
    assert.deepEqual(lx.lexTerms('他已经知道了'), ['他已', '经知', '道了']);
    assert.deepEqual(lx.lexTerms('走吧'), ['走']);
  });

  test('扩展区汉字按码点切，不切坏代理对', () => {
    assert.deepEqual(lx.lexTerms('𠀀𠀁好'), ['𠀀𠀁', '𠀁好']);
  });
});

describe('BM25 排名', () => {
  const docs = [
    { id: 'a', text: '林昭在镇上买了馒头' },
    { id: 'b', text: '祠堂枯井底下通着暗河，林昭不知道' },
    { id: 'c', text: '老周的右手少了两根手指，是大火那夜被横梁砸的' },
    { id: 'd', text: '林昭夜里睡不着' },
    { id: 'e', text: '镇上七年前起过火' },
  ];
  const index = lx.createLexIndex(docs);
  const query = '林昭跟着老周下到祠堂枯井，追问大火那夜的事';

  test('讲同一件事的排前；只同提主角、只撞一个二元的不算', () => {
    const hits = index.search(query, { minTerms: 2 });
    assert.deepEqual(
      hits.map((h) => h.id),
      ['c', 'b']
    );
    assert.equal(index.size, 5);
  });

  test('命中的词与说法：相邻二元连回原文', () => {
    const [c, b] = index.search(query, { minTerms: 2 });
    assert.ok(c.matched.includes('老周') && c.matched.includes('大火'), c.matched.join(','));
    assert.deepEqual(b.phrases, ['林昭', '祠堂枯井']);
    assert.ok(c.phrases.includes('大火那夜'), c.phrases.join(','));
    const long = lx.createLexIndex([{ id: 'k', text: '七年前大火那夜' }, { id: 'm', text: '药铺' }]).search('七年前大火那夜的事，大火那夜');
    assert.deepEqual(long[0].phrases, ['七年前大火那夜'], '被更长一段包住的不单列');
  });

  test('limit、exclude；同输入同输出，同分按文档顺序', () => {
    assert.deepEqual(index.search(query, { minTerms: 2, limit: 1 }).map((h) => h.id), ['c']);
    assert.deepEqual(index.search(query, { minTerms: 2, exclude: new Set(['c']) }).map((h) => h.id), ['b']);
    assert.deepEqual(index.search(query, { minTerms: 2 }), lx.createLexIndex(docs).search(query, { minTerms: 2 }));
    const twins = lx.createLexIndex([
      { id: 'x', text: '青石板压着井口' },
      { id: 'y', text: '青石板压着井口' },
      { id: 'u', text: '药铺掌柜姓孙' },
      { id: 'v', text: '渡口夜里不开船' },
    ]);
    assert.deepEqual(twins.search('青石板').map((h) => h.id), ['x', 'y']);
  });

  test('超过一半文档都有的词照样计分、但不算「有区分度」的命中', () => {
    const few = lx.createLexIndex([
      { id: 'p', text: '青石板压着井口' },
      { id: 'q', text: '青石板铺的路' },
      { id: 'r', text: '药铺掌柜姓孙' },
    ]);
    assert.deepEqual(few.search('青石板').map((h) => h.id), []);
    assert.deepEqual(few.search('青石板井口').map((h) => h.id), ['p']);
  });

  test('空文档、空查询、undefined 不崩', () => {
    assert.deepEqual(lx.createLexIndex([]).search(query), []);
    assert.deepEqual(index.search(''), []);
    assert.deepEqual(index.search(undefined), []);
    assert.deepEqual(lx.createLexIndex([{ id: 'z', text: undefined }]).search(query), []);
    assert.deepEqual(lx.lexTerms(undefined), []);
  });
});
