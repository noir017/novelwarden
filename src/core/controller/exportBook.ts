/**
 * 导出 TXT 弹窗的后端消息处理：预览与执行导出（GH-11）。
 *
 * - 只读预览与组装均在 `features/exportBook.ts`；
 * - 写盘只经唯一网关 `Workspace.writeExport`（第 7 条）；
 * - 目标文件已存在且未带 `overwrite: true` 时返回 `needsConfirm: true` 且不写盘（第 3 条）。
 */
import type { ChatController } from './index';
import {
  executeExportBook,
  previewExportBook,
  sanitizeExportGuard,
  sanitizeExportScope,
} from '../features/exportBook';
import { formatWordCount } from '../features/bookText';
import type { ExportBookGuard, ExportBookScope } from '../protocol/exportBook';
import { describeError, scoped } from '../runtime/logger';

const log = scoped('导出');

function sanitizeDirty(dirty: unknown): string[] {
  return Array.isArray(dirty) ? dirty.filter((x): x is string => typeof x === 'string') : [];
}

/** 预览导出范围与统计，回 `exportBookPreview`。 */
export async function pushExportBookPreview(
  c: ChatController,
  requestId: string,
  scope?: ExportBookScope,
  dirty?: string[]
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  try {
    const preview = await previewExportBook(c.project, sanitizeExportScope(scope), sanitizeDirty(dirty));
    c.post({ type: 'exportBookPreview', requestId: reqId, preview });
  } catch (err) {
    log.warn('生成导出预览失败', describeError(err));
    c.post({ type: 'exportBookPreview', requestId: reqId, error: describeError(err) });
  }
}

/** 执行导出，回 `exportBookDone`；成功时发 toast 并刷新工程状态。 */
export async function runExportBookFor(
  c: ChatController,
  requestId: string,
  scope: ExportBookScope,
  overwrite?: boolean,
  dirty?: string[],
  guard?: ExportBookGuard
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const cleanScope = sanitizeExportScope(scope);
  try {
    const result = await executeExportBook(c.project, {
      scope: cleanScope,
      allowOverwrite: overwrite === true,
      guard: sanitizeExportGuard(guard),
      dirty: sanitizeDirty(dirty),
    });
    if (result.ok && result.rel) {
      const wordsText = formatWordCount(result.words ?? 0);
      const skippedText = (result.skipped ?? 0) > 0 ? `；${result.skipped} 章没有正文，没放进去` : '';
      const prefix = cleanScope.kind === 'all' ? '已导出全文' : '已导出';
      c.toast(`${prefix}：${result.rel}（${result.chapters ?? 0} 章，${wordsText}）${skippedText}`);
      c.post({ type: 'exportBookDone', requestId: reqId, result });
      await c.pushState();
      return;
    }
    if (!result.needsConfirm && result.error) {
      c.toast(result.error, 'error');
    }
    c.post({ type: 'exportBookDone', requestId: reqId, result });
  } catch (err) {
    const error = describeError(err);
    log.warn('导出 TXT 失败', error);
    c.toast(`导出失败：${error}`, 'error');
    c.post({ type: 'exportBookDone', requestId: reqId, result: { ok: false, error } });
  }
}
