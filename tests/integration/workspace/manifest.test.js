/**
 * `project.json` 的写入（`NovelProject.updateManifest`）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 读不懂时存一章、推水位都不写回，原文一字不动；拨开关报错 | 按缺省值写回去会把书名、水位、自动同步开关一起冲掉 |
 * | 扫全书的那一会儿推的水位、拨的开关留得住 | 从前 `syncManifest` 拿扫之前读的那份整份写回 |
 * | 不认识的键原样留着；没变化不写 | 别的工具加的键不该丢；少一次写就少一份 Git diff |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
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

test('扫全书的那一会儿推的水位、拨的开关留得住', async () => {
  t.project.invalidate();
  const scan = t.project.listChapters.bind(t.project);
  t.project.listChapters = async () => {
    const list = await scan();
    await ws.raiseGlobalSummaryThrough(80);
    await t.project.setGitAutoSync(true);
    return list;
  };
  try {
    await t.project.syncManifest();
  } finally {
    delete t.project.listChapters;
  }
  assert.equal(json().globalSummaryThrough, 80);
  assert.equal(json().gitAutoSync, true);
  assert.equal(json().title, '青云剑录');
});

test('几处同时改：一处不丢', async () => {
  await Promise.all([t.project.setSyncJudge(false), t.project.syncManifest(), t.project.setGitAutoSync(false), ws.raiseGlobalSummaryThrough(90)]);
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
  await t.project.syncManifest();
  assert.equal(fs.statSync(t.rel(FILE)).ino, at, '内容没变却重写了一遍');
});
