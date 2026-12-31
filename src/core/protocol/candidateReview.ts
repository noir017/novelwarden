import type { CandidateMode, CandidateStatus, OriginState } from '../model/candidate';

/** 候选稿审阅请求失败的错误类别。 */
export type CandidateReviewErrorCode =
  | 'invalid'
  | 'notFound'
  | 'staleVersion'
  | 'conflict'
  | 'damaged'
  | 'busy'
  | 'io';

/** 待核对（歧义或原章消失）的原因。 */
export type CandidateUnmatchedReason =
  | 'missingOrigin'
  | 'ambiguousChapter'
  | 'ambiguousPlot'
  | 'unknownVolume';

/**
 * 候选稿与正式章节/细纲的关联关系：
 * - `chapter`：按精确正文相对路径匹配到正式章节；
 * - `plot`：新章按镜像细纲相对路径匹配到细纲（尚无正文）；
 * - `candidateOnly`：无同号正文与细纲，仅按卷与章号定位，不发明可打开的文件路径；
 * - `unmatched`：原章消失、同号歧义或分卷无法确认，单列进「待核对」，允许读稿但不可确认写回目标。
 */
export type CandidateBinding =
  | { kind: 'chapter'; chapterPath: string; plotPath?: string; volume: string }
  | { kind: 'plot'; plotPath: string; volume: string }
  | { kind: 'candidateOnly'; volume: string }
  | { kind: 'unmatched'; reason: CandidateUnmatchedReason; detail: string; volume: string };

/**
 * 工程级轻量索引中的一条待审稿记录（按稿号去重，不含正文、原稿、版本列表或匿名分享引用）。
 */
export interface CandidateIndexEntry {
  id: string;
  no: number;
  title: string;
  volume: string;
  mode: CandidateMode;
  binding: CandidateBinding;
  currentVersion: number;
  versionCount: number;
  updatedAt: string;
  by?: string;
  words: number;
  hasContent: boolean;
  origin: OriginState;
  status: 'open';
}

/** 索引损坏的候选稿记录（单列，不计入待审数，不开放写操作）。 */
export interface CandidateDamagedEntry {
  id: string;
  reason: string;
  versions: number[];
  no?: number;
  title?: string;
}

/** 独立候选稿索引（`candidateIndex` 消息载荷）。 */
export interface CandidateReviewIndex {
  initialized: boolean;
  /** 全部待审稿件份数（按稿号计数，不含损坏条目；一份稿多版仍计 1）。 */
  openCount: number;
  /** 可关联到章节、细纲或仅候选稿的待审稿，按最新版本时间倒序、同刻按稿号升序。 */
  items: CandidateIndexEntry[];
  /** 原章消失、同号歧义或分卷无法确认的待审稿，单列进「待核对」，同序排列。 */
  ambiguous: CandidateIndexEntry[];
  /** 索引损坏的条目，按稿号升序。 */
  damaged: CandidateDamagedEntry[];
  /** 按正文相对路径统计的待审稿件份数（仅含按路径精确匹配到正式章节的稿）。 */
  countsByChapterPath: Record<string, number>;
  /** 按细纲相对路径统计的待审稿件份数（仅含按镜像细纲路径匹配的新章稿）。 */
  countsByPlotPath: Record<string, number>;
}

/** 固定版本详情中的单版摘要（不含正文、内部路径或 sha）。 */
export interface CandidateVersionSummary {
  n: number;
  op: 'create' | 'write' | 'edit';
  at: string;
  by?: string;
  words: number;
  textHash: string;
}

/** 固定版本详情（`candidateDetail` 消息载荷，只回请求窗口，不含匿名分享引用）。 */
export interface CandidateReviewDetail {
  id: string;
  no: number;
  title: string;
  volume: string;
  mode: CandidateMode;
  state: 'open' | 'discarded';
  status: CandidateStatus;
  origin: OriginState;
  baseHash: string;
  version: number;
  currentVersion: number;
  isCurrent: boolean;
  text: string;
  textHash: string;
  fileHash: string;
  words: number;
  hasContent: boolean;
  at: string;
  by?: string;
  /** 同一份稿的全部版本摘要，按版本号倒序。 */
  versions: CandidateVersionSummary[];
  /** 是否允许作者主动选择对比原稿（新章为 false；盲写稿为 true 但默认不读原稿）。 */
  baseAvailable: boolean;
}

/** 对比对照来源：创建候选稿时存下的原稿，或同稿指定版本号。 */
export type CandidateComparisonSource =
  | { kind: 'base' }
  | { kind: 'version'; version: number };

/** 按需读取的同稿对照文本（`candidateComparison` 消息载荷，只回请求窗口，不含匿名分享引用）。 */
export interface CandidateReviewComparison {
  id: string;
  /** 正在阅读的固定版本号（右端/下端）。 */
  targetVersion: number;
  /** 对照来源（左端/上端）：创建时原稿或同稿指定版本。 */
  source: CandidateComparisonSource;
  /** 经校验的对照文本（左端/上端）。 */
  compareText: string;
  /** 对照文本指纹（原稿为 `base.fileHash`，版本为 `version.textHash`）。 */
  compareHash: string;
  /** 对照端字数。 */
  compareWords: number;
  /** 对比时的原稿状态（用于提示当前正文是否已变动或消失）。 */
  origin: OriginState;
  /** 候选稿模式（`copy` 从原稿改 / `rewrite` 盲写 / `new` 新章）。 */
  mode: CandidateMode;
  /** 对照端时间（原稿为创建时间，版本为该版交稿时间）。 */
  compareAt?: string;
  /** 对照端交稿人（版本对照时有）。 */
  compareBy?: string;
}
