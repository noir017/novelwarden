/**
 * `rename`：给书里的对象改名——一章（正文与细纲一起）、角色卡、设定（可换到已有的分类）、叙事线。
 *
 * 名字只存一处：**名字就是文件名**，所以改名只改文件名、文件内容一个字节不动（`features/rename.ts`，与工程页的重命名
 * 同一份规则）。撞名、名字不能原样当文件名、一章正文与细纲有一边跟不过去、文件里还留着旧版本记的名字副本，一律拒、
 * 什么都不动。改动记进改动账（一条「改名」），作者在对话页撤销这一步就是改回原名。
 *
 * 别处写着旧名字的地方不替换：回执里列出来（字面量搜，最多 {@link USES_LIMIT} 条），由 agent 用 `edit` 逐处改，
 * 或请作者在工程页全书替换——旧名字也可能就是该留的（别人对他的旧称呼）。不给删除、移动到别的卷（AGENTS 第 25 条）。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { objectSchema, str } from '../schema';
import { isTargetError, loadTargetIndex, parseTarget, resolveForRead } from './locator';
import { applyRename, isRenameError, nameUses, planRename } from '../../features/rename';
import { WsError, formatTarget } from '../../workspace';
import { describeError } from '../../runtime/logger';
import { clip } from './naming';

/** 回执里最多列几处旧名字。 */
const USES_LIMIT = 30;

const RENAMABLE = new Set(['chapter', 'plot', 'character', 'lore', 'thread']);

const DESCRIPTION =
  '给书里的对象改名：chapter:N / plot:N（一章的名字是正文与细纲共用的文件名，两边一起改，章号不变）、character:名、lore:名、thread:名。' +
  '名字就是文件名，只改文件名、文件内容一个字不动；作者可以在对话页撤销（改回原名）。' +
  '新名字要能原样当文件名（不含 \\ / : * ? " < > | 与空白）；设定可写「分类/名字」挪到已有的分类。' +
  '撞名（别的卡的名字或别名、别的设定的标题或关键词、别的线）、一章正文与细纲有一边跟不过去时拒绝、什么都不动。' +
  '别处写着旧名字的地方不替换：结果里列出来，需要改的用 edit 逐处改（旧名字也可能是该留的称呼）。' +
  '不给删除、挪到别的分卷、改分卷名（请作者在工程页做）。';

function argIssue(args: Record<string, unknown>): string | undefined {
  if (typeof args.target !== 'string' || !args.target.trim()) {
    return 'target 必填：要改名的对象，如 chapter:12、character:林默、lore:地点/北岭、thread:玉佩的来历。';
  }
  if (typeof args.name !== 'string' || !args.name.trim()) {
    return 'name 必填：新名字（章只写标题，不带章号）。';
  }
  const p = parseTarget(args.target);
  if (isTargetError(p)) {
    return p.error;
  }
  if (!RENAMABLE.has(p.kind)) {
    return `只给 chapter / plot / character / lore / thread 改名；${p.canonical} 不行（配置、文风这些是固定文件名）。`;
  }
  if (p.section !== undefined || p.line !== undefined) {
    return 'target 不带 #小节 或 #行号：改名改的是整个对象。';
  }
  return undefined;
}

export const renameTool: ToolDef = {
  name: 'rename',
  mutating: true,

  intent(args): ToolIntent {
    const target = typeof args.target === 'string' ? args.target.trim() : '';
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    return {
      gate: 'mutating',
      title: target && name ? `把「${clip(target)}」改名为「${clip(name)}」` : '给一个对象改名',
      detail: '只改文件名，文件内容一个字不动；一章的正文与细纲一起改名。别处写着旧名字的地方不替换。',
    };
  },

  description: DESCRIPTION,
  parameters: objectSchema(
    {
      target: str('要改名的对象：chapter:N、plot:N、character:名、lore:名（可带分类）、thread:名。'),
      name: str('新名字。章只写标题（章号不变）；设定可写「分类/名字」挪到已有的分类。'),
    },
    ['target', 'name']
  ),

  check(args) {
    return argIssue(args);
  },

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const issue = argIssue(args);
    if (issue) {
      return { text: '', error: issue };
    }
    const project = ctx.project;
    const p = parseTarget(args.target);
    if (isTargetError(p)) {
      return { text: '', error: p.error };
    }
    const r = await resolveForRead(project, p);
    if (isTargetError(r)) {
      return { text: '', error: r.candidates?.length ? `${r.error} 候选：${r.candidates.join('、')}` : r.error };
    }
    const plan = await planRename(project, r.relPath, String(args.name));
    if (isRenameError(plan)) {
      return { text: '', error: `${plan.error} 什么都没改。` };
    }
    let to: string;
    try {
      to = await applyRename(project, plan);
    } catch (err) {
      return { text: '', error: `${err instanceof WsError ? err.message : describeError(err)}。什么都没改。` };
    }

    const index = await loadTargetIndex(project);
    const before = plan.kind === 'chapter' ? `第 ${plan.no} 章「${plan.oldName}」` : `${kindLabel(plan.kind)}「${plan.oldName}」`;
    const lines = [
      `已改名：${before} → ${formatTarget(project, to, index)}（${to}）。只改了文件名${plan.kind === 'chapter' ? '，细纲与草稿跟着改' : ''}，内容一个字没动。`,
      ...plan.notes,
    ];
    const uses = await nameUses(project, plan.oldName, USES_LIMIT);
    if (uses.hits.length > 0) {
      lines.push(
        `全书还有这些地方写着旧名字「${plan.oldName}」，没替换（该改的用 edit 逐处改；细纲 frontmatter 里的 cast 是同步记的出场，重新同步时更新）：`,
        ...uses.hits.map((h) => `${formatTarget(project, h.rel, index)}#${h.line}  ${h.text.trim()}`)
      );
      if (uses.dropped > 0) {
        lines.push(`⚠ 另有 ${uses.dropped} 处没列：用 search 搜「${plan.oldName}」，传 offset=0 起逐条翻页看全（count=true 看每份各几次）。`);
      }
    } else {
      lines.push(`全书没有别处写着旧名字「${plan.oldName}」。`);
    }
    return {
      text: lines.join('\n'),
      display: { title: `rename ${clip(plan.oldName)} → ${clip(plan.newName)}`, detail: `${uses.hits.length + uses.dropped} 处旧名字` },
    };
  },
};

function kindLabel(kind: string): string {
  return kind === 'character' ? '角色卡' : kind === 'lore' ? '设定' : '叙事线';
}
