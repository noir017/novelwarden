import type { LlmTask, ModelTier, TaskTarget } from '../model/tiers';
import type { ThinkingDepth } from '../model/thinking';
import type { ContextDetail } from '../model/contextDetail';
import type { CallChoice } from '../model/callChoice';
import type {
  ChatMode,
  CreationTarget,
  WriteMode,
} from '../model/pipeline';
import type { SerializedProvider } from './out';
import type { ParagraphStyle } from '../model/paragraphFormat';
import type { BookFindQuery, BookReplaceRequest } from './bookFind';
import type { RestoreCheckpointRequest } from './checkpoints';
import type { AnnotationOp } from './annotations';
import type { ImpactTarget } from './impactPreview';
import type { UsageEvent } from './usage';
import type { ExportBookGuard, ExportBookScope } from './exportBook';
import type {
  CandidateApplyRequest,
  CandidateComparisonSource,
  CandidateDiscardRequest,
} from './candidateReview';

export type Tab = 'chat' | 'agent' | 'project' | 'files' | 'versions' | 'history' | 'settings' | 'logs';

export interface SendPayload {
  text: string;
  mode: ChatMode;
  target: CreationTarget;
  targetNo: number;
  /**
   * 写正文的写法：`write`（新写）、`continue`（接着写并追加）、`rewrite`（隔离旧稿重写）。
   */
  writeMode?: WriteMode;
  attachments: SerializedAttachment[];
  excludedIds: string[];
}

export interface SerializedAttachment {
  id: string;
  kind: string;
  label: string;
  relPath?: string;
  range?: { start: number; end: number };
  text?: string;
}

export type EditorPane = 'main' | 'draft';

/**
 * 打开文件时前端带上、后端在 `editorOpen` 里**原样带回**的两个标记。后端不看它们，内置编辑器据此决定
 * 新开一个标签还是复用一个（`media/src/editor/pane.ts` 的 `upsertFile`）。插件壳没有内置编辑器，带了也只是被忽略。
 */
export interface EditorOpenIntent {
  /**
   * 单击打开（工程页 / 文件页的一行）：临时标签——每块编辑区最多一个，下一次单击打开别的文件时换掉它；
   * 在里面编辑、保存，或双击就转正。不带 = 正常标签（落盘后自动打开、点引文、「并排看细纲」、双击那一行）。
   */
  preview?: boolean;
  /** 没改过就在原位置换掉这一份（上一章 / 下一章）：新的一份占它的位置。改过了就另开一个标签。 */
  replace?: string;
}

/** `checkEditorFiles` 的一项：编辑器里开着的一份文件，以及编辑器知道的它在磁盘上的 hash。 */
export interface EditorFileCheck {
  path: string;
  hash: string;
}

/** 章节工作台工具条上的按钮。 */
export type ChapterAction = 'write' | 'continue' | 'rewrite' | 'finalize';

/** Webview → 扩展 */
export type InMessage =
  | { type: 'ready' }
  | { type: 'switchTab'; tab: Tab }
  /**
   * 前端同时摆着好几页（独立版工作台：左侧栏一页、右侧对话栏一页、底部日志、设置标签、会话下拉）：
   * 此刻看得见的全部页签（手机上被盖住的左侧栏那一页不算）。后端按它推数据；不发就只认 `switchTab` 的那一页。
   */
  | { type: 'visibleTabs'; tabs: Tab[] }
  | { type: 'send'; payload: SendPayload }
  | { type: 'stop' }
  | { type: 'retry'; turnId: string; payload: SendPayload }
  /**
   * `follow`：独立版对话栏「跟随编辑器」替作者发的（编辑区当前那一章变了）。只换会话的目标，不把页签切到对话、
   * 不替作者打开收起的对话栏——作者没点任何东西。
   */
  | { type: 'setTarget'; target: CreationTarget; follow?: boolean }
  | { type: 'selectPlot'; plotRelPath: string; follow?: boolean }
  | { type: 'requestPipeline'; plotRelPath?: string }
  | { type: 'editTurn'; turnId: string; text: string }
  | { type: 'deleteTurn'; turnId: string; sessionId?: string }
  /**
   * 「复制完整上下文」：要这一轮发给模型的完整消息（`ChatTurn.contextMessages`）。回的是
   * `contextText`，带同一个 `requestId`——回复是广播，两个视图都收得到，只有点的那一边认它。
   */
  | { type: 'copyContext'; turnId: string; requestId: string }
  | { type: 'openSession'; id: string }
  /**
   * 新建会话。不带 `agentHarnessId` 是普通单步创作会话；带上则新建绑定该托管 ACP agent 的会话
   * （换 agent = 新会话，旧会话原样保留）。
   */
  | { type: 'newSession'; agentHarnessId?: string }
  | { type: 'deleteSession'; id: string }
  | { type: 'renameSession'; id: string }
  | { type: 'pickAttachment'; target?: 'chat' | 'agent' }
  /**
   * 「加入选区」。有内置编辑器的页面（独立版）在那里选着字时，前端直接把选区带上来（`selection`，路径是工作区相对路径、
   * 行号 1-based 闭区间）——宿主取不到网页里的选区。不带就交给宿主：插件读 VS Code 编辑器的选区，独立版弹粘贴框。
   */
  | { type: 'addSelection'; selection?: { relPath: string; text: string; start: number; end: number }; target?: 'chat' | 'agent' }
  | { type: 'openFile'; path: string }
  /** `preview` / `replace` 见 {@link EditorOpenIntent}：后端原样带回 `editorOpen`。 */
  | { type: 'openEditor'; path: string; pane?: EditorPane; preview?: boolean; replace?: string }
  /**
   * 打开这一章的草稿（没有就建）。`path` 是**章节**路径。不带 `pane` 是并排开（第二块）；带了就开在那一块，
   * `replace` 同 {@link EditorOpenIntent}——独立版标题栏「正文｜细纲｜草稿」在同一个标签里换（2026-12-14 P2）。
   */
  | { type: 'openDraft'; path: string; pane?: EditorPane; replace?: string }
  /**
   * 内置编辑器工具栏的「细纲」（2026-10-23）：并排打开这一章的细纲，还没有就按模板建一份。`path` 是**章节**路径，
   * 与 `openDraft` 一样由后端在真实章节列表里认这一章、推出细纲的落点。`pane` / `replace` 同 `openDraft`。
   */
  | { type: 'openPlot'; path: string; pane?: EditorPane; replace?: string }
  /**
   * 打开一章（W6 章节工作台）：正文在主区、这一章的细纲并排在旁边（还没有细纲就按模板建一份；上一次并排开的是
   * 草稿就开这一章的草稿）。宿主没有「并排打开」这一项能力时只开一份。收的是这一章的细纲路径（还没有细纲时是它
   * 应该在的位置）或章节路径。
   * `preview`：工程页单击那一行的名字，两份都开成临时标签（原样带回 `editorOpen`）。
   * `beside: false`：这个窗口眼下没有第二块编辑区（窄屏），只开正文、不并排开细纲或草稿。
   */
  | { type: 'openChapter'; plotRelPath: string; preview?: boolean; beside?: boolean }
  /**
   * 章节工作台工具条上的按钮：对这一章做一件事。`write` / `continue` / `rewrite` 等于对这一章
   * 按下主按钮（切到它的正文层、按那种写法发一轮生成），`finalize` 走定稿。`plotRelPath` 给细纲路径或正文路径都认。
   */
  | { type: 'chapterAction'; plotRelPath: string; action: ChapterAction }
  /**
   * 内置编辑器保存。`baseHash` 是乐观锁基线（不带 = 作者明确选了强制保存）。带了基线而磁盘上已经没有这个
   * 文件（被删、被改名）时**不在原路径重建**，回 `editorDiskGone`；作者答应重建之后才带 `recreate: true` 再发一次。
   *
   * `requestId` 原样带在回执（`editorSaved` / `editorConflict` / `editorDiskGone` / `editorError`）上：回执是广播的，
   * 同一份开在两个窗口里时各认各的。断线时没收到回执的，连上之后带同一个号重发。
   */
  | { type: 'saveFile'; path: string; text: string; baseHash?: string; recreate?: boolean; requestId?: string }
  | { type: 'reloadFile'; path: string }
  /**
   * 内置编辑器核对磁盘：两块编辑区里打开着的每份文件，带编辑器知道的那份磁盘版本的 hash（已经标成
   * 「磁盘上没了」的给空串）。后端只读这几份：对不上的回 `editorDiskChanged`，读不到的回 `editorDiskGone`，
   * 对得上的不回。前端在每条 `state` 之后去抖、窗口重新拿到焦点 / 页面重新可见时发。
   * **不复用 `editorOpen`**——那条会把标签切成当前的、抢焦点。
   */
  | { type: 'checkEditorFiles'; files: EditorFileCheck[] }
  /**
   * 内置编辑器冲突条「对比合并…」：编辑器里的这一份（`text`）与磁盘上此刻的那一份逐段挑（左边磁盘上的、
   * 右边编辑器里的，`Host.mergeTexts`）。采纳后回 `editorReplace`（带 `base`：乐观锁基线换成磁盘那份）；
   * 放弃什么都不回。宿主没有合并视图时只回一句说明。
   */
  | { type: 'mergeWithDisk'; path: string; text: string; requestId: string }
  /** 历史版本（`workspace/history.ts`，连同这份文件在各存档点里的样子）：列出来，回 `versions`。 */
  | { type: 'listVersions'; path: string }
  /** 读某一版的全文（快照，`cp:` 开头的存档点里那一份，或 `git:` 开头的 git 提交里那一份），回 `versionText`（同一个 `requestId`）。 */
  | { type: 'readVersion'; path: string; id: string; requestId: string }
  /**
   * 「现在存一版」：把**磁盘上当前**这份强制存一个快照（编辑器里没保存的修改不算），之后重推 `versions`。
   * `quiet`：「版本」侧栏与对比标签把一版（或一处）放回编辑区之前顺手发的那一次——不说话（成了、一样不重复存都不弹
   * 提示），只保证换进来的内容存下去之前，被它盖掉的那一份已经在历史里（节流拦不住它）。
   * `unsaved`：「恢复整份」时编辑器里还没保存的那一份——磁盘上那一份之后它也存一版（带备注），整份换掉之后照样找得回来。
   */
  | { type: 'saveVersion'; path: string; quiet?: boolean; unsaved?: string }
  /**
   * 存档点（工程页「存档点…」，`protocol/checkpoints.ts`）：列出来，回 `checkpoints`。
   */
  | { type: 'listCheckpoints' }
  /** 存一个手动存档点（备注可以空），之后重推 `checkpoints`。 */
  | { type: 'createCheckpoint'; note: string }
  /** 给一个存档点写备注（空着留原来那句）；自动的写了备注就留住（变成手动，不再被裁掉）。之后重推 `checkpoints`。 */
  | { type: 'noteCheckpoint'; id: string; note: string }
  /** 这个存档点跟现在比，回 `checkpointDiff`。 */
  | { type: 'checkpointDiff'; id: string }
  /** 退回（单份或整本，面板上点了两下）。先存一个「退回之前」，逐份写回，之后重推 `checkpoints` 与 `checkpointDiff`。 */
  | { type: 'restoreCheckpoint'; request: RestoreCheckpointRequest }
  /**
   * 撤销外部 agent 的一步（对话页 MCP 气泡里那一行工具调用上的按钮）：照那一行记的改动账逐份放回改之前那一版
   * （`features/agentUndo.ts`）。`dirty` 是编辑器里开着、有未保存修改的文件，跳过。之后重推那一行（`toolResult`）与状态。
   */
  | { type: 'undoAgentStep'; turnId: string; callId: string; dirty?: string[]; sessionId?: string }
  /**
   * 撤销托管 agent（或 MCP 气泡）这一轮里所有未撤销的 MCP 写盘步骤：按发生顺序倒序逐个撤，
   * 复用 `features/agentUndo.ts` 的规则（之后又被改过的跳过、撤之前先存一版）。`dirty` 为编辑器未保存文件。
   */
  | { type: 'undoAgentTurn'; turnId: string; dirty?: string[]; sessionId?: string }
  /**
   * 全书查找替换（独立版「编辑 → 全书查找替换…」，`protocol/bookFind.ts`）：按范围逐份读盘找，回 `bookFindResult`
   * （同一个 `requestId`）。带 `query.replacement` 就是「预览替换」：每一处多带换成什么、每份文件带读到时的 hash。
   * 前端在输入停顿之后才发，新的一次发出之前先 `cancelBookFind` 上一次（后端在两份文件之间看一眼，叫停了就不回话）。
   */
  | { type: 'bookFind'; requestId: string; query: BookFindQuery }
  | { type: 'cancelBookFind'; requestId: string }
  /**
   * 「替换所选」：预览里勾着的那几处，经网关逐份写（`review: false`，带预览时的 hash 当乐观锁，每份先强制存一版历史；
   * `dirty` 里的那几份——编辑器里有未保存的修改——跳过）。回 `bookReplaceDone`（汇总）。
   */
  | { type: 'bookReplace'; requestId: string; request: BookReplaceRequest }
  | { type: 'listDir'; dirs: string[]; ephemeral?: boolean }
  | { type: 'openExternal'; path: string }
  | { type: 'requestSummary'; plotRelPath: string }
  /**
   * 「转到…」（独立版 Ctrl+P）打开时要一份索引：章节、角色卡、设定、架构几件与大纲 / 文风 / 叙事线 /
   * 全文大纲、草稿（`views/quickOpen.ts`）。回 `quickOpenIndex`，带同一个 `requestId`——回复是广播，
   * 两个视图都收得到，只有发问的那一边认它。按需要，不常驻推送。
   */
  | { type: 'requestQuickOpen'; requestId: string }
  /**
   * 内置编辑器「编辑敏感词表…」（体检面板、「视图 → 体检」）：`.novelwarden/sensitive.txt` 不在就经网关新建一份
   * 带说明注释的模板（`mode: 'create'`，同名不覆盖），然后在编辑器里打开它。还不是小说工程时只说一句。
   */
  | { type: 'editSensitiveWords' }
  /**
   * 内置编辑器「名词补全」要名词表（角色卡的名字与别名、设定条目的标题与关键词、名录里出现过还没建条目的名字，
   * `views/nameIndex.ts`）。回 `nameIndex`，带同一个 `requestId`（回复是广播，只有发问的那一边认它）。`have` 是前端
   * 手上那一份的 `sig`：对得上就只回 `sig`、不带表。按需要，不常驻推送。
   */
  | { type: 'requestNameIndex'; requestId: string; have?: string }
  /**
   * 批注（`protocol/annotations.ts`）：编辑区开着的那份文件要它的批注，回 `annotations`（同一个 `requestId`）。`have` 是前端手上
   * 那一份的 `sig`：对得上只回 `sig`。磁盘上变过时前端在 `state` 推送之后重问。
   */
  | { type: 'requestAnnotations'; requestId: string; path: string; have?: string }
  /** 批注面板「全书」那一页：全书有批注的文件，按磁盘定位好。回 `annotationsOverview`（同一个 `requestId`）。 */
  | { type: 'requestAnnotationsOverview'; requestId: string }
  /**
   * 加、改、回复、完成、重新圈定一条批注。经网关写批注文件（存历史版本），不调模型。
   * 回 `annotationOpDone`（同一个 `requestId`），随后广播那一份的新 `annotations`。
   */
  | { type: 'annotationOp'; requestId: string; path: string; op: AnnotationOp }
  /**
   * 内置编辑器「叙事线总览」标签（叙事线重做三期）要矩阵：章 × 线，线按种类分组、每条线下面是它的伏笔、最后是「未归属的
   * 伏笔」（`views/threads.ts` 的 `buildThreadsOverview`，纯读盘、不调模型）。回 `threadsOverview`，带同一个 `requestId`
   * （回复是广播，只有发问的那一边认它）。按需要，不常驻推送。
   */
  | { type: 'requestThreadsOverview'; requestId: string }
  /**
   * 工程页章节行右键「预览写前简报」：外部 agent 只传章号调 `brief` 拿到的原样（`views/briefPreview.ts`，只读、不调模型、不写盘，
   * 不进 MCP 会话的去重账）。回 `briefPreview`，带同一个 `requestId`。
   */
  | { type: 'requestBriefPreview'; requestId: string; chapter: number }
  /**
   * 工程页角色、设定行右键「按章看…」：写第 `chapter` 章时这张卡（这条设定）按章切好的样子（`views/slicePreview.ts`，只读、不调模型、
   * 不写盘）。回 `slicePreview`，带同一个 `requestId`。
   */
  | { type: 'requestSlicePreview'; requestId: string; relPath: string; chapter: number }
  /**
   * 工程页章节、细纲、角色、设定行右键「查看改动影响」：改这一份之后后文哪几章、哪几份档案可能受影响
   * （`views/impact.ts` 的 `buildImpact`，与 MCP `impact` 同一口径；只读、不调模型、不写盘）。回 `impactPreview`，带同一个 `requestId`。
   */
  | { type: 'requestImpactPreview'; requestId: string; target: ImpactTarget; after?: number; limit?: number }
  /**
   * 工程页「需核对」按需核对全书连续性事实（`views/continuityReview.ts`，只读、不调模型、不写盘）：
   * 列出已同步但无事实的章节、原句失效的记录与后文有状态变化的记录。回 `continuityReview`，带同一个 `requestId`。
   */
  | { type: 'requestContinuityReview'; requestId: string }
  /** 回收站弹窗：列出 `.trash/` 中可找回的文件（只读，不提供永久删除）。 */
  | { type: 'listTrash' }
  /** 回收站弹窗：预览某条文件的可读文本及恢复范围/冲突检查（只读，带编辑器未保存路径列表）。 */
  | { type: 'previewTrash'; trashRel: string; requestId: string; dirty?: string[]; targetPath?: string }
  /** 回收站弹窗：确认后经工程写盘网关恢复到原路径（目标存在或未保存时停止，不覆盖）。 */
  | {
      type: 'restoreTrash';
      trashRel: string;
      requestId: string;
      dirty?: string[];
      /** 预览时核对过的目标路径（旧条目有歧义时必须显式选定，非歧义条目用于防目标漂移）。 */
      targetPath?: string;
      /** 预览时核对过的回收站副本内容指纹（sha256），防止预览与执行之间内容被替换。 */
      contentHash?: string;
    }
  /** 回收站弹窗：专用操作，校验索引/原稿/各版本指纹后整份恢复候选稿（不经通用文件写回接口）。 */
  | {
      type: 'restoreTrashCandidate';
      trashRel: string;
      requestId: string;
      /** 预览时核对过的候选稿整份校验指纹，防止预览与执行之间目录内容被改动。 */
      bundleHash?: string;
    }
  /** 导出 TXT 弹窗：按全书、单卷或起止章号预览导出范围、统计与覆盖状态（只读、零调用）。 */
  | { type: 'previewExportBook'; requestId: string; scope?: ExportBookScope; dirty?: string[] }
  /** 导出 TXT 弹窗：按预览范围导出纯文本（目标存在且未确认覆盖时不写盘）。 */
  | {
      type: 'runExportBook';
      requestId: string;
      scope: ExportBookScope;
      overwrite?: boolean;
      guard?: ExportBookGuard;
      dirty?: string[];
    }
  /** 作者审阅候选稿：请求当前工程的轻量候选稿索引（只读、零调用），回 `candidateIndex`。 */
  | { type: 'requestCandidateIndex'; requestId?: string }
  /** 作者审阅候选稿：按合法稿号与正整数版号读取固定版本全文与摘要（只读、只回请求窗口），回 `candidateDetail`。 */
  | { type: 'requestCandidateDetail'; requestId: string; id: string; version: number }
  /** 作者审阅候选稿：按需读取同稿对照文本（创建时原稿或同稿指定版本，只读、只回请求窗口），回 `candidateComparison`。 */
  | {
      type: 'requestCandidateComparison';
      requestId: string;
      id: string;
      targetVersion: number;
      source: CandidateComparisonSource;
    }
  /** 作者审阅候选稿：按确认时所见固定版本、原稿基线与目标路径申请采纳为正式正文，回 `candidateActionResult`。 */
  | ({ type: 'applyCandidate'; requestId: string } & CandidateApplyRequest)
  /** 作者审阅候选稿：按确认时所见固定版本申请放弃整份候选稿并撤销其分享，回 `candidateActionResult`。 */
  | ({ type: 'discardCandidate'; requestId: string } & CandidateDiscardRequest)
  /**
   * 内置编辑器「时间线总览」标签（2026-10-24）要数据：竖着按故事日子排、一章一张卡片（`views/threads.ts` 的 `buildTimelineOverview`，
   * 纯读盘、不调模型）。回 `timelineOverview`，带同一个 `requestId`。按需要，不常驻推送。
   */
  | { type: 'requestTimelineOverview'; requestId: string }
  /**
   * 内置编辑器「章节履历」标签要全书总览（`views/ledger.ts` 的 `buildLedgerOverview`，只读、不写盘、不调模型）。
   * 回 `ledgerOverview`，带同一个 `requestId`。按需要，不常驻推送。
   */
  | { type: 'requestLedgerOverview'; requestId: string }
  /**
   * 内置编辑器「章节履历」标签要单章详情（`views/ledger.ts` 的 `buildChapterLedgerDetail`，只读该章与该章正文、不写盘、不调模型）。
   * 回 `chapterLedger`，带同一个 `requestId`。
   */
  | { type: 'requestChapterLedger'; requestId: string; chapter: number }
  /**
   * 工程页动作。`range` 供「重推故事时间（`refreshTimeline`）」传章号区间。
   */
  | {
      type: 'projectAction';
      action: ProjectAction;
      relPath?: string;
      dir?: string;
      range?: { from: number; to: number };
      /** `newLore`：预填的标题（「出现过 · 未建条目」那一行右键新建时带上），给了就不再问；`buildLore`：建哪一条。 */
      name?: string;
      /** `newChapter`：建完就打开它（工程页「章节」还空着时那颗「新建第 1 章」，2026-10-24）。 */
      open?: boolean;
      /**
       * `importManuscript`：欢迎页「导入写好的书」在本机选的那本 txt 的绝对路径。给了就不再弹选择器、也不再问切分结果
       * ——表单上已经摆过同一份说明（`features/importManuscript.ts` 的 `inspectBookFile`）。
       */
      hostPath?: string;
    }
  | { type: 'characterAction'; action: CharacterAction; name: string; relPath?: string }
  | {
      type: 'fileAction';
      action: FileAction;
      relPath?: string;
      relPaths?: string[];
      op?: 'cut' | 'copy';
      targetDir?: string;
    }
  | { type: 'selectModel'; ref: string }
  /**
   * 换这个会话的思考深度。**跟着会话走**（见 model/session.ts），所以不是
   * 设置项：它与「这件事有多难」绑在一起，而那是每个会话各自的事。
   */
  | { type: 'setThinking'; depth: ThinkingDepth }
  | { type: 'saveSettings'; settings: SettingsPayload }
  | { type: 'setApiKey'; providerId: string }
  | { type: 'clearApiKey'; providerId: string }
  | { type: 'testConnection'; ref?: string; provider?: SerializedProvider }
  | { type: 'openNativeSettings' }
  | { type: 'cancelTask'; id: string }
  /**
   * 「写完这一项就停」：用于 `pausable` 长任务，在当前项完成后再收尾（从前用于批量写章，
   * 保留协议能力）。与 `cancelTask`（立即中断）是两回事。
   */
  | { type: 'stopAfterItem'; id: string }
  | { type: 'requestLogs' }
  | { type: 'requestLogHistory'; before?: string }
  | { type: 'clearLogs' }
  /**
   * 网页弹窗的回答（独立版的 `Host.input` / `confirm` / `confirmCall` / `pick`……）。确认框回的是点的那颗按钮上的字，
   * 取消回 undefined；`confirmCall` 另带作者为这一次挑的模型与详细度（`choice`）。
   */
  | { type: 'promptResult'; requestId: string; value?: string; choice?: CallChoice }
  /**
   * 作者在对话页那张权限卡片上点了一颗按钮（`gate` 的回答）。**只有两个值**
   * ——叫停整轮走的是 `stop`，不在这张卡上。
   *
   * 认不出的 `requestId` 静默丢弃：重连之后前端可能还留着一张早就结束了的
   * 卡片，为它报错只会让作者莫名其妙。
   */
  | { type: 'gateResult'; requestId: string; verdict: 'proceed' | 'skip' }
  /**
   * 本机列一层目录（绝对路径）。独立版空窗口选工程用；插件不会发。
   * `path` 为空表示根层（Unix 的 `/`，Windows 的盘符列表）。
   */
  | { type: 'listHostDir'; path: string }
  | { type: 'createHostDir'; parent: string; name: string }
  /**
   * 欢迎页「新建一本书」「导入写好的书」（2026-10-24）：在 `parent` 下建一个以书名命名的文件夹并初始化成工程
   * （`core/actions.ts` 的 `createBookAt`），成了回 `projectCreated`，前端再照常打开它。`importFrom` 原样带回去：
   * 打开之后接着把那本 txt 导进来。独立版专属，插件不会发。
   */
  | { type: 'createProject'; parent: string; title: string; author: string; importFrom?: string }
  /** 欢迎页「导入写好的书」挑好一本之后、建工程之前：看切得出几章（回 `bookInspected`），不写任何文件。 */
  | { type: 'inspectBook'; path: string }
  | { type: 'openFolder'; path: string; mode?: 'replace' | 'add' }
  | { type: 'closeFolder'; id?: string }
  | { type: 'activateWorkspace'; id: string }
  /** 独立版：这个窗口拿到了焦点。没指定工程的 MCP 调用落到最近操作的窗口上。 */
  | { type: 'windowFocus' }
  /** 独立版：连接还通不通（`bridge/socket.ts` 隔一会儿问一次）。马上回 `pong`，不算在操作这个窗口。 */
  | { type: 'ping' }
  | { type: 'openLogDir' }
  /** 有工程时经 workspace 写文件；已存在拒绝。`text` 缺省为空。 */
  | { type: 'createFile'; relPath: string; text?: string }
  /** 打开使用说明：工程内 README，否则仓库根 README。 */
  | { type: 'openReadme' }
  /**
   * 内置编辑器「编辑 → 段落格式」：切换正文的分段格式。后端只改 `config.md` frontmatter 的
   * `paragraphStyle` 这一个键（`Workspace.setParagraphStyle`），然后 `pushState`。
   */
  | { type: 'setParagraphStyle'; style: ParagraphStyle }
  /**
   * 内置编辑器「编辑 → 排版遇句号换行」：切换一键排版遇句号是否自动换行。
   * 后端只改 `config.md` frontmatter 的 `breakOnPeriod` 这一个键（`Workspace.setBreakOnPeriod`），然后 `pushState`。
   */
  | { type: 'setBreakOnPeriod'; enabled: boolean }
  /** 工程级设置：开启/关闭 Git 自动同步（写进 `.novelwarden/project.json`）。 */
  | { type: 'setGitAutoSync'; enabled: boolean }
  /** 工程级设置：同步前先问一次模型改动影不影响剧情（写进 `.novelwarden/project.json`，缺省开）。 */
  | { type: 'setSyncJudge'; enabled: boolean }
  /** 立即执行一次 Git 自动同步（跳过节流等待）。 */
  | { type: 'gitSyncNow' }
  /** 操作记录（独立版，protocol/usage.ts）：开关（全局，记在 config.json）、送一批、要全部记录、清空。 */
  | { type: 'setUsageTrace'; enabled: boolean }
  | { type: 'usageEvents'; events: UsageEvent[] }
  | { type: 'exportUsage' }
  | { type: 'clearUsage' };

export type ProjectAction =
  | 'initProject'
  | 'refresh'
  | 'newPlot'
  | 'newChapter'
  | 'newCharacter'
  | 'newLore'
  | 'newFolder'
  | 'finalizeChapter'
  /** 工程页章节右键「定稿」「重新定稿」：与 `finalizeChapter` 同一件事，先弹确认框挑这一次的模型与详细度。 */
  | 'askFinalizeChapter'
  | 'syncSummaries'
  /**
   * 未改剧情（不调模型）：给了 `relPath`（章节或细纲）就标那一章，没给就标全部「同步过、之后正文又改过」的章
   * （先弹框列出是哪几章）。细纲照旧，只刷同步指纹（features/plotUnchanged.ts）。
   */
  | 'markPlotUnchanged'
  | 'rebuildGlobalSummary'
  | 'extractCharacters'
  /**
   * 记设定（设定名录）：给了 `relPath`（章节或细纲）就单独记那一章，没给就补记全部还没记过设定的
   * 定稿章。动手前后端报调用次数。
   */
  | 'recordLore'
  /** 给「出现过 · 未建条目」建条目：给了 `name` 就建那一条，没给就建出现过的全部。 */
  | 'buildLore'
  /** 把定稿里的新内容并进条目：给了 `relPath`（条目）就整合那一条，没给就是挂 ＋N 的全部。 */
  | 'integrateLore'
  /** 按目录整理：模型出搬家清单，作者看过再搬（范围由后端问）。 */
  | 'organizeLore'
  | 'extractStyle'
  | 'generateThreads'
  /**
   * 从已写正文补记叙事线（叙事线重做四期）：水位之后、定稿到之前还没判的章逐章走定稿第三步。动手前后端报章数与调用次数；
   * 一条线都没有时先从全书走向与各章细纲梗概排一次（算在同一个确认框里）。
   */
  | 'backfillThreads'
  /**
   * 从正文补推故事时间（2026-10-24，同日重做）：同步过、时间线里还没有（或还推不出）的章，几章一批判每章比上一章晚几天。动手前
   * 后端报章数与调用次数。
   */
  | 'backfillTimeline'
  /**
   * 重推故事时间（2026-10-24 重做）：同步过、这一行不是作者写的章，机器写的行照新推的换。`range` 缺席是全部（时间线组标题旁「重推」），
   * 右键一章「重推这一章」「从这一章起重推」带区间。动手前后端报章数、会换掉几行与调用次数。
   */
  | 'refreshTimeline'
  /** 时间线组右键一章「改时间…」（2026-10-24 重做，0 次）：`name` 是章号；后端问一句，照作者写的改那一行。 */
  | 'editTimeline'
  /** 时间线组第一行（0 次）：改历法与起点；`name` 给了就是「填为起点」——直接填那一天，不问。 */
  | 'setTimelineStart'
  /**
   * 工程页叙事线一行右键「标为收束」「标为放弃」（2026-10-24）：`relPath` 是那条线的文件。零调用，后端先问一句，在它最近一次
   * 有动静的那一章追加一条作者事件（features/threads.ts 的 `markThreadEnded`）。
   */
  | 'closeThread'
  | 'abandonThread'
  /** 拆书 A：把工程里的一本 txt 切成章节（零调用；后端弹框挑文件、报切分结果）。 */
  | 'importManuscript'
  /** 导出全文（2026-10-24，零调用）：全部章节拼成一份 txt，写到工程根下的 `导出/<书名>.txt`，已有就覆盖。 */
  | 'exportBook'
  /**
   * 整理名字副本（零调用，features/tidyNames.ts）：名字只认文件名，删掉旧版本在角色卡、设定、细纲、叙事线里另记的、
   * 与文件名一致的那份名字；对不上的不动、列出来。先确认、先存存档点。
   */
  | 'tidyNames'
  /** 清理候选稿（零调用，features/candidateCleanup.ts）：先问清哪些，整份搬进回收站，不碰正文。 */
  | 'cleanCandidates'
  /** 拆书 A：从已写正文补齐细纲、角色卡、架构、大纲（只补空白，两次确认）。 */
  | 'deriveFromText'
  | 'chapterGap'
  /** 拆书 B：从工程里的一本参考书学文风与写法。 */
  | 'learnFromReference';

export type CharacterAction =
  | 'updateCard'
  | 'rebuildCard'
  | 'createCard'
  | 'updateAllCards'
  | 'rebuildAllCards'
  | 'createAllCards'
  | 'cleanAliases'
  | 'mergeDuplicates';

export type FileAction = 'rename' | 'renameAny' | 'move' | 'delete' | 'paste';

export interface SettingsPayload {
  providers: SerializedProvider[];
  models: string[];
  tierModels: Record<ModelTier, string[]>;
  taskTiers: Partial<Record<LlmTask, TaskTarget>>;
  /** 决策模型的引用，空串 = 不用（core/config.ts）。不带就保持原值。 */
  decisionModel?: string;
  temperature: number;
  /** 上下文详细度 1–4（model/contextDetail.ts）。 */
  contextDetail: ContextDetail;
  summaryBatchSize: number;
  requestTimeoutMs: number;
  concurrency: number;
  fallbackAttempts: number;
  /** 外部 agent 写前简报 `maxChars` 的上限。不带或不是正数就保持原值。 */
  briefCharsCap?: number;
  /** 新窗口中打开项目（独立版）。插件的设置页没有这一项，不带就保持原值。 */
  openInNewWindow?: boolean;
  /** 可选扩展设置载荷（由对应扩展清洗与解释，不带则保持原值）。 */
  agents?: unknown;
}
