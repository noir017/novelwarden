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
 * 4. **缺省不搜草稿**（第 10 条同理：草稿是作者的工作底稿，不是书的内容），也不搜批注、敏感词表与元数据目录里的旧遗留文件。
 *    审核指南（`review`）缺省也不搜、点名 `kinds=review` 才搜（写审隔离：写手顺手一搜不该搜出审核的反例与踩坑清单）。
 * 5. 给了 `from` / `to` 时，没有章号的种类（角色卡、设定……）缺省不搜，点名了才搜、且不受区间限制：查「前面说过没有」
 *    （`to=N-1`）时，角色卡与设定条目可能写着后文的事，混进来等于剧透。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { bool, int, objectSchema, str, strArray } from '../schema';
import { formatTarget } from '../../workspace';
import type { PathKind } from '../../workspace';
import type { NovelProject } from '../../model/project';
import { isLooseFile } from './catalog';
import { loadTargetIndex } from './locator';

/** 一次最多返回几条命中。 */
export const SEARCH_LIMIT = 40;
/** 每个文件最多几条，免得一份长文档吃掉全部名额。 */
export const SEARCH_PER_FILE = 4;

/** `kinds` 认的种类：对象种类名，`file` 是对象以外的作者文件（与 `catalog scope=file` 同一个判据）。 */
export const SEARCH_KINDS = ['config', 'premise', 'style', 'review', 'global', 'chapter', 'plot', 'character', 'lore', 'thread', 'file'] as const;
type SearchKind = (typeof SEARCH_KINDS)[number];

/** 只在点名时才搜的种类（文件头第 4 条：审核指南写审隔离）。 */
const NAMED_ONLY: ReadonlySet<SearchKind> = new Set<SearchKind>(['review']);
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
  other: ['file'],
  outline: ['plot'],
};

/** 有章号、受 from / to 限制的种类。 */
const NUMBERED: ReadonlySet<SearchKind> = new Set<SearchKind>(['chapter', 'plot']);

export const searchTool: ToolDef = {
  name: 'search',
  description:
    '全文搜索，命中写成「对象名#行号  原文」（如 chapter:12#48，原样可交给 read），按章号升序。' +
    '默认按字面量搜，regex=true 才当正则。' +
    `kinds 限定种类，可多个：${SEARCH_KINDS.join(' / ')}（缺省全搜，不含草稿与 review 审核指南；审核时点名 kinds=review）；` +
    'from / to 限定章号（只搜这几章的正文与细纲，查「前面说过没有」用 to=N-1；同时要搜角色卡、设定这类没有章号的，在 kinds 里点名）。' +
    `一次最多 ${SEARCH_LIMIT} 条、每份文件最多 ${SEARCH_PER_FILE} 条；` +
    '有命中因超上限被丢时会明说丢了几条，那时不要断言「全书只有这几处」。',
  parameters: objectSchema(
    {
      pattern: str('要找的字符串（或正则）。'),
      kinds: strArray(`限定种类，可多个。可用值：${SEARCH_KINDS.join(' / ')}。缺省全搜（不含草稿与 review）。`),
      from: int('只搜第 from 章起的正文与细纲。'),
      to: int('只搜到第 to 章为止的正文与细纲（查「前面说过没有」用 to=N-1）。'),
      regex: bool('把 pattern 当正则。缺省 false（按字面量搜）。'),
      limit: int(`最多返回几条，上限 ${SEARCH_LIMIT}。`),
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
    const limit = Math.min(SEARCH_LIMIT, Math.max(1, toInt(args.limit) ?? SEARCH_LIMIT));
    const project = ctx.project;

    const r = await ctx.workspace.search(pattern, {
      accept: (k, rel) => accepts(project, k, rel, picked, range),
      regex: args.regex === true,
      perFile: SEARCH_PER_FILE,
      limit,
      // 上下文行不带：agent 拿到对象名与行号之后可以自己 read 那一段，而前后文乘以 40 条就是几千 token 的重复内容。
      context: 0,
    });

    // 同号多份正文、孤儿细纲用章号点不准：带上两份列表，换算不成对象名的退回路径（formatTarget 的口径）。
    const index = await loadTargetIndex(project);
    const lines = r.hits.map((h) => `${formatTarget(project, h.rel, index)}#${h.line}  ${h.text.trim()}`);
    const foot = [`（命中 ${r.hits.length} 处，扫了 ${r.scanned} 个文件）`];
    if (range) {
      foot.push(rangeNote(picked, range));
    }
    if (r.dropped > 0) {
      // 不静默截断。模型据此知道「这不是全部」，别拿它当全书结论。
      foot.push(`⚠ 因超上限丢弃 ${r.dropped} 条——这不是全部命中，缩小 kinds 或 from / to 再搜一次。`);
    }
    if (r.note) {
      foot.push(`⚠ ${r.note}`);
    }
    if (r.hits.length === 0) {
      lines.push('（没有命中）');
    }

    return {
      text: [...lines, ...foot].join('\n'),
      display: {
        title: `search「${clip(pattern)}」`,
        detail: `${r.hits.length} 处命中${r.dropped > 0 ? `，丢弃 ${r.dropped}` : ''}`,
      },
    };
  },
};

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

/** 参数对不对（零 I/O）：kinds 都认得；from / to 是 ≥ 0 的整数、from 不大于 to。 */
function checkSearchArgs(args: Record<string, unknown>): string | undefined {
  const { bad } = pickKinds(args.kinds);
  if (bad.length > 0) {
    const draft = bad.some((b) => b.toLowerCase() === 'draft') ? '草稿是作者的工作底稿，不在搜索范围里。' : '';
    return `kinds 里不认识：${bad.join('、')}。可用的是：${SEARCH_KINDS.join(' / ')}。${draft}`;
  }
  for (const key of ['from', 'to'] as const) {
    const v = args[key];
    if (present(v) && !(typeof v === 'number' && Number.isInteger(v) && v >= 0)) {
      return `${key} 要是 ≥ 0 的整数章号。`;
    }
  }
  if (typeof args.from === 'number' && typeof args.to === 'number' && args.from > args.to) {
    return `from（${args.from}）比 to（${args.to}）大。`;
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
  const free = unnumbered.length > 0 ? `${unnumbered.join('、')} 没有章号，不受 from / to 限制` : '';
  return `${[scoped, free].filter(Boolean).join('；')}。`;
}

/** 路径的种类 → 搜索种类。草稿、批注、敏感词表、元数据目录里认不出的文件没有对应的种类（缺省不搜，点名也搜不到）。 */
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
