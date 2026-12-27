/**
 * `read` —— 读一个对象（或其中一节）的原文，带行号。寻址走 locator（对象名 → 文件），读盘走 `Workspace.read`。
 *
 * **行号一律是文件的真实行号**（按 `/\r?\n/` 切，与 `Workspace.read` 同一个口径）：`#小节` 只回那一节，但第一行仍标它在
 * 文件里的第几行——agent 拿其中一行去 `edit` 的 `old`，或拿行号接着 `offset` 读，都对得上。小节的范围与 `edit #小节`
 * 用同一个 `sectionSpan`（model/markdown.ts），认标题用同一个 `sectionMatchOf`（locator）。`#48` 是行号锚：搜索命中
 * `chapter:12#48` 原样交回来就从第 48 行读（设计稿 9.2 第 1 条）。
 *
 * 两条上限**取先到的那一个**：400 行 / 20000 字符。行数管的是散文式的 markdown（细纲、角色卡），字符数管的是「一行三千字」的
 * 正文——只按行数截的话，一章正文常常是三行，一次就把整章塞进 agent 上下文了。截断必须写在返回文本里（第 2 条）：模型不知道
 * 自己只看了一半，会拿着半份正文去下结论。
 *
 * **认不出、不存在、越界都返回 `error` 而不是抛**（第 1 条）：模型看得到 error，据此换个写法重试。基础文档（config / premise /
 * style / review / global）例外：一本书一份、可能本来就没建（审核指南是可选的），还没有不算错，与「小节还没有」同一个说法。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { int, objectSchema, str } from '../schema';
import { WsError, describeTarget } from '../../workspace';
import { frontmatterFieldSpan, sectionSpan, sectionSpans } from '../../model/markdown';
import { hash } from '../../model/fs';
import { openAnnotationCount } from '../../views/annotations';
import { isDocKind, isTargetError, loadTargetIndex, parseTarget, resolveForRead, sectionMatchOf, sectionsOf } from './locator';
import type { ResolvedTarget } from './locator';
import { isCandidateTarget, readCandidateTarget } from './candidateTarget';

/** 一次最多读几行。 */
export const READ_LINE_LIMIT = 400;
/** 一次最多读多少字符。正文常常一行几千字，只按行数截等于不截。 */
export const READ_CHAR_LIMIT = 20000;

export const readTool: ToolDef = {
  name: 'read',
  description:
    '读一个对象或其中一节，带行号（文件里的真实行号，edit 照着用）。' +
    'target 是对象名：config、premise、style、review（审核指南，只给审核用）、global、chapter:N（正文）、plot:N（细纲）、character:名、lore:名 或 lore:分类/名、thread:名，' +
    '可带 #小节 只读那一节（如 plot:12#连续性事实、review#逻辑审核），也可带 #行号 从那一行读起（搜索命中的 chapter:12#48 原样可用）；' +
    '基础文档还没建时不报错，回一句怎么建；' +
    '对象以外的文件传工程内相对路径。返回的首行写明读的是什么，正文还带 16 位正文指纹（记 ledger 时填 textHash）。' +
    `一次最多 ${READ_LINE_LIMIT} 行或 ${READ_CHAR_LIMIT} 字符（取先到的），截断时说明还剩哪几行、用 offset 接着读；` +
    'offset 是起始行号，负数从末尾倒数（-50 是最后 50 行）；limit 是最多读几行。' +
    '章节候选稿写 candidate:编号@版本，同一版本读到的永远是同一份。',
  parameters: objectSchema(
    {
      target: str('要读的对象名（如 chapter:12、plot:12#梗概、character:林默），或对象以外文件的工程内相对路径。'),
      offset: int('起始行号，从 1 开始；负数从末尾倒数，-50 是最后 50 行。带 #小节 时只在这一节里数。'),
      limit: int(`最多读几行。留空按上限 ${READ_LINE_LIMIT} 行。`),
    },
    ['target']
  ),

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    if (isCandidateTarget(args.target)) {
      return readCandidateTarget(ctx, args, { lines: READ_LINE_LIMIT, chars: READ_CHAR_LIMIT });
    }
    const parsed = parseTarget(args.target);
    if (isTargetError(parsed)) {
      return { text: '', error: parsed.error };
    }
    const r = await resolveForRead(ctx.project, parsed);
    if (isTargetError(r)) {
      // 路径猜错了：指一条找得到东西的路（对象名的报错 locator 已经指了 catalog）。
      const hint = parsed.kind === 'file' && !r.error.includes('catalog') ? '可以用 catalog 看看有什么，或用 search 找找。' : '';
      return { text: '', error: `${r.error}${hint}` };
    }
    if (!r.exists) {
      if (isDocKind(r.kind)) {
        // 基础文档还没建：不算错（第 1 条），说一句怎么建；分小节的给出按节写的写法。
        const sections = sectionsOf(r.kind);
        const bySection = sections.length > 0 ? `，或按节写 ${sections.map((x) => `${r.canonical}#${x}`).join(' / ')}` : '';
        return {
          text: `（${r.label}还没有：${r.canonical} 不存在。要建就 write target=${r.canonical}${bySection}）`,
          display: { title: `read ${r.relPath}`, detail: '还没有' },
        };
      }
      return { text: '', error: `${r.label}还没有（${r.canonical}）。要建就 write target=${r.canonical}。` };
    }
    const offsetArg = toInt(args.offset);
    if (r.line !== undefined && offsetArg !== undefined && offsetArg !== r.line) {
      return { text: '', error: `行号写了两处（#${r.line} 与 offset=${offsetArg}），留一个。` };
    }

    let full: string;
    try {
      full = (await ctx.workspace.read(r.relPath)).text;
    } catch (err) {
      return { text: '', error: describe(err, r.relPath) };
    }
    const lines = splitLines(full);
    const total = lines.length;

    // 首行：对象名（正文带上真实路径，元数据目录里的只给对象名，设计稿 3.4）；对象以外的文件就是路径。
    // 章节与细纲要带两份列表，同号多份、孤儿细纲才认得出来（认出来就退回路径）。
    const index = r.kind === 'chapter' || r.kind === 'plot' ? await loadTargetIndex(ctx.project) : undefined;
    const name = describeTarget(ctx.project, r.relPath, index);
    const win = windowOf(full, lines, r);
    if (typeof win === 'string') {
      return { text: '', error: win };
    }
    if ('missing' in win) {
      // 小节名合法、文件里没有：不算错（第 1 条），说一句怎么补。
      const what = r.field ? `${win.missing} 字段` : `「${win.missing}」这一节`;
      return {
        text: [name, ...r.notes, `（还没有${what}；要补就 write target=${r.canonical}#${win.missing}）`].join('\n'),
        display: { title: `read ${r.relPath}`, detail: '0 行' },
      };
    }
    const { lo, hi } = win;
    // 正文的首行带正文指纹（与 `Chapter.contentHash` 同一个口径）：外部工具测完一章记履历时，用它说明测的是哪一版（ledger）。
    const fingerprint = r.kind === 'chapter' ? ` · 正文指纹 ${hash(full.trim())}` : '';
    const head = win.section ? `${name}#${win.section} · ${range(lo, hi)}` : `${name}${fingerprint}`;

    const want = Math.min(READ_LINE_LIMIT, Math.max(1, toInt(args.limit) ?? READ_LINE_LIMIT));
    const what = win.section ? `${r.canonical}#${win.section}` : r.canonical;
    const start = startOf(offsetArg ?? r.line, lo, hi, what, total);
    if (typeof start === 'string') {
      return { text: '', error: start };
    }

    // 字符上限：逐行累加，超了就停在上一行——切在行中间会让最后一行看起来像是原文就那么短。
    const kept: string[] = [];
    let chars = 0;
    for (let n = start; n <= hi && kept.length < want; n++) {
      const line = lines[n - 1];
      if (chars + line.length > READ_CHAR_LIMIT && kept.length > 0) {
        break;
      }
      kept.push(line);
      chars += line.length + 1;
    }

    const numbered = kept.map((line, i) => `${start + i}\t${line}`).join('\n');
    const lastRead = start - 1 + kept.length;
    const body = total === 0 ? '（空文件）' : numbered || '（这一节是空的）';
    const note =
      lastRead < hi
        ? win.section
          ? `\n（第 ${lastRead + 1}–${hi} 行未读，这一节是第 ${lo}–${hi} 行。用 offset=${lastRead + 1} 接着读）`
          : `\n（第 ${lastRead + 1}–${hi} 行未读，共 ${total} 行。用 offset=${lastRead + 1} 接着读）`
        : '';

    // 作者在这份上留了批注还没处理：提一句（只说数目，带标记的全文在 annotations open 里）。read 本身是文件原样，不插标记——
    // 插了的话照抄进 edit 的 old 就对不上。
    const open = await openAnnotationCount(ctx.project, r.relPath);
    const annotated =
      open > 0 ? `\n（作者在这份上留了 ${open} 条待处理的批注：annotations open target=${r.canonical} 看带标记的全文）` : '';

    return {
      text: `${[head, ...r.notes].join('\n')}\n${body}${note}${annotated}`,
      display: { title: `read ${r.relPath}`, detail: `${kept.length} 行` },
    };
  },
};

/**
 * 按行切，口径同 `Workspace.read`（`/\r?\n/`）。文件以换行结尾时最后那个空串不算一行：编辑器里看到的就是这么多行，
 * 前面各行的行号也不因此错位（空串只可能在最后）。
 */
function splitLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function range(lo: number, hi: number): string {
  return lo === hi ? `第 ${lo} 行` : `第 ${lo}–${hi} 行`;
}

/** 这一次能读的窗口（1 基、含两端）：整份 `[1, total]`；`#小节` 是标题行到节尾（去掉节尾的空行）；`#字段` 是 frontmatter 里那几行。 */
type Window = { lo: number; hi: number; section?: string } | { missing: string };

/** 窗口；小节出现两次是一句报错（歧义不猜，设计稿 3.3：给出两处的行号，由 agent 按行号读）。 */
function windowOf(text: string, lines: readonly string[], r: ResolvedTarget): Window | string {
  const total = lines.length;
  if (r.section === undefined || r.kind === 'file') {
    return { lo: 1, hi: total };
  }
  if (r.field) {
    // 与 write / edit 按字段改写同一个定位（model 的 frontmatterFieldSpan，0 基、end 不含）。r.section 已是
    // parseTarget 归一后的规范字段名，按解析器的口径区分大小写：磁盘上大小写写歪的键解析器本来也不认。
    const span = frontmatterFieldSpan(text, r.section);
    return span ? { lo: span.start + 1, hi: span.end, section: r.section } : { missing: r.section };
  }
  const match = sectionMatchOf(r.kind);
  const span = sectionSpan(text, r.section, match);
  if (span === 'dup') {
    const spans = sectionSpans(text, r.section, match).map((s) => range(s.start + 1, Math.min(s.end, total)));
    return `${r.canonical} 里有 ${spans.length} 个「${r.section}」：${spans.join('、')}。按行号读用 target=${r.canonical} 加 offset；合并请作者处理。`;
  }
  if (!span) {
    return { missing: r.section };
  }
  // 节尾到下一个标题之前常有一两个空行：不算进这一节，免得「未读」里报出几行空白。
  let hi = Math.min(span.end, total);
  while (hi > span.start + 1 && lines[hi - 1].trim() === '') {
    hi--;
  }
  return { lo: span.start + 1, hi, section: r.section };
}

/**
 * 起读的行号。缺省是窗口起点；负数从窗口末尾倒数（`-10` 是最后 10 行，绝对值超了落到窗口起点，不报错）；
 * 正数是文件的真实行号：落在窗口前面抬到起点，落在后面报错并写明窗口的范围。0 当 1。
 */
function startOf(offset: number | undefined, lo: number, hi: number, what: string, total: number): number | string {
  if (offset === undefined || total === 0 || hi < lo) {
    return lo;
  }
  if (offset < 0) {
    return Math.max(lo, hi + offset + 1);
  }
  const n = Math.max(1, offset);
  if (n > hi) {
    return lo === 1 && hi === total ? `第 ${n} 行超出了：${what} 共 ${total} 行。` : `第 ${n} 行不在 ${what}（${range(lo, hi)}）里。`;
  }
  return Math.max(lo, n);
}

function toInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : undefined;
}

/**
 * 异常 → 一句模型能照着改的话。`WsError` 的 message 本来就是人话（「文件不存在：…」），原样转述；意外异常给一句通用的，
 * 不把调用栈喂给模型。
 */
function describe(err: unknown, rel: string): string {
  if (err instanceof WsError) {
    return err.code === 'notFound' ? `${err.message}。可以用 catalog 看看有什么，或用 search 找找。` : err.message;
  }
  return `读 ${rel} 失败：${err instanceof Error ? err.message : String(err)}`;
}
