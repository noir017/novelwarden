/**
 * 独立版的 WebSocket 桥（`bridge/socket.ts`）：断了、重连上了各说一声（`nf-connection`），编辑器据此重发没等到回执的保存。
 * 「连上了」要等攒着的消息都发完再说——不然重发的保存会跑到断开期间排队的那几条前面。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mount, JSDOM_SKIP, MEDIA } = require('../../helpers/dom');

describe('断线与重连', { skip: JSDOM_SKIP }, () => {
  test('首次连接不说；断了说 lost；重连上、发完攒着的再说 restored', () => {
    const ui = mount({ body: 'standalone', scripts: [], url: 'http://localhost/?project=x', shims: ['fakeTimers'] });
    delete ui.window.acquireVsCodeApi;
    const sockets = [];
    const log = [];
    class FakeSocket {
      static OPEN = 1;
      constructor() {
        this.readyState = 0;
        sockets.push(this);
      }
      send(text) {
        log.push(JSON.parse(text).type);
      }
      open() {
        this.readyState = 1;
        this.onopen();
      }
      drop() {
        this.readyState = 3;
        this.onclose();
      }
    }
    ui.window.WebSocket = FakeSocket;
    ui.window.addEventListener('nf-connection', (e) => log.push(e.detail.state));
    ui.window.eval(fs.readFileSync(path.join(MEDIA, 'bridge.js'), 'utf8'));
    const api = ui.window.acquireVsCodeApi();
    api.postMessage({ type: 'ready' });
    sockets[0].open();
    assert.deepEqual(log, ['ready']);
    sockets[0].drop();
    api.postMessage({ type: 'saveFile' });
    ui.window.__clock.tick(5000);
    sockets[1].open();
    assert.deepEqual(log, ['ready', 'lost', 'saveFile', 'ready', 'restored']);
  });
});
