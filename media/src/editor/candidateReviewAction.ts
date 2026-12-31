/**
 * 候选稿审阅的采纳与放弃确认交互逻辑（B2.2）。
 *
 * 严格遵循 B2.1 协议契约（`src/core/protocol/candidateReview.ts`）：
 * - 绑定作者确认时所见的章号、目标路径、稿号、版号、原稿基线与正文指纹；
 * - 采纳前（按钮状态与提交前复核两次）检查目标章节在编辑器中是否未保存或正在保存，绝不代为保存或丢弃输入；
 * - 区分新章创建、已有正文替换与整稿放弃的确认文案与影响范围说明；
 * - 格式化成功与失败回执提示，冲突与异常时保留阅读位置。
 */
import type {
  CandidateApplyResult,
  CandidateDiscardResult,
  CandidateIndexEntry,
  CandidateReviewAction,
  CandidateReviewDetail,
  CandidateReviewErrorCode,
  ChapterIndexEntry,
  InMessage,
  OriginState,
} from '../protocol';
import type { DialogSpec } from './dialog';
import { isSaving } from './saving';
import { allOpenFiles } from './store';

/** 目标章节在编辑器中的阻塞状态（仅影响采纳，不影响放弃）。 */
export interface TargetEditorBlocker {
  kind: 'dirty' | 'saving';
  path: string;
  reason: string;
}

/** 候选稿实时状态摘要（由详情与最新索引合并得出）。 */
export interface CandidateLiveStatus {
  latestVersion: number;
  newVersionArrived: boolean;
  liveIsCurrent: boolean;
  liveOrigin: OriginState;
  removedFromOpen: boolean;
}

/** 确认框打开时冻结的绑定快照，防确认期间切换稿件或数据变动导致错写。 */
export interface BoundActionSnapshot {
  action: CandidateReviewAction;
  id: string;
  version: number;
  no: number;
  title: string;
  volume: string;
  targetPath: string;
  baseHash: string;
  textHash: string;
  words: number;
  versionCount: number;
  mode: CandidateReviewDetail['mode'];
  by?: string;
}

/** 操作可用性判定结果。 */
export type ActionGateResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'loading'
        | 'busy'
        | 'offline'
        | 'indexError'
        | 'removed'
        | 'stale'
        | 'empty'
        | 'unmatched'
        | 'conflict'
        | 'editorDirty'
        | 'editorSaving';
      reason: string;
    };

/** 收集与当前候选稿关联的正式正文相对路径（去重）。 */
export function targetChapterPaths(
  detail: CandidateReviewDetail | undefined,
  entry: CandidateIndexEntry | undefined,
  chapter: ChapterIndexEntry | undefined
): string[] {
  const out: string[] = [];
  const add = (p: string | undefined): void => {
    if (p && !out.includes(p)) {
      out.push(p);
    }
  };
  add(detail?.targetPath);
  if (entry?.binding.kind === 'chapter') {
    add(entry.binding.chapterPath);
  }
  add(chapter?.chapterPath);
  return out;
}

/**
 * 核对本窗口编辑器里目标正式章节是否处于「正在保存」或「有未保存修改」状态。
 * 只读检查，绝不触发自动保存或丢弃输入。
 */
export function checkTargetEditorState(
  detail: CandidateReviewDetail | undefined,
  entry: CandidateIndexEntry | undefined,
  chapter: ChapterIndexEntry | undefined
): TargetEditorBlocker | undefined {
  const paths = targetChapterPaths(detail, entry, chapter);
  if (paths.length === 0) {
    return undefined;
  }
  for (const p of paths) {
    if (isSaving(p)) {
      return {
        kind: 'saving',
        path: p,
        reason: '本窗口原章正文正在保存中，暂不可采纳；请等待保存完成后再试。',
      };
    }
  }
  const openFiles = allOpenFiles();
  for (const p of paths) {
    const file = openFiles.find((f) => f.path === p);
    if (file && file.draft !== file.text) {
      return {
        kind: 'dirty',
        path: p,
        reason: '本窗口原章正文有未保存修改，暂不可采纳；请先切回正文保存或还原后再试。',
      };
    }
  }
  return undefined;
}

export interface GateInput {
  detail: CandidateReviewDetail | undefined;
  entry: CandidateIndexEntry | undefined;
  live: CandidateLiveStatus | undefined;
  online: boolean;
  indexError: string | undefined;
  busy: boolean;
  loading: boolean;
  editorBlocker: TargetEditorBlocker | undefined;
}

/** 判定当前是否允许发起「采纳为正文」。 */
export function evaluateApplyGate(input: GateInput): ActionGateResult {
  if (input.busy) {
    return { ok: false, code: 'busy', reason: '当前正在处理候选稿操作，请稍候。' };
  }
  if (!input.online) {
    return { ok: false, code: 'offline', reason: '与服务器断开连接，暂不可采纳（禁止离线排队）；重连后请核对现状再试。' };
  }
  if (input.indexError) {
    return { ok: false, code: 'indexError', reason: '候选稿列表加载失败，请先重试刷新后再操作。' };
  }
  if (input.loading || !input.detail || !input.live) {
    return { ok: false, code: 'loading', reason: '正在读取候选稿详情，暂不可采纳。' };
  }
  if (input.live.removedFromOpen || input.detail.state !== 'open' || input.detail.status !== 'open') {
    return { ok: false, code: 'removed', reason: '这份候选稿已不在待审列表中，不可采纳。' };
  }
  if (!input.live.liveIsCurrent || input.live.newVersionArrived) {
    return {
      ok: false,
      code: 'stale',
      reason: `正在查看第 ${input.detail.version} 版（最新版为第 ${input.live.latestVersion} 版），仅最新版可采纳。`,
    };
  }
  if (!input.detail.hasContent) {
    return { ok: false, code: 'empty', reason: '当前版本还没有正文内容，不可采纳。' };
  }
  if (input.entry?.binding.kind === 'unmatched') {
    return { ok: false, code: 'unmatched', reason: `待核对稿件无法确认目标章节：${input.entry.binding.detail}` };
  }
  if (input.live.liveOrigin === 'changed') {
    return { ok: false, code: 'conflict', reason: '原稿已变：创建候选稿后正式正文已被修改，请先核对正文。' };
  }
  if (input.live.liveOrigin === 'missing') {
    return { ok: false, code: 'conflict', reason: '原稿已消失：创建候选稿时的原章文件已不在原路径，无法确认替换目标。' };
  }
  if (input.live.liveOrigin === 'created') {
    return { ok: false, code: 'conflict', reason: '同号正文已存在：该新章在创建候选稿后已被另行建出，请核对目标章节。' };
  }
  if (input.editorBlocker) {
    return {
      ok: false,
      code: input.editorBlocker.kind === 'saving' ? 'editorSaving' : 'editorDirty',
      reason: input.editorBlocker.reason,
    };
  }
  return { ok: true };
}

/** 判定当前是否允许发起「放弃这份稿」。 */
export function evaluateDiscardGate(input: GateInput): ActionGateResult {
  if (input.busy) {
    return { ok: false, code: 'busy', reason: '当前正在处理候选稿操作，请稍候。' };
  }
  if (!input.online) {
    return { ok: false, code: 'offline', reason: '与服务器断开连接，暂不可放弃（禁止离线排队）；重连后请核对现状再试。' };
  }
  if (input.indexError) {
    return { ok: false, code: 'indexError', reason: '候选稿列表加载失败，请先重试刷新后再操作。' };
  }
  if (input.loading || !input.detail || !input.live) {
    return { ok: false, code: 'loading', reason: '正在读取候选稿详情，暂不可放弃。' };
  }
  if (input.live.removedFromOpen || input.detail.state !== 'open') {
    return { ok: false, code: 'removed', reason: '这份候选稿已不在待审列表中。' };
  }
  if (!input.live.liveIsCurrent || input.live.newVersionArrived) {
    return {
      ok: false,
      code: 'stale',
      reason: `正在查看第 ${input.detail.version} 版（最新版为第 ${input.live.latestVersion} 版），仅最新版可放弃。`,
    };
  }
  return { ok: true };
}

/** 冻结确认时所见的章节、稿号、版号与指纹。 */
export function captureActionSnapshot(
  action: CandidateReviewAction,
  detail: CandidateReviewDetail,
  entry: CandidateIndexEntry | undefined
): BoundActionSnapshot {
  return {
    action,
    id: detail.id,
    version: detail.version,
    no: detail.no,
    title: detail.title || entry?.title || '',
    volume: detail.volume || entry?.volume || '',
    targetPath: detail.targetPath || (entry?.binding.kind === 'chapter' ? entry.binding.chapterPath : ''),
    baseHash: detail.baseHash,
    textHash: detail.textHash,
    words: detail.words,
    versionCount: Math.max(detail.versions.length, detail.currentVersion, entry?.versionCount ?? 1),
    mode: detail.mode,
    by: detail.by ?? entry?.by,
  };
}

function formatChapterLabel(snap: BoundActionSnapshot): string {
  const vol = snap.volume ? `${snap.volume} · ` : '';
  const title = snap.title ? `《${snap.title}》` : '';
  return `${vol}第 ${snap.no} 章${title}`;
}

/** 构建采纳确认框（区分新章创建与已有正文替换）。 */
export function buildApplyDialogSpec(
  snap: BoundActionSnapshot,
  formatCount: (words: number) => string,
  signal: AbortSignal
): DialogSpec<'cancel' | 'confirm'> {
  const isCreate = snap.mode === 'new' || snap.baseHash === 'absent';
  const chapterText = formatChapterLabel(snap);
  const wordsText = formatCount(snap.words);
  const versionNote = [
    `稿号 ${snap.id}`,
    `第 ${snap.version} 版`,
    wordsText,
    snap.by ? `交稿：${snap.by}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  if (isCreate) {
    return {
      title: '确认创建正式正文',
      message: `将${chapterText}候选稿 ${snap.id} 第 ${snap.version} 版（${wordsText}）创建为正式正文？`,
      items: [
        { label: '目标章节', note: chapterText },
        ...(snap.targetPath ? [{ label: '写入位置', note: snap.targetPath }] : []),
        { label: '采纳版本', note: versionNote },
      ],
      detail: '新章将创建为正式正文；不会自动同步细纲，也不会放弃其他候选稿。',
      buttons: [
        { value: 'cancel', label: '取消' },
        { value: 'confirm', label: '确认创建', primary: true },
      ],
      cancel: 'cancel',
      signal,
    };
  }

  return {
    title: '确认替换正式正文',
    message: `将${chapterText}候选稿 ${snap.id} 第 ${snap.version} 版（${wordsText}）替换已保存正文？`,
    items: [
      { label: '目标章节', note: chapterText },
      ...(snap.targetPath ? [{ label: '替换位置', note: snap.targetPath }] : []),
      { label: '采纳版本', note: versionNote },
    ],
    detail: '将用此版替换已保存正文，写入前会保存原稿以便撤销。不会自动同步细纲，也不会放弃其他候选稿。',
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'confirm', label: '确认替换', primary: true },
    ],
    cancel: 'cancel',
    signal,
  };
}

/** 构建整稿放弃确认框（明确说明影响整份稿件及分享，正文与其他稿不变）。 */
export function buildDiscardDialogSpec(
  snap: BoundActionSnapshot,
  signal: AbortSignal
): DialogSpec<'cancel' | 'confirm'> {
  const chapterText = formatChapterLabel(snap);
  const versionSummary =
    snap.versionCount > 1
      ? `稿号 ${snap.id} · 当前第 ${snap.version} 版（共 ${snap.versionCount} 版）`
      : `稿号 ${snap.id} · 当前第 ${snap.version} 版`;

  return {
    title: '确认放弃整份候选稿',
    message: `确定放弃${chapterText}的整份候选稿 ${snap.id}（当前第 ${snap.version} 版）？`,
    items: [
      { label: '所属章节', note: chapterText },
      { label: '候选稿与版本', note: versionSummary },
      { label: '影响范围', note: '作用于整份稿及其全部版本，并撤销该稿对外分享' },
    ],
    detail: '正式正文与其他候选稿不变；版本文件仍保留在候选区（如需彻底移出请使用「清理候选稿…」）。',
    buttons: [
      { value: 'cancel', label: '取消' },
      { value: 'confirm', label: '确认放弃', primary: true, danger: true },
    ],
    cancel: 'cancel',
    signal,
  };
}

/** 构造 B2.1 `applyCandidate` 请求消息。 */
export function buildApplyMessage(
  requestId: string,
  snap: BoundActionSnapshot
): Extract<InMessage, { type: 'applyCandidate' }> {
  return {
    type: 'applyCandidate',
    requestId,
    id: snap.id,
    version: snap.version,
    baseHash: snap.baseHash,
    expectedTextHash: snap.textHash,
    expectedNo: snap.no,
    ...(snap.targetPath ? { expectedTargetPath: snap.targetPath } : {}),
  };
}

/** 构造 B2.1 `discardCandidate` 请求消息。 */
export function buildDiscardMessage(
  requestId: string,
  snap: BoundActionSnapshot
): Extract<InMessage, { type: 'discardCandidate' }> {
  return {
    type: 'discardCandidate',
    requestId,
    id: snap.id,
    version: snap.version,
    ...(snap.baseHash ? { expectedBaseHash: snap.baseHash } : {}),
    expectedNo: snap.no,
    ...(snap.targetPath ? { expectedTargetPath: snap.targetPath } : {}),
  };
}

/** 格式化采纳成功提示（区分 already / unrecorded / drifted / wasSynced）。 */
export function formatApplySuccess(res: CandidateApplyResult | undefined): { message: string; warn: boolean } {
  if (!res) {
    return { message: '已采纳为正式正文。', warn: false };
  }
  const parts: string[] = [res.already ? '正文已是这一版，未重复写入。' : '已采纳为正式正文。'];
  if (res.unrecorded) {
    parts.push('正文已写入，但回执未能记入候选稿索引，请核对候选稿状态。');
  }
  if (res.drifted) {
    parts.push('写入后正文紧接着又被改动，请重新核对磁盘现稿（未用候选稿覆盖编辑区）。');
  }
  if (res.wasSynced && !res.already) {
    parts.push('该章同步状态已过期，如需整理细纲请另行同步。');
  }
  return { message: parts.join(' '), warn: res.unrecorded || res.drifted };
}

/** 格式化放弃成功提示（含撤销分享数量）。 */
export function formatDiscardSuccess(id: string, res: CandidateDiscardResult | undefined): string {
  if (res?.already) {
    return `候选稿 ${id} 此前已放弃。`;
  }
  if (res && res.revokedShares > 0) {
    return `已放弃整份候选稿 ${id}，并撤销了 ${res.revokedShares} 个对外分享。`;
  }
  return `已放弃整份候选稿 ${id}（正式正文与其他候选稿不变）。`;
}

/** 格式化操作失败提示。 */
export function formatActionFailure(
  action: CandidateReviewAction,
  errorCode: CandidateReviewErrorCode | undefined,
  error: string | undefined
): string {
  if (error) {
    return error;
  }
  const verb = action === 'apply' ? '采纳' : '放弃';
  switch (errorCode) {
    case 'staleVersion':
      return `候选稿已交新版，本次${verb}已中止；请查看新版后再决定。`;
    case 'conflict':
      return `目标章节已发生变化，本次${verb}已中止，两份内容均已保留。`;
    case 'busy':
      return `当前有其他生成或写入任务正在进行，本次${verb}未执行，请稍后重试。`;
    case 'notFound':
      return `候选稿不存在或已被清理，本次${verb}已中止。`;
    case 'damaged':
      return `候选稿文件校验未通过，本次${verb}已中止。`;
    default:
      return `${verb}失败，请稍后重试。`;
  }
}
