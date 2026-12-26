import { getHost } from '../host';
import { collect } from '../llm/collect';
import { StreamOptions } from '../llm/provider';
import { createModelPool } from '../llm/pool';
import { readConfig } from '../config';
import { contextLimitsOf } from '../model/contextDetail';
import { elapsed, scoped } from '../runtime/logger';
import { TaskRunOptions, runTask } from '../runtime/progress';
import { NovelProject } from '../model/project';
import { readTextIfExists } from '../model/fs';
import { estimateTokens, takeHead } from '../context/tokenizer';
import { pickPlotsByInput } from './pickPlots';
import { INCOMPLETE_RETRIES, STYLE_SYSTEM, collectComplete } from './stylePrompt';
import { describeCalls } from '../model/pipeline';
import { withCallChoice } from '../runtime/callScope';
import { askCall } from './askCall';
import { replaceWhole } from './applyProposed';

const log = scoped('文风');

/**
 * 从样章提取文风指南，写入 .novelwarden/style.md。
 * 挑完样章先弹确认框报次数、挑模型；要覆盖时那颗按钮是「覆盖」——style.md 常被作者手工调过。
 */
export async function extractStyle(project: NovelProject, run: TaskRunOptions = {}): Promise<void> {
  // 样章取自**发布章节**：文风是从成稿里看出来的，而成稿在 chapters/。
  // 老工程（只有 chapters/、从没用过本工具）因此天然可用。
  const written = (await project.listChapters()).filter((c) => c.wordCount > 0);
  if (written.length === 0) {
    log.warn('还没有写过正文，无法提取文风');
    getHost().toast('还没有写过正文，无法提取文风。');
    return;
  }

  // 默认勾前几章当样章（上下文详细度，缺省前两章），用户可改成写得最顺手的那几章。
  const picked = await pickPlotsByInput(
    written.map((c) => ({ no: c.order, title: c.title, chapter: c })),
    '选取 1~3 章最能代表文风的样章',
    '输入章号，逗号分隔，如 1,2,3',
    written.slice(0, Math.min(3, contextLimitsOf(readConfig()).styleSamples)).map((c) => c.order)
  );
  if (!picked || picked.length === 0) {
    log.info('用户取消了样章选择');
    return;
  }
  if (picked.length > 3) {
    log.warn(`选了 ${picked.length} 章，只取前 3 章`);
    getHost().toast('最多选 3 章，只取前 3 章。');
  }

  const samples = picked.slice(0, 3);
  const existing = await project.readStyleGuide();
  const agreed = await readTextIfExists(project.stylePath);
  // 已有作者调过的文风指南时那颗按钮是「覆盖」，说清会盖掉什么。
  const overwrite = !!existing.trim() && !isTemplate(existing);
  const button = overwrite ? '覆盖' : '开始提取';
  const answer = await askCall({
    message:
      `提取文风：读第 ${samples.map((p) => p.no).join('、')} 章正文，归纳成文风指南写进 style.md，` +
      `${describeCalls({ low: 1, high: 1, max: 1 + INCOMPLETE_RETRIES, why: `回答不完整时重问，最多再 ${INCOMPLETE_RETRIES} 次` })}。`,
    actions: [button],
    ...(overwrite ? { detail: '已存在文风指南，重新提取会覆盖当前内容（可用 Git 或撤销恢复）。' } : {}),
    tasks: ['extractStyle'],
    // 带哪几章上一步已经选定了，详细度管不着这一次。
    contextDetail: false,
  });
  if (answer?.action !== button) {
    log.info(overwrite ? '用户拒绝覆盖已有文风指南' : '用户取消了提取文风');
    return;
  }
  if (overwrite) {
    log.warn('用户确认覆盖已有文风指南', `原内容 ${existing.length} 字`);
  }

  return withCallChoice(answer.choice, async () => {
    const config = readConfig();
    // 只有一次调用，谈不上并发；走池是为了拿到「首选失败就换模型」。
    const pool = await createModelPool({ task: 'extractStyle', concurrent: false });
    if (!pool) {
      log.error('没有可用的模型，提取中止');
      return;
    }
    log.info(
      `准备从 ${samples.length} 章样章提取文风`,
      `章节 ${samples.map((p) => p.no).join('、')}｜模型 ${pool.label}`
    );

    await runTask(
      '提取文风指南',
      async ({ signal, report }) => {
        const startedAt = Date.now();
        report({ message: '读取样章', current: 0, total: 2 });
        const parts: string[] = [];
        for (const sample of samples) {
          parts.push(
            `【样章：第${sample.no}章 ${sample.title}】\n${await project.readChapterText(sample.chapter)}`
          );
        }
        const joined = parts.join('\n\n');
        const budget = Math.max(
          3000,
          pool.primaryBudget.contextWindow - pool.primaryBudget.maxOutputTokens - 2000
        );
        const corpus = takeHead(joined, budget);
        if (corpus.length < joined.length) {
          log.warn(
            '样章正文超出输入预算，已截断',
            `${joined.length} 字 → ${corpus.length} 字（预算 ${budget} token）。少选一章可让归纳更完整。`
          );
        }
        log.debug('样章已读取', `${corpus.length} 字（约 ${estimateTokens(corpus)} token）`);

        report({ message: '分析文风特征', current: 1, total: 2 });
        const options: StreamOptions = {
          maxOutputTokens: pool.primaryBudget.maxOutputTokens,
          temperature: 0.3,
          timeoutMs: config.requestTimeoutMs,
          signal,
        };
        const modelStart = Date.now();
        const raw = await pool.run('提取文风', (llm) =>
          collectComplete(
            STYLE_SYSTEM,
            () =>
              collect(
                llm.stream(
                  [
                    { role: 'system', content: STYLE_SYSTEM },
                    { role: 'user', content: corpus },
                  ],
                  options
                )
              ),
            {
              maxOut: options.maxOutputTokens,
              signal,
              onRetry: (attempt, reason) => log.warn(`回答不完整，重问（第 ${attempt}/${INCOMPLETE_RETRIES} 次）`, reason),
            }
          )
        );
        log.info('模型已返回', `${raw.length} 字，用时 ${elapsed(modelStart)}`);
        if (signal.aborted) {
          log.warn('提取被取消，未写盘');
          return;
        }

        const relPath = await replaceStyleGuide(project, raw, agreed, signal);
        report({ message: '完成', current: 2, total: 2 });
        if (!relPath) {
          return;
        }
        log.info('文风指南已写入', `${relPath}｜总耗时 ${elapsed(startedAt)}`);
        getHost().toast('文风指南已生成，建议人工过一遍再用。');
        await getHost().openFile(project.relPath(project.stylePath));
      },
      { scope: '文风', signal: run.signal }
    );
  });
}

/**
 * 把归纳好的文风指南整份写进 style.md。`agreed` 是作者点「覆盖」「开始」时盘上的那一版：等模型的时候又改过的先对比
 * （applyProposed.ts）。没采纳是 undefined，文件不动。
 */
export async function replaceStyleGuide(
  project: NovelProject,
  content: string,
  agreed: string | undefined,
  signal: AbortSignal
): Promise<string | undefined> {
  const relPath = project.relPath(project.stylePath);
  const target = { relPath, name: '文风指南', question: '等模型的时候文风指南被改过。用新归纳的这一份换掉它？' };
  const verdict = await replaceWhole(project, target, `# 文风指南\n\n${content.trim()}\n`, agreed, signal);
  if (verdict !== 'apply') {
    log.info('没采纳新的文风指南，没有改动', verdict === 'discard' ? '作者放弃' : '作者取消');
    return undefined;
  }
  return relPath;
}

function isTemplate(text: string): boolean {
  return text.includes('这份文件会在每次续写时注入 LLM');
}
