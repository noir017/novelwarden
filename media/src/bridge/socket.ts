/**
 * 与后端的 WebSocket 连接，外加断线重连、心跳与那条提示条。
 *
 * 对外只暴露一个 `send`：连接没就绪时先攒着，连上再一次性发出去——
 * 页面加载后第一条消息（view.js 的 `ready`）几乎必然早于握手完成，
 * 丢掉它整个界面就是空的。
 */
import { el } from '../dom';
import type { ConnectionPhase } from '../globals';

export interface Socket {
  send(message: unknown): void;
}

/** 重连间隔。够短到用户几乎察觉不到，又不至于把服务打满。 */
const RETRY_DELAY_MS = 1500;
/** 登录已经失效时的重连间隔：要等作者去登录，没必要一直敲。切回这个页面时照样马上试。 */
const LOGIN_RETRY_DELAY_MS = 15_000;
/** 连着没连上几次，问一声是不是登录失效了。 */
const PROBE_EVERY = 3;
/** 隔多久问一声后端还在不在。 */
const HEARTBEAT_MS = 30_000;
/** 问完这么久一条消息都没回来，就当这条连接已经死了。放宽到弱网上收一份大的工程状态也够。 */
const PONG_TIMEOUT_MS = 15_000;

export function connect(): Socket {
  let ws: WebSocket | undefined;
  /** 连接未就绪时暂存的消息。 */
  const outbox: unknown[] = [];
  const banner = offlineBanner();
  /** 第一次 onopen 之后置 true：之后的 onopen 都算断线重连，不会再有 view.js 发的 ready。 */
  let hasOpened = false;
  /** 现在这条握手成功了。 */
  let online = false;
  /** 连着几次没连上（断开那一下算第一次）。 */
  let failures = 0;
  let loginExpired = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** 问了还没有回音。 */
  let pongTimer: ReturnType<typeof setTimeout> | undefined;

  const publishStatus = (phase: ConnectionPhase) => {
    const detail = { phase, updatedAt: Date.now() };
    window.__nfConnection = detail;
    window.dispatchEvent(new CustomEvent('nf-connection-status', { detail }));
  };

  const open = () => {
    clearTimeout(retryTimer);
    if (!online && !loginExpired && !hasOpened) {
      publishStatus('connecting');
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    // 窗口开的是哪个工程：网址上的 `?project=` 原样带进握手。每次重连现读，网址跟着工程换过之后连回新的那个。
    const project = new URLSearchParams(location.search).get('project');
    const params = new URLSearchParams();
    if (project) {
      params.set('project', project);
    }
    // 告诉后端「先只绑定工程、别急着推全量」，等这边真正 ready 了再推——
    // 否则 connect() 落地一次、view.js 的 ready 到了又推一次，首屏整份状态发两遍。
    params.set('deferReady', '1');
    const socket = new WebSocket(`${proto}://${location.host}/ws?${params.toString()}`);
    ws = socket;

    socket.onopen = () => {
      online = true;
      failures = 0;
      loginExpired = false;
      banner.hide();
      publishStatus('connected');
      const pending = outbox.splice(0);
      // 首次连接：view.js 加载时发的 ready 这会儿几乎必然已经躺在 outbox 里，原样 flush 即可。
      // 断线重连：view.js 不会再发第二次 ready（它只在页面加载时发一次），这里补发一条——
      // 否则后端带着 deferReady=1 连上后会一直等不到 ready，重连完界面卡在空状态。
      if (hasOpened && !pending.some(isReadyMessage)) {
        pending.push({ type: 'ready' });
      }
      const again = hasOpened;
      hasOpened = true;
      for (const msg of pending) {
        socket.send(JSON.stringify(msg));
      }
      // 攒着的先发完再说：断开之前发出去、没等到回音的，由发的那一方自己重发（保存、恢复标签）。
      if (again) {
        announce('restored');
      }
    };

    socket.onmessage = (event: MessageEvent<string>) => {
      // 不管来的是什么，来了就说明还通着。
      clearTimeout(pongTimer);
      pongTimer = undefined;
      const data = JSON.parse(event.data) as { type?: unknown };
      if (data.type === 'pong') {
        return;
      }
      // 前端各处都用 window.addEventListener('message', e => e.data) 收消息，
      // 派一个 MessageEvent 与 webview 的行为完全一致。
      window.dispatchEvent(new MessageEvent('message', { data }));
    };

    socket.onclose = () => lost(socket);
  };

  /** 这一条没了（断开、没连上、没有回音）：隔一会儿再连。已经换了新的一条，旧的才报断开的不理。 */
  const lost = (socket: WebSocket) => {
    if (ws !== socket) {
      return;
    }
    ws = undefined;
    clearTimeout(pongTimer);
    pongTimer = undefined;
    banner.show(loginExpired);
    publishStatus(loginExpired ? 'loginExpired' : 'reconnecting');
    // 只在真的从连着变成断开时说：之后每失败一次再说一遍的话，断开期间排在 outbox 里的保存会被当成断线前的，多发一份。
    if (online) {
      online = false;
      announce('lost');
    }
    retryTimer = setTimeout(open, loginExpired ? LOGIN_RETRY_DELAY_MS : RETRY_DELAY_MS);
    failures++;
    if (failures % PROBE_EVERY === 0) {
      void probeLogin();
    }
  };

  /** 握手被拒时浏览器不给状态码，另发一个普通请求到同一个地址问：401 就是登录失效了。问不着（断网、服务没起来）维持原来的说法。 */
  const probeLogin = async () => {
    const res = await fetch('/ws', { cache: 'no-store' }).catch(() => undefined);
    if (res && !online) {
      loginExpired = res.status === 401;
      banner.show(loginExpired);
      publishStatus(loginExpired ? 'loginExpired' : 'reconnecting');
    }
  };

  /** 问一声还通不通。换了网络、睡了一觉之后，连接常常看着还开着，发出去的却没人收，浏览器要过很久才报断开。 */
  const ping = () => {
    if (ws?.readyState === WebSocket.OPEN && pongTimer === undefined) {
      // 先记下前面还压着多少：发完再读会把这一声自己也算进去，每次都像是「还在往外发」。
      const buffered = ws.bufferedAmount;
      ws.send(JSON.stringify({ type: 'ping' }));
      awaitPong(ws, buffered);
    }
  };

  const awaitPong = (socket: WebSocket, buffered: number) => {
    pongTimer = setTimeout(() => {
      // 弱网上存一大章：前面的还在一点点往外发，这一声排在后头，再等一轮。
      if (socket.bufferedAmount < buffered) {
        awaitPong(socket, socket.bufferedAmount);
        return;
      }
      socket.close();
      lost(socket);
    }, PONG_TIMEOUT_MS);
  };

  /** 网络恢复、页面重新可见：断着就不等下一次重试了，看着还连着就马上问一声。正在握手的由它去。 */
  const wake = () => {
    if (ws) {
      ping();
    } else {
      open();
    }
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      wake();
    }
  });
  setInterval(ping, HEARTBEAT_MS);

  open();

  return {
    send(message) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      } else if (!isNoOfflineQueueMessage(message)) {
        outbox.push(message);
      }
    },
  };
}

function announce(state: 'lost' | 'restored'): void {
  window.dispatchEvent(new CustomEvent('nf-connection', { detail: { state } }));
}

/** 消息是不是 `{ type: 'ready' }`；outbox 里的消息未经类型收窄，这里只认形状。 */
function isReadyMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === 'ready';
}

/** 候选稿采纳/放弃禁止离线排队：断线时绝不暂存到 outbox 等重连自动补发。 */
function isNoOfflineQueueMessage(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) {
    return false;
  }
  const type = (message as { type?: unknown }).type;
  return type === 'applyCandidate' || type === 'discardCandidate';
}

/**
 * 断线提示条。惰性创建——正常连着的时候页面上不该有这个节点。
 * 样式走 standalone.css 的主题变量，不写死颜色。
 */
function offlineBanner() {
  let node: HTMLElement | undefined;
  let shown: boolean | undefined;
  return {
    show(loginExpired: boolean) {
      if (!node) {
        node = el('div', 'wb-offline');
        document.body.appendChild(node);
      }
      node.style.display = '';
      // 每次重试都会进来：说法没变就别重画，免得把正要点的按钮换掉。
      if (shown === loginExpired) {
        return;
      }
      shown = loginExpired;
      if (!loginExpired) {
        node.textContent = '与服务器的连接已断开，正在重连…（未保存的内容仍在页面里）';
        return;
      }
      node.textContent = '登录已失效，请重新登录。没保存的正文有本地备份，登录回来还在。';
      // 刷新就是登录页，交完令牌跳回这个地址。
      const login = el('button', undefined, '重新登录');
      login.type = 'button';
      login.addEventListener('click', () => location.reload());
      node.appendChild(login);
    },
    hide() {
      if (node) {
        node.style.display = 'none';
      }
    },
  };
}
