/**
 * `ChatController`：全部面板逻辑，按消息域拆在同目录模块里。收 `InMessage` → 调度 generation/、会话存储、
 * 创作目标切换、设置读写 → 广播 `OutMessage`；经 `ViewHost` 与视图宿主解耦，多个宿主可以同时挂。
 *
 * - **并发控制在这一层**（`beginGeneration` / `stopGeneration`，`busy` 就是 `currentAbort !== undefined`）：生成那一层
 *   无状态，单步与 MCP 调用共用同一把锁。
 * - **动手前那一句问也在这一层**（gate.ts：产物落盘、外部 agent 的 `always` 动作、写章前的一致性预检）：画成对话里
 *   的一张卡片，没答的记在 controller 上，重连时随全量状态重推。
 * - 跨层命令（chat.ts）：设定右键「展开…」、`/落定设定`、`/续写大纲` 临时把目标换过去，跑完经 `awayOf` /
 *   `returnTo` 回到原来的目标、阶段与能力（期间作者自己另选了目标就不动）。
 * - 其余按域分文件：写作体检 check.ts、全书查找替换 bookFind.ts（按请求叫停，同一时刻只有一次替换）、
 *   存档点 checkpoints.ts、设置 settings.ts……
 */
import { listAttachmentChoices, selectionAttachmentOf } from '../files/attachments';
import { readConfig, settingsContextDetail } from '../config';
import { closeDatabase, installLogPersistence, readLogHistory } from '../runtime/db';
import { DraftStore } from '../generation/drafts';
import { CancelledError } from '../llm/provider';
import { getHost } from '../host';
import { addLogSink, clearLogs, describeError, recentLogs, scoped } from '../runtime/logger';
import { activeTasks, cancelTask, onTaskFinished, onTasksChanged, requestStop, visibleTo } from '../runtime/progress';
import { clearApiKey, promptForApiKey } from '../llm/registry';
import { NovelProject } from '../model/project';
import { Workspace } from '../workspace';
import { onCandidatesChanged } from '../workspace/candidates';
import { GitSyncManager } from '../workspace/gitSync';
import { DeltaBatcher } from './deltaBatcher';
import {
  describeModelIssue,
  listModelChoices,
} from '../model/providers';
import {
  Attachment,
  ChatSession,
  SessionStore,
  renderContextText,
} from '../model/session';
import {
  chapterLabel,
  plotOfTarget,
  normalizeTarget,
} from '../model/pipeline';
import {
  AddonMessage,
  ChapterIndexEntry,
  InMessage,
  OutMessage,
  Tab,
  ViewState,
} from '../protocol';
import {
  type AddonShellDeps,
  type ControllerAddon,
  createControllerAddons,
} from '../addons';
import { buildPlotSummaryView, buildProjectTree } from '../views/projectView';
import { buildPipelineIndex } from '../views/pipeline';
import { buildQuickOpenIndex } from '../views/quickOpen';
import { buildNameIndex, nameIndexSig } from '../views/nameIndex';
import { buildThreadsOverview, buildTimelineOverview } from '../views/threads';
import { buildContinuityReview } from '../views/continuityReview';
import { buildChapterLedgerDetail, buildLedgerOverview } from '../views/ledger';
import { buildBriefPreview } from '../views/briefPreview';
import { buildSlicePreview } from '../views/slicePreview';
import { buildImpact } from '../views/impact';
import type { ImpactTarget } from '../protocol';
import { chapterIndexOf } from '../views/chapterIndex';
import { DEFAULT_PARAGRAPH_STYLE } from '../model/paragraphFormat';
import {
  chapterAction,
  pushPipeline,
  retry,
  selectPlot,
  send,
  setTarget,
} from './chat';
import type { PendingGate } from './gate';
import { cancelGates, resendGates, resolveGate } from './gate';
import { fileAction, inPane, openChapter, openDraft, openPlot, pushDirListings } from './files';
import { characterAction, projectAction, setBreakOnPeriod, setParagraphStyle } from './project';
import {
  deleteSession,
  newSession,
  openSession,
  renameSession,
  setThinking,
} from './session';
import { persist } from './persist';
import { undoAgentStepFor, undoAgentTurnFor } from './mcp';
import {
  describeProvider,
  serializeAttachment,
  serializeSession,
} from './serialize';
import { pushSettings, saveSettings, selectModel, testConnection } from './settings';
import { listVersions, mergeWithDisk, readVersion, saveVersion } from './versions';
import {
  pushCheckpointDiff,
  pushCheckpoints,
  restoreCheckpointFor,
  saveCheckpoint,
  setCheckpointNote,
} from './checkpoints';
import { pushTrashList, pushTrashPreview, restoreTrashCandidateFor, restoreTrashFor } from './trash';
import { pushExportBookPreview, runExportBookFor } from './exportBook';
import {
  applyCandidateFromReview,
  discardCandidateFromReview,
  disposeCandidateIndexRefresher,
  pushCandidateComparison,
  pushCandidateDetail,
  pushCandidateIndex,
  scheduleCandidateIndexRefresh,
} from './candidateReview';
import { editSensitiveWords, pushCheckTerms } from './check';
import { ensureStarterDoc } from './starterDocs';
import { annotationOp, sendAnnotations, sendAnnotationsOverview } from './annotations';
import { bookFind, bookReplace, cancelBookFind } from './bookFind';

export { describeProvider } from './serialize';
export { createMcpBackend } from './mcp';

/** Webview 宿主需要提供的能力。侧边栏与编辑器面板各实现一份。 */
export interface ViewHost {
  readonly kind: 'sidebar' | 'editor';
  post(message: OutMessage | AddonMessage): void;
  reveal(): void;
}

const log = scoped('面板');

/** 「加载更早」一次翻多少条日志。与前端的行数上限同量级。 */
const LOG_HISTORY_PAGE = 200;

/**
 * 对话面板的全部逻辑。
 *
 * 有意与宿主解耦：同一个 controller 既可以挂在侧边栏的 WebviewView 上，
 * 也可以挂在编辑器里的 WebviewPanel 上，两边看到的是同一个会话。
 *
 * 同包字段（无 private）只给 `controller/` 下的模块用，壳不要读。
 */
export class ChatController {
  /** @internal controller/ 同包用；壳不要读。 */
  readonly project: NovelProject;
  /**
   * 工程的唯一读写网关。agent 的只读工具吃它。
   *
   * 一个 controller 一份而不是每次现造：`Workspace` 本身无状态（它只是
   * `NovelProject` 的门面），但造一份要传 project，散在各处等于把这层依赖
   * 又复制了几遍。
   * @internal controller/ 同包用；壳不要读。
   */
  readonly workspace: Workspace;
  /** @internal controller/ 同包用；壳不要读。 */
  readonly gitSync: GitSyncManager;
  /** @internal controller/ 同包用；壳不要读。 */
  readonly store: SessionStore;
  /** @internal 已启用的可选扩展控制器列表。 */
  readonly addons: readonly ControllerAddon[];
  /**
   * 尚未采纳的产物。**并发控制与它无关**——那是 `currentAbort` 的活。
   * @internal controller/ 同包用；壳不要读。
   */
  readonly drafts = new DraftStore();
  /** @internal controller/ 同包用；壳不要读。 */
  current: ChatSession;
  /** @internal controller/ 同包用；壳不要读。 */
  tab: Tab = 'chat';
  /**
   * 前端说过「此刻同时看得见」的那几页（`visibleTabs`，独立版工作台）。插件形态从不发，一直没有，
   * 一切照旧只看 {@link tab}。
   * @internal controller/ 同包用；壳不要读。
   */
  visibleTabs: Tab[] | undefined;
  /**
   * 正在跑的那次生成。
   *
   * **并发控制是调度的责任**，不是生成的责任：`generation/` 整层无状态，对话页的
   * 单步创作与 MCP 调用（`controller/mcp.ts`）共用这一个位。
   *
   * 忙碌标记与取消是同一个状态：分成两个迟早会对不上，而对不上的表现是「停止按钮
   * 点了没反应」。
   */
  private currentAbort?: AbortController;
  /** 占着生成位的是谁、从什么时候起（锁冲突时说给后来的人听，{@link generationHolder}）。与 `currentAbort` 同生同灭。 */
  private holder?: { label: string; startedAt: number };
  /** 尚未落盘的附件（用户已经 @ 了，但还没发送）。@internal 同包用。 */
  pending: Attachment[] = [];
  /** @internal controller/ 同包用；壳不要读。 */
  readonly hosts = new Set<ViewHost>();
  /**
   * `delta`/`reasoning`/`agentThought` 短窗合批：60ms 内同一 (type, turnId, sessionId) 的
   * 连续文本块合成一条再广播。放在 `post()` 这一层拦截，任何非合批消息送到都会先同步
   * flush——天然零遗漏，不用在每个 `toolCall`/`done`/`agentSession`/`error` 前手动记一遍。
   */
  private readonly deltaBatcher = new DeltaBatcher((message) => {
    for (const host of this.hosts) {
      host.post(message as OutMessage | AddonMessage);
    }
  });
  /**
   * 等着作者点头的权限询问（agent 那条路的闸门，见 [gate.ts](gate.ts)）。
   *
   * 记在后端而不是前端，是因为**前端无状态**：网页刷新、webview 重建之后，
   * 这几张卡片要靠 `resendFullState` 原样再推一遍——不然循环就停在一个谁也
   * 看不见的等待上，界面只剩一个转不完的忙碌标记。
   * @internal controller/ 同包用；壳不要读。
   */
  readonly gates = new Map<string, PendingGate>();
  /** 日志与任务的订阅，dispose 时要解掉——否则重开面板会留下往死通道推的 sink。 */
  private readonly subscriptions: { dispose(): void }[] = [];
  /**
   * 资源管理器里当前展开着的目录（工程内相对路径，空串是工程根）。
   *
   * 记在后端是为了让**工程变动时能主动重推**：作者在编辑器里新建一章、
   * 或在外面动了盘上的文件，watcher 触发 pushState，这份集合让资源管理器
   * 跟着刷新，不必等用户手动点一下折叠再展开。
   * 前端每次发 `listDir` 都带全量，这里整体替换。
   * @internal controller/ 同包用；壳不要读。
   */
  watchedDirs: string[] = [];
  /**
   * 打开一章时旁边并排开哪一份（2026-10-23 作者定）：上一次并排开的是草稿（工具栏「草稿」、章节右键「打开草稿」）
   * 就开这一章的草稿，否则开细纲；工具栏「细纲」点过就换回细纲。只记在这个窗口的内存里，重启回到细纲。
   * @internal controller/ 同包用；壳不要读。
   */
  companion: 'plot' | 'draft' = 'plot';
  /** dispose 过了。异步挂载的订阅据此就地退订，不往死通道上挂。 */
  private disposed = false;
  /**
   * 上一次推出去的章节索引（JSON）。`pushState` 每次都算一份（与目标下拉同一趟流水线索引，不多读盘），
   * 内容没变就不推——作者每存一次盘就跑一次 `pushState`，绝大多数时候章节的顺序、状态、字数都没动。
   */
  private chapterIndexSig: string | undefined;
  /** 上一次推出去的 `state` 快照（JSON）。只给 `pushState()` 的自动刷新去重用；`resendFullState()` 走 `init`，不经过这份签名判断。 */
  private stateSig: string | undefined;
  /** 上一次推出去的工程树（JSON）。保存/`fs.watch` 引发的自动刷新按它去重；新窗口接入、切到工程页等主动场景一律 `force` 旁路。 */
  private projectSig: string | undefined;
  /**
   * 上一次推出去的流水线视图（JSON）。与 {@link chapterIndexSig} 同类去重，但 `pushPipeline` 是
   * `chat.ts` 里的模块级函数（不是这个类的方法），字段不能标 `private`，否则那边读不到。
   * @internal controller/ 同包用；壳不要读。
   */
  pipelineSig: string | undefined;
  /** 独立候选稿索引（`candidateIndex`）的工程内单调递增序号。 */
  private candidateIndexSeq = 0;

  constructor(project: NovelProject) {
    this.project = project;
    this.workspace = new Workspace(project);
    this.store = new SessionStore(project);
    this.current = this.store.create();
    this.addons = createControllerAddons(this);
    this.gitSync = new GitSyncManager(project, {
      isBusy: () => this.busy || activeTasks(project.root).length > 0,
      onStatus: (status) => this.post({ type: 'gitSync', status }),
      onNotify: (message, level) => this.toast(message, level),
      onExternalChange: () => {
        void this.pushState();
      },
    });
    void this.gitSync.init();

    // 日志实时推给前端：日志页在跑长任务时要跟着滚，不能只在切页时拉一次。
    this.subscriptions.push(addLogSink((entry) => this.post({ type: 'log', entry })));
    // 任务表变化 → 推快照。工程页的进度条与工具栏的忙碌标记都吃这一条。
    this.subscriptions.push(onTasksChanged(() => this.post({ type: 'tasks', tasks: activeTasks(project.root) })));
    // 任务说完了那一句（D24）：在所有页签都看得见的提示条上说，带「打开第 N 章」。
    this.subscriptions.push(
      onTaskFinished((t) => {
        if (visibleTo(t.owner, project.root)) {
          this.post({ type: 'taskDone', title: t.title, message: t.message, level: t.level ?? 'info', open: t.open });
        }
      })
    );
    // 候选稿变更（MCP/REST/托管代理/清理）独立触发轻量索引合并刷新，不经全书 watch 重扫（B1.4）。
    const unsubCandidates = onCandidatesChanged(project.root, () => {
      scheduleCandidateIndexRefresh(this);
    });
    this.subscriptions.push({
      dispose: () => {
        unsubCandidates();
        disposeCandidateIndexRefresher(this);
      },
    });
    // 日志再落一份进工程库，重启之后仍查得到「昨晚那 76 章卡在哪」。
    // 开库是异步的，而 controller 可能在开完之前就被 dispose 掉（用户刚打开
    // 侧边栏又立刻关掉窗口）——那时必须就地退订，否则这个 sink 会永远挂着
    // 往一个已经关掉的库里写。
    void installLogPersistence(project).then((sub) => {
      if (this.disposed) {
        sub.dispose();
      } else {
        this.subscriptions.push(sub);
      }
    });
  }

  attach(host: ViewHost): void {
    this.hosts.add(host);
  }

  detach(host: ViewHost): void {
    this.hosts.delete(host);
  }

  /** 按 id 取已挂载的可选扩展控制器（不存在时返回 undefined）。 */
  addon<T extends ControllerAddon = ControllerAddon>(id: string): T | undefined {
    return this.addons.find((a) => a.id === id) as T | undefined;
  }

  /** 壳向已注册的可选扩展注入运行时依赖（如本工程 MCP 端点提供器）。 */
  attachAddons(deps: AddonShellDeps): void {
    for (const addon of this.addons) {
      addon.attach?.(deps);
    }
  }

  /** 刷新全部已注册扩展的外部探测状态。 */
  async refreshAddons(): Promise<void> {
    for (const addon of this.addons) {
      await addon.refresh?.();
    }
  }

  /** 优雅关闭全部已注册扩展的后台资源（如等待子进程退出）。 */
  async closeAddons(reason?: string): Promise<void> {
    for (const addon of this.addons) {
      await addon.closeAll?.(reason);
    }
  }

  /** 同步释放全部已注册扩展的资源。 */
  disposeAddons(): void {
    for (const addon of this.addons) {
      addon.dispose?.();
    }
  }

  // ---------------------------------------------------------------- 并发控制

  /**
   * 正在生成。前端的忙碌标记与「已有一个生成任务在进行中」都看这一个。
   * @internal controller/ 同包用；壳不要读。
   */
  get busy(): boolean {
    return this.currentAbort !== undefined;
  }

  /**
   * 占住生成位。已经有一个在跑就返回 undefined——调用方据此拒掉本次请求。
   *
   * 返回的 `release` 必须在 finally 里调：漏了的话这个 controller 从此
   * 再也发不出第二条消息，而界面上只是一句莫名其妙的「已有一个生成任务
   * 在进行中」。
   * @internal controller/ 同包用；壳不要读。
   */
  beginGeneration(label = '对话页的生成'): { signal: AbortSignal; abort: () => void; release: () => void } | undefined {
    if (this.currentAbort) {
      return undefined;
    }
    const abort = new AbortController();
    this.currentAbort = abort;
    this.holder = { label, startedAt: Date.now() };
    return {
      signal: abort.signal,
      // 让占位方自己也能中断（agent 那条路要把 runTask 进度条上的「停止」
      // 转接进来）。只 abort 自己那一份，不碰别人的。
      abort: () => abort.abort(new CancelledError()),
      release: () => {
        // 只清自己那一份：release 晚到时（上一次生成的收尾）不该把
        // 刚开始的下一次取消掉。
        if (this.currentAbort === abort) {
          this.currentAbort = undefined;
          this.holder = undefined;
        }
      },
    };
  }

  /**
   * 生成位现在被谁占着、占了多久（{@link beginGeneration} 的 `label`）。没人占是 undefined。
   * @internal controller/ 同包用；壳不要读。
   */
  generationHolder(): { label: string; elapsedMs: number } | undefined {
    return this.currentAbort && this.holder ? { label: this.holder.label, elapsedMs: Date.now() - this.holder.startedAt } : undefined;
  }

  /** 用户点了停止。没有在跑的就什么也不做。 */
  stopGeneration(): void {
    if (this.currentAbort) {
      log.info('用户点了停止');
    }
    this.currentAbort?.abort(new CancelledError());
  }

  dispose(): void {
    this.disposed = true;
    // 流式合批攒着的尾巴先发出去，别让它跟着 dispose 一起消失。
    this.deltaBatcher.dispose();
    this.currentAbort?.abort(new CancelledError());
    this.disposeAddons();
    this.gitSync.dispose();
    // 还在等回答的权限卡片：面板都没了，没人答得了它。
    cancelGates(this);
    for (const sub of this.subscriptions) {
      sub.dispose();
    }
    this.subscriptions.length = 0;
    // 关库要在退订之后：日志 sink 的 dispose 会把攒着的最后一批 flush 掉，
    // 反过来的话那几条就丢了——而崩溃前的最后几条恰恰最想看。
    closeDatabase(this.project);
  }

  /**
   * 广播给所有已挂载的宿主，两个视图始终一致。给了 `to` 就只发给它（{@link resendFullState}），攒着的流式文本先照常发给
   * 所有人：那一截已经算在快照里，晚到会在 `to` 那边重复一遍。@internal 同包用。
   */
  post(message: OutMessage | AddonMessage, to?: ViewHost['post']): void {
    if (to) {
      this.deltaBatcher.flush();
      to(message);
      return;
    }
    this.deltaBatcher.push(message);
  }

  /** @internal controller/ 同包用；壳不要读。 */
  toast(message: string, level: 'info' | 'error' = 'info'): void {
    this.post({ type: 'toast', message, level });
  }

  // ---------------------------------------------------------------- 消息入口

  async handle(msg: InMessage | AddonMessage): Promise<void> {
    try {
      await this.dispatch(msg);
    } catch (err) {
      // 生成位不在这里放：出错的是这一条消息，占着生成位的可能是另一条（写到一半时点开一个读不到的文件）。替它放了，
      // 那一次就停不下来，外部 agent 也能同时写盘。每个占位方都在自己的 finally 里放（{@link beginGeneration}）。
      // 忙不忙照实说一遍：前端点了发送就先自己标成忙，这一条要是还没占上位就炸了，得有人告诉它。
      this.post({ type: 'busy', value: this.busy });
      // 未被下层接住的异常一律进日志：toast 五秒就没了，日志页留得住。
      log.error(`处理消息 ${msg.type} 时出错：${describeError(err)}`, err);
      this.toast(describeError(err), 'error');
    }
  }

  /** 首次连接/刷新前让各扩展完成会话归页与恢复，并兜底确保对话页不落到托管会话。 */
  async ensureSessionsRestored(): Promise<void> {
    for (const addon of this.addons) {
      await addon.restoreSessions?.();
    }
    if (this.current.agent) {
      const list = await this.store.list();
      const latestNormal = list.find((s) => !s.agent);
      const loaded = latestNormal ? await this.store.read(latestNormal.id) : undefined;
      this.current = loaded && !loaded.agent ? loaded : this.store.create();
    }
  }

  /**
   * 重放当前页签的全部数据。新前端连接挂上来时调用——
   * webview 被销毁重建或网页刷新/重连后，靠这一套消息即可恢复。
   *
   * `to`：还有别的窗口开着时，只推给刚连上的那一个——广播出去会把别的窗口正看着的页切走、对话重画一遍。
   * 这时**不动去重签名**：别的窗口没收到这一份，动了的话，磁盘上刚变的那一次它们就再也等不到了。
   */
  async resendFullState(to?: ViewHost['post']): Promise<void> {
    await this.ensureSessionsRestored();
    const snap = await this.snapshot();
    // 走 `init` 这条路，不经过 `pushState` 的去重判断；但把签名同步成这一份，
    // 不然下一次自然刷新的 `pushState` 会拿旧签名跟新内容比，白推一次本该去重的更新。
    if (!to) {
      this.stateSig = JSON.stringify(snap.state);
    }
    this.post({ type: 'init', state: snap.state }, to);
    // 新连上的前端手上什么都没有：章节索引与体检词表不论变没变都推一份。
    this.pushChapterIndex(snap.chapters, true, to);
    await pushCheckTerms(this, { force: true, to });
    await pushCandidateIndex(this, { force: true, to });
    this.post({ type: 'tab', tab: this.tab }, to);
    this.post({ type: 'session', session: serializeSession(this.current) }, to);
    this.post({ type: 'attachments', items: this.pending.map(serializeAttachment) }, to);
    this.post({ type: 'busy', value: this.busy }, to);
    // 刷新页面时长任务多半还在跑，进度条必须立刻接上，别让人以为任务没了。
    this.post({ type: 'tasks', tasks: activeTasks(this.project.root) }, to);
    // 还没答的权限卡片也要跟着回来：它挂在会话的气泡上（上面那条 session 已经
    // 把气泡带回来了），循环这会儿正卡在那里等回答。
    resendGates(this, to);
    for (const addon of this.addons) {
      await addon.resendFullState?.(to);
    }
    this.post({ type: 'gitSync', status: this.gitSync.getStatus() }, to);
    // force=true：新/重连的前端一无所有，project/pipeline 等页签数据不论签名是否与
    // 上次推给别的窗口的相同，都要强制推一份，不能被签名去重吞掉。
    await this.pushTabData(undefined, true, to);
  }

  async dispatch(rawMsg: InMessage | AddonMessage): Promise<void> {
    for (const addon of this.addons) {
      if (await addon.handleMessage?.(rawMsg)) {
        return;
      }
    }
    const msg = rawMsg as InMessage;
    switch (msg.type) {
      case 'ready':
        await this.resendFullState();
        return;

      case 'switchTab':
        this.tab = msg.tab;
        // 紧跟着的那条 `visibleTabs` 会带上它：先记下，不然同一页补两遍。
        if (this.visibleTabs && !this.visibleTabs.includes(msg.tab)) {
          this.visibleTabs = [...this.visibleTabs, msg.tab];
        }
        // 只补切过去的这一页：别的看得见的页数据本来就在前端手上。
        // force=true——这一页刚从不可见变可见，哪怕内容签名没变也要推一份，不能被去重吞掉。
        await this.pushTabData([msg.tab], true);
        return;

      case 'visibleTabs': {
        const before = this.showingTabs();
        this.visibleTabs = [...new Set(msg.tabs)];
        // 新露出来的才补一份（日志全量、设置、工程树……），一直开着的不重推。
        // force=true，理由同 switchTab：这几页对这个窗口是第一次曝光。
        await this.pushTabData(
          this.showingTabs().filter((t) => !before.includes(t)),
          true
        );
        return;
      }

      case 'send':
        await send(this, msg.payload);
        return;

      case 'retry':
        await retry(this, msg.turnId, msg.payload);
        return;

      case 'stop':
        this.stopGeneration();
        return;

      case 'setTarget':
        await setTarget(this, normalizeTarget(msg.target), { follow: msg.follow === true });
        return;

      case 'selectPlot':
        await selectPlot(this, msg.plotRelPath, { follow: msg.follow === true });
        return;

      case 'requestPipeline':
        // 指名要某一章的，就先切过去（那正是「点开另一章」的意思）；
        // 不指名的是纯刷新，照当前目标推一份——都是用户主动触发，强制旁路签名去重。
        if (msg.plotRelPath && msg.plotRelPath !== plotOfTarget(this.current.target)) {
          await selectPlot(this, msg.plotRelPath);
        } else {
          await pushPipeline(this, { force: true });
        }
        return;

      case 'editTurn': {
        const turn = this.current.turns.find((t) => t.id === msg.turnId);
        if (turn) {
          turn.content = msg.text;
          await persist(this);
        }
        return;
      }

      case 'deleteTurn': {
        if (msg.sessionId) {
          for (const addon of this.addons) {
            if (await addon.onDeleteTurn?.(msg.turnId, msg.sessionId)) {
              return;
            }
          }
        }
        const idx = this.current.turns.findIndex((t) => t.id === msg.turnId);
        if (idx === -1) {
          return;
        }
        // 删用户消息时连同它的回复一起删——留着一条无源的回复没有意义。
        const drop = this.current.turns[idx].role === 'user' &&
          this.current.turns[idx + 1]?.role === 'assistant' ? 2 : 1;
        this.current.turns.splice(idx, drop);
        await persist(this);
        this.post({ type: 'session', session: serializeSession(this.current) });
        return;
      }

      case 'copyContext': {
        const turn = this.current.turns.find((t) => t.id === msg.turnId);
        const text = turn ? renderContextText(turn) : undefined;
        this.post({
          type: 'contextText',
          requestId: msg.requestId,
          ...(text !== undefined
            ? { text }
            : {
                error: turn
                  ? '这一轮没有留下完整上下文（这个功能加上之前的回复只存了清单）。'
                  : '找不到这一轮，可能已经被删掉了。',
              }),
        });
        return;
      }

      case 'openSession':
        await openSession(this, msg.id);
        return;

      case 'newSession':
        await newSession(this, msg.agentHarnessId);
        return;

      case 'deleteSession':
        await deleteSession(this, msg.id);
        return;

      case 'renameSession':
        await renameSession(this, msg.id);
        return;

      case 'pickAttachment': {
        const choices = await listAttachmentChoices(this.project);
        const picked = await getHost().pick(choices, '引用到上下文');
        if (picked) {
          if (msg.target && msg.target !== 'chat') {
            for (const addon of this.addons) {
              if (addon.onAddAttachment?.(picked, msg.target)) {
                return;
              }
            }
          }
          this.addAttachment(picked);
        }
        return;
      }

      case 'addSelection': {
        // 内置编辑器里的选区由前端带上来（宿主取不到网页里的选区）；没带才交给宿主。
        const sel = msg.selection;
        const att = sel?.text.trim()
          ? selectionAttachmentOf(sel.relPath, sel.text.trim(), { start: sel.start, end: sel.end })
          : await getHost().selectionAttachment(this.project);
        if (!att) {
          this.toast('没有可加入的文本。', 'error');
          return;
        }
        if (msg.target && msg.target !== 'chat') {
          for (const addon of this.addons) {
            if (addon.onAddAttachment?.(att, msg.target)) {
              return;
            }
          }
        }
        this.addAttachment(att);
        return;
      }

      case 'openFile':
        // 可选的固定文档（审核指南、敏感词表）不在就先按模板建好（starterDocs.ts），其余路径原样打开。
        await ensureStarterDoc(this, msg.path);
        await getHost().openFile(msg.path);
        return;

      case 'openEditor':
      case 'reloadFile': {
        if (msg.type === 'openEditor') {
          await ensureStarterDoc(this, msg.path);
        }
        // 有内置编辑器的宿主（独立版）走内置编辑器；插件壳没有，
        // 回落到 openFile —— 那边打开的本来就是 VS Code 真正的编辑器。
        const host = getHost();
        if (host.openInEditor) {
          // reloadFile 不带 pane：重载哪一块由前端按 path 自己认。临时标签 / 原位换掉的标记原样带回。
          await host.openInEditor(
            msg.path,
            msg.type === 'openEditor' ? msg.pane : undefined,
            msg.type === 'openEditor' ? { preview: msg.preview, replace: msg.replace } : undefined
          );
        } else {
          await host.openFile(msg.path);
        }
        return;
      }

      case 'openDraft':
        await openDraft(this, msg.path, inPane(msg));
        return;

      case 'openPlot':
        await openPlot(this, msg.path, inPane(msg));
        return;

      case 'openChapter':
        await openChapter(this, msg.plotRelPath, { preview: msg.preview === true }, msg.beside !== false);
        return;

      case 'chapterAction':
        await chapterAction(this, msg.plotRelPath, msg.action);
        return;

      case 'saveFile': {
        const host = getHost();
        if (!host.saveFromEditor) {
          this.toast('当前环境没有内置编辑器。', 'error');
          return;
        }
        const saved = await host.saveFromEditor(msg.path, msg.text, msg.baseHash, {
          recreate: msg.recreate === true,
          ...(typeof msg.requestId === 'string' ? { requestId: msg.requestId } : {}),
        });
        // 保存的可能是章节正文，字数/定稿状态都会变；`fs.watch` 的 250ms 去抖多半紧接着
        // 也会为这同一次改动触发一遍 pushState——按签名去重，省掉这一份重复下行。
        await this.pushState({ dedupe: true });
        if (saved !== false) {
          this.notifyFileSaved(msg.path);
        }
        return;
      }

      case 'checkEditorFiles': {
        // 内置编辑器核对磁盘（定稿写回细纲、外部 agent 的 edit、外部编辑器改了文件之后）。
        // 没有内置编辑器的宿主（插件）不会发这条；发了也只是什么都不做。
        const host = getHost();
        if (host.checkEditorFiles) {
          await host.checkEditorFiles(Array.isArray(msg.files) ? msg.files : []);
        }
        return;
      }

      case 'openExternal': {
        // 按对象调，不把方法摘下来：独立版的宿主要用 `this` 找到这条消息是哪个窗口发的。
        const host = getHost();
        await (host.openExternal ? host.openExternal(msg.path) : host.openFile(msg.path));
        return;
      }

      // 冲突时的对比合并与历史版本（controller/versions.ts）。都不写盘，结果经 editorReplace 换进编辑区。
      case 'mergeWithDisk':
        await mergeWithDisk(this, msg.path, msg.text, msg.requestId);
        return;
      case 'listVersions':
        await listVersions(this, msg.path);
        return;
      case 'readVersion':
        await readVersion(this, msg.path, msg.id, msg.requestId);
        return;
      case 'saveVersion':
        await saveVersion(this, msg.path, msg.quiet === true, typeof msg.unsaved === 'string' ? msg.unsaved : undefined);
        return;

      // 存档点（controller/checkpoints.ts）：整本书存一版、跟现在比、退回。
      case 'listCheckpoints':
        await pushCheckpoints(this);
        return;
      case 'createCheckpoint':
        await saveCheckpoint(this, msg.note);
        return;
      case 'noteCheckpoint':
        await setCheckpointNote(this, msg.id, msg.note);
        return;
      case 'checkpointDiff':
        await pushCheckpointDiff(this, msg.id);
        return;
      case 'restoreCheckpoint':
        await restoreCheckpointFor(this, msg.request);
        return;
      case 'listTrash':
        await pushTrashList(this);
        return;
      case 'previewTrash':
        await pushTrashPreview(this, msg.trashRel, msg.requestId, msg.dirty, msg.targetPath);
        return;
      case 'restoreTrash':
        await restoreTrashFor(this, msg.trashRel, msg.requestId, msg.dirty, msg.targetPath, msg.contentHash);
        return;
      case 'restoreTrashCandidate':
        await restoreTrashCandidateFor(this, msg.trashRel, msg.requestId, msg.bundleHash);
        return;
      case 'previewExportBook':
        await pushExportBookPreview(this, msg.requestId, msg.scope, msg.dirty);
        return;
      case 'runExportBook':
        await runExportBookFor(this, msg.requestId, msg.scope, msg.overwrite, msg.dirty, msg.guard);
        return;
      case 'requestCandidateIndex':
        await pushCandidateIndex(this, { requestId: msg.requestId, force: true });
        return;
      case 'requestCandidateDetail':
        await pushCandidateDetail(this, msg.requestId, msg.id, msg.version);
        return;
      case 'requestCandidateComparison':
        await pushCandidateComparison(this, msg.requestId, msg.id, msg.targetVersion, msg.source);
        return;
      case 'applyCandidate':
        await applyCandidateFromReview(this, msg);
        return;
      case 'discardCandidate':
        await discardCandidateFromReview(this, msg);
        return;
      case 'undoAgentStep':
        await undoAgentStepFor(this, msg);
        return;

      case 'undoAgentTurn':
        await undoAgentTurnFor(this, msg);
        return;

      // 全书查找替换（controller/bookFind.ts）：查找与预览只读；替换经网关逐份写，完了 pushState。
      case 'bookFind':
        await bookFind(this, msg.requestId, msg.query);
        return;
      case 'cancelBookFind':
        cancelBookFind(msg.requestId);
        return;
      case 'bookReplace':
        await bookReplace(this, msg.requestId, msg.request);
        return;

      case 'listDir':
        await pushDirListings(this, msg.dirs, msg.ephemeral);
        return;

      case 'requestSummary':
        // 只回给发问的那个前端就够了，但 post 是广播——多开一个面板时
        // 另一边收到一份用不上的细纲浮窗，代价只是一次无害的缓存写入。
        this.post({ type: 'summary', summary: await buildPlotSummaryView(this.project, msg.plotRelPath) });
        return;

      case 'requestQuickOpen':
        // 「转到…」（Ctrl+P）面板打开时要一份索引。回复是广播，前端认 requestId。
        this.post({ type: 'quickOpenIndex', requestId: msg.requestId, index: await buildQuickOpenIndex(this.project) });
        return;

      case 'editSensitiveWords':
        // 内置编辑器的写作体检（controller/check.ts）：没有就新建模板，然后打开。
        await editSensitiveWords(this);
        return;

      case 'requestThreadsOverview':
        // 编辑区「叙事线总览」标签（叙事线重做三期）要矩阵：纯读盘、不调模型。回复是广播，前端认 requestId。
        this.post({ type: 'threadsOverview', requestId: msg.requestId, overview: await buildThreadsOverview(this.project) });
        return;

      case 'requestBriefPreview':
        // 工程页章节行「预览写前简报」：外部 agent 拿到的原样。纯读盘、不调模型、不写盘，不进 MCP 会话的去重账。回复是广播，前端认 requestId。
        await pushBriefPreview(this, msg.requestId, msg.chapter);
        return;

      case 'requestSlicePreview':
        // 工程页角色、设定行「按章看…」：写第 N 章时按章切好的样子（与 brief / write 同一个切片）。纯读盘、不调模型、不写盘。
        await pushSlicePreview(this, msg.requestId, msg.relPath, msg.chapter);
        return;

      case 'requestImpactPreview':
        // 工程页章节、细纲、角色、设定行「查看改动影响」：与 MCP impact 同一份聚合（views/impact.ts）。纯读盘、不调模型、不写盘。
        await pushImpactPreview(this, msg.requestId, msg.target, msg.after, msg.limit);
        return;

      case 'requestContinuityReview':
        // 工程页「需核对」按需定位连续性事实空缺、原句失效与后文变化：纯读盘、不调模型、不写盘。回复是广播，前端认 requestId。
        try {
          this.post({
            type: 'continuityReview',
            requestId: msg.requestId,
            report: await buildContinuityReview(this.project),
          });
        } catch (err) {
          this.post({
            type: 'continuityReview',
            requestId: msg.requestId,
            error: describeError(err),
          });
        }
        return;

      case 'requestTimelineOverview':
        // 编辑区「时间线总览」标签（2026-10-24）要数据：纯读盘、不调模型。回复是广播，前端认 requestId。
        this.post({ type: 'timelineOverview', requestId: msg.requestId, overview: await buildTimelineOverview(this.project) });
        return;

      case 'requestLedgerOverview':
        // 编辑区「章节履历」标签要全书总览：纯读盘、不写盘、不调模型。回复是广播，前端认 requestId。
        this.post({ type: 'ledgerOverview', requestId: msg.requestId, overview: await buildLedgerOverview(this.workspace, this.project) });
        return;

      case 'requestChapterLedger':
        // 编辑区「章节履历」标签要单章详情：只读该章与该章正文、不写盘、不调模型。回复是广播，前端认 requestId。
        this.post({
          type: 'chapterLedger',
          requestId: msg.requestId,
          detail: await buildChapterLedgerDetail(this.workspace, this.project, msg.chapter),
        });
        return;

      case 'requestNameIndex': {
        // 编辑器「名词补全」要名词表。前端手上那份（`have`）还是最新的就只回指纹，不再发一遍表。
        const index = await buildNameIndex(this.project);
        const sig = nameIndexSig(index);
        this.post({ type: 'nameIndex', requestId: msg.requestId, sig, ...(msg.have === sig ? {} : { index }) });
        return;
      }

      case 'requestAnnotations':
        // 编辑区开着的那份文件的批注（controller/annotations.ts）。前端手上那份还是最新的就只回指纹。
        await sendAnnotations(this, msg.path, { requestId: msg.requestId, have: msg.have });
        return;

      case 'requestAnnotationsOverview':
        await sendAnnotationsOverview(this, msg.requestId);
        return;

      case 'annotationOp':
        await annotationOp(this, msg.requestId, msg.path, msg.op);
        return;

      case 'projectAction':
        await projectAction(this, msg.action, msg.relPath, msg.dir, {
          range: msg.range,
          name: msg.name,
          open: msg.open,
          hostPath: msg.hostPath,
        });
        return;

      case 'fileAction':
        await fileAction(this, msg);
        return;

      case 'characterAction':
        await characterAction(this, msg.action, msg.name, msg.relPath);
        return;

      case 'selectModel':
        await selectModel(this, msg.ref);
        return;

      case 'setThinking':
        await setThinking(this, msg.depth);
        return;

      case 'saveSettings':
        await saveSettings(this, msg.settings);
        return;

      case 'setApiKey':
        await promptForApiKey(msg.providerId);
        await pushSettings(this);
        await this.pushState();
        return;

      case 'clearApiKey':
        await clearApiKey(msg.providerId);
        await pushSettings(this);
        return;

      case 'testConnection':
        await testConnection(this, msg.ref, msg.provider);
        return;

      case 'setParagraphStyle':
        await setParagraphStyle(this, msg.style);
        return;

      case 'setBreakOnPeriod':
        await setBreakOnPeriod(this, msg.enabled);
        return;

      case 'setGitAutoSync':
        await this.gitSync.setEnabled(msg.enabled === true);
        return;

      case 'setSyncJudge':
        if (await this.project.isInitialized()) {
          await this.project.setSyncJudge(msg.enabled === true);
        }
        await this.pushState();
        return;

      case 'gitSyncNow':
        await this.gitSync.syncNow();
        return;

      case 'openNativeSettings':
        await getHost().openNativeSettings?.();
        return;

      case 'cancelTask':
        if (!cancelTask(msg.id)) {
          // 任务刚好在这一刻结束：推一份新快照让前端把进度条收掉。
          this.post({ type: 'tasks', tasks: activeTasks(this.project.root) });
        }
        return;

      case 'stopAfterItem':
        if (!requestStop(msg.id)) {
          this.post({ type: 'tasks', tasks: activeTasks(this.project.root) });
        }
        return;

      case 'requestLogs':
        this.post({ type: 'logs', entries: recentLogs() });
        return;

      case 'requestLogHistory': {
        // 只有这一条会查库。默认进日志页仍然只看内存缓冲，一次查询都不做。
        const entries = await readLogHistory(this.project, LOG_HISTORY_PAGE, msg.before);
        // 取回来的比页大小少，说明再往前没有了——前端据此收掉按钮。
        this.post({ type: 'logHistory', entries, exhausted: entries.length < LOG_HISTORY_PAGE });
        return;
      }

      case 'clearLogs':
        clearLogs();
        this.post({ type: 'logs', entries: recentLogs() });
        return;

      case 'promptResult':
        // 由独立版壳在进入 controller 前截获（解弹窗）；插件永远不会收到。
        return;

      case 'gateResult':
        // 作者在气泡里那张权限卡片上点了一颗按钮。认不出的 requestId 静默丢弃。
        resolveGate(this, msg.requestId, msg.verdict);
        return;

      // 工作区生命周期与本机目录：独立版由 WorkspaceHub 在进 controller
      // 之前拦下。插件不会发这些消息。空分支避免 InMessage 联合漏网。
      case 'listHostDir':
      case 'createHostDir':
      case 'createProject':
      case 'inspectBook':
      case 'openFolder':
      case 'closeFolder':
      case 'activateWorkspace':
      case 'windowFocus':
      case 'ping':
      case 'openLogDir':
      case 'createFile':
      case 'openReadme':
        return;
    }
  }

  // ---------------------------------------------------------------- 状态

  /** @internal controller/ 同包用；壳不要读。 */
  async buildState(): Promise<ViewState> {
    return (await this.snapshot()).state;
  }

  /**
   * `ViewState` 与内置编辑器的章节索引：两样出自同一趟流水线索引（`buildPipelineIndex`，目标下拉框本来
   * 就要它），章节索引只是从同一份 rows 里多投影几个字段。还不是小说工程时章节索引是空的。
   */
  private async snapshot(): Promise<{ state: ViewState; chapters: ChapterIndexEntry[] }> {
    const initialized = await this.project.isInitialized();
    const config = readConfig();
    const host = getHost();
    const models = listModelChoices(config.providers, host.supportsVscodeLm).map((c) => ({
      ref: c.ref,
      label: c.label,
      group: c.group,
    }));
    // 当前模型若是 vscode-lm 而宿主不支持（独立版），下拉里已过滤，需明确提示切换。
    const lmOnlyIssue =
      config.active?.profile.kind === 'vscode-lm' && !host.supportsVscodeLm
        ? '当前模型仅在 VS Code 内可用（Copilot），请在设置页切换到自建 API 的模型。'
        : undefined;

    if (!initialized) {
      const state: ViewState = {
        initialized: false,
        plots: [],
        nextNo: 1,
        staleCount: 0,
        model: config.model,
        modelLabel: '',
        models,
        contextDetail: settingsContextDetail(),
        contextWindow: 0,
        maxOutputTokens: 0,
        paragraphStyle: DEFAULT_PARAGRAPH_STYLE,
        breakOnPeriod: false,
        chatSessionId: this.current.id,
      };
      for (const addon of this.addons) {
        await addon.enrichViewState?.(state);
      }
      return { state, chapters: [] };
    }
    // 目标下拉框：**一个章号一行**（细纲号 = 章号），顺序即时间线。
    // `relPath` 是那一章细纲的路径——还没有细纲时是它应该在的位置，选中它就是
    // 「去给这一章补规划」，`readPlot` 读不到会如实退化成空壳。
    const { rows: pipelineRows, config: book } = await buildPipelineIndex(this.project);
    const rows: ViewState['plots'] = pipelineRows.map((p) => ({
      no: p.no,
      label: chapterLabel(p.no, p.title),
      title: p.title,
      wordCount: p.chapter.words,
      relPath: p.plot.relPath,
    }));
    const state: ViewState = {
      initialized: true,
      plots: rows,
      nextNo: await this.project.nextPlotNo(),
      staleCount: (await this.project.staleChapters()).length,
      model: config.model,
      modelLabel: describeProvider(config),
      // 只在解析失败时给出说明——正常情况下不要在输入框下方堆红字。
      modelIssue:
        lmOnlyIssue ?? (config.active ? undefined : describeModelIssue(config.providers, config.model)),
      models,
      contextDetail: settingsContextDetail(),
      contextWindow: config.contextWindow,
      maxOutputTokens: config.maxOutputTokens,
      // 流水线索引那一趟已经读过 config.md，不另读。
      paragraphStyle: book.paragraphStyle ?? DEFAULT_PARAGRAPH_STYLE,
      breakOnPeriod: book.breakOnPeriod ?? false,
      syncJudge: await this.project.readSyncJudge(),
      chatSessionId: this.current.id,
    };
    for (const addon of this.addons) {
      await addon.enrichViewState?.(state);
    }
    return {
      state,
      chapters: chapterIndexOf(pipelineRows, {
        draftOf: (rel) => this.project.draftRelPathFor(rel),
        chaptersRoot: this.project.relPath(this.project.chaptersDir),
        plotsRoot: this.project.relPath(this.project.plotsDir),
      }),
    };
  }

  /**
   * 推章节索引（`chapterIndex`）。内容与上一次推的一样就不推；`force` 给新连上的前端，`to` 见 {@link resendFullState}。
   *
   * 为什么单独一条、不塞进 `ViewState`：`state` 每次 `pushState` 都整份推，而章节索引绝大多数时候没变；
   * 为什么不复用工程树：那棵树要额外读角色卡、设定、草稿、叙事线、出场索引，只在「工程」页签开着时才推。
   */
  private pushChapterIndex(chapters: ChapterIndexEntry[], force = false, to?: ViewHost['post']): void {
    const sig = JSON.stringify(chapters);
    if (!force && sig === this.chapterIndexSig) {
      return;
    }
    if (!to) {
      this.chapterIndexSig = sig;
    }
    this.post({ type: 'chapterIndex', chapters }, to);
  }

  /**
   * 工程内容变化时刷新（由 FileSystemWatcher、保存、工程页动作触发）。
   *
   * 当前章状态与工作区卡（`pipeline` 消息）跟着一起推：写完正文、定稿完、在编辑器里手改了细纲，写作动作条与浮窗都得跟着
   * 变。从前这里只推 state，做完一步主按钮还挂着上一步，再点只会报错。
   * 它失败不该拖垮 state 那一份，所以单独兜住。
   *
   * @param opts.dedupe 仅给「自动刷新」路径用：保存一次、`fs.watch` 的 250ms 去抖又补一次，
   * 这两次 `state`/`project`/`pipeline` 内容往往完全一样，按签名去重可以省掉一份不小的
   * 重复下行。默认 `false`（不去重，原样推全部三样）——`pushState()` 调用点很多（全书替换、
   * 段落格式、草稿新建、ACP 刷新 agent 列表……），这些都是「某个动作做完了，得让前端知道」
   * 的场景，不能因为这次巧合内容没变，就把其中某一样完成信号吞掉（项目页组件、工作区卡都
   * 可能在等这一条，不止 UI 的事）。`chapterIndex` 不受这个开关影响：它的去重早就有、
   * 一直是无条件的，没出过问题。
   */
  async pushState(opts: { dedupe?: boolean; immediateCandidates?: boolean } = {}): Promise<void> {
    this.project.invalidate();
    const force = !opts.dedupe;
    if (this.hosts.size > 0) {
      // 一份快照发给所有宿主（从前每个宿主各建一遍，结果一样）；章节索引与体检词表跟着它，变了才推。
      const snap = await this.snapshot();
      const stateSig = JSON.stringify(snap.state);
      if (force || stateSig !== this.stateSig) {
        this.stateSig = stateSig;
        // 经 this.post()，不直接摸 this.hosts——否则会越过 DeltaBatcher，跟正缓着的流式文本块乱序。
        this.post({ type: 'state', state: snap.state });
      }
      this.pushChapterIndex(snap.chapters);
      await pushCheckTerms(this);
      // 正文保存、撤销、改名、外部修改或细纲落点变化后合并重算关联候选稿状态（签名未变不推）。
      if (opts.immediateCandidates) {
        await pushCandidateIndex(this);
      } else {
        scheduleCandidateIndexRefresh(this);
      }
    }
    if (await this.project.isInitialized()) {
      try {
        await pushPipeline(this, { force });
      } catch (err) {
        log.warn(`刷新流水线失败：${describeError(err)}`, err);
      }
    }
    // 磁盘上变了：重推的是跟着工程走的那几页。同时开着的设置、日志与工程无关，不跟着重推——
    // 设置页正改着的东西会被盖掉，日志全量重画会把滚动位置拽走（`switchTab` 那一页照旧，同从前）。
    await this.pushTabData(this.showingTabs().filter((t) => t === this.tab || (t !== 'settings' && t !== 'logs')), force);
  }

  /**
   * 此刻看得见的页签：前端用 `visibleTabs` 说过的那几页；没说过（插件形态、刚连上）就是 `switchTab` 的那一页。
   * 说过之后不再硬算上 `switchTab` 那一页：它可能正被盖着（手机上翻到正文），每存一次盘都推一棵没人看的工程树。
   * @internal controller/ 同包用；壳不要读。
   */
  showingTabs(): Tab[] {
    return this.visibleTabs ?? [this.tab];
  }

  /** 这一页此刻看得见没有（{@link showingTabs}）。@internal controller/ 同包用；壳不要读。 */
  isShowing(tab: Tab): boolean {
    return this.showingTabs().includes(tab);
  }

  /** 分配下一条 `candidateIndex` 的工程内递增序号。@internal controller/ 同包用；壳不要读。 */
  nextCandidateIndexSeq(): number {
    this.candidateIndexSeq += 1;
    return this.candidateIndexSeq;
  }

  /**
   * 补齐页签需要的数据，缺省是此刻看得见的全部（{@link showingTabs}）。
   * 只推可见页签的——工程页要遍历全部章节算定稿状态，
   * 每保存一次正文都跑一遍没必要。`to` 见 {@link resendFullState}。
   * @internal controller/ 同包用；壳不要读。
   */
  async pushTabData(tabs: Tab[] = this.showingTabs(), force = false, to?: ViewHost['post']): Promise<void> {
    for (const tab of tabs) {
      await this.pushOneTab(tab, force, to);
    }
  }

  private async pushOneTab(tab: Tab, force: boolean, to?: ViewHost['post']): Promise<void> {
    for (const addon of this.addons) {
      await addon.pushTabData?.(tab, to);
    }
    if (tab === 'project') {
      await this.pushProject(force, to);
    } else if (tab === 'files') {
      // 资源管理器只重推前端说过它关心的那些目录；一个都没登记（刚切过来、
      // 前端还没发 listDir）时什么也不做，等那条消息到了自然会推。
      await pushDirListings(this, this.watchedDirs, false, to);
    } else if (tab === 'history') {
      await this.pushSessions(to);
    } else if (tab === 'settings') {
      await pushSettings(this, undefined, to);
    } else if (tab === 'logs') {
      // 切到日志页时补一份全量；此后靠 sink 增量追加。
      this.post({ type: 'logs', entries: recentLogs() }, to);
    }
  }

  /** @internal controller/ 同包用；壳不要读。 */
  async pushProject(force = false, to?: ViewHost['post']): Promise<void> {
    const tree = await buildProjectTree(this.project);
    // 保存/`fs.watch` 触发的自动刷新常见「工程树没变」：按签名去重；
    // 新窗口接入、切到工程页等主动场景由调用方传 force=true 旁路，绝不能漏推。
    const sig = JSON.stringify(tree);
    if (!force && sig === this.projectSig) {
      return;
    }
    if (!to) {
      this.projectSig = sig;
    }
    this.post({ type: 'project', tree }, to);
  }

  /** @internal controller/ 同包用；壳不要读。 */
  async pushSessions(to?: ViewHost['post']): Promise<void> {
    const list = (await this.store.list()).filter((s) => !s.agent);
    this.post(
      {
        type: 'sessions',
        list: list.map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          turnCount: s.turnCount,
          preview: s.preview,
          active: s.id === this.current.id,
        })),
      },
      to
    );
  }

  // ---------------------------------------------------------------- 附件

  /** @internal controller/ 同包用；壳不要读。 */
  addAttachment(att: Attachment): void {
    if (this.pending.some((a) => a.id === att.id)) {
      this.toast('已经引用过这一项了。');
      return;
    }
    this.pending.push(att);
    this.post({ type: 'attachments', items: this.pending.map(serializeAttachment) });
  }

  /** 供命令直接调用：把当前选区加入待发送上下文。 */
  async addSelectionFromCommand(): Promise<boolean> {
    const att = await getHost().selectionAttachment(this.project);
    if (!att) {
      return false;
    }
    let handled = false;
    // 对话与托管 Agent 同时摆着时（独立版右侧栏），看那一栏此刻是哪一页，而不是左侧栏切到了哪一页。
    const chatTab: Tab = this.isShowing('agent') && !this.isShowing('chat') ? 'agent' : this.tab;
    for (const addon of this.addons) {
      if (addon.onAddSelection?.(att, chatTab)) {
        handled = true;
        break;
      }
    }
    if (!handled) {
      this.addAttachment(att);
    }
    for (const host of this.hosts) {
      host.reveal();
    }
    return true;
  }

  /** 供命令直接调用：切到某个页签。 */
  async showTab(tab: Tab): Promise<void> {
    this.tab = tab;
    this.post({ type: 'tab', tab });
    await this.pushTabData();
    for (const host of this.hosts) {
      host.reveal();
    }
  }

  /** 供命令直接调用：新建会话。 */
  async newSessionFromCommand(): Promise<void> {
    await newSession(this);
    for (const host of this.hosts) {
      host.reveal();
    }
  }

  /**
   * 供命令直接调用：新建一章并进入它当前该做的那一步。
   *
   * 复用工程页那条 `projectAction` 分支而不是直接调 `newPlotFlow`：
   * 「建完落到剧情层」是这个动作的一部分，命令面板与页面按钮不该分叉。
   */
  async newPlotFromCommand(): Promise<void> {
    await projectAction(this, 'newPlot');
    for (const host of this.hosts) {
      host.reveal();
    }
  }

  /** 文件保存成功时通知 Git 自动同步（独立版 `saveFile` 与插件壳 `onDidSaveTextDocument` 共用）。 */
  notifyFileSaved(relPath?: string): void {
    this.gitSync.notifyChange('save', relPath);
  }

  /** 完成一次「同步章节」后通知 Git 自动同步。 */
  notifyChapterFinalized(relPath?: string): void {
    this.gitSync.notifyChange('finalize', relPath);
  }
}

/**
 * 回一份写前简报预览（`requestBriefPreview`）。章号不对、拼不出来都回一条带 `error` 的 `briefPreview`，不抛——前端开着的弹窗要有个交代。
 */
async function pushBriefPreview(c: ChatController, requestId: string, chapter: number): Promise<void> {
  if (!Number.isInteger(chapter) || chapter < 1) {
    c.post({ type: 'briefPreview', requestId, chapter, error: '章号要是 ≥ 1 的整数。' });
    return;
  }
  try {
    c.post({ type: 'briefPreview', requestId, chapter, preview: await buildBriefPreview(c.project, chapter) });
  } catch (err) {
    log.warn(`拼第 ${chapter} 章写前简报预览失败`, describeError(err));
    c.post({ type: 'briefPreview', requestId, chapter, error: `没拼出第 ${chapter} 章的写前简报：${describeError(err)}` });
  }
}

/** 回一份「按章看」（`requestSlicePreview`）。章号不对、不是卡也不是设定、读不出来都回一条带 `error` 的 `slicePreview`，不抛。 */
async function pushSlicePreview(c: ChatController, requestId: string, relPath: string, chapter: number): Promise<void> {
  if (!Number.isInteger(chapter) || chapter < 1) {
    c.post({ type: 'slicePreview', requestId, relPath, chapter, error: '章号要是 ≥ 1 的整数。' });
    return;
  }
  try {
    c.post({ type: 'slicePreview', requestId, relPath, chapter, preview: await buildSlicePreview(c.project, relPath, chapter) });
  } catch (err) {
    log.warn(`拼「${relPath}」第 ${chapter} 章的切片失败`, describeError(err));
    c.post({ type: 'slicePreview', requestId, relPath, chapter, error: `没拼出来：${describeError(err)}` });
  }
}

const IMPACT_KINDS = new Set(['chapter', 'plot', 'character', 'lore']);

/**
 * 回一份改动影响报告（`requestImpactPreview`）。目标或参数不对、读不出来都回一条带 `error` 的 `impactPreview`，不抛。
 * 聚合直接走 `views/impact.ts` 的 `buildImpact`，与 MCP `impact` 保持同一口径；只读、不写盘、不调模型。
 */
async function pushImpactPreview(
  c: ChatController,
  requestId: string,
  target: ImpactTarget,
  after?: number,
  limit?: number
): Promise<void> {
  if (!target || typeof target.relPath !== 'string' || !IMPACT_KINDS.has(target.kind)) {
    c.post({ type: 'impactPreview', requestId, target, error: '只支持查看章节、细纲、角色卡或设定的改动影响。' });
    return;
  }
  if (after !== undefined && (!Number.isInteger(after) || after < 0)) {
    c.post({ type: 'impactPreview', requestId, target, error: '起始章号要是 ≥ 0 的整数。' });
    return;
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    c.post({ type: 'impactPreview', requestId, target, error: '每组上限要是 ≥ 1 的整数。' });
    return;
  }
  try {
    const res = await buildImpact(c.project, target, {
      ...(after !== undefined ? { after } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    if ('error' in res) {
      c.post({ type: 'impactPreview', requestId, target, error: res.error });
      return;
    }
    c.post({ type: 'impactPreview', requestId, target, report: res });
  } catch (err) {
    log.warn(`算「${target.relPath}」改动影响失败`, describeError(err));
    c.post({ type: 'impactPreview', requestId, target, error: `没算出改动影响：${describeError(err)}` });
  }
}
