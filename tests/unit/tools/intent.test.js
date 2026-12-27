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
  for (const name of ['catalog', 'read', 'search']) {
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

  test('一次改几处：标题说几处，逐处写出原文与改成什么；太多时说还有几处没列', () => {
    const edits = [{ old: '林昭', new: '林昀' }, { old: '三天', new: '' }];
    const i = intentOf('edit', { target: PLOT_TARGET, edits });
    assert.equal(i.gate, 'mutating');
    assert.equal(i.title, '改第 12 章的细纲里的 2 处文字');
    assert.equal(i.detail, 'plot:12\n原文：林昭\n改成：林昀\n原文：三天\n改成：（删掉）');
    const many = intentOf('edit', { target: PLOT_TARGET, edits: Array.from({ length: 13 }, (_, n) => ({ old: `第${n}处`, new: 'x' })) });
    assert.ok(many.detail.endsWith('另有 3 处没列。'), many.detail);
  });

  // 意图在参数校验之前就会算（controller/mcp.ts 的 callTool），什么形状都不许抛。
  test('edits 写歪了也不抛', () => {
    for (const edits of ['甲', [null, 1, {}], {}, []]) {
      assert.equal(intentOf('edit', { target: PLOT_TARGET, edits }).gate, 'mutating', JSON.stringify(edits));
    }
  });

  test('all=true 时说清全文都改', () => {
    assert.ok(intentOf('edit', { ...args, all: true }).detail.includes('所有出现的地方'));
  });

  test('不再自报按钮上的字', () => {
    assert.equal(intentOf('edit', args).proceed, undefined);
  });
});

describe('sync：同步一章，动手的那一档', () => {
  const i = () => intentOf('sync', { chapter: 3 });

  test('归 mutating', () => {
    assert.equal(i().gate, 'mutating');
  });

  // 标题写着哪一章，作者在工具条上读到的是「同步第 3 章」而不是工具名。
  test('标题写着同步第几章', () => {
    assert.equal(i().title, '同步第 3 章');
  });

  // 第 4 条：这条路上没有确认框，预计次数写在工具条上。
  test('detail 写着预计调用次数', () => {
    assert.ok(i().detail.includes('预计 3–4 次调用'), i().detail);
    assert.ok(i().detail.includes('第 3 章'), i().detail);
  });

  // 意图在参数校验之前就算（MCP 执行端先报意图再 check）：章号不对也得说得出一句，不抛。
  test('章号不对：标题退回「同步一章」，照样归 mutating', () => {
    for (const chapter of [undefined, '3', 0, -1, 2.5]) {
      const x = intentOf('sync', { chapter });
      assert.equal(x.gate, 'mutating');
      assert.equal(x.title, '同步一章');
    }
  });
});

describe('annotations：带 action 的那一个', () => {
  test('查询的两个动作归 auto，回复归 mutating', () => {
    assert.equal(intentOf('annotations', { action: 'list' }).gate, 'auto');
    assert.equal(intentOf('annotations', { action: 'open' }).gate, 'auto');
    assert.equal(intentOf('annotations', { action: 'reply' }).gate, 'mutating');
  });

  // 认不出的动作执行时会被拒，但记账的那一步不能因此跳过。
  test('认不出的动作也归 mutating，标题写着工具与动作名', () => {
    const x = intentOf('annotations', { action: 'delete' });
    assert.equal(x.gate, 'mutating');
    assert.equal(x.title, '执行 annotations delete');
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
