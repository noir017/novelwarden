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
 * 外部 agent 不用内置模型同步时：先照正文用 `write` / `edit` 改完 `plot:N` 的同步小节（状态变更、设定、叙事线、故事时间），
 * 再带 `markSynced: true`——不调模型，只落同步指纹（`Workspace.markSynced`），从没同步过的新章
 * 也行：细纲已经由 agent 照正文整理过，不再是计划。细纲改之前存一版、可撤销；同步那几步挂着的失败记录照定稿成功
 * 时一样清掉。与 `plotUnchanged` 互斥，两个都带直接拒（一个说细纲照旧，一个说细纲刚改过）。
 *
 * ## 连续性事实（`facts`，只配 `markSynced`）
 *
 * 连续性事实是档案区，`write` / `edit` 一律写不进去：手写的没有证据、对不上正文。但一直走 `markSynced` 的书就永远没有这一节，
 * 写前简报只剩最早那几章的旧事实。所以在这里开一个带核对的口子：每条交陈述与正文原句，程序回正文逐字核对
 * （`model/continuity.ts` 的 `verifyFacts`），一条不过整批不写、也不标同步。给了就整节换掉，`[]` 是清空；没给就沿用细纲里原有的，
 * 回执里说清沿用几条、几条的原句已经不在正文里（改过剧情再标，旧事实会跟着重新算数）。已同步的章也收，给旧章补记用，
 * 那时只换这一节（`Workspace.writePlotFacts`）。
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
import { bool, int, objArray, objectSchema, str } from '../schema';
import { chapterArg } from './naming';
import { describeFinalizeResult, finalizeChapterInTask, isUnchanged } from '../../features/finalize';
import { FINALIZE_CALLS, describeCalls } from '../../model/pipeline';
import { freshnessOf } from '../../model/syncFresh';
import type { Chapter } from '../../model/types';
import { Workspace, WsConflictError } from '../../workspace';
import { hash, readTextIfExists } from '../../model/fs';
import { parsePlotFile } from '../../model/plotFile';
import {
  CONTINUITY_FACT_LIMIT,
  ContinuityFact,
  FactEdit,
  FactEditResult,
  applyFactEdits,
  evidenceStands,
  parseContinuityFacts,
  verifyFacts,
} from '../../model/continuity';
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

const FACTS_ISSUE =
  'facts 只配 markSynced 用：带模型的同步自己照正文生成连续性事实，plotUnchanged 是细纲照旧。没有同步，也没有调用模型。';
const FACTS_MUTEX_ISSUE =
  'facts 与 factEdits 互斥：整节替换用 facts，增量新增 / 替换 / 撤回用 factEdits。没有写入，也没有调用模型。';
const FACT_EDITS_UNCHANGED_ISSUE =
  'factEdits 不能与 plotUnchanged 同带：plotUnchanged 是细纲照旧，factEdits 会修改连续性事实。没有写入，也没有调用模型。';

function isFactList(raw: unknown): raw is ContinuityFact[] {
  return (
    Array.isArray(raw) &&
    raw.every((x) => !!x && typeof x === 'object' && typeof (x as ContinuityFact).statement === 'string' && typeof (x as ContinuityFact).evidence === 'string')
  );
}

function factEditsIssue(raw: unknown): string | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return 'factEdits 必须是非空数组：每项为 { op: "add" | "replace" | "remove", ... }。';
  }
  for (let i = 0; i < raw.length; i++) {
    const at = `factEdits 第 ${i + 1} 项`;
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return `${at}必须是对象。`;
    }
    const rec = item as Record<string, unknown>;
    const op = rec.op;
    if (op !== 'add' && op !== 'replace' && op !== 'remove') {
      return `${at}的 op 只能是 add / replace / remove。`;
    }
    const hasMatch = rec.match !== undefined && rec.match !== null;
    const hasStatement = rec.statement !== undefined && rec.statement !== null;
    const hasEvidence = rec.evidence !== undefined && rec.evidence !== null;
    if (op === 'add') {
      if (hasMatch) {
        return `${at}（op=add）不接受 match 字段。`;
      }
      if (typeof rec.statement !== 'string' || !rec.statement.trim() || typeof rec.evidence !== 'string' || !rec.evidence.trim()) {
        return `${at}（op=add）需要非空的 statement 与 evidence。`;
      }
    } else if (op === 'replace') {
      if (
        typeof rec.match !== 'string' ||
        !rec.match.trim() ||
        typeof rec.statement !== 'string' ||
        !rec.statement.trim() ||
        typeof rec.evidence !== 'string' ||
        !rec.evidence.trim()
      ) {
        return `${at}（op=replace）需要非空的 match、statement 与 evidence。`;
      }
    } else {
      if (hasStatement || hasEvidence) {
        return `${at}（op=remove）只需要 match，不接受 statement / evidence。`;
      }
      if (typeof rec.match !== 'string' || !rec.match.trim()) {
        return `${at}（op=remove）需要非空的 match。`;
      }
    }
  }
  return undefined;
}

/** 拿锁之前就能判的参数问题（零 I/O）。 */
function argIssue(args: Record<string, unknown>): string | undefined {
  if (chapterArg(args.chapter) === undefined) {
    return CHAPTER_ISSUE;
  }
  if (args.markSynced === true && args.plotUnchanged === true) {
    return BOTH_ISSUE;
  }
  const hasFacts = args.facts !== undefined && args.facts !== null;
  const hasFactEdits = args.factEdits !== undefined && args.factEdits !== null;
  if (hasFacts && hasFactEdits) {
    return FACTS_MUTEX_ISSUE;
  }
  if (hasFacts) {
    if (args.markSynced !== true) {
      return FACTS_ISSUE;
    }
    if (!isFactList(args.facts)) {
      return 'facts 是一组 { statement: 事实陈述, evidence: 正文原句 }。';
    }
  }
  if (hasFactEdits) {
    if (args.plotUnchanged === true) {
      return FACT_EDITS_UNCHANGED_ISSUE;
    }
    const issue = factEditsIssue(args.factEdits);
    if (issue) {
      return issue;
    }
  }
  const nonModel = args.markSynced === true || args.plotUnchanged === true || hasFactEdits;
  const expected = args.expectedTextHash;
  if (expected !== undefined && expected !== null) {
    if (!nonModel) {
      return (
        'expectedTextHash 只配 plotUnchanged / markSynced / factEdits 用：它核对的是「不调模型、直接标或改事实」的那一版正文。' +
        '带模型的同步照此刻的正文算，要正常同步就去掉它。没有同步，也没有调用模型。'
      );
    }
    if (typeof expected !== 'string' || !TEXT_HASH_RE.test(expected.trim())) {
      return 'expectedTextHash 是 read 正文时首行给的 16 位正文指纹。';
    }
  }
  const expectedPlot = args.expectedPlotHash;
  if (expectedPlot !== undefined && expectedPlot !== null) {
    if (!nonModel) {
      return (
        'expectedPlotHash 只配 factEdits / markSynced / plotUnchanged 用：它核对的是「不调模型」时读到的那一版细纲。' +
        '带模型的同步照此刻的正文算，要正常同步就去掉它。没有同步，也没有调用模型。'
      );
    }
    if (typeof expectedPlot !== 'string' || !TEXT_HASH_RE.test(expectedPlot.trim())) {
      return 'expectedPlotHash 是 read 细纲时首行给的 16 位文件指纹。';
    }
  }
  return undefined;
}

/** 核准的那一版正文指纹；没带是 undefined（写法不对的 {@link argIssue} 已经拒了）。 */
function expectedOf(args: Record<string, unknown>): string | undefined {
  return typeof args.expectedTextHash === 'string' ? args.expectedTextHash.trim() : undefined;
}

/** 核对过的那一版细纲文件指纹；没带是 undefined（写法不对的 {@link argIssue} 已经拒了）。 */
function expectedPlotOf(args: Record<string, unknown>): string | undefined {
  return typeof args.expectedPlotHash === 'string' ? args.expectedPlotHash.trim() : undefined;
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
  '不用这里的模型同步时，先照正文用 write / edit 改完 plot:N 的状态变更、设定、叙事线与故事时间，' +
  '再带 markSynced: true：不调模型，直接把这一章标为已同步（从没同步过的新章也行）；与 plotUnchanged 只能带一个。' +
  '连续性事实 write / edit 写不进去，在这一步用 facts 交：每条一句陈述加一句正文原句，逐字核对，一条不过整批不写；' +
  '不交就沿用细纲里原有的，已同步的章也可以单独补交。要只新增、替换或撤回单条事实时用 factEdits（与 facts 互斥，不调模型；' +
  '单独带 factEdits 只改连续性事实，不会顺带把待同步的章标成已同步或未改剧情，无关条目与作者手写内容原样保留）。' +
  '不调模型的调用可带 expectedTextHash（正文指纹）与 expectedPlotHash（细纲文件指纹）：版本变化就拒，什么都不写、也不改走调模型的同步。' +
  '客户端等不到结果断开即取消，已经落盘的部分保留，改动清单附在结果末尾。';

export const syncTool: ToolDef = {
  name: 'sync',
  costly: true,
  mutating: true,

  intent(args): ToolIntent {
    const no = chapterArg(args.chapter);
    if (Array.isArray(args.factEdits)) {
      const count = args.factEdits.length;
      if (args.markSynced === true) {
        return {
          gate: 'mutating',
          title: no === undefined ? '增量维护事实并标为已同步' : `更新第 ${no} 章事实并标为已同步`,
          detail: `增量维护连续性事实（${count} 项操作）并标为已同步（不调用模型）：只改动命中的事实条目并落同步指纹。`,
        };
      }
      return {
        gate: 'mutating',
        title: no === undefined ? '增量维护连续性事实' : `更新第 ${no} 章连续性事实`,
        detail: `增量维护连续性事实（${count} 项操作，不调用模型）：只改动连续性事实里的指定条目，不改动同步状态与其余小节。`,
      };
    }
    if (args.markSynced === true) {
      return {
        gate: 'mutating',
        title: no === undefined ? '标为已同步' : `把第 ${no} 章标为已同步`,
        detail: `标为已同步（不调用模型）：细纲已由 agent 照正文改好，只给这一章落同步指纹${
          Array.isArray(args.facts) ? `，连续性事实换成这次交的 ${args.facts.length} 条` : ''
        }。`,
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
        'true = 外部 agent 已照正文直接更新完本章细纲（状态变更、设定、叙事线、故事时间；连续性事实用 facts 交），不调模型，' +
          '直接落同步指纹标为已同步（含从未同步过的新章）。缺省 false。'
      ),
      facts: objArray(
        `只配 markSynced：这一章的连续性事实，整节换掉，最多 ${CONTINUITY_FACT_LIMIT} 条，[] 是清空；不给就沿用原有的。` +
          '只记后面各章必须保持一致的（伤势、能力与资格变化、物品去向、谁知道了什么、承诺），推翻了旧事实的变化一定要记。',
        {
          statement: str('事实陈述，写明是谁，不用代词。'),
          evidence: str('证明它的正文原句，照抄同一段里的一句，逐字核对（标点、空白不计）。'),
        }
      ),
      factEdits: objArray(
        `单条连续性事实增量维护（与 facts 互斥，不调模型；可单独使用而不顺带标为已同步，也可配 markSynced）：` +
          `支持新增（add）、替换（replace）与撤回（remove），整批先校验再写入，未动过的条目与其余小节原样保留；每章上限 ${CONTINUITY_FACT_LIMIT} 条。`,
        {
          op: str('操作类型：add 新增一条、replace 替换一条、remove 撤回一条。', ['add', 'replace', 'remove']),
          match: str('replace / remove 必填：用于唯一定位原有记录的文字（整条陈述、整行或能唯一命中的片段）；命中 0 条或多条时整批拒绝。'),
          statement: str('add / replace 必填：新的事实陈述，写明是谁，不用代词。'),
          evidence: str('add / replace 必填：证明它的正文原句，照抄同一段里的一句，逐字核对（标点、空白不计）。'),
        },
        ['op']
      ),
      expectedTextHash: str(
        '只配 factEdits / plotUnchanged / markSynced：你核对过的那一版正文的指纹（read chapter:N 首行给的 16 位正文指纹）。落盘前比对，对不上就拒。'
      ),
      expectedPlotHash: str(
        '只配 factEdits / markSynced / plotUnchanged：你读到的那一版细纲的文件指纹（read plot:N 首行给的 16 位文件指纹）。落盘前比对，对不上就拒。'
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
    const hasFactEdits = Array.isArray(args.factEdits);
    if (args.markSynced === true || args.plotUnchanged === true || hasFactEdits) {
      const expected = expectedOf(args);
      const expectedPlot = expectedPlotOf(args);
      const factsOnly = hasFactEdits && args.markSynced !== true;
      const facts = isFactList(args.facts) ? args.facts : undefined;
      const runNonModel = (ch: Chapter): Promise<ToolResult> => {
        if (hasFactEdits) {
          return applyIncrementalFacts(ctx, no, ch, args.factEdits as FactEdit[], {
            markSynced: args.markSynced === true,
            expectedTextHash: expected,
            expectedPlotHash: expectedPlot,
          });
        }
        return args.markSynced === true
          ? markSynced(ctx, no, ch, expected, expectedPlot, facts)
          : markUnchanged(ctx, no, ch, expected, expectedPlot);
      };
      try {
        if (expected === undefined) {
          return await runNonModel(chapter);
        }
        const now = hash(await ctx.project.readChapterRaw(chapter));
        if (now !== expected) {
          return { text: '', error: textMoved(no, expected, now, factsOnly) };
        }
        // 章节列表是缓存的，编辑器外面刚改过时会慢一步：用刚核对过的指纹判「已同步、不用标」。
        return await runNonModel({ ...chapter, contentHash: now });
      } catch (err) {
        if (err instanceof WsConflictError) {
          if (err.target === 'plot') {
            return {
              text: '',
              error: expectedPlot === undefined ? plotMovedWhileMarking(no) : plotMoved(no, expectedPlot, err.diskHash),
            };
          }
          return {
            text: '',
            error: expected === undefined ? movedWhileMarking(no) : textMoved(no, expected, err.diskHash, factsOnly),
          };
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

function textMoved(no: number, expected: string, now: string, factsOnly = false): string {
  const what = factsOnly ? '没有写入连续性事实' : '没有落同步指纹';
  return (
    `第 ${no} 章的正文已经不是 ${expected} 那一版（现在是 ${now}）：${what}，也没有调用模型。` +
    `先 read chapter:${no} 核对之后改了什么，确认了再带新的正文指纹（expectedTextHash）重试。`
  );
}

function plotMoved(no: number, expected: string, now: string): string {
  return (
    `第 ${no} 章的细纲已经不是 ${expected} 那一版（现在是 ${now}）：没有写入，也没有调用模型。` +
    `先 read plot:${no} 核对之后改了什么，确认了再带新的细纲文件指纹（expectedPlotHash）重试。`
  );
}

/** 没带 expectedTextHash 时，核对事实与落盘之间正文又变了。 */
function movedWhileMarking(no: number): string {
  return `第 ${no} 章的正文在核对期间又变了：什么都没写，也没有调用模型。先 read chapter:${no} 再交。`;
}

/** 没带 expectedPlotHash 时，核对事实与落盘之间细纲又变了。 */
function plotMovedWhileMarking(no: number): string {
  return `第 ${no} 章的细纲在核对期间又变了：什么都没写，也没有调用模型。先 read plot:${no} 再交。`;
}

function describeFactEditSummary(r: FactEditResult): string {
  const parts: string[] = [];
  if (r.added > 0) parts.push(`新增 ${r.added} 条`);
  if (r.replaced > 0) parts.push(`替换 ${r.replaced} 条`);
  if (r.removed > 0) parts.push(`撤回 ${r.removed} 条`);
  if (r.skippedDuplicates > 0) parts.push(`跳过重复 ${r.skippedDuplicates} 条`);
  const ops = parts.length > 0 ? parts.join('、') : '无变更';
  return `${ops}，现共 ${r.afterCount} 条（原有 ${r.beforeCount} 条）`;
}

/**
 * 沿用的连续性事实还作不作数，写进回执：几条、几条的原句已经不在正文里。改过剧情再标，旧事实会跟着重新算数，不说就没人知道。
 */
async function keptFactsNote(ctx: ToolContext, no: number, chapter: Chapter, section: string): Promise<string> {
  const kept = parseContinuityFacts(section);
  const how = `sync chapter=${no} markSynced=true facts=[…]`;
  if (kept.length === 0) {
    return `连续性事实是空的：这一章若有后面必须保持一致的事，用 ${how} 补交。`;
  }
  const body = await ctx.project.readChapterText(chapter);
  const lost = kept.filter((f) => f.evidence && !evidenceStands(body, f.evidence)).length;
  return (
    `连续性事实沿用原有的 ${kept.length} 条` +
    (lost > 0 ? `，其中 ${lost} 条的原句在正文里已经找不到（简报里会标待核）：照现在的正文用 ${how} 重交。` : '。')
  );
}

/** `plotUnchanged: true`：不调模型，标回已同步。 */
async function markUnchanged(
  ctx: ToolContext,
  no: number,
  chapter: Chapter,
  expectedTextHash?: string,
  expectedPlotHash?: string
): Promise<ToolResult> {
  const plot = await ctx.project.plotOfChapter(chapter);
  const freshness = freshnessOf(plot?.sourceHash, chapter);
  if (freshness === 'none') {
    return {
      text: '',
      error: `第 ${no} 章还没同步过：细纲还是写之前的计划，不能标为未改剧情。先不带 plotUnchanged 同步一次。`,
    };
  }
  if (expectedPlotHash !== undefined && plot) {
    const rawPlot = await readTextIfExists(ctx.project.pathOf(plot.relPath));
    if (rawPlot !== undefined && hash(rawPlot) !== expectedPlotHash) {
      return { text: '', error: plotMoved(no, expectedPlotHash, hash(rawPlot)) };
    }
  }
  if (freshness === 'fresh') {
    return {
      text: `第 ${no} 章已同步，正文之后没改过，不用标。没有调用模型。`,
      display: { title: `sync 第 ${no} 章`, detail: '已同步，未调模型' },
    };
  }
  const rel = await new Workspace(ctx.project).markPlotUnchanged(chapter, { expectedTextHash, expectedPlotHash });
  if (!rel) {
    return { text: '', error: `第 ${no} 章没能标为未改剧情（细纲或正文读不出），请作者在工程页处理。` };
  }
  return {
    text:
      `第 ${no} 章标为未改剧情：没有调用模型，细纲 ${rel} 的内容照旧，只把同步指纹刷成正文现在的样子，按已同步算。` +
      '如果这一章其实改了剧情，撤销这一步再正常同步。' +
      (await keptFactsNote(ctx, no, chapter, plot!.sections.连续性事实)),
    display: { title: `sync 第 ${no} 章`, detail: '标为未改剧情，未调模型' },
  };
}

/** `markSynced: true`：agent 已照正文改好细纲，不调模型，落同步指纹（含从没同步过的新章）。 */
async function markSynced(
  ctx: ToolContext,
  no: number,
  chapter: Chapter,
  expectedTextHash?: string,
  expectedPlotHash?: string,
  raw?: readonly ContinuityFact[]
): Promise<ToolResult> {
  const plot = await ctx.project.plotOfChapter(chapter);
  if (!plot) {
    return {
      text: '',
      error:
        `第 ${no} 章还没有细纲，没有可标的东西。先用 write target=plot:${no} 照正文写好细纲` +
        '（状态变更、设定、叙事线、故事时间），再带 markSynced 标为已同步。',
    };
  }
  if (expectedPlotHash !== undefined) {
    const rawPlot = await readTextIfExists(ctx.project.pathOf(plot.relPath));
    if (rawPlot !== undefined && hash(rawPlot) !== expectedPlotHash) {
      return { text: '', error: plotMoved(no, expectedPlotHash, hash(rawPlot)) };
    }
  }
  let facts: ContinuityFact[] | undefined;
  let textHash = expectedTextHash;
  if (raw) {
    // 指纹与核对用的正文前后脚读：中间变了，网关落盘前那次比对会拦下（对不上就什么都不写）。
    textHash ??= hash(await ctx.project.readChapterRaw(chapter));
    const checked = verifyFacts(raw, await ctx.project.readChapterText(chapter));
    if (checked.problems.length > 0) {
      return {
        text: '',
        error: `第 ${no} 章的 facts 没过核对，整批没写，也没有标同步：\n${checked.problems.map((p) => `- ${p}`).join('\n')}`,
      };
    }
    facts = checked.facts;
  }
  const had = parseContinuityFacts(plot.sections.连续性事实).length;
  const factsNote = async (): Promise<string> =>
    facts
      ? `连续性事实换成这次交的 ${facts.length} 条（原有 ${had} 条），原句都在正文里核对过；陈述对不对程序判断不了，审核时看。`
      : keptFactsNote(ctx, no, chapter, plot.sections.连续性事实);
  if (facts && freshnessOf(plot.sourceHash, { ...chapter, contentHash: textHash! }) === 'fresh') {
    const rel = await new Workspace(ctx.project).writePlotFacts(chapter, facts, textHash!, { expectedPlotHash });
    return rel
      ? {
          text: `第 ${no} 章本来就已同步，只补交了连续性事实，没有调用模型。${await factsNote()}`,
          display: { title: `sync 第 ${no} 章`, detail: `补交 ${facts.length} 条连续性事实，未调模型` },
        }
      : { text: '', error: `第 ${no} 章的连续性事实没写成（细纲或正文读不出），请作者在工程页处理。` };
  }
  if (freshnessOf(plot.sourceHash, chapter) === 'fresh') {
    return {
      text: `第 ${no} 章已同步，正文之后没改过，不用标。没有调用模型。`,
      display: { title: `sync 第 ${no} 章`, detail: '已同步，未调模型' },
    };
  }
  const rel = await new Workspace(ctx.project).markSynced(chapter, {
    expectedTextHash: textHash,
    expectedPlotHash,
    ...(facts ? { facts } : {}),
  });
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
      '如果细纲其实还没照正文改完，撤销这一步，改完再标，或不带 markSynced 正常同步。' +
      (await factsNote()),
    display: { title: `sync 第 ${no} 章`, detail: '标为已同步，未调模型' },
  };
}

/** `factEdits`：按条增量维护连续性事实（新增、替换、撤回），整批先校验再写；不带 `markSynced` 时绝不顺带确认整章已同步。 */
async function applyIncrementalFacts(
  ctx: ToolContext,
  no: number,
  chapter: Chapter,
  edits: readonly FactEdit[],
  opts: { markSynced: boolean; expectedTextHash?: string; expectedPlotHash?: string }
): Promise<ToolResult> {
  // 直接按镜像路径读盘并基于同一份文本解析，确保哈希校验、增量计算与同步状态判断严格同源，不被过期 plotCache 覆盖外部修改。
  const plotRel = ctx.project.plotPathForChapter(chapter.relPath);
  const plotRaw = await readTextIfExists(ctx.project.pathOf(plotRel));
  if (plotRaw === undefined) {
    return {
      text: '',
      error:
        `第 ${no} 章还没有细纲，没有可维护的连续性事实。先用 write target=plot:${no} 建好细纲，再提交 factEdits。`,
    };
  }
  const plot = parsePlotFile(plotRaw, plotRel);
  const nowPlotHash = hash(plotRaw);
  if (opts.expectedPlotHash !== undefined && nowPlotHash !== opts.expectedPlotHash) {
    return { text: '', error: plotMoved(no, opts.expectedPlotHash, nowPlotHash) };
  }
  const chapterRaw = await ctx.project.readChapterRaw(chapter);
  const nowTextHash = hash(chapterRaw);
  if (opts.expectedTextHash !== undefined && nowTextHash !== opts.expectedTextHash) {
    return { text: '', error: textMoved(no, opts.expectedTextHash, nowTextHash, !opts.markSynced) };
  }
  const chapterText = await ctx.project.readChapterText(chapter);
  const applied = applyFactEdits(plot.sections.连续性事实, edits, chapterText, { chapterNo: no });
  if (applied.problems.length > 0) {
    return {
      text: '',
      error: `第 ${no} 章的 factEdits 没过核对，整批未写入${opts.markSynced ? '，也没有标同步' : ''}：\n${applied.problems.map((p) => `- ${p}`).join('\n')}`,
    };
  }
  const summary = describeFactEditSummary(applied);
  const fresh = freshnessOf(plot.sourceHash, { ...chapter, contentHash: nowTextHash }) === 'fresh';

  if (!opts.markSynced) {
    if (!applied.changed) {
      return {
        text: `第 ${no} 章的连续性事实没有变化（${summary}），未写入，也没有改动同步状态。`,
        display: { title: `sync 第 ${no} 章`, detail: '连续性事实无变化，未写入' },
      };
    }
    const rel = await new Workspace(ctx.project).writePlotFacts(chapter, applied.section, nowTextHash, {
      expectedPlotHash: nowPlotHash,
      note: '增量维护连续性事实之前',
    });
    if (!rel) {
      return { text: '', error: `第 ${no} 章的连续性事实没写成（细纲或正文读不出），请作者在工程页处理。` };
    }
    return {
      text:
        `第 ${no} 章的连续性事实已增量更新（未调用模型）：${summary}；未动过的条目与其余小节均原样保留。` +
        '原句都在正文里核对过；陈述对不对程序判断不了，审核时看。' +
        (fresh ? '' : '这一章的同步状态未改动（没有标为已同步或未改剧情）。'),
      display: { title: `sync 第 ${no} 章`, detail: `增量维护连续性事实（${applied.afterCount} 条），未调模型` },
    };
  }

  if (fresh) {
    if (!applied.changed) {
      return {
        text: `第 ${no} 章已同步，连续性事实没有变化（${summary}），未写入，没有调用模型。`,
        display: { title: `sync 第 ${no} 章`, detail: '已同步且事实无变化，未调模型' },
      };
    }
    const rel = await new Workspace(ctx.project).writePlotFacts(chapter, applied.section, nowTextHash, {
      expectedPlotHash: nowPlotHash,
      note: '增量维护连续性事实之前',
    });
    if (!rel) {
      return { text: '', error: `第 ${no} 章的连续性事实没写成（细纲或正文读不出），请作者在工程页处理。` };
    }
    return {
      text: `第 ${no} 章本来就已同步，只增量更新了连续性事实，没有调用模型。${summary}；原句都在正文里核对过；陈述对不对程序判断不了，审核时看。`,
      display: { title: `sync 第 ${no} 章`, detail: `增量维护连续性事实（${applied.afterCount} 条），未调模型` },
    };
  }

  const rel = await new Workspace(ctx.project).markSynced(chapter, {
    expectedTextHash: nowTextHash,
    expectedPlotHash: nowPlotHash,
    ...(applied.changed ? { facts: applied.section } : {}),
  });
  if (!rel) {
    return { text: '', error: `第 ${no} 章没能标为已同步（细纲或正文读不出），请作者在工程页处理。` };
  }
  await clearFailures(ctx.project, 'chapter', chapter.relPath, 'summarize');
  await clearFailures(ctx.project, 'plot', rel, 'manuscript');
  await clearFailures(ctx.project, 'chapter', chapter.relPath, THREADS_OP);
  await clearFailures(ctx.project, 'chapter', chapter.relPath, TIME_OP);
  return {
    text:
      `第 ${no} 章标为已同步：没有调用模型，细纲 ${rel} 按你写的内容算数，同步指纹刷成正文现在的样子。` +
      `连续性事实增量更新：${summary}；原句都在正文里核对过；陈述对不对程序判断不了，审核时看。`,
    display: { title: `sync 第 ${no} 章`, detail: '标为已同步，未调模型' },
  };
}
