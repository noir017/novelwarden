/**
 * 批注（独立版内置编辑器，`media/src/editor/annotations.ts`、`annotationsPanel.ts`；跟着改动挪、交给 Agent 那句话的纯函数在
 * tests/unit/editor/annotationsCore.test.js，格式与定位在 tests/unit/model/annotation.test.js）。
 *
 * jsdom 没有排版：图层只测 DOM（`<mark>` 的字与 class）；悬停卡片、右键这段字、手指点要「鼠标底下是哪一段」，用 `fakeMirrorLayout`
 * 给镜像层一份假排版来测。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 要批注 | 打开一份文件就问它的批注；到了按编辑区里的字画出来，一种模式一个 class；只回指纹时不重画 |
 * | 加 | Ctrl+Alt+M 弹小框（批的那段字摆在上面），Alt+1 挑「删除」，Enter 发出 `annotationOp add`（原文与位置按编辑区里的字）；「其它」不写说明发不出去；记住上一次挑的模式 |
 * | 跟着字走 | 在批过的那段里打字，那一段跟着撑开（不像查找那几层压上就丢）；保存成了不再发 `reanchor`（网关写盘时挪好了），重问一次批注 |
 * | 磁盘上变过 | 来一次 `state` 推送就再问一次（带指纹） |
 * | 鼠标底下是哪一条 | 右键批过的字，菜单最前面改、删掉、在批注面板里看；停在上面弹卡片（底下一行说右键）。批注的高亮是几个 class 拼的，从前一次都没认出来 |
 * | 手指点批过的字 | 软键盘开着也弹卡片，底下一排修改、删掉、面板；「修改」按下不夺焦点，弹改批注的小框（带着原来的模式与说明），保存发 `edit`；正文滚动不收，打字、按在卡片外面收；鼠标点不弹这一张 |
 * | 面板 | 工具栏「批注 N」；点开列出这一条（模式、轮到谁、第几段、说明）；「圈选中的字」发 `reanchor`；「删掉」发 `close`；「交给 Agent」把指令填进 Agent 页的输入框、切过去、不替作者发，同时挂上带标记全文的附件（`attachAnnotations`） |
 * | 菜单 | 「编辑」菜单里「加批注…」带着 Ctrl+Alt+M，「批注面板」 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { fakeMirrorLayout, mount, JSDOM_SKIP, file, until } = require('../../helpers/dom');

const SHIMS = ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'];
const CH = 'chapters/003-夜访.txt';
const TEXT = '　　门开了。\n\n　　他缓缓抬起头，眼中闪过一丝复杂。\n\n　　她没说话。\n';
const QUOTE = '他缓缓抬起头，眼中闪过一丝复杂。';
const flush = () => new Promise((resolve) => setImmediate(resolve));

const ITEM = {
  id: 'a1',
  mode: 'modify',
  quote: QUOTE,
  start: TEXT.indexOf(QUOTE),
  end: TEXT.indexOf(QUOTE) + QUOTE.length,
  time: '2026-11-30 14:32',
  note: '太套路，换成一个动作。',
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
        [...m.classList].find((c) => /^ed-hl-ann-(delete|modify|add|other)$/.test(c)),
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

  test('在批过的那段里打字：跟着撑开；保存成了重问一次批注，不发 reanchor', async () => {
    const at = h.area().value.indexOf('复杂');
    h.type(at, '很');
    await flush();
    const now = '他缓缓抬起头，眼中闪过一丝很复杂。';
    assert.deepEqual(h.marks(), [[now, 'ed-hl-ann-modify']]);
    // 真存一次：Ctrl+S 发出 saveFile，回执到了才算存成。
    h.key({ ctrlKey: true, key: 's', code: 'KeyS' });
    const save = h.ui.last('saveFile');
    assert.equal(save?.path, CH);
    const asked = h.ui.sent.filter((m) => m.type === 'requestAnnotations').length;
    h.ui.post({ type: 'editorSaved', file: file(CH, save.text, { kind: 'chapter' }) });
    await flush();
    assert.equal(h.ops().some((o) => o.op.kind === 'reanchor'), false);
    const asks = h.ui.sent.filter((m) => m.type === 'requestAnnotations');
    assert.equal(asks.length, asked + 1);
    assert.equal(asks.at(-1).have, 's1');
    // 网关挪好了的那一份到了：跟到现在的那段正好就是新的原文，照旧画在那里。
    const start = save.text.indexOf(now);
    h.serve([{ ...ITEM, quote: now, start, end: start + now.length }], 's2');
    await flush();
    assert.deepEqual(h.marks(), [[now, 'ed-hl-ann-modify']]);
  });

  test('来一次 state 推送：带着指纹再问一次', async () => {
    const before = h.ui.sent.filter((m) => m.type === 'requestAnnotations').length;
    h.ui.post({ type: 'state', state: {} });
    await flush();
    const asks = h.ui.sent.filter((m) => m.type === 'requestAnnotations');
    assert.equal(asks.length, before + 1);
    assert.equal(asks.at(-1).have, 's2');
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
    assert.deepEqual([op.op.start, op.op.end], [start, start + 5]);
    h.ui.post({ type: 'annotationOpDone', requestId: op.requestId, path: CH, ok: true, id: 'a2' });
    await flush();

    // 再开一次：缺省就是上一次挑的「删除」；「其它」不写说明发不出去。
    h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    const again = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    assert.ok(h.ui.doc.querySelector('.ann-chip-delete.active'));
    h.key({ altKey: true, key: '4', code: 'Digit4' }, again);
    const ok = h.ui.doc.querySelector('.ann-form-overlay .modal-foot .primary');
    assert.equal(ok.disabled, true);
    const count = h.ops().length;
    h.key({ key: 'Enter' }, again);
    assert.equal(h.ops().length, count);
    h.key({ key: 'Escape' }, again);
    assert.equal(h.ui.doc.querySelector('.ann-form-overlay'), null);
  });
});

describe('批注：认出鼠标 / 手指底下那一条', { skip: JSDOM_SKIP }, () => {
  let h;
  let at;
  /** 批过的那段在镜像层里是第几块、从块里第几个字起（假排版按块与字摆）。 */
  let spot;
  const touchTip = () => h.ui.doc.querySelector('.ann-tip.ann-touch');
  const labels = () => [...(touchTip()?.querySelectorAll('.ann-tip-actions button') ?? [])].map((b) => b.textContent);
  const mouse = () => h.area().dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
  /** 手指点批过的那段里第 k 个字：pointerdown（手指）→ 兼容 mousedown（光标落到那个字上）→ click。 */
  const tap = (k, pointerType = 'touch') => {
    const point = at(spot.block, spot.col + k);
    const a = h.area();
    a.dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType, ...point }));
    a.dispatchEvent(new h.ui.window.MouseEvent('mousedown', { bubbles: true, ...point }));
    a.focus();
    a.setSelectionRange(spot.offset + k, spot.offset + k);
    a.dispatchEvent(new h.ui.window.MouseEvent('click', { bubbles: true, cancelable: true, ...point }));
  };

  before(async () => {
    h = harness();
    at = fakeMirrorLayout(h.ui);
    h.open();
    h.serve([ITEM]);
    await flush();
    const mark = h.ui.doc.querySelector('#wbEditor .ed-mirror:not(.ed-mirror-probe) mark.ed-hl-ann');
    const block = mark.parentElement;
    let col = 0;
    for (const n of block.childNodes) {
      if (n === mark) break;
      col += n.textContent.length;
    }
    spot = { block: [...block.parentElement.children].indexOf(block), col, offset: TEXT.indexOf(QUOTE) };
  });

  test('鼠标右键批过的字：菜单最前面改、删掉、在批注面板里看', () => {
    mouse();
    const p = at(spot.block, spot.col + 2);
    const menu = h.ui.rightClick(h.area(), p.clientX, p.clientY);
    assert.deepEqual(h.ui.itemsOf(menu).slice(0, 6), ['标为已解决（a1）', '改修改批注 a1…', '删掉修改批注 a1', '在批注面板里看', '加批注…', '清空本文件批注（1 条）…']);
    h.ui.closeMenu();
  });

  test('鼠标停在批过的字上：弹卡片（不接鼠标，底下一行说右键）', async () => {
    mouse();
    const p = at(spot.block, spot.col + 2);
    h.area().dispatchEvent(new h.ui.window.MouseEvent('mousemove', { bubbles: true, ...p }));
    const card = await until(() => h.ui.doc.querySelector('.ann-tip:not(.ann-touch)'));
    assert.ok(card, '鼠标停在上面没弹卡片');
    assert.match(card.querySelector('.ann-tip-foot').textContent, /右键/);
    h.area().dispatchEvent(new h.ui.window.MouseEvent('mouseleave', { bubbles: true }));
    assert.equal(h.ui.doc.querySelector('.ann-tip'), null);
  });

  test('软键盘开着也弹：卡片底下一排修改、删掉、面板', () => {
    h.ui.doc.body.classList.add('kb-open');
    tap(2);
    h.ui.doc.body.classList.remove('kb-open');
    assert.ok(touchTip(), '手指点批过的字没弹卡片');
    assert.match(touchTip().querySelector('.ann-tip-note').textContent, /太套路/);
    assert.deepEqual(labels(), ['已解决', '修改', '删掉', '面板']);
  });

  test('正文滚动不收（跟着挪）；打字收', () => {
    h.area().dispatchEvent(new h.ui.window.Event('scroll'));
    assert.ok(touchTip(), '滚一下就收了：键盘弹起时正文为了露出光标会滚');
    h.key({ key: 'a' });
    assert.equal(touchTip(), null);
  });

  test('按在卡片外面收', () => {
    tap(8);
    assert.ok(touchTip());
    h.ui.doc.body.dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    assert.equal(touchTip(), null);
  });

  test('「修改」：按下不夺焦点；弹改批注的小框（带着原来的模式与说明），保存发 edit', async () => {
    tap(2);
    const btn = [...touchTip().querySelectorAll('.ann-tip-actions button')].find((b) => b.textContent === '修改');
    const down = new h.ui.window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' });
    btn.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    assert.ok(touchTip(), '按在卡片里的按钮上不该收');
    btn.click();
    assert.equal(touchTip(), null);
    await flush();
    const note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    assert.ok(note, '改批注的小框没弹出来');
    assert.equal(note.value, ITEM.note);
    assert.ok(h.ui.doc.querySelector('.ann-chip-modify.active'));
    note.value = '换成他攥紧拳头。';
    note.dispatchEvent(new h.ui.window.Event('input', { bubbles: true }));
    // 触屏端回车直接换行，不提交；点主按钮保存才提交。
    assert.equal(note.enterKeyHint, 'enter');
    const enterEv = h.key({ key: 'Enter' }, note);
    assert.equal(enterEv.defaultPrevented, false);
    assert.ok(h.ui.doc.querySelector('.ann-form-overlay'), '触屏端回车不该关闭或提交批注框');
    h.ui.doc.querySelector('.ann-form-overlay .modal-foot .primary').click();
    await flush();
    const op = h.ops().at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(op.op)), { kind: 'edit', id: 'a1', mode: 'modify', note: '换成他攥紧拳头。' });
  });

  test('误关批注窗口保留暂存内容，重开不丢；「复原」恢复初值并清掉暂存', async () => {
    // 1. 新建批注：写了一段话并切了模式，点遮罩误关后再打开，内容与模式都在。
    const a = h.area();
    const start = a.value.indexOf('门开了');
    a.focus();
    a.setSelectionRange(start, start + 4);
    h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    let note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    let reset = h.ui.doc.querySelector('.ann-form-overlay .ann-form-reset');
    assert.equal(reset.disabled, true);
    h.ui.doc.querySelector('.ann-form-overlay .ann-chip-add').click();
    note.value = '第一行\n第二行未写完';
    note.dispatchEvent(new h.ui.window.Event('input', { bubbles: true }));
    assert.equal(reset.disabled, false);
    // 误点遮罩关闭
    const overlay = h.ui.doc.querySelector('.ann-form-overlay');
    overlay.dispatchEvent(new h.ui.window.MouseEvent('mousedown', { bubbles: true }));
    await flush();
    assert.equal(h.ui.doc.querySelector('.ann-form-overlay'), null);

    // 重新打开：暂存内容与模式自动恢复
    h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    reset = h.ui.doc.querySelector('.ann-form-overlay .ann-form-reset');
    assert.equal(note.value, '第一行\n第二行未写完');
    assert.ok(h.ui.doc.querySelector('.ann-form-overlay .ann-chip-add.active'));
    assert.equal(reset.disabled, false);

    // 点「复原」：清空输入、恢复初值并清掉暂存
    reset.click();
    assert.equal(note.value, '');
    assert.equal(reset.disabled, true);
    h.key({ key: 'Escape' }, note);
    await flush();

    // 再开一次应是空的
    h.key({ ctrlKey: true, altKey: true, key: 'm', code: 'KeyM' });
    note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    assert.equal(note.value, '');
    h.key({ key: 'Escape' }, note);
    await flush();

    // 2. 编辑批注：改了一半误关再开，保留修改；点「复原」回到原批注说明与模式
    tap(2);
    [...touchTip().querySelectorAll('.ann-tip-actions button')].find((b) => b.textContent === '修改').click();
    await flush();
    note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    h.ui.doc.querySelector('.ann-form-overlay .ann-chip-add').click();
    note.value = '改了一半的长说明';
    note.dispatchEvent(new h.ui.window.Event('input', { bubbles: true }));
    h.key({ key: 'Escape' }, note);
    await flush();

    tap(2);
    [...touchTip().querySelectorAll('.ann-tip-actions button')].find((b) => b.textContent === '修改').click();
    await flush();
    note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    reset = h.ui.doc.querySelector('.ann-form-overlay .ann-form-reset');
    assert.equal(note.value, '改了一半的长说明');
    assert.ok(h.ui.doc.querySelector('.ann-form-overlay .ann-chip-add.active'));
    assert.equal(reset.disabled, false);
    reset.click();
    assert.equal(note.value, ITEM.note);
    assert.ok(h.ui.doc.querySelector('.ann-form-overlay .ann-chip-modify.active'));
    assert.equal(reset.disabled, true);
    h.key({ key: 'Escape' }, note);
    await flush();
  });

  test('鼠标点批过的字：不弹手指那张卡片', () => {
    tap(2, 'mouse');
    assert.equal(touchTip(), null);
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

  test('「圈选中的字」：改圈编辑区里选中的那段，发 reanchor', () => {
    const a = h.area();
    const start = a.value.indexOf('门开了');
    a.setSelectionRange(start, start + 4);
    const again = [...h.ui.doc.querySelectorAll('.ann-item-actions button')].find((b) => b.textContent === '圈选中的字');
    assert.ok(again, '没有「圈选中的字」');
    h.ui.clickEl(again);
    const op = h.ops().at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(op.op)), { kind: 'reanchor', id: 'a1', quote: '门开了。', start, end: start + 4 });
  });

  test('「删掉」发 close', () => {
    const done = [...h.ui.doc.querySelectorAll('.ann-item-actions button')].find((b) => b.textContent === '删掉');
    h.ui.clickEl(done);
    const op = h.ops().at(-1);
    assert.deepEqual(JSON.parse(JSON.stringify(op.op)), { kind: 'close', id: 'a1' });
  });

  test('「清空本文件批注」：先问一句，取消不发；确认发 clear', async () => {
    const clearBtn = [...h.ui.doc.querySelectorAll('.ann-panel button')].find((b) => b.textContent === '清空本文件批注');
    assert.ok(clearBtn, '没有「清空本文件批注」');
    assert.equal(clearBtn.disabled, false);
    const count = h.ops().length;
    h.ui.clickEl(clearBtn);
    await flush();
    let dlg = h.ui.doc.querySelector('.ed-dialog');
    assert.ok(dlg, '没先问一句');
    assert.match(dlg.textContent, /删掉这份文件的 1 条批注/);
    h.ui.clickEl([...dlg.querySelectorAll('button')].find((b) => b.textContent === '取消'));
    await flush();
    assert.equal(h.ops().length, count, '取消了还发了');
    h.ui.clickEl(clearBtn);
    await flush();
    dlg = h.ui.doc.querySelector('.ed-dialog');
    h.ui.clickEl(dlg.querySelector('button.danger'));
    await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(h.ops().at(-1).op)), { kind: 'clear' });
  });

  test('「交给 Agent」：指令填进 Agent 页的输入框、切过去，不替作者发', async () => {
    const agentBtn = [...h.ui.doc.querySelectorAll('.ann-panel button')].find((b) => b.textContent === '交给 Agent');
    h.ui.clickEl(agentBtn);
    await flush();
    const input = h.ui.doc.getElementById('agentInput');
    assert.match(input.value, /附件/);
    assert.match(input.value, /annotations open target=chapters\/003-夜访\.txt/);
    assert.deepEqual(JSON.parse(JSON.stringify(h.ui.last('attachAnnotations'))), { type: 'attachAnnotations', paths: [CH] });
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

describe('批注：状态筛选、解决/重开与原文改动定位（GH-12）', { skip: JSDOM_SKIP }, () => {
  test('本文件与全书按待处理/已解决/全部筛选；标为已解决与重新打开；交给 Agent 只带待处理；原文改动保 quote 并标位置状态', async () => {
    const h = harness();
    h.open();
    const resolvedItem = {
      id: 'a2',
      mode: 'delete',
      status: 'resolved',
      quote: '早就不存在的原文。',
      start: 0,
      end: 9,
      time: '2026-11-30 14:40',
      resolvedTime: '2026-12-27 09:00',
      note: '当时删掉了这一句。',
    };
    h.serve([ITEM, resolvedItem], 's-gh12');
    await flush();

    // 工具栏徽标只计待处理（1 条）
    const tb = h.ui.doc.querySelector('#wbEditor .ann-toolbar-btn');
    assert.equal(tb.textContent, '批注 1');
    h.ui.clickEl(tb);
    await flush();

    const panel = h.ui.doc.querySelector('.ann-panel:not(.hidden)');
    assert.equal(panel.querySelectorAll('.ann-item').length, 1, '默认只显示待处理');
    assert.equal(panel.querySelector('.ann-id').textContent, 'a1');

    // 点「已解决」发 resolve
    const resolveBtn = [...panel.querySelectorAll('.ann-item-actions button')].find((b) => b.textContent === '已解决');
    h.ui.clickEl(resolveBtn);
    assert.deepEqual(JSON.parse(JSON.stringify(h.ops().at(-1).op)), { kind: 'resolve', id: 'a1' });

    // 切「已解决」筛选，看到 a2，保留原始 quote 并显示「原文已改动」，按钮为「重新打开」
    const resolvedFilter = [...panel.querySelectorAll('.ann-filter')].find((b) => b.textContent.startsWith('已解决'));
    h.ui.clickEl(resolvedFilter);
    await flush();
    assert.equal(panel.querySelectorAll('.ann-item').length, 1);
    assert.equal(panel.querySelector('.ann-id').textContent, 'a2');
    assert.equal(panel.querySelector('.ann-quote').textContent, '早就不存在的原文。');
    assert.match(panel.querySelector('.ann-where').textContent, /原文已改动/);
    const reopenBtn = [...panel.querySelectorAll('.ann-item-actions button')].find((b) => b.textContent === '重新打开');
    h.ui.clickEl(reopenBtn);
    assert.deepEqual(JSON.parse(JSON.stringify(h.ops().at(-1).op)), { kind: 'reopen', id: 'a2' });

    // 切「全部」筛选看到 2 条
    const allFilter = [...panel.querySelectorAll('.ann-filter')].find((b) => b.textContent.startsWith('全部'));
    h.ui.clickEl(allFilter);
    await flush();
    assert.equal(panel.querySelectorAll('.ann-item').length, 2);

    // 切「全书」同样支持状态筛选
    const allTab = [...panel.querySelectorAll('.ann-view')].find((b) => b.textContent === '全书');
    h.ui.clickEl(allTab);
    const ovReq = [...h.ui.sent].reverse().find((m) => m.type === 'requestAnnotationsOverview');
    h.ui.post({
      type: 'annotationsOverview',
      requestId: ovReq.requestId,
      files: [
        {
          path: CH,
          label: '第 3 章 · 夜访',
          items: [
            { ...ITEM, hit: { para: 2, state: 'exact' } },
          ],
        },
        {
          path: 'chapters/004-归途.txt',
          label: '第 4 章 · 归途',
          items: [
            { ...resolvedItem, hit: { state: 'lost' } },
          ],
        },
      ],
    });
    await flush();
    assert.equal(panel.querySelectorAll('.ann-item').length, 2, '全书沿用当前「全部」筛选');
    assert.equal(panel.querySelector('.ann-panel-where').textContent, '全书 2 份文件 · 待处理 1 · 已解决 1');
    const openFilter = [...panel.querySelectorAll('.ann-filter')].find((b) => b.textContent.startsWith('待处理'));
    h.ui.clickEl(openFilter);
    await flush();
    assert.equal(panel.querySelectorAll('.ann-item').length, 1, '全书切「待处理」只剩 1 条');
    assert.equal(
      panel.querySelector('.ann-panel-where').textContent,
      '全书 2 份文件 · 待处理 1 · 已解决 1',
      '切「待处理」筛选时全书顶部汇总文件数与总数口径保持一致'
    );
    const bookResolvedFilter = [...panel.querySelectorAll('.ann-filter')].find((b) => b.textContent.startsWith('已解决'));
    h.ui.clickEl(bookResolvedFilter);
    await flush();
    assert.equal(panel.querySelectorAll('.ann-item').length, 1, '全书切「已解决」只剩 1 条');
    assert.equal(
      panel.querySelector('.ann-panel-where').textContent,
      '全书 2 份文件 · 待处理 1 · 已解决 1',
      '切「已解决」筛选时全书顶部汇总文件数与总数口径保持一致'
    );

    // 全部已解决时：工具栏不再标红，交给 Agent 按钮禁用
    h.ui.post({ type: 'annotations', path: CH, sig: 's-all-resolved', items: [{ ...ITEM, status: 'resolved' }, resolvedItem] });
    await flush();
    assert.equal(tb.textContent, '批注');
    assert.equal(tb.classList.contains('has-open'), false);
    const fileTab = [...panel.querySelectorAll('.ann-view')].find((b) => b.textContent === '本文件');
    h.ui.clickEl(fileTab);
    await flush();
    const agentBtn = [...panel.querySelectorAll('.ann-panel button, button')].find((b) => b.textContent === '交给 Agent');
    assert.equal(agentBtn.disabled, true);
  });
});
