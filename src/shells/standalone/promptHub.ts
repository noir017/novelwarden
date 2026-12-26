import { InMessage, OutMessage } from '../../core/protocol';

type PromptRequest = Extract<OutMessage, { type: 'prompt' }>;
/** 前端的回答：`value`，确认框带下拉框时另有 `choice`。 */
export type PromptReply = Pick<Extract<InMessage, { type: 'promptResult' }>, 'value' | 'choice'>;

interface Pending {
  msg: PromptRequest;
  done: (reply: PromptReply) => void;
  landed?: Promise<boolean>;
}

/**
 * 管理未决的网页弹窗：ask() 经广播函数发一条 prompt 消息，等前端回 promptResult 后 resolve。
 *
 * **一次只推一个**，前一个有了结果才推下一个：网页上只画得下一个，后到的会把先到的顶掉，先到的那一问就再也等不到回答。
 * 页面断开不立刻取消（手机熄屏、切网络断一下就回来），重连时由 {@link resend} 再推一遍；
 * 等多久、什么时候 {@link cancelAll} 由 `WorkspaceHub` 定。
 */
export class PromptHub {
  private seq = 0;
  /** 排着队的弹窗，第一个是推出去了、正等回答的。 */
  private readonly queue: Pending[] = [];

  constructor(private readonly broadcast: (msg: OutMessage) => void) {}

  /** `landed`：回答里合并好的文字之后有没有着落（`Host.reviewReplace` 的 `opts.landed`），由 {@link landing} 交给收回答的那一方。 */
  ask(req: Omit<PromptRequest, 'type' | 'requestId'>, landed?: Promise<boolean>): Promise<PromptReply> {
    const msg: PromptRequest = { type: 'prompt', requestId: `p${++this.seq}-${Date.now().toString(36)}`, ...req };
    return new Promise((resolve) => {
      this.queue.push({ msg, done: resolve, landed });
      if (this.queue.length === 1) {
        this.broadcast(msg);
      }
    });
  }

  /** 前端的一个回答。false = 没有在等它：断线太久已经取消了，或者别的窗口先答过。 */
  resolve(requestId: string, reply: PromptReply): boolean {
    if (this.queue[0]?.msg.requestId !== requestId) {
      return false;
    }
    this.queue.shift()!.done(reply);
    this.resend(this.broadcast);
    return true;
  }

  /** 正等回答的这一问，它的回答之后有没有着落；提问的那一方没说就当收下即有着落。要在 {@link resolve} 之前拿。 */
  landing(requestId: string): Promise<boolean> {
    const asked = this.queue[0];
    return (asked?.msg.requestId === requestId ? asked.landed : undefined) ?? Promise.resolve(true);
  }

  /** 正等回答的那一个的号。 */
  get waiting(): string | undefined {
    return this.queue[0]?.msg.requestId;
  }

  /** 把正等回答的那一个推给 `send`（刚连上的窗口）。没有就什么都不做。 */
  resend(send: (msg: OutMessage) => void): void {
    if (this.queue.length > 0) {
      send(this.queue[0].msg);
    }
  }

  /** 没人答得了了：排着的一律按取消处理。 */
  cancelAll(): void {
    for (const p of this.queue.splice(0)) {
      p.done({});
    }
  }
}
