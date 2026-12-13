/**
 * 模型每一轮都读的文字里，不许再有旧链路的说法。
 *
 * 卷、剧情段、中转站、拆章随一期重构从代码里删掉了，但工具描述是字符串——删代码不会让它
 * 编译不过，也没有哪条行为测试会因为一句过时的说明变红。而模型是照着这些字去找路径、
 * 填参数的：`list` 的说明里写着「卷纲在 .novelwarden/volumes/」，它就会去列一个不存在的
 * 目录；`search` 的说明里写着 `kinds=volume`，它填进去会被静默丢掉、变成不限种类的搜索。
 *
 * 只查模型读得到的那几处：每个工具的 `description`、每个参数的说明与枚举值、MCP 回给
 * 外部 agent 的 `instructions`。代码注释与 README 里讲「从前……、为什么删掉」的历史说明是有意的，不在这里。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../helpers/load');

/** 旧链路的说法。「卷」单列：它只在作为一个词出现时算（「卷入」「试卷」不算；「分卷」是 write 的 volume 参数，放行）。 */
const STALE = ['中转站', '剧情段', '拆分', '拆成章节', '拆章', '卷纲', 'volumes/', 'manuscripts/', 'beatsHash'];
const VOLUME = /(^|[^入试答画书分])卷(?![入])/;
/**
 * 已经从 MCP 拿掉的工具与动作的用法（2026-12-12 设计稿第 5 节：characters / lore / extract / book 全部、summary 的同步与重建）。
 * 模型照着「summary finalize」去调，只会撞上「没有叫 summary 的工具」。`list` 不在这里：annotations 自己有 list 动作。
 */
const REMOVED = /\b(summary|characters|lore|extract|book)\s+(finalize|sync|rebuildGlobal|create|update|record|build|integrate|style|threads|threadsFromText|import|derive|learn|cleanAliases|merge)\b/;

let bundle;

before(() => {
  bundle = loadBundle({
    tools: './src/core/tools/novel/index.ts',
    instructions: './src/core/mcp/instructions.ts',
  });
});

/** 一个工具里模型看得见的全部文字：描述、参数说明、枚举值。 */
function textsOf(tool) {
  const props = tool.parameters?.properties ?? {};
  return [
    [`${tool.name}.description`, tool.description],
    ...Object.entries(props).flatMap(([key, p]) => [
      [`${tool.name}.${key}`, p.description ?? ''],
      ...(p.enum ?? []).map((v) => [`${tool.name}.${key}.enum`, v]),
    ]),
  ];
}

function assertClean(where, text) {
  for (const word of STALE) {
    assert.ok(!text.includes(word), `${where} 里还有「${word}」：${text}`);
  }
  assert.ok(!VOLUME.test(text), `${where} 里还有「卷」：${text}`);
}

describe('工具说明不提旧链路', () => {
  test('十个工具都查到了', () => {
    assert.equal(bundle.tools.NOVEL_TOOLS.length, 10);
  });

  test('描述、参数说明与枚举值', () => {
    for (const tool of bundle.tools.NOVEL_TOOLS) {
      for (const [where, text] of textsOf(tool)) {
        assertClean(where, text);
      }
    }
  });

  // 「拆分」不许出现在任何一个工具的可用动作枚举里——否则模型会照着列表去点它。
  test('哪个工具的可用动作里都没有 split', () => {
    const withAction = bundle.tools.NOVEL_TOOLS.filter((t) => t.parameters.properties.action);
    assert.deepEqual(withAction.map((t) => t.name), ['annotations']);
    for (const tool of withAction) {
      assert.ok(!tool.parameters.properties.action.enum.includes('split'), tool.name);
    }
  });

  test('不提已经拿掉的工具用法', () => {
    for (const tool of bundle.tools.NOVEL_TOOLS) {
      for (const [where, text] of textsOf(tool)) {
        assert.doesNotMatch(text, REMOVED, where);
      }
    }
  });

  // 「分卷」是 write 的 volume 参数要说的那个词，不能被「卷」那一条误伤。
  test('「分卷」放行，单独的「卷」不放行', () => {
    assert.doesNotThrow(() => assertClean('例', '新章要开新的分卷时传 volume'));
    assert.throws(() => assertClean('例', '写进第二卷'));
  });
});

describe('MCP 说明不提旧链路', () => {
  test('MCP_INSTRUCTIONS', () => {
    const text = String(bundle.instructions.MCP_INSTRUCTIONS);
    assert.ok(text.length > 0);
    assertClean('MCP_INSTRUCTIONS', text);
  });

  // 只按对象名说话：不写元数据目录、不教 path= 的写法，也不提已经拿掉的工具。
  test('不写元数据目录、path 参数与已经拿掉的工具', () => {
    const text = String(bundle.instructions.MCP_INSTRUCTIONS);
    assert.doesNotMatch(text, /\.novel(warden|forge)?\//);
    assert.doesNotMatch(text, /\bpath=/);
    assert.doesNotMatch(text, REMOVED);
    // 不查 `list`：批注的 list 动作照样要教。看目录的工具是 catalog。
    assert.ok(text.includes('`catalog`'));
    for (const name of ['`characters`', '`lore`', '`extract`', '`book`', '`summary`', '用 `list`']) {
      assert.ok(!text.includes(name), name);
    }
  });
});
