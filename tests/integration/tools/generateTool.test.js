/**
 * `generate` 工具：agent 的「实际生成」入口。
 *
 * 这里钉六件事，每一件都是这一层特有的（generate 本身的行为由
 * `tests/integration/generation/generate.test.js` 守着）：
 *
 * 1. **产物不回灌**——返回文本里只有形状与 draftId，一个正文字都没有。
 *    三千字正文塞回循环，agent 每走一步重烧一遍。
 * 2. **层由路径决定**：架构三件、大纲、细纲各有自己的路径（细纲在
 *    `.novelwarden/summaries/NNN-标题.md`，与单章摘要并成了一份）；**正文层给章节路径**
 *    （`chapters/NNN-标题.md`），工具按章号去认同号的细纲（细纲号 = 章号），
 *    target 以那份细纲的路径为身份。老工程的中转站、卷纲、`plots/` 路径认不出，一律拦下。
 * 3. **能力由 STAGE_CAPABILITIES 说了算**（discuss / generate / settle / review），`split` 随卷与中转站一起删了；
 *    `settle` 与 `review` 这个工具不做（一个要一段讨论，一个要作者勾选）。
 * 4. **`settle` 明确不支持**：它要沉淀的是一段讨论，而 agent 手上没有。
 * 5. **`history` 恒为空**——混进装配器会把工具调用当成作者的创作要求。
 * 6. **走对话页选定的那个模型**（不传 provider），第 12 条。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

/**
 * 细纲层的应答：单章也用批次合同的单项形式（`{"blueprints":[{…}]}`），字段对到七节。
 * 连续性事实不在合同里（证据要回正文定位，定稿时才有），所以填满也只有 6/7 节。原来的「新增伏笔」删了（叙事线二期：
 * 伏笔写成 threads 里的一条埋，写进叙事线）。
 */
const PLOT_JSON = JSON.stringify({
  blueprints: [
    {
      chapterNumber: 1,
      title: '夜入青云',
      synopsis: '林昭夜探青云宗，想查清令牌的来历。',
      characters: ['林昭'],
      timePlace: '深夜，青云宗山门外',
      keyEvents: ['踩点、失手、翻墙', '收在藏书阁门口。'],
      highlights: ['第三块令牌在墙内等着他'],
      stateChange: '林昭混进了外门',
      threads: [{ line: '', type: '埋', foreshadowing: '令牌的来历', what: '守门弟子认得那块令牌' }],
    },
  ],
});

let bundle;
let t;
let project;
let fake;
let h;
let ctx;
let settings;
/** 工具经 `ctx.report` 说的话（进气泡，不进 agent 上下文）。 */
let reports;
/** 工具经 `ctx.onDelta` 推给前端的正文增量。 */
let deltas;
/** 存进 DraftStore 的草稿。 */
let stored;

const PLOT_REL = '.novelwarden/summaries/001-夜入青云.md';
/** 第 1 章的正文路径。文件还不存在——正文就是要写到这里。 */
const CHAPTER_REL = 'chapters/001-夜入青云.md';
const CONFIG_REL = '.novelwarden/config.md';

let replyFn = () => PLOT_JSON;
const tool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'generate');
const run = (args) => tool().run(ctx, args);
/** 最近一次模型调用里的 system 与 user 两段。 */
const lastSystem = () => fake.calls[fake.calls.length - 1][0].content;
const lastUser = () => {
  const call = fake.calls[fake.calls.length - 1];
  return call[call.length - 1].content;
};

function resetCtx() {
  reports = [];
  deltas = [];
  stored = [];
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { put: (draft, sessionId) => stored.push({ draft, sessionId }) },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report: (m) => reports.push(m),
    onDelta: (d) => deltas.push(d),
  };
  fake.calls.length = 0;
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    plotFile: './src/core/model/plotFile.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });

  settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({
    name: 'standalone',
    supportsVscodeLm: true,
    settings: () => settings,
    overrides: { reviewReplace: undefined },
  });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages, i) => replyFn(messages, i),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'agentgen', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  // 只起了个头的细纲：只写了梗概，「关键事件」空着，所以还不算排过。
  await ws.writePlot({
    no: 1,
    title: '夜入青云',
    upstreamHash: '',
    done: false,
    sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭进入宗门' },
  });
  await project.syncManifest();
  resetCtx();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('对细纲调 generate', () => {
  let r;

  before(async () => {
    resetCtx();
    replyFn = () => PLOT_JSON;
    r = await run({ target: PLOT_REL, capability: 'generate', ask: '排一下这一章' });
  });

  test('没有 error', () => {
    assert.equal(r.error, undefined, r.error);
  });

  test('draft 落进了 store', () => {
    assert.equal(stored.length, 1, JSON.stringify(stored.map((s) => s.draft && s.draft.id)));
  });

  test('draft 按会话分桶', () => {
    assert.equal(stored[0].sessionId, 's1');
  });

  test('draft 是细纲层的产物', () => {
    assert.deepEqual(stored[0].draft.target, { kind: 'plot', plotRelPath: PLOT_REL });
    assert.equal(stored[0].draft.artifact.kind, 'plot');
  });

  test('返回文本里有 draftId', () => {
    assert.ok(r.text.includes(stored[0].draft.id), r.text);
  });

  // 七节里模型答了六节（连续性事实计划时为空）。
  test('返回文本里有形状描述', () => {
    assert.ok(r.text.includes('细纲 · 6/7 节'), r.text);
  });

  test('返回文本里有落点', () => {
    assert.ok(r.text.includes(PLOT_REL), r.text);
  });

  // 这条是本 Task 的核心：三千字正文塞回循环，agent 每走一步重烧一遍。
  test('返回文本里没有正文', () => {
    assert.ok(!r.text.includes('踩点、失手、翻墙'), r.text);
    assert.ok(!r.text.includes('第三块令牌'), r.text);
  });

  // 工具自己不落盘：写不写由调用方当场问作者（`controller` 的落盘卡片）。
  test('返回文本说清了落盘是另一回事', () => {
    assert.ok(r.text.includes('落盘'), r.text);
  });

  test('确实没写盘', async () => {
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(!bundle.plotFile.isPlotFilled(plot.sections), JSON.stringify(plot.sections));
  });

  test('调用一次报一次', () => {
    assert.equal(ctx.usage.calls, 1);
  });

  // 第 4 条：花了多少必须让作者看见。工具说「生成了什么」，
  // 「已用 1/10 次生成」那半句由调用方补——上限只有它知道。
  test('产出了什么在气泡里说出来了', () => {
    assert.ok(reports.some((m) => m.includes('已生成')), JSON.stringify(reports));
  });

  // 工具不该知道上限是多少，说出「1/10」就是又把预算耦合回来了。
  test('工具自己不提上限', () => {
    assert.ok(!reports.join('|').includes('/10'), JSON.stringify(reports));
  });

  test('正文流给了前端', () => {
    assert.ok(deltas.join('').includes('踩点'), JSON.stringify(deltas));
  });

  test('display 给界面画一行', () => {
    assert.ok(r.display && r.display.title.includes('generate'), JSON.stringify(r.display));
  });
});

describe('history 恒为空', () => {
  before(async () => {
    resetCtx();
    replyFn = () => PLOT_JSON;
    await run({ target: PLOT_REL, capability: 'generate', ask: '排一下' });
  });

  // agent 的工具调用不是作者的讨论。混进去，装配器会把 `list .novelwarden/summaries`
  // 当成作者提的创作要求。
  test('装配出的消息里没有工具调用的痕迹', () => {
    const all = JSON.stringify(fake.calls[0]);
    assert.ok(!all.includes('draftId'), all.slice(0, 400));
    assert.ok(!all.includes('toolCall'), all.slice(0, 400));
  });

  test('只调了一次模型', () => {
    assert.equal(fake.calls.length, 1, String(fake.calls.length));
  });
});

/**
 * ★ 一章一纲之后正文直接落 `chapters/`，agent 看到的「这一章」就是那个章节文件。
 * 工具要按章号认出同号的细纲，把它当成正文层的 target——细纲**就是**写正文的依据，
 * 认错了号，模型手上就是另一章的事件。
 */
describe('给章节路径：按章号认成正文层', () => {
  let r;
  let draft;
  let firstCall;

  before(async () => {
    resetCtx();
    replyFn = () => '雨下了三天。山门在雨里。';
    const start = fake.calls.length;
    r = await run({ target: CHAPTER_REL, capability: 'generate', targetWords: 800 });
    draft = stored[0]?.draft;
    // 写得太短会自动续写，最后一次调用是续写那一轮；这里要看的是第一次。
    firstCall = fake.calls[start];
  });

  test('没有 error', () => {
    assert.equal(r.error, undefined, r.error);
  });

  test('是正文层的生成', () => {
    assert.deepEqual(draft.action, { stage: 'manuscript', capability: 'generate' });
  });

  // target 以细纲路径为身份（号会撞、路径不会），这里认的是同号那一份。
  test('target 指向同号的细纲', () => {
    assert.deepEqual(draft.target, { kind: 'manuscript', plotRelPath: PLOT_REL });
  });

  test('系统提示是作者的身份', () => {
    assert.ok(lastSystem().includes('中文长篇小说作者，正在为'), lastSystem().slice(0, 60));
  });

  // 细纲是写正文的依据：认对了号，那一章的细纲就在上下文里。
  test('那一章的细纲进了上下文', () => {
    assert.ok(lastUser().includes('# 细纲'), lastUser().slice(-600));
    assert.ok(lastUser().includes('林昭进入宗门'), lastUser().slice(-600));
  });

  test('目标字数传进了 prompt', () => {
    const user = firstCall[firstCall.length - 1].content;
    assert.ok(user.includes('约 800 字'), user.slice(-400));
  });

  // 三期：写得太短（十来个字对 800 字的目标）就自动续写，续写那一轮带着已写的末尾。
  test('没写够就自动续写', () => {
    assert.ok(draft.length.rounds >= 1, JSON.stringify(draft.length));
    assert.match(lastUser(), /请无缝续写当前章节正文/);
  });

  test('返回文本里的落点是作者给的那个章节路径', () => {
    assert.ok(r.text.includes(`落点：${CHAPTER_REL}`), r.text);
  });

  test('确实没写盘（章节文件还不在）', () => {
    assert.ok(!t.has(CHAPTER_REL));
  });

  // 老工程里只有正文、没有细纲的章：target 落在同号细纲**应该**在的位置，
  // 取正文的标题；写正文的依据退化成空，但层与章号不会认错。
  test('已有正文、还没有细纲的章：target 落在同号细纲应在的位置', async () => {
    t.write('chapters/003-雪夜.md', '# 雪夜\n\n雪下了一夜。\n');
    project.invalidate();
    resetCtx();
    await run({ target: 'chapters/003-雪夜.md', capability: 'generate' });
    assert.deepEqual(stored[0].draft.target, { kind: 'manuscript', plotRelPath: '.novelwarden/summaries/003-雪夜.md' });
  });

  test('章节还不存在、也没有细纲时同样认成正文层', async () => {
    resetCtx();
    await run({ target: 'chapters/002-藏书阁.md', capability: 'generate' });
    const target = stored[0].draft.target;
    assert.equal(target.kind, 'manuscript', JSON.stringify(target));
    assert.ok(target.plotRelPath.startsWith('.novelwarden/summaries/002'), JSON.stringify(target));
  });
});

// 这一章已经有正文时，写法由 writeMode 说：接着写（落盘追加）还是整章重写（落盘覆盖、先对比）。
// 不给就是重写——与对话页主按钮「重写第 N 章」同一条路。
describe('正文层的 writeMode', () => {
  const REL = 'chapters/004-残灯.md';

  before(() => {
    t.write(REL, '# 残灯\n\n灯芯只剩一截。\n');
    project.invalidate();
  });

  test('continue：草稿记成接着写', async () => {
    resetCtx();
    replyFn = () => '他把灯挑亮了一些。';
    const r = await run({ target: REL, capability: 'generate', writeMode: 'continue' });
    assert.equal(r.error, undefined, r.error);
    assert.equal(stored[0].draft.writeMode, 'continue');
  });

  test('rewrite：草稿记成重写', async () => {
    resetCtx();
    replyFn = () => '灯芯只剩一截，他还是没睡。';
    await run({ target: REL, capability: 'generate', writeMode: 'rewrite' });
    assert.equal(stored[0].draft.writeMode, 'rewrite');
  });

  test('不给：已有正文就是重写', async () => {
    resetCtx();
    replyFn = () => '灯芯只剩一截。';
    await run({ target: REL, capability: 'generate' });
    assert.equal(stored[0].draft.writeMode, 'rewrite');
  });

  test('写法认不出：当场报错，不花钱', async () => {
    resetCtx();
    const before = fake.calls.length;
    const r = await run({ target: REL, capability: 'generate', writeMode: 'revise' });
    assert.ok(r.error?.includes('writeMode 只能是'), r.error);
    assert.equal(fake.calls.length, before);
  });

  test('别的层给了 writeMode：当场报错，不花钱', async () => {
    resetCtx();
    const before = fake.calls.length;
    const r = await run({ target: PLOT_REL, capability: 'generate', writeMode: 'continue' });
    assert.ok(r.error?.includes('只对正文层'), r.error);
    assert.equal(fake.calls.length, before);
  });
});

describe('对架构文档调 generate', () => {
  let r;

  before(async () => {
    resetCtx();
    replyFn = () => '## 一句话\n\n少年入宗。\n\n## 核心卖点\n\n林昭夜入青云宗，追查一块令牌的来历。\n';
    r = await run({ target: CONFIG_REL, capability: 'generate', ask: '玄幻，入宗流' });
  });

  test('没有 error', () => {
    assert.equal(r.error, undefined, r.error);
  });

  // 四件同属一个阶段，target 要带上是哪一件，契约与落点都看它。
  test('target 是架构层的「小说配置」那一件', () => {
    assert.deepEqual(stored[0].draft.target, { kind: 'setting', doc: 'config' });
  });

  test('系统提示是策划的身份', () => {
    assert.ok(fake.calls[0][0].content.includes('资深网文策划编辑'), fake.calls[0][0].content.slice(0, 60));
  });

  // 2026-10-25 起配置按小标题写（四节与 config.md 同名），JSON 合同（上游的英文键）挪给转写那一步。
  test('输出契约是小说配置的格式；转写那一次带 JSON 合同', () => {
    const first = fake.calls[0][fake.calls[0].length - 1].content;
    assert.ok(first.includes('【小说配置格式】') && first.includes('## 核心卖点') && !first.includes('"sellingPoints"'), first.slice(-600));
    assert.ok(lastSystem().includes('格式转写员') && lastUser().includes('"sellingPoints"'), lastUser().slice(0, 600));
  });

  // 假模型转写时照样回那段 Markdown：两次都转不成，按小节读原文（同从前模型没按 JSON 答时）。
  test('转写不成：写 1 次、转写 2 次，按小节读了原文', () => {
    assert.equal(fake.calls.length, 3);
  });

  test('返回文本里有形状描述', () => {
    assert.ok(r.text.includes('小说配置 · 2/4 节'), r.text);
  });

  test('返回文本里没有正文', () => {
    assert.ok(!r.text.includes('追查一块令牌'), r.text);
  });
});

/*
 * 设定清单（设定名录）没有自己的文件：target 给设定目录本身，与 `pathOfTarget` 的落点是同一个路径。
 * 两段式的链照样跑（清单 → 详情），返回里只有形状，条目正文不回灌。
 */
describe('对设定清单调 generate（target 是设定目录）', () => {
  let r;
  let intent;

  before(async () => {
    resetCtx();
    replyFn = (messages) => {
      const user = messages[messages.length - 1].content;
      return user.includes('【冻结设定清单】')
        ? JSON.stringify({ entries: [{ title: '青云宗', body: '## 概要\n正道第一大宗，山门在北。' }] })
        : JSON.stringify({ categories: ['宗门'], entries: [{ title: '青云宗', category: '宗门', keywords: [], brief: '正道大宗' }] });
    };
    intent = tool().intent({ target: '.novelwarden/lore' }, project);
    r = await run({ target: '.novelwarden/lore/', capability: 'generate' });
  });

  test('确认框说的是「设定清单」，不是一个光秃秃的目录', () => {
    assert.ok(intent.title.includes('「设定清单」'), intent.title);
  });

  test('认成架构层的设定清单，没有 error', () => {
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(stored[0].draft.target, { kind: 'setting', doc: 'lore' });
  });

  test('两段式：清单 1 次 + 详情 1 次', () => {
    assert.equal(fake.calls.length, 2);
    assert.ok(lastUser().includes('【冻结设定清单】'), lastUser().slice(-600));
  });

  test('返回只有形状，没有条目正文', () => {
    assert.ok(r.text.includes('设定清单 · 1 条 · 1 个分类'), r.text);
    assert.ok(!r.text.includes('山门在北'), r.text);
  });

  test('确实没写盘', async () => {
    assert.deepEqual(await project.listLore(), []);
  });

  // 别的目录不认：角色区、章节区里的目录不是一件产物。
  test('设定目录下的子目录不认，给 error', async () => {
    const res = await run({ target: '.novelwarden/lore/宗门', capability: 'generate' });
    assert.ok(res.error && res.error.includes('设定清单给 .novelwarden/lore'), res.error);
  });
});

/*
 * 角色图谱同样没有自己的文件：target 给角色目录本身（工程页「故事架构」那一行的路径）。从前这里只认设定目录，
 * 外部 agent 照 `list` 的说法给 .novelwarden/characters 会被当成认不出的路径，只能绕去「补齐架构」。
 */
describe('对角色图谱调 generate（target 是角色目录）', () => {
  let r;
  let intent;

  before(async () => {
    resetCtx();
    replyFn = () =>
      JSON.stringify({
        characters: [
          { name: '林昭', role: '主角', 身份: '火场里活下来的孤儿' },
          { name: '沈青', role: '盟友', 身份: '客栈老板娘' },
        ],
      });
    intent = tool().intent({ target: '.novelwarden/characters' }, project);
    r = await run({ target: '.novelwarden/characters/', capability: 'generate' });
  });

  test('确认框说的是「角色图谱」', () => {
    assert.ok(intent.title.includes('「角色图谱」'), intent.title);
  });

  test('认成架构层的角色图谱，没有 error', () => {
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(stored[0].draft.target, { kind: 'setting', doc: 'characters' });
    assert.equal(stored[0].draft.artifact.kind, 'characterRoster');
  });

  test('确实没建角色卡', async () => {
    assert.deepEqual((await project.listCharacters()).map((c) => c.name), []);
  });

  test('角色目录下的子目录照样不认，报错里说清角色图谱给哪个路径', async () => {
    const res = await run({ target: '.novelwarden/characters/主角', capability: 'generate' });
    assert.ok(res.error && res.error.includes('角色图谱给 .novelwarden/characters'), res.error);
  });
});

describe('能力由 STAGE_CAPABILITIES 说了算', () => {
  // 拆卷、拆段、拆章都删了。agent 拿着老提示词来试的话，要在这里被拦住，
  // 并被告知现在有哪几种能力。
  test('split 不再是能力，给 error', async () => {
    resetCtx();
    const r = await run({ target: CHAPTER_REL, capability: 'split' });
    assert.ok(r.error && r.error.includes('capability'), JSON.stringify(r));
  });

  test('error 里列出实际能用什么', async () => {
    resetCtx();
    const r = await run({ target: PLOT_REL, capability: 'split' });
    assert.ok(r.error.includes('generate') && r.error.includes('discuss'), r.error);
  });

  test('不支持的能力不调模型', async () => {
    resetCtx();
    await run({ target: PLOT_REL, capability: 'split' });
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  test('认不出的 capability 给 error', async () => {
    resetCtx();
    const r = await run({ target: PLOT_REL, capability: '排一下' });
    assert.ok(r.error && r.error.includes('capability'), JSON.stringify(r));
  });
});

// 五期：审稿报告要作者勾选才修稿，agent 拿到一份报告做不了什么。
describe('review 明确不支持', () => {
  test('给 error，说清要作者在对话页发起，不调模型', async () => {
    resetCtx();
    const r = await run({ target: CHAPTER_REL, capability: 'review' });
    assert.match(r.error, /审稿要作者在对话页的正文层发起/);
    assert.equal(fake.calls.length, 0);
  });
});

describe('settle 明确不支持', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ target: PLOT_REL, capability: 'settle' });
  });

  test('给 error', () => {
    assert.ok(r.error, JSON.stringify(r));
  });

  // 喂它一个空历史，它会凭空编一份「刚才讨论出的结论」——比不支持更糟。
  test('error 指路到对话页手动执行', () => {
    assert.ok(r.error.includes('对话页'), r.error);
  });

  test('一次模型都没调', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  test('一次调用都不报', () => {
    assert.equal(ctx.usage.calls, 0);
  });
});

// 完善设定二期：落定设定同样要沉淀作者刚才的讨论，agent 手里没有那段讨论。
describe('落定设定也不给', () => {
  test('设定目录上的 settle 同样拒绝，指路 /落定设定，不调模型、不报账', async () => {
    resetCtx();
    const r = await run({ target: '.novelwarden/lore', capability: 'settle' });
    assert.ok(r.error && r.error.includes('/落定设定') && r.error.includes('/落定细纲'), r.error);
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);
  });

  test('描述里架构那一层不列 settle', () => {
    assert.ok(tool().description.includes('setting=discuss/generate；'), tool().description);
  });

  test('别的架构文档上给 settle：说这一层能用的，不列 settle', async () => {
    resetCtx();
    const r = await run({ target: CONFIG_REL, capability: 'settle' });
    assert.ok(r.error, JSON.stringify(r));
    assert.equal(fake.calls.length, 0);
  });
});

describe('认不出的路径', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ target: '随手写的一个路径.txt', capability: 'generate' });
  });

  test('给 error 而不是抛', () => {
    assert.ok(r.error, JSON.stringify(r));
  });

  test('error 里给出各层正确的路径形状', () => {
    assert.ok(r.error.includes('.novelwarden/summaries/'), r.error);
    assert.ok(r.error.includes('chapters/'), r.error);
    assert.ok(r.error.includes('list'), r.error);
  });

  test('一次模型都没调', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  test('越界路径同样给 error', async () => {
    resetCtx();
    const bad = await run({ target: '../../etc/passwd', capability: 'generate' });
    assert.ok(bad.error, JSON.stringify(bad));
  });

  // 老工程磁盘上的中转站、卷纲、`plots/` 下的细纲（平铺的、按卷分目录的）一个字节都不动，但代码
  // 不再认它们：对着它们生成，产物没有落点（流水线不读那里），只会白花一次钱。
  // （`summaries/` 子目录里的单章摘要不在此列：细纲镜像正文的相对路径，它就是那一章的细纲。）
  for (const [what, legacy] of [
    ['中转站正文', '.novelwarden/manuscripts/001-夜入青云.md'],
    ['卷纲', '.novelwarden/volumes/01-觉醒之日.md'],
    ['plots/ 下的细纲', '.novelwarden/plots/001-夜入青云.md'],
    ['按卷分目录的细纲', '.novelwarden/plots/01-觉醒之日/001-夜入青云.md'],
  ]) {
    test(`老工程的${what}路径认不出，不调模型`, async () => {
      resetCtx();
      const bad = await run({ target: legacy, capability: 'generate' });
      assert.ok(bad.error, JSON.stringify(bad));
      assert.equal(fake.calls.length, 0, String(fake.calls.length));
      assert.equal(ctx.usage.calls, 0);
    });
  }
});

describe('正文层用对话页选定的那个模型', () => {
  let r;

  before(async () => {
    resetCtx();
    replyFn = () => '雨下了三天。山门在雨里。';
    r = await run({ target: CHAPTER_REL, capability: 'generate', targetWords: 800 });
  });

  // 第 12 条：中途换人会让文风断掉。不传 provider = 走 config.active。
  test('用的是 config.active 那个模型', () => {
    assert.equal(fake.calls[0].ref, 'p/m', String(fake.calls[0].ref));
  });

  test('产出了 draft', () => {
    assert.equal(stored.length, 1, JSON.stringify(stored.length));
  });

  // 正文层最容易犯这个错：一章三千字全塞回 agent 上下文。
  test('返回给模型的文本里没有正文', () => {
    assert.ok(!r.text.includes('雨下了三天'), r.text);
  });

  test('但正文流给了前端气泡', () => {
    assert.ok(deltas.join('').includes('雨下了三天'), JSON.stringify(deltas));
  });

  test('给模型的只有字数与 draftId', () => {
    assert.ok(r.text.includes(stored[0].draft.id), r.text);
    assert.ok(/\d+ 字/.test(r.text), r.text);
    assert.ok(!r.text.includes('要不要落盘正在问他'), r.text);
    assert.ok(r.text.includes('落盘结果见下方说明'), r.text);
  });
});

describe('模型返回空内容', () => {
  let r;

  before(async () => {
    resetCtx();
    replyFn = () => '';
    r = await run({ target: 'chapters/001.md', capability: 'generate' });
  });

  test('直接返回 error，不把 0 字当成成功', () => {
    assert.ok(r.error && r.error.length > 0, JSON.stringify(r));
    assert.equal(r.draftIds, undefined);
  });

  test('没有空 draft 落进 store', () => {
    assert.equal(stored.length, 0, JSON.stringify(stored.length));
  });
});

describe('模型失败', () => {
  let r;

  before(async () => {
    resetCtx();
    replyFn = () => {
      throw new bundle.provider.LlmError('假装 429 限流');
    };
    r = await run({ target: PLOT_REL, capability: 'generate' });
  });

  test('给 error 而不是抛', () => {
    assert.ok(r.error && r.error.includes('429'), JSON.stringify(r));
  });

  test('没有 draft 落进 store', () => {
    assert.equal(stored.length, 0, JSON.stringify(stored.length));
  });

  // 钱已经花出去了（请求发出去了），账要记上。
  test('仍然报了一次', () => {
    assert.equal(ctx.usage.calls, 1);
  });
});

describe('工具定义本身', () => {
  test('标了 costly', () => {
    assert.equal(tool().costly, true);
  });

  // 工具体自己一个字都不写；但经 MCP 调用时产出直接落盘（controller/mcp.ts，外部 agent 不等人点）——
  // 宿主看到的提示要照实说它会写东西。
  test('标了 mutating', () => {
    assert.equal(tool().mutating, true);
  });

  // 领域知识在 context/prompts.ts 里，由 generate 内部那次调用自己带着。
  // 在工具描述里再写一遍会白烧 token，且两处迟早跑偏。
  test('描述里不写领域知识', () => {
    const d = tool().description;
    assert.ok(!d.includes('天气'), d);
    assert.ok(!d.includes('台词'), d);
    assert.ok(!d.includes('画面'), d);
  });

  test('描述里给出各层的路径形状（架构 / 细纲 / 章节）', () => {
    const d = tool().description;
    assert.ok(d.includes('config.md') && d.includes('.novelwarden/summaries/') && d.includes('chapters/'), d);
  });

  // agent 照着描述里的老路径给 `plots/`，会被当场拦下（见上面「认不出的路径」）——白走一趟。
  test('描述里不再提老的 plots/ 目录', () => {
    assert.ok(!tool().description.includes('plots/'), tool().description);
  });

  test('描述里的能力清单没有 split', () => {
    assert.ok(!tool().description.includes('split'), tool().description);
  });

  // 细纲路径经 kindOfPath 恒判成细纲层、工具也没有别的参数能改层——描述要是许诺
  // 「细纲路径也能当正文层」，agent 照着给细纲路径想写正文，拿到的会是一份细纲
  // （还走了细纲那一档的便宜模型）。
  test('描述不许诺「细纲路径也能当正文层」，并说清细纲路径永远是细纲层', () => {
    assert.ok(!tool().description.includes('正文层也可以给那一章细纲的路径'), tool().description);
    assert.ok(tool().description.includes('细纲路径永远是细纲层'), tool().description);
  });

  test('参数是扁平的五个标量', () => {
    const props = tool().parameters.properties;
    assert.deepEqual(Object.keys(props).sort(), ['ask', 'capability', 'target', 'targetWords', 'writeMode']);
    assert.ok(Object.values(props).every((p) => p.type !== 'object'), JSON.stringify(props));
  });
});
