/**
 * `annotations` —— 作者留的批注：列出来、回一句话（格式在 model/annotation.ts，读写在 features/annotations.ts）。
 *
 * 作者在内置编辑器里选中一段、标上「删除 / 修改 / 增加 / 讨论 / 其它」（可以附一句说明）；agent 用 `list` 看还有哪些
 * 待处理、每一条现在落在第几段、该做什么，改正文仍用 `edit`（不另开写盘的路，第 25 条：存版、撤销得了），改完 `reply`
 * 回一句改了什么——这一条就变成「等你看」，作者验收之后点「完成」。
 *
 * **不给删除批注**：删是作者验收的那一下（REFUSED 表里的 delete / remove 当场回一句为什么）。也不给加批注：二期再说
 * （「只提意见不动手」那条路）。
 *
 * 回给模型的话要短（它每走一步重烧一遍）：一条批注几行，原文太长只留头尾；回复只列最近几条。
 */
import type { ToolContext, ToolIntent } from '../types';
import { str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import { clip, describePath, resolveToolPath, text } from './naming';
import {
  ANNOTATION_SCOPE_RULE,
  ANNOTATION_STATUS_LABEL,
  AnnotationStatus,
  clipQuoteText,
  modeSpec,
} from '../../model/annotation';
import {
  AnnotationFile,
  LocatedAnnotation,
  annotatableReason,
  listAnnotationFiles,
  readAnnotations,
} from '../../views/annotations';
import { replyToAnnotation } from '../../features/annotations';

/** 一次 list 最多列几条（多了说一声，按文件缩小范围）。 */
const LIST_LIMIT = 30;
/** 每条批注列最近几条回复。 */
const REPLY_LIMIT = 3;

const STATUS_FILTERS = ['open', 'answered', 'all'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

export const annotationsTool = defineActionTool({
  name: 'annotations',
  summary:
    '作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 讨论 / 其它，可以附一句说明。',
  usage:
    '处理批注的流程：list 看待处理的 → read 那份文件 → 照每条的「该做的事」用 edit 逐处改（讨论只回话、不改）→ ' +
    'reply 回一句改了什么（拿不准就不改，在回复里说清楚为什么）。一条批注一次 reply；不要删批注，作者验收之后自己点完成。' +
    `${ANNOTATION_SCOPE_RULE}`,

  params: {
    path: str('被批的那份文件（工程内相对路径，如 chapters/003-夜访.txt）。list 不给就列全书。'),
    id: str('批注编号，list 给的（如 a3）。'),
    text: str('回复的话：改了什么、为什么没改，或者讨论的看法。'),
    status: str('list 列哪些：open 待处理（缺省）、answered 等作者看的、all 全部。', [...STATUS_FILTERS]),
  },

  actions: {
    list: {
      label: '列批注：给了 path 就列那一份文件的，没给就列全书；缺省只列待处理的',
      costly: false,
      gate: 'auto',
      uses: ['path', 'status'],
      async run(ctx, args) {
        const status = (text(args.status) || 'open') as StatusFilter;
        if (!STATUS_FILTERS.includes(status)) {
          throw new ArgError(`status 只认 ${STATUS_FILTERS.join(' / ')}。`);
        }
        const path = text(args.path) ? resolveToolPath(ctx.project, text(args.path)) : '';
        if (path) {
          const why = annotatableReason(ctx.project, path);
          if (why) {
            throw new ArgError(why);
          }
        }
        const files = path
          ? [await readAnnotations(ctx.workspace, ctx.project, path)]
          : await listAnnotationFiles(ctx.project, ctx.workspace);
        return { text: renderList(ctx, files, status, path), calls: 0 };
      },
    },
    reply: {
      label: '回复一条批注（改完了说改了什么、没改说为什么，讨论就是你的看法）；这一条变成「等你看」',
      costly: false,
      uses: ['path', 'id', 'text'],
      requires: ['path', 'id', 'text'],
      intent(args): ToolIntent {
        return {
          gate: 'mutating',
          title: `回复批注 ${text(args.id)}`,
          detail: [text(args.path), clip(text(args.text), 120)].filter(Boolean).join('\n'),
        };
      },
      async run(ctx, args) {
        const path = resolveToolPath(ctx.project, text(args.path));
        const why = annotatableReason(ctx.project, path);
        if (why) {
          throw new ArgError(why);
        }
        let item;
        try {
          item = await replyToAnnotation(ctx.workspace, ctx.project, path, text(args.id), ctx.agentName || 'agent', text(args.text));
        } catch (err) {
          throw new ArgError(err instanceof Error ? err.message : String(err));
        }
        const spec = modeSpec(item.mode);
        return {
          text:
            `已回复 ${describePath(path, ctx.project)} 的批注 ${item.id}（${spec.label}），这一条现在是「${ANNOTATION_STATUS_LABEL[item.status]}」。` +
            (spec.edits ? '改动本身用 edit 落盘，作者在对话页上能看到、能撤销。' : ''),
          calls: 0,
        };
      },
    },
  },
});

function keep(item: LocatedAnnotation, status: StatusFilter): boolean {
  return status === 'all' || item.status === (status as AnnotationStatus);
}

function renderList(ctx: ToolContext, files: AnnotationFile[], status: StatusFilter, path: string): string {
  const which = status === 'all' ? '' : `「${ANNOTATION_STATUS_LABEL[status as AnnotationStatus]}」的`;
  const picked = files
    .map((f) => ({ file: f, items: f.items.filter((i) => keep(i, status)) }))
    .filter((f) => f.items.length > 0);
  const total = picked.reduce((n, f) => n + f.items.length, 0);
  if (total === 0) {
    const where = path ? describePath(path, ctx.project) : '全书';
    const other = files.reduce((n, f) => n + f.items.length, 0) - total;
    return `${where}没有${which}批注。${other > 0 ? `另有 ${other} 条别的状态（status=all 全列）。` : ''}`;
  }
  const lines: string[] = [`${which || '全部'}批注 ${total} 条。${ANNOTATION_SCOPE_RULE}`];
  let shown = 0;
  for (const { file, items } of picked) {
    if (shown >= LIST_LIMIT) {
      break;
    }
    lines.push('', `## ${describePath(file.target, ctx.project)}（${file.target}）`);
    if (file.targetMissing) {
      lines.push('这份文件现在读不到了（删了或搬走了），下面几条都没法定位。');
    }
    for (const item of items) {
      if (shown >= LIST_LIMIT) {
        break;
      }
      shown++;
      lines.push(...renderItem(item));
    }
  }
  if (shown < total) {
    lines.push('', `只列了前 ${shown} 条，还有 ${total - shown} 条：给 path 按文件看。`);
  }
  return lines.join('\n');
}

function renderItem(item: LocatedAnnotation): string[] {
  const spec = modeSpec(item.mode);
  const where = item.hit ? `第 ${item.hit.para} 段` : '原文已改动';
  const out = [`[${item.id}] ${spec.label} · ${ANNOTATION_STATUS_LABEL[item.status]} · ${where}`];
  if (item.hit && item.hit.state !== 'fuzzy' && item.hit.text !== item.quote) {
    out.push(`  原文（批注之后改过，现在是）：「${clipQuoteText(item.hit.text, 160)}」`);
  } else if (item.hit) {
    out.push(`  原文：「${clipQuoteText(item.hit.text, 160)}」`);
  } else if (item.quote) {
    out.push(`  原文（现在找不到了，批注时是）：「${clipQuoteText(item.quote, 160)}」——先 read 看看，确实不在就在回复里说`);
  }
  out.push(`  说明：${item.note.trim() ? clip(item.note, 300) : '（没写，按下面的缺省意思办）'}`);
  out.push(`  该做的事：${spec.brief}`);
  const replies = item.replies.slice(-REPLY_LIMIT);
  if (item.replies.length > replies.length) {
    out.push(`  （更早的 ${item.replies.length - replies.length} 条回复略）`);
  }
  for (const r of replies) {
    out.push(`  ${r.who}（${r.time}）：${clip(r.text, 200)}`);
  }
  return out;
}
