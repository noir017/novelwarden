/**
 * 工程页的按章切片（model/slice.ts）：角色、设定行副标题的「变化 n · 暗设已揭开 a/b」，与右键「按章看…」弹窗
 * （`media/src/view/slicePreview.ts`）。切片由后端推来（`slicePreview`），这里按消息造；前端只发 `requestSlicePreview`。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 副标题 | 角色行接在出场章数后面、设定行接在出现章后面；都是 0（或旧推送没有这几个数）时不写 |
 * | 入口 | 角色、设定行右键都有「按章看…」；点了开弹窗（标题带名字）、发 `requestSlicePreview`（路径、缺省下一章要写的那一章） |
 * | 画 | 说明、底稿提醒与按切片没带的几行、切好的全文原样 |
 * | 认请求 | 换章号再看：换一个 requestId，旧的回来不认；章号不对当场说、不发 |
 * | 出错与关 | 只有 error 时照实说；Esc 关，之后到的消息不画 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree } = require('../../helpers/dom');

const LIN = '.novelwarden/characters/林昭.md';
const TOWN = '.novelwarden/lore/青崖镇.md';

const tree = () => {
  const t = sampleTree();
  t.castByCard[LIN] = { ...t.castByCard[LIN], changes: 3, hidden: 2, revealed: 1 };
  t.lore = [{ kind: 'file', label: '青崖镇', relPath: TOWN, detail: '偏僻小镇' }];
  t.loreByEntry = {
    [TOWN]: { chapters: [3], detail: '第 3 章', updatedThrough: 0, pending: 0, keywords: [], changes: 1, hidden: 0, revealed: 0 },
  };
  return t;
};

const PREVIEW = {
  relPath: LIN,
  kind: 'character',
  name: '林昭',
  chapter: 4,
  text: '【林昭】\n## 身份\n\n（第 3 章起）青云宗弟子',
  warning: '⚠ 底稿含到第 5 章，可能写着第 4 章及之后的事，别照搬',
  cut: '第 4 章及之后的变化 1 条',
  revealed: ['第 2 章揭开：他就是名册上的人'],
  hidden: 1,
};

describe('按章切片 · 工程页', { skip: JSDOM_SKIP }, () => {
  let ui;
  let req;
  const rowWith = (text) => [...ui.doc.querySelectorAll('#projectBody .row')].find((n) => n.textContent.includes(text));
  const $ = (sel) => ui.doc.querySelector(sel);
  const isOpen = () => !ui.doc.getElementById('providerModal').classList.contains('hidden') && !!$('#providerModalBody .sp-panel');

  before(() => {
    ui = mount();
    ui.post({ type: 'project', tree: tree() });
  });

  test('副标题：角色行「变化 3 · 暗设已揭开 1/2」，设定行「变化 1」；都是 0 的不写', () => {
    assert.ok(rowWith('林昭').textContent.includes('出场 3 章 · 变化 3 · 暗设已揭开 1/2'), rowWith('林昭').textContent);
    assert.equal(rowWith('青崖镇').querySelector('.lore-span').textContent, '第 3 章 · 变化 1');
    assert.ok(!rowWith('李叔').textContent.includes('变化'), rowWith('李叔').textContent);
  });

  test('设定行右键也有「按章看…」', () => {
    assert.ok(ui.itemsOf(ui.rightClick(rowWith('青崖镇'))).includes('按章看…（写某一章时带进上下文的样子）'));
    ui.closeMenu();
  });

  test('角色行右键「按章看…」：开弹窗、发请求（缺省下一章要写的第 4 章）', () => {
    ui.pick(ui.rightClick(rowWith('林昭')), '按章看…（写某一章时带进上下文的样子）');
    req = ui.last('requestSlicePreview');
    assert.ok(isOpen());
    assert.equal($('#providerModalTitle').textContent, '按章看 · 林昭');
    assert.equal(req.relPath, LIN);
    assert.equal(req.chapter, 4);
    assert.match(req.requestId, /^slice-/);
  });

  test('别的 requestId 不认；自己的画说明、提醒与全文', () => {
    ui.post({ type: 'slicePreview', requestId: 'other', relPath: LIN, chapter: 4, preview: PREVIEW });
    assert.equal($('.sp-panel .bp-text'), null);
    ui.post({ type: 'slicePreview', requestId: req.requestId, relPath: LIN, chapter: 4, preview: PREVIEW });
    const notes = [...ui.doc.querySelectorAll('.sp-notes li')].map((li) => li.textContent);
    assert.deepEqual(notes, [PREVIEW.warning, '按切片没带：第 4 章及之后的变化 1 条', '已揭开的暗设 1 条', '没揭开的暗设 1 条不带']);
    assert.equal($('.sp-panel .bp-text').textContent, PREVIEW.text);
  });

  test('换章号再看：新的 requestId，旧的回来不认；章号不对不发', () => {
    const input = $('.sp-chapter');
    input.value = '2';
    [...ui.doc.querySelectorAll('#providerModalBody button')].find((b) => b.textContent === '看').click();
    const again = ui.last('requestSlicePreview');
    assert.equal(again.chapter, 2);
    assert.notEqual(again.requestId, req.requestId);
    ui.post({ type: 'slicePreview', requestId: req.requestId, relPath: LIN, chapter: 4, preview: PREVIEW });
    assert.equal($('.sp-panel .bp-text'), null);
    input.value = '0';
    [...ui.doc.querySelectorAll('#providerModalBody button')].find((b) => b.textContent === '看').click();
    assert.equal(ui.last('requestSlicePreview').requestId, again.requestId);
    assert.equal($('.sp-panel .bp-error').textContent, '章号要是 ≥ 1 的整数。');
    req = again;
  });

  test('只有 error 时照实说；Esc 关，之后到的消息不画', () => {
    $('.sp-chapter').value = '2';
    [...ui.doc.querySelectorAll('#providerModalBody button')].find((b) => b.textContent === '看').click();
    req = ui.last('requestSlicePreview');
    ui.post({ type: 'slicePreview', requestId: req.requestId, relPath: LIN, chapter: 2, error: '没拼出来：坏了' });
    assert.equal($('.sp-panel .bp-error').textContent, '没拼出来：坏了');
    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(!isOpen());
    ui.post({ type: 'slicePreview', requestId: req.requestId, relPath: LIN, chapter: 2, preview: PREVIEW });
    assert.equal($('#providerModalBody .sp-panel'), null);
  });
});
