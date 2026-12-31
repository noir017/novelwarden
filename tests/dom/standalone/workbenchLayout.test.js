/**
 * 独立版工作台改版（2026-12-14，docs/design/specs/2026-12-14-workbench-layout-design.md 的 P1）：
 * 活动栏 + 左侧栏（只放列表）+ 编辑区与底部面板 + 右侧对话栏 + 页底状态栏，设置开成编辑区标签。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 骨架 | 各页装在哪一栏：工程 / 文件 / 版本在左侧栏，对话 / Agent 与会话下拉在右侧栏，日志在底部面板，设置先收在 #wbTabHost；状态栏接管书名、Git、长任务、编辑区那一格 |
 * | 活动栏 | 章节 / 角色 / 设定 / 叙事线 / 文件 / 版本，设置沉底；四个子页签切工程页、标题跟着换、只亮当前那一颗；点亮着的那一颗收起左侧栏 |
 * | 工程页 | 没有自己的页签条与「概览」：「全书」组（小说配置、全书走向、文风指南、审核指南、全文大纲）在章节页顶上，角色、设定两组叫角色图谱、设定清单 |
 * | 三栏开关 | Ctrl+B / Ctrl+Alt+B / Ctrl+J、状态栏「日志」与对话栏开关；日志面板开着时红点收掉 |
 * | 看得见哪几页 | 连上（init）报一次 `visibleTabs`，之后开关一栏、开会话下拉就再报；收起的栏不算 |
 * | 重连 | 刚连上时后端推回来的 `tab` 不替作者打开收起的对话栏，之后的照常打开 |
 * | 设置标签 | 活动栏「设置」在编辑区开一个「设置」标签、设置页挂进 .ed-stage；关掉标签就不算看得见 |
 * | 插件形态 | 没有 #wbChat：`showTab` 照旧全部 pane 一页一页切 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, sampleTree, viewState } = require('../../helpers/dom');

const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'];

function harness(scripts = ['view.js', 'editor.js']) {
  const ui = mount({ body: 'standalone', scripts, shims: SHIMS, url: URL });
  const h = {
    ui,
    doc: ui.doc,
    byId: (id) => ui.doc.getElementById(id),
    tab: (sel) => ui.doc.querySelector(`#tabbar .tab${sel}`),
    lit: () => [...ui.doc.querySelectorAll('#tabbar .tab.active')].map(labelOf),
    visible: () => ui.last('visibleTabs')?.tabs.join(','),
    key: (key, mods = {}) =>
      ui.doc.body.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })),
    init() {
      ui.post({ type: 'init', state: viewState() });
      ui.post({ type: 'tab', tab: 'chat' });
    },
  };
  return h;
}

/** 活动栏一项的名字（图标后面那一段）。 */
const labelOf = (btn) => btn.querySelector('.tab-icon + span').textContent;
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe('工作台骨架', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness(['view.js']);
  });

  test('各页装在哪一栏', () => {
    const parentOf = (id) => h.byId(id).parentElement.id;
    assert.deepEqual(['pane-project', 'pane-files', 'pane-versions'].map(parentOf), ['wbSide', 'wbSide', 'wbSide']);
    assert.equal(parentOf('pane-chat'), 'wbChat');
    assert.equal(parentOf('pane-history'), 'wbSessionDrop');
    assert.equal(h.byId('pane-logs').closest('#wbPanel') !== null, true);
    assert.equal(parentOf('pane-settings'), 'wbTabHost');
    if (h.byId('pane-agent')) {
      assert.equal(parentOf('pane-agent'), 'wbChat');
      assert.ok(h.doc.querySelector('#wbChatHead [data-chat-seg="agent"]'));
    }
  });

  test('没有标题栏；状态栏左边书名、Git、长任务，右边编辑区那一格、日志、对话栏开关、主题', () => {
    assert.equal(h.doc.querySelector('.wb-title'), null);
    const ids = [...h.byId('wbStatus').children].map((n) => n.id || n.className);
    assert.deepEqual(ids, ['wbTitle', 'wbEnvStatus', 'wbGitSync', 'taskList', 'spacer', 'wbStatusEditor', 'wbLogsBtn', 'wbChatBtn', 'wbThemeBtn']);
    assert.ok(h.byId('wbStatusEditor').querySelector('.ed-status[data-pane="main"] #edStatusWords'));
    assert.ok(h.byId('wbLogsBtn').querySelector('#logsErrorDot'));
    assert.equal(h.byId('wbEditor').querySelector('.ed-status'), null);
  });

  test('活动栏：「≡」、章节 / 角色 / 设定 / 叙事线 / 文件 / 版本，设置沉底', () => {
    const labels = [...h.doc.querySelectorAll('#tabbar .tab:not([data-nav])')].map(labelOf);
    assert.deepEqual(labels, ['章节', '角色', '设定', '叙事线', '文件', '版本', '设置']);
    assert.ok(h.tab('[data-tab="settings"]').classList.contains('tab-push'));
    assert.deepEqual(
      [...h.doc.querySelectorAll('#tabbar [data-project-tab]')].map((b) => `${b.dataset.tab}:${b.dataset.projectTab}`),
      ['project:chapters', 'project:characters', 'project:lore', 'project:threads']
    );
  });

  test('活动栏、状态栏、对话栏头用线框稿那套内联 SVG，不再是文字符号', () => {
    for (const tab of h.doc.querySelectorAll('#tabbar .tab')) {
      assert.ok(tab.querySelector('.tab-icon svg.nf-icon'), tab.textContent);
    }
    for (const id of ['wbMenuBtn', 'wbLogsBtn', 'wbChatBtn', 'wbThemeBtn', 'wbChatHide', 'wbPanelClose']) {
      assert.ok(h.byId(id).querySelector('svg.nf-icon'), id);
    }
    assert.doesNotMatch(h.byId('tabbar').textContent + h.byId('wbStatus').textContent, /[❐☺◈≋🗀±⚙✎¶⋯☰☾☀◐≡]/u);
  });
});

describe('活动栏与工程页', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness(['view.js']);
    h.init();
    h.ui.post({ type: 'project', tree: sampleTree() });
  });

  test('工程页没有自己的页签条与「概览」：章节页顶上是「全书」组，下面是「正文」', () => {
    assert.equal(h.doc.querySelector('[data-project-tab="overview"]'), null);
    assert.equal(h.doc.querySelector('#projectBody [data-project-panel="overview"]'), null);
    assert.equal(h.byId('projectTitle').textContent, '章节');
    const panel = h.doc.querySelector('#projectBody [data-project-panel="chapters"]');
    assert.equal(panel.hidden, false);
    const groups = [...panel.querySelectorAll('.group-name')].map((n) => n.textContent);
    assert.deepEqual(groups.slice(0, 2), ['全书', '正文']);
    const book = [...panel.querySelector('[data-group="book"]').querySelectorAll('.row-label')].map((n) => n.textContent);
    assert.deepEqual(book, ['小说配置', '全书走向', '文风指南', '审核指南', '全文大纲']);
    assert.deepEqual(h.lit(), ['章节']);
  });

  test('点「角色」：工程页换到角色页，标题跟着换，组名是「角色图谱」；只亮「角色」', () => {
    h.ui.clickEl(h.tab('[data-project-tab="characters"]'));
    assert.equal(h.byId('projectTitle').textContent, '角色');
    const panel = h.doc.querySelector('#projectBody [data-project-panel="characters"]');
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector('.group-name').textContent, '角色图谱');
    assert.deepEqual(h.lit(), ['角色']);
    assert.equal(h.ui.last('switchTab').tab, 'project');
    h.ui.clickEl(h.tab('[data-project-tab="lore"]'));
    assert.equal(h.doc.querySelector('#projectBody [data-project-panel="lore"] .group-name').textContent, '设定清单');
  });

  test('点「文件」：左侧栏换成文件页，对话栏不动', () => {
    h.ui.clickEl(h.tab('[data-tab="files"]'));
    assert.ok(h.byId('pane-files').classList.contains('active'));
    assert.equal(h.byId('pane-project').classList.contains('active'), false);
    assert.ok(h.byId('pane-chat').classList.contains('active'), '对话栏里那一页不受左侧栏影响');
    assert.deepEqual(h.lit(), ['文件']);
  });

  test('点亮着的那一颗：收起左侧栏（活动栏不再亮）；再点打开', () => {
    h.ui.clickEl(h.tab('[data-tab="files"]'));
    assert.equal(h.byId('wbSide').hidden, true);
    assert.equal(h.byId('wbResizer').hidden, true);
    assert.deepEqual(h.lit(), []);
    h.ui.clickEl(h.tab('[data-tab="files"]'));
    assert.equal(h.byId('wbSide').hidden, false);
    assert.deepEqual(h.lit(), ['文件']);
  });
});

describe('三栏开关与看得见哪几页', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness(['view.js']);
  });

  test('连上之前不报；收到 init 报一次此刻看得见的几页', () => {
    assert.equal(h.ui.last('visibleTabs'), undefined);
    h.init();
    assert.equal(h.visible(), 'project,chat');
  });

  test('Ctrl+J / 状态栏「日志」开关底部面板；开着时红点收掉、多报一页 logs', () => {
    h.byId('logsErrorDot').classList.remove('hidden');
    h.key('j', { ctrlKey: true });
    assert.equal(h.byId('wbPanel').classList.contains('hidden'), false);
    assert.equal(h.byId('logsErrorDot').classList.contains('hidden'), true);
    assert.equal(h.visible(), 'project,chat,logs');
    h.ui.clickEl(h.byId('wbLogsBtn'));
    assert.equal(h.byId('wbPanel').classList.contains('hidden'), true);
    assert.equal(h.visible(), 'project,chat');
    h.ui.clickEl(h.byId('wbLogsBtn'));
    h.ui.clickEl(h.byId('wbPanelClose'));
    assert.equal(h.byId('wbPanel').classList.contains('hidden'), true);
  });

  test('收起的面板里来了错误：红点亮（没看见）', () => {
    h.ui.post({ type: 'log', entry: { at: Date.now(), level: 'error', scope: '测试', message: '出错了' } });
    assert.equal(h.byId('logsErrorDot').classList.contains('hidden'), false);
  });

  test('Ctrl+Alt+B / 对话栏的 × / 状态栏开关：对话栏收起不算看得见', () => {
    h.key('b', { ctrlKey: true, altKey: true });
    assert.equal(h.byId('wbChat').hidden, true);
    assert.equal(h.visible(), 'project');
    h.ui.clickEl(h.byId('wbChatBtn'));
    assert.equal(h.byId('wbChat').hidden, false);
    h.ui.clickEl(h.byId('wbChatHide'));
    assert.equal(h.byId('wbChat').hidden, true);
    h.ui.clickEl(h.byId('wbChatBtn'));
    assert.equal(h.visible(), 'project,chat');
  });

  test('Ctrl+B：左侧栏', () => {
    h.key('b', { ctrlKey: true });
    assert.equal(h.byId('wbSide').hidden, true);
    assert.equal(h.visible(), 'chat');
    h.key('b', { ctrlKey: true });
    assert.equal(h.byId('wbSide').hidden, false);
  });

  test('会话下拉（原「历史」页）：点会话名展开、多报一页 history；点外面收起', () => {
    h.ui.clickEl(h.byId('wbSessionBtn'));
    assert.equal(h.byId('wbSessionDrop').classList.contains('hidden'), false);
    assert.equal(h.byId('wbSessionBtn').getAttribute('aria-expanded'), 'true');
    assert.equal(h.visible(), 'project,chat,history');
    h.ui.closeMenu();
    assert.equal(h.byId('wbSessionDrop').classList.contains('hidden'), true);
    assert.equal(h.visible(), 'project,chat');
  });

  test('会话名跟着当前会话：没说过话写「新对话」', () => {
    h.ui.post({ type: 'session', session: { id: 's1', title: '讨论第 2 章', target: { kind: 'book' }, thinking: 'medium', turns: [{ id: 't', role: 'user', content: 'hi', at: '' }] } });
    assert.equal(h.byId('wbSessionTitle').textContent, '讨论第 2 章');
    h.ui.post({ type: 'session', session: { id: 's2', title: '新会话', target: { kind: 'book' }, thinking: 'medium', turns: [] } });
    assert.equal(h.byId('wbSessionTitle').textContent, '新对话');
  });

  test('刚连上时后端推回来的 tab 不替作者打开收起的对话栏；之后（打开一个会话）照常打开', async () => {
    h.ui.clickEl(h.byId('wbChatHide'));
    h.init();
    await wait();
    assert.equal(h.byId('wbChat').hidden, true);
    h.ui.post({ type: 'tab', tab: 'chat' });
    assert.equal(h.byId('wbChat').hidden, false);
  });
});

describe('设置开成编辑区标签', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness();
    h.init();
  });

  test('点活动栏「设置」：编辑区多一个「设置」标签，设置页挂进那一块的 .ed-stage；活动栏「设置」亮', () => {
    h.ui.clickEl(h.tab('[data-tab="settings"]'));
    const pane = h.byId('pane-settings');
    assert.equal(pane.parentElement.classList.contains('ed-stage'), true);
    assert.equal(pane.closest('#wbEditor') !== null, true);
    assert.equal(pane.classList.contains('hidden'), false);
    assert.ok([...h.doc.querySelectorAll('#edTabs .ed-tab')].some((t) => t.textContent.includes('设置')));
    assert.ok(h.lit().includes('设置'));
    assert.match(h.visible(), /settings/);
  });

  test('切到一份文件：设置页藏起来，不算看得见；设置不亮', () => {
    h.ui.post({ type: 'editorOpen', file: file('chapters/001.md', '雨夜。', { kind: 'chapter' }) });
    assert.equal(h.byId('pane-settings').classList.contains('hidden'), true);
    assert.doesNotMatch(h.visible(), /settings/);
    assert.equal(h.lit().includes('设置'), false);
  });

  test('状态栏那一格跟着编辑区：字数写在页底', () => {
    assert.match(h.byId('edStatusWords').textContent, /字/);
    assert.equal(h.byId('edStatusWords').closest('#wbStatus') !== null, true);
  });

  test('Git 徽标点了也是开设置标签', () => {
    h.ui.clickEl(h.byId('wbGitSync'));
    assert.equal(h.byId('pane-settings').classList.contains('hidden'), false);
    assert.equal(h.byId('settingsPanelGeneral').classList.contains('active'), true);
  });
});

describe('插件形态不受影响', { skip: JSDOM_SKIP }, () => {
  test('没有 #wbChat：showTab 照旧在全部 pane 里一页一页切，也不报 visibleTabs', () => {
    const ui = mount({ body: 'vscode' });
    ui.post({ type: 'init', state: viewState() });
    ui.post({ type: 'tab', tab: 'logs' });
    const active = [...ui.doc.querySelectorAll('.pane.active')].map((p) => p.id);
    assert.deepEqual(active, ['pane-logs']);
    ui.post({ type: 'tab', tab: 'project' });
    assert.deepEqual([...ui.doc.querySelectorAll('.pane.active')].map((p) => p.id), ['pane-project']);
    assert.ok(ui.doc.querySelector('#projectTabs [data-project-tab="overview"]'), '插件形态的工程页仍有自己的五个页签');
    assert.equal(ui.last('visibleTabs'), undefined);
  });
});


describe('并排时编辑区太窄：左侧栏自动收起，关掉并排后放回（P2 #split）', { skip: JSDOM_SKIP }, () => {
  const stored = (h) => JSON.parse(h.ui.window.localStorage.getItem('novelwarden.layout') || '{}');
  const openSplit = (h) => {
    h.ui.post({ type: 'editorOpen', file: file('chapters/001-雨夜.md', '正文') });
    h.ui.post({ type: 'editorOpen', pane: 'draft', file: file('.novelwarden/summaries/001-雨夜.md', '细纲') });
  };
  const closeSplit = (h) => h.ui.clickEl(h.doc.querySelector('.wb-editor-draft .ed-tab .ed-tab-close'));

  test('第二块开出来：左侧栏收起（不记进 localStorage）；关掉第二块：放回来', () => {
    const h = harness();
    h.init();
    const side = h.byId('wbSide');
    assert.equal(side.hidden, false);
    openSplit(h);
    // jsdom 里量出来编辑区是 0 宽：每块必然不到 640px。
    assert.equal(side.hidden, true);
    assert.notEqual(stored(h).side, false, '替作者收的不记');
    closeSplit(h);
    assert.equal(side.hidden, false);
  });

  test('并排时作者自己开关过左侧栏：关掉并排不再替他动', () => {
    const h = harness();
    h.init();
    const side = h.byId('wbSide');
    openSplit(h);
    assert.equal(side.hidden, true);
    h.key('b', { ctrlKey: true });
    assert.equal(side.hidden, false);
    h.key('b', { ctrlKey: true });
    assert.equal(side.hidden, true);
    closeSplit(h);
    assert.equal(side.hidden, true);
  });
});
