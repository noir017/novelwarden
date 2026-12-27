/**
 * MCP 执行端（`controller/mcp.ts`）：**外部 agent 的一次调用落到一个真的工程上。**
 *
 * 协议那一层在 `tests/unit/mcp/server.test.js`；这里绕过协议直接调 `createMcpBackend`，
 * 守的是第 19 / 25 条在 MCP 这条路上还成立（不等人点，每一步记账、撤销得了）：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 查询（read / list） | 不占生成位、不进对话页 |
 * | 查技能（skills list） | 带 action 的工具按动作报闸门：查询类同样不进对话页；绑技能不问、撤销得了 |
 * | generate | 气泡标 MCP、正文流进工具条、**不推卡片直接落盘**（落盘那一问替作者答了、记下来）；改之前那一版存进历史；**返回里没有正文** |
 * | 撤销这一步 | 按改动账放回改之前那一版；记在那一行上；再点只说撤销过了；有任务在跑不撤 |
 * | 连着两次调用 | 接在同一个气泡里；作者说过话就另起一个 |
 * | 生成位被占 | 当场回 isError，不排队；说清是谁占着（对话页的生成、另一次 agent 调用开的长任务）、跑了多久、怎么办 |
 * | edit | 不问；之后又被改过的，撤销跳过不盖 |
 * | edit edits | 几处只算一步：一行工具条、一份改动，撤一次全退回 |
 * | 参数不对 | 当场回 isError：不问、不占生成位、不进对话页 |
 * | 正文 writeMode=continue | 落盘那一问写追加，落盘接在已有正文后面 |
 * | sync | 同步一章：落盘、记账、回给 agent 的改动清单写对象名、撤销得了；已同步且正文没改过的不调模型 |
 * | 改动清单 | 回给 agent 的那份写对象名（`plot:1`、`character:沈青`），工具条与改动账仍记真实路径 |
 * | 简报 | 与状态机同一句「下一步」 |
 * | 写前简报的软提醒 | 新建一章正文、这一会话没查过那一章的 brief：照常落盘，末尾附一行；查过、覆盖、没有会话小本子都不提醒 |
 * | 写前简报：同一会话不重发文风指南 | 小本子经执行端交给工具：第二次换成一行；没有小本子每次整份 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject, makeTempDir } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');
const fs = require('fs');

const PLOT_JSON = JSON.stringify({
  梗概: '进入宗门',
  出场人物: '林昭',
  关键事件: '踩点、失手、翻墙；收在藏书阁门口。三拍推进。',
  看点: '第三块令牌',
});

const P1 = '.novelwarden/summaries/001-夜入青云.md';
const P2 = '.novelwarden/summaries/002-藏书阁.md';

let bundle;
let home;
let h;
let t;
let project;
let controller;
let backend;
let posted = [];
let gates = [];
/** 卡片来了怎么答：返回 proceed / skip。 */
let onGate = async () => 'proceed';
let replyFn = () => PLOT_JSON;

const signal = () => new AbortController().signal;
const call = (name, args) => backend.call(name, args, signal());

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    controller: './src/core/controller/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    db: './src/core/runtime/db.ts',
    history: './src/core/workspace/history.ts',
    progress: './src/core/runtime/progress.ts',
    mcpCtl: './src/core/controller/mcp.ts',
    annotations: './src/core/features/annotations.ts',
  });
  const settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  installFakeProvider(bundle.registry, {
    reply: () => replyFn(),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'mcp', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  for (const [no, title] of [[1, '夜入青云'], [2, '藏书阁']]) {
    await ws.writePlot({
      no, title, upstreamHash: '', done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: `第 ${no} 章要达成的事` },
    });
  }

  controller = new bundle.controller.ChatController(project);
  controller.attach({
    kind: 'sidebar',
    post: (m) => {
      posted.push(m);
      if (m.type === 'gate') {
        gates.push(m);
        void (async () => {
          const verdict = await onGate(m);
          if (verdict) {
            await controller.handle({ type: 'gateResult', requestId: m.requestId, verdict });
          }
        })();
      }
    },
    reveal() {},
  });
  backend = bundle.controller.createMcpBackend(controller);
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

function reset() {
  posted = [];
  gates = [];
}

const mcpTurns = () => controller.current.turns.filter((x) => x.mcp);
const toasts = () => posted.filter((m) => m.type === 'toast');

describe('查询', () => {
  let r;
  before(async () => {
    reset();
    r = await call('read', { target: 'plot:1' });
  });

  test('读得到', () => {
    assert.equal(r.isError, false);
    assert.ok(r.text.includes('第 1 章要达成的事'), r.text);
  });

  test('不进对话页、不占生成位', () => {
    assert.deepEqual(posted.filter((m) => ['toolCall', 'busy', 'turnDone'].includes(m.type)), []);
    assert.equal(mcpTurns().length, 0);
  });
});

const P1_NEW = '---\nno: 1\ntitle: 夜入青云\n---\n\n# 第1章 夜入青云\n\n## 梗概\n\n进入宗门\n\n## 关键事件\n\n踩点、失手、翻墙。\n';
const P2_NEW = '---\nno: 2\ntitle: 藏书阁\n---\n\n# 第2章 藏书阁\n\n## 梗概\n\n夜探藏书阁\n';

describe('write：不等人点，直接落盘', () => {
  let r;
  let before1;
  before(async () => {
    reset();
    before1 = t.read(P1);
    onGate = async () => assert.fail('外部 agent 这条路上不该推卡片');
    r = await call('write', { target: 'plot:1', content: P1_NEW, mode: 'overwrite' });
  });

  test('气泡标 MCP，挂一条工具条', () => {
    const turns = mcpTurns();
    assert.equal(turns.length, 1);
    const seg = turns[0].segments;
    assert.equal(seg.length, 1);
    assert.equal(seg[0].kind, 'tool');
    assert.equal(seg[0].call.name, 'write');
  });

  test('没有推卡片，落盘那一问替作者答了、记在那一行上', () => {
    assert.equal(gates.length, 0);
    const answers = mcpTurns()[0].segments[0].call.answers;
    assert.equal(answers.length, 1);
    assert.equal(answers[0].kind, 'review');
    assert.equal(answers[0].answer, '采纳');
    assert.equal(answers[0].detail, P1);
  });

  test('已经落盘', async () => {
    const plot = await project.readPlot(P1);
    assert.equal(plot.sections['梗概'], '进入宗门');
  });

  test('改动账：这一份改了，改之前那一版存进了历史版本（带备注）', async () => {
    const changes = mcpTurns()[0].segments[0].call.changes;
    const f = changes.files.find((x) => x.path === P1);
    assert.equal(f.status, 'modified');
    assert.ok(f.before, JSON.stringify(f));
    assert.equal(await bundle.history.readSnapshot(project, P1, f.before), before1);
    const listed = await bundle.history.listSnapshots(project, P1);
    assert.ok(listed.find((v) => v.id === f.before).note.startsWith('Agent：'), JSON.stringify(listed));
  });

  test('返回里没有正文，只有形状、结论与改动清单', () => {
    assert.equal(r.isError, false);
    assert.ok(!r.text.includes('踩点、失手'), r.text);
    // 改动清单只按对象名说话（设计稿 3.4）；真实路径留在改动账与工具条上。
    assert.ok(r.text.includes('修改 plot:1'), r.text);
    assert.ok(!r.text.includes(`修改 ${P1}`), r.text);
    assert.ok(r.text.includes('撤销'), r.text);
  });

  test('工具条上记着落盘结论，推给前端的那一行带着改动账', () => {
    assert.ok(mcpTurns()[0].segments[0].call.summary.includes('覆盖'), mcpTurns()[0].segments[0].call.summary);
    const result = posted.filter((m) => m.type === 'toolResult').at(-1);
    assert.equal(result.changes.files[0].path, P1);
  });

  test('收尾放开生成位', () => {
    assert.equal(controller.busy, false);
    const busy = posted.filter((m) => m.type === 'busy').map((m) => m.value);
    assert.deepEqual(busy, [true, false]);
  });
});

describe('撤销这一步', () => {
  let row;
  let turn;
  before(async () => {
    reset();
    turn = mcpTurns()[0];
    row = turn.segments[0].call;
    await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
  });

  test('放回改之前那一版', async () => {
    const plot = await project.readPlot(P1);
    assert.equal(plot.sections['梗概'], '第 1 章要达成的事');
  });

  test('那一行记下撤销过了，推给前端', () => {
    assert.ok(row.undone && row.undone.summary.includes('已放回 1 份'), JSON.stringify(row.undone));
    const result = posted.filter((m) => m.type === 'toolResult').at(-1);
    assert.equal(result.callId, row.callId);
    assert.ok(result.undone);
  });

  test('agent 写的那一版也存了一版（撤销本身也退得回来）', async () => {
    const listed = await bundle.history.listSnapshots(project, P1);
    assert.ok(listed.some((v) => (v.note ?? '').startsWith('撤销「')), JSON.stringify(listed));
  });

  test('再点一次：只说撤销过了，不动磁盘', async () => {
    const text = t.read(P1);
    reset();
    await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
    assert.equal(t.read(P1), text);
    assert.ok(toasts().some((x) => x.message.includes('已经撤销过')), JSON.stringify(toasts()));
  });
});

describe('连着几次调用', () => {
  test('接在上一次的同一个气泡里', async () => {
    reset();
    await call('write', { target: 'plot:2', content: P2_NEW, mode: 'overwrite' });
    const turns = mcpTurns();
    assert.equal(turns.length, 1);
    assert.equal(turns[0].segments.length, 2);
  });

  test('作者说了话之后另起一个气泡', async () => {
    controller.current.turns.push({ id: 'u-x', role: 'user', content: '先停一下', at: new Date().toISOString() });
    await call('write', { target: 'plot:2', content: P2_NEW + '\n补充一行。\n', mode: 'overwrite' });
    assert.equal(mcpTurns().length, 2);
    assert.equal(controller.current.turns.at(-1).mcp, true);
  });
});

describe('生成位被占', () => {
  test('当场回 isError，不排队；说清是对话页的生成占着、跑了多久', async () => {
    const lease = controller.beginGeneration();
    try {
      const r = await call('write', { target: 'plot:1', content: P1_NEW, mode: 'overwrite' });
      assert.equal(r.isError, true);
      assert.ok(r.text.startsWith('Novelwarden 当前正在运行「对话页的生成」（已运行 1 秒）'), r.text);
      assert.ok(r.text.includes('请等它结束再试，或者请作者在 Novelwarden 的进度条上先取消它'), r.text);
    } finally {
      lease.release();
    }
  });

  // 从前一律说「对话页里正在跑另一个生成任务」：agent 以为是作者在用，其实是它自己上一次断开的调用开的长任务还在跑。
  test('另一次 agent 调用开了长任务：报那个长任务的名字、进度与谁发起的', async () => {
    const lease = controller.beginGeneration('Agent 调用「sync」');
    let finish;
    let started;
    const ready = new Promise((r) => (started = r));
    // 照真实的样子套两层：MCP 外壳那一行，里面是 sync 开的「同步第 N 章」（features/finalize.ts 的 finalizeChapterInTask）。
    const running = bundle.progress.runTask('MCP', () =>
      bundle.progress.runTask('同步第 3 章', async ({ report }) => {
        report({ message: '《山门》 · 叙事线', current: 1, total: 3 });
        started();
        await new Promise((r) => (finish = r));
      })
    );
    await ready;
    try {
      const r = await call('write', { target: 'plot:1', content: P1_NEW, mode: 'overwrite' });
      assert.equal(r.isError, true);
      assert.ok(
        r.text.startsWith('Novelwarden 当前正在运行「同步第 3 章」（已运行 1 秒，进度 1/3，由Agent 调用「sync」发起）'),
        r.text
      );
      assert.ok(!r.text.includes('对话页'), r.text);
    } finally {
      finish();
      await running;
      lease.release();
    }
  });

  test('说法：分钟、拿锁之前就在跑的任务不算、说不上来时的兜底', () => {
    const { describeBusy } = bundle.mcpCtl;
    const tasks = [
      { id: 'a', title: '记设定', message: '', elapsedMs: 600_000 },
      { id: 'b', title: 'MCP', message: '写一份文件', elapsedMs: 125_000 },
    ];
    // 拿锁之前就在跑的「记设定」不是占锁的那一个，MCP 外壳那一行也不报。
    assert.ok(describeBusy({ label: 'Agent 调用「write」', elapsedMs: 125_000 }, tasks).startsWith('Novelwarden 当前正在运行「Agent 调用「write」」（已运行 2 分 5 秒）'));
    // 对话页的生成不开任务：拿锁之后工程页上另开的任务与锁无关，只报占位方。
    const page = [{ id: 'c', title: '整合设定', message: '', elapsedMs: 3_000 }];
    assert.ok(describeBusy({ label: '对话页的生成', elapsedMs: 42_000 }, page).startsWith('Novelwarden 当前正在运行「对话页的生成」（已运行 42 秒）'));
    assert.ok(describeBusy(undefined, tasks).startsWith('Novelwarden 当前正在运行「记设定」（已运行 10 分 0 秒）'));
    assert.equal(describeBusy(undefined, []), 'Novelwarden 正在跑另一个生成任务。等它结束再试，或者请作者先停掉它。');
  });

  test('有任务在跑时不撤销', async () => {
    const turn = mcpTurns()[0];
    const row = turn.segments[1].call;
    const text = t.read(P2);
    const lease = controller.beginGeneration();
    reset();
    try {
      await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
    } finally {
      lease.release();
    }
    assert.equal(t.read(P2), text);
    assert.equal(row.undone, undefined);
    assert.ok(toasts().some((x) => x.level === 'error' && x.message.includes('有任务在跑')), JSON.stringify(toasts()));
  });
});

describe('edit：不等人点，改完撤销得了', () => {
  let r;
  let row;
  before(async () => {
    reset();
    onGate = async () => assert.fail('不该问作者');
    r = await call('edit', { target: 'plot:1', old: '第 1 章要达成的事', new: '离开宗门' });
    const turn = mcpTurns().at(-1);
    row = turn.segments.at(-1).call;
  });

  test('改了，没推卡片', async () => {
    assert.equal(r.isError, false, r.text);
    assert.equal(gates.length, 0);
    const plot = await project.readPlot(P1);
    assert.equal(plot.sections['梗概'], '离开宗门');
  });

  test('之后又被改过：撤销跳过它，不拿旧版去盖', async () => {
    const changed = t.read(P1).replace('离开宗门', '作者自己改的');
    t.write(P1, changed);
    project.invalidate();
    await controller.handle({ type: 'undoAgentStep', turnId: mcpTurns().at(-1).id, callId: row.callId });
    assert.equal(t.read(P1), changed);
    assert.ok(row.undone.summary.includes('跳过 1 份'), row.undone.summary);
  });
});

describe('edit edits：一次改几处只算一步，撤一次全退回', () => {
  const REL = 'chapters/031-批量.txt';
  const RAW = '雨下了三天。\n\n他走了过去。\n灯灭了。\n';
  before(() => {
    reset();
    onGate = async () => assert.fail('不该问作者');
    t.write(REL, RAW);
    project.invalidate();
  });
  after(() => {
    t.remove(REL);
    project.invalidate();
  });

  test('三处一起改：一行工具条、改动清单一份；撤销后逐字节还原', async () => {
    const r = await call('edit', {
      target: 'chapter:31',
      edits: [{ old: '灯灭了', new: '灯亮着' }, { old: '三天', new: '三夜' }, { old: '走了过去', new: '走过去' }],
    });
    assert.equal(r.isError, false, r.text);
    assert.equal(t.read(REL), '雨下了三夜。\n\n他走过去。\n灯亮着。\n');
    const turn = mcpTurns().at(-1);
    const row = turn.segments.at(-1).call;
    assert.equal(row.title, '改第 31 章里的 3 处文字');
    assert.deepEqual(row.changes.files.map((f) => f.path), [REL]);
    await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
    assert.equal(t.read(REL), RAW);
  });

  test('有一项对不上：没有改动可撤，正文不动', async () => {
    const r = await call('edit', { target: 'chapter:31', edits: [{ old: '三天', new: '三夜' }, { old: '没有这句', new: 'x' }] });
    assert.equal(r.isError, true);
    assert.ok(r.text.includes('第 2 项'), r.text);
    assert.equal(t.read(REL), RAW);
  });
});

// 参数本来就不对的调用：不该先在对话页弹一张「改「」里的一段文字」，再等作者答完才报错。
describe('参数不对：当场回话，不问、不占生成位', () => {
  const cases = [
    ['edit 什么都没给', 'edit', {}, 'target 是必填的'],
    ['edit 缺 new', 'edit', { target: 'plot:1', old: '进入宗门' }, 'new 是必填的'],
    ['edit 的 edits 与 old 同给', 'edit', { target: 'plot:1', old: 'a', edits: [{ old: 'a', new: 'b' }] }, '二选一'],
    ['edit 的 edits 有一项缺 new', 'edit', { target: 'plot:1', edits: [{ old: 'a', new: 'b' }, { old: 'c' }] }, 'edits 第 2 项缺少：new'],
    ['sync 光给 expectedTextHash', 'sync', { chapter: 1, expectedTextHash: '0123456789abcdef' }, '只配 plotUnchanged / markSynced'],
    ['sync 章号不是整数', 'sync', { chapter: '十二' }, 'chapter'],
    ['sync 章号是 0', 'sync', { chapter: 0 }, 'chapter 要是 ≥ 1 的整数章号'],
    ['sync 多给了 path', 'sync', { chapter: 1, path: P1 }, 'path'],
    ['annotations 认不出的动作', 'annotations', { action: 'explode' }, '认不出动作「explode」'],
    ['write 缺 content', 'write', { target: 'plot:1' }, 'content'],
    ['write 的 target 用了自由写法', 'write', { target: '第12章', content: 'x' }, 'chapter:12'],
  ];
  for (const [label, name, args, want] of cases) {
    test(label, async () => {
      reset();
      onGate = async () => assert.fail('不该问作者');
      const r = await call(name, args);
      assert.equal(r.isError, true);
      assert.ok(r.text.includes(want), r.text);
      assert.deepEqual(posted.filter((m) => ['toolCall', 'busy', 'turnDone', 'gate'].includes(m.type)), []);
    });
  }

  test('生成位被占时照样先说参数不对', async () => {
    const lease = controller.beginGeneration();
    try {
      const r = await call('edit', {});
      assert.ok(r.text.includes('target 是必填的'), r.text);
    } finally {
      lease.release();
    }
  });
});

describe('generate 正文接着写：落盘追加在已有正文后面', () => {
  const CH = 'chapters/001-夜入青云.md';
  let r;
  before(async () => {
    reset();
    t.write(CH, '# 夜入青云\n\n雨下了三天。\n');
    project.invalidate();
    onGate = async () => 'proceed';
    r = await call('write', { target: 'chapter:1', content: '林昭翻过了墙。', mode: 'append' });
  });

  test('原有的正文还在，新写的接在后面', async () => {
    const text = t.read(CH);
    assert.ok(text.indexOf('雨下了三天') >= 0 && text.indexOf('林昭翻过了墙') > text.indexOf('雨下了三天'), text);
    assert.equal(r.isError, false, r.text);
  });
});

// sync 这条路上没有功能层的确认框（只有工程页右键与批量同步才弹），所以这里守的是落盘、记账、改动清单与撤销。
// 「途中的确认替作者答、回给 agent」的说法由下面「改动清单」一节的 describeStepForAgent 用例守着。
describe('sync：同步一章，落盘、记账、撤销得了', () => {
  const CH = 'chapters/001-夜入青云.md';
  let r;
  let row;
  let turn;
  let before1;
  let modelCalls = 0;
  before(async () => {
    reset();
    before1 = t.read(P1);
    replyFn = () => {
      modelCalls += 1;
      return PLOT_JSON;
    };
    onGate = async () => assert.fail('外部 agent 这条路上不该推卡片');
    r = await call('sync', { chapter: 1 });
    turn = mcpTurns().at(-1);
    row = turn.segments.at(-1).call;
  });

  test('照正文更新了第 1 章的细纲：记上正文的指纹', async () => {
    assert.equal(r.isError, false, r.text);
    project.invalidate();
    const chapter = (await project.listChapters()).find((c) => c.relPath === CH);
    const plot = await project.readPlot(P1);
    assert.equal(plot.sourceHash, chapter.contentHash);
  });

  test('工具条标题写着同步第几章，改动账记真实路径', () => {
    assert.equal(row.title, '同步第 1 章');
    assert.ok(row.changes.files.some((f) => f.path === P1 && f.status === 'modified'), JSON.stringify(row.changes));
    assert.equal(gates.length, 0);
  });

  test('回给 agent 的改动清单写对象名，不写元数据目录', () => {
    assert.ok(r.text.includes('修改 plot:1'), r.text);
    assert.ok(!r.text.includes('.novelwarden/'), r.text);
    assert.ok(r.text.includes('check()'), r.text);
  });

  test('已同步、正文没改过：再调一次不调模型，说明怎么重算', async () => {
    const n = modelCalls;
    assert.ok(n > 0, '第一次同步应当调过模型');
    const again = await call('sync', { chapter: 1 });
    assert.equal(again.isError, false, again.text);
    assert.equal(modelCalls, n);
    assert.ok(again.text.includes('已同步，正文之后没改过'), again.text);
    assert.ok(again.text.includes('工程页'), again.text);
  });

  test('撤销：细纲回到同步之前那一版', async () => {
    await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
    assert.equal(t.read(P1), before1);
  });

  after(() => {
    replyFn = () => PLOT_JSON;
  });
});

describe('改动清单：回给 agent 的那份写对象名', () => {
  test('新建一张角色卡：清单写 character:名，工具条记真实路径', async () => {
    reset();
    const CARD = '.novelwarden/characters/沈青.md';
    const r = await call('write', { target: 'character:沈青', content: '# 沈青\n\n## 身份\n\n师姐。\n' });
    assert.equal(r.isError, false, r.text);
    assert.ok(r.text.includes('新建 character:沈青'), r.text);
    assert.ok(!r.text.includes(`新建 ${CARD}`), r.text);
    const call0 = mcpTurns().at(-1).segments.at(-1).call;
    assert.deepEqual(call0.changes.files.map((f) => [f.path, f.status]), [[CARD, 'created']]);
  });

  test('describeStepForAgent：路径按给的换算说，代答照样列出；不给换算就是路径', () => {
    const { describeStepForAgent } = bundle.mcpCtl;
    const step = { files: [{ path: P1, status: 'modified', wordsBefore: 10, wordsAfter: 12 }] };
    const answers = [{ kind: 'confirm', question: '清理不该当别名的词？\n详情', answer: '清理' }];
    const named = describeStepForAgent(step, answers, (rel) => (rel === P1 ? 'plot:1' : rel));
    assert.ok(named.includes('- 修改 plot:1，10 → 12 字'), named);
    assert.ok(named.includes('途中的确认已按缺省作答：\n- 清理不该当别名的词？ → 清理'), named);
    assert.ok(describeStepForAgent(step, []).includes(`- 修改 ${P1}`));
  });
});

describe('简报', () => {
  test('纯客观简报：报书名与进度，不推下一步', async () => {
    const brief = await backend.brief();
    assert.ok(brief.startsWith('# 当前工程'), brief);
    assert.ok(brief.includes('《青云剑录》'), brief);
    assert.ok(!brief.includes('下一步'), brief);
  });
});

describe('写前简报的软提醒', () => {
  const callWith = (name, args, memo) => backend.call(name, args, signal(), undefined, undefined, memo);

  test('没查过 brief 就新建第 N 章：照常落盘，末尾附一行提醒', async () => {
    const memo = new Map();
    const r = await callWith('write', { target: 'chapter:5', title: '雨夜', content: '雨下了一夜。' }, memo);
    assert.equal(r.isError, false, r.text);
    assert.ok(t.has('chapters/005-雨夜.txt'), '没落盘');
    const last = r.text.trim().split('\n').pop();
    assert.ok(last.includes('brief(chapter=5)'), r.text);
  });

  test('这一会话查过 brief(chapter=N)：不提醒', async () => {
    const memo = new Map();
    const b = await callWith('brief', { chapter: 6 }, memo);
    assert.equal(b.isError, false, b.text);
    const r = await callWith('write', { target: 'chapter:6', title: '晴', content: '天晴了。' }, memo);
    assert.equal(r.isError, false, r.text);
    assert.ok(!r.text.includes('brief(chapter='), r.text);
  });

  test('查的是别的章：照样提醒', async () => {
    const memo = new Map();
    await callWith('brief', { chapter: 6 }, memo);
    const r = await callWith('write', { target: 'chapter:7', title: '风', content: '起风了。' }, memo);
    assert.ok(r.text.includes('brief(chapter=7)'), r.text);
  });

  test('覆盖、写细纲、没有会话小本子（REST / CLI）：都不提醒', async () => {
    const memo = new Map();
    const over = await callWith('write', { target: 'chapter:5', content: '雨停了。', mode: 'overwrite' }, memo);
    assert.ok(!over.text.includes('brief(chapter='), over.text);
    const plot = await callWith('write', { target: 'plot:8', title: '雾', content: '## 梗概\n\n起雾\n' }, memo);
    assert.ok(!plot.text.includes('brief(chapter='), plot.text);
    const bare = await call('write', { target: 'chapter:9', title: '雪', content: '下雪了。' });
    assert.ok(!bare.text.includes('brief(chapter='), bare.text);
  });

  test('新建失败（已存在）不提醒', async () => {
    const r = await callWith('write', { target: 'chapter:9', content: '又下雪了。' }, new Map());
    assert.equal(r.isError, true, r.text);
    assert.ok(!r.text.includes('brief(chapter='), r.text);
  });

  // 落点由 locator 在写入时算（这一章照第 8 章细纲的文件名落成 008-雾.txt），提醒按「新建的是不是第 N 章」认，不比路径。
  test('照细纲镜像落盘的新章：照样提醒', async () => {
    const r = await callWith('write', { target: 'chapter:8', content: '雾里有人。' }, new Map());
    assert.equal(r.isError, false, r.text);
    assert.ok(t.has('chapters/008-雾.txt'), r.text);
    assert.ok(r.text.trim().split('\n').pop().includes('brief(chapter=8)'), r.text);
  });
});

describe('写前简报：同一会话不重发文风指南', () => {
  const callWith = (name, args, memo) => backend.call(name, args, signal(), undefined, undefined, memo);

  // 小本子经执行端交给工具（`ToolEnv.memo`）：同一会话第二次只给一行；没有小本子的请求（REST、CLI）每次整份。
  test('同一本小本子：第二次换成一行；不给小本子：每次整份', async () => {
    t.write('.novelwarden/style.md', '# 文风指南\n\n## 句式\n\n- 短句为主。\n');
    const memo = new Map();
    const first = await callWith('brief', { chapter: 2 }, memo);
    assert.equal(first.isError, false, first.text);
    assert.ok(first.text.includes('## 文风指南') && !first.text.includes('同本会话第'), first.text);
    const second = await callWith('brief', { chapter: 3 }, memo);
    assert.ok(!second.text.includes('## 文风指南') && second.text.includes('同本会话第 2 章简报'), second.text);
    const bare = await call('brief', { chapter: 3 });
    assert.ok(bare.text.includes('## 文风指南') && !bare.text.includes('同本会话第'), bare.text);
  });
});

describe('Git 自动同步触发', () => {
  test('MCP 写盘、同步与撤销触发 gitSync.notifyChange，只读查询不触发', async () => {
    const events = [];
    const orig = controller.gitSync.notifyChange.bind(controller.gitSync);
    controller.gitSync.notifyChange = (trigger, relPath) => {
      events.push({ trigger, relPath });
    };
    try {
      // 只读查询不触发
      const rd = await call('read', { target: 'config' });
      assert.equal(rd.isError, false, rd.text);
      assert.equal(events.length, 0);

      // 写盘触发 save 且带上文件路径
      const wr = await call('write', { target: 'lore:地点/青云塔', content: '## 概要\n\n七层石塔。\n' });
      assert.equal(wr.isError, false, wr.text);
      assert.ok(events.some((e) => e.trigger === 'save' && e.relPath && e.relPath.includes('青云塔')), JSON.stringify(events));

      // 撤销上一步也触发 save
      const mcpTurn = [...controller.current.turns].reverse().find((x) => x.mcp);
      const lastCall = [...(mcpTurn?.segments ?? [])].reverse().find((s) => s.kind === 'tool' && s.call.name === 'write')?.call;
      assert.ok(mcpTurn && lastCall);
      events.length = 0;
      await controller.handle({ type: 'undoAgentStep', turnId: mcpTurn.id, callId: lastCall.callId });
      assert.ok(events.some((e) => e.trigger === 'save'), JSON.stringify(events));

      // sync(markSynced=true) 触发 finalize（第 8 章在前面已同时建好细纲和正文）
      events.length = 0;
      const sy = await call('sync', { chapter: 8, markSynced: true });
      assert.equal(sy.isError, false, sy.text);
      assert.ok(events.some((e) => e.trigger === 'finalize'), JSON.stringify(events));
    } finally {
      controller.gitSync.notifyChange = orig;
    }
  });
});

describe('第 25 条：自动代答边界、confirm 回落与 ledger 例外', () => {
  test('无 reviewReplace 的宿主覆盖写入：经 confirm 显式授权代答，可存历史并撤销', async () => {
    const bare = makeFakeHost({
      name: 'standalone',
      supportsVscodeLm: true,
      settings: () => h.host.config.read(),
      overrides: { reviewReplace: undefined, mergeTexts: undefined },
    });
    const beforeText = t.read(P1);
    const nextText = beforeText.replace('作者自己改的', '无审阅宿主覆盖');
    assert.notEqual(nextText, beforeText);
    bundle.host.initHost(bare.host);
    try {
      reset();
      const r = await call('write', { target: 'plot:1', content: nextText, mode: 'overwrite' });
      assert.equal(r.isError, false, r.text);
      assert.equal(bare.confirms.length, 0);
      const plot = await project.readPlot(P1);
      assert.equal(plot.sections['梗概'], '无审阅宿主覆盖');

      const turn = mcpTurns().at(-1);
      const row = turn.segments.at(-1).call;
      assert.equal(row.answers.length, 1);
      assert.equal(row.answers[0].kind, 'confirm');
      assert.equal(row.answers[0].answer, '覆盖');
      const f = row.changes.files.find((x) => x.path === P1);
      assert.equal(f.status, 'modified');
      assert.equal(await bundle.history.readSnapshot(project, P1, f.before), beforeText);

      await controller.handle({ type: 'undoAgentStep', turnId: turn.id, callId: row.callId });
      assert.equal(t.read(P1), beforeText);
    } finally {
      bundle.host.initHost(h.host);
    }
  });

  test('rename / annotations(done) / sync(plotUnchanged)：零自动代答，均有改动账与可撤销', async () => {
    // 1. rename
    const srcLore = '.novelwarden/lore/地点/青云峰.md';
    const dstLore = '.novelwarden/lore/地点/苍云峰.md';
    t.write(srcLore, '## 概要\n\n主峰。\n');
    project.invalidate();
    reset();
    const rn = await call('rename', { target: 'lore:地点/青云峰', name: '苍云峰' });
    assert.equal(rn.isError, false, rn.text);
    assert.equal(t.has(dstLore), true);
    assert.equal(t.has(srcLore), false);
    const rnTurn = mcpTurns().at(-1);
    const rnRow = rnTurn.segments.at(-1).call;
    assert.equal(rnRow.answers?.length ?? 0, 0);
    assert.ok(rnRow.changes.files.some((f) => f.status === 'moved' && f.path === dstLore && f.from === srcLore));
    await controller.handle({ type: 'undoAgentStep', turnId: rnTurn.id, callId: rnRow.callId });
    assert.equal(t.has(srcLore), true);
    assert.equal(t.has(dstLore), false);

    // 2. annotations(done)
    const annFile = 'chapters/009-雪.txt';
    const ws = new bundle.ws.Workspace(project);
    const annId = await bundle.annotations.addAnnotationTo(ws, project, annFile, {
      quote: '下雪了',
      start: 0,
      end: 3,
      mode: 'edit',
      note: '补一句脚步声',
    });
    const annDocRel = project.annotationPathFor(annFile);
    const annBefore = t.read(annDocRel);
    reset();
    const done = await call('annotations', { action: 'done', target: 'chapter:9', id: annId });
    assert.equal(done.isError, false, done.text);
    assert.ok(!t.read(annDocRel).includes(annId), t.read(annDocRel));
    const annTurn = mcpTurns().at(-1);
    const annRow = annTurn.segments.at(-1).call;
    assert.equal(annRow.answers?.length ?? 0, 0);
    assert.ok(annRow.changes.files.some((f) => f.path === annDocRel && f.status === 'modified' && f.before));
    await controller.handle({ type: 'undoAgentStep', turnId: annTurn.id, callId: annRow.callId });
    assert.equal(t.read(annDocRel), annBefore);

    // 3. sync(plotUnchanged)
    const ch8PlotBefore = t.read('.novelwarden/summaries/008-雾.md');
    t.write('chapters/008-雾.txt', '雾里有人，脚步很轻。');
    project.invalidate();
    reset();
    const pu = await call('sync', { chapter: 8, plotUnchanged: true });
    assert.equal(pu.isError, false, pu.text);
    const puTurn = mcpTurns().at(-1);
    const puRow = puTurn.segments.at(-1).call;
    assert.equal(puRow.answers?.length ?? 0, 0);
    assert.ok(puRow.changes.files.some((f) => f.path === '.novelwarden/summaries/008-雾.md' && f.status === 'modified'));
    await controller.handle({ type: 'undoAgentStep', turnId: puTurn.id, callId: puRow.callId });
    assert.equal(t.read('.novelwarden/summaries/008-雾.md'), ch8PlotBefore);
  });

  test('ledger(append) 例外：只追加一行、不动旧行、不存历史快照、不进 ChangeJournal 与对话页', async () => {
    const LEDGER_REL = project.ledgerMirrorOf('chapters/001-夜入青云.md');
    const turnsBefore = mcpTurns().length;
    const segsBefore = mcpTurns().at(-1)?.segments.length ?? 0;
    reset();

    const first = await call('ledger', {
      action: 'append',
      target: 'chapter:1',
      kind: 'zhuque',
      status: 'ok',
      summary: '初稿完成',
    });
    assert.equal(first.isError, false, first.text);
    const line1 = t.read(LEDGER_REL).trim();
    assert.ok(line1.includes('初稿完成'), line1);

    const second = await call('ledger', {
      action: 'append',
      target: 'chapter:1',
      kind: 'calibrate',
      status: 'done',
      summary: '同步完成',
    });
    assert.equal(second.isError, false, second.text);

    // 只追加一行，旧行原样保留
    const lines = t.read(LEDGER_REL).trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines[0], line1);
    assert.ok(lines[1].includes('同步完成'), lines[1]);

    // 不进对话页、不占生成位、不记 ChangeJournal
    assert.equal(mcpTurns().length, turnsBefore);
    assert.equal(mcpTurns().at(-1)?.segments.length ?? 0, segsBefore);
    assert.deepEqual(posted.filter((m) => ['toolCall', 'toolResult', 'busy', 'turnDone'].includes(m.type)), []);

    // 不存历史快照
    const snaps = await bundle.history.listSnapshots(project, LEDGER_REL);
    assert.deepEqual(snaps, []);
  });
});
