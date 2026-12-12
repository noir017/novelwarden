/**
 * 触屏的选字浮条（`media/src/editor/selectionBar.ts`）：手指选中一段、连点两下弹「批注｜复制｜剪切｜粘贴」；手指长按正文不弹我们的
 * 右键菜单（`view/menu.ts` 认长按用 `touch.ts` 的 `isLongPress`）。
 *
 * jsdom 没有排版：浮条摆在哪儿不在这里测。Android 壳把系统的选字条换成它那一半（`ShellWebView.java`）只有真机能看。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 手指选中 | 选区停稳之后才弹，按钮依次是批注、复制、剪切、粘贴、全选；选区收拢就收 |
 * | 全选 | 选中整个文件、浮条留着且不再有「全选」 |
 * | 鼠标选中 | 不弹 |
 * | 批注 | 点了弹加批注的小框，批的是选中的那段 |
 * | 剪切 / 粘贴 | 剪切：选中的字没了、浮条收起；粘贴：剪贴板里的字换掉选中的 |
 * | 连点两下 | 选中那一整段（不含行首缩进）、当场弹；第二下的 click 截住（名词、批注浮窗不再弹）；空行上连点、先后点在两行上都不算 |
 * | 告诉宿主 | 正文区拿到焦点发 `nf-selection-ui { own: true }`，失焦发 false |
 * | 长按 | 手指按下之后来的 contextmenu 哪怕报的是鼠标、之前还补发过鼠标的 pointermove，也不弹我们的菜单；鼠标右键照旧弹 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file } = require('../../helpers/dom');

const CH = 'chapters/003-夜访.txt';
const TEXT = '　　门开了。\n\n　　他缓缓抬起头，眼中闪过一丝复杂。\n\n　　她没说话。\n';
const SETTLE = 300;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'] });
  ui.window.__nfToast = () => {};
  ui.doc.execCommand = () => true;
  const area = () => ui.doc.getElementById('edArea');
  const pointer = (type, pointerType, target = area()) =>
    target.dispatchEvent(new ui.window.PointerEvent(type, { bubbles: true, pointerType, clientX: 20, clientY: 20 }));
  return {
    ui,
    area,
    finger: () => pointer('pointerdown', 'touch'),
    mouse: () => pointer('pointerdown', 'mouse'),
    pointer,
    /** 选中 [a, b)，像浏览器那样发一次 selectionchange。 */
    select(a, b) {
      area().focus();
      area().setSelectionRange(a, b);
      ui.doc.dispatchEvent(new ui.window.Event('selectionchange'));
    },
    /** 手指点一下：光标落在 at，再来一下 click。返回那一下 click。 */
    tap(at) {
      pointer('pointerdown', 'touch');
      area().focus();
      area().setSelectionRange(at, at);
      const ev = new ui.window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
      area().dispatchEvent(ev);
      return ev;
    },
    bar: () => ui.doc.querySelector('.ed-selbar'),
    labels: () => [...ui.doc.querySelectorAll('.ed-selbar .ed-selbar-btn')].map((b) => b.textContent),
    press(label) {
      const btn = [...ui.doc.querySelectorAll('.ed-selbar .ed-selbar-btn')].find((b) => b.textContent === label);
      assert.ok(btn, `浮条上没有「${label}」`);
      const down = new ui.window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' });
      btn.dispatchEvent(down);
      assert.equal(down.defaultPrevented, true, '按下不该夺焦点');
      btn.click();
    },
    selected: () => area().value.slice(area().selectionStart, area().selectionEnd),
  };
}

describe('触屏的选字浮条', { skip: JSDOM_SKIP }, () => {
  let h;
  before(() => {
    h = harness();
    h.ui.post({ type: 'editorOpen', file: file(CH, TEXT, { kind: 'chapter' }) });
  });

  test('手指选中：停稳了才弹，依次是批注、复制、剪切、粘贴、全选；选区收拢就收', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    assert.equal(h.bar(), null, '选区还没停稳就弹了');
    await wait(SETTLE);
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '全选']);
    h.select(at, at);
    assert.equal(h.bar(), null);
  });

  test('全选：选中整个文件，浮条留着且不再有「全选」', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    await wait(SETTLE);
    h.press('全选');
    assert.equal(h.selected(), h.area().value);
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴']);
    h.ui.doc.dispatchEvent(new h.ui.window.Event('selectionchange'));
    assert.ok(h.bar(), '自己设的选区回来的 selectionchange 不该收起');
    h.select(at, at);
    assert.equal(h.bar(), null);
  });

  test('鼠标选中：不弹', async () => {
    const at = TEXT.indexOf('门开了');
    h.mouse();
    h.select(at, at + 3);
    await wait(SETTLE);
    assert.equal(h.bar(), null);
  });

  test('批注：弹加批注的小框，批的是选中的那段', async () => {
    const at = TEXT.indexOf('她没说话');
    h.finger();
    h.select(at, at + 4);
    await wait(SETTLE);
    h.press('批注');
    assert.equal(h.bar(), null);
    await flush();
    assert.match(h.ui.doc.querySelector('.ann-form-overlay .ann-form-quote')?.textContent ?? '', /她没说话/);
    const note = h.ui.doc.querySelector('.ann-form-overlay .ann-form-note');
    note.dispatchEvent(new h.ui.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await flush();
    assert.equal(h.ui.doc.querySelector('.ann-form-overlay'), null);
  });

  test('剪切：选中的字没了，浮条收起；粘贴：剪贴板里的字换掉选中的', async () => {
    let at = h.area().value.indexOf('门开了');
    h.finger();
    h.select(at, at + 2);
    await wait(SETTLE);
    h.press('剪切');
    assert.equal(h.bar(), null);
    assert.ok(h.area().value.startsWith('　　了。'), h.area().value);

    h.ui.window.navigator.clipboard.readText = () => Promise.resolve('门开');
    at = h.area().value.indexOf('了。');
    h.finger();
    h.select(at, at + 1);
    await wait(SETTLE);
    h.press('粘贴');
    await flush();
    assert.ok(h.area().value.startsWith('　　门开。'), h.area().value);
  });

  test('连点两下：选中那一整段（不含缩进）、当场弹，第二下的 click 截住', () => {
    const reached = [];
    const spy = (e) => reached.push(e);
    h.area().addEventListener('click', spy);
    const at = h.area().value.indexOf('抬起头');
    const first = h.tap(at);
    const second = h.tap(at + 1);
    h.area().removeEventListener('click', spy);
    assert.equal(h.selected(), '他缓缓抬起头，眼中闪过一丝复杂。');
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '全选']);
    assert.deepEqual(reached, [first], '第二下不该再落到正文区上（会弹名词 / 批注浮窗）');
    assert.notEqual(second, first);
    // 自己设的选区回来的那一发 selectionchange 不收
    h.ui.doc.dispatchEvent(new h.ui.window.Event('selectionchange'));
    assert.ok(h.bar());
    h.finger();
    assert.equal(h.bar(), null, '按在浮条外面该收起');
  });

  test('先后点在两行上：不算连点两下，照常放行', () => {
    const one = h.area().value.indexOf('门开了');
    const two = h.area().value.indexOf('抬起头');
    h.tap(one);
    const second = h.tap(two);
    assert.equal(h.area().selectionStart, h.area().selectionEnd);
    assert.equal(h.bar(), null);
    assert.equal(second.cancelBubble, false);
  });

  test('空行上连点：不选，照常放行', () => {
    const blank = h.area().value.indexOf('\n\n') + 1;
    h.tap(blank);
    const second = h.tap(blank);
    assert.equal(h.area().selectionStart, h.area().selectionEnd);
    assert.equal(h.bar(), null);
    assert.equal(second.cancelBubble, false);
  });

  test('告诉宿主：正文区拿到焦点发 own=true，失焦发 false', () => {
    const got = [];
    h.ui.window.addEventListener('nf-selection-ui', (e) => got.push(e.detail.own));
    h.area().blur();
    h.area().focus();
    h.area().blur();
    assert.deepEqual(got.slice(-2), [true, false]);
  });

  test('手指长按正文：contextmenu 报的是鼠标、之前还补发过鼠标的 pointermove，也不弹我们的菜单；鼠标右键照旧弹', () => {
    h.finger();
    h.pointer('pointermove', 'mouse');
    const ev = new h.ui.window.PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: 20, clientY: 20 });
    h.area().dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(h.ui.doc.querySelector('.ctx-menu'), null);

    h.mouse();
    const right = new h.ui.window.PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: 20, clientY: 20 });
    h.area().dispatchEvent(right);
    assert.equal(right.defaultPrevented, true);
    assert.ok(h.ui.doc.querySelector('.ctx-menu'));
    h.ui.doc.body.click();
  });
});
