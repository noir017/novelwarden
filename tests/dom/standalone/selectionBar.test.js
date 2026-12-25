/**
 * 选字浮条（`media/src/editor/selectionBar.ts`）：正文区里选中一段（手指、鼠标、键盘都算）、手指连点两下弹「批注｜复制｜剪切｜粘贴｜全选｜⋯」，
 * 选区在浮条就在；「⋯」弹正文区右键菜单；手指长按正文不弹我们的右键菜单（`view/menu.ts` 认长按用 `touch.ts` 的 `isLongPress`）。
 *
 * jsdom 没有排版：浮条摆在哪儿不在这里测。Android 壳把系统的选字条换成它那一半（`ShellWebView.java`）只有真机能看。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 手指选中 | 选区停稳之后才弹，按钮依次是批注、复制、剪切、粘贴、全选、⋯；选区收拢就收 |
 * | 全选 | 选中整个文件、浮条留着且不再有「全选」 |
 * | 鼠标选中 | 按着拖的时候不弹，松开停稳了弹 |
 * | 选区在就在 | 点了「复制」、按在浮条外面（不抢焦点）、按了键之后选区还在：先收，停稳了弹回来；组字时不弹，组完了弹 |
 * | ⋯ | 按下不夺焦点；在按钮底下弹正文区右键菜单（剪切、复制、粘贴、全选），开着时浮条不出来；点了「复制」选区还在，浮条弹回来 |
 * | 右键 | 鼠标右键弹了我们的菜单：浮条让开，按了别处再弹 |
 * | 批注 | 点了弹加批注的小框，批的是选中的那段 |
 * | 剪切 / 粘贴 | 剪切：选中的字没了、浮条收起；粘贴：剪贴板里的字换掉选中的 |
 * | 连点两下 | 选中那一整段（不含行首缩进）、当场弹；第二下的 click 截住（名词、批注浮窗不再弹）；空行上连点、先后点在两行上都不算 |
 * | 告诉宿主 | 正文区拿到焦点发 `nf-selection-ui { own: true }`，失焦发 false |
 * | 长按 | 手指按下之后来的 contextmenu 哪怕报的是鼠标、之前还补发过鼠标的 pointermove，也不弹我们的菜单；鼠标右键照旧弹 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, until } = require('../../helpers/dom');

const CH = 'chapters/003-夜访.txt';
const TEXT = '　　门开了。\n\n　　他缓缓抬起头，眼中闪过一丝复杂。\n\n　　她没说话。\n';
/** 「这么久了还没弹」的那几处等的：比停稳的 250 毫秒长。等它弹出来的用 `popped()`，不掐时间。 */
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
    /** 等浮条弹出来。 */
    popped: () => until(() => ui.doc.querySelector('.ed-selbar')),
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

describe('选字浮条', { skip: JSDOM_SKIP }, () => {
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
    await h.popped();
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '全选', '⋯']);
    h.select(at, at);
    assert.equal(h.bar(), null);
  });

  test('全选：选中整个文件，浮条留着且不再有「全选」', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    await h.popped();
    h.press('全选');
    assert.equal(h.selected(), h.area().value);
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '⋯']);
    h.ui.doc.dispatchEvent(new h.ui.window.Event('selectionchange'));
    assert.ok(h.bar(), '自己设的选区回来的 selectionchange 不该收起');
    h.select(at, at);
    assert.equal(h.bar(), null);
  });

  test('鼠标选中：按着拖的时候不弹，松开停稳了弹', async () => {
    const at = TEXT.indexOf('门开了');
    h.mouse();
    h.select(at, at + 3);
    await wait(SETTLE);
    assert.equal(h.bar(), null, '还按着鼠标就弹了');
    h.pointer('pointerup', 'mouse');
    assert.equal(h.bar(), null, '松开还没停稳就弹了');
    await h.popped();
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '全选', '⋯']);
    h.select(at, at);
    assert.equal(h.bar(), null);
  });

  test('选区在浮条就在：点了「复制」、按在浮条外面、按了键之后选区还在，先收、停稳了弹回来', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    await h.popped();
    h.press('复制');
    assert.equal(h.bar(), null);
    await h.popped();
    assert.ok(h.bar(), '复制之后选区还在，浮条该弹回来');

    // 按在不夺焦点的地方（手机正文页「↶」那种按钮）：焦点与选区都没变。
    h.pointer('pointerdown', 'touch', h.ui.doc.body);
    assert.equal(h.bar(), null, '按在浮条外面先收');
    await h.popped();
    assert.ok(h.bar(), '选区还在，浮条该弹回来');

    h.area().dispatchEvent(new h.ui.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'c', ctrlKey: true }));
    assert.equal(h.bar(), null, '按键先收');
    await h.popped();
    assert.ok(h.bar(), 'Ctrl+C 之后选区还在，浮条该弹回来');
    h.select(at, at);
  });

  test('输入法组字时不弹，组完了选区还在再弹', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    await h.popped();
    assert.ok(h.bar());
    h.area().dispatchEvent(new h.ui.window.CompositionEvent('compositionstart', { bubbles: true }));
    assert.equal(h.bar(), null);
    h.ui.doc.dispatchEvent(new h.ui.window.Event('selectionchange'));
    await wait(SETTLE);
    assert.equal(h.bar(), null, '组字中弹了');
    h.area().dispatchEvent(new h.ui.window.CompositionEvent('compositionend', { bubbles: true }));
    await h.popped();
    assert.ok(h.bar(), '组完了选区还在，浮条该弹回来');
    h.select(at, at);
  });

  test('「⋯」：弹正文区右键菜单，开着时浮条不出来；点「复制」之后选区还在，浮条弹回来', async () => {
    const at = TEXT.indexOf('门开了');
    h.finger();
    h.select(at, at + 3);
    await h.popped();
    const more = [...h.ui.doc.querySelectorAll('.ed-selbar .ed-selbar-btn')].find((b) => b.textContent === '⋯');
    assert.equal(more.title, '更多');
    h.press('⋯');
    assert.equal(h.bar(), null);
    const menu = h.ui.doc.querySelector('.ctx-menu');
    assert.ok(menu, '没弹右键菜单');
    const items = [...menu.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual(items.slice(-4), ['剪切', '复制', '粘贴', '全选']);
    // 菜单开着：选区变了也不弹浮条。
    h.ui.doc.dispatchEvent(new h.ui.window.Event('selectionchange'));
    await wait(SETTLE);
    assert.equal(h.bar(), null, '菜单开着时浮条出来了');

    const copy = [...menu.querySelectorAll('button')].find((b) => b.textContent === '复制');
    const down = new h.ui.window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' });
    copy.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true, '菜单按下不该夺焦点');
    copy.click();
    assert.equal(h.ui.doc.querySelector('.ctx-menu'), null);
    await h.popped();
    assert.ok(h.bar(), '复制之后选区还在，浮条该弹回来');
    h.select(at, at);
  });

  test('鼠标右键弹了我们的菜单：浮条让开，按了别处再弹', async () => {
    const at = TEXT.indexOf('门开了');
    h.mouse();
    h.select(at, at + 3);
    h.pointer('pointerup', 'mouse');
    await h.popped();
    assert.ok(h.bar());
    h.mouse();
    const right = new h.ui.window.PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'mouse', clientX: 20, clientY: 20 });
    h.area().dispatchEvent(right);
    h.pointer('pointerup', 'mouse');
    assert.ok(h.ui.doc.querySelector('.ctx-menu'));
    await wait(SETTLE);
    assert.equal(h.bar(), null, '右键菜单开着时浮条出来了');
    h.ui.doc.body.click();
    h.pointer('pointerdown', 'mouse', h.ui.doc.body);
    h.pointer('pointerup', 'mouse', h.ui.doc.body);
    await h.popped();
    assert.ok(h.bar(), '收了右键菜单、选区还在，浮条该弹回来');
    h.select(at, at);
  });

  test('批注：弹加批注的小框，批的是选中的那段', async () => {
    const at = TEXT.indexOf('她没说话');
    h.finger();
    h.select(at, at + 4);
    await h.popped();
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
    await h.popped();
    h.press('剪切');
    assert.equal(h.bar(), null);
    assert.ok(h.area().value.startsWith('　　了。'), h.area().value);

    h.ui.window.navigator.clipboard.readText = () => Promise.resolve('门开');
    at = h.area().value.indexOf('了。');
    h.finger();
    h.select(at, at + 1);
    await h.popped();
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
    assert.deepEqual(h.labels(), ['批注', '复制', '剪切', '粘贴', '全选', '⋯']);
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
