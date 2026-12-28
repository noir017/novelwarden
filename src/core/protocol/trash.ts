/**
 * 回收站（工程页「回收站…」弹窗）的消息负载。
 *
 * - 列表：前端发 `listTrash`，后端扫描 `.novelwarden/.trash/`（及旧目录），回 `trashList`（按删除时间降序）。
 * - 预览：前端发 `previewTrash`（带 `requestId` 与编辑器未保存列表 `dirty`），后端读取文本并计算恢复目标、可恢复与无法恢复的关联内容、冲突与阻断原因，回 `trashPreview`。
 * - 恢复：前端两段式确认后发 `restoreTrash`（带 `requestId` 与 `dirty`），后端校验无冲突且未修改后经唯一写盘网关（`Workspace.restoreFromTrash`）恢复，失败保留回收站原件可重试，回 `trashRestored`。
 * - 严格遵守第 6 条「不真删」：协议不提供任何永久删除或清空回收站消息。
 */
import type { ArtifactKind } from '../workspace/kind';

/** 回收站列表中的一条文件记录。 */
export interface TrashEntryView {
  /** 回收站内相对工程根的路径（如 `.novelwarden/.trash/chapters/001-开篇.txt`），作为唯一标识。 */
  trashRel: string;
  /** 推导的恢复目标原路径（如 `chapters/001-开篇.txt`）。 */
  originalPath: string;
  /** 移入回收站的毫秒时间戳。 */
  deletedAt: number;
  /** 文件大小（字节）。 */
  size: number;
  /** 按原路径判定的产物种类。 */
  kind: ArtifactKind;
  /** 当前磁盘上原路径是否已存在同名文件或目录。 */
  targetExists: boolean;
  /** 若由同名删除序号生成（如 `-2`），标出序号以便作者辨认。 */
  duplicateIndex?: number;
  /** 旧条目缺少原路径记录且含重名样式后缀，恢复前需由作者核对去向。 */
  ambiguous?: boolean;
}

/** 旧回收站条目存在原路径歧义时的说明与候选去向。 */
export interface TrashOriginalPathAmbiguity {
  /** 说明为何无法自动确定原路径。 */
  reason: string;
  /** 可供作者核对选择的候选恢复路径（规范化相对路径，去重）。 */
  candidates: string[];
}

/** 选中一条回收站文件后的预览与恢复前检查结果。 */
export interface TrashPreviewView {
  trashRel: string;
  originalPath: string;
  deletedAt: number;
  size: number;
  kind: ArtifactKind;
  duplicateIndex?: number;
  /** 回收站副本原字节的 sha256 指纹，用于绑定预览与恢复执行，防止期间内容被替换。 */
  contentHash: string;
  /** 旧条目存在原路径歧义时的说明与候选去向。 */
  ambiguity?: TrashOriginalPathAmbiguity;
  /** 当存在歧义时，当前预览是否已按作者显式选定的候选去向完成复核。 */
  targetConfirmed?: boolean;
  /** 是否可展示为可读文本（二进制或超过大小上限时为 false）。 */
  previewable: boolean;
  /** 可读文本内容（超长时按上限截断并在 `truncated` 标明）。 */
  content?: string;
  /** 预览内容是否经过截断（第 2 条：不静默截断）。 */
  truncated?: boolean;
  /** 预览不可读时的说明。 */
  unreadableReason?: string;
  /** 磁盘上目标路径是否已存在（存在时停止恢复、不覆盖）。 */
  targetExists: boolean;
  /** 编辑器中目标路径是否存在未保存修改（存在时停止恢复、不覆盖）。 */
  targetDirty: boolean;
  /** 阻止恢复的原因；存在时禁止执行恢复。 */
  blockedReason?: string;
  /** 实际可恢复的内容说明（明确目标路径与文件内随附内容）。 */
  recoverable: string[];
  /** 无法恢复或不会连带恢复的关联内容说明（不虚报恢复外置叙事线计划等）。 */
  unrecoverable: string[];
}

/** 恢复动作的执行结果。 */
export interface TrashRestoreResult {
  ok: boolean;
  trashRel: string;
  targetPath: string;
  error?: string;
  /** 失败时明确标识原件仍保留在回收站可供重试。 */
  keptInTrash?: boolean;
}
