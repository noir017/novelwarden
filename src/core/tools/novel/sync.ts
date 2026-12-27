/**
 * `sync` —— 同步一章：照正文反向更新那一章细纲的事实（状态变更、连续性事实、设定），再把这一章在叙事线上发生的事件
 * 与故事时间记进细纲。跑的是工程页「同步」背后的同一个函数（`features/finalize.ts`），这是 MCP 里**唯一调模型**的工具
 * （MCP 领域抽象设计稿第 1、5 节）。
 *
 * ## 为什么只给单章、只认整数章号
 *
 * 一章约 3–4 次调用、一两分钟；批量同步一次几十章，客户端早超时断开了。批量同步、重建全文大纲、建卡、设定整合
 * 只在工程页做，作者看着确认框决定（设计稿 9.2 第 12 条）。参数只有 `chapter`：同步改的是「第 N 章」这一个对象，
 * 用不着路径；同号多份正文时章号点不准，那就报歧义，请作者在工程页处理，不替他挑一份。
 *
 * ## 哪些情况不调模型
 *
 * 没有正文、同号多份、正文为空、没配模型分开报错，各给一句能照着改的话；已同步且正文之后没改过的章直接说明、
 * 不再重算——agent 超时重连后重复调用很常见，重跑一遍白烧 3–4 次（第 4 条：不偷偷烧 token）。不提供强制重算的参数，
 * 要重算由作者在工程页点「重新同步」。
 *
 * ## 未改剧情（`plotUnchanged`）
 *
 * 作者说过「只改了文字、没改剧情」时，agent 带上 `plotUnchanged: true`：不调模型，细纲照旧，只把同步指纹刷成正文
 * 现在的样子（`Workspace.markPlotUnchanged`，与工程页右键「标为未改剧情」同一个函数）。细纲改之前存一版，改动账
 * 列在结果末尾、可撤销（第 25 条）。只对同步过的章；没同步过的细纲还是计划，标了等于伪造同步，直接拒。
 *
 * ## 标为已同步（`markSynced`）
 *
 * 外部 agent 不用内置模型同步时：先照正文用 `write` / `edit` 改完 `plot:N` 的同步小节（状态变更、设定、叙事线、故事时间；
 * 连续性事实是档案区，只由带模型的同步生成，agent 写不进去），再带 `markSynced: true`——不调模型，只落同步指纹（`Workspace.markSynced`），从没同步过的新章
 * 也行：细纲已经由 agent 照正文整理过，不再是计划。细纲改之前存一版、可撤销；同步那几步挂着的失败记录照定稿成功
 * 时一样清掉。与 `plotUnchanged` 互斥，两个都带直接拒（一个说细纲照旧，一个说细纲刚改过）。
 *
 * ## 核准的是哪一版（`expectedTextHash`）
 *
 * 上面两个标记都是「有人看过这一版正文、说它不用重算」。看完到标上之间正文可能又变了，标下去就是给没人看过的字盖章。所以可以
 * 带上看过的那一版的正文指纹（`read` 首行给的）：对不上就拒，什么都不写。校验在网关落指纹的那一刻做（`Workspace.stampSynced`，
 * 与落的指纹出自同一次读）；这里先看一眼磁盘，好让「已同步、不用标」那条路也核对到。对不上只报告，**不改走调模型的同步**；
 * 不带标记却给了它直接拒——带模型的同步照此刻的正文算，悄悄忽略会让调用方以为核对过。
 *
 * ## 第 4 条落在哪
 *
 * 这条路上没有 `askCall` 确认框（只有工程页右键与批量同步才弹），预计次数写在 {@link syncTool.intent} 的 `detail` 里，
 * 对话页工具条上看得见；实际次数照报照记。断链取消：MCP 的 signal → 生成位的 `lease.abort` → `ctx.signal` →
 * 内层长任务（`finalizeChapterInTask`），已经落盘的部分由 `controller/mcp.ts` 的改动账列出、可撤销。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { bool, int, objectSchema, str } from '../schema';
import { chapterArg } from './naming';
import { describeFinalizeResult, finalizeChapterInTask, isUnchanged } from '../../features/finalize';
import { FINALIZE_CALLS, describeCalls } from '../../model/pipeline';
import { freshnessOf } from '../../model/syncFresh';
import type { Chapter } from '../../model/types';
import { Workspace, WsConflictError } from '../../workspace';
import { hash } from '../../model/fs';
import { TEXT_HASH_RE } from '../../model/ledgerFile';
import { CancelledError } from '../../llm/provider';
import { describeError } from '../../runtime/logger';
import { clearFailures } from '../../runtime/errorLog';
import { THREADS_OP } from '../../features/threads';
import { TIME_OP } from '../../features/storyTime';
import { loadTargetIndex } from './locator';

const CHAPTER_ISSUE = 'chapter 要是 ≥ 1 的整数章号（细纲号 = 章号）。';
const BOTH_ISSUE =
  'markSynced 与 plotUnchanged 只能带一个：细纲照正文改过了用 markSynced，只改了文字、细纲照旧用 plotUnchanged。';

/** 拿锁之前就能判的参数问题（零 I/O）。 */
function argIssue(args: Record<string, unknown>): string | undefined {
  if (chapterArg(args.chapter) === undefined) {
    return CHAPTER_ISSUE;
  }
  if (args.markSynced === true && args.plotUnchanged === true) {
    return BOTH_ISSUE;
  }
  const expected = args.expectedTextHash;
  if (expected === undefined || expected === null) {
    return undefined;
  }
  if (args.markSynced !== true && args.plotUnchanged !== true) {
    return (
      'expectedTextHash 只配 plotUnchanged / markSynced 用：它核对的是「不调模型、直接标」的那一版正文。' +
      '带模型的同步照此刻的正文算，要正常同步就去掉它。没有同步，也没有调用模型。'
    );
  }
  return typeof expected === 'string' && TEXT_HASH_RE.test(expected.trim()) ? undefined : 'expectedTextHash 是 read 正文时首行给的 16 位正文指纹。';
}

/** 核准的那一版正文指纹；没带是 undefined（写法不对的 {@link argIssue} 已经拒了）。 */
function expectedOf(args: Record<string, unknown>): string | undefined {
  return typeof args.expectedTextHash === 'string' ? args.expectedTextHash.trim() : undefined;
}

/** 预计调用次数（不带缘由那一长句：工具条上一行放不下，缘由在工程页确认框里）。 */
const CALLS = describeCalls({ low: FINALIZE_CALLS.low, high: FINALIZE_CALLS.high, max: FINALIZE_CALLS.max });

const SYNC_DESCRIPTION =
  '同步第 N 章：照正文反向更新这一章细纲（状态变更、连续性事实、设定；计划区的时间地点、关键事件、看点原样保留，梗概没明显偏离不动），再把这一章在叙事线上发生的事件（带原文证据，' +
  '正文里新长出来的线与伏笔也认出来）和故事时间记进细纲。这是唯一调模型的工具：一章约 3–4 次调用、一两分钟，一次只同步一章；' +
  '同步过、之后只改了一部分的章先花 1 次判断改动影不影响剧情，不影响就不再完整同步；' +
  '待同步的章很多时请作者在工程页批量同步。没有正文的章同步不了；已同步、正文之后没改过的章直接跳过、不调模型（要重算请作者在工程页点）。' +
  '正文写完或改完后调；同步之后用 check 看全书有没有未建卡的人物、还没有条目的设定，需要的自己用 write 补。' +
  '作者说过这一章同步之后只改了文字、没改剧情（或改动明显只是措辞、错字）时带 plotUnchanged: true：不调模型，' +
  '细纲照旧，只把这一章标回已同步；拿不准就不要带，正常同步。' +
  '不用这里的模型同步时，先照正文用 write / edit 改完 plot:N 的状态变更、设定、叙事线与故事时间（连续性事实只由这里的同步生成），' +
  '再带 markSynced: true：不调模型，直接把这一章标为已同步（从没同步过的新章也行）；与 plotUnchanged 只能带一个。' +
  '带这两个标记时可以再给 expectedTextHash（你核对过的那一版的正文指纹）：正文已经不是那一版就拒，不落指纹、也不改走调模型的同步。' +
  '客户端等不到结果断开即取消，已经落盘的部分保留，改动清单附在结果末尾。';

export const syncTool: ToolDef = {
  name: 'sync',
  costly: true,
  mutating: true,

  intent(args): ToolIntent {
    const no = chapterArg(args.chapter);
    if (args.markSynced === true) {
      return {
        gate: 'mutating',
        title: no === undefined ? '标为已同步' : `把第 ${no} 章标为已同步`,
        detail: '标为已同步（不调用模型）：细纲已由 agent 照正文改好，只给这一章落同步指纹。',
      };
    }
    if (args.plotUnchanged === true) {
      return {
        gate: 'mutating',
        title: no === undefined ? '标为未改剧情' : `把第 ${no} 章标为未改剧情`,
        detail: '标为未改剧情（不调用模型）：细纲照旧，只把同步指纹刷成正文现在的样子。',
      };
    }
    return {
      gate: 'mutating',
      title: no === undefined ? '同步一章' : `同步第 ${no} 章`,
      // 第 4 条：这条路上没有确认框，预计次数写在对话页工具条上。
      detail:
        `照正文更新${no === undefined ? '这一章' : `第 ${no} 章`}的细纲（状态变更、连续性事实、设定）、叙事线事件与故事时间；${CALLS}。` +
        '同步过、之后只改了一部分的章先判断 1 次改动影不影响剧情，不影响就只花这 1 次；已同步（含只有微改）就不调模型。',
    };
  },

  description: SYNC_DESCRIPTION,
  parameters: objectSchema(
    {
      chapter: int('要同步的章号（细纲号 = 章号），≥ 1 的整数。'),
      plotUnchanged: bool('true = 作者确认这一章同步之后只改了文字、没改剧情：不调模型，只标回已同步。缺省 false。'),
      markSynced: bool(
        'true = 外部 agent 已照正文直接更新完本章细纲（状态变更、设定、叙事线、故事时间；连续性事实不动），不调模型，' +
          '直接落同步指纹标为已同步（含从未同步过的新章）。缺省 false。'
      ),
      expectedTextHash: str(
        '只配 plotUnchanged / markSynced：你核对过的那一版正文的指纹（read 正文时首行给的 16 位正文指纹）。落同步指纹前比对，对不上就拒。'
      ),
    },
    ['chapter']
  ),

  // 零 I/O：MCP 执行端拿锁之前就调，参数不对的调用不占生成位、不挂工具条。
  check(args) {
    return argIssue(args);
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const issue = argIssue(args);
    const no = chapterArg(args.chapter);
    if (issue !== undefined || no === undefined) {
      return { text: '', error: issue ?? CHAPTER_ISSUE };
    }
    const index = await loadTargetIndex(ctx.project);
    const same = index.chapters.filter((c) => c.order === no);
    if (same.length === 0) {
      const plot = ctx.project.plotFor(no, index.plots, index.chapters);
      return {
        text: '',
        error: plot
          ? `第 ${no} 章还没有正文（只有细纲 plot:${no}），没有可同步的东西：同步是照正文改细纲。先用 write 写 chapter:${no}。`
          : `第 ${no} 章既没有正文也没有细纲（catalog 看章节表）。`,
      };
    }
    if (same.length > 1) {
      // 设计稿 3.3：歧义不猜。sync 只认章号，没法用路径点名，只能请作者先处理重号。
      return {
        text: '',
        error: `第 ${no} 章有 ${same.length} 份正文：${same.map((c) => c.relPath).join('、')}。同步认不准是哪一份，请作者在工程页处理重号后再同步。`,
      };
    }
    const chapter = same[0];
    // 与 summarizeChapter 同一判据（trim 之后为空）；在这里先判，免得与「没配模型」混成一句。
    if (!(await ctx.project.readChapterText(chapter)).trim()) {
      return { text: '', error: `第 ${no} 章正文是空的，没有可同步的东西。先用 write 写 chapter:${no} 再同步。` };
    }
    if (args.markSynced === true || args.plotUnchanged === true) {
      const expected = expectedOf(args);
      const mark = args.markSynced === true ? markSynced : markUnchanged;
      if (expected === undefined) {
        return mark(ctx, no, chapter);
      }
      try {
        const now = hash(await ctx.project.readChapterRaw(chapter));
        if (now !== expected) {
          return { text: '', error: textMoved(no, expected, now) };
        }
        // 章节列表是缓存的，编辑器外面刚改过时会慢一步：用刚核对过的指纹判「已同步、不用标」。
        return await mark(ctx, no, { ...chapter, contentHash: now }, expected);
      } catch (err) {
        if (err instanceof WsConflictError) {
          return { text: '', error: textMoved(no, expected, err.diskHash) };
        }
        throw err;
      }
    }
    if (await ctx.project.finalizedPlotOf(chapter)) {
      // 微改只在正文与同步那一版不同时才会算出来（`NovelProject.markMinorEdits`）。
      const minor = chapter.minorChars !== undefined;
      return {
        text: minor
          ? `第 ${no} 章已同步，之后正文只有微改（${chapter.minorChars} 字，没碰到人名与设定），按已同步算，这一次没有调用模型。要重算请作者在工程页点「同步」。`
          : `第 ${no} 章已同步，正文之后没改过，这一次没有调用模型。要重算请作者在工程页点「重新同步」。`,
        display: { title: `sync 第 ${no} 章`, detail: '已同步，未调模型' },
      };
    }

    try {
      const outcome = await finalizeChapterInTask(ctx.project, chapter, { signal: ctx.signal });
      if (!outcome) {
        return {
          text: '',
          error: ctx.signal.aborted
            ? cancelled(no)
            : '没有可用的模型：请作者在 Novelwarden 设置页配好模型后再同步。不要重试。',
        };
      }
      ctx.usage.record(outcome.calls);
      if (outcome.calls > 0) {
        ctx.report(`同步第 ${no} 章：调用模型 ${outcome.calls} 次`);
      }
      if (isUnchanged(outcome)) {
        return {
          text: describeFinalizeResult(no, outcome),
          display: { title: `sync 第 ${no} 章`, detail: `判定未改剧情，${outcome.calls} 次调用` },
        };
      }
      return {
        text:
          `${describeFinalizeResult(no, outcome)}\n` +
          '接下来：check() 看全书有没有未建卡的人物、细纲点名还没有条目的设定；需要的自己用 write 补 character:名、lore:名、thread:名。',
        display: { title: `sync 第 ${no} 章`, detail: `${outcome.calls} 次调用` },
      };
    } catch (err) {
      if (err instanceof CancelledError || (err as Error)?.name === 'CancelledError' || ctx.signal.aborted) {
        return { text: '', error: cancelled(no) };
      }
      // 更新细纲那一步失败时失败已经挂在章节上、细纲一个字没动（features/finalize.ts 文件头）。
      return { text: '', error: `同步第 ${no} 章失败：${describeError(err)}` };
    }
  },
};

function cancelled(no: number): string {
  return `第 ${no} 章的同步已取消（调用断开或作者停止）。已经落盘的部分见结果末尾的改动清单。`;
}

function textMoved(no: number, expected: string, now: string): string {
  return (
    `第 ${no} 章的正文已经不是 ${expected} 那一版（现在是 ${now}）：没有落同步指纹，也没有调用模型。` +
    `先 read chapter:${no} 核对之后改了什么，确认了再带新的指纹来标。`
  );
}

/** `plotUnchanged: true`：不调模型，标回已同步。 */
async function markUnchanged(ctx: ToolContext, no: number, chapter: Chapter, expectedTextHash?: string): Promise<ToolResult> {
  const plot = await ctx.project.plotOfChapter(chapter);
  const freshness = freshnessOf(plot?.sourceHash, chapter);
  if (freshness === 'none') {
    return {
      text: '',
      error: `第 ${no} 章还没同步过：细纲还是写之前的计划，不能标为未改剧情。先不带 plotUnchanged 同步一次。`,
    };
  }
  if (freshness === 'fresh') {
    return {
      text: `第 ${no} 章已同步，正文之后没改过，不用标。没有调用模型。`,
      display: { title: `sync 第 ${no} 章`, detail: '已同步，未调模型' },
    };
  }
  const rel = await new Workspace(ctx.project).markPlotUnchanged(chapter, { expectedTextHash });
  if (!rel) {
    return { text: '', error: `第 ${no} 章没能标为未改剧情（细纲或正文读不出），请作者在工程页处理。` };
  }
  return {
    text:
      `第 ${no} 章标为未改剧情：没有调用模型，细纲 ${rel} 的内容照旧，只把同步指纹刷成正文现在的样子，按已同步算。` +
      '如果这一章其实改了剧情，撤销这一步再正常同步。',
    display: { title: `sync 第 ${no} 章`, detail: '标为未改剧情，未调模型' },
  };
}

/** `markSynced: true`：agent 已照正文改好细纲，不调模型，落同步指纹（含从没同步过的新章）。 */
async function markSynced(ctx: ToolContext, no: number, chapter: Chapter, expectedTextHash?: string): Promise<ToolResult> {
  const plot = await ctx.project.plotOfChapter(chapter);
  if (!plot) {
    return {
      text: '',
      error:
        `第 ${no} 章还没有细纲，没有可标的东西。先用 write target=plot:${no} 照正文写好细纲` +
        '（状态变更、设定、叙事线、故事时间），再带 markSynced 标为已同步。',
    };
  }
  if (freshnessOf(plot.sourceHash, chapter) === 'fresh') {
    return {
      text: `第 ${no} 章已同步，正文之后没改过，不用标。没有调用模型。`,
      display: { title: `sync 第 ${no} 章`, detail: '已同步，未调模型' },
    };
  }
  const rel = await new Workspace(ctx.project).markSynced(chapter, { expectedTextHash });
  if (!rel) {
    return { text: '', error: `第 ${no} 章没能标为已同步（细纲或正文读不出），请作者在工程页处理。` };
  }
  // 与定稿成功时一样收掉同步那几步挂着的旧 ❗：更新细纲（summarize.ts）、写正文失败记录（同上）、叙事线
  // （finalizeSteps.ts）、故事时间（storyTime.ts）——agent 说这几样都照正文改好了。
  await clearFailures(ctx.project, 'chapter', chapter.relPath, 'summarize');
  await clearFailures(ctx.project, 'plot', rel, 'manuscript');
  await clearFailures(ctx.project, 'chapter', chapter.relPath, THREADS_OP);
  await clearFailures(ctx.project, 'chapter', chapter.relPath, TIME_OP);
  return {
    text:
      `第 ${no} 章标为已同步：没有调用模型，细纲 ${rel} 按你写的内容算数，同步指纹刷成正文现在的样子。` +
      '如果细纲其实还没照正文改完，撤销这一步，改完再标，或不带 markSynced 正常同步。',
    display: { title: `sync 第 ${no} 章`, detail: '标为已同步，未调模型' },
  };
}
