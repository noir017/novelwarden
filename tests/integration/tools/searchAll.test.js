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

describe('search order=earliest|latest 与分开截断（A1 验收）', () => {
  let d;
  let dCtx;
  const runSearch = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'search').run(dCtx, args);
  const runOk = async (args) => {
    const r = await runSearch(args);
    assert.equal(r.error, undefined, r.error);
    return r.text;
  };

  before(async () => {
    d = await makeTempProject(bundle.project, { prefix: 'search-a1' });
    // 早期首次交接（第 3 章）、同号不同卷（卷一/卷二第 5 章）、中间重复（第 10、16 章）、
    // P0 倒序退步题模型（第 30 章：早行是真正交接，后 5 行为重复提及）、后期反转（第 32 章）、无章号文件。
    d.write('chapters/01-卷一/003-领钥.txt', '小林领走了北库铜钥。\n');
    d.write('chapters/01-卷一/005-初遇.txt', '卷一第5章：铜钥在小林手里。\n');
    d.write('chapters/02-卷二/005-重逢.txt', '卷二第5章：铜钥仍由小林保管。\n');
    d.write('chapters/02-卷二/010-巡库.txt', '第10章：铜钥仍在腰间。\n');
    d.write('chapters/02-卷二/016-核对.txt', '第16章：铜钥未曾离身。\n');
    d.write(
      'chapters/02-卷二/030-密谈.txt',
      [
        '开场。',
        '第30章关键交接：小林把铜钥暂交小周收好。',
        '第30章提及一：铜钥的纹路很旧。',
        '第30章提及二：铜钥平时挂在账房。',
        '第30章提及三：铜钥没有备用。',
        '第30章提及四：铜钥声音清脆。',
        '第30章提及五：铜钥被布包住。',
      ].join('\n')
    );
    d.write('chapters/02-卷二/032-归还.txt', '第32章反转：铜钥已经交还给管理员。\n');
    d.write('.novelwarden/characters/小林.md', '# 小林\n\n铜钥底稿一。\n铜钥底稿二。\n');
    d.write('.novelwarden/lore/北库.md', '# 北库\n\n铜钥开锁规则。\n');
    d.project.invalidate();
    dCtx = {
      project: d.project,
      workspace: new bundle.ws.Workspace(d.project),
      drafts: { put() {} },
      sessionId: 's-a1',
      signal: new AbortController().signal,
      usage: { record() {} },
      report() {},
    };
  });

  after(() => {
    if (d) cleanup(d.dir);
  });

  test('非法 order 在调用前与 run 内都会报错', async () => {
    assert.ok(check({ pattern: '铜钥', order: 'newest' }));
    assert.equal(check({ pattern: '铜钥', order: 'latest' }), undefined);
    assert.equal(check({ pattern: '铜钥', order: 'earliest' }), undefined);
    const r = await runSearch({ pattern: '铜钥', order: 'newest' });
    assert.ok(r.error && r.error.includes('earliest / latest'), JSON.stringify(r));
  });

  test('早期首次交接 vs 后期反转：earliest 留早头、latest 留近头，回执分开说明单文件与全局上限', async () => {
    // limit=4 时同时触发单文件上限（第 30 章 6 行 > 4，丢 2 行）和全局上限（总 15 行，单文件后剩 13 行，全局留 4 丢 9）。
    const early = await runOk({ pattern: '铜钥', limit: 4 });
    assert.ok(early.includes('小林领走了北库铜钥'), early);
    assert.ok(!early.includes('第32章反转'), early);
    assert.match(early, /显示 chapter:3#1 至 chapter:10#1/);
    assert.match(early, /最早优先，每份最多 4 条/);
    assert.match(early, /丢弃 11 条（1 份文件触达每份 4 条上限，省略文件内更晚的 2 条；全局 4 条上限省略更晚一头 9 条）/);
    assert.match(early, /查最近变化传 order=latest/);
    assert.match(early, /传 offset=0 从头逐条翻页（不限每份条数）/);

    const late = await runOk({ pattern: '铜钥', order: 'latest', limit: 4 });
    assert.ok(late.includes('第32章反转'), late);
    assert.ok(!late.includes('小林领走了北库铜钥'), late);
    assert.match(late, /显示 chapter:32#1 至 chapter:30#5/);
    assert.match(late, /最近优先，每份最多 4 条/);
    assert.match(late, /丢弃 11 条（1 份文件触达每份 4 条上限，省略文件内更早的 2 条；全局 4 条上限省略更早一头 9 条）/);
    assert.match(late, /查早期首次出现传 order=earliest/);
    assert.match(late, /传 offset=0 且保持 order=latest/);
  });

  test('P0 倒序退步题回归：同章早行交接在 order=latest 缺省限条下被省略，回执指路且翻页或切 earliest 可找回', async () => {
    // 对应 P0 报告中倒序后退步的 1 题：关键交接在第 30 章第 2 行，后面 5 行都是重复提及。
    const latestOverview = await runOk({ pattern: '铜钥', from: 30, to: 30, order: 'latest' });
    assert.deepEqual(refs(latestOverview), ['chapter:30#7', 'chapter:30#6', 'chapter:30#5', 'chapter:30#4']);
    assert.ok(!latestOverview.includes('第30章关键交接'), latestOverview);
    // 回执必须明确说出是单文件上限省略了文件内更早的 2 条，并给出翻页与换方向入口。
    assert.match(latestOverview, /1 份文件触达每份 4 条上限，省略文件内更早的 2 条/);
    assert.match(latestOverview, /查早期首次出现传 order=earliest/);
    assert.match(latestOverview, /offset=0 且保持 order=latest/);

    // 照回执：全量翻页（不限每份条数）或换 earliest 都能找回第 2 行交接原句。
    const latestPaged = await runOk({ pattern: '铜钥', from: 30, to: 30, order: 'latest', offset: 0 });
    assert.ok(latestPaged.includes('chapter:30#2  第30章关键交接'), latestPaged);
    assert.match(latestPaged, /每份不限条数/);

    const earliestOverview = await runOk({ pattern: '铜钥', from: 30, to: 30, order: 'earliest' });
    assert.ok(earliestOverview.includes('chapter:30#2  第30章关键交接'), earliestOverview);
  });

  test('同号不同卷与无章号文件：两种方向下全量分页无重漏，计数不随方向改变', async () => {
    const pageAll = async (order) => {
      const seen = [];
      let offset = 0;
      for (let i = 0; i < 10 && offset !== undefined; i++) {
        const text = await runOk({ pattern: '铜钥', order, offset, limit: 5 });
        seen.push(...refs(text));
        const next = /offset=(\d+)/.exec(text);
        if (next && order === 'latest') {
          assert.match(text, /更早一头[^\n]*保持 order=latest/);
        }
        offset = next ? Number(next[1]) : undefined;
      }
      return seen;
    };

    const earlyAll = await pageAll('earliest');
    const lateAll = await pageAll('latest');

    assert.equal(earlyAll.length, 15);
    assert.equal(new Set(earlyAll).size, 15);
    assert.equal(lateAll.length, 15);
    assert.equal(new Set(lateAll).size, 15);
    assert.deepEqual([...earlyAll].sort(), [...lateAll].sort());

    // 同号不同卷（01-卷一/005 vs 02-卷二/005）退回路径时，两种方向次序相反。
    assert.ok(
      earlyAll.indexOf('chapters/01-卷一/005-初遇.txt#1') < earlyAll.indexOf('chapters/02-卷二/005-重逢.txt#1'),
      JSON.stringify(earlyAll)
    );
    assert.ok(
      lateAll.indexOf('chapters/02-卷二/005-重逢.txt#1') < lateAll.indexOf('chapters/01-卷一/005-初遇.txt#1'),
      JSON.stringify(lateAll)
    );

    // 无章号文件（character / lore）在两种方向下都排在有章号之后。
    assert.deepEqual(earlyAll.slice(-3), ['character:小林#3', 'character:小林#4', 'lore:北库#3']);
    assert.deepEqual(lateAll.slice(-3), ['character:小林#4', 'character:小林#3', 'lore:北库#3']);

    // count=true 的合计与每份文件计数不随方向改变。
    const countEarly = await runOk({ pattern: '铜钥', count: true, order: 'earliest' });
    const countLate = await runOk({ pattern: '铜钥', count: true, order: 'latest' });
    assert.match(countEarly, /9 份文件，共 15 次（15 行）/);
    assert.match(countLate, /9 份文件，共 15 次（15 行）/);
    const countRows = (txt) =>
      txt
        .split('\n')
        .filter((l) => / {2}\d+ 次（\d+ 行）$/.test(l))
        .sort();
    assert.deepEqual(countRows(countEarly), countRows(countLate));
  });

  test('既有夹具下 order=latest 全量翻页拿全 62 条，无重漏', async () => {
    const seen = [];
    let offset = 0;
    for (let page = 0; page < 10 && offset !== undefined; page++) {
      const text = await ok({ pattern: '林昭', order: 'latest', offset });
      seen.push(...refs(text));
      const next = /offset=(\d+)/.exec(text);
      offset = next ? Number(next[1]) : undefined;
    }
    const want = [];
    for (let n = 5; n >= 1; n--) {
      for (let line = 12; line >= 1; line--) want.push(`chapter:${n}#${line}`);
    }
    assert.deepEqual(seen, [...want, 'character:林昭#3', 'character:林昭#1']);
  });
});
