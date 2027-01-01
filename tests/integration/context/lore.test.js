/**
 * `lore` 层（设定名录，2026-10-18）：几百条设定的书，先排序、再分两种形态装、按上下文详细度封顶。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 本章细纲「设定」一节点名的整条带，关键词命中的也整条带 | 写这一章最用得上的就是这几条 |
 * | 常驻底盘（`alwaysInclude: true`）不靠点名与命中也整条带、排最前 | 贯穿全书的底层规则每章都要；与 brief 同一份口径 |
 * | 关键词命中按最长匹配：「圣地秘境」里的「秘境」不算 | 上位概念不挤掉具体那几条的整条名额 |
 * | 前几章定稿出现过的只带一句话 | 够提醒有这个东西，不挤预算 |
 * | 整条后面跟水位之后的新事实（只到本章之前） | 条目落后于正文时模型照样拿得到新的那几句 |
 * | 底稿含到本章或更晚（`baseThrough`）时 note 提醒可能剧透 | 回头重写前面的章时，底稿里有之后的事 |
 * | 整条超了上限降成一句话、一句话超了上限丢，都写原因 | 第 2 条：不静默截断 |
 * | 排细纲时其余条目列一览（近几章出现过的在前），超了的并成一条 | 规划时照抄已有的名字；写到后面开篇的高频词不霸屏；几百条不逐条刷明细 |
 * | 续写那几轮也带（只带点名与命中的） | 从前续写一条设定都不带 |
 * | 取消勾选的不占名额 | 作者排除一条，后面的补上来 |
 * | 整条的空行隔开，一句话的并成一张清单 | 消息里好读 |
 * | 架构层只有设定清单（分类表 + 已有条目一览，空目录也算）与世界观（点名的）带设定 | 清单要照用目录、照抄名字；配置、前提、角色图谱在设定之前 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const WRITE = { stage: 'manuscript', capability: 'generate' };
const PLAN = { stage: 'plot', capability: 'generate' };

const config = (contextDetail = 3) => ({
  providers: [{ id: 'p', kind: 'openai', baseUrl: 'https://x/v1', models: [{ name: 'm' }] }],
  model: 'p/m',
  contextWindow: 128000,
  maxOutputTokens: 4096,
  temperature: 0.8,
  chaptersDir: 'chapters',
  draftsDir: 'drafts',
  summaryBatchSize: 15,
  requestTimeoutMs: 300000,
  contextDetail,
});

const pad3 = (n) => String(n).padStart(3, '0');
const PLOT = (no) => `.novelwarden/summaries/${pad3(no)}-第${no}章.md`;

function plotText(no, { finalized = true, events = '- 林昭往前走。', lore, facts } = {}) {
  return [
    '---',
    `no: ${no}`,
    `title: 第${no}章`,
    ...(finalized ? [`sourceHash: h${no}`] : []),
    '---',
    '',
    `# 第${no}章 第${no}章`,
    '',
    '## 梗概',
    '',
    '往下查。',
    '',
    '## 关键事件',
    '',
    events,
    '',
    '## 连续性事实',
    '',
    facts ?? '（待补充）',
    ...(lore === undefined ? [] : ['', '## 设定', '', lore]),
    '',
  ].join('\n');
}

function entry(title, { keywords = [], brief = '', body = '', updatedThrough, baseThrough } = {}) {
  return [
    '---',
    `title: ${title}`,
    `keywords: [${keywords.join(', ')}]`,
    ...(brief ? [`brief: ${brief}`] : []),
    ...(updatedThrough !== undefined ? [`updatedThrough: ${updatedThrough}`] : []),
    ...(baseThrough !== undefined ? [`baseThrough: ${baseThrough}`] : []),
    '---',
    '',
    `# ${title}`,
    '',
    body,
    '',
  ].join('\n');
}

let bundle;
let t;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    builder: './src/core/context/builder.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost().host);
  t = await makeTempProject(bundle.project, { prefix: 'loreLayer', title: '设定测试' });
  for (let no = 1; no <= 4; no++) {
    t.write(`chapters/${pad3(no)}-第${no}章.md`, `# 第${no}章\n\n第${no}章的正文。\n`);
  }
  t.write(
    '.novelwarden/lore/地域/青崖镇.md',
    entry('青崖镇', { keywords: ['青崖'], brief: '偏僻小镇', body: '镇口设卡。', updatedThrough: 1, baseThrough: 1 })
  );
  t.write('.novelwarden/lore/信物/崖字令牌.md', entry('崖字令牌', { keywords: ['令牌'], body: '木牌，残缺的崖字。' }));
  t.write('.novelwarden/lore/宗门/正道/青云宗.md', entry('青云宗', { brief: '正道第一宗', body: '剑修。' }));
  t.write('.novelwarden/lore/地域/后山.md', entry('后山', { brief: '后山禁地', body: '有阵法。' }));
  t.write('.novelwarden/lore/过所.md', entry('过所', { brief: '出入凭证', body: '镇口查验。' }));

  t.write(PLOT(1), plotText(1, { lore: '- 青崖镇〔地域〕：镇口查过所\n- 后山〔地域〕' }));
  t.write(
    PLOT(2),
    plotText(2, { lore: '- 青崖镇：七年前大火\n- 青云宗〔宗门/正道〕', facts: '- 青崖镇的城门被烧毁' })
  );
  t.write(PLOT(3), plotText(3, { lore: '- 后山' }));
  t.write(PLOT(4), plotText(4, { finalized: false, events: '- 林昭回到青崖，摸了摸怀里。', lore: '- 崖字令牌〔信物〕：不止一块' }));
  t.project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

function build(no, extra = {}, detail = 3) {
  return bundle.builder.buildContext(
    t.project,
    { mode: 'write', target: { kind: 'manuscript', plotRelPath: PLOT(no) }, ask: '', targetWords: 1200, ...extra },
    config(detail)
  );
}

const loreItems = (b) => b.items.filter((i) => i.kind === 'lore');
const byLabel = (b, title) => loreItems(b).find((i) => i.label === `设定 · ${title}`);
const userOf = (b) => b.messages[b.messages.length - 1].content;

describe('写第 4 章正文', () => {
  let b;
  before(async () => {
    b = await build(4);
  });

  test('本章细纲点名的、关键词命中的整条带；前两章定稿出现过的只带一句话；无关的不带', () => {
    assert.deepEqual(
      loreItems(b).map((i) => [i.label, i.status]),
      [
        ['设定 · 崖字令牌', 'included'],
        ['设定 · 青崖镇', 'included'],
        ['设定 · 后山', 'included'],
        ['设定 · 青云宗', 'included'],
      ]
    );
    assert.equal(byLabel(b, '崖字令牌').note, '本章细纲的设定里有「崖字令牌」');
    assert.equal(byLabel(b, '青崖镇').note, '上下文中出现「青崖」');
    assert.equal(byLabel(b, '后山').note, '第 3 章出现过');
    assert.equal(byLabel(b, '青云宗').note, '第 2 章出现过');
  });

  test('整条：一句话、分类、正文，后面跟水位之后、本章之前的新事实', () => {
    assert.equal(
      byLabel(b, '青崖镇').text,
      [
        '【青崖镇〔地域〕】偏僻小镇',
        '镇口设卡。',
        '第 1 章之后新出现的（还没整合进这一条）：',
        '- 第 2 章：七年前大火',
        '- 第 2 章：青崖镇的城门被烧毁',
      ].join('\n')
    );
    // 没写 brief 的不在标题行上重复正文第一句。
    assert.equal(byLabel(b, '崖字令牌').text, '【崖字令牌〔信物〕】\n木牌，残缺的崖字。');
  });

  test('一句话：名〔分类〕：一句话', () => {
    assert.equal(byLabel(b, '青云宗').text, '- 青云宗〔宗门/正道〕：正道第一宗');
  });

  test('本章细纲带着「设定」一节（计划引入什么），别的细纲不带', () => {
    const self = b.items.find((i) => i.id === `plot:${PLOT(4)}`);
    assert.ok(self.text.endsWith('## 设定\n\n- 崖字令牌〔信物〕：不止一块'), self.text);
    const others = b.items.filter((i) => i.kind === 'plotSummary' && i.text);
    assert.ok(others.every((i) => !i.text.includes('## 设定')), others.map((i) => i.text).join('\n---\n'));
  });

  test('消息里一节：整条的空行隔开，一句话的并成一张清单跟在后面', () => {
    const user = userOf(b);
    const at = user.indexOf('# 相关世界观设定');
    assert.ok(at > 0, user.slice(0, 1500));
    const section = user.slice(at, user.indexOf('\n---\n', at) > 0 ? user.indexOf('\n---\n', at) : undefined);
    assert.ok(section.includes('【崖字令牌〔信物〕】\n木牌，残缺的崖字。\n\n【青崖镇〔地域〕】'), section);
    assert.ok(
      section.includes(
        '其余相关设定（只列一句话；提到它们时沿用这些名字）：\n- 后山〔地域〕：后山禁地\n- 青云宗〔宗门/正道〕：正道第一宗'
      ),
      section
    );
  });
});

describe('回头重写第 1 章', () => {
  test('底稿含到本章或更晚（baseThrough）：note 提醒可能含之后的事；尾巴只到本章之前', async () => {
    const b = await build(1);
    const qing = byLabel(b, '青崖镇');
    assert.equal(qing.status, 'included');
    assert.ok(qing.note.includes('待查：底稿含到第 1 章'), qing.note);
    assert.ok(qing.text.includes('⚠ 待查：底稿含到第 1 章'), qing.text);
    assert.ok(!qing.text.includes('镇口设卡'), qing.text);
    assert.ok(!qing.text.includes('偏僻小镇'), qing.text);
    assert.ok(!qing.text.includes('第 2 章'), qing.text);
  });
});

describe('上限', () => {
  // 命中的先后：本章细纲点名的 → 作者这次说的 → 本章细纲里提到的。整条名额先给最确定要用的。
  test('精简：整条只带 2 条，其余降成一句话并写原因', async () => {
    const b = await build(4, { ask: '青云宗、后山与过所' }, 1);
    const full = loreItems(b).filter((i) => i.status === 'included' && i.text.startsWith('【'));
    assert.deepEqual(
      full.map((i) => i.label),
      ['设定 · 崖字令牌', '设定 · 后山']
    );
    const degraded = loreItems(b).filter((i) => i.status === 'degraded');
    assert.deepEqual(
      degraded.map((i) => i.label),
      ['设定 · 青云宗', '设定 · 过所', '设定 · 青崖镇']
    );
    assert.ok(degraded.every((i) => i.text.startsWith('- ')));
    assert.ok(degraded[0].note.includes('整条的已带满 2 条（上下文详细度「精简」），只带一句话'), degraded[0].note);
  });

  test('取消勾选的不占名额', async () => {
    const b = await build(4, { ask: '青云宗、后山与过所', excludedIds: ['lore:信物/崖字令牌'] }, 1);
    assert.equal(byLabel(b, '崖字令牌').status, 'excluded');
    const full = loreItems(b).filter((i) => i.status === 'included' && i.text.startsWith('【'));
    assert.deepEqual(
      full.map((i) => i.label),
      ['设定 · 后山', '设定 · 青云宗']
    );
  });
});

describe('关键词命中 · 最长匹配', () => {
  let p;
  before(async () => {
    p = await makeTempProject(bundle.project, { prefix: 'loreLayerLongest', title: '最长匹配' });
    p.write('.novelwarden/lore/概念/秘境.md', entry('秘境', { brief: '各处秘境的统称', body: '幻池：水下不能开口。心枝：时间流速 22:90。' }));
    p.write('.novelwarden/lore/秘境/圣地秘境.md', entry('圣地秘境', { brief: '教派的据点', body: '外人进不去。' }));
    p.project.invalidate();
  });
  after(() => {
    if (p) cleanup(p.dir);
  });

  const ask = (text) =>
    bundle.builder.buildContext(p.project, { action: PLAN, target: { kind: 'plot', plotRelPath: PLOT(1) }, ask: text }, config(3));
  const full = (b) => loreItems(b).filter((i) => i.text.startsWith('【')).map((i) => [i.label, i.note]);

  test('「圣地秘境」里的「秘境」不算提到上位概念；单独说「秘境」照样整条带', async () => {
    assert.deepEqual(full(await ask('这一章主角随教众潜入圣地秘境')), [['设定 · 圣地秘境', '上下文中出现「圣地秘境」']]);
    assert.deepEqual(full(await ask('圣地秘境也守秘境的规矩')), [
      ['设定 · 秘境', '上下文中出现「秘境」'],
      ['设定 · 圣地秘境', '上下文中出现「圣地秘境」'],
    ]);
  });
});


describe('常驻底盘（alwaysInclude）', () => {
  let p;
  before(async () => {
    p = await makeTempProject(bundle.project, { prefix: 'loreLayerAlways', title: '常驻底盘' });
    p.write(`chapters/${pad3(1)}-第1章.md`, '# 第1章\n\n第1章的正文。\n');
    p.write(
      '.novelwarden/lore/规则/寿命抽取.md',
      entry('寿命抽取', { brief: '异能以寿命为代价', body: '## 概要\n\n每用一次折寿。\n\n## 暗设\n\n抽走的寿命流向教主。' }).replace(
        '---\n\n#',
        'alwaysInclude: true\n---\n\n#'
      )
    );
    p.write('.novelwarden/lore/地域/后山.md', entry('后山', { brief: '后山禁地', body: '有阵法。' }));
    p.write('.novelwarden/lore/远方王国.md', entry('远方王国', { brief: '海那边的国家', body: '不相干。' }));
    p.write(PLOT(1), plotText(1, { finalized: false, lore: '- 后山〔地域〕' }));
    p.project.invalidate();
  });
  after(() => {
    if (p) cleanup(p.dir);
  });

  test('没点名、没提到也整条带，排在点名的前面；写正文照样去掉暗设；无关的不带', async () => {
    const b = await bundle.builder.buildContext(
      p.project,
      { mode: 'write', target: { kind: 'manuscript', plotRelPath: PLOT(1) }, ask: '', targetWords: 1200 },
      config(3)
    );
    const items = loreItems(b);
    assert.deepEqual(
      items.map((i) => i.label),
      ['设定 · 寿命抽取', '设定 · 后山']
    );
    const always = items[0];
    assert.equal(always.status, 'included');
    assert.ok(always.text.startsWith('【寿命抽取〔规则〕】'), always.text);
    assert.ok(always.note.startsWith('常驻底盘（alwaysInclude）'), always.note);
    assert.ok(!always.text.includes('教主'), always.text);
  });
});
