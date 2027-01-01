/**
 * `sync` 工具：同步一章（照正文反向更新那一章细纲，再记叙事线事件与故事时间）。MCP 里唯一调模型的工具。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 参数是必填的整数 chapter 与可选的 plotUnchanged / markSynced / facts / expectedTextHash；costly、mutating；多给参数在拿锁前就拒 | 设计稿第 5 节：同步改的是「第 N 章」这一个对象，不要路径 |
 * | 章号不是 ≥ 1 的整数：check 当场报错，不调模型 | 零 I/O，拿锁之前就回；第 0 章只能读和改 |
 * | 只有细纲没正文 / 什么都没有 / 同号两份正文 / 正文是空的：各报各的，零调用 | 四种情况分开说，agent 才知道下一步做什么（第 4 条：不白烧） |
 * | 有正文没细纲：照常同步，新建一份细纲 | 同步就是照正文整理细纲 |
 * | 按章号同步：细纲记上正文指纹、旧版进回收站 | `sourceHash` 是「这一章写完」的判据；旧版要找得回来 |
 * | 调几次记几次、气泡里说了；display 写 sync 第 N 章 | 第 4 条：账、气泡、回话三处是同一个数 |
 * | 回执带「接下来 check」那一句，不写元数据目录 | 创作闭环；只按对象名说话 |
 * | 已同步、正文没改：不调模型，说明要重算请作者在工程页点；正文改过就照常同步 | 超时重连后的重复调用不白烧 3–4 次 |
 * | 同步之后只有微改：按已同步算，不调模型 | 第 18 条 (c)：改几个字不该再烧一整章 |
 * | plotUnchanged：同步过的章不调模型标回已同步；没同步过的拒 | 作者说了没改剧情就不用模型再看一遍；计划不能冒充同步 |
 * | markSynced：不调模型落同步指纹（含没同步过的新章）、存基线、先存一版、清掉同步挂着的 ❗；改过再标刷新指纹；没改过不标；没细纲拒；与 plotUnchanged 同带拒 | agent 自己照正文改好细纲后彻底绕开内置模型同步，brief / check 不再报待同步 |
 * | facts：只配 markSynced；原句逐字核对，一条不过整批不写也不标；整节换掉、别的节一字不动、不让正文挂 ⟳；已同步的章能补交；不给就沿用并说清几条原句失效 | 一直不用内置模型的书也要有连续性事实，但没有证据的、对不上正文的不收 |
 * | expectedTextHash：正文不是核对过的那一版就拒，细纲一个字节不动、零调用；不配免模型标记时拒，不悄悄走付费同步 | 看完到标上之间作者可能又改了：不能给没人看过的字盖章 |
 * | 没有可用模型：回 error，不回成功 | 从前回普通文本，agent 当成同步成功了 |
 * | 模型回的东西解析不出：error 写着同步第 N 章失败 | 失败挂在章节上、细纲没动 |
 * | 外层 signal 一断：长任务跟着停，任务表清空，回「已取消」 | 断链后任务照跑、锁不放，agent 再调什么都说「另一个任务在跑」 |
 * | intent：标题同步第 N 章，detail 写预计次数 | 第 4 条：这条路上没有确认框 |
 * | description 写着唯一调模型、一次一章，不提已经拿掉的工具 | 文案口径 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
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
let settings;
/** 每次调模型时先调一下（测断链：第一次调用时把外层 signal 断掉）。 */
let onModelCall;
/** 模型回什么（测解析失败时换掉）。 */
let reply;

const PLOT1 = '.novelwarden/summaries/001-夜入青云.md';
const CH1 = 'chapters/001-夜入青云.md';
const SUMMARY_JSON = JSON.stringify({
  梗概: '林昭夜入青云宗。',
  出场人物: ['林昭'],
  时间地点: '雨夜，山门外。',
  关键事件: ['翻墙入宗'],
  状态变更: '林昭进了宗门。',
});

const tool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'sync');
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

async function refresh() {
  project.invalidate();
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
    history: './src/core/workspace/history.ts',
    errorLog: './src/core/runtime/errorLog.ts',
    syncFresh: './src/core/model/syncFresh.ts',
    journal: './src/core/workspace/journal.ts',
    agentUndo: './src/core/features/agentUndo.ts',
  });
  settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  reply = () => SUMMARY_JSON;
  fake = installFakeProvider(bundle.registry, {
    reply: () => {
      onModelCall?.();
      return reply();
    },
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'syncTool', title: '青云剑录' });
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
  await refresh();
  resetCtx();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('工具定义本身', () => {
  test('参数是必填的整数 chapter 与可选的 plotUnchanged / markSynced / facts / factEdits / expectedTextHash / expectedPlotHash；costly、mutating', () => {
    assert.equal(tool().costly, true);
    assert.equal(tool().mutating, true);
    assert.deepEqual(Object.keys(tool().parameters.properties), [
      'chapter',
      'plotUnchanged',
      'markSynced',
      'facts',
      'factEdits',
      'expectedTextHash',
      'expectedPlotHash',
    ]);
    assert.equal(tool().parameters.properties.chapter.type, 'integer');
    assert.equal(tool().parameters.properties.plotUnchanged.type, 'boolean');
    assert.equal(tool().parameters.properties.markSynced.type, 'boolean');
    assert.deepEqual(tool().parameters.required, ['chapter']);
  });

  test('多给了 path / target：注册表在跑之前就拒，说清可用的是 chapter', () => {
    const registry = bundle.tools.createNovelTools({ project, workspace: ctx.workspace, drafts: ctx.drafts, sessionId: 's1' });
    for (const key of ['path', 'target']) {
      const issue = registry.check('sync', { chapter: 1, [key]: PLOT1 });
      assert.ok(issue && issue.includes(key) && issue.includes('chapter'), issue);
    }
  });

  test('intent：标题写着同步第几章，detail 写预计调用次数', () => {
    const i = tool().intent({ chapter: 12 });
    assert.equal(i.gate, 'mutating');
    assert.equal(i.title, '同步第 12 章');
    assert.ok(i.detail.includes('预计 3–4 次调用'), i.detail);
  });

  test('intent：带 plotUnchanged 时写明不调用模型', () => {
    const i = tool().intent({ chapter: 12, plotUnchanged: true });
    assert.equal(i.title, '把第 12 章标为未改剧情');
    assert.ok(i.detail.includes('不调用模型'), i.detail);
  });

  test('intent：带 markSynced 时写明不调用模型', () => {
    const i = tool().intent({ chapter: 12, markSynced: true });
    assert.equal(i.gate, 'mutating');
    assert.equal(i.title, '把第 12 章标为已同步');
    assert.ok(i.detail.includes('不调用模型'), i.detail);
  });

  test('intent：带 factEdits 时写明不调用模型且不改动同步状态', () => {
    const i = tool().intent({ chapter: 12, factEdits: [{ op: 'add', statement: 'a', evidence: 'b' }] });
    assert.equal(i.gate, 'mutating');
    assert.equal(i.title, '更新第 12 章连续性事实');
    assert.ok(i.detail.includes('不调用模型') && i.detail.includes('不改动同步状态'), i.detail);
  });

  test('description 写着唯一调模型、一次一章、要重算去工程页，不提已经拿掉的工具与元数据目录', () => {
    const d = tool().description;
    for (const want of ['唯一调模型', '一次只同步一章', '工程页', 'check', 'markSynced: true']) {
      assert.ok(d.includes(want), want);
    }
    assert.doesNotMatch(d, /summary|finalize|rebuildGlobal|characters|extract|\.novelwarden\/|path=/);
  });
});

describe('章号不对：当场报错，不调模型', () => {
  for (const chapter of ['1', '十二', 0, -3, 1.5, null, undefined]) {
    test(`chapter=${JSON.stringify(chapter)}`, async () => {
      resetCtx();
      const issue = tool().check({ chapter });
      assert.equal(issue, 'chapter 要是 ≥ 1 的整数章号（细纲号 = 章号）。');
      const r = await run({ chapter });
      assert.equal(r.error, issue);
      assert.equal(fake.calls.length, 0);
    });
  }
});

describe('没有可同步的东西：各报各的，零调用', () => {
  test('只有细纲没正文：指路 write chapter:N', async () => {
    resetCtx();
    const r = await run({ chapter: 2 });
    assert.equal(
      r.error,
      '第 2 章还没有正文（只有细纲 plot:2），没有可同步的东西：同步是照正文改细纲。先用 write 写 chapter:2。'
    );
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);
  });

  test('既没正文也没细纲：指路 catalog', async () => {
    resetCtx();
    const r = await run({ chapter: 9 });
    assert.equal(r.error, '第 9 章既没有正文也没有细纲（catalog 看章节表）。');
    assert.equal(fake.calls.length, 0);
  });

  test('同号两份正文：报歧义，列出两份，请作者先处理', async () => {
    t.write('chapters/004-甲.md', '# 甲\n\n林昭在甲。\n');
    t.write('chapters/004-乙.md', '# 乙\n\n林昭在乙。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 4 });
    assert.ok(r.error.startsWith('第 4 章有 2 份正文：'), r.error);
    assert.ok(r.error.includes('chapters/004-甲.md') && r.error.includes('chapters/004-乙.md'), r.error);
    assert.ok(r.error.includes('工程页'), r.error);
    assert.equal(fake.calls.length, 0);
  });

  test('正文是空的：单独说，不与「没配模型」混成一句', async () => {
    t.write('chapters/005-空.md', '  \n\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 5 });
    assert.equal(r.error, '第 5 章正文是空的，没有可同步的东西。先用 write 写 chapter:5 再同步。');
    assert.equal(fake.calls.length, 0);
  });
});

describe('按章号同步', () => {
  let r;
  before(async () => {
    resetCtx();
    r = await run({ chapter: 1 });
  });

  test('没有 error，回执说的是第 1 章', () => {
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('第 1 章已同步'), r.text);
  });

  test('细纲照正文更新在原处，记上正文的指纹', async () => {
    project.invalidate();
    const plot = await project.readPlot(PLOT1);
    const chapter = (await project.listChapters()).find((c) => c.order === 1);
    assert.equal(plot.sourceHash, chapter.contentHash);
  });

  test('旧版细纲先复制一份进回收站', () => {
    assert.ok(t.has('.novelwarden/.trash/.novelwarden/summaries/001-夜入青云.md'));
  });

  // 更新细纲 1 次 + 认叙事线 1 次 + 故事时间 1 次；没有角色卡，角色状态不调。
  test('调了三次、记了三次，气泡里也说了；display 写着 sync 第 1 章', () => {
    assert.equal(fake.calls.length, 3, String(fake.calls.length));
    assert.equal(ctx.usage.calls, 3);
    assert.deepEqual(reports, ['同步第 1 章：调用模型 3 次']);
    assert.deepEqual(r.display, { title: 'sync 第 1 章', detail: '3 次调用' });
  });

  test('回执带「接下来 check」那一句，不写元数据目录', () => {
    assert.ok(r.text.includes('接下来：check()'), r.text);
    assert.ok(r.text.includes('character:名'), r.text);
    assert.ok(!r.text.includes('.novelwarden/'), r.text);
  });

  test('长任务跑完，任务表里不留', () => {
    assert.equal(bundle.progress.activeTasks().length, 0);
  });
});

describe('已同步、正文没改过：不调模型', () => {
  test('直接说明，要重算请作者在工程页点', async () => {
    resetCtx();
    const r = await run({ chapter: 1 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.text, '第 1 章已同步，正文之后没改过，这一次没有调用模型。要重算请作者在工程页点「重新同步」。');
    assert.deepEqual(r.display, { title: 'sync 第 1 章', detail: '已同步，未调模型' });
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);
  });

  test('同步之后只有微改：按已同步算，不调模型', async () => {
    t.write(CH1, '# 夜入青云\n\n雨下了整整三天。山门在雨里，林昭在门外。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 1 });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('之后正文只有微改（2 字'), r.text);
    assert.equal(fake.calls.length, 0);
  });

  test('改得不止微改：照常同步', async () => {
    t.write(
      CH1,
      '# 夜入青云\n\n雨下了三天。山门在雨里，林昭在门外，等到三更才翻了进去，沿着墙根摸到藏经阁后面，在檐下躲了半个时辰，直到巡夜的弟子提着灯笼走远，他才贴着回廊一路往里走，推开一扇没有上锁的偏门，屋里一股陈年的墨味。\n'
    );
    await refresh();
    resetCtx();
    const r = await run({ chapter: 1 });
    assert.equal(r.error, undefined, r.error);
    assert.ok(fake.calls.length > 0);
    assert.equal(ctx.usage.calls, fake.calls.length);
  });
});

describe('plotUnchanged：不调模型标回已同步', () => {
  test('同步过、之后改过：细纲刷上正文现在的指纹，零调用', async () => {
    t.write(CH1, '# 夜入青云\n\n雨停了。山门大开，林昭没有进去，在门外站到天亮，又转身下山，走回镇上那家客栈，要了一壶酒，一直喝到傍晚。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 1, plotUnchanged: true });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('第 1 章标为未改剧情：没有调用模型'), r.text);
    assert.equal(fake.calls.length, 0);
    project.invalidate();
    const chapter = (await project.listChapters()).find((c) => c.order === 1);
    assert.equal((await project.readPlot(PLOT1)).sourceHash, chapter.contentHash);
  });

  test('已同步、没改过：不用标', async () => {
    resetCtx();
    const r = await run({ chapter: 1, plotUnchanged: true });
    assert.ok(r.text.includes('不用标'), r.text);
  });

  test('没同步过：拒，指路正常同步', async () => {
    t.write('chapters/008-无人.md', '# 无人\n\n没有人来。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 8, plotUnchanged: true });
    assert.ok(r.error && r.error.includes('还没同步过'), JSON.stringify(r));
    assert.equal(fake.calls.length, 0);
  });
});

describe('markSynced：agent 改好细纲后不调模型标为已同步', () => {
  const CH10 = 'chapters/010-新章.md';
  const PLOT10 = '.novelwarden/summaries/010-新章.md';
  const bodyOf = (text) => text.split('---').slice(2).join('---');
  const bookCheck = async () => (await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'check').run(ctx, {})).text;
  const chapterNo = async (no) => {
    project.invalidate();
    return (await project.listChapters()).find((c) => c.order === no);
  };

  before(async () => {
    // agent 照正文写好的细纲（write 落盘，有 frontmatter、没有 sourceHash：从没同步过）。
    await new bundle.ws.Workspace(project).writePlot({
      no: 10,
      title: '新章',
      upstreamHash: '',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭在藏经阁过夜。', 状态变更: '- 林昭：在藏经阁住下' },
    });
    t.write(CH10, '# 新章\n\n林昭在藏经阁里点了一盏灯，翻到天亮。\n');
    await refresh();
    // 上一次内置同步失败挂在章节上的 ❗：标为已同步之后应当收掉。
    for (const op of ['summarize', 'threads', 'timeline']) {
      await bundle.errorLog.recordFailure(project, {
        scope: '同步', targetKind: 'chapter', targetKey: CH10, severity: 'warn', op, message: `${op} 没成`,
      });
    }
  });

  test('从没同步过的新章：落指纹、存基线、按已同步算，零调用', async () => {
    assert.equal((await bundle.errorLog.listActiveFailures(project))[CH10]?.length, 3, '前提：三条 ❗ 先挂上了');
    assert.ok((await bookCheck()).includes('- chapter:10《新章》：'), '前提：全书体检把第 10 章列为待同步');
    const before = t.read(PLOT10);
    assert.equal(bundle.syncFresh.freshnessOf((await project.readPlot(PLOT10)).sourceHash, await chapterNo(10)), 'none');
    resetCtx();
    const r = await run({ chapter: 10, markSynced: true });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('第 10 章标为已同步：没有调用模型'), r.text);
    assert.deepEqual(r.display, { title: 'sync 第 10 章', detail: '标为已同步，未调模型' });
    assert.equal(fake.calls.length, 0);
    assert.equal(ctx.usage.calls, 0);

    const chapter = await chapterNo(10);
    const plot = await project.readPlot(PLOT10);
    assert.equal(plot.sourceHash, chapter.contentHash);
    assert.equal(bodyOf(t.read(PLOT10)), bodyOf(before), '细纲各节一字不动');
    assert.equal(bundle.syncFresh.freshnessOf(plot.sourceHash, chapter), 'fresh');
    assert.ok(await project.finalizedPlotOf(chapter));
    assert.ok(await project.readSyncBase(chapter.contentHash));
    assert.ok(!(await project.staleChapters()).some((c) => c.relPath === CH10));
    assert.ok(!(await bookCheck()).includes('chapter:10《'), '全书体检不再报第 10 章待同步');
  });

  test('改之前细纲先存一版（可撤销）', async () => {
    const snaps = await bundle.history.listSnapshots(project, PLOT10);
    assert.ok(snaps.some((s) => s.note === '标为已同步之前'), JSON.stringify(snaps));
  });

  test('同步那几步挂着的 ❗ 收掉了', async () => {
    const failures = await bundle.errorLog.listActiveFailures(project);
    assert.equal(failures[CH10], undefined, JSON.stringify(failures[CH10]));
  });

  test('已同步、没改过：不用标，不再存版，零调用', async () => {
    const snaps = (await bundle.history.listSnapshots(project, PLOT10)).length;
    resetCtx();
    const r = await run({ chapter: 10, markSynced: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.text, '第 10 章已同步，正文之后没改过，不用标。没有调用模型。');
    assert.equal(fake.calls.length, 0);
    assert.equal((await bundle.history.listSnapshots(project, PLOT10)).length, snaps);
  });

  test('同步之后正文改过：再标就把指纹刷成正文现在的样子', async () => {
    const old = (await project.readPlot(PLOT10)).sourceHash;
    t.write(CH10, '# 新章\n\n天快亮时，守阁的老人推门进来，看见林昭伏在案上睡着了，手边压着一卷没合上的剑谱，灯油早就烧干了。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 10, markSynced: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(fake.calls.length, 0);
    const chapter = await chapterNo(10);
    const plot = await project.readPlot(PLOT10);
    assert.notEqual(plot.sourceHash, old);
    assert.equal(plot.sourceHash, chapter.contentHash);
    assert.ok(await project.readSyncBase(chapter.contentHash));
  });

  test('没有细纲：拒，指路先用 write 写 plot:N，不新建细纲', async () => {
    t.write('chapters/011-无纲.md', '# 无纲\n\n林昭下山去了。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 11, markSynced: true });
    assert.ok(r.error && r.error.startsWith('第 11 章还没有细纲'), JSON.stringify(r));
    assert.ok(r.error.includes('write target=plot:11'), r.error);
    assert.equal(fake.calls.length, 0);
    assert.equal(await project.plotOfChapter(await chapterNo(11)), undefined);
  });

  test('没有 frontmatter 的手写细纲：补一段 frontmatter 记上指纹，正文一字不动', async () => {
    const plotText = '# 第12章 手写\n\n## 梗概\n\n林昭在山道上遇见沈青。\n';
    t.write('.novelwarden/summaries/012-手写.md', plotText);
    t.write('chapters/012-手写.md', '# 手写\n\n山道上起了雾，林昭听见有人在前面咳嗽。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 12, markSynced: true });
    assert.equal(r.error, undefined, r.error);
    const chapter = await chapterNo(12);
    const after = t.read('.novelwarden/summaries/012-手写.md');
    assert.ok(after.endsWith(plotText), after);
    assert.equal((await project.plotOfChapter(chapter)).sourceHash, chapter.contentHash);
  });

  test('与 plotUnchanged 同带：拿锁前就拒，跑也拒，零调用', async () => {
    const issue = tool().check({ chapter: 10, markSynced: true, plotUnchanged: true });
    assert.ok(issue && issue.includes('只能带一个'), issue);
    resetCtx();
    const r = await run({ chapter: 10, markSynced: true, plotUnchanged: true });
    assert.equal(r.error, issue);
    assert.equal(fake.calls.length, 0);
  });

  test('plotUnchanged 照旧：有细纲但没同步过的章仍然拒，不落指纹', async () => {
    await new bundle.ws.Workspace(project).writePlot({
      no: 13,
      title: '计划',
      upstreamHash: '',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭回到客栈。' },
    });
    t.write('chapters/013-计划.md', '# 计划\n\n客栈里只剩一盏灯。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 13, plotUnchanged: true });
    assert.ok(r.error && r.error.includes('还没同步过'), JSON.stringify(r));
    assert.equal((await project.plotOfChapter(await chapterNo(13))).sourceHash, '');
  });
});

describe('facts：agent 交连续性事实，程序核对正文原句', () => {
  const CH = 'chapters/020-单飞.md';
  const PLOT = '.novelwarden/summaries/020-单飞.md';
  const text = (extra = '') => `# 单飞\n\n教练把后座的安全带扣好，自己退到了跑道边上。\n\n沈青推开节流阀，滑翔机一个人飞过了山脊。她落地的时候手还在抖。\n${extra}`;
  const SOLO = { statement: '沈青通过单飞考核，能独自驾驶滑翔机', evidence: '滑翔机一个人飞过了山脊' };
  const chapterNow = async () => {
    project.invalidate();
    return (await project.listChapters()).find((c) => c.order === 20);
  };
  const plotNow = async () => {
    project.invalidate();
    return project.readPlot(PLOT);
  };
  const go = async (args) => {
    await refresh();
    resetCtx();
    return run({ chapter: 20, ...args });
  };

  beforeEach(async () => {
    t.write(CH, text());
    t.write(
      PLOT,
      '---\nno: 20\ntitle: 单飞\n---\n\n# 第20章 单飞\n\n## 梗概\n\n沈青单飞。\n\n## 状态变更\n\n- 沈青：通过单飞考核\n\n## 设定\n\n无\n'
    );
    await new bundle.ws.Workspace(project).recordWrittenFrom(PLOT, bundle.plotFile.plotContentHash(await plotNow()));
  });

  test('原句都在正文里：写进细纲、标为已同步，别的节不动，正文不挂 ⟳，零调用', async () => {
    const r = await go({ markSynced: true, facts: [SOLO] });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('连续性事实换成这次交的 1 条（原有 0 条）'), r.text);
    assert.equal(fake.calls.length, 0);
    const plot = await plotNow();
    assert.equal(plot.sections.连续性事实, '- 沈青通过单飞考核，能独自驾驶滑翔机 〔证据：「滑翔机一个人飞过了山脊」〕');
    assert.equal(plot.sections.状态变更, '- 沈青：通过单飞考核');
    assert.equal(plot.sourceHash, (await chapterNow()).contentHash);
    assert.equal(plot.writtenFrom, bundle.plotFile.plotContentHash(plot), '事实照正文记的，正文不该因此挂 ⟳');
    const raw = t.read(PLOT);
    assert.ok(raw.indexOf('## 连续性事实') < raw.indexOf('## 设定'), '插在标准位置');
    assert.equal((await project.finalizedFacts(21)).find((f) => f.no === 20)?.facts.length, 1);
  });

  test('原句对不上：整批不写、不标同步，说清第几条、最接近的是哪句', async () => {
    const before = t.read(PLOT);
    const r = await go({ markSynced: true, facts: [SOLO, { statement: '沈青受了伤', evidence: '沈青推开节流阀，滑翔机独自飞过山脊' }] });
    assert.ok(r.error?.startsWith('第 20 章的 facts 没过核对，整批没写，也没有标同步'), JSON.stringify(r));
    assert.ok(r.error.includes('第 2 条「沈青受了伤」：原句在正文里找不到，最接近的是「沈青推开节流阀，滑翔机一个人飞过了山脊。」'), r.error);
    assert.equal(t.read(PLOT), before, '细纲一个字节不动');
    assert.equal(fake.calls.length, 0);
  });

  test('已同步的章能补交：只换这一节，同步指纹与待判的叙事线不动，先存一版', async () => {
    await go({ markSynced: true });
    t.write(PLOT, `${t.read(PLOT).replace('---\nno: 20', '---\nthreadsPending: synced\nno: 20')}\n## 叙事线\n\n- 主线 · 推进：沈青单飞\n`);
    assert.ok((await plotNow()).threadsPending, '前提：叙事线还没重判');
    const hashBefore = (await plotNow()).sourceHash;
    const r = await go({ markSynced: true, facts: [SOLO] });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('第 20 章本来就已同步，只补交了连续性事实，没有调用模型。'), r.text);
    const plot = await plotNow();
    assert.equal(plot.sourceHash, hashBefore);
    assert.ok(plot.threadsPending, '这一次没人说叙事线照正文改好了');
    assert.match(plot.sections.连续性事实, /单飞考核/);
    const snaps = await bundle.history.listSnapshots(project, PLOT);
    assert.ok(snaps.some((s) => s.note === '补交连续性事实之前'), JSON.stringify(snaps));
  });

  test('[] 清空；细纲别处改过的 ⟳ 记号不被顺手抹掉', async () => {
    await go({ markSynced: true, facts: [SOLO] });
    t.write(PLOT, t.read(PLOT).replace('沈青单飞。', '沈青第一次单飞。'));
    const stale = (await plotNow()).writtenFrom;
    const r = await go({ markSynced: true, facts: [] });
    assert.equal(r.error, undefined, r.error);
    const plot = await plotNow();
    assert.deepEqual(plot.sections.连续性事实, '');
    assert.equal(plot.writtenFrom, stale);
    assert.notEqual(plot.writtenFrom, bundle.plotFile.plotContentHash(plot));
  });

  test('不给 facts：沿用原有的，回执说清几条、几条的原句已经不在正文里', async () => {
    const empty = await go({ markSynced: true });
    assert.ok(empty.text.includes('连续性事实是空的'), empty.text);
    await go({ markSynced: true, facts: [SOLO, { statement: '教练没有跟着上机', evidence: '自己退到了跑道边上' }] });
    for (const flag of ['markSynced', 'plotUnchanged']) {
      t.write(CH, text(`\n${flag}那天夜里她又一个人去了机库，坐在驾驶舱里把每一个仪表都摸了一遍，直到值夜的人来催她回去睡觉。\n`).replace('一个人飞过了山脊', '带着她掠过了山脊'));
      const r = await go({ [flag]: true });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.includes('连续性事实沿用原有的 2 条，其中 1 条的原句在正文里已经找不到'), r.text);
    }
  });

  test('只配 markSynced；带了核准指纹又对不上：什么都不写', async () => {
    for (const args of [{ facts: [SOLO] }, { plotUnchanged: true, facts: [SOLO] }]) {
      assert.ok(tool().check({ chapter: 20, ...args })?.startsWith('facts 只配 markSynced 用'), JSON.stringify(args));
      assert.ok((await go(args)).error);
    }
    const before = t.read(PLOT);
    const r = await go({ markSynced: true, facts: [SOLO], expectedTextHash: '0123456789abcdef' });
    assert.ok(r.error?.includes('正文已经不是 0123456789abcdef 那一版'), JSON.stringify(r));
    assert.equal(t.read(PLOT), before);
    assert.equal(fake.calls.length, 0);
  });

  test('核对之后、落盘之前正文又变了：网关拦下，细纲不动', async () => {
    const before = t.read(PLOT);
    const ws = new bundle.ws.Workspace(project);
    const chapter = await chapterNow();
    await assert.rejects(ws.writePlotFacts(chapter, [SOLO], '0123456789abcdef'));
    await assert.rejects(ws.markSynced(chapter, { expectedTextHash: '0123456789abcdef', facts: [SOLO] }));
    assert.equal(t.read(PLOT), before);
  });
});

describe('expectedTextHash：只给核对过的那一版落指纹', () => {
  const CH = 'chapters/014-核准.md';
  const PLOT = '.novelwarden/summaries/014-核准.md';
  const body = (s) => `# 核准\n\n${s}\n`;
  const approved = '林昭把剑谱还了回去，守阁的老人没有抬头，只说了一句天凉了，让他把门带上，他就在门外站了一会儿。';
  const chapterNow = async () => {
    project.invalidate();
    return (await project.listChapters()).find((c) => c.order === 14);
  };
  const readHash = async () =>
    /正文指纹 ([0-9a-f]{16})/.exec((await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'read').run(ctx, { target: 'chapter:14' })).text)[1];

  before(async () => {
    await new bundle.ws.Workspace(project).writePlot({
      no: 14,
      title: '核准',
      upstreamHash: '',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭还剑谱。' },
    });
  });

  beforeEach(async () => {
    t.write(CH, body(approved));
    await refresh();
    resetCtx();
  });

  // 从没同步过的先用 markSynced 标一次，之后 plotUnchanged 才有得标。
  for (const flag of ['markSynced', 'plotUnchanged']) {
    test(`${flag}：对得上就标，指纹是核对过的那一版`, async () => {
      t.write(CH, body(`${approved}${flag === 'markSynced' ? '' : '后来雨停了，檐下的水还在滴，他数到第一百下才转身下楼，走得很慢，像是怕惊动了谁，又像是在等人叫住他。'}`));
      await refresh();
      const expectedTextHash = await readHash();
      const r = await run({ chapter: 14, [flag]: true, expectedTextHash });
      assert.equal(r.error, undefined, r.error);
      assert.equal((await project.readPlot(PLOT)).sourceHash, expectedTextHash);
      assert.equal(fake.calls.length, 0);
    });

    test(`${flag}：核对之后作者又改了：拒，细纲一个字节不动，不改走调模型的同步`, async () => {
      const expectedTextHash = await readHash();
      t.write(CH, body(`${approved}他又折了回来。`));
      await refresh();
      const plot = t.read(PLOT);
      const r = await run({ chapter: 14, [flag]: true, expectedTextHash });
      const now = (await chapterNow()).contentHash;
      for (const want of [expectedTextHash, now, '没有落同步指纹', '没有调用模型']) {
        assert.ok(r.error && r.error.includes(want), `${want}｜${JSON.stringify(r)}`);
      }
      assert.equal(t.read(PLOT), plot);
      assert.equal(fake.calls.length, 0);
      assert.equal(ctx.usage.calls, 0);
    });

    // 工具看过一眼、网关还没落指纹的那一瞬间作者存了一次：最后一道在网关里。
    test(`${flag}：校验完到落指纹之间被改：网关那一道拦下`, async () => {
      const expectedTextHash = await readHash();
      const plot = t.read(PLOT);
      const readPlot = project.readPlot;
      project.readPlot = async (...args) => {
        project.readPlot = readPlot;
        t.write(CH, body(`${approved}抢在落指纹之前改的。`));
        return readPlot.apply(project, args);
      };
      try {
        // 章节列表里的旧指纹得与细纲的不同，才走得到网关：这里直接调网关的那一个方法。
        const ws = new bundle.ws.Workspace(project);
        const method = flag === 'markSynced' ? 'markSynced' : 'markPlotUnchanged';
        await assert.rejects(ws[method](await chapterNow(), { expectedTextHash }), (e) => e.code === 'conflict' && e.diskHash !== expectedTextHash);
      } finally {
        project.readPlot = readPlot;
      }
      assert.equal(t.read(PLOT), plot);
    });
  }

  test('已同步、现在就是这一版：不用标；给的是别的版本：照样拒，不说「不用标」', async () => {
    const now = await readHash();
    await run({ chapter: 14, markSynced: true });
    await refresh();
    const same = await run({ chapter: 14, plotUnchanged: true, expectedTextHash: now });
    assert.ok(same.text.includes('不用标'), JSON.stringify(same));
    const other = await run({ chapter: 14, plotUnchanged: true, expectedTextHash: '0123456789abcdef' });
    assert.ok(other.error && other.error.includes('0123456789abcdef'), JSON.stringify(other));
  });

  test('不带免模型标记却给了它：拿锁前就拒，不走付费同步', async () => {
    const expectedTextHash = await readHash();
    for (const extra of [{}, { plotUnchanged: false }, { markSynced: false, plotUnchanged: false }]) {
      const args = { chapter: 14, expectedTextHash, ...extra };
      const issue = tool().check(args);
      assert.ok(issue && issue.includes('只配 plotUnchanged / markSynced'), String(issue));
      assert.equal((await run(args)).error, issue);
    }
    assert.equal(fake.calls.length, 0);
  });

  test('写法不对（空的、不是 16 位指纹）：拒，不当没给', () => {
    for (const expectedTextHash of ['', 'abc', 'ZZZZZZZZZZZZZZZZ', 1]) {
      assert.equal(tool().check({ chapter: 14, markSynced: true, expectedTextHash }), 'expectedTextHash 是 read 正文时首行给的 16 位正文指纹。');
    }
    assert.equal(tool().check({ chapter: 14, markSynced: true, expectedTextHash: null }), undefined);
  });
});

describe('factEdits：单条事实增量维护（A3）', () => {
  const CH = 'chapters/021-铜钥交接.md';
  const PLOT = '.novelwarden/summaries/021-铜钥交接.md';
  const BODY = [
    '# 铜钥交接',
    '',
    '小林把北库的铜钥匙交给了小周，小周顺手揣进了棉袄内袋。',
    '',
    '账房先生把两把算盘登记在册，甲盘换了竹档，乙盘全是木档。',
    '',
    '傍晚起风，林昭把偏门反锁后独自下山去了。',
  ].join('\n');
  const HANDWRITTEN_LINE = '* 作者手写格式：甲盘有一根竹档 【证据：「甲盘换了竹档，乙盘全是木档」】';
  const BASE_PLOT = [
    '---',
    'no: 21',
    'title: 铜钥交接',
    'threadsPending: synced',
    '---',
    '',
    '# 第21章 铜钥交接',
    '',
    '## 梗概',
    '',
    '小林交出铜钥匙。',
    '',
    '## 状态变更',
    '',
    '- 小林：交出北库铜钥匙',
    '',
    '## 连续性事实',
    '',
    HANDWRITTEN_LINE,
    '- 小林把铜钥匙交给小周 〔证据：「小林把北库的铜钥匙交给了小周」〕',
    '',
    '### 作者内部备注',
    '',
    '这一段是作者手写提醒，不能丢。',
    '',
    '## 设定',
    '',
    '无',
    '',
    '## 叙事线',
    '',
    '- 主线 · 推进：小林交出铜钥匙',
    '',
    '## 作者手记',
    '',
    '下章记得补小周进库房的动作。',
    '',
  ].join('\n');

  const readHashes = async () => {
    const readTool = bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'read');
    const chOut = (await readTool.run(ctx, { target: 'chapter:21' })).text;
    const plOut = (await readTool.run(ctx, { target: 'plot:21#连续性事实' })).text;
    return {
      textHash: /正文指纹 ([0-9a-f]{16})/.exec(chOut)[1],
      plotHash: /文件指纹 ([0-9a-f]{16})/.exec(plOut)[1],
    };
  };
  const plotNow = async () => {
    project.invalidate();
    return project.readPlot(PLOT);
  };
  const go = async (args) => {
    await refresh();
    resetCtx();
    return run({ chapter: 21, ...args });
  };

  beforeEach(async () => {
    t.write(CH, BODY);
    t.write(PLOT, BASE_PLOT);
    await refresh();
    resetCtx();
  });

  test('参数校验：与 facts / plotUnchanged 互斥；空数组与缺字段在拿锁前拒绝；expectedPlotHash 不配免模型模式拒绝', async () => {
    const addOne = [{ op: 'add', statement: '林昭反锁偏门下山', evidence: '林昭把偏门反锁后独自下山去了' }];
    assert.ok(tool().check({ chapter: 21, markSynced: true, facts: [], factEdits: addOne })?.includes('互斥'));
    assert.ok(tool().check({ chapter: 21, plotUnchanged: true, factEdits: addOne })?.includes('不能与 plotUnchanged 同带'));
    assert.ok(tool().check({ chapter: 21, factEdits: [] })?.includes('非空数组'));
    assert.ok(tool().check({ chapter: 21, factEdits: [{ op: 'add', match: 'x', statement: 'a', evidence: 'b' }] })?.includes('不接受 match'));
    assert.ok(tool().check({ chapter: 21, factEdits: [{ op: 'remove', match: 'x', statement: 'a' }] })?.includes('不接受 statement'));
    assert.ok(tool().check({ chapter: 21, expectedPlotHash: '0123456789abcdef' })?.includes('只配 factEdits'));
    assert.equal(tool().check({ chapter: 21, factEdits: addOne, expectedPlotHash: 'bad' }), 'expectedPlotHash 是 read 细纲时首行给的 16 位文件指纹。');
    assert.equal(fake.calls.length, 0);
  });

  test('只补事实不顺带确认整章同步；无关条目与作者手写内容逐字保留', async () => {
    const { textHash, plotHash } = await readHashes();
    const r = await go({
      factEdits: [
        { op: 'replace', match: '小林把铜钥匙交给小周', statement: '小周接过北库铜钥匙并揣进内袋', evidence: '小周顺手揣进了棉袄内袋' },
        { op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' },
      ],
      expectedTextHash: textHash,
      expectedPlotHash: plotHash,
    });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('替换 1 条') && r.text.includes('新增 1 条') && r.text.includes('同步状态未改动'), r.text);
    assert.equal(fake.calls.length, 0);

    const raw = t.read(PLOT);
    assert.ok(raw.includes(HANDWRITTEN_LINE), '无关条目（含作者自定义格式）逐字保留');
    assert.ok(raw.includes('### 作者内部备注\n\n这一段是作者手写提醒，不能丢。'), '同节下级子标题逐字保留');
    assert.ok(raw.includes('## 作者手记\n\n下章记得补小周进库房的动作。'), '作者自定义小节逐字保留');
    assert.ok(raw.includes('## 状态变更\n\n- 小林：交出北库铜钥匙'), '其他标准小节逐字保留');

    const plot = await plotNow();
    assert.equal(plot.sourceHash, '', '只补事实不能顺带落同步指纹');
    assert.ok(plot.threadsPending, '只补事实不能清掉待判叙事线');
  });

  test('并发校验：正文或细纲版本变化时拒绝写入并提示如何重读', async () => {
    const { textHash, plotHash } = await readHashes();
    const addEdit = [{ op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' }];

    // 细纲被外部改过
    t.write(PLOT, BASE_PLOT.replace('下章记得补小周进库房的动作。', '下章记得补小周进库房的动作（已改）。'));
    const plotBefore = t.read(PLOT);
    const rPlot = await go({ factEdits: addEdit, expectedTextHash: textHash, expectedPlotHash: plotHash });
    assert.ok(rPlot.error && rPlot.error.includes('细纲已经不是') && rPlot.error.includes('read plot:21'), JSON.stringify(rPlot));
    assert.equal(t.read(PLOT), plotBefore, '细纲版本变化时不写入');

    // 正文被外部改过
    t.write(PLOT, BASE_PLOT);
    t.write(CH, `${BODY}\n\n他又折回山门看了最后一眼。\n`);
    const rText = await go({ factEdits: addEdit, expectedTextHash: textHash, expectedPlotHash: plotHash });
    assert.ok(rText.error && rText.error.includes('正文已经不是') && rText.error.includes('read chapter:21'), JSON.stringify(rText));
    assert.equal(t.read(PLOT), BASE_PLOT, '正文版本变化时不写入');

    // 网关层细纲并发冲突（expectedPlotHash 不一致）
    const ws = new bundle.ws.Workspace(project);
    await refresh();
    const ch = (await project.listChapters()).find((c) => c.order === 21);
    await assert.rejects(
      ws.writePlotFacts(ch, HANDWRITTEN_LINE, ch.contentHash, { expectedPlotHash: '0123456789abcdef' }),
      (e) => e.code === 'conflict' && e.target === 'plot'
    );
    assert.equal(t.read(PLOT), BASE_PLOT);
  });

  test('重复请求幂等：连续提交相同新增不会追加两遍，第二次不写盘不增快照', async () => {
    const addEdit = [{ op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' }];
    const r1 = await go({ factEdits: addEdit });
    assert.equal(r1.error, undefined, r1.error);
    const afterFirst = t.read(PLOT);
    const snapsAfterFirst = (await bundle.history.listSnapshots(project, PLOT)).length;

    const r2 = await go({ factEdits: addEdit });
    assert.equal(r2.error, undefined, r2.error);
    assert.ok(r2.text.includes('没有变化') && r2.text.includes('跳过重复 1 条'), r2.text);
    assert.equal(t.read(PLOT), afterFirst, '没有追加两遍');
    assert.equal((await bundle.history.listSnapshots(project, PLOT)).length, snapsAfterFirst, '重复请求不写多余快照');
  });

  test('整批失败不留半批：证据无效、歧义或超条数上限时原文件一字节不动', async () => {
    // 第 1 项合法 remove + 第 2 项无效证据 → 整批拒
    const bad = await go({
      factEdits: [
        { op: 'remove', match: '小林把铜钥匙交给小周' },
        { op: 'add', statement: '假事实', evidence: '正文里根本没有这一句原文' },
      ],
    });
    assert.ok(bad.error && bad.error.includes('整批未写入') && bad.error.includes('read chapter:21'), JSON.stringify(bad));
    assert.equal(t.read(PLOT), BASE_PLOT, '不留半批');

    // 歧义（两条都含「证据」）→ 整批拒
    const amb = await go({
      factEdits: [{ op: 'remove', match: '证据' }],
    });
    assert.ok(amb.error && amb.error.includes('命中了 2 条') && amb.error.includes('read plot:21#连续性事实'), JSON.stringify(amb));
    assert.equal(t.read(PLOT), BASE_PLOT);
  });

  test('撤回只针对指定事实且不删文件；成功写入可通过改动账撤销还原', async () => {
    const beforeBytes = t.read(PLOT);
    const j = new bundle.journal.ChangeJournal(project, '增量维护事实');
    const result = await bundle.journal.withJournal(j, () =>
      go({
        factEdits: [
          { op: 'remove', match: '小林把铜钥匙交给小周' },
          { op: 'remove', match: '甲盘有一根竹档' },
        ],
      })
    );
    const recorded = await j.finish();
    assert.equal(result.error, undefined, result.error);
    assert.ok(t.has(PLOT), '撤回全部事实后细纲文件仍在，不开放删文件能力');
    assert.equal((await plotNow()).sections.连续性事实, '', '全部撤回后连续性事实为空');
    assert.ok(t.read(PLOT).includes('## 作者手记\n\n下章记得补小周进库房的动作。'), '作者手写小节仍在');
    assert.ok(recorded.files.some((c) => c.path === PLOT && c.status === 'modified'), JSON.stringify(recorded));

    const undone = await bundle.agentUndo.undoAgentStep(
      project,
      { ...recorded, external: [] },
      { busy: false, label: '增量维护事实' }
    );
    assert.equal(undone.refused, undefined);
    assert.deepEqual(undone.skipped, []);
    assert.deepEqual(undone.restored, [PLOT]);
    assert.equal(t.read(PLOT), beforeBytes, '撤销后逐字节回到修改前');
  });

  test('配合 markSynced 时增量更新并标为已同步，且支持 expectedPlotHash', async () => {
    const { textHash, plotHash } = await readHashes();
    const r = await go({
      markSynced: true,
      factEdits: [{ op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' }],
      expectedTextHash: textHash,
      expectedPlotHash: plotHash,
    });
    assert.equal(r.error, undefined, r.error);
    const plot = await plotNow();
    assert.equal(plot.sourceHash, textHash);
    assert.ok(plot.sections.连续性事实.includes('林昭傍晚反锁偏门后下山'));
    assert.ok(plot.sections.连续性事实.includes(HANDWRITTEN_LINE));
  });

  test('不触发 project.invalidate() 时外部刚手写细纲：增量维护基于最新磁盘内容，不覆写外部手写条目', async () => {
    // 预热 plotCache
    const cached = await project.plotOfChapter((await project.listChapters()).find((c) => c.order === 21));
    assert.ok(cached, '前提：细纲已进内存缓存');

    // 外部直接向细纲「连续性事实」手写一条新事实，但不调用 project.invalidate()
    const externalLine = '* 外部手写：乙盘全是木档 〔证据：「甲盘换了竹档，乙盘全是木档」〕';
    t.write(PLOT, BASE_PLOT.replace(HANDWRITTEN_LINE, `${HANDWRITTEN_LINE}\n${externalLine}`));

    // Agent 通过 read 取最新正文与细纲指纹，直接提交 factEdits（不触发 invalidate）
    resetCtx();
    const { textHash, plotHash } = await readHashes();
    const r = await run({
      chapter: 21,
      factEdits: [{ op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' }],
      expectedTextHash: textHash,
      expectedPlotHash: plotHash,
    });
    assert.equal(r.error, undefined, r.error);
    const after = t.read(PLOT);
    assert.ok(after.includes(HANDWRITTEN_LINE), '原有作者手写行保留');
    assert.ok(after.includes(externalLine), '缓存未失效时外部刚手写的条目不得被旧缓存覆盖');
    assert.ok(after.includes('- 林昭傍晚反锁偏门后下山 〔证据：「林昭把偏门反锁后独自下山去了」〕'), '本次新增条目落盘');
  });
});

describe('有正文没细纲：照常同步', () => {
  test('新建一份细纲，记上正文的指纹', async () => {
    t.write('chapters/006-山门.md', '# 山门\n\n天亮时，林昭回到山门，守门弟子拦住了他。\n');
    await refresh();
    resetCtx();
    const r = await run({ chapter: 6 });
    assert.equal(r.error, undefined, r.error);
    project.invalidate();
    const chapter = (await project.listChapters()).find((c) => c.order === 6);
    const plot = await project.plotOfChapter(chapter);
    assert.ok(plot, '应当新建了第 6 章的细纲');
    assert.equal(plot.sourceHash, chapter.contentHash);
  });
});

describe('同步不成', () => {
  const CH7 = 'chapters/007-雨夜.md';
  before(async () => {
    t.write(CH7, '# 雨夜\n\n林昭在雨里等了一夜。\n');
    await refresh();
  });

  test('没有可用模型：回 error，不回成功，零调用', async () => {
    // 一个服务商都没配：resolveProvider 认不出模型（作者那边另有一条 toast）。
    const { providers, models } = settings;
    settings.providers = [];
    settings.models = [];
    try {
      resetCtx();
      const r = await run({ chapter: 7 });
      assert.equal(r.error, '没有可用的模型：请作者在 Novelwarden 设置页配好模型后再同步。不要重试。');
      assert.equal(fake.calls.length, 0);
      assert.equal(ctx.usage.calls, 0);
    } finally {
      settings.providers = providers;
      settings.models = models;
    }
  });

  test('模型回的东西解析不出：error 写着同步第 N 章失败，细纲没记指纹', async () => {
    reply = () => '这不是能解析的东西';
    try {
      resetCtx();
      const r = await run({ chapter: 7 });
      assert.ok(r.error && r.error.startsWith('同步第 7 章失败：'), JSON.stringify(r));
      project.invalidate();
      const chapter = (await project.listChapters()).find((c) => c.order === 7);
      assert.equal(await project.finalizedPlotOf(chapter), undefined);
    } finally {
      reply = () => SUMMARY_JSON;
    }
  });

  // 假模型不看 signal；真的服务商每次请求前查一次（llm/provider.ts），断了就抛 CancelledError。这里照那样子演：
  // 第一次调用时把外层 signal 断掉，之后再来的调用当场抛。
  test('外层 signal 一断：后面的步骤不再调模型，任务表清空，回「已取消」', async () => {
    resetCtx();
    const outer = new AbortController();
    ctx.signal = outer.signal;
    let reached = 0;
    onModelCall = () => {
      if (outer.signal.aborted) {
        throw new bundle.provider.CancelledError();
      }
      reached += 1;
      outer.abort();
    };
    let r;
    try {
      r = await run({ chapter: 7 });
    } finally {
      onModelCall = undefined;
    }
    assert.equal(r.error, '第 7 章的同步已取消（调用断开或作者停止）。已经落盘的部分见结果末尾的改动清单。');
    assert.equal(reached, 1);
    assert.equal(bundle.progress.activeTasks().length, 0);
  });
});
