/**
 * 决策模型：只答封闭问题，不写字。
 *
 * 协议是网关上的 `POST {baseUrl}/v1beta/decisions`：一段 `input` 加若干个问题，每题三种之一——
 *
 * | type | 要带的 | 答回来的 |
 * |---|---|---|
 * | `noul` | `instructions` | 答「是」的概率（0–1） |
 * | `choice` | `instructions` + `criteria`（选项键 → 说明） | 选中的键与各项概率 |
 * | `score` | `instructions` + `criteria`（2–255 档说明，按序） | 期望档位（0 起，可带小数）与各档概率 |
 *
 * 答回来的是**概率**而不是一句话：拿它下结论时阈值由调用方按自己的「拿不准往哪边靠」定，这里不替它判。
 * 上游不认多余字段（`request.foo is not supported`），请求体只带这三样。
 *
 * baseUrl 填到网关的根（`http://网关:端口`）；作者照写作模型的习惯多填了 `/v1` 或 `/v1beta` 也认，这里去掉再拼。
 */
import { LlmError, makeAbortSignal, normalizeError } from './provider';
import { describeHttpBody, hostOf, readBody } from './openaiProvider';

export const DECISIONS_PATH = '/v1beta/decisions';

export type DecisionQuestion =
  | { type: 'noul'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };

export interface DecisionAnswer {
  type: DecisionQuestion['type'];
  /** 最可能那个答案的概率。 */
  confidence: number;
  /** `noul`：答「是」的概率。 */
  yes?: number;
  /** `choice`：选中的选项键。 */
  choice?: string;
  /** `score`：期望档位（0 起）。 */
  score?: number;
  /** `choice` / `score`：各项（档）的概率。 */
  probabilities?: Record<string, number>;
}

export interface DecisionOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface DecisionModel {
  /** 给日志与界面看的，如「gemini-decision-1 @ newapi:3000」。 */
  readonly label: string;
  /** 问一次，答案按问题的键返回；少答一题就整个判错（LlmError）。取消抛 CancelledError（provider.ts）。 */
  decide(
    input: string,
    questions: Record<string, DecisionQuestion>,
    options: DecisionOptions
  ): Promise<Record<string, DecisionAnswer>>;
}

/** 走 HTTP 的那一种。 */
export class HttpDecisionModel implements DecisionModel {
  private readonly endpoint: string;

  constructor(
    baseUrl: string,
    private readonly model: string,
    private readonly apiKey: string
  ) {
    this.endpoint = `${baseUrl.trim().replace(/\/+$/, '').replace(/\/v1(beta)?$/, '')}${DECISIONS_PATH}`;
  }

  get label(): string {
    return `${this.model} @ ${hostOf(this.endpoint)}`;
  }

  async decide(
    input: string,
    questions: Record<string, DecisionQuestion>,
    options: DecisionOptions
  ): Promise<Record<string, DecisionAnswer>> {
    const { signal, dispose } = makeAbortSignal(options);
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, input, questions }),
        signal,
      });
      const body = await readBody(response);
      if (!response.ok) {
        throw new LlmError(
          response.status === 404
            ? `${this.label} 返回 HTTP 404（接口地址可能填错了：决策接口填到网关的根，如 http://网关:端口，程序自己拼 ${DECISIONS_PATH}）`
            : describeHttpBody(response.status, body, this.label, DECISIONS_PATH)
        );
      }
      return readAnswers(body, Object.keys(questions), this.label);
    } catch (err) {
      throw normalizeError(err, signal, this.label);
    } finally {
      dispose();
    }
  }
}

/** 读回答。认不出的字段忽略；问了的题少一个、或答案缺它那一种的关键数，整个判错。 */
export function readAnswers(body: string, keys: readonly string[], label: string): Record<string, DecisionAnswer> {
  let answers: Record<string, unknown> | undefined;
  try {
    const json = JSON.parse(body) as { answers?: unknown };
    answers = json.answers && typeof json.answers === 'object' ? (json.answers as Record<string, unknown>) : undefined;
  } catch {
    /* 落到下面判错 */
  }
  if (!answers) {
    throw new LlmError(`${label} 的返回里没有 answers：${body.replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  const out: Record<string, DecisionAnswer> = {};
  for (const key of keys) {
    const answer = readAnswer(answers[key]);
    if (!answer) {
      throw new LlmError(`${label} 没有答「${key}」这一题：${JSON.stringify(answers[key] ?? null).slice(0, 200)}`);
    }
    out[key] = answer;
  }
  return out;
}

function readAnswer(raw: unknown): DecisionAnswer | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const o = raw as Record<string, unknown>;
  const confidence = probability(o.confidence);
  const probabilities = probabilityMap(o.probabilities);
  switch (o.type) {
    case 'noul': {
      const yes = probability(o.noul);
      return yes === undefined ? undefined : { type: 'noul', yes, confidence: confidence ?? Math.max(yes, 1 - yes) };
    }
    case 'choice':
      return typeof o.choice === 'string'
        ? { type: 'choice', choice: o.choice, confidence: confidence ?? 0, ...(probabilities ? { probabilities } : {}) }
        : undefined;
    case 'score':
      return typeof o.score === 'number' && Number.isFinite(o.score)
        ? { type: 'score', score: o.score, confidence: confidence ?? 0, ...(probabilities ? { probabilities } : {}) }
        : undefined;
    default:
      return undefined;
  }
}

function probability(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
}

function probabilityMap(v: unknown): Record<string, number> | undefined {
  if (!v || typeof v !== 'object') {
    return undefined;
  }
  const out: Record<string, number> = {};
  for (const [k, p] of Object.entries(v as Record<string, unknown>)) {
    const n = probability(p);
    if (n !== undefined) {
      out[k] = n;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
