import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatController, ViewHost, createMcpBackend } from '../../core/controller';
import { createBookAt } from '../../core/actions';
import { inspectBookFile } from '../../core/features/importManuscript';
import { hash } from '../../core/model/fs';
import type { NovelProject } from '../../core/model/project';
import { Workspace, WsError } from '../../core/workspace';
import { readConfig, updateSettings } from '../../core/config';
import {
  pushSettingsTo,
  saveSettingsFrom,
  SettingsSink,
  testConnectionTo,
} from '../../core/controller/settings';
import { Disposable } from '../../core/host';
import { clearApiKey, promptForApiKey } from '../../core/llm/registry';
import type { McpBackend, McpBook, McpCallOrigin } from '../../core/mcp';
import { AddonMessage, InMessage, OutMessage, Tab, WorkspaceItem, WorkspaceRecent } from '../../core/protocol';
import { clearLogs, describeError, recentLogs, scoped } from '../../core/runtime/logger';
import { activeTasks, cancelTask } from '../../core/runtime/progress';
import { appendUsage, clearUsage, readUsage, usageStatus, usageTextFilter, type UsageTextFilter } from '../../core/runtime/usageLog';
import { homeDir } from '../../core/stores';
import { FileHost, parseMergeReply } from './fileHost';
import { createHostDir, listHostDir } from './hostFs';
import type { McpEndpoint } from './mcpEndpoint';
import { currentScope, runInScope, WindowScope } from './scopedHost';
import { openWithSystem } from './systemOpen';
import {
  readWindowState,
  rememberClosed,
  rememberOpen,
  writeWindowState,
} from './windowState';

const log = scoped('工作区');

/** 最后一个窗口离开之后，没答的弹窗再等多久、工程再留多久才关（刷新页面、断线重连都在这段时间里回来）。 */
const IDLE_MS = 60_000;

/**
 * 外部 agent 最近一次用到之后，没有窗口的工程再留多久。比 {@link IDLE_MS} 长：agent 写一章要想几分钟，每一步都重开
 * 一遍工程（重扫全书、开库、挂监听）太慢。
 */
const MCP_IDLE_MS = 10 * 60_000;

/** 多久清扫一次没有窗口的工程（测试里空闲时长调小时跟着小）。 */
const SWEEP_MS = 15_000;

/**
 * 只回给发起的那个窗口的消息：在编辑区里打开一份、跳到一句、打不开的说明。同一本书开着两个窗口（电脑与手机）时，
 * 广播出去会把另一个窗口正写着的标签切走，接着打的字进了别的章。不是窗口发起的（外部 agent、监听）照旧发给每个窗口；
 * 发起的那个窗口已经断开就不发。保存的回执不在此列：别的窗口要靠它知道磁盘变了（带着 `requestId`，不会认错）。
 */
const REQUESTER_ONLY: ReadonlySet<string> = new Set([
  'editorOpen',
  'editorError',
  'editorReveal',
  'candidateDetail',
  'candidateComparison',
  'candidateActionResult',
]);

/** 点了一个后端已经不在等的弹窗。 */
const PROMPT_GONE = '这个弹窗已经失效（断线太久，或者在别的窗口答过了），刚才点的没有生效。还要做的话请重新操作一次。';

/** 记住最近几份合并结果的回答，认得出重发的。 */
const MERGED_ANSWERS = 20;

type PromptResult = Extract<InMessage, { type: 'promptResult' }>;

export interface WorkspaceHubOptions {
  /** 所有窗口共用的设置读写。 */
  config: FileHost['config'];
  /** window.json 所在目录。测试注入，缺省为 ~/.novelwarden。 */
  windowDir?: string;
  /** 没有窗口的工程多久之后关。测试注入。 */
  idleMs?: number;
  /** 托管 ACP agent 运行时覆盖。仅测试注入。 */
  agentRuntime?: unknown;
  /** 托管 agent 空闲回收时长（毫秒）。仅测试注入，缺省读设置项 `idleMinutes`。 */
  agentIdleTimeoutMs?: number;
  /** 书库目录：其下一层里已初始化的小说工程都进 MCP 书单（{@link WorkspaceHub.listBooks}）。 */
  libraryDirs?: readonly string[];
  /** 源码里的固定文案（`assets.ts` 的 `UI_TEXTS`）：操作记录只留这里面的字。不给就一个字都不留。 */
  uiTexts?: readonly string[];
}

/** 一个网页窗口（一条 WebSocket）。 */
export interface WindowConn {
  send(msg: OutMessage | AddonMessage): void;
  /** 这个窗口开着的工程。空窗口没有。 */
  runtime?: Runtime;
  /** 空窗口自己的宿主：弹窗、toast 只回这个窗口。 */
  readonly host: FileHost;
  readonly scope: WindowScope;
  /** 连接时绑定工程的那一步。之后的消息要等它做完。 */
  ready: Promise<void>;
  /**
   * 这个窗口说过看得见的那几页（`visibleTabs`）。空窗口按它补新露出来的设置、日志；开着工程的由
   * {@link WorkspaceHub} 把几个窗口的合起来再交给 controller。
   */
  shownTabs?: Tab[];
}

/** 一个打开着的工程。几个窗口开同一个工程时共用这一份。 */
export interface Runtime {
  id: string;
  root: string;
  name: string;
  project: NovelProject;
  controller: ChatController;
  watch: Disposable;
  host: FileHost;
  scope: WindowScope;
  clients: Set<WindowConn>;
  /** 没有窗口之后至少留到这一刻（毫秒时刻），见 {@link WorkspaceHub.sweep}。 */
  keepUntil: number;
  /** 最后一个窗口走了之后，没答的弹窗等到这一刻；有窗口开着、已经取消过的是 undefined。 */
  answerBy?: number;
}

/**
 * 独立版进程里的工作区登记处。
 *
 * 一个进程同时开着几个工程，每个窗口（WebSocket 连接）各自绑一个，或者是空窗口。
 * `ChatController` 仍然一对一绑一份 `NovelProject`；同一个工程开在几个窗口里，它们共用一份。
 * 广播只发给开着这个工程的那几个窗口，设置与最近打开的列表是全局的。
 *
 * core 里的 `getHost()` 靠 {@link runInScope} 落到对应窗口：处理哪个窗口的消息、跑哪个工程的
 * 监听与 MCP 调用，就在哪个上下文里跑。
 */
export class WorkspaceHub {
  private readonly runtimes = new Map<string, Runtime>();
  private readonly conns = new Set<WindowConn>();
  /** 最近操作的那个工程：没指定工程的 MCP 调用、不带 `?project=` 的新窗口都落到它上面。 */
  private lastActive: Runtime | undefined;
  private readonly config: FileHost['config'];
  private readonly windowDir?: string;
  private readonly idleMs: number;
  private readonly sweeper: ReturnType<typeof setInterval>;
  private readonly agentRuntime?: unknown;
  private readonly agentIdleTimeoutMs?: number;
  private readonly libraryDirs: readonly string[];
  private readonly usageText: UsageTextFilter;
  /** 收过的合并结果（哪一问 + 文字的指纹）→ 存下了没有，见 {@link takeAnswer}。 */
  private readonly mergedAnswers = new Map<string, Promise<boolean>>();
  private mcpEndpointProvider?: (projectRoot: string, origin: McpCallOrigin) => Promise<McpEndpoint | undefined>;

  constructor(opts: WorkspaceHubOptions) {
    this.config = opts.config;
    this.windowDir = opts.windowDir;
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.agentRuntime = opts.agentRuntime;
    this.agentIdleTimeoutMs = opts.agentIdleTimeoutMs;
    this.libraryDirs = opts.libraryDirs ?? [];
    this.usageText = usageTextFilter(opts.uiTexts ?? []);
    this.sweeper = setInterval(() => this.sweep(), Math.min(this.idleMs, SWEEP_MS));
    // 不要因为这个计时器拖住进程退出。
    (this.sweeper as { unref?: () => void }).unref?.();
  }

  /** 由 server.ts 在监听就绪后注入，用于为托管 ACP 会话颁发本机 `/mcp` 端点。 */
  setMcpEndpointProvider(
    provider: ((projectRoot: string, origin: McpCallOrigin) => Promise<McpEndpoint | undefined>) | undefined
  ): void {
    this.mcpEndpointProvider = provider;
    if (provider) {
      for (const rt of this.runtimes.values()) {
        this.attachAgentsTo(rt);
      }
    }
  }

  /** 为指定工程与托管会话颁发本机 `/mcp` 端点与一次性授权令牌；服务未监听时返回 undefined。 */
  async mcpEndpointFor(projectRoot: string, origin: McpCallOrigin): Promise<McpEndpoint | undefined> {
    return this.mcpEndpointProvider ? this.mcpEndpointProvider(projectRoot, origin) : undefined;
  }

  // ---------------------------------------------------------------- 连接

  /**
   * 一个窗口连上来。`requested` 是它网址上的 `?project=`：给了就开那个工程（已经开着就共用），
   * 没给就落到最近操作的那个工程上；都没有是空窗口。
   */
  connect(
    send: (msg: OutMessage | AddonMessage) => void,
    requested?: string,
    opts?: { deferReady?: boolean }
  ): WindowConn {
    const host = new FileHost(this.config, send);
    const conn: WindowConn = { send, host, scope: { host }, ready: Promise.resolve() };
    this.conns.add(conn);
    conn.ready = (async () => {
      if (requested) {
        await this.openIn(conn, requested, { quiet: true });
      } else if (this.lastActive) {
        this.attach(conn, this.lastActive);
      }
      // 带 deferReady 时只完成工程绑定，全量状态等前端发 ready 再推——
      // 避免 connect() 推一遍、紧跟着前端的 ready 又推一遍，首屏整份状态发两次。
      if (!opts?.deferReady) {
        await this.pushReady(conn);
      }
    })().catch((err) => log.error(`窗口连接失败：${describeError(err)}`, err));
    return conn;
  }

  disconnect(conn: WindowConn): void {
    this.conns.delete(conn);
    conn.host.prompts.cancelAll();
    this.detach(conn);
  }

  /** 网页发来的一条消息。 */
  async receive(conn: WindowConn, msg: InMessage | AddonMessage): Promise<void> {
    if (msg.type === 'ping') {
      // 不等工程开好：大书开得慢，等的话前端会当成连接死了。
      conn.send({ type: 'pong' });
      return;
    }
    if (msg.type === 'usageEvents') {
      // 定时送来的，不算作者在操作这个窗口：不碰「最近操作」。关着时别的窗口还没收到通知送来的也不要。
      if (this.usageEnabled()) {
        await appendUsage((msg as Extract<InMessage, { type: 'usageEvents' }>).events, this.usageText);
        conn.send({ type: 'usage', status: await usageStatus(true) });
      }
      return;
    }
    await conn.ready;
    if (msg.type === 'promptResult') {
      const p = msg as PromptResult;
      const kept = await this.takeAnswer(conn, p);
      if (kept !== undefined) {
        conn.send({ type: 'promptSettled', requestId: p.requestId, ...(kept ? {} : { lost: true }) });
      }
      return;
    }
    this.touch(conn);
    const scope: WindowScope = { ...(conn.runtime?.scope ?? conn.scope), requester: conn };
    await runInScope(scope, async () => {
      try {
        if (await this.handle(conn, msg)) {
          return;
        }
        if (!conn.runtime) {
          conn.send({ type: 'toast', message: '请先打开文件夹', level: 'error' });
          return;
        }
        await conn.runtime.controller.handle(msg);
      } catch (err) {
        log.error(`处理网页消息失败：${describeError(err)}`, err);
        conn.send({ type: 'toast', message: describeError(err), level: 'error' });
      }
    });
  }

  /**
   * 收下一个弹窗的回答；没人在等它就说一句失效，里面有合并好的文字的存成草稿。返回合并好的文字有没有着落（false 让页面接着
   * 留底），回答里没有这种文字是 undefined。要写进文件的等真写进去了才算：没写成会拿这份文字再问一次，这期间一直不回。
   *
   * 同一份合并结果又来一遍（断线时回执丢了，页面重发）只算一次：不再存第二份草稿，也不说失效。
   */
  private async takeAnswer(conn: WindowConn, p: PromptResult): Promise<boolean | undefined> {
    const reply = parseMergeReply(p.value, true);
    const merged = typeof reply === 'object' ? reply.merged : undefined;
    const key = `${p.requestId}:${hash(merged ?? '')}`;
    const before = merged === undefined ? undefined : this.mergedAnswers.get(key);
    if (before) {
      return before;
    }
    const prompts = (conn.runtime?.host ?? conn.host).prompts;
    const landed = prompts.landing(p.requestId);
    const known = prompts.resolve(p.requestId, { value: p.value, choice: p.choice });
    if (merged !== undefined) {
      const kept = known ? landed : this.keepMerged(conn, merged);
      this.mergedAnswers.set(key, kept);
      for (const old of [...this.mergedAnswers.keys()].slice(0, -MERGED_ANSWERS)) {
        this.mergedAnswers.delete(old);
      }
      if (await kept) {
        return true;
      }
      this.mergedAnswers.delete(key);
    }
    // 点的是取消就不说：本来就没打算做什么。
    if (!known && p.value !== undefined) {
      conn.send({ type: 'toast', message: PROMPT_GONE, level: 'error' });
    }
    return merged === undefined ? undefined : false;
  }

  /**
   * 在失效的合并视图里点了「写入」：那一问早按取消处理了，不能再往原来的文件上写，但作者逐段挑过、手改过的字只在这条回答里。
   * 存成一份草稿、在这个窗口打开（`drafts/` 不进上下文，不影响正文）。true = 存下了。
   */
  private async keepMerged(conn: WindowConn, merged: string): Promise<boolean> {
    const rt = conn.runtime;
    if (!rt) {
      return false;
    }
    return runInScope({ ...rt.scope, requester: conn }, async () => {
      try {
        const rel = await createDraft(rt.project, '合并结果', merged);
        const message = `这个弹窗已经失效（断线太久，或者在别的窗口答过了），没有写进去。你合并好的文字存成了草稿「${rel}」，已经打开，可以从里面复制。`;
        conn.send({ type: 'toast', message, level: 'error' });
        await rt.host.openInEditor(rel);
        return true;
      } catch (err) {
        log.error(`合并结果没存成草稿：${describeError(err)}`, err);
        return false;
      }
    });
  }

  // ---------------------------------------------------------------- 查询

  /** 某个窗口眼里的工作区：它自己开着的那一个，加上全局的最近打开。 */
  snapshot(conn?: WindowConn): {
    currentId: string | null;
    items: WorkspaceItem[];
    recents: WorkspaceRecent[];
    openInNewWindow: boolean;
    newProjectParent: string;
  } {
    const recents = readWindowState(this.windowDir).recents.map((r) => ({
      root: r.root,
      name: r.name,
    }));
    const rt = conn ? conn.runtime : this.lastActive;
    return {
      currentId: rt?.id ?? null,
      items: rt ? [{ id: rt.id, root: rt.root, name: rt.name }] : [],
      recents,
      openInNewWindow: readConfig().openInNewWindow,
      newProjectParent: newProjectParent(recents),
    };
  }

  /** 不带 `?project=` 的窗口会落到哪个工程上。 */
  defaultRoot(): string | undefined {
    return this.lastActive?.root;
  }

  /** 现在开着的所有工程根。 */
  openRoots(): string[] {
    return [...this.runtimes.keys()];
  }

  /**
   * MCP 书单：开着的、最近打开过的、书库目录下一层里的已初始化小说工程，按这个顺序去重。
   * 书库目录里以 `.` 开头的子目录不看（`$HOME/.novelwarden` 之类）。读不到的目录静默跳过（第 1 条）。
   */
  async listBooks(): Promise<McpBook[]> {
    const out: McpBook[] = [];
    const seen = new Set<string>();
    const add = (root: string, name: string): void => {
      const key = normalizePath(root);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      out.push({ name, root, open: !!this.findRuntime(root) });
    };
    for (const rt of this.runtimes.values()) {
      add(rt.root, rt.name);
    }
    for (const r of readWindowState(this.windowDir).recents) {
      if (isInitializedProject(r.root)) {
        add(r.root, r.name || path.basename(r.root));
      }
    }
    for (const dir of this.libraryDirs) {
      for (const root of await scanLibrary(dir)) {
        add(root, path.basename(root));
      }
    }
    return out;
  }

  /**
   * MCP 的执行端。`project` 给了就找那个工程（必须开着），没给用最近操作的那个窗口的工程。
   * 调用在那个工程的上下文里跑：确认框、写入审阅弹在开着它的窗口上。
   */
  mcpBackend(project?: string): McpBackend | undefined {
    const rt = project ? this.findRuntime(project) : this.lastActive;
    if (!rt) {
      return undefined;
    }
    return this.wrapBackend(rt);
  }

  /**
   * 给 HTTP / MCP 端点用：已打开就直接返回；若显式传了 `project` 且它是已初始化的小说工程目录
   * （含 `.novelwarden/project.json` 等），则按需加载，支持无头 / 纯 CLI 调用。
   */
  async ensureMcpBackend(project?: string): Promise<McpBackend | undefined> {
    const existing = this.mcpBackend(project);
    if (existing || !project) {
      return existing;
    }
    const resolved = await this.resolveDir(project, () => undefined);
    if (!resolved || !isInitializedProject(resolved)) {
      return undefined;
    }
    try {
      const rt = await this.ensureRuntime(resolved);
      if (!this.lastActive) {
        this.lastActive = rt;
      }
      return this.wrapBackend(rt);
    } catch (err) {
      log.warn(`按需打开工程失败：${resolved}`, describeError(err));
      return undefined;
    }
  }

  private wrapBackend(rt: Runtime): McpBackend {
    const backend = createMcpBackend(rt.controller);
    this.keep(rt, MCP_IDLE_MS);
    return {
      root: rt.root,
      call: async (name, args, signal, origin, client, memo) => {
        try {
          return await runInScope(rt.scope, () => backend.call(name, args, signal, origin, client, memo));
        } finally {
          // 从跑完算起：同步一章要一两分钟，不该占掉留着的时间。
          this.keep(rt, MCP_IDLE_MS);
        }
      },
      brief: () => runInScope(rt.scope, () => backend.brief()),
    };
  }

  /** 测试与 server 用：某个工程的 controller。不给就是最近操作的那个。 */
  controllerOf(root?: string): ChatController | undefined {
    return (root ? this.findRuntime(root) : this.lastActive)?.controller;
  }

  // ---------------------------------------------------------------- 启动

  /**
   * 启动时打开：CLI 给了目录就打开它；否则看 window.json 的 lastOpen。
   * 路径已经不在盘上则清掉该字段。还没有窗口连上来，它成为「最近操作」的那个。
   */
  async bootstrap(cliRoot?: string): Promise<void> {
    const target = cliRoot ?? readWindowState(this.windowDir).lastOpen;
    if (!target) {
      return;
    }
    if (!cliRoot) {
      try {
        if (!(await fsp.stat(target)).isDirectory()) {
          throw new Error('not a directory');
        }
      } catch {
        const win = readWindowState(this.windowDir);
        writeWindowState({ lastOpen: null, recents: win.recents }, this.windowDir);
        return;
      }
    }
    const resolved = await this.resolveDir(target, (m) => log.warn(m, target));
    if (!resolved) {
      return;
    }
    try {
      const rt = await this.ensureRuntime(resolved);
      this.lastActive = rt;
      rememberOpen(resolved, this.windowDir);
    } catch (err) {
      log.error(`打开工程失败：${describeError(err)}`, err);
    }
  }

  // ---------------------------------------------------------------- 消息

  /**
   * 重连 / 前端 ready：有工程则 workspaces + 全量状态；空窗口不发假 init。
   */
  async pushReady(conn: WindowConn): Promise<void> {
    conn.send({ type: 'usage', status: await usageStatus(this.usageEnabled()) });
    conn.send({ type: 'workspaces', ...this.snapshot(conn) });
    const rt = conn.runtime;
    if (rt) {
      // 还有别的窗口开着这本书就只推给它：广播出去会把别的窗口正看着的页切走、对话重画一遍。只有它一个时照旧广播，顺带立好去重签名。
      const to = rt.clients.size > 1 ? conn.send : undefined;
      await runInScope(rt.scope, () => rt.controller.resendFullState(to));
      // 断线前没答的弹窗跟着回来；前端手上还开着同一个的话不重画。
      const prompts = conn.runtime?.host.prompts;
      prompts?.resend(conn.send);
      conn.send({ type: 'promptSync', requestId: prompts?.waiting });
      return;
    }
    await pushSettingsTo(this.sinkOf(conn));
    conn.send({ type: 'logs', entries: recentLogs() });
    conn.send({ type: 'tasks', tasks: activeTasks(null) });
  }

  /**
   * 吃掉 Hub 自己的消息。true = 已处理，不要再交给 controller。
   */
  async handle(conn: WindowConn, rawMsg: InMessage | AddonMessage): Promise<boolean> {
    const msg = rawMsg as InMessage;
    const rt = conn.runtime;
    const sink = this.sinkOf(conn);
    switch (msg.type) {
      case 'listHostDir':
        conn.send({ type: 'hostDir', ...(await listHostDir(msg.path)) });
        return true;
      case 'createHostDir':
        conn.send({ type: 'hostDir', ...(await createHostDir(msg.parent, msg.name)) });
        return true;
      case 'createProject':
        await this.createProject(conn, msg);
        return true;
      case 'inspectBook':
        conn.send({ type: 'bookInspected', ...(await inspectBookFile(msg.path)) });
        return true;
      case 'openFolder':
        await this.openIn(conn, msg.path, { mode: msg.mode });
        return true;
      case 'closeFolder':
        this.closeIn(conn, msg.id);
        return true;
      case 'activateWorkspace':
        this.activate(conn, msg.id);
        return true;
      case 'windowFocus':
        // touch() 已经记下了。
        return true;
      case 'openLogDir':
        void openWithSystem(homeDir());
        return true;
      case 'createFile':
        await this.createFile(conn, msg.relPath, msg.text);
        return true;
      case 'openReadme':
        await this.openReadme(conn);
        return true;
      case 'saveSettings':
        // 设置是全局的：所有窗口都收新设置，开着的工程都刷新一遍（模型清单在工程状态里）。
        await saveSettingsFrom(msg.settings, this.globalSink(conn), () => this.refreshAll());
        this.pushSnapshots();
        return true;
      case 'setUsageTrace':
        await updateSettings({ usageTrace: msg.enabled === true });
        await this.pushUsage();
        return true;
      case 'exportUsage':
        conn.send({ type: 'usageExport', text: await readUsage() });
        return true;
      case 'clearUsage':
        await clearUsage();
        await this.pushUsage();
        return true;
      case 'setApiKey':
        await promptForApiKey(msg.providerId);
        await pushSettingsTo(this.globalSink(conn));
        await this.refreshAll();
        return true;
      case 'clearApiKey':
        await clearApiKey(msg.providerId);
        await pushSettingsTo(this.globalSink(conn));
        return true;
      case 'testConnection':
        await testConnectionTo(sink, msg.ref, msg.provider, rt ? () => rt.controller.pushState() : undefined);
        return true;
      case 'ready':
        await this.pushReady(conn);
        return true;
      case 'openNativeSettings':
        // 独立版没有原生设置页：空窗口也要吃掉这条，避免落到「请先打开文件夹」。
        return true;
      case 'visibleTabs':
        if (rt) {
          conn.shownTabs = [...msg.tabs];
          await this.syncShownTabs(rt);
          return true;
        }
        break;
      case 'checkEditorFiles':
      case 'listDir':
      case 'requestCandidateIndex':
        // 编辑器在后台核对磁盘、「文件」页一装好就要根目录：空窗口里都没有工程可读，静静吃掉，别为它弹「请先打开文件夹」
        // ——从前欢迎页一打开右下角就挂着这一句红字，新人第一眼看到的是报错（2026-10-24）。
        if (!rt) {
          return true;
        }
        break;
      default:
        break;
    }

    if (rt) {
      return false;
    }

    // 空窗口仍要能切设置/日志、停任务。其余创作类消息由 receive 拦。
    switch (msg.type) {
      case 'switchTab':
        conn.send({ type: 'tab', tab: msg.tab });
        if (msg.tab === 'settings') {
          await pushSettingsTo(sink);
        } else if (msg.tab === 'logs') {
          conn.send({ type: 'logs', entries: recentLogs() });
        }
        return true;
      case 'visibleTabs': {
        const before = conn.shownTabs ?? [];
        conn.shownTabs = [...msg.tabs];
        if (msg.tabs.includes('settings') && !before.includes('settings')) {
          await pushSettingsTo(sink);
        }
        if (msg.tabs.includes('logs') && !before.includes('logs')) {
          conn.send({ type: 'logs', entries: recentLogs() });
        }
        return true;
      }
      case 'requestLogs':
        conn.send({ type: 'logs', entries: recentLogs() });
        return true;
      case 'requestLogHistory':
        conn.send({ type: 'logHistory', entries: [], exhausted: true });
        return true;
      case 'clearLogs':
        clearLogs();
        conn.send({ type: 'logs', entries: recentLogs() });
        return true;
      case 'cancelTask':
        if (!cancelTask(msg.id)) {
          conn.send({ type: 'tasks', tasks: activeTasks(null) });
        }
        return true;
      default:
        return false;
    }
  }

  // ---------------------------------------------------------------- 打开 / 关闭

  /**
   * 这个窗口打开一个工程（换掉它原来的那个）。别的窗口不受影响；原来那个工程没有窗口了就按
   * 空闲回收。打不开时窗口保持原样。`quiet`：连接时按网址打开，不另外推一遍状态（connect 会推）。
   */
  async openIn(
    conn: WindowConn,
    absPath: string,
    opts: { mode?: 'replace' | 'add'; quiet?: boolean } = {}
  ): Promise<void> {
    const resolved = await this.resolveDir(absPath, (m) => conn.host.toast(m, 'error'));
    if (!resolved) {
      return;
    }

    if (opts.mode === 'add' && conn.runtime && conn.runtime.id !== resolved) {
      conn.host.toast('一个窗口只能开一个工程', 'error');
      return;
    }

    if (conn.runtime?.id === resolved) {
      this.activate(conn, resolved);
      return;
    }

    let rt: Runtime;
    try {
      rt = await this.ensureRuntime(resolved);
    } catch (err) {
      conn.host.toast(describeError(err), 'error');
      log.error(`打开工程失败：${describeError(err)}`, err);
      return;
    }
    this.detach(conn);
    this.attach(conn, rt);
    this.lastActive = rt;
    rememberOpen(resolved, this.windowDir);
    if (!opts.quiet) {
      await this.pushReady(conn);
    }
    // 最近打开的列表变了，别的窗口的欢迎页也要跟着变。
    this.pushSnapshots(conn);
  }

  /** 这个窗口关掉它的工程。没有别的窗口开着它就当场关（停生成、关库）。 */
  closeIn(conn: WindowConn, id?: string): void {
    const rt = conn.runtime;
    if (!rt || (id && id !== rt.id)) {
      return;
    }
    this.detach(conn, { immediate: true });
    this.pushSnapshots();
    log.info('已关闭文件夹');
  }

  /**
   * 关掉所有工程，所有窗口回到空窗口（服务关闭时 `server.ts` 的 stop 调它，测试收尾也调它）。
   *
   * **不动 window.json 的 lastOpen**：服务关闭不是作者关了文件夹。从前这里清掉了 lastOpen，每次重启、重新部署之后
   * {@link bootstrap} 都读不到它，工程不再自动打开，外部 agent 的 MCP 调用全落空，要作者回网页再点一次。
   * 作者真的关文件夹走 `closeFolder`（{@link detach}），那里照旧清。
   */
  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    for (const conn of this.conns) {
      conn.runtime = undefined;
    }
    for (const rt of [...this.runtimes.values()]) {
      await rt.controller.closeAddons('服务关闭');
      this.teardown(rt);
    }
  }

  activate(conn: WindowConn, id: string): void {
    if (conn.runtime?.id === id) {
      conn.send({ type: 'workspaces', ...this.snapshot(conn) });
      return;
    }
    conn.host.toast('找不到这个工作区', 'error');
  }

  // ---------------------------------------------------------------- 内部

  /**
   * 几个窗口共用一份 controller，它只记得住一份「看得见哪几页」：交给它的是各窗口的并集。只交最后说话的那一个的话，
   * 手机上翻到正文盖住工程页，电脑上开着的章节列表就再也不跟着磁盘变了。
   */
  private async syncShownTabs(rt: Runtime): Promise<void> {
    const told = [...rt.clients].flatMap((c) => (c.shownTabs ? [c.shownTabs] : []));
    if (told.length > 0) {
      await rt.controller.handle({ type: 'visibleTabs', tabs: [...new Set(told.flat())] });
    }
  }

  private attach(conn: WindowConn, rt: Runtime): void {
    conn.runtime = rt;
    conn.shownTabs = undefined;
    rt.clients.add(conn);
    rt.answerBy = undefined;
  }

  /**
   * 窗口离开它的工程。那个工程没有窗口了：`immediate` 当场关；否则留一会儿（刷新、重连会回来），
   * 到时还没人，由 {@link sweep} 把没答的弹窗按取消处理、把工程关掉。
   */
  private detach(conn: WindowConn, opts: { immediate?: boolean } = {}): void {
    const rt = conn.runtime;
    if (!rt) {
      return;
    }
    conn.runtime = undefined;
    rt.clients.delete(conn);
    if (rt.clients.size > 0) {
      // 只会少几页，不补推什么。
      void this.syncShownTabs(rt);
      return;
    }
    if (opts.immediate) {
      this.teardown(rt);
      if (this.lastActive) {
        rememberOpen(this.lastActive.root, this.windowDir);
      } else {
        rememberClosed(this.windowDir);
      }
      return;
    }
    this.keep(rt, this.idleMs);
    rt.answerBy = Date.now() + this.idleMs;
  }

  /** 没有窗口也至少再留 `ms`。 */
  private keep(rt: Runtime, ms: number): void {
    rt.keepUntil = Math.max(rt.keepUntil, Date.now() + ms);
  }

  /**
   * 定时清扫：没有窗口、过了 {@link Runtime.keepUntil}、也没在跑东西的工程关掉，不管它是窗口走了留下的还是外部 agent 打开的。
   * 最近操作的那个不关——没指定工程的 MCP 调用还要落到它上面；等别的书成了「最近操作」，下一趟就轮到它。
   *
   * 没答的弹窗先取消，另按 {@link Runtime.answerBy} 算，不跟着外部 agent 往后推：等着它回答的那件事本身算「在跑东西」，
   * 不取消的话那件事永远停在那里，工程也永远关不掉。
   */
  private sweep(): void {
    for (const rt of [...this.runtimes.values()]) {
      if (rt.clients.size > 0) {
        continue;
      }
      if (rt.answerBy !== undefined && Date.now() >= rt.answerBy) {
        rt.answerBy = undefined;
        rt.host.prompts.cancelAll();
      }
      if (rt === this.lastActive) {
        continue;
      }
      if (rt.controller.busy || activeTasks(rt.id).length > 0) {
        this.keep(rt, this.idleMs);
        // 还在跑的那件事之后又问了一句，也没有人答。
        rt.answerBy ??= Date.now() + this.idleMs;
      } else if (Date.now() >= rt.keepUntil) {
        log.info(`工程已没有窗口，关闭：${rt.root}`);
        this.teardown(rt);
      }
    }
  }

  /** 记下这个窗口在操作。它开着的工程成为「最近操作」的那个。 */
  private touch(conn: WindowConn): void {
    const rt = conn.runtime;
    if (!rt || rt === this.lastActive) {
      return;
    }
    this.lastActive = rt;
    rememberOpen(rt.root, this.windowDir);
  }

  private async ensureRuntime(resolved: string): Promise<Runtime> {
    const existing = this.runtimes.get(resolved);
    if (existing) {
      return existing;
    }
    const clients = new Set<WindowConn>();
    const broadcast = (msg: OutMessage | AddonMessage): void => {
      const requester = REQUESTER_ONLY.has(msg.type) ? currentScope()?.requester : undefined;
      for (const c of clients) {
        if (!requester || c === requester) {
          c.send(msg);
        }
      }
    };
    const host = new FileHost(this.config, broadcast);
    const scope: WindowScope = { host, owner: resolved };
    const viewHost: ViewHost = { kind: 'editor', post: broadcast, reveal: () => undefined };
    return runInScope(scope, () => {
      const project = host.bind(resolved);
      const controller = new ChatController(project);
      controller.attach(viewHost);
      let watch: Disposable | undefined;
      try {
        watch = host.watch(project, () =>
          runInScope(scope, () => {
            project.invalidate();
            // 磁盘自己变的（没经过 saveFile）：这条路跟保存那条一样可能在 250ms 内双触发，
            // 按签名去重。
            void controller.pushState({ dedupe: true });
          })
        );
      } catch (err) {
        controller.dispose();
        host.unbind();
        throw err;
      }
      const rt: Runtime = {
        id: resolved,
        root: resolved,
        name: path.basename(resolved) || resolved,
        project,
        controller,
        watch,
        host,
        scope,
        clients,
        keepUntil: Date.now() + this.idleMs,
      };
      this.runtimes.set(resolved, rt);
      this.attachAgentsTo(rt);
      log.info(`已打开工程：${resolved}`);
      return rt;
    });
  }

  /** 服务已监听（可颁发 `/mcp` 端点）时向已注册扩展注入端点；未监听时不挂载。 */
  private attachAgentsTo(rt: Runtime): void {
    if (!this.mcpEndpointProvider) {
      return;
    }
    const acpOverride: Record<string, unknown> = {};
    if (this.agentRuntime !== undefined) {
      acpOverride.runtime = this.agentRuntime;
    }
    if (this.agentIdleTimeoutMs !== undefined) {
      acpOverride.idleTimeoutMs = this.agentIdleTimeoutMs;
    }
    runInScope(rt.scope, () => {
      rt.controller.attachAddons({
        mcpEndpoint: (origin) => this.mcpEndpointFor(rt.root, origin),
        ...(Object.keys(acpOverride).length > 0 ? { overrides: { acp: acpOverride } } : {}),
      });
    });
  }

  /**
   * 停生成 → 关库 → 停 watcher → 卸 FileHost。
   * 先关库再停 watcher：反过来 Windows 上 sqlite 文件会 EBUSY。
   */
  private teardown(rt: Runtime): void {
    this.runtimes.delete(rt.id);
    for (const c of rt.clients) {
      c.runtime = undefined;
    }
    rt.clients.clear();
    if (this.lastActive === rt) {
      this.lastActive = [...this.runtimes.values()].pop();
    }
    try {
      rt.controller.stopGeneration();
      rt.controller.dispose();
    } finally {
      rt.watch.dispose();
      rt.host.prompts.cancelAll();
      rt.host.unbind();
    }
  }

  private findRuntime(root: string): Runtime | undefined {
    const direct = this.runtimes.get(root);
    if (direct) {
      return direct;
    }
    const want = [normalizePath(root)];
    try {
      want.push(normalizePath(fsSync.realpathSync.native(path.resolve(root))));
    } catch {
      // 不在盘上就只按字面比
    }
    for (const rt of this.runtimes.values()) {
      if (want.includes(normalizePath(rt.id))) {
        return rt;
      }
    }
    return undefined;
  }

  private async resolveDir(absPath: string, fail: (message: string) => void): Promise<string | undefined> {
    try {
      const target = path.resolve(absPath);
      const st = await fsp.stat(target);
      if (!st.isDirectory()) {
        fail('不是目录');
        return undefined;
      }
      return await fsp.realpath(target);
    } catch {
      fail('目录不存在');
      return undefined;
    }
  }

  /** 这个窗口自己的回执：设置页、技能页的推送与提示只回它。 */
  private sinkOf(conn: WindowConn): SettingsSink {
    return { post: (msg) => conn.send(msg), toast: (message, level) => conn.host.toast(message, level) };
  }

  /** 操作记录开着没有。设置是全局的，所有窗口一样。 */
  private usageEnabled(): boolean {
    return this.config.read()?.usageTrace === true;
  }

  private async pushUsage(): Promise<void> {
    const status = await usageStatus(this.usageEnabled());
    for (const c of this.conns) {
      c.send({ type: 'usage', status });
    }
  }

  /** 设置改了：新设置推给所有窗口，提示只给发起的那个。 */
  private globalSink(conn: WindowConn): SettingsSink {
    return {
      post: (msg) => {
        for (const c of this.conns) {
          c.send(msg);
        }
      },
      toast: (message, level) => conn.host.toast(message, level),
    };
  }

  private async refreshAll(): Promise<void> {
    for (const rt of this.runtimes.values()) {
      await runInScope(rt.scope, async () => {
        await rt.controller.refreshAddons();
        await rt.controller.pushState();
      });
    }
  }

  /** 每个窗口各推一份它眼里的 workspaces。`except` 那个刚推过。 */
  private pushSnapshots(except?: WindowConn): void {
    for (const c of this.conns) {
      if (c !== except) {
        c.send({ type: 'workspaces', ...this.snapshot(c) });
      }
    }
  }

  /** 经 workspace 网关新建文件；已存在拒绝，不覆盖。 */
  private async createFile(conn: WindowConn, relPath: string, text?: string): Promise<void> {
    const rt = conn.runtime;
    if (!rt) {
      conn.host.toast('请先打开文件夹', 'error');
      return;
    }
    const rel = (relPath ?? '').trim();
    if (!rel) {
      rt.host.toast('路径不能为空', 'error');
      return;
    }
    try {
      await new Workspace(rt.project).write(rel, { text: text ?? '' }, { mode: 'create', review: false });
      await rt.host.openInEditor(rel);
    } catch (err) {
      rt.host.toast(describeError(err), 'error');
    }
  }

  /**
   * 欢迎页「新建一本书」「导入写好的书」：建文件夹、初始化（`createBookAt`），成了回 `projectCreated`，由前端照常打开
   * ——开在这个窗口还是新窗口看「新窗口中打开项目」，那是前端 `openProject` 的事。没建成只说一句，什么都不回。
   */
  private async createProject(conn: WindowConn, msg: Extract<InMessage, { type: 'createProject' }>): Promise<void> {
    let root: string;
    try {
      // 回真实路径：与打开之后 `workspaces` 的 `currentId` 同一个口径，前端据此认出「换成的就是这一本」。
      root = await fsp.realpath(await createBookAt(expandHome(msg.parent), { title: msg.title, author: msg.author }));
    } catch (err) {
      log.warn('新建一本书没建成', describeError(err));
      conn.send({ type: 'toast', message: describeError(err), level: 'error' });
      return;
    }
    conn.send({ type: 'projectCreated', root, ...(msg.importFrom ? { importFrom: msg.importFrom } : {}) });
  }

  /**
   * 有工程且根下有 README → 内置编辑器打开。
   * 否则找产品仓库根的 README 交给系统打开。都没有则 toast。
   */
  private async openReadme(conn: WindowConn): Promise<void> {
    const rt = conn.runtime;
    if (rt) {
      for (const name of README_NAMES) {
        const abs = path.join(rt.root, name);
        try {
          const st = await fsp.stat(abs);
          if (st.isFile()) {
            await rt.host.openInEditor(name);
            return;
          }
        } catch {
          // 下一候选
        }
      }
    }
    const product = findProductReadme();
    if (product) {
      void openWithSystem(product);
      return;
    }
    conn.host.toast('找不到使用说明', 'error');
  }
}

/** 在 `drafts/` 下新建一份草稿，返回它的相对路径。同名的已经有了就加序号，不覆盖。 */
async function createDraft(project: NovelProject, name: string, text: string): Promise<string> {
  for (let i = 1; ; i++) {
    const rel = `${project.relPath(project.draftsDir)}/${name}${i > 1 ? `-${i}` : ''}.txt`;
    try {
      await new Workspace(project).write(rel, { text }, { mode: 'create' });
      return rel;
    } catch (err) {
      if (!(err instanceof WsError && err.code === 'exists')) {
        throw err;
      }
    }
  }
}

/**
 * 「新建一本书」的「放在」缺省值：最近打开的那本书所在的目录（书多半放在一处），那个目录已经不在了、或者一本都没打开过，
 * 就是家目录（Docker 里是 `/data`，书也放在那下面）。
 */
function newProjectParent(recents: WorkspaceRecent[]): string {
  for (const r of recents) {
    const parent = path.dirname(r.root);
    try {
      if (fsSync.statSync(parent).isDirectory()) {
        return parent;
      }
    } catch {
      // 下一本
    }
  }
  return os.homedir();
}

/** 表单上手打的 `~/小说` 也认。 */
function expandHome(p: string): string {
  const trimmed = p.trim();
  if (trimmed === '~') {
    return os.homedir();
  }
  return /^~[\\/]/.test(trimmed) ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
}

function isInitializedProject(dir: string): boolean {
  return ['.novelwarden', '.novelforge', '.novel'].some((meta) =>
    fsSync.existsSync(path.join(dir, meta, 'project.json'))
  );
}

/** 书库目录本身与它下一层里已初始化的小说工程（真实路径）。目录不在就是空。 */
async function scanLibrary(dir: string): Promise<string[]> {
  let base: string;
  let entries: fsSync.Dirent[];
  try {
    base = await fsp.realpath(path.resolve(dir));
    entries = await fsp.readdir(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = isInitializedProject(base) ? [base] : [];
  for (const e of entries) {
    if (e.name.startsWith('.') || !(e.isDirectory() || e.isSymbolicLink())) {
      continue;
    }
    const child = path.join(base, e.name);
    if (isInitializedProject(child)) {
      out.push(child);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function normalizePath(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const README_NAMES = ['README.md', 'README.markdown'];

function findProductReadme(): string | undefined {
  const starts = [__dirname, process.cwd(), path.dirname(process.execPath)];
  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 8; i++) {
      try {
        if (fsSync.existsSync(path.join(dir, 'package.json'))) {
          for (const name of README_NAMES) {
            const readme = path.join(dir, name);
            if (fsSync.existsSync(readme)) {
              return readme;
            }
          }
        }
      } catch {
        // 下一层
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return undefined;
}
