/**
 * 定稿一章（D17、D18、七期）：
 *
 * ```
 * 1. 反向更新细纲（1 次）：当前细纲 + 正文 → 各节（含状态变更、连续性事实）→ 证据用 bigram 在正文里找（0 次）
 *    → 旧版进回收站 → 落盘（记 sourceHash / cast，writtenFrom 刷新）
 * 2. 叙事线（1–2 次）：认事件（线是空的也认）→ 有新线 / 新伏笔时归并 → 证据逐字校验后写进本章细纲「叙事线」节，新线/新伏笔落进 threads/
 * 3. 故事时间（1 次）：上一章的结尾 + 前面几章的时间 + 本章正文 → 晚几天、章内几跳、结尾时段、正文写明的日子
 *    → 证据逐字校验后写进本章细纲「故事时间」节（机器写的行照新推的换，作者的不动；features/storyTime.ts）
 * ```
 *
 * 后几步读的都是第一步更新过的那份细纲（出场人物、时间地点）与正文。角色此刻的处境就是这份细纲的「状态变更」，
 * 不另写一份（一类信息一个写入处，2026-12-02，model/castState.ts）。
 *
 * 2026-10-25 起每一步都改成转写：干活的模型按格式写自然语言，「转写」那一档的模型照抄成原来那份 JSON（features/transcribe.ts）。
 * 几步共用一个转写调用（{@link FinalizeOptions.transcribe}），转写那一档不跟确认框上为这一次挑的模型。
 *
 * 前两步移植自 AI-Novel-Writer（GPL-3.0，源自 AI_NovelGenerator）`finalize-chapter.command.ts` 的
 * `buildFinalizePostProcessSteps`（FC:246-563）的后两步。知识库导入、定稿收据、来源 hash、
 * 项目租约不搬（总计划 §1 #14）。第三步上游不在定稿里（是叙事线编辑器里的一颗按钮），叙事线重做之后
 * 拆成认事件 / 归并两段，见 features/threads.ts 的 `recordThreads`。
 *
 * ## 几步的失败各算各的
 *
 * 更新细纲是这一章能不能「记住」的那一步：它失败了整个定稿就算没成，红 ❗ 挂在章节上，细纲
 * 一个字不动。叙事线、故事时间失败时细纲照样算数——黄 ❗ 挂在章节上（第 16 条：
 * 部分完成），叙事线 / 时间线停在上一次，下次重新定稿会再来一遍。
 *
 * ## 用哪个模型
 *
 * 单章入口（主按钮、章节工作台、MCP 的 `sync`）用对话页选定的那个。批量入口
 * 走「细纲」那一档（`plotSummary`），失败换同档其余。工程页章节右键
 * 先弹确认框（`askFinalizeChapterTask`），缺省仍是对话页那个，可以为这一次换一个、或按分档。
 *
 * 后两步在 finalizeSteps.ts：工程页黄条上的「立即同步」（summarize.ts 的 `syncSummaries`）更新完细纲之后
 * 也走它们，同步过的章与逐章定稿的章是同一个结果。
 */
import { getHost } from '../host';
import { readConfig } from '../config';
import { createModelPool } from '../llm/pool';
import { LlmProvider } from '../llm/provider';
import { resolveProvider } from '../llm/registry';
import { withCallChoice } from '../runtime/callScope';
import { scoped } from '../runtime/logger';
import { runTask } from '../runtime/progress';
import { FINALIZE_CALLS, describeCalls } from '../model/pipeline';
import { NovelProject } from '../model/project';
import { freshnessOf } from '../model/syncFresh';
import { Chapter } from '../model/types';
import { askCall } from './askCall';
import { poolTranscriber } from './poolIO';
import { TranscribeCall } from './transcribe';
import { SummaryOutcome, summarizeChapter } from './summarize';
import { ModelRunner, ThreadsAndTimeOutcome, updateThreadsAndTime } from './finalizeSteps';
import { describeThreads } from './threads';
import { describeTimeOutcome } from './storyTime';
import { EditVerdict, JUDGE_CALLS, describeJudgeCall, judgeBeforeSync, planEditJudge } from './editJudge';

export type { ModelRunner } from './finalizeSteps';

const log = scoped('同步');

/** 只有一个模型（对话页选定的那个）时的 runner：不换人，窗口取全局配置。 */
export function singleModel(llm: LlmProvider): ModelRunner {
  const config = readConfig();
  return {
    run: (_what, fn) => fn(llm),
    primaryBudget: { contextWindow: config.contextWindow, maxOutputTokens: config.maxOutputTokens },
  };
}

export interface FinalizeOptions {
  signal?: AbortSignal;
  /** 更新细纲那一步用谁。缺省对话页选定的那个。 */
  summary?: ModelRunner;
  /** 叙事线那一步（认事件、归并）与故事时间那一步用谁。缺省同更新细纲（读一章、按合同摘出东西，是同一种活）。 */
  threads?: ModelRunner;
  /**
   * 转写那一次怎么调（2026-10-25 起改成转写，几步共用）。缺省走「转写」那一档（features/poolIO.ts 的 `poolTranscriber`），
   * 那一档一个可用的模型都没有时用更新细纲那一个。
   */
  transcribe?: TranscribeCall;
  /** 走到第几步了（任务条上那一行）。 */
  onStep?(step: 'judge' | 'summary' | 'threads' | 'time'): void;
}

export interface FinalizeOutcome extends ThreadsAndTimeOutcome {
  /** 实际调了几次模型（三步合计，写 3–5 次，加上转写的；先判断过改动的再加那 1 次）。 */
  calls: number;
  summary: SummaryOutcome;
  /** 同步前先问过「影不影响剧情」，答的是影响（所以接着完整同步了）。 */
  judge?: EditVerdict;
}

/** 同步前先问过，判定只改了文字、不影响剧情：没有完整同步，标回了已同步（features/editJudge.ts）。 */
export interface UnchangedOutcome {
  unchanged: true;
  calls: number;
  reason: string;
}

export type FinalizeResult = FinalizeOutcome | UnchangedOutcome;

export function isUnchanged(o: FinalizeResult): o is UnchangedOutcome {
  return (o as UnchangedOutcome).unchanged === true;
}

/**
 * 定稿一章。同步过、之后正文改过的章先问一句改动影不影响剧情（features/editJudge.ts），不影响就标回已同步、
 * 不再往下走。没有可用的模型、正文是空的时返回 undefined（已经说过原因）；模型返回解析不出时抛错
 * （失败已经挂在章节上，细纲没动）。
 */
export async function finalizeChapter(
  project: NovelProject,
  chapter: Chapter,
  opts: FinalizeOptions = {}
): Promise<FinalizeResult | undefined> {
  let summaryRunner = opts.summary;
  if (!summaryRunner) {
    const llm = await resolveProvider();
    if (!llm) {
      log.warn(`第 ${chapter.order} 章没有同步：没有可用的模型（未配置或未录入 API Key）`);
      getHost().toast('没有可用的模型：先在设置页配一个。', 'error');
      return undefined;
    }
    summaryRunner = singleModel(llm);
  }
  let judge: EditVerdict | undefined;
  const plan = await planEditJudge(project, chapter);
  if (plan) {
    opts.onStep?.('judge');
    judge = await summaryRunner.run(`第 ${chapter.order} 章 · 判断改动`, (llm) =>
      judgeBeforeSync(project, chapter, llm, opts.signal, plan)
    );
    if (judge && !judge.affects) {
      return { unchanged: true, calls: judge.calls, reason: judge.reason };
    }
  }
  const transcribe = opts.transcribe ?? poolTranscriber(opts.signal ?? new AbortController().signal, summaryRunner);
  opts.onStep?.('summary');
  const summary = await summaryRunner.run(`第 ${chapter.order} 章 · 细纲`, (llm) =>
    summarizeChapter(project, chapter, llm, opts.signal, summaryRunner!.primaryBudget, transcribe)
  );
  if (!summary) {
    return undefined;
  }
  const rest = await updateThreadsAndTime(project, chapter, {
    threads: opts.threads ?? summaryRunner,
    before: summary.threadsBefore,
    signal: opts.signal,
    onStep: opts.onStep,
    transcribe,
  });
  return { ...rest, calls: summary.calls + rest.calls + (judge?.calls ?? 0), summary, ...(judge ? { judge } : {}) };
}

/**
 * 「第 3 章已定稿：细纲照正文更新，7 条连续性事实；叙事线：林昭与沈青推进；
 * 埋〈玉佩的来历〉」。叙事线一定说（设计稿：什么都没认出就说「叙事线没有新进展」）。丢了的事实、没覆盖的卡、没记的事件、
 * 没成的那一步都说出来（第 2 条）；旧版细纲进了回收站也说。
 */
export function describeFinalize(no: number, o: FinalizeOutcome): string {
  const parts = [
    `第 ${no} 章已同步：细纲照正文${o.summary.trashed ? '更新（旧版已放进回收站）' : '整理了一份'}，${o.summary.facts.length} 条连续性事实`,
  ];
  if (o.judge) {
    parts.unshift(`先判断了一次改动：影响剧情${o.judge.reason ? `（${o.judge.reason}）` : ''}，所以完整同步`);
  }
  if (o.summary.dropped.length > 0) {
    parts.push(`另有 ${o.summary.dropped.length} 条在正文里找不到依据，没有收`);
  }
  if (o.threadsError) {
    parts.push(`叙事线没认成（${o.threadsError}）`);
  } else if (o.threads) {
    parts.push(describeThreads(o.threads));
  }
  const time = describeTimeOutcome(o);
  if (time) {
    parts.push(time);
  }
  return `${parts.join('；')}。`;
}

/** 「第 3 章判定只改了文字……」或 {@link describeFinalize}。 */
export function describeFinalizeResult(no: number, o: FinalizeResult): string {
  if (isUnchanged(o)) {
    return (
      `第 ${no} 章判定只改了文字、不影响剧情${o.reason ? `（${o.reason}）` : ''}：没有完整同步，细纲照旧，标回已同步` +
      `（调用 ${o.calls} 次）。判断错了就右键「同步」重来。`
    );
  }
  return describeFinalize(no, o);
}

/**
 * 单章定稿套一层长任务（进度条上那一行「同步第 N 章」，分细纲 / 叙事线 / 故事时间三步报进度；第 11 条：不闷着干活）。
 * 不弹完成提示，结果原样交回：工程页那条路由 {@link finalizeChapterTask} 弹提示，MCP 的 `sync` 把它说给 agent 听。
 *
 * `signal` 是调用方手里的取消信号（MCP 调用断链）：它一断，任务跟着停，不留占着生成位的幽灵任务。生成位被占时
 * `controller/mcp.ts` 的 `describeBusy` 报的就是这一行的名字与进度。取消时抛 `CancelledError`。
 */
export async function finalizeChapterInTask(
  project: NovelProject,
  chapter: Chapter,
  opts: Pick<FinalizeOptions, 'summary' | 'threads' | 'signal'> = {}
): Promise<FinalizeResult | undefined> {
  const { signal: outer, ...runners } = opts;
  return runTask(
    `同步第 ${chapter.order} 章`,
    async ({ signal, report }) => {
      report({ message: `《${chapter.title}》 · 细纲`, current: 0, total: 3 });
      const outcome = await finalizeChapter(project, chapter, {
        ...runners,
        signal,
        onStep: (step) => {
          if (step === 'judge') {
            report({ message: `《${chapter.title}》 · 判断改动影不影响剧情`, current: 0, total: 3 });
          } else if (step === 'summary') {
            report({ message: `《${chapter.title}》 · 细纲`, current: 0, total: 3 });
          } else if (step === 'threads') {
            report({ message: `《${chapter.title}》 · 叙事线`, current: 1, total: 3 });
          } else if (step === 'time') {
            report({ message: `《${chapter.title}》 · 故事时间`, current: 2, total: 3 });
          }
        },
      });
      report({ message: !outcome ? '未同步' : isUnchanged(outcome) ? '判定未改剧情' : '完成', current: 3, total: 3 });
      return outcome;
    },
    { scope: '同步', ...(outer ? { signal: outer } : {}) }
  );
}

/**
 * 单章定稿的外壳：进度、日志、完成提示。主按钮、章节工作台、工程页右键与 VS Code 的
 * 「定稿这一章」命令共用这一份。`runners` 缺省用对话页选定的那个。返回实际调用次数。
 */
export async function finalizeChapterTask(
  project: NovelProject,
  chapter: Chapter,
  runners: Pick<FinalizeOptions, 'summary' | 'threads'> = {}
): Promise<number> {
  const outcome = await finalizeChapterInTask(project, chapter, runners);
  if (!outcome) {
    return 0;
  }
  const failed = !isUnchanged(outcome) && (outcome.threadsError || outcome.timeError);
  getHost().toast(describeFinalizeResult(chapter.order, outcome), failed ? 'error' : 'info');
  return outcome.calls;
}

/**
 * 工程页章节右键「定稿」「重新定稿」：先经确认框问这一次用哪个模型、带多少上下文（features/askCall.ts），再走
 * {@link finalizeChapterTask}。模型下拉框打开时选着对话页那个——直接点与不问时是同一个模型；
 * 选「按分档」就与「立即同步」一样走「细纲」那一档（`plotSummary`），
 * 失败换同档其余。取消返回 0。
 */
export async function askFinalizeChapterTask(project: NovelProject, chapter: Chapter): Promise<number> {
  // 定稿过、正文没再改过的是「重新定稿」，与右键菜单上的字同一个判据（有微改的照常叫「同步」：正文确实变了）。
  const plot = await project.plotOfChapter(chapter);
  const verb = freshnessOf(plot?.sourceHash, chapter) === 'fresh' ? '重新同步' : '同步';
  const { why, ...calls } = FINALIZE_CALLS;
  // 同步过、之后只改了一部分：先问 1 次改动影不影响剧情（features/editJudge.ts），确认框照实报。
  const plan = verb === '同步' ? await planEditJudge(project, chapter) : undefined;
  const estimate = plan ? { low: JUDGE_CALLS, high: JUDGE_CALLS + calls.high, max: JUDGE_CALLS + calls.max } : calls;
  const first = plan
    ? `先问 ${JUDGE_CALLS} 次同步之后的改动（${plan.measure.hunks.length} 处、约 ${plan.measure.changed} 字）影不影响剧情：不影响就直接标回已同步；影响再`
    : '';
  const answer = await askCall({
    message: `${verb}第 ${chapter.order} 章《${chapter.title}》：${first}照正文更新细纲（带人物处境）、认这一章在叙事线上发生了什么、推这一章的故事时间。${describeCalls(estimate)}。`,
    actions: [verb],
    detail: `${plan ? `判断改动 ${JUDGE_CALLS} 次（${describeJudgeCall()}）；完整同步时：` : ''}${why}。\n旧版细纲先复制一份进 .novelwarden/.trash/。`,
    tasks: ['plotSummary', 'characterCard', 'transcribe'],
    // 定稿认叙事线带几条线、几条伏笔随详细度（`recordThreads`）。
    contextDetail: true,
    preset: { model: readConfig().model || undefined },
  });
  if (answer?.action !== verb) {
    log.info(`作者取消了${verb}第 ${chapter.order} 章`);
    return 0;
  }
  return withCallChoice(answer.choice, async () => {
    const summary = await createModelPool({ task: 'plotSummary', concurrent: false });
    if (!summary) {
      getHost().toast('没有可用的模型：先在设置页配一个。', 'error');
      return 0;
    }
    log.info(`${verb}第 ${chapter.order} 章，使用模型 ${summary.label}`);
    return finalizeChapterTask(project, chapter, { summary, threads: summary });
  });
}
