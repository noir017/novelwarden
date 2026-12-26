/**
 * `search` 拿全结果：计数（`count`）、翻页（`offset`）、批注与敏感词表两种点名才搜的种类。
 *
 * 查改名有没有漏网时，一个人名在一章里就出现十几次、全书几百次：每份 4 条、一次 40 条的缺省上限下，
 * 剩下的从前没有任何办法拿到。这里守的是「翻完就是全部」：不漏、不重、页与页接得上。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let ctx;

const search = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'search').run(ctx, args);
const check = (args) => bundle.tools.createNovelTools(ctx).check('search', args);
const ok = async (args) => {
  const r = await search(args);
  assert.equal(r.error, undefined, r.error);
  return r.text;
};
/** 命中行（`chapter:3#5  原文`）里的「对象名#行号」。 */
const refs = (text) => text.split('\n').map((l) => /^(\S+#\d+) {2}/.exec(l)?.[1]).filter(Boolean);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'searchall' });
  // 五章、每章 12 行都写着「林昭」，每行两次：60 行、120 次。
  for (let n = 1; n <= 5; n++) {
    t.write(`chapters/00${n}-章.txt`, Array.from({ length: 12 }, (_, i) => `林昭走了第 ${i + 1} 步，林昭停下。`).join('\n'));
  }
  t.write('.novelwarden/characters/林昭.md', '# 林昭\n\n林昭的底稿。\n');
  t.write('.novelwarden/annotations/chapters/002-章.txt.md', '---\nnextId: 2\n---\n\n# 批注：chapters/002-章.txt\n\n## a1 · 修改\n> 走了\n- 位置：2-4\n\n林昭这里太平。\n');
  t.write('.novelwarden/sensitive.txt', '# 平台词\n林昭 => 林某\n');
  t.project.invalidate();
  ctx = {
    project: t.project,
    workspace: new bundle.ws.Workspace(t.project),
    drafts: { put() {} },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report() {},
  };
});

after(() => {
  if (t) cleanup(t.dir);
});

describe('search count=true：只报每份文件命中几次', () => {
  test('一份一行，次数与行数都是全部的，不受每份 4 条、一次 40 条的限制', async () => {
    const text = await ok({ pattern: '林昭', count: true });
    for (let n = 1; n <= 5; n++) {
      assert.match(text, new RegExp(`^chapter:${n} {2}24 次（12 行）$`, 'm'));
    }
    assert.match(text, /^character:林昭 {2}2 次（2 行）$/m);
    assert.match(text, /6 份文件，共 122 次（62 行）/);
    assert.ok(!text.includes('走了第'), `计数模式不带原文：\n${text}`);
    assert.ok(!text.includes('⚠'), text);
  });

  test('按章号排，kinds 与 from / to 照样管用', async () => {
    const text = await ok({ pattern: '林昭', count: true, from: 2, to: 3 });
    assert.deepEqual([...text.matchAll(/^chapter:(\d+) /gm)].map((m) => m[1]), ['2', '3']);
    assert.match(text, /2 份文件，共 48 次（24 行）/);
  });

  test('文件多了按 limit 分页，写明还有几份、下一页的 offset', async () => {
    const first = await ok({ pattern: '林昭', count: true, limit: 4 });
    assert.match(first, /还有 2 份没列[^\n]*offset=4/);
    // 合计是全部的，不是这一页的。
    assert.match(first, /6 份文件，共 122 次（62 行）/);
    const second = await ok({ pattern: '林昭', count: true, limit: 4, offset: 4 });
    assert.match(second, /^chapter:5 /m);
    assert.match(second, /^character:林昭 /m);
    assert.ok(!second.includes('没列'), second);
  });

  test('正则也数次数；一处都没有时明说', async () => {
    assert.match(await ok({ pattern: '第 \\d+ 步', regex: true, count: true, kinds: ['chapter'] }), /5 份文件，共 60 次（60 行）/);
    assert.match(await ok({ pattern: '压根没有', count: true }), /没有命中/);
  });
});

describe('search offset：逐条翻页拿全', () => {
  test('从 offset=0 照着末尾写的 offset 翻到底：62 条，不漏不重，顺序接得上', async () => {
    const seen = [];
    let offset = 0;
    for (let page = 0; page < 10 && offset !== undefined; page++) {
      const text = await ok({ pattern: '林昭', offset });
      seen.push(...refs(text));
      const next = /offset=(\d+)/.exec(text);
      offset = next ? Number(next[1]) : undefined;
    }
    const want = [];
    for (let n = 1; n <= 5; n++) {
      for (let line = 1; line <= 12; line++) want.push(`chapter:${n}#${line}`);
    }
    assert.deepEqual(seen, [...want, 'character:林昭#1', 'character:林昭#3']);
  });

  test('每页写明这是第几到第几条、一共几条', async () => {
    const text = await ok({ pattern: '林昭', offset: 10, limit: 5 });
    assert.equal(refs(text).length, 5);
    assert.match(text, /第 11–15 条，共 62 条/);
    assert.match(text, /还有 47 条[^\n]*offset=15/);
  });

  test('offset 翻过了头：说一共几条，不当成没有命中', async () => {
    const text = await ok({ pattern: '林昭', offset: 500 });
    assert.match(text, /一共 62 条/);
    assert.ok(!text.includes('没有命中'), text);
  });

  test('不给 offset 时照旧每份最多 4 条，丢了的指路到翻页与计数', async () => {
    const text = await ok({ pattern: '林昭' });
    assert.equal(refs(text).filter((r) => r.startsWith('chapter:1#')).length, 4);
    assert.match(text, /丢弃 40 条[^\n]*offset=0[^\n]*count=true/);
  });

  test('offset 不是 ≥ 0 的整数：调用前就报', () => {
    assert.ok(check({ pattern: '林昭', offset: -1 }));
    assert.equal(check({ pattern: '林昭', offset: 0, count: true }), undefined);
  });
});

describe('search 批注与敏感词表：点名才搜', () => {
  test('缺省不搜', async () => {
    const text = await ok({ pattern: '林昭', count: true });
    assert.ok(!text.includes('批注') && !text.includes('sensitive'), text);
  });

  test('kinds=annotation：写成被批的那一份，指到 annotations open', async () => {
    const text = await ok({ pattern: '林昭', kinds: ['annotation'] });
    assert.match(text, /^chapter:2 的批注 {2}林昭这里太平。$/m);
    assert.match(text, /annotations open/);
    assert.ok(!text.includes('.novelwarden'), text);
    assert.match(await ok({ pattern: '林昭', kinds: ['annotation'], count: true }), /^chapter:2 的批注 {2}1 次（1 行）$/m);
  });

  test('kinds=sensitive：命中的写法原样能交给 read', async () => {
    const text = await ok({ pattern: '林昭', kinds: ['sensitive'] });
    const [ref] = refs(text);
    assert.ok(ref && ref.endsWith('#2'), text);
    const r = await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'read').run(ctx, { target: ref.replace(/#2$/, '') });
    assert.ok(r.text.includes('林昭 => 林某'), JSON.stringify(r));
  });
});

describe('search 太大没搜的文件', () => {
  test('单独说出来，不混进「翻页就能拿到」的条数里', async () => {
    t.write('notes/大.txt', `林昭\n${'字'.repeat(800_000)}`);
    const text = await ok({ pattern: '林昭', kinds: ['file'] });
    assert.match(text, /1 份文件太大没搜[^\n]*notes\/大\.txt/);
    assert.ok(!text.includes('丢弃'), text);
    assert.match(await ok({ pattern: '林昭', kinds: ['file'], count: true }), /1 份文件太大没搜/);
  });
});
