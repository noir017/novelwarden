/**
 * 全文检索。**零模型调用的朴素全文扫描**，三期的 `search` 工具吃它。
 *
 * ## 为什么值得单独一个函数
 *
 * 作者问「主角前面说过他没去过北境吗」，现在只能靠手动 `@` 引用几章原文，
 * 跨章对账根本做不了。把它做成 AI 功能等于每问一句烧一次钱，而且会给出
 * 看起来很像但没有依据的答案——与「新鲜度只靠 hash 传播，不调模型」
 * （AGENTS 第 18 条）是同一条取舍：能用确定性方法算出来的，不花 token。
 *
 * ## 四条实现约束
 *
 * 1. **跳过 `.trash/`、历史版本、内部文件与二进制**：回收站里躺着刚删掉的东西，搜出来等于没删；`.novelwarden/history/`
 *    是一份份被覆盖掉的旧稿（同一个理由：搜出来的不是现在的书）；工程库与会话记录（`isInternalPath`）不是作品内容；
 *    二进制读成 utf8 是一屏乱码。
 * 2. **单文件读入有上限**（复用 `MAX_EDITABLE_BYTES`），超了跳过并计入 `dropped`，路径另列在 `oversize`（翻页也拿不到它们）。
 * 3. **`dropped > 0` 时必须在返回值里说出来**（第 2 条：不静默截断）——
 *    三期的工具会把它转述给模型，模型不知道自己只看了一半会拿半份证据下结论。
 * 4. **默认按章号排序**，不按文件系统顺序：作者问「他前面说过吗」，
 *    时间线顺序才有意义。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { scoped } from '../runtime/logger';
import { decodeFileText } from '../model/importText';
import { NovelProject } from '../model/project';
import { ArtifactKind, PathKind, kindOfPath, normalizeRel } from './kind';
import { MAX_EDITABLE_BYTES, isInHistory, isInTrash, isInternalPath } from './guard';

const log = scoped('工作区');

/** 递归扫描的深度上限。与 project.ts 的 MAX_TREE_DEPTH 同一个数量级。 */
const MAX_DEPTH = 8;

/** 搜索排序与截断优先方向：`earliest` 从最早章往后（缺省），`latest` 从最近章往前。 */
export type SearchOrder = 'earliest' | 'latest';

export interface SearchOptions {
  /** 限定目录，缺省全工程。 */
  path?: string;
  /** 限定种类，如 `['chapter','plot']`。 */
  kinds?: ArtifactKind[];
  /**
   * 逐个文件的过滤：返回 false 的不读、不算进「扫了几个文件」。**扫描之前**就按路径判掉（零 I/O），
   * 不做命中后过滤——后过滤的话，被丢的文件先吃掉 `limit` / `perFile` 的名额，`dropped` 也会算错。
   * MCP 的 `search` 用它按对象种类与章号区间限定（tools/novel/search.ts）；与 `kinds` 同时给时两条都要过。
   */
  accept?: (kind: PathKind, rel: string) => boolean;
  /** 正则还是字面量。缺省字面量（作者搜的是人名地名，不是正则）。 */
  regex?: boolean;
  /** 每个文件最多返回几条命中。缺省 5；`Infinity` 不限（逐条翻页时用，名额不该挡住后面的）。 */
  perFile?: number;
  /** 总共最多返回几条。缺省 50。 */
  limit?: number;
  /** 排好序之后跳过前几条，缺省 0。跳过的不计进 `dropped`（调用方自己要跳的）。 */
  offset?: number;
  /** 命中行前后各带几行。缺省 1。 */
  context?: number;
  /** 排序与截断优先方向。缺省 `earliest`（章号升序、文件内行号升序，无章号在后）；`latest` 为章号降序、文件内末行优先、无章号仍在后。 */
  order?: SearchOrder;
}

export interface SearchHit {
  rel: string;
  kind: ArtifactKind;
  no?: number;
  /** 行号，从 1 开始。 */
  line: number;
  text: string;
  before?: string[];
  after?: string[];
}

/** 一份文件里命中了几处。不受 `perFile` / `limit` / `offset` 影响，永远是全部。 */
export interface SearchFileCount {
  rel: string;
  kind: ArtifactKind;
  no?: number;
  /** 几行命中。 */
  lines: number;
  /** 一共出现几次（一行里可以出现好几次）。 */
  times: number;
}

export interface SearchResult {
  hits: SearchHit[];
  /** 有命中的每一份文件各几处，顺序与 `hits` 同一个口径。 */
  files: SearchFileCount[];
  /** 太大、没有读的文件。 */
  oversize: string[];
  /** 扫了几个文件。 */
  scanned: number;
  /** 因为超上限（或文件太大）被丢掉了几条。**必须报出来**（第 2 条）。 */
  dropped: number;
  /** 因单文件 `perFile` 上限省略的命中行数（与 `limitDropped` 分开记，便于回执说明哪一头被限）。 */
  perFileDropped: number;
  /** 因全局 `limit` 上限省略的命中行数（扣掉 `offset` 与 `perFile` 之后仍放不下的）。 */
  limitDropped: number;
  /** 本次检索采用的排序方向。 */
  order: SearchOrder;
  /** 降级说明，如「正则写坏了，按字面量搜的」。有值时调用方要转述。 */
  note?: string;
}

/**
 * 扫一遍工程找命中行。**绝不抛**：读不动的文件跳过，坏正则降级成字面量。
 *
 * 这是常驻界面与 agent 工具共用的取数路径，一个权限错误不该让整次检索失败。
 */
export async function search(
  project: NovelProject,
  pattern: string,
  opts: SearchOptions = {}
): Promise<SearchResult> {
  const perFile = clampPositive(opts.perFile, 5);
  const limit = clampPositive(opts.limit, 50);
  const offset = clampPositive(opts.offset, 0);
  const context = Math.max(0, Math.trunc(opts.context ?? 1));
  const order: SearchOrder = opts.order === 'latest' ? 'latest' : 'earliest';
  const kinds = opts.kinds && opts.kinds.length > 0 ? new Set(opts.kinds) : undefined;

  if (!pattern) {
    return { hits: [], files: [], oversize: [], scanned: 0, dropped: 0, perFileDropped: 0, limitDropped: 0, order };
  }

  let note: string | undefined;
  // 一行里出现几次，0 是没命中。
  const literal = (line: string): number => (line.includes(pattern) ? line.split(pattern).length - 1 : 0);
  let timesIn = literal;
  if (opts.regex) {
    try {
      const re = new RegExp(pattern);
      const all = new RegExp(pattern, 'g');
      // 只匹配得到空串的写法（`^`、`x*`）也算这一行命中了一次。
      timesIn = (line) => (re.test(line) ? Math.max(1, [...line.matchAll(all)].filter((m) => m[0] !== '').length) : 0);
    } catch {
      // 坏正则不抛：降级成字面量并说出来。作者输错一个括号不该什么都搜不到，
      // 更不该只看到一句「出错了」。
      note = `正则「${pattern}」写不通，已按字面量搜索。`;
    }
  }

  // 限定目录：越界给空结果，不抛（这条路径来自前端与模型）。
  let rootRel = '';
  if (opts.path !== undefined && opts.path.trim() !== '') {
    const normalized = normalizeRel(opts.path);
    if (normalized === undefined) {
      return {
        hits: [],
        files: [],
        oversize: [],
        scanned: 0,
        dropped: 0,
        perFileDropped: 0,
        limitDropped: 0,
        order,
        note: `路径超出工程目录：${opts.path}`,
      };
    }
    rootRel = normalized;
  }

  const candidates = await collectFiles(project, rootRel, kinds, opts.accept);
  const hits: SearchHit[] = [];
  const files: SearchFileCount[] = [];
  const oversize: string[] = [];
  let scanned = 0;
  let perFileDropped = 0;

  for (const file of candidates) {
    const abs = project.pathOf(file.rel);
    let text: string;
    try {
      const stat = await fs.stat(abs);
      if (stat.size > MAX_EDITABLE_BYTES) {
        // 太大就跳过——但**要计进 dropped**，否则作者会以为那一章里没有他要找的东西。
        oversize.push(file.rel);
        continue;
      }
      text = decodeFileText(await fs.readFile(abs));
    } catch {
      continue; // 权限、刚被删掉：跳过一份文件不该让整次检索失败
    }
    scanned++;

    const lines = text.split(/\r?\n/);
    const count: SearchFileCount = { rel: file.rel, kind: file.kind, no: file.no, lines: 0, times: 0 };
    // 按方向扫描行：latest 时从文件末尾往前扫，单文件上限留的是末几处而非先砍掉末几处再反转。
    const start = order === 'latest' ? lines.length - 1 : 0;
    const end = order === 'latest' ? -1 : lines.length;
    const step = order === 'latest' ? -1 : 1;
    for (let i = start; i !== end; i += step) {
      const line = lines[i];
      const times = timesIn(line);
      if (times === 0) {
        continue;
      }
      count.lines++;
      count.times += times;
      if (count.lines > perFile) {
        perFileDropped++;
        continue;
      }
      hits.push({
        rel: file.rel,
        kind: file.kind,
        no: file.no,
        line: i + 1,
        text: line,
        before: context > 0 ? lines.slice(Math.max(0, i - context), i) : undefined,
        after: context > 0 ? lines.slice(i + 1, i + 1 + context) : undefined,
      });
    }
    if (count.lines > 0) {
      files.push(count);
    }
  }

  // 有章号的始终排在无章号前面（大纲、文风、角色卡都没有章号，latest 时也不该挤掉最近章节）。
  // 同章号不同卷按相对路径区分；文件内按方向排升序或降序，输出稳定。
  const byFile = (a: SearchFileCount | SearchHit, b: SearchFileCount | SearchHit): number => {
    const aHas = a.no !== undefined;
    const bHas = b.no !== undefined;
    if (aHas && bHas) {
      return order === 'latest'
        ? b.no! - a.no! || b.rel.localeCompare(a.rel)
        : a.no! - b.no! || a.rel.localeCompare(b.rel);
    }
    if (aHas !== bHas) {
      return aHas ? -1 : 1;
    }
    return a.rel.localeCompare(b.rel);
  };
  hits.sort((a, b) => byFile(a, b) || (order === 'latest' ? b.line - a.line : a.line - b.line));
  files.sort(byFile);

  hits.splice(0, offset);
  let limitDropped = 0;
  if (hits.length > limit) {
    limitDropped = hits.length - limit;
    hits.length = limit;
  }
  const dropped = oversize.length + perFileDropped + limitDropped;

  if (dropped > 0) {
    log.debug(`检索「${pattern}」丢了 ${dropped} 条`, `扫了 ${scanned} 个文件，返回 ${hits.length} 条`);
  }
  return { hits, files, oversize, scanned, dropped, perFileDropped, limitDropped, order, note };
}

interface Candidate {
  rel: string;
  kind: ArtifactKind;
  no?: number;
}

/**
 * 收集要扫的文件。
 *
 * 两条过滤在这里做，因为它们都只看路径、不必读盘：
 * **回收站里的一律跳过**（搜出来等于没删），**二进制一律跳过**
 * （`other` 且扩展名在黑名单里）。
 */
async function collectFiles(
  project: NovelProject,
  rootRel: string,
  kinds: Set<ArtifactKind> | undefined,
  accept: SearchOptions['accept']
): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const rootAbs = rootRel === '' ? project.root : project.pathOf(rootRel);

  const walk = async (absDir: string, relDir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) {
      return;
    }
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (
        isInTrash(project, childRel) ||
        isInHistory(project, childRel) ||
        isInternalPath(project, childRel) ||
        entry.name === 'node_modules' ||
        entry.name === '.git'
      ) {
        continue;
      }
      if (entry.isDirectory()) {
        await walk(path.join(absDir, entry.name), childRel, depth + 1);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const k = kindOfPath(project, childRel);
      if (kinds && !kinds.has(k.kind)) {
        continue;
      }
      // 认不出种类的文件里，只有可能是文本的才读——图片、压缩包、可执行
      // 读成 utf8 是一屏乱码，还会白白占掉 limit。
      if (k.kind === 'other' && !looksTextual(entry.name)) {
        continue;
      }
      if (accept && !accept(k, childRel)) {
        continue;
      }
      out.push({ rel: childRel, kind: k.kind, no: k.no });
    }
  };

  await walk(rootAbs, rootRel, 1);
  return out;
}

/**
 * 这个文件名看着像纯文本吗。
 *
 * 复用章节那条判据（数字前缀 + 扩展名不在二进制黑名单）不合适——它要求数字
 * 前缀，而工程根下的 `README.md` 没有。这里只看扩展名：黑名单之外、且有扩展名
 * 的当文本；无扩展名的一律跳过（`.gitignore` 之类不是作者要搜的东西）。
 *
 * MCP 的 `catalog scope=file` 列「对象以外的作者文件」用的是同一个判据（tools/novel/catalog.ts），
 * 列得出的就搜得到。
 */
export function looksTextual(name: string): boolean {
  const ext = path.extname(name).toLowerCase();
  if (!ext) {
    return false;
  }
  return !NON_TEXT_EXTENSIONS.has(ext);
}

/** 二进制黑名单。与 `model/chapterFile.ts` 的 `NON_CHAPTER_EXTENSIONS` 同源。 */
const NON_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg',
  '.tif', '.tiff', '.avif', '.heic',
  '.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a',
  '.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv',
  '.zip', '.rar', '.7z', '.gz', '.tar', '.bz2', '.xz',
  '.docx', '.doc', '.pdf', '.odt', '.epub', '.mobi', '.azw3',
  '.xls', '.xlsx', '.ppt', '.pptx',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.msi', '.apk',
  '.jar', '.class', '.wasm', '.pyc',
  '.db', '.sqlite', '.sqlite3',
]);

function clampPositive(value: number | undefined, def: number): number {
  if (typeof value !== 'number' || !(value > 0)) {
    return def;
  }
  return Math.trunc(value);
}
