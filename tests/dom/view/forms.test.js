/**
 * 两个弹窗（W3 表单 · W4 一句话 · W5 拆细纲）与主按钮上的调用次数。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 一句话 · 主按钮 | 「生成小说配置」打开表单而不直接发送；默认值来自后端；提交发 send 带 setup、切到对话页 |
 * | 一句话 · 校验 | 脑洞空着不许提交；全书字数实时算；Esc 关掉什么都不发 |
 * | 拆细纲 | 缺省区间、实时说明（跳过几章、分几批、预计与最多几次）与后端同一个纯函数；提交带 call |
 * | 拆细纲 · 越界 | 超出大纲覆盖时不许提交，并说清先续写大纲 |
 * | 调用次数 | 主按钮提示后面写「预计 2 次调用，最多 29 次」（第 4 条；细纲试点起多一次转写） |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, emptySession, workbenchView, sampleTree, viewState } = require('../../helpers/dom');

const modal = (ui) => ui.doc.getElementById('providerModal');
const isOpen = (ui) => !modal(ui).classList.contains('hidden');
const note = (ui) => ui.doc.querySelector('.nf-form .form-note')?.textContent ?? '';
const field = (ui, key) => ui.doc.querySelector(`.nf-form [data-key="${key}"]`);
const submitBtn = (ui) => ui.doc.querySelector('.nf-form .modal-foot button.primary');
function type(ui, key, value) {
  const input = field(ui, key);
  input.value = String(value);
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}
function key(ui, target, k, extra = {}) {
  target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: k, bubbles: true, ...extra }));
}

describe('一句话弹窗 · 从主按钮打开', { skip: JSDOM_SKIP }, () => {
  let ui;
  const goBtn = () => ui.doc.getElementById('nextStepBtn');
  const hint = () => ui.doc.getElementById('nextStepHint').textContent;

  before(() => {
    ui = mount();
    ui.post({ type: 'session', session: emptySession() });
    ui.post({
      type: 'pipeline',
      workbench: workbenchView({ stage: 'setting', title: '架构 · 小说配置' }),
      next: {
        stage: 'setting',
        capability: 'generate',
        label: '生成小说配置',
        hint: '先把这个脑洞展开成一份小说配置。',
        target: { kind: 'setting', doc: 'config' },
        form: 'idea',
        calls: { low: 1, high: 1, max: 3 },
        formDefaults: { idea: '少年入宗', totalChapters: 60, wordsPerChapter: 2500, configHasContent: true },
      },
    });
  });

  test('主按钮写明要先填表，提示里带调用次数', () => {
    assert.equal(goBtn().textContent, '生成小说配置…');
    assert.ok(hint().includes('（预计 1 次调用，最多 3 次）'), hint());
  });

  test('点主按钮打开表单，不直接发送', () => {
    ui.sent.length = 0;
    ui.clickEl(goBtn());
    assert.ok(isOpen(ui));
    assert.ok(!ui.sent.some((m) => m.type === 'send'), JSON.stringify(ui.sent));
  });

  test('默认值来自后端：一句话原文与规模', () => {
    assert.equal(field(ui, 'idea').value, '少年入宗');
    assert.equal(field(ui, 'totalChapters').value, '60');
    assert.equal(field(ui, 'wordsPerChapter').value, '2500');
  });

  // 后端就是这么合的：配置写过东西时保留原文、生成的追加在后。
  test('配置已有内容时明说「保留原文，追加生成」', () => {
    assert.ok(ui.doc.querySelector('.nf-form .form-lead').textContent.includes('保留原文'));
  });

  test('全书字数实时算', () => {
    assert.ok(note(ui).includes('全书约 15 万字'), note(ui));
    type(ui, 'totalChapters', 100);
    type(ui, 'wordsPerChapter', 3000);
    assert.ok(note(ui).includes('全书约 30 万字'), note(ui));
  });

  // 2026-10-25 起配置写完转写一次：只报数，原因太长不进这一行。
  test('说明里报配置的调用次数，不带原因', () => {
    assert.ok(note(ui).includes('预计 2 次调用，最多 5 次 · Ctrl+Enter 提交'), note(ui));
  });

  test('Ctrl+Enter 提交：切到对话页，发 send 带 setup', () => {
    ui.sent.length = 0;
    type(ui, 'idea', '一个从火里活下来的人回到起火的地方');
    key(ui, field(ui, 'idea'), 'Enter', { ctrlKey: true });
    const send = ui.last('send');
    assert.ok(send, JSON.stringify(ui.sent));
    assert.equal(send.payload.text, '一个从火里活下来的人回到起火的地方');
    assert.equal(send.payload.stage, 'setting');
    assert.equal(JSON.stringify(send.payload.target), JSON.stringify({ kind: 'setting', doc: 'config' }));
    assert.equal(JSON.stringify(send.payload.setup), JSON.stringify({ totalChapters: 100, wordsPerChapter: 3000 }));
    assert.equal(ui.last('switchTab')?.tab, 'chat');
    assert.ok(!isOpen(ui));
    ui.post({ type: 'busy', value: false });
  });
});

describe('一句话弹窗 · 校验与关闭', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
    ui.post({ type: 'session', session: emptySession() });
    ui.post({ type: 'project', tree: sampleTree() });
    // 故事架构组右键「从一句话生成小说配置…」也能打开它。
    const head = [...ui.doc.querySelectorAll('#projectBody .group-head')]
      .find((n) => n.querySelector('.group-name').textContent === '故事架构');
    ui.pick(ui.rightClick(head), '从一句话生成小说配置…');
  });

  test('从工程页也能打开，默认值来自工程页快照', () => {
    assert.ok(isOpen(ui));
    assert.equal(field(ui, 'idea').value, '一个从火里活下来的人回到起火的地方。');
    assert.equal(field(ui, 'totalChapters').value, '30');
  });

  test('脑洞空着不许提交，并说清为什么', () => {
    type(ui, 'idea', '');
    assert.ok(submitBtn(ui).disabled);
    assert.ok(note(ui).includes('还空着'), note(ui));
  });

  test('规模越界不许提交', () => {
    type(ui, 'idea', '少年入宗');
    type(ui, 'totalChapters', 0);
    assert.ok(submitBtn(ui).disabled, note(ui));
    type(ui, 'totalChapters', 30);
    assert.ok(!submitBtn(ui).disabled, note(ui));
  });

  test('Esc 关掉，什么都不发', () => {
    ui.sent.length = 0;
    key(ui, ui.doc, 'Escape');
    assert.ok(!isOpen(ui));
    assert.ok(!ui.sent.some((m) => m.type === 'send'), JSON.stringify(ui.sent));
  });
});

describe('故事架构 · 第一件没填的是小说配置时', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
    const tree = sampleTree();
    tree.architecture = tree.architecture.map((a) => ({ ...a, filled: a.key === 'outline' ? false : a.key !== 'config' && a.filled }));
    tree.book = { ...tree.book, configHasContent: false, idea: '' };
    ui.post({ type: 'project', tree });
  });

  // 配置要作者先给一句话：「去生成」直接打开一句话弹窗，不绕去对话页。
  test('「去生成」打开一句话弹窗', () => {
    const go = [...ui.doc.querySelectorAll('#projectBody .row-architecture .row-go')];
    assert.equal(go.length, 1);
    ui.sent.length = 0;
    ui.clickEl(go[0]);
    assert.ok(isOpen(ui));
    assert.ok(ui.doc.querySelector('.nf-form .form-lead').textContent.includes('写下你的脑洞'));
    assert.ok(!ui.sent.some((m) => m.type === 'setTarget' || m.type === 'send'), JSON.stringify(ui.sent));
  });
});

describe('故事架构 · 已经写了正文时生成小说配置', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
    const tree = sampleTree();
    tree.architecture = tree.architecture.map((a) => ({ ...a, filled: a.key === 'outline' ? false : a.key !== 'config' && a.filled }));
    tree.book = { ...tree.book, configHasContent: false, idea: '', totalChapters: undefined, writtenThrough: 3 };
    ui.post({ type: 'project', tree });
  });

  test('「去生成」打开的是照已写正文生成的弹窗，补充要求可以留空', () => {
    const go = [...ui.doc.querySelectorAll('#projectBody .row-architecture .row-go')];
    ui.clickEl(go[0]);
    assert.ok(isOpen(ui));
    assert.ok(ui.doc.querySelector('.nf-form .form-lead').textContent.includes('已经写了第 1–3 章'));
    assert.equal(field(ui, 'totalChapters').value, '100');
    ui.sent.length = 0;
    ui.clickEl(submitBtn(ui));
    const sent = ui.last('send');
    assert.ok(sent, JSON.stringify(ui.sent));
    assert.equal(sent.payload.text, '');
    assert.equal(JSON.stringify(sent.payload.target), JSON.stringify({ kind: 'setting', doc: 'config' }));
    assert.equal(sent.payload.setup.totalChapters, 100);
  });
});
