/**
 * 设置页「通用 → 同步前先判断改动」的开关：工程级，记在 `.novelwarden/project.json`（缺省开）。
 * 勾选状态跟着 `state` 推送走，前端不记。
 */
import { maybeById } from '../dom';
import type { ViewState } from '../protocol';
import { vscode } from './store';

export function installSyncJudge(): void {
  const checkbox = maybeById<HTMLInputElement>('setSyncJudge');
  checkbox?.addEventListener('change', () => {
    vscode.postMessage({ type: 'setSyncJudge', enabled: checkbox.checked });
  });
}

export function renderSyncJudge(state: ViewState): void {
  const checkbox = maybeById<HTMLInputElement>('setSyncJudge');
  if (checkbox) {
    checkbox.disabled = !state.initialized;
    checkbox.checked = state.initialized && state.syncJudge !== false;
  }
}
