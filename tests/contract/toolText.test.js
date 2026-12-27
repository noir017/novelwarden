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
/**
 * 已经拿掉的工具名本身。`lore` 不在这里：它同时是对象种类（`lore:势力/黑雾`、catalog 的 scope），用法由 REMOVED 管。
 * 看目录的旧工具 `list` 只按「把它当工具用」的说法查：annotations 自己有 list 动作，照样要教。
 */
const REMOVED_NAMES = ['`characters`', '`extract`', '`book`', '`summary`', '用 `list`', '`list` 工具', 'list 工具'];

let bundle;

before(() => {
  bundle = loadBundle({
    tools: './src/core/tools/novel/index.ts',
    instructions: './src/core/mcp/instructions.ts',
    books: './src/core/mcp/books.ts',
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

/** 只按对象名说话：不写元数据目录、不教 path= 的写法，也不提已经拿掉的工具。 */
function assertObjectNamesOnly(where, text) {
  assert.doesNotMatch(text, /\.novel(warden|forge)?\//, where);
  assert.doesNotMatch(text, /\bpath=/, where);
  assert.doesNotMatch(text, REMOVED, where);
  for (const name of REMOVED_NAMES) {
    assert.ok(!text.includes(name), `${where} 里还有「${name}」：${text}`);
  }
}

describe('工具说明不提旧链路', () => {
  test('十三个工具都查到了', () => {
    assert.equal(bundle.tools.NOVEL_TOOLS.length, 13);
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
    assert.deepEqual(withAction.map((t) => t.name), ['annotations', 'ledger', 'candidate']);
    for (const tool of withAction) {
      assert.ok(!tool.parameters.properties.action.enum.includes('split'), tool.name);
    }
  });

  test('不写元数据目录、path 参数与已经拿掉的工具', () => {
    for (const tool of bundle.tools.NOVEL_TOOLS) {
      for (const [where, text] of textsOf(tool)) {
        assertObjectNamesOnly(where, text);
      }
    }
  });

  // 守卫自己要能拦住：免得正则写错了、上面那条永远绿。
  test('守卫拦得住旧写法', () => {
    for (const bad of ['见 .novelwarden/characters/', 'read path=chapters/001.txt', 'summary finalize 定稿', '用 `list` 看目录', '`characters` 建卡']) {
      assert.throws(() => assertObjectNamesOnly('例', bad), bad);
    }
    assert.doesNotThrow(() => assertObjectNamesOnly('例', 'annotations list 列出批注；lore:势力/黑雾；catalog scope=lore'));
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

  test('不写元数据目录、path 参数与已经拿掉的工具', () => {
    const text = String(bundle.instructions.MCP_INSTRUCTIONS);
    assertObjectNamesOnly('MCP_INSTRUCTIONS', text);
    // 看目录的工具是 catalog；`lore` 作为工具名只在说明里查（说明不会把它当对象种类写成反引号单词）。
    assert.ok(text.includes('`catalog`'));
    assert.ok(!text.includes('`lore`'), '`lore`');
  });
});

// 多书模式（core/mcp/books.ts）在协议层给每个工具补 `project`、另加 `books`：文字同样只按对象说话，
// 且工具自己不能有叫 `project` 的参数（会被选书吃掉）。
describe('多书模式的文字与参数名', () => {
  test('MULTI_BOOK_INSTRUCTIONS', () => {
    const text = String(bundle.instructions.MULTI_BOOK_INSTRUCTIONS);
    assertClean('MULTI_BOOK_INSTRUCTIONS', text);
    assertObjectNamesOnly('MULTI_BOOK_INSTRUCTIONS', text);
  });

  test('books 工具与补上的 project 参数', () => {
    const { BOOKS_TOOL_SPEC, withProjectParam } = bundle.books;
    for (const [where, text] of textsOf(withProjectParam(BOOKS_TOOL_SPEC))) {
      assertClean(where, text);
      assertObjectNamesOnly(where, text);
    }
  });

  test('十三个工具都没有自己的 project 参数', () => {
    for (const tool of bundle.tools.NOVEL_TOOLS) {
      assert.ok(!('project' in (tool.parameters?.properties ?? {})), tool.name);
    }
  });
});
