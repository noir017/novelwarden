/**
 * 分段的全文大纲（model/globalSummary.ts）：区间头的认法、旧版兼容与「第 N 章之前」的防剧透切片。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 区间头认 `–—-~至`、带名字、单章；起止颠倒按小的在前；三级标题与认不出的二级标题不算区间头 | 作者手写的写法五花八门（第 1 条） |
 * | 区间段之外的文字（老「主线进展」、作者加的小节）合成旧版原样保留，占位当没有 | 一个字不丢 |
 * | 切第 N 章只带 `to < N` 的段；跨过或晚于 N 的跳过；覆盖判断给中景用 | 重写前面的章不剧透 |
 * | 旧版：有区间段时覆盖到第一段之前；没有时看 manifest，`through < N` 才带，未知照带 | 兼容老文件、不静默截断 |
 * | 追加一段接在末尾、占位换掉；阶段输出去掉模型加的标题 | 增量更新只追加不改写 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let g;
before(() => {
  g = loadModule('src/core/model/globalSummary.ts');
});

const SEGMENTED = [
  '## 第 1–20 章 · 初入宗门',
  '',
  '林昭入青云宗。',
  '',
  '### 补记',
  '',
  '外门考核。',
  '',
  '## 第 21-35 章',
  '',
  '林昭下山查旧案。',
  '',
  '## 第 36 至 50 章',
  '',
  '旧案真相大白。',
].join('\n');

describe('区间头', () => {
  test('认各种连接号、带名字、单章；起止颠倒按小的在前', () => {
    assert.deepEqual(g.parseRangeHeading('## 第 1–20 章 · 初入宗门'), { from: 1, to: 20, title: '初入宗门' });
    assert.deepEqual(g.parseRangeHeading('## 第1-20章'), { from: 1, to: 20 });
    assert.deepEqual(g.parseRangeHeading('## 第 3 ~ 第 9 章'), { from: 3, to: 9 });
    assert.deepEqual(g.parseRangeHeading('## 第 5 章'), { from: 5, to: 5 });
    assert.deepEqual(g.parseRangeHeading('## 第 20—1 章'), { from: 1, to: 20 });
  });

  test('三级标题、别的二级标题、0 章都不算', () => {
    assert.equal(g.parseRangeHeading('### 第 1–20 章'), undefined);
    assert.equal(g.parseRangeHeading('## 主线进展'), undefined);
    assert.equal(g.parseRangeHeading('## 第 0 章'), undefined);
  });

  test('格式化：单章不写区间，名字跟在 · 后面', () => {
    assert.equal(g.formatRangeHeading(1, 20, '卷一'), '## 第 1–20 章 · 卷一');
    assert.equal(g.formatRangeHeading(7, 7), '## 第 7 章');
  });
});

describe('parseGlobalSummary', () => {
  test('区间段按出现顺序切开，段内三级标题留在段里', () => {
    const doc = g.parseGlobalSummary(SEGMENTED);
    assert.deepEqual(
      doc.segments.map((s) => [s.from, s.to, s.title]),
      [
        [1, 20, '初入宗门'],
        [21, 35, undefined],
        [36, 50, undefined],
      ]
    );
    assert.equal(doc.segments[0].text, '林昭入青云宗。\n\n### 补记\n\n外门考核。');
    assert.equal(doc.legacy, '');
  });

  test('老文件（单段主线进展）整份是旧版；作者另加的二级标题也归旧版', () => {
    const doc = g.parseGlobalSummary('## 主线进展\n\n林昭入宗，下山查案。\n\n## 第 21–30 章\n\n新的一段。\n\n## 备注\n\n别删。');
    assert.equal(doc.segments.length, 1);
    assert.ok(doc.legacy.includes('林昭入宗') && doc.legacy.includes('## 备注') && doc.legacy.includes('别删'), doc.legacy);
  });

  test('只有占位（尚未生成）当没有', () => {
    const doc = g.parseGlobalSummary('## 主线进展\n\n（尚未生成。写完若干章后运行命令「Novel: 重建全文大纲」。）');
    assert.deepEqual(doc, { segments: [], legacy: '' });
  });
});

describe('sliceGlobalSummary：只带第 N 章之前已完结的段', () => {
  test('N 落在中间一段里：只带前一段，跨过的与之后的跳过；覆盖判断只认带上的段', () => {
    const s = g.sliceGlobalSummary(g.parseGlobalSummary(SEGMENTED), 30);
    assert.deepEqual(s.segments.map((x) => x.to), [20]);
    assert.deepEqual(s.skipped.map((x) => [x.from, x.to]), [
      [21, 35],
      [36, 50],
    ]);
    assert.ok(s.covers(1) && s.covers(20));
    assert.ok(!s.covers(21) && !s.covers(29));
  });

  test('N 正好是段尾的下一章：那一段带上（to < N）；N 等于段尾不带', () => {
    const doc = g.parseGlobalSummary(SEGMENTED);
    assert.deepEqual(g.sliceGlobalSummary(doc, 36).segments.map((x) => x.to), [20, 35]);
    assert.deepEqual(g.sliceGlobalSummary(doc, 35).segments.map((x) => x.to), [20]);
  });

  test('全书讨论（N 是无穷大）全带', () => {
    assert.equal(g.sliceGlobalSummary(g.parseGlobalSummary(SEGMENTED), Infinity).segments.length, 3);
  });

  test('旧版没有区间段：manifest 覆盖到的章早于 N 才带，否则跳过并标出', () => {
    const doc = g.parseGlobalSummary('## 主线进展\n\n林昭入宗，下山查案。');
    const early = g.sliceGlobalSummary(doc, 31, 30);
    assert.ok(early.legacy.includes('林昭入宗') && !early.legacySkipped && early.legacyThrough === 30);
    assert.ok(early.covers(30) && !early.covers(31));
    const rewrite = g.sliceGlobalSummary(doc, 12, 30);
    assert.equal(rewrite.legacy, '');
    assert.equal(rewrite.legacySkipped, true);
    assert.ok(!rewrite.covers(5));
  });

  test('旧版覆盖未知（manifest 没记）：照带，覆盖判断不算它', () => {
    const s = g.sliceGlobalSummary(g.parseGlobalSummary('## 主线进展\n\n手写的大纲。'), 12, undefined);
    assert.ok(s.legacy.includes('手写的大纲') && s.legacyThrough === undefined && !s.legacySkipped);
    assert.ok(!s.covers(1));
  });

  test('旧版 + 区间段：旧版覆盖到第一段之前那一章', () => {
    const doc = g.parseGlobalSummary('## 主线进展\n\n前二十章。\n\n## 第 21–30 章\n\n后十章。');
    assert.equal(g.legacyThrough(doc, 99), 20);
    assert.equal(g.globalCoverage(doc, 99), 30);
    const s = g.sliceGlobalSummary(doc, 25, 99);
    assert.ok(s.legacy.includes('前二十章') && s.segments.length === 0 && s.covers(20) && !s.covers(21));
  });
});

describe('覆盖、追加与阶段输出', () => {
  test('globalCoverage：区间段取最大 to；只有旧版取 manifest；什么都没有是 0', () => {
    assert.equal(g.globalCoverage(g.parseGlobalSummary(SEGMENTED), 5), 50);
    assert.equal(g.globalCoverage(g.parseGlobalSummary('## 主线进展\n\n老的。'), 12), 12);
    assert.equal(g.globalCoverage(g.parseGlobalSummary(''), 12), 0);
  });

  test('appendGlobalSegment：接在末尾，已有的一个字不动；只有占位时换掉', () => {
    const next = g.appendGlobalSegment(SEGMENTED, { from: 51, to: 60, text: '新的一段。' });
    assert.ok(next.startsWith(SEGMENTED) && next.endsWith('## 第 51–60 章\n\n新的一段。'), next);
    const fresh = g.appendGlobalSegment('## 主线进展\n\n（尚未生成。）', { from: 1, to: 15, text: '第一段。' });
    assert.equal(fresh, '## 第 1–15 章\n\n第一段。');
  });

  test('appendGlobalSegment：补中间的缺口插在后面那段前面，已有的一个字不动', () => {
    const body = `前言。\n\n${SEGMENTED.replace('## 第 1–20 章', '## 第 11–20 章')}`;
    const next = g.appendGlobalSegment(body, { from: 1, to: 10, text: '补的。' });
    assert.equal(next, body.replace('## 第 11–20 章', '## 第 1–10 章\n\n补的。\n\n## 第 11–20 章'));
  });

  test('globalCovers：看有没有段盖着，中间缺的不算；旧版盖到第一段之前，覆盖未知不算', () => {
    const doc = g.parseGlobalSummary('## 第 4–6 章\n\n甲\n\n## 第 10 章\n\n乙');
    assert.deepEqual([3, 4, 6, 7, 10, 11].filter(g.globalCovers(doc, 99)), [4, 6, 10]);
    const legacy = g.parseGlobalSummary('## 主线进展\n\n老的。\n\n## 第 4–6 章\n\n甲');
    assert.deepEqual([1, 3, 6, 7].filter(g.globalCovers(legacy, 99)), [1, 3, 6]);
    assert.equal(g.globalCovers(g.parseGlobalSummary('## 主线进展\n\n老的。'), undefined)(1), false);
  });

  test('cleanStageText：去掉模型自己加的开头标题', () => {
    assert.equal(g.cleanStageText('### 主线进展\n\n林昭入宗。'), '林昭入宗。');
    assert.equal(g.cleanStageText('## 第 1–15 章\n### 主线进展\n林昭入宗。\n### 别的\n留着'), '林昭入宗。\n### 别的\n留着');
  });

  test('落后提示阈值是 15 章', () => {
    assert.equal(g.GLOBAL_LAG_HINT, 15);
  });
});
