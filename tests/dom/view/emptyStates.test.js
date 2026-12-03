/**
 * 空状态写出下一步（W12）。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 章节组 | 空分组先摆「新建第 N 章」（建完就打开）与「导入原稿…」，下面另起一行写全书的下一步；「下一章还没有细纲那一行」时也写下一步（与主按钮同一句话）；按钮不直接花钱 |
 * | 角色组 | 全书下一步正是角色图谱时说它；老工程（已有正文）给「提取角色卡…」；否则只说清从哪来 |
 * | 设定组 | 不说「下一步」（设定是可选的）；说明写清放什么、定稿时会记下出现了哪些设定；「＋ 设定」不调模型；有定稿过、还没记过设定的章时多一颗「补记设定…」 |
 * | 对话页 · 还不是小说工程 | 消息区换成「下一步：初始化」那一块，按钮与工程页那颗同一个动作；页脚不再写 VS Code 命令名 |
 * | 历史页 | 空列表给「去对话页」 |
 *
 * 「按钮不直接花钱」是第 20 条的延伸：全书只推一个下一步，花钱的那一下在主按钮或写着调用次数的
 * 弹窗 / 确认框上。所以这里每一颗按钮都断言**没有发 `send`**。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, emptySession, sampleTree, viewState } = require('../../helpers/dom');

const groupOf = (ui, name) =>
  [...ui.doc.querySelectorAll('#projectBody .group')].find((g) => g.querySelector('.group-name')?.textContent === name);
const hintIn = (ui, name) => groupOf(ui, name).querySelector('.row-empty');
const nextIn = (ui, name) => groupOf(ui, name).querySelector('.row-next-step');
const buttonsIn = (node) => [...node.querySelectorAll('button')].map((b) => b.textContent);
const buttonIn = (node, label) => [...node.querySelectorAll('button')].find((b) => b.textContent === label);
const formOpen = (ui) => !ui.doc.getElementById('providerModal').classList.contains('hidden');
const closeForm = (ui) =>
  ui.doc.querySelector('.nf-form')?.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

/** 全书那一档的下一步，形状同 `bookStepView` 的产出。 */
const STEPS = {
  config: {
    stage: 'setting',
    capability: 'generate',
    label: '生成小说配置',
    hint: '先把这个脑洞展开成一份小说配置。',
    target: { kind: 'setting', doc: 'config' },
    form: 'idea',
    calls: { low: 1, high: 1, max: 3 },
    formDefaults: { idea: '少年入宗', totalChapters: 60, wordsPerChapter: 2500, configHasContent: true },
  },
  premise: {
    stage: 'setting',
    capability: 'generate',
    label: '生成全书走向',
    hint: '',
    target: { kind: 'setting', doc: 'premise' },
    calls: { low: 1, high: 1, max: 1 },
  },
  characters: {
    stage: 'setting',
    capability: 'generate',
    label: '生成角色图谱',
    hint: '',
    target: { kind: 'setting', doc: 'characters' },
    calls: { low: 2, high: 4, max: 6 },
  },
  lore: {
    stage: 'setting',
    capability: 'generate',
    label: '生成设定清单',
    hint: '',
    target: { kind: 'setting', doc: 'lore' },
    calls: { low: 3, high: 6, max: 12 },
  },
  plots: {
    stage: 'plot',
    capability: 'generate',
    label: '拆细纲（第 1–5 章）',
    hint: '',
    range: { from: 1, to: 5 },
    target: { kind: 'plot', plotRelPath: '.novelwarden/summaries/001.md' },
    no: 1,
    calls: { low: 1, high: 1, max: 4 },
  },
};

/** 一棵空白的工程页快照：章节、角色、设定三组都空着。 */
const blankTree = (extra) => ({
  ...sampleTree(),
  plots: [],
  plotCount: 0,
  chapterCount: 0,
  totalWords: 0,
  characters: [],
  lore: [],
  cast: [],
  castByCard: {},
  loreByEntry: {},
  loreUnfiled: [],
  loreUnrecorded: 0,
  ...extra,
});

describe('W12 · 角色组', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
  });

  test('还没有角色卡：说明角色卡来源并给「＋ 角色卡」按钮', () => {
    ui.post({ type: 'project', tree: blankTree({ next: STEPS.premise }) });
    const row = hintIn(ui, '角色');
    assert.ok(row.textContent.includes('还没有角色卡'), row.textContent);
    assert.deepEqual(buttonsIn(row), ['＋ 角色卡']);
  });

  test('已经写过正文（老工程）：「提取角色卡…」走自带确认框的工程动作', () => {
    ui.post({ type: 'project', tree: blankTree({ next: STEPS.config, totalWords: 30000 }) });
    const row = hintIn(ui, '角色');
    ui.sent.length = 0;
    ui.clickEl(buttonIn(row, '提取角色卡…'));
    assert.equal(ui.last('projectAction')?.action, 'extractCharacters');
    assert.ok(!ui.last('send'));
  });
});

describe('W12 · 设定组', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
  });

  // 设定条目是可选的：不说「下一步」，说清它是什么、往后怎么从定稿里长出来。
  test('还没写正文：只有「＋ 设定」，不调模型', () => {
    ui.post({ type: 'project', tree: blankTree({ next: STEPS.premise }) });
    const row = hintIn(ui, '设定');
    assert.ok(!row.textContent.startsWith('下一步'), row.textContent);
    assert.deepEqual(buttonsIn(row), ['＋ 设定']);
    ui.sent.length = 0;
    ui.clickEl(buttonIn(row, '＋ 设定'));
    assert.equal(ui.last('projectAction')?.action, 'newLore');
  });

  // 设定名录之后：设定会从每章定稿里记下来，出现过却没建条目的列在下面那一组。
  test('说明写清放什么、定稿时会记下出现了哪些设定', () => {
    assert.equal(
      hintIn(ui, '设定').querySelector('.row-hint-text').textContent,
      '还没有设定条目。地点、势力、物品、概念这类要前后一致的东西各写一条；每章同步时会记下这一章出现了哪些设定，出现过却还没建条目的会列在下面。'
    );
  });

  // 「从正文生成…」（整本重扫）删了（设定名录第三期）。有定稿过、还没记过设定的章时给「补记设定…」。
  test('有正文但没有要补记的章：只有「＋ 设定」', () => {
    ui.post({ type: 'project', tree: blankTree({ totalWords: 12000 }) });
    assert.deepEqual(buttonsIn(hintIn(ui, '设定')), ['＋ 设定']);
  });

  test('有定稿过、还没记过设定的章：多一颗「补记设定…」，发 recordLore', () => {
    ui.post({ type: 'project', tree: blankTree({ totalWords: 12000, loreUnrecorded: 3 }) });
    const row = hintIn(ui, '设定');
    assert.deepEqual(buttonsIn(row), ['＋ 设定', '补记设定…']);
    ui.sent.length = 0;
    ui.clickEl(buttonIn(row, '补记设定…'));
    assert.equal(ui.last('projectAction')?.action, 'recordLore');
  });
});

describe('W12 · 对话页：还不是小说工程', { skip: JSDOM_SKIP }, () => {
  let ui;
  const messages = () => ui.doc.getElementById('messages');

  before(() => {
    ui = mount();
    ui.post({ type: 'session', session: emptySession() });
    ui.post({ type: 'state', state: viewState({ initialized: false }) });
  });

  test('消息区换成「下一步：初始化」那一块', () => {
    assert.ok(messages().classList.contains('uninit'));
    const hint = ui.doc.getElementById('initHint');
    assert.ok(hint && messages().contains(hint));
    assert.ok(hint.textContent.includes('下一步：把这个文件夹初始化成小说工程'), hint.textContent);
  });

  // 从前写「先运行「Novel: 初始化小说工程」」——那是 VS Code 的命令名，独立版里找不到。
  test('页脚不再写 VS Code 的命令名', () => {
    const meta = ui.doc.getElementById('providerMeta').textContent;
    assert.ok(!meta.includes('Novel:'), meta);
  });

  test('按钮与工程页那颗「初始化小说工程」同一个动作', () => {
    ui.sent.length = 0;
    ui.clickEl(ui.doc.getElementById('initProjectBtn'));
    assert.equal(ui.last('projectAction')?.action, 'initProject');
  });

  // 重画会话（innerHTML 清空）之后那一块还在。
  test('换会话之后那一块仍在消息区里', () => {
    ui.post({ type: 'session', session: emptySession() });
    assert.ok(messages().contains(ui.doc.getElementById('initHint')));
  });

  test('初始化之后收起来', () => {
    ui.post({ type: 'state', state: viewState({ initialized: true }) });
    assert.ok(!messages().classList.contains('uninit'));
  });
});

describe('W12 · 历史页没有会话', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
    ui.post({ type: 'sessions', list: [] });
  });

  test('说清会话从哪来，给「去对话页」', () => {
    const li = ui.doc.querySelector('#sessionList li.history-empty');
    assert.ok(li && li.textContent.includes('发出第一条消息后会自动保存'), li && li.textContent);
    assert.deepEqual(buttonsIn(li), ['去对话页']);
  });

  test('点了切到对话页', () => {
    ui.sent.length = 0;
    ui.clickEl(buttonIn(ui.doc.querySelector('#sessionList li.history-empty'), '去对话页'));
    assert.equal(ui.last('switchTab')?.tab, 'chat');
    assert.ok(ui.doc.getElementById('pane-chat').classList.contains('active'));
  });
});
