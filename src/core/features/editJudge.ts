/**
 * 同步之前先问一句「这次改动影不影响剧情」（第 4 条：多 1 次，省下一整章的 6–8 次）。
 *
 * 只对**同步过、之后正文改过（不止微改）**的章问：从同步基线（workspace/syncBase.ts）与正文现在的样子
 * 拉出改动清单，连同这一章现在的细纲交给模型，要它只答「影响 / 不影响」与一句理由。
 *
 * - 不影响：不再完整同步，照「未改剧情」的办法标回已同步（`Workspace.markPlotUnchanged`），理由写进日志；
 * - 影响、没给出能用的结论、那一次出错：照常完整同步（宁可多花，不能把改了剧情的章当成没改）；
 * - 不问的：开关关着（`project.json` 的 `syncJudge: false`，设置页「通用」里切）、没同步过、正文没改或只有微改、
 *   找不到同步基线、改动超过同步那一版的 30%（多半是重写，问了也是「影响」）、改动清单太长。
 *
 * 谁来判：设置里配了决策模型（`config.decisionModel`，llm/decision.ts）就交给它，它只答「改了剧情」的概率，
 * 到 {@link DECISION_AFFECTS_AT} 就算影响；没配或用不了，用这一次同步要用的那个模型问两行（单章：对话页选的或
 * 确认框里挑的；批量：「细纲」那一档）。决策模型那一次出错照样算影响，不回头再问写作模型。
 */
import { readConfig } from '../config';
import { collectText } from '../llm/collect';
import { DecisionModel } from '../llm/decision';
import { CancelledError, LlmProvider, StreamOptions } from '../llm/provider';
import { resolveDecisionModel } from '../llm/registry';
import { isDecisionKind, resolveModelRef } from '../model/providers';
import { scoped } from '../runtime/logger';
import { NovelProject } from '../model/project';
import { EditMeasure, freshnessOf, measureEdit, tooBigToJudge } from '../model/syncFresh';
import { TextChange } from '../model/textHunks';
import { Chapter } from '../model/types';
import { Workspace } from '../workspace';
import { findSyncBase } from '../workspace/syncBase';
import { renderPlanForPrompt } from './summarize';

const log = scoped('同步');

/** 判断一次就是 1 次调用（不转写）。 */
export const JUDGE_CALLS = 1;
/** 改动清单超过这么多字就不问了：太长的多半不是润色，直接完整同步。 */
export const JUDGE_DIFF_MAX_CHARS = 6000;
/** 每处改动前后各带多少字原文。 */
const CONTEXT_CHARS = 30;

const SCENE = '作者把一章正文整理成细纲（同步）之后，又改了正文。';

/** 「影响」与「不影响」的分界，两种问法共用。 */
const AFFECTS_RULE = [
  '「影响」：改变了细纲、叙事线或故事时间会记下的任何东西——发生了什么事、谁在场、谁说了或做了什么、事情的结果，',
  '人物的处境、状态、关系与所知，时间、地点、物品的去向，新出现或去掉的人物、设定、线索与伏笔。',
  '「不影响」：只改了措辞、描写、语气、节奏、句子顺序、分段、错别字与标点，剧情事实没变。',
];

export const JUDGE_SYSTEM = [
  `你是长篇小说的编辑。${SCENE}你要判断这些改动有没有改变这一章的剧情事实。`,
  '',
  ...AFFECTS_RULE,
  '拿不准就答「影响」。',
  '',
  '只回答两行，不要别的：',
  '结论：影响 或 不影响',
  '理由：一句话',
].join('\n');

/** 问决策模型的那一题（`noul`：答「是」= 影响）。 */
export const DECISION_QUESTION = [`${SCENE}这些改动有没有改变这一章的剧情事实？`, ...AFFECTS_RULE].join('\n');

/**
 * 决策模型答「影响」的概率到这个数就算影响。
 *
 * 不取 0.5：「拿不准就答影响」落在决策模型上就是把门槛压低。2026-12-15 拿 sample-novel 第 2 章、gemini-decision-1
 * 试过：只改措辞 0.01、扩写描写 0.01、改错字 0.04，否认改成承认 0.99；而细纲关键事件里记着的细节——「敲桌七下」改成
 * 「三下」0.45、房间「靠西」改成「靠东」0.47——都不到 0.5，按 0.5 判就会被当成没改剧情。
 */
export const DECISION_AFFECTS_AT = 0.2;

/** 判断要用的全部材料（零调用）。 */
export interface JudgePlan {
  measure: EditMeasure;
  /** 交给模型的改动清单。 */
  edits: string;
  /** 这一章现在的细纲（渲染给模型看的那一份）。 */
  plan: string;
}

/** 问过之后的结论。 */
export interface EditVerdict {
  affects: boolean;
  reason: string;
  calls: number;
}

/** 这一章同步前要不要先问、问什么。不问就是 undefined。零调用、绝不抛。 */
export async function planEditJudge(project: NovelProject, chapter: Chapter): Promise<JudgePlan | undefined> {
  try {
    if (!(await project.readSyncJudge())) {
      return undefined;
    }
    const plot = await project.plotOfChapter(chapter);
    if (!plot?.sourceHash || freshnessOf(plot.sourceHash, chapter) !== 'stale') {
      return undefined;
    }
    const base = await findSyncBase(project, chapter, plot.sourceHash);
    if (base === undefined) {
      return undefined;
    }
    const current = await project.readChapterRaw(chapter);
    const names = await project.knownNames().catch(() => [] as string[]);
    const measure = measureEdit(base, current, [
      ...names,
      ...plot.characters,
      ...plot.cast.flatMap((c) => [c.name, ...c.aliases]),
    ]);
    if (measure.changed === 0 || tooBigToJudge(measure)) {
      return undefined;
    }
    const edits = renderEdits(base, measure.hunks);
    if (edits.length > JUDGE_DIFF_MAX_CHARS) {
      return undefined;
    }
    return { measure, edits, plan: renderPlanForPrompt(plot) };
  } catch {
    return undefined;
  }
}

/** 改动清单：每处一段，原文与改后各一行，改动夹在【】里，前后各带几十个字原文。 */
export function renderEdits(base: string, hunks: readonly TextChange[]): string {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const show = (s: string) => `【${flat(s).trim() || '（无）'}】`;
  return hunks
    .map((h, i) => {
      const before = flat(base.slice(Math.max(0, h.at - CONTEXT_CHARS), h.at));
      const after = flat(base.slice(h.at + h.removed.length, h.at + h.removed.length + CONTEXT_CHARS));
      return [`第 ${i + 1} 处：`, `原文：…${before}${show(h.removed)}${after}…`, `改为：…${before}${show(h.inserted)}${after}…`].join(
        '\n'
      );
    })
    .join('\n\n');
}

/** 读模型的两行。认不出「结论」就是 undefined。 */
export function parseVerdict(raw: string): { affects: boolean; reason: string } | undefined {
  const m = /结论[\s*]*[:：][\s*]*(不影响|影响)/.exec(raw);
  if (!m) {
    return undefined;
  }
  const reason = (/理由\s*[:：]\s*(.+)/.exec(raw)?.[1] ?? '').replace(/\*/g, '').trim().slice(0, 120);
  return { affects: m[1] === '影响', reason };
}

/**
 * 先问一句；不影响就当场标回已同步。不问（{@link planEditJudge} 是 undefined）返回 undefined；
 * 问了返回结论与实际调用次数。取消照抛，别的错当「影响」（照常完整同步）。
 * 调用方已经算过 `plan`（要先报预计次数）就传进来，不再算一遍。
 */
export async function judgeBeforeSync(
  project: NovelProject,
  chapter: Chapter,
  llm: LlmProvider,
  signal?: AbortSignal,
  planned?: JudgePlan
): Promise<EditVerdict | undefined> {
  const plan = planned ?? (await planEditJudge(project, chapter));
  if (!plan) {
    return undefined;
  }
  const input =
    `【第${chapter.order}章 ${chapter.title} · 现在的细纲】\n\n${plan.plan}\n\n` +
    `【同步之后正文的改动（${plan.measure.hunks.length} 处，约 ${plan.measure.changed} 字）】\n\n${plan.edits}`;
  const decider = await resolveDecisionModel();
  let verdict: { affects: boolean; reason: string } | undefined;
  let raw = '';
  try {
    if (decider) {
      verdict = await askDecisionModel(decider, input, signal);
    } else {
      raw = await askWritingModel(llm, input, signal);
      verdict = parseVerdict(raw);
    }
  } catch (err) {
    if (err instanceof CancelledError || (err as Error)?.name === 'CancelledError' || signal?.aborted) {
      throw err;
    }
    log.warn(`第 ${chapter.order} 章判断改动那一次出错，照常完整同步`, err instanceof Error ? err.message : String(err));
    return { affects: true, reason: '判断那一次出错', calls: JUDGE_CALLS };
  }
  if (!verdict) {
    log.warn(`第 ${chapter.order} 章判断改动没给出能用的结论，照常完整同步`, raw.slice(0, 200));
    return { affects: true, reason: '模型没给出能用的结论', calls: JUDGE_CALLS };
  }
  if (!verdict.affects) {
    const rel = await new Workspace(project).markPlotUnchanged(chapter);
    if (!rel) {
      return { affects: true, reason: '没能标回已同步', calls: JUDGE_CALLS };
    }
    log.info(
      `第 ${chapter.order} 章判定只改了文字、不影响剧情，标回已同步（不再完整同步）`,
      `${plan.measure.hunks.length} 处、约 ${plan.measure.changed} 字｜理由：${verdict.reason || '（没给）'}`
    );
  } else {
    log.info(`第 ${chapter.order} 章判定改动影响剧情，完整同步`, `理由：${verdict.reason || '（没给）'}`);
  }
  return { ...verdict, calls: JUDGE_CALLS };
}

/** 决策模型：只要一个概率。 */
async function askDecisionModel(
  decider: DecisionModel,
  input: string,
  signal?: AbortSignal
): Promise<{ affects: boolean; reason: string }> {
  const { affects } = await decider.decide(
    input,
    { affects: { type: 'noul', instructions: DECISION_QUESTION } },
    { timeoutMs: readConfig().requestTimeoutMs, signal }
  );
  const p = affects.yes ?? 1;
  return { affects: p >= DECISION_AFFECTS_AT, reason: `决策模型 ${decider.label} 判改了剧情的可能 ${Math.round(p * 100)}%` };
}

/** 写作模型：问两行，返回原话（{@link parseVerdict} 读）。 */
async function askWritingModel(llm: LlmProvider, input: string, signal?: AbortSignal): Promise<string> {
  const config = readConfig();
  const options: StreamOptions = {
    maxOutputTokens: config.maxOutputTokens,
    temperature: 0,
    timeoutMs: config.requestTimeoutMs,
    signal,
  };
  return collectText(
    llm.stream(
      [
        { role: 'system', content: JUDGE_SYSTEM },
        { role: 'user', content: input },
      ],
      options
    )
  );
}

/** 确认框上「判断改动 1 次（…）」括号里那句：交给谁判。只读配置，不取 Key。 */
export function describeJudgeCall(): string {
  const config = readConfig();
  const active = config.decisionModel ? resolveModelRef(config.providers, config.decisionModel) : undefined;
  return active && isDecisionKind(active.profile.kind) ? `交给决策模型 ${active.ref}` : '不转写';
}
