/**
 * 「在系统中打开」「外部打开」给不给。开的是**服务那台机器**上的程序，容器、没装桌面的服务器上没有，点了只会报错——
 * 所以由独立版出页面时探测好（`shells/standalone/systemOpen.ts`），有才在 `#pane-files` 上带 `data-system-open`；
 * 前端只看这个标记，不猜服务跑在哪。
 */
export function canOpenInSystem(): boolean {
  return document.getElementById('pane-files')?.dataset.systemOpen !== undefined;
}
