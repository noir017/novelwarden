/**
 * 定稿第一步与全文大纲的编排。
 *
 * - `summarizeChapter`：照 `chapters/` 的正文反向更新这一章的细纲（正文镜像的那一份）。手上有细纲就分区核对
 *   （`REFINE_SYSTEM` + `mergePlanSections`：计划区时间地点 / 关键事件 / 看点原样保留，梗概没明显偏离不动、改写也截到 150 字，
 *   其余照正文），细纲是空的就照正文从头整理（`SUMMARY_SYSTEM`）。
 *   按八个小标题写 1 次、转写成 JSON 再 1–2 次；转写没成按小节读原文，都读不出来才红 ❗、细纲不动
 *   （`SummarizeError` 带着调了几次）。落盘走 `Workspace.finalizePlot`：旧版先进回收站，七节整体替换。
 * - 连续性事实的证据在这里挂：模型只给陈述，证据句用 bigram 在整章正文里找（`model/continuity.ts`），找不到的丢掉。
 * - `syncSummaries`（工程页「立即同步」）：先并发照正文更新细纲（`summarizeChapters`），再按章号串行走叙事线与
 *   故事时间（`finalizeSteps.ts`）；中途取消时后两步没走到的章挂黄 ❗。
 * - 全文大纲是分段的（model/globalSummary.ts）：`updateGlobalSummary` 把之后定稿过的各章写成新的一段追加在末尾（1 次）；
 *   `rebuildGlobalSummary` 收所有定稿过的细纲按批各写一段重建（批数次，不再合并），有几批没成时留着旧的那几段，水位停在缺口前面，
 *   由前者补上；等模型的时候别处改过就转成对比（applyProposed.ts）。单章同步不调它们（第 4 条）。
 *
 * 系统提示词在 summarizePrompt.ts。
 */
import { getHost } from '../host';
import { basename } from 'node:path';
import { collectText, mergeUsage } from '../llm/collect';
import { CancelledError, LlmProvider, StreamOptions, TokenUsage } from '../llm/provider';
import { ModelPool, createModelPool } from '../llm/pool';
import { resolveProvider } from '../llm/registry';
import { runPool } from '../runtime/concurrency';
import { clearFailures, recordFailure } from '../runtime/errorLog';
import { hasContent, normalizeSectionKey, pickSections } from '../model/markdown';
import { readConfig } from '../config';
import { describeError, elapsed, formatDuration, scoped } from '../runtime/logger';
import { TaskRunOptions, runTask } from '../runtime/progress';
import { castFromText, parseCastEntry, pushCast, renderCastEntry } from '../model/castParse';
import { NovelProject } from '../model/project';
import { BLUEPRINT_LIMITS, PLOT_SECTION_KEYS, Plot, PlotSectionKey, PlotSections, emptyPlotSections, parsePlotFileName } from '../model/plotFile';
import {
  GlobalSegment,
  appendGlobalSegment,
  cleanStageText,
  globalCoverage,
  globalCovers,
  legacyThrough,
  parseGlobalSummary,
  rangeLabel,
  renderGlobalSegment,
  segmentsToKeep,
} from '../model/globalSummary';
import { CallChoice } from '../model/callChoice';
import { withCallChoice } from '../runtime/callScope';
import { askCall } from './askCall';
import { CallEstimate, FINALIZE_CALLS, describeCalls } from '../model/pipeline';
import { Chapter, SummaryCast } from '../model/types';
import { ContinuityFact, attachEvidence, parseContinuityFacts, renderContinuityFacts } from '../model/continuity';
import { sanitizeAliases } from '../model/naming';
import { LoreLine, PLOT_LORE_KEY, loreLinesFromJson, parseLoreLines, renderLoreLines } from '../model/loreFile';
import { checkLore, loreHint } from './loreRecord';
import { ThreadsAndTimeOutcome, updateThreadsAndTime } from './finalizeSteps';
import { THREADS_OP, ThreadsBefore, threadsBeforeOf } from './threads';
import { checkpointBefore } from './checkpoint';
import { describeUsage, estimateTokens, recordUsage, takeHead } from '../context/tokenizer';
import { extractJsonObject, stripCodeFence, stripTrailingCommas } from './parse';
import { formatSections, itemsOf } from './formatParse';
import { GLOBAL_SYSTEM, REFINE_SYSTEM, STAGE_SYSTEM, SUMMARY_JSON_CONTRACT, SUMMARY_SYSTEM } from './summarizePrompt';
import { TranscribeCall, TranscribeSpec, jsonModeSystem, transcribeJson } from './transcribe';
import { poolTranscriber } from './poolIO';
import { Workspace } from '../workspace';
import { JUDGE_CALLS, describeJudgeCall, judgeBeforeSync, planEditJudge } from './editJudge';
import { describeChapterRuns } from '../model/threadFile';
import { readTextIfExists } from '../model/fs';
import { applyProposed } from './applyProposed';

const log = scoped('同步');
const globalLog = scoped('全文大纲');

/** 重建没全成时挂在全文大纲那一行上的两样：几批没成（下一次重建全成了才收）、缺着几章（增量更新补上就收）。 */
const REBUILD_OP = 'rebuildGlobal';
const GAP_OP = 'globalGap';

/**
 * 定稿时模型交回来的结构化形态：七个小节 + 机器可读的出场人物清单 + 「设定」一节（设定名录）。
 *
 * 2026-10-25 起模型按八个小标题写，转写模型照抄成这个形状的 JSON（从前要模型直接出）。小节最终要渲染成人类可读的 Markdown（作者会翻、
 * 会手改），`cast` 则是给程序用的——出场统计、角色卡的关联都吃它。`lore` 是模型给的原样，
 * 写盘之前还要过一遍校验（features/loreRecord.ts 的 `checkLore`）。
 */
export interface SummaryData {
  sections: PlotSections;
  cast: SummaryCast[];
  lore: LoreLine[];
}

/**
 * 定稿第一步写好的那份细纲：落盘的七节与出场人物，外加连续性事实挂证据的结果——
 * 定稿（features/finalize.ts）丢了几条事实要说出来。
 */
export interface SummaryOutcome extends SummaryData {
  relPath: string;
  /** 旧版细纲在回收站里的位置。原来没有细纲（拆书导入、作者手写的正文）时没有。 */
  trashed?: string;
  /** 挂上了证据、写进细纲的连续性事实。 */
  facts: ContinuityFact[];
  /** 正文里找不到依据、丢掉的事实（D18，第 2 条：说出来）。 */
  dropped: string[];
  /** 这一步实际调了几次模型：写 1 次，转写 0–2 次（2026-10-25 起改成转写）。 */
  calls: number;
  /**
   * 重写细纲时从「叙事线」一节拿出来的东西（那一节随后由认事件重写，见 features/threads.ts 的 `ThreadsBefore`）：没定稿过的细纲，
   * 那几行全是这一章的计划；定稿过的，计划是标了〔未发生〕的，作者手写的（不带证据的）原样留着。
   */
  threadsBefore: ThreadsBefore;
}

/**
 * 更新细纲没成（模型的回答读不出来）。带着这一步已经调了几次（写的 1 次，转写不计），批量那边照它记账——
 * 请求发出去了钱就花了。
 */
export class SummarizeError extends Error {
  constructor(
    message: string,
    readonly calls: number
  ) {
    super(message);
    this.name = 'SummarizeError';
  }
}

/** 更新细纲没成时这一步调了几次：读不出来的带着实数，别的错（网络、超时）是写的那 1 次。 */
export function summarizeCallsOf(err: unknown): number {
  return err instanceof SummarizeError ? err.calls : 1;
}

/** 转写那一步的规格（2026-10-25 起改成转写）：形状就是 {@link parseSummaryJson} 认的那一份，文字全部要出自原文。 */
const SUMMARY_TRANSCRIBE: TranscribeSpec<SummaryData> = {
  label: '细纲',
  contract: SUMMARY_JSON_CONTRACT,
  decode: (json) => {
    const data = parseSummaryJson(json);
    return data ? { ok: true, value: data } : { ok: false, message: '梗概与关键事件都是空的' };
  },
  // 连「梗概」「关键事件」都没有的（「好的，这一章主要写了……」）不花转写那一次，按读不出来走。
  looksLike: (source) => /梗概|关键事件/.test(source),
  parse: parseSummaryFormat,
};

/** 合同里按条目拆成数组的三节。 */
const SUMMARY_LIST_KEYS = ['关键事件', '看点', '连续性事实'] as const;

/**
 * 程序按八个小标题直接拆成 {@link SUMMARY_JSON_CONTRACT} 那份 JSON（features/formatParse.ts）：小标题少一个、条目节里有一行
 * 不是条目、出场人物一行写了好几个人、设定没照「名字〔分类〕：一句」写，都交回 undefined，交给转写。
 * 姓名与称呼原样交出去，泛称、剧作称谓照转写那条路由 {@link parseSummaryJson} 去掉。
 */
export function parseSummaryFormat(source: string): Record<string, unknown> | undefined {
  const sections = formatSections(source);
  if (!sections) {
    return undefined;
  }
  const keys = [...PLOT_SECTION_KEYS, PLOT_LORE_KEY];
  const text = (key: string): string | undefined => sections.get(normalizeSectionKey(key));
  if (keys.some((k) => text(k) === undefined)) {
    return undefined;
  }
  const out: Record<string, unknown> = {
    梗概: text('梗概'),
    时间地点: text('时间地点'),
    状态变更: text('状态变更'),
  };
  for (const key of SUMMARY_LIST_KEYS) {
    const body = text(key) ?? '';
    // 有计划时模型在计划区只写「（保留计划）」（REFINE_SYSTEM），不带「- 」：照字符串交出去，mergePlanSections 认得。
    const items = isKeepPlanMark(body) ? body.trim() : itemsOf(body);
    if (!items) {
      return undefined;
    }
    out[key] = Array.isArray(items) && items.length === 1 && isKeepPlanMark(items[0]) ? items[0] : items;
  }
  // 出场人物、设定里误写的「（保留计划）」不是人名、不是设定：去掉（同 summarizeChapter 对转写结果的处理）。
  const withoutKeep = (body: string): string =>
    body
      .split(/\r?\n/)
      .filter((l) => !isKeepPlanMark(l.trim().replace(/^[-*]\s*/, '')))
      .join('\n');
  const castLines = itemsOf(withoutKeep(text('出场人物') ?? ''));
  const loreLines = itemsOf(withoutKeep(text(PLOT_LORE_KEY) ?? ''));
  if (!castLines || !loreLines) {
    return undefined;
  }
  const cast: { name: string; aliases: string[] }[] = [];
  for (const line of castLines) {
    const m = /^([^（(]+?)\s*(?:[（(]([^）)]*)[）)])?$/u.exec(line);
    // 括号外还有顿号、逗号的是一行写了好几个人（「林昭、沈青」），拆不准。
    if (!m || /[、,，;；]/u.test(m[1])) {
      return undefined;
    }
    const aliases = (m[2] ?? '').split(/[、,，/]/u).map((a) => a.trim()).filter(Boolean);
    cast.push({ name: m[1].trim(), aliases });
  }
  const lore: { name: string; category: string; fact: string }[] = [];
  for (const line of loreLines) {
    const m = /^([^〔：:]+?)\s*(?:〔([^〕]*)〕)?\s*(?:[：:]\s*([\s\S]*))?$/u.exec(line);
    if (!m) {
      return undefined;
    }
    lore.push({ name: m[1].trim(), category: (m[2] ?? '').trim(), fact: (m[3] ?? '').trim() });
  }
  out.出场人物 = cast;
  out[PLOT_LORE_KEY] = lore;
  return out;
}

/**
 * 模型的回答 → 八节（2026-10-25 起改成转写）：
 *
 * 1. 模型自己给了 JSON（没照格式写、老会话、测试里的假模型）：照原来的解码，不转。
 * 2. 按小标题写的：程序先按格式拆（{@link parseSummaryFormat}，2026-12-19 起），拆不准才由转写模型照抄成 JSON
 *    （`SUMMARY_JSON_CONTRACT`），两样都查过每段文字出自原文。
 *    没配转写模型时拆不了就让写的模型用 JSON 重写一次（`rewrite`，features/transcribe.ts）。
 * 3. 转写没成（调用失败、两次都改了字）：照原来的第二层按小节读原文（{@link parseSummaryResponse}）——原文就是按小节写的，
 *    七节读得出来，出场人物与设定从那两节的文字里认。说明里写清。
 *
 * 三样都读不出来交回空的七节，由调用方报失败、细纲不动（同从前）。
 */
async function readSummary(
  raw: string,
  transcribe: TranscribeCall | undefined,
  no: number,
  rewrite: () => Promise<string>
): Promise<{ data: SummaryData; calls: number; notes: string[] }> {
  const direct = parseSummaryJson(stripCodeFence(raw));
  if (direct) {
    return { data: direct, calls: 0, notes: [] };
  }
  const r = await transcribeJson(raw, { ...SUMMARY_TRANSCRIBE, label: `第 ${no} 章细纲` }, transcribe, rewrite);
  if (r.ok) {
    return { data: r.value, calls: r.calls, notes: r.notes };
  }
  const notes = [...r.notes];
  if (r.calls > 0) {
    notes.push(`第 ${no} 章细纲没转写成（${r.message}），按小节读了原文：出场人物与设定从那两节的文字里认`);
  }
  return { data: parseSummaryResponse(raw), calls: r.calls, notes };
}

/**
 * 照正文反向更新一章的细纲（定稿的第一步：写 1 次；程序按格式拆，拆不准才转写，转写不计次数）。返回写好的那一份；
 * 没有模型、正文是空的时返回 undefined（已经说过原因）。
 *
 * 读的是 `chapters/`：细纲定稿后描述的是写出来的那一章。**手上有细纲就拿它与正文对照着改**
 * （`REFINE_SYSTEM`：以正文为准，一致的保留原措辞，写偏的改、没写到的删）——这是修改，不是重写；
 * 细纲是空的（拆书导入、作者手写的正文）就照正文从头整理（`SUMMARY_SYSTEM`）。老工程里那些从没
 * 经过本工具的章因此也能直接定稿，不需要任何迁移。
 *
 * 连续性事实（D18）的证据在这里挂：模型只给事实陈述，证据句用 bigram 在**整章**正文里找
 * （model/continuity.ts），不调模型。找不到依据的事实丢掉并记日志。落盘前旧版细纲复制一份进
 * `.trash/`（`Workspace.finalizePlot`）。
 */
export async function summarizeChapter(
  project: NovelProject,
  chapter: Chapter,
  provider?: LlmProvider,
  signal?: AbortSignal,
  /**
   * 这次调用实际用的模型的窗口。批量入口从 `pool.primaryBudget` 传进来——
   * 分档后干活的模型未必是对话页选的那个，拿它的窗口切正文会超窗。
   * 单章入口（命令面板）不传，退回全局配置。
   */
  budget?: { contextWindow: number; maxOutputTokens: number },
  /**
   * 转写那一次怎么调（2026-10-25 起改成转写）。定稿、同步从外面传一个进来，几步共用同一个转写池；缺省现建一个，
   * 转写那一档一个可用的模型都没有时用写的这一个。
   */
  transcribe?: TranscribeCall
): Promise<SummaryOutcome | undefined> {
  const llm = provider ?? (await resolveProvider());
  if (!llm) {
    log.warn(`第 ${chapter.order} 章跳过：没有可用的模型（未配置或未录入 API Key）`);
    return undefined;
  }
  const config = readConfig();
  const window = budget ?? { contextWindow: config.contextWindow, maxOutputTokens: config.maxOutputTokens };
  const text = await project.readChapterText(chapter);
  if (!text.trim()) {
    log.warn(`第 ${chapter.order} 章《${chapter.title}》还没有正文，跳过`);
    getHost().toast(`第 ${chapter.order} 章还没有正文，没有可同步的东西。`);
    return undefined;
  }

  // 单章正文通常远小于窗口；极长的章按输入预算截断。
  const inputBudget = Math.max(2000, window.contextWindow - window.maxOutputTokens - 1500);
  const body = takeHead(text, inputBudget);
  if (body.length < text.length) {
    log.warn(
      `第 ${chapter.order} 章正文超出输入预算，已截断`,
      `原文 ${text.length} 字 → ${body.length} 字（预算 ${inputBudget} token）`
    );
  }

  const usage: TokenUsage = {};
  const options: StreamOptions = {
    maxOutputTokens: window.maxOutputTokens,
    temperature: 0.3, // 定稿要稳定、可复现，压低温度
    timeoutMs: config.requestTimeoutMs,
    signal,
  };

  // 手上那份细纲（计划，或上一次定稿的档案）：正文镜像的那一份。一节都没填就当没有：照正文从头整理。
  const plan = await project.plotOfChapter(chapter);
  const planText = plan ? renderPlanForPrompt(plan) : '';
  const system = planText ? REFINE_SYSTEM : SUMMARY_SYSTEM;

  const startedAt = Date.now();
  log.debug(
    `第 ${chapter.order} 章《${chapter.title}》请求模型`,
    `模型 ${llm.label}｜正文 ${body.length} 字（约 ${estimateTokens(body)} token）｜` +
      (planText ? `带当前细纲 ${planText.length} 字` : '没有细纲，照正文整理')
  );

  // 把已有角色卡的名字告诉模型：cast 里的 name 要能跟角色卡对上，
  // 「林昭」和「昭公子」各写一份会让角色页凭空多出一个人。设定同理：分类表与这一章提到的已有设定。
  const known = await knownNamesHint(project);
  const loreKnown = await loreHint(project, text, plan);
  const head = `第${chapter.order}章 ${chapter.title}`;
  const userPrompt = planText
    ? `${known}${loreKnown}请照下面这一章的正文，把它的当前细纲改成正文实际写成的样子。\n\n【${head} · 当前细纲】\n\n${planText}\n\n【${head} · 正文】\n\n${body}`
    : `${known}${loreKnown}请为下面这一章整理细纲。\n\n【${head}】\n\n${body}`;
  // 校准统计比的是「整个请求的输入」，因此估算也要含系统提示词，
  // 否则这条样本会系统性地偏低，把 tokenCounter 的比值带歪。
  const estimated = estimateTokens(system) + estimateTokens(userPrompt);

  const write = (content: string): Promise<string> =>
    collectText(
      llm.stream(
        [
          { role: 'system', content },
          { role: 'user', content: userPrompt },
        ],
        options
      ),
      { onUsage: (u) => mergeUsage(usage, u) }
    );
  const raw = await write(system);

  const transcriber =
    transcribe ?? poolTranscriber(signal ?? new AbortController().signal, { run: (_what, fn) => fn(llm), primaryBudget: window });
  // 没配转写模型、程序又拆不了：用 JSON 重写一次，这一次是写的模型，照记（features/transcribe.ts）。
  let rewrites = 0;
  const rewrite = (): Promise<string> => {
    rewrites++;
    return write(jsonModeSystem(system, SUMMARY_JSON_CONTRACT));
  };
  const read = await readSummary(raw, transcriber, chapter.order, rewrite);
  // 只算写的那几次：转写不计（features/transcribe.ts），`read.calls` 只进日志。
  const calls = 1 + rewrites;
  if (read.notes.length > 0) {
    log.warn(`第 ${chapter.order} 章细纲没能一次拆出来`, read.notes.join('\n'));
  }
  const { sections, lore: rawLore } = read.data;
  // 模型照提示词在「出场人物」里写了「（保留计划）」时，转写会把它当成一个人名：去掉。
  const cast = read.data.cast.filter((c) => !isKeepPlanMark(c.name));
  if (!sections.梗概.trim() && !sections.关键事件.trim()) {
    log.error(
      `第 ${chapter.order} 章同步解析失败：模型返回既不是 JSON 也不符合小节格式`,
      `返回 ${raw.length} 字，开头：${raw.slice(0, 300)}${read.calls > 0 ? `｜转写 ${read.calls} 次也没成` : ''}`
    );
    // 也在这里记一条，而不是只靠 syncSummaries 的 onSettled：主按钮「定稿」
    // 走的是单章路径，那条异常会一路抛到命令外层，根本到不了批量编排里。
    // 同一章 + 同一动作只留最新一条，两条路径都记也不会重复显示。
    await recordFailure(project, {
      scope: '同步',
      targetKind: 'chapter',
      targetKey: chapter.relPath,
      severity: 'error',
      op: 'summarize',
      message: '同步失败：模型返回无法解析',
      detail:
        `模型返回 ${raw.length} 字，没有按八个小标题写，也不是 JSON${read.calls > 0 ? '（转写也没转成）' : ''}。细纲没有改动；` +
        '这一章的连续性事实与出场人物不会进入上下文。换个模型或稍后重试。',
    });
    throw new SummarizeError(`第 ${chapter.order} 章同步失败，模型返回内容无法解析。`, calls);
  }
  // 合并用此刻盘上的那一份，不用调用之前读的：等模型那几十秒里作者可能改过（直接读盘，不走全书细纲的缓存）。
  const current = await project.readPlot(project.plotPathForChapter(chapter.relPath));
  // 计划区原样保留、梗概没明显偏离就不动、超长截到上限（细纲分区，见 mergePlanSections）。
  const merged = mergePlanSections(current?.sections, sections);
  Object.assign(sections, merged.sections);
  const edited = editedSince(plan?.sections, current?.sections);
  for (const key of edited) {
    sections[key] = current!.sections[key].trim();
  }
  const loreEdited = !!current?.lore?.length && renderLoreLines(current.lore) !== renderLoreLines(plan?.lore ?? []);
  if (edited.length > 0 || loreEdited) {
    merged.notes.push(`等模型的时候改过，照改过的留：${[...edited, ...(loreEdited ? [PLOT_LORE_KEY] : [])].join('、')}`);
  }
  if (merged.notes.length > 0) {
    log.info(`第 ${chapter.order} 章细纲分区`, merged.notes.join('；'));
  }
  // 连续性事实挂证据：在整章正文里找（截给模型的那一份可能只有前半章）。人名给出场人物的
  // 名字与别名——事实里提到谁，就先在提到他的句子里找。
  const statements = parseContinuityFacts(sections.连续性事实).map((f) => f.statement);
  const { facts, dropped } = attachEvidence(
    statements,
    text,
    cast.flatMap((c) => [c.name, ...c.aliases])
  );
  sections.连续性事实 = renderContinuityFacts(facts);
  if (dropped.length > 0) {
    log.warn(
      `第 ${chapter.order} 章有 ${dropped.length} 条连续性事实在正文里找不到依据，已丢弃`,
      dropped.map((d) => `- ${d}`).join('\n')
    );
  }
  // 「设定」一节：名字要逐字出现在正文里、说明要找得到依据、人名不算（不调模型）。
  const lore = loreEdited ? current!.lore! : await checkLore(project, chapter, rawLore, text, cast.flatMap((c) => [c.name, ...c.aliases]));
  const threadsBefore = threadsBeforeOf(current);
  const { rel: relPath, trashed } = await new Workspace(project).finalizePlot(chapter, sections, cast, lore);
  // 这一章好了：把它挂着的旧感叹号收掉（上次可能是超时/解析失败）。
  await clearFailures(project, 'chapter', chapter.relPath, 'summarize');
  // 批量写章停在这一章时挂在细纲上的黄 ❗（「写进去了，但没写够八成……没有定稿」）：作者看过、定稿了，它就过时了
  // （定稿是人工闸口，第 23 条）。从前只有批量把这一章写成才清，单章定稿、立即同步之后一直挂着（试跑报告第 11 条）。
  await clearFailures(project, 'plot', relPath, 'manuscript');
  // 批量同步一次要跑几十章，是最烧 token 的动作之一；有实测用量就记一笔，
  // 供 tokenCounter 的校准统计使用。
  recordUsage('同步', estimated, usage);
  const usageNote = describeUsage(estimated, usage);
  log.info(
    `第 ${chapter.order} 章《${chapter.title}》细纲已照正文更新`,
    `${relPath}｜耗时 ${elapsed(startedAt)}｜返回 ${raw.length} 字｜` +
      `出场 ${cast.length} 人${cast.length > 0 ? `（${cast.map((c) => c.name).join('、')}）` : ''}` +
      `｜连续性事实 ${facts.length} 条｜设定 ${lore.length} 条` +
      `${trashed ? `｜旧版已放进回收站：${trashed}` : '｜原来没有细纲，新建了一份'}` +
      `${read.calls > 0 ? `｜转写 ${read.calls} 次` : ''}` +
      `${usageNote ? `｜${usageNote}` : ''}`
  );
  return { relPath, trashed, sections, cast, lore, facts, dropped, calls, threadsBefore };
}

/**
 * 计划区：作者与外部 agent 排的计划，同步时有计划就原样保留（{@link mergePlanSections}），只在这一节空着时照正文写。
 * 档案区（连续性事实）与协作区（出场人物、状态变更、设定、叙事线、故事时间）照正文更新。
 */
export const PLAN_KEPT_KEYS = ['时间地点', '关键事件', '看点'] as const satisfies readonly PlotSectionKey[];

/** 模型写的是「保留计划」（{@link KEEP_PLAN_MARK} 与它的几种写法）。 */
export function isKeepPlanMark(text: string): boolean {
  return /^[（(【[]?\s*保留(?:计划|原样|原文|不变|原计划)?\s*[)）】\]]?[。.]?$/u.test((text ?? '').trim());
}

/** 空着：没字、占位，或只写了「无」。 */
function isVacant(text: string): boolean {
  const t = (text ?? '').trim();
  return !hasContent(t) || /^[（(]?\s*(?:无|暂无|没有)\s*[)）]?$/u.test(t);
}

/** 比较两段梗概时只看字：去掉空白与标点（只差标点、空格算没改）。 */
function bareText(text: string): string {
  return (text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * 梗概截到上限（{@link BLUEPRINT_LIMITS} 的 `synopsis`，150 字）：超了就在上限之内最后一个句末标点处断开，断点太靠前
 * （不到一半）就按字数硬截。没超原样返回（去首尾空白）。
 */
export function clampSynopsis(text: string, max: number = BLUEPRINT_LIMITS.synopsis): string {
  const t = (text ?? '').trim();
  const chars = Array.from(t);
  if (chars.length <= max) {
    return t;
  }
  const head = chars.slice(0, max);
  let cut = -1;
  head.forEach((c, i) => {
    if ('。！？!?；;…'.includes(c)) {
      cut = i;
    }
  });
  return (cut + 1 >= max / 2 ? head.slice(0, cut + 1) : head).join('');
}

/**
 * 同步时细纲分区合并（纯函数）：`fresh` 是模型照正文写的七节，`plan` 是同步前手上那份细纲的七节（没有计划时不给）。
 *
 * - **计划区**（{@link PLAN_KEPT_KEYS}）：计划里这一节有内容就原样留下，模型写了什么都不收（同步不重写、不扩写）；
 *   计划里这一节空着才收模型照正文写的。
 * - **梗概**：模型写「保留计划」、写空、或与计划只差标点空格时原样留下计划那一句；改写了才收，并截到 150 字以内
 *   （{@link clampSynopsis}）。作者自己写的梗概超长不截。
 * - 其余各节照模型的；模型误在别处写了「保留计划」的，换回计划那一节（没有计划就是空）。
 *
 * `notes` 是给日志的说明（留了哪几节、梗概怎么处理的）。
 */
export function mergePlanSections(plan: PlotSections | undefined, fresh: PlotSections): { sections: PlotSections; notes: string[] } {
  const out: PlotSections = { ...fresh };
  const notes: string[] = [];
  const kept: string[] = [];
  if (plan) {
    for (const key of PLAN_KEPT_KEYS) {
      if (!isVacant(plan[key]) && !isKeepPlanMark(plan[key])) {
        out[key] = plan[key].trim();
        kept.push(key);
      }
    }
    if (kept.length > 0) {
      notes.push(`计划区原样保留：${kept.join('、')}`);
    }
    const was = plan.梗概.trim();
    const now = out.梗概.trim();
    if (!isVacant(was) && !isKeepPlanMark(was) && (isVacant(now) || isKeepPlanMark(now) || bareText(now) === bareText(was))) {
      out.梗概 = was;
      notes.push('梗概：正文没明显偏离计划，原样保留');
    }
  }
  for (const key of PLOT_SECTION_KEYS) {
    if (isKeepPlanMark(out[key])) {
      out[key] = plan && !isKeepPlanMark(plan[key]) ? plan[key].trim() : '';
    }
  }
  if (out.梗概 !== plan?.梗概.trim()) {
    const clipped = clampSynopsis(out.梗概);
    if (clipped !== out.梗概.trim()) {
      notes.push(`梗概超过 ${BLUEPRINT_LIMITS.synopsis} 字，截到 ${Array.from(clipped).length} 字`);
    }
    out.梗概 = clipped;
  }
  return { sections: out, notes };
}

/**
 * 等模型的时候别处改过的小节：模型照的是改之前那一版（`seen`），它写的这一节里没有刚改的字，所以照盘上（`now`）的留，
 * 结果同「同步完了再改」。清空的不算，照模型写的填；连续性事实只由同步照正文生成，也不算。
 */
function editedSince(seen: PlotSections | undefined, now: PlotSections | undefined): PlotSectionKey[] {
  return PLOT_SECTION_KEYS.filter(
    (key) => key !== '连续性事实' && !!now && !isVacant(now[key]) && now[key].trim() !== (seen?.[key] ?? '').trim()
  );
}

/**
 * 当前细纲 → 发给模型的那一段（`## 小节` 一节一段）。一节都没填（只起了个头的空壳）给空串——
 * 那时照正文从头整理。连续性事实不给：那是上一次定稿从正文里摘的，证据要回原文逐字校验，
 * 这一次照样从正文重新摘，把旧的给它只会让它照抄已经对不上的句子。「设定」一节给：那是计划用到的，
 * 要改成实际出现的。
 */
export function renderPlanForPrompt(plan: Plot): string {
  const sections = PLOT_SECTION_KEYS.filter((key) => key !== '连续性事实' && plan.sections[key].trim()).map(
    (key) => `## ${key}\n${plan.sections[key].trim()}`
  );
  if (sections.length === 0) {
    return '';
  }
  if (plan.lore?.length) {
    sections.push(`## ${PLOT_LORE_KEY}\n${renderLoreLines(plan.lore)}`);
  }
  return sections.join('\n\n');
}

/**
 * 「已有角色卡」提示段。没有角色卡时返回空串（不要为此多占几十 token）。
 *
 * 只给名字与别名，不给卡的内容——这里要的是**统一命名**，不是让模型
 * 照着角色卡复述剧情。角色卡本身在「更新角色卡」那条流程里才完整注入。
 */
async function knownNamesHint(project: NovelProject): Promise<string> {
  const cards = await project.listCharacters();
  if (cards.length === 0) {
    return '';
  }
  const list = cards
    .map((c) => {
      const aliases = sanitizeAliases(c.aliases, c.name);
      return aliases.length > 0 ? `${c.name}（又称 ${aliases.join('、')}）` : c.name;
    })
    .join('、');
  return `已有角色卡：${list}。出场人物中若出现这些人，姓名请与此处完全一致。\n\n`;
}


/**
 * 工程页黄条上的「立即同步」：把所有没定稿、或定稿之后正文又改过的章逐章定稿，带进度，可取消。三步与单章定稿
 * 同一套（finalize.ts）：
 *
 * 1. 照正文更新细纲：各章之间无先后，按配置并发（`summarizeChapters`）；
 * 2. 叙事线、故事时间（finalizeSteps.ts）：**按章号串行**——故事时间要看着上一章推，
 *    叙事线事件按章追加，并发会两章抢写同一条线。第一步没成的章不走这两步。
 *
 * 从前只做第一步，章被标成已定稿、叙事线却停在原地，而同步过的章不再「待定稿」，黄条也不会
 * 再提醒，只能逐章重新定稿去补。中途取消时，细纲已经更新、这两步还没走到的章挂黄 ❗（第 16 条：部分完成）。
 *
 * 返回**实际调用了几次模型**（取消或无事可做时是 0）。MCP 不给批量同步（只有单章的 `sync`），这里只有工程页、命令面板两个入口。
 *
 * `signal`：外层的取消（MCP 调用断链、对话页点停止），透传给 `runTask`。
 */
export async function syncSummaries(project: NovelProject, opts: TaskRunOptions = {}): Promise<number> {
  log.info('开始检查哪些章还没同步');
  const scanStart = Date.now();
  const stale = [...(await project.staleChapters())].sort((a, b) => a.order - b.order);
  const total = (await project.listChapters()).length;
  log.info(
    `检查完成：${total} 章中有 ${stale.length} 章没同步或同步后正文改过`,
    `耗时 ${elapsed(scanStart)}${stale.length > 0 ? `｜待同步：${describeNos(stale)}` : ''}`
  );

  if (stale.length === 0) {
    getHost().toast('所有写了正文的章都已同步，细纲与正文对得上。');
    return 0;
  }

  const lanes = Math.min(readConfig().concurrency, stale.length);
  const each = FINALIZE_CALLS;
  // 同步过、之后只改了一部分的章先各问 1 次改动影不影响剧情（features/editJudge.ts）：不影响的只花这 1 次。
  let judged = 0;
  for (const chapter of stale) {
    if (await planEditJudge(project, chapter)) {
      judged++;
    }
  }
  const others = stale.length - judged;
  const calls: CallEstimate = {
    low: judged * JUDGE_CALLS + others * each.low,
    high: judged * (JUDGE_CALLS + each.high) + others * each.high,
    max: judged * (JUDGE_CALLS + each.max) + others * each.max,
  };
  const judgeNote =
    judged > 0
      ? `其中 ${judged} 章同步过、之后只改了一部分，先各问 ${JUDGE_CALLS} 次改动影不影响剧情，不影响就直接标回已同步、不再完整同步。`
      : '';
  const answer = await askCall({
    message: `有 ${stale.length} 章写了正文还没同步（或同步后正文又改过），逐章同步：照正文更新细纲（带人物处境）、认这一章在叙事线上发生了什么、推这一章的故事时间。${judgeNote}${describeCalls(calls)}。现在同步？`,
    actions: ['开始同步'],
    detail:
      `每章 ${each.low}–${each.high} 次（${each.why}）。\n` +
      (judged > 0 ? `先判断改动的章另加 ${JUDGE_CALLS} 次（${describeJudgeCall()}）。\n` : '') +
      (lanes > 1 ? `照正文更新细纲并发 ${lanes} 路；` : '照正文更新细纲逐章串行（并发数为 1）；') +
      '叙事线与故事时间按章号逐章串行（要一章一章往后推）。\n每章的旧版细纲先复制一份进 .novelwarden/.trash/。',
    tasks: ['plotSummary', 'characterCard', 'transcribe'],
    // 定稿认叙事线带几条线、几条伏笔随详细度（`recordThreads`）。
    contextDetail: true,
  });
  if (answer?.action !== '开始同步') {
    log.info('用户取消了同步');
    return 0;
  }

  return withCallChoice(answer.choice, async () => {
    const pool = await createModelPool({ task: 'plotSummary', concurrent: lanes > 1 });
    if (!pool) {
      log.error('没有可用的模型，同步中止');
      return 0;
    }
    log.info(`使用模型 ${pool.label}`, lanes > 1 ? `并发 ${lanes} 路，轮转负载均衡` : '串行');

    let used = 0;
    await runTask(
      '同步章节细纲',
      async ({ signal, report }) => {
        // 先存一个存档点（features/checkpoint.ts）：逐章改细纲与叙事线，整本退得回去。
        await checkpointBefore(project, `同步章节细纲之前（${stale.length} 章）`);
        const startedAt = Date.now();
        // 转写（2026-10-25 起）：几章几步共用一个转写池，第一次用到时才建；那一档一个可用的模型都没有时用定稿那一档。
        const transcribe = poolTranscriber(signal, pool);
        const {
          ok: okCount,
          failed,
          updated,
          unchanged,
          calls: summaryCalls,
        } = await summarizeChapters(project, stale, { pool, lanes, signal, report, transcribe, judge: true });
        used += summaryCalls;
        if (signal.aborted) {
          log.warn(`同步被取消，已更新 ${okCount} 章细纲，叙事线与故事时间一章都没走`);
          await markHalfDone(project, updated);
          return;
        }

        // 第二步：按章号串行（updated 已按章号排好）。
        const partial: number[] = [];
        const results: ThreadsAndTimeOutcome[] = [];
        for (let i = 0; i < updated.length; i++) {
          const { chapter, summary } = updated[i];
          report({ message: `叙事线与故事时间 · 第 ${chapter.order} 章《${chapter.title}》`, current: i, total: updated.length });
          try {
            const rest = await updateThreadsAndTime(project, chapter, {
              threads: pool,
              before: summary.threadsBefore,
              signal,
              transcribe,
            });
            used += rest.calls;
            results.push(rest);
            if (rest.threadsError || rest.timeError || rest.threads?.mergeError) {
              partial.push(chapter.order);
            }
          } catch (err) {
            if (err instanceof CancelledError || signal.aborted) {
              log.warn(`同步被取消，停在第 ${chapter.order} 章的叙事线与故事时间`);
              await markHalfDone(project, updated.slice(i));
              return;
            }
            throw err;
          }
        }

        report({ message: '收尾', current: updated.length, total: updated.length });
        const unchangedNote =
          unchanged.length > 0
            ? `${describeChapterRuns(unchanged.map((u) => u.chapter.order))}判定只改了文字、不影响剧情，标回已同步（没有完整同步）`
            : '';
        const notes = [
          failed.length > 0 ? `第 ${failed.map((f) => f.no).join('、')} 章细纲没更新成` : '',
          partial.length > 0 ? `第 ${partial.join('、')} 章的叙事线或故事时间没更新成（挂了黄 ❗）` : '',
        ].filter(Boolean);
        if (notes.length > 0) {
          log.warn(
            `同步结束：${okCount} 章已同步，${notes.join('；')}`,
            failed.map((f) => `第 ${f.no} 章：${f.reason}`).join('\n')
          );
          getHost().toast(
            `${okCount} 章已同步；${notes.join('；')}；${[unchangedNote, describeSynced(results)].filter(Boolean).join('；')}。可在日志页看原因。`
          );
        } else if (okCount > 0) {
          log.info(`同步结束：${okCount} 章全部同步`, `总耗时 ${elapsed(startedAt)}`);
          getHost().toast(
            updated.length > 0
              ? `已同步 ${okCount} 章：细纲照正文更新；${[unchangedNote, describeSynced(results)].filter(Boolean).join('；')}。`
              : `已同步 ${okCount} 章：${unchangedNote}。`
          );
        }
      },
      { scope: '同步', signal: opts.signal }
    );
    return used;
  });
}

/**
 * 「立即同步」完成提示里叙事线与故事时间那半句，按实际结果说（从前一律说「跟到了这几章」，一条线都没有时也这么说）：
 * 「叙事线：记下 5 个事件，新认出 1 条线、2 条伏笔」，什么都没有就说
 * 「叙事线没有新进展」。没收的记录跟在后面（第 2 条；试跑：单章定稿说了，同步没说）。
 */
export function describeSynced(results: readonly ThreadsAndTimeOutcome[]): string {
  const sum = (f: (r: ThreadsAndTimeOutcome) => number): number => results.reduce((n, r) => n + f(r), 0);
  const events = sum((r) => r.threads?.recorded.length ?? 0);
  const lines = sum((r) => r.threads?.newThreads.length ?? 0);
  const fores = sum((r) => r.threads?.newForeshadowing.length ?? 0);
  const dropped = sum((r) => r.threads?.dropped.length ?? 0);
  const missed = sum((r) => r.threads?.missed ?? 0);
  const found = [lines > 0 ? `${lines} 条线` : '', fores > 0 ? `${fores} 条伏笔` : ''].filter(Boolean).join('、');
  // 故事时间（2026-10-24 重做）：写进时间线的（推不出记了 +? 的也算）、其中正文写明了日子的、推不出的、你定的没改的。
  const timed = results.filter((r) => r.time?.entry && !r.time.authored && r.time.action !== 'kept');
  const dated = timed.filter((r) => r.time?.entry?.dateMark).length;
  const unknown = timed.filter((r) => r.time?.entry?.value.kind === 'unknown').length;
  const timeText =
    timed.length > 0
      ? `故事时间：推了 ${timed.length} 章${[dated > 0 ? `${dated} 章正文写明了日子` : '', unknown > 0 ? `${unknown} 章推不出（按紧接上一章算）` : ''].filter(Boolean).map((s) => `，${s}`).join('')}`
      : '';
  return [
    events > 0 ? `叙事线：记下 ${events} 个事件${found ? `，新认出 ${found}` : ''}` : '叙事线没有新进展',
    timeText,
    missed > 0 ? `计划的 ${missed} 件事正文里没写到（细纲里标了〔未发生〕）` : '',
    dropped > 0 ? `另有 ${dropped} 条叙事线的记录没有收（见日志）` : '',
  ]
    .filter(Boolean)
    .join('；');
}

/**
 * 同步中途停下：细纲已经照正文更新（这几章不再「待定稿」，黄条不会再提醒），叙事线与故事时间还没走到。
 * 挂黄 ❗ 在章节上，说清要重新定稿这一章才补得上（单章定稿成功时 `clearFailures` 会把它清掉）。
 */
async function markHalfDone(project: NovelProject, left: readonly { chapter: Chapter }[]): Promise<void> {
  for (const { chapter } of left) {
    await recordFailure(project, {
      scope: '同步',
      targetKind: 'chapter',
      targetKey: chapter.relPath,
      severity: 'warn',
      op: THREADS_OP,
      message: '同步中途停了：细纲已照正文更新，叙事线与故事时间还没跟上',
      detail: '右键这一章「同步」重新同步一次，叙事线与故事时间就补上了。',
    });
  }
}

/**
 * 并发照正文更新这几章的细纲：`syncSummaries` 与「从已写正文补齐」（features/derive.ts）共用。
 * **不弹框、不开任务**，确认与进度条归调用方。失败的挂在那一章上（第 16 条），按章号排好交回去；
 * 取消的不算失败。更新成了的连同第一步的结果（出场人物）也按章号交回去，同步拿它接着走叙事线与故事时间。
 */
export async function summarizeChapters(
  project: NovelProject,
  stale: readonly Chapter[],
  opts: {
    pool: ModelPool;
    lanes: number;
    signal: AbortSignal;
    report: (p: { message?: string; current?: number; total?: number }) => void;
    /** 转写那一次怎么调（2026-10-25 起）。缺省现建一个，转写那一档没有可用的模型时用 `pool`。 */
    transcribe?: TranscribeCall;
    /**
     * 同步过、之后正文改过的章先问一句改动影不影响剧情（features/editJudge.ts），不影响就标回已同步、不更新细纲。
     * 「立即同步」开，「从已写正文补齐」不开。
     */
    judge?: boolean;
  }
): Promise<{
  ok: number;
  failed: { no: number; reason: string }[];
  updated: { chapter: Chapter; summary: SummaryOutcome }[];
  /** 判定只改了文字、标回已同步的章（没有更新细纲，也不走后两步）。 */
  unchanged: { chapter: Chapter; reason: string }[];
  /** 实际调了几次模型（写的加转写的；没成的也算发出去的那几次）。 */
  calls: number;
}> {
  const { pool, lanes, signal, report } = opts;
  const transcribe = opts.transcribe ?? poolTranscriber(signal, pool);
  let calls = 0;
  const startedAt = Date.now();
  const failed: { no: number; reason: string }[] = [];
  const updated: { chapter: Chapter; summary: SummaryOutcome }[] = [];
  const unchanged: { chapter: Chapter; reason: string }[] = [];
  // 每章判断过一次就记下：换模型重试时不再问第二遍，花掉的那 1 次照记。
  const judgeCalls = new Map<string, number>();
  // 并发下「正在跑哪几章」是变动的，用一个集合维护，报进度时现拼。
  const running = new Set<number>();
  let done = 0;
  let okCount = 0;
  report({ message: '准备中…', current: 0, total: stale.length });

  const describeRunning = (): string =>
    lanes > 1
      ? `已完成 ${done}/${stale.length} · ${running.size} 路进行中（第 ${[...running]
          .sort((a, b) => a - b)
          .join('、')} 章）`
      : '';

  await runPool(
    [...stale],
    lanes,
    (chapter) =>
      pool.run(`第 ${chapter.order} 章`, async (llm): Promise<SummaryOutcome | { unchanged: string } | undefined> => {
        if (opts.judge && !judgeCalls.has(chapter.relPath)) {
          const verdict = await judgeBeforeSync(project, chapter, llm, signal);
          judgeCalls.set(chapter.relPath, verdict?.calls ?? 0);
          if (verdict && !verdict.affects) {
            return { unchanged: verdict.reason };
          }
        }
        return summarizeChapter(project, chapter, llm, signal, pool.primaryBudget, transcribe);
      }),
    {
      signal,
      onStart: (chapter) => {
        running.add(chapter.order);
        report({
          message: lanes > 1 ? describeRunning() : `第 ${chapter.order} 章《${chapter.title}》`,
          current: done,
          total: stale.length,
        });
      },
      onSettled: (result, chapter, _index, finished) => {
        running.delete(chapter.order);
        done = finished;
        calls += judgeCalls.get(chapter.relPath) ?? 0;
        if (result.status === 'fulfilled') {
          okCount++;
          // 空章、没有可用的模型时第一步交回 undefined（已经说过原因），没有可接着走的。
          if (result.value && 'unchanged' in result.value) {
            unchanged.push({ chapter, reason: result.value.unchanged });
          } else if (result.value) {
            calls += result.value.calls;
            updated.push({ chapter, summary: result.value });
          }
        } else {
          const err = result.reason;
          if (!(err instanceof CancelledError || err?.name === 'CancelledError')) {
            // 请求发出去了钱就花了：读不出来的带着写与转写的实数，别的错算写的那 1 次。
            calls += summarizeCallsOf(err);
            const reason = describeError(err);
            failed.push({ no: chapter.order, reason });
            log.error(`第 ${chapter.order} 章《${chapter.title}》失败：${reason}`, err);
            // toast 里只列得下章号，而它五秒就没了。挂到那一行上，
            // 用户第二天回来还能看出是哪几章没更新成。
            void recordFailure(project, {
              scope: '同步',
              targetKind: 'chapter',
              targetKey: chapter.relPath,
              severity: 'error',
              op: 'summarize',
              message: `细纲没能照正文更新：${reason}`,
              detail: '这一章的连续性事实与出场人物不会进入上下文。可右键「同步」单独重试。',
            });
          }
        }
        // 每章一条 info：一次跑几十章，中途出问题时要看得出停在哪。
        const perItem = (Date.now() - startedAt) / done;
        log.info(
          `进度 ${done}/${stale.length}`,
          `刚完成第 ${chapter.order} 章；平均 ${formatDuration(perItem)}/章，` +
            `预计剩余 ${formatDuration(perItem * (stale.length - done))}`
        );
        report({
          message: lanes > 1 ? describeRunning() : `第 ${chapter.order} 章《${chapter.title}》`,
          current: done,
          total: stale.length,
        });
      },
    }
  );
  // 完成顺序是乱的，汇报前按章号排回来——「第 7、3、12 章失败」没法读。
  failed.sort((a, b) => a.no - b.no);
  updated.sort((a, b) => a.chapter.order - b.chapter.order);
  unchanged.sort((a, b) => a.chapter.order - b.chapter.order);
  return { ok: okCount, failed, updated, unchanged, calls };
}

/**
 * 「细纲路径或章节路径」→ 那一章的成品。
 *
 * 定稿读的是**正文**，而作者点过来的路径可能是任意一侧：工程页那一行同时
 * 代表细纲与正文。先按路径直接找，找不到再按文件名里的章号找（细纲号 = 章号）——
 * 后者覆盖「传的是细纲、正文另有其名」这种正常情况。还没有正文时返回
 * undefined，调用方据此说「这一章还没有正文」。
 *
 * 放在这里而不是各调用方各写一份：工程页与命令面板都要问同一个问题，答案分叉了就会出现
 * 「工程页定稿得了、命令面板说找不到」。MCP 的 `sync` 只认章号，不走这里。
 */
export async function chapterForSummary(
  project: NovelProject,
  relPath: string
): Promise<Chapter | undefined> {
  const chapters = await project.listChapters();
  const direct = chapters.find((ch) => ch.relPath === relPath);
  if (direct) {
    return direct;
  }
  // 细纲镜像正文的路径：镜像对得上的那一章最准（同号的正文有两份也认得出），对不上再按号认。
  const mirrored = chapters.find((ch) => project.plotPathForChapter(ch.relPath) === relPath);
  if (mirrored) {
    return mirrored;
  }
  const no = parsePlotFileName(basename(relPath))?.no;
  return no === undefined ? undefined : chapters.find((ch) => ch.order === no);
}

/** `1、2、3…（共 76 章）`——待办列表太长时只列前几个。 */
function describeNos(chapters: Chapter[]): string {
  const head = chapters.slice(0, 12).map((c) => c.order).join('、');
  return chapters.length > 12 ? `${head}…（共 ${chapters.length} 章）` : head;
}

/** {@link updateGlobalSummary} 的结果。 */
export interface GlobalSummaryUpdate {
  calls: number;
  /** 更新之后覆盖到第几章。 */
  through?: number;
  /** 没更新的原因（零调用）。 */
  skipped?: string;
}

/**
 * 增量更新全文大纲：它覆盖到的那一章之后、定稿过的各章细纲写成**新的一段**（带区间头 `## 第 a–b 章`）追加在末尾，**1 次调用**；
 * 已有各段只把最近两段（老文件是旧版那一段）给模型作参考，不改写（全文大纲分段，model/globalSummary.ts）。拆书补齐落后时按轮调
 * （features/derive.ts）。一次最多并 `summaryBatchSize` 章、也受窗口限制，`through` 停在并到的那一章，下一次接着并成下一段。
 * 中间有缺口（重建时那一批没成）的先补缺口，写到下一段之前为止。
 * 不弹框、不开任务；调用失败抛错。单章同步不调它（第 4 条：不偷偷烧 token），落后多了写前简报的切片头里提示一句。
 */
export async function updateGlobalSummary(
  project: NovelProject,
  runner: {
    run<T>(what: string, fn: (llm: LlmProvider) => Promise<T>): Promise<T>;
    readonly primaryBudget: { contextWindow: number; maxOutputTokens: number };
  },
  signal?: AbortSignal
): Promise<GlobalSummaryUpdate> {
  const manifest = await project.readManifest();
  const old = (await project.readGlobalSummary()).trim();
  const doc = parseGlobalSummary(old);
  const reached = globalCoverage(doc, manifest.globalSummaryThrough);
  const covers = globalCovers(doc, manifest.globalSummaryThrough);
  const chapters = (await project.listChapters()).sort((a, b) => a.order - b.order);
  const config = readConfig();
  const maxUnits = Math.max(3, config.summaryBatchSize);
  const units: { no: number; title: string; content: string }[] = [];
  for (const chapter of chapters) {
    const covered = covers(chapter.order);
    // 补缺口的写到下一段之前为止。
    if (units.length >= maxUnits || (covered && units.length > 0)) {
      break;
    }
    if (covered || chapter.wordCount <= 0) {
      continue;
    }
    const plot = await project.finalizedPlotOf(chapter);
    const content = plot ? plotDigest(plot) : '';
    if (!content) {
      // 前面缺着的这一章没定稿：重建时也没收它，后面已经有段了，越过去。
      if (chapter.order < reached) {
        continue;
      }
      // 一章没定稿就停在它前面：全文大纲是按时间顺序的主线，跳过一章就缺一块。
      break;
    }
    units.push({ no: chapter.order, title: chapter.title, content });
  }
  if (units.length === 0) {
    return { calls: 0, skipped: `第 ${reached} 章之后还没有同步过的章` };
  }
  // 参考只给这一段之前的：补缺口时后面那几段写的是之后的事。
  const earlier = doc.segments.filter((s) => s.to < units[0].no);
  const reference = doc.segments.length > 0 ? earlier.slice(-2).map(renderGlobalSegment).join('\n\n') : doc.legacy;
  const since = units[0].no > reached ? reached : Math.max(0, ...earlier.map((s) => s.to));

  const budget = runner.primaryBudget;
  const inputBudget = Math.max(4000, budget.contextWindow - budget.maxOutputTokens - 2000) - estimateTokens(reference);
  const blocks: string[] = [];
  let used = 0;
  let through = since;
  for (const u of units) {
    const block = `【第${u.no}章 ${u.title}】\n${u.content}`;
    const cost = estimateTokens(block);
    if (blocks.length > 0 && used + cost > inputBudget) {
      globalLog.warn('新同步的章太多，这一次只并入前面几章', `并到第 ${through} 章，后面的下一次再并`);
      break;
    }
    blocks.push(block);
    used += cost;
    through = u.no;
  }
  const segment: GlobalSegment = { from: units[0].no, to: through, text: '' };
  const span = rangeLabel(segment);
  const user = reference
    ? `以下是全文大纲里已有的最近几段（截至第 ${since} 章，只作参考，不要改写），以及之后${span}定稿过的逐章细纲。请把这几章写成全文大纲新的一段。\n\n# 已有的段\n\n${reference}\n\n# 新定稿的逐章细纲\n\n${blocks.join('\n\n')}`
    : `以下是${span}定稿过的逐章细纲，请写成全文大纲的第一段（阶段大纲）。\n\n${blocks.join('\n\n')}`;
  const startedAt = Date.now();
  const text = await runner.run('更新全文大纲', (llm) =>
    collectText(
      llm.stream(
        [
          { role: 'system', content: reference ? GLOBAL_SYSTEM : STAGE_SYSTEM },
          { role: 'user', content: user },
        ],
        { maxOutputTokens: budget.maxOutputTokens, temperature: 0.3, timeoutMs: config.requestTimeoutMs, signal }
      )
    )
  );
  segment.text = cleanStageText(text);
  if (!segment.text) {
    throw new Error('模型返回的全文大纲是空的');
  }
  // 接在此刻盘上的后面，不用调用之前读的那一份：等模型的时候作者可能改过前面几段。
  const next = appendGlobalSegment((await project.readGlobalSummary()).trim(), segment);
  const watermark = await coveredThrough(project, chapters, next, manifest.globalSummaryThrough);
  const relPath = await new Workspace(project).writeGlobalSummary(next, watermark);
  if (watermark >= globalCoverage(parseGlobalSummary(next), manifest.globalSummaryThrough)) {
    await clearFailures(project, 'setting', relPath, GAP_OP);
  }
  globalLog.info(`全文大纲已加上一段（${span}），覆盖到第 ${watermark} 章`, `${segment.text.length} 字｜用时 ${elapsed(startedAt)}`);
  return { calls: 1, through: watermark };
}

/**
 * 全文大纲的水位：从头起，定稿过的章都有段盖着的到第几章。中间缺一段就停在缺口前面，后面写好的段照留——水位推过去的话，
 * 增量更新与「从已写正文补齐」都以为没落后，缺的只能整份重建。没定稿过的章不算缺口（两条路都不收它）。
 */
async function coveredThrough(project: NovelProject, chapters: readonly Chapter[], body: string, manifestThrough: number | undefined): Promise<number> {
  const doc = parseGlobalSummary(body);
  const reached = globalCoverage(doc, manifestThrough);
  const covers = globalCovers(doc, manifestThrough);
  const gap = (await collectDigests(project, chapters.filter((c) => c.order < reached && !covers(c.order)))).units[0];
  return gap ? gap.no - 1 : reached;
}

/**
 * 一份定稿过的细纲交给全文大纲的那一段：有内容的小节一节一段。没内容是空串。
 * 连续性事实带着证据原句，与全书主线无关，不给。
 */
function plotDigest(plot: Plot): string {
  return PLOT_SECTION_KEYS.filter((key) => key !== '连续性事实' && plot.sections[key].trim())
    .map((key) => `### ${key}\n${plot.sections[key].trim()}`)
    .join('\n\n');
}

/**
 * 收集定稿过的细纲，交给全文大纲。定稿之后正文又改过的照样收（重建之前已经问过要不要先同步），
 * 从没定稿过的只是计划，不进全文大纲（记进 `missing`）。
 */
async function collectDigests(
  project: NovelProject,
  chapters: Chapter[]
): Promise<{ units: { no: number; title: string; content: string }[]; missing: number[] }> {
  const units: { no: number; title: string; content: string }[] = [];
  const missing: number[] = [];
  for (const chapter of chapters) {
    const plot = await project.plotOfChapter(chapter);
    const content = plot?.sourceHash ? plotDigest(plot) : '';
    if (content) {
      units.push({ no: chapter.order, title: chapter.title, content });
    } else {
      missing.push(chapter.order);
    }
  }
  return { units, missing };
}

/**
 * 重建全文大纲：定稿过的各章细纲按 `summaryBatchSize` 分批，每批压成一段阶段大纲（`STAGE_SYSTEM`），按章号拼成**分段的**全文大纲
 * （区间头 `## 第 a–b 章`，model/globalSummary.ts），覆盖原来那一份。不再把各段合并成一段：书越长合并压得越狠，装配时也没法
 * 按「第 N 章之前」切片（防剧透）。几百章也不会一次把所有细纲塞进窗口；调用次数 = 批数。
 *
 * 有几批没成：成了的照写（花过的调用不白费），没成的那几章留着原来的段（{@link segmentsToKeep}），原来也没有的就缺着、水位停在
 * 缺口前面（{@link coveredThrough}）；作者在区间段之外自己写的小节也照留。哪几章没更新说出来，也挂在全文大纲那一行上（第 16 条）。
 *
 * 作者点「重建」之后别处又改过它：不直接盖，拿最新的给他对比（applyProposed.ts）。
 */
export async function rebuildGlobalSummary(project: NovelProject, run: TaskRunOptions = {}): Promise<void> {
  const chapters = await project.listChapters();
  if (chapters.length === 0) {
    globalLog.warn('还没有章节，无法重建全文大纲');
    getHost().toast('还没有章节。');
    return;
  }

  const stale = await project.staleChapters();
  /** 作者在确认框上挑的；一章定稿过的细纲都没有、没问时是设置。 */
  let choice: CallChoice = {};
  if (stale.length > 0) {
    globalLog.warn(`有 ${stale.length} 章没同步或同步后正文改过`, `待同步：${describeNos(stale)}`);
    const answer = await askCall({
      message: `有 ${stale.length} 章的细纲还没照正文更新（没同步，或同步后正文又改过），直接重建会缺这些章的信息。`,
      actions: ['先同步细纲', '仍然重建'],
      detail: '先同步细纲：同步那一步还会再问一次次数，缺省跟着这里的选择。',
      tasks: ['globalSummaryStage'],
      contextDetail: false,
    });
    if (!answer) {
      globalLog.info('用户取消了重建');
      return;
    }
    globalLog.info(`用户选择「${answer.action}」`);
    choice = answer.choice;
    if (answer.action === '先同步细纲') {
      await withCallChoice(choice, () => syncSummaries(project, run));
    }
  } else {
    // 都定稿过也先报次数（第 4 条）。一章都收不到时不问，下面照常说清。
    const { units } = await collectDigests(project, chapters);
    if (units.length > 0) {
      const batches = Math.ceil(units.length / Math.max(3, readConfig().summaryBatchSize));
      const answer = await askCall({
        message: `重建全文大纲：${units.length} 章同步过的细纲分 ${batches} 批，每批写成一段（带章号区间），覆盖现在的全文大纲。${describeCalls({ low: batches, high: batches, max: batches })}。`,
        actions: ['重建'],
        tasks: ['globalSummaryStage'],
        contextDetail: false,
      });
      if (answer?.action !== '重建') {
        globalLog.info('用户取消了重建');
        return;
      }
      choice = answer.choice;
    }
  }

  return withCallChoice(choice, async () => {
    const config = readConfig();
    /** 作者答应盖掉的是这一版。 */
    const agreed = (await readTextIfExists(project.globalSummaryPath)) ?? '';
    const { units, missing } = await collectDigests(project, chapters);
    if (units.length === 0) {
      globalLog.error('没有任何同步过的章，重建中止');
      getHost().toast('还没有任何一章同步过：先同步（工程页黄条上的「立即同步」，或章节右键「同步」）。');
      return;
    }
    if (missing.length > 0) {
      // 「不静默截断」：少了哪几章必须说出来，否则全文大纲凭空缺一块。
      globalLog.warn(
        `${missing.length} 章没同步过，不会进入全文大纲`,
        `缺失章：${missing.slice(0, 20).join('、')}${missing.length > 20 ? `…（共 ${missing.length} 章）` : ''}`
      );
    }

    const batches = chunk(units, Math.max(3, config.summaryBatchSize));
    const lanes = Math.min(config.concurrency, batches.length);
    const stagePool = await createModelPool({ task: 'globalSummaryStage', concurrent: lanes > 1 });
    if (!stagePool) {
      globalLog.error('没有可用的模型，重建中止');
      return;
    }
    globalLog.info(
      `准备重建：${units.length} 章细纲分 ${batches.length} 批`,
      `分批汇总 ${stagePool.label}｜每批 ${Math.max(3, config.summaryBatchSize)} 章｜` + (lanes > 1 ? `并发 ${lanes} 路` : '串行')
    );

    await runTask(
      '重建全文大纲',
      async ({ signal, report }) => {
        const startedAt = Date.now();
        const options: StreamOptions = {
          maxOutputTokens: stagePool.primaryBudget.maxOutputTokens,
          temperature: 0.3,
          timeoutMs: config.requestTimeoutMs,
          signal,
        };
        const steps = batches.length;

        // 各批彼此独立，按配置并发；runPool 的结果按 index 对齐，段的先后不会因完成顺序而乱。
        let mapped = 0;
        const rangeOf = (batch: typeof batches[number]): GlobalSegment => ({ from: batch[0].no, to: batch[batch.length - 1].no, text: '' });

        const results = await runPool(
          batches,
          lanes,
          async (batch) => {
            const segment = rangeOf(batch);
            const range = rangeLabel(segment);
            const joined = batch.map((u) => `【第${u.no}章 ${u.title}】\n${u.content}`).join('\n\n');
            const each = Date.now();
            globalLog.debug(`汇总 ${range}`, `${batch.length} 章细纲，约 ${estimateTokens(joined)} token`);
            const text = await stagePool.run(range, (llm) =>
              collectText(
                llm.stream(
                  [
                    { role: 'system', content: STAGE_SYSTEM },
                    { role: 'user', content: `以下是${range}定稿过的逐章细纲，请写成这一段的阶段大纲（只写主线进展）。\n\n${joined}` },
                  ],
                  options
                )
              )
            );
            segment.text = cleanStageText(text);
            if (!segment.text) {
              throw new Error('模型返回的是空的');
            }
            globalLog.info(`阶段摘要完成（${range}）`, `产出 ${segment.text.length} 字，用时 ${elapsed(each)}`);
            return segment;
          },
          {
            signal,
            onStart: (batch) => report({ message: `汇总 ${rangeLabel(rangeOf(batch))}`, current: mapped, total: steps }),
            onSettled: (_result, _batch, _index, finished) => {
              mapped = finished;
              report({ current: mapped, total: steps });
            },
          }
        );

        if (signal.aborted) {
          globalLog.warn(`重建被取消，已汇总 ${mapped}/${batches.length} 批，全文大纲未改动`);
          return;
        }

        const segments: GlobalSegment[] = [];
        const lost: GlobalSegment[] = [];
        const reasons: string[] = [];
        for (const [i, r] of results.entries()) {
          if (r.status === 'fulfilled') {
            segments.push(r.value);
          } else {
            const range = rangeOf(batches[i]);
            lost.push(range);
            reasons.push(`${rangeLabel(range)}：${describeError(r.reason)}`);
          }
        }
        const { globalSummaryThrough } = await project.readManifest();
        const relPath = project.relPath(project.globalSummaryPath);
        /** 作者在区间段之外自己写的小节：只在拼着留旧段的时候带上（全成了是作者答应过的整份换掉）。 */
        let own = '';
        /** 没成的那几章：原来的段照留着的、一段都没有缺着的。 */
        let keptNos: number[] = [];
        let gapNos: number[] = [];
        if (lost.length > 0) {
          // 「不静默截断」：哪几章没成、是留着旧的还是缺着，必须说出来（缺的那几章写前简报会用前情梗概带补上）。
          const old = parseGlobalSummary(await project.readGlobalSummary());
          const kept = segmentsToKeep(old, globalSummaryThrough, lost);
          const where = lost.map(rangeLabel).join('、');
          if (segments.length === 0 || !kept) {
            const why = segments.length === 0 ? '每一批都没汇总成' : `${where}没汇总成，原来那份又没有按章号分段，没法只换别的几章`;
            globalLog.error(`${why}，全文大纲没有改动`, reasons.join('\n'));
            await recordFailure(project, {
              scope: '全文大纲',
              targetKind: 'setting',
              targetKey: relPath,
              severity: 'error',
              op: REBUILD_OP,
              message: `重建没成：${why}，全文大纲没有改动`,
              detail: reasons.join('\n'),
            });
            getHost().toast(`${why}，全文大纲没有改动，详见日志页。`, 'error');
            return;
          }
          const covers = globalCovers({ segments: kept, legacy: '' }, undefined);
          const nos = units.map((u) => u.no).filter((no) => lost.some((l) => l.from <= no && no <= l.to));
          keptNos = nos.filter(covers);
          gapNos = nos.filter((no) => !covers(no));
          own = legacyThrough(old, globalSummaryThrough) === 0 ? old.legacy : '';
          segments.push(...kept);
          segments.sort((a, b) => a.from - b.from || a.to - b.to);
        }

        const finalText = [own, ...segments.map(renderGlobalSegment)].filter(Boolean).join('\n\n');
        const through = await coveredThrough(project, chapters, finalText, globalSummaryThrough);
        const ws = new Workspace(project);
        if ((await readTextIfExists(project.globalSummaryPath)) === undefined) {
          await ws.writeGlobalSummary(finalText, through);
        } else {
          const verdict = await applyProposed(
            project,
            { relPath, name: '全文大纲', question: '等模型的时候全文大纲被改过。用重建的这一份换掉它？' },
            ws.globalSummaryText(finalText, through),
            { over: agreed, signal }
          );
          if (verdict !== 'apply') {
            globalLog.info('没采纳重建的全文大纲，没有改动', verdict === 'discard' ? '作者放弃' : '作者取消');
            return;
          }
          await ws.markGlobalSummary(through);
        }
        report({ message: '完成', current: steps, total: steps });
        globalLog.info(
          `全文大纲已重建：${segments.length} 段，覆盖至第 ${through} 章`,
          `${relPath}｜${finalText.length} 字（约 ${estimateTokens(finalText)} token）｜总耗时 ${elapsed(startedAt)}`
        );

        const keptNote = keptNos.length > 0 ? `${describeChapterRuns(keptNos, Infinity)}没汇总成，照留原来写的` : '';
        const gapNote = gapNos.length > 0 ? `缺${describeChapterRuns(gapNos, Infinity)}，可以用「从已写正文补齐」只补这几章` : '';
        for (const [op, message] of [[REBUILD_OP, keptNote], [GAP_OP, gapNote]] as const) {
          if (message) {
            await recordFailure(project, {
              scope: '全文大纲',
              targetKind: 'setting',
              targetKey: relPath,
              severity: 'warn',
              op,
              message: `全文大纲${message}`,
              detail: reasons.join('\n'),
            });
          } else {
            await clearFailures(project, 'setting', relPath, op);
          }
        }
        if (lost.length > 0) {
          const note = [keptNote, gapNote].filter(Boolean).join('；');
          globalLog.error(`${lost.length} 批汇总失败：${note}`, reasons.join('\n'));
          getHost().toast(`全文大纲只重建了一部分：${note}。详见日志页。`, 'error');
        } else {
          getHost().toast(`全文大纲已重建：${segments.length} 段，覆盖至第 ${through} 章（约 ${estimateTokens(finalText)} token）。`);
        }
        await getHost().openFile(project.relPath(project.globalSummaryPath));
      },
      { scope: '全文大纲', signal: run.signal }
    );
  });
}

// ---------------------------------------------------------------- 解析

/**
 * 从模型返回中解析出定稿后的七节。
 *
 * 两层，解析不出来就什么都不收：
 *
 * 1. **JSON**（模型自己给的、老会话）。字段缺失、类型不对、数组/字符串混用
 *    都逐字段兜住，不整体作废；多出来的尾逗号自己去掉再解析一次。
 * 2. **Markdown 小节**。2026-10-25 起提示词就要模型按小标题写、由转写模型照抄成 JSON（`readSummary`）；
 *    转写没成时按这一层读原文。
 *
 * 从前还有第三层「全文塞进梗概」。那时写坏的是一份单独的摘要；现在定稿写回的就是这一章的
 * 细纲，全文塞进梗概等于拿一段没解析开的 JSON 换掉作者的计划，还记上 `sourceHash` 让这一章
 * 看起来已经定稿。所以两层都不中就返回空的七节，由 {@link summarizeChapter} 报失败、细纲不动。
 *
 * `cast` 只在 JSON 路径上有结构化来源；其余路径从「出场人物」小节的文本反解。
 */
export function parseSummaryResponse(raw: string): SummaryData {
  const cleaned = stripCodeFence(raw);

  const fromJson = parseSummaryJson(cleaned);
  if (fromJson) {
    return fromJson;
  }

  const sections = parseSummarySections(cleaned);
  return {
    sections,
    cast: castFromText(sections.出场人物),
    lore: parseLoreLines(pickSections(cleaned, [PLOT_LORE_KEY])[PLOT_LORE_KEY]),
  };
}

/**
 * JSON 路径。返回 undefined 表示「这不是我们要的 JSON」，由调用方降级。
 *
 * 判据是**梗概或关键事件至少有一个非空**：模型有时会吐出一个语法合法但
 * 完全不相干的 JSON（比如把正文包成 `{"text": "..."}`），那种东西认下来
 * 会得到一份空细纲并且不再降级，比解析失败更糟。
 */
function parseSummaryJson(text: string): SummaryData | undefined {
  const jsonText = extractJsonObject(text);
  if (!jsonText) {
    return undefined;
  }
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    try {
      data = JSON.parse(stripTrailingCommas(jsonText));
    } catch {
      return undefined;
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return undefined;
  }
  const obj = data as Record<string, unknown>;

  const sections = emptyPlotSections();
  for (const key of PLOT_SECTION_KEYS) {
    sections[key] = toSectionText(obj[key]);
  }
  if (!sections.梗概.trim() && !sections.关键事件.trim()) {
    return undefined;
  }

  const cast = parseCastField(obj.出场人物 ?? obj.cast);
  // 「出场人物」小节是给人看的，从结构化 cast 渲染回来，保证两者一致。
  // 模型如果把这一节写成了别的文本，以 cast 为准——它才是后续功能吃的那份。
  if (cast.length > 0) {
    sections.出场人物 = cast.map(renderCastEntry).join('、');
  }
  return { sections, cast, lore: loreLinesFromJson(obj[PLOT_LORE_KEY] ?? obj.settings) };
}

/**
 * `出场人物` 字段 → 结构化清单。模型的写法五花八门，都收：
 * - `["林昭", "沈氏"]`
 * - `[{ "name": "林昭", "aliases": ["阿昭"] }]`
 * - `"林昭、沈氏"`
 */
function parseCastField(v: unknown): SummaryCast[] {
  const out: SummaryCast[] = [];
  // 正式名是「主角」「反派」这类剧作称谓的换成真名、换不出来的丢掉（model/castParse.ts）。
  const push = (entry: SummaryCast | undefined) => pushCast(out, entry);

  if (typeof v === 'string') {
    return castFromText(v);
  }
  if (!Array.isArray(v)) {
    return out;
  }
  for (const item of v) {
    if (typeof item === 'string') {
      push(parseCastEntry(item));
      continue;
    }
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name) {
      continue;
    }
    const aliases = Array.isArray(obj.aliases)
      ? obj.aliases.filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean)
      : typeof obj.aliases === 'string'
        ? obj.aliases.split(/[、,，/]/).map((a) => a.trim()).filter(Boolean)
        : [];
    // 泛称在这里就挡住，不落进细纲 frontmatter：`姐姐`/`她`/`少女` 是好几个
    // 角色的共同称呼，而 cast 的别名是 model/identity.ts 判断「谁是谁」的依据。
    push({ name, aliases: sanitizeAliases(aliases, name) });
  }
  return out;
}

/**
 * JSON 里的小节值：字符串直接用，数组渲染成无序列表（关键事件常是数组）。
 *
 * 剥围栏与抠 JSON 对象在 [parse.ts](parse.ts)（`stripCodeFence` / `extractJsonObject`）：
 * 模型输出的容错解析在这个项目里就这一套，定稿、细纲、角色卡吃的是同一批坏习惯
 * （该给字符串给了数组、该给数组给了顿号分隔的一行）。各写一份必然慢慢跑偏。
 */
export function toSectionText(v: unknown): string {
  if (typeof v === 'string') {
    return v.trim();
  }
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        if (typeof item === 'string') {
          return item.trim();
        }
        // `[{ "事件": "..." }]` 这种也别丢，取第一个字符串值。
        if (typeof item === 'object' && item !== null) {
          const first = Object.values(item as Record<string, unknown>).find((x) => typeof x === 'string');
          return typeof first === 'string' ? first.trim() : '';
        }
        return '';
      })
      .filter(Boolean)
      .map((line) => (/^[-*·]/.test(line) ? line : `- ${line}`))
      .join('\n');
  }
  if (typeof v === 'number' || typeof v === 'boolean') {
    return String(v);
  }
  return '';
}

/** 从 Markdown 抽出七个固定小节（PLOT_SECTION_KEYS）。允许模型多写、少写，缺的留空。 */
function parseSummarySections(cleaned: string): PlotSections {
  const picked = pickSections<PlotSectionKey>(cleaned, PLOT_SECTION_KEYS);
  const sections = { ...emptyPlotSections(), ...picked };

  // 模型偶尔不带 `##`，改用 `梗概：xxx` 的行内写法，这里兜底一次。
  if (!sections.梗概.trim() && !sections.关键事件.trim()) {
    for (const key of PLOT_SECTION_KEYS) {
      const re = new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?${key}(?:\\*\\*)?\\s*[:：]\\s*(.+)$`, 'm');
      const m = re.exec(cleaned);
      if (m) {
        sections[key] = m[1].trim();
      }
    }
  }
  return sections;
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}
