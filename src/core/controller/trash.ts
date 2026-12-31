/**
 * 回收站弹窗的后端消息处理：列出、预览与恢复。
 *
 * - 只读扫描与范围分析在 `workspace/trash.ts`；
 * - 真正写盘只经唯一网关 `Workspace.restoreFromTrash`（第 7 条）；
 * - 候选稿整份恢复经专用通道 `restoreCandidateFromTrash`（校验索引/原稿/全部版本指纹，不经通用文件写回接口，不进改动账）；
 * - 严格遵守第 3 条（目标已存在或有未保存修改时停止并提示，绝不覆盖）与第 6 条（不提供永久删除入口）。
 */
import type { ChatController } from './index';
import { pushCandidateIndex } from './candidateReview';
import { CandidateError, formatCandidateRef } from '../model/candidate';
import { describeError, scoped } from '../runtime/logger';
import { activeTasks } from '../runtime/progress';
import { Workspace } from '../workspace';
import { parseTrashedCandidateDir, restoreCandidateFromTrash } from '../workspace/candidates';
import {
  listTrashFiles,
  previewTrashFile,
  recomputeCandidateOrigin,
  removeTrashMetaUnderPrefix,
  trashUnavailable,
} from '../workspace/trash';

const log = scoped('回收站');

function sanitizeDirty(dirty: unknown): string[] {
  return Array.isArray(dirty) ? dirty.filter((x): x is string => typeof x === 'string') : [];
}

/** 列出回收站文件，回 `trashList`。 */
export async function pushTrashList(c: ChatController): Promise<void> {
  const unavailable = await trashUnavailable(c.project);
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
  dirty?: string[],
  targetPath?: string
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const rel = typeof trashRel === 'string' ? trashRel : '';
  const chosen = typeof targetPath === 'string' && targetPath.trim() ? targetPath : undefined;
  if (!rel) {
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: rel, error: '未指定要预览的回收站文件。' });
    return;
  }
  try {
    const preview = await previewTrashFile(c.project, rel, sanitizeDirty(dirty), chosen);
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: preview.trashRel, preview });
  } catch (err) {
    c.post({ type: 'trashPreview', requestId: reqId, trashRel: rel, error: describeError(err) });
  }
}

/**
 * 确认后恢复回收站文件：
 * 1. 有任务或生成正在运行时拒绝；
 * 2. 复核目标路径、副本内容指纹、旧条目歧义、是否存在同名文件或编辑器未保存修改（有任一阻断即停止，不覆盖）；
 * 3. 经 `Workspace.restoreFromTrash` 恢复；成功刷新工程状态与列表，失败保留原件可重试。
 */
export async function restoreTrashFor(
  c: ChatController,
  trashRel: string,
  requestId: string,
  dirty?: string[],
  targetPath?: string,
  contentHash?: string
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const rel = typeof trashRel === 'string' ? trashRel : '';
  const chosen = typeof targetPath === 'string' && targetPath.trim() ? targetPath : undefined;
  const expectedHash = typeof contentHash === 'string' && contentHash.trim() ? contentHash.trim() : undefined;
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
    preview = await previewTrashFile(c.project, rel, sanitizeDirty(dirty), chosen);
  } catch (err) {
    await fail('', describeError(err), false);
    return;
  }

  if (preview.entryType === 'candidate') {
    await fail(
      preview.originalPath,
      '候选稿不能经通用文件恢复接口写回，请使用专用的「整份恢复候选稿」操作。（原件仍保留在回收站）',
      true
    );
    return;
  }

  if (expectedHash && preview.contentHash !== expectedHash) {
    await fail(
      preview.originalPath,
      '回收站副本内容已变化，已停止恢复以免误恢复其他版本；请重新预览后再试。（原件仍保留在回收站）',
      true
    );
    return;
  }

  if (preview.blockedReason) {
    await fail(preview.originalPath, `${preview.blockedReason}（原件仍保留在回收站）`, true);
    return;
  }

  try {
    await new Workspace(c.project).restoreFromTrash(preview.trashRel, preview.originalPath, {
      expectedContentHash: expectedHash ?? preview.contentHash,
    });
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

/**
 * 专用操作：从回收站整份恢复候选稿（B3）。
 *
 * - 校验索引、原稿基线与全部引用版本指纹，保留原有状态与操作记录，按当前磁盘正文重算冲突；
 * - 稿号占用、缺件或损坏时保留回收站原件并说明原因；
 * - 旧匿名分享保持失效；不修改正式正文、正式改动账或 Git 同步范围；
 * - 成功后同步刷新全部窗口的候选稿索引与回收站列表。
 */
export async function restoreTrashCandidateFor(
  c: ChatController,
  trashRel: string,
  requestId: string,
  bundleHash?: string
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const rel = typeof trashRel === 'string' ? trashRel : '';
  const expectedBundleHash = typeof bundleHash === 'string' && bundleHash.trim() ? bundleHash.trim() : undefined;
  const parsed = rel ? parseTrashedCandidateDir(c.project, rel) : undefined;
  const fallbackTarget = parsed ? `${c.project.relPath(c.project.candidatesDir)}/${parsed.id ?? parsed.dirName}` : '';

  const fail = async (error: string, keptInTrash = true) => {
    c.toast(error, 'error');
    c.post({
      type: 'trashRestored',
      requestId: reqId,
      result: {
        ok: false,
        entryType: 'candidate',
        trashRel: rel,
        targetPath: fallbackTarget,
        error,
        keptInTrash,
        ...(parsed?.id ? { candidateId: parsed.id } : {}),
      },
    });
    await pushTrashList(c);
  };

  if (!rel) {
    await fail('未指定要恢复的回收站候选稿。', false);
    return;
  }
  if (c.busy || activeTasks(c.project.root).length > 0) {
    await fail('有任务在跑（或正在生成）：请等它完成或停止后再恢复候选稿（原件已保留在回收站）。', true);
    return;
  }

  let restored;
  try {
    restored = await restoreCandidateFromTrash(c.project, rel, { expectedBundleHash });
  } catch (err) {
    const keptInTrash = !(err instanceof CandidateError && err.code === 'notFound');
    const why = describeError(err);
    log.warn(`整份恢复候选稿失败：${rel}`, why);
    await fail(why, keptInTrash);
    return;
  }

  await removeTrashMetaUnderPrefix(c.project, rel);
  c.project.invalidate();
  const recomputed = await recomputeCandidateOrigin(c.project, restored);
  const targetPath = `${c.project.relPath(c.project.candidatesDir)}/${restored.id}`;
  const ref = formatCandidateRef(restored.id);
  const note =
    recomputed.status === 'discarded'
      ? '，保留已放弃状态'
      : recomputed.origin === 'changed' || recomputed.origin === 'missing' || recomputed.origin === 'created'
        ? '，已按现稿重算冲突'
        : '';
  c.toast(`已整份恢复候选稿 ${ref}（共 ${restored.versions.length} 版${note}）`);
  c.post({
    type: 'trashRestored',
    requestId: reqId,
    result: {
      ok: true,
      entryType: 'candidate',
      candidateId: restored.id,
      trashRel: parsed?.trashRel ?? rel,
      targetPath,
      status: recomputed.status,
      origin: recomputed.origin,
    },
  });
  await pushCandidateIndex(c, { force: true });
  await pushTrashList(c);
}
