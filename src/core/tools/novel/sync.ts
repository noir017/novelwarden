/**
 * `sync` —— 同步一章：照正文反向更新那一章细纲的事实（状态变更、连续性事实、设定），再把这一章在叙事线上发生的事件
 * 与故事时间记进细纲。跑的是工程页「同步」背后的同一个函数（`features/finalize.ts`），这是 MCP 里**唯一调模型**的工具
 * （MCP 领域抽象设计稿第 1、5 节）。
 *
 * ## 为什么只给单章、只认整数章号
 *
 * 一章约 6–8 次调用、一两分钟；批量同步一次几十章，客户端早超时断开了。批量同步、重建全文大纲、建卡、设定整合
 * 只在工程页做，作者看着确认框决定（设计稿 9.2 第 12 条）。参数只有 `chapter`：同步改的是「第 N 章」这一个对象，
 * 用不着路径；同号多份正文时章号点不准，那就报歧义，请作者在工程页处理，不替他挑一份。
 *
 * ## 哪些情况不调模型
 *
 * 没有正文、同号多份、正文为空、没配模型分开报错，各给一句能照着改的话；已同步且正文之后没改过的章直接说明、
 * 不再重算——agent 超时重连后重复调用很常见，重跑一遍白烧 6–8 次（第 4 条：不偷偷烧 token）。不提供强制重算的参数，
 * 要重算由作者在工程页点「重新同步」。
 *
 * ## 第 4 条落在哪
 *
 * 这条路上没有 `askCall` 确认框（只有工程页右键与批量同步才弹），预计次数写在 {@link syncTool.intent} 的 `detail` 里，
 * 对话页工具条上看得见；实际次数照报照记。断链取消：MCP 的 signal → 生成位的 `lease.abort` → `ctx.signal` →
 * 内层长任务（`finalizeChapterInTask`），已经落盘的部分由 `controller/mcp.ts` 的改动账列出、可撤销。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { int, objectSchema } from '../schema';
import { describeFinalize, finalizeChapterInTask } from '../../features/finalize';
import { FINALIZE_CALLS, describeCalls } from '../../model/pipeline';
import { CancelledError } from '../../llm/provider';
import { describeError } from '../../runtime/logger';
import { loadTargetIndex } from './locator';

const CHAPTER_ISSUE = 'chapter 要是 ≥ 1 的整数章号（细纲号 = 章号）。';

/** 预计调用次数（不带缘由那一长句：工具条上一行放不下，缘由在工程页确认框里）。 */
const CALLS = describeCalls({ low: FINALIZE_CALLS.low, high: FINALIZE_CALLS.high, max: FINALIZE_CALLS.max });

/** 章号：≥ 1 的整数，其余一律当没给。第 0 章（楔子）只能读和改，不同步（设计稿 9.2 第 2 条）。 */
function chapterNo(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

const SYNC_DESCRIPTION =
  '同步第 N 章：照正文反向更新这一章细纲（状态变更、连续性事实、设定），再把这一章在叙事线上发生的事件（带原文证据，' +
  '正文里新长出来的线与伏笔也认出来）和故事时间记进细纲。这是唯一调模型的工具：一章约 6–8 次调用、一两分钟，一次只同步一章；' +
  '待同步的章很多时请作者在工程页批量同步。没有正文的章同步不了；已同步、正文之后没改过的章直接跳过、不调模型（要重算请作者在工程页点）。' +
  '正文写完或改完后调；同步之后用 check 看全书有没有未建卡的人物、还没有条目的设定，需要的自己用 write 补。' +
  '客户端等不到结果断开即取消，已经落盘的部分保留，改动清单附在结果末尾。';

export const syncTool: ToolDef = {
  name: 'sync',
  costly: true,
  mutating: true,

  intent(args): ToolIntent {
    const no = chapterNo(args.chapter);
    return {
      gate: 'mutating',
      title: no === undefined ? '同步一章' : `同步第 ${no} 章`,
      // 第 4 条：这条路上没有确认框，预计次数写在对话页工具条上。
      detail: `照正文更新${no === undefined ? '这一章' : `第 ${no} 章`}的细纲（状态变更、连续性事实、设定）、叙事线事件与故事时间；${CALLS}。已同步、正文没改过就不调模型。`,
    };
  },

  description: SYNC_DESCRIPTION,
  parameters: objectSchema({ chapter: int('要同步的章号（细纲号 = 章号），≥ 1 的整数。') }, ['chapter']),

  // 零 I/O：MCP 执行端拿锁之前就调，章号不对的调用不占生成位、不挂工具条。
  check(args) {
    return chapterNo(args.chapter) === undefined ? CHAPTER_ISSUE : undefined;
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const no = chapterNo(args.chapter);
    if (no === undefined) {
      return { text: '', error: CHAPTER_ISSUE };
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
    if (await ctx.project.finalizedPlotOf(chapter)) {
      return {
        text: `第 ${no} 章已同步，正文之后没改过，这一次没有调用模型。要重算请作者在工程页点「重新同步」。`,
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
      return {
        text:
          `${describeFinalize(no, outcome)}\n` +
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
