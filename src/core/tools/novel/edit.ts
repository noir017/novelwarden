/**
 * `edit` —— 定点替换一段文字，可以限定在一节里（`plot:12#状态变更`）。MCP 领域抽象设计稿 6.1、6.3、6.4。
 *
 * ## 为什么需要它
 *
 * 改一个人名、修一句台词、调一个数字——用 `write` 全文覆盖要求模型把整份内容重新吐一遍（既慢又容易漏）。
 * 标准 edit 工具的形状（`old` / `new` / `all`）任何支持工具调用的模型都见过，不必另教。
 *
 * ## 先在工具层改完、校验过，再一次落盘
 *
 * 1. 读盘（`ws.read`），圈定范围：带 `#小节` 时只在这一节的正文里匹配（与 `read` 报的行号同一套，`model/markdown.ts`
 *    的 `sectionSpan`），否则整份。
 * 2. 在范围里跑网关同一份 `applyTextEdits`：`old` 命中多处且没给 `all` 报错、不猜改哪一处；找不到报错并指路「先 read」，
 *    限定了小节、节外却有的，说出来在哪。
 * 3. 改完先过守卫：程序记的账（`sourceHash` 等机器字段、名字）与细纲的档案区（连续性事实，只由 sync 生成）改不了；
 *    细纲、线文件里冒出认不出的小节拒；改到的结构小节
 *    **只校验这次新出现的行**（老文件里原有的不规范行不挡这次修改），条数上限按改后的整节算；白名单字段改了的照
 *    `write #字段` 的规矩校验。角色卡、设定、线文件里新写了「第 N 章」只提示不拦（设计稿 6.4）。
 * 4. 一次 `ws.write`（`review: false`：edit 本来就是「在这份内容上改几个字」，与自己 diff 一遍没有意义；带 `baseHash`，
 *    读完到写之前作者改过就报冲突），越界、回收站、保护路径、大小上限照样在网关里拦；记账（细纲的 `upstreamHash`）
 *    照样在 handler 里记。
 *
 * ## 不做多处批量编辑
 *
 * 不收 `edits: [{old,new}]` 数组。一次一处，出错时状态清楚（网关那一层虽然支持「要么全成要么全不成」，但模型拿到
 * 「第 3 条对不上，整批没落盘」之后往往会重发一份改了一半的批次）。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { bool, objectSchema, str } from '../schema';
import { clip, text } from './naming';
import { WsConflictError, WsError, applyTextEdits } from '../../workspace';
import { hasAnnotationMarker, stripAnnotationMarkers } from '../../model/annotation';
import { clearFailures } from '../../runtime/errorLog';
import { describeError, scoped } from '../../runtime/logger';
import { asString, exactSectionMatch, hasContent, inspectFrontmatter, sectionSpan, setFrontmatterField } from '../../model/markdown';
import {
  EDITOR_FIELDS,
  MACHINE_FIELDS,
  type ObjectKind,
  type ResolvedTarget,
  fieldsOf,
  isTargetError,
  labelOfParsed,
  parseTarget,
  resolveForWrite,
  sectionMatchOf,
  sectionsOf,
} from './locator';
import {
  FACT_SECTIONS,
  archiveSectionProblem,
  chapterRefHint,
  emptySectionProblem,
  factsNeeded,
  frontmatterValue,
  isRuleError,
  syncFateOf,
  validateField,
  validateSection,
} from './writeRules';
import {
  WRITE_OP,
  failureKeyOf,
  loadWriteFacts,
  noteWriteFailure,
  readDisk,
  restoreEol,
  targetName,
  watermark,
  type DiskText,
} from './write';
import { candidateEditIssue, candidateIntent, editCandidateTarget, isCandidateTarget } from './candidateTarget';

const log = scoped('MCP');

export const editTool: ToolDef = {
  name: 'edit',
  mutating: true,

  /**
   * 写盘（`mutating`）：不等人点，改之前那一版由改动账存下（`workspace/journal.ts`），作者在对话页上撤销这一步。
   * old → new 两段原文写在 `detail` 里，就是工具条上看得见的那份 diff。零 I/O。
   */
  intent(args): ToolIntent {
    if (isCandidateTarget(args.target)) {
      return candidateIntent(args, '改');
    }
    const p = parseTarget(args.target);
    return {
      gate: 'mutating',
      title: `改${isTargetError(p) ? '（target 写错了）' : labelOfParsed(p)}里的一段文字`,
      detail: [
        isTargetError(p) ? '' : targetName(p),
        `原文：${clip(text(args.old))}`,
        `改成：${clip(text(args.new)) || '（删掉）'}`,
        args.all === true ? '范围里所有出现的地方都改。' : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  },

  description:
    '把一个对象里的一段文字换成另一段。target 写对象名（chapter:12、plot:12、character:林默、lore:势力/黑雾、thread:主线、config 等），' +
    '带 #小节 时只在这一节里找（如 plot:12#状态变更）；改已存在的文件也可以给工程内相对路径。' +
    'old 必须与现有内容**逐字相同**（含标点与空格），并且在范围里**唯一**——命中多处会报错并告诉你几处，' +
    '这时把 old 写长一点（带上前后文）让它唯一，或者传 all=true 全部替换。' +
    '改一个名字、修一句话、调一个数字用它，比整份重写省得多。改到细纲、线文件的结构小节时，新写的行当场校验，格式认不出不落盘；' +
    '程序记的账（sourceHash 这类字段）与细纲的「连续性事实」（只由 sync 照正文生成）改不了，改可写字段用 write 的 #字段。' +
    '拿不准现在写的是什么就先 read 一遍。' +
    '章节候选稿写 candidate:编号@版本（必须是当前版本），改完回执里给新版本，正式章节不动。',

  parameters: objectSchema(
    {
      target: str('要改的对象：plot:12、plot:12#状态变更、character:林默 这样的对象名；改已存在的文件也可以给工程内相对路径。'),
      old: str('要被替换掉的原文，逐字相同且在范围里唯一。'),
      new: str('替换成什么。留空表示删掉这段。'),
      all: bool('命中多处时是否全部替换。缺省 false：不唯一就报错，不猜改哪一处。'),
    },
    ['target', 'old', 'new']
  ),

  check(args) {
    if (isCandidateTarget(args.target)) {
      return candidateEditIssue(args);
    }
    const p = parseTarget(args.target);
    if (isTargetError(p)) {
      return p.error;
    }
    if (p.line !== undefined) {
      return `#${p.line} 是行号，只有 read 认；限定范围用 #小节名。`;
    }
    if (p.field) {
      return `${p.section} 是字段，用 write(target="${targetName(p)}") 改；edit 只改正文里的字。`;
    }
    if (typeof args.old !== 'string' || !args.old) {
      return 'old 是必填的，而且不能是空串：给一段现有的、逐字相同的文字。';
    }
    // `new` 允许是空串（删掉这一段），所以只校验类型不校验长度。
    if (typeof args.new !== 'string') {
      return 'new 是必填的：要替换成什么。删掉这一段就传空字符串。';
    }
    return undefined;
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    if (isCandidateTarget(args.target)) {
      return editCandidateTarget(ctx, args);
    }
    const issue = editTool.check?.(args);
    const p = parseTarget(args.target);
    if (issue || isTargetError(p) || typeof args.old !== 'string' || typeof args.new !== 'string') {
      return { text: '', error: issue ?? (isTargetError(p) ? p.error : 'old / new 是必填的。') };
    }
    const r = await resolveForWrite(ctx.project, p, {});
    if (isTargetError(r)) {
      return { text: '', error: r.error };
    }
    if (!r.exists) {
      return { text: '', error: `${r.label}还没有，先用 write(target="${r.canonical}") 建；edit 只改已有的文字。` };
    }
    return editResolved(ctx, r, args.old, args.new, args.all === true);
  },
};

async function editResolved(ctx: ToolContext, r: ResolvedTarget, rawOld: string, rawNew: string, all: boolean): Promise<ToolResult> {
  const failureKey = await failureKeyOf(ctx.project, r);
  let disk: DiskText;
  try {
    disk = await readDisk(ctx, r.relPath);
  } catch (err) {
    return { text: '', error: describe(err, r) };
  }
  const lf = disk.lf;
  const objectKind: ObjectKind | undefined = r.kind === 'file' ? undefined : r.kind;

  // 圈定范围：带 #小节 时是这一节的正文（标题行不算），否则整份。
  let from = 0;
  let to = lf.length;
  if (r.section !== undefined) {
    const span = sectionSpan(lf, r.section, objectKind ? sectionMatchOf(objectKind) : exactSectionMatch);
    if (span === 'dup') {
      return { text: '', error: `「${r.section}」在文件里出现了两次，先请作者合并（不猜改哪一节）。未落盘。` };
    }
    if (!span) {
      return { text: '', error: `「${r.section}」一节还没有，先用 write(target="${targetName(r)}") 写。` };
    }
    const lines = lf.split('\n');
    from = offsetOfLine(lines, span.start + 1);
    to = span.end >= lines.length ? lf.length : offsetOfLine(lines, span.end);
  }
  const region = lf.slice(from, to);

  // 照抄了 `annotations open` 那份带标记全文里的 `<a3>`：old 原样对不上才去掉，new 里这份文件本来没有的去掉。
  let oldText = rawOld.replace(/\r\n/g, '\n');
  let newText = rawNew.replace(/\r\n/g, '\n');
  let stripped = 0;
  if (hasAnnotationMarker(oldText) || hasAnnotationMarker(newText)) {
    if (!region.includes(oldText)) {
      const o = stripAnnotationMarkers(oldText, lf);
      oldText = o.text;
      stripped += o.removed;
    }
    const n = stripAnnotationMarkers(newText, lf);
    newText = n.text;
    stripped += n.removed;
  }

  let replaced: number;
  let after: string;
  try {
    const edited = applyTextEdits(region, [{ old: oldText, new: newText, all }], targetName(r));
    replaced = edited.replaced;
    after = `${lf.slice(0, from)}${edited.text}${lf.slice(to)}`;
  } catch (err) {
    let message = describe(err, r);
    if (err instanceof WsError && err.code === 'notFound' && r.section !== undefined && oldText) {
      const outside = lf.split(oldText).length - 1;
      if (outside > 0) {
        message += `（old 在「${r.section}」这一节之外出现 ${outside} 处：去掉 #${r.section} 在整份里改，或换成那一节。）`;
      }
    }
    if (failureKey) {
      await noteWriteFailure(ctx.project, failureKey, `编辑 ${targetName(r)} 失败：${message}`, '这一次编辑没有落盘，磁盘上那份未改动。');
    }
    return { text: '', error: message };
  }

  const recognized: string[] = [];
  const changed: string[] = [];
  if (objectKind && objectKind !== 'chapter' && objectKind !== 'style') {
    const guard = await guardEdit(ctx, r, objectKind, lf, after, recognized, changed);
    if (guard) {
      return { text: '', error: guard };
    }
  }

  const notes: string[] = [];
  const water = objectKind ? await watermark(ctx.project, objectKind, after) : undefined;
  if (water?.field) {
    after = setFrontmatterField(after, water.field, water.through);
  }
  const plotSynced = r.kind === 'plot' && asString(inspectFrontmatter(lf).frontmatter.sourceHash) !== '';

  try {
    const w = await ctx.workspace.write(r.relPath, { text: restoreEol(after, disk, true) }, {
      mode: 'overwrite',
      // edit 改的就是 agent 点名的那几个字：与自己 diff 一遍没有意义（与 `Workspace.edit` 同一个理由）。
      review: false,
      baseHash: disk.hash,
    });
    if (failureKey) {
      await clearFailures(ctx.project, 'plot', failureKey, WRITE_OP);
    }
    if (water) {
      if (water.kind === 'global') {
        await ctx.workspace.raiseGlobalSummaryThrough(water.through);
      }
      notes.push(water.note);
    }
    const lines = [`已替换 ${replaced} 处：${targetName(r)}`, ...recognized];
    if (plotSynced && r.no !== undefined) {
      for (const s of changed.filter((x) => FACT_SECTIONS.includes(x))) {
        const fate = syncFateOf(s, r.no);
        if (fate) {
          lines.push(fate);
        }
      }
    }
    lines.push(...r.notes, ...notes);
    const hint = objectKind ? chapterRefHint(objectKind, newText, r.section) : undefined;
    if (hint) {
      lines.push(hint);
    }
    if (w.side && w.side.length > 0) {
      lines.push(`连带：${w.side.join('；')}`);
    }
    if (stripped > 0) {
      lines.push(`（old / new 里照抄进来的 ${stripped} 个批注标记已去掉，标记不是正文）`);
    }
    return {
      text: lines.join('\n'),
      display: { title: `edit ${targetName(r)}`, detail: `已替换 ${replaced} 处` },
    };
  } catch (err) {
    const message = describe(err, r);
    if (failureKey) {
      await noteWriteFailure(ctx.project, failureKey, `编辑 ${targetName(r)} 失败：${message}`, '这一次编辑没有落盘，磁盘上那份未改动。');
    } else {
      log.warn(`编辑 ${r.relPath} 失败`, message);
    }
    return { text: '', error: message };
  }
}

/** 第 i 行开头在全文里的字符位置（`lines` 是 `text.split('\n')`）。 */
function offsetOfLine(lines: readonly string[], i: number): number {
  let at = 0;
  for (let k = 0; k < i && k < lines.length; k++) {
    at += lines[k].length + 1;
  }
  return at;
}

/** 这一节的正文（不含标题）；没有或同名两节是 undefined。 */
function sectionBody(text: string, key: string, kind: ObjectKind): string | undefined {
  const span = sectionSpan(text, key, sectionMatchOf(kind));
  return span === undefined || span === 'dup' ? undefined : text.split('\n').slice(span.start + 1, span.end).join('\n').trim();
}

/** 改后比改前多出来的行（按出现次数算）：结构小节只校验这些，老文件里原有的不规范行不挡这次修改。 */
function freshLinesOf(before: string, after: string): (raw: string) => boolean {
  const count = new Map<string, number>();
  for (const l of before.split('\n')) {
    count.set(l, (count.get(l) ?? 0) + 1);
  }
  const fresh = new Set<string>();
  for (const l of after.split('\n')) {
    const n = count.get(l) ?? 0;
    if (n > 0) {
      count.set(l, n - 1);
    } else {
      fresh.add(l);
    }
  }
  return (raw) => fresh.has(raw);
}

const SECTION_HEADING = /^#{2,3}\s+(.+?)\s*$/gm;

/** 文件里出现的 `##` / `###` 标题（去掉末尾冒号），按出现顺序。 */
function headingsOf(text: string): string[] {
  return [...text.matchAll(SECTION_HEADING)].map((m) => m[1].replace(/[:：]\s*$/, ''));
}

/**
 * 改完之后、落盘之前的守卫。返回拒写的那一句，放行是 undefined；放行时把认出的、改到的小节填进 `recognized` / `changed`。
 */
async function guardEdit(
  ctx: ToolContext,
  r: ResolvedTarget,
  kind: ObjectKind,
  before: string,
  after: string,
  recognized: string[],
  changed: string[]
): Promise<string | undefined> {
  // (a) 程序记的账与名字：改了就拒（伪造 sourceHash 等于伪造同步）。
  for (const key of [...MACHINE_FIELDS, ...EDITOR_FIELDS, 'name', 'title']) {
    if (frontmatterValue(before, key) !== frontmatterValue(after, key)) {
      return key === 'name' || key === 'title'
        ? `edit 不能改 ${key}：名字就是文件名，改名用 rename。未落盘。`
        : `edit 不能改程序记的账（${key}）。未落盘。`;
    }
  }
  // (b) 可写字段改了的，照 write #字段 的规矩校验。
  const fmAfter = inspectFrontmatter(after).frontmatter;
  for (const field of fieldsOf(kind, r.name)) {
    if (frontmatterValue(before, field) === frontmatterValue(after, field)) {
      continue;
    }
    const v = fmAfter[field];
    const raw = Array.isArray(v) ? `[${v.join(', ')}]` : (v ?? '');
    if (raw.trim() && raw !== '[]') {
      const chk = validateField(field, raw);
      if (isRuleError(chk)) {
        return chk.error;
      }
      recognized.push(`${field} 改为：${chk.shown}`);
    }
  }
  // (c) 冒出新标题：细纲、线文件、配置不许有认不出的小节，认得出的不许出现两次。
  const order = sectionsOf(kind, r.name);
  const match = sectionMatchOf(kind);
  const was = headingsOf(before);
  const now = headingsOf(after);
  for (const h of now) {
    const idx = was.indexOf(h);
    if (idx >= 0) {
      was.splice(idx, 1);
      continue;
    }
    const key = order.find((k) => match(k, h));
    if (!key && (kind === 'plot' || kind === 'thread' || kind === 'config' || kind === 'premise')) {
      return kind === 'plot'
        ? `细纲只有这几节：${order.join('、')}；「${h}」这类自定义小节同步时会被抹掉，写进「关键事件」或正文。未落盘。`
        : `这里没有「${h}」这一节，可用的小节：${order.join('、')}。未落盘。`;
    }
    if (key && sectionSpan(after, key, match) === 'dup') {
      return `改完「${key}」出现了两次：一节只写一次。未落盘。`;
    }
  }
  // (d) 改到的结构小节：新出现的行逐行校验，条数上限按改后的整节算。
  const touched = order.filter((key) => sectionBody(before, key, kind) !== sectionBody(after, key, kind));
  changed.push(...touched);
  const needFacts = touched.some((key) => factsNeeded(kind, key).length > 0);
  const facts = needFacts ? await loadWriteFacts(ctx, r, kind, undefined) : {};
  for (const key of touched) {
    // 档案区（连续性事实）只由 sync 生成：改一个字、整节删掉都拒。
    const archive = archiveSectionProblem(kind, key, r.no);
    if (archive) {
      return archive;
    }
    const now = sectionBody(after, key, kind);
    if (now === undefined) {
      continue;
    }
    if (!hasContent(now)) {
      const p = emptySectionProblem(kind, key);
      if (p) {
        return p;
      }
    }
    const chk = validateSection(kind, key, now, facts, freshLinesOf(sectionBody(before, key, kind) ?? '', now));
    if (isRuleError(chk)) {
      return chk.error;
    }
    if (chk.recognized) {
      recognized.push(chk.recognized);
    }
  }
  return undefined;
}

/**
 * 异常 → 一句模型能照着改的话。
 *
 * 两条最常见的（找不到、不唯一）各补一句「接下来该怎么办」——只回一句「找不到」，它多半会原地把同一个 `old` 再发一遍。
 */
function describe(err: unknown, r: ResolvedTarget): string {
  if (err instanceof WsConflictError) {
    return '这份文件在你读之后被改过（作者可能正在编辑器里改），没有落盘。先 read 再改。';
  }
  if (err instanceof WsError) {
    switch (err.code) {
      case 'notFound':
        return `${err.message}。先 read ${targetName(r)} 看一眼当前内容，照着上面的原文（含标点与空格）再来一次。`;
      case 'notUnique':
        return `${err.message} 把 old 写长一点带上前后文让它唯一，或者传 all=true 全部替换。`;
      case 'outOfRoot':
        return `${err.message}。只能改工程目录之内的对象。`;
      default:
        return err.message;
    }
  }
  return `编辑 ${targetName(r)} 失败：${describeError(err)}`;
}
