/**
 * 给页面上的东西起一个「说得出是哪颗、又不带内容」的名字：代码里写的 id、固定取值的 data 属性、类名。
 * 看得见的字另算（{@link labelOf}），能不能留由服务端按源码里的固定文案判（`core/runtime/usageLog.ts`）。
 */

const CONTROL =
  'button, a[href], input, select, textarea, summary, label, [role="button"], [role="tab"], [role^="menuitem"], [role="option"], [role="treeitem"]';

/** 取值都是代码里写死的那几个 data 属性。带路径、名字、编号的（`data-path`、`data-id`……）不在这里。 */
const DATA = [
  'data-tab', 'data-menu', 'data-form', 'data-action', 'data-top-action', 'data-welcome', 'data-page', 'data-chat-seg',
  'data-library-tab', 'data-project-tab', 'data-project-nav', 'data-settings-tab', 'data-theme', 'data-nav', 'data-write-mode',
];

/** 表示状态的类名：同一颗按钮开着、选中时不该换一个名字。 */
const STATE = /^(?:is-|has-)|^(?:active|open|hidden|selected|current|on|off|busy|loading|disabled|dirty|checked|show|shown|focused)$/;
const SAFE = /^[A-Za-z][\w-]{0,40}$/;

/** 序号结尾的 id（`qoItem3`）去掉序号。 */
function idOf(node: Element): string | undefined {
  const id = node.id.replace(/\d+$/, '');
  return SAFE.test(id) ? id : undefined;
}

export function nameOf(node: Element): string {
  const id = idOf(node);
  if (id) {
    return `#${id}`;
  }
  for (const attr of DATA) {
    const value = node.getAttribute(attr);
    if (value && SAFE.test(value)) {
      return `[${attr}=${value}]`;
    }
  }
  const classes = [...node.classList].filter((c) => SAFE.test(c) && !STATE.test(c)).slice(0, 2);
  return [node.tagName.toLowerCase(), ...classes].join('.');
}

/** 最近一个带 id 的祖先：在哪一块里。 */
export function regionOf(node: Element): string | undefined {
  for (let p = node.parentElement; p; p = p.parentElement) {
    const id = idOf(p);
    if (id) {
      return id;
    }
  }
  return undefined;
}

/**
 * 同类兄弟里排第几：没有 id 的列表行靠它分清是不是同一行。自己没有同类兄弟（行里的那个名字、那颗小按钮）就看外面那一层，
 * 直到带 id 的那一块为止。
 */
export function indexOf(node: Element): number | undefined {
  for (let n = node; n.parentElement && !idOf(n); n = n.parentElement) {
    const name = nameOf(n);
    const same = [...n.parentElement.children].filter((c) => nameOf(c) === name);
    if (same.length > 1) {
      return same.indexOf(n);
    }
  }
  return undefined;
}

/** 控件上的字。输入框里的字、下拉框选中的那一项都不取。 */
export function labelOf(node: Element): string | undefined {
  const inner = node.querySelector('.wb-menu-label');
  const text = node.matches('input, textarea, select')
    ? node.getAttribute('aria-label')
    : (inner ?? node).textContent?.trim() || node.getAttribute('aria-label') || node.getAttribute('title');
  return text && text.length <= 60 ? text.trim() : undefined;
}

/** 点中的是哪个控件。不是控件、但鼠标移上去是手形的也算（列表行多半是 div）。 */
export function controlAt(target: Element): { node: Element; ctl: boolean } {
  const control = target.closest(CONTROL);
  if (control) {
    return { node: control, ctl: true };
  }
  const pointer = (n: Element) => getComputedStyle(n).cursor === 'pointer';
  if (!pointer(target)) {
    return { node: target.closest('[id], [class]') ?? target, ctl: false };
  }
  // 手形会往下继承：往上找到最外面还是手形的那一层，才是整行，不是行里的那几个字。
  let node = target;
  while (node.parentElement && pointer(node.parentElement)) {
    node = node.parentElement;
  }
  return { node, ctl: true };
}

/** 打字的地方：点它是放光标，没有别的反应是正常的。 */
export function isTextField(node: Element): boolean {
  return (
    node.matches('textarea, [contenteditable=""], [contenteditable="true"]') ||
    (node instanceof HTMLInputElement && !/^(?:button|submit|reset|checkbox|radio|file|color|range)$/.test(node.type))
  );
}
