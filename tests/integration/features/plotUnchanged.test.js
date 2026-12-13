/**
 * 微改不退回待同步（第 18 条 (c)）与「未改剧情」（`Workspace.markPlotUnchanged`、`features/plotUnchanged.ts`），真临时工程。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 没有同步基线时，改一个字也是待同步 | 认不出微改就按老规矩，宁可多同步 |
 * | 网关第一次覆盖已同步的正文前补存基线，之后的小改按已同步算 | 老章（这个功能之前同步的）第一次改时就能用上 |
 * | 改动碰到人名就退回待同步 | 谁做了什么变了，就是剧情变了 |
 * | 标为未改剧情：细纲各节一字不动、只刷 `sourceHash`、存基线、细纲先存一版历史 | 不调模型，可撤销 |
 * | 没同步过的章不能标 | 那份细纲还是计划，标了等于伪造同步 |
 * | 批量先弹框列出是哪几章，再存存档点 | 作者看清楚再标，整本退得回去 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let h;
let t;
let project;
let ws;

const CH1 = 'chapters/001-夜访.txt';
const PLOT1 = '.novelwarden/summaries/001-夜访.md';
const CH2 = 'chapters/002-雨夜.txt';
const BODY = ['林昭推开客栈的门，屋里很暗。', '沈青坐在窗下，没有抬头。', '外面的雨一直没停，檐下的灯笼晃个不停。'].join('\n\n');

function plotText(sourceHash) {
  return [
    '---',
    'no: 1',
    'title: 夜访',
    ...(sourceHash ? [`sourceHash: ${sourceHash}`] : []),
    '---',
    '',
    '# 第1章 夜访',
    '',
    '## 梗概',
    '',
    '林昭夜访客栈，见到沈青。',
    '',
    '## 出场人物',
    '',
    '林昭、沈青',
    '',
  ].join('\n');
}

async function chapter(rel) {
  project.invalidate();
  return (await project.listChapters()).find((c) => c.relPath === rel);
}

async function writeChapter(rel, text) {
  await ws.write(rel, { text }, { mode: 'overwrite', review: false });
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    workspace: './src/core/workspace/index.ts',
    history: './src/core/workspace/history.ts',
    plotUnchanged: './src/core/features/plotUnchanged.ts',
    db: './src/core/runtime/db.ts',
  });
  h = makeFakeHost({ settings: () => ({}) });
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'plotUnchanged', title: '未改剧情' });
  project = t.project;
  ws = new bundle.workspace.Workspace(project);
  t.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\n---\n\n# 林昭\n');
  t.write('.novelwarden/characters/沈青.md', '---\nname: 沈青\n---\n\n# 沈青\n');
  t.write('.novelwarden/characters/苏晚.md', '---\nname: 苏晚\n---\n\n# 苏晚\n');
  t.write(CH1, BODY);
  t.write(PLOT1, plotText(bundle.fsm.hash(BODY)));
  t.write(CH2, '雨夜里没有人出门。');
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('微改：按已同步算', () => {
  test('同步之后没改过：已同步', async () => {
    assert.ok(await project.finalizedPlotOf(await chapter(CH1)));
  });

  test('没有同步基线时，在外面改一个字也是待同步', async () => {
    t.write(CH1, BODY.replace('很暗', '很黑'));
    const c = await chapter(CH1);
    assert.equal(c.minorOf, undefined);
    assert.equal(await project.finalizedPlotOf(c), undefined);
    assert.deepEqual((await project.staleChapters()).map((x) => x.relPath), [CH1, CH2]);
    t.write(CH1, BODY);
  });

  test('网关第一次覆盖时补存基线，之后的小改按已同步算', async () => {
    await writeChapter(CH1, BODY.replace('很暗', '很黑').replace('晃个不停', '晃来晃去'));
    const c = await chapter(CH1);
    assert.equal(c.minorOf, bundle.fsm.hash(BODY));
    assert.equal(c.minorChars, 4);
    assert.ok(await project.finalizedPlotOf(c));
    assert.deepEqual((await project.staleChapters()).map((x) => x.relPath), [CH2]);
  });

  test('改动碰到人名：退回待同步', async () => {
    await writeChapter(CH1, BODY.replace('沈青坐在窗下', '苏晚坐在窗下'));
    const c = await chapter(CH1);
    assert.equal(c.minorOf, undefined);
    assert.deepEqual((await project.staleChapters()).map((x) => x.relPath), [CH1, CH2]);
  });
});

describe('标为未改剧情', () => {
  test('细纲各节不动、只刷指纹、存基线、先存一版历史', async () => {
    const before = t.read(PLOT1);
    const c = await chapter(CH1);
    const rel = await ws.markPlotUnchanged(c);
    assert.equal(rel, PLOT1);
    const after = t.read(PLOT1);
    assert.equal(after.split('---').slice(2).join('---'), before.split('---').slice(2).join('---'), '正文部分一字不动');
    assert.ok(after.includes(`sourceHash: ${c.contentHash}`), after);
    assert.ok(await project.readSyncBase(c.contentHash));
    assert.ok(await project.finalizedPlotOf(await chapter(CH1)));
    const snaps = await bundle.history.listSnapshots(project, PLOT1);
    assert.ok(snaps.length >= 1);
  });

  test('没同步过的章不能标', async () => {
    assert.equal(await ws.markPlotUnchanged(await chapter(CH2)), undefined);
  });

  test('批量：先弹框列出是哪几章，标完按已同步算', async () => {
    t.write(CH1, `${BODY}\n\n林昭没再说话，转身走进雨里，一直走到镇口那棵老槐树下才停下来。`);
    project.invalidate();
    h.expect('全部标为未改剧情');
    const done = await bundle.plotUnchanged.markAllUnchanged(project);
    assert.equal(done, 1);
    const { message } = h.confirms.at(-1);
    assert.ok(message.startsWith('第 1 章同步之后正文又改过'), message);
    assert.deepEqual(await project.staleChapters().then((s) => s.map((x) => x.relPath)), [CH2]);
  });
});
