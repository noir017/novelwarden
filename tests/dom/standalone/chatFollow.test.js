/**
 * 对话栏跟随当前章（独立版工作台 2026-12-14 P2，`view/chatContext.ts`，线框稿 #write #gate #chars）：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 头部一行 | 「对话｜Agent」、会话下拉、＋新对话、收起；对话页自己那一行换成上下文行；没有「当前章」下拉；输入区一行，@ 与选区是图标 |
 * | 空状态 | 按新布局说（头上那一行、标题栏主按钮），不再说「工程」页右键、下方下拉框；插件照旧 |
 * | 跟随 | 编辑区开第 2 章 → 发 `selectPlot` 带 `follow`；开角色卡 → `setTarget` 全书带 `follow`、行上写它的名字；会话已经是它就不发 |
 * | 生成中 | 不换，跑完补上 |
 * | 固定 / 全书 | 点开那一行：跟随编辑器（✓）、固定在这一章、固定在…、全书讨论；挑了之后不再跟着编辑区走；点回「跟随编辑器」当场对一次 |
 * | 插件形态 | 没有上下文行，照旧是 `#targetSelect`、`#newSessionBtn` 在对话页头上 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, emptySession, viewState, sampleChapterIndex } = require('../../helpers/dom');

const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'];
const plain = (o) => JSON.parse(JSON.stringify(o));
const CH2 = 'chapters/002-入镇.md';
const CH3 = 'chapters/003-夜访.md';
const P3 = '.novelwarden/summaries/003-夜访.md';

function harness() {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: SHIMS, url: URL });
  ui.post({ type: 'init', state: viewState() });
  ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
  ui.post({ type: 'session', session: emptySession({ id: 's1', target: { kind: 'book' }, turns: [{ id: 't', role: 'user', text: '旧的' }] }) });
  return ui;
}

const targets = (ui) => ui.sent.filter((m) => m.type === 'selectPlot' || m.type === 'setTarget').map(plain);
const crumb = (ui) => ui.doc.getElementById('chatCrumb').textContent;
const mode = (ui) => ui.doc.getElementById('chatCtxMode').textContent;
const dropItem = (ui, label) =>
  [...ui.doc.querySelectorAll('.wb-menu-drop .wb-menu-item')].find((b) => b.querySelector('.wb-menu-label').textContent === label);

describe('对话栏：头部一行、上下文行、输入区一行', { skip: JSDOM_SKIP }, () => {
  let ui;
  before(() => {
    ui = harness();
  });

  test('头部：对话｜Agent（或「对话」）、会话下拉、＋新对话、收起', () => {
    const ids = [...ui.doc.getElementById('wbChatHead').children].map((n) => n.id || n.className);
    const tail = ids.slice(-3);
    assert.deepEqual(tail, ['wbSessionBtn', 'newSessionBtn', 'wbChatHide']);
    assert.ok(ui.doc.querySelector('#newSessionBtn svg.nf-icon'));
  });

  test('对话页自己那一行成了上下文行；没有「当前章」下拉', () => {
    const head = ui.doc.getElementById('chatHead');
    assert.ok(head.classList.contains('chat-ctx'));
    assert.ok(head.querySelector('#chatCtxBtn #chatCrumb'));
    assert.equal(head.querySelector('#newSessionBtn'), null);
    assert.equal(ui.doc.getElementById('targetSelect'), null);
    assert.ok(ui.doc.getElementById('renamePlotBtn'), 'id 留着');
    assert.ok(ui.doc.getElementById('workbench'), 'id 留着');
  });

  test('输入区一行：@、选区（图标）、模型、思考深度、发送 / 停止', () => {
    const bar = ui.doc.querySelector('#pane-chat .composer-bar');
    const ids = [...bar.children].map((n) => n.id || n.className);
    assert.deepEqual(ids, ['atBtn', 'selBtn', 'modelSelect', 'thinkSelect', 'spacer', 'sendBtn', 'stopBtn']);
    assert.ok(ui.doc.querySelector('#atBtn svg.nf-icon'));
    assert.ok(ui.doc.querySelector('#selBtn svg.nf-icon'));
  });

  test('空状态按新布局说：头上那一行、标题栏主按钮；不说「工程」页右键与下方下拉框', () => {
    // 有对话轮次时空状态不在页面上：另开一页看。
    const fresh = mount({ body: 'standalone', scripts: ['view.js'], shims: SHIMS, url: URL });
    const text = fresh.doc.getElementById('emptyHint').textContent;
    assert.match(text, /跟随编辑器/);
    assert.match(text, /标题栏的主按钮/);
    assert.doesNotMatch(text, /右键进入|下方下拉框/);
  });

  test('插件形态照旧：输入框旁的「当前章」下拉、对话页头上的＋、原来那几句', () => {
    const plugin = mount({ scripts: ['view.js'] });
    assert.ok(plugin.doc.getElementById('targetSelect'));
    assert.ok(plugin.doc.querySelector('#chatHead #newSessionBtn'));
    assert.equal(plugin.doc.getElementById('chatCtxBtn'), null);
    assert.match(plugin.doc.getElementById('emptyHint').textContent, /在下方下拉框选定任意一章/);
  });
});

describe('对话栏跟随当前章', { skip: JSDOM_SKIP }, () => {
  let ui;
  before(() => {
    ui = harness();
  });

  test('缺省跟随编辑器：编辑区开第 2 章的正文 → selectPlot 带 follow，不切页签', () => {
    assert.equal(mode(ui), '跟随编辑器');
    ui.sent.length = 0;
    ui.post({ type: 'editorOpen', file: file(CH2, '# 入镇\n\n正文') });
    assert.deepEqual(targets(ui), [{ type: 'selectPlot', plotRelPath: CH2, follow: true }]);
    assert.equal(ui.sent.filter((m) => m.type === 'switchTab').length, 0);
    // 后端回来的会话：行上写这一章。
    ui.post({ type: 'session', session: emptySession({ id: 's1', target: { kind: 'manuscript', plotRelPath: '.novelwarden/summaries/002-入镇.md' }, turns: [{ id: 't', role: 'user', text: '旧的' }] }) });
    assert.match(crumb(ui), /第 2 章/);
  });

  test('会话已经是这一章：再切回它不再发', () => {
    ui.post({ type: 'editorOpen', file: file('notes/a.md', 'x') });
    ui.sent.length = 0;
    ui.post({ type: 'editorOpen', file: file(CH2, '# 入镇\n\n正文') });
    assert.deepEqual(targets(ui), []);
  });

  test('开角色卡：讨论全书（setTarget 带 follow），行上写它的名字', () => {
    ui.sent.length = 0;
    const label = { tag: '角色', title: '林昭', crumbs: [{ label: '角色', dir: '.novelwarden/characters' }, { label: '林昭' }] };
    ui.post({ type: 'editorOpen', file: file('.novelwarden/characters/林昭.md', '# 林昭', { label }) });
    assert.deepEqual(targets(ui), [{ type: 'setTarget', target: { kind: 'book' }, follow: true }]);
    ui.post({ type: 'session', session: emptySession({ id: 's1', target: { kind: 'book' }, turns: [{ id: 't', role: 'user', text: '旧的' }] }) });
    assert.equal(crumb(ui), '角色 · 林昭');
  });

  test('生成中不换，跑完补上', () => {
    ui.post({ type: 'busy', value: true });
    ui.sent.length = 0;
    ui.post({ type: 'editorOpen', file: file(CH3, '# 夜访\n\n正文') });
    assert.deepEqual(targets(ui), []);
    ui.post({ type: 'busy', value: false });
    return new Promise((r) => setTimeout(r, 0)).then(() => {
      assert.deepEqual(targets(ui), [{ type: 'selectPlot', plotRelPath: CH3, follow: true }]);
      ui.post({ type: 'session', session: emptySession({ id: 's1', target: { kind: 'manuscript', plotRelPath: P3 }, turns: [{ id: 't', role: 'user', text: '旧的' }] }) });
    });
  });

  test('点开那一行：跟随编辑器（✓）、固定在这一章、固定在…、全书讨论、重命名这一章…', () => {
    ui.clickEl(ui.doc.getElementById('chatCtxBtn'));
    const labels = [...ui.doc.querySelectorAll('.wb-menu-drop .wb-menu-item .wb-menu-label')].map((n) => n.textContent);
    assert.deepEqual(labels.slice(0, 2), ['跟随编辑器', labels[1]]);
    assert.match(labels[1], /^固定在第 3 章/);
    assert.deepEqual(labels.slice(2), ['固定在…', '全书讨论', '重命名这一章…']);
    assert.equal(dropItem(ui, '跟随编辑器').getAttribute('aria-checked'), 'true');
    ui.closeMenu();
  });

  test('改成全书讨论：发 setTarget；之后编辑区换章不再跟', () => {
    ui.clickEl(ui.doc.getElementById('chatCtxBtn'));
    ui.sent.length = 0;
    ui.clickEl(dropItem(ui, '全书讨论'));
    assert.deepEqual(targets(ui), [{ type: 'setTarget', target: { kind: 'book' }, follow: true }]);
    ui.post({ type: 'session', session: emptySession({ id: 's1', target: { kind: 'book' }, turns: [{ id: 't', role: 'user', text: '旧的' }] }) });
    assert.equal(mode(ui), '全书讨论');
    ui.sent.length = 0;
    ui.post({ type: 'editorOpen', file: file(CH2, '# 入镇\n\n正文') });
    assert.deepEqual(targets(ui), []);
  });

  test('点回「跟随编辑器」：当场对一次', () => {
    ui.clickEl(ui.doc.getElementById('chatCtxBtn'));
    ui.sent.length = 0;
    ui.clickEl(dropItem(ui, '跟随编辑器'));
    assert.deepEqual(targets(ui), [{ type: 'selectPlot', plotRelPath: CH2, follow: true }]);
    assert.equal(mode(ui), '跟随编辑器');
  });
});
