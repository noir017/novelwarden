/**
 * 页面上「盖在最上面的一层」：返回键一层层收（`mobileNav.ts`）、平板抽屉按 Esc 收之前先让它们收（`layout.ts`）都认这一张表。
 *
 * 都是挂在 body 上或页面里常驻、靠 `.hidden` / `.open` 开关的。收的办法是在它上面按一下 Esc（各自都认 Esc，多半挂在
 * document 上），不认的再点一下外面。
 * - `LAYERS`：作者点开的弹窗、菜单、面板——开着就在历史里算一层。
 * - `TIPS`：浮窗与补全框——一碰就出、一动就收（窄窗口的桌面上鼠标划过名字就出一个），不另压历史；按返回时开着就顺手收掉。
 */
export const LAYERS = [
  '.modal-overlay',
  '.ctx-menu',
  '.wb-menu-drop',
  '.wb-sheet-layer',
  '.msg-menu',
  '.new-session-menu',
  '.wb-session-drop',
  '.qo-panel',
  '.ed-look-overlay',
  '.ed-check-panel',
  '.ed-stats-panel',
  '.nf-picker.open',
  '.nf-about.open',
].join(', ');

export const TIPS = ['.summary-tip', '.failure-tip', '.detail-tip', '.workbench-tip', '.nm-tip', '.tov-tip', '.nc-box'].join(', ');

export const ANY_LAYER = `${LAYERS}, ${TIPS}`;

/** 最上面那一层（DOM 里靠后的盖在靠前的上面）。藏着的不算。 */
export function topOverlay(selector: string = ANY_LAYER): HTMLElement | null {
  const shown = [...document.querySelectorAll<HTMLElement>(selector)].filter((n) => !n.closest('.hidden, [hidden]'));
  return shown[shown.length - 1] ?? null;
}

/** 这一层还开着没有。 */
export function overlayShown(node: HTMLElement): boolean {
  return node.isConnected && node.matches(ANY_LAYER) && !node.closest('.hidden, [hidden]');
}
