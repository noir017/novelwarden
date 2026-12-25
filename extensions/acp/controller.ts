/**
 * 托管 ACP agent 的会话控制（`ChatController` 的托管后端）。
 *
 * 每个绑定了 `session.agent` 的 `ChatSession` 对应至多一个活着的外部 agent 子进程：
 * - 懒启动：发第一句话时才 `runtime.open(...)`（带上次的 `acpSessionId` 尝试续上，续不上就把前情摘要放进第一轮 prompt，
 *   并在那一轮上写明截掉了多少，第 2 条不静默截断）。
 * - 进程池：空闲超时（缺省 15 分钟）自动回收；同时活着上限（缺省 3）超出时回收最久没用且空闲的进程；
 *   控制器 dispose / 删会话 / 崩溃退出时一律关闭进程并 `revoke()` 授权令牌。
 * - 并发与锁：托管 agent 一轮本身**不占** `c.beginGeneration()` 生成锁，走 `runTask`（第 11 条：看得见、能停）；
 *   同一会话上一轮没结束不收下一句；它调的本工程 MCP 写盘工具经 `controller/mcp.ts` 逐次占生成锁并挂回这一轮。
 * - 权限与表单询问：变成对话页待答卡片，超时（缺省 10 分钟）或本轮被停掉时自动按拒绝 / 取消结算。
 */
import type { ChatController, ViewHost } from '../../src/core/controller';
import {
  AgentCommand,
  AgentElicitation,
  AgentElicitationAnswer,
  AgentEvent,
  AgentExit,
  AgentHarnessStatus,
  AgentMcpEndpoint,
  AgentOption,
  AgentPermissionAnswer,
  AgentPermissionRequest,
  AgentPromptBlock,
  AgentRuntime,
  AgentSessionHandle,
  AgentStartError,
  AgentToolsVia,
} from './core/types';
import { readAgentsSettings } from './config';
import { CancelledError } from '../../src/core/llm/provider';
import {
  AgentTurnError,
  Attachment,
  ChatSession,
  ChatTurn,
  TurnToolCall,
  deriveTitle,
  makeTurnId,
  nowIso,
  turnPreview,
} from '../../src/core/model/session';
import { ThinkingDepth } from '../../src/core/model/thinking';
import type {
  AgentElicitationCard,
  AgentPermissionCard,
  AgentSessionPhase,
  AgentSessionStateView,
} from './protocol';
import type {
  SerializedAttachment,
} from '../../src/core/protocol';
import { describeError, scoped } from '../../src/core/runtime/logger';
import { runTask } from '../../src/core/runtime/progress';
import { buildStateBrief } from '../../src/core/views/stateBrief';
import { annotatedViewOf, openAnnotationCount } from '../../src/core/views/annotations';
import { describeEditorFile } from '../../src/core/views/editorLabel';
import { persistSession } from '../../src/core/controller/persist';
import { serializeAttachment, serializeSession, serializeTurn } from '../../src/core/controller/serialize';

const log = scoped('Agent');

/** 续不上会话时前情摘要的字符上限。超出从最老的轮次开始丢，并把截断明细记在那一轮的 `agentNotes` 上（第 2 条）。 */
const RECAP_CHAR_LIMIT = 6000;
/** 前情摘要里单轮最多留多少字，避免一轮长文把后面几轮全挤掉。 */
const RECAP_TURN_LIMIT = 1200;
/** 权限 / elicitation 卡片缺省等待超时（10 分钟）。 */
const DEFAULT_CARD_TIMEOUT_MS = 10 * 60 * 1000;
/** 原生工具展开详情的截断上限。 */
const NATIVE_DETAIL_LIMIT = 2000;

/** 壳在二期通过 `ChatController.attachAgents` 注入的依赖。 */
export interface AgentDeps {
  runtime: AgentRuntime;
  mcpEndpoint(origin: { sessionId: string }): Promise<AgentMcpEndpoint | undefined>;
  /** 仅测试用：覆盖空闲回收时长（毫秒），未设则读设置项 `idleMinutes * 60_000`。 */
  idleTimeoutMs?: number;
  /** 仅测试用：覆盖权限/表单卡片等待超时（毫秒），缺省 10 分钟。 */
  cardTimeoutMs?: number;
}

interface PendingPermission {
  card: AgentPermissionCard;
  settle(answer: AgentPermissionAnswer): void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingElicitation {
  card: AgentElicitationCard;
  settle(answer: AgentElicitationAnswer): void;
  timer: ReturnType<typeof setTimeout>;
}

interface LiveAgent {
  session: ChatSession;
  harnessId: string;
  toolsVia: AgentToolsVia;
  phase: AgentSessionPhase;
  handle?: AgentSessionHandle;
  endpoint?: AgentMcpEndpoint;
  endpointRevoked: boolean;
  agentName?: string;
  options: AgentOption[];
  commands: AgentCommand[];
  lastUsedAt: number;
  /** 这个托管会话上次随 prompt 发出去的状态简报，逐字比对，变了才带（第 20 条）。 */
  lastBrief?: string;
  /** 当前正在跑的那一轮（供 `controller/mcp.ts` 挂工具条、事件流写段、停止按钮取消）。 */
  activeTurn?: ChatTurn;
  activeAbort?: AbortController;
  idleTimer?: ReturnType<typeof setTimeout>;
  closing: boolean;
}

let cardCounter = 0;
function nextCardId(prefix: string): string {
  cardCounter += 1;
  return `${prefix}${Date.now().toString(36)}-${cardCounter.toString(36)}`;
}

/** 托管说明（systemAppend）：只写托管语境，不重复 MCP 的 instructions。 */
export function buildAgentSystemAppend(toolsVia: AgentToolsVia = 'acp'): string {
  if (toolsVia === 'external') {
    return [
      '你正在 Novelwarden 的 Agent 页里作为托管写作代理工作，作者就在旁边看着。',
      '请用中文回答作者。',
      '工程内的所有文件读写都只使用 novelwarden_ 开头的工具完成，不要使用 shell，也不要按「工作目录」去读宿主路径（工作目录可能是容器内路径，与工具对应的实际路径不同）。',
      '每次经 Novelwarden 工具写盘都会自动留存修改前快照，作者可以在 Agent 页随时撤销。',
    ].join('\n');
  }
  return [
    '你正在 Novelwarden 的 Agent 页里作为托管写作代理工作，作者就在旁边看着。',
    '请用中文回答作者。',
    '工程内的所有文件读写都必须通过 novelwarden-project 提供的工具完成；每次写盘都会自动留存修改前快照，作者可以在 Agent 页随时撤销。',
    '出于安全边界，本环境不提供删除、改名、移动或 shell 执行能力。',
  ].join('\n');
}

export class AgentSessionManager {
  private deps?: AgentDeps;
  private harnessesCache: AgentHarnessStatus[] = [];
  private readonly lives = new Map<string, LiveAgent>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly pendingElicitations = new Map<string, PendingElicitation>();
  /** Agent 页当前选中的托管会话（与对话页 `c.current` 独立，互不影响）。 */
  current: ChatSession | null = null;
  /** Agent 页尚未发出的附件（与对话页 `c.pending` 独立）。 */
  pending: Attachment[] = [];

  constructor(private readonly c: ChatController) {}

  get attached(): boolean {
    return this.deps !== undefined;
  }

  get currentId(): string | null {
    return this.current?.id ?? null;
  }

  /** 切换 Agent 页当前托管会话并向前端推送该会话、附件与运行态。 */
  setCurrent(session: ChatSession | null): void {
    this.current = session;
    this.pending = [];
    this.c.post({ type: 'agentSession', session: session ? serializeSession(session) : null });
    this.c.post({ type: 'agentAttachments', items: [] });
    this.resendForCurrent();
  }

  /** 往 Agent 页待发送附件里加一项（去重）。 */
  addAttachment(att: Attachment): void {
    if (this.pending.some((a) => a.id === att.id)) {
      this.c.toast('已经引用过这一项了。');
      return;
    }
    this.pending.push(att);
    this.c.post({ type: 'agentAttachments', items: this.pending.map(serializeAttachment) });
  }

  /**
   * 批注面板「交给 Agent」：这几份文件的待处理批注各挂一个「批注」附件（发送那一刻按磁盘生成带标记的全文，见
   * {@link attachmentToBlock}）。没有待处理批注的跳过，已经挂着的不重复挂；一次最多挂 {@link ANNOTATION_ATTACH_LIMIT} 份，
   * 多的说一声（那句指令里写着「没挂上的用 annotations open 看」）。
   */
  async attachAnnotations(paths: readonly string[]): Promise<void> {
    let added = 0;
    let skipped = 0;
    for (const raw of paths) {
      const rel = raw.replace(/\\/g, '/');
      const id = `annotations:${rel}`;
      if (this.pending.some((a) => a.id === id)) {
        continue;
      }
      const open = await openAnnotationCount(this.c.project, rel);
      if (open === 0) {
        continue;
      }
      if (this.pending.filter((a) => a.kind === 'annotations').length >= ANNOTATION_ATTACH_LIMIT) {
        skipped++;
        continue;
      }
      this.pending.push({ id, kind: 'annotations', label: `批注 · ${labelOfFile(this.c, rel)}（${open} 条）`, relPath: rel });
      added++;
    }
    if (added > 0) {
      this.c.post({ type: 'agentAttachments', items: this.pending.map(serializeAttachment) });
    }
    if (skipped > 0) {
      this.c.toast(`批注附件一次最多挂 ${ANNOTATION_ATTACH_LIMIT} 份，另外 ${skipped} 份没挂上，agent 会用 annotations open 自己看。`);
    }
  }

  /** 壳注入托管运行时与本工程 MCP 端点提供器。 */
  attach(deps: AgentDeps): void {
    this.deps = deps;
    void this.refreshHarnesses().then(() => {
      if (this.c.hosts.size > 0) {
        void this.c.pushState();
      }
    });
  }

  /** 托管 agent 给人看的名字（探测过的列表里有就用它，没有就是 id）。回复批注时署这个名。 */
  harnessName(harnessId: string): string {
    return this.harnessesCache.find((h) => h.id === harnessId)?.name ?? harnessId;
  }

  /** 重新探测可用托管 agent 列表并更新缓存。未 attach 时恒为空。 */
  async refreshHarnesses(): Promise<AgentHarnessStatus[]> {
    if (!this.deps) {
      this.harnessesCache = [];
      return [];
    }
    try {
      this.harnessesCache = await this.deps.runtime.harnesses();
    } catch (err) {
      log.warn(`探测托管 agent 列表失败：${describeError(err)}`);
      this.harnessesCache = [];
    }
    return this.harnessesCache;
  }

  /** 供 `ViewState.agents` 读取：未 attach 时为空数组。 */
  async getHarnesses(): Promise<AgentHarnessStatus[]> {
    if (!this.deps) {
      return [];
    }
    if (this.harnessesCache.length === 0) {
      await this.refreshHarnesses();
    }
    return this.harnessesCache;
  }

  /** 查找指定会话正在内存里活着的 `ChatSession`（切回后台跑着的会话时保留最新内存轮次）。 */
  liveSession(sessionId: string): ChatSession | undefined {
    return this.lives.get(sessionId)?.session;
  }

  /**
   * 供 `controller/mcp.ts` 按 `origin.sessionId` 查找正在跑的那一轮托管会话。
   * 找不到或那一轮已经结束时返回 undefined（MCP 调用回落到普通 MCP 气泡）。
   */
  activeTurnFor(sessionId: string): { session: ChatSession; turn: ChatTurn; isCurrent: boolean } | undefined {
    const live = this.lives.get(sessionId);
    if (!live || !live.activeTurn || live.phase !== 'running') {
      return undefined;
    }
    return {
      session: live.session,
      turn: live.activeTurn,
      isCurrent: this.currentId === sessionId,
    };
  }

  /**
   * 供 `controller/mcp.ts` 在外部连接器（无 `origin`）调用时做归属启发式：
   * 当且仅当此刻恰好只有一个 `toolsVia === 'external'` 的托管轮正在跑时，把工具条挂回那一轮。
   */
  soleExternalActiveTurn(): { session: ChatSession; turn: ChatTurn; isCurrent: boolean } | undefined {
    let hit: LiveAgent | undefined;
    for (const live of this.lives.values()) {
      if (live.toolsVia === 'external' && live.activeTurn && live.phase === 'running') {
        if (hit) {
          return undefined;
        }
        hit = live;
      }
    }
    if (!hit || !hit.activeTurn) {
      return undefined;
    }
    return {
      session: hit.session,
      turn: hit.activeTurn,
      isCurrent: this.currentId === hit.session.id,
    };
  }

  /** 判断某个会话当前是否正在启动或跑一轮。 */
  isBusy(sessionId: string): boolean {
    const live = this.lives.get(sessionId);
    return live?.phase === 'starting' || live?.phase === 'running';
  }

  /** 构造指定托管会话的运行态快照，用于 `agentState` 消息推送。 */
  stateViewFor(session: ChatSession | null): AgentSessionStateView | null {
    if (!this.deps || !session?.agent) {
      return null;
    }
    const live = this.lives.get(session.id);
    const pendingPermissions = [...this.pendingPermissions.values()]
      .filter((p) => p.card.sessionId === session.id)
      .map((p) => p.card);
    const pendingElicitations = [...this.pendingElicitations.values()]
      .filter((e) => e.card.sessionId === session.id)
      .map((e) => e.card);
    return {
      sessionId: session.id,
      harnessId: session.agent.harnessId,
      phase: live?.phase ?? 'closed',
      ...(live?.agentName ? { agentName: live.agentName } : {}),
      options: live?.options ?? [],
      commands: live?.commands ?? [],
      pendingPermissions,
      pendingElicitations,
    };
  }

  /** 推送 Agent 页当前托管会话的运行态（无当前托管会话或未 attach 推 null）。 */
  pushStateForCurrent(to?: ViewHost['post']): void {
    this.c.post({ type: 'agentState', state: this.stateViewFor(this.current) }, to);
  }

  /** 重连或切回托管会话时重推待答卡片与托管状态。`to`：只推给刚连上的那个窗口。 */
  resendForCurrent(to?: ViewHost['post']): void {
    this.pushStateForCurrent(to);
    const sid = this.currentId;
    if (!sid) {
      return;
    }
    for (const p of this.pendingPermissions.values()) {
      if (p.card.sessionId === sid) {
        this.c.post({ type: 'agentPermission', request: p.card }, to);
      }
    }
    for (const e of this.pendingElicitations.values()) {
      if (e.card.sessionId === sid) {
        this.c.post({ type: 'agentElicitation', request: e.card }, to);
      }
    }
  }

  /** 停止指定（缺省为 Agent 页当前）托管会话正在跑的那一轮。 */
  stop(sessionId = this.currentId ?? undefined): boolean {
    if (!sessionId) {
      return false;
    }
    const live = this.lives.get(sessionId);
    if (!live || !live.activeAbort) {
      return false;
    }
    log.info('用户停止托管 agent 当前轮次', `会话 ${sessionId}`);
    live.activeAbort.abort(new CancelledError());
    this.cancelPendingForSession(sessionId);
    return true;
  }

  /** 向 Agent 页当前（或指定）托管会话发送一轮消息。 */
  async send(req: { text: string; attachments?: SerializedAttachment[]; sessionId?: string }): Promise<void> {
    const session = req.sessionId
      ? (this.current?.id === req.sessionId ? this.current : this.lives.get(req.sessionId)?.session ?? null)
      : this.current;
    if (!session?.agent) {
      this.c.toast('请先在 Agent 页新建或选择一个托管 Agent 会话。', 'error');
      return;
    }
    if (!this.deps) {
      this.c.toast('当前环境未启用托管 agent。', 'error');
      return;
    }
    const text = req.text.trim();
    if (!text) {
      this.c.toast('请先输入内容。', 'error');
      return;
    }
    if (this.isBusy(session.id)) {
      this.c.toast('当前托管 agent 上一轮尚未结束，请等待或先停止。', 'error');
      return;
    }

    const attachments =
      this.pending.length > 0 ? [...this.pending] : (req.attachments ?? []).map(toAttachment);
    const userTurn: ChatTurn = {
      id: makeTurnId(),
      role: 'user',
      content: text,
      at: nowIso(),
      ...(attachments.length > 0 ? { attachments } : {}),
    };
    const priorTurns = [...session.turns];
    session.turns.push(userTurn);
    if (session.turns.length === 1) {
      session.title = deriveTitle(turnPreview(userTurn));
    }
    this.pending = [];

    if (this.currentId === session.id) {
      this.c.post({ type: 'turnDone', turn: serializeTurn(userTurn), sessionId: session.id });
      this.c.post({ type: 'agentAttachments', items: [] });
    }
    await persistSession(this.c, session);

    const assistantTurn: ChatTurn = {
      id: makeTurnId(),
      role: 'assistant',
      content: '',
      at: nowIso(),
      agent: true,
      segments: [],
    };
    session.turns.push(assistantTurn);
    if (this.currentId === session.id) {
      this.c.post({ type: 'turnDone', turn: serializeTurn(assistantTurn), sessionId: session.id });
    }

    const harnessId = session.agent.harnessId;
    const harnessLabel = this.harnessesCache.find((h) => h.id === harnessId)?.name ?? harnessId;
    const abort = new AbortController();

    try {
      await runTask(
        `Agent：${harnessLabel}`,
        async (task) => {
          const onTaskAbort = () => {
            abort.abort(new CancelledError());
            this.cancelPendingForSession(session.id);
          };
          if (task.signal.aborted) {
            onTaskAbort();
          } else {
            task.signal.addEventListener('abort', onTaskAbort, { once: true });
          }

          try {
            task.report({ message: '连接中…' });
            const { live, openedNow } = await this.ensureLive(session, assistantTurn, abort);
            if (!live) {
              return;
            }
            live.activeTurn = assistantTurn;
            live.activeAbort = abort;
            live.phase = 'running';
            live.lastUsedAt = Date.now();
            this.clearIdleTimer(live);
            this.pushIfCurrent(session.id);

            task.report({ message: '构建上下文…' });
            const { blocks, notes } = await this.buildPromptBlocks(
              live,
              text,
              attachments,
              openedNow && !live.handle?.resumed ? priorTurns : undefined
            );
            if (notes.length > 0) {
              assistantTurn.agentNotes = [...(assistantTurn.agentNotes ?? []), ...notes];
            }

            task.report({ message: '思考与执行中…' });
            const end = await live.handle!.prompt(blocks, abort.signal);
            if (end.usage) {
              assistantTurn.agentUsage = { ...(assistantTurn.agentUsage ?? {}), ...end.usage };
              if (this.currentId === session.id) {
                this.c.post({
                  type: 'agentUsage',
                  turnId: assistantTurn.id,
                  usage: assistantTurn.agentUsage,
                  sessionId: session.id,
                });
              }
            }
            if (end.stopReason === 'cancelled' || abort.signal.aborted) {
              assistantTurn.interrupted = true;
            }
          } catch (err) {
            if (abort.signal.aborted || err instanceof CancelledError) {
              assistantTurn.interrupted = true;
            } else {
              // 进程崩溃时 stdout EOF 常早于 exit 事件到达；稍等 exited 落定，让 handleExit 先记下 crash 与 stderrTail。
              const live = this.lives.get(session.id);
              if (live?.handle) {
                await Promise.race([live.handle.exited, new Promise<void>((r) => setTimeout(r, 150))]);
              }
              if (!assistantTurn.agentError) {
                const message = describeError(err);
                assistantTurn.error = message;
                assistantTurn.agentError = { kind: 'error', message };
                log.error(`托管 agent(${harnessId}) 轮次失败：${message}`, err);
              }
            }
          } finally {
            task.signal.removeEventListener('abort', onTaskAbort);
            this.cancelPendingForSession(session.id);
            const live = this.lives.get(session.id);
            if (live && live.activeTurn === assistantTurn) {
              live.activeTurn = undefined;
              live.activeAbort = undefined;
              live.lastUsedAt = Date.now();
              if (live.handle && !live.closing) {
                live.phase = 'idle';
                this.scheduleIdleReap(live);
              } else {
                live.phase = 'closed';
              }
            }
          }
        },
        { scope: 'Agent' }
      );
    } catch {
      // runTask 会重抛内部未捕获异常；上面已兜底记在 assistantTurn 上，这里不再上抛。
    } finally {
      // 放在 runTask 退出之后再推最终 turnDone：此时 activeTasks 已清空，作者立刻点「撤销这一轮」不会撞上任务未退出。
      await persistSession(this.c, session);
      if (this.currentId === session.id) {
        // 方案 A：不再整份重推 agentSession（$O(N^2)$：每轮都把已有全部历史轮次搭进去）。
        // 标题/会话下拉框已经由 persistSession → onPersistSession → pushAgentSessions() 独立同步，
        // 前端 upsertAgentTurn 处理 turnDone 时也会原地更新 agentStore.agentSession.turns，不丢数据。
        this.c.post({ type: 'turnDone', turn: serializeTurn(assistantTurn), sessionId: session.id });
        this.pushStateForCurrent();
      }
    }
  }

  /** 修改当前托管会话的选项：记进 `session.agent.options` 并落盘，进程活着时同步调 `setOption`。 */
  async setOption(optionId: string, value: string, sessionId?: string): Promise<void> {
    const session = sessionId
      ? (this.current?.id === sessionId ? this.current : this.lives.get(sessionId)?.session ?? null)
      : this.current;
    if (!session?.agent) {
      return;
    }
    const id = optionId.trim();
    if (!id) {
      return;
    }
    session.agent.options = { ...(session.agent.options ?? {}), [id]: value };
    await persistSession(this.c, session);

    const live = this.lives.get(session.id);
    if (live?.handle) {
      try {
        await live.handle.setOption(id, value);
        live.options = live.options.map((o) => (o.id === id ? { ...o, current: value } : o));
      } catch (err) {
        const msg = `设置选项 ${id} 失败：${describeError(err)}`;
        log.warn(msg);
        this.c.post({ type: 'agentNotice', level: 'warn', text: msg, sessionId: session.id });
      }
    }
    if (this.currentId === session.id) {
      this.c.post({ type: 'agentSession', session: serializeSession(session) });
      this.pushStateForCurrent();
    }
  }

  /**
   * 第 26 条：会话的思考深度只在托管 agent 报了 `category === 'thought_level'` 的选项时映射过去。
   */
  async syncThinking(session: ChatSession, depth: ThinkingDepth): Promise<void> {
    if (!session.agent) {
      return;
    }
    const live = this.lives.get(session.id);
    if (!live?.handle) {
      return;
    }
    const opt = live.options.find((o) => o.category === 'thought_level');
    if (!opt) {
      return;
    }
    const mapped = mapThinkingToOption(depth, opt);
    if (!mapped || mapped === opt.current) {
      return;
    }
    session.agent.options = { ...(session.agent.options ?? {}), [opt.id]: mapped };
    await persistSession(this.c, session);
    try {
      await live.handle.setOption(opt.id, mapped);
      live.options = live.options.map((o) => (o.id === opt.id ? { ...o, current: mapped } : o));
      this.pushIfCurrent(session.id);
    } catch (err) {
      log.warn(`同步思考深度到托管 agent 失败：${describeError(err)}`);
    }
  }

  /** 回答待答权限卡片。 */
  resolvePermission(requestId: string, answer: AgentPermissionAnswer): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) {
      return;
    }
    pending.settle(answer);
  }

  /** 回答待答表单（elicitation）卡片。 */
  resolveElicitation(requestId: string, answer: AgentElicitationAnswer): void {
    const pending = this.pendingElicitations.get(requestId);
    if (!pending) {
      return;
    }
    pending.settle(answer);
  }

  /** 手动关闭指定（缺省为 Agent 页当前）托管会话的进程并作废其授权令牌。 */
  async closeSession(sessionId = this.currentId ?? undefined, reason = '手动关闭'): Promise<void> {
    if (!sessionId) {
      return;
    }
    const live = this.lives.get(sessionId);
    if (!live) {
      return;
    }
    await this.teardownLive(live, reason);
    this.pushIfCurrent(sessionId);
  }

  /** 关闭全部活着的托管进程并等待退出（服务退出或关闭全部工程时调用，避免遗留孤儿进程）。 */
  async closeAll(reason = '关闭全部会话'): Promise<void> {
    const all = [...this.lives.values()];
    await Promise.all(all.map((live) => this.teardownLive(live, reason)));
  }

  /** 控制器 dispose / 换工程时关闭全部活着的托管进程与定时器。 */
  dispose(): void {
    for (const p of [...this.pendingPermissions.values()]) {
      p.settle({ cancelled: true });
    }
    for (const e of [...this.pendingElicitations.values()]) {
      e.settle({ action: 'cancel' });
    }
    const all = [...this.lives.values()];
    this.lives.clear();
    for (const live of all) {
      this.clearIdleTimer(live);
      live.closing = true;
      live.activeAbort?.abort(new CancelledError());
      this.revokeEndpoint(live);
      void live.handle?.close().catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- 内部：启动与池管理

  private async ensureLive(
    session: ChatSession,
    turn: ChatTurn,
    abort: AbortController
  ): Promise<{ live?: LiveAgent; openedNow: boolean }> {
    const existing = this.lives.get(session.id);
    if (existing?.handle && !existing.closing) {
      existing.session = session;
      return { live: existing, openedNow: false };
    }

    const settings = readAgentsSettings();
    const evicted = await this.enforceMaxLive(settings.maxLive, session.id);
    if (!evicted) {
      const msg = `同时运行的托管 agent 已达上限（${settings.maxLive} 个）且均在执行中，请先等待或停止其中一个。`;
      turn.error = msg;
      turn.agentError = { kind: 'error', message: msg };
      return { live: undefined, openedNow: false };
    }

    const harnessId = session.agent!.harnessId;
    const cachedStatus = this.harnessesCache.find((h) => h.id === harnessId);
    const customCfg = settings.custom.find((c) => c.id === harnessId);
    const toolsVia: AgentToolsVia =
      cachedStatus?.toolsVia === 'external' || customCfg?.toolsVia === 'external' ? 'external' : 'acp';

    const live: LiveAgent = {
      session,
      harnessId,
      toolsVia,
      phase: 'starting',
      endpointRevoked: false,
      options: [],
      commands: [],
      lastUsedAt: Date.now(),
      activeTurn: turn,
      activeAbort: abort,
      closing: false,
    };
    this.lives.set(session.id, live);
    this.pushIfCurrent(session.id);

    let endpoint: AgentMcpEndpoint | undefined;
    try {
      endpoint = await this.deps!.mcpEndpoint({ sessionId: session.id });
      if (!endpoint) {
        throw new AgentStartError('protocol', '无法为托管 agent 分配本工程 MCP 端点。');
      }
      live.endpoint = endpoint;

      const handle = await this.deps!.runtime.open(
        {
          harnessId: live.harnessId,
          cwd: this.c.project.root,
          systemAppend: buildAgentSystemAppend(live.toolsVia),
          project: endpoint,
          extraMcpServers: settings.extraMcpServers,
          resumeId: session.agent!.acpSessionId,
          options: session.agent!.options,
        },
        {
          onEvent: (e) => this.handleEvent(live, e),
          onPermission: (req) => this.askPermission(live, req),
          onElicitation: (req) => this.askElicitation(live, req),
        },
        abort.signal
      );

      live.handle = handle;
      live.agentName = handle.agentName;
      live.options = [...handle.options];
      live.commands = [...handle.commands];
      session.agent!.acpSessionId = handle.sessionId;
      await persistSession(this.c, session);

      // 第 26 条：起进程后如会话设过思考深度且 agent 报了 thought_level 选项，映射过去。
      if (session.thinking) {
        await this.syncThinking(session, session.thinking);
      }

      void handle.exited.then((exit) => this.handleExit(live, exit));
      return { live, openedNow: true };
    } catch (err) {
      live.closing = true;
      live.phase = 'closed';
      this.lives.delete(session.id);
      this.revokeEndpoint(live);
      if (abort.signal.aborted || err instanceof CancelledError) {
        turn.interrupted = true;
        return { live: undefined, openedNow: false };
      }
      const agentError = this.formatStartError(live.harnessId, err);
      turn.agentError = agentError;
      turn.error = formatTurnErrorText(agentError);
      log.error(`启动托管 agent(${live.harnessId}) 失败：${agentError.message}`, agentError.stderrTail ?? err);
      return { live: undefined, openedNow: false };
    }
  }

  private async enforceMaxLive(maxLive: number, incomingSessionId: string): Promise<boolean> {
    const others = [...this.lives.values()].filter((l) => l.session.id !== incomingSessionId && !l.closing);
    if (others.length < maxLive) {
      return true;
    }
    const idleCandidates = others
      .filter((l) => l.phase === 'idle')
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const need = others.length - maxLive + 1;
    if (idleCandidates.length < need) {
      return false;
    }
    for (const victim of idleCandidates.slice(0, need)) {
      log.info(`托管进程数超过上限 ${maxLive}，回收最久未用的会话 ${victim.session.id}`);
      await this.teardownLive(victim, '超出进程上限回收');
    }
    return true;
  }

  private scheduleIdleReap(live: LiveAgent): void {
    this.clearIdleTimer(live);
    const ms = this.deps?.idleTimeoutMs ?? readAgentsSettings().idleMinutes * 60_000;
    if (!(ms > 0)) {
      return;
    }
    const timer = setTimeout(() => {
      if (this.lives.get(live.session.id) === live && live.phase === 'idle') {
        log.info(`托管会话 ${live.session.id} 空闲超时，自动回收`);
        void this.teardownLive(live, '空闲回收').then(() => this.pushIfCurrent(live.session.id));
      }
    }, ms);
    timer.unref?.();
    live.idleTimer = timer;
  }

  private clearIdleTimer(live: LiveAgent): void {
    if (live.idleTimer) {
      clearTimeout(live.idleTimer);
      live.idleTimer = undefined;
    }
  }

  private async teardownLive(live: LiveAgent, _reason: string): Promise<void> {
    if (live.closing) {
      return;
    }
    live.closing = true;
    live.phase = 'closed';
    this.clearIdleTimer(live);
    live.activeAbort?.abort(new CancelledError());
    this.cancelPendingForSession(live.session.id);
    this.lives.delete(live.session.id);
    this.revokeEndpoint(live);
    try {
      await live.handle?.close();
    } catch (err) {
      log.warn(`关闭托管 agent(${live.harnessId}) 进程时出错：${describeError(err)}`);
    }
  }

  private revokeEndpoint(live: LiveAgent): void {
    if (live.endpoint && !live.endpointRevoked) {
      live.endpointRevoked = true;
      try {
        live.endpoint.revoke();
      } catch {
        /* 幂等清理 */
      }
    }
  }

  private handleExit(live: LiveAgent, exit: AgentExit): void {
    if (this.lives.get(live.session.id) === live) {
      this.lives.delete(live.session.id);
    }
    this.clearIdleTimer(live);
    this.revokeEndpoint(live);
    this.cancelPendingForSession(live.session.id);
    const wasExpected = exit.expected || live.closing;
    live.closing = true;
    live.phase = 'closed';

    if (!wasExpected) {
      const reason =
        exit.code !== null
          ? `进程异常退出（退出码 ${exit.code}）`
          : exit.signal
            ? `进程被信号终止（${exit.signal}）`
            : '进程意外退出';
      const crashErr: AgentTurnError = {
        kind: 'crash',
        message: `${live.agentName ?? live.harnessId} ${reason}，下一条消息将重新启动。`,
        ...(exit.stderrTail ? { stderrTail: exit.stderrTail } : {}),
      };
      log.error(`托管 agent(${live.harnessId}) 崩溃：${reason}`, exit.stderrTail);
      const turn = live.activeTurn;
      if (turn) {
        turn.agentError = crashErr;
        turn.error = formatTurnErrorText(crashErr);
        void persistSession(this.c, live.session);
        if (this.currentId === live.session.id) {
          this.c.post({ type: 'turnDone', turn: serializeTurn(turn), sessionId: live.session.id });
        }
      } else if (this.currentId === live.session.id) {
        this.c.post({ type: 'agentNotice', level: 'warn', text: crashErr.message, sessionId: live.session.id });
      }
    }
    this.pushIfCurrent(live.session.id);
  }

  // ---------------------------------------------------------------- 内部：事件落段

  private handleEvent(live: LiveAgent, e: AgentEvent): void {
    const turn = live.activeTurn;
    const sid = live.session.id;
    const isCurrent = this.currentId === sid;

    switch (e.kind) {
      case 'text': {
        if (!turn) {
          return;
        }
        turn.content += e.text;
        const segs = (turn.segments ??= []);
        const last = segs[segs.length - 1];
        if (last?.kind === 'text') {
          last.text += e.text;
        } else {
          segs.push({ kind: 'text', text: e.text });
        }
        if (isCurrent) {
          this.c.post({ type: 'delta', turnId: turn.id, text: e.text, sessionId: sid });
        }
        return;
      }

      case 'thought': {
        if (!turn) {
          return;
        }
        const segs = (turn.segments ??= []);
        const last = segs[segs.length - 1];
        if (last?.kind === 'thought') {
          last.text += e.text;
        } else {
          segs.push({ kind: 'thought', text: e.text });
        }
        if (isCurrent) {
          this.c.post({ type: 'agentThought', turnId: turn.id, text: e.text, sessionId: sid });
        }
        return;
      }

      case 'plan': {
        if (!turn) {
          return;
        }
        const entries = e.entries.map((item) => ({ ...item }));
        const segs = (turn.segments ??= []);
        const last = segs[segs.length - 1];
        if (last?.kind === 'plan') {
          last.entries = entries;
        } else {
          segs.push({ kind: 'plan', entries });
        }
        if (isCurrent) {
          this.c.post({ type: 'agentPlan', turnId: turn.id, entries, sessionId: sid });
        }
        return;
      }

      case 'tool': {
        // 本工程 MCP 工具由 controller/mcp.ts 挂进这一轮，不重复画。
        if (e.ownMcp || !turn) {
          return;
        }
        const segs = (turn.segments ??= []);
        let existing: TurnToolCall | undefined;
        for (let i = segs.length - 1; i >= 0; i -= 1) {
          const s = segs[i];
          if (s.kind === 'tool' && s.call.callId === e.id && s.call.native) {
            existing = s.call;
            break;
          }
        }
        const summary = e.detail ? clipText(e.detail, 200) : statusSummary(e.status);
        if (!existing) {
          const row: TurnToolCall = {
            callId: e.id,
            name: e.toolKind || 'native',
            title: e.title,
            ok: e.status !== 'failed',
            summary,
            elapsedMs: 0,
            native: true,
            ...(e.toolKind ? { toolKind: e.toolKind } : {}),
            ...(e.detail ? { resultText: clipText(e.detail, NATIVE_DETAIL_LIMIT) } : {}),
          };
          segs.push({ kind: 'tool', call: row });
          if (isCurrent) {
            this.c.post({
              type: 'toolCall',
              turnId: turn.id,
              callId: row.callId,
              name: row.name,
              title: row.title,
              detail: e.detail,
              native: true,
              ...(row.toolKind ? { toolKind: row.toolKind } : {}),
              sessionId: sid,
            });
            if (e.status === 'completed' || e.status === 'failed') {
              this.c.post({
                type: 'toolResult',
                turnId: turn.id,
                callId: row.callId,
                name: row.name,
                ok: row.ok,
                summary: row.summary,
                elapsedMs: row.elapsedMs,
                resultText: row.resultText,
                native: true,
                ...(row.toolKind ? { toolKind: row.toolKind } : {}),
                sessionId: sid,
              });
            }
          }
        } else {
          existing.title = e.title || existing.title;
          existing.ok = e.status !== 'failed';
          existing.summary = summary;
          if (e.toolKind) {
            existing.toolKind = e.toolKind;
          }
          if (e.detail) {
            existing.resultText = clipText(e.detail, NATIVE_DETAIL_LIMIT);
          }
          if (isCurrent && (e.status === 'completed' || e.status === 'failed')) {
            this.c.post({
              type: 'toolResult',
              turnId: turn.id,
              callId: existing.callId,
              name: existing.name,
              ok: existing.ok,
              summary: existing.summary,
              elapsedMs: existing.elapsedMs,
              resultText: existing.resultText,
              native: true,
              ...(existing.toolKind ? { toolKind: existing.toolKind } : {}),
              sessionId: sid,
            });
          }
        }
        return;
      }

      case 'commands':
        live.commands = [...e.commands];
        this.pushIfCurrent(live.session.id);
        return;

      case 'options':
        live.options = [...e.options];
        this.pushIfCurrent(live.session.id);
        return;

      case 'usage':
        if (turn) {
          turn.agentUsage = {
            ...(turn.agentUsage ?? {}),
            ...(e.usedTokens !== undefined ? { usedTokens: e.usedTokens } : {}),
            ...(e.contextSize !== undefined ? { contextSize: e.contextSize } : {}),
            ...(e.cost !== undefined ? { cost: e.cost } : {}),
          };
          if (isCurrent) {
            this.c.post({ type: 'agentUsage', turnId: turn.id, usage: turn.agentUsage, sessionId: sid });
          }
        }
        return;

      case 'notice':
        if (turn) {
          turn.agentNotes = [...(turn.agentNotes ?? []), e.text];
        }
        if (isCurrent) {
          this.c.post({ type: 'agentNotice', turnId: turn?.id, level: e.level, text: e.text, sessionId: sid });
        }
        return;
    }
  }

  // ---------------------------------------------------------------- 内部：权限与表单卡片

  private askPermission(live: LiveAgent, req: AgentPermissionRequest): Promise<AgentPermissionAnswer> {
    if (live.closing || live.activeAbort?.signal.aborted) {
      return Promise.resolve({ cancelled: true });
    }
    const requestId = nextCardId('ap');
    const card: AgentPermissionCard = {
      requestId,
      sessionId: live.session.id,
      turnId: live.activeTurn?.id ?? '',
      title: req.title,
      ...(req.toolKind ? { toolKind: req.toolKind } : {}),
      ...(req.detail ? { detail: req.detail } : {}),
      options: req.options,
    };

    return new Promise<AgentPermissionAnswer>((resolve) => {
      let settled = false;
      const settle = (answer: AgentPermissionAnswer) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.pendingPermissions.delete(requestId);
        this.c.post({
          type: 'agentPermissionDone',
          requestId,
          sessionId: live.session.id,
          ...('optionId' in answer ? { optionId: answer.optionId } : { cancelled: true }),
        });
        this.pushIfCurrent(live.session.id);
        resolve(answer);
      };

      const timeoutMs = this.deps?.cardTimeoutMs ?? DEFAULT_CARD_TIMEOUT_MS;
      const timer = setTimeout(() => {
        log.warn(`权限询问超时（${requestId}），按取消处理`);
        settle({ cancelled: true });
      }, timeoutMs);
      timer.unref?.();

      this.pendingPermissions.set(requestId, { card, settle, timer });
      if (this.currentId === live.session.id) {
        this.c.post({ type: 'agentPermission', request: card });
        this.pushStateForCurrent();
      }
    });
  }

  private askElicitation(live: LiveAgent, req: AgentElicitation): Promise<AgentElicitationAnswer> {
    if (live.closing || live.activeAbort?.signal.aborted) {
      return Promise.resolve({ action: 'cancel' });
    }
    const requestId = nextCardId('ae');
    const card: AgentElicitationCard = {
      requestId,
      sessionId: live.session.id,
      turnId: live.activeTurn?.id ?? '',
      message: req.message,
      schema: req.schema,
    };

    return new Promise<AgentElicitationAnswer>((resolve) => {
      let settled = false;
      const settle = (answer: AgentElicitationAnswer) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.pendingElicitations.delete(requestId);
        this.c.post({ type: 'agentElicitationDone', requestId, sessionId: live.session.id, action: answer.action });
        this.pushIfCurrent(live.session.id);
        resolve(answer);
      };

      const timeoutMs = this.deps?.cardTimeoutMs ?? DEFAULT_CARD_TIMEOUT_MS;
      const timer = setTimeout(() => {
        log.warn(`表单询问超时（${requestId}），按取消处理`);
        settle({ action: 'cancel' });
      }, timeoutMs);
      timer.unref?.();

      this.pendingElicitations.set(requestId, { card, settle, timer });
      if (this.currentId === live.session.id) {
        this.c.post({ type: 'agentElicitation', request: card });
        this.pushStateForCurrent();
      }
    });
  }

  private cancelPendingForSession(sessionId: string): void {
    for (const p of [...this.pendingPermissions.values()]) {
      if (p.card.sessionId === sessionId) {
        p.settle({ cancelled: true });
      }
    }
    for (const e of [...this.pendingElicitations.values()]) {
      if (e.card.sessionId === sessionId) {
        e.settle({ action: 'cancel' });
      }
    }
  }

  // ---------------------------------------------------------------- 内部：Prompt 拼装

  private async buildPromptBlocks(
    live: LiveAgent,
    userText: string,
    attachments: Attachment[],
    recapTurns?: ChatTurn[]
  ): Promise<{ blocks: AgentPromptBlock[]; notes: string[] }> {
    const blocks: AgentPromptBlock[] = [];
    const notes: string[] = [];

    // 1. 续不上会话时的前情摘要（第 2 条：不静默截断，截掉了多少写明在 notes 里）
    if (recapTurns && recapTurns.length > 0) {
      const recap = buildHistoryRecap(recapTurns, RECAP_CHAR_LIMIT, RECAP_TURN_LIMIT);
      if (recap.text) {
        blocks.push({ type: 'text', text: recap.text });
      }
      if (recap.note) {
        notes.push(recap.note);
        log.warn(recap.note);
      }
    }

    // 2. 状态简报（第 20 条：与上次发给这个托管会话的那份逐字比，变了才带）
    try {
      if (await this.c.project.isInitialized()) {
        const brief = await buildStateBrief(this.c.project, live.session.target);
        if (brief && brief !== live.lastBrief) {
          live.lastBrief = brief;
          blocks.push({ type: 'text', text: brief });
        }
      }
    } catch (err) {
      log.warn(`构建状态简报失败：${describeError(err)}`);
    }

    // 3. 作者 @ 的文件（经网关读；drafts/ 只有显式 @ 时才在这里出现，第 10 条）与显式选区附件
    // 注：不在这里自动调用 `getHost().selectionAttachment()`——那是交互式入口（独立版会弹粘贴框），
    // 选区由作者点「加入选区」后进入 `attachments` 随本轮一并带来。
    for (const att of attachments) {
      const block = await this.attachmentToBlock(att, notes);
      if (block) {
        blocks.push(block);
      }
    }

    // 4. 作者原话（含 /xxx 斜杠命令原样透传）
    blocks.push({ type: 'text', text: userText });

    return { blocks, notes };
  }

  private async attachmentToBlock(att: Attachment, notes: string[]): Promise<AgentPromptBlock | undefined> {
    if (att.kind === 'annotations' && att.relPath) {
      // 一份文件的待处理批注：全文原样、批注处插编号标记、说明与处理要求在末尾（发送这一刻按磁盘生成）。
      const view = await annotatedViewOf(this.c.workspace, this.c.project, att.relPath, labelOfFile(this.c, att.relPath));
      if (view.open === 0) {
        notes.push(`附件「${att.label}」那份文件现在没有待处理的批注了，已跳过`);
        return undefined;
      }
      return { type: 'resource', uri: `novelwarden://${att.relPath}#annotations`, text: view.text, mimeType: 'text/plain' };
    }
    if (att.kind === 'selection') {
      const text = att.text?.trim();
      if (!text) {
        return undefined;
      }
      const rangeSuffix = att.range ? `#L${att.range.start}-${att.range.end}` : '';
      const uri = `novelwarden://${att.relPath ?? 'selection'}${rangeSuffix}`;
      return { type: 'resource', uri, text, mimeType: 'text/plain' };
    }
    if (!att.relPath) {
      return undefined;
    }
    try {
      const res = await this.c.workspace.read(att.relPath);
      const mimeType = att.relPath.toLowerCase().endsWith('.md') ? 'text/markdown' : 'text/plain';
      return { type: 'resource', uri: `novelwarden://${att.relPath}`, text: res.text, mimeType };
    } catch (err) {
      const note = `附件 ${att.relPath} 读取失败，已跳过：${describeError(err)}`;
      notes.push(note);
      log.warn(note);
      return undefined;
    }
  }

  private formatStartError(harnessId: string, err: unknown): AgentTurnError {
    if (err instanceof AgentStartError) {
      const status = this.harnessesCache.find((h) => h.id === harnessId);
      const hint =
        err.hint ??
        (err.kind === 'missing'
          ? status?.installHint
          : err.kind === 'auth'
            ? `请先在终端登录 ${status?.name ?? harnessId}，然后再重试。`
            : undefined);
      return {
        kind: err.kind,
        message: err.message,
        ...(hint ? { hint } : {}),
        ...(err.stderrTail ? { stderrTail: err.stderrTail } : {}),
      };
    }
    return {
      kind: 'error',
      message: describeError(err),
    };
  }

  private pushIfCurrent(sessionId: string): void {
    if (this.currentId === sessionId) {
      this.pushStateForCurrent();
    }
  }
}

// ---------------------------------------------------------------- 纯函数工具

/** 把 `ThinkingDepth` 映射到托管 agent 的 `thought_level` 选项值。 */
export function mapThinkingToOption(depth: ThinkingDepth, option: AgentOption): string | undefined {
  if (option.category !== 'thought_level' || option.values.length === 0) {
    return undefined;
  }
  const candidates: Record<ThinkingDepth, string[]> = {
    off: ['off', 'none', 'disabled', '0', 'minimal'],
    low: ['low', 'minimal', 'light', '1'],
    medium: ['medium', 'mid', 'moderate', 'normal', 'default', '2'],
    high: ['high', 'deep', 'heavy', '3'],
    max: ['max', 'xhigh', 'highest', 'high', 'deep', '4'],
  };
  const wanted = candidates[depth] ?? [];
  for (const key of wanted) {
    const hit = option.values.find((v) => v.value.toLowerCase() === key || v.name.toLowerCase() === key);
    if (hit) {
      return hit.value;
    }
  }
  return undefined;
}

/**
 * 续不上上次 ACP 会话时，把历史对话压成一段前情摘要。
 * 由近及远保留；超出预算时丢弃更早的轮次或截短单轮，并明确返回截断说明（第 2 条不静默截断）。
 */
export function buildHistoryRecap(
  turns: readonly ChatTurn[],
  charLimit = RECAP_CHAR_LIMIT,
  perTurnLimit = RECAP_TURN_LIMIT
): { text: string; note?: string; droppedTurns: number; clippedTurns: number } {
  const usable = turns
    .map((t) => ({ role: t.role, text: turnRecapBody(t) }))
    .filter((t) => t.text.length > 0);
  if (usable.length === 0) {
    return { text: '', droppedTurns: 0, clippedTurns: 0 };
  }

  const kept: string[] = [];
  let used = 0;
  let droppedTurns = 0;
  let clippedTurns = 0;

  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const item = usable[i];
    const prefix = item.role === 'user' ? '【作者】' : '【Agent】';
    let body = item.text;
    if (body.length > perTurnLimit) {
      body = `${body.slice(0, perTurnLimit)}…（已截去 ${body.length - perTurnLimit} 字）`;
      clippedTurns += 1;
    }
    const line = `${prefix}${body}`;
    if (used + line.length > charLimit && kept.length > 0) {
      droppedTurns += 1;
      continue;
    }
    if (used + line.length > charLimit && kept.length === 0) {
      const remain = Math.max(80, charLimit - prefix.length - 20);
      kept.push(`${prefix}${item.text.slice(0, remain)}…（已截去 ${item.text.length - remain} 字）`);
      clippedTurns += 1;
      used = charLimit;
      continue;
    }
    kept.push(line);
    used += line.length + 1;
  }

  kept.reverse();
  const noteParts: string[] = [];
  if (droppedTurns > 0) {
    noteParts.push(`截掉了最早的 ${droppedTurns} 轮`);
  }
  if (clippedTurns > 0) {
    noteParts.push(`截短了 ${clippedTurns} 轮过长内容`);
  }
  const note =
    noteParts.length > 0
      ? `未能续接上次 Agent 会话，已将前情摘要注入本轮（${noteParts.join('，')}）。`
      : undefined;

  const header =
    noteParts.length > 0
      ? `# 前情摘要（未能续接上次会话，共 ${usable.length} 轮，${noteParts.join('，')}）`
      : `# 前情摘要（未能续接上次会话，共 ${usable.length} 轮）`;

  return {
    text: `${header}\n${kept.join('\n')}`,
    ...(note ? { note } : {}),
    droppedTurns,
    clippedTurns,
  };
}

function turnRecapBody(turn: ChatTurn): string {
  const parts: string[] = [];
  if (turn.content.trim()) {
    parts.push(turn.content.trim());
  } else if (turn.segments && turn.segments.length > 0) {
    for (const s of turn.segments) {
      if (s.kind === 'text' && s.text.trim()) {
        parts.push(s.text.trim());
      } else if (s.kind === 'tool') {
        parts.push(`[工具 ${s.call.title}：${s.call.summary}]`);
      }
    }
  }
  return parts.join('\n').trim();
}

/** 「交给 Agent」一次最多挂几份文件的批注（全书的批注散在几十章上时，全文一次塞不下）。 */
const ANNOTATION_ATTACH_LIMIT = 8;

/** 附件上怎么称呼一份文件（「第 3 章 夜访」「细纲 · 第 3 章」）。 */
function labelOfFile(c: ChatController, rel: string): string {
  try {
    const label = describeEditorFile(c.project, rel);
    return label.tag ? `${label.tag} · ${label.title}` : label.title;
  } catch {
    return rel;
  }
}

function toAttachment(a: SerializedAttachment): Attachment {
  const kind =
    a.kind === 'selection' ||
    a.kind === 'file' ||
    a.kind === 'chapter' ||
    a.kind === 'character' ||
    a.kind === 'lore' ||
    a.kind === 'summary' ||
    a.kind === 'annotations'
      ? a.kind
      : 'file';
  return {
    id: a.id,
    kind,
    label: a.label,
    relPath: a.relPath,
    range: a.range,
    text: a.text,
  };
}

function statusSummary(status: 'pending' | 'in_progress' | 'completed' | 'failed'): string {
  switch (status) {
    case 'pending':
      return '等待中…';
    case 'in_progress':
      return '进行中…';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
  }
}

function clipText(text: string, limit: number): string {
  const trimmed = text.trimEnd();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…（还有 ${trimmed.length - limit} 字，已截断）`;
}

function formatTurnErrorText(e: AgentTurnError): string {
  const parts = [e.message];
  if (e.hint) {
    parts.push(`提示：${e.hint}`);
  }
  if (e.stderrTail) {
    parts.push(`stderr：\n${e.stderrTail}`);
  }
  return parts.join('\n');
}
