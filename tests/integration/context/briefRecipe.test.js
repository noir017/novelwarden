/**
 * 第三套配方 `brief`（brief 二期，设计稿 docs/design/specs/2026-12-15-brief-context-unification-design.md「二期定案」）与它带出来的
 * 通用机制。夹具是 tests/helpers/queryNovel.js（第 6 章没同步、第 7 章要收伏笔、第 9 章陈老爷才登场、林昭卡与青玉佩都有暗设）。
 * 渲染出来的 Markdown 由 tests/integration/tools/queryTools.test.js 守着，这里只看装配。
 *
 * | 钉的是 | 设计稿 |
 * |---|---|
 * | 暗设看「正文阶段」谓词：write、brief 都剥，discuss 照带；直接加 brief 模式不改谓词，暗设会整份带出去 | (a) |
 * | 公平装箱：块内先全员最精简再升级（长卡不挤掉后排）；单块上限只在别的块同出时生效；独立预算槽不占主预算 | (b) |
 * | brief 固定第 3 档：作者界面上的详细度怎么改都一样；章数、事实附原文走单项覆盖 | (c) |
 * | 故事时间独立成层（write 也是），brief 第 1 章补出历法与起点、write 不补；onlyLayers 外的层记 excluded 不占预算 | (d) |
 * | onstage / facts / threadAlerts 只进 brief，write 不带 | (e)(k)(l) |
 * | write 统一挑人（处境标同步与否、未同步计划另写、断档、水位提醒）与 R1 扫描源（上一章末尾 1500 字、出场角色卡明面） | (f) |
 * | brief 按字数计、结果确定，换 token 计数器不变；不拼消息；重排是纯函数 | (g) |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

const SECRETS = ['沈家旧部之子', '沈家的信物'];

let bundle;
let t;
let project;

const writeConfig = (extra = {}) => ({ contextWindow: 128000, maxOutputTokens: 4096, temperature: 0.8, contextDetail: 3, ...extra });
const plotOf = (no) => project.listPlots().then((ps) => ps.find((p) => p.no === no));

async function brief(no, extra = {}, overrides = {}, p = project) {
  const plot = (await p.listPlots()).find((x) => x.no === no);
  return bundle.builder.buildContext(
    p,
    { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot?.relPath ?? '' }, targetNo: no, ask: '', charBudget: 12000, ...extra },
    bundle.recipes.briefConfig({ fullTextChapters: 0, ...overrides })
  );
}

async function write(no, extra = {}, config = writeConfig(), p = project) {
  const plot = (await p.listPlots()).find((x) => x.no === no);
  return bundle.builder.buildContext(p, { mode: 'write', target: { kind: 'manuscript', plotRelPath: plot.relPath }, ask: '写。', ...extra }, config);
}

/** 条目所有候选形态与最终正文（暗设一个字都不许出现在任何一档里）。 */
const allText = (built) => built.items.flatMap((i) => [i.text, ...(i.variants ?? []).map((v) => v.text)]).join('\n');
const ofLayer = (built, layer) => built.items.filter((i) => i.layer === layer);
const live = (i) => i.status === 'included' || i.status === 'degraded';

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    pack: './src/core/context/pack.ts',
    types: './src/core/context/types.ts',
    counter: './src/core/context/tokenCounter.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'brief-recipe' });
  project = t.project;
  writeQueryNovel(t, t);
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('(a) 暗设看正文阶段谓词', () => {
  test('isProseMode：write、brief 为真，discuss 为假', () => {
    assert.equal(bundle.types.isProseMode('write'), true);
    assert.equal(bundle.types.isProseMode('brief'), true);
    assert.equal(bundle.types.isProseMode('discuss'), false);
  });

  // brief 的角色卡与设定也经这个谓词剥暗设：把 brief 从谓词里拿掉，这一条就红。
  test('brief：角色卡、设定的每一档候选都没有暗设', async () => {
    for (const no of [3, 7, 9]) {
      const text = allText(await brief(no));
      for (const secret of SECRETS) {
        assert.ok(!text.includes(secret), `第 ${no} 章带出了「${secret}」`);
      }
    }
  });

  test('discuss 照旧看得到暗设（同一张卡、同一条设定）', async () => {
    const plot = await plotOf(7);
    const b = await bundle.builder.buildContext(project, { mode: 'discuss', target: { kind: 'manuscript', plotRelPath: plot.relPath }, ask: '玉佩' }, writeConfig());
    assert.ok(allText(b).includes('沈家旧部之子'), '讨论时角色卡的暗设应该带');
    assert.ok(allText(b).includes('沈家的信物'), '讨论时设定的暗设应该带');
  });
});

describe('(g) brief 只产出条目，按字数计、结果确定', () => {
  test('不拼消息；用量与预算按字数', async () => {
    const b = await brief(7);
    assert.deepEqual(b.messages, []);
    assert.equal(b.measuredBy, 'chars');
    assert.equal(b.budget, 12000);
    const live = b.items.filter((i) => i.status === 'included' || i.status === 'degraded');
    for (const i of live) {
      assert.equal(i.tokens, i.text.length, i.id);
    }
  });

  test('换一个 token 计数器，brief 的结果一字不差', async () => {
    const plain = await brief(7, { charBudget: 1500 });
    bundle.counter.registerTokenCounter({ id: 'x10', label: 'x10', accuracy: 'estimate', count: (s) => s.length * 10, charsFor: (n) => Math.floor(n / 10) });
    assert.equal(await bundle.counter.useTokenCounter('x10'), true);
    try {
      const odd = await brief(7, { charBudget: 1500 });
      assert.deepEqual(
        odd.items.map((i) => [i.id, i.status, i.text]),
        plain.items.map((i) => [i.id, i.status, i.text])
      );
    } finally {
      bundle.counter.resetTokenCounter();
    }
  });

  test('重排是纯函数：同一份候选，预算不同挑的档不同，原来那份不动', async () => {
    const tight = await brief(7, { charBudget: 600 });
    const before = tight.items.map((i) => [i.id, i.status]);
    const roomy = bundle.builder.repackContext(tight, 12000);
    assert.deepEqual(tight.items.map((i) => [i.id, i.status]), before);
    const n = (b) => b.items.filter(live).length;
    assert.ok(n(roomy) > n(tight), `${n(roomy)} ≤ ${n(tight)}`);
    assert.equal(roomy.budget, 12000);
  });
});

describe('(c) brief 固定第 3 档，不随作者的上下文详细度', () => {
  test('配置里写「精简」或「完整」都一样', async () => {
    const plot = await plotOf(7);
    const at = (contextDetail) =>
      bundle.builder.buildContext(
        project,
        { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: 7, ask: '', charBudget: 12000 },
        { contextWindow: 0, maxOutputTokens: 0, temperature: 0, contextDetail }
      );
    const [lo, hi] = await Promise.all([at(1), at(4)]);
    assert.equal(lo.detail, 3);
    assert.deepEqual(lo.items.map((i) => [i.id, i.status, i.text]), hi.items.map((i) => [i.id, i.status, i.text]));
  });

  test('事实附原文走单项覆盖 factsEvidence', async () => {
    const off = ofLayer(await brief(3), 'facts').map((i) => i.text).join('\n');
    const on = ofLayer(await brief(3, {}, { factsEvidence: true }), 'facts').map((i) => i.text).join('\n');
    assert.ok(!off.includes('原文：'), off);
    assert.ok(on.includes('原文：客栈里人不多'), on);
  });
});

describe('(d) 故事时间独立成层，onlyLayers 一对一', () => {
  test('write：故事时间是 storyTime 层的一条，叙事线另在 threads 层', async () => {
    const b = await write(7);
    const time = ofLayer(b, 'storyTime');
    assert.equal(time.length, 1);
    assert.equal(time[0].label, '故事时间');
    assert.ok(time[0].text.includes('已记到第 5 章'), time[0].text);
    assert.ok(ofLayer(b, 'threads').length > 0);
    assert.ok(ofLayer(b, 'threads').every((i) => i.label !== '故事时间'));
  });

  test('brief 第 1 章补出历法与起点，write 不补', async () => {
    const b = await brief(1);
    assert.ok(ofLayer(b, 'storyTime').some((i) => i.text.startsWith('历法：简单历')), JSON.stringify(ofLayer(b, 'storyTime')));
    const w = await write(1);
    assert.ok(!w.items.some((i) => i.text.includes('历法：')));
  });

  test('onlyLayers 之外的层照常取数、记 excluded、不占预算', async () => {
    const b = await brief(7, { onlyLayers: ['storyTime'] });
    const cards = ofLayer(b, 'characters');
    assert.ok(cards.length > 0 && cards.every((i) => i.status === 'excluded' && i.tokens === 0), JSON.stringify(cards.map((i) => [i.id, i.status])));
    assert.deepEqual((b.blocks ?? []).map((x) => x.layers), [['storyTime']]);
  });
});

describe('(e)(k)(l) onstage / facts / threadAlerts 只进 brief', () => {
  let b;
  let w;
  before(async () => {
    [b, w] = await Promise.all([brief(7), write(7)]);
  });

  test('brief：后文才登场的人全书往后看', () => {
    assert.ok(ofLayer(b, 'onstage').some((i) => i.text === '- 陈老爷（第 9 章才登场）'));
  });

  test('brief：近 3 章全列的连续性事实，按设计没列的另记一条说明', async () => {
    const facts = ofLayer(b, 'facts');
    assert.ok(facts.some((i) => i.text === '- 第 5 章：两人约定去找名册'), facts.map((i) => i.text).join('\n'));
    assert.ok(facts.every((i) => i.kind === 'fact'));
  });

  test('brief：本章计划收的伏笔带种子原句与种子章号', () => {
    const plan = ofLayer(b, 'threadAlerts').find((i) => i.text.startsWith('本章计划收〈玉佩的来历〉'));
    assert.ok(plan, JSON.stringify(ofLayer(b, 'threadAlerts').map((i) => i.text)));
    assert.ok(plan.text.includes('第 2 章埋下'), plan.text);
    assert.deepEqual(plan.meta.seed, { name: '玉佩的来历', chapter: 2 });
  });

  test('write 一样都不带', () => {
    for (const layer of ['onstage', 'facts', 'threadAlerts']) {
      assert.equal(ofLayer(w, layer).length, 0, layer);
    }
    assert.ok(!w.items.some((i) => ['onstage', 'fact', 'threadAlert'].includes(i.kind)));
  });
});

describe('(b) 公平装箱与独立预算槽', () => {
  const item = (id, layer, ...texts) => ({
    id,
    kind: 'character',
    priority: 1,
    label: id,
    text: texts[0],
    tokens: 0,
    status: 'included',
    layer,
    variants: texts.map((text, k) => ({ level: ['full', 'essential', 'state'][k], text })),
  });
  const def = (title, layers, extra = {}) => ({ title, layers, sep: '\n', whole: false, priority: 2, need: 0, cap: Infinity, used: 0, ...extra });

  test('块内两趟：先全员最精简，再按顺序升级——第一张长卡不会挤掉后面的人', () => {
    const items = [item('长卡', 'characters', 'x'.repeat(400), 'x'.repeat(120), 'x'.repeat(30)), item('短卡', 'characters', 'y'.repeat(80), 'y'.repeat(40), 'y'.repeat(20))];
    const [packed] = bundle.pack.packItems(items, [def('人物', ['characters'])], 300);
    assert.deepEqual(items.map((i) => [i.id, i.status, i.level]), [
      ['长卡', 'degraded', 'essential'],
      ['短卡', 'included', 'full'],
    ]);
    assert.ok(packed.used <= 300, String(packed.used));
  });

  test('单块上限只在别的块同出时生效', () => {
    const facts = () => Array.from({ length: 20 }, (_, k) => ({ ...item(`f${k}`, 'facts', 'z'.repeat(50)), kind: 'fact' }));
    const alone = facts();
    bundle.pack.packItems(alone, [def('事实', ['facts'], { share: 0.4 })], 2000);
    assert.equal(alone.filter(live).length, 20);
    const withOther = facts();
    const [, packed] = bundle.pack.packItems([item('a', 'style', 'w'.repeat(30)), ...withOther], [def('文风', ['style']), def('事实', ['facts'], { share: 0.4 })], 2000);
    assert.equal(packed.cap, 800);
    assert.ok(packed.used <= 800, String(packed.used));
    assert.ok(withOther.filter(live).length < 20);
  });

  test('前文正文在独立预算槽里：主预算再紧也附上一章，不扣主预算', async () => {
    const b = await brief(7, { charBudget: 400 }, { fullTextChapters: 1 });
    const prev = ofLayer(b, 'manuscriptFull');
    assert.equal(prev.length, 1);
    assert.equal(prev[0].status, 'included');
    assert.equal(prev[0].label, '上一章全文');
    assert.ok(prev[0].text.includes('船到江心起了雾'));
    const main = b.items.filter((i) => i.layer !== 'manuscriptFull' && live(i)).reduce((n, i) => n + i.tokens, 0);
    assert.ok(main <= 400, String(main));
  });
});

describe('(f) write 统一挑人与设定扫描源', () => {
  let tf;
  let w;
  before(async () => {
    tf = await makeTempProject(bundle.project, { prefix: 'brief-recipe-write' });
    writeQueryNovel(tf, tf);
    // 「江心」只出现在第 6 章正文里（上一章末尾），本章细纲、要求都没提。
    tf.write(
      '.novelwarden/lore/jiangxin.md',
      '---\ntitle: 江心雾阵\nkeywords: [江心]\nbrief: 江心起雾时遮蔽灵识\n---\n\n# 江心雾阵\n\n## 概要\n\n江心起雾时遮蔽灵识。\n'
    );
    tf.project.invalidate();
    w = await write(7, {}, writeConfig(), tf.project);
  });
  after(() => tf && cleanup(tf.dir));

  test('上一章正文末尾提到的设定，write 也召回', () => {
    const lore = w.items.find((i) => i.id === 'lore:jiangxin');
    assert.ok(lore && live(lore), JSON.stringify(w.items.filter((i) => i.kind === 'lore').map((i) => [i.id, i.status])));
    assert.equal(lore.note, '上下文中出现「江心」');
  });

  test('角色卡的此刻处境：标同步过、未同步计划另写、底稿提醒（baseThrough）', () => {
    const lin = w.items.find((i) => i.id.startsWith('character:') && i.label === '角色 · 林昭');
    assert.ok(lin.text.includes('第 5 章之后（已同步）：与沈青结盟'), lin.text);
    assert.ok(lin.text.includes('第 6 章计划（未同步）另写：上了渡船，伤口发炎'), lin.text);
    assert.ok(lin.text.includes('⚠ 待查：底稿含到第 8 章'), lin.text);
    assert.ok(!lin.text.includes('外来者。'), lin.text);
    assert.ok(!lin.text.includes('阿昭'), lin.text);
    assert.ok(!lin.text.includes('沈家旧部之子'), lin.text);
  });

  test('挑人：计划出场在前，理由累加；没有卡的人不造条目', () => {
    const ids = w.items.filter((i) => i.kind === 'character').map((i) => i.id);
    assert.ok(ids[0].includes('林昭'), ids.join(','));
    assert.ok(ids.every((id) => id.startsWith('character:')), ids.join(','));
    const lin = w.items.find((i) => i.label === '角色 · 林昭');
    assert.ok(lin.note.startsWith('本章细纲计划出场'), lin.note);
    assert.ok(lin.note.includes('主角'), lin.note);
  });

  test('brief 点名的人（extraCharacters）排最前', async () => {
    const b = await brief(4, { extraCharacters: ['沈秋'] });
    const first = ofLayer(b, 'characters')[0];
    assert.ok(first.variants.at(-1).text.startsWith('- 沈秋〔你点名〕'), first.variants.at(-1).text);
  });
});
