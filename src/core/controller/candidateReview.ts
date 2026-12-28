/**
 * 作者审阅候选稿的后端消息处理（B1.1）：独立轻量索引与固定版本详情读取。
 *
 * - 只读、零模型调用、不写盘；
 * - `candidateIndex` 带工程内单调递增 `seq`，可响应请求或在连接/重连时推送；
 * - `candidateDetail` 仅回给请求窗口（由 `workspaceHub.ts` 的 `REQUESTER_ONLY` 保证）。
 */
import type { ChatController, ViewHost } from './index';
import { buildCandidateReviewIndex, readCandidateReviewDetail } from '../views/candidateReview';
import { describeError, scoped } from '../runtime/logger';

const log = scoped('候选稿');

/** 推送当前工程的候选稿轻量索引。 */
export async function pushCandidateIndex(
  c: ChatController,
  opts: { requestId?: string; to?: ViewHost['post'] } = {}
): Promise<void> {
  const seq = c.nextCandidateIndexSeq();
  const requestId = typeof opts.requestId === 'string' ? opts.requestId : undefined;
  try {
    const index = await buildCandidateReviewIndex(c.workspace, c.project);
    c.post(
      {
        type: 'candidateIndex',
        ...(requestId !== undefined ? { requestId } : {}),
        seq,
        index,
      },
      opts.to
    );
  } catch (err) {
    const error = describeError(err);
    log.warn('读取候选稿索引失败', error);
    c.post(
      {
        type: 'candidateIndex',
        ...(requestId !== undefined ? { requestId } : {}),
        seq,
        error,
      },
      opts.to
    );
  }
}

/** 按合法稿号与明确版本号读取固定版本详情，回 `candidateDetail`（仅回请求窗口）。 */
export async function pushCandidateDetail(
  c: ChatController,
  requestId: string,
  id: string,
  version: number
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const safeId = typeof id === 'string' ? id : '';
  const safeVersion = typeof version === 'number' ? version : Number.NaN;
  const result = await readCandidateReviewDetail(c.workspace, c.project, id, version);
  if (result.ok) {
    c.post({
      type: 'candidateDetail',
      requestId: reqId,
      id: result.detail.id,
      version: result.detail.version,
      detail: result.detail,
    });
    return;
  }
  c.post({
    type: 'candidateDetail',
    requestId: reqId,
    id: safeId,
    version: safeVersion,
    error: result.error,
    errorCode: result.errorCode,
  });
}
