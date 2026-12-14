/**
 * 命令面板（Ctrl+K）的纯逻辑（`media/src/editor/commandPaletteCore.ts`，零 DOM）：菜单摊成命令、同名去重、按输入找命令。
 * 面板本身（按键、执行、置灰与 ✓）在 tests/dom/standalone/commandPalette.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 摊平 | 分隔线、只是展开另一份菜单的项不算；子菜单每项各一条、位置带上父项；小标题跟到下一条分隔线；没有 `run` 的交给 `runAction`；置灰、✓、快捷键照抄 |
 * | 去重 | 同名（不算末尾的省略号）只留第一条 |
 * | 找 | 空输入原样全列；名字开头的排最前、挨着的其次、只在位置里的再次、零散的最后；几段都得找得到；大小写不分；命中的字的下标 |
 * | `>` | 以 `>` 开头才是找命令，去掉它是要找的字 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const { flattenMenu, dedupeCommands, searchCommands, isCommandQuery, commandQueryText } = loadModule('media/src/editor/commandPaletteCore.ts');

const noop = () => {};

describe('命令面板：菜单摊成命令', () => {
  test('分隔线、展开另一份菜单的项不算；子菜单每项各一条；小标题跟到下一条分隔线；没有 run 的交给 runAction', () => {
    const ran = [];
    const cmds = flattenMenu(
      [
        { label: '文件', menu: 'file' },
        { label: '布局', heading: true },
        { label: '左侧栏', checked: true, kbd: 'Ctrl+B', run: noop },
        { label: 'sep' },
        { label: '保存', action: 'save', disabled: true, kbd: 'Ctrl+S' },
        { label: '段落格式', disabled: false, submenu: [{ label: '空一行', checked: true, run: noop }, { label: '首行缩进', action: 'indent', arg: '2' }] },
        { label: '只是说明', disabled: true },
      ],
      ['视图'],
      (action, arg) => ran.push([action, arg])
    );
    assert.deepEqual(
      cmds.map((c) => [c.label, c.path.join('›'), !!c.disabled, c.checked, c.kbd]),
      [
        ['左侧栏', '视图›布局', false, true, 'Ctrl+B'],
        ['保存', '视图', true, undefined, 'Ctrl+S'],
        ['空一行', '视图›段落格式', false, true, undefined],
        ['首行缩进', '视图›段落格式', false, undefined, undefined],
      ]
    );
    cmds[1].run();
    cmds[3].run();
    assert.deepEqual(ran, [['save', undefined], ['indent', '2']]);
  });

  test('父项置灰：子菜单里的每一条都置灰', () => {
    const cmds = flattenMenu([{ label: '最近', disabled: true, submenu: [{ label: '青云', run: noop }] }], ['文件']);
    assert.equal(cmds[0].disabled, true);
  });

  test('同名只留第一条（末尾的省略号不算）', () => {
    const cmds = dedupeCommands([
      { label: '存档点…', path: ['文件'], run: noop },
      { label: '存档点…', path: ['标题栏'], run: noop },
      { label: '存档点', path: ['别处'], run: noop },
      { label: '预览 Markdown', path: ['标题栏'], run: noop },
    ]);
    assert.deepEqual(cmds.map((c) => c.path[0]), ['文件', '标题栏']);
  });
});

describe('命令面板：按输入找命令', () => {
  const cmds = [
    { label: '打开文件夹…', path: ['文件'], run: noop },
    { label: '左侧栏', path: ['视图', '布局'], run: noop },
    { label: '底部面板（日志）', path: ['视图', '布局'], run: noop },
    { label: '全书查找替换…', path: ['编辑'], run: noop },
    { label: '查找', path: ['编辑'], run: noop },
    { label: 'Markdown 预览', path: ['标题栏'], run: noop },
  ];
  const labels = (q) => searchCommands(cmds, q).map((h) => h.command.label);

  test('空输入原样全列', () => {
    assert.deepEqual(labels(''), cmds.map((c) => c.label));
    assert.deepEqual(labels('   '), cmds.map((c) => c.label));
  });

  test('名字开头的排最前，名字里挨着的其次', () => {
    assert.deepEqual(labels('查找'), ['查找', '全书查找替换…']);
  });

  test('只在位置里的也找得到（「布局」找出那一组），排在名字里命中的后面', () => {
    assert.deepEqual(labels('布局'), ['左侧栏', '底部面板（日志）']);
    assert.deepEqual(labels('日志'), ['底部面板（日志）']);
  });

  test('几段都得找得到；名字里按顺序找得到那几个字也算（排最后）；大小写不分', () => {
    assert.deepEqual(labels('视图 左'), ['左侧栏']);
    assert.deepEqual(labels('全替'), ['全书查找替换…']);
    assert.deepEqual(labels('markdown'), ['Markdown 预览']);
    assert.deepEqual(labels('没有这一项'), []);
  });

  test('命中的字的下标（画高亮）', () => {
    const [hit] = searchCommands(cmds, '侧栏');
    assert.deepEqual(hit.labelHits, [1, 2]);
    const [loose] = searchCommands(cmds, '全替');
    assert.deepEqual(loose.labelHits, [0, 4]);
  });

  test('以 > 开头才是找命令；去掉它是要找的字', () => {
    assert.equal(isCommandQuery('>布局'), true);
    assert.equal(isCommandQuery('  >'), true);
    assert.equal(isCommandQuery('第 3 章'), false);
    assert.equal(commandQueryText('> 布局'), ' 布局');
  });
});
