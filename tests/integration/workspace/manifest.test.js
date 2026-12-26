/**
 * `project.json` 的写入（`NovelProject.updateManifest`）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 读不懂时存一章、推水位都不写回，原文一字不动；拨开关报错 | 按缺省值写回去会把书名、水位、自动同步开关一起冲掉 |
 * | 存章的那一会儿推的水位、拨的开关留得住 | 从前存章也改这份文件，拿早先读的那份整份写回 |
 * | 不认识的键原样留着；没变化不写 | 别的工具加的键不该丢；少一次写就少一份 Git diff |
 * | 建章、存章、改名、复制、删章都不动它，也不为它重扫全书 | 里面不记章节清单（清单现扫 `chapters/`）；从前每存一章扫一遍全书、多一份 Git diff |
 * | 没初始化过的文件夹：存下一章就有了它，再存之前那一版进历史 | 只有小说工程才存历史版本；这一步漏掉的话，在这样的文件夹里改正文，改之前的字找不回来 |
 * | 旧工程留下的 `chapters` 数组：只读不动，下次写入时去掉 | 没人读它，留着只会越来越旧 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { loadBundle } = require('../../helpers/load');
const { makeTempDir, makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const FILE = '.novelwarden/project.json';
let bundle;
let t;
let ws;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    workspace: './src/core/workspace/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost().host);
  t = await makeTempProject(bundle.project, { prefix: 'manifest', title: '青云剑录' });
  t.write('chapters/001-雨夜.txt', '雨下了三天。\n');
  ws = new bundle.workspace.Workspace(t.project);
});

after(() => cleanup(t.dir, bundle.db));

const json = () => JSON.parse(t.read(FILE));

describe('读不懂的 project.json', () => {
  let good;
  beforeEach(() => {
    good ??= t.read(FILE);
    t.project.invalidate();
  });

  for (const [what, make] of [
    ['半截', (s) => s.slice(0, s.length >> 1)],
    ['Git 冲突标记', (s) => `<<<<<<< HEAD\n${s}=======\n${s}>>>>>>> origin/main\n`],
    ['不是对象', () => '[]\n'],
  ]) {
    test(`${what}：存一章、推水位都不写回，拨开关报错`, async () => {
      const bad = make(good);
      t.write(FILE, bad);
      await ws.write('chapters/001-雨夜.txt', { text: `雨停了。${what}\n` }, { mode: 'overwrite', review: false });
      await ws.raiseGlobalSummaryThrough(9);
      assert.equal(t.read(FILE), bad);
      await assert.rejects(t.project.setGitAutoSync(true), /读不懂/);
      assert.equal(t.read(FILE), bad);
      t.write(FILE, good);
    });
  }
});

test('存章的那一会儿推的水位、拨的开关留得住', async () => {
  t.project.invalidate();
  await Promise.all([
    ws.write('chapters/001-雨夜.txt', { text: '雨停了，天亮了。\n' }, { mode: 'overwrite', review: false }),
    ws.raiseGlobalSummaryThrough(80),
    t.project.setGitAutoSync(true),
    ws.createChapter(2, '渡口', '船来了。'),
  ]);
  assert.equal(json().globalSummaryThrough, 80);
  assert.equal(json().gitAutoSync, true);
  assert.equal(json().title, '青云剑录');
});

test('几处同时改：一处不丢', async () => {
  await Promise.all([t.project.setSyncJudge(false), t.project.setGitAutoSync(false), ws.raiseGlobalSummaryThrough(90)]);
  const m = json();
  assert.equal(m.syncJudge, false);
  assert.equal('gitAutoSync' in m, false);
  assert.equal(m.globalSummaryThrough, 90);
});

test('不认识的键原样留着；没有变化就不写', async () => {
  t.write(FILE, `${JSON.stringify({ ...json(), note: { by: '别的工具' } }, null, 2)}\n`);
  await t.project.setSyncJudge(true);
  assert.deepEqual(json().note, { by: '别的工具' });
  const at = fs.statSync(t.rel(FILE)).ino;
  await t.project.setSyncJudge(true);
  assert.equal(fs.statSync(t.rel(FILE)).ino, at, '内容没变却重写了一遍');
});

describe('章节清单不进 project.json', () => {
  test('建章、存章、改名、复制、删章都不动它', async () => {
    const before = t.read(FILE);
    const at = fs.statSync(t.rel(FILE)).ino;
    assert.equal('chapters' in json(), false);
    const rel = await ws.createChapter(7, '客栈', '灯还亮着。');
    await ws.createChapters([{ order: 8, title: '夜访', content: '有人敲门。' }]);
    await ws.write(rel, { text: '灯灭了。\n' }, { mode: 'overwrite', review: false });
    await ws.move(rel, 'chapters/007-旧客栈.txt');
    await ws.copy('chapters/007-旧客栈.txt', 'chapters/009-副本.txt');
    await ws.remove('chapters/009-副本.txt');
    assert.equal(t.read(FILE), before);
    assert.equal(fs.statSync(t.rel(FILE)).ino, at);
    // 清单本身照旧对得上磁盘：它是现扫的。
    assert.deepEqual(
      (await t.project.listChapters()).map((c) => c.relPath).filter((r) => /00[789]-/.test(r)),
      ['chapters/007-旧客栈.txt', 'chapters/008-夜访.txt']
    );
  });

  test('存一章不去读别的章', async () => {
    const original = fsp.readFile;
    const root = `${t.rel('chapters').replace(/\\/g, '/')}/`;
    const others = [];
    fsp.readFile = async (...args) => {
      const p = String(args[0]).replace(/\\/g, '/');
      if (p.startsWith(root) && p !== `${root}001-雨夜.txt`) {
        others.push(p);
      }
      return original.apply(fsp, args);
    };
    try {
      await ws.write('chapters/001-雨夜.txt', { text: '雨又下起来了。\n' }, { mode: 'overwrite', review: false });
    } finally {
      fsp.readFile = original;
    }
    assert.deepEqual(others, []);
  });

  test('旧工程留下的 chapters 数组：光读不动，下次写入时去掉，别的键都在', async () => {
    const old = { ...json(), chapters: [{ file: 'chapters/001-雨夜.txt', order: 1, title: '雨夜', wordCount: 5, contentHash: 'x' }] };
    t.write(FILE, `${JSON.stringify(old, null, 2)}\n`);
    const raw = t.read(FILE);
    assert.equal('chapters' in (await t.project.readManifest()), false);
    await ws.write('chapters/001-雨夜.txt', { text: '雨停了。\n' }, { mode: 'overwrite', review: false });
    assert.equal(t.read(FILE), raw);
    await t.project.setGitAutoSync(true);
    const { chapters, ...rest } = old;
    assert.deepEqual(json(), { ...rest, gitAutoSync: true });
  });
});

describe('没初始化过的文件夹', () => {
  let bare;
  let project;
  before(() => {
    bare = makeTempDir('manifest-bare');
    project = bundle.project.NovelProject.open(bare.dir);
    bare.write('chapters/001-雨夜.txt', '雨下了三天。\n');
  });
  after(() => cleanup(bare.dir, bundle.db));

  test('在编辑器里存下一章就成了小说工程，下一次存之前那一版进历史', async () => {
    const own = new bundle.workspace.Workspace(project);
    assert.equal(await project.isInitialized(), false);
    await own.write('chapters/001-雨夜.txt', { text: '第一稿。\n' }, { mode: 'overwrite', review: false });
    assert.equal(await project.isInitialized(), true);
    assert.deepEqual(Object.keys(JSON.parse(bare.read(FILE))).sort(), ['author', 'title', 'version']);
    await own.write('chapters/001-雨夜.txt', { text: '第二稿。\n' }, { mode: 'overwrite', review: false });
    const dir = `${bare.dir}/.novelwarden/history/chapters/001-雨夜.txt`;
    assert.deepEqual(fs.readdirSync(dir).map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8')), ['第一稿。\n']);
  });
});
