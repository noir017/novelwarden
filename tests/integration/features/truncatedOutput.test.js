/**
 * 模型的回答撞到输出上限、只收到半截：不照写，换人重来；没有人可换就报错，盘上一个字不动。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 全文大纲：不写盘、水位不推 | 半截写进去、水位照推，那几章后半段的主线再也不会补 |
 * | 同档还有别的模型时换它写，写进去的是完整那一份 | 模型池的 fallback 本来就管「这个模型这一次没成」 |
 * | 细纲：不改、不算已同步，❗ 挂在那一章 | 半份细纲记上 `sourceHash` 就会被当成写完的 |
 * | 角色卡：截断的那一批算失败，别的批照样写回，「已读到」停在它前面 | 一批没成不该把前面读过的都丢掉 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, sleep } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const N = 4;
const CH = (no) => `chapters/00${no}-第${no}章.md`;
const PLOT = (no) => `.novelwarden/summaries/00${no}-第${no}章.md`;
const GLOBAL = '.novelwarden/summaries/global.md';
const CARD = '.novelwarden/characters/林昭.md';

let bundle;
let h;
let fake;
let t;
let project;
let models = [{ name: 'm', contextWindow: 4000, maxOutputTokens: 500 }];
let answer = () => '';

/** 挂在它身上的失败记录。批量那条路记这一笔不等它落库，读不到就稍等再读。 */
async function marksOf(key) {
  for (let i = 0; ; i++) {
    const marks = (await bundle.errorLog.listActiveFailures(project))[key] ?? [];
    if (marks.length > 0 || i >= 100) return marks;
    await sleep(10);
  }
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    pool: './src/core/llm/pool.ts',
    summarize: './src/core/features/summarize.ts',
    characterCard: './src/core/features/characterCard.ts',
    db: './src/core/runtime/db.ts',
    errorLog: './src/core/runtime/errorLog.ts',
  });
  h = makeFakeHost({
    supportsVscodeLm: true,
    settings: () => ({
      providers: [{ id: 'fake', kind: 'vscode-lm', models }],
      models: models.map((m) => `fake/${m.name}`),
      concurrency: 1,
    }),
  });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, { reply: (messages) => answer(messages) });
  t = await makeTempProject(bundle.project, { prefix: 'truncated', title: '截断测试' });
  project = t.project;
  for (let no = 1; no <= N; no++) {
    t.write(CH(no), `# 第${no}章\n\n林昭在第${no}章走进青崖镇。${'雨下了三天，石板路泡得发白。'.repeat(80)}\n`);
  }
  project.invalidate();
  for (const ch of await project.listChapters()) {
    t.write(
      PLOT(ch.order),
      `---\nsourceHash: ${ch.contentHash}\ncast: [林昭]\n---\n\n## 梗概\n\n第${ch.order}章的事。\n\n## 关键事件\n\n- 林昭进镇\n`
    );
  }
  t.write(CARD, '---\naliases: [阿昭]\n---\n\n## 身份\n\n回镇的人\n');
  project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('全文大纲', () => {
  const update = async () =>
    bundle.summarize.updateGlobalSummary(project, await bundle.pool.createModelPool({ task: 'globalSummaryStage' }));

  test('只有一个模型、收到半截：报错说清原因，不写盘，水位不推', async () => {
    const was = t.has(GLOBAL) ? t.read(GLOBAL) : undefined;
    const through = (await project.readManifest()).globalSummaryThrough;
    answer = () => ({ text: '林昭回到青崖镇，沈氏', stop: 'maxTokens' });
    await assert.rejects(update(), /输出上限/);
    assert.equal(t.has(GLOBAL) ? t.read(GLOBAL) : undefined, was);
    assert.equal((await project.readManifest()).globalSummaryThrough, through);
  });

  test('同档还有一个模型：换它写，写进去的是完整那一份', async () => {
    models = [models[0], { ...models[0], name: 'big' }];
    answer = (messages) =>
      messages.ref === 'fake/big' ? { text: '林昭回到青崖镇，沈氏认出了他。', stop: 'end' } : { text: '林昭回到青崖镇，沈氏', stop: 'maxTokens' };
    fake.reset();
    try {
      assert.equal((await update()).through, N);
    } finally {
      models = [models[0]];
    }
    assert.deepEqual(fake.calls.map((c) => c.ref), ['fake/m', 'fake/big']);
    assert.ok(t.read(GLOBAL).includes('沈氏认出了他。'), t.read(GLOBAL));
  });
});

describe('照正文更新细纲', () => {
  test('收到半截：细纲一个字不动，❗ 挂在那一章', async () => {
    t.write(CH(1), '# 第1章\n\n林昭推开客栈的门，柜台后没有人。\n');
    project.invalidate();
    const [chapter] = await project.listChapters();
    const was = t.read(PLOT(1));
    answer = () => ({ text: '## 梗概\n林昭推开客栈的门。\n\n## 关键事件\n- 林昭推开', stop: 'maxTokens' });
    const out = await bundle.summarize.summarizeChapters(project, [chapter], {
      pool: await bundle.pool.createModelPool({ task: 'plotSummary' }),
      lanes: 1,
      signal: new AbortController().signal,
      report: () => {},
    });
    assert.equal(out.ok, 0);
    assert.match(out.failed[0].reason, /输出上限/);
    assert.equal(t.read(PLOT(1)), was);
    assert.match((await marksOf(CH(1)))[0].message, /输出上限/);
  });
});

describe('更新角色卡', () => {
  test('第二批收到半截：前后几批照样写回，「已读到」停在那一批前面', async () => {
    const card = (identity) => JSON.stringify({ aliases: [], tags: [], 身份: identity, 性格: '寡言' });
    let n = 0;
    // 截断的那一份本身解析得开：只看收尾原因才知道它不完整。
    answer = () => (++n === 2 ? { text: card('半截里的身份'), stop: 'maxTokens' } : { text: card(`第 ${n} 批的身份`), stop: 'end' });
    h.expect('开始');
    await bundle.characterCard.updateCharacterCard(project, CARD);
    assert.ok(n >= 3, `至少要分三批才测得出来，实际 ${n} 批`);
    project.invalidate();
    const [after] = await project.listCharacters();
    assert.equal(after.sections.身份, `第 ${n} 批的身份`);
    assert.ok(after.updatedThrough >= 1 && after.updatedThrough < N, `已读到第 ${after.updatedThrough} 章`);
    assert.match((await marksOf(CARD))[0].message, /已读到/);
  });
});
