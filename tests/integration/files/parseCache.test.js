/**
 * 章节、细纲、角色卡、设定按文件缓存解析结果（model/fileCache.ts），以及靠它省下来的读盘。
 *
 * 作者每存一次盘就要把这几份列表重列好几遍，从前每遍都把全书读一次、解析一次；批量标未改剧情每标一章又各列两遍，
 * 三百章的书标六十章要读三万多次盘。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 没动过的不重读；动过的只重读那一份，读到的是新内容 | 缓存就为这个 |
 * | 刚改过几秒之内的不记，每次都重读 | 时刻有粒度：同一格里改两次、大小一样，戳看不出来 |
 * | 调用方改了拿到的对象，下一次列出来不带着 | 交出去的是副本 |
 * | 删了再列就没有，建回来又有 | 不能拿着旧的不放 |
 * | 微改判过一次，没变就不再读基线与正文；名单变了重判 | 第 18 条 (c)：改动处碰到人名就不是微改 |
 * | 批量标未改剧情，读盘随标的章数涨，不随全书章数翻倍 | 从前是平方级 |
 * | 没人记着、放够 30 天的基线照样清；一天最多清一遍 | 清一遍要列全书细纲 |
 *
 * `Date.now` 拨快一小时，刚写的夹具就算「早就没人动了」；读盘次数靠替换 `node:fs/promises` 的 `readFile` 数。
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const N = 30;
const nnn = (i) => String(i).padStart(3, '0');
const CH = (i) => `chapters/${nnn(i)}-章${i}.txt`;
const PLOT = (i) => `.novelwarden/summaries/${nnn(i)}-章${i}.md`;
const CARD = '.novelwarden/characters/林昭.md';
const LORE = '.novelwarden/lore/地点/渡口.md';
const BODY = (i) => `第${i}章。${'雨下了三天，他推开门。'.repeat(20)}`;

let bundle;
let t;
let project;
let ws;
let restore;
/** 读到了内容的文件（相对工程根），一次一条；去看一眼、并没有那份文件的不算。 */
let reads = [];
/** `Date.now` 拨快多少。 */
let skew = HOUR;

const plotText = (sourceHash, extra = '') =>
  `---\nsourceHash: ${sourceHash}\ncast: [林昭]\n---\n\n## 梗概\n他到了渡口。\n\n## 关键事件\n上船。${extra}\n`;

before(async () => {
  const original = { readFile: fsp.readFile, now: Date.now };
  restore = () => {
    fsp.readFile = original.readFile;
    Date.now = original.now;
  };
  Date.now = () => original.now.call(Date) + skew;
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    syncBase: './src/core/workspace/syncBase.ts',
    fsm: './src/core/model/fs.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'parse-cache', title: '缓存' });
  project = t.project;
  ws = new bundle.ws.Workspace(project);
  fsp.readFile = async (...args) => {
    const out = await original.readFile.apply(fsp, args);
    reads.push(path.relative(t.dir, String(args[0])).replace(/\\/g, '/'));
    return out;
  };
  for (let i = 1; i <= N; i++) {
    t.write(CH(i), BODY(i));
    t.write(PLOT(i), plotText(bundle.fsm.hash(BODY(i))));
  }
  t.write(CARD, '---\naliases: [阿昭]\n---\n\n## 身份\n剑客\n');
  t.write(LORE, '---\nkeywords: [码头]\n---\n\n在江边。\n');
  await listAll();
});

after(() => {
  if (restore) restore();
  if (t) cleanup(t.dir, bundle?.db);
});

/** 磁盘变过之后把四份列表各列一遍。 */
async function listAll() {
  project.invalidate();
  const [chapters, plots, cards, lore] = [
    await project.listChapters(),
    await project.listPlots(),
    await project.listCharacters(),
    await project.listLore(),
  ];
  return { chapters, plots, cards, lore };
}

beforeEach(() => {
  skew = HOUR;
  reads = [];
});

describe('按文件缓存解析结果', () => {
  test('都没动过：重列一遍，一份都不读，内容与从头读的一样', async () => {
    const again = await listAll();
    assert.deepEqual(reads, []);
    const fresh = bundle.project.NovelProject.open(t.dir);
    assert.deepEqual(again.chapters, await fresh.listChapters());
    assert.deepEqual(again.plots, await fresh.listPlots());
    assert.deepEqual(again.cards, await fresh.listCharacters());
    assert.deepEqual(again.lore, await fresh.listLore());
  });

  test('动过几份就读几份，拿到的是新内容', async () => {
    t.write(CH(3), '改过的第三章。');
    t.write(PLOT(4), plotText('', '改过。'));
    t.write(CARD, '---\naliases: [阿昭, 小林]\n---\n\n## 身份\n掌柜\n');
    t.write(LORE, '---\nkeywords: [码头]\n---\n\n改在山上。\n');
    const { chapters, plots, cards, lore } = await listAll();
    assert.deepEqual([...reads].sort(), [CH(3), PLOT(4), CARD, LORE].sort());
    assert.equal(chapters[2].contentHash, bundle.fsm.hash('改过的第三章。'));
    assert.match(plots[3].sections.关键事件, /改过/);
    assert.deepEqual(cards[0].aliases, ['阿昭', '小林']);
    assert.match(lore[0].body, /山上/);
  });

  test('字数一样、mtime 也被改回去：照样认得出改过', async () => {
    const abs = t.rel(CH(5));
    const st = fs.statSync(abs);
    // ctime 改不回去；隔开几个时钟滴答，免得落在同一格里。
    await new Promise((resolve) => setTimeout(resolve, 30));
    const text = BODY(5).replace('推开门', '关上门');
    fs.writeFileSync(abs, text);
    fs.utimesSync(abs, st.atime, st.mtime);
    const { chapters } = await listAll();
    assert.equal(chapters[4].contentHash, bundle.fsm.hash(text));
  });

  test('刚改过几秒之内的不记，每次都重读', async () => {
    skew = 0;
    const abs = t.rel(CH(6));
    for (const word of ['甲', '乙', '丙']) {
      fs.writeFileSync(abs, word);
      reads = [];
      const { chapters } = await listAll();
      assert.equal(chapters[5].contentHash, bundle.fsm.hash(word));
      assert.ok(reads.includes(CH(6)));
      reads = [];
      await listAll();
      assert.ok(reads.includes(CH(6)), '还在几秒之内，不该拿记着的');
    }
  });

  test('在拿到的对象上改，下一次列出来不带着', async () => {
    await listAll();
    const { chapters, plots, cards, lore } = await listAll();
    chapters[0].title = '坏';
    plots[0].sections.梗概 = '坏';
    plots[0].cast[0].aliases.push('坏');
    cards[0].aliases.push('坏');
    cards[0].sections.身份 = '坏';
    lore[0].keywords.length = 0;
    reads = [];
    const next = await listAll();
    assert.deepEqual(reads, [], '这一轮应当用的是记着的');
    assert.ok(!JSON.stringify([next.chapters[0], next.plots[0], next.cards[0], next.lore[0]]).includes('坏'));
    assert.deepEqual(next.lore[0].keywords, ['码头']);
  });

  test('删了就没有，原样建回来又有', async () => {
    const text = t.read(CH(7));
    t.remove(CH(7));
    assert.ok(!(await listAll()).chapters.some((c) => c.relPath === CH(7)));
    t.write(CH(7), text);
    assert.ok((await listAll()).chapters.some((c) => c.relPath === CH(7)));
  });
});

describe('微改判定不反复读基线', () => {
  const edited = BODY(10).replace('推开门', '推开窗');
  const minor = async () => (await listAll()).chapters.find((c) => c.relPath === CH(10)).minorChars;

  test('判过一次、什么都没变：不再读基线与正文', async () => {
    await bundle.syncBase.storeSyncBase(project, BODY(10));
    t.write(CH(10), edited);
    assert.ok((await minor()) > 0, '换一个字应当算微改');
    reads = [];
    assert.ok((await minor()) > 0);
    assert.deepEqual(reads, []);
  });

  test('正文是记着的、名单变了：重判，碰到人名就不是微改', async () => {
    const card = '.novelwarden/characters/开窗.md';
    t.write(card, '## 身份\n改动处正好凑成这个名字\n');
    assert.equal(await minor(), undefined);
    t.remove(card);
    assert.ok((await minor()) > 0);
  });
});

describe('批量标未改剧情', () => {
  const MARK = 12;

  test('读盘随标的章数涨，不是每标一章就把全书读一遍', async () => {
    for (let i = 11; i < 11 + MARK; i++) {
      t.write(CH(i), `${BODY(i)}${'后来又添了一大段，写他过江之后的事。'.repeat(10)}`);
    }
    const { chapters } = await listAll();
    const targets = chapters.filter((c) => c.order >= 11 && c.order < 11 + MARK);
    // 清基线那一遍（一天一次）先过去，下面数的是每标一章的读盘。
    await bundle.syncBase.storeSyncBase(project, '先存一份');
    reads = [];
    for (const chapter of targets) {
      assert.ok(await ws.markPlotUnchanged(chapter));
    }
    assert.ok(reads.length <= MARK * 12, `标 ${MARK} 章读了 ${reads.length} 次`);
    const others = reads.filter((r) => /^(chapters|\.novelwarden\/summaries)\//.test(r) && !targets.some((c) => r.includes(`/${nnn(c.order)}-`)));
    assert.deepEqual(others, [], '标一章不该去读别的章');
    const after = await listAll();
    for (const c of targets) {
      assert.equal(after.plots.find((p) => p.no === c.order).sourceHash, c.contentHash);
    }
  });
});

describe('清同步基线', () => {
  const baseOf = (hash) => t.rel('.novelwarden/checkpoints/syncbase', `${hash}.txt`);
  const age = (hash, days) => {
    const at = (Date.now() - days * DAY) / 1000;
    fs.utimesSync(baseOf(hash), at, at);
  };

  test('没人记着、放够 30 天的清掉，还记着的留下；当天不再清第二遍，隔天又清', async () => {
    skew = 2 * DAY;
    const store = (text) => bundle.syncBase.storeSyncBase(project, text);
    const used = await store(BODY(1));
    const stray = await store('没人记着的一版');
    age(used, 40);
    age(stray, 40);
    // 上面两次里的第一次已经清过这一天的：不再清。
    await store('当天再存一份');
    assert.ok(fs.existsSync(baseOf(stray)));
    skew = 4 * DAY;
    const fresh = await store('隔天存一份');
    assert.equal(fs.existsSync(baseOf(stray)), false);
    assert.ok(fs.existsSync(baseOf(used)), '细纲还记着它');
    assert.ok(fs.existsSync(baseOf(fresh)));
  });
});
