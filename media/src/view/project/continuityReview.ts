/**
 * 工程页「需核对」连续性事实按需核对状态（C1）。
 *
 * - 纯前端按需状态：只在作者显式点击「连续性事实」或「重新核对」时发 `requestContinuityReview`，
 *   日常打字、保存推树绝不自动全书重扫；
 * - 用单调递增的 `requestId` 匹配回包，丢弃迟到旧响应；
 * - 面板展开期间若收到新工程树，只标 `outdated` 提示可点「重新核对」，不自动发请求；
 * - 切书（`nf-workspace-reset`）或收起面板时清掉旧报告，避免跨书串台或陈旧结果残留。
 */
import type { ContinuityReviewReport } from '../../protocol';
import { onMessage } from '../../vscodeApi';
import { vscode } from '../store';

export interface ContinuityReviewState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly outdated: boolean;
  readonly report: ContinuityReviewReport | undefined;
  readonly error: string | undefined;
}

let open = false;
let loading = false;
let outdated = false;
let report: ContinuityReviewReport | undefined;
let error: string | undefined;
let pendingRequestId: string | undefined;
let seq = 0;
let installed = false;
let onChange: () => void = () => {};

/** 安装连续性事实核对消息监听（仅安装一次）。 */
export function installContinuityReview(rerender: () => void): void {
  onChange = rerender;
  if (installed) {
    return;
  }
  installed = true;

  onMessage((msg) => {
    if (msg.type !== 'continuityReview') {
      return;
    }
    if (!pendingRequestId || msg.requestId !== pendingRequestId) {
      return;
    }
    pendingRequestId = undefined;
    loading = false;
    outdated = false;
    if (msg.report) {
      report = msg.report;
      error = undefined;
    } else {
      error = msg.error || '核对连续性事实失败';
    }
    onChange();
  });

  window.addEventListener('nf-workspace-reset', () => {
    open = false;
    loading = false;
    outdated = false;
    report = undefined;
    error = undefined;
    pendingRequestId = undefined;
    onChange();
  });
}

export function continuityReviewState(): ContinuityReviewState {
  return { open, loading, outdated, report, error };
}

/** 显式触发一次按需全书连续性事实核对（只读，不调模型）。 */
export function requestContinuityReview(): void {
  open = true;
  loading = true;
  outdated = false;
  error = undefined;
  seq += 1;
  pendingRequestId = `cr-${seq}`;
  vscode.postMessage({ type: 'requestContinuityReview', requestId: pendingRequestId });
  onChange();
}

/** 展开并按需请求，或收起并清掉当前报告。 */
export function toggleContinuityPanel(): void {
  if (open) {
    open = false;
    loading = false;
    outdated = false;
    report = undefined;
    error = undefined;
    pendingRequestId = undefined;
    onChange();
    return;
  }
  requestContinuityReview();
}

/** 收到新工程树时调用：若面板开着且已有结果，只标过期，不自动重扫。 */
export function markContinuityTreeUpdated(): void {
  if (open && !loading && (report || error)) {
    outdated = true;
  }
}
