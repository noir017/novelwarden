/**
 * 定稿的后两步：叙事线、故事时间（见 finalize.ts 顶上那张图的第 2、3 步）。角色此刻的处境没有单独一步：它就是细纲里的
 * 「状态变更」，第一步照正文更新细纲时已经写好（model/castState.ts 现算）。单章定稿（`finalizeChapter`）与
 * 工程页黄条上的「立即同步」（summarize.ts 的 `syncSummaries`）共用这一份。
 *
 * 单放一个文件是为了 summarize.ts 与 finalize.ts 不互相 import：定稿的第一步就是 summarize.ts 的
 * `summarizeChapter`，而同步更新完细纲之后要接着走这两步。
 *
 * 两步的失败各算各的：细纲已经照正文更新好了，这两步没成只挂黄 ❗ 在章节上（第 16 条：部分完成），
 * 叙事线停在上一次，下次重新定稿会再来一遍。叙事线那一步里认事件没成算整步没成；认出来之后归并
 * 没成，认出来的照样记下，黄 ❗ 照样挂在章节上（说清是哪一段）。取消照样抛出去。
 *
 * 认事件成了，这一章细纲里就有了「叙事线」一节，这一章算判过（不另记水位）；没判成的那一章细纲里没有这一节，「从已写正文补记」
 * 从那里接着判。
 *
 * 故事时间（2026-10-24 重做）单独一步、单独一次（features/storyTime.ts 的 `recordChapterTime`），与叙事线各算各的：认事件没成不挡它，
 * 它没成只挂黄 ❗ 在章节上。用叙事线那一个模型（同是「定稿」档）。
 *
 * 故事时间 2026-10-25 起改成转写（按格式写自然语言，转写模型照抄成 JSON），转写调用由调用方给（`transcribe`）。
 */
import { CancelledError, LlmProvider } from '../llm/provider';
import { clearFailures, recordFailure } from '../runtime/errorLog';
import { describeError, scoped } from '../runtime/logger';
import { NovelProject } from '../model/project';
import { Chapter } from '../model/types';
import { THREADS_OP, ThreadsBefore, ThreadsFindError, ThreadsOutcome, recordThreads } from './threads';
import { TimeResult, recordChapterTime } from './storyTime';
import { poolTranscriber } from './poolIO';
import { TranscribeCall } from './transcribe';

const log = scoped('同步');

/** 调模型的那一下：单个模型直接调，分档池带 fallback。`ModelPool` 本身就长这样。 */
export interface ModelRunner {
  run<T>(what: string, fn: (llm: LlmProvider) => Promise<T>): Promise<T>;
  readonly primaryBudget: { contextWindow: number; maxOutputTokens: number };
}

export interface ThreadsAndTimeOutcome {
  /** 这两步实际调了几次模型（写 2–3 次：叙事线 1–2、故事时间 1；转写不计）。 */
  calls: number;
  threads?: ThreadsOutcome;
  /** 叙事线那一步（认事件）没成（细纲照样算数）。 */
  threadsError?: string;
  /** 故事时间那一步写成了什么样（模型漏了这一章是 `missing`）。 */
  time?: TimeResult;
  /** 故事时间那一步没成（时间线没动）。 */
  timeError?: string;
}

/**
 * 细纲照正文更新好之后：认这一章在叙事线上发生了什么（认事件 / 归并），再推这一章的故事时间。`before` 是第一步从细纲里拿出来的
 * 这一章的计划与作者手写的行（features/summarize.ts 的 `SummaryOutcome.threadsBefore`）。
 */
export async function updateThreadsAndTime(
  project: NovelProject,
  chapter: Chapter,
  opts: {
    threads: ModelRunner;
    before?: ThreadsBefore;
    signal?: AbortSignal;
    onStep?(step: 'threads' | 'time'): void;
    /** 转写那一次怎么调（2026-10-25 起）。缺省走「转写」那一档，那一档没有可用的模型时用叙事线那一个。 */
    transcribe?: TranscribeCall;
  }
): Promise<ThreadsAndTimeOutcome> {
  const outcome: ThreadsAndTimeOutcome = { calls: 0 };
  const transcribe = opts.transcribe ?? poolTranscriber(opts.signal ?? new AbortController().signal, opts.threads);

  opts.onStep?.('threads');
  const th = await judgeChapterThreads(project, chapter, opts.threads, { signal: opts.signal, from: 'finalize', before: opts.before });
  outcome.calls += th.calls;
  if (th.threads) {
    outcome.threads = th.threads;
  }
  if (th.threadsError) {
    outcome.threadsError = th.threadsError;
  }

  opts.onStep?.('time');
  const time = await recordChapterTime(project, chapter, opts.threads, { signal: opts.signal, transcribe });
  outcome.calls += time.calls;
  if (time.time) {
    outcome.time = time.time;
  }
  if (time.timeError) {
    outcome.timeError = time.timeError;
  }
  return outcome;
}

/** {@link judgeChapterThreads} 的结果。 */
export interface ThreadsStep {
  /** 实际调了几次模型（认事件没成也算那 1 次：请求发出去了；写了、转写没成的连转写那几次）。 */
  calls: number;
  threads?: ThreadsOutcome;
  /** 认事件没成（叙事线没动，这一章没判过）。 */
  threadsError?: string;
}

/**
 * 叙事线走一章（定稿第三步，写 1–2 次，2026-10-25 起每次写完再转写 1–2 次）：认事件 → 归并（features/threads.ts 的 `recordThreads`）。认出来的写进这一章
 * 细纲的「叙事线」一节，这一章就算判过；归并没成，认出来的照样记下，黄 ❗ 挂在章节上（部分完成）；认事件没成，叙事线
 * 不动，黄 ❗ 挂在章节上（第 16 条）。整步都成了才清。取消照样抛出去。
 *
 * 定稿（单章、立即同步、写完即定稿，`from: 'finalize'`）与从已写正文补记（`from: 'backfill'`，features/threadsBackfill.ts）共用这一份，
 * `from` 只换失败的说法：定稿时细纲已经更新好了，补记时细纲本来就在、只差叙事线。
 */
export async function judgeChapterThreads(
  project: NovelProject,
  chapter: Chapter,
  runner: ModelRunner,
  opts: { signal?: AbortSignal; from: 'finalize' | 'backfill'; before?: ThreadsBefore }
): Promise<ThreadsStep> {
  try {
    const th = await recordThreads(project, chapter, {
      run: (what, fn) => runner.run(what, fn),
      budget: runner.primaryBudget,
      signal: opts.signal,
      before: opts.before,
    });
    // 认出来了，但归并那一次没成：认出来的照样记下了，黄 ❗ 照样挂在章节上（部分完成）。
    const partial = [th.mergeError ? `归并没判成（${th.mergeError}），新认出的照新的建了` : ''].filter(Boolean);
    if (partial.length > 0) {
      await recordFailure(project, {
        scope: opts.from === 'finalize' ? '同步' : '叙事线',
        targetKind: 'chapter',
        targetKey: chapter.relPath,
        severity: 'warn',
        op: THREADS_OP,
        message: `叙事线记下了，但${partial.join('；')}`,
        detail: '重新同步这一章会再来一遍。',
      });
    } else {
      await clearFailures(project, 'chapter', chapter.relPath, THREADS_OP);
    }
    return { calls: th.calls, threads: th };
  } catch (err) {
    if (err instanceof CancelledError || opts.signal?.aborted) {
      throw err;
    }
    const threadsError = describeError(err);
    log.warn(`第 ${chapter.order} 章的叙事线没认成：${threadsError}`, err);
    await recordFailure(
      project,
      opts.from === 'finalize'
        ? {
            scope: '同步',
            targetKind: 'chapter',
            targetKey: chapter.relPath,
            severity: 'warn',
            op: THREADS_OP,
            message: `细纲已照正文更新，但叙事线没认成：${threadsError}`,
            detail: '这一章原来的叙事线计划与你手写的行还留在细纲里，等着重判。重新同步这一章会接着判。',
          }
        : {
            scope: '叙事线',
            targetKind: 'chapter',
            targetKey: chapter.relPath,
            severity: 'warn',
            op: THREADS_OP,
            message: `从已写正文补记叙事线没成：${threadsError}`,
            detail: '叙事线没有改动，这一章还没判。在叙事线页签再点一次「从正文补记」，会从这一章接着判；重新同步这一章也会判。',
          }
    );
    // 请求发出去了钱就花了：认事件没成也记一次；写了、转写没成的（2026-10-25 起）连转写那几次照实记。
    return { calls: err instanceof ThreadsFindError ? err.calls : 1, threadsError };
  }
}
