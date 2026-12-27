/**
 * 回收站弹窗的后端消息处理：列出、预览与恢复。
 *
 * - 只读扫描与范围分析在 `workspace/trash.ts`；
 * - 真正写盘只经唯一网关 `Workspace.restoreFromTrash`（第 7 条）；
 * - 严格遵守第 3 条（目标已存在或有未保存修改时停止并提示，绝不覆盖）与第 6 条（不提供永久删除入口）。
 */
import type { ChatController } from './index';
import { describeError, scoped } from '../runtime/logger';
import { activeTasks } from '../runtime/progress';
import { Workspace } from '../workspace';
import { checkpointUnavailable } from '../workspace/checkpoints';
import { listTrashFiles, previewTrashFile } from '../workspace/trash';

const log = scoped('回收站');

function sanitizeDirty(dirty: unknown): string[] {
  return Array.isArray(dirty) ? dirty.filter((x): x is string => typeof x === 'string') : [];
}

/** 列出回收站文件，回 `trashList`。 */
export async function pushTrashList(c: ChatController): Promise<void> {
  const unavailable = await checkpointUnavailable(c.project);
  if (unavailable) {
    c.post({ type: 'trashList', entries: [], unavailable });
    return;
  }
  try {
    const entries = await listTrashFiles(c.project);
    c.post({ type: 'trashList', entries });
  } catch (err) {
    log.warn('读取回收站失败', describeError(err));
    c.post({ type: 'trashList', entries: [], unavailable: `读取回收站失败：${describeError(err)}` });
  }
}

/** 预览某条回收站文件与恢复范围，回 `trashPreview`。 */
export async function pushTrashPreview(
  c: ChatController,
  trashRel: string,
  requestId: string,
  dirty?: string[]
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const rel = typeof trashRel === 'string' ? trashRel : '';
  if (!rel) {
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: rel, error: '未指定要预览的回收站文件。' });
    return;
  }
  try {
    const preview = await previewTrashFile(c.project, rel, sanitizeDirty(dirty));
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: preview.trashRel, preview });
  } catch (err) {
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: rel, error: describeError(err) });
  }
}

/**
 * 确认后恢复回收站文件：
 * 1. 有任务或生成正在运行时拒绝；
 * 2. 复核目标路径、是否存在同名文件或编辑器未保存修改（有任一阻断即停止，不覆盖）；
 * 3. 经 `Workspace.restoreFromTrash` 恢复；成功刷新工程状态与列表，失败保留原件可重试。
 */
export async function restoreTrashFor(
  c: ChatController,
  trashRel: string,
  requestId: string,
  dirty?: string[]
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const rel = typeof trashRel === 'string' ? trashRel : '';
  const fail = async (targetPath: string, error: string, keptInTrash = true) => {
    c.toast(error, 'error');
    c.post({
      type: 'trashRestored',
      requestId: reqId,
      result: { ok: false, trashRel: rel, targetPath, error, keptInTrash },
    });
    await pushTrashList(c);
  };

  if (!rel) {
    await fail('', '未指定要恢复的回收站文件。', false);
    return;
  }
  if (c.busy || activeTasks(c.project.root).length > 0) {
    await fail('', '有任务在跑（或正在生成）：请等它完成或停止后再恢复（原件已保留在回收站）。');
    return;
  }

  let preview;
  try {
    preview = await previewTrashFile(c.project, rel, sanitizeDirty(dirty));
  } catch (err) {
    await fail('', describeError(err), false);
    return;
  }

  if (preview.blockedReason) {
    await fail(preview.originalPath, `${preview.blockedReason}（原件仍保留在回收站）`, true);
    return;
  }

  try {
    await new Workspace(c.project).restoreFromTrash(preview.trashRel, preview.originalPath);
  } catch (err) {
    const why = `恢复失败，原件仍保留在回收站可重试：${describeError(err)}`;
    log.warn(`恢复回收站文件失败：${preview.trashRel} → ${preview.originalPath}`, describeError(err));
    await fail(preview.originalPath, why, true);
    return;
  }

  c.toast(`已恢复到 ${preview.originalPath}`);
  c.post({
    type: 'trashRestored',
    requestId: reqId,
    result: { ok: true, trashRel: preview.trashRel, targetPath: preview.originalPath },
  });
  await c.pushState();
  await pushTrashList(c);
}
