/**
 * `summary` —— 定稿与全文大纲：给一章定稿、把没定稿的章的细纲照正文补上、重建全文大纲。
 *
 * 定稿 = 反向更新细纲（照正文改那一章的细纲，含状态变更、连续性事实、设定）+ 把这一章在叙事线上
 * 发生的事件与故事时间记进细纲（认事件、归并、推时间；第 23 条：这条链上唯一的人工闸口）。与工程页、章节工作台上的「定稿」是同一个函数。
 */
import { int, str } from '../schema';
import { countedBy, defineActionTool, handed } from './actions';
import { resolveToolPath } from './naming';
import { chapterForSummary, rebuildGlobalSummary, syncSummaries } from '../../features/summarize';
import { describeFinalize, finalizeChapter } from '../../features/finalize';

export const summaryTool = defineActionTool({
  name: 'summary',
  summary: '同步与全文大纲。同步 = 照正文反向更新那一章的细纲，没有正文的章同步不了。',
  usage:
    '同步一章要调几次模型、跑一两分钟：待同步的章多时，sync 分批传 limit（如 limit=5，按章号从前往后同步那几章），' +
    '或逐章 finalize，别一次同步几十章——客户端等不到结果会超时断开，断开即取消（已经更新的细纲保留）。',

  params: {
    path: str('那一章的章节路径或细纲路径（按章号认到同一章）。'),
    limit: int('sync 这一次最多同步几章（正整数，按章号从前往后取）。缺省不限。'),
  },

  actions: {
    finalize: {
      label: '同步一章（照正文反向更新它的细纲（含状态变更、连续性事实与设定），再把这一章在叙事线上发生的事件记进细纲（带原文证据，正文里新长出来的线与伏笔也认出来）、把这一章的故事时间记进细纲）',
      costly: true,
      uses: ['path'],
      requires: ['path'],
      async run(ctx, args) {
        const rel = resolveToolPath(ctx.project, String(args.path));
        const chapter = await chapterForSummary(ctx.project, rel);
        if (!chapter) {
          throw new Error(`${rel} 这一章还没有正文，没有可同步的东西。同步是照正文改细纲，没有正文就无从改起。`);
        }
        const outcome = await finalizeChapter(ctx.project, chapter, { signal: ctx.signal });
        return outcome
          ? { text: describeFinalize(chapter.order, outcome), calls: outcome.calls }
          : { text: `第 ${chapter.order} 章没有同步（没有可用的模型，或这一章是空的）。`, calls: 0 };
      },
    },
    sync: {
      label: '把所有没同步、或同步后正文又改过的章逐章同步（照正文更新细纲，含状态变更、叙事线事件与故事时间）；给了 limit 只同步按章号最前面的那几章',
      costly: true,
      uses: ['limit'],
      check(args) {
        const n = args.limit;
        return n === undefined || n === null || (Number.isInteger(n) && (n as number) >= 1) ? undefined : 'limit 要是 ≥ 1 的整数（这一次最多同步几章）。';
      },
      async run(ctx, args) {
        const limit = typeof args.limit === 'number' ? args.limit : undefined;
        const r = countedBy(await syncSummaries(ctx.project, { signal: ctx.signal, ...(limit !== undefined ? { limit } : {}) }), '批量同步');
        if (limit === undefined || r.calls === 0 || ctx.signal.aborted) {
          return r;
        }
        // 分批同步：说清还剩几章，agent 才知道要不要再来一批。
        ctx.project.invalidate();
        const left = (await ctx.project.staleChapters()).length;
        return {
          ...r,
          text: `${r.text}${left > 0 ? `还有 ${left} 章待同步：再调一次 summary sync limit=${limit} 接着同步下一批。` : '待同步的章都同步完了。'}`,
        };
      },
    },
    rebuildGlobal: {
      label: '从同步过的各章细纲重建全文大纲',
      costly: true,
      async run(ctx) {
        await rebuildGlobalSummary(ctx.project, { signal: ctx.signal });
        return handed('全文大纲重建');
      },
    },
  },
});
