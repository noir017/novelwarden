/**
 * 与后端的 WebSocket 连接，外加断线重连与那条提示条。
 *
 * 对外只暴露一个 `send`：连接没就绪时先攒着，连上再一次性发出去——
 * 页面加载后第一条消息（view.js 的 `ready`）几乎必然早于握手完成，
 * 丢掉它整个界面就是空的。
 */
import { el } from '../dom';

export interface Socket {
  send(message: unknown): void;
}

/** 重连间隔。够短到用户几乎察觉不到，又不至于把服务打满。 */
const RETRY_DELAY_MS = 1500;

export function connect(): Socket {
  let ws: WebSocket | undefined;
  /** 连接未就绪时暂存的消息。 */
  const outbox: unknown[] = [];
  const banner = offlineBanner();
  /** 第一次 onopen 之后置 true：之后的 onopen 都算断线重连，不会再有 view.js 发的 ready。 */
  let hasOpened = false;

  const open = () => {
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
    ws = new WebSocket(`${proto}://${location.host}/ws?${params.toString()}`);

    ws.onopen = () => {
      banner.hide();
      const socket = ws;
      if (!socket) {
        return;
      }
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

    ws.onmessage = (event: MessageEvent<string>) => {
      // 前端各处都用 window.addEventListener('message', e => e.data) 收消息，
      // 派一个 MessageEvent 与 webview 的行为完全一致。
      window.dispatchEvent(new MessageEvent('message', { data: JSON.parse(event.data) }));
    };

    ws.onclose = () => {
      banner.show();
      announce('lost');
      setTimeout(open, RETRY_DELAY_MS);
    };
  };

  open();

  return {
    send(message) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(message));
      } else {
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

/**
 * 断线提示条。惰性创建——正常连着的时候页面上不该有这个节点。
 * 样式走 standalone.css 的主题变量，不写死颜色。
 */
function offlineBanner() {
  let node: HTMLElement | undefined;
  return {
    show() {
      if (!node) {
        node = el(
          'div',
          'wb-offline',
          '与服务器的连接已断开，正在重连…（未保存的内容仍在页面里）'
        );
        document.body.appendChild(node);
      }
      node.style.display = '';
    },
    hide() {
      if (node) {
        node.style.display = 'none';
      }
    },
  };
}
