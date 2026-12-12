/**
 * 只读查询工具底下的两份聚合：出场索引的时间切片（views/cast.ts 的 `buildCastIndex(…, { beforeNo })` 与 `stateSourcesOf`）
 * 与改动影响面（views/impact.ts 的 `buildImpact`）。夹具见 tests/helpers/queryNovel.js。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 切片只认第 N 章之前的定稿、断档按 N−1 算 | 补写旧章不剧透；与叙事线断线同一个口径 |
 * | 处境原料按路径配对、标同步过没有 | 孤儿细纲不冒认（第 8 条），同步过的才是真相（第 14 条） |
 * | 影响面分两区、强信号在前、超限报数 | 外部 agent 只对计划细纲起草；第 2 条不静默截断 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

let bundle;
let t;
let project;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    cast: './src/core/views/cast.ts',
    impact: './src/core/views/impact.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'queryviews' });
  project = t.project;
  writeQueryNovel(t, t);
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

const member = (index, name) => index.known.find((m) => m.name === name);
const impact = (target, opts) => bundle.impact.buildImpact(project, target, opts);
const hitOf = (group, no) => group.items.find((h) => h.no === no);

describe('buildCastIndex：时间切片与断档', () => {
  test('不切片：全书定稿，参考章是最后一章定稿', async () => {
    const index = await bundle.cast.buildCastIndex(project);
    assert.equal(index.summaryCount, 5);
    assert.equal(index.reference, 5);
    assert.deepEqual(member(index, '林昭').plots, [1, 2, 3, 4, 5]);
    assert.equal(member(index, '林昭').gap, 0);
  });

  test('beforeNo=3：第 3 章及以后的定稿一概不算', async () => {
    const index = await bundle.cast.buildCastIndex(project, undefined, { beforeNo: 3 });
    assert.equal(index.summaryCount, 2);
    assert.equal(index.reference, 2);
    assert.deepEqual(member(index, '林昭').plots, [1, 2]);
    assert.deepEqual(member(index, '沈青').plots, [2]);
  });

  test('断档按「写第 N 章时现在是第 N−1 章」算', async () => {
    const index = await bundle.cast.buildCastIndex(project, undefined, { beforeNo: 9 });
    assert.equal(index.reference, 8);
    assert.equal(member(index, '林昭').gap, 3);
  });

  test('一次都没出场过的没有 gap，卡照样列出来', async () => {
    const index = await bundle.cast.buildCastIndex(project, undefined, { beforeNo: 9 });
    assert.deepEqual(member(index, '沈秋').plots, []);
    assert.equal(member(index, '沈秋').gap, undefined);
  });

  test('第二个参数照旧可省（老调用方不变）', async () => {
    const plots = await project.listPlots();
    const index = await bundle.cast.buildCastIndex(project, plots);
    assert.equal(index.summaryCount, 5);
  });
});

describe('stateSourcesOf：处境原料', () => {
  test('有 sourceHash、正文还在才算同步过；没写正文的计划、写了没同步的都不算', async () => {
    const src = bundle.cast.stateSourcesOf(project, await project.listPlots(), await project.listChapters());
    assert.deepEqual(
      src.map((s) => [s.no, s.synced]),
      [[1, true], [2, true], [3, true], [4, true], [5, true], [6, false], [7, false], [9, false]]
    );
  });
});

describe('buildImpact：改第 N 章', () => {
  let r;
  before(async () => {
    r = await impact({ kind: 'chapter', relPath: 'chapters/004-交手.txt', no: 4 });
  });

  test('已同步的章：没有旧快照告警，缺省只看第 4 章之后', () => {
    assert.deepEqual(r.warnings, []);
    assert.equal(r.after, 4);
    assert.ok(r.links.some((l) => l.includes('状态变更：林昭')), r.links.join('｜'));
  });

  test('分两区：没写正文的计划细纲 / 已写正文的章', () => {
    assert.deepEqual(r.planned.items.map((h) => h.no), [7, 9]);
    assert.deepEqual(r.written.items.map((h) => h.no), [5, 6]);
    assert.ok(r.planned.items.every((h) => h.zone === 'planned'));
    assert.equal(hitOf(r.written, 6).state, '待同步');
  });

  test('状态继承链：到这个人下一次变更为止（第 5 章就是下一次，之后不再算继承）', () => {
    assert.ok(hitOf(r.written, 5).reasons.some((x) => x.includes('「林昭」下一次状态变更')), hitOf(r.written, 5).reasons.join('｜'));
    assert.ok(!hitOf(r.written, 6).reasons.some((x) => x.includes('继承')));
  });

  test('同一条线的后续事件是强信号；只是出场是弱信号', () => {
    assert.equal(hitOf(r.planned, 7).strong, true);
    assert.ok(hitOf(r.planned, 7).reasons.some((x) => x.includes('同线「夺牌」')));
    assert.equal(hitOf(r.planned, 9).strong, false);
  });

  test('角色卡水位不早于第 4 章：列进档案滞后', () => {
    assert.ok(r.archives.items.some((a) => a.label.includes('林昭') && a.note.includes('第 8 章')), JSON.stringify(r.archives));
  });

  test('细纲路径与正文路径是同一件事', async () => {
    const p = await impact({ kind: 'plot', relPath: '.novelwarden/summaries/004-交手.md', no: 4 });
    assert.deepEqual(p.planned.items.map((h) => h.no), [7, 9]);
  });

  test('after：只看更后面的', async () => {
    const p = await impact({ kind: 'chapter', relPath: 'chapters/004-交手.txt', no: 4 }, { after: 6 });
    assert.deepEqual(p.written.items, []);
    assert.deepEqual(p.planned.items.map((h) => h.no), [7, 9]);
  });

  test('limit：超了报 dropped，强信号先留', async () => {
    const p = await impact({ kind: 'chapter', relPath: 'chapters/004-交手.txt', no: 4 }, { limit: 1 });
    assert.deepEqual(p.planned.items.map((h) => h.no), [7]);
    assert.equal(p.planned.dropped, 1);
  });

  test('伏笔与设定：第 2 章埋的伏笔、点名的设定，后文同一条都是强信号', async () => {
    const p = await impact({ kind: 'chapter', relPath: 'chapters/002-客栈.txt', no: 2 });
    assert.ok(hitOf(p.planned, 7).reasons.some((x) => x.includes('同伏笔〈玉佩的来历〉')), hitOf(p.planned, 7).reasons.join('｜'));
    assert.ok(hitOf(p.planned, 7).reasons.some((x) => x.includes('同设定「青玉佩」')));
    assert.ok(hitOf(p.written, 3).reasons.some((x) => x.includes('同设定「青玉佩」')));
    assert.ok(p.blind.keywords.includes('玉佩的来历'), p.blind.keywords.join('、'));
    assert.equal(p.blind.facts, 1);
  });
});

describe('buildImpact：改了还没同步的章', () => {
  test('首条告警说明基于旧细纲（这里是计划）快照', async () => {
    const r = await impact({ kind: 'chapter', relPath: 'chapters/006-渡江.txt', no: 6 });
    assert.ok(r.warnings[0].includes('还没同步'), r.warnings.join('｜'));
    assert.ok(hitOf(r.planned, 7).reasons.some((x) => x.includes('继承「林昭」第 6 章之后的处境')));
    assert.ok(hitOf(r.planned, 9).reasons.some((x) => x.includes('下一次状态变更')));
  });

  test('没有细纲的章：说清认不出，不抛', async () => {
    const r = await impact({ kind: 'chapter', relPath: 'chapters/008-无.txt', no: 8 });
    assert.ok(r.warnings[0].includes('还没有细纲'));
    assert.deepEqual(r.planned.items, []);
  });

  test('章号缺席回 error', async () => {
    const r = await impact({ kind: 'chapter', relPath: 'chapters/x.txt' });
    assert.ok(r.error);
  });
});

describe('buildImpact：角色卡与设定', () => {
  test('角色卡：后文「状态变更」写到她是强信号；定稿出场与计划出场是弱信号', async () => {
    const r = await impact({ kind: 'character', relPath: '.novelwarden/characters/林昭.md' });
    assert.equal(r.after, 0);
    assert.equal(hitOf(r.written, 4).strong, true);
    assert.ok(hitOf(r.written, 4).reasons.includes('定稿出场'));
    assert.ok(hitOf(r.planned, 9).reasons.some((x) => x.startsWith('状态变更：伤好了')));
    assert.ok(hitOf(r.planned, 7).reasons.includes('细纲计划出场'));
    assert.equal(hitOf(r.planned, 7).strong, false);
  });

  test('角色卡：正文提到她的其它档案列进关联档案', async () => {
    const r = await impact({ kind: 'character', relPath: '.novelwarden/characters/林昭.md' });
    assert.ok(r.archives.items.some((a) => a.label === '角色卡「沈青」'), JSON.stringify(r.archives.items));
  });

  test('设定：点名并记了新东西、连续性事实提到它的是强信号；计划细纲点名的进计划区', async () => {
    const r = await impact({ kind: 'lore', relPath: '.novelwarden/lore/青玉佩.md' });
    assert.equal(hitOf(r.written, 2).strong, true);
    assert.ok(hitOf(r.written, 3).reasons.some((x) => x.startsWith('连续性事实提到')));
    assert.ok(hitOf(r.planned, 7).reasons.some((x) => x.includes('沈秋认得它')));
    assert.equal(r.blind.facts, 2);
  });

  test('路径上没有这张卡 / 这一条设定：回 error', async () => {
    assert.ok((await impact({ kind: 'character', relPath: '.novelwarden/characters/无名.md' })).error);
    assert.ok((await impact({ kind: 'lore', relPath: '.novelwarden/lore/无名.md' })).error);
  });
});

// 下面几条改夹具，放在最后。
describe('改过夹具之后', () => {
  test('撞名：另一张卡把「阿昭」当别名，改林昭的卡时置顶告警', async () => {
    t.write('.novelwarden/characters/林小昭.md', '---\nname: 林小昭\naliases: [阿昭]\n---\n\n# 林小昭\n');
    project.invalidate();
    const r = await impact({ kind: 'character', relPath: '.novelwarden/characters/林昭.md' });
    assert.ok(r.warnings.some((w) => w.includes('「阿昭」')), r.warnings.join('｜'));
  });

  test('全文大纲覆盖到的章不早于 N：列进档案滞后', async () => {
    const manifest = JSON.parse(t.read('.novelwarden/project.json'));
    fs.writeFileSync(t.rel('.novelwarden/project.json'), JSON.stringify({ ...manifest, globalSummaryThrough: 5 }));
    const r = await impact({ kind: 'chapter', relPath: 'chapters/004-交手.txt', no: 4 });
    assert.ok(r.archives.items.some((a) => a.label === '全文大纲' && a.note.includes('第 5 章')), JSON.stringify(r.archives.items));
  });

  test('孤儿细纲（正文改过名留下的）不进处境原料', async () => {
    t.write('.novelwarden/summaries/006-旧名.md', '---\nno: 6\ntitle: 旧名\nsourceHash: deadbeef\n---\n\n## 状态变更\n\n- 林昭：孤儿里写的\n');
    project.invalidate();
    const src = bundle.cast.stateSourcesOf(project, await project.listPlots(), await project.listChapters());
    assert.equal(src.filter((s) => s.no === 6).length, 1);
    assert.ok(!src.find((s) => s.no === 6).plot.relPath.includes('旧名'));
  });
});
