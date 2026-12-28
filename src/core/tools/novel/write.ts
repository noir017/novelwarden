/**
 * `write` —— agent 的落盘口：新建、覆盖、追加书里的一个对象，或其中一节、一个字段（MCP 领域抽象设计稿 3.5、第 6、7 节）。
 *
 * ## 读盘 → 拼全文 → 一次 `ws.write`
 *
 * 1. **寻址**只经 locator（`parseTarget` → `resolveForWrite`）：对象名换成路径、新建落点（镜像另一侧、分卷）、歧义报错，
 *    这里一行路径换算都没有。
 * 2. **拼全文**只经 writePlan.ts（纯函数）：读盘之后只换动到的小节与白名单字段，机器字段（`sourceHash` / `cast` / ……）、
 *    作者的自定义字段、标题行沿用磁盘那份；content 里写了机器字段一律忽略并在回执里说。结构小节当场校验（writeRules.ts），
 *    认不出不落盘、也不记失败——没碰磁盘，是 agent 的格式错误。
 * 3. **落盘**一次 `ws.write`：越界、回收站、大小上限、同名不覆盖、覆盖前审阅、乐观锁（`baseHash`）八条守卫全在网关里
 *    （第 7 条）。写之前读到的那一版作为 `baseHash`：读完到写之前作者在编辑器里改过就报冲突，不覆盖。
 *
 * ## 三条硬约束
 *
 * 1. **`review` 永远 `true`，且不作为工具参数暴露。** 外部 agent 这条路上那一问由宿主替作者答「采纳」并记进这一步的代答
 *    （`host.ts`），改之前那一版由改动账存下——覆盖照样留痕、撤销得了（第 3 / 19 / 25 条）。
 * 2. **审阅放弃了这次写入 → 明说「没有落盘」**，让它别原地重试（重试同一个动作是最常见的烧钱方式）。
 * 3. **写失败 `recordFailure` 挂在对应细纲上（写正文时挂在它镜像的那份细纲上），成功 `clearFailures`**（第 16 条）。
 *
 * ## 落盘之后附在回执里的
 *
 * - 认出了什么（「认出 3 条状态变更：林默、阿青、周叔」）；改了已同步那一章细纲的事实小节，按节说重新同步时这一节的命运；
 *   写了已同步那一章的正文，说原来的同步过期了。
 * - 角色卡、设定条目、全文大纲的水位（`updatedThrough` / `globalSummaryThrough`）仅在 `write` 时记到**写入时从第 1 章起连续同步到的
 *   最后一章**（设计稿 6.5，与工程页整合的起点同一个口径），只升不降；全文大纲写的是分段（`## 第 a–b 章`）时不超过段写到的那一章。
 *   `edit` 局部改字不推进水位：少记只会让增量更新多看几章，多记会漏章，所以宁可少记。
 * - 角色卡、设定、线文件里写了「第 N 章」：只提示，不拦（设计稿 6.4）。
 * - 新建、整份覆盖一章正文之后，当场跑 `generation/chapterCheck.ts` 的五项硬伤（停在半句、禁用词、敏感词、提前登场、
 *   重演上一章结尾，与 `check` 单章同一份）。**全过一个字都不加**；有命中在结果末尾附一行「体检提示：…」——只提示、不拦、
 *   不回滚。体检自己出了错也只当没查（第 1 条）。追加不查（只写了半截）。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { objectSchema, str } from '../schema';
import { text } from './naming';
import { WsConflictError, WsError } from '../../workspace';
import { clearFailures, recordFailure } from '../../runtime/errorLog';
import { countWords } from '../../model/fs';
import { asNumber, asString, inspectFrontmatter, setFrontmatterField } from '../../model/markdown';
import { describeError, scoped } from '../../runtime/logger';
import { hasAnnotationMarker, stripAnnotationMarkers } from '../../model/annotation';
import type { NovelProject } from '../../model/project';
import { parsePlotFileName } from '../../model/plotFile';
import { isSynced } from '../../model/syncFresh';
import { foreshadowingOf } from '../../model/threadFile';
import { assembleTimeline } from '../../model/timelineFile';
import { chapterCheckMaterial, describeHardHits, hardHits } from '../../generation/chapterCheck';
import { integrationWatermark } from '../../views/loreMaterial';
import { type ObjectKind, type ParsedTarget, type ResolvedTarget, isTargetError, labelOfParsed, parseTarget, resolveForWrite } from './locator';
import { parseGlobalSummary } from '../../model/globalSummary';
import { type FactNeed, FACT_SECTIONS, type WriteFacts, chapterRefHint, factsNeeded, syncFateOf, validateFrontmatterShape } from './writeRules';
import { type WriteMode, isPlanError, planWrite, templateOf } from './writePlan';
import { candidateIntent, candidateWriteIssue, isCandidateTarget, writeCandidateTarget } from './candidateTarget';

const log = scoped('MCP');

/** 写入模式。与 `WriteOptions.mode` 同一套值，不另造名字。 */
const MODES = ['create', 'overwrite', 'append'] as const;

/** 失败记录的 op。清记录时按它筛，write 与 edit 两处必须一致。 */
export const WRITE_OP = 'mcpWrite';

/**
 * 这一次 `write` 是不是**新建一章正文**：`mode` 是 create（缺省）、target 是 `chapter:N`（N ≥ 1，不带小节与行号）。
 * 是就回章号，否则 undefined。MCP 执行端据此提醒「写前没查 brief」（`controller/mcp.ts`）；新建前还不知道落点
 * （写入时由 locator 算），所以只看对象名。零 I/O。
 */
export function chapterCreateTarget(args: Record<string, unknown>): { no: number } | undefined {
  if ((text(args.mode) || 'create') !== 'create') {
    return undefined;
  }
  const t = parseTarget(args.target);
  if (isTargetError(t) || t.kind !== 'chapter' || t.section !== undefined || t.line !== undefined) {
    return undefined;
  }
  return t.no !== undefined && t.no > 0 ? { no: t.no } : undefined;
}

/** 新建第 N 章正文、这一会话却没查过 `brief(chapter=N)` 时附在结果末尾的那一行。 */
export function briefReminder(no: number): string {
  return `提醒：这一会话还没查过 brief(chapter=${no})。写第 ${no} 章之前先看一眼写前简报（新鲜度、叙事线、人物处境、提前登场名单），这次已照常落盘。`;
}

const MODE_LABEL: Record<WriteMode, string> = {
  create: '新建',
  overwrite: '覆盖',
  append: '追加',
};

const MODE_DETAIL: Record<WriteMode, string> = {
  create: '新建',
  overwrite: '替换',
  append: '追加到末尾',
};

/** 对象名带上小节：`plot:12#状态变更`。 */
export function targetName(p: Pick<ParsedTarget, 'canonical' | 'section'>): string {
  return p.section !== undefined ? `${p.canonical}#${p.section}` : p.canonical;
}

export const writeTool: ToolDef = {
  name: 'write',
  mutating: true,

  /** 写盘（`mutating`）：不等人点，改之前那一版由改动账存下（`workspace/journal.ts`），作者在对话页上撤销这一步。零 I/O。 */
  intent(args): ToolIntent {
    if (isCandidateTarget(args.target)) {
      return candidateIntent(args, '交');
    }
    const mode = (MODES as readonly string[]).includes(text(args.mode)) ? (text(args.mode) as WriteMode) : 'create';
    const p = parseTarget(args.target);
    if (isTargetError(p)) {
      return { gate: 'mutating', title: '写入（target 写错了）' };
    }
    return {
      gate: 'mutating',
      title: `${mode === 'overwrite' ? '覆盖' : '写入'}${labelOfParsed(p)}`,
      detail: `${targetName(p)}（${MODE_DETAIL[mode]}）`,
    };
  },

  description:
    '新建、覆盖或追加书里的一个对象，或其中一节、一个字段。target 写对象名：chapter:N 正文、plot:N 细纲、character:名、' +
    'lore:[分类/]名、thread:名、config、premise、style、review（审核指南，只给审核用）、global；带 #小节 只写这一节（如 plot:12#状态变更、character:林默#身份、review#逻辑审核），' +
    '带 #字段 只改这个字段（如 character:林默#aliases、plot:12#targetWords）。改已存在的文件也可以给工程内相对路径，新建只认对象名。' +
    'mode=create 新建（缺省；对象已存在、或这一节已有内容时报错），overwrite 整份或整节替换，append 接在末尾（分小节的对象只能按节追加）。' +
    'content 不必带小节标题，带了自动去掉；细纲与线文件的结构小节当场校验，格式认不出不落盘并给出正确写法，成功时回执说认出了什么；' +
    'sourceHash、cast 这类程序记的账写了也会被忽略；细纲的「连续性事实」只由 sync 照正文生成，写、改、删都会被拒（整份覆盖时原样带回或不写都行）。' +
    'title 只在新建 chapter:N / plot:N 时定文件名；volume 只在新建一章（正文与细纲都还没有）时选分卷，缺省跟上一章。' +
    '写或重写第 N 章正文之前，先调 brief(chapter=N) 看写前简报；新建或整份覆盖一章正文后会当场做一次硬伤体检，有问题附在结果末尾（不拦落盘）。' +
    '写入不等作者确认：改之前的那一版会存下来，作者可以在对话页撤销这一步。' +
    '向章节候选稿交整份正文写 candidate:编号@版本（必须是当前版本），不用 mode，回执里给新版本，正式章节不动。' +
    '删除、改名、移动没有对应的工具——那些由作者自己做。',

  parameters: objectSchema(
    {
      target: str(
        '写哪个对象：chapter:12、plot:12#状态变更、character:林默#aliases、lore:势力/黑雾、thread:主线、config 这样的对象名；改已存在的文件也可以给工程内相对路径。'
      ),
      content: str('要写入的文本。按小节写只给这一节的内容，按字段写只给值（数组写成「甲、乙」）。'),
      mode: str('写入方式：create 新建（缺省，已存在或这一节已有内容会报错）、overwrite 替换、append 接在末尾。', [...MODES]),
      title: str('新建 chapter:N / plot:N 时的标题（进文件名）；另一侧已经有了就沿用它的文件名。'),
      volume: str(
        '新建一章时放进哪个分卷（章节根下的一级目录名），缺省跟上一章。只能放进前一章或后一章所在的分卷，开新分卷只能接在全书最后。'
      ),
    },
    ['target', 'content']
  ),

  check(args) {
    if (isCandidateTarget(args.target)) {
      return candidateWriteIssue(args);
    }
    const p = parseTarget(args.target);
    if (isTargetError(p)) {
      return p.error;
    }
    if (p.line !== undefined) {
      return `#${p.line} 是行号，只有 read 认；按小节写用 #小节名。`;
    }
    const rawMode = typeof args.mode === 'string' ? args.mode.trim() : '';
    if (rawMode && !(MODES as readonly string[]).includes(rawMode)) {
      return `mode 只能是 ${MODES.join(' / ')}，收到的是「${rawMode}」。`;
    }
    if (typeof args.content !== 'string') {
      return '没有要写的内容：content 是必填的。';
    }
    return undefined;
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    if (isCandidateTarget(args.target)) {
      return writeCandidateTarget(ctx, args);
    }
    const issue = writeTool.check?.(args);
    const p = parseTarget(args.target);
    if (issue || isTargetError(p) || typeof args.content !== 'string') {
      return { text: '', error: issue ?? (isTargetError(p) ? p.error : '没有要写的内容：content 是必填的。') };
    }
    const mode = (text(args.mode) || 'create') as WriteMode;
    const r = await resolveForWrite(ctx.project, p, { title: text(args.title), volume: text(args.volume) || undefined });
    if (isTargetError(r)) {
      return { text: '', error: r.error };
    }
    return writeResolved(ctx, r, mode, args.content);
  },
};

/** 磁盘上那一版：去 BOM、统一成 `\n` 之后的正文，以及落盘时要换回去的样子。 */
export interface DiskText {
  raw: string;
  lf: string;
  hash: string;
  bom: boolean;
  crlf: boolean;
}

/** 读磁盘原文（存在时）。读不动交给调用方报错。 */
export async function readDisk(ctx: ToolContext, rel: string): Promise<DiskText> {
  const f = await ctx.workspace.read(rel);
  return {
    raw: f.text,
    lf: f.text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'),
    hash: f.hash,
    bom: f.text.startsWith('\uFEFF'),
    crlf: f.text.includes('\r\n'),
  };
}

/** 拼好的全文换回这份文件自己的 BOM 与换行（作者用 CRLF 存的文件不该被 agent 改成 LF）。 */
export function restoreEol(lf: string, disk: DiskText | undefined, withBom: boolean): string {
  if (!disk) {
    return lf;
  }
  const eol = disk.crlf ? lf.replace(/\n/g, '\r\n') : lf;
  return withBom && disk.bom ? `\uFEFF${eol}` : eol;
}

async function writeResolved(ctx: ToolContext, r: ResolvedTarget, mode: WriteMode, rawContent: string): Promise<ToolResult> {
  let disk: DiskText | undefined;
  if (r.exists) {
    try {
      disk = await readDisk(ctx, r.relPath);
    } catch (err) {
      return { text: '', error: describe(err, r, mode) };
    }
  }

  // 照抄了 `annotations open` 那份带标记全文：这份文件里本来没有的 `<a3>` 去掉（标记不是正文）。
  let content = rawContent;
  let stripped = 0;
  if (hasAnnotationMarker(content)) {
    const s = stripAnnotationMarkers(content, disk?.raw ?? '');
    content = s.text;
    stripped = s.removed;
  }
  content = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

  const kind = r.kind;
  const objectKind: ObjectKind | undefined = kind === 'file' ? undefined : kind;
  const facts = objectKind ? await loadWriteFacts(ctx, r, objectKind, r.section === undefined || r.field ? undefined : r.section, r.field) : {};
  const template = objectKind && !r.exists ? templateOf(objectKind, templateNames(r)) : '';
  const planned = planWrite({
    kind,
    ...(r.name !== undefined ? { name: r.name } : {}),
    ...(r.section !== undefined ? { section: r.section } : {}),
    ...(r.field ? { field: true } : {}),
    mode,
    exists: r.exists,
    ...(disk ? { disk: disk.lf } : {}),
    template,
    content,
    facts,
  });
  if (isPlanError(planned)) {
    return { text: '', error: planned.error };
  }

  const notes: string[] = [];
  let planText = planned.text;
  const water = objectKind ? await watermark(ctx.project, objectKind, planText) : undefined;
  // 追加只交得出接上去的那一段，改不了 frontmatter：全文大纲追加时水位只记进 manifest。
  if (water?.field && planned.wsMode !== 'append') {
    planText = setFrontmatterField(planText, water.field, water.through);
  }

  const syncedChapter = kind === 'chapter' && r.exists && r.no !== undefined ? await syncedBefore(ctx.project, r.relPath) : false;
  const plotSynced = kind === 'plot' && disk ? asString(inspectFrontmatter(disk.lf).frontmatter.sourceHash) !== '' : false;
  const what = r.label;
  const failureKey = await failureKeyOf(ctx.project, r);
  const final = planned.wsMode === 'append' ? restoreEol(planText, disk, false) : restoreEol(planText, disk, true);

  try {
    let rel = r.relPath;
    let side: string[] = [];
    if (kind === 'chapter' && !r.exists && planned.wsMode === 'create') {
      // 新建正文：落点 locator 已经算好（镜像细纲、分卷），走网关的 createChapterAt，与工程页新建同一条路。
      rel = await ctx.workspace.createChapterAt(r.relPath, final);
    } else {
      const w = await ctx.workspace.write(r.relPath, { text: final }, {
        // ★ 恒为 true。不接受参数，模型没有关掉它的口子。
        review: true,
        mode: planned.wsMode,
        what,
        ...(disk ? { baseHash: disk.hash } : {}),
      });
      if (w.skipped) {
        // 覆盖审阅放弃了这次写入（外部 agent 这条路上替作者答「采纳」，走到这里是宿主交回了取消）。**说清楚**，否则它会原地重试。
        return {
          text: `这次写入没有落盘（${what}），磁盘上那份一字未改。不要原样重试——先 read 看看现在的内容。`,
          display: { title: `write ${targetName(r)}`, detail: '未落盘' },
        };
      }
      rel = w.rel;
      side = w.side ?? [];
    }
    if (failureKey) {
      await clearFailures(ctx.project, 'plot', failureKey, WRITE_OP);
    }
    if (water) {
      if (water.kind === 'global') {
        await ctx.workspace.raiseGlobalSummaryThrough(water.through);
      }
      notes.push(water.note);
    }

    const words = countWords(planned.written);
    const lines = [`已写入 ${headOf(ctx.project, r, rel)}（${MODE_LABEL[mode]}，${words} 字）`, ...planned.recognized];
    if (plotSynced && r.no !== undefined) {
      for (const s of planned.touched.filter((x) => FACT_SECTIONS.includes(x))) {
        const fate = syncFateOf(s, r.no);
        if (fate) {
          lines.push(fate);
        }
      }
    }
    if (syncedChapter && r.no !== undefined) {
      lines.push(`第 ${r.no} 章正文改了，原来的同步过期了；要更新细纲里的事实调 sync(chapter=${r.no})。`);
    }
    lines.push(...planned.notes, ...r.notes, ...notes);
    const hint = objectKind ? chapterRefHint(objectKind, planned.written, planned.touched.length === 1 ? planned.touched[0] : undefined) : undefined;
    if (hint) {
      lines.push(hint);
    }
    if (side.length > 0) {
      lines.push(`连带：${side.join('；')}`);
    }
    if (stripped > 0) {
      lines.push(`（content 里照抄进来的 ${stripped} 个批注标记已去掉，标记不是正文）`);
    }
    if (kind === 'chapter' && r.no !== undefined && (mode === 'create' || mode === 'overwrite')) {
      const check = await hardCheckNote(ctx.project, r.no, planned.written);
      if (check) {
        lines.push(check);
      }
    }
    return {
      text: lines.join('\n'),
      display: { title: `write ${targetName(r)}`, detail: `${MODE_LABEL[mode]} · ${words} 字` },
    };
  } catch (err) {
    const message = describe(err, r, mode);
    if (failureKey) {
      await noteWriteFailure(ctx.project, failureKey, `写入 ${targetName(r)} 失败：${message}`, '这一次写入没有落盘，磁盘上那份未改动。');
    } else {
      log.warn(`写入 ${r.relPath} 失败`, message);
    }
    return { text: '', error: message };
  }
}

/** 回执首行的对象：元数据目录里的只给对象名，正文与普通文件带一次真实路径（设计稿 3.4，与 `describeTarget` 同一个口径）。 */
export function headOf(project: NovelProject, r: ResolvedTarget, rel: string): string {
  const name = targetName(r);
  if (r.canonical === rel) {
    return rel;
  }
  const meta = project.relPath(project.novelDir);
  return rel === meta || rel.startsWith(`${meta}/`) ? name : `${name}（${rel}）`;
}

/** 新建时模板里的名字：细纲的标题取落点文件名里的词干（与 locator 定的文件名一致），角色卡、设定、线用对象名。 */
function templateNames(r: ResolvedTarget): { no?: number; title?: string; name?: string; slug?: string } {
  if (r.kind === 'plot') {
    const parsed = parsePlotFileName(r.relPath.slice(r.relPath.lastIndexOf('/') + 1));
    return { no: r.no, title: parsed?.stem ?? '' };
  }
  return {
    ...(r.name !== undefined ? { name: r.name } : {}),
    ...(r.slug !== undefined ? { slug: r.slug } : {}),
  };
}

// ---------------------------------------------------------------- 校验要用的事实

/**
 * 按这次碰到的小节读校验要用的事实（writeRules.ts 的 `factsNeeded`）：写整份时把这种对象所有结构小节要的都读上，
 * 写字段不读。读不动的那一项就是缺席，对应的检查跳过（第 1 条：查不了不等于拦下）。
 */
export async function loadWriteFacts(
  ctx: ToolContext,
  r: ResolvedTarget,
  kind: ObjectKind,
  section: string | undefined,
  field?: boolean
): Promise<WriteFacts> {
  if (field) {
    return {};
  }
  const sections = section !== undefined ? [section] : FACT_SECTIONS.concat('伏笔');
  const needs = new Set<FactNeed>(sections.flatMap((s) => factsNeeded(kind, s)));
  const facts: WriteFacts = r.no !== undefined ? { chapter: r.no } : {};
  const project = ctx.project;
  try {
    if (needs.has('people')) {
      facts.people = (await project.listCharacters()).map((c) => ({ name: c.name, aliases: c.aliases }));
    }
    if (needs.has('lore')) {
      facts.lore = await project.listLore();
    }
    if (needs.has('threads') || needs.has('foreshadowElsewhere')) {
      const book = await project.readThreads();
      facts.threads = book.threads.map((t) => t.name);
      facts.foreshadowDefined = [...book.threads.flatMap((t) => t.foreshadowing), ...book.unfiled.foreshadowing].map((f) => f.name);
      facts.foreshadowElsewhere = [...book.threads, book.unfiled]
        .filter((f) => f.relPath !== r.relPath)
        .flatMap((f) => foreshadowingOf(f, 0).map((x) => x.name));
    }
    if (needs.has('timeline')) {
      const cfg = await project.readBookConfig();
      const tl = assembleTimeline({ relPath: cfg.relPath, calendar: cfg.calendar, start: cfg.storyStart }, []);
      facts.timeline = { calendar: tl.calendar, ...(tl.start ? { start: tl.start } : {}) };
    }
  } catch (err) {
    log.warn('写入前读校验用的事实失败，跳过这几项检查', describeError(err));
  }
  return facts;
}

// ---------------------------------------------------------------- 水位

interface Watermark {
  kind: ObjectKind;
  through: number;
  /** 写进这份文件 frontmatter 的哪个字段（全文大纲的水位另记在工程 manifest 里）。 */
  field?: 'updatedThrough' | 'through';
  note: string;
}

/**
 * 角色卡、设定条目、全文大纲的水位：**写入时从第 1 章起连续同步到的最后一章**（设计稿 6.5；`integrationWatermark`，
 * 与工程页整合的起点同一个口径——记得比它大，那几章以后同步了也不再被整合）。只升不降。不用改是 undefined。
 * 只由 `write` 调用；`edit` 局部改字不推进水位（少记只会让增量更新多看几章，多记会漏章，所以宁可少记）。
 */
async function watermark(project: NovelProject, kind: ObjectKind, planned: string): Promise<Watermark | undefined> {
  if (kind !== 'character' && kind !== 'lore' && kind !== 'global') {
    return undefined;
  }
  let through: number;
  try {
    through = await integrationWatermark(project);
  } catch (err) {
    log.warn('算水位失败，这次不记', describeError(err));
    return undefined;
  }
  if (kind === 'global') {
    // 分段的全文大纲（`## 第 a–b 章`）：水位不超过写进来的段覆盖到的章（追加时 planned 只是接上去的那一段）。
    const doc = parseGlobalSummary(stripFrontmatterAndH1(planned));
    const covered = doc.segments.length > 0 ? Math.max(...doc.segments.map((x) => x.to)) : undefined;
    const mark = covered !== undefined ? Math.min(through, covered) : through;
    const current = (await project.readManifest()).globalSummaryThrough ?? 0;
    return mark > current
      ? {
          kind,
          through: mark,
          field: 'through',
          note:
            covered !== undefined && covered < through
              ? `全文大纲的水位记到第 ${mark} 章（分段写到的最后一章）。`
              : `全文大纲的水位记到第 ${mark} 章（从第 1 章起连续同步到的最后一章）。`,
        }
      : undefined;
  }
  const current = asNumber(inspectFrontmatter(planned).frontmatter.updatedThrough) ?? 0;
  if (!(through > current)) {
    return undefined;
  }
  const what = kind === 'character' ? '角色卡' : '设定条目';
  return { kind, through, field: 'updatedThrough', note: `${what}的水位记到第 ${through} 章（从第 1 章起连续同步到的最后一章）。` };
}

/** 去掉 frontmatter 与开头的 `# 标题`（全文大纲按正文认分段）。 */
function stripFrontmatterAndH1(text: string): string {
  return text
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .replace(/^\s*#[ \t]+\S.*(?:\n|$)/, '');
}

// ---------------------------------------------------------------- 同步状态

/** 这一章写之前是不是「已同步」：细纲记的 `sourceHash` 对得上现在这份正文（或之后只有微改）。 */
async function syncedBefore(project: NovelProject, rel: string): Promise<boolean> {
  try {
    const chapter = (await project.listChapters()).find((c) => c.relPath === rel);
    if (!chapter) {
      return false;
    }
    const plot = await project.plotOfChapter(chapter);
    return isSynced(plot?.sourceHash, chapter);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- 失败记账（第 16 条）

/**
 * 失败挂在哪份细纲上（工程页那一行）：写细纲挂它自己；写正文挂它镜像的那份细纲（有的话）。别的对象不属于哪一章，只进日志。
 */
export async function failureKeyOf(project: NovelProject, r: ResolvedTarget): Promise<string | undefined> {
  if (r.kind === 'plot') {
    return r.exists ? r.relPath : undefined;
  }
  if (r.kind !== 'chapter') {
    return undefined;
  }
  const mirror = project.plotPathForChapter(r.relPath);
  try {
    return mirror && (await project.listPlots()).some((x) => x.relPath === mirror) ? mirror : undefined;
  } catch {
    return undefined;
  }
}

export async function noteWriteFailure(project: NovelProject, plotRelPath: string, message: string, detail: string): Promise<void> {
  await recordFailure(project, {
    scope: 'MCP',
    targetKind: 'plot',
    targetKey: plotRelPath,
    severity: 'error',
    op: WRITE_OP,
    message,
    detail,
  });
}

/** 五项硬伤：全过是空串，有命中是「体检提示：…」。体检出错只进日志（第 1 条：不连累已经落盘的这一次写）。 */
async function hardCheckNote(project: NovelProject, no: number, body: string): Promise<string> {
  try {
    const hits = describeHardHits(hardHits(body, await chapterCheckMaterial(project, no)));
    return hits.length > 0 ? `体检提示：${hits.join('；')}。（只是提示，已照常落盘；要改用 edit，细查用 check）` : '';
  } catch (err) {
    log.warn(`第 ${no} 章写后体检失败`, describeError(err));
    return '';
  }
}

/**
 * 异常 → 一句模型能照着改的话。
 *
 * `WsError` 的 message 本来就是人话，原样转述再补一句「那接下来该怎么办」——
 * 「已存在」这一条尤其要指路，否则它会换十个名字继续试。
 */
function describe(err: unknown, r: ResolvedTarget, mode: WriteMode): string {
  if (err instanceof WsConflictError) {
    return '这份文件在你读之后被改过（作者可能正在编辑器里改），没有落盘。先 read 再写。';
  }
  if (err instanceof WsError) {
    switch (err.code) {
      case 'exists':
        return (
          `${err.message}。要替换它就用 mode=overwrite（改之前那一版会存下，作者可以撤销）；` +
          (r.kind === 'chapter' || r.kind === 'style' || r.kind === 'global' || r.kind === 'file'
            ? '要接在后面写用 mode=append。'
            : r.kind === 'review'
              ? '要接在后面写用 mode=append，只改其中一节用 #逻辑审核 / #语感审核。'
            : '只改其中一节用 #小节（如 #关键事件），接着写某一节加 mode=append。')
        );
      case 'outOfRoot':
        return `${err.message}。只能写工程目录之内的对象，不要用绝对路径或 ../。`;
      case 'protected':
      case 'inTrash':
        return err.message;
      case 'tooLarge':
        return `${err.message} 分几次写，或者只改需要改的那一段（用 edit）。`;
      default:
        return err.message;
    }
  }
  return `写 ${targetName(r)} 失败（${MODE_LABEL[mode]}）：${describeError(err)}`;
}

/**
 * 角色卡 / 设定条目的 YAML frontmatter 轻量前置校验：只查形状（writeRules.ts 的 `validateFrontmatterShape`，各种类共用）。
 * 不要求 `name` / `title`：名字就是文件名（名字只存一处），卡里不再另记。留给按整份文本校验卡片的调用方。
 */
export function validateCardFrontmatter(kind: 'character' | 'lore', content: string): string | undefined {
  const label = kind === 'character' ? '角色卡' : '设定条目';
  const example = kind === 'character' ? '---\naliases: []\ntags: []\n---' : '---\nkeywords: []\n---';
  return validateFrontmatterShape(label, example, content);
}
