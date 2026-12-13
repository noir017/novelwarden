/**
 * 每个工具自报的**意图**：这一步是什么性质、在工具条上怎么称呼。
 *
 * 按 `gate` 档位决定怎么跑的是 MCP 执行端（`controller/mcp.ts`）：`auto` 直接跑，`mutating` 占生成位、记账、
 * 撤销得了——外部 agent 这条路不等人点（AGENTS 第 19 / 25 条），所以只剩这两档。**说辞与它描述的那件事在同一个
 * 文件里**——改了 `write` 的行为，眼皮底下就是工具条上要对作者说的话。
 *
 * 这里不给 project（纯单测），名字退回路径本身。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const tools = loadModule('src/core/tools/novel/index.ts');

const byName = (name) => tools.NOVEL_TOOLS.find((t) => t.name === name);
const intentOf = (name, args) => byName(name).intent(args);

const PLOT = '.novelwarden/summaries/012-入宗.md';
/** write / edit 的 target 是对象名：确认框上说「第 12 章的细纲」，detail 里写对象名（零 I/O 就认得出）。 */
const PLOT_TARGET = 'plot:12';

describe('读三件套：不问', () => {
  for (const name of ['list', 'read', 'search']) {
    test(`${name} 没有 intent，也不标 mutating / costly`, () => {
      const tool = byName(name);
      // 注册表据此兜一个 auto——读工具不花钱不改东西，问一句只是让人麻木。
      assert.equal(tool.intent, undefined);
      assert.equal(!!tool.mutating, false);
      assert.equal(!!tool.costly, false);
    });
  }
});

describe('write 新建 / 追加：动手的那一档', () => {
  test('新建归 mutating', () => {
    assert.equal(intentOf('write', { target: PLOT_TARGET }).gate, 'mutating');
  });

  test('追加与新建同一档', () => {
    assert.equal(intentOf('write', { target: PLOT_TARGET, mode: 'append' }).gate, 'mutating');
  });

  test('框上写清了写到哪、是新建还是追加', () => {
    const i = intentOf('write', { target: PLOT_TARGET });
    assert.ok(i.title.includes('写入'), i.title);
    assert.ok(i.title.includes('第 12 章的细纲'), i.title);
    assert.ok(i.detail.includes(PLOT_TARGET), i.detail);
    assert.ok(i.detail.includes('新建'), i.detail);
    assert.ok(intentOf('write', { target: PLOT_TARGET, mode: 'append' }).detail.includes('追加'), 'append');
  });

  test('按小节写：框上说是哪一节', () => {
    const i = intentOf('write', { target: 'plot:12#关键事件', mode: 'overwrite' });
    assert.ok(i.title.includes('「关键事件」一节'), i.title);
    assert.ok(i.detail.includes('plot:12#关键事件'), i.detail);
  });

  test('target 写错了照样归 mutating，执行时再拒', () => {
    const i = intentOf('write', { target: '第12章' });
    assert.equal(i.gate, 'mutating');
    assert.ok(i.title.includes('target 写错了'), i.title);
  });

  test('不再自报按钮上的字', () => {
    assert.equal(intentOf('write', { target: PLOT_TARGET }).proceed, undefined);
  });
});

describe('write 覆盖：与新建同一档', () => {
  test('归 mutating', () => {
    assert.equal(intentOf('write', { target: PLOT_TARGET, mode: 'overwrite' }).gate, 'mutating');
  });
});

describe('edit：动手的那一档', () => {
  const args = { target: PLOT_TARGET, old: '林昭', new: '林昀' };

  test('归 mutating', () => {
    assert.equal(intentOf('edit', args).gate, 'mutating');
  });

  // 不写出 old → new，作者回头看工具条只知道它改过，不知道改了什么。
  test('工具条上写出了原文与改成什么', () => {
    const i = intentOf('edit', args);
    assert.ok(i.detail.includes('林昭'), i.detail);
    assert.ok(i.detail.includes('林昀'), i.detail);
  });

  test('删掉一段时说「删掉」而不是留空', () => {
    assert.ok(intentOf('edit', { ...args, new: '' }).detail.includes('删掉'));
  });

  test('all=true 时说清全文都改', () => {
    assert.ok(intentOf('edit', { ...args, all: true }).detail.includes('所有出现的地方'));
  });

  test('不再自报按钮上的字', () => {
    assert.equal(intentOf('edit', args).proceed, undefined);
  });
});

describe('带 action 的工程动作：缺省归 mutating', () => {
  const i = () => intentOf('summary', { action: 'sync' });

  test('归 mutating', () => {
    assert.equal(i().gate, 'mutating');
  });

  // 标题就是动作的说法，作者在框里读到的是中文动作名而不是英文。
  test('标题是那个动作的说法', () => {
    assert.ok(i().title.includes('同步'), i().title);
  });

  test('调模型的动作提醒了随后还会告诉他调几次', () => {
    assert.ok(i().detail.includes('预计调用几次'), i().detail);
  });

  test('不调模型的动作不提调用次数', () => {
    assert.equal(intentOf('characters', { action: 'cleanAliases' }).detail.includes('预计调用几次'), false);
  });

  test('作用对象（path / name）写进框里', () => {
    assert.ok(intentOf('summary', { action: 'finalize', path: PLOT }).detail.includes(PLOT));
    assert.ok(intentOf('characters', { action: 'create', name: '林昭' }).detail.includes('林昭'));
  });

  // 认不出的动作执行时会被拒，但记账的那一步不能因此跳过。
  test('认不出的动作也归 mutating，标题写着工具与动作名', () => {
    const x = intentOf('summary', { action: 'delete' });
    assert.equal(x.gate, 'mutating');
    assert.equal(x.title, '执行 summary delete');
  });
});

describe('长参数不整段摊进框里', () => {
  test('超长的 old 会截断', () => {
    const long = '青'.repeat(200);
    const detail = intentOf('edit', { target: PLOT_TARGET, old: long, new: 'x' }).detail;
    assert.ok(detail.includes('…'), detail.slice(0, 80));
    assert.ok(detail.length < 200, String(detail.length));
  });
});
