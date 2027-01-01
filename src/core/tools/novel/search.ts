/**
 * `search` —— 全文检索。`workspace/search.ts` 的薄包装，命中写成对象名：`chapter:12#48  原文`（设计稿 3.4）。
 *
 * 作者问「主角前面说过他没去过北境吗」，从前只能靠他自己手动 `@` 引用几章原文，跨章对账根本做不了。零模型调用的朴素扫描
 * 一上来就解决它——与「新鲜度只靠 hash 传播」（第 18 条）是同一条取舍：能用确定性方法算出来的，不花 token。
 *
 * 几件必须做对的事：
 *
 * 1. **`dropped > 0` 一定写进返回文本**（第 2 条）。模型看到「命中 2 处」会当成「全书只有 2 处」，然后据此断言主角从没提过
 *    北境——而真相是第 40 处被上限截掉了。
 * 2. **按章号升序**（`workspace/search.ts` 已经这么排了，这里只是不去打乱它）。作者问的是「他**前面**说过吗」。
 * 3. **种类与章号区间在扫描之前按路径筛**（`accept` 谓词，零 I/O），不在命中之后筛：后筛的话，被筛掉的命中先吃掉
 *    `limit` / 每份文件的名额，丢弃数也算错。
 * 4. **不搜草稿**（第 10 条同理：草稿是作者的工作底稿，不是书的内容）与元数据目录里的旧遗留文件。审核指南（`review`）、
 *    批注（`annotation`）、敏感词表（`sensitive`）缺省也不搜、点名才搜：前者是写审隔离（写手顺手一搜不该搜出审核的反例与
 *    踩坑清单），后两种不是书的内容，只在查改名漏网这类要翻遍全书时用得上。
 * 5. 给了 `from` / `to` 时，没有章号的种类（角色卡、设定……）缺省不搜，点名了才搜、且不受区间限制：查「前面说过没有」
 *    （`to=N-1`）时，角色卡与设定条目可能写着后文的事，混进来等于剧透。
 * 6. **拿得全**：缺省那一屏求广（每份最多 {@link SEARCH_PER_FILE} 条），给了 `offset` 就是逐条翻页、不再限每份几条，
 *    照末尾写的下一个 `offset` 翻到底就是全部；`count=true` 只报每份文件各几次，合计永远是全部的。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { bool, int, objectSchema, str, strArray } from '../schema';
import { formatTarget } from '../../workspace';
import type { PathKind, SearchOrder, TargetIndex } from '../../workspace';
import type { NovelProject } from '../../model/project';
import { isLooseFile } from './catalog';
import { loadTargetIndex } from './locator';

/** 一次最多返回几条命中。 */
export const SEARCH_LIMIT = 40;
/** 每个文件最多几条，免得一份长文档吃掉全部名额。给了 `offset`（逐条翻页）时不限。 */
export const SEARCH_PER_FILE = 4;
/** `count=true` 一次最多列几份文件（一份一行，很短）。 */
export const SEARCH_COUNT_LIMIT = 200;

/** `kinds` 认的种类：对象种类名，`file` 是对象以外的作者文件（与 `catalog scope=file` 同一个判据）。 */
export const SEARCH_KINDS = ['config', 'premise', 'style', 'review', 'global', 'chapter', 'plot', 'character', 'lore', 'thread', 'annotation', 'sensitive', 'file'] as const;
type SearchKind = (typeof SEARCH_KINDS)[number];

/** 只在点名时才搜的种类（文件头第 4 条）。 */
const NAMED_ONLY: ReadonlySet<SearchKind> = new Set<SearchKind>(['review', 'annotation', 'sensitive']);
/** 不给 kinds 时搜的种类。 */
const DEFAULT_KINDS: readonly SearchKind[] = SEARCH_KINDS.filter((k) => !NAMED_ONLY.has(k));

/**
 * 旧名静默照认（拿着老提示词来的 agent 不必为改名白跑一趟）：从前按产物种类（`ArtifactKind`）点名，`outline`（情节大纲）
 * 是各章细纲梗概的汇总、没有文件，搜细纲就是。键一律小写比。
 */
const ALIASES: Readonly<Record<string, readonly SearchKind[]>> = {
  setting: ['config', 'premise'],
  globalsummary: ['global'],
  threads: ['thread'],
  annotations: ['annotation'],
  other: ['file'],
  outline: ['plot'],
};

/** 有章号、受 from / to 限制的种类。 */
const NUMBERED: ReadonlySet<SearchKind> = new Set<SearchKind>(['chapter', 'plot']);

export const searchTool: ToolDef = {
  name: 'search',
  description:
    '全文搜索，命中写成「对象名#行号  原文」（如 chapter:12#48，原样可交给 read）。' +
    '这是普通全文检索，不是按章切片的安全读取：不传 to 或在 kinds 里点名无章号文件（角色卡、设定、叙事线、全局大纲等）时，结果可能包含后文内容与暗设；写第 N 章防剧透请对正文/细纲传 to=N-1，角色与设定请用 brief。' +
    '默认 order=earliest 按章号升序（无章号文件在后），查最近变化时显式传 order=latest 按章号降序且单文件内优先留末几处（无章号文件仍在后）。' +
    '默认按字面量搜，regex=true 才当正则。' +
    `kinds 限定种类，可多个：${SEARCH_KINDS.join(' / ')}（缺省全搜，不含草稿，也不含 review 审核指南、annotation 批注、sensitive 敏感词表，这三种点名才搜）；` +
    'from / to 限定章号（只搜这几章的正文与细纲，查「前面说过没有」用 to=N-1；同时要搜角色卡、设定这类没有章号的，在 kinds 里点名）。' +
    `不给 offset 时一次最多 ${SEARCH_LIMIT} 条、每份文件最多 ${SEARCH_PER_FILE} 条；` +
    '超上限时回执会分开说明单文件限条与全局上限各省略哪一头，那时不要断言「全书只有这几处」。' +
    '要拿全（如查改名有没有漏网）：count=true 只报每份文件各几次（计数不随方向改变）；offset=0 起逐条翻页，不限每份条数，照末尾写的 offset 保持同一 order 翻到底。',
  parameters: objectSchema(
    {
      pattern: str('要找的字符串（或正则）。'),
      kinds: strArray(`限定种类，可多个。可用值：${SEARCH_KINDS.join(' / ')}。缺省全搜（不含草稿、review、annotation、sensitive）。`),
      from: int('只搜第 from 章起的正文与细纲。'),
      to: int('只搜到第 to 章为止的正文与细纲（查「前面说过没有」用 to=N-1）。'),
      order: str(
        '排序与截断方向：earliest 从最早章往后（缺省）；latest 从最近章往前，查最近变化时显式选用（单文件内也优先留末几处，无章号文件仍在后）。',
        ['earliest', 'latest']
      ),
      regex: bool('把 pattern 当正则。缺省 false（按字面量搜）。'),
      count: bool('只报每份文件命中几次，不列原文；合计永远是全部的。缺省 false。'),
      offset: int(
        '逐条翻页：跳过前几条，第一页给 0，之后照结果末尾写的填；count=true 时按文件翻。翻页途中改掉命中处，后面的会往前挪，先翻完再改。'
      ),
      limit: int(`最多返回几条，上限 ${SEARCH_LIMIT}；count=true 时是最多列几份文件，上限 ${SEARCH_COUNT_LIMIT}。`),
    },
    ['pattern']
  ),

  check: checkSearchArgs,

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const pattern = typeof args.pattern === 'string' ? args.pattern : '';
    if (!pattern.trim()) {
      return { text: '', error: 'pattern 是必填的：给一个要找的字符串。' };
    }
    // 不经注册表直接调也兜一次。
    const issue = checkSearchArgs(args);
    if (issue) {
      return { text: '', error: issue };
    }
    const picked = pickKinds(args.kinds);
    const range = rangeOf(args);
    const counting = args.count === true;
    const order: SearchOrder = args.order === 'latest' ? 'latest' : 'earliest';
    const cap = counting ? SEARCH_COUNT_LIMIT : SEARCH_LIMIT;
    const limit = Math.min(cap, Math.max(1, toInt(args.limit) ?? cap));
    const paging = present(args.offset);
    const offset = toInt(args.offset) ?? 0;
    const project = ctx.project;

    const r = await ctx.workspace.search(pattern, {
      accept: (k, rel) => accepts(project, k, rel, picked, range),
      regex: args.regex === true,
      perFile: paging ? Infinity : SEARCH_PER_FILE,
      limit,
      offset: counting ? 0 : offset,
      order,
      // 上下文行不带：agent 拿到对象名与行号之后可以自己 read 那一段，而前后文乘以 40 条就是几千 token 的重复内容。
      context: 0,
    });

    // 同号多份正文、孤儿细纲用章号点不准：带上两份列表，换算不成对象名的退回路径（formatTarget 的口径）。
    const index = await loadTargetIndex(project);
    const totalLines = r.files.reduce((n, f) => n + f.lines, 0);
    const totalTimes = r.files.reduce((n, f) => n + f.times, 0);
    const orderLabel = order === 'latest' ? '最近优先' : '最早优先';
    const headSide = order === 'latest' ? '更近一头' : '更早一头';
    const tailSide = order === 'latest' ? '更早一头' : '更晚一头';
    const lines: string[] = [];
    const foot: string[] = [];
    let detail: string;
    if (counting) {
      const page = r.files.slice(offset, offset + limit);
      lines.push(...page.map((f) => `${nameOf(project, f, index)}  ${f.times} 次（${f.lines} 行）`));
      const pageSpan = spanOf(page.map((f) => nameOf(project, f, index)));
      const skipped = offset > 0 && page.length > 0 ? `，已跳过${headSide} ${offset} 份` : '';
      foot.push(
        `（${r.files.length} 份文件，共 ${totalTimes} 次（${totalLines} 行）${pageSpan ? `，${pageSpan}` : ''}，${orderLabel}，每份不限条数${skipped}，扫了 ${r.scanned} 个文件）`
      );
      foot.push(...pageNote(offset, page.length, r.files.length, '份', order));
      detail = `${r.files.length} 份文件 ${totalTimes} 次`;
    } else {
      // 批注文件里的行号没有用处（read 读的是被批的那一份），不写。
      const hitRefs = r.hits.map((h) => `${nameOf(project, h, index)}${h.kind === 'annotation' ? '' : `#${h.line}`}`);
      lines.push(...r.hits.map((h, i) => `${hitRefs[i]}  ${h.text.trim()}`));
      const hitSpan = spanOf(hitRefs);
      if (paging) {
        const skipped = offset > 0 && r.hits.length > 0 ? `，已跳过${headSide} ${offset} 条` : '';
        foot.push(
          r.hits.length > 0
            ? `（第 ${offset + 1}–${offset + r.hits.length} 条，共 ${totalLines} 条，${hitSpan}，${orderLabel}，每份不限条数${skipped}，扫了 ${r.scanned} 个文件）`
            : `（一共 ${totalLines} 条，${orderLabel}，每份不限条数，扫了 ${r.scanned} 个文件）`
        );
        foot.push(...pageNote(offset, r.hits.length, totalLines, '条', order));
      } else {
        const rangeInfo = hitSpan ? `，共 ${totalLines} 处，${hitSpan}` : '';
        foot.push(`（命中 ${r.hits.length} 处${rangeInfo}，${orderLabel}，每份最多 ${SEARCH_PER_FILE} 条，扫了 ${r.scanned} 个文件）`);
      }
      detail = `${r.hits.length} 处命中${r.hits.length < totalLines ? `，共 ${totalLines}` : ''}`;
    }
    if (range) {
      foot.push(rangeNote(picked, range));
    }
    if (!range || range.to === undefined) {
      foot.push('提示：普通全文检索未按章切片，可能含后文与暗设；查第 N 章前正文/细纲请传 to=N-1，按章边界读角色/设定请用 brief。');
    }
    const cut = r.perFileDropped + r.limitDropped;
    if (!counting && !paging && cut > 0) {
      // 不静默截断。模型据此知道「这不是全部」，别拿它当全书结论。
      const reasons: string[] = [];
      if (r.perFileDropped > 0) {
        const cappedFiles = r.files.filter((f) => f.lines > SEARCH_PER_FILE).length;
        const inFileSide = order === 'latest' ? '更早的' : '更晚的';
        reasons.push(`${cappedFiles} 份文件触达每份 ${SEARCH_PER_FILE} 条上限，省略文件内${inFileSide} ${r.perFileDropped} 条`);
      }
      if (r.limitDropped > 0) {
        reasons.push(`全局 ${limit} 条上限省略${tailSide} ${r.limitDropped} 条`);
      }
      const switchHint = order === 'latest' ? '查早期首次出现传 order=earliest' : '查最近变化传 order=latest';
      const pageHint =
        order === 'latest'
          ? '传 offset=0 且保持 order=latest 从最近起逐条翻页（不限每份条数）'
          : '传 offset=0 从头逐条翻页（不限每份条数）';
      foot.push(
        `⚠ 因超上限丢弃 ${cut} 条（${reasons.join('；')}）——这不是全部命中：${switchHint}；拿全结果${pageHint}，或 count=true 看每份文件各几次，或缩小 kinds 或 from / to 再搜一次。`
      );
    }
    if (r.oversize.length > 0) {
      foot.push(`⚠ ${r.oversize.length} 份文件太大没搜，里面有没有不知道：${r.oversize.map((rel) => formatTarget(project, rel, index)).join('、')}`);
    }
    if (r.files.some((f) => f.kind === 'annotation')) {
      foot.push('批注的全文与处理要求用 annotations open target=被批的那一份 看。');
    }
    if (r.note) {
      foot.push(`⚠ ${r.note}`);
    }
    if (r.files.length === 0) {
      lines.push('（没有命中）');
    }

    return {
      text: [...lines, ...foot].join('\n'),
      display: { title: `search「${clip(pattern)}」`, detail },
    };
  },
};

/** 命中的那一份叫什么：对象名；批注写成被批的那一份（批注文件自己的路径 agent 用不上，`annotations open` 认的是被批的）。 */
function nameOf(project: NovelProject, f: { rel: string; kind: PathKind['kind'] }, index: TargetIndex): string {
  const annotated = f.kind === 'annotation' ? project.annotatedPathOf(f.rel) : undefined;
  return annotated === undefined ? formatTarget(project, f.rel, index) : `${formatTarget(project, annotated, index)} 的批注`;
}

/** 翻页的那一句：还有几条、下一页的 offset；翻过了头时说一声。到底了不说。 */
function pageNote(offset: number, shown: number, total: number, unit: string, order: SearchOrder): string[] {
  const next = offset + shown;
  if (shown === 0 && total > 0) {
    return [`offset=${offset} 已经超出，后面没有了。`];
  }
  if (next >= total) {
    return [];
  }
  const tailSide = order === 'latest' ? '更早一头' : '更晚一头';
  const keep = order === 'latest' ? '（保持 order=latest）' : '';
  return [`还有 ${total - next} ${unit}没列（${tailSide}）：接着看传 offset=${next}${keep}。`];
}

/** 这一页实际展示的首尾位置；没有命中返回空串。 */
function spanOf(refs: readonly string[]): string {
  if (refs.length === 0) {
    return '';
  }
  return refs.length === 1 ? `显示 ${refs[0]}` : `显示 ${refs[0]} 至 ${refs[refs.length - 1]}`;
}

interface Picked {
  kinds: ReadonlySet<SearchKind>;
  /** kinds 是调用方点名的（不是缺省的全部）。 */
  named: boolean;
  bad: string[];
}

/** 认 kinds：对象种类名与旧名都认；认不出的收进 `bad`（{@link checkSearchArgs} 据此报错，不当没限定——名字表很短，报错比悄悄放宽更不误导）。 */
function pickKinds(raw: unknown): Picked {
  const words = Array.isArray(raw) ? raw.map((k) => (typeof k === 'string' ? k.trim() : '')).filter(Boolean) : [];
  if (words.length === 0) {
    return { kinds: new Set(DEFAULT_KINDS), named: false, bad: [] };
  }
  const kinds = new Set<SearchKind>();
  const bad: string[] = [];
  for (const w of words) {
    const lower = w.toLowerCase();
    const direct = SEARCH_KINDS.find((k) => k === lower);
    const alias = ALIASES[lower];
    if (direct) {
      kinds.add(direct);
    } else if (alias) {
      alias.forEach((k) => kinds.add(k));
    } else {
      bad.push(w);
    }
  }
  return { kinds, named: true, bad };
}

function present(v: unknown): boolean {
  return v !== undefined && v !== null;
}

/** 参数对不对（零 I/O）：kinds 都认得；from / to / offset 是 ≥ 0 的整数、from 不大于 to。 */
function checkSearchArgs(args: Record<string, unknown>): string | undefined {
  const { bad } = pickKinds(args.kinds);
  if (bad.length > 0) {
    const draft = bad.some((b) => b.toLowerCase() === 'draft') ? '草稿是作者的工作底稿，不在搜索范围里。' : '';
    return `kinds 里不认识：${bad.join('、')}。可用的是：${SEARCH_KINDS.join(' / ')}。${draft}`;
  }
  for (const key of ['from', 'to', 'offset'] as const) {
    const v = args[key];
    if (present(v) && !(typeof v === 'number' && Number.isInteger(v) && v >= 0)) {
      return `${key} 要是 ≥ 0 的整数${key === 'offset' ? '' : '章号'}。`;
    }
  }
  if (typeof args.from === 'number' && typeof args.to === 'number' && args.from > args.to) {
    return `from（${args.from}）比 to（${args.to}）大。`;
  }
  if (present(args.order) && args.order !== 'earliest' && args.order !== 'latest') {
    return 'order 只能是：earliest / latest。';
  }
  return undefined;
}

interface Range {
  from?: number;
  to?: number;
}

function rangeOf(args: Record<string, unknown>): Range | undefined {
  const from = typeof args.from === 'number' ? args.from : undefined;
  const to = typeof args.to === 'number' ? args.to : undefined;
  return from === undefined && to === undefined ? undefined : { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
}

function rangeText(r: Range): string {
  if (r.from !== undefined && r.to !== undefined) {
    return r.from === r.to ? `第 ${r.from} 章` : `第 ${r.from}–${r.to} 章`;
  }
  return r.from !== undefined ? `第 ${r.from} 章及以后` : `第 ${r.to} 章及以前`;
}

/** 给了 from / to 时页脚说清楚区间管到了谁：有章号的按区间搜，没章号的点名了才搜、且不受区间限制。 */
function rangeNote(picked: Picked, range: Range): string {
  const numbered = [...picked.kinds].filter((k) => NUMBERED.has(k));
  const unnumbered = [...picked.kinds].filter((k) => !NUMBERED.has(k));
  const scoped = numbered.length > 0 ? `${numbered.join('、')} 只搜了${rangeText(range)}` : '';
  if (!picked.named) {
    return `${scoped}；角色卡、设定这类没有章号的要在 kinds 里点名才搜。`;
  }
  const free =
    unnumbered.length > 0
      ? `${unnumbered.join('、')} 没有章号，不受 from / to 限制（普通全文检索，非按章切片，可能含后文与暗设；按章边界读角色/设定请用 brief）`
      : '';
  return `${[scoped, free].filter(Boolean).join('；')}。`;
}

/** 路径的种类 → 搜索种类。草稿、章节履历、元数据目录里认不出的文件没有对应的种类（缺省不搜，点名也搜不到）。 */
function searchKindOf(project: NovelProject, k: PathKind, rel: string): SearchKind | undefined {
  switch (k.kind) {
    case 'setting':
      return k.doc === 'premise' ? 'premise' : 'config';
    case 'style':
      return 'style';
    case 'review':
      return 'review';
    case 'globalSummary':
      return 'global';
    case 'threads':
      return 'thread';
    case 'chapter':
    case 'plot':
    case 'character':
    case 'lore':
    case 'annotation':
    case 'sensitive':
      return k.kind;
    case 'other':
      return isLooseFile(project, rel) ? 'file' : undefined;
    default:
      return undefined;
  }
}

/** 扫描前的过滤（{@link searchTool} 文件头第 3、5 条）。 */
function accepts(project: NovelProject, k: PathKind, rel: string, picked: Picked, range: Range | undefined): boolean {
  const kind = searchKindOf(project, k, rel);
  if (!kind || !picked.kinds.has(kind)) {
    return false;
  }
  if (!range) {
    return true;
  }
  if (!NUMBERED.has(kind)) {
    return picked.named;
  }
  return k.no !== undefined && (range.from === undefined || k.no >= range.from) && (range.to === undefined || k.no <= range.to);
}

function toInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 20 ? `${one.slice(0, 20)}…` : one;
}
