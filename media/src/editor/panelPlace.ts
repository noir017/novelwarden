/** 状态栏上点开的小面板（码字统计、写作体检）摆在哪：贴着点开它的那一格往上弹，左右夹进视口。 */
export function placeAbove(anchor: HTMLElement, panel: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.bottom = `${Math.round(Math.max(8, window.innerHeight - rect.top + 6))}px`;
}
