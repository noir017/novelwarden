/**
 * 全书「需核对」按需连续性事实核对报告（C1）：只读、零模型调用、不写盘、不改变同步状态。
 *
 * 复用 `model/syncFresh.ts` 与 `model/continuity.ts` 的现有核对规则，统计覆盖全书所有已同步章节，
 * 独立于写前简报（`brief`）的窗口与字数预算截断。
 */

/** 一条命中的后文状态变更线索（与写前简报 `findFactFollowUps` 同口径）。 */
export interface ContinuityFollowUpView {
  chapter: number;
  /** 后文对应章的细纲路径（点击可跳回核对）。 */
  plotPath: string;
  /** 后文对应章的正文路径（如有）。 */
  chapterPath?: string;
  /** 卷名（未分卷为空串）。 */
  volume: string;
  /** 行首角色名（如有）。 */
  name?: string;
  /** 状态变更里的该句内容。 */
  text: string;
}

/** 已同步但无连续性事实的章节条目。 */
export interface ContinuityGapEntry {
  /** 稳定唯一键（`chapterPath`），同号不同卷互不冲突。 */
  id: string;
  no: number;
  label: string;
  volume: string;
  chapterPath: string;
  plotPath: string;
  /** 同步新鲜度：完全一致或仅微改。 */
  freshness: 'fresh' | 'minor';
}

/** 原句失效的连续性事实条目（正文里已找不到 `evidence`）。 */
export interface ContinuityBrokenEvidenceEntry {
  /** 稳定唯一键（`${chapterPath}#${factIndex}`），同号不同卷互不冲突。 */
  id: string;
  no: number;
  label: string;
  volume: string;
  chapterPath: string;
  plotPath: string;
  factIndex: number;
  statement: string;
  evidence: string;
  /** 后文已同步章节「状态变更」里讲同一件事的后续（直接挂在本条，不重复另起提醒）。 */
  followUps: ContinuityFollowUpView[];
  /** 超出展示上限而省略的后文相关状态变更候选条数（0 或缺省表示未省略）。 */
  followUpsOmitted?: number;
}

/** 原句仍在（或未附原句）但后文已同步章节「状态变更」出现相关变化的连续性事实条目。 */
export interface ContinuityFollowUpEntry {
  /** 稳定唯一键（`${chapterPath}#${factIndex}`），同号不同卷互不冲突。 */
  id: string;
  no: number;
  label: string;
  volume: string;
  chapterPath: string;
  plotPath: string;
  factIndex: number;
  statement: string;
  evidence?: string;
  followUps: ContinuityFollowUpView[];
  /** 超出展示上限而省略的后文相关状态变更候选条数（0 或缺省表示未省略）。 */
  followUpsOmitted?: number;
}

/** 原句附近的一处文本增删片段（A4 微改原文对照）。 */
export interface ContinuityTextChange {
  removed: string;
  inserted: string;
}

/** 微改章节里单条原句的基线对照结论。 */
export type ContinuityMinorEditStatus =
  | 'changed'
  | 'unchanged'
  | 'missingBaseline'
  | 'ambiguousQuote'
  | 'quoteMissingInBase';

/** 微改章节（`freshness === 'minor'`）带原句连续性事实的原文对照条目（A4）。 */
export interface ContinuityMinorEditEntry {
  /** 稳定唯一键（`${chapterPath}#${factIndex}`），同号不同卷互不冲突。 */
  id: string;
  no: number;
  label: string;
  volume: string;
  chapterPath: string;
  plotPath: string;
  factIndex: number;
  statement: string;
  evidence: string;
  /** 正文版本：同步新鲜度（此处恒为 `minor`）、同步基线指纹、当前正文指纹与改动字数。 */
  freshness: 'minor';
  sourceHash: string;
  currentHash: string;
  minorChars?: number;
  /** 原句是否仍在当前正文里。 */
  evidenceStands: boolean;
  /** 原句附近对照结果：有改动 / 仅远处微调 / 基线缺失 / 重复引文无法唯一定位 / 基线缺原句。 */
  status: ContinuityMinorEditStatus;
  /** 修改前的同步基线句段（`status === 'changed'` 时提供）。 */
  before?: string;
  /** 修改后的当前正文句段（`status === 'changed'` 时提供）。 */
  after?: string;
  /** 原句附近的具体增删片段（`status === 'changed'` 时提供）。 */
  changes?: ContinuityTextChange[];
  /** 重复引文时的出现次数（`status === 'ambiguousQuote'` 时提供）。 */
  matchCount?: number;
  /** 基线缺失或无法唯一定位时的说明。 */
  unverifiedReason?: string;
}

/** 全书连续性事实按需核对报告。 */
export interface ContinuityReviewReport {
  /** 已同步且有正文的章数（含同号不同卷各自按路径配对）。 */
  syncedChapters: number;
  /** 已同步章节中的连续性事实总条数。 */
  totalFacts: number;
  /** 附有原句且核对仍在正文里的事实条数。 */
  standingEvidenceCount: number;
  /** 已同步但无连续性事实的章节列表（按章号与路径升序）。 */
  gaps: ContinuityGapEntry[];
  /** 原句已不在对应章正文里的记录列表（按章号与路径升序）。 */
  brokenEvidence: ContinuityBrokenEvidenceEntry[];
  /** 原句仍在（或未附原句）但后文有相关状态变化的记录列表（不与 brokenEvidence 重复）。 */
  followUpChanges: ContinuityFollowUpEntry[];
  /** 微改章节（`minor`）带原句事实的原文对照列表（分列正文版本、原句是否仍在、原句附近改动或无法核实原因）。 */
  minorEditChecks?: ContinuityMinorEditEntry[];
  /** 说明文案：明确缺少记录不代表剧情矛盾，且本视图只读。 */
  note: string;
}
