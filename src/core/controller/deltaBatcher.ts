/**
 * 服务端短窗合批：同一 (type, turnId, sessionId) 的连续 `delta`/`reasoning`/`agentThought`
 * 文本块攒 60ms 合成一条发出去——弱网下这类消息往往是一长串几字节的小包，协议开销
 * （WS 帧头、JSON 的 type/turnId/sessionId 这些重复字段）比内容本身还重。
 *
 * 严格保序：缓冲里压着的内容永远先于任何后来的消息发出去。遇到不可合批的消息、或
 * 遇到桶变了（type/turnId/sessionId 任一个不同），都先同步 flush() 旧缓冲，再处理
 * 新消息——绝不乱序、不丢尾巴。不依赖任何外部类型，谁都能接。
 */
export class DeltaBatcher {
  private readonly send: (message: unknown) => void;
  private readonly windowMs: number;
  private pending?: { type: string; turnId: string; text: string; sessionId?: string };
  private timer?: ReturnType<typeof setTimeout>;

  constructor(send: (message: unknown) => void, windowMs = 60) {
    this.send = send;
    this.windowMs = windowMs;
  }

  /** 收一条消息：能合批就入桶；不能合批（或换桶）就先 flush 旧的，新消息原样发出去。 */
  push(message: unknown): void {
    const batchable = asBatchable(message);
    if (!batchable) {
      this.flush();
      this.send(message);
      return;
    }
    if (this.pending && bucketKey(this.pending) !== bucketKey(batchable)) {
      this.flush();
    }
    if (this.pending) {
      this.pending.text += batchable.text;
    } else {
      this.pending = { ...batchable };
      this.armTimer();
    }
  }

  private armTimer(): void {
    this.clearTimer();
    this.timer = setTimeout(() => this.flush(), this.windowMs);
    // 定时器不该拖住进程退出（测试环境尤其要紧）；Node 与 Bun 的 Timeout 都认 unref。
    (this.timer as { unref?: () => void }).unref?.();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /** 把缓冲的这一条立刻发出去；缓冲是空的就什么也不做。 */
  flush(): void {
    this.clearTimer();
    if (!this.pending) {
      return;
    }
    const message = this.pending;
    this.pending = undefined;
    this.send(message);
  }

  /** 控制器 dispose 时调用：flush 一次，不留定时器挂着。 */
  dispose(): void {
    this.flush();
  }
}

const BATCHABLE_TYPES = new Set(['delta', 'reasoning', 'agentThought']);

function asBatchable(
  message: unknown
): { type: string; turnId: string; text: string; sessionId?: string } | undefined {
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  const m = message as { type?: unknown; turnId?: unknown; text?: unknown; sessionId?: unknown };
  if (typeof m.type !== 'string' || !BATCHABLE_TYPES.has(m.type)) {
    return undefined;
  }
  if (typeof m.turnId !== 'string' || typeof m.text !== 'string') {
    return undefined;
  }
  // 只在原消息真带 sessionId 时才带上这个键：不能凭空多出一个 `sessionId: undefined`，
  // 那样 flush 出去的对象形状就跟原始消息对不上了。
  const batchable: { type: string; turnId: string; text: string; sessionId?: string } = {
    type: m.type,
    turnId: m.turnId,
    text: m.text,
  };
  if (typeof m.sessionId === 'string') {
    batchable.sessionId = m.sessionId;
  }
  return batchable;
}

function bucketKey(m: { type: string; turnId: string; sessionId?: string }): string {
  return `${m.type}\u0000${m.turnId}\u0000${m.sessionId ?? ''}`;
}
