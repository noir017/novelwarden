/**
 * 工具层的契约。**这一份是 tools 与调用方之间唯一的约定**，两边都只认它。
 *
 * ## 工具不认识调用方
 *
 * 调用方是 MCP 那一头（[controller/mcp.ts](../controller/mcp.ts)）。分工：
 *
 * | 谁 | 管什么 |
 * |---|---|
 * | 工具 | 做那件事，回一段模型读得动的文本；**报出自己花了几次模型调用** |
 * | 调用方 | 上限、账、闸门、循环。工具花了钱它记账，工具要动磁盘它决定问不问 |
 *
 * 于是工具不认识「上限」这回事——它只会说「我调了 2 次模型」。谁在乎这个数字，
 * 谁自己去比对上限。
 *
 * ## 与 MCP 的对应
 *
 * 这套形状是照着 MCP 的 `tools/list` + `tools/call` 摆的，端出去不必改工具体：
 *
 * | 这里 | MCP |
 * |---|---|
 * | {@link ToolDef.name} / `description` / `parameters` | `tools/list` 的一条 |
 * | {@link ToolInvoker.invoke} → {@link ToolInvocation} | `tools/call` 的请求与结果 |
 * | {@link ToolDef.mutating} / `costly` | `destructiveHint` / `readOnlyHint` |
 * | {@link ToolIntent} | MCP 没有对应物——**确认是宿主的事**，所以工具只描述意图，不自己弹框 |
 *
 * 协议、传输、会话在 [mcp/](../mcp/README.md)。
 */
import type { NovelProject } from '../model/project';
import type { Workspace } from '../workspace';
import type { DraftStore } from '../generation/drafts';

/**
 * 对外的一条工具声明：MCP `tools/list` 的一条就从它来（[mcp/server.ts](../mcp/server.ts)）。
 * `costly` / `mutating` 落成 MCP 的 `readOnlyHint` / `destructiveHint`。
 */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema object。 */
  parameters: Record<string, unknown>;
  costly?: boolean;
  mutating?: boolean;
}

// ---------------------------------------------------------------- 执行环境

/**
 * 工具够得着的工程那一面。**由调用方绑定**（MCP 的每一次调用现绑当前工程与会话）。
 *
 * **没有 `history`**：工具调用不是作者的讨论，混进装配器会被当成创作要求
 * （见 [novel/generate.ts](novel/generate.ts)）。
 */
export interface ToolEnv {
  project: NovelProject;
  workspace: Workspace;
  drafts: DraftStore;
  /** 草稿按会话分桶存：`write draftId=…` 与产出后那一问都靠它找回来。 */
  sessionId: string;
  /** 调用方是谁（托管 agent 的名字、MCP 客户端报的名字）。回复批注时署这个名；不知道就是 `agent`。 */
  agentName?: string;
  /**
   * 调用方会话跨调用的小本子：MCP 一条会话、一本书一份（`mcp/server.ts` 的 `McpSessionMemo`），会话没了它也没了，不写盘。
   * 工具想在同一会话里记点什么就记在这里（`brief` 记文风指南与全局要求整份发过的指纹）。**不是 {@link sessionId}**：那是对话页
   * 的会话，几个外部 agent 连进来共用一个；这一份跟着 agent 自己那条连接走。没有会话的调用方（REST、CLI、作者端预览）不给，
   * 工具照「这一会话什么都没记过」处理。
   */
  memo?: Map<string, unknown>;
}

/**
 * 花钱记账口。**工具只报数，不判断触没触顶**——上限是调用方的事。
 *
 * 为什么是回调而不是返回值：`generate` 在**发请求之前**就该记上这一笔，
 * 请求发出去钱就花了，中途抛异常也一样。等函数返回再记，异常那条路上的钱
 * 就丢账了。
 */
export interface UsageMeter {
  /** 记 n 次模型调用。 */
  record(calls: number): void;
}

/** 一次调用那一面：能不能停、说给谁听、账记到哪。 */
export interface ToolRun {
  signal: AbortSignal;
  /** 工具想说点什么给用户看（进气泡，**不进模型上下文**）。 */
  report(message: string): void;
  /** 正文增量推给前端。同样不进模型上下文。 */
  onDelta?(delta: string): void;
  usage: UsageMeter;
}

/** 工具体拿到的一切 = 环境 + 这一次调用。 */
export type ToolContext = ToolEnv & ToolRun;

// ---------------------------------------------------------------- 工具定义

/** 界面画的那一行摘要，**不进模型上下文**。 */
export interface ToolDisplay {
  title: string;
  detail?: string;
}

export interface ToolResult {
  /**
   * 回给模型看的文本。**必须简短**——它会留在调用方的上下文里，每走一步
   * 重烧一遍。三千字正文塞回这里，十步之后就是三万字的重复账单。
   */
  text: string;
  display?: ToolDisplay;
  /** 出错了。**模型看得到**，据此重试或换路——所以要写成它能照着改的话。 */
  error?: string;
  /** 这一次产出的草稿 id。调用方据此当场问一句「写不写」，不必去翻 store。 */
  draftIds?: string[];
}

/**
 * 动手之前的意图：**这一步是什么性质、在工具条上怎么称呼它**。
 *
 * 工具自己报，而不是让调用方按名字猜——猜的那一版长这样：
 *
 * ```ts
 * switch (tool.name) { case 'write': …; case 'edit': … }
 * ```
 *
 * 加一个工具就要回来改一次，而且忘了改不会红，只会在某一天静默地少记一笔账。
 */
export interface ToolIntent {
  gate: GateKind;
  /**
   * **动词短语**，调用方在前面加主语（「Agent 要」/「远端要」）：
   * `为「第 12 章的细纲」调一次创作模型`。
   *
   * 不写成「调用 write」——作者答不上来，他不知道 write 会写到哪。
   */
  title: string;
  /** 展开说这一步会发生什么。`edit` 的 old → new 两段原文就写在这里。 */
  detail?: string;
}

/**
 * 这一步的性质。**两个值，怎么处理在调用方**（[controller/mcp.ts](../controller/mcp.ts)）：
 *
 * | 值 | 什么样的动作 | 调用方做什么 |
 * |---|---|---|
 * | `auto` | 查询：不花钱不改东西 | 直接跑，只进日志 |
 * | `mutating` | 花钱或写盘 | 占生成位、挂上对话页；**不等人点**——途中的问题替作者答掉、动每份文件之前存一版，作者可以撤销这一步（AGENTS 第 19 / 25 条） |
 *
 * 从前还分「花钱不写盘」「下游会审阅」「下游不审阅、动手前必问」几档，区别都在问不问；外部 agent 不再等人点之后，
 * 剩下的区别只有「要不要记账、能不能撤」。
 */
export type GateKind = 'auto' | 'mutating';

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema，原样透传给各家 API。 */
  parameters: Record<string, unknown>;
  /**
   * 会花钱。**只是一条事实**（对应 MCP 的注解），闸门怎么判在 {@link intent}。
   */
  costly?: boolean;
  /**
   * 会写盘。同上，只是事实。
   *
   * **它不是保护**：八条守卫与覆盖前审阅在 `workspace/` 那一层，和这个标记无关。
   */
  mutating?: boolean;
  /**
   * 这一次调用的意图。**零 I/O 纯函数**——它算出来的名字要与随后 diff 上的
   * 名字逐字一致，所以两边都走 `kindOfPath` 那条纯路径。
   *
   * 不实现时由 {@link ToolRegistry} 按 `costly` / `mutating` 兜一个通用的。
   */
  intent?(args: Record<string, unknown>, project?: NovelProject): ToolIntent;
  /**
   * 参数本身对不对（缺哪个、动作认不认），**零 I/O**，不对时回一句给模型的话。
   *
   * 由 {@link ToolRegistry} 在 `run` 之前调，MCP 执行端在拿锁、问作者之前也调——
   * 参数本来就不对的调用，不该先在对话页弹一张「改「」里的一段文字」再报错。
   * 不实现也照样过一遍按 `parameters` 的通用校验（`schema.ts` 的 `checkArgs`）。
   */
  check?(args: Record<string, unknown>): string | undefined;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult>;
}

// ---------------------------------------------------------------- 调用口

/** 一次调用的结果。**绝不抛**：出错也是一条正常返回。 */
export interface ToolInvocation {
  ok: boolean;
  /** 回给模型的文本（出错时就是那句错误说明）。 */
  text: string;
  error?: string;
  display?: ToolDisplay;
  draftIds: string[];
  elapsedMs: number;
}

/**
 * 调用方眼里的工具集：清单、意图、执行。
 */
export interface ToolInvoker {
  /** 发给模型的工具清单。顺序即模型看到的顺序。 */
  specs(): ToolSpec[];
  /** 已注册的名字。用来跟模型说「可用的是：…」。 */
  names(): string[];
  /** 这一步的意图。名字不认识时返回 undefined。 */
  intent(name: string, args: Record<string, unknown>): ToolIntent | undefined;
  /** 参数对不对：不对时回那句报错，名字不认识或没问题时 undefined。`invoke` 自己也会先过它。 */
  check(name: string, args: Record<string, unknown>): string | undefined;
  /** 执行。**绝不抛**，认不出名字也回一条能让模型换路的结果。 */
  invoke(
    name: string,
    args: Record<string, unknown>,
    run: ToolRun
  ): Promise<ToolInvocation>;
}
