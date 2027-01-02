/**
 * 操作记录的前端那一半（独立版，缺省关）：看作者怎么点、点了有没有反应，一批批送给服务端。协议见
 * `core/protocol/usage.ts`，开关在设置页「通用」（`view/usageTrace.ts`），分析用 `scripts/usage-report.js`。
 *
 * - 打包在 `bridge.js` 里：只有独立版加载它，又比别的产物都早。监听全挂在 window 的捕获阶段，页面里谁
 *   `stopPropagation()` 都拦不住，各模块不用为它加一行。
 * - **关着时一个监听都不挂**：服务端推来 `usage` 说开了才装，说关了全部摘掉。
 * - 只看不动：不拦默认行为；任何一处出错都不该影响作者正做的事（{@link guard}）。
 * - 只记事实，「连点」「白点」「来回切」这些判断都在分析脚本里：口径改了不用重新收集。
 */
import type { UsageEvent, UsageStatus } from '../protocol';
import { SHORTCUTS, keyName, matchesShortcut } from '../editor/shortcuts';
import { phoneScreen, tabletScreen } from '../narrow';
import { LAYERS } from '../view/layers';
import { controlAt, indexOf, isTextField, labelOf, nameOf, regionOf } from './names';

/** 点下去等这么久，界面一点变化都没有就算没反应。 */
const REACT_MS = 1500;
/** 弹层开、收看一眼的间隔：等这一下的处理跑完。 */
const LOOK_MS = 120;
const FLUSH_MS = 5000;
const FLUSH_AT = 50;
/** 断线时最多攒这么多，再多丢最早的。 */
const KEEP = 1000;
/** 手指点空时往外找控件的距离。 */
const NEAR_PX = [12, 24];
const TRACKED_LAYERS = `${LAYERS}, .ed-find`;
/** 页面自己定时发、一加载就发的，不是作者的动作。 */
const BACKGROUND = /^(?:ping|ready|visibleTabs|windowFocus|checkEditorFiles|listDir|request|usage|exportUsage|clearUsage|setUsageTrace)/;

type Draft = Omit<UsageEvent, 't' | 's'> & { t?: number };

export interface UsageTracer {
  /** 页面发给后端的每一条消息都从这里过一下。 */
  sent(message: unknown): void;
}

export interface UsageDeps {
  /** 送一批出去；现在送不了（断线）返回 false，留着下次再送。 */
  send(events: UsageEvent[]): boolean;
  /** 是不是作者自己点的：代码里 `.click()` 出来的不算。测试里的事件都是合成的，换掉它。 */
  byUser?: (e: Event) => boolean;
}

export function installUsage(deps: UsageDeps): UsageTracer {
  let active: ReturnType<typeof startTracing> | undefined;
  window.addEventListener('message', (e: MessageEvent<{ type?: string; status?: UsageStatus } | null>) => {
    if (e.data?.type !== 'usage') {
      return;
    }
    if (!e.data.status?.enabled) {
      active?.stop();
      active = undefined;
    } else if (!active) {
      active = startTracing(deps);
    }
  });
  return { sent: (message) => active?.sent(message) };
}

/** 记录坏了不能带崩页面。 */
function guard<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch {
      // 少记一条。
    }
  };
}

interface OpenLayer {
  since: number;
  acts: number;
  typed: boolean;
  label?: string;
  at: string;
}

function startTracing(deps: UsageDeps) {
  const byUser = deps.byUser ?? ((e: Event) => e.isTrusted);
  const session = Math.random().toString(36).slice(2, 10);
  const off = new AbortController();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let buffer: UsageEvent[] = [];

  const later = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.delete(id);
      guard(fn)();
    }, ms);
    timers.add(id);
  };
  const on = <E extends Event>(type: string, fn: (e: E) => void, target: EventTarget = window) =>
    target.addEventListener(type, guard(fn) as EventListener, { capture: true, passive: true, signal: off.signal });

  const flush = () => {
    if (buffer.length > 0 && deps.send(buffer)) {
      buffer = [];
    }
  };
  const push = (event: Draft) => {
    buffer.push({ ...event, t: event.t ?? Date.now(), s: session });
    buffer = buffer.slice(-KEEP);
    if (buffer.length >= FLUSH_AT) {
      flush();
    }
  };

  // ---------------------------------------------------------------- 点击与反应

  /** 正等着看有没有反应的那一下。同时只等一下：又点了就把前一下先结了。 */
  let waiting: { event: Draft; settle(reacted: boolean): void } | undefined;

  const watchReaction = (event: Draft) => {
    const t0 = performance.now();
    const stop = new AbortController();
    const settle = (reacted: boolean) => {
      if (waiting?.event !== event) {
        return;
      }
      waiting = undefined;
      stop.abort();
      observer.disconnect();
      const ms = Math.round(performance.now() - t0);
      // 马上又点了一下、还没等满的说不准，不写 `r`。
      if (reacted || ms >= REACT_MS - 50) {
        event.r = reacted ? ms : -1;
      }
      push(event);
    };
    const observer = new MutationObserver(() => settle(true));
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    for (const type of ['scroll', 'input', 'change', 'blur']) {
      // `blur` 只认窗口自己的（开了新窗口、弹了系统对话框），控件失焦不算反应。
      window.addEventListener(type, (e) => (type !== 'blur' || e.target === window) && settle(true), {
        capture: true,
        signal: stop.signal,
      });
    }
    waiting = { event, settle };
    later(() => settle(false), REACT_MS);
  };

  const describe = (target: Element, ctl: boolean, node: Element): Draft => ({
    k: 'click',
    at: nameOf(node),
    label: ctl ? labelOf(node) : undefined,
    in: regionOf(node),
    n: indexOf(node),
    ctl: ctl || undefined,
    dis: target.closest(':disabled, [aria-disabled="true"]') ? true : undefined,
  });

  /** 手指点空了：旁边不远就有控件的话，多半是想点它。 */
  const controlNear = (x: number, y: number): string | undefined => {
    for (const d of NEAR_PX) {
      for (const [dx, dy] of [[0, -d], [0, d], [-d, 0], [d, 0]]) {
        const found = document.elementFromPoint?.(x + dx, y + dy);
        const at = found && controlAt(found);
        if (at?.ctl) {
          return nameOf(at.node);
        }
      }
    }
    return undefined;
  };

  let pointer = 'mouse';
  on<PointerEvent>('pointerdown', (e) => {
    if (!byUser(e)) {
      return;
    }
    pointer = e.pointerType || 'mouse';
    // 置灰的按钮不发 click，只能在按下时记。有的浏览器把按下报给它的上一层，所以按坐标再认一次。
    const target = document.elementFromPoint?.(e.clientX, e.clientY) ?? (e.target as Element);
    if (e.button === 0 && target.closest('button:disabled, input:disabled, select:disabled, textarea:disabled')) {
      const { node, ctl } = controlAt(target);
      push({ ...describe(target, ctl, node), via: pointer });
    }
  });

  on<MouseEvent>('click', (e) => {
    const target = e.target;
    if (!byUser(e) || !(target instanceof Element)) {
      return;
    }
    look();
    for (const [node, layer] of layers) {
      if (node.contains(target)) {
        layer.acts++;
      }
    }
    waiting?.settle(false);
    const { node, ctl } = controlAt(target);
    // 键盘按回车、空格触发的 click，`detail` 是 0。
    const via = e.detail === 0 ? 'key' : pointer;
    const event: Draft = { ...describe(target, ctl, node), t: Date.now(), via };
    if (via === 'touch' && ctl) {
      const box = node.getBoundingClientRect();
      event.w = Math.round(box.width);
      event.h = Math.round(box.height);
    } else if (via === 'touch') {
      event.near = controlNear(e.clientX, e.clientY);
    }
    if (isTextField(node) || !getSelection()?.isCollapsed) {
      push(event);
    } else {
      watchReaction(event);
    }
    later(look, LOOK_MS);
  });

  on<MouseEvent>('contextmenu', (e) => {
    if (byUser(e) && e.target instanceof Element) {
      const { node, ctl } = controlAt(e.target);
      push({ ...describe(e.target, ctl, node), k: 'menu', via: pointer });
      later(look, LOOK_MS);
    }
  });

  // ---------------------------------------------------------------- 快捷键

  on<KeyboardEvent>('keydown', (e) => {
    if (!byUser(e) || e.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'Enter' || e.key === 'Escape') {
      later(look, LOOK_MS);
    }
    if (e.key === 'Enter') {
      for (const [node, layer] of layers) {
        if (e.target instanceof Node && node.contains(e.target)) {
          layer.acts++;
        }
      }
    }
    // 只记快捷键：不带修饰键的字母、数字是在打字。Ctrl+Alt 一起按可能是 AltGr 打的字符，查得到才记。
    const isCommand = e.ctrlKey || e.metaKey || e.altKey || e.key === 'Escape' || /^F\d+$/.test(e.key);
    if (e.repeat || !isCommand || /^(?:Control|Shift|Alt|AltGraph|Meta|OS)$/.test(e.key)) {
      return;
    }
    const known = SHORTCUTS.find((s) => s.scope !== 'context' && matchesShortcut(e, s.id));
    if (known) {
      push({ k: 'key', at: known.id, in: regionOf(e.target as Element) });
    } else if (e.key === 'Escape') {
      push({ k: 'key', at: 'Escape' });
    } else if (!(e.ctrlKey && e.altKey) && !e.getModifierState('AltGraph')) {
      const key = keyName(e);
      const mods = [e.ctrlKey || e.metaKey ? 'Mod' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : ''].filter(Boolean);
      const shown = /^\w+$/.test(key) ? key.replace(/^[a-z]$/, (c) => c.toUpperCase()) : 'Symbol';
      push({ k: 'key', at: [...mods, shown].join('+'), unknown: true });
    }
    later(look, LOOK_MS);
  });

  // ---------------------------------------------------------------- 弹层与红色提示

  const layers = new Map<Element, OpenLayer>();
  let lastError = '';

  /** 看一眼哪些弹层开了、收了，有没有新的红色提示。 */
  const look = () => {
    const shown = new Set(
      [...document.querySelectorAll(TRACKED_LAYERS)].filter(
        (n) => !n.closest('.hidden, [hidden]') && (n.checkVisibility?.() ?? true)
      )
    );
    for (const [node, layer] of layers) {
      if (!shown.has(node)) {
        layers.delete(node);
        push({
          k: 'layer',
          at: layer.at,
          label: layer.label,
          ms: Date.now() - layer.since,
          acts: layer.acts,
          typed: layer.typed || undefined,
        });
      }
    }
    for (const node of shown) {
      if (!layers.has(node)) {
        const title = node.querySelector('.modal-head, [id$="Title"], h2, h3');
        layers.set(node, { since: Date.now(), acts: 0, typed: false, at: nameOf(node), label: title ? labelOf(title.firstElementChild ?? title) : undefined });
      }
    }
    const toast = document.getElementById('toast');
    const error = toast?.classList.contains('error') && !toast.classList.contains('hidden') ? (toast.textContent ?? '') : '';
    if (error && error !== lastError) {
      push({ k: 'err', label: error.slice(0, 120) });
    }
    lastError = error;
  };

  on<Event>('input', (e) => {
    for (const [node, layer] of layers) {
      if (e.target instanceof Node && node.contains(e.target)) {
        layer.typed = true;
      }
    }
  });
  on<Event>('change', (e) => {
    for (const [node, layer] of layers) {
      if (e.target instanceof Node && node.contains(e.target)) {
        layer.acts++;
      }
    }
  });

  // 后端推来的消息也会弹窗、出提示；流式输出一秒几十条，攒着看一次就够。
  let lookSoon = false;
  on('message', () => {
    if (!lookSoon) {
      lookSoon = true;
      later(() => {
        lookSoon = false;
        look();
      }, LOOK_MS);
    }
  });

  // ---------------------------------------------------------------- 浏览器自带的确认框

  const nativeConfirm = window.confirm;
  const confirmTraced = (message?: string): boolean => {
    const t = Date.now();
    const ok = nativeConfirm.call(window, message);
    guard(push)({ k: 'ask', t, label: message, ms: Date.now() - t, ok });
    return ok;
  };
  window.confirm = confirmTraced;

  // ---------------------------------------------------------------- 起止

  on<WindowEventMap['nf-usage-note']>('nf-usage-note', (e) => {
    push({ k: 'note', t: e.detail.at, text: e.detail.text });
    flush();
  });
  on('visibilitychange', () => {
    push({ k: document.visibilityState === 'hidden' ? 'hide' : 'show' });
    flush();
  }, document);
  on('pagehide', flush);
  const flusher = setInterval(guard(flush), FLUSH_MS);

  push({
    k: 'start',
    ver: document.querySelector<HTMLElement>('[data-version]')?.dataset.version,
    screen: phoneScreen() ? 'phone' : tabletScreen() ? 'tablet' : 'wide',
    w: window.innerWidth,
    h: window.innerHeight,
  });

  return {
    sent: guard((message: unknown) => {
      const { type, action } = (message ?? {}) as { type?: unknown; action?: unknown };
      if (typeof type === 'string' && !BACKGROUND.test(type)) {
        push({ k: 'send', at: type, act: typeof action === 'string' ? action : undefined });
      }
    }),
    stop() {
      off.abort();
      clearInterval(flusher);
      timers.forEach(clearTimeout);
      waiting?.settle(false);
      // 别人在这之后又包了一层就别动它。
      if (window.confirm === confirmTraced) {
        window.confirm = nativeConfirm;
      }
      buffer = [];
    },
  };
}
