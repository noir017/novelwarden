/**
 * 工程页的行怎么用键盘走：名字点得动的行 Tab 停得上，回车等于单击一下名字。点名字本来就不做事的行（未建卡的人物、
 * 未建条目的设定）不停——停上去也没什么可按的，动作都在右键菜单里。
 *
 * 展开折叠、推来新树都会换掉一批行：换之前记下焦点在哪一行，画完放回同一行（{@link keepRowFocus}），不然回车展开一个
 * 文件夹焦点就掉到页面上，得从头再 Tab 过来。
 */
import { el } from '../refs';

/**
 * 点 `target`（多半是名字）做 `run`，在这一行上按回车也做。`key` 是这一行在它那一组里的称呼（多半是 relPath），重画之后凭它认行。
 * `preview`：单击与回车是 true（开成临时标签），双击的第二下是 false（转正）。
 */
export function openable(row: HTMLElement, target: HTMLElement, key: string, run: (preview: boolean) => void): void {
  row.tabIndex = 0;
  row.dataset.rowKey = key;
  target.addEventListener('click', (e) => run(e.detail < 2));
  row.addEventListener('keydown', (e) => {
    // 只认按在这一行自己身上的：行里的按钮（「去写这一章」）有它自己的回车。
    if (e.key === 'Enter' && e.target === row && !e.repeat) {
      e.preventDefault();
      run(true);
    }
  });
}

/** 重画前调：记下焦点在哪一行。返回的函数在画完之后调，那一行换过的话把焦点放回新的那个。 */
export function keepRowFocus(): () => void {
  const row = document.activeElement;
  const group = row?.closest<HTMLElement>('#projectBody [data-group]')?.dataset.group;
  if (!(row instanceof HTMLElement) || row.dataset.rowKey === undefined || group === undefined) {
    return () => {};
  }
  return () => {
    if (document.activeElement === row) {
      return;
    }
    for (const next of el.projectBody.querySelectorAll<HTMLElement>(`[data-group="${group}"] [data-row-key]`)) {
      if (next.dataset.rowKey === row.dataset.rowKey) {
        next.focus({ preventScroll: true });
        return;
      }
    }
  };
}
