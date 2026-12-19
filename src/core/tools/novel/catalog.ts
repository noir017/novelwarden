/**
 * `catalog` —— 看全书有什么（只读、不花钱、不写盘）。替代从前按目录列文件的 `list`：外部 agent 只按书里的对象说话
 * （MCP 领域抽象设计稿第 1、3 节），所以这里列的是**对象**——章、细纲、角色卡、设定、叙事线——而不是目录。
 *
 * | scope | 给什么 | 取数 |
 * |---|---|---|
 * | `overview`（缺省） | 一屏总览：开头是「一类信息只写一处」（{@link SINGLE_SOURCE_RULES}，与 MCP 说明共用一份），再是基础文档、各分卷的章号区间、章节进度与待同步的章、角色、设定、叙事线 | `buildPipelineIndex`、`volumeLayout`、角色卡与设定条目各读一遍 |
 * | `chapter` | 一章一行：对象名、标题、所在分卷、字数、同步状态；有正文的行带正文路径（设计稿 3.4：路径只在这里与 read / write 首行出现） | `buildPipelineIndex` |
 * | `character` / `lore` / `thread` | 全部角色卡 / 设定条目 / 叙事线，各带出场或出现章数、水位、状态 | `buildCastIndex` / `buildLoreIndex` / `readThreads` |
 * | `file` | 对象以外的作者文件（README、笔记……），只能按路径读、搜 | `listLooseFiles`，只 stat 不读 |
 *
 * 列表类一次最多 `limit` 条（缺省 {@link CATALOG_LIMIT}，上限 {@link CATALOG_LIMIT_CAP}），超了写明还剩多少、怎么缩小
 * （第 2 条：不静默截断）。元数据目录不出现在输出里：细纲、角色卡这些只给对象名，目录名只有 Novelwarden 知道。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { int, objectSchema, str } from '../schema';
import { SINGLE_SOURCE_RULES } from './rules';
import { formatTarget, kindOfPath } from '../../workspace';
import type { TargetIndex } from '../../workspace';
import { looksTextual } from '../../workspace/search';
import { isIgnoredDir } from '../../model/fs';
import { loreBrief } from '../../model/loreFile';
import type { NovelProject } from '../../model/project';
import { parseChangeLine } from '../../model/slice';
import type { ChangeLine } from '../../model/slice';
import { foreshadowingOf, isForeshadowClosed, threadStatus } from '../../model/threadFile';
import type { ThreadFileBase } from '../../model/threadFile';
import { isLeadCard } from '../../context/layers/render';
import { listAnnotationFiles } from '../../views/annotations';
import { buildCastIndex } from '../../views/cast';
import { buildLoreIndex } from '../../views/lore';
import { PipelineIndex, PlotPipeline, buildPipelineIndex, duplicateChapterNos } from '../../views/pipeline';

/** 列表类 scope 缺省一次列几条（沿用 `list` 的 60：一屏扫得完）。 */
export const CATALOG_LIMIT = 60;
/** `limit` 最多给到几条。 */
export const CATALOG_LIMIT_CAP = 200;
/** 总览里角色、设定、叙事线各最多点名几个，多了指路对应的 scope。 */
export const OVERVIEW_NAMES = 30;

export const CATALOG_SCOPES = ['overview', 'chapter', 'character', 'lore', 'thread', 'file'] as const;
type Scope = (typeof CATALOG_SCOPES)[number];

/** 设定条目的一句话在列表里最多几个字。 */
const BRIEF_CHARS = 40;

export const catalogTool: ToolDef = {
  name: 'catalog',
  description:
    '看全书有什么（只读）。缺省 scope=overview 一屏总览：开头是「一类信息只写一处」的规则，再是基础文档（config / premise / style / review / global）、' +
    '各分卷的章号区间、章节进度与待同步的章、角色、设定、叙事线。' +
    'scope=chapter 列章节表（对象名、标题、所在分卷、字数、同步状态与正文路径），from / to 限定章号；' +
    'scope=character / lore / thread 列全部角色卡、设定条目、叙事线；scope=file 列对象以外的作者文件（只能按路径读、搜）。' +
    `一次最多 limit 条（缺省 ${CATALOG_LIMIT}，最多 ${CATALOG_LIMIT_CAP}），超出会说还剩多少、怎么缩小。`,
  parameters: objectSchema({
    scope: str('看什么：overview 总览（缺省）、chapter 章节表、character 角色卡、lore 设定、thread 叙事线、file 对象以外的文件。', [
      ...CATALOG_SCOPES,
    ]),
    from: int('只对 scope=chapter：从第几章列起。'),
    to: int('只对 scope=chapter：列到第几章。'),
    limit: int(`列表最多几条，缺省 ${CATALOG_LIMIT}，最多 ${CATALOG_LIMIT_CAP}。总览不看它。`),
  }),

  check: checkCatalogArgs,

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    // 不经注册表直接调（测试、ACP 扩展）也兜一次。
    const issue = checkCatalogArgs(args);
    if (issue) {
      return { text: '', error: issue };
    }
    const scope = scopeOf(args.scope) ?? 'overview';
    const limit = Math.min(CATALOG_LIMIT_CAP, typeof args.limit === 'number' ? args.limit : CATALOG_LIMIT);
    const project = ctx.project;
    let out: { text: string; count: number };
    switch (scope) {
      case 'overview':
        out = await overview(project);
        break;
      case 'chapter':
        out = await chapterTable(project, {
          ...(typeof args.from === 'number' ? { from: args.from } : {}),
          ...(typeof args.to === 'number' ? { to: args.to } : {}),
          limit,
        });
        break;
      case 'character':
        out = await characterList(project, limit);
        break;
      case 'lore':
        out = await loreList(project, limit);
        break;
      case 'thread':
        out = await threadList(project, limit);
        break;
      case 'file':
        out = await fileList(project, limit);
        break;
    }
    return { text: out.text, display: { title: `catalog ${scope}`, detail: `${out.count} 项` } };
  },
};

function present(v: unknown): boolean {
  return v !== undefined && v !== null;
}

/** 参数对不对（零 I/O）：from / to 只对 chapter，整数 ≥ 1，from 不大于 to。类型与枚举由通用校验管。 */
function checkCatalogArgs(args: Record<string, unknown>): string | undefined {
  const scope = scopeOf(args.scope);
  if ((present(args.from) || present(args.to)) && scope !== 'chapter') {
    return 'from / to 只对 scope=chapter 有效。';
  }
  for (const key of ['from', 'to', 'limit'] as const) {
    const v = args[key];
    if (present(v) && !(typeof v === 'number' && Number.isInteger(v) && v >= 1)) {
      return `${key} 要是 ≥ 1 的整数。`;
    }
  }
  if (typeof args.from === 'number' && typeof args.to === 'number' && args.from > args.to) {
    return `from（${args.from}）比 to（${args.to}）大。`;
  }
  return undefined;
}

function scopeOf(raw: unknown): Scope | undefined {
  return CATALOG_SCOPES.find((s) => s === raw);
}

/**
 * 对象以外的作者文件：`kindOfPath` 认成 `other`、扩展名像文本（与搜索同一个判据 `looksTextual`），且不在隐藏目录
 * （元数据目录、`.git`）、草稿、导出目录下。`catalog scope=file` 与 `search kinds=file` 共用：列得出的就搜得到。
 */
export function isLooseFile(project: NovelProject, rel: string): boolean {
  if (kindOfPath(project, rel).kind !== 'other') {
    return false;
  }
  const segments = rel.split('/');
  if (segments.some((s) => isIgnoredDir(s))) {
    return false;
  }
  const exportRel = project.relPath(project.exportDir);
  if (rel === exportRel || rel.startsWith(`${exportRel}/`)) {
    return false;
  }
  return looksTextual(segments[segments.length - 1]);
}

// ---------------------------------------------------------------- 总览

const REVIEW_STATE: Record<'missing' | 'template' | 'written', string> = {
  missing: '还没有',
  template: '还是空模板',
  written: '已写',
};

async function overview(project: NovelProject): Promise<{ text: string; count: number }> {
  const index = await buildPipelineIndex(project);
  const [cards, entries, threadPaths, layout, styleUntouched, review, global, annotationFiles, loose] = await Promise.all([
    project.listCharacters(),
    project.listLore(),
    project.listThreadPaths(),
    project.volumeLayout(),
    project.styleGuideUntouched(),
    project.reviewGuideState(),
    project.readGlobalSummary(),
    listAnnotationFiles(project),
    looseFiles(project),
  ]);
  const filled = await project.settingFilled({ config: index.config, characters: cards, lore: entries, chapters: index.chapters });
  const through = index.manifest.globalSummaryThrough;

  const out: string[] = ['# 全书目录', '', '## 一类信息只写一处', ...SINGLE_SOURCE_RULES.map((r) => `- ${r}`)];
  out.push(
    '',
    '## 基础文档',
    `- config 小说配置：${filled.config ? '已填' : '还是空模板'}`,
    `- premise 全书走向：${filled.premise ? '已填' : '还是空模板'}`,
    `- style 文风指南：${styleUntouched ? '还是模板' : '已写'}`,
    `- review 审核指南（只给审核用，写前简报不带）：${REVIEW_STATE[review]}`,
    `- global 全文大纲：${hasOutline(global) ? `已写${through ? `（上次记到第 ${through} 章）` : ''}` : '还没有'}`
  );

  if (layout.volumes.length > 0) {
    out.push('', `## 分卷（${layout.volumes.length} 个）`);
    const firstEmpty = layout.empty[0];
    for (const vol of layout.volumes) {
      const span = layout.spans.get(vol);
      const what = span
        ? range(span.from, span.to)
        : vol === firstEmpty
          ? '空（接在全书最后的新章落进这里）'
          : '还没有章';
      out.push(`- ${vol}：${what}`);
    }
    const root = layout.spans.get('');
    if (root) {
      out.push(`- 不在分卷里：${range(root.from, root.to)}`);
    }
  }

  out.push('', '## 章节', chapterSummary(index));
  const warnings = chapterWarnings(project, index);
  out.push(...warnings);

  const tindex: TargetIndex = { chapters: index.chapters, plots: index.plots };
  out.push('', namesLine('角色', byName(cards.map((c) => formatTarget(project, c.relPath, tindex))), 'character'));
  out.push(namesLine('设定', byName(entries.map((e) => formatTarget(project, e.relPath, tindex))), 'lore'));
  out.push(namesLine('叙事线', threadPaths.map((rel) => formatTarget(project, rel, tindex)), 'thread'));

  const openNotes = annotationFiles.reduce((n, f) => n + f.items.length, 0);
  const others: string[] = [];
  if (openNotes > 0) {
    others.push(`- 待处理批注 ${openNotes} 条：annotations list`);
  }
  if (loose.length > 0) {
    others.push(`- 对象以外的作者文件 ${loose.length} 份：catalog scope=file`);
  }
  if (others.length > 0) {
    out.push('', '## 其他', ...others);
  }
  return { text: out.join('\n'), count: index.rows.length + cards.length + entries.length + threadPaths.length };
}

/**
 * 全文大纲写过没有：去掉标题与整行括号里的占位（初始化模板「（尚未生成……）」）之后还有字。只看有没有，不判写得全不全。
 */
function hasOutline(body: string): boolean {
  return body.split(/\r?\n/).some((line) => {
    const l = line.trim();
    return l !== '' && !l.startsWith('#') && !/^[（(].*[）)]$/.test(l);
  });
}

/** 对象名按自然顺序排（`角色2` 在 `角色10` 前面），列表与总览同一个顺序。 */
function byName(names: readonly string[]): string[] {
  return [...names].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));
}

function range(from: number, to: number): string {
  return from === to ? `第 ${from} 章` : `第 ${from}–${to} 章`;
}

function wordsText(n: number): string {
  return n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n} 字`;
}

/** 有正文且不是空文件。 */
function hasProse(r: PlotPipeline): boolean {
  return r.chapter.exists && r.chapter.words > 0;
}

/** 一串升序章号压成区间：`[3, 5, 6, 7, 9]` → `[3, 5–7, 9]`。 */
function compactNos(nos: readonly number[]): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < nos.length) {
    let j = i;
    while (j + 1 < nos.length && nos[j + 1] === nos[j] + 1) {
      j++;
    }
    parts.push(j === i ? `${nos[i]}` : `${nos[i]}–${nos[j]}`);
    i = j + 1;
  }
  return parts;
}

/** 一串章号写成「第 3、5–7、9 章」；区间多了只点名前 max 段，后面说一共几章（第 2 条：不静默截断）。 */
function nosText(nos: readonly number[], max = 8): string {
  const parts = compactNos(nos);
  return parts.length > max ? `第 ${parts.slice(0, max).join('、')} 章等 ${nos.length} 章` : `第 ${parts.join('、')} 章`;
}

function chapterSummary(index: PipelineIndex): string {
  const rows = index.rows;
  if (rows.length === 0) {
    return '还没有章节（新建用 write target=plot:1 排细纲，或 write target=chapter:1 直接写正文）。';
  }
  const written = rows.filter(hasProse);
  const words = written.reduce((n, r) => n + r.chapter.words, 0);
  const synced = written.filter((r) => !r.summary.stale);
  const unsynced = written.filter((r) => r.summary.stale).map((r) => r.no);
  const empty = rows.filter((r) => r.chapter.exists && r.chapter.words === 0).map((r) => r.no);
  const planned = rows.filter((r) => !r.chapter.exists && r.plot.exists).map((r) => r.no);
  const parts = [`共 ${rows.length} 章：已写 ${written.length} 章 · ${wordsText(words)}`, `已同步 ${synced.length} 章`];
  if (unsynced.length > 0) {
    parts.push(`待同步 ${unsynced.length} 章（${nosText(unsynced)}，用 sync 逐章同步）`);
  }
  if (empty.length > 0) {
    parts.push(`正文还空着 ${empty.length} 章（${nosText(empty)}）`);
  }
  if (planned.length > 0) {
    parts.push(`只有细纲 ${planned.length} 章（${nosText(planned)}）`);
  }
  return parts.join('；');
}

/** 跳号、同号多份正文、孤儿细纲：只说事实，处理是作者在工程页的事。 */
function chapterWarnings(project: NovelProject, index: PipelineIndex): string[] {
  const out: string[] = [];
  const nos = index.rows.map((r) => r.no);
  const missing: number[] = [];
  for (let i = 0; i < nos.length; i++) {
    const prev = i === 0 ? 0 : nos[i - 1];
    for (let n = prev + 1; n < nos[i]; n++) {
      missing.push(n);
    }
  }
  if (missing.length > 0) {
    out.push(`⚠ 跳号：${nosText(missing)}不存在`);
  }
  const dup = duplicateChapterNos(index.chapters);
  if (dup.length > 0) {
    out.push(`⚠ 同号多份正文：${nosText(dup)}（catalog scope=chapter 看路径；合并或改号请作者在工程页处理）`);
  }
  const orphans = orphanNos(project, index);
  if (orphans.length > 0) {
    out.push(`⚠ ${nosText(orphans)}另有没配上正文的孤儿细纲（正文改名留下的，内容不作数，作者在工程页处理）`);
  }
  return out;
}

/** 孤儿细纲（不是这一章认下的那一份，`plotFor` 口径，同 brief）所在的章号，升序去重。 */
function orphanNos(project: NovelProject, index: PipelineIndex): number[] {
  const nos = index.plots.filter((p) => p !== project.plotFor(p.no, index.plots, index.chapters)).map((p) => p.no);
  return [...new Set(nos)].sort((a, b) => a - b);
}

function namesLine(title: string, names: readonly string[], scope: Scope): string {
  if (names.length === 0) {
    return `## ${title}（0）：还没有`;
  }
  const shown = names.slice(0, OVERVIEW_NAMES).join('、');
  const more = names.length > OVERVIEW_NAMES ? `等 ${names.length} 个：catalog scope=${scope}` : '';
  return `## ${title}（${names.length}）：${shown}${more ? ` ${more}` : ''}`;
}

/** 对象以外的作者文件（{@link isLooseFile}），按路径排。 */
async function looseFiles(project: NovelProject): Promise<{ relPath: string; bytes: number }[]> {
  return (await project.listLooseFiles(looksTextual)).filter((f) => isLooseFile(project, f.relPath));
}

/** 列表截断的那一句（第 2 条）。 */
function moreLine(total: number, shown: number, how: string): string[] {
  return total > shown ? [`（还有 ${total - shown} 项没列：${how}）`] : [];
}

// ---------------------------------------------------------------- 章节表

async function chapterTable(
  project: NovelProject,
  opts: { from?: number; to?: number; limit: number }
): Promise<{ text: string; count: number }> {
  const index = await buildPipelineIndex(project);
  const from = opts.from ?? 0;
  const to = opts.to ?? Number.POSITIVE_INFINITY;
  const rows = index.rows.filter((r) => r.no >= from && r.no <= to);
  const ranged = opts.from !== undefined || opts.to !== undefined;
  const where = ranged ? `第 ${opts.from ?? 1}–${opts.to ?? '最后'} 章` : '';
  if (rows.length === 0) {
    return {
      text: index.rows.length === 0 ? '还没有章节。' : `${where}之间没有章（全书有 ${range(index.rows[0].no, index.rows[index.rows.length - 1].no)} 里的 ${index.rows.length} 章）。`,
      count: 0,
    };
  }
  const shown = rows.slice(0, opts.limit);
  const lines = [`# 章节表（${ranged ? `${where}，` : ''}共 ${rows.length} 章）`];
  for (const r of shown) {
    lines.push(chapterRow(project, index, r));
  }
  if (rows.length > shown.length) {
    const next = rows[shown.length].no;
    const last = rows[rows.length - 1].no;
    lines.push(
      `（第 ${next}–${last} 章还有 ${rows.length - shown.length} 章没列：from=${next} 接着看，或用 from / to 缩小范围）`
    );
  }
  const orphans = orphanNos(project, index).filter((n) => n >= from && n <= to);
  if (orphans.length > 0) {
    lines.push(`⚠ ${nosText(orphans)}另有没配上正文的孤儿细纲（正文改名留下的，内容不作数，作者在工程页处理）`);
  }
  return { text: lines.join('\n'), count: shown.length };
}

/**
 * 一章一行。有正文的写 `chapter:N` 并带正文路径（设计稿 3.4 规定的唯一出现处）；只有细纲的写 `plot:N`、不带路径
 * （细纲在元数据目录里，路径不给 agent 看）。同号多份正文列出全部路径：章号点不准是哪一份，读写只能用路径。
 */
function chapterRow(project: NovelProject, index: PipelineIndex, r: PlotPipeline): string {
  const same = index.chapters.filter((c) => c.order === r.no);
  const title = r.title ? `《${r.title}》` : '';
  if (same.length > 1) {
    return `- chapter:${r.no}${title} ⚠ 同号 ${same.length} 份正文：${same.map((c) => c.relPath).join('、')}（读写用路径点名；合并或改号请作者在工程页处理）`;
  }
  const rel = r.chapter.exists ? r.chapter.relPath : r.plot.relPath;
  const vol = project.volumeOf(rel);
  // 标题与卷名都没有时补一个空格，免得章号和字数粘成一串数字（`chapter:12 3120 字`）。
  const volText = vol ? `〔${vol}〕` : title ? '' : ' ';
  if (r.chapter.exists) {
    const state =
      r.chapter.words === 0
        ? '正文还空着'
        : !r.summary.stale
          ? '已同步'
          : r.summary.exists
            ? '同步后正文又改过'
            : '待同步';
    const upstream = r.chapter.upstreamStale ? ' · 细纲在正文写完之后改过' : '';
    return `- chapter:${r.no}${title}${volText}${r.chapter.words} 字 · ${state}${upstream}（${r.chapter.relPath}）`;
  }
  return `- plot:${r.no}${title}${volText}未写 · ${r.plot.filled ? '细纲已排' : '细纲只有骨架'}`;
}

// ---------------------------------------------------------------- 角色 / 设定 / 叙事线 / 文件

async function characterList(project: NovelProject, limit: number): Promise<{ text: string; count: number }> {
  const cast = await buildCastIndex(project);
  const target = (m: (typeof cast.known)[number]) => (m.card ? formatTarget(project, m.card.relPath) : m.name);
  const members = cast.known
    .filter((m) => m.card)
    .sort((a, b) => target(a).localeCompare(target(b), 'zh-Hans-CN', { numeric: true }));
  if (members.length === 0) {
    return { text: '还没有角色卡（建一张：write target=character:名）。', count: 0 };
  }
  const active = members.filter((m) => !m.card?.archived);
  const archived = members.filter((m) => m.card?.archived);
  const shown = active.slice(0, limit);
  const lines = [`# 角色卡（${members.length}）`];
  for (const m of shown) {
    const card = m.card;
    if (!card) {
      continue;
    }
    const ref = formatTarget(project, card.relPath);
    const leaf = card.slug.slice(card.slug.lastIndexOf('/') + 1);
    const who = [
      card.aliases.length > 0 ? `又称 ${card.aliases.join('、')}` : '',
      card.name !== leaf ? `卡上的名字是 ${card.name}` : '',
    ].filter(Boolean);
    const parts = [`- ${ref}${who.length > 0 ? `（${who.join('，')}）` : ''}`];
    if (isLeadCard(card)) {
      parts.push('主角');
    }
    const last = m.plots[m.plots.length - 1];
    parts.push(last === undefined ? '同步过的章里还没出场' : `出场 ${m.plots.length} 章，上次第 ${last} 章`);
    if (card.updatedThrough !== undefined) {
      parts.push(`卡片水位第 ${card.updatedThrough} 章`);
    }
    const latest = latestChangeOf(card.sections.变化);
    if (latest) {
      parts.push(`最新：第 ${latest.chapter} 章 · ${latest.section || '其他'}：${latest.text}`);
    }
    lines.push(parts.join(' · '));
  }
  lines.push(...moreLine(active.length, shown.length, `调大 limit（最多 ${CATALOG_LIMIT_CAP}），或用 search kinds=character 找`));
  if (archived.length > 0) {
    lines.push(`归档（${archived.length}）：${archived.map((m) => target(m)).join('、')}（照常能 read / search，只是不再参与自动装配）`);
  }
  if (cast.unknown.length > 0) {
    lines.push(`另有 ${cast.unknown.length} 个人在同步过的细纲里出场、还没有角色卡（check 全书体检有清单）。`);
  }
  return { text: lines.join('\n'), count: shown.length };
}

/** 「变化」一节里章号最大的那一条（角色此刻最新的状态），解析不出或没写就是 undefined——不新增字段，只读现有数据。 */
function latestChangeOf(section: string): ChangeLine | undefined {
  const changes = (section ?? '')
    .split(/\r?\n/)
    .map(parseChangeLine)
    .filter((c): c is ChangeLine => !!c);
  return changes.length > 0 ? changes.reduce((a, b) => (b.chapter >= a.chapter ? b : a)) : undefined;
}

async function loreList(project: NovelProject, limit: number): Promise<{ text: string; count: number }> {
  const lore = await buildLoreIndex(project, {}, { pending: false });
  const lines: string[] = [];
  if (lore.known.length === 0) {
    lines.push('还没有设定条目（建一条：write target=lore:分类/名）。');
  } else {
    const active = lore.known.filter((rec) => !rec.entry.archived);
    const archived = lore.known.filter((rec) => rec.entry.archived);
    const shown = active.slice(0, limit);
    lines.push(`# 设定（${lore.known.length}）`);
    for (const rec of shown) {
      const brief = clip(loreBrief(rec.entry), BRIEF_CHARS);
      const parts = [`- ${formatTarget(project, rec.entry.relPath)}`, brief || '（条目只有标题）'];
      if (rec.entry.alwaysInclude) {
        parts.push('常驻底盘');
      }
      parts.push(rec.chapters.length > 0 ? `出现 ${rec.chapters.length} 章` : '同步过的章里还没出现');
      if (rec.entry.updatedThrough !== undefined) {
        parts.push(`水位第 ${rec.entry.updatedThrough} 章`);
      }
      lines.push(parts.join(' · '));
    }
    lines.push(...moreLine(active.length, shown.length, `调大 limit（最多 ${CATALOG_LIMIT_CAP}），或用 search kinds=lore 找`));
    if (archived.length > 0) {
      lines.push(
        `归档（${archived.length}）：${archived.map((rec) => formatTarget(project, rec.entry.relPath)).join('、')}（照常能 read / search，只是不再参与自动装配）`
      );
    }
  }
  if (lore.unknown.length > 0) {
    lines.push(`另有 ${lore.unknown.length} 个设定名在已同步的细纲里出现、还没有条目（check 全书体检有清单）。`);
  }
  return { text: lines.join('\n'), count: Math.min(lore.known.length, limit) };
}

async function threadList(project: NovelProject, limit: number): Promise<{ text: string; count: number }> {
  const [book, chapters, plots] = await Promise.all([project.readThreads(), project.listChapters(), project.listPlots()]);
  const now = Math.max(0, ...chapters.map((c) => c.order), ...plots.map((p) => p.no));
  const tindex: TargetIndex = { chapters, plots };
  const items: string[] = book.threads.map(
    (t) => `- ${formatTarget(project, t.relPath, tindex)}（${t.kind}）· ${threadStatus(t)} · ${foreshadowText(t, now)}`
  );
  const unfiled = foreshadowingOf(book.unfiled, now);
  if (unfiled.length > 0 || book.threads.length === 0) {
    items.push(`- ${formatTarget(project, book.unfiled.relPath, tindex)} · ${foreshadowText(book.unfiled, now)}`);
  }
  if (book.threads.length === 0 && unfiled.length === 0) {
    return { text: '还没有叙事线（建一条：write target=thread:名）。', count: 0 };
  }
  const shown = items.slice(0, limit);
  const lines = [`# 叙事线（${book.threads.length} 条${unfiled.length > 0 ? '，另有未归属的伏笔' : ''}）`, ...shown];
  lines.push(...moreLine(items.length, shown.length, `调大 limit（最多 ${CATALOG_LIMIT_CAP}），或用 search kinds=thread 找`));
  return { text: lines.join('\n'), count: shown.length };
}

function foreshadowText(file: ThreadFileBase, now: number): string {
  const all = foreshadowingOf(file, now);
  if (all.length === 0) {
    return '没有伏笔';
  }
  const open = all.filter((f) => !isForeshadowClosed(f.status)).length;
  return `伏笔 ${all.length} 条（未收 ${open}）`;
}

async function fileList(project: NovelProject, limit: number): Promise<{ text: string; count: number }> {
  const files = await looseFiles(project);
  if (files.length === 0) {
    return { text: '除了书里的对象，工程里没有别的作者文件。', count: 0 };
  }
  const shown = files.slice(0, limit);
  const lines = [
    `# 对象以外的作者文件（${files.length}）：只能按路径 read / search，Novelwarden 不替它们新建`,
    ...shown.map((f) => `- ${f.relPath} · ${sizeText(f.bytes)}`),
    ...moreLine(files.length, shown.length, `调大 limit（最多 ${CATALOG_LIMIT_CAP}），或用 search kinds=file 找`),
  ];
  return { text: lines.join('\n'), count: shown.length };
}

function sizeText(bytes: number): string {
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} 字节`;
}

function clip(value: string, max: number): string {
  const one = value.replace(/\s+/g, ' ').trim();
  const chars = Array.from(one);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : one;
}
