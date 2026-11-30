/**
 * 标题栏「编辑」菜单的「加批注…」「批注面板」（独立版，紧跟在「全书查找替换…」后面）：给编辑区里选中的字加批注、打开
 * 批注面板（`editor/annotations.ts` / `annotationsPanel.ts`，与 Ctrl+Alt+M、工具栏「批注」同一件事）。能不能用问编辑器
 * （`nf-annotations-query`）——没打开工程、没开文件时置灰，原因挂在提示上。与 `bookFindMenu.ts` 同一个做法。
 */
import { shortcutLabel } from '../editor/shortcuts';
import { commandAnnotations, queryAnnotations } from '../globals';
import type { MenuEntry } from './menubar';

export function annotationsMenuEntries(): MenuEntry[] {
  const status = queryAnnotations();
  return [
    {
      label: '加批注…',
      kbd: shortcutLabel('annotate'),
      disabled: !status.canAdd,
      detail: status.canAdd
        ? '给选中的字加批注（没选中就是光标那一段）：删除、修改、增加、讨论或其它，agent 读了去改'
        : status.reason,
      run: () => commandAnnotations('add'),
    },
    {
      label: '批注面板',
      disabled: !status.available,
      detail: status.available ? '这份文件与全书的批注：回复、完成、交给 Agent' : status.reason,
      run: () => commandAnnotations('panel'),
    },
  ];
}
