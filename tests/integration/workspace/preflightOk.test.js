/**
 * 细纲 frontmatter 里的 `preflightOk`：从前写前预检的放行记号。预检已经删了，不再有地方写它，但旧书的细纲里还有——
 * 作者填的理由，改名时原样留着（定稿时留着在 hashChain.test.js，复制时在 copy.test.js）。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let ws;
const P8 = '.novelwarden/summaries/008-渡口.md';

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    fileOps: './src/core/files/fileOps.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ overrides: { reviewReplace: undefined } }).host);
  t = await makeTempProject(bundle.project, { prefix: 'preflight-ok', title: '青崖记' });
  ws = new bundle.ws.Workspace(t.project);
  const empty = bundle.plotFile.emptyPlotSections();
  await ws.writePlot({ no: 8, title: '渡口', upstreamHash: '', done: false, sections: { ...empty, 出场人物: '林昭、沈秋', 关键事件: '林昭在渡口梦见沈秋', 看点: '船上没有人' } });
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

const okOf = async (rel) => {
  t.project.invalidate();
  return JSON.parse(JSON.stringify((await t.project.readPlot(rel)).preflightOk));
};

describe('旧细纲里的 preflightOk', () => {
  test('改名留着', async () => {
    t.write(P8, t.read(P8).replace('---\n', '---\npreflightOk: [李叔：回忆, 沈秋：幻象]\n'));
    const kept = [{ name: '李叔', reason: '回忆' }, { name: '沈秋', reason: '幻象' }];
    assert.deepEqual(await okOf(P8), kept);
    const plot = await t.project.readPlot(P8);
    const to = await ws.writePlot({ ...plot, title: '夜渡' }, P8);
    assert.notEqual(to, P8);
    assert.deepEqual(await okOf(to), kept);
  });
});
