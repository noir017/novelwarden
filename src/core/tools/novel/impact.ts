/**
 * `impact` —— 改一章（正文或细纲）、一张角色卡或一条设定之前，看**后文哪几章、哪几份档案会被波及**。只读、不花钱、不写盘；
 * 聚合在 `views/impact.ts`（编辑器日后也用那一份），这里只管认路径与排成模型读得动的文本。
 *
 * 结果分区写给外部 agent：**未定稿的计划细纲是唯一可以起草联动修改的区**；已写正文的章只读核对（改正文是作者的事，
 * 有出入告诉作者）。每组最多 `limit` 条，超了写「另有 N 条」（第 2 条）。
 */
import type { ToolContext, ToolDef, ToolResult } from '../types';
import { int, objectSchema, str } from '../schema';
import { resolveToolPath, text } from './naming';
import { kindOfPath, normalizeRel } from '../../workspace';
import { IMPACT_LIMIT, ImpactGroup, ImpactHit, ImpactKind, ImpactReport, buildImpact } from '../../views/impact';

const KINDS: readonly string[] = ['chapter', 'plot', 'character', 'lore'];

export const impactTool: ToolDef = {
  name: 'impact',
  description:
    '改动前看影响面（只读、不花钱）：改一章正文或细纲、一张角色卡、一条设定之后，后文哪几章、哪几份档案可能要跟着动。' +
    '按细纲里已经结构化的几节认：同一条叙事线与伏笔的后续事件、同一个设定的后续章、状态变更的继承（直到那个人下一次变更）为强信号，' +
    '只是出场为弱信号；另列角色卡、设定条目、全文大纲水位不早于这一章的（可能写着改动前的结论）与正文里只能全文搜的盲区。' +
    '结果分两区：还没写正文的计划细纲（只对这一区起草联动修改）与已写正文的章（只读核对，有出入告诉作者）。' +
    'path 是正文、细纲、角色卡或设定条目的路径；after 只看第 after 章之后（正文与细纲缺省是它自己的章号，角色卡与设定缺省 0）；' +
    `limit 每组最多几条（缺省 ${IMPACT_LIMIT}），超出会说还有几条。`,
  parameters: objectSchema(
    {
      path: str('要改的那一份：正文、细纲、角色卡或设定条目的路径（工程内相对路径）。'),
      after: int('只看第 after 章之后。正文与细纲缺省是它自己的章号，角色卡与设定缺省 0。'),
      limit: int(`每组最多几条，缺省 ${IMPACT_LIMIT}。`),
    },
    ['path']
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
    const raw = text(args.path);
    const rel = raw ? normalizeRel(resolveToolPath(ctx.project, raw)) : undefined;
    if (!rel) {
      return { text: '', error: 'path 是必填的：给正文、细纲、角色卡或设定条目的工程内相对路径。' };
    }
    const kind = kindOfPath(ctx.project, rel);
    if (!KINDS.includes(kind.kind)) {
      return {
        text: '',
        error: `impact 只认正文、细纲、角色卡、设定条目这四种路径，「${rel}」不是（是 ${kind.kind}）。`,
      };
    }
    const r = await buildImpact(
      ctx.project,
      { kind: kind.kind as ImpactKind, relPath: rel, ...(kind.no !== undefined ? { no: kind.no } : {}) },
      {
        ...(typeof args.after === 'number' ? { after: args.after } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      }
    );
    if ('error' in r) {
      return { text: '', error: r.error };
    }
    const out = renderImpact(r);
    const total = r.planned.items.length + r.planned.dropped + r.written.items.length + r.written.dropped;
    return { text: out, display: { title: `impact ${rel}`, detail: `${total} 章可能受影响` } };
  },
};

/** 报告 → 文本。 */
export function renderImpact(r: ImpactReport): string {
  const parts: string[] = [];
  const head = [`# 改动影响面：${r.target.label}（${r.target.relPath}）· 只看第 ${r.after} 章之后`, ...r.warnings];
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
      (a) => `- ${a.label}（${a.relPath}）：${a.note}`,
      '（没有滞后的档案）'
    )
  );
  const blind = [
    r.blind.facts > 0 ? `相关的连续性事实 ${r.blind.facts} 条（上面的章里已含；要核对原句用 read 那几章细纲）` : '',
    r.blind.keywords.length > 0
      ? `正文里的隐性提及（没写进细纲的回忆、旁白、称呼）只能全文搜，建议 search：${r.blind.keywords.join('、')}`
      : '正文里的隐性提及只能全文搜（search）',
  ].filter(Boolean);
  parts.push(`## 盲区与补查\n${blind.map((b) => `- ${b}`).join('\n')}`);
  return parts.join('\n\n');
}

function hitLine(h: ImpactHit): string {
  return `- 第 ${h.no} 章${h.title ? `《${h.title}》` : ''}（${h.state}${h.strong ? '' : '，弱'}）${h.relPath}：${h.reasons.join('；')}`;
}

function group<T>(title: string, g: ImpactGroup<T>, limit: number, line: (x: T) => string, empty: string): string {
  const lines = g.items.length > 0 ? g.items.map(line) : [empty];
  if (g.dropped > 0) {
    lines.push(`- 另有 ${g.dropped} 条没列（每组最多 ${limit} 条：调大 limit，或用 after 只看更后面的章）`);
  }
  return `## ${title}\n${lines.join('\n')}`;
}
