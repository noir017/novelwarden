/**
 * 工程、连接、保存与候选稿范围状态入口与弹窗（jsdom 模拟）。
 *
 * 覆盖：
 * - 同名不同工程（不同根路径辨认）；
 * - 同服务双窗口（同一远程地址 + 同一工程路径 + 同一候选稿索引）；
 * - Android 本机 vs 远程（经 NovelForgeShell.serverMode()，严禁暴露 token）；
 * - 断线 / 重连与未收到回执前绝不标「已保存」；
 * - 前后台切回刷新；
 * - 旧服务未提供 candidateIndex 时标「未知」，不误报为无候选稿；
 * - 手机「更多」页入口；
 * - 只读展示，不自动切换服务、不自动复制稿件。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP } = require('../../helpers/dom');

const flush = () => new Promise((r) => setTimeout(r, 0));

function mountStandalone(opts = {}) {
  const ui = mount({
    body: 'standalone',
    scripts: ['view.js', 'editor.js'],
    shims: ['clipboard', 'scrollIntoView', ...(opts.narrow ? ['narrow'] : [])],
    url: opts.url || 'http://127.0.0.1:3456/?project=%2Fbooks%2Flocal%2Fbook-a&token=super-secret-token-xyz',
    ...opts.mountOpts,
  });
  if (opts.shellMode !== undefined) {
    ui.window.NovelForgeShell = { serverMode: () => opts.shellMode };
  }
  return ui;
}

function setConnection(ui, phase) {
  const detail = { phase, updatedAt: Date.now() };
  ui.window.__nfConnection = detail;
  ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection-status', { detail }));
}

function rowText(ui, key) {
  const row = ui.doc.querySelector(`#wsStatusModal .ws-status-row[data-key="${key}"]`);
  return row ? row.textContent : '';
}

function rowVal(ui, key) {
  const val = ui.doc.querySelector(`#wsStatusModal .ws-status-row[data-key="${key}"] .ws-status-val`);
  return val ? val.textContent : '';
}

describe('工程与连接状态（C2，jsdom 模拟）', { skip: JSDOM_SKIP }, () => {
  test('同名不同工程：两个窗口清楚区分完整根路径，且绝不暴露 URL 中的 token', () => {
    const winA = mountStandalone({
      url: 'http://127.0.0.1:3456/?project=%2Fbooks%2Fa%2Fqingyun&token=secret-token-aaa',
    });
    const winB = mountStandalone({
      url: 'http://127.0.0.1:3456/?project=%2Fbooks%2Fb%2Fqingyun&token=secret-token-bbb',
    });

    setConnection(winA, 'connected');
    setConnection(winB, 'connected');
    winA.post({
      type: 'workspaces',
      currentId: '/books/a/qingyun',
      items: [{ id: '/books/a/qingyun', root: '/books/a/qingyun', name: '青云剑录' }],
      recents: [],
    });
    winB.post({
      type: 'workspaces',
      currentId: '/books/b/qingyun',
      items: [{ id: '/books/b/qingyun', root: '/books/b/qingyun', name: '青云剑录' }],
      recents: [],
    });

    winA.clickEl(winA.doc.getElementById('wbEnvStatus'));
    winB.clickEl(winB.doc.getElementById('wbEnvStatus'));

    assert.ok(rowText(winA, 'project').includes('/books/a/qingyun'));
    assert.ok(rowText(winB, 'project').includes('/books/b/qingyun'));
    assert.ok(!winA.doc.getElementById('wsStatusModal').textContent.includes('secret-token-aaa'));
    assert.ok(!winA.doc.getElementById('wbEnvStatus').title.includes('secret-token-aaa'));
    assert.ok(!winB.doc.getElementById('wsStatusModal').textContent.includes('secret-token-bbb'));
  });

  test('同服务双窗口：显示同一远程脱敏来源、同一工程路径与待审候选稿数，且不自动切服/复制', () => {
    const url = 'https://novel.example.com:8443/?project=%2Fsrv%2Fbooks%2Fqingyun&token=tok_remote_999';
    const w1 = mountStandalone({ url });
    const w2 = mountStandalone({ url });

    for (const w of [w1, w2]) {
      setConnection(w, 'connected');
      w.post({
        type: 'workspaces',
        currentId: '/srv/books/qingyun',
        items: [{ id: '/srv/books/qingyun', root: '/srv/books/qingyun', name: '青云剑录' }],
        recents: [],
      });
      w.post({
        type: 'candidateIndex',
        seq: 1,
        index: {
          initialized: true,
          openCount: 2,
          items: [],
          ambiguous: [],
          damaged: [],
          countsByChapterPath: {},
          countsByPlotPath: {},
        },
      });
      w.sent.length = 0;
      w.clickEl(w.doc.getElementById('wbEnvStatus'));
    }

    for (const w of [w1, w2]) {
      assert.equal(w.doc.getElementById('wbEnvStatusText').textContent, '远程 · 已连接');
      assert.ok(rowText(w, 'endpoint').includes('https://novel.example.com:8443'));
      assert.ok(!rowText(w, 'endpoint').includes('tok_remote_999'));
      assert.ok(rowText(w, 'project').includes('/srv/books/qingyun'));
      assert.ok(rowText(w, 'candidate').includes('2 份待审'));
      assert.ok(rowText(w, 'candidate').includes('.novelwarden/candidates/'));
      // 只读弹窗：打开与关闭不触发任何切换服务或写盘消息
      assert.equal(w.sent.length, 0);
    }
  });

  test('Android 本机 vs 远程：经 NovelForgeShell.serverMode 区分，即使远程走 127.0.0.1 端口转发', () => {
    const localUi = mountStandalone({
      url: 'http://127.0.0.1:43210/?token=android_local_secret',
      shellMode: 'local',
    });
    const remoteUi = mountStandalone({
      url: 'http://127.0.0.1:43211/?token=android_remote_secret',
      shellMode: 'remote',
    });

    setConnection(localUi, 'connected');
    setConnection(remoteUi, 'connected');
    localUi.clickEl(localUi.doc.getElementById('wbEnvStatus'));
    remoteUi.clickEl(remoteUi.doc.getElementById('wbEnvStatus'));

    assert.equal(localUi.doc.getElementById('wbEnvStatusText').textContent, '本机 · 已连接');
    assert.equal(remoteUi.doc.getElementById('wbEnvStatusText').textContent, '远程 · 已连接');
    assert.ok(rowText(localUi, 'endpoint').includes('Android 本机内置服务'));
    assert.ok(rowText(remoteUi, 'endpoint').includes('Android 远程连接'));
    assert.ok(!localUi.doc.getElementById('wsStatusModal').textContent.includes('android_local_secret'));
    assert.ok(!remoteUi.doc.getElementById('wsStatusModal').textContent.includes('android_remote_secret'));
  });

  test('断线 / 重连与保存未回执：收到 editorSaved 前绝不显示已保存，断线即刻标「已断线，等待回执」', () => {
    const ui = mountStandalone();
    setConnection(ui, 'connected');
    ui.post({
      type: 'workspaces',
      currentId: '/books/local/book-a',
      items: [{ id: '/books/local/book-a', root: '/books/local/book-a', name: '青云剑录' }],
      recents: [],
    });
    ui.post({
      type: 'editorOpen',
      pane: 'main',
      file: { path: 'chapters/001.txt', name: '001.txt', text: '旧正文', hash: 'h1', kind: 'chapter' },
    });

    // 修改正文 -> 未保存
    const area = ui.doc.querySelector('#wbEditor textarea');
    area.value = '新正文内容';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    ui.clickEl(ui.doc.getElementById('wbEnvStatus'));
    assert.ok(rowText(ui, 'save').includes('1 份有未保存修改'));
    assert.ok(!rowVal(ui, 'save').includes('已保存'));

    // 点击保存发出 saveFile，不回执 -> 保存中，等待回执，绝不是已保存
    ui.sent.length = 0;
    ui.clickEl(ui.doc.getElementById('edSaveBtn'));
    const saveReq = ui.last('saveFile');
    assert.ok(saveReq);
    assert.equal(ui.doc.getElementById('edStatusSave').textContent, '保存中…');
    assert.ok(rowText(ui, 'save').includes('等待回执'));
    assert.ok(!rowVal(ui, 'save').includes('已保存'));

    // 断线 -> 立即显示已断线等待回执
    setConnection(ui, 'reconnecting');
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'lost' } }));
    assert.equal(ui.doc.getElementById('edStatusSave').textContent, '已断线，等待回执');
    assert.ok(rowText(ui, 'connection').includes('已断开'));
    assert.ok(rowText(ui, 'save').includes('已断线'));
    assert.ok(!rowVal(ui, 'save').includes('已保存'));

    // 重连 + 前台切回 -> 重发 saveFile，收到回执前仍不能标已保存
    setConnection(ui, 'connected');
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-connection', { detail: { state: 'restored' } }));
    ui.window.dispatchEvent(new ui.window.Event('focus'));
    assert.ok(rowText(ui, 'connection').includes('已连接'));
    assert.ok(!rowVal(ui, 'save').includes('已保存'));

    // 服务端回执到达 -> 才显示已保存
    const resent = ui.last('saveFile');
    ui.post({
      type: 'editorSaved',
      requestId: resent.requestId,
      file: { path: 'chapters/001.txt', name: '001.txt', text: '新正文内容', hash: 'h2', kind: 'chapter' },
    });
    assert.ok(ui.doc.getElementById('edStatusSave').textContent.startsWith('已保存'));
    assert.ok(rowVal(ui, 'save').includes('已保存'));
  });

  test('旧服务未下发 candidateIndex 时显示未知而非无候选稿；Git 同步明确说明不同步候选稿', () => {
    const ui = mountStandalone();
    setConnection(ui, 'connected');
    ui.post({
      type: 'workspaces',
      currentId: '/books/local/book-a',
      items: [{ id: '/books/local/book-a', root: '/books/local/book-a', name: '青云剑录' }],
      recents: [],
    });
    ui.post({
      type: 'gitSync',
      status: { enabled: true, phase: 'synced', label: '已同步' },
    });
    ui.clickEl(ui.doc.getElementById('wbEnvStatus'));

    const cand = rowText(ui, 'candidate');
    assert.ok(cand.includes('未知（当前服务未提供候选稿索引）'), cand);
    assert.ok(!cand.includes('0 份'), cand);
    assert.ok(rowText(ui, 'gitSync').includes('不会同步候选稿'));
  });

  test('手机「更多」页展示「工程与连接」行并可打开同一状态弹窗，按 Esc 关闭', async () => {
    const ui = mountStandalone({ narrow: true });
    setConnection(ui, 'connected');
    ui.post({
      type: 'workspaces',
      currentId: '/books/local/book-a',
      items: [{ id: '/books/local/book-a', root: '/books/local/book-a', name: '青云剑录' }],
      recents: [],
    });
    ui.clickEl(ui.doc.querySelector('#tabbar .tab[data-nav="more"]'));
    await flush();

    const rows = [...ui.doc.querySelectorAll('#wbMorePage .wb-more-row')];
    const row = rows.find((r) => r.querySelector('.wb-more-label')?.textContent === '工程与连接');
    assert.ok(row, '手机「更多」页应包含「工程与连接」行');
    assert.equal(row.querySelector('.wb-more-detail')?.textContent, '本机 · 已连接');

    ui.clickEl(row);
    const modal = ui.doc.getElementById('wsStatusModal');
    assert.ok(modal && !modal.classList.contains('hidden'));

    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(modal.classList.contains('hidden'));
  });
});
