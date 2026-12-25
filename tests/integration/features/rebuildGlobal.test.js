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
  });
  h = makeFakeHost({ supportsVscodeLm: true, settings: makeSettings({ summaryBatchSize: 3, concurrency: 1 }) });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => {
      const nos = chaptersIn(messages);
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
