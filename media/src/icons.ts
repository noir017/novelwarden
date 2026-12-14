/**
 * 前端现造按钮用的图标（独立版工作台）：路径表只在 `src/shells/shared/icons.ts` 一份，页面骨架与这里共用。
 */
import { iconSvg } from '../../src/shells/shared/icons';
import type { IconName } from '../../src/shells/shared/icons';

export type { IconName };

/** 一颗图标的 SVG 元素（`aria-hidden`，按钮自己带 `title` / `aria-label`）。 */
export function icon(name: IconName, cls = ''): SVGSVGElement {
  const box = document.createElement('span');
  box.innerHTML = iconSvg(name, cls);
  return box.firstElementChild as SVGSVGElement;
}

/** 一颗只有图标的按钮。 */
export function iconButton(name: IconName, cls: string, title: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.appendChild(icon(name));
  return btn;
}
