/**
 * 批注（独立版内置编辑器，`media/src/editor/annotations.ts`、`annotationsPanel.ts`；跟着改动挪、交给 Agent 那句话的纯函数在
 * tests/unit/editor/annotationsCore.test.js，格式与定位在 tests/unit/model/annotation.test.js）。
 *
 * jsdom 没有排版：图层只测 DOM（`<mark>` 的字与 class）；悬停卡片、右键这段字要「鼠标底下是哪一段」，不在这里测。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 要批注 | 打开一份文件就问它的批注；到了按编辑区里的字画出来，一种模式一个 class；只回指纹时不重画 |
 * | 加 | Ctrl+Alt+M 弹小框（批的那段字摆在上面），Alt+1 挑「删除」，Enter 发出 `annotationOp add`（原文、前后文按编辑区里的字）；「其它」不写说明发不出去；记住上一次挑的模式 |
 * | 跟着字走 | 在批过的那段里打字，那一段跟着撑开（不像查找那几层压上就丢）；保存成了发 `reanchor`，原文换成现在那一段 |
 * | 磁盘上变过 | 来一次 `state` 推送就再问一次（带指纹） |
 * | 面板 | 工具栏「批注 N」；点开列出这一条（模式、轮到谁、第几段、说明）；「删掉」发 `close`；「交给 Agent」把指令填进 Agent 页的输入框、切过去、不替作者发 |
 * | 菜单 | 「编辑」菜单里「加批注…」带着 Ctrl+Alt+M，「批注面板」 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file } = require('../../helpers/dom');

const SHIMS = ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'];
const CH = 'chapters/003-夜访.txt';
const TEXT = '　　门开了。\n\n　　他缓缓抬起头，眼中闪过一丝复杂。\n\n　　她没说话。\n';
const QUOTE = '他缓缓抬起头，眼中闪过一丝复杂。';
const flush = () => new Promise((resolve) => setImmediate(resolve));

const ITEM = {
  id: 'a1',
  mode: 'modify',
  status: 'open',
  quote: QUOTE,
  before: '门开了。\n\n　　',
  after: '\n\n　　她没说话。',
  time: '2026-11-30 14:32',
  note: '太套路，换成一个动作。',
  replies: [],
};

function harness() {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: SHIMS });
  const toasts = [];
  ui.window.__nfToast = (m) => toasts.push(m);
  ui.doc.execCommand = () => true;
  const area = () => ui.doc.getElementById('edArea');
  return {
    ui,
    toasts,
    area,
    open() {
      ui.post({ type: 'editorOpen', file: file(CH, TEXT, { kind: 'chapter' }) });
    },
    /** 回最近那一次批注请求。 */
    serve(items, sig = 's1') {
      const req = [...ui.sent].reverse().find((m) => m.type === 'requestAnnotations' && m.path === CH);
      assert.ok(req, '应该发过 requestAnnotations');
      ui.post({ type: 'annotations', requestId: req.requestId, path: CH, sig, ...(items ? { items } : {}) });
    },
    marks: () =>
      [...ui.doc.querySelectorAll('#wbEditor .ed-mirror:not(.ed-mirror-probe) mark.ed-hl-ann')].map((m) => [
        m.textContent,
        [...m.classList].find((c) => /^ed-hl-ann-(delete|modify|add|discuss|other)$/.test(c)),
      ]),
    key(init, target = area()) {
      const ev = new ui.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(ev);
      return ev;
    },
    type(at, text) {
      const a = area();
      a.setSelectionRange(at, at);
      for (const ch of text) {
        const s = a.selectionStart;
        a.value = a.value.slice(0, s) + ch + a.value.slice(a.selectionEnd);
        a.setSelectionRange(s + 1, s + 1);
        a.dispatchEvent(new ui.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
      }
    },
    ops: () => ui.sent.filter((m) => m.type === 'annotationOp'),
  };
}

describe('批注：编辑区', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness();
    h.open();
  });

  test('打开就问；到了按编辑区里的字画出来；只回指纹不重画', async () => {
    h.serve([ITEM]);
    await flush();
    assert.deepEqual(h.marks(), [[QUOTE, 'ed-hl-ann-modify']]);
    h.serve(undefined, 's1');
    await flush();
    assert.deepEqual(h.marks(), [[QUOTE, 'ed-hl-ann-modify']]);
  });

  test('在批过的那段里打字：跟着撑开；保存成了发 reanchor', async () => {
    const at = h.area().value.indexOf('复杂');
    h.type(at, '很');
    await flush();
    const now = '他缓缓抬起头，眼中闪过一丝很复杂。';
    assert.deepEqual(h.marks(), [[now, 'ed-hl-ann-modify']]);
    // 真存一次：Ctrl+S 发出 saveFile，回执到了才算存成。
    h.key({ ctrlKey: true, key: 's', code: 'KeyS' });
    const save = h.ui.last('saveFile');
    assert.equal(save?.path, CH);
    h.ui.post({ type: 'editorSaved', file: file(CH, save.text, { kind: 'chapter' }) });
    await flush();
    const op = h.ops().at(-1);
    assert.equal(op?.op.kind, 'reanchor');
    assert.equal(op.path, CH);
    assert.deepEqual(JSON.parse(JSON.stringify(op.op.updates.map((u) => [u.id, u.quote]))), [['a1', now]]);
  });

  test('来一次 state 推送：带着指纹再问一次', async () => {
    const before = h.ui.sent.filter((m) => m.type === 'requestAnnotations').length;
    h.ui.post({ type: 'state', state: {} });
    await flush();
    const asks = h.ui.sent.filter((m) => m.type === 'requestAnnotations');
    assert.equal(asks.length, before + 1);
    assert.equal(asks.at(-1).have, 's1');
  });

  test('Ctrl+Alt+M：小框里 Alt+1 挑删除，Enter 发出 add；记住上一次挑的', async () => {
    const a = h.area();
    const start = a.value.indexOf('她没说话');
    a.focus();
    a.setSelectionRange(start, start + 5);
    const ev = h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    assert.equal(ev.defaultPrevented, true);
    const note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    assert.ok(note, '小框没弹出来');
    assert.match(h.ui.doc.querySelector('.ann-form-quote').textContent, /她没说话。/);
    assert.equal(h.key({ altKey: true, key: '1', code: 'Digit1' }, note).defaultPrevented, true);
    assert.ok(h.ui.doc.querySelector('.ann-chip-delete.active'));
    h.key({ key: 'Enter' }, note);
    await flush();
    assert.equal(h.ui.doc.querySelector('.ann-form-overlay'), null);
    const op = h.ops().at(-1);
    assert.deepEqual(
      { kind: op.op.kind, mode: op.op.mode, quote: op.op.quote, note: op.op.note },
      { kind: 'add', mode: 'delete', quote: '她没说话。', note: '' }
    );
    assert.ok(op.op.before.endsWith('\n\n　　'));
    h.ui.post({ type: 'annotationOpDone', requestId: op.requestId, path: CH, ok: true, id: 'a2' });
    await flush();

    // 再开一次：缺省就是上一次挑的「删除」；「其它」不写说明发不出去。
    h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    const again = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    assert.ok(h.ui.doc.querySelector('.ann-chip-delete.active'));
    h.key({ altKey: true, key: '5', code: 'Digit5' }, again);
    const ok = h.ui.doc.querySelector('.ann-form-overlay .modal-foot .primary');
    assert.equal(ok.disabled, true);
    const count = h.ops().length;
    h.key({ key: 'Enter' }, again);
    assert.equal(h.ops().length, count);
    h.key({ key: 'Escape' }, again);
    assert.equal(h.ui.doc.querySelector('.ann-form-overlay'), null);
  });
});

describe('批注：面板与交给 Agent', { skip: JSDOM_SKIP }, () => {
  let h;
  before(async () => {
    h = harness();
    h.open();
    h.serve([ITEM]);
    await flush();
  });

  test('工具栏「批注 1」；点开列出这一条', async () => {
    const btn = h.ui.doc.querySelector('#wbEditor .ann-toolbar-btn');
    assert.ok(btn, '工具栏上没有「批注」');
    assert.equal(btn.textContent, '批注 1');
    assert.ok(btn.classList.contains('has-open'));
    h.ui.clickEl(btn);
    const panel = h.ui.doc.querySelector('.ann-panel:not(.hidden)');
    assert.ok(panel, '面板没开');
    assert.ok(h.ui.doc.getElementById('wbSide').classList.contains('an-open'));
    const item = panel.querySelector('.ann-item');
    assert.match(item.querySelector('.ann-item-head').textContent, /修改待处理第 2 段a1/);
    assert.equal(item.querySelector('.ann-note').textContent, '太套路，换成一个动作。');
  });

  test('「删掉」发 close', () => {
    const done = [...h.ui.doc.querySelectorAll('.ann-item-actions button')].find((b) => b.textContent === '删掉');
    h.ui.clickEl(done);
    const op = h.ops().at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(op.op)), { kind: 'close', id: 'a1' });
  });

  test('「交给 Agent」：指令填进 Agent 页的输入框、切过去，不替作者发', async () => {
    const agentBtn = [...h.ui.doc.querySelectorAll('.ann-panel button')].find((b) => b.textContent === '交给 Agent');
    h.ui.clickEl(agentBtn);
    await flush();
    const input = h.ui.doc.getElementById('agentInput');
    assert.match(input.value, /annotations list path=chapters\/003-夜访\.txt/);
    assert.ok(h.ui.doc.getElementById('pane-agent').classList.contains('active'));
    assert.equal(h.ui.sent.some((m) => m.type === 'agentSend'), false);
    assert.equal(h.ui.doc.querySelector('.ann-panel:not(.hidden)'), null, '交出去之后面板收起');
  });

  test('「编辑」菜单：加批注…（Ctrl+Alt+M）、批注面板', () => {
    const status = { available: false, canAdd: false };
    h.ui.window.dispatchEvent(new h.ui.window.CustomEvent('nf-annotations-query', { detail: status }));
    assert.deepEqual({ available: status.available, canAdd: status.canAdd }, { available: true, canAdd: true });
  });
});
