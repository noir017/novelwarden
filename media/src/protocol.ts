/**
 * 前端与后端的唯一契约：直接从 core 的协议定义里取类型。
 *
 * 改造前这是一句注释约定（「改协议要同时改 view.js」），漏改只能靠手测发现；
 * 现在 `npm run typecheck` 会替我们盯着——后端往 `OutMessage` 里加一个分支、
 * 改一个字段名，前端对不上就编译不过。
 *
 * 全部走 `import type`：只有类型跨过这条边界，一行运行时代码都不会被打包进来
 * （core 是 Node 侧的，带进浏览器会立刻炸）。
 */
export type {
  AgentElicitationCard,
  AgentPermissionCard,
  AgentSessionPhase,
  AgentSessionStateView,
  ArchitectureRow,
  ArtifactKind,
  BookInspection,
  BookView,
  IdeaDefaults,
  ThreadLineView,
  ThreadsView,
  ThreadUnfiledView,
  TimelineCalendarView,
  TimelineChapterView,
  TimelineGroupView,
  TimelineIssueView,
  TimelineSegmentView,
  CastConflictView,
  CastEntry,
  CastSummary,
  PlotPipelineView,
  PlotSummaryView,
  CharacterAction,
  DirListing,
  EditorFileView,
  EditorFileCheck,
  ChapterAction,
  ChapterIndexEntry,
  EditorCrumb,
  EditorFileLabel,
  EditorOpenIntent,
  EditorPane,
  FailureView,
  FileAction,
  FileOpResult,
  FsEntry,
  GitSyncPhase,
  GitSyncStatus,
  InMessage,
  LogEntry,
  LogLevel,
  LoreSummary,
  LoreThinEntry,
  LoreUnfiledEntry,
  NextStepView,
  OutMessage,
  ProjectAction,
  ProjectPlotNode,
  ProjectDirNode,
  ProjectFile,
  ProjectFileNode,
  ProjectNode,
  ProjectTree,
  VolumeView,
  SendPayload,
  SerializedArtifact,
  SerializedAttachment,
  SerializedDigest,
  SerializedModel,
  SerializedProvider,
  SerializedSegment,
  SerializedSession,
  SerializedToolCall,
  SerializedTurn,
  SessionListItem,
  SettingsPayload,
  SkillInspectionView,
  SkillRow,
  SkillsView,
  Tab,
  TaskSnapshot,
  VersionView,
  WorkspaceItem,
  WorkspaceRecent,
  ViewState,
  WorkbenchSection,
  WorkbenchView,
} from '../../src/core/protocol';

/** 全书查找替换（`core/protocol/bookFind.ts`）。 */
export type {
  BookFindFile,
  BookFindHit,
  BookFindQuery,
  BookFindResult,
  BookFindScope,
  BookFindSkip,
  BookReplaceRequest,
  BookReplaceSkipReason,
  BookReplaceSummary,
} from '../../src/core/protocol';

/** 存档点（`core/protocol/checkpoints.ts`）。 */
export type {
  CheckpointDiffEntry,
  CheckpointDiffView,
  CheckpointFileStatus,
  CheckpointView,
  RestoreCheckpointRequest,
} from '../../src/core/protocol';

/**
 * 全书查找替换的范围表与上限：面板上的勾选框写着「角色卡」，后端搜的就得是角色卡那个区。`bookFindScope.ts` 是纯数据、
 * 零 import，打进浏览器产物是安全的。
 */
export {
  BOOK_FIND_LIMIT,
  BOOK_FIND_SCOPES,
  BOOK_FIND_SCOPE_HINT,
  BOOK_FIND_SCOPE_LABEL,
  DEFAULT_BOOK_FIND_SCOPES,
  isBookFindScope,
} from '../../src/core/model/bookFindScope';

/** 新建一本书时文件夹叫什么：表单上预览的与后端真建的同一个名字。`bookDir.ts` 是纯函数、零 import。 */
export { bookDirName } from '../../src/core/model/bookDir';

/** 「转到…」（Ctrl+P）的索引（`core/protocol/quickOpen.ts`）。 */
export type {
  QuickOpenChapter,
  QuickOpenCharacter,
  QuickOpenDoc,
  QuickOpenDocKey,
  QuickOpenDraft,
  QuickOpenIndex,
  QuickOpenLore,
} from '../../src/core/protocol';

/** 「名词补全」的名词表（`core/protocol/nameIndex.ts`）。 */
export type { NameEntry, NameIndex, NameSource } from '../../src/core/protocol';
export type { AnnotationOp, AnnotationOverviewFile, AnnotationOverviewItem } from '../../src/core/protocol';

/** 编辑区「叙事线总览」标签的矩阵（`core/protocol/threadsOverview.ts`，叙事线重做三期）。 */
export type {
  ThreadsOverview,
  ThreadsOverviewChapter,
  ThreadsOverviewChapterState,
  ThreadsOverviewCell,
  ThreadsOverviewEvent,
  ThreadsOverviewForeshadow,
  ThreadsOverviewGroup,
  ThreadsOverviewLine,
  ThreadsOverviewSpan,
} from '../../src/core/protocol';

/** 编辑区「时间线总览」标签的数据（`core/protocol/timelineOverview.ts`，2026-10-24）。 */
export type {
  TimelineOverview,
  TimelineOverviewCard,
  TimelineOverviewDay,
  TimelineOverviewEvent,
  TimelineOverviewThread,
} from '../../src/core/protocol';

/**
 * 创作流水线的类型与那几张对照表。
 *
 * 与 `tiers.ts` 同一套理由：**标签、命令表、状态机推荐必须与后端同源**。
 * 前端自己抄一份的话，界面上会出现一个后端不认的命令，点了什么都不发生。
 * `model/pipeline.ts` 是纯类型 + 纯函数、**零 import**，打进浏览器产物是安全的。
 */
export {
  CAPABILITIES,
  CAPABILITY_HINT,
  CAPABILITY_LABEL,
  PLOT_STAGE_LABEL,
  CREATION_STAGES,
  DEFAULT_CAPABILITY,
  STAGE_CAPABILITIES,
  STAGE_LABEL,
  STAGE_QUESTION,
  chapterLabel,
  plotLabel,
  plotOfTarget,
  settingOfTarget,
  SETTING_DOCS,
  SETTING_DOC_LABEL,
  commandOf,
  commandsFor,
  labelOf,
  outputKindOf,
  targetKey,
  // 调用次数与批次切分：弹窗的实时说明与后端的确认框必须是同一个算法（第 4 条）。
  CONFIG_CALLS,
  PLOT_BATCH,
  describeCalls,
  planPlotBatches,
  // 「2980 / 3000 字 · 已达标」：气泡上那一行与落盘卡片是同一句（W7）。
  describeWriteLength,
  // 章节工作台工具条的按钮提示与主按钮报同一个调用次数（W6、D16）。
  ONE_CALL,
  WRITE_CALLS,
  // 定稿与批量写章（四期）：弹窗、章节条与后端确认框同源（第 4 条）。
  FINALIZE_CALLS,
  WRITE_BATCH_DEFAULT,
  WRITE_BATCH_MAX,
  planWriteBatch,
  // 审稿与修稿（五期）：章节条、报告卡上的调用次数与后端同一份。
  REVIEW_CALLS,
  REVISE_CALLS,
  // 设定名录：建条目、整合这一条的右键菜单与后端确认框同一个数。
  LORE_ENTRY_CALLS,
  // 写 1 次、转写 1 次（2026-10-25 起改成转写）：「记设定」右键菜单与后端确认框同一个数。
  TRANSCRIBED_CALLS,
  // 完善设定：展开一条的右键菜单与后端问要求的那一句同一个数；单条设定目标的说法也同源。
  LORE_EXPAND_CALLS,
  // 完善设定三期：「全部展开」与后端确认框同一个数；写前提醒在弹窗与确认框里同一句。
  loreExpandCalls,
  describeThinLore,
  // 叙事线：排线、判一章的调用次数，叙事线页签上的按钮提示与后端确认框同一个数（2026-10-25 起含转写）。
  THREAD_PLAN_CALLS,
  THREADS_JUDGE_CALLS,
  // 叙事线二期：写前检查的两类提醒（伏笔逾期、线断了），批量写章弹窗与后端确认框同一个算法、同一句。
  threadRemindersFor,
  describeThreadReminders,
  unrecordedBefore,
  // 节奏体检（2026-11-27）：工程页「叙事线」页签最上面那几行、总览悬停与写前检查同一句。
  describeRhythmIssue,
  describeTarget,
  loreOfTarget,
  // 续写大纲（2026-10-24）：工程页右键上的「续写（第 a–b 章）」与后端真续的那一段是同一个算法。
  OUTLINE_TARGET,
  outlineNextRange,
} from '../../src/core/model/pipeline';

/**
 * 审稿报告（五期 W10）。标签、能勾哪几条、定位引文的归一化都必须与后端同源：报告里说找得到的
 * 引文，点下去就得在编辑器里选得中。`review.ts` 是纯类型 + 纯函数、零 import，打进浏览器产物是安全的。
 */
export {
  AUTHOR_CATEGORY,
  GOAL_STATUS_LABEL,
  SEVERITY_LABEL,
  describeReport,
  locateQuote,
  pickableIds,
} from '../../src/core/model/review';
export type { ReviewGoal, ReviewIssue, ReviewIssueEdit, ReviewReport } from '../../src/core/model/review';

/**
 * 批注：模式表、轮到谁的叫法、定位与选区换算都与后端同源——编辑区里按没保存的字定位，用的是 agent 那边 `list` 同一个函数。
 * `annotation.ts` 是纯类型 + 纯函数（只 import 同样零 import 的 review.ts），打进浏览器产物是安全的。
 */
export {
  ANCHOR_CONTEXT_CHARS,
  ANNOTATION_MODES,
  ANNOTATION_NOTE_MAX,
  ANNOTATION_SCOPE_RULE,
  ANNOTATION_STATUS_LABEL,
  AUTHOR_NAME,
  clipQuoteText,
  isAuthorReply,
  locateAnnotation,
  makeAnchor,
  modeSpec,
  paragraphAt,
} from '../../src/core/model/annotation';
export type {
  Annotation,
  AnnotationAnchor,
  AnnotationMode,
  AnnotationModeSpec,
  AnnotationReply,
  AnnotationStatus,
} from '../../src/core/model/annotation';

/**
 * 段级 diff（五期 W11）：独立版的合并视图按它对齐两个版本、拼合并结果。纯函数、零 import；
 * 算法在 core 里单测，前端不另写一份。
 */
export { changeCount, diffParagraphs, joinMerge, sideText } from '../../src/core/model/paragraphDiff';
export type { MergeSegment } from '../../src/core/model/paragraphDiff';

/**
 * 查找替换的匹配口径（大小写、正则、零长度、`$1`）。内置编辑器的查找条（`editor/findCore.ts` 原样转出）与
 * 后端的全书查找替换必须是同一份——同一个查找串在一份文件里与在全书里找到的得是同一批。`textFind.ts` 是纯函数、
 * 零 import，打进浏览器产物是安全的。
 */
export {
  MATCH_LIMIT,
  compileSearch,
  escapeRegExp,
  expandReplacement,
  findMatches,
  replaceAllIn,
  replaceSelectedIn,
  replacementFor,
} from '../../src/core/model/textFind';
export type {
  CompiledSearch,
  FindMatch,
  FindOptions,
  FindResult,
  ReplaceAllEdit,
  SelectedReplace,
} from '../../src/core/model/textFind';
export type {
  BookStage,
  CallEstimate,
  PlotBatchPlan,
  WriteBatchMode,
  WriteBatchPlan,
  Capability,
  CreationAction,
  CreationStage,
  CreationTarget,
  NextStepPlan,
  PipelineProgress,
  PlotStage,
  SettingDoc,
  StageCommand,
} from '../../src/core/model/pipeline';

/**
 * 模型分档的类型与那几张对照表。
 *
 * 标签（档位名、任务名、内置默认映射）**必须与后端同源**：设置页上写着
 * 「定稿 → 快速档」，跑起来却是另一档，作者就再也不信这张表了。
 * 所以这里连值一起 import（不是 `import type`）——`tiers.ts` 是纯数据 +
 * 纯函数，没有任何 Node 依赖，打进浏览器产物是安全的。
 */
export {
  DEFAULT_TASK_TIERS,
  LLM_TASKS,
  MODEL_TIERS,
  TASK_HINT,
  TASK_LABEL,
  TIER_HINT,
  TIER_LABEL,
  isModelTier,
} from '../../src/core/model/tiers';
export type { LlmTask, ModelTier, TaskTarget } from '../../src/core/model/tiers';

/**
 * 思考深度的档位与说法。与分档同一套理由：下拉框上写着「深思考」而后端
 * 按别的档发请求，作者就再也不信这个开关了。`thinking.ts` 是纯数据 +
 * 纯函数、零 import，打进浏览器产物是安全的。
 */
export {
  DEFAULT_THINKING_DEPTH,
  THINKING_DEPTHS,
  THINKING_HINT,
  THINKING_LABEL,
  isThinkingDepth,
} from '../../src/core/model/thinking';
export type { ThinkingDepth } from '../../src/core/model/thinking';

/**
 * 上下文详细度的级别、说法与每一级带多少。同一套理由：下拉框上写着「精简」而后端按别的级别装，
 * 作者就再也不信这个开关了。`contextDetail.ts` 是纯数据 + 纯函数、零 import，打进浏览器产物是安全的。
 */
export {
  CONTEXT_DETAILS,
  CONTEXT_DETAIL_HINT,
  CONTEXT_DETAIL_LABEL,
  DEFAULT_CONTEXT_DETAIL,
  describeContextDetail,
  isContextDetail,
  normalizeContextDetail,
} from '../../src/core/model/contextDetail';
export type { ContextDetail } from '../../src/core/model/contextDetail';

/**
 * 调模型之前的确认框（与工程页批量表单）上那两个下拉框：作者为这一次挑模型与详细度。「按分档」那一项的说法与后端、
 * VS Code 的 QuickPick 同一份。`callChoice.ts` 只 import 零 import 的 `contextDetail.ts`，打进浏览器产物是安全的。
 */
export { TIERED_LABEL } from '../../src/core/model/callChoice';
export type { CallChoice, CallPrompt } from '../../src/core/model/callChoice';

/**
 * 写作技能的阶段、来源与不兼容原因的说法。与分档同一套理由：设置页上写着「写正文」而后端按
 * 别的阶段带，作者就再也不信这张表了。`writingSkill.ts` 零运行时 import，打进浏览器产物是安全的。
 */
export {
  SKILL_SOURCE_LABEL,
  SKILL_STAGES,
  SKILL_STAGE_LABEL,
  isSkillStage,
} from '../../src/core/model/writingSkill';
export type { SkillSource, SkillStage } from '../../src/core/model/writingSkill';

/**
 * 正文的分段格式与一键排版。回车插什么、「一键排版」排成什么样、标题栏「段落格式」的说法、段落聚焦认哪一段，
 * 都必须与后端认的 `paragraphStyle` 同源。`paragraphFormat.ts` 是纯函数、零 import，打进浏览器产物是安全的。
 */
export {
  DEFAULT_PARAGRAPH_STYLE,
  PARAGRAPH_STYLES,
  PARAGRAPH_STYLE_HINT,
  PARAGRAPH_STYLE_LABEL,
  fullWidthPunct,
  isHeadingLine,
  isParagraphStyle,
  isSceneBreakLine,
  layoutProse,
  paragraphBreak,
  paragraphGap,
  paragraphIndent,
} from '../../src/core/model/paragraphFormat';
export type { ParagraphStyle, PunctEdit } from '../../src/core/model/paragraphFormat';

/**
 * 写作体检（独立版内置编辑器，`editor/check.ts`）：比喻词表与上限、找词的位置、拉丁缩写——**与写完一章之后数的是同一个
 * 函数**（生成链的 `countSimiles` / `countBanned` / `latinAcronyms` 都建在这几个找位置的函数上）。禁用词与敏感词表由后端
 * 算好推来（`checkTerms`）。`manuscriptCheck.ts` 是纯函数、零 import，打进浏览器产物是安全的。
 */
export {
  SIMILE_LIMIT,
  SIMILE_WORDS,
  foldLatin,
  latinAcronymRanges,
  locateTerms,
} from '../../src/core/model/manuscriptCheck';
export type { TermHits } from '../../src/core/model/manuscriptCheck';
export type { CheckSensitiveTerm, CheckTermsView } from '../../src/core/protocol';

/** 托管 ACP agent 协议与配置类型（纯类型，零运行时代码）。 */
export type {
  AgentCommand,
  AgentHarnessStatus,
  AgentMcpServer,
  AgentOption,
  AgentOptionValue,
  AgentPermissionRequest,
} from '../../src/core/acp/types';
export type { AgentsSettings } from '../../src/core/config';
export type {
  AgentTurnError,
  AgentTurnUsage,
  SessionAgent,
  TurnPlanEntry,
} from '../../src/core/model/session';
