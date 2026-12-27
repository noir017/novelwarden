/**
 * `brief` 公平装箱的优先级（core/context/pack.ts）、人物分主次与处境一节（layers/brief.ts、select.ts）、文风指南与全局要求的精简档
 * （render.ts 的 `outlineOf`）。拥挤工程是 sample-novel 的副本：文风指南加长到约 3000 字，第 4 章细纲加 12 个计划出场的人
 * （每张卡约 900 字）、点名 12 条设定（每条约 600 字）——从前 maxChars=8000 时文风指南整块丢、人物占 3634 字，12000 时没有一张整卡。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 按级依次分：0 → 1 → 2 级，1 级给 2 级留保底（全员最精简要的量，最多剩下的三成）；同级块间按台阶分（全员最精简 → 要紧的整张、其余中间档、列表全列 → 整条），列表块第一台阶只算第一条 | 「顺序即预算优先级」名副其实；低一级不被饿死；长篇的事实列表不先吃光 |
 * | 块内要紧的条目（`core`）全员拿到最精简之后最先升到最完整 | 主角不再和龙套一起降成要点 |
 * | 文风指南、全局要求放不下整份降精简版（各节标题加首句），「省略」照实写降级，「相关对象」列 style | 从前整块丢 |
 * | 人物分主次：点名与主角 → 本章计划出场 → 只因前几章出场的只给处境一行（卡列进相关对象、省略写按设计）；本章没细纲时前几章出场的照常给卡 | 龙套不和本章出场的人抢预算 |
 * | 整张、要点两档里处境另起「此刻处境」一节 | 从前一行接在「人物关系」列表后面，像关系的最后一条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, loadModule } = require('../../helpers/load');
const { copyFixture } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const PLANNED = Array.from({ length: 12 }, (_, k) => `配角${k + 1}`);
const NAMED = Array.from({ length: 12 }, (_, k) => `设定${k + 1}`);

let bundle;

const section = (text, title) => {
  const from = text.indexOf(`## ${title}`);
  if (from < 0) return '';
  const next = text.indexOf('\n## ', from + 1);
  return text.slice(from, next < 0 ? undefined : next);
};

function ctxOf(dir) {
  const p = bundle.project.NovelProject.open(dir);
  return { project: p, workspace: new bundle.ws.Workspace(p), drafts: { get: () => undefined, put: () => {}, bySession: () => [] }, sessionId: 's1', signal: new AbortController().signal, usage: { record() {} }, report: () => {} };
}

async function briefIn(dir, args) {
  const r = await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief').run(ctxOf(dir), args);
  assert.equal(r.error, undefined, r.error);
  return r.text;
}

/** sample-novel 副本上堆出拥挤的第 4 章（见文件头）。 */
function crowd(t) {
  const rule = '这一节是补充的文风细则，讲句子怎么断、对白怎么收、动作怎么连排，写得很长好占地方。';
  t.write('.novelwarden/style.md', t.read('.novelwarden/style.md') + Array.from({ length: 6 }, (_, k) => `\n## 补充细则${k + 1}\n\n${rule.repeat(8)}\n`).join(''));
  for (const n of PLANNED) {
    const long = `${n}的背景经历说明，写得很长好占地方，用来测人物块挤不挤。`.repeat(7);
    t.write(`.novelwarden/characters/${n}.md`, `---\nname: ${n}\naliases: []\n---\n\n# ${n}\n\n## 身份\n\n${long}\n\n## 外貌\n\n${long}\n\n## 性格\n\n${long}\n\n## 人物关系\n\n- 与林昭：${long}\n`);
  }
  for (const n of NAMED) {
    const long = `${n}的明面说明，写得很长好占地方，用来测设定块挤不挤。`.repeat(11);
    t.write(`.novelwarden/lore/${n}.md`, `---\ntitle: ${n}\nkeywords: []\nbrief: ${n}的一句话\n---\n\n# ${n}\n\n## 概要\n\n${long}\n\n## 细节\n\n${long}\n`);
  }
  const plot = t
    .read('.novelwarden/summaries/004-空匣.md')
    .replace('林昭、年轻守卫、李叔', `林昭、年轻守卫、李叔、${PLANNED.join('、')}`)
    .replace('## 连续性事实', `## 设定\n\n${NAMED.map((n) => `- ${n}：本章用到`).join('\n')}\n\n## 连续性事实`);
  t.write('.novelwarden/summaries/004-空匣.md', plot);
}

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    pack: './src/core/context/pack.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
});

describe('拥挤工程：按级依次分，人物分主次', () => {
  let t;
  before(() => {
    t = copyFixture('brief-pack-crowd');
    crowd(t);
  });
  after(() => t && cleanup(t.dir));

  test('maxChars=8000：文风指南在（从前整块丢），人物、设定、前几章细纲都还有', async () => {
    const text = await briefIn(t.dir, { chapter: 4, maxChars: 8000, prevChapters: 0 });
    assert.ok(text.length <= 8000, `${text.length} 字`);
    const style = section(text, '文风指南');
    assert.ok(style.includes('#### 叙事视角') && style.includes('#### 补充细则6'), style.slice(0, 300));
    assert.ok(!/文风指南：整块没放下/.test(section(text, '省略')), section(text, '省略'));
    for (const title of ['全局要求', '相关人物', '相关设定', '前几章细纲', '本章细纲', '禁止提前登场']) {
      assert.ok(text.includes(`## ${title}`), `${title} 没了\n${text}`);
    }
    // 人物不再独占：从前 3634 字。
    assert.ok(section(text, '相关人物').length < 3000, String(section(text, '相关人物').length));
  });

  test('maxChars=12000：主角整卡，本章计划出场的人整卡或要点，只因前几章出场的沈氏只给处境一行', async () => {
    const text = await briefIn(t.dir, { chapter: 4, maxChars: 12000, prevChapters: 0 });
    assert.ok(text.length <= 12000, `${text.length} 字`);
    const cast = section(text, '相关人物');
    const card = (name) => cast.split('\n【').find((c) => c.startsWith(`${name}（`) || c.startsWith(`${name}】`)) ?? '';
    // 主角（也是本章计划出场）最先升整卡：要点只有身份，整卡才有性格。
    assert.ok(card('林昭').includes('#### 性格'), cast.slice(0, 800));
    for (const name of ['年轻守卫', '李叔', ...PLANNED]) {
      assert.ok(card(name).includes('#### 身份'), `${name} 没拿到整卡或要点\n${cast}`);
      assert.ok(!cast.includes(`\n- ${name}〔`), `${name} 降成了处境一行`);
    }
    assert.ok(cast.includes('\n- 沈氏〔第 2 章出场〕'), cast);
    assert.ok(!cast.includes('【沈氏'), cast);
    // 主次排序：主角在最前，龙套在最后。
    assert.ok(cast.indexOf('【林昭') < cast.indexOf('【年轻守卫') && cast.indexOf('【配角12') < cast.indexOf('- 沈氏〔'), cast);
    assert.ok(section(text, '省略').includes('相关人物按设计只给处境一行：只因前几章出场带上的 1 人（沈氏）'), section(text, '省略'));
  });

  test('处境另起「此刻处境」一节，不接在「人物关系」列表后面', async () => {
    const text = await briefIn(t.dir, { chapter: 4, maxChars: 24000, prevChapters: 0 });
    const lin = section(text, '相关人物').split('\n\n【')[0];
    assert.ok(/#### 人物关系\n\n(- .*\n)+\n#### 此刻处境\n\n〔本章细纲计划出场；[^\n]*主角〕第 3 章之后（已同步）/u.test(lin), lin);
    assert.ok(!/\n- 林昭〔/.test(lin), lin);
  });

  test('文风指南放不下整份：降精简版（各节标题加首句），「省略」照实写、「相关对象」列 style', async () => {
    const text = await briefIn(t.dir, { chapter: 4, maxChars: 3000, prevChapters: 0, sections: 'style,plot' });
    assert.ok(text.length <= 3000, `${text.length} 字`);
    const style = section(text, '文风指南');
    assert.ok(style.includes('#### 叙事视角\n第三人称限知，视角固定在林昭身上。……'), style);
    assert.ok(style.includes('#### 禁用清单\n- 不使用「不禁」「顿时」「猛然」「霎时」这类套语\n- 不写作者视角的评论或感慨'), style);
    assert.ok(!style.includes('过去时叙述'), style);
    assert.ok(section(text, '省略').includes('- 文风指南：整份放不下，降为精简版（各节标题加首句）'), section(text, '省略'));
    assert.ok(section(text, '相关对象').includes('- style（文风指南，只内联了精简版）'), section(text, '相关对象'));
  });
});

describe('人物分主次的边界（sample-novel 原样）', () => {
  let t;
  before(() => {
    t = copyFixture('brief-pack-sample');
  });
  after(() => t && cleanup(t.dir));

  test('预算宽也只给处境一行：只因前几章出场的沈氏，卡列进相关对象，省略写按设计', async () => {
    const text = await briefIn(t.dir, { chapter: 4, maxChars: 24000 });
    assert.ok(section(text, '相关人物').includes('\n- 沈氏〔第 2 章出场〕'), section(text, '相关人物'));
    assert.ok(!section(text, '相关人物').includes('【沈氏'), section(text, '相关人物'));
    assert.ok(section(text, '相关对象').includes('character:沈氏'), section(text, '相关对象'));
    assert.ok(section(text, '省略').includes('只因前几章出场带上的 1 人（沈氏）'), section(text, '省略'));
  });

  test('点名的人照样给整卡，不算龙套', async () => {
    const cast = section(await briefIn(t.dir, { chapter: 4, characters: '沈氏', sections: 'cast' }), '相关人物');
    assert.ok(cast.startsWith('## 相关人物（按章切片，暗设只带已揭开的，含处境与断档）\n【沈氏'), cast.slice(0, 200));
    assert.ok(cast.includes('〔你点名；第 2 章出场〕'), cast);
  });

  test('本章没细纲（第 11 章）：前几章出场的就是最好的猜测，照常给卡，不按龙套压成一行', async () => {
    const text = await briefIn(t.dir, { chapter: 11, sections: 'cast' });
    assert.ok(text.includes('还没有细纲'), text.slice(0, 300));
    assert.ok(!section(text, '省略').includes('按设计只给处境一行'), text);
  });
});

describe('pack.ts：按级依次分、保底、台阶与要紧条目', () => {
  const live = (i) => i.status === 'included' || i.status === 'degraded';
  const item = (id, layer, priority, texts, extra = {}) => ({
    id,
    kind: 'character',
    priority,
    label: id,
    text: texts[0],
    tokens: 0,
    status: 'included',
    layer,
    variants: texts.map((text, k) => ({ level: texts.length === 2 ? ['full', 'line'][k] : ['full', 'essential', 'state'][k], text })),
    ...extra,
  });
  const def = (title, layers, priority, extra = {}) => ({ title, layers, sep: '\n', whole: false, priority, need: 0, cap: Infinity, used: 0, ...extra });

  test('1 级先于 2 级：文风整份放得下就整份，从前与人物平分时整块丢', () => {
    const style = item('style', 'style', 1, ['s'.repeat(900), 's'.repeat(200)]);
    const cast = Array.from({ length: 6 }, (_, k) => item(`c${k}`, 'characters', 2, ['c'.repeat(500), 'c'.repeat(150), 'c'.repeat(40)]));
    bundle.pack.packItems([style, ...cast], [def('文风', ['style'], 1, { whole: true }), def('人物', ['characters'], 2)], 1500);
    assert.equal(style.level, 'full');
    assert.ok(cast.every(live), '人物每人至少一行');
  });

  test('给低一级留保底：1 级再长，2 级全员最精简也放得下', () => {
    const style = item('style', 'style', 1, ['s'.repeat(5000), 's'.repeat(3000)]);
    const cast = Array.from({ length: 5 }, (_, k) => item(`c${k}`, 'characters', 2, ['c'.repeat(500), 'c'.repeat(150), 'c'.repeat(40)]));
    bundle.pack.packItems([style, ...cast], [def('文风', ['style'], 1, { whole: true }), def('人物', ['characters'], 2)], 4000);
    assert.equal(style.status, 'degraded', '整份放不下降精简');
    assert.ok(cast.every(live), JSON.stringify(cast.map((c) => c.status)));
  });

  test('保底最多留三成：低一级要得再多，高一级也有七成', () => {
    const style = item('style', 'style', 1, ['s'.repeat(2600)]);
    const lines = Array.from({ length: 100 }, (_, k) => item(`l${k}`, 'lore', 2, ['l'.repeat(300), 'l'.repeat(60)]));
    bundle.pack.packItems([style, ...lines], [def('文风', ['style'], 1, { whole: true }), def('设定', ['lore'], 2)], 4000);
    assert.equal(style.status, 'included');
  });

  test('块内要紧的条目全员拿到最精简之后最先升整张', () => {
    const lead = item('主角', 'characters', 2, ['L'.repeat(400), 'L'.repeat(100), 'L'.repeat(30)], { core: true });
    const others = Array.from({ length: 4 }, (_, k) => item(`o${k}`, 'characters', 2, ['o'.repeat(400), 'o'.repeat(100), 'o'.repeat(30)]));
    bundle.pack.packItems([...others, lead], [def('人物', ['characters'], 2)], 650);
    assert.equal(lead.level, 'full');
    assert.ok(others.every(live), '要紧的升整张也不挤掉别人');
  });

  test('同级块间按台阶分：人物全员要点先于设定整条', () => {
    const cast = Array.from({ length: 6 }, (_, k) => item(`c${k}`, 'characters', 2, ['c'.repeat(600), 'c'.repeat(200), 'c'.repeat(40)]));
    const lore = Array.from({ length: 6 }, (_, k) => item(`l${k}`, 'lore', 2, ['l'.repeat(600), 'l'.repeat(40)]));
    const facts = Array.from({ length: 40 }, (_, k) => ({ ...item(`f${k}`, 'facts', 2, ['f'.repeat(60)]), kind: 'fact' }));
    bundle.pack.packItems(
      [...cast, ...lore, ...facts],
      [def('人物', ['characters'], 2), def('设定', ['lore'], 2), def('事实', ['facts'], 2, { share: 0.4 })],
      3200
    );
    assert.ok(cast.every((c) => c.level === 'essential' || c.level === 'full'), JSON.stringify(cast.map((c) => c.level)));
    assert.ok(lore.every(live), '设定每条至少一句话');
    assert.ok(facts.filter(live).length > 0 && facts.filter(live).length < 40, String(facts.filter(live).length));
  });

  test('列表块（一条一行的事实、梗概）第一台阶只算第一条，和人物要点同一台阶平分，不先占满自己的上限', () => {
    const cast = Array.from({ length: 6 }, (_, k) => item(`c${k}`, 'characters', 2, ['c'.repeat(600), 'c'.repeat(200), 'c'.repeat(40)]));
    const facts = Array.from({ length: 60 }, (_, k) => ({ ...item(`f${k}`, 'facts', 2, ['f'.repeat(60)]), kind: 'fact' }));
    const recap = Array.from({ length: 30 }, (_, k) => ({ ...item(`r${k}`, 'recap', 2, ['r'.repeat(60)]), kind: 'recap' }));
    bundle.pack.packItems(
      [...cast, ...facts, ...recap],
      [def('人物', ['characters'], 2), def('事实', ['facts'], 2, { share: 0.4 }), def('梗概', ['recap'], 2, { share: 0.2 })],
      3000
    );
    // 事实、梗概整份算进第一台阶的话，它们先占满四成、两成，人物只剩 5 人有要点。
    assert.deepEqual(cast.map((c) => c.level), Array(6).fill('essential'));
    assert.ok(facts.some(live) && recap.some(live));
  });

  test('列表块的 least：挤的时候也先保前几条，没写只保一条；保底有限，人物照样每人一行', () => {
    const kept = (least) => {
      const cast = Array.from({ length: 12 }, (_, k) => item(`c${k}`, 'characters', 2, ['c'.repeat(600), 'c'.repeat(200), 'c'.repeat(40)]));
      const facts = Array.from({ length: 40 }, (_, k) => ({ ...item(`f${k}`, 'facts', 2, ['f'.repeat(60)]), kind: 'fact' }));
      bundle.pack.packItems([...cast, ...facts], [def('人物', ['characters'], 2), def('事实', ['facts'], 2, least ? { least } : {})], 1000);
      assert.ok(cast.every(live), '人物每人一行');
      return facts.filter(live).length;
    };
    assert.ok(kept(6) >= 6, String(kept(6)));
    assert.ok(kept(6) < 40);
  });

  test('packOrder 只管谁先占位，条目顺序不变；没写的按登记顺序', () => {
    const facts = [3, 1, 2, undefined].map((packOrder, k) => ({ ...item(`f${k}`, 'facts', 2, ['f'.repeat(60)], packOrder === undefined ? {} : { packOrder }), kind: 'fact' }));
    bundle.pack.packItems(facts, [def('事实', ['facts'], 2)], 200);
    assert.deepEqual(facts.map((f) => f.id), ['f0', 'f1', 'f2', 'f3']);
    assert.deepEqual(facts.filter(live).map((f) => f.id), ['f1', 'f2', 'f3'], '没写的算 0，最先；再 1、2');
  });
});

describe('精简档 outlineOf：各节标题加首句', () => {
  const { outlineOf } = loadModule('src/core/context/layers/render.ts');

  test('段落取首句，列表取每条首句，截掉的节尾补「……」，没截的不补', () => {
    const text = [
      '开头没有标题的一段。第二句不要。',
      '## 句式',
      '短句为主！长句少用。',
      '第二段整段不要。',
      '## 禁用',
      '- 不用「顿时」。理由不要。',
      '- 不写评论',
      '  - 嵌套的不要',
      '列表后的段不要。',
      '## 只有一句',
      '就这一句。',
    ].join('\n');
    assert.equal(
      outlineOf(text),
      ['开头没有标题的一段。……', '## 句式', '短句为主！……', '## 禁用', '- 不用「顿时」。', '- 不写评论……', '## 只有一句', '就这一句。'].join('\n')
    );
  });

  test('引号收在句末之后：「……。」整个带上', () => {
    assert.equal(outlineOf('他说「走吧。」然后走了。'), '他说「走吧。」……');
  });
});
