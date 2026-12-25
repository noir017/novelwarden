/**
 * 全文大纲（`.novelwarden/global.md`）的分段格式。**纯函数、零 I/O**：读在 model/project.ts（`readGlobalSummary`），写在 workspace/。
 *
 * 全文大纲按章号区间分段，一段是那几章主线的阶段大纲：区间头是二级标题 `## 第 1–20 章`，可带名字 `## 第 1–20 章 · 卷名`
 * （连接号认 `–—-~～至到`，单章写 `## 第 5 章`）。重建按批各写一段、增量更新在末尾追加新的一段（features/summarize.ts），
 * 不再把全书压成一段 1500 字。
 *
 * - **防剧透切片**（{@link sliceGlobalSummary}）：装配第 N 章只带区间整段在 N 之前（`to < N`）的段；跨过或晚于 N 的段可能写着
 *   本章之后的事，不带，由调用方写进明细（第 2 条）。
 * - **旧版兼容**：区间段之外的文字（老文件的单段「## 主线进展」、作者自己加的别的小节）合成一段「旧版」原样保留（第 1 条）。
 *   它覆盖到哪一章：有区间段时是第一段之前那一章；没有时取 manifest 的 `globalSummaryThrough`（没记是未知）。只在覆盖到的章
 *   早于 N 时才带；覆盖未知照带、明细里说一句。
 */

export interface GlobalSegment {
  from: number;
  to: number;
  /** 区间头里 `·` 后面的名字（卷名、阶段名）；没写是 undefined。 */
  title?: string;
  /** 这一段的正文（不含区间头，去掉首尾空白）。 */
  text: string;
}

export interface GlobalDoc {
  /** 区间段，按在文件里出现的顺序。 */
  segments: GlobalSegment[];
  /** 区间段之外的文字（含它们自己的标题）；没有或只是占位是空串。 */
  legacy: string;
}

/** 连续已同步的章领先全文大纲覆盖到的章超过这么多章时，写前简报的切片头里提示一句（不自动调模型，第 4 条）。 */
export const GLOBAL_LAG_HINT = 15;

const RANGE_HEAD = /^##[ \t]+第\s*(\d+)\s*(?:[–—~～至到-]\s*第?\s*(\d+)\s*)?章(?:\s*[·・|｜:：]\s*(.*?))?\s*$/u;
const H2 = /^##[ \t]+\S/;

/** 一行是不是区间头：是就交回区间与名字（起止颠倒的按小的在前）。 */
export function parseRangeHeading(line: string): { from: number; to: number; title?: string } | undefined {
  const m = RANGE_HEAD.exec(line.trim());
  if (!m) {
    return undefined;
  }
  const a = Number(m[1]);
  const b = m[2] !== undefined ? Number(m[2]) : a;
  if (!(a >= 1) || !(b >= 1)) {
    return undefined;
  }
  const title = m[3]?.trim();
  return { from: Math.min(a, b), to: Math.max(a, b), ...(title ? { title } : {}) };
}

/** 区间头：`## 第 a–b 章 · 名字`（单章 `## 第 a 章`）。 */
export function formatRangeHeading(from: number, to: number, title?: string): string {
  const range = from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`;
  return `## ${range}${title?.trim() ? ` · ${title.trim()}` : ''}`;
}

/** 区间的叫法（明细、note 用）：`第 a–b 章`。 */
export function rangeLabel(seg: Pick<GlobalSegment, 'from' | 'to'>): string {
  return seg.from === seg.to ? `第 ${seg.from} 章` : `第 ${seg.from}–${seg.to} 章`;
}

/** 一段渲染回 Markdown（区间头 + 正文）。 */
export function renderGlobalSegment(seg: GlobalSegment): string {
  const head = formatRangeHeading(seg.from, seg.to, seg.title);
  return seg.text.trim() ? `${head}\n\n${seg.text.trim()}` : head;
}

/** 只是模板里的占位（「尚未生成」）或一个字都没有。 */
function isEmptyLegacy(text: string): boolean {
  const body = text
    .split('\n')
    .filter((l) => !/^#{1,6}\s/.test(l.trim()))
    .join('')
    .replace(/[\s（）()。.，,]/g, '');
  return !body || (/尚未生成/.test(text) && body.length < 80);
}

/** 全文大纲正文（已去 H1 与 frontmatter）→ 区间段与旧版。认不出的一律归旧版，不丢字（第 1 条）。 */
export function parseGlobalSummary(body: string): GlobalDoc {
  const segments: GlobalSegment[] = [];
  const legacy: string[] = [];
  let current: { head: { from: number; to: number; title?: string }; lines: string[] } | undefined;
  const flush = () => {
    if (current) {
      segments.push({ ...current.head, text: current.lines.join('\n').trim() });
      current = undefined;
    }
  };
  for (const line of (body ?? '').split(/\r?\n/)) {
    const head = parseRangeHeading(line);
    if (head) {
      flush();
      current = { head, lines: [] };
      continue;
    }
    if (H2.test(line)) {
      flush();
    }
    (current ? current.lines : legacy).push(line);
  }
  flush();
  const legacyText = legacy.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { segments, legacy: isEmptyLegacy(legacyText) ? '' : legacyText };
}

/** 旧版那一段覆盖到第几章：有区间段时是第一段之前那一章；没有时取 manifest 记的（没记是 undefined）。 */
export function legacyThrough(doc: GlobalDoc, manifestThrough: number | undefined): number | undefined {
  if (doc.segments.length > 0) {
    return Math.min(...doc.segments.map((s) => s.from)) - 1;
  }
  return manifestThrough !== undefined && manifestThrough > 0 ? manifestThrough : undefined;
}

/** 全文大纲覆盖到第几章（落后提示、水位用）：区间段的最大 `to`，没有区间段时取 manifest 记的（没有是 0）。 */
export function globalCoverage(doc: GlobalDoc, manifestThrough: number | undefined): number {
  if (doc.segments.length > 0) {
    return Math.max(...doc.segments.map((s) => s.to));
  }
  return doc.legacy ? manifestThrough ?? 0 : 0;
}

/** 这一章有没有哪一段（或旧版）盖着。旧版覆盖未知时不算盖着。 */
export function globalCovers(doc: GlobalDoc, manifestThrough: number | undefined): (no: number) => boolean {
  const legacy = doc.legacy ? legacyThrough(doc, manifestThrough) ?? 0 : 0;
  return (no) => no <= legacy || doc.segments.some((s) => s.from <= no && no <= s.to);
}

/**
 * 重建时有几批没成（`lost`）：原来的全文大纲里盖着这几章的段，照留下来和新的拼在一起。区间切得不一样时有交叠的都留——
 * 重一点也不丢。没分段的旧版拆不开，又盖着没成的那几章（覆盖未知也算）：交回 undefined，整份别动。
 */
export function segmentsToKeep(
  old: GlobalDoc,
  manifestThrough: number | undefined,
  lost: readonly Pick<GlobalSegment, 'from' | 'to'>[]
): GlobalSegment[] | undefined {
  const legacy = old.legacy ? legacyThrough(old, manifestThrough) ?? Infinity : 0;
  if (lost.some((l) => l.from <= legacy)) {
    return undefined;
  }
  return old.segments.filter((s) => lost.some((l) => s.from <= l.to && l.from <= s.to));
}

export interface GlobalSlice {
  /** 带的区间段（区间整段在第 N 章之前），按章号从早到晚。 */
  segments: GlobalSegment[];
  /** 没带的区间段：跨过或晚于第 N 章。 */
  skipped: GlobalSegment[];
  /** 旧版那一段：带就是正文，不带或没有是空串。 */
  legacy: string;
  /** 旧版覆盖到第几章（未知是 undefined）。 */
  legacyThrough?: number;
  /** 旧版有字却没带：覆盖到的章不早于第 N 章。 */
  legacySkipped: boolean;
  /** 带的那几段（含覆盖已知的旧版）覆盖了这一章：中景前情梗概跳过它。 */
  covers(no: number): boolean;
}

/**
 * 装配第 `no` 章时带全文大纲的哪几段（`no` 是无穷大时全带，全书讨论用）：区间段只带 `to < no` 的；旧版只在它覆盖到的章早于
 * `no` 时带，覆盖未知时照带（调用方说一句）。
 */
export function sliceGlobalSummary(doc: GlobalDoc, no: number, manifestThrough?: number): GlobalSlice {
  const sorted = [...doc.segments].sort((a, b) => a.from - b.from || a.to - b.to);
  const segments = sorted.filter((s) => s.to < no);
  const skipped = sorted.filter((s) => !(s.to < no));
  const through = doc.legacy ? legacyThrough(doc, manifestThrough) : undefined;
  const legacyOn = !!doc.legacy && (through === undefined || through < no);
  const ranges: [number, number][] = segments.map((s) => [s.from, s.to]);
  if (legacyOn && through !== undefined && through >= 1) {
    ranges.push([1, through]);
  }
  return {
    segments,
    skipped,
    legacy: legacyOn ? doc.legacy : '',
    ...(through !== undefined ? { legacyThrough: through } : {}),
    legacySkipped: !!doc.legacy && !legacyOn,
    covers: (n) => ranges.some(([a, b]) => n >= a && n <= b),
  };
}

/** 在全文大纲正文里加一段（只是占位的旧文字换掉）：接在末尾；补的是中间的缺口时插在后面那段前面。已有的一个字不动。 */
export function appendGlobalSegment(body: string, seg: GlobalSegment): string {
  const doc = parseGlobalSummary(body);
  const kept = doc.segments.length > 0 || doc.legacy ? (body ?? '').trim() : '';
  const lines = kept.split('\n');
  const at = lines.findIndex((line) => (parseRangeHeading(line)?.from ?? 0) > seg.to);
  const [before, after] = at < 0 ? [kept, ''] : [lines.slice(0, at).join('\n').trimEnd(), lines.slice(at).join('\n')];
  return [before, renderGlobalSegment(seg), after].filter(Boolean).join('\n\n');
}

/** 模型交回来的一段阶段大纲：去掉开头它自己加的标题行（`### 主线进展`、`## 第 1–15 章`），正文原样。 */
export function cleanStageText(text: string): string {
  const lines = (text ?? '').trim().split(/\r?\n/);
  while (lines.length > 0 && (/^#{1,6}\s/.test(lines[0].trim()) || !lines[0].trim())) {
    lines.shift();
  }
  return lines.join('\n').trim();
}
