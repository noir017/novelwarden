/**
 * 内置编辑器：没存盘的字在断线、刷新、被杀掉之后还在（`editor/saving.ts`、`editor/store.ts`、`editor/index.ts`）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 断线时在路上的保存，重连之后原样重发；断开之后才点的不重发 | 从前回执丢了就永远「保存中」，之后的保存全排在它后头 |
 * | 重发撞上冲突、磁盘上正是那段字：算存成了；不是那段字照样挂冲突条 | 断线前那一次可能已经写下去了 |
 * | 自己有保存在路上时，别的窗口的回执不当成自己的 | 认错了基线就换成别人的，再存一次就悄悄盖掉别人的 |
 * | 刷新恢复时磁盘变过 / 文件没了：草稿留着，挂冲突条 / 标成磁盘上已没有 | 从前直接丢掉 |
 * | 恢复到一半再存备份，没回来的那几份还在备份里；断线之后重新要 | 从前备份里只剩已经回来的 |
 * | 连着打字最多两秒写一次备份，页面藏起来立刻写 | 自动保存缺省关，备份是唯一的保底 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file } = require('../../helpers/dom');

const KEY = 'novelforge.editor.v1';

function setup(storage = {}) {
  const ui = mount({ body: 'standalone', scripts: ['editor.js'], storage, shims: ['clipboard', 'scrollIntoView', 'pointerCapture', 'fakeTimers'] });
  const toasts = [];
  ui.window.__nfToast = (message) => toasts.push(message);
  const area = () => ui.doc.getElementById('edArea');
  return {
    ui,
    toasts,
    area,
    type(text) {
      area().value = text;
      area().dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    },
    save: () => area().dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })),
    saves: () => ui.sent.filter((m) => m.type === 'saveFile'),
    opens: () => ui.sent.filter((m) => m.type === 'openEditor').map((m) => m.path),
    status: () => ui.doc.getElementById('edStatusSave').textContent,
    conflict: () => !ui.doc.getElementById('edConflict').classList.contains('hidden'),
    link: (state) => ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state } })),
    tick: (ms) => ui.window.__clock.tick(ms),
    /** localStorage 里那份备份：路径 → 草稿。 */
    backup() {
      const key = Object.keys(ui.window.localStorage).find((k) => k.startsWith(KEY));
      const data = JSON.parse(ui.window.localStorage.getItem(key) ?? 'null');
      return Object.fromEntries((data?.panes?.main?.open ?? []).map((o) => [o.path, o.draft]));
    },
  };
}

function opened() {
  const s = setup();
  s.ui.post({ type: 'editorOpen', file: file('a.md', '甲', { hash: 'h0' }) });
  return s;
}

const stored = (open, active = open[0].path) => ({ [KEY]: JSON.stringify({ v: 2, panes: { main: { open, active } }, activePane: 'main' }) });

describe('保存途中断线', { skip: JSDOM_SKIP }, () => {
  test('重连之后原样重发一次，回执到了照常往下存', () => {
    const s = opened();
    s.type('甲，第一句');
    s.save();
    const [first] = s.saves();
    assert.ok(first.requestId);
    s.link('lost');
    s.type('甲，第一句，第二句');
    s.save();
    assert.equal(s.saves().length, 1, '断着的时候不另发');
    s.link('restored');
    assert.equal(s.saves().length, 2);
    assert.deepEqual(s.saves()[1], first, '重发的要一字不差，号也一样');

    s.ui.post({ type: 'editorSaved', file: file('a.md', '甲，第一句', { hash: 'h1' }), requestId: first.requestId });
    assert.equal(s.saves().length, 3, '期间又点过保存：接着存');
    assert.equal(s.saves()[2].text, '甲，第一句，第二句');
    assert.equal(s.saves()[2].baseHash, 'h1');
    assert.notEqual(s.saves()[2].requestId, first.requestId);
  });

  test('断开之后才点的保存在 bridge 里排着，不重发', () => {
    const s = opened();
    s.link('lost');
    s.type('甲，改了');
    s.save();
    s.link('restored');
    assert.equal(s.saves().length, 1);
  });

  test('断线前其实写下去了：重发撞上的「冲突」就是自己那段字，算存成了', () => {
    const s = opened();
    s.type('甲，第一句');
    s.save();
    s.link('lost');
    s.type('甲，第一句，第二句');
    s.link('restored');
    s.ui.post({ type: 'editorConflict', path: 'a.md', diskText: '甲，第一句', diskHash: 'h1', requestId: s.saves()[0].requestId });
    assert.equal(s.conflict(), false);
    assert.equal(s.area().value, '甲，第一句，第二句');
    s.save();
    assert.equal(s.saves().at(-1).baseHash, 'h1');
  });

  test('重发撞上的是别人改的：照样挂冲突条，一个字不丢', () => {
    const s = opened();
    s.type('甲，第一句');
    s.save();
    s.link('lost');
    s.link('restored');
    s.ui.post({ type: 'editorConflict', path: 'a.md', diskText: '别人写的', diskHash: 'h9', requestId: s.saves()[0].requestId });
    assert.equal(s.conflict(), true);
    assert.equal(s.area().value, '甲，第一句');
  });
});

describe('两个窗口同时存同一份', { skip: JSDOM_SKIP }, () => {
  test('别的窗口的回执不当成自己的：挂冲突条，再存带的还是自己的基线', () => {
    const s = opened();
    s.type('甲，这边写的');
    s.save();
    s.ui.post({ type: 'editorSaved', file: file('a.md', '甲，那边写的', { hash: 'h-other' }), requestId: 'other-1' });
    assert.equal(s.conflict(), true);
    s.ui.post({ type: 'editorConflict', path: 'a.md', diskText: '甲，那边写的', diskHash: 'h-other', requestId: s.saves()[0].requestId });
    assert.equal(s.area().value, '甲，这边写的');
    s.save();
    assert.equal(s.saves().at(-1).baseHash, 'h0', '基线被换成了别人的，再存一次就把别人的盖掉了');
  });
});

describe('刷新恢复', { skip: JSDOM_SKIP }, () => {
  test('离开期间磁盘被改过：草稿留着、挂冲突条，保存带旧基线，再刷新一次也还在', () => {
    const s = setup(stored([{ path: 'a.md', hash: 'h0', draft: '甲，没存的' }]));
    s.ui.post({ type: 'editorOpen', file: file('a.md', 'agent 改过的', { hash: 'h1' }) });
    assert.equal(s.area().value, '甲，没存的');
    assert.equal(s.conflict(), true);
    assert.ok(s.toasts.some((x) => x.includes('没保存的修改还在')), s.toasts.join('|'));
    assert.equal(s.backup()['a.md'], '甲，没存的');
    s.save();
    assert.equal(s.saves()[0].baseHash, 'h0');
  });

  test('旧备份没记基线：给的也不是空串（空串是强制保存）', () => {
    const s = setup(stored([{ path: 'a.md', draft: '甲，没存的' }]));
    s.ui.post({ type: 'editorOpen', file: file('a.md', '磁盘上的', { hash: 'h1' }) });
    s.save();
    assert.ok(s.saves()[0].baseHash);
  });

  test('磁盘上正好就是那份草稿：不算冲突，也不算没保存', () => {
    const s = setup(stored([{ path: 'a.md', hash: 'h0', draft: '甲，没存的' }]));
    s.ui.post({ type: 'editorOpen', file: file('a.md', '甲，没存的', { hash: 'h1' }) });
    assert.equal(s.conflict(), false);
    assert.equal(s.status(), '已保存');
  });

  test('文件没了：带草稿的开成「磁盘上已没有」的标签，保存先问；没草稿的不开', async () => {
    const s = setup(stored([{ path: 'chapters/a.md', hash: 'h0', draft: '甲，没存的' }, { path: 'b.md', hash: 'h0' }]));
    s.ui.post({ type: 'editorError', path: 'chapters/a.md', message: '文件不存在：chapters/a.md' });
    s.ui.post({ type: 'editorError', path: 'b.md', message: '文件不存在：b.md' });
    assert.equal(s.area().value, '甲，没存的');
    assert.equal(s.ui.panes()[0].querySelectorAll('.ed-tab').length, 1);
    assert.equal(s.backup()['chapters/a.md'], '甲，没存的');
    s.save();
    assert.equal(s.saves().length, 0);
    await s.ui.answer('在原路径重建');
    assert.equal(s.saves()[0].recreate, true);
    assert.equal(s.saves()[0].text, '甲，没存的');
  });

  test('恢复到一半：没回来的还在备份里；断线重连之后只重新要没回来的', () => {
    const s = setup(stored(['a', 'b', 'c'].map((n) => ({ path: `${n}.md`, hash: 'h0', draft: `${n} 没存的` })), 'b.md'));
    assert.deepEqual(s.opens(), ['a.md', 'b.md', 'c.md']);
    s.ui.post({ type: 'editorOpen', file: file('a.md', 'a', { hash: 'h0' }) });
    assert.deepEqual(s.backup(), { 'a.md': 'a 没存的', 'b.md': 'b 没存的', 'c.md': 'c 没存的' });
    s.link('lost');
    s.link('restored');
    assert.deepEqual(s.opens().slice(3), ['b.md', 'c.md']);
    s.ui.post({ type: 'editorOpen', file: file('b.md', 'b', { hash: 'h0' }) });
    s.ui.post({ type: 'editorOpen', file: file('c.md', 'c', { hash: 'h0' }) });
    assert.equal(s.area().value, 'b 没存的', '刷新前看着的是哪一份，恢复完还是它');
  });
});

describe('本地备份', { skip: JSDOM_SKIP }, () => {
  test('一直不停笔：最多两秒也写一次', () => {
    const s = setup({ x: '1' });
    s.ui.post({ type: 'editorOpen', file: file('a.md', '甲', { hash: 'h0' }) });
    for (let i = 1; i <= 9; i++) {
      s.type(`甲${'字'.repeat(i)}`);
      s.tick(250);
    }
    assert.ok(s.backup()['a.md'], '连着打了两秒多，备份里还没有草稿');
  });

  test('页面藏起来：立刻写', () => {
    for (const leave of ['pagehide', 'hidden']) {
      const s = setup({ x: '1' });
      s.ui.post({ type: 'editorOpen', file: file('a.md', '甲', { hash: 'h0' }) });
      s.type('甲，刚打的');
      assert.equal(s.backup()['a.md'], undefined);
      if (leave === 'pagehide') {
        s.ui.window.dispatchEvent(new s.ui.window.Event('pagehide'));
      } else {
        Object.defineProperty(s.ui.doc, 'visibilityState', { value: 'hidden', configurable: true });
        s.ui.doc.dispatchEvent(new s.ui.window.Event('visibilitychange'));
      }
      assert.equal(s.backup()['a.md'], '甲，刚打的', leave);
    }
  });
});
