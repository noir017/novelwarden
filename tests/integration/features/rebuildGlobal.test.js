/**
 * 重建全文大纲时有几批没汇总成：已有的不丢，缺的能单补，不必整份再来。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 没成的那几章，原来写着的段照留（区间切得不一样时，有交叠的都留） | 从前整份盖掉，只剩成了的几段（第 3 条） |
 * | 原来是没分段的旧版、盖着没成的那几章：整份不动 | 拆不开，和新段混着放又会把后文带进前面的章 |
 * | 没有旧段可留：成了的照写，水位停在缺口前面 | 水位推到最后，「从已写正文补齐」以为没落后，缺的只能整份重建 |
 * | 增量更新先补缺口，写到下一段之前为止，插在它该在的位置，水位接着推到后面那段 | 同上；一次调用补一段，别的段一个字不动 |
 * | 没同步过的章不算缺口 | 重建本来就不收它，算了水位就永远卡在那儿 |
 * | 有照留的、有缺着的：两样都说，不再跟一句「已重建」；失败挂在全文大纲那一行上，全成了才收 | 只说缺的，照留的那几章以为是新的；提示条五秒就没了（第 16 条） |
 * | 每一批都没成：一个字节不动 | 没有新东西可写 |
 * | 有几批没成时，作者在区间段之外自己写的小节照留 | 从前只挑区间段拼回去，他写的那一节没了 |
 * | 写之前一定存一版（不受节流） | 十分钟内重建两次，中间那一版找不回来 |
 * | 等模型的时候别处改过：不直接盖，拿最新的对比 | 作者点「重建」时说的不是这几个字（第 3 条） |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const N = 9;
const GLOBAL = '.novelwarden/summaries/global.md';
const PLOT = (no) => `.novelwarden/summaries/00${no}-第${no}章.md`;

let bundle;
let h;
let fake;
let t;
let project;
/** 模型这一次读的是哪几章（「第4章」那种标记）；`broken` 里的章一出现就答空的，算没成。 */
let broken = [];
/** 模型每答一次之前做的事（作者这时候在别处存了一次）。 */
let during = () => {};

const chaptersIn = (messages) => [...messages[1].content.matchAll(/【第(\d+)章/g)].map((m) => Number(m[1]));
const seg = (from, to, who) => `## 第 ${from === to ? from : `${from}–${to}`} 章\n\n${who}写的 ${from} 到 ${to}。`;
const file = (through, ...segments) => `---\nthrough: ${through}\ngeneratedBy: novelwarden\n---\n\n# 全文大纲\n\n${segments.join('\n\n')}\n`;

const through = async () => (await project.readManifest()).globalSummaryThrough;

async function seed(text, manifestThrough) {
  t.write(GLOBAL, text);
  await project.updateManifest((m) => {
    m.globalSummaryThrough = manifestThrough;
  });
  project.invalidate();
}

async function rebuild(...lost) {
  broken = lost;
  fake.reset();
  h.expect('重建');
  await bundle.summarize.rebuildGlobalSummary(project);
  broken = [];
  project.invalidate();
  return t.read(GLOBAL);
}

async function update() {
  fake.reset();
  const r = await bundle.summarize.updateGlobalSummary(project, await bundle.pool.createModelPool({ task: 'globalSummaryStage' }));
  project.invalidate();
  return r;
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    registry: './src/core/llm/registry.ts',
    pool: './src/core/llm/pool.ts',
    summarize: './src/core/features/summarize.ts',
    db: './src/core/runtime/db.ts',
    errorLog: './src/core/runtime/errorLog.ts',
    history: './src/core/workspace/history.ts',
  });
  h = makeFakeHost({ supportsVscodeLm: true, settings: makeSettings({ summaryBatchSize: 3, concurrency: 1 }) });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => {
      const nos = chaptersIn(messages);
      during(nos);
      return nos.some((no) => broken.includes(no)) ? '' : `新${messages[1].content.includes('已有的段') ? '补' : ''}写的 ${nos[0]} 到 ${nos[nos.length - 1]}。`;
    },
  });
  t = await makeTempProject(bundle.project, { prefix: 'rebuild-global', title: '重建全文大纲' });
  project = t.project;
  for (let no = 1; no <= N; no++) {
    t.write(`chapters/00${no}-第${no}章.md`, `# 第${no}章\n\n林昭在第${no}章走进青崖镇。\n`);
  }
});

beforeEach(async () => {
  during = () => {};
  h.setReviewVerdict('apply');
  project.invalidate();
  for (const ch of await project.listChapters()) {
    t.write(PLOT(ch.order), `---\nsourceHash: ${ch.contentHash}\n---\n\n## 梗概\n\n第${ch.order}章的事。\n`);
  }
  project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('中间一批没成', () => {
  test('原来有这几章的段：照留，水位照推到最后', async () => {
    await seed(file(9, seg(1, 3, '旧'), seg(4, 6, '旧'), seg(7, 9, '旧')), 9);
    assert.equal(await rebuild(5), file(9, seg(1, 3, '新'), seg(4, 6, '旧'), seg(7, 9, '新')));
    assert.equal(await through(), 9);
    assert.ok(h.toasts.some((x) => x.includes('第 4–6 章') && x.includes('照留原来')), h.toasts.join('\n'));
  });

  test('原来的区间切得不一样：有交叠的都留', async () => {
    await seed(file(9, seg(1, 5, '旧'), seg(6, 9, '旧')), 9);
    assert.equal(await rebuild(4), file(9, seg(1, 3, '新'), seg(1, 5, '旧'), seg(6, 9, '旧'), seg(7, 9, '新')));
    assert.ok(h.toasts.some((x) => x.includes('照留原来')) && !h.toasts.some((x) => x.includes('大纲缺')), h.toasts.join('\n'));
  });

  test('原来是没分段的旧版：整份不动', async () => {
    const old = file(9, '## 主线进展\n\n作者改过的整本大纲。');
    await seed(old, 9);
    assert.equal(await rebuild(4), old);
    assert.equal(await through(), 9);
    assert.ok(h.toasts.some((x) => x.includes('没有改动')), h.toasts.join('\n'));
  });

  test('没有旧段可留：成了的照写，水位停在缺口前面；增量更新补上缺口、别的段不动', async () => {
    await seed('', 0);
    assert.equal(await rebuild(5), file(3, seg(1, 3, '新'), seg(7, 9, '新')));
    assert.equal(await through(), 3);
    assert.ok(h.toasts.some((x) => x.includes('缺第 4–6 章') && x.includes('从已写正文补齐')), h.toasts.join('\n'));

    assert.deepEqual(await update(), { calls: 1, through: 9 });
    assert.deepEqual(chaptersIn(fake.calls[0]), [4, 5, 6], '只补缺的那几章');
    assert.ok(!fake.calls[0][1].content.includes('写的 7 到 9'), '后面那段不给它看：补的是前面的事');
    assert.equal(t.read(GLOBAL), file(9, seg(1, 3, '新'), seg(4, 6, '新补'), seg(7, 9, '新')));
    assert.equal(await through(), 9);
    assert.equal((await update()).calls, 0);
  });
});

test('头一批没成：水位是 0，增量更新从第 1 章补起', async () => {
  await seed('', 0);
  await rebuild(1);
  assert.equal(await through(), 0);
  assert.deepEqual(await update(), { calls: 1, through: 9 });
  assert.equal(t.read(GLOBAL), file(9, seg(1, 3, '新'), seg(4, 6, '新'), seg(7, 9, '新')));
});

test('没同步过的章不算缺口：水位越过它', async () => {
  await seed('', 0);
  t.write(PLOT(4), '---\n---\n\n## 梗概\n\n只是计划。\n');
  project.invalidate();
  broken = [];
  fake.reset();
  h.expect('仍然重建');
  await bundle.summarize.rebuildGlobalSummary(project);
  project.invalidate();
  assert.equal(t.read(GLOBAL), file(9, seg(1, 3, '新'), seg(5, 7, '新'), seg(8, 9, '新')));
  assert.equal(await through(), 9);
  assert.equal((await update()).calls, 0);
});

const failures = async () => (await bundle.errorLog.listActiveFailures(project))[GLOBAL] ?? [];

test('有照留的、有缺着的：两样都说，不再跟一句「已重建」；失败挂在那一行上，全成了才收', async () => {
  await seed(file(6, seg(1, 3, '旧'), seg(4, 6, '旧')), 6);
  assert.equal(await rebuild(2, 8), file(6, seg(1, 3, '旧'), seg(4, 6, '新')));
  const said = h.toasts.join('\n');
  assert.ok(/第 1–3 章[^；。]*照留/.test(said) && /缺[^；。]*第 7–9 章/.test(said), said);
  assert.equal(h.toasts.length, 1, said);
  const marks = await failures();
  assert.ok(marks.every((m) => m.severity === 'warn'));
  assert.ok(marks.some((m) => m.message.includes('第 1–3 章')) && marks.some((m) => m.message.includes('第 7–9 章')), JSON.stringify(marks));

  await update();
  assert.deepEqual((await failures()).map((m) => m.message.includes('第 1–3 章')), [true], '缺的补上了就收，照留的那几章还没更新');
  await rebuild();
  assert.deepEqual(await failures(), []);
});

test('每一批都没成：一个字节不动，失败挂在那一行上', async () => {
  const old = file(9, seg(1, 9, '旧'));
  await seed(old, 9);
  assert.equal(await rebuild(2, 5, 8), old);
  assert.equal(await through(), 9);
  assert.equal((await failures())[0]?.severity, 'error');
});

test('有几批没成：作者在区间段之外自己写的小节照留', async () => {
  await seed(file(9, '## 全书的暗线\n\n作者自己写的。', seg(1, 3, '旧'), seg(4, 6, '旧'), seg(7, 9, '旧')), 9);
  assert.equal(await rebuild(5), file(9, '## 全书的暗线\n\n作者自己写的。', seg(1, 3, '新'), seg(4, 6, '旧'), seg(7, 9, '新')));
});

test('写之前一定存一版：刚存过、改动又小也存', async () => {
  await seed(file(9, seg(1, 9, '甲')), 9);
  await rebuild();
  const mine = file(9, seg(1, 9, '乙'));
  await seed(mine, 9);
  await rebuild();
  const kept = [];
  for (const s of await bundle.history.listSnapshots(project, GLOBAL)) {
    kept.push(await bundle.history.readSnapshot(project, GLOBAL, s.id));
  }
  assert.ok(kept.includes(mine), kept.join('\n======\n'));
});

describe('等模型的时候别处改过', () => {
  const mine = file(9, seg(1, 9, '作者刚'));
  beforeEach(async () => {
    await seed(file(9, seg(1, 9, '旧')), 9);
    during = (nos) => nos[0] === 4 && t.write(GLOBAL, mine);
  });

  test('放弃：一个字不动，水位也不动', async () => {
    h.setReviewVerdict('discard');
    assert.equal(await rebuild(), mine);
    assert.equal(await through(), 9);
  });

  test('对比的左边是此刻盘上的；采纳才写', async () => {
    let seen;
    h.setReviewVerdict((r) => ((seen = r), 'apply'));
    assert.equal(await rebuild(), file(9, seg(1, 3, '新'), seg(4, 6, '新'), seg(7, 9, '新')));
    assert.equal(seen?.current, mine);
  });
});
