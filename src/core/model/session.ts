import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { exists, readText, writeText } from './fs';
import { NovelProject, trashPathFor } from './project';
import {
  Capability,
  CreationAction,
  CreationStage,
  CreationTarget,
  DEFAULT_CAPABILITY,
  WriteMode,
  capabilitiesOn,
  isCapability,
  isCreationStage,
  isWriteMode,
  normalizeAction,
  normalizeTarget,
  stageOfTarget,
} from './pipeline';
import { ThinkingDepth, isThinkingDepth } from './thinking';
import type { AgentAnswer, AgentStepChanges, AgentStepUndo } from './agentStep';
import { ReviewReport, normalizeReport } from './review';

/**
 * 会话存储：`.novelwarden/sessions/<id>.json`。
 *
 * 这里用 JSON 而不是 Markdown——会话是机器记录（含 token 明细、附件快照），
 * 不像角色卡那样期待人工编写。但仍然是纯文本、可 Git、可手动删除。
 */

/** `annotations`：一份文件的待处理批注（Agent 页「交给 Agent」挂的，发送那一刻按磁盘生成带标记的全文）。 */
export type AttachmentKind = 'selection' | 'file' | 'chapter' | 'character' | 'lore' | 'summary' | 'annotations';

/** 用户主动挂到某一轮对话上的上下文引用（Cursor 式）。 */
export interface Attachment {
  /** 稳定 id，用于装配器的排除名单与前端去重。 */
  id: string;
  kind: AttachmentKind;
  /** 展示名，如 `003-夜访.md:12-40`。 */
  label: string;
  /** 工作区相对路径。selection 也带，方便点开原文。 */
  relPath?: string;
  /** selection 的行范围，1-based 闭区间。 */
  range?: { start: number; end: number };
  /**
   * 选区快照。选区必须存快照——用户选的时候是那个样子，
   * 之后文件改了不该让历史对话跟着变。整文件引用则不存，每次读盘取最新。
   */
  text?: string;
}

/** 一轮对话中，装配器实际带上了什么——存下来供回看。 */
export interface ContextDigest {
  usedTokens: number;
  budget: number;
  clamped: boolean;
  /** 按哪一级上下文详细度装的（1–4）。这个开关出现之前存下的会话没有。 */
  detail?: number;
  items: DigestItem[];
}

export interface DigestItem {
  id: string;
  label: string;
  kind: string;
  priority: number;
  tokens: number;
  status: string;
  note?: string;
  source?: string;
}

/** 发给模型的一条消息。与 `llm/provider.ts` 的 `ChatMessage` 同形，数据层不 import llm。 */
export interface ContextMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** ISO 时间戳。 */
  at: string;
  /**
   * 仅 user 轮：这一轮下的是哪个命令，如 `落定细纲`。**只在不是「讨论」时记**——
   * 讨论是默认动作，每条消息都挂一枚「/讨论」的标签是纯噪声。
   *
   * 存的是标签而不是能力名：`labelOf` 是按阶段具体化过的（同一个 `generate` 在细纲层
   * 叫「写细纲」、在正文层叫「写正文」），而历史里那一轮当时在哪个阶段，事后未必还推得出来。
   *
   * 为什么不干脆写进 `content`：那句话会被当成作者的要求装进 prompt。
   * 「写细纲」这类命令本来就不需要作者说什么，凭空塞一句「请写细纲」
   * 进上下文，与旧界面逼他手打一句是同一个毛病。界面要显示的东西和要发给
   * 模型的东西是两件事。
   */
  command?: string;
  /** 仅 user 轮：本轮引用的附件。 */
  attachments?: Attachment[];
  /** 仅 user 轮：本轮被手动取消勾选的上下文条目 id。 */
  excludedIds?: string[];
  /**
   * 仅 user 轮：主按钮带过来的章号区间（「拆细纲（第 6–10 章）」「续写情节大纲（第 21–40 章）」）。
   * 记下来是为了「重来一轮」原样重跑——那条路上前端给的是输入框当下的参数，不是这一轮的。
   */
  range?: { from: number; to: number };
  /** 仅 user 轮：一句话弹窗带过来的规模。同上，重来时要用。 */
  setup?: { totalChapters: number; wordsPerChapter: number };
  /** 仅 user 轮：写正文的写法（「接着写」「重写」「按审稿修稿」）。同上，重来时要用。 */
  writeMode?: 'continue' | 'rewrite' | 'revise';
  /**
   * 仅 user 轮：按审稿修稿（五期）。报告在哪一轮、勾了哪几条；`items` 是气泡上那几行的文字
   * （`describePicks`）。重来一轮时按 `reviewTurnId` + `picks` 重新拼清单——正文这期间可能又改过。
   */
  revise?: { reviewTurnId: string; picks: string[]; items: string[] };
  /**
   * 仅 user 轮：这一轮是 `/落定设定`（完善设定二期）。它在任何一层都能下，这一轮临时把目标换成设定目录、
   * 落完回到原来的目标——于是事后会话停在哪一层都推不出它来。记下来是为了「重来一轮」照样换过去再换回来。
   */
  settleLore?: boolean;
  /**
   * 仅 user 轮：这一轮是续写情节大纲（`/续写大纲` 或主按钮的「生成 / 续写情节大纲」，2026-10-24）。`/续写大纲` 在任何
   * 一层都能下，同 {@link settleLore}：临时换到情节大纲、跑完回到原来的目标，「重来一轮」照样换过去再换回来。
   */
  continueOutline?: boolean;
  /** 仅 assistant 轮：本次装配明细。 */
  context?: ContextDigest;
  /**
   * 仅 assistant 轮：这一次发给模型的完整消息（装配器的 `messages`，原样）。装配清单摘要行上
   * 「复制完整上下文」取它（{@link renderContextText}）。
   *
   * **只随会话落盘，不随 `serializeTurn` 推给前端**：一轮几万到十几万字，每次推会话都带上
   * 等于把整份 prompt 来回搬；前端只拿一个 `fullContext` 标记，点了再要。只记第一次调用的
   * 那一份——续写、修复那几轮另行装配，装配清单说的也是第一次。
   */
  contextMessages?: ContextMessage[];
  /** 仅 assistant 轮：已采纳写入的目标路径。 */
  acceptedTo?: string;
  /** 仅 assistant 轮：生成被用户中断。 */
  interrupted?: boolean;
  /** 仅 assistant 轮：本轮报错信息（保留在历史里，便于复查）。 */
  error?: string;
  /**
   * 仅 assistant 轮：推理模型的思考过程。
   * 不是正文——采纳写入章节时只取 content。
   */
  reasoning?: string;
  /**
   * 仅 assistant 轮：这一轮产出的是可落盘的产物时，它的落点与形状。
   *
   * **只是回放用的记录**：写不写盘在产出的当下就问过了（`controller/gate.ts`
   * 那张卡片），气泡上不再有任何能触发写入的按钮。写了的记在 `acceptedTo`
   * 上，作者当时没同意的这里标 `declined`——两样都留着，翻回来才看得出
   * 「这一轮产出过一份 4 场的场景清单，我没要」。
   */
  artifact?: {
    where: string;
    summary: string;
    overwrites: boolean;
    declined?: boolean;
    /** 写入时会新建的角色卡（D19）。 */
    creates?: string[];
    /** 生成这一路上的降级与说明（第 2 条）。 */
    notes?: string[];
    /** 这一轮一共调了几次模型。 */
    calls?: number;
    /** 正文写了多长（与 `SessionDraft.length` 同形）。 */
    length?: { words: number; target?: number; added: number; rounds: number; reached: boolean };
    /** 正文开头与上一章结尾重合的那一段原文。 */
    replay?: string;
    /** 正文是追加在这一章末尾（「接着写」）。 */
    append?: boolean;
  };
  /**
   * 仅 assistant 轮：审稿报告（五期，D22）。**不落盘**：它随会话保存，报告卡照它画，
   * 作者勾选之后按它修稿。`notes` 是审稿链一路上的说明（截断重来、丢掉了几条……）。
   */
  review?: { report: ReviewReport; notes?: string[]; calls?: number };
  /**
   * 仅 assistant 轮：这一轮**按发生顺序**排下来的段——它说的话与它做的事交替。
   *
   * MCP 那条路（标 `mcp`）与托管 ACP agent 那条路（标 `agent`）写它。单步创作（写细纲、写正文）没有
   * 工具，一块正文就是全部——那条路不产生段，气泡照旧画成一块可就地编辑的正文。
   * 有段却既没标 `mcp` 也没标 `agent` 的，是已经移除的内置 agent 留下的（{@link isBuiltinAgentTurn}）。
   */
  segments?: TurnSegment[];
  /**
   * 仅 assistant 轮：这是外部 agent 经 MCP 调工具留下的气泡（`controller/mcp.ts`）。
   * 连着几次调用接在同一个气泡里；作者说了话就另起一个。
   */
  mcp?: boolean;
  /**
   * 仅 assistant 轮：这是托管 ACP agent 跑出来的回复（`controller/agent.ts`）。
   * 与 `mcp` 气泡和已移除的内置 agent 轮区分开（{@link isBuiltinAgentTurn} 不会误判它）。
   */
  agent?: boolean;
  /** 仅托管 agent assistant 轮：这一轮的用量统计（随会话落盘）。 */
  agentUsage?: AgentTurnUsage;
  /** 仅托管 agent assistant 轮：启动失败或进程崩溃时的结构化错误信息，便于界面展示提示与 stderr 尾部。 */
  agentError?: AgentTurnError;
  /** 仅托管 agent assistant 轮：本轮附带说明（如续不上会话时前情摘要截断了几轮，第 2 条不静默截断）。 */
  agentNotes?: string[];
}

/** 托管 agent 一轮的用量统计。 */
export interface AgentTurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  usedTokens?: number;
  contextSize?: number;
  cost?: { amount: number; currency: string };
}

/** 托管 agent 启动失败或进程异常退出时留在那一轮上的结构化错误。 */
export interface AgentTurnError {
  kind: 'missing' | 'locked' | 'auth' | 'timeout' | 'crash' | 'protocol' | 'error';
  message: string;
  hint?: string;
  stderrTail?: string;
}

/** 托管 agent 计划段里的一条任务（与 `acp/types.ts` 的 `AgentPlanEntry` 同形，数据层不反向 import acp）。 */
export interface TurnPlanEntry {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority?: 'high' | 'medium' | 'low';
}

/**
 * assistant 一轮里的一段。**数组顺序就是它发生的顺序。**
 *
 * `text` 是模型/agent 自己说的话，`thought` 是思考过程，`plan` 是托管 agent 的计划快照，
 * `tool` 是它做的一件事。`generate` 也是「一件事」，
 * 只是那一段的 `call.output` 里还带着它产出的正文（界面上画成一张单独的卡片）。
 */
export type TurnSegment =
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string }
  | { kind: 'plan'; entries: TurnPlanEntry[] }
  | { kind: 'tool'; call: TurnToolCall };

/** 一次工具调用在会话里留下的痕迹。只够画一行（generate 多一份产出正文）。 */
export interface TurnToolCall {
  callId: string;
  name: string;
  /** 界面上那一行的标题，如 `search「北境」`。 */
  title: string;
  ok: boolean;
  /** 展示摘要，如「2 处命中」。那一行上只画这个。 */
  summary: string;
  elapsedMs: number;
  /** 托管 agent 的原生工具（非 Novelwarden 本工程 MCP）：只画一行，没有改动账与撤销。 */
  native?: boolean;
  /** 托管 agent 原生工具的种类（如 `read`、`search`、`other`）。 */
  toolKind?: string;
  /**
   * 模型这一次填的参数（JSON 文本，已截断）。折叠条展开后看得到。
   *
   * 存它是为了「查得出它读的是哪一章」——一行摘要说不清这个，而作者要核对
   * 结论的依据时，第一件想知道的事就是它当时看的是什么。
   */
  argsText?: string;
  /**
   * 回给模型的那段文本（已截断）。同样只在展开后画。
   *
   * **截断是必须的**：这份东西随会话落盘，一轮几十次调用的完整返回值会把
   * 会话文件撑成几兆。截断点在 `controller/mcp.ts`，那里也是唯一知道
   * 「界面要画多长」的地方。
   */
  resultText?: string;
  /**
   * 仅 `generate`：它这一次**流出来的正文**（已截断）。
   *
   * 与 `resultText` 不是一回事：那是回给模型的一句「已生成 4/4 节」，这是作者
   * 要读的那几千字。它走的是另一条通道（`ToolRun.onDelta` → 协议 `toolDelta`），
   * 存下来，刷新之后气泡里那张卡片才画得回来。
   *
   * 截断点在 `controller/mcp.ts`（那里也是唯一知道界面要画多长的地方），
   * 截了会自报（第 2 条）。
   */
  output?: string;
  /**
   * 外部 agent 这一步动了什么（按文件记的改动账，`model/agentStep.ts`）。「撤销这一步」照它退；没动任何东西就没有。
   * 读回来经 `normalizeAgentStep` 容错——会话文件作者改得动。
   */
  changes?: AgentStepChanges;
  /** 这一步里替作者答掉的那几问（确认框、调模型之前那一问、覆盖审阅……），已截短。 */
  answers?: AgentAnswer[];
  /** 撤销过了：什么时候、结果那一句。撤销过的不能再撤。 */
  undone?: AgentStepUndo;
}

/**
 * 一份随会话落盘的草稿。
 *
 * 与 `generation/drafts.ts` 的 `Draft` 同形，只是 `artifact` 在这一层是
 * **不透明的**：数据层不认识 `Artifact`（那是 `features/artifact.ts` 的类型，
 * 依赖方向不允许反过来），而这份快照只用于画卡片——采纳时会拿气泡里当下的
 * 文本重新解析。
 */
export interface SessionDraft {
  id: string;
  action: CreationAction;
  target: CreationTarget;
  /** 模型原样输出（正文层已过 `cleanOutput`）。 */
  raw: string;
  /** 解析出的结构化产物。讨论（唯一的 text 类能力）没有。 */
  artifact?: unknown;
  /** 一句话形状描述，如「细纲 · 3/3 节」。 */
  summary?: string;
  words: number;
  /** 推理模型的思考过程。不是正文，采纳时不取。 */
  reasoning?: string;
  createdAt: string;
  /** 细纲批次 / 续写大纲的章号区间。采纳时按它解码与合并。 */
  range?: { from: number; to: number };
  notes?: string[];
  calls?: number;
  /** 正文的写法。采纳时按它落盘（「接着写」追加，其余覆盖审阅）。 */
  writeMode?: WriteMode;
  /** 正文写了多长（卡片上的「2980 / 3000 字 · 已达标」）。 */
  length?: { words: number; target?: number; added: number; rounds: number; reached: boolean };
  /** 与上一章结尾重合的那一段原文。 */
  replay?: string;
  /** 删修饰之前那一版。 */
  untrimmed?: string;
  /** 审稿报告（审稿那一轮没有 `artifact`，只有它）。 */
  review?: ReviewReport;
}

export interface ChatSession {
  /** 等于文件名（不含扩展名）。 */
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /**
   * 当前在改哪个产物。会话跟着目标走——切到另一章的细纲通常意味着
   * 换个话题，但**不强制新建会话**：作者可能正想拿这一章跟上一章比。
   */
  target: CreationTarget;
  /** 当前阶段与能力。切阶段时能力回落到该阶段的默认值（一律 discuss）。 */
  stage: CreationStage;
  capability: Capability;
  /** 本会话默认写入的章号。目标章尚未落盘时用它定位「前文」边界。 */
  targetNo?: number;
  /**
   * 这个会话让模型想多深。
   *
   * **跟着会话走而不是全局设置**：想多深是「这件事有多难」的函数，不是偏好。
   * 排一份情节大纲值得让它想透，改一个错别字不值得——而这两件事往往就是相邻
   * 的两个会话。缺席 = 不思考（`DEFAULT_THINKING_DEPTH`），也就是这个字段
   * 出现之前的行为，老会话读进来一个字都不用改。
   */
  thinking?: ThinkingDepth;
  /**
   * 这个会话绑定的托管 ACP agent。存在时对话页发出的消息走托管 agent（`controller/agent.ts`），
   * 换 agent = 新会话。缺席 = 普通单步创作会话。
   */
  agent?: SessionAgent;
  turns: ChatTurn[];
  /**
   * 本会话里尚未采纳的草稿。
   *
   * 跟着会话落盘的理由与 `ChatTurn.artifact` 是同一条：**刷新网页后采纳
   * 按钮还在**，不然刚生成的四个场景就只剩一段谁也用不上的 JSON。
   * 不进 SQLite（第 17 条：库只放可丢弃的痕迹）。
   */
  drafts: SessionDraft[];
}

/** 会话绑定的托管 ACP agent 元数据（随会话落盘）。 */
export interface SessionAgent {
  harnessId: string;
  /** 上次的 ACP sessionId；下次起进程时若 agent 支持 loadSession 则用来续上。 */
  acpSessionId?: string;
  /** 上次作者选的选项（id → value），下次起进程后照设。 */
  options?: Record<string, string>;
}

/** 列表视图用的轻量摘要，不含 turns 全文。 */
export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  /** 最后一条用户消息的开头，用作副标题。 */
  preview: string;
  /** 绑定了托管 agent 时记录其 harnessId。 */
  agent?: string;
}

export class SessionStore {
  constructor(private readonly project: NovelProject) {}

  private filePath(id: string): string {
    return path.join(this.project.sessionsDir, `${id}.json`);
  }

  /** 按更新时间倒序列出所有会话。损坏的文件跳过，不让一个坏文件废掉整个历史。 */
  async list(): Promise<SessionSummary[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.project.sessionsDir, { withFileTypes: true }))
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
        .map((e) => e.name);
    } catch {
      return [];
    }

    const out: SessionSummary[] = [];
    for (const name of names) {
      const session = await this.read(name.replace(/\.json$/i, ''));
      if (session) {
        out.push(summarize(session));
      }
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return out;
  }

  async read(id: string): Promise<ChatSession | undefined> {
    const file = this.filePath(id);
    if (!(await exists(file))) {
      return undefined;
    }
    try {
      return normalize(id, JSON.parse(await readText(file)));
    } catch {
      // 手改坏了或写到一半断电——当作不存在，别抛给用户。
      return undefined;
    }
  }

  async write(session: ChatSession): Promise<void> {
    await writeText(this.filePath(session.id), `${JSON.stringify(session, null, 2)}\n`);
  }

  /**
   * 删除：搬进 `.novelwarden/.trash/`，不真删（AGENTS 第 6 条）。**落点与工程页的删除同一套**（`trashPathFor`）：
   * 保留原相对路径（`.trash/.novelwarden/sessions/<id>.json`），同名加序号，不盖掉上一次删的那一份。
   *
   * 会话不走网关（它是 Novelwarden 自己的内部文件，网关拒写 `sessions/`），只共用落点规则。
   */
  async delete(id: string): Promise<void> {
    const file = this.filePath(id);
    if (!(await exists(file))) {
      return;
    }
    const dest = await trashPathFor(this.project, this.project.relPath(file));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(file, dest);
  }

  async rename(id: string, title: string): Promise<ChatSession | undefined> {
    const session = await this.read(id);
    if (!session) {
      return undefined;
    }
    session.title = title.trim() || session.title;
    session.updatedAt = nowIso();
    await this.write(session);
    return session;
  }

  /**
   * 新建一个空会话（尚未落盘——没有内容的会话不该在历史里占位）。
   *
   * `seed` 让新会话继承上一个的落点：作者点「新对话」多半是想换个话题
   * 接着在**同一个地方**写，把他弹回情节大纲纯属添乱。
   */
  create(seed?: {
    target?: CreationTarget;
    stage?: CreationStage;
    targetNo?: number;
    thinking?: ThinkingDepth;
    agent?: SessionAgent;
  }): ChatSession {
    const at = nowIso();
    const target = seed?.target ?? { kind: 'outline' };
    const stage = seed?.stage ?? stageOfTarget(target);
    return {
      id: makeSessionId(),
      title: '新对话',
      createdAt: at,
      updatedAt: at,
      target,
      stage,
      capability: DEFAULT_CAPABILITY[stage],
      targetNo: seed?.targetNo,
      // 思考深度跟着继承：点「新对话」多半是换个话题接着做同样难的事，
      // 把它弹回「不思考」等于每次都要重新选一遍。
      thinking: seed?.thinking,
      ...(seed?.agent ? { agent: { ...seed.agent, ...(seed.agent.options ? { options: { ...seed.agent.options } } : {}) } } : {}),
      turns: [],
      drafts: [],
    };
  }
}

// ---------------------------------------------------------------- 工具

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * `20260802-143012-4f2a1b`：可读、可排序、够唯一。
 *
 * 时间戳只精确到秒，所以随机位之外还带一个进程内计数器：
 * 同一秒里连开几个会话（连点＋）必须保证不撞——id 就是文件名，
 * 撞了会直接覆盖掉另一个会话。计数器保证同进程内不撞，
 * 随机位负责把不同窗口/进程分开。
 */
let sessionCounter = 0;
export function makeSessionId(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes()
  )}${p(d.getSeconds())}`;
  const rand = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  sessionCounter = (sessionCounter + 1) % 0x100;
  return `${stamp}-${rand}${sessionCounter.toString(16).padStart(2, '0')}`;
}

/**
 * 轮次 id。
 *
 * 用递增计数器而非纯随机：turnId 是 DOM 查找和历史映射的键，
 * 同一毫秒内连续建两条（插入用户消息后紧接着插空回复）必须保证不撞。
 */
let turnCounter = 0;
export function makeTurnId(): string {
  turnCounter += 1;
  return `t${Date.now().toString(36)}-${turnCounter.toString(36)}`;
}

/** 从首条用户消息生成会话标题。 */
export function deriveTitle(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((s) => s.replace(/^[\s\-*\d.、)]+/, '').trim())
    .find((s) => s.length > 0);
  if (!line) {
    return '新对话';
  }
  const clipped = line.split(/[。！？；,，.!?;]/)[0].trim();
  return (clipped || line).slice(0, 24);
}

/**
 * 一轮对话拿什么当「它说了什么」——历史列表的预览与会话标题都用这一份。
 *
 * 命令类的轮次（写细纲、写正文）content 本来就是空的：该说的都在细纲和
 * 大纲里了，作者一个字都不必打。空串会让历史列表出现一排「新对话」，也让
 * 消息流里出现一个空白气泡——两处都得能说出这一轮到底干了什么。
 */
export function turnPreview(turn: ChatTurn): string {
  const text = turn.content.trim();
  if (text) {
    return text;
  }
  return turn.command ? `/${turn.command}` : '';
}

/**
 * 这一轮是不是已经移除的内置 agent 跑出来的。
 *
 * 认法：**有段、既没标 `mcp` 也没标 `agent`**——现在写段的只有 MCP 与托管 ACP agent 两条路，
 * 它们分别标 `mcp` 与 `agent`。
 * 这些轮次只留着回看：界面上标明是谁，讨论时不随历史带（它说的是调度过程，
 * 不是与作者的讨论，混进去会让模型以为自己刚才在读文件、调工具）。
 */
export function isBuiltinAgentTurn(turn: ChatTurn): boolean {
  return turn.role === 'assistant' && !turn.mcp && !turn.agent && (turn.segments?.length ?? 0) > 0;
}

/**
 * 这一轮留下的完整消息。**手改坏了（不是数组、某一条缺 role 或 content）就当没有**，
 * 不拼半份出来：复制出去的东西，作者会当成「当时发给模型的就是这些」。
 */
export function contextMessagesOf(turn: ChatTurn): ContextMessage[] | undefined {
  const raw: unknown = turn.contextMessages;
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const ok = raw.every((m) => {
    const o = (m ?? {}) as Partial<ContextMessage>;
    return (o.role === 'system' || o.role === 'user' || o.role === 'assistant') && typeof o.content === 'string';
  });
  return ok ? (raw as ContextMessage[]) : undefined;
}

/**
 * 「复制完整上下文」复制出去的那份文字：**粘进网页版 AI 的对话框就能接着做这一轮的活**，
 * 所以只有消息本身，不加任何说明（估算 token、详细度、调了几次模型都不写）。
 *
 * 按发送顺序排，消息之间用装配器隔小节的那条 `---`。系统提示在最前、不标；只有一条用户消息时
 * 也不标；带了历史时每条用户 / 模型消息前面一行「【我】」/「【你】」——与提示词里的人称一致
 * （系统提示管模型叫「你」，「# 我的要求」的「我」是作者），不标的话网页 AI 分不清哪段是它
 * 自己上一轮说的。**消息正文原样，一个字都不改。** 没留下完整消息时返回 undefined。
 */
export function renderContextText(turn: ChatTurn): string | undefined {
  const messages = contextMessagesOf(turn);
  if (!messages) {
    return undefined;
  }
  const dialog = messages.filter((m) => m.role !== 'system').length > 1;
  return messages
    .map((m) => (dialog && m.role !== 'system' ? `${m.role === 'user' ? '【我】' : '【你】'}\n${m.content}` : m.content))
    .join('\n\n---\n\n');
}

function summarize(session: ChatSession): SessionSummary {
  const lastUser = [...session.turns].reverse().find((t) => t.role === 'user');
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: session.turns.length,
    preview: (lastUser ? turnPreview(lastUser) : '').replace(/\s+/g, ' ').slice(0, 60),
    ...(session.agent ? { agent: session.agent.harnessId } : {}),
  };
}

/**
 * 容错读取：字段缺失或类型不对时补默认值，绝不抛。
 *
 * 认不出的 target 一律回落到情节大纲——它是唯一一个不依赖任何细纲就一定
 * 存在的产物。换轴之前的会话记的是章节路径，那些路径现在指不到任何东西，
 * 归一化时会落回大纲；作者重新选一章就好，比把它指到一个错的章上强。
 */
function normalize(id: string, raw: unknown): ChatSession {
  const o = (raw ?? {}) as Partial<ChatSession>;
  const at = typeof o.createdAt === 'string' ? o.createdAt : nowIso();
  const target = normalizeTarget(o.target);
  // 阶段认不出、或该阶段（在这个目标上）不支持记下来的那个能力时，都回落到该阶段的默认值。
  const stage: CreationStage = isCreationStage(o.stage) ? o.stage : stageOfTarget(target);
  const capability: Capability =
    isCapability(o.capability) && capabilitiesOn(stage, target).includes(o.capability)
      ? o.capability
      : DEFAULT_CAPABILITY[stage];
  const drafts = normalizeDrafts(o.drafts);
  const agent = normalizeSessionAgent(o.agent);
  return {
    id,
    title: typeof o.title === 'string' && o.title.trim() ? o.title : '未命名对话',
    createdAt: at,
    updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : at,
    target,
    stage,
    capability,
    targetNo: typeof o.targetNo === 'number' ? o.targetNo : undefined,
    // 老会话里还有一个会话级的 `targetWords`（一期删掉的那个输入框）：不读，下次保存时自然消失。
    // 目标字数只认细纲的 `targetWords`，缺席取小说配置的每章字数。
    // 认不出的档位当没设过（= 不思考），不抛：手改坏一个字段不该让整个会话读不出来。
    thinking: isThinkingDepth(o.thinking) ? o.thinking : undefined,
    ...(agent ? { agent } : {}),
    turns: Array.isArray(o.turns) ? o.turns.filter(isTurn) : [],
    drafts,
  };
}

/** 会话绑定的托管 agent 容错读取：缺少合法 harnessId 时忽略（第 1 条）。 */
function normalizeSessionAgent(raw: unknown): SessionAgent | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  const harnessId = typeof o.harnessId === 'string' ? o.harnessId.trim() : '';
  if (!harnessId) {
    return undefined;
  }
  const acpSessionId =
    typeof o.acpSessionId === 'string' && o.acpSessionId.trim() ? o.acpSessionId.trim() : undefined;
  let options: Record<string, string> | undefined;
  if (o.options && typeof o.options === 'object' && !Array.isArray(o.options)) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.options as Record<string, unknown>)) {
      if (k.trim() && typeof v === 'string') {
        clean[k.trim()] = v;
      }
    }
    if (Object.keys(clean).length > 0) {
      options = clean;
    }
  }
  return {
    harnessId,
    ...(acpSessionId ? { acpSessionId } : {}),
    ...(options ? { options } : {}),
  };
}

/**
 * 会话文件的 `drafts` 字段 → 一批草稿。不是数组就当空。
 *
 * **只要 `id` 在就不整体作废**：坏掉的字段按默认值补，气泡上那一轮至少还
 * 认得出产出过什么。`target` 走 `normalizeTarget`（认不出回落情节大纲），
 * `action` 走 `normalizeAction`，两者都不抛。展开一条设定的草稿（`{ kind: 'lore', relPath }`）原样认回来——
 * 采纳时它还是那一条设定，不会被当成整批设定清单（`{ kind: 'setting', doc: 'lore' }`）。
 *
 * `artifact` 原样收下不重新校验：它只是生成那一刻的展示快照，采纳时会拿
 * 气泡里当下的文本重新解析（用户可能改过）。
 */
function normalizeDrafts(raw: unknown): SessionDraft[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: SessionDraft[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const o = entry as Partial<SessionDraft>;
    if (typeof o.id !== 'string' || !o.id.trim()) {
      continue;
    }
    out.push({
      id: o.id,
      action: normalizeAction(o.action),
      target: normalizeTarget(o.target),
      raw: typeof o.raw === 'string' ? o.raw : '',
      artifact: o.artifact,
      summary: typeof o.summary === 'string' ? o.summary : undefined,
      words: typeof o.words === 'number' && Number.isFinite(o.words) ? o.words : 0,
      reasoning: typeof o.reasoning === 'string' ? o.reasoning : undefined,
      createdAt: typeof o.createdAt === 'string' ? o.createdAt : new Date(0).toISOString(),
      range: normalizeRange(o.range),
      notes: Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === 'string') : undefined,
      calls: typeof o.calls === 'number' && Number.isFinite(o.calls) ? o.calls : undefined,
      writeMode: isWriteMode(o.writeMode) ? o.writeMode : undefined,
      length: normalizeLength(o.length),
      replay: typeof o.replay === 'string' && o.replay ? o.replay : undefined,
      untrimmed: typeof o.untrimmed === 'string' && o.untrimmed ? o.untrimmed : undefined,
      review: o.review ? normalizeReport(o.review) : undefined,
    });
  }
  return out;
}

/** 正文长度记录的容错读取：总字数认不出就整条不要（卡片上宁可不写，也不写个错的）。 */
function normalizeLength(raw: unknown): SessionDraft['length'] {
  const o = (raw ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
  const words = num(o.words);
  if (words === undefined) {
    return undefined;
  }
  return {
    words,
    target: num(o.target) || undefined,
    added: num(o.added) ?? words,
    rounds: num(o.rounds) ?? 0,
    reached: typeof o.reached === 'boolean' ? o.reached : true,
  };
}

/** 章号区间的容错读取：两端都是正整数才认，写反了对调。 */
export function normalizeRange(raw: unknown): { from: number; to: number } | undefined {
  const o = (raw ?? {}) as { from?: unknown; to?: unknown };
  const a = typeof o.from === 'number' ? Math.floor(o.from) : NaN;
  const b = typeof o.to === 'number' ? Math.floor(o.to) : NaN;
  if (!(a > 0) || !(b > 0)) {
    return undefined;
  }
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

function isTurn(t: unknown): t is ChatTurn {
  const o = t as Partial<ChatTurn>;
  return !!o && (o.role === 'user' || o.role === 'assistant') && typeof o.content === 'string';
}
