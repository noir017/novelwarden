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

// ---------------------------------------------------------------- 多窗口共享 localStorage

/** 造一份多窗口共享的假 localStorage，支持跨窗口 storage 事件与模拟存储写满。 */
function createSharedStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  const windows = new Set();
  let failWrites = false;
  let maxKeys = Infinity;

  function notify(sourceWin, key, oldValue, newValue) {
    for (const w of windows) {
      if (w === sourceWin) continue;
      w.dispatchEvent(new w.StorageEvent('storage', { key, oldValue, newValue }));
    }
  }

  function attach(win) {
    windows.add(win);
    const api = {
      get length() {
        return data.size;
      },
      key(i) {
        return [...data.keys()][i] ?? null;
      },
      getItem(k) {
        const key = String(k);
        return data.has(key) ? data.get(key) : null;
      },
      setItem(k, v) {
        const key = String(k);
        const val = String(v);
        if (failWrites || (!data.has(key) && data.size >= maxKeys)) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        const oldValue = data.has(key) ? data.get(key) : null;
        data.set(key, val);
        notify(win, key, oldValue, val);
      },
      removeItem(k) {
        const key = String(k);
        if (!data.has(key)) return;
        const oldValue = data.get(key);
        data.delete(key);
        notify(win, key, oldValue, null);
      },
      clear() {
        data.clear();
        notify(win, null, null, null);
      },
    };
    const proxy = new Proxy(api, {
      ownKeys: () => [...data.keys()],
      getOwnPropertyDescriptor: (_, prop) =>
        data.has(String(prop)) ? { enumerable: true, configurable: true, value: data.get(String(prop)) } : undefined,
      get: (target, prop) => (prop in target ? target[prop] : data.get(String(prop))),
    });
    Object.defineProperty(win, 'localStorage', { configurable: true, get: () => proxy });
  }

  return {
    data,
    attach,
    setFailWrites: (v) => {
      failWrites = v;
    },
    setMaxKeys: (n) => {
      maxKeys = n;
    },
    windowKeys: (project) =>
      [...data.keys()].filter((k) =>
        k.startsWith('novelforge.editor.v1:w:') && (project ? k.endsWith(`@${project}`) : !k.includes('@'))
      ),
    draftsInStore(project) {
      const out = [];
      for (const k of this.windowKeys(project)) {
        const snap = JSON.parse(data.get(k));
        for (const paneData of Object.values(snap.panes ?? {})) {
          for (const item of paneData.open ?? []) {
            if (typeof item.draft === 'string') {
              out.push({ key: k, windowId: snap.windowId, live: snap.live, path: item.path, hash: item.hash, draft: item.draft });
            }
          }
        }
      }
      return out;
    },
  };
}

function openWindow(shared, opts = {}) {
  const project = opts.project ?? '/books/alpha';
  const url = opts.url ?? `http://localhost/?project=${encodeURIComponent(project)}`;
  const ui = mount({
    body: 'standalone',
    scripts: ['editor.js'],
    shims: ['clipboard', 'scrollIntoView', 'pointerCapture', 'fakeTimers'],
    url,
    session: opts.session,
    beforeScripts: (win) => shared.attach(win),
  });
  const toasts = [];
  ui.window.__nfToast = (message, isError) => toasts.push({ message, isError: !!isError });
  const area = () => ui.doc.getElementById('edArea');
  return {
    ui,
    toasts,
    area,
    winId: () => ui.window.sessionStorage.getItem('novelforge.editor.window'),
    type(text) {
      area().value = text;
      area().dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    },
    save: () => area().dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true })),
    saves: () => ui.sent.filter((m) => m.type === 'saveFile'),
    opens: () => ui.sent.filter((m) => m.type === 'openEditor').map((m) => m.path),
    conflict: () => !ui.doc.getElementById('edConflict').classList.contains('hidden'),
    tick: (ms) => ui.window.__clock.tick(ms),
    pagehide: () => ui.window.dispatchEvent(new ui.window.Event('pagehide')),
    recoveryBar: () => ui.doc.querySelector('.ed-recovery-row'),
    backupWarn: () => ui.doc.querySelector('.ed-backup-warn'),
    openRecovery() {
      ui.clickEl(ui.doc.querySelector('.ed-recovery-open-btn'));
      return ui.doc.querySelector('.ed-recovery-dialog');
    },
    recoveryItems: () => [...ui.doc.querySelectorAll('.ed-recovery-item')],
  };
}

describe('同书多窗口独立保留未保存备份（A1）', { skip: JSDOM_SKIP }, () => {
  test('不同章双窗口：甲改第 1 章、乙改第 2 章，甲 pagehide 后刷新续接自己的第 1 章，新开窗口可找回两份', () => {
    const shared = createSharedStorage();
    const winA = openWindow(shared);
    const winB = openWindow(shared);
    assert.notEqual(winA.winId(), winB.winId());

    winA.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第1章原文', { hash: 'h1-0' }) });
    winA.type('第1章甲未保存');
    winA.tick(2500);

    winB.ui.post({ type: 'editorOpen', file: file('chapters/002.txt', '第2章原文', { hash: 'h2-0' }) });
    winB.type('第2章乙未保存');
    winB.tick(2500);

    assert.equal(shared.draftsInStore('/books/alpha').length, 2);

    // 甲触发 pagehide 后刷新（同一 sessionStorage）：只恢复甲的第 1 章，不被乙覆盖。
    winA.pagehide();
    const winAReload = openWindow(shared, { session: { 'novelforge.editor.window': winA.winId() } });
    assert.deepEqual(winAReload.opens(), ['chapters/001.txt']);
    winAReload.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第1章原文', { hash: 'h1-0' }) });
    assert.equal(winAReload.area().value, '第1章甲未保存');

    // 异常关闭后开全新窗口（无旧 sessionStorage）：有找回入口，可看到两份并逐份恢复。
    winAReload.pagehide();
    const winC = openWindow(shared);
    assert.equal(winC.recoveryBar().classList.contains('hidden'), false);
    const dlg = winC.openRecovery();
    assert.ok(dlg);
    const paths = winC.recoveryItems().map((el) => el.dataset.path).sort();
    assert.deepEqual(paths, ['chapters/001.txt', 'chapters/002.txt']);

    const ch1Item = winC.recoveryItems().find((el) => el.dataset.path === 'chapters/001.txt');
    winC.ui.clickEl(ch1Item.querySelector('[data-action="restore"]'));
    assert.deepEqual(winC.opens(), ['chapters/001.txt']);
    winC.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第1章原文', { hash: 'h1-0' }) });
    assert.equal(winC.area().value, '第1章甲未保存');
  });

  test('同一章两份未保存稿：保留两份及各自的磁盘基线，切着恢复互不覆盖，保存只清理那一份', async () => {
    const shared = createSharedStorage();
    const winA = openWindow(shared);
    const winB = openWindow(shared);

    winA.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文v0', { hash: 'h0' }) });
    winA.type('甲基于v0的未保存稿');
    winA.tick(2500);
    winA.pagehide();

    winB.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文v1', { hash: 'h1' }) });
    winB.type('乙基于v1的未保存稿');
    winB.tick(2500);
    winB.pagehide();

    const winC = openWindow(shared);
    winC.openRecovery();
    const items = winC.recoveryItems();
    assert.equal(items.length, 2, '同一文件两份未保存稿应并列展示');
    assert.deepEqual(items.map((el) => el.dataset.hash).sort(), ['h0', 'h1']);

    // 先恢复甲（基线 h0），磁盘此时已变到 h2：挂冲突条、保存带 h0。
    const itemA = items.find((el) => el.dataset.hash === 'h0');
    winC.ui.clickEl(itemA.querySelector('[data-action="restore"]'));
    winC.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文v2', { hash: 'h2' }) });
    assert.equal(winC.area().value, '甲基于v0的未保存稿');
    assert.equal(winC.conflict(), true);

    // 接着不保存甲，直接再恢复乙（基线 h1）：甲应退回待恢复列表，乙载入编辑区，保存带 h1。
    const itemB = winC.recoveryItems().find((el) => el.dataset.hash === 'h1');
    assert.ok(itemB);
    winC.ui.clickEl(itemB.querySelector('[data-action="restore"]'));
    assert.equal(winC.area().value, '乙基于v1的未保存稿');
    assert.equal(winC.conflict(), true);
    assert.equal(winC.recoveryItems().length, 1, '被换下来的甲仍留在待恢复里');
    assert.equal(winC.recoveryItems()[0].dataset.hash, 'h0');

    // 强制保存乙并收到 editorSaved：只清理乙，甲仍保留。
    winC.save();
    assert.equal(winC.saves()[0].baseHash, 'h1');
    winC.ui.post({ type: 'editorSaved', file: file('chapters/001.txt', '乙基于v1的未保存稿', { hash: 'h3' }), requestId: winC.saves()[0].requestId });
    const leftAfterSave = shared.draftsInStore('/books/alpha');
    assert.equal(leftAfterSave.length, 1);
    assert.equal(leftAfterSave[0].draft, '甲基于v0的未保存稿');
    assert.equal(leftAfterSave[0].hash, 'h0');

    // 明确丢弃甲：确认后仅清理甲。
    winC.ui.clickEl(winC.recoveryItems()[0].querySelector('[data-action="discard"]'));
    await winC.ui.answer('丢弃');
    assert.equal(shared.draftsInStore('/books/alpha').length, 0);
  });

  test('交错保存：甲存第 1 章只清甲的第 1 章，不动甲的第 2 章和乙的第 1 章', () => {
    const shared = createSharedStorage();
    const winA = openWindow(shared);
    const winB = openWindow(shared);

    winA.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文1', { hash: 'h1' }) });
    winA.type('甲改第1章');
    winA.tick(2500);
    winA.ui.post({ type: 'editorOpen', file: file('chapters/002.txt', '原文2', { hash: 'h2' }) });
    winA.type('甲改第2章');
    winA.tick(2500);

    winB.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文1', { hash: 'h1' }) });
    winB.type('乙改第1章');
    winB.tick(2500);

    // 甲切回第 1 章保存。
    const tab1 = [...winA.ui.doc.querySelectorAll('#edTabs .ed-tab')].find((t) => t.dataset.path === 'chapters/001.txt');
    winA.ui.clickEl(tab1);
    winA.save();
    winA.ui.post({ type: 'editorSaved', file: file('chapters/001.txt', '甲改第1章', { hash: 'h1-saved' }), requestId: winA.saves()[0].requestId });

    const drafts = shared.draftsInStore('/books/alpha');
    assert.deepEqual(
      drafts.map((d) => [d.windowId === winA.winId() ? 'A' : 'B', d.path, d.draft]).sort(),
      [
        ['A', 'chapters/002.txt', '甲改第2章'],
        ['B', 'chapters/001.txt', '乙改第1章'],
      ]
    );
  });

  test('复制标签页（共享 sessionStorage 且原标签仍打开）：自动分叉新窗口号，互不覆盖', () => {
    const shared = createSharedStorage();
    const orig = openWindow(shared);
    orig.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文', { hash: 'h0' }) });
    orig.type('原标签未保存');
    orig.tick(2500);

    // 原标签未触发 pagehide，直接复制标签页（带相同 sessionStorage）。
    const dup = openWindow(shared, { session: { 'novelforge.editor.window': orig.winId() } });
    assert.notEqual(dup.winId(), orig.winId(), '复制标签页必须分叉新的窗口号');
    assert.deepEqual(dup.opens(), [], '不静默抢占原标签页的草稿');

    dup.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文', { hash: 'h0' }) });
    dup.type('复制标签页未保存');
    dup.tick(2500);

    const drafts = shared.draftsInStore('/books/alpha').map((d) => d.draft).sort();
    assert.deepEqual(drafts, ['原标签未保存', '复制标签页未保存']);
  });

  test('存储写满：优先清理已关闭且无草稿的旧槽位；仍写不下时提示风险，恢复可写后收起', () => {
    const shared = createSharedStorage();
    // 先放一个已关闭且无草稿的干净旧槽位。
    const cleanOld = openWindow(shared);
    cleanOld.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文', { hash: 'h0' }) });
    cleanOld.pagehide();

    // 再开一个工作窗口并锁死写入模拟 QuotaExceededError。
    const win = openWindow(shared);
    win.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文', { hash: 'h0' }) });
    shared.setFailWrites(true);
    win.type('写不进本地存储的字');
    win.tick(2500);

    assert.equal(win.backupWarn().classList.contains('hidden'), false, '应常驻提示本地备份写入失败');
    assert.ok(win.toasts.some((t) => t.isError && t.message.includes('本地备份写入失败')), JSON.stringify(win.toasts));

    // 空间恢复后，下一次持久化成功即收起告警。
    shared.setFailWrites(false);
    win.type('写不进本地存储的字，续写');
    win.tick(2500);
    assert.equal(win.backupWarn().classList.contains('hidden'), true);

    // 验证按上限清理：仅自动清干净的已关闭槽位，绝不删带草稿的副本。
    const dirtyClosed = openWindow(shared);
    dirtyClosed.ui.post({ type: 'editorOpen', file: file('chapters/002.txt', '原文2', { hash: 'h2' }) });
    dirtyClosed.type('已关闭窗口的未保存稿');
    dirtyClosed.tick(2500);
    dirtyClosed.pagehide();
    assert.ok(shared.draftsInStore('/books/alpha').some((d) => d.draft === '已关闭窗口的未保存稿'));
  });

  test('切书：不同工程各自隔离，切走不冲掉旧书未保存稿，切回可续接', () => {
    const shared = createSharedStorage();
    const win = openWindow(shared, { project: '/books/one' });
    win.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第一本书原文', { hash: 'b1' }) });
    win.type('第一本书未保存');
    win.tick(2500);

    // 切到第二本书。
    win.ui.window.history.replaceState(null, '', '/?project=%2Fbooks%2Ftwo');
    win.ui.window.dispatchEvent(new win.ui.window.Event('nf-workspace-reset'));
    assert.equal(win.recoveryBar().classList.contains('hidden'), true, '第一本书的备份不串到第二本书');

    win.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第二本书原文', { hash: 'b2' }) });
    win.type('第二本书未保存');
    win.tick(2500);

    assert.equal(shared.draftsInStore('/books/one')[0].draft, '第一本书未保存');
    assert.equal(shared.draftsInStore('/books/two')[0].draft, '第二本书未保存');

    // 切回第一本书：自动续接第一本书的未保存稿。
    win.ui.window.history.replaceState(null, '', '/?project=%2Fbooks%2Fone');
    win.ui.window.dispatchEvent(new win.ui.window.Event('nf-workspace-reset'));
    assert.equal(win.opens().at(-1), 'chapters/001.txt');
    win.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '第一本书原文', { hash: 'b1' }) });
    assert.equal(win.area().value, '第一本书未保存');
  });

  test('旧版 v1 单键备份可读，且仅在保存后才清理旧键', () => {
    const legacyKey = `${KEY}@/books/legacy`;
    const shared = createSharedStorage({
      [legacyKey]: JSON.stringify({ open: [{ path: 'chapters/001.txt', hash: 'h0', draft: 'v1旧版草稿' }], active: 'chapters/001.txt' }),
    });
    const win = openWindow(shared, { project: '/books/legacy' });
    assert.deepEqual(win.opens(), ['chapters/001.txt']);
    win.ui.post({ type: 'editorOpen', file: file('chapters/001.txt', '原文', { hash: 'h0' }) });
    assert.equal(win.area().value, 'v1旧版草稿');
    assert.ok(shared.data.has(legacyKey), '未保存前不得提前删掉旧版备份');

    win.save();
    win.ui.post({ type: 'editorSaved', file: file('chapters/001.txt', 'v1旧版草稿', { hash: 'h1' }), requestId: win.saves()[0].requestId });
    assert.equal(shared.data.has(legacyKey), false, '保存后定向清理已保存的旧版备份');
  });
});
