/**
 * 独立版的 WebSocket 桥（`bridge/socket.ts`）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 断了、重连上了各说一声（`nf-connection`），「连上了」等攒着的消息都发完再说 | 编辑器据此重发没等到回执的保存，说早了会跑到断开期间排队的那几条前面 |
 * | 一直连不上时「断了」只说一次 | 每失败一次说一遍的话，断开之后才点的保存（在 outbox 里排着）会被当成断线前的再发一份 |
 * | 连着几次没连上就问一声：401 换成「登录已失效」与「重新登录」；问不着、不是 401 照旧「正在重连」 | 握手被拒时浏览器不给状态码，从前会一直写「正在重连」 |
 * | 隔一会儿问一声后端，没有回音就丢开重连；有任何消息回来就算活着；还在往外发就再等 | 换了网络之后连接看着还开着，发出去的都没人收 |
 * | 网络恢复、页面重新可见：断着就马上连，连着就马上问一声 | 手机亮屏之后不该再干等 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mount, JSDOM_SKIP, MEDIA } = require('../../helpers/dom');

function setup() {
  const ui = mount({ body: 'standalone', scripts: [], url: 'http://localhost/?project=x', shims: ['fakeTimers'] });
  delete ui.window.acquireVsCodeApi;
  const sockets = [];
  const log = [];
  class FakeSocket {
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      this.bufferedAmount = 0;
      sockets.push(this);
    }
    /** 照浏览器的样子：刚发的先算在 `bufferedAmount` 里，交给系统之后才减掉。 */
    send(text) {
      log.push(JSON.parse(text).type);
      this.bufferedAmount += text.length;
      ui.window.setTimeout(() => {
        this.bufferedAmount = Math.max(0, this.bufferedAmount - text.length);
      }, 0);
    }
    close() {
      this.closed = true;
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    drop() {
      this.readyState = 3;
      this.onclose();
    }
    receive(msg) {
      this.onmessage({ data: JSON.stringify(msg) });
    }
  }
  ui.window.WebSocket = FakeSocket;
  ui.window.addEventListener('nf-connection', (e) => log.push(e.detail.state));
  const probes = [];
  let answer = () => Promise.reject(new Error('没有网络'));
  ui.window.fetch = (url) => {
    probes.push(url);
    return answer();
  };
  ui.window.eval(fs.readFileSync(path.join(MEDIA, 'bridge.js'), 'utf8'));
  const tick = (ms) => ui.window.__clock.tick(ms);
  return {
    ui,
    sockets,
    log,
    probes,
    tick,
    api: ui.window.acquireVsCodeApi(),
    last: () => sockets[sockets.length - 1],
    /** 之后问「登录还在不在」回什么。不给就是问不着。 */
    answerWith(status) {
      answer = status === undefined ? () => Promise.reject(new Error('没有网络')) : () => Promise.resolve({ status });
    },
    /** 连着 n 次没连上。 */
    async fail(n) {
      for (let i = 0; i < n; i++) {
        const before = sockets.length;
        for (let k = 0; k < 60 && sockets.length === before; k++) tick(500);
        assert.equal(sockets.length, before + 1, '没有再试');
        sockets[before].drop();
        await new Promise((r) => setImmediate(r));
      }
    },
    banner() {
      const node = ui.doc.querySelector('.wb-offline');
      return node && node.style.display !== 'none' ? node.textContent : '';
    },
    visible() {
      Object.defineProperty(ui.doc, 'visibilityState', { value: 'visible', configurable: true });
      ui.doc.dispatchEvent(new ui.window.Event('visibilitychange'));
    },
  };
}

describe('断线与重连', { skip: JSDOM_SKIP }, () => {
  test('首次连接不说；断了说 lost；重连上、发完攒着的再说 restored', () => {
    const { sockets, log, api, tick } = setup();
    api.postMessage({ type: 'ready' });
    sockets[0].open();
    assert.deepEqual(log, ['ready']);
    sockets[0].drop();
    api.postMessage({ type: 'saveFile' });
    tick(5000);
    sockets[1].open();
    assert.deepEqual(log, ['ready', 'lost', 'saveFile', 'ready', 'restored']);
  });

  test('一直连不上：lost 只说一次', async () => {
    const s = setup();
    s.sockets[0].open();
    s.sockets[0].drop();
    await s.fail(4);
    assert.deepEqual(s.log, ['lost']);
  });
});

describe('登录失效', { skip: JSDOM_SKIP }, () => {
  test('连着几次没连上就问一声，401：说登录失效、给「重新登录」；别处登录好了自己连回来', async () => {
    const s = setup();
    s.sockets[0].open();
    s.answerWith(401);
    s.sockets[0].drop();
    assert.match(s.banner(), /正在重连/);
    assert.equal(s.probes.length, 0, '断一下就回来的不必问');
    await s.fail(3);
    assert.ok(s.probes.length > 0 && s.probes.every((u) => u === '/ws'), s.probes.join());
    assert.match(s.banner(), /登录已失效/);
    assert.doesNotMatch(s.banner(), /正在重连/);
    assert.equal(s.ui.doc.querySelector('.wb-offline button').textContent, '重新登录');

    const tried = s.sockets.length;
    s.visible();
    assert.equal(s.sockets.length, tried + 1, '在别的标签登录完切回来，应该马上连');
    s.last().open();
    assert.equal(s.banner(), '');
    s.answerWith(undefined);
    s.last().drop();
    assert.match(s.banner(), /正在重连/, '上一次的「登录已失效」不能留到这一次');
  });

  test('问不着、或者不是 401：照旧「正在重连」', async () => {
    for (const status of [undefined, 400, 502]) {
      const s = setup();
      s.sockets[0].open();
      s.answerWith(status);
      s.sockets[0].drop();
      await s.fail(4);
      assert.ok(s.probes.length > 0);
      assert.match(s.banner(), /正在重连/, String(status));
      assert.equal(s.ui.doc.querySelector('.wb-offline button'), null);
    }
  });
});

describe('假连接', { skip: JSDOM_SKIP }, () => {
  test('有回音：一直用这一条，回音不往页面里派', () => {
    const s = setup();
    const seen = [];
    s.ui.window.addEventListener('message', (e) => seen.push(e.data.type));
    s.sockets[0].open();
    for (let i = 0; i < 10; i++) {
      s.tick(30_000);
      s.sockets[0].receive({ type: 'pong' });
    }
    assert.equal(s.log.filter((t) => t === 'ping').length, 10);
    assert.equal(s.sockets.length, 1);
    assert.deepEqual(seen, []);
  });

  test('没有回音：丢开它重连，断线与重连照样各说一声', () => {
    const s = setup();
    s.sockets[0].open();
    s.tick(60_000);
    assert.equal(s.sockets[0].closed, true);
    assert.equal(s.sockets.length, 2);
    assert.match(s.banner(), /正在重连/);
    s.sockets[1].open();
    assert.deepEqual(s.log.filter((t) => t !== 'ping'), ['lost', 'ready', 'restored']);
    s.sockets[0].drop();
    assert.equal(s.banner(), '', '旧的那条过后才报断开，不能算到新的头上');
  });

  test('回来的是别的消息：也算活着', () => {
    const s = setup();
    s.sockets[0].open();
    s.tick(30_000);
    s.sockets[0].receive({ type: 'toast', message: '好了', level: 'info' });
    s.tick(29_000);
    assert.equal(s.sockets.length, 1);
  });

  test('弱网上一大章还在往外发：接着等；发不动了才丢开', () => {
    const s = setup();
    s.sockets[0].open();
    s.sockets[0].bufferedAmount = 90_000;
    s.tick(30_000);
    for (let left = 80_000; left > 0; left -= 20_000) {
      s.sockets[0].bufferedAmount = left;
      s.tick(15_000);
      assert.equal(s.sockets.length, 1, `还剩 ${left} 就丢开了`);
    }
    s.tick(20_000);
    assert.equal(s.sockets.length, 2);
  });
});

describe('网络恢复、页面重新可见', { skip: JSDOM_SKIP }, () => {
  test('断着：不等下一次重试，马上连；只连一条', () => {
    for (const how of ['online', 'visible']) {
      const s = setup();
      s.sockets[0].open();
      s.sockets[0].drop();
      const wake = () => (how === 'online' ? s.ui.window.dispatchEvent(new s.ui.window.Event('online')) : s.visible());
      wake();
      wake();
      assert.equal(s.sockets.length, 2, how);
      s.tick(5000);
      assert.equal(s.sockets.length, 2, '原来排着的那次重试要取消');
    }
  });

  test('看着还连着：马上问一声，没有回音就重连', () => {
    const s = setup();
    s.sockets[0].open();
    s.visible();
    assert.deepEqual(s.log, ['ping']);
    s.tick(20_000);
    assert.equal(s.sockets.length, 2);
  });
});

describe('候选稿操作禁止离线排队', { skip: JSDOM_SKIP }, () => {
  test('断线期间发出的 applyCandidate / discardCandidate 不进 outbox，重连后不补发', () => {
    const s = setup();
    s.sockets[0].open();
    s.sockets[0].drop();
    s.api.postMessage({
      type: 'applyCandidate',
      requestId: 'req-a1',
      id: 'abc123',
      version: 2,
      baseHash: 'basehash',
      expectedTextHash: 'texthash',
    });
    s.api.postMessage({
      type: 'discardCandidate',
      requestId: 'req-d1',
      id: 'abc123',
      version: 2,
    });
    s.api.postMessage({ type: 'requestCandidateIndex', requestId: 'req-i1' });
    s.tick(1500);
    s.sockets[1].open();
    assert.equal(s.log.includes('applyCandidate'), false, 'applyCandidate 禁止离线排队');
    assert.equal(s.log.includes('discardCandidate'), false, 'discardCandidate 禁止离线排队');
    assert.equal(s.log.includes('requestCandidateIndex'), true, '只读刷新消息可照常发出');
  });
});
