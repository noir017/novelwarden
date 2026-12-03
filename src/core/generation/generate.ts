/**
 * 极简单次流式生成：只支持「自由讨论（`discuss`）」和「单章正文生成（`write` / `continue` / `rewrite`）」。
 *
 * - 单次流式出稿，不自动多轮续写、不自动切尾；不够长由作者手动点「接着写」追加。
 * - 重写（`rewrite`）默认隔离旧稿：绝不把旧正文喂进上下文。
 * - 写完跑零模型确定性体检（`checkManuscriptNotes`），结果挂在 `Draft.notes` 上。
 * - 一个字都不写盘，落盘经 `accept.ts` → `workspace/`（第 19 条）。
 */
import { basename } from 'node:path';
import { BuildRequest, BuiltContext, buildContext } from '../context/builder';
import { PLOT_AHEAD } from '../context/layers/focus';
import { previousEnding } from '../context/replay';
import { describeUsage, recordUsage } from '../context/tokenizer';
import { readBudgetFallback, readConfig } from '../config';
import { cleanOutput } from '../features/creation';
import { CancelledError, LlmProvider, StopSignal, TokenUsage } from '../llm/provider';
import { buildProvider, resolveProvider } from '../llm/registry';
import { CONTEXT_DETAIL_LABEL } from '../model/contextDetail';
import { countWords } from '../model/fs';
import { NotYet, dropMentioned, notYetOnStage } from '../model/manuscriptCheck';
import {
  ChatMode,
  CreationTarget,
  WriteLength,
  WriteMode,
  describeTarget,
  plotOfTarget,
} from '../model/pipeline';
import { Plot, isPlotFilled, parsePlotFileName } from '../model/plotFile';
import { NovelProject } from '../model/project';
import { describeModelIssue, providerLabel, resolveModelRef } from '../model/providers';
import { ThinkingDepth } from '../model/thinking';
import { NovelConfig } from '../model/types';
import { clearFailures, recordFailure } from '../runtime/errorLog';
import { describeError, elapsed, scoped } from '../runtime/logger';
import { readBannedTerms } from '../views/checkTerms';
import { checkManuscriptNotes, joinContinuation, lowerBound } from './continuation';

const log = scoped('创作');

/** 一次生成的产出。尚未落盘，采纳时才写。 */
export interface Draft {
  id: string;
  mode: ChatMode;
  target: CreationTarget;
  /** 模型输出（正文模式已过 `cleanOutput`；`continue` 时为去重叠后的新增段落）。 */
  raw: string;
  /** 一句话形状描述，如「正文 · 2400 字」。 */
  summary?: string;
  words: number;
  /** 推理模型的思考过程。不是正文，采纳时不取。 */
  reasoning?: string;
  createdAt: string;
  /** 写后体检提示与说明。 */
  notes?: string[];
  /** 这一次调用次数（恒为 1）。 */
  calls?: number;
  /** 正文的写法（`write` / `continue` / `rewrite`）。 */
  writeMode?: WriteMode;
  /** 正文长度汇总。 */
  length?: WriteLength;
  /** 与上一章结尾重合的那一段原文。 */
  replay?: string;
}

export type DraftLength = WriteLength;

export interface GenerateHandlers {
  onDelta(delta: string, full: string): void;
  onReasoning?(delta: string, full: string): void;
  onDone(full: string): void;
  onError(message: string): void;
  onCancelled(): void;
}

export interface GenerateOptions {
  signal: AbortSignal;
  provider?: LlmProvider;
  budget?: { contextWindow: number; maxOutputTokens: number };
  thinking?: ThinkingDepth;
}

export interface GenerateResult {
  draft?: Draft;
  built?: BuiltContext;
}

/** 只装配上下文，不调用模型——面板里的「预览上下文」。 */
export async function previewContext(
  project: NovelProject,
  request: Omit<BuildRequest, 'providerMaxInputTokens'>
): Promise<BuiltContext> {
  const config = readConfig();
  let providerMaxInputTokens: number | undefined;
  if (config.active?.profile.kind === 'vscode-lm') {
    const provider = await resolveProvider();
    providerMaxInputTokens = await provider?.maxInputTokens();
  }
  return buildContext(project, { ...request, providerMaxInputTokens }, config);
}

/** 单次流式生成：自由讨论或单章正文。 */
export async function generate(
  project: NovelProject,
  request: Omit<BuildRequest, 'providerMaxInputTokens'>,
  handlers: GenerateHandlers,
  options: GenerateOptions
): Promise<GenerateResult> {
  const startedAt = Date.now();
  const base = readConfig();
  let provider = options.provider;
  let config: NovelConfig = options.budget ? { ...base, ...options.budget } : base;

  if (!provider) {
    const resolved = resolveModelRef(base.providers, base.model);
    if (!resolved) {
      const msg = describeModelIssue(base.providers, base.model);
      log.error('模型不可用', msg);
      handlers.onError(msg);
      return {};
    }
    const builtProvider = await buildProvider(resolved);
    if (!builtProvider) {
      const msg = `${providerLabel(resolved.profile)} 尚未设置 API Key，请先在设置页配置。`;
      log.error('模型未配置凭据', msg);
      handlers.onError(msg);
      return {};
    }
    provider = builtProvider;
    config = {
      ...base,
      ...readBudgetFallback(),
      active: resolved,
    };
  }

  const providerMaxInputTokens = await provider.maxInputTokens();
  const plan = request.mode === 'write' ? await planWriting(project, request) : undefined;

  const builtRequest: BuildRequest = {
    ...request,
    providerMaxInputTokens,
    ...(plan
      ? {
          writeMode: plan.writeMode,
          targetWords: plan.targetWords,
          notYet: plan.notYet,
          banned: plan.banned,
        }
      : {}),
  };

  let built: BuiltContext;
  try {
    built = await buildContext(project, builtRequest, config);
  } catch (err) {
    const msg = `装配上下文失败：${describeError(err)}`;
    log.error(msg);
    handlers.onError(msg);
    return {};
  }

  const targetDesc = describeTarget(request.target, { no: plan?.no, title: plan?.title });
  log.info(
    `${request.mode === 'write' ? `写正文（${plan?.writeMode ?? 'write'}）` : '自由讨论'} · ${targetDesc}`,
    `上下文 ${built.usedTokens} / ${built.budget} token（${CONTEXT_DETAIL_LABEL[built.detail]}）`
  );

  let full = '';
  let reasoning = '';
  let stop: StopSignal | undefined;
  let usage: TokenUsage | undefined;

  try {
    for await (const ev of provider.stream(built.messages, {
      maxOutputTokens: config.maxOutputTokens,
      temperature: config.temperature,
      timeoutMs: config.requestTimeoutMs,
      thinking: options.thinking,
      signal: options.signal,
    })) {
      if (ev.type === 'text') {
        full += ev.text;
        handlers.onDelta(ev.text, full);
      } else if (ev.type === 'reasoning') {
        reasoning += ev.text;
        handlers.onReasoning?.(ev.text, reasoning);
      } else if (ev.type === 'stop') {
        stop = ev.reason;
      } else if (ev.type === 'usage') {
        usage = ev.usage;
      }
    }
  } catch (err) {
    if (err instanceof CancelledError || options.signal.aborted) {
      log.info(`已取消（${elapsed(startedAt)}）`);
      handlers.onCancelled();
      return { built };
    }
    const msg = describeError(err);
    log.error(`生成失败（${elapsed(startedAt)}）`, msg);
    if (request.target.kind === 'manuscript') {
      await recordFailure(project, {
        scope: '创作',
        targetKind: 'chapter',
        targetKey: request.target.plotRelPath,
        severity: 'error',
        op: 'creation',
        message: msg,
      }).catch(() => {});
    }
    handlers.onError(msg);
    return { built };
  }

  if (usage) {
    recordUsage('创作', built.usedTokens, usage);
    const usageLine = describeUsage(built.usedTokens, usage);
    if (usageLine) {
      log.debug(usageLine);
    }
  }

  const id = `d${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = new Date().toISOString();

  if (request.mode === 'discuss') {
    const raw = full.trim();
    handlers.onDone(raw);
    return {
      built,
      draft: {
        id,
        mode: 'discuss',
        target: request.target,
        raw,
        words: countWords(raw),
        ...(reasoning.trim() ? { reasoning: reasoning.trim() } : {}),
        createdAt,
        calls: 1,
      },
    };
  }

  const cleaned = cleanOutput(full);
  if (!cleaned) {
    const msg = '模型没有输出任何正文内容，请重试或换一个模型。';
    log.error(msg);
    handlers.onError(msg);
    return { built };
  }

  const writeMode = plan!.writeMode;
  let finalRaw = cleaned;
  let fullChapterText = cleaned;

  if (writeMode === 'continue' && plan!.existingText) {
    const joined = joinContinuation(plan!.existingText, cleaned);
    finalRaw = joined.added || cleaned;
    fullChapterText = joined.text;
  }

  const addedWords = countWords(finalRaw);
  const totalWords = writeMode === 'continue' ? countWords(fullChapterText) : addedWords;
  const targetWords = plan!.targetWords;
  const reached = !targetWords || targetWords <= 0 || totalWords >= lowerBound(targetWords);

  const check = checkManuscriptNotes({
    fullText: fullChapterText,
    addedText: finalRaw,
    stop,
    targetWords,
    totalWords,
    previousTail: writeMode === 'continue' ? undefined : plan!.previousTail,
    notYet: plan!.notYet,
    banned: plan!.banned,
  });

  if (request.target.kind === 'manuscript') {
    await clearFailures(project, 'chapter', request.target.plotRelPath, 'creation').catch(() => {});
  }

  handlers.onDone(finalRaw);
  log.info(
    `正文生成完成（${elapsed(startedAt)}）`,
    `${targetDesc}｜${writeMode === 'continue' ? `新增 ${addedWords} 字，共 ${totalWords} 字` : `${totalWords} 字`}${
      check.notes.length > 0 ? `｜体检提示 ${check.notes.length} 条` : ''
    }`
  );

  return {
    built,
    draft: {
      id,
      mode: 'write',
      target: request.target,
      raw: finalRaw,
      summary: writeMode === 'continue' ? `接着写 · +${addedWords} 字（共 ${totalWords} 字）` : `正文 · ${totalWords} 字`,
      words: addedWords,
      ...(reasoning.trim() ? { reasoning: reasoning.trim() } : {}),
      createdAt,
      ...(check.notes.length > 0 ? { notes: check.notes } : {}),
      calls: 1,
      writeMode,
      length: {
        words: totalWords,
        ...(targetWords ? { target: targetWords } : {}),
        added: addedWords,
        rounds: 0,
        reached,
      },
      ...(check.replay ? { replay: check.replay } : {}),
    },
  };
}

interface WritingPlan {
  no?: number;
  title?: string;
  writeMode: WriteMode;
  targetWords?: number;
  existingText?: string;
  previousTail?: string;
  notYet: NotYet[];
  banned: string[];
}

/**
 * 写正文前的本地准备（零模型调用）。
 * 关键规则：`writeMode === 'rewrite'` 时不读取也不传递旧正文，彻底隔离旧稿。
 */
async function planWriting(
  project: NovelProject,
  request: Omit<BuildRequest, 'providerMaxInputTokens'>
): Promise<WritingPlan> {
  const plotRelPath = plotOfTarget(request.target);
  const [plot, bookConfig, plots, chapters, cards, banned] = await Promise.all([
    plotRelPath ? project.resolvePlot(plotRelPath) : Promise.resolve(undefined),
    project.readBookConfig(),
    project.listPlots(),
    project.listChapters(),
    project.listCharacters(),
    readBannedTerms(project),
  ]);

  const no =
    plot?.no ??
    (plotRelPath ? parsePlotFileName(basename(plotRelPath))?.no : undefined) ??
    request.targetNo;
  const chapter = no !== undefined ? chapters.find((c) => c.order === no) : undefined;
  const hasExisting = !!chapter && chapter.wordCount > 0;

  let writeMode: WriteMode = request.writeMode ?? (hasExisting ? 'rewrite' : 'write');
  if (writeMode === 'continue' && !hasExisting) {
    writeMode = 'write';
  }

  // 仅 continue 时读本章已有正文（用于去重叠拼接）；rewrite 严禁读旧正文。
  const existingText =
    writeMode === 'continue' && chapter ? await project.readChapterText(chapter) : undefined;

  const previousTail =
    writeMode !== 'continue' && no !== undefined
      ? await (async () => {
          const prev = [...chapters].filter((c) => c.order < no && c.wordCount > 0).sort((a, b) => b.order - a.order)[0];
          return prev ? previousEnding(await project.readChapterText(prev)) : undefined;
        })()
      : undefined;

  const notYet = computeNotYet(plot, no, plots, cards);
  const targetWords = request.targetWords ?? plot?.targetWords ?? bookConfig.wordsPerChapter;

  return {
    no,
    title: plot?.title || chapter?.title,
    writeMode,
    targetWords,
    existingText,
    previousTail,
    notYet,
    banned,
  };
}

function computeNotYet(
  selfPlot: Plot | undefined,
  no: number | undefined,
  plots: Plot[],
  cards: { name: string; aliases: string[] }[]
): NotYet[] {
  if (no === undefined) {
    return [];
  }
  const previous = plots.filter((p) => p.no < no).map((p) => ({ no: p.no, characters: p.characters ?? [] }));
  const ahead = plots
    .filter((p) => p.no > no && p.no <= no + PLOT_AHEAD && isPlotFilled(p.sections))
    .map((p) => ({ no: p.no, characters: p.characters ?? [] }));
  const raw = notYetOnStage({
    self: selfPlot?.characters ?? [],
    previous,
    ahead,
  });
  const aliasMap = new Map(cards.map((c) => [c.name, c.aliases]));
  const enriched: NotYet[] = raw.map((item) => ({
    ...item,
    aliases: aliasMap.get(item.name) ?? [],
  }));
  const selfText = selfPlot ? [selfPlot.title, ...Object.values(selfPlot.sections)].join('\n') : '';
  return selfText ? dropMentioned(enriched, selfText) : enriched;
}
