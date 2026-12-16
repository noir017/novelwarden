/**
 * 细纲分视图与「近—中—远」剧情回顾（core/context/layers/recap.ts、artifacts.ts、background.ts、tools/novel/brief.ts）。
 *
 * 夹具：40 章长篇，第 1–30、32–38 章已同步（每章细纲带「状态变更」与带证据的「连续性事实」），第 31 章只有计划；第 35 章细纲的
 * 「设定」点名一条已建条目与一条还没条目的；全文大纲分三段（第 1–15、16–30、31–45 章），第三段写着第 35 章之后的剧透。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 正文阶段（write / brief）的本章细纲不带连续性事实、明细注一句；讨论照带 | 重写已同步章时旧稿原句会漏给模型 |
 * | brief 本章细纲的「设定」已有条目的只列名字，没条目的照列；只要 plot 一块时照列 | 与「相关设定」去重，未建条目保持可见 |
 * | 前几章细纲不带状态变更；带了全文的章只留一行梗概（write 退回预算、brief 换候选）；brief 预算紧时降成一行而不整章丢 | 处境由角色层现算；与全文去重 |
 * | 远景只带区间整段在 N 之前的段，跨过 N 的段不带并写进明细 / 省略；剧透词一个字不出 | 严格 asOf < N |
 * | 中景：没被带上的段覆盖、又早于前几章细纲窗口的章一章一行梗概（含跨过 N 那一段里 N 之前的章），没同步的标计划；按详细度封顶 | 0 token 衔接远景与近景 |
 * | 远景给近景让位：和前几章细纲窗口重叠的段只给一行（write、brief 都是），窗口前的章中景补上；中景补不全时照旧整段；discuss 没窗口不受影响；sample-novel 第 4 章第 1–3 章不再三份全文 | 同一段剧情在全文大纲、前几章细纲、上一章全文各出现一次 |
 * | 旧版全文大纲（没有区间）覆盖到的章不早于 N 时整份不带、写明原因，中景补上 | 兼容老文件又防剧透 |
 * | brief 的 recap 块（sections=recap）；连续同步领先全文大纲超过 15 章时切片头提示一句，不调模型 | 第 4 条：不偷偷烧 token |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, loadModule } = require('../../helpers/load');
const { makeTempProject, copyFixture } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const { hash } = loadModule('src/core/model/fs.ts');

const N = 40;
const UNSYNCED = 31;
const SPOILER = '第三段独有的剧透：林昭其实是宗主';
const SEGMENTS = [
  '## 第 1–15 章 · 入门\n\n林昭拜入青云宗，过了外门考核。',
  '## 第 16–30 章 · 下山\n\n林昭下山查旧案，在青崖镇结识沈青。',
  `## 第 31–45 章 · 真相\n\n${SPOILER}。`,
].join('\n\n');

let bundle;
let t;
let project;
let ctx;

const pad = (no) => String(no).padStart(3, '0');
const plotRel = (no) => `.novelwarden/summaries/${pad(no)}-第${no}章.md`;
const bodyOf = (no) => `林昭走到第 ${no} 章的路口。旧稿原句${no}号：血顺着左臂往下淌。`;

function writeChapter(no, { synced = true, lore = '' } = {}) {
  const body = bodyOf(no);
  t.write(`chapters/${pad(no)}-第${no}章.txt`, `${body}\n`);
  const fm = synced ? `sourceHash: ${hash(body)}\ncast: [林昭]\n` : '';
  t.write(
    plotRel(no),
    `---\nno: ${no}\ntitle: 第${no}章\n${fm}---\n\n# 第${no}章 第${no}章\n\n` +
      `## 梗概\n\n第${no}章梗概：林昭走过第 ${no} 个路口。\n\n## 出场人物\n\n林昭\n\n` +
      `## 关键事件\n\n- 第${no}章关键事件甲\n- 第${no}章关键事件乙\n\n` +
      `## 状态变更\n\n- 林昭：第${no}章之后的处境\n\n` +
      `## 连续性事实\n\n${synced ? `- 林昭左臂带伤 〔证据：「旧稿原句${no}号：血顺着左臂往下淌」〕` : '（待补充）'}\n` +
      (lore ? `\n## 设定\n\n${lore}\n` : '')
  );
}

async function plotOf(no) {
  return (await project.listPlots()).find((p) => p.no === no);
}

async function build(mode, no, extra = {}, config = {}) {
  const plot = await plotOf(no);
  const request = { mode, target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: no, ask: mode === 'brief' ? '' : '写。', ...extra };
  const cfg =
    mode === 'brief'
      ? bundle.recipes.briefConfig({ fullTextChapters: 0, ...config })
      : { contextWindow: 200000, maxOutputTokens: 4096, temperature: 0.8, contextDetail: 3, ...config };
  return bundle.builder.buildContext(project, mode === 'brief' ? { charBudget: 24000, ...request } : request, cfg);
}

const ofLayer = (built, layer) => built.items.filter((i) => i.layer === layer);
const live = (i) => i.status === 'included' || i.status === 'degraded';
const briefTool = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief').run(ctx, args);
const section = (text, title) => {
  const from = text.indexOf(`## ${title}`);
  const next = text.indexOf('\n## ', from + 1);
  return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
};

async function setGlobal(content, through) {
  await new bundle.ws.Workspace(project).writeGlobalSummary(content, through);
  project.invalidate();
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'recap' });
  project = t.project;
  t.write('.novelwarden/lore/青云宗.md', '---\ntitle: 青云宗\nkeywords: []\nbrief: 林昭拜入的宗门\n---\n\n# 青云宗\n\n## 概要\n\n山门在云里。\n');
  for (let no = 1; no <= N; no++) {
    writeChapter(no, {
      synced: no !== UNSYNCED && no <= 38,
      lore: no === 35 ? '- 青云宗〔势力〕：本章确立门规\n- 黑水潭〔地点〕：本章新出现的深潭' : '',
    });
  }
  project.invalidate();
  await setGlobal(SEGMENTS, 45);
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('本章细纲（plotSelf）：正文阶段剥连续性事实', () => {
  for (const mode of ['write', 'brief']) {
    test(`${mode}：不带「连续性事实」与旧稿原句，明细注一句`, async () => {
      const [self] = ofLayer(await build(mode, 35), 'plotSelf');
      assert.ok(live(self), self.status);
      assert.ok(!self.text.includes('连续性事实') && !self.text.includes('旧稿原句35号'), self.text);
      assert.ok(self.text.includes('第35章梗概'), self.text);
      assert.ok(self.note && self.note.includes('写正文不带「连续性事实」'), self.note);
    });
  }

  test('discuss：照带，不注', async () => {
    const [self] = ofLayer(await build('discuss', 35), 'plotSelf');
    assert.ok(self.text.includes('## 连续性事实') && self.text.includes('旧稿原句35号'), self.text);
    assert.equal(self.note, undefined);
  });

  test('brief：「设定」已有条目的只列名字（说明在相关设定里），没条目的照原样列', async () => {
    const built = await build('brief', 35);
    const [self] = ofLayer(built, 'plotSelf');
    assert.ok(self.text.includes('- 黑水潭〔地点〕：本章新出现的深潭'), self.text);
    assert.ok(self.text.includes('已有条目（条目与本章说明见「相关设定」）：青云宗〔势力〕'), self.text);
    assert.ok(!self.text.includes('本章确立门规'), self.text);
    const lore = ofLayer(built, 'lore').find((i) => i.id === 'lore:青云宗');
    assert.ok(lore.variants.every((v) => v.text.includes('本章：本章确立门规')), JSON.stringify(lore.variants));
  });

  test('brief 只要 plot 一块（没要设定）：「设定」照原样列全', async () => {
    const [self] = ofLayer(await build('brief', 35, { onlyLayers: ['plotSelf', 'plotAhead', 'manuscriptFull'] }), 'plotSelf');
    assert.ok(self.text.includes('- 青云宗〔势力〕：本章确立门规'), self.text);
  });

  test('write：设定层不带本章说明，「设定」照原样列全', async () => {
    const [self] = ofLayer(await build('write', 35), 'plotSelf');
    assert.ok(self.text.includes('- 青云宗〔势力〕：本章确立门规'), self.text);
  });
});

describe('前几章细纲（plotPrev）：去掉状态变更，带了全文的只留一行梗概', () => {
  test('brief：梗概 + 关键事件 → 一行梗概两档，不带状态变更', async () => {
    const items = ofLayer(await build('brief', 35), 'plotPrev');
    assert.deepEqual(items.map((i) => i.label.slice(0, 6)), ['第 32 章', '第 33 章', '第 34 章']);
    for (const i of items) {
      assert.deepEqual(i.variants.map((v) => v.level), ['full', 'line']);
      assert.ok(!i.variants[0].text.includes('状态变更') && i.variants[0].text.includes('关键事件'), i.variants[0].text);
      assert.ok(!i.variants[1].text.includes('关键事件') && i.variants[1].text.includes('梗概：林昭走过'), i.variants[1].text);
    }
  });

  test('brief 附上一章全文：上一章那一条只剩一行梗概，更早的照旧', async () => {
    const items = ofLayer(await build('brief', 35, {}, { fullTextChapters: 1 }), 'plotPrev');
    const last = items.find((i) => i.label.startsWith('第 34 章'));
    assert.equal(last.level, 'line');
    assert.ok(!last.text.includes('关键事件') && last.note.includes('正文全文已带上'), `${last.text}｜${last.note}`);
    assert.equal(items.find((i) => i.label.startsWith('第 33 章')).level, 'full');
  });

  test('brief 预算紧：前几章细纲降成一行梗概，不整章丢', async () => {
    const only = { onlyLayers: ['plotSelf', 'plotPrev', 'manuscriptFull'] };
    // 按实测长度取一个「全给放不下、全降一行放得下」的预算。
    const roomy = await build('brief', 35, only);
    const len = (i, k) => i.variants[k].text.length + 2;
    const self = '## 本章细纲\n\n\n'.length + ofLayer(roomy, 'plotSelf')[0].variants[0].text.length;
    const prev = ofLayer(roomy, 'plotPrev');
    const line = prev.reduce((n, i) => n + len(i, 1), 0);
    const full = prev.reduce((n, i) => n + len(i, 0), 0);
    assert.ok(full - line > 20, `${full} / ${line}`);
    const built = await build('brief', 35, { charBudget: self + '## 前几章细纲\n\n\n'.length + line + 10, ...only });
    const items = ofLayer(built, 'plotPrev');
    assert.ok(items.every(live), items.map((i) => i.status).join());
    assert.ok(items.some((i) => i.level === 'line'), items.map((i) => i.level).join());
  });

  test('write：带了全文的近章只留一行梗概并退回预算；没带全文的照旧两节', async () => {
    const built = await build('write', 35);
    const full = ofLayer(built, 'manuscriptFull').filter(live).map((i) => i.id);
    assert.deepEqual(full, ['manuscriptFull:34', 'manuscriptFull:33']);
    const prev = ofLayer(built, 'plotPrev');
    const byNo = (no) => prev.find((i) => i.label.startsWith(`第 ${no} 章`));
    for (const no of [33, 34]) {
      assert.equal(byNo(no).level, 'line', byNo(no).text);
      assert.ok(byNo(no).note.includes('正文全文已带上'), byNo(no).note);
    }
    assert.equal(byNo(32).level, 'full');
    assert.ok(!byNo(32).text.includes('状态变更') && byNo(32).text.includes('关键事件'), byNo(32).text);
    const user = built.messages[1].content;
    assert.ok(!user.includes('第34章关键事件甲') || user.indexOf('第34章关键事件甲') > user.indexOf('# 前文正文'), '第 34 章关键事件只在全文里');
  });
});

describe('远景：分段全文大纲只带区间整段在第 N 章之前的段', () => {
  test('brief 第 35 章：带 1–15、16–30 两段（近的先交），31–45 跨过本章不带、写明由前情梗概补上', async () => {
    const built = await build('brief', 35);
    const g = ofLayer(built, 'globalSummary');
    assert.deepEqual(g.filter((i) => i.variants).map((i) => i.id), ['globalSummary:16:30', 'globalSummary:1:15']);
    const design = g.find((i) => i.id === 'design:globalSummary');
    assert.equal(design.status, 'excluded');
    assert.ok(design.note.includes('第 31–45 章 跨过或晚于第 35 章') && design.note.includes('第 31–34 章由前情梗概一章一行补上'), design.note);
    const all = built.items.flatMap((i) => [i.text, ...(i.variants ?? []).map((v) => v.text)]).join('\n');
    assert.ok(!all.includes(SPOILER), '剧透词不许出现');
  });

  test('write 第 20 章（回头重写）：只带 1–15；消息里按章号从早到晚', async () => {
    const built = await build('write', 20);
    assert.deepEqual(ofLayer(built, 'globalSummary').filter(live).map((i) => i.id), ['globalSummary:1:15']);
    const user = built.messages[1].content;
    assert.ok(user.includes('# 全文大纲（只含本章之前已完结的阶段）') && user.includes('林昭拜入青云宗'), user.slice(0, 400));
    assert.ok(!user.includes('结识沈青') && !user.includes(SPOILER));
  });

  test('write 第 40 章：近的先交，消息里按章号从早到晚排；31–45 仍跨过本章', async () => {
    const built = await build('write', 40);
    assert.deepEqual(ofLayer(built, 'globalSummary').filter(live).map((i) => i.id), ['globalSummary:16:30', 'globalSummary:1:15']);
    const user = built.messages[1].content;
    assert.ok(user.indexOf('第 1–15 章') < user.indexOf('第 16–30 章'), user.slice(0, 600));
    assert.ok(!user.includes(SPOILER));
  });

  test('全书讨论（discuss · 全书）：三段都带', async () => {
    const built = await bundle.builder.buildContext(
      project,
      { mode: 'discuss', target: { kind: 'book' }, ask: '聊聊。' },
      { contextWindow: 200000, maxOutputTokens: 4096, temperature: 0.8, contextDetail: 3 }
    );
    assert.equal(ofLayer(built, 'globalSummary').filter(live).length, 3);
    assert.ok(built.messages[1].content.includes(SPOILER));
  });
});

describe('远景给近景让位：和前几章细纲窗口重叠的段只给一行', () => {
  const lineOnly = (i) => i.variants.length === 1 && i.variants[0].level === 'line';
  const recapNos = (built) => [...ofLayer(built, 'recap').filter(live).map((i) => i.text).join('\n').matchAll(/第 (\d+) 章《/g)].map((m) => Number(m[1]));
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

  test('brief 第 32 章：16–30 与窗口 29–31 重叠只交一行，16–28 由前情梗概补上；1–15 照旧整段；说明写进明细', async () => {
    const built = await build('brief', 32);
    const g = ofLayer(built, 'globalSummary');
    assert.ok(lineOnly(g.find((i) => i.id === 'globalSummary:16:30')), JSON.stringify(g.map((i) => [i.id, i.variants?.length])));
    assert.equal(g.find((i) => i.id === 'globalSummary:1:15').variants.length, 2);
    assert.deepEqual(recapNos(built).sort((a, b) => a - b), range(16, 28));
    const note = g.find((i) => i.id === 'supplement:globalSummary').note;
    assert.ok(note.includes('全文大纲的 第 16–30 章与前几章细纲（第 29–31 章）重叠，只给一行') && note.includes('第 16–28 章由前情梗概一章一行补上'), note);
  });

  test('write 第 32 章也一样（write 有变化）：16–30 只带一行，16–28 进前情梗概', async () => {
    const built = await build('write', 32);
    const seg = ofLayer(built, 'globalSummary').find((i) => i.id === 'globalSummary:16:30');
    assert.equal(seg.status, 'included');
    assert.ok(seg.text.startsWith('- 第 16–30 章 · 下山：'), seg.text);
    assert.deepEqual(recapNos(built), range(16, 28));
  });

  test('中景补不全（详细度「精简」最多 10 章，窗口前有 13 章）：照旧整段带，不降', async () => {
    const built = await build('write', 32, {}, { contextDetail: 1 });
    const seg = ofLayer(built, 'globalSummary').find((i) => i.id === 'globalSummary:16:30');
    assert.equal(seg.variants.length, 2);
    assert.ok(!ofLayer(built, 'globalSummary').some((i) => i.id === 'supplement:globalSummary'));
  });

  test('discuss 没有前几章细纲窗口：不受影响', async () => {
    const plot = await plotOf(32);
    const built = await bundle.builder.buildContext(
      project,
      { mode: 'discuss', target: { kind: 'manuscript', plotRelPath: plot.relPath }, ask: '聊聊。' },
      { contextWindow: 200000, maxOutputTokens: 4096, temperature: 0.8, contextDetail: 3 }
    );
    assert.equal(ofLayer(built, 'globalSummary').find((i) => i.id === 'globalSummary:16:30').variants.length, 2);
  });
});

describe('中景：前情梗概带（0 token）', () => {
  test('brief 第 35 章：只列第 31 章（16–30 已在远景里，32–34 在前几章细纲里），没同步的标计划', async () => {
    const lines = ofLayer(await build('brief', 35), 'recap').filter((i) => i.variants).map((i) => i.variants[0].text);
    assert.deepEqual(lines, ['- 第 31 章《第31章》（计划，未同步）：第31章梗概：林昭走过第 31 个路口。']);
  });

  test('write 第 20 章：跨过本章那一段里第 16 章补上（17–19 在前几章细纲里）', async () => {
    const recap = ofLayer(await build('write', 20), 'recap')[0];
    assert.equal(recap.status, 'included');
    assert.equal(recap.text, '- 第 16 章《第16章》：第16章梗概：林昭走过第 16 个路口。');
  });

  test('没有全文大纲时按详细度封顶（精简 10 章），从近到远取、按章号排，多的写进说明', async () => {
    await setGlobal('## 主线进展\n\n（尚未生成。）', 0);
    try {
      const built = await build('write', 35, {}, { contextDetail: 1 });
      const recap = ofLayer(built, 'recap')[0];
      const nos = [...recap.text.matchAll(/第 (\d+) 章《/g)].map((m) => Number(m[1]));
      assert.deepEqual(nos, [24, 25, 26, 27, 28, 29, 30, 31, 32, 33]);
      assert.ok(recap.note.includes('更早还有 23 章没进全文大纲、也没列（前情梗概最多 10 章'), recap.note);
      assert.ok(built.messages[1].content.includes('# 前情梗概（更早的章，一章一行，没进全文大纲的部分）'));
    } finally {
      await setGlobal(SEGMENTS, 45);
    }
  });
});

describe('旧版全文大纲（没有章号区间）', () => {
  const LEGACY = '## 主线进展\n\n旧版大纲：一直写到第 30 章的事。';

  before(() => setGlobal(LEGACY, 30));
  after(() => setGlobal(SEGMENTS, 45));

  test('覆盖到的章不早于 N（重写第 20 章）：整份不带、写明原因，中景从第 16 章往前补满 16 章', async () => {
    const built = await build('write', 20);
    assert.equal(ofLayer(built, 'globalSummary').filter(live).length, 0);
    const design = ofLayer(built, 'globalSummary').find((i) => i.id === 'design:globalSummary');
    assert.ok(design.note.includes('旧版（没有章号区间）覆盖到第 30 章、不早于第 20 章'), design.note);
    const recap = ofLayer(built, 'recap')[0];
    assert.equal([...recap.text.matchAll(/第 (\d+) 章《/g)].length, 16);
  });

  test('覆盖到的章早于 N（第 35 章）：带上，中景只补第 31 章', async () => {
    const built = await build('brief', 35);
    const g = ofLayer(built, 'globalSummary').find((i) => i.id === 'globalSummary');
    assert.ok(g.variants[0].text.includes('旧版大纲') && g.label.includes('截至第 30 章'), g.label);
    assert.deepEqual(
      ofLayer(built, 'recap')
        .filter((i) => i.variants)
        .map((i) => i.id),
      ['recap:31']
    );
  });
});

describe('brief 工具：recap 块与全文大纲落后提示', () => {
  test('sections=recap：两块都在（全文大纲在前、前情梗概在后），跨过本章的段写进「省略」', async () => {
    const r = await briefTool({ chapter: 35, sections: 'recap', maxChars: 6000 });
    assert.equal(r.error, undefined, r.error);
    const far = section(r.text, '全文大纲（只含本章之前已完结的阶段');
    const mid = section(r.text, '前情梗概（更早没进全文大纲的章');
    assert.ok(far.includes('#### 第 16–30 章 · 下山') && far.includes('#### 第 1–15 章 · 入门'), far);
    assert.ok(far.indexOf('第 16–30 章') < far.indexOf('第 1–15 章'), '从近到远');
    assert.ok(mid.includes('- 第 31 章《第31章》（计划，未同步）'), mid);
    assert.ok(r.text.indexOf('## 全文大纲') < r.text.indexOf('## 前情梗概'));
    assert.ok(section(r.text, '省略').includes('第 31–45 章 跨过或晚于第 35 章'), r.text);
    assert.ok(!r.text.includes(SPOILER));
  });

  test('缺省全给时 recap 两块排在相关人物之后、前几章细纲之前', async () => {
    const r = await briefTool({ chapter: 35, prevChapters: 0, maxChars: 24000 });
    const at = (title) => r.text.indexOf(`## ${title}`);
    assert.ok(at('相关人物') < at('全文大纲') && at('全文大纲') < at('前情梗概') && at('前情梗概') < at('前几章细纲'), r.text.slice(0, 2000));
  });

  test('全文大纲没落后（覆盖到 45 章）：不提示', async () => {
    const r = await briefTool({ chapter: 35, sections: 'plot' });
    assert.ok(!r.text.includes('还没进全文大纲'), r.text.split('\n').slice(0, 8).join('\n'));
  });

  test('连续同步领先全文大纲超过 15 章：切片头温和提示一句（可重建或 write global append），不调模型', async () => {
    await setGlobal('## 第 1–10 章\n\n林昭拜入青云宗。', 10);
    try {
      const r = await briefTool({ chapter: 35, sections: 'plot' });
      const head = r.text.split('\n## ')[0];
      assert.ok(head.includes('提示：第 11–30 章（20 章）已同步、还没进全文大纲'), head);
      assert.ok(head.includes('write target=global mode=append') && head.includes('## 第 11–30 章'), head);
      // 第 20 章之前只连续同步到第 19 章：领先 9 章，不提示。
      const early = await briefTool({ chapter: 20, sections: 'plot' });
      assert.ok(!early.text.includes('还没进全文大纲'), early.text.split('\n').slice(0, 8).join('\n'));
    } finally {
      await setGlobal(SEGMENTS, 45);
    }
  });

  test('sample-novel 第 4 章：第 1–3 章剧情不再三份全文重复（旧版全文大纲整段落在窗口里，只给一行）', async () => {
    const tf = copyFixture('recap-sample');
    try {
      const p = bundle.project.NovelProject.open(tf.dir);
      const tool = bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief');
      const r = await tool.run({ ...ctx, project: p, workspace: new bundle.ws.Workspace(p) }, { chapter: 4 });
      assert.equal(r.error, undefined, r.error);
      const far = section(r.text, '全文大纲（只含本章之前已完结的阶段');
      assert.equal(far.trim().split('\n').length, 2, far);
      assert.ok(far.includes('\n- 全文大纲（截至第 3 章）：连日大雨的第三天傍晚') && !far.includes('#### 主线进展'), far);
      // 第 3 章的事：全文大纲那一段原文不再出现；前几章细纲只留一行梗概（上一章全文已附），正文全文一份。
      assert.ok(!r.text.includes('灯下认出是镇口那个年轻守卫'), r.text);
      assert.ok(section(r.text, '前几章细纲').includes('【第 3 章 · 夜访 · 上文 · 已同步】年轻守卫夜里潜入林昭房间摸令牌'), r.text);
      assert.ok(section(r.text, '上一章全文').includes('是镇口那个年轻守卫。'), r.text);
      assert.ok(section(r.text, '省略').includes('全文大纲（截至第 3 章）与前几章细纲（第 1–3 章）重叠，只给一行'), r.text);
    } finally {
      cleanup(tf.dir);
    }
  });

  test('sections 认 recap，不认的照旧报错', async () => {
    const tool = bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief');
    assert.equal(tool.check({ chapter: 3, sections: 'recap,prev' }), undefined);
    assert.ok(tool.check({ chapter: 3, sections: 'recapx' }).includes('不认识'));
  });
});
