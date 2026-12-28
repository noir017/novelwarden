/**
 * 导出 TXT 预览与执行的消息负载（GH-11）。
 *
 * - 预览：前端发 `previewExportBook`（带 `requestId`、`scope` 与编辑器未保存路径 `dirty`），
 *   后端按同一套组装逻辑统计范围、首尾章、导出章数、总字数、跳过的空章、目标路径与覆盖状态、未保存修改提示，回 `exportBookPreview`。
 * - 导出：前端发 `runExportBook`（带 `requestId`、`scope`、`overwrite`、预览校验快照 `guard` 与 `dirty`）；
 *   目标文件已存在且未确认覆盖、或范围/内容/目标路径/目标原有版本相对预览发生变化时，均保留现有文件不写盘，
 *   返回 `needsConfirm: true` 与最新 `preview` 要求重新确认；空范围不写盘，回 `exportBookDone`。
 */

/** 导出范围：全书、单卷（空串表示「未分卷」）或起止章号闭区间。 */
export type ExportBookScope =
  | { kind: 'all' }
  | { kind: 'volume'; volume: string }
  | { kind: 'range'; from?: number; to?: number };

/**
 * 预览时锁定的导出校验快照：执行时核对范围、导出内容、目标路径与目标原有版本，
 * 任一项变化都保留现有文件并返回最新预览要求重新确认（第 3 条）。
 */
export interface ExportBookGuard {
  /** 预览时的导出范围。 */
  scope: ExportBookScope;
  /** 预览时的目标相对路径（位于 `导出/` 下）。 */
  targetRel: string;
  /** 预览时目标文件是否已存在。 */
  targetExists: boolean;
  /** 预览时目标文件原有字节指纹（SHA-256）；原目标不存在时缺席。 */
  targetHash?: string;
  /** 预览时将要写入的 TXT 字节指纹（SHA-256）。 */
  contentHash: string;
}

/** 预览中展示的单章摘要（首尾章、跳过的空章、编辑器未保存章共用）。 */
export interface ExportChapterRef {
  order: number;
  title: string;
  /** 与最终导出 TXT 一致的章标题行（如「第一章 楔子」）。 */
  heading: string;
  relPath: string;
  volume: string;
}

/** 可选单卷项（与工程页分卷顺序同源）。 */
export interface ExportVolumeOption {
  /** 卷目录名；直接放在章节根下的章为空串 `''`。 */
  name: string;
  /** 给作者看的名字（空串显示为「未分卷」）。 */
  label: string;
  /** 该卷下扫描到的章节文件数（含空章）。 */
  chapters: number;
  from?: number;
  to?: number;
}

/** 导出前预览结果（只读，不写盘、不调模型）。 */
export interface ExportBookPreview {
  bookTitle: string;
  scope: ExportBookScope;
  /** 工程全部卷；未分卷的书为空数组。 */
  volumes: ExportVolumeOption[];
  /** 全书章号边界，供起止章号输入框做默认范围提示。 */
  chapterBounds?: { min: number; max: number; total: number };
  /** 本次导出的目标相对路径（位于 `导出/` 下，分段导出文件名与全文导出区分）。 */
  targetRel: string;
  /** 目标文件是否已存在于磁盘（存在时写盘前必须经作者确认覆盖）。 */
  targetExists: boolean;
  /** 目标文件已存在时的原有字节指纹（SHA-256）；不存在时缺席。 */
  targetHash?: string;
  /** 本次预览将要写入的 TXT 字节指纹（SHA-256）；空范围或无法导出时缺席。 */
  contentHash?: string;
  /** 可用于执行核对的完整预览快照；空范围或无法导出时缺席。 */
  guard?: ExportBookGuard;
  /** 落在所选范围内的总章数（含空章）。 */
  matchedCount: number;
  /** 实际会写入 TXT 的非空章数。 */
  exportedCount: number;
  /** 实际导出正文总字数（与编辑器字数口径一致）。 */
  totalWords: number;
  /** 实际导出的首章（空范围时缺席）。 */
  firstChapter?: ExportChapterRef;
  /** 实际导出的尾章（空范围时缺席）。 */
  lastChapter?: ExportChapterRef;
  /** 所选范围内因无正文而被跳过的空章列表。 */
  skippedEmpty: ExportChapterRef[];
  /** 所选范围内编辑器存在未保存修改的章节（导出读磁盘，这些未保存改动不会进入导出文件）。 */
  unsavedInScope: ExportChapterRef[];
  /** 范围外其他存在未保存修改的编辑器文件数。 */
  unsavedOutsideCount: number;
  /** 无法导出（无章节、空范围、区间非法或全为空章）时的拦截原因；有值时禁止写盘。 */
  emptyReason?: string;
}

/** 执行导出后的回执。 */
export interface ExportBookRunResult {
  ok: boolean;
  rel?: string;
  chapters?: number;
  skipped?: number;
  words?: number;
  /** 目标文件已存在且尚未确认覆盖，或预览后范围/内容/目标变化：未写盘，需前端按最新预览重新确认。 */
  needsConfirm?: boolean;
  /** 执行时检测到范围、内容、目标路径或目标文件版本相对预览已变化。 */
  stale?: boolean;
  /** 需重新确认或状态变化时附带的最新预览（含新的 `guard`）。 */
  preview?: ExportBookPreview;
  error?: string;
}
