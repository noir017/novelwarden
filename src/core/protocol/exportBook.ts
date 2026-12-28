/**
 * 导出 TXT 预览与执行的消息负载（GH-11）。
 *
 * - 预览：前端发 `previewExportBook`（带 `requestId`、`scope` 与编辑器未保存路径 `dirty`），
 *   后端按同一套组装逻辑统计范围、首尾章、导出章数、总字数、跳过的空章、目标路径与覆盖状态、未保存修改提示，回 `exportBookPreview`。
 * - 导出：前端发 `runExportBook`（带 `requestId`、`scope`、`overwrite` 与 `dirty`）；
 *   目标文件已存在且 `overwrite !== true` 时不写盘并返回 `needsConfirm: true`，由前端二次确认后再发 `overwrite: true`；
 *   空范围不写盘，回 `exportBookDone`。
 */

/** 导出范围：全书、单卷（空串表示「未分卷」）或起止章号闭区间。 */
export type ExportBookScope =
  | { kind: 'all' }
  | { kind: 'volume'; volume: string }
  | { kind: 'range'; from?: number; to?: number };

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
  /** 目标文件已存在且尚未确认覆盖：未写盘，需前端确认后带 `overwrite: true` 再发。 */
  needsConfirm?: boolean;
  error?: string;
}
