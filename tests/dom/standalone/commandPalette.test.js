/**
 * 命令面板（Ctrl+K，2026-12-14 P3，`media/src/editor/quickOpen.ts` 的命令模式）：同一块面板，输入以 `>` 开头就是找命令。
 * 命令从「≡」四份菜单（`view/menubar.ts`）与当前那一块标题栏的「▾」「⋯」（`editor/titleBar.ts`）的项现生成；匹配与摊平的口径在
 * tests/unit/editor/commandPaletteCore.test.js，转到章节与文件那一半在 quickOpen.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 打开 | Ctrl+K（Mac 的 Cmd+K）打开、拦下浏览器的默认动作、输入框里先填好 `>`；「≡ → 命令面板…」也打开；转到面板开着时按 Ctrl+K 换成命令；没打开工程也开得了 |
 * | 列什么 | 「≡」四份菜单的项都在，写着在菜单里的位置（「视图 › 布局」）、快捷键；勾着的打 ✓；置灰的照样列、带着 disabled；开着一章时标题栏的接着写、同步在里面；同名只一条 |
 * | 找 | 输入在 `>` 后面过滤；删掉 `>` 回到转到章节或文件 |
 * | 执行 | 回车（或点一下）关掉面板、焦点还回去，再点那一项（「视图 → 布局 → 左侧栏」收起左侧栏）；置灰的不点，说为什么 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, sampleChapterIndex, viewState } = require('../../helpers/dom');

const URL = 'http://localhost/?project=%2Ftmp%2F%E9%9D%92%E4%BA%91';

function harness(opts = {}) {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'], url: URL, ...opts });
  const toasts = [];
  ui.window.__nfToast = (m) => toasts.push(m);
  if (!opts.empty) {
    ui.post({ type: 'init', state: viewState() });
  }
  const { doc, window } = ui;
  const h = {
    ui,
    doc,
    toasts,
    panel: () => doc.querySelector('.qo-panel'),
    input: () => doc.querySelector('.qo-panel .qo-input'),
    rows: () => [...doc.querySelectorAll('.qo-panel .qo-command')],
    row: (label) => h.rows().find((r) => r.querySelector('.qo-name').textContent === label),
    names: () => h.rows().map((r) => r.querySelector('.qo-name').textContent),
    key(target, key, init = {}) {
      const ev = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(ev);
      return ev;
    },
    ctrlK(target = doc.body, init = {}) {
      return h.key(target, 'k', { ctrlKey: true, code: 'KeyK', ...init });
    },
    type(text) {
      h.input().value = text;
      h.input().dispatchEvent(new window.Event('input', { bubbles: true }));
    },
  };
  return h;
}

describe('命令面板 · 打开', { skip: JSDOM_SKIP }, () => {
  test('Ctrl+K 打开、拦下浏览器的默认动作、输入框里先填好 >、焦点进输入框', () => {
    const h = harness();
    const ev = h.ctrlK();
    assert.ok(h.panel());
    assert.equal(ev.defaultPrevented, true);
    assert.equal(h.input().value, '>');
    assert.equal(h.doc.activeElement, h.input());
    assert.ok(h.rows().length > 20, `才 ${h.rows().length} 条`);
  });

  test('Mac 的 Cmd+K 也一样；Ctrl+Shift+K（删掉这一段）不开', () => {
    const h = harness();
    h.ctrlK(h.doc.body, { shiftKey: true });
    assert.equal(h.panel(), null);
    h.key(h.doc.body, 'k', { metaKey: true, code: 'KeyK' });
    assert.ok(h.panel());
  });

  test('「≡ → 命令面板…」也打开；转到面板开着时按 Ctrl+K 换成命令', () => {
    const h = harness();
    h.ui.clickEl(h.doc.getElementById('wbMenuBtn'));
    const entry = [...h.doc.querySelectorAll('.wb-menu-drop .wb-menu-item')].find((b) => b.textContent.includes('命令面板…'));
    h.ui.clickEl(entry);
    assert.equal(h.input().value, '>');
    h.key(h.input(), 'Escape');
    h.key(h.doc.body, 'p', { ctrlKey: true, code: 'KeyP' });
    assert.equal(h.input().value, '');
    h.ctrlK(h.input());
    assert.equal(h.input().value, '>');
    assert.ok(h.rows().length > 0);
  });

  test('没打开工程也开得了（「打开文件夹…」照样能用）；删掉 > 说一句先打开工程', () => {
    const h = harness({ empty: true });
    h.ctrlK();
    assert.ok(h.panel());
    assert.ok(h.row('打开文件夹…'));
    assert.equal(h.row('打开文件夹…').classList.contains('disabled'), false);
    h.type('');
    assert.match(h.doc.querySelector('.qo-panel .qo-note').textContent, /先打开一个工程/);
  });
});

describe('命令面板 · 列什么、怎么找', { skip: JSDOM_SKIP }, () => {
  test('「≡」四份菜单的项都在，写着位置与快捷键；勾着的打 ✓；置灰的照样列、带着 disabled', () => {
    const h = harness();
    h.ctrlK();
    for (const label of ['新建文件', '撤销', '左侧栏', '快捷键一览', '关于']) {
      assert.ok(h.row(label), `${label}：${h.names().join(' / ')}`);
    }
    const side = h.row('左侧栏');
    assert.equal(side.querySelector('.qo-detail').textContent, '视图 › 布局');
    assert.equal(side.querySelector('.qo-kbd').textContent, 'Ctrl+B');
    assert.equal(side.querySelector('.qo-check').textContent, '✓');
    assert.equal(side.getAttribute('aria-checked'), 'true');
    const save = h.row('保存');
    assert.equal(save.classList.contains('disabled'), true, '没有改过的文件，保存置灰');
    assert.equal(save.getAttribute('aria-disabled'), 'true');
    // 子菜单摊开，位置带着父项（「编辑 → 段落格式 ▸」里的几种分段）。
    assert.ok(
      h.rows().some((r) => r.querySelector('.qo-detail').textContent === '编辑 › 段落格式'),
      h.rows().map((r) => r.querySelector('.qo-detail').textContent).join(' / ')
    );
  });

  test('开着一章：标题栏「▾」「⋯」里的项也在（同步、接着写、还原），同名的只一条', () => {
    const h = harness();
    h.ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
    h.ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '# 入镇\n\n正文', { kind: 'chapter' }) });
    h.ctrlK();
    for (const label of ['同步', '接着写', '还原（放弃修改）']) {
      assert.equal(h.row(label)?.querySelector('.qo-detail').textContent, '标题栏', label);
    }
    assert.equal(h.names().filter((n) => n === '存档点…').length, 1);
  });

  test('输入在 > 后面过滤；删掉 > 回到转到章节或文件', () => {
    const h = harness();
    h.ctrlK();
    h.type('>布局');
    assert.deepEqual(h.names(), ['左侧栏', '对话栏', '底部面板（日志）']);
    h.type('>侧栏');
    assert.deepEqual(h.names(), ['左侧栏']);
    assert.equal(h.row('左侧栏').querySelector('.qo-name mark').textContent, '侧栏');
    h.type('楔子');
    assert.equal(h.rows().length, 0);
    assert.ok(h.ui.last('requestQuickOpen'), '转到那一半照旧要索引');
  });
});

describe('命令面板 · 执行', { skip: JSDOM_SKIP }, () => {
  test('回车：关掉面板、点那一项（「视图 › 布局 › 左侧栏」收起左侧栏）；点一行也一样', () => {
    const h = harness();
    const side = h.doc.getElementById('wbSide');
    assert.equal(side.hidden, false);
    h.ctrlK();
    h.type('>左侧栏');
    h.key(h.input(), 'Enter');
    assert.equal(h.panel(), null);
    assert.equal(side.hidden, true);
    h.ctrlK();
    h.type('>左侧栏');
    assert.equal(h.row('左侧栏').querySelector('.qo-check').textContent, '', '收起之后不再打勾');
    h.ui.clickEl(h.row('左侧栏'));
    assert.equal(side.hidden, false);
  });

  test('↑↓ 换选中，回车点的是选中的那一条', () => {
    const h = harness();
    h.ctrlK();
    h.type('>布局');
    h.key(h.input(), 'ArrowDown');
    assert.equal(h.doc.querySelector('.qo-panel .qo-item.active .qo-name').textContent, '对话栏');
    h.key(h.input(), 'Enter');
    assert.equal(h.doc.getElementById('wbChat').hidden, true);
  });

  test('置灰的不点，说为什么；面板不关', () => {
    const h = harness();
    h.ctrlK();
    h.type('>保存');
    const before = h.ui.sent.length;
    h.key(h.input(), 'Enter');
    assert.ok(h.panel(), '面板还开着');
    assert.equal(h.ui.sent.slice(before).some((m) => m.type === 'saveFile'), false);
    assert.match(h.toasts.at(-1) ?? '', /「保存」现在用不了/);
  });
});
