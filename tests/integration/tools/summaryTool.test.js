/**
 * `summary` 工具：定稿与全文大纲（定稿一章、把没定稿的章的细纲照正文同步、重建全文大纲）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 定稿按章号认，给细纲路径也行 | agent 手里多半是细纲路径；定稿改的就是那一份细纲，不另落一份 |
 * | 定稿记上正文的指纹，旧版进回收站 | `sourceHash` 是「这一章写完」的判据；旧版是作者可能推敲过的计划，要找得回来 |
 * | 还没有正文就不花钱 | 定稿是照正文改细纲，没有正文时调一次模型只能复述细纲 |
 * | 定稿调了几次、账上记几次 | 第 4 条：弹窗、账、回话三处的次数是同一个数 |
 * | 同步与重建的确认框照弹，作者取消就零调用 | 转发工程页那个动作，不给 agent 另开一条快路 |
 * | 越界路径给 error、不调模型 | 工程根之外的路径一律不认 |
 * | sync 认 `limit`：只同步按章号最前面的几章，回话说还剩几章；limit 不是正整数、别的动作给 limit 当场报错 | 几十章一次同步跑十几分钟，客户端早超时了 |
 * | 外层 `signal`（MCP 调用断链）一断，同步里的长任务跟着停，不留幽灵任务占着生成位 | 断链后任务照跑、锁不放，agent 再调什么都说「另一个任务在跑」 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let h;
let fake;
let ctx;
let reports;
/** 每次调模型时先调一下（测断链：第一次调用时把外层 signal 断掉）。 */
let onModelCall;

const PLOT1 = '.novelwarden/summaries/001-夜入青云.md';
const PLOT2 = '.novelwarden/summaries/002-藏书阁.md';
const CH1 = 'chapters/001-夜入青云.md';
const SUMMARY_JSON = JSON.stringify({
  梗概: '林昭夜入青云宗。',
  出场人物: ['林昭'],
  时间地点: '雨夜，山门外。',
  关键事件: ['翻墙入宗'],
  状态变更: '林昭进了宗门。',
});

const tool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'summary');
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
  fake.calls.length = 0;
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
    progress: './src/core/runtime/progress.ts',
  });
  const settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: () => {
      onModelCall?.();
      return SUMMARY_JSON;
    },
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'summaryTool', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  // 两章细纲，只有第 1 章写了正文：第 2 章是「有细纲、没正文」的那一种。
  for (const [no, title] of [[1, '夜入青云'], [2, '藏书阁']]) {
    await ws.writePlot({
      no,
      title,
      upstreamHash: '',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '进入宗门', 关键事件: '踩点、翻墙。' },
    });
  }
  t.write(CH1, '# 夜入青云\n\n雨下了三天。山门在雨里，林昭在门外。\n');
  project.invalidate();
  await project.syncManifest();
  resetCtx();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

// 先跑取消的两条：此时第 1 章有正文、细纲还没定稿，同步与重建都有活可干，确认框一定会弹。
describe('同步与重建：确认框照弹，作者取消就零调用', () => {
  test('sync：框里写着几章过期、要调几次；取消后回话说清没调模型', async () => {
    resetCtx();
    h.expect();
    const r = await run({ action: 'sync' });
    assert.equal(
      h.confirms.at(-1).message,
      '有 1 章写了正文还没同步（或同步后正文又改过），逐章同步：照正文更新细纲（带人物处境）、认这一章在叙事线上发生了什么、推这一章的故事时间。预计 6–8 次调用，最多 12 次。现在同步？'
    );
    assert.ok(r.text.includes('批量同步这一次没有调用模型'), r.text);
    assert.ok(r.text.includes('不要重试'), r.text);
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);
  });

  // 重建不报次数：回话只说交出去了，次数以确认框为准，账上记 0。
  test('rebuildGlobal：先提醒有没定稿的章；取消后零调用，回话说交出去了', async () => {
    resetCtx();
    h.expect();
    const r = await run({ action: 'rebuildGlobal' });
    assert.ok(
      h.confirms.at(-1).message.startsWith('有 1 章的细纲还没照正文更新'),
      h.confirms.at(-1).message
    );
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('全文大纲重建已交给 Novelwarden 执行'), r.text);
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);
  });
});

describe('定稿：参数', () => {
  test('缺 path 当场报错，带上参数说明', async () => {
    resetCtx();
    const r = await run({ action: 'finalize' });
    assert.ok(r.error.startsWith('finalize 需要参数：path。path：那一章的章节路径或细纲路径'), r.error);
  });

  // summary 的哪个动作都不认区间：报错里不该凭空列出「只有 X 认」。
  test('给了区间当场报错', async () => {
    resetCtx();
    const r = await run({ action: 'finalize', path: PLOT1, from: 1 });
    assert.equal(r.error, 'finalize 不认 from。');
    assert.equal(fake.calls.length, 0);
  });

  test('sync 不认 path，只有 finalize 认', async () => {
    resetCtx();
    const r = await run({ action: 'sync', path: PLOT1 });
    assert.equal(r.error, 'sync 不认 path，只有 finalize 认。');
  });
});

describe('定稿：还没有正文就不花钱', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ action: 'finalize', path: PLOT2 });
  });

  test('给 error，说清这一章还没有正文', () => {
    assert.ok(r.error && r.error.includes('还没有正文'), JSON.stringify(r));
  });

  // 不是参数错，是执行失败：error 前面挂着动作的说法，模型知道是哪一步没成。
  test('error 以动作的说法开头', () => {
    assert.ok(r.error.startsWith('同步一章'), r.error);
  });

  test('一次模型都没调，也一次都不报', () => {
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 0);
  });
});

describe('定稿：按章号认，给细纲路径也行', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ action: 'finalize', path: PLOT1 });
  });

  test('没有 error', () => {
    assert.equal(r.error, undefined, r.error);
  });

  test('报的是那一章的章号', () => {
    assert.ok(r.text.includes('第 1 章'), r.text);
  });

  // 定稿改的是那一份细纲本身，不另落一份：同一章在 summaries/ 根下有两份就撞号了。
  test('细纲照正文更新在原处，记上正文的指纹', async () => {
    const plot = await project.readPlot(PLOT1);
    const chapter = (await project.listChapters()).find((c) => c.order === 1);
    assert.equal(plot.sourceHash, chapter.contentHash);
  });

  test('旧版细纲先复制一份进回收站', () => {
    assert.ok(t.has('.novelwarden/.trash/.novelwarden/summaries/001-夜入青云.md'));
  });

  // 更新细纲 1 次 + 认叙事线 1 次（叙事线重做：线是空的也认）+ 故事时间 1 次（2026-10-24 重做）；没有角色卡，角色状态不调。
  test('调了三次、记了三次，气泡里也说了', () => {
    assert.equal(fake.calls.length, 3, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 3);
    assert.ok(reports.some((m) => m.includes('调用模型 3 次')), JSON.stringify(reports));
  });

  test('display 写着这一下调了几次', () => {
    assert.deepEqual(r.display, { title: 'summary finalize', detail: '3 次调用' });
  });

  test('越界路径给 error，且不调模型', async () => {
    resetCtx();
    const bad = await run({ action: 'finalize', path: '../../etc/passwd' });
    assert.ok(bad.error, JSON.stringify(bad));
    assert.equal(fake.calls.length, 0, String(fake.calls.length));
  });

  // 只补没定稿的：定稿之后细纲与正文对得上，同步不弹框、不花钱。
  test('定稿之后再同步：没事可做，不花钱', async () => {
    resetCtx();
    const before = h.confirms.length;
    const again = await run({ action: 'sync' });
    assert.equal(h.confirms.length, before, '不该弹确认框');
    assert.equal(fake.calls.length, 0);
    assert.ok(again.text.includes('没有调用模型'), again.text);
  });
});

describe('工具定义本身', () => {
  test('三个动作都调模型：costly、mutating', () => {
    assert.equal(tool().costly, true);
    assert.equal(tool().mutating, true);
  });

  test('参数只有 action、path 与 sync 的 limit', () => {
    assert.deepEqual(Object.keys(tool().parameters.properties).sort(), ['action', 'limit', 'path']);
    assert.equal(tool().parameters.properties.limit.type, 'integer');
    assert.deepEqual(tool().parameters.properties.action.enum, ['finalize', 'sync', 'rebuildGlobal']);
  });

  // 定稿 = 照正文反向更新细纲（含状态变更、连续性事实与设定）+ 叙事线事件与故事时间写进细纲。
  test('finalize 的说法是「同步」：反向更新细纲（含状态变更、连续性事实与设定），并把叙事线事件与故事时间记进细纲', () => {
    assert.ok(
      tool().description.includes(
        'finalize=同步一章（照正文反向更新它的细纲（含状态变更、连续性事实与设定），再把这一章在叙事线上发生的事件记进细纲（带原文证据，正文里新长出来的线与伏笔也认出来）、把这一章的故事时间记进细纲）（调模型，要 path）'
      ),
      tool().description
    );
  });

  test('动手前那一问写着是哪一章', () => {
    const intent = tool().intent({ action: 'finalize', path: PLOT1 });
    assert.equal(intent.gate, 'mutating');
    assert.ok(intent.detail.startsWith(PLOT1), intent.detail);
  });
});

describe('sync：分批（limit）', () => {
  const CH2 = 'chapters/002-藏书阁.md';
  const CH3 = 'chapters/003-山门.md';

  before(async () => {
    // 第 1 章已同步；补上第 2、3 章的正文，两章都待同步。
    t.write(CH2, '# 藏书阁\n\n林昭摸进藏书阁，翻到一卷残谱。\n');
    t.write(CH3, '# 山门\n\n天亮时，林昭回到山门，守门弟子拦住了他。\n');
    project.invalidate();
    await project.syncManifest();
  });

  test('limit 不是正整数、别的动作给 limit：当场报错，不弹框不调模型', async () => {
    resetCtx();
    h.expect();
    for (const limit of [0, -2, 1.5]) {
      const r = await run({ action: 'sync', limit });
      assert.ok(r.error && r.error.includes('limit 要是 ≥ 1 的整数'), JSON.stringify(r));
    }
    assert.equal((await run({ action: 'finalize', path: PLOT1, limit: 1 })).error, 'finalize 不认 limit，只有 sync 认。');
    assert.equal(h.confirms.length, 0);
    assert.equal(fake.calls.length, 0);
  });

  test('工具说明提示分批传 limit 或逐章 finalize，避免客户端超时', () => {
    assert.ok(tool().description.includes('分批传 limit'), tool().description);
    assert.ok(tool().description.includes('逐章 finalize'), tool().description);
    assert.ok(tool().description.includes('超时'), tool().description);
  });

  test('limit=1：只同步按章号最前面的那一章，框里说清分批，回话说还剩几章', async () => {
    resetCtx();
    h.expect('开始同步');
    const r = await run({ action: 'sync', limit: 1 });
    assert.equal(r.error, undefined, r.error);
    assert.ok(
      h.confirms[0].message.includes('有 2 章写了正文还没同步') && h.confirms[0].message.includes('这一次只同步按章号最前面的 1 章，其余 1 章留到下一次'),
      h.confirms[0].message
    );
    project.invalidate();
    const stale = (await project.staleChapters()).map((c) => c.order);
    assert.deepEqual(stale, [3], '第 2 章同步了，第 3 章留着');
    assert.ok(r.text.includes('还有 1 章待同步：再调一次 summary sync limit=1'), r.text);
    assert.equal(ctx.usage.calls, fake.calls.length);
  });

  test('外层 signal 一断：同步的长任务跟着停（只调了第一章的那一次），任务表清空、不留幽灵任务', async () => {
    resetCtx();
    const outer = new AbortController();
    ctx.signal = outer.signal;
    onModelCall = () => outer.abort();
    h.expect('开始同步');
    try {
      await run({ action: 'sync' });
    } finally {
      onModelCall = undefined;
    }
    // 没接上外层 signal 时，第 3 章会接着认叙事线、推故事时间（共 3 次）。
    assert.equal(fake.calls.length, 1, String(fake.calls.length));
    assert.equal(bundle.progress.activeTasks().length, 0);
  });
});
