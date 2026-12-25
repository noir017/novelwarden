/**
 * 权限询问：**agent 动手之前那一句问在对话页里，不是一个盖住窗口的模态框。**
 *
 * ## 为什么不是模态框
 *
 * 作者要判断的恰恰是「这一步动的是哪个文件、写的是什么」，而那串上下文——
 * 前几条工具调用、模型刚说的那段话——就在被模态框盖住的消息流里。一个居中的
 * 「Agent 要写入…，允许吗」把他从要看的东西上拽走，还顺手锁住整个窗口：想
 * 先翻一眼那个文件再决定都做不到。所以这一句改成**贴在输入框上方的一张卡片**
 * （`media/src/view/gate.ts`），页面照常能滚、能翻、能点别的。它也不挂在气泡
 * 上——那样会跟着内容滚出视野，而调用正卡在它上面等回答。
 *
 * ## 这一层只做「问」这件事
 *
 * 问不问、问什么由调用方定（工具自报的 `ToolIntent`、落盘卡片的形状），这里把那一问
 * 变成一条协议消息，等前端回话：
 *
 * ```
 * mcp.ts / chat.ts ──askGate──▶ gate ──▶ 输入框上方那张卡片
 *                      ▲                       │
 *                      └───── gateResult ◀─────┘
 * ```
 *
 * **谁在问**：单步创作的产物落盘（第 19 条，一产出就问，确认 / 不采纳）、预检放行这类要作者当场拿主意的事。
 * 外部 agent 的调用里（`runtime/agentCall.ts`）不推卡片，当场答「确认」并记一笔（见 {@link askGate}）。
 *
 * 卡片只有两颗按钮：**叫停整轮不在这张卡上**——那是输入框旁边那颗「停止」，
 * 与「这一个文件要不要动」是两件事，混进闸门只会被误当成「跳过」。
 *
 * ## 三件必须做对的事
 *
 * 1. **两个视图同时收卡**——侧边栏与编辑器标签页挂同一个 controller，只在被
 *    点的那一边收，另一边会留一张点了没反应的卡（`gateDone` 广播）。
 * 2. **重连之后卡片还在**——前端无状态，刷新网页/webview 重建后靠
 *    `resendFullState` 把还没答的这几条重推一遍；不重推的话调用就永远停在
 *    一个没人看得见的等待上。
 * 3. **取消要能解开等待**——作者点「停止」时调用正卡在这里等回答，
 *    signal 一断就按「停止」结算，不留一个永远悬着的 Promise。
 */
import type { OutMessage } from '../protocol';
import type { ChatController, ViewHost } from './index';
import { currentAgentCall, noteAnswer } from '../runtime/agentCall';

/**
 * 一次询问的结论。作者只点得到前两个：**停止**是没人回答（取消）时替他记下的那一笔，
 * 不是卡片上的一颗按钮。
 */
export type GateVerdict = 'proceed' | 'skip' | 'stop';

/**
 * 两颗按钮上的缺省字。**同意那颗不写动词**：「Agent 要写入「第 12 章」」这句话就在
 * 按钮上方，按钮再说一遍是重复；每次换一个动词的话，作者反而要先读按钮才敢点。
 */
export const PROCEED_ACTION = '确认';
export const SKIP_ACTION = '跳过';

type GateMessage = Extract<OutMessage, { type: 'gate' }>;

/**
 * 一次询问能有的结论。**卡片上只有前两颗按钮**，`cancelled` 是没人回答
 * （这一轮被取消、换了会话）时替作者记下的那一笔——它对调用方等于「停止」。
 */
export type GateSettlement = 'proceed' | 'skip' | 'cancelled';

/** 一次还没答的询问。`msg` 留着是为了重连时能原样再推一遍。 */
export interface PendingGate {
  readonly msg: GateMessage;
  /**
   * 结算这一次询问。**只有第一次算数**（作者点了，同时这一轮又被取消）。`remember` 是卡片带
   * 理由输入框时作者填的那一句（见 {@link GateAsk.remember}）。
   */
  settle(verdict: GateSettlement, remember?: string): void;
}

/**
 * 询问 id。与 `makeTurnId` 同一套理由：同一毫秒里连着问两次也不能撞，
 * 而这个 id 是前端那张卡片的身份。
 */
let counter = 0;
function nextRequestId(): string {
  counter += 1;
  return `g${Date.now().toString(36)}-${counter.toString(36)}`;
}

export interface GateAsk {
  /** 哪一轮在问。卡片本身在输入框上方，这个 id 是给**答完那一行记录**用的。 */
  turnId: string;
  /** 这一问对应的工具调用。产物落盘那一问来自单步创作时没有。 */
  callId?: string;
  name: string;
  /** 已经带着主语的那句话（「Agent 要写入设定「北境」」）。前端照原样画。 */
  title: string;
  detail?: string;
  /** 模型这一次填的参数（已截断的 JSON 文本）。卡片里折叠着，点开才看。 */
  argsText?: string;
  /** 同意那颗按钮上的字。缺省是「确认」。 */
  proceed?: string;
  /** 拒绝那颗按钮上的字。缺省是「跳过」。 */
  skip?: string;
  /** 红色块里的那一句（见协议 `gate.danger`）。 */
  danger?: string;
  /** 给了就要点两下才算同意，第二下按钮上是这几个字（见协议 `gate.confirm`）。 */
  confirm?: string;
  /** 给了就多一格理由输入框与第三颗按钮（见协议 `gate.remember`）。理由经 {@link askGateNoted} 拿回来。 */
  remember?: { label: string; placeholder: string };
}

/**
 * 在对话页里问一句，等作者点。
 *
 * 关掉页面不算回答——那种情况下这条询问会随重连再推一遍。真正的「没人回答」
 * 只有取消一种，按**停止**处理（他被问「要不要动你的磁盘」而没有回答，不该
 * 替他答「继续」）。
 *
 * **外部 agent 的调用里不问**（`runtime/agentCall.ts`）：当场答「确认」、记一笔，卡片不推。兜底的是改之前存下的那一版
 * 与对话页上的「撤销这一步」（第 19 / 25 条）。
 */
export async function askGate(c: ChatController, ask: GateAsk, signal?: AbortSignal): Promise<GateVerdict> {
  return (await askGateNoted(c, ask, signal)).verdict;
}

/** 同 {@link askGate}，另把作者在理由输入框里填的那一句带回来（卡片带 `remember` 时才可能有）。 */
export function askGateNoted(
  c: ChatController,
  ask: GateAsk,
  signal?: AbortSignal
): Promise<{ verdict: GateVerdict; remember?: string }> {
  if (currentAgentCall()) {
    noteAnswer({
      kind: 'gate',
      question: ask.title,
      ...(ask.danger ?? ask.detail ? { detail: ask.danger ?? ask.detail } : {}),
      answer: ask.proceed ?? PROCEED_ACTION,
    });
    return Promise.resolve({ verdict: signal?.aborted ? 'stop' : 'proceed' });
  }
  const requestId = nextRequestId();
  const msg: GateMessage = {
    type: 'gate',
    requestId,
    turnId: ask.turnId,
    callId: ask.callId,
    name: ask.name,
    title: ask.title,
    detail: ask.detail,
    argsText: ask.argsText,
    // 按钮上的字都从后端来：与调用方判定用的是同一份常量，前端自己写一遍的
    // 话，改了文案就对不上了。
    proceed: ask.proceed ?? PROCEED_ACTION,
    skip: ask.skip ?? SKIP_ACTION,
    ...(ask.danger ? { danger: ask.danger } : {}),
    ...(ask.confirm ? { confirm: ask.confirm } : {}),
    ...(ask.remember ? { remember: ask.remember } : {}),
  };

  return new Promise<{ verdict: GateVerdict; remember?: string }>((resolve) => {
    const onAbort = () => c.gates.get(requestId)?.settle('cancelled');
    const settle = (verdict: GateSettlement, remember?: string) => {
      // 先从表里摘掉：这既是「只结算一次」的判据，也让重连不再推它。
      if (!c.gates.delete(requestId)) {
        return;
      }
      signal?.removeEventListener('abort', onAbort);
      c.post({ type: 'gateDone', requestId, verdict });
      const note = verdict === 'proceed' && ask.remember && remember?.trim() ? remember.trim() : undefined;
      resolve({ verdict: verdict === 'cancelled' ? 'stop' : verdict, ...(note ? { remember: note } : {}) });
    };

    c.gates.set(requestId, { msg, settle });
    c.post(msg);

    // 没有 signal 的（单步创作那条路：生成已经结束，锁也放了）只能靠作者点，
    // 或者被 `cancelGates` 收掉——换会话、开下一轮时那张卡就作废了。
    if (!signal) {
      return;
    }
    if (signal.aborted) {
      settle('cancelled');
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * 作者点了卡片上的某一颗按钮。
 *
 * **认不出的 requestId 静默丢弃**：重连之后前端可能还留着一张早就结束了的
 * 卡片（另一个视图上答过了），为它报错只会让作者莫名其妙。
 */
export function resolveGate(c: ChatController, requestId: string, verdict: 'proceed' | 'skip', remember?: string): void {
  c.gates.get(requestId)?.settle(verdict, remember);
}

/**
 * 把还没答的全收掉（按「取消」结算）。
 *
 * 单步创作那条路的落盘卡片没有 signal——生成早结束了、锁也放了。作者要是
 * 不理它、直接开了下一轮或换了会话，那张卡就不该再留着：它问的是上一条气泡
 * 里的东西，点下去写的是一份作者早已翻篇的产物。
 */
export function cancelGates(c: ChatController): void {
  for (const gate of [...c.gates.values()]) {
    gate.settle('cancelled');
  }
}

/** 重连/重建时把还没答的那几张卡重新推一遍。前端无状态，全靠这一下。 */
export function resendGates(c: ChatController, to?: ViewHost['post']): void {
  for (const gate of c.gates.values()) {
    c.post(gate.msg, to);
  }
}
