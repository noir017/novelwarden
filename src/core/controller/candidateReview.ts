/**
 * 作者审阅候选稿的后端消息处理（B1.1 / B1.3 / B1.4）：独立轻量索引、固定版本详情、只读对照与合并刷新。
 *
 * - 只读、零模型调用、不写盘；
 * - `candidateIndex` 带工程内单调递增 `seq`，可响应请求或在连接/重连/变更后推送；
 * - 短时连续交稿或正文变动合并为一次索引刷新，刷新期间再有变更补跑一轮；即使份数相同，版本或冲突状态改变也会推送；
 * - `candidateDetail` / `candidateComparison` 仅回给请求窗口（由 `workspaceHub.ts` 的 `REQUESTER_ONLY` 保证）。
 */
import type { ChatController, ViewHost } from './index';
import type { InMessage } from '../protocol/in';
import type { CandidateComparisonSource } from '../protocol/candidateReview';
import { hasChanges, type AgentStepChanges } from '../model/agentStep';
import {
  applyCandidateForAuthor,
  discardCandidateForAuthor,
  validateApplyCandidateRequest,
  type CandidateApplyServiceResult,
  type CandidateEnv,
} from '../features/candidate';
import { candidateLanding } from '../tools/novel/candidateTarget';
import { ChangeJournal, withJournal } from '../workspace/journal';
import { activeTasks } from '../runtime/progress';
import {
  buildCandidateReviewIndex,
  readCandidateReviewComparison,
  readCandidateReviewDetail,
} from '../views/candidateReview';
import { describeError, scoped } from '../runtime/logger';
import { describeBusy, recordAuthorStep } from './mcp';

const log = scoped('候选稿');

/** 短时连续交稿或文件保存的合并窗口（毫秒）：多次变更合成一轮索引扫描，避免逐版重扫。 */
const CANDIDATE_REFRESH_DEBOUNCE_MS = 40;

interface CandidateIndexState {
  /** 上一次广播出去的轻量索引签名（按最新 seq 记账，旧读不覆盖）。 */
  sig?: string;
  sigSeq: number;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  dirty: boolean;
  pendingForce: boolean;
  disposed: boolean;
}

const indexStates = new WeakMap<ChatController, CandidateIndexState>();

function stateOf(c: ChatController): CandidateIndexState {
  let st = indexStates.get(c);
  if (!st) {
    st = { sigSeq: 0, running: false, dirty: false, pendingForce: false, disposed: false };
    indexStates.set(c, st);
  }
  return st;
}

/** 释放该 controller 的候选稿索引合并刷新计时器（dispose 时调用）。 */
export function disposeCandidateIndexRefresher(c: ChatController): void {
  const st = indexStates.get(c);
  if (!st) {
    return;
  }
  st.disposed = true;
  st.dirty = false;
  if (st.timer !== undefined) {
    clearTimeout(st.timer);
    st.timer = undefined;
  }
}

/**
 * 合并调度一轮轻量候选稿索引刷新：
 * - 短时连续通知落入同一去抖窗口只扫一次；
 * - 扫描进行中再收到通知则标记 `dirty`，本轮完成后立即补跑一轮；
 * - 仅当内容签名变化（含版本号、字数、原稿冲突状态或待核对/损坏项变化）或 `force: true` 时广播。
 */
export function scheduleCandidateIndexRefresh(
  c: ChatController,
  opts: { force?: boolean; delayMs?: number } = {}
): void {
  const st = stateOf(c);
  if (st.disposed || c.hosts.size === 0) {
    return;
  }
  if (opts.force) {
    st.pendingForce = true;
  }
  if (st.running) {
    st.dirty = true;
    return;
  }
  if (st.timer !== undefined) {
    return;
  }
  const delayMs = opts.delayMs ?? CANDIDATE_REFRESH_DEBOUNCE_MS;
  st.timer = setTimeout(() => {
    st.timer = undefined;
    void runScheduledRefresh(c, st);
  }, delayMs);
  (st.timer as { unref?: () => void }).unref?.();
}

async function runScheduledRefresh(c: ChatController, st: CandidateIndexState): Promise<void> {
  if (st.disposed || c.hosts.size === 0 || st.running) {
    return;
  }
  st.running = true;
  try {
    do {
      st.dirty = false;
      const force = st.pendingForce;
      st.pendingForce = false;
      await pushCandidateIndex(c, { force });
    } while (st.dirty && !st.disposed && c.hosts.size > 0);
  } finally {
    st.running = false;
  }
}

/** 推送当前工程的候选稿轻量索引。 */
export async function pushCandidateIndex(
  c: ChatController,
  opts: { requestId?: string; to?: ViewHost['post']; force?: boolean } = {}
): Promise<void> {
  const st = stateOf(c);
  if (st.disposed) {
    return;
  }
  // 即将做全量广播扫描时，顺手取消尚在去抖等待的同类定时任务，避免前后脚重复推送。
  if (!opts.to && st.timer !== undefined) {
    clearTimeout(st.timer);
    st.timer = undefined;
  }
  if (!opts.to) {
    st.dirty = false;
  }
  const seq = c.nextCandidateIndexSeq();
  const requestId = typeof opts.requestId === 'string' ? opts.requestId : undefined;
  const force = opts.force ?? (requestId !== undefined || opts.to !== undefined);
  try {
    const index = await buildCandidateReviewIndex(c.workspace, c.project);
    if (st.disposed) {
      return;
    }
    const sig = JSON.stringify(index);
    if (!force && sig === st.sig) {
      return;
    }
    if (!opts.to && seq >= st.sigSeq) {
      st.sig = sig;
      st.sigSeq = seq;
    }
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
    if (st.disposed) {
      return;
    }
    if (!opts.to && seq >= st.sigSeq) {
      st.sig = undefined;
      st.sigSeq = seq;
    }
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

/** 按需读取同稿对照文本（创建时原稿或同稿指定版本），回 `candidateComparison`（仅回请求窗口）。 */
export async function pushCandidateComparison(
  c: ChatController,
  requestId: string,
  id: string,
  targetVersion: number,
  source: CandidateComparisonSource
): Promise<void> {
  const reqId = typeof requestId === 'string' ? requestId : '';
  const safeId = typeof id === 'string' ? id : '';
  const safeTarget = typeof targetVersion === 'number' ? targetVersion : Number.NaN;
  const safeSource: CandidateComparisonSource =
    source && typeof source === 'object' && source.kind === 'version'
      ? { kind: 'version', version: typeof source.version === 'number' ? source.version : Number.NaN }
      : { kind: 'base' };
  const result = await readCandidateReviewComparison(c.workspace, c.project, id, targetVersion, source);
  if (result.ok) {
    c.post({
      type: 'candidateComparison',
      requestId: reqId,
      id: result.comparison.id,
      targetVersion: result.comparison.targetVersion,
      source: result.comparison.source,
      comparison: result.comparison,
    });
    return;
  }
  c.post({
    type: 'candidateComparison',
    requestId: reqId,
    id: safeId,
    targetVersion: safeTarget,
    source: safeSource,
    error: result.error,
    errorCode: result.errorCode,
  });
}

function authorCandidateEnv(c: ChatController): CandidateEnv {
  return {
    workspace: c.workspace,
    project: c.project,
    by: '作者',
    landing: candidateLanding(c.project),
  };
}

/**
 * 作者审阅采纳（B2.3）：
 * - 占用全局生成位（并检查活跃长任务），忙碌时直接拒绝不写盘；
 * - 建立严格存版改动账（`strictSnapshot: true`），替换已有正文前存版失败即停；
 * - 经工作区写回，仅在真正写盘时在对话页记一次「作者采纳候选稿」改动账（可撤销），不自动同步细纲；
 * - 取消、冲突、存版失败与重复提交（`already`）绝不产生空改动记录。
 */
export async function applyCandidateFromReview(
  c: ChatController,
  msg: Extract<InMessage, { type: 'applyCandidate' }>
): Promise<void> {
  const reqId = typeof msg.requestId === 'string' ? msg.requestId : '';
  const safeId = typeof msg.id === 'string' ? msg.id : '';
  const safeVersion = typeof msg.version === 'number' ? msg.version : Number.NaN;

  const checked = validateApplyCandidateRequest(msg);
  if (!checked.ok) {
    c.post({
      type: 'candidateActionResult',
      requestId: reqId,
      action: 'apply',
      id: safeId,
      version: safeVersion,
      ok: false,
      errorCode: checked.errorCode,
      error: checked.error,
    });
    return;
  }

  const tasksBefore = activeTasks(c.project.root);
  const lease = c.beginGeneration('作者采纳候选稿');
  if (!lease || tasksBefore.length > 0) {
    lease?.release();
    c.post({
      type: 'candidateActionResult',
      requestId: reqId,
      action: 'apply',
      id: checked.req.id,
      version: checked.req.version,
      ok: false,
      errorCode: 'busy',
      error: describeBusy(c.generationHolder(), activeTasks(c.project.root)),
    });
    return;
  }

  const startedAt = Date.now();
  const journal = new ChangeJournal(c.project, '作者采纳候选稿 之前', { strictSnapshot: true });
  let result: CandidateApplyServiceResult;
  let step: AgentStepChanges | undefined;
  try {
    result = await withJournal(journal, () => applyCandidateForAuthor(authorCandidateEnv(c), checked.req));
    step = await journal.finish();
    if (hasChanges(step)) {
      const summary = result.ok
        ? [
            `已写入 ${result.apply.relPath}（${result.apply.words} 字）`,
            result.apply.unrecorded ? '回执未记入候选稿索引' : '',
            result.apply.drifted ? '写入后正文又发生变化' : '',
          ]
            .filter(Boolean)
            .join('；')
        : `写入中途异常：${result.error}`;
      await recordAuthorStep(c, {
        name: 'candidate',
        title: `作者采纳候选稿 ${checked.req.id}@${checked.req.version}`,
        summary,
        ok: result.ok,
        elapsedMs: Date.now() - startedAt,
        changes: step,
        args: {
          action: 'apply',
          id: checked.req.id,
          version: checked.req.version,
          ...(result.ok ? { relPath: result.apply.relPath } : {}),
        },
        resultText: summary,
      });
      for (const f of step.files) {
        c.notifyFileSaved(f.path);
      }
      await c.pushState({ immediateCandidates: true });
    } else if (result.ok) {
      await pushCandidateIndex(c);
    }
  } catch (err) {
    const message = describeError(err);
    log.warn('作者采纳候选稿发生未预期异常', message);
    if (!step) {
      step = await journal.finish().catch(() => undefined);
      if (step && hasChanges(step)) {
        await recordAuthorStep(c, {
          name: 'candidate',
          title: `作者采纳候选稿 ${checked.req.id}@${checked.req.version}`,
          summary: `写入中途异常：${message}`,
          ok: false,
          elapsedMs: Date.now() - startedAt,
          changes: step,
          args: { action: 'apply', id: checked.req.id, version: checked.req.version },
          resultText: message,
        }).catch((e) => log.warn('记录异常改动账失败', describeError(e)));
        for (const f of step.files) {
          c.notifyFileSaved(f.path);
        }
        await c.pushState({ immediateCandidates: true }).catch(() => undefined);
      }
    }
    result = { ok: false, errorCode: 'io', error: message };
  } finally {
    // 先释放生成位再发回执：客户端收到回执后立即撤销或重试不会撞到刚结束的占位。
    lease.release();
  }

  if (result.ok) {
    c.post({
      type: 'candidateActionResult',
      requestId: reqId,
      action: 'apply',
      id: checked.req.id,
      version: checked.req.version,
      ok: true,
      apply: result.apply,
    });
    return;
  }
  c.post({
    type: 'candidateActionResult',
    requestId: reqId,
    action: 'apply',
    id: checked.req.id,
    version: checked.req.version,
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
  });
}

/**
 * 作者审阅放弃整份候选稿（B2.3）：
 * - 不占全局生成位、不记正式正文改动账、不触发 Git 同步；
 * - 仅影响该整份稿及其对外分享，成功后立即刷新候选稿索引。
 */
export async function discardCandidateFromReview(
  c: ChatController,
  msg: Extract<InMessage, { type: 'discardCandidate' }>
): Promise<void> {
  const reqId = typeof msg.requestId === 'string' ? msg.requestId : '';
  const safeId = typeof msg.id === 'string' ? msg.id : '';
  const safeVersion = typeof msg.version === 'number' ? msg.version : Number.NaN;
  const result = await discardCandidateForAuthor(authorCandidateEnv(c), msg);
  if (result.ok) {
    await pushCandidateIndex(c);
    c.post({
      type: 'candidateActionResult',
      requestId: reqId,
      action: 'discard',
      id: safeId,
      version: safeVersion,
      ok: true,
      discard: result.discard,
    });
    return;
  }
  c.post({
    type: 'candidateActionResult',
    requestId: reqId,
    action: 'discard',
    id: safeId,
    version: safeVersion,
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
  });
}
