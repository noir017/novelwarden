/**
 * 手机上的底部面板菜单（设计稿「宽度」表 < 640px 那一行）：「≡」与编辑器标题栏的「⋯」「▾」、对话栏的上下文行在手机上都从底部弹这一块，
 * 不弹贴着按钮的下拉——下拉在 390 宽的屏上要么伸出去、要么盖住手指。项就是那份下拉的 `MenuEntry[]`，不另写一份：
 * - 「文件 / 编辑 / 视图 / 帮助」这类 `menu`、带 `submenu` 的项：点进去逐层显示，左上角「‹」回上一层；
 * - 可勾选的项（`checked`）画成拨动开关，点一下就拨、面板不收（同一页接着拨别的）；`radio` 的一组（最近打开的书）画 ✓，点了就收；
 * - 右边一格淡色的字（`note`，调用次数之类）照写；置灰的项把 `detail`（为什么用不了）写在下面一行——手指没有悬停提示。
 * 点遮罩、Esc、返回键收起（返回键经 `mobileNav.ts` 按 Esc，`.wb-sheet-layer` 在 `layers.ts` 的表里）。
 */
import { el } from '../dom';
import type { MenuEntry, SubEntry } from './menubar';

/** 一层：标题与这一层的项（现取：拨了开关之后回到上一层，看到的是拨过之后的样子）。 */
export interface SheetLevel {
  title: string;
  entries: () => MenuEntry[];
}

/** 项上没有 `run` 时怎么办：`menu` 的那一层是哪些项、`action` 交给谁跑（都是 `menubar.ts` 的）。 */
export interface SheetHooks {
  menu?(key: string): SheetLevel | undefined;
  action?(action: string, arg?: string): void;
  /** 面板收起之后（不论怎么收的）。 */
  closed?(): void;
}

let layer: HTMLElement | undefined;
let stack: SheetLevel[] = [];
let hooks: SheetHooks = {};

export function sheetOpen(): boolean {
  return !!layer?.isConnected;
}

/** 弹一块底部面板。已经开着就换成这一份（从第一层开始）。 */
export function openSheet(level: SheetLevel, withHooks: SheetHooks = {}): void {
  closeSheet();
  hooks = withHooks;
  stack = [level];
  layer = el('div', 'wb-sheet-layer');
  const back = el('div', 'wb-sheet-back');
  back.addEventListener('click', () => closeSheet());
  const sheet = el('div', 'wb-sheet');
  sheet.setAttribute('role', 'menu');
  layer.append(back, sheet);
  // 面板里的点击别冒到 document 上：那儿挂着「点外面就收」的几个监听（「≡」下拉、会话下拉……）。
  layer.addEventListener('click', (e) => e.stopPropagation());
  // 按下不夺焦点：「编辑 → 撤销 / 粘贴」作用于点菜单之前光标所在的那个框。
  layer.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement | null)?.closest('.wb-sheet-row, .wb-sheet-backbtn')) {
      e.preventDefault();
    }
  });
  document.body.appendChild(layer);
  document.addEventListener('keydown', onKey, true);
  render();
}

/** 收起。没开着什么都不做。 */
export function closeSheet(): void {
  if (!layer) {
    return;
  }
  layer.remove();
  layer = undefined;
  stack = [];
  document.removeEventListener('keydown', onKey, true);
  const after = hooks.closed;
  hooks = {};
  after?.();
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeSheet();
  }
}

function push(level: SheetLevel): void {
  stack.push(level);
  render();
}

function pop(): void {
  if (stack.length > 1) {
    stack.pop();
    render();
  }
}

/** 子菜单那一层：`SubEntry` 换成 `MenuEntry`（带 `action` 的交给 hooks，比如「打开最近打开的」）；里面打勾的是一组里挑一个。 */
function subLevel(parent: MenuEntry): SheetLevel {
  const items = parent.submenu ?? [];
  return {
    title: parent.label,
    entries: () =>
      items.map((s: SubEntry) => ({
        label: s.label,
        detail: s.detail,
        disabled: parent.disabled || s.disabled,
        checked: s.checked,
        radio: s.checked !== undefined,
        run: s.run ?? (s.action ? () => hooks.action?.(s.action!, s.arg) : undefined),
      })),
  };
}

function render(): void {
  const sheet = layer?.querySelector<HTMLElement>('.wb-sheet');
  const level = stack[stack.length - 1];
  if (!sheet || !level) {
    return;
  }
  sheet.replaceChildren();
  sheet.appendChild(el('div', 'wb-sheet-grab'));
  const head = el('div', 'wb-sheet-head');
  if (stack.length > 1) {
    const back = el('button', 'wb-sheet-backbtn', '‹');
    back.type = 'button';
    back.setAttribute('aria-label', '返回上一层');
    back.addEventListener('click', pop);
    head.appendChild(back);
  }
  head.appendChild(el('span', 'wb-sheet-title', level.title));
  sheet.appendChild(head);
  const body = el('div', 'wb-sheet-body');
  for (const entry of level.entries()) {
    body.appendChild(row(entry));
  }
  sheet.appendChild(body);
}

function row(entry: MenuEntry): HTMLElement {
  if (entry.label === 'sep') {
    return el('div', 'wb-sheet-sep');
  }
  if (entry.heading) {
    return el('div', 'wb-sheet-group', entry.label);
  }
  const btn = el('button', 'wb-sheet-row');
  btn.type = 'button';
  btn.disabled = !!entry.disabled;
  btn.setAttribute('role', entry.checked === undefined ? 'menuitem' : entry.radio ? 'menuitemradio' : 'menuitemcheckbox');
  const text = el('span', 'wb-sheet-text');
  text.appendChild(el('span', 'wb-sheet-label', entry.label));
  if (entry.sub) {
    text.appendChild(el('span', 'wb-sheet-detail', entry.sub));
  }
  // 手指没有悬停提示：置灰的项把原因写在下面一行。
  if (entry.disabled && entry.detail) {
    text.appendChild(el('span', 'wb-sheet-detail', entry.detail));
  } else if (entry.detail) {
    btn.title = entry.detail;
  }
  if (entry.radio) {
    btn.prepend(el('span', 'wb-sheet-check', entry.checked ? '✓' : ''));
  }
  btn.appendChild(text);
  const nested = !!(entry.menu || entry.submenu);
  if (entry.note && !entry.kbd) {
    btn.appendChild(el('span', 'wb-sheet-note', entry.note));
  } else if (entry.kbd) {
    btn.appendChild(el('span', 'wb-sheet-note wb-menu-kbd', entry.kbd));
  }
  if (entry.checked !== undefined && !entry.radio) {
    btn.setAttribute('aria-checked', String(entry.checked));
    btn.appendChild(el('span', `wb-sheet-switch${entry.checked ? ' on' : ''}`));
  } else if (entry.radio) {
    btn.setAttribute('aria-checked', String(!!entry.checked));
  } else if (nested) {
    btn.appendChild(el('span', 'wb-sheet-chev', '›'));
  }
  btn.addEventListener('click', () => {
    if (btn.disabled) {
      return;
    }
    if (entry.menu) {
      const next = hooks.menu?.(entry.menu);
      if (next) {
        push(next);
      }
      return;
    }
    if (entry.submenu) {
      push(subLevel(entry));
      return;
    }
    if (!entry.run && !entry.action) {
      return;
    }
    if (entry.checked !== undefined && !entry.radio) {
      // 拨动开关：拨了面板不收，开关当场跟着翻（项是现取的，回到这一层时照真实状态重画）。
      run(entry);
      const on = btn.getAttribute('aria-checked') !== 'true';
      btn.setAttribute('aria-checked', String(on));
      btn.querySelector('.wb-sheet-switch')?.classList.toggle('on', on);
      return;
    }
    // 先收面板再点（点了可能弹别的东西）；收起会清掉 hooks，交给 hooks 跑的那一下先记下来。
    const action = hooks.action;
    closeSheet();
    run(entry, action);
  });
  return btn;
}

function run(entry: MenuEntry, action = hooks.action): void {
  if (entry.run) {
    entry.run();
  } else if (entry.action) {
    action?.(entry.action);
  }
}
