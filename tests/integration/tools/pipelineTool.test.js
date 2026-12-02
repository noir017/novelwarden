/**
 * `pipeline` 工具：流水线上的批量动作（补齐架构、批量拆细纲、批量写章、新建细纲骨架）。
 *
 * 五件事：
 *
 * 1. **确认框照弹**——作者不同意就一次模型都不调，且回给模型的话要说清
 *    「不要重试同一个动作」。
 * 2. **预计次数报给调用方记账**：弹窗写着 N 次、账上记 1 次，正是第 4 条要防的。
 * 3. **批量写正文走既有流程**：正文直接落同号的 `chapters/NNN-标题.txt`（一章一纲，
 *    没有中转站），并在细纲上记 `writtenFrom`——这正是「不要自己用 write 拼」的理由。
 * 4. **区间与模式**：`from` / `to` / `mode` / `review` 转给批量写章并写进确认框与动手前那一问；
 *    只给 `from` 按缺省章数往后数；参数不对当场报错，不弹框、不花钱。
 * 5. **只补空白**：没事可做时再调一次不花钱。
 *
 * 带 action 工具共用的那一套（拒绝删除类、认不出的动作、参数对不上动作）在 actionTool.test.js。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');
const { outlineOf } = require('../../helpers/outline');

let bundle;
let t;
let project;
let h;
let fake;
let ctx;
let reports;
let settings;

const PLOT1 = '.novelwarden/summaries/001-夜入青云.md';
const CH1 = 'chapters/001-夜入青云.txt';
const CH2 = 'chapters/002-藏书阁.txt';

/** 细纲层的应答：按契约里写的区间给一批蓝图（「写第 1–2 章的细纲：」）。 */
function plotReply(messages) {
  const user = messages[messages.length - 1].content;
  const m = /写第 (\d+)(?:–(\d+))? 章的细纲：/.exec(user);
  const from = Number(m?.[1] ?? 1);
  const to = Number(m?.[2] ?? from);
  const blueprints = [];
  for (let no = from; no <= to; no++) {
    blueprints.push({
      chapterNumber: no,
      title: '模型起的名',
      synopsis: '林昭夜里翻墙进宗门。',
      characters: ['林昭'],
      timePlace: '雨夜，青云宗山门',
      keyEvents: ['踩点、失手、翻墙', '收在藏书阁门口。'],
      highlights: ['墙内有人在等他。'],
      foreshadowing: [],
      stateChange: '',
    });
  }
  return JSON.stringify({ blueprints });
}
const MANUSCRIPT_TEXT = '雨下了三天。山门在雨里，林昭在门外。';

/**
 * 按装配出的系统提示认是哪一层在问：批量拆细纲与批量写章在同一个用例文件里
 * 跑，各自要拿到自己那一层该有的形状。
 */
function replyFor(messages) {
  const system = messages[0]?.content ?? '';
  if (system.includes('中文长篇小说作者，正在为')) return MANUSCRIPT_TEXT;
  return plotReply(messages);
}

const tool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'pipeline');
const run = (args) => tool().run(ctx, args);

function resetCtx() {
  reports = [];
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report: (m) => reports.push(m),
    onDelta: () => {},
  };
  if (fake) {
    fake.calls.length = 0;
  }
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });

  settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => replyFor(messages),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'pipelineTool', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  // 情节大纲是各章细纲梗概的汇总：写进去就是第 1、2 章各一份只有梗概的细纲（下面再把它们起名、写几节）。
  await ws.write(
    project.relPath(project.outlinePath),
    { text: outlineOf(2, { title: '大纲', text: { 1: '林昭入宗。' } }) },
    { mode: 'overwrite' }
  );
  // 全书两章：批量拆细纲的缺省区间（下一可写章起 5 章）收在第 2 章，一批就完。
  await ws.write(
    project.relPath(project.configPath),
    { text: '---\ntotalChapters: 2\n---\n\n# 小说配置\n\n## 核心卖点\n\n少年入宗。\n' },
    { mode: 'overwrite', review: false }
  );
  // 两章细纲都只起了个头（「关键事件」空着）：批量拆细纲有活可干。
  for (const [no, title] of [[1, '夜入青云'], [2, '藏书阁']]) {
    await ws.writePlot({
      no,
      title,
      upstreamHash: '',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '进入宗门' },
    });
  }
  await project.syncManifest();
  resetCtx();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('批量拆细纲：作者不同意就什么都不做', () => {
  let r;

  before(async () => {
    resetCtx();
    // 队列为空 = 确认框返回 undefined = 用户取消。
    h.expect();
    r = await run({ action: 'batchPlots' });
  });

  test('确认框弹过了', () => {
    assert.equal(h.confirms.length, 1, JSON.stringify(h.confirms));
  });

  // 第 4 条：动手前必须写明预计调用次数（有自动修复，所以还有上限）。
  test('确认框里写了预计调用几次', () => {
    assert.ok(/预计 \d+ 次调用，最多 \d+ 次/.test(h.confirms[0].message), h.confirms[0].message);
  });

  test('一次模型都没调', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  test('没有报调用次数', () => {
    assert.equal(ctx.usage.calls, 0);
  });

  test('回给模型的话说清了没调模型', () => {
    assert.ok(r.text.includes('没有调用模型'), r.text);
  });

  // 不说清楚它会原地再发一遍——那是最常见的烧钱方式。
  test('还明说了不要重试同一个动作', () => {
    assert.ok(r.text.includes('不要重试'), r.text);
  });

  test('磁盘上一章细纲都没多', async () => {
    const plots = await project.listPlots();
    assert.ok(plots.every((p) => !bundle.plotFile.isPlotFilled(p.sections)), JSON.stringify(plots.map((p) => p.no)));
  });
});

describe('批量拆细纲：作者同意', () => {
  let r;

  before(async () => {
    resetCtx();
    h.expect('开始拆细纲');
    r = await run({ action: 'batchPlots' });
  });

  test('两章都排了细纲', async () => {
    const plots = await project.listPlots();
    assert.ok(plots.every((p) => bundle.plotFile.isPlotFilled(p.sections)), JSON.stringify(plots.map((p) => p.sections)));
  });

  // 批量拆细纲改的是七个小节：作者起的标题不该被抹掉。
  test('标题沿用磁盘那份', async () => {
    const plot = await project.readPlot(PLOT1);
    assert.equal(plot.title, '夜入青云');
  });

  // 计划出场写进「出场人物」一节，读回来就是 characters（没定稿，取的是计划）。
  test('计划出场的人随产物落盘', async () => {
    const plot = await project.readPlot(PLOT1);
    assert.deepEqual(plot.characters, ['林昭']);
  });

  // 两章一批：一次调用出两份；拆完再排一次叙事线。
  test('两章一批，调了一次模型；拆完排一次叙事线', () => {
    assert.equal(fake.calls.length, 2, String(fake.calls.length));
  });

  // ★ 实际调了几次，账上就记几次。
  test('调用次数报了出去', () => {
    assert.equal(ctx.usage.calls, 2);
  });

  test('用量在气泡里说出来了', () => {
    assert.ok(reports.some((m) => m.includes('2')), JSON.stringify(reports));
  });

  test('返回文本里有次数', () => {
    assert.ok(r.text.includes('2 次'), r.text);
  });

  test('没事可做时再调一次不花钱', async () => {
    resetCtx();
    h.expect('开始拆细纲');
    const again = await run({ action: 'batchPlots' });
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 0);
    assert.ok(again.text.includes('没有调用模型'), again.text);
  });
});

/**
 * 批量的区间与模式（六期）：工程页两个弹窗能选的，agent 这条路也能给。确认框照弹，
 * 区间与模式写在框里——「批量写章」与「把第 1–2 章写完并定稿」是分量不一样的两件事。
 * 这里一律在确认框上取消：只看框里写了什么，不花钱。
 */
describe('批量写章：区间与模式写进确认框', () => {
  test('from / to / mode / review 都转给了批量写章', async () => {
    resetCtx();
    h.expect();
    const r = await run({ action: 'batchManuscripts', from: 1, to: 2, mode: 'finalize', review: true });
    const message = h.confirms[h.confirms.length - 1].message;
    assert.ok(message.startsWith('第 1–2 章：要写 2 章正文（写完即同步、写完即审稿）'), message);
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.ok(r.text.includes('没有调用模型'), r.text);
  });

  // 只给起点：按批量写章的缺省（3 章）往后数，再由 feature 按磁盘收住（第 3 章起没有细纲）。
  test('只给 from 时按缺省章数往后数', async () => {
    resetCtx();
    h.expect();
    await run({ action: 'batchManuscripts', from: 2 });
    const message = h.confirms[h.confirms.length - 1].message;
    assert.ok(message.startsWith('第 2 章：要写 1 章正文（只写正文）'), message);
  });

  test('批量拆细纲也认区间', async () => {
    resetCtx();
    h.expect();
    const r = await run({ action: 'batchPlots', from: 2, to: 2 });
    // 第 2 章已经排过细纲：feature 自己说「都排过了」，不弹确认框、不花钱。
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.ok(r.text.includes('没有调用模型'), r.text);
  });
});

describe('区间与模式的参数不对就当场报错，不弹框、不花钱', () => {
  const cases = [
    ['from 大于 to', { action: 'batchPlots', from: 3, to: 1 }, '区间'],
    ['只给 to', { action: 'batchPlots', to: 3 }, 'from'],
    ['from 不是数', { action: 'batchManuscripts', from: '第三章' }, '章号'],
    ['不认区间的动作给了区间', { action: 'newPlot', from: 1 }, '不认 from，只有 batchPlots / batchManuscripts 认'],
    ['拆细纲给了模式', { action: 'batchPlots', mode: 'finalize' }, '不认 mode，只有 batchManuscripts 认'],
    ['补齐架构给了审稿', { action: 'completeSettings', review: true }, '不认 review，只有 batchManuscripts 认'],
    ['区间只给了半个数', { action: 'batchPlots', from: 1, to: '末尾' }, '章号'],
    ['模式写错', { action: 'batchManuscripts', mode: 'all' }, 'mode 只能是'],
  ];
  for (const [name, args, word] of cases) {
    test(name, async () => {
      resetCtx();
      const before = h.confirms.length;
      const r = await run(args);
      assert.ok(r.error && r.error.includes(word), JSON.stringify(r));
      assert.equal(h.confirms.length, before, '不该弹确认框');
      assert.equal(fake.calls.length, 0, String(fake.calls.length));
      assert.equal(ctx.usage.calls, 0);
    });
  }
});

/**
 * 批量写正文是 `pipeline` 存在的理由之一：正文落盘要在细纲上记 `writtenFrom`（第 18 条），
 * agent 拿着 write 自己拼就会漏掉这一步——那一章从此永远不会因为细纲改过而挂 ⟳。
 */
describe('批量写正文：正文直接落同号章节，并在细纲上记指纹', () => {
  let r;

  before(async () => {
    resetCtx();
    h.expect('开始写章');
    r = await run({ action: 'batchManuscripts' });
  });

  // 四期：缺省是下一可写章起 3 章、只写正文；全书只有两章细纲，收在第 2 章。上限含自动续写与写前比对（2026-10-25 起含转写）。
  test('确认框写了区间与预计调用几次', () => {
    assert.equal(h.confirms[0].message, '第 1–2 章：要写 2 章正文（只写正文），预计 2–8 次调用，最多 24 次。现在写？');
  });

  // 一章一纲：没有中转站，正文就落在 chapters/ 里那个同号的文件上。
  test('两章正文都落进了 chapters/', async () => {
    const chapters = await project.listChapters();
    assert.deepEqual(chapters.map((c) => c.relPath), [CH1, CH2]);
  });

  test('正文内容就是模型写的那一段', () => {
    assert.ok(t.read(CH1).includes('山门在雨里'), t.read(CH1));
  });

  test('不再建中转站目录', () => {
    assert.ok(!t.has('.novelwarden/manuscripts/001-夜入青云.md'));
  });

  // ★ 少了这一步，细纲后来改过也不会让这一章挂 ⟳。
  test('细纲上记了 writtenFrom，且等于细纲当前内容的指纹', async () => {
    const plot = await project.readPlot(PLOT1);
    assert.equal(plot.writtenFrom, bundle.plotFile.plotContentHash(plot));
  });

  test('调了两次模型，账上也记两次', () => {
    assert.equal(fake.calls.length, 2, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 2);
  });

  test('返回文本里有次数', () => {
    assert.ok(r.text.includes('2 次'), r.text);
  });

  // 只补空白：已经写过的章不再动，也不再花钱。
  test('再调一次没事可做，不花钱', async () => {
    resetCtx();
    const again = await run({ action: 'batchManuscripts' });
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 0);
    assert.ok(again.text.includes('没有调用模型'), again.text);
  });
});

describe('newPlot 不花钱', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ action: 'newPlot' });
  });

  test('建出了一份细纲', () => {
    assert.ok(r.text.includes('.novelwarden/summaries/'), `${r.text}｜${r.error ?? ''}`);
  });

  test('一次模型都没调', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  // 细纲号 = 章号：第 1、2 章已经有细纲和正文，新建的那一份就是第 3 章的。
  test('新建的是第 3 章的细纲', async () => {
    const plots = await project.listPlots();
    assert.deepEqual(plots.map((p) => p.no), [1, 2, 3]);
  });

  // summaries/ 子目录里的不算细纲（判成 other），新建的那一份必须落在根下才认得出来。
  test('新建的细纲平铺在 summaries/ 根下', async () => {
    const plots = await project.listPlots();
    assert.match(plots[2].relPath, /^\.novelwarden\/summaries\/003[^/]*\.md$/, plots[2].relPath);
  });

  test('新建的细纲是空骨架（不算排过）', async () => {
    const plots = await project.listPlots();
    assert.ok(!bundle.plotFile.isPlotFilled(plots[2].sections), JSON.stringify(plots[2].sections));
  });
});

// 补齐故事架构（六期）：工程页工具栏那颗按钮背后的同一个函数，确认框照弹。
describe('补齐故事架构：转发给工程页那个动作', () => {
  let r;

  before(async () => {
    resetCtx();
    h.expect();
    r = await run({ action: 'completeSettings' });
  });

  // 小说配置写了核心卖点，算填过；缺的是全书走向与角色图谱（有正文的书设定清单算填过）。
  test('确认框写着缺哪几件、预计调用几次', () => {
    const message = h.confirms[h.confirms.length - 1].message;
    assert.ok(message.startsWith('要补齐全书走向、角色图谱，预计'), message);
  });

  test('作者取消：一次模型都不调，账上也不记', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 0);
  });

  test('回给模型的话说的是架构，不是「没有待处理的章」', () => {
    assert.ok(r.text.includes('补齐故事架构这一次没有调用模型'), r.text);
    assert.ok(!r.text.includes('待处理的章'), r.text);
  });
});

describe('工具定义本身', () => {
  test('标了 mutating', () => {
    assert.equal(tool().mutating, true);
  });

  test('标了 costly（四个动作里三个调模型）', () => {
    assert.equal(tool().costly, true);
  });

  test('参数是扁平的标量', () => {
    const props = tool().parameters.properties;
    // 只有区间与模式：path / name / url 归别的工具，这里给了只会被当场拒。
    assert.deepEqual(Object.keys(props).sort(), ['action', 'from', 'mode', 'review', 'to']);
    assert.ok(Object.values(props).every((p) => p.type !== 'object' && p.type !== 'array'), JSON.stringify(props));
  });

  test('mode 是枚举：只写正文 / 写完即定稿', () => {
    assert.deepEqual(tool().parameters.properties.mode.enum, ['draft', 'finalize']);
  });

  // 确认框上看得出这一下要动哪几章、要不要定稿——那是作者决定点不点的依据。
  test('动手前那一问写着区间与模式', () => {
    const intent = tool().intent({ action: 'batchManuscripts', from: 5, to: 8, mode: 'finalize', review: true });
    assert.ok(intent.detail.includes('第 5–8 章，写完即同步，写完即审稿'), intent.detail);
  });

  test('action 是这四个动作的枚举', () => {
    assert.deepEqual(tool().parameters.properties.action.enum, ['completeSettings', 'batchPlots', 'batchManuscripts', 'newPlot']);
  });

  // 只给起点时，框里写「从第 N 章起」——实际收在哪一章由 feature 按磁盘算，写在下一个确认框里。
  test('只给 from 时那一问写「从第 N 章起」；什么都不给就不写区间', () => {
    assert.ok(tool().intent({ action: 'batchManuscripts', from: 3 }).detail.startsWith('从第 3 章起'));
    assert.ok(tool().intent({ action: 'batchManuscripts' }).detail.startsWith('会调模型'));
    assert.equal(tool().intent({ action: 'batchManuscripts' }).title, '批量写章');
  });

  // 第 5 条端到端验收点的提示词落点：连续多章该走批量动作而不是循环 generate。
  test('描述里引导「连续多章走批量动作」', () => {
    assert.ok(tool().description.includes('连续多章'), tool().description);
  });

  // 外部 agent 这条路不等人点：描述里说清不等确认、次数随结果回来、作者撤销得了。
  test('描述里说清了不等确认、次数随结果回来', () => {
    assert.ok(tool().description.includes('不等作者确认'), tool().description);
    assert.ok(tool().description.includes('预计调用几次随结果回给你'), tool().description);
  });
});
