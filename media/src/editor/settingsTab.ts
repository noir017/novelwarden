/**
 * 设置开成编辑区里的一个标签（独立版工作台，2026-12-14 改版）。
 *
 * 设置页的 DOM 仍是 `shells/shared/panes.ts` 的 `settingsPane`，内容照旧由 view.js（`view/settings/`）画——这里只管
 * 它挂在哪：页面上先收在 `#wbTabHost` 里，这个特殊标签显示时把它挂进那一块的 `.ed-stage`、盖住正文区（同叙事线总览的做法），
 * 藏起来时给它挂 `.hidden`（view.js 的 `isTabActive('settings')` 据此认「看不看得见」，后端据此推不推设置）。
 * 开它的路只有一条：view.js 发 `nf-settings-open`（活动栏「设置」、Git 徽标、托管 Agent 的「去设置」都经 `showTab('settings')`）。
 * 显示 / 藏起都在 window 上发 `nf-settings-tab`，view.js 的 `layout.ts` 跟着换活动栏亮哪颗、告诉后端。
 * 页面上没有 `#wbTabHost` 里的设置页（插件形态）就整个不装。
 */
import { setHidden } from '../dom';
import { revealEditor } from './shell';
import { panes, paneWithSpecial, registerSpecialTab } from './store';
import type { Pane } from './store';

export const SETTINGS_TAB = 'settings';

let host: Pane | undefined;

function notify(): void {
  window.dispatchEvent(new CustomEvent('nf-settings-tab'));
}

export function installSettingsTab(): void {
  const settings = document.getElementById('pane-settings');
  if (!settings?.closest('#wbTabHost')) {
    return;
  }
  setHidden(settings, true);
  registerSpecialTab({
    id: SETTINGS_TAB,
    label: () => ({ title: '设置', tip: '设置：模型配置、上下文管理、通用' }),
    show(pane) {
      const stage = pane.root.querySelector<HTMLElement>('.ed-stage');
      if (!stage) {
        return;
      }
      if (settings.parentElement !== stage) {
        stage.appendChild(settings);
      }
      host = pane;
      settings.classList.add('active', 'ed-settings');
      setHidden(settings, false);
      notify();
    },
    hide(pane) {
      if (host !== pane) {
        return;
      }
      setHidden(settings, true);
      notify();
    },
  });

  window.addEventListener('nf-settings-open', () => {
    const pane = paneWithSpecial(SETTINGS_TAB) ?? panes.main;
    if (!pane) {
      return;
    }
    pane.openSpecial(SETTINGS_TAB);
    revealEditor();
  });
}
