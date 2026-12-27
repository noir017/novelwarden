import { ConfigStore, initConfigFromHost } from './config';
import { NovelProject } from './model/project';
import { Attachment } from './model/session';
import { EditorFileCheck, EditorOpenIntent, EditorPane } from './protocol';
import type { CallAnswer, CallPrompt } from './model/callChoice';
import { AgentAnswer, currentAgentCall, noteAnswer } from './runtime/agentCall';
import { scoped } from './runtime/logger';

const log = scoped('Agent');

/**
 * core 对宿主的唯一依赖面。VS Code 插件与独立 Web 服务各实现一份。
 * 所有交互类方法（input/confirm/pick）在独立版里经 WebSocket 变成网页弹窗。
 */

export interface InputOptions {
  title?: string;
  prompt?: string;
  value?: string;
  placeHolder?: string;
  password?: boolean;
  /** 多行文本输入（独立版渲染 textarea）。 */
  multiline?: boolean;
  validate?: (value: string) => string | undefined;
}

export interface PickChoice<T = string> {
  label: string;
  description?: string;
  detail?: string;
  /** 分组标题，同组只出现一次。 */
  group?: string;
  value: T;
}

/** `Host.confirm` 的可选项。 */
export interface ConfirmOptions {
  modal?: boolean;
  detail?: string;
  /**
   * 外部 agent 调用期间（{@link answeringHost}）明确授权自动代答的按钮文案（第 25 条）。
   * 必须与 `actions` 中某一项完全一致；缺席或不在 `actions` 中时自动代答一律取消，绝不按按钮顺序猜第一颗。
   */
  agentAction?: string;
}

/** `Host.confirmCall` 的可选项。 */
export interface ConfirmCallOptions {
  detail?: string;
  call: CallPrompt;
  /** 同 {@link ConfirmOptions.agentAction}：仅明确指定且命中 `actions` 时才允许自动代答。 */
  agentAction?: string;
}

export interface Disposable { dispose(): void; }

export interface Host {
  /**
   * 壳的名字，**只用于日志与诊断**。
   *
   * 禁止拿它做分支（`host.name === 'standalone' ? … : …`）：能力差异一律表达成
   * 「宿主有没有这个方法」，或由壳在渲染页面时决定产出什么。按身份分支会腐烂——
   * 从前 buildState 里就有一句这样的判断，用来决定设置页那行存储说明怎么写，
   * 后来两个壳都换成了 FileConfigStore，插件那半边分支没人想起来改，于是插件
   * 形态长期显示着一句已经不成立的话。这条约束由 tests/contract/shellPurity.test.js 守着。
   */
  readonly name: 'vscode' | 'standalone';
  /** 该宿主能否提供 vscode-lm（Copilot）模型。 */
  readonly supportsVscodeLm: boolean;
  /** 设置读写后端：插件暂用 settings.json，独立版用 ~/.novelwarden/config.json。 */
  readonly config: ConfigStore;

  input(opts: InputOptions): Promise<string | undefined>;
  /** 每个 action 都是一颗按钮，返回用户点选的那个文案；取消返回 undefined。 */
  confirm(message: string, actions: string[], opts?: ConfirmOptions): Promise<string | undefined>;
  /**
   * 调模型之前的那一问：与 `confirm` 一样的按钮，另让作者为这一次挑模型与上下文详细度（`call` 是
   * 两个下拉框的选项与缺省）。返回点的按钮与作者的选择；取消返回 undefined。core 只经
   * `features/askCall.ts` 调它，挑完的活跑在 `withCallChoice` 里（runtime/callScope.ts）。
   */
  confirmCall(message: string, actions: string[], opts: ConfirmCallOptions): Promise<CallAnswer | undefined>;
  pick<T>(choices: PickChoice<T>[], title: string): Promise<T | undefined>;
  /** 可取消的长任务。report 用于更新进度文案。 */
  progress<T>(title: string, fn: (signal: AbortSignal, report: (message: string) => void) => Promise<T>): Promise<T>;
  /** 监听工程目录变化（章节/元数据）。onChange 的防抖由实现方负责。 */
  watch(project: NovelProject, onChange: () => void): Disposable;
  /**
   * 打开某相对路径文件。独立版降级为 toast 提示路径。
   * `intent`（临时标签 / 原位换掉）只有内置编辑器认，原样带回 `editorOpen`；别的宿主不管它。
   */
  openFile(relPath: string, intent?: EditorOpenIntent): Promise<void>;
  toast(message: string, level?: 'info' | 'error'): void;

  /**
   * 「加入选区」：插件取编辑器选区；独立版弹粘贴框。返回 undefined 表示放弃。
   * 独立版内置编辑器里选着字时前端直接把选区带上来（`addSelection.selection`），不走这里。
   */
  selectionAttachment(project: NovelProject): Promise<Attachment | undefined>;
  /** 「浏览工作区文件」：插件弹文件对话框；独立版提示输入相对路径。可选。 */
  browseFile?(project: NovelProject): Promise<string | undefined>;
  /**
   * 选本机任意一个文件（拆书的 txt 不必先放进工程）：插件弹 VS Code 的打开对话框，独立版开网页里的
   * 本机目录选择器。返回**绝对路径**，作者取消返回 undefined。`extensions` 不带点（如 `['txt']`）。
   * 只给作者亲手点的入口用；MCP 那条路不走它——外部 agent 不读工程外的文件。可选。
   */
  pickHostFile?(opts: { title: string; extensions: string[]; startDir?: string }): Promise<string | undefined>;
  /**
   * 在宿主自己的编辑器里打开一个文本文件。
   *
   * 独立版实现为「读文件 → 广播 editorOpen」，网页里开内置编辑器；
   * 插件壳不实现——那边 openFile 已经开的是 VS Code 真正的编辑器 tab，
   * controller 会自动回落到 openFile。
   *
   * `pane` 只有独立版认：指明开在主区还是草稿区。`intent` 原样带回 `editorOpen`（见 `EditorOpenIntent`）。
   */
  openInEditor?(relPath: string, pane?: EditorPane, intent?: EditorOpenIntent): Promise<void>;
  /**
   * 「在旁边打开」：与当前正在编辑的文件并列显示。草稿走这一条。
   *
   * 插件用 ViewColumn.Beside 开第二栏，独立版开第二块编辑区。
   * 宿主不实现时 controller 回落到 openFile（退化为普通打开，不并列）。
   */
  openBeside?(relPath: string, intent?: EditorOpenIntent): Promise<void>;
  /**
   * 保存内置编辑器的内容。只有提供 openInEditor 的宿主才需要实现。
   * 带了 `baseHash`、磁盘上却没有这个文件时不重建（回 `editorDiskGone`），`opts.recreate` 才重建。
   * `opts.requestId` 原样带在回执上。
   * 返回 `false` 表示未实际落盘（冲突、文件消失或校验失败）；返回 `true` 或 `void` 表示已保存。
   */
  saveFromEditor?(
    relPath: string,
    text: string,
    baseHash?: string,
    opts?: { recreate?: boolean; requestId?: string }
  ): Promise<boolean | void>;
  /**
   * 核对内置编辑器里开着的几份文件在磁盘上变没变（`checkEditorFiles`）：变了的推 `editorDiskChanged`，
   * 读不到的推 `editorDiskGone`，没变的不推。只有提供 openInEditor 的宿主才需要实现。
   */
  checkEditorFiles?(files: readonly EditorFileCheck[]): Promise<void>;
  /** 用系统默认程序打开。独立版用它实现编辑器里的「在外部打开」。 */
  openExternal?(relPath: string): Promise<void>;
  /**
   * 覆盖前审阅：插件开 diff 编辑器；独立版开段级 diff / 合并视图（五期 W11）。返回 undefined=取消。
   *
   * 起初只给角色卡用，后来 `workspace/guard.ts` 的 `reviewOverwrite` 把大纲、
   * 细纲、设定、正文的覆盖也接了进来——所以 `name` 只是给人看的称呼，定位现有文件
   * 一律认 `relPath`（按名字找角色卡只是它缺席时的回落）。
   *
   * `opts.merge`：调用方收得下「作者挑过、改过的那一份」。给了的宿主**可以**交回 `{ merged }`
   * （独立版的合并视图）；不认它的宿主照旧只答采纳 / 放弃（VS Code 的 diff 编辑器）。
   * 没请求合并的调用方（角色卡、设定条目那几处）永远只拿到采纳 / 放弃。
   *
   * `opts.landed`：交回去的 `{ merged }` 有没有着落（写进文件了、作者又说不要了是 true）。作者手改的字这时只在内存里，
   * 自己另留着底的宿主（独立版的网页）等它是 true 才清底。
   */
  reviewReplace?(
    name: string,
    currentText: string,
    proposedText: string,
    relPath?: string,
    opts?: ReviewOptions
  ): Promise<ReviewVerdict>;
  /**
   * 两份还没落盘的文字逐段挑（删修饰：删之前 ↔ 删之后）。与 `reviewReplace` 的差别是左边不是磁盘上的
   * 文件。交回 `{ merged }`（挑过）、`'apply'`（原样用 `after`）、`'discard'` 或 undefined（放弃，不写）。
   * 独立版用合并视图实现；VS Code 的 diff 编辑器左边认的是磁盘文件，不实现——调用方就直接用 `after`。
   *
   * `opts`（可选，不给就是从前的样子）：两栏叫什么、采纳那颗按钮写什么、标题下面那一行（文件路径）。
   * 内置编辑器冲突时的「对比合并」（磁盘上的 ↔ 编辑器里的）与历史版本的「对比」（快照 ↔ 编辑器里的）用它。
   */
  mergeTexts?(title: string, before: string, after: string, opts?: MergeTextsOptions): Promise<ReviewVerdict>;
  /**
   * 在编辑器里打开这份文件并选中这一句（五期：点审稿报告上的引文）。找不到那一句时只打开、
   * 返回 false。宿主不实现时 controller 退回 `openFile` 并提示那一句。
   */
  revealText?(relPath: string, quote: string): Promise<boolean>;
  /** 「在 VS Code 设置中打开」，仅插件实现。 */
  openNativeSettings?(): Promise<void>;
}

/** `Host.reviewReplace` 的可选项，说明见那里。 */
export interface ReviewOptions {
  merge?: boolean;
  landed?: Promise<boolean>;
  /** 外部 agent 调用期间明确授权自动采纳新版（第 25 条）；缺席或为 false 时自动代答一律取消。 */
  agentApply?: boolean;
}

/** 覆盖审阅的回答：采纳新版、保留原样、取消，或者作者在合并视图里挑过、改过的那一份。 */
export type ReviewVerdict = 'apply' | 'discard' | undefined | { merged: string };

/** `Host.mergeTexts` 的可选项。 */
export interface MergeTextsOptions {
  /** 两栏的称呼：左边 `before`、右边 `after`。缺省「原文 / 新版」。 */
  sides?: { before: string; after: string };
  /** 采纳那颗按钮上的字。缺省「写入合并结果」。 */
  applyLabel?: string;
  /** 标题下面那一行（文件路径之类）。 */
  message?: string;
  /**
   * 结果不写盘、只交回发起的那一页（`editorReplace`）时，那一页发请求用的号。别的窗口据此知道自己收不到，改成存草稿；发起的那一页
   * 据此等真放回去了才算数。
   */
  owner?: string;
  /** 外部 agent 调用期间明确授权自动采用 `after`（第 25 条）；缺席或为 false 时自动代答一律取消。 */
  agentApply?: boolean;
}

/**
 * 没请求合并的调用方拿到的回答。宿主只在 `opts.merge` 时才可能交回 `{ merged }`；万一交回了
 * （契约被破坏），当成取消——宁可这一次不写，也不拿「新版全文」顶替作者挑过的那一份。
 */
export function plainVerdict(v: ReviewVerdict): 'apply' | 'discard' | undefined {
  return typeof v === 'object' ? undefined : v;
}

let current: Host | undefined;

export function initHost(host: Host): void {
  current = host;
  initConfigFromHost(host);
}

/**
 * 当前的宿主。**在外部 agent 的一次调用里**（`runtime/agentCall.ts`）拿到的是替作者作答的那一个（{@link answeringHost}）：
 * 外部 agent 的操作不等人点，兜底的是改之前存下的那一版与对话页上的「撤销这一步」（AGENTS 第 19 / 25 条）。
 */
export function getHost(): Host {
  if (!current) {
    throw new Error('Host 尚未初始化');
  }
  return currentAgentCall() ? answeringHost(current) : current;
}

/**
 * 替作者作答的宿主：问的话一律当场答掉、记一笔（`noteAnswer`），其余原样转给 `base`。
 *
 * | 问法 | 答什么 |
 * |---|---|
 * | `confirm` / `confirmCall` | 仅当调用方显式传了 `opts.agentAction` 且它在 `actions` 里时才答该按钮（`confirmCall` 另带缺省模型与详细度）；未显式授权一律取消，绝不按按钮顺序选第一颗 |
 * | `reviewReplace` / `mergeTexts` | 仅当调用方显式传了 `opts.agentApply === true` 时才采纳新版；否则取消 |
 * | `input` | 缺省值（过得了校验才用）；没有就当取消 |
 * | `pick` | 只有一项就挑它；好几项不替作者挑，当取消 |
 *
 * 可选的能力（`reviewReplace`、`mergeTexts`）`base` 没有就也没有：调用方按「宿主有没有这个能力」分支，不能凭空多出一个。
 */
function answeringHost(base: Host): Host {
  const record = (answer: AgentAnswer) => {
    noteAnswer(answer);
    log.info(`替作者答了：${answer.question}`, answer.answer);
  };
  const overrides: Partial<Host> = {
    async input(opts) {
      const value = opts.value;
      const ok = value !== undefined && !opts.validate?.(value);
      record({ kind: 'input', question: opts.title ?? opts.prompt ?? '输入', detail: opts.prompt, answer: ok ? value : '取消（没有缺省值）' });
      return ok ? value : undefined;
    },
    async confirm(message, actions, opts) {
      const authorized = opts?.agentAction;
      if (authorized === undefined) {
        record({ kind: 'confirm', question: message, detail: opts?.detail, answer: '取消（未明确授权自动代答）' });
        return undefined;
      }
      if (!actions.includes(authorized)) {
        record({ kind: 'confirm', question: message, detail: opts?.detail, answer: `取消（授权动作「${authorized}」不在可选项中）` });
        return undefined;
      }
      record({ kind: 'confirm', question: message, detail: opts?.detail, answer: authorized });
      return authorized;
    },
    async confirmCall(message, actions, opts) {
      const authorized = opts.agentAction;
      if (authorized === undefined) {
        record({ kind: 'call', question: message, detail: opts.detail, answer: '取消（未明确授权自动代答）' });
        return undefined;
      }
      if (!actions.includes(authorized)) {
        record({ kind: 'call', question: message, detail: opts.detail, answer: `取消（授权动作「${authorized}」不在可选项中）` });
        return undefined;
      }
      record({ kind: 'call', question: message, detail: opts.detail, answer: authorized });
      return {
        action: authorized,
        choice: {
          ...(opts.call.model ? { model: opts.call.model } : {}),
          ...(opts.call.contextDetail ? { contextDetail: opts.call.contextDetail } : {}),
        },
      };
    },
    async pick<T>(choices: PickChoice<T>[], title: string): Promise<T | undefined> {
      const only = choices.length === 1 ? choices[0] : undefined;
      record({ kind: 'pick', question: title, answer: only ? only.label : `取消（有 ${choices.length} 项可选，不替作者挑）` });
      return only?.value;
    },
  };
  if (base.reviewReplace) {
    overrides.reviewReplace = async (name, _current, _proposed, relPath, opts) => {
      if (!opts?.agentApply) {
        record({ kind: 'review', question: `用新版本覆盖「${name}」`, detail: relPath, answer: '取消（未明确授权自动代答）' });
        return undefined;
      }
      record({ kind: 'review', question: `用新版本覆盖「${name}」`, detail: relPath, answer: '采纳' });
      return 'apply';
    };
  }
  if (base.mergeTexts) {
    overrides.mergeTexts = async (title, _before, _after, opts) => {
      if (!opts?.agentApply) {
        record({ kind: 'merge', question: title, answer: '取消（未明确授权自动代答）' });
        return undefined;
      }
      record({ kind: 'merge', question: title, answer: '用新版' });
      return 'apply';
    };
  }
  return new Proxy(base, {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) {
        return overrides[prop as keyof Host];
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
