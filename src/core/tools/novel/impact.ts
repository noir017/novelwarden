/**
 * `impact` —— 改一章（正文或细纲）、一张角色卡或一条设定之前，看**后文哪几章、哪几份档案会被波及**。只读、不花钱、不写盘；
 * 聚合在 `views/impact.ts`（编辑器日后也用那一份），这里只管认对象名与排成模型读得动的文本。
 *
 * 结果分区写给外部 agent：**未定稿的计划细纲是唯一可以起草联动修改的区**（行首写 `plot:N`，可以直接改）；已写正文的章只读核对
 * （行首写 `chapter:N`，改正文是作者的事，有出入告诉作者）。输出一律用对象名、不出现路径（设计稿 3.4）。每组最多 `limit` 条，
 * 超了写「另有 N 条」（第 2 条）。
 *
 * 章与细纲只看章号（影响面按号算），所以同号多份正文不影响结果、不报歧义；正文与细纲都没有才报错。角色卡与设定要落到一份
 * 确定的文件，认法与歧义照 locator。也认这四种文件的路径（换算成对象名再算）；带 `#小节` 照算整个对象并说一声（第 1 条：容错）。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { int, objectSchema, str } from '../schema';
import { formatTarget } from '../../workspace';
import type { NovelProject } from '../../model/project';
import { IMPACT_LIMIT, ImpactGroup, ImpactHit, ImpactKind, ImpactReport, ImpactTarget, buildImpact } from '../../views/impact';
import { isTargetError, loadTargetIndex, parseTarget, resolveForRead } from './locator';
import type { ParsedTarget, TargetError } from './locator';

export const impactTool: ToolDef = {
  name: 'impact',
  description:
    '改动前看影响面（只读、不花钱）：改一章正文或细纲、一张角色卡、一条设定之后，后文哪几章、哪几份档案可能要跟着动。' +
    '按细纲里已经结构化的几节认：同一条叙事线与伏笔的后续事件、同一个设定的后续章、状态变更的继承（直到那个人下一次变更）为强信号，' +
    '只是出场为弱信号；另列角色卡、设定条目、全文大纲水位不早于这一章的（可能写着改动前的结论）与正文里只能全文搜的盲区。' +
    '结果分两区：还没写正文的计划细纲（只对这一区起草联动修改）与已写正文的章（只读核对，有出入告诉作者）。' +
    'target 是要改的那一个：chapter:N、plot:N、character:名、lore:名；after 只看第 after 章之后（章缺省是它自己的章号，角色卡与设定缺省 0）；' +
    `limit 每组最多几条（缺省 ${IMPACT_LIMIT}），超出会说还有几条。结果里计划区写 plot:N（可起草联动修改），已写区写 chapter:N（只读核对）。`,
  parameters: objectSchema(
    {
      target: str('要改的那一个：chapter:N、plot:N、character:名、lore:名（也认这几种文件的路径）。'),
      after: int('只看第 after 章之后。章缺省是它自己的章号，角色卡与设定缺省 0。'),
      limit: int(`每组最多几条，缺省 ${IMPACT_LIMIT}。`),
    },
    ['target']
  ),

  check(args) {
    if (args.after !== undefined && args.after !== null && !(Number.isInteger(args.after) && (args.after as number) >= 0)) {
      return 'after 要是 ≥ 0 的整数章号。';
    }
    if (args.limit !== undefined && args.limit !== null && !(Number.isInteger(args.limit) && (args.limit as number) >= 1)) {
      return 'limit 要是 ≥ 1 的整数。';
    }
    return undefined;
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const parsed = parseTarget(args.target);
    if (isTargetError(parsed)) {
      return { text: '', error: parsed.error };
    }
    const target = await impactTargetOf(ctx.project, parsed);
    if (isTargetError(target)) {
      return { text: '', error: target.error };
    }
    const r = await buildImpact(ctx.project, target, {
      ...(typeof args.after === 'number' ? { after: args.after } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
    });
    if ('error' in r) {
      return { text: '', error: r.error };
    }
    if (parsed.section !== undefined || parsed.line !== undefined) {
      r.warnings.unshift(`按整个对象算，#${parsed.section ?? parsed.line} 不起作用。`);
    }
    const ref = target.ref ?? target.relPath;
    const total = r.planned.items.length + r.planned.dropped + r.written.items.length + r.written.dropped;
    return { text: renderImpact(ctx.project, r, ref), display: { title: `impact ${ref}`, detail: `${total} 章可能受影响` } };
  },
};

const KIND_TEXT = 'impact 只认 chapter:N、plot:N、character:名、lore:名';

/**
 * 对象名（或路径）→ `buildImpact` 要的目标。章与细纲只要章号，两边都没有才报错；角色卡与设定照 locator 认到那一份文件。
 * 路径先经 locator 换成对象（不存在的路径照 locator 报「文件不存在」，不再按章号去猜别的文件）。
 */
async function impactTargetOf(project: NovelProject, p: ParsedTarget): Promise<ImpactTarget | TargetError> {
  if (p.kind === 'chapter' || p.kind === 'plot') {
    return chapterTarget(project, p.kind, p.no, p.canonical);
  }
  if (p.kind !== 'character' && p.kind !== 'lore' && p.kind !== 'file') {
    return { error: `${KIND_TEXT}，收到的是 ${p.canonical}。` };
  }
  const r = await resolveForRead(project, p);
  if (isTargetError(r)) {
    return r;
  }
  if (r.kind === 'chapter' || r.kind === 'plot') {
    // 路径点名的正文或细纲：同样只按章号算，对象名沿用换算的结果（同号、孤儿时就是路径）。
    const t = await chapterTarget(project, r.kind, r.no, r.canonical);
    return isTargetError(t) ? t : { ...t, relPath: r.relPath };
  }
  if (r.kind !== 'character' && r.kind !== 'lore') {
    return { error: `${KIND_TEXT}，收到的是 ${r.canonical}。` };
  }
  return { kind: r.kind, relPath: r.relPath, ref: r.canonical };
}

async function chapterTarget(
  project: NovelProject,
  kind: Extract<ImpactKind, 'chapter' | 'plot'>,
  no: number | undefined,
  ref: string
): Promise<ImpactTarget | TargetError> {
  if (no === undefined) {
    return { error: `认不出 ${ref} 是第几章。` };
  }
  const { chapters, plots } = await loadTargetIndex(project);
  const chapter = chapters.find((c) => c.order === no);
  const plot = project.plotFor(no, plots, chapters) ?? plots.find((x) => x.no === no);
  if (!chapter && !plot) {
    return { error: `第 ${no} 章的正文与细纲都没有（catalog scope=chapter 看有哪些）。` };
  }
  const rel = chapter?.relPath ?? plot?.relPath ?? '';
  return { kind, relPath: rel, no, ref };
}

/** 报告 → 文本。全程只用对象名：计划区给要改的 `plot:N`，已写区给只读的 `chapter:N`，档案经 `formatTarget` 换算。 */
export function renderImpact(project: NovelProject, r: ImpactReport, ref: string): string {
  const parts: string[] = [];
  const chapterish = r.target.kind === 'chapter' || r.target.kind === 'plot';
  const title = chapterish && r.target.title ? `《${r.target.title}》` : '';
  const head = [`# 改动影响面：${ref}${title} · 只看第 ${r.after} 章之后`, ...r.warnings];
  if (r.links.length > 0) {
    head.push(`关联：${r.links.join('；')}`);
  }
  parts.push(head.join('\n'));
  parts.push(
    group(
      '未定稿的计划细纲（优先调整区：只对这一区起草联动修改建议）',
      r.planned,
      r.limit,
      hitLine,
      '（没有）'
    )
  );
  parts.push(
    group('已写正文的章（只读核对区：不要直接改正文，有出入告诉作者）', r.written, r.limit, hitLine, '（没有）')
  );
  parts.push(
    group(
      '关联档案与水位滞后',
      r.archives,
      r.limit,
      (a) => `- ${formatTarget(project, a.relPath)}：${a.note}`,
      '（没有滞后的档案）'
    )
  );
  const blind = [
    r.blind.facts > 0 ? `相关的连续性事实 ${r.blind.facts} 条（上面的章里已含；要核对原句用 read plot:N#连续性事实）` : '',
    r.blind.keywords.length > 0
      ? `正文里的隐性提及（没写进细纲的回忆、旁白、称呼）只能全文搜，建议 search：${r.blind.keywords.join('、')}`
      : '正文里的隐性提及只能全文搜（search）',
  ].filter(Boolean);
  parts.push(`## 盲区与补查\n${blind.map((b) => `- ${b}`).join('\n')}`);
  return parts.join('\n\n');
}

function hitLine(h: ImpactHit): string {
  const name = h.zone === 'planned' ? `plot:${h.no}` : `chapter:${h.no}`;
  return `- ${name}${h.title ? `《${h.title}》` : ''}（${h.state}${h.strong ? '' : '，弱'}）：${h.reasons.join('；')}`;
}

function group<T>(title: string, g: ImpactGroup<T>, limit: number, line: (x: T) => string, empty: string): string {
  const lines = g.items.length > 0 ? g.items.map(line) : [empty];
  if (g.dropped > 0) {
    lines.push(`- 另有 ${g.dropped} 条没列（每组最多 ${limit} 条：调大 limit，或用 after 只看更后面的章）`);
  }
  return `## ${title}\n${lines.join('\n')}`;
}
