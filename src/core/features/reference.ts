/**
 * 从参考书学写法（拆书 B）：放一本别人的书进工程，**只学怎么写**——
 *
 * - 文风 → `.novelwarden/style.md`（与「从正文提取文风」同一份提示词，开头那段换成「这是参考书」）；
 *
 * 借鉴 AI-Novel-Writer 的「拆解文风与仿写指南」（`analyze-style.command.ts`：5 章样本、每章前 2000 字、
 * 3–6 条建议整段写进 `writingStyle`）。**不借**它的另外两步：原文进向量库、反推原书的设定与蓝图后
 * 从第 1 章同人名同情节重写（作者拍板：只学写法；换皮重写以后另说）。所以这里原文一个字都不写进工程，
 * 提示词带「不复述情节、人名、地名」的任务边界。
 *
 * 1 次调用，走「提取文风」那一档（`extractStyle`），不带思考深度（第 26 条）。
 */
import { readConfig } from '../config';
import { contextLimitsOf } from '../model/contextDetail';
import { getHost } from '../host';
import { collect } from '../llm/collect';
import { createModelPool } from '../llm/pool';
import { NovelProject } from '../model/project';
import {
  ENCODING_LABEL,
  SplitChapter,
  evenSample,
  headOf,
  splitBySize,
  splitChapters,
} from '../model/importText';
import { CallEstimate, describeCalls } from '../model/pipeline';
import { withCallChoice } from '../runtime/callScope';
import { askCall } from './askCall';
import { describeError, elapsed, scoped } from '../runtime/logger';
import { TaskRunOptions, runTask } from '../runtime/progress';
import { estimateTokens, takeHead } from '../context/tokenizer';
import { readTextIfExists } from '../model/fs';
import { replaceStyleGuide } from './style';
import { formatWordCount, pickBookText, readBookText } from './bookText';
import { INCOMPLETE_RETRIES, REFERENCE_STYLE_SYSTEM, collectComplete } from './stylePrompt';

const log = scoped('学写法');

/** 文风每章看多少。看几章按上下文详细度（`referenceSamples`，缺省 5 章）。 */
export const STYLE_HEAD = 2500;

export interface ReferenceOutcome {
  calls: number;
  /** 写好的文风指南（没写成就缺席）。 */
  style?: string;
}

export async function learnFromReference(
  project: NovelProject,
  opts: { path?: string } & TaskRunOptions = {}
): Promise<ReferenceOutcome> {
  const where = await pickBookText(project, '从参考书学写法：选一本 txt', opts.path);
  if (!where) {
    return { calls: 0 };
  }
  let book;
  try {
    book = await readBookText(project, where);
  } catch (err) {
    getHost().toast(describeError(err), 'error');
    return { calls: 0 };
  }
  let chapters: SplitChapter[] = splitChapters(book.text).chapters;
  const bySize = chapters.length === 0;
  if (bySize) {
    chapters = splitBySize(book.text);
  }
  if (chapters.length === 0) {
    getHost().toast(`《${book.title}》里没有正文。`, 'error');
    return { calls: 0 };
  }

  // 抽哪几章在确认框之前就定了（框里写着），所以那一问不给详细度下拉框。
  const styleIdx = evenSample(chapters.length, contextLimitsOf(readConfig()).referenceSamples);
  const styleTouched = !(await project.styleGuideUntouched());
  const agreed = await readTextIfExists(project.stylePath);
  const estimate: CallEstimate = { low: 1, high: 1, max: 1 };
  const unit = bySize ? '段' : '章';
  const nos = (idx: number[]) => idx.map((i) => i + 1).join('、');

  const button = styleTouched ? '覆盖 style.md 并开始' : '开始学';
  const answer = await askCall({
    message: `从《${book.title}》学文风，${describeCalls(estimate)}。现在开始？`,
    actions: [button],
    detail: [
      `文件：${book.shown}（${ENCODING_LABEL[book.encoding]}）；${bySize ? `认不出章节标题，按约 3000 字一段切成 ${chapters.length} 段` : `认出 ${chapters.length} 章`}，共 ${formatWordCount(chapters.reduce((s, c) => s + c.words, 0))}。`,
      `文风：看第 ${nos(styleIdx)} ${unit}（首尾与中间均匀抽），各取开头 ${STYLE_HEAD} 字，归纳成文风指南写进 ${project.relPath(project.stylePath)}` +
        (styleTouched ? '——它已经有内容，会被覆盖（可用 Git 或撤销恢复）。' : '。'),
      '只学怎么写：不复述它的情节、人名、地名与设定，原文不写进工程的任何文件。',
    ].join('\n'),
    tasks: ['extractStyle'],
    contextDetail: false,
  });
  if (answer?.action !== button) {
    log.info('作者取消了从参考书学写法');
    return { calls: 0 };
  }
  return withCallChoice(answer.choice, async () => {
    const config = readConfig();
    const pool = await createModelPool({ task: 'extractStyle', concurrent: false });
    if (!pool) {
      log.error('没有可用的模型，从参考书学写法中止');
      return { calls: 0 };
    }

    const outcome: ReferenceOutcome = { calls: 0 };
    const failures: string[] = [];
    const budget = Math.max(3000, pool.primaryBudget.contextWindow - pool.primaryBudget.maxOutputTokens - 2000);
    const maxOut = pool.primaryBudget.maxOutputTokens;
    const ask = async (system: string, user: string, label: string, signal: AbortSignal): Promise<string> => {
      const corpus = takeHead(user, budget);
      if (corpus.length < user.length) {
        log.warn(`${label}的样章超出输入预算，已截断`, `${user.length} 字 → ${corpus.length} 字（预算 ${budget} token）`);
      }
      log.debug(`${label}：样章已备好`, `${corpus.length} 字（约 ${estimateTokens(corpus)} token）`);
      outcome.calls++;
      return pool.run(label, (llm) =>
        collectComplete(
          system,
          () =>
            collect(
              llm.stream(
                [
                  { role: 'system', content: system },
                  { role: 'user', content: corpus },
                ],
                { maxOutputTokens: maxOut, temperature: 0.3, timeoutMs: config.requestTimeoutMs, signal }
              )
            ),
          {
            maxOut,
            signal,
            onRetry: (attempt, reason) => {
              outcome.calls++;
              log.warn(`${label}：回答不完整，重问（第 ${attempt}/${INCOMPLETE_RETRIES} 次）`, reason);
            },
          }
        )
      );
    };

    await runTask(
      '从参考书学写法',
      async ({ signal, report }) => {
        const startedAt = Date.now();
        report({ message: '学文风', current: 0, total: 1 });
        try {
          const samples = styleIdx.map((i) => `【样章：第 ${i + 1} ${unit}】\n${headOf(chapters[i].body, STYLE_HEAD)}`).join('\n\n');
          const text = await ask(REFERENCE_STYLE_SYSTEM, `以下是参考书的样章。\n\n${samples}`, '学文风', signal);
          if (signal.aborted) {
            return;
          }
          if (!text) {
            throw new Error('模型返回的文风指南是空的');
          }
          outcome.style = await replaceStyleGuide(project, text, agreed, signal);
          if (outcome.style) {
            log.info('参考书的文风已写进文风指南', outcome.style);
          }
        } catch (err) {
          if (signal.aborted) {
            return;
          }
          failures.push(`文风没学成（${describeError(err)}）`);
          log.error(`从《${book.title}》学文风失败`, err);
        }
        report({ message: '收尾', current: 1, total: 1 });
        log.info(`从《${book.title}》学写法结束`, `调用 ${outcome.calls} 次，用时 ${elapsed(startedAt)}`);
      },
      { scope: '学写法', signal: opts.signal }
    );

    const made = outcome.style ? [`文风写进了 ${outcome.style}`] : [];
    if (failures.length > 0) {
      getHost().toast([...made, ...failures].join('；') + '。', 'error');
    } else if (made.length > 0) {
      getHost().toast(`${made.join('；')}。建议人工过一遍再用。`);
    }
    if (outcome.style) {
      await getHost().openFile(project.relPath(project.stylePath));
    }
    return outcome;
  });
}
