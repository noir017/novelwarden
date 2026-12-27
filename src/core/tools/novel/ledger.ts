/**
 * `ledger` —— 章节履历：外部工具对一章做过什么（朱雀检测、去 AI 改写、保真校准……），一章一份、只追加（格式在
 * model/ledgerFile.ts，读在 views/ledger.ts，追加在 features/ledger.ts）。
 *
 * Novelwarden 只认信封：哪一类（`kind`）、结论一个词（`status`）、一句摘要、外部留底编号（`run`）、对着哪一版正文
 * （`textHash`）；`data` 原样存。「待校准 / 待重跑 / 待复测」这类流程语义由调用方从事件推，这里只现算两件事：每一类最新的
 * 一条是哪条、它对着的是不是此刻的正文。所以没有索引文件，也不用先读出来改了再整份写回。
 *
 * 三个动作都**不占生成位、不进对话页**（`gate: 'auto'`）：
 * - `show` / `list` 只读。
 * - `append` 写盘，但只往履历末尾追加一行机器记录，不碰作者的字：脚本批量检测时作者可能正在对话页出稿，占生成位就会被挡；
 *   几十章的记录挂进对话页会淹没真正的改动；履历自带历史，也不需要改动账来撤销（第 25 条的例外，docs/CONSTRAINTS.md）。
 *   工具整体仍报 `mutating`（MCP 的 `readOnlyHint` 必须是假的：它确实写盘）。
 */
import type { ToolContext, ToolDef } from '../types';
import { int, str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import { text } from './naming';
import { isTargetError, parseTarget, resolveForRead } from './locator';
import type { Chapter } from '../../model/types';
import { checkLedgerInput, LedgerEvent, latestByKind } from '../../model/ledgerFile';
import type { CheckedLedgerInput } from '../../model/ledgerFile';
import { ChapterLedger, isCurrent, listChapterLedgers, readChapterLedger } from '../../views/ledger';
import { appendLedger } from '../../features/ledger';

/** show 缺省列几条原样的事件。 */
const SHOW_DEFAULT = 20;
/** show 最多列几条。 */
const SHOW_MAX = 200;
/** list 最多列几章。 */
const LIST_LIMIT = 300;

const CHANGED = ['yes', 'no'] as const;

export const ledgerTool: ToolDef = {
  ...defineActionTool({
    name: 'ledger',
    summary:
      '章节履历：外部工具对一章做过什么（AI 率检测、去 AI 改写、改写后的保真校准，或别的质检），一章一份、只追加。' +
      '每条记着对着哪一版正文；某一类的当前状态就是它最新的那一条，那一条之后正文改过没有由这里现算。',
    usage:
      '记一笔用 append（kind 必填，是你这一类事的名字，如 zhuque / humanize / calibrate；status 是结论一个词；完整明细留在你自己那边，' +
      'data 只放结论与定位，run 填留底编号）。测的是先前 read 到的那一版正文时，把 read 首行给的正文指纹填进 textHash，不填就按此刻的正文算。' +
      '怕断线后不知道记没记上，就带一个自己起的 requestId，拿同一个编号原样重发不会多记一条。不要用 write / edit 改履历。',

    params: {
      target: str('哪一章：chapter:N。append / show 必填。'),
      kind: str('哪一类事：小写字母开头的小写字母、数字、连字符，如 zhuque、humanize、calibrate。append 必填；show / list 给了就只看这一类。'),
      status: str('结论一个词（同 kind 的写法），如 ok、high、done、needs-rerun。append 记下它；list 给了就只列这一类最新一条是它的章（要配 kind）。'),
      summary: str('append：一句话摘要（最多 200 字）。'),
      data: str('append：这一类自己的数据，JSON 对象的文本（最多 4096 字节），Novelwarden 原样存、不解读。'),
      run: str('append：外部留底的编号（产物目录名之类），完整明细到那里找。'),
      textHash: str('append：记的是哪一版正文——read 读这一章时首行给的 16 位正文指纹。不给就是此刻的正文。'),
      requestId: str(
        'append：这一次追加的编号，自己起、一行、最多 80 个字符。同一章里同一个编号、同样的内容再发一次，回原来那一条、不多记；内容不同报冲突。'
      ),
      changed: str('list：yes 只列这一类最新一条之后正文改过的章，no 只列没改过的（要配 kind）。', [...CHANGED]),
      from: int('list：从第几章起（含）。'),
      to: int('list：到第几章止（含）。'),
      limit: int(`show：原样列最近几条（缺省 ${SHOW_DEFAULT}，最多 ${SHOW_MAX}）。`),
    },

    actions: {
      append: {
        label: '往一章的履历末尾记一条（只追加，不动旧的）',
        costly: false,
        gate: 'auto',
        uses: ['target', 'kind', 'status', 'summary', 'data', 'run', 'textHash', 'requestId'],
        requires: ['target', 'kind'],
        check: (args) => {
          const checked = checkedInput(args);
          return 'error' in checked ? checked.error : undefined;
        },
        async run(ctx, args) {
          const checked = checkedInput(args);
          if ('error' in checked) {
            throw new ArgError(checked.error);
          }
          const chapter = await chapterOf(ctx, text(args.target));
          let r;
          try {
            r = await appendLedger(ctx.workspace, ctx.project, chapter, checked, { by: ctx.agentName });
          } catch (err) {
            throw new ArgError(`没记上：${err instanceof Error ? err.message : String(err)}`);
          }
          const e = r.event;
          const head = `已记入第 ${chapter.order} 章的履历：${e.kind}${e.status ? ` · ${e.status}` : ''}`;
          const tail = r.current
            ? `（对着此刻的正文 ${e.textHash}${e.chars !== undefined ? `，${e.chars} 字` : ''}）。`
            : `（对着的是 ${e.textHash} 那一版，与此刻的正文对不上：那一版之后正文改过）。`;
          const again = r.replayed ? `requestId「${e.requestId}」在 ${when(e.at)} 已经记过，这是原来那一条，这一次没有再追加。` : '';
          return { text: head + tail + again, calls: 0 };
        },
      },
      show: {
        label: '看一章的履历：每一类最新的一条（对着的是不是此刻的正文）与最近几条原样',
        costly: false,
        gate: 'auto',
        uses: ['target', 'kind', 'limit'],
        requires: ['target'],
        check: (args) => {
          const kind = text(args.kind);
          const bad = kind ? checkLedgerInput({ kind }) : undefined;
          return bad && 'error' in bad ? bad.error : undefined;
        },
        async run(ctx, args) {
          const chapter = await chapterOf(ctx, text(args.target));
          const one = await readChapterLedger(ctx.workspace, ctx.project, chapter, { fresh: true });
          const limit = Math.min(SHOW_MAX, Math.max(1, toInt(args.limit) ?? SHOW_DEFAULT));
          return { text: renderShow(one, text(args.kind), limit), calls: 0 };
        },
      },
      list: {
        label: '全书一览：有履历的章，每章每一类最新的一条；可按 kind / status / changed / 章号区间筛',
        costly: false,
        gate: 'auto',
        uses: ['kind', 'status', 'changed', 'from', 'to'],
        check: (args) => {
          const kind = text(args.kind);
          if (kind) {
            const bad = checkLedgerInput({ kind, status: text(args.status) });
            if ('error' in bad) {
              return bad.error;
            }
          }
          if (!kind && (text(args.status) || text(args.changed))) {
            return 'status / changed 是按某一类最新一条筛的，要同时给 kind。';
          }
          const from = toInt(args.from);
          const to = toInt(args.to);
          if ((from !== undefined && from < 0) || (to !== undefined && to < 0)) {
            return 'from / to 是章号，不小于 0。';
          }
          if (from !== undefined && to !== undefined && from > to) {
            return `from（${from}）比 to（${to}）大。`;
          }
          return undefined;
        },
        async run(ctx, args) {
          const all = await listChapterLedgers(ctx.workspace, ctx.project, { from: toInt(args.from), to: toInt(args.to) });
          return { text: renderList(all, args), calls: 0 };
        },
      },
    },
  }),
  // 动作各自报 auto（见文件头），但 append 确实写盘：MCP 的 readOnlyHint 不能说它只读。
  mutating: true,
};

function checkedInput(args: Record<string, unknown>): CheckedLedgerInput | { error: string } {
  return checkLedgerInput({
    kind: text(args.kind),
    status: text(args.status),
    summary: text(args.summary),
    run: text(args.run),
    textHash: text(args.textHash),
    data: text(args.data),
    // 不是字符串的（命令行会把纯数字转成数）不在这里报「非空、一行」，交给通用校验说「应该是字符串」；空串照样拒。
    ...(typeof args.requestId === 'string' ? { requestId: text(args.requestId) } : {}),
  });
}

/** target → 这一章（只认正文：履历按章记）。 */
async function chapterOf(ctx: ToolContext, raw: string): Promise<Chapter> {
  const parsed = parseTarget(raw);
  if (isTargetError(parsed)) {
    throw new ArgError(parsed.error);
  }
  const r = await resolveForRead(ctx.project, parsed);
  if (isTargetError(r)) {
    throw new ArgError(r.error);
  }
  if (r.kind !== 'chapter') {
    throw new ArgError(`履历按章记：target 写 chapter:N（收到的是${r.label}）。`);
  }
  const chapter = (await ctx.project.listChapters()).find((c) => c.relPath === r.relPath);
  if (!chapter) {
    throw new ArgError(`没找到第 ${r.no ?? '?'} 章的正文（${r.relPath}）。`);
  }
  return chapter;
}

/** `2026-12-18T23:40:12+08:00` → `2026-12-18 23:40`（short：`12-18 23:40`）。认不出就原样。 */
function when(at: string, short = false): string {
  const m = /^(\d{4})-(\d{2}-\d{2})T(\d{2}:\d{2})/.exec(at);
  return m ? (short ? `${m[2]} ${m[3]}` : `${m[1]}-${m[2]} ${m[3]}`) : at;
}

function freshWord(e: LedgerEvent, textHash: string): string {
  const cur = isCurrent(e, textHash);
  return cur === undefined ? '没记正文指纹' : cur ? '对着此刻的正文' : '之后正文改过';
}

function chapterName(c: Chapter): string {
  return `第 ${c.order} 章「${c.title}」`;
}

function renderShow(one: ChapterLedger, kind: string, limit: number): string {
  const events = kind ? one.events.filter((e) => e.kind === kind) : one.events;
  const lines = [
    `${chapterName(one.chapter)}的履历 · 此刻正文指纹 ${one.textHash} · ${kind ? `${kind} 共 ${events.length} 条` : `共 ${events.length} 条`}`,
  ];
  if (one.error) {
    lines.push(`（履历读不出来：${one.error}）`);
  }
  if (events.length === 0) {
    lines.push(kind ? `还没有 ${kind} 的记录。` : '还没有任何记录。记一笔用 ledger append。');
  } else {
    lines.push('', '各类最新一条：');
    for (const e of latestByKind(events)) {
      const parts = [e.kind, e.status, when(e.at), freshWord(e, one.textHash), e.summary].filter(Boolean);
      lines.push(`- ${parts.join(' · ')}`);
    }
    const recent = events.slice(-limit).reverse();
    lines.push('', `原样（新的在前，${recent.length < events.length ? `最近 ${recent.length} 条，共 ${events.length} 条` : `共 ${events.length} 条`}）：`);
    for (const e of recent) {
      lines.push(JSON.stringify(e));
    }
  }
  if (one.bad.length > 0) {
    lines.push('', `（第 ${one.bad.join('、')} 行读不懂，跳过了）`);
  }
  return lines.join('\n');
}

function renderList(all: ChapterLedger[], args: Record<string, unknown>): string {
  const kind = text(args.kind);
  const status = text(args.status);
  const changed = text(args.changed);
  const picked = all.filter((one) => {
    if (!kind) {
      return true;
    }
    const latest = latestByKind(one.events).find((e) => e.kind === kind);
    if (!latest) {
      return false;
    }
    if (status && latest.status !== status) {
      return false;
    }
    if (changed) {
      const cur = isCurrent(latest, one.textHash);
      return changed === 'yes' ? cur === false : cur === true;
    }
    return true;
  });
  const filters = [
    kind ? `kind=${kind}` : '',
    status ? `status=${status}` : '',
    changed ? `changed=${changed}` : '',
    rangeText(toInt(args.from), toInt(args.to)),
  ].filter(Boolean);
  const head = `章节履历：${all.length} 章有记录${filters.length > 0 ? `，按 ${filters.join('、')} 筛出 ${picked.length} 章` : ''}。`;
  if (picked.length === 0) {
    return `${head}${all.length === 0 ? '记一笔用 ledger append。' : ''}`;
  }
  const lines = [head, '每一类最新一条：结论、时间、对着此刻的正文（当前）还是之后改过（改过）。看全部用 show。'];
  for (const one of picked.slice(0, LIST_LIMIT)) {
    const latest = kind ? latestByKind(one.events).filter((e) => e.kind === kind) : latestByKind(one.events);
    const cells = latest.map((e) => {
      const cur = isCurrent(e, one.textHash);
      return `${e.kind}=${e.status ?? '-'} ${when(e.at, true)} ${cur === undefined ? '?' : cur ? '当前' : '改过'}`;
    });
    const extra = one.error ? '（履历读不出来）' : one.bad.length > 0 ? `（${one.bad.length} 行读不懂）` : '';
    lines.push(`- chapter:${one.chapter.order} ${one.chapter.title} · ${cells.join(' · ')}${extra}`);
  }
  if (picked.length > LIST_LIMIT) {
    lines.push(`只列了前 ${LIST_LIMIT} 章，还有 ${picked.length - LIST_LIMIT} 章：用 from / to 缩小范围。`);
  }
  return lines.join('\n');
}

function rangeText(from?: number, to?: number): string {
  if (from === undefined && to === undefined) {
    return '';
  }
  return `第 ${from ?? 1}–${to ?? '末'} 章`;
}

function toInt(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) ? n : undefined;
}
