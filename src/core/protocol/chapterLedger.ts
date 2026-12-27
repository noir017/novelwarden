/**
 * 编辑区「章节履历」只读标签的数据结构（docs/design/specs/2026-12-27-chapter-ledger-design.md）。
 *
 * 按需查询、不进 `ViewState`：
 * - `requestLedgerOverview` → `ledgerOverview`：全书有履历（或读履历出错）的章，每章只传各类最新摘要与异常提示；
 * - `requestChapterLedger` → `chapterLedger`：单章直达只读该章，现读正文算指纹，返回每类最新与全部完整事件。
 */

/** 记录的正文指纹与已保存正文指纹的关系。 */
export type LedgerVersionState = 'current' | 'changed' | 'unknown';

/** 某一类最后追加的一条记录摘要（用于全书总览与单章顶部）。 */
export interface LedgerLatestItem {
  kind: string;
  status?: string;
  at: string;
  summary?: string;
  versionState: LedgerVersionState;
}

/** 全书总览里的一章。 */
export interface LedgerOverviewChapter {
  no: number;
  title: string;
  chapterPath: string;
  /** 各类最后追加的一条（最近追加的类排前面）。 */
  latest: LedgerLatestItem[];
  /** 读不懂、跳过了的行号（1 基）。 */
  bad: number[];
  /** 履历文件读取失败时的原因。 */
  error?: string;
}

/** 全书履历总览。 */
export interface LedgerOverview {
  initialized: boolean;
  /** 按章号升序，仅含已有履历、坏行或读取失败的章。 */
  chapters: LedgerOverviewChapter[];
}

/** 单章详情里的一条完整记录。 */
export interface LedgerEventView {
  /** 文件里的 0-based 序号（追加顺序），供前端稳定跟踪展开状态。 */
  index: number;
  v: number;
  at: string;
  kind: string;
  status?: string;
  textHash?: string;
  chars?: number;
  summary?: string;
  run?: string;
  by?: string;
  data?: Record<string, unknown>;
  versionState: LedgerVersionState;
}

/** 单章履历详情。 */
export interface ChapterLedgerDetail {
  initialized: boolean;
  /** 工程里找不到该章正文文件。 */
  notFound?: boolean;
  no: number;
  title: string;
  chapterPath: string;
  /** 已保存正文的指纹；重读正文失败时省略。 */
  textHash?: string;
  /** 重读正文失败时的原因；存在时所有记录的 versionState 为 unknown。 */
  textError?: string;
  /** 读取履历文件失败时的原因。 */
  error?: string;
  /** 履历文件中的坏行行号（1 基）。 */
  bad: number[];
  /** 每类最后追加的一条（最近追加的类排前面）。 */
  latest: LedgerLatestItem[];
  /** 全部事件，按追加顺序倒排（最后追加的在前）。 */
  events: LedgerEventView[];
}
