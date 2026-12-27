/**
 * `brief` 的召回（字面认名字之外补的三样）：设定一层连带、设定词法检索兜底、「更早·相关」的连续性事实。
 *
 * 夹具是一本 32 章都同步过的书，写第 31 章（重写：第 31 章自己同步过、第 32 章也同步过，两章的事实都不许出）：
 *
 * | 条目 / 事实 | 设计 |
 * |---|---|
 * | 铁匠铺（第 31 章细纲点名）明面提到渡口、暗设提到乱葬岗；渡口提到船行 | 渡口连带、船行（第二层）与乱葬岗（暗设）不带 |
 * | 暗河：明面讲祠堂枯井、大火那夜，名字本章细纲没写 | 检索兜底带出 |
 * | 青石碑：只有暗设提到祠堂枯井；药铺：与本章无关 | 都不带 |
 * | 第 6 章（全书 20%）：老周的手指、祠堂枯井通暗河 | 窗口（近 3 章 + 前 10 章按人名）之外，检索补成「更早·相关」 |
 * | 第 5 章、第 20 章：与本章无关的事实 | 不补 |
 * | 第 31、32 章：与本章细纲最像的事实 | 防剧透：一条都不出 |
 *
 * | 钉的是 | 约束 |
 * |---|---|
 * | 连带只扩一层、给一句话、写进「省略」；暗设不连带也不检索 | 第 2 条；暗设隔离 |
 * | 兜底与「更早·相关」各有上限、排在块的最后、受块预算管 | 第 2 条：放不下照样写进「省略」 |
 * | 同输入同输出；只看第 N 章之前 | 第 4 条；防剧透 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, loadModule } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const { hash } = loadModule('src/core/model/fs.ts');

let bundle;
let t;
let project;

const pad = (no) => String(no).padStart(3, '0');

/** 每章一句正文、一条或几条事实；没写的章给一条与本章无关的流水账。 */
const FACTS = {
  5: ['药铺掌柜收了一匹新布'],
  6: ['老周的右手少了两根手指，是大火那夜被横梁砸的', '祠堂枯井底下通着暗河，井口压着青石板'],
  20: ['孙掌柜把钥匙收进了柜台'],
  22: ['老周把铁匠铺的后门锁死了'],
  31: ['老周在祠堂枯井里藏了一口铁箱，大火那夜'],
  32: ['祠堂枯井的暗河通到铁匠铺地下，老周大火那夜从这里逃走'],
};

function writeBook(tp) {
  tp.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\naliases: []\ntags: [主角]\n---\n\n# 林昭\n\n## 身份\n\n外来者。\n');
  const lore = (title, body, fm = '') => tp.write(`.novelwarden/lore/${title}.md`, `---\ntitle: ${title}\nkeywords: []\n${fm}---\n\n# ${title}\n\n${body}\n`);
  lore('铁匠铺', '## 概要\n\n镇东头的铁匠铺，后门出去就是渡口。\n\n## 暗设\n\n地窖通着乱葬岗。');
  lore('渡口', '## 概要\n\n镇南江边，过江先去船行取船牌。');
  lore('船行', '## 概要\n\n江边管船牌的地方。');
  lore('乱葬岗', '## 概要\n\n镇北荒坡。');
  lore('暗河', '## 概要\n\n镇子底下的水道，从祠堂枯井通到江边，大火那夜有人从这里逃走。', 'brief: 镇子底下的一条地下水道\n');
  lore('青石碑', '## 概要\n\n一块石碑。\n\n## 暗设\n\n碑下埋着祠堂枯井的钥匙，大火那夜立的。');
  lore('药铺', '## 概要\n\n镇西药铺，掌柜姓孙。');
  for (let no = 1; no <= 32; no++) {
    const title = `第${no}回`;
    const facts = FACTS[no] ?? [`林昭第${no}天在镇上闲逛`];
    const text = `${title}。${facts.join('。')}。`;
    const plan = no === 31;
    const body = plan
      ? '## 梗概\n\n林昭夜里去铁匠铺找老周，逼问大火那夜的事，老周带他下到祠堂枯井。\n\n## 出场人物\n\n林昭、老周\n\n## 关键事件\n\n- 林昭摸进铁匠铺\n- 两人下到枯井\n\n## 设定\n\n- 铁匠铺'
      : `## 梗概\n\n林昭在镇上。\n\n## 出场人物\n\n林昭\n\n## 关键事件\n\n- 走了一圈`;
    tp.write(`chapters/${pad(no)}-${title}.txt`, text);
    tp.write(
      `.novelwarden/summaries/${pad(no)}-${title}.md`,
      `---\nno: ${no}\ntitle: ${title}\nsourceHash: ${hash(text.trim())}\ncast: [${plan ? '林昭, 老周' : '林昭'}]\n---\n\n# 第${no}章 ${title}\n\n${body}\n\n## 状态变更\n\n无\n\n## 连续性事实\n\n${facts.map((f) => `- ${f}`).join('\n')}\n`
    );
  }
  tp.project.invalidate();
}

async function brief(no, extra = {}, overrides = {}) {
  const plot = (await project.listPlots()).find((x) => x.no === no);
  return bundle.builder.buildContext(
    project,
    { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: no, ask: '', charBudget: 12000, ...extra },
    bundle.recipes.briefConfig({ fullTextChapters: 0, ...overrides })
  );
}

const live = (i) => i.status === 'included' || i.status === 'degraded';
const ofLayer = (built, layer) => built.items.filter((i) => i.layer === layer);
const textOf = (built, layer) => ofLayer(built, layer).filter(live).map((i) => i.text).join('\n');
const loreLine = (built, title) => ofLayer(built, 'lore').find((i) => i.label === `设定 · ${title}`);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'brief-recall' });
  project = t.project;
  writeBook(t);
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('设定：一层连带', () => {
  test('点名条目明面里提到的别的条目连带带出，给一句话、写明谁带出的', async () => {
    const b = await brief(31);
    const ferry = loreLine(b, '渡口');
    assert.ok(ferry && live(ferry), '渡口应连带带出');
    assert.equal(ferry.variants.length, 1, '一句话档');
    assert.ok(ferry.text.includes('由「铁匠铺」连带（它提到「渡口」）'), ferry.text);
  });

  test('只扩一层：渡口提到的船行不带；暗设提到的乱葬岗不带', async () => {
    const b = await brief(31);
    assert.equal(loreLine(b, '船行'), undefined, '第二层不连带');
    assert.equal(loreLine(b, '乱葬岗'), undefined, '暗设不连带');
  });

  test('「省略」里写明哪些是连带带出来的', async () => {
    const note = (await brief(31)).items.find((i) => i.id === 'supplement:lore');
    assert.equal(note?.status, 'excluded');
    assert.ok(note.note.includes('连带带出（已带条目的明面里提到，只扩一层）渡口（「铁匠铺」提到「渡口」）'), note.note);
  });
});

describe('设定：词法检索兜底', () => {
  test('字面没提到、与本章细纲相关的给一句话，写出相关在哪', async () => {
    const b = await brief(31);
    const river = loreLine(b, '暗河');
    assert.ok(river && live(river), '暗河应检索带出');
    assert.ok(/字面没提到，与本章细纲相关（[^）]*祠堂枯井/.test(river.text), river.text);
    assert.ok(b.items.find((i) => i.id === 'supplement:lore').note.includes('检索补列（字面没提到、与本章细纲相关，至多 3 条）暗河'));
  });

  test('只有暗设相关的、与本章无关的不带', async () => {
    const b = await brief(31);
    assert.equal(loreLine(b, '青石碑'), undefined, '暗设里的词不参与检索');
    assert.equal(loreLine(b, '药铺'), undefined);
  });

  test('兜底不超过上限，排在相关设定一块的最后', async () => {
    const b = await brief(31);
    const lore = ofLayer(b, 'lore').filter((i) => i.variants);
    const related = lore.filter((i) => i.text.includes('字面没提到'));
    assert.ok(related.length >= 1 && related.length <= 3, String(related.length));
    const firstRelated = lore.findIndex((i) => i.text.includes('字面没提到'));
    assert.ok(lore.slice(firstRelated).every((i) => i.text.includes('字面没提到')), lore.map((i) => i.label).join('、'));
  });
});

describe('连续性事实：更早·相关', () => {
  test('窗口之外、与本章细纲相关的早期事实补列，标「更早·相关」', async () => {
    const facts = textOf(await brief(31), 'facts');
    assert.ok(facts.includes('- 〔更早·相关〕第 6 章：老周的右手少了两根手指'), facts);
    assert.ok(facts.includes('- 〔更早·相关〕第 6 章：祠堂枯井底下通着暗河'), facts);
  });

  test('按人名筛进来的照旧不标；与本章无关的早期事实不补', async () => {
    const facts = textOf(await brief(31), 'facts');
    assert.ok(facts.includes('- 第 22 章：老周把铁匠铺的后门锁死了'), facts);
    assert.ok(!facts.includes('药铺掌柜'), facts);
    assert.ok(!facts.includes('孙掌柜'), facts);
  });

  test('补列的排在块的最后、不超过 5 条；按设计没列的说明扣掉补列的并写明补了几条', async () => {
    const b = await brief(31);
    const items = ofLayer(b, 'facts').filter((i) => i.variants);
    const tagged = items.filter((i) => i.text.includes('〔更早·相关〕'));
    assert.ok(tagged.length >= 2 && tagged.length <= 5, String(tagged.length));
    assert.ok(items.slice(items.length - tagged.length).every((i) => i.text.includes('〔更早·相关〕')));
    const note = b.items.find((i) => i.id === 'design:facts').note;
    assert.ok(note.includes(`补列了 ${tagged.length} 条「更早·相关」`), note);
    const older = Number(/第 17 章及更早的 (\d+) 条/.exec(note)[1]);
    const olderTagged = tagged.filter((i) => Number(/第 (\d+) 章/.exec(i.text)[1]) < 18).length;
    assert.equal(older + olderTagged, 17 + 1, note);
  });

  test('受这一块的预算封顶管：预算紧时最近的与相关的早期事实都留得下，先丢不相关的', async () => {
    const b = await brief(31, { charBudget: 1400 });
    const items = ofLayer(b, 'facts').filter((i) => i.variants);
    const no = (i) => Number(/第 (\d+) 章：/.exec(i.variants[0].text)[1]);
    assert.ok(items.some((i) => i.status === 'dropped'), '1400 字里放不下全部事实');
    assert.ok(items.some((i) => live(i) && no(i) >= 28), '近 3 章的有');
    assert.ok(items.some((i) => live(i) && i.text.includes('〔更早·相关〕')), '相关的早期事实有');
    const lastKept = Math.max(...items.filter(live).map((i) => i.packOrder));
    assert.ok(items.filter((i) => i.status === 'dropped').every((i) => i.packOrder >= lastKept), '按装箱先后留前缀');
  });
});

describe('确定性与防剧透', () => {
  test('同输入同输出（条目、状态、正文、说明一字不差）', async () => {
    const pick = (b) => b.items.map((i) => [i.id, i.status, i.level, i.text, i.note ?? '']);
    assert.deepEqual(pick(await brief(31)), pick(await brief(31)));
  });

  test('第 N 章及之后的事实一条都不出：重写第 31 章时它自己与第 32 章的都不列，也不进检索', async () => {
    const b = await brief(31);
    const all = b.items.flatMap((i) => [i.text, ...(i.variants ?? []).map((v) => v.text)]).join('\n');
    assert.ok(!all.includes('藏了一口铁箱'), '第 31 章（本章旧稿）的事实不出');
    assert.ok(!all.includes('通到铁匠铺地下'), '第 32 章的事实不出');
    assert.ok(!ofLayer(b, 'facts').some((i) => /第 3[12] 章/.test(i.text)));
  });

  test('写早一点的章（第 10 章）：更早·相关只从第 10 章之前挑', async () => {
    const facts = textOf(await brief(10), 'facts');
    for (const m of facts.matchAll(/第 (\d+) 章/g)) {
      assert.ok(Number(m[1]) < 10, facts);
    }
  });

  test('渲染：工具输出里「省略」写明连带与补列，两次调用一字不差', async () => {
    const ctx = {
      project,
      workspace: new bundle.ws.Workspace(project),
      drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
      sessionId: 's1',
      signal: new AbortController().signal,
      usage: { record() {} },
      report: () => {},
    };
    const run = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief').run(ctx, { chapter: 31 });
    const [r1, r2] = [await run(), await run()];
    assert.equal(r1.error, undefined, r1.error);
    assert.equal(r1.text, r2.text);
    const omitted = r1.text.slice(r1.text.indexOf('## 省略'));
    assert.ok(omitted.includes('- 相关设定按设计补列了一句话档：连带带出'), omitted);
    assert.ok(omitted.includes('补列了'), omitted);
    assert.ok(r1.text.includes('- 〔更早·相关〕第 6 章：'), r1.text);
    // 压成一行的「省略」只管截断：补列的说明不出，不和本章细纲抢那点预算。
    const tight = await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief').run(ctx, { chapter: 31, maxChars: 1000, prevChapters: 0 });
    assert.ok(tight.text.length <= 1000, `${tight.text.length} 字`); // 前文正文另有独立预算，这里不附
    assert.ok(!tight.text.includes('按设计补列'), tight.text);
  });
});
