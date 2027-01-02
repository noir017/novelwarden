/**
 * 操作记录的界面（独立版）：设置页「通用 → 操作记录」的开关、存量、导出与清空，以及随手标一句「这里不好用」
 * （`F9` / 「帮助」菜单）。记录本身在 `bridge.js` 里（`usage/index.ts`），这里只管开关和写那句话。
 */
import { maybeById, setHidden } from '../dom';
import { matchesShortcut, shortcutLabel } from '../editor/shortcuts';
import type { OutMessage, UsageStatus } from '../protocol';
import { openForm } from './form';
import type { MenuEntry } from './menubar';
import { vscode } from './store';
import { toast } from './toast';

let status: UsageStatus | undefined;
/** 清空要点两下；过几秒没点第二下就退回去。 */
let armed = false;
let disarm: ReturnType<typeof setTimeout> | undefined;
const ARMED_MS = 4000;

export function installUsageTrace(): void {
  const checkbox = maybeById<HTMLInputElement>('setUsageTrace');
  if (!checkbox) {
    return;
  }
  checkbox.addEventListener('change', () => vscode.postMessage({ type: 'setUsageTrace', enabled: checkbox.checked }));
  maybeById('usageExportBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'exportUsage' }));
  maybeById('usageClearBtn')?.addEventListener('click', () => {
    if (armed) {
      vscode.postMessage({ type: 'clearUsage' });
    }
    armed = !armed;
    clearTimeout(disarm);
    disarm = setTimeout(() => {
      armed = false;
      render();
    }, ARMED_MS);
    render();
  });
  document.addEventListener('keydown', (e) => {
    if (!e.isComposing && matchesShortcut(e, 'usageNote')) {
      e.preventDefault();
      openUsageNote();
    }
  });
}

export function renderUsage(msg: Extract<OutMessage, { type: 'usage' }>): void {
  status = msg.status;
  render();
}

function render(): void {
  const checkbox = maybeById<HTMLInputElement>('setUsageTrace');
  const detail = maybeById('usageDetail');
  const clear = maybeById('usageClearBtn');
  if (!checkbox || !detail || !clear || !status) {
    return;
  }
  checkbox.checked = status.enabled;
  const some = status.days > 0;
  detail.textContent = some
    ? `存了 ${status.days} 天，${Math.max(1, Math.round(status.bytes / 1024))} KB，在 ${status.dir}`
    : '还没有记录';
  clear.textContent = armed ? '再点一次清空' : '清空';
  setHidden(clear, !some);
  const exportBtn = maybeById('usageExportBtn');
  if (exportBtn) {
    setHidden(exportBtn, !some);
  }
}

/** 收到全部记录：交给浏览器存成文件。 */
export function saveUsageExport(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'novelwarden-usage.jsonl';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** 「帮助」里的那一项：没开记录时不列。 */
export function usageMenuEntries(): MenuEntry[] {
  return status?.enabled
    ? [{ label: '这里不好用…', kbd: shortcutLabel('usageNote'), detail: '写一句哪里别扭，连同刚才的操作一起记下', run: openUsageNote }]
    : [];
}

function openUsageNote(): void {
  if (!status?.enabled) {
    toast('先在「设置 → 通用 → 操作记录」里打开，再标「这里不好用」。');
    return;
  }
  // 按打开这一刻算：要看的是动笔之前那几下。
  const at = Date.now();
  openForm({
    title: '这里不好用',
    lead: '写一句哪里别扭、本来想做什么。刚才的操作已经记着了，不用描述。',
    fields: [{ kind: 'textarea', key: 'text', label: '哪里别扭', rows: 3, required: true }],
    submitLabel: '记下',
    onSubmit: (v) => {
      window.dispatchEvent(new CustomEvent('nf-usage-note', { detail: { at, text: String(v.text) } }));
      toast('记下了。');
    },
  });
}
