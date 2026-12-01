/**
 * `annotations` —— 作者留的批注：列目录、看带标记的全文、回一句话（格式在 model/annotation.ts，读写在 views / features）。
 *
 * 作者在内置编辑器里选中一段、标上「删除 / 修改 / 增加 / 讨论 / 其它」（可以附一句说明）。agent 用 `open` 拿到那份文件的
 * **全文**，批注处插着 `<a1>…</a1>` 编号标记，每条的说明、之前的来回与该怎么处理集中在末尾（`views/annotations.ts` 的
 * `annotatedViewOf`，与 Agent 页「交给 Agent」挂的附件同一份字）。改正文仍用 `edit`（不另开写盘的路，第 25 条：存版、
 * 撤销得了；混进 old / new 的标记由 edit 去掉），改完 `reply` 回一句——这一条就变成「等你看」，作者验收之后点「完成」。
 *
 * 为什么给全文、不给一条条摘出来的原文：agent 看不到前后文就只能就地打补丁，改出来前后接不上；摘出来的原文再拿去和 `read`
 * 的带行号全文对，也平白多一层出错的机会。`list` 只当目录（全书哪几份有批注、每条一句），内容一律在 `open` 里看。
 *
 * **不给删除批注**：删是作者验收的那一下（REFUSED 表里的 delete / remove 当场回一句为什么）。也不给加批注：二期再说
 * （「只提意见不动手」那条路）。
 */
import type { ToolContext, ToolIntent } from '../types';
import { str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import { clip, describePath, resolveToolPath, text } from './naming';
import { ANNOTATION_STATUS_LABEL, AnnotationStatus, clipQuoteText, modeSpec } from '../../model/annotation';
import {
  AnnotationFile,
  LocatedAnnotation,
  annotatableReason,
  annotatedViewOf,
  listAnnotationFiles,
  readAnnotations,
} from '../../views/annotations';
import { replyToAnnotation } from '../../features/annotations';

/** 一次 list 最多列几条（多了说一声，按文件缩小范围）。 */
const LIST_LIMIT = 60;

const STATUS_FILTERS = ['open', 'answered', 'all'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

export const annotationsTool = defineActionTool({
  name: 'annotations',
  summary:
    '作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 讨论 / 其它，可以附一句说明。',
  usage:
    '处理批注的流程：open 那份文件（拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先 list 看哪几份有）→ ' +
    '照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记；讨论只回话、不改）→ 每条 reply 回一句改了什么（拿不准就不改，' +
    '在回复里说清楚为什么）。不要删批注，作者验收之后自己点完成。',

  params: {
    path: str('被批的那份文件（工程内相对路径，如 chapters/003-夜访.txt）。open / reply 必填；list 不给就列全书。'),
    id: str('批注编号（如 a3），open 的标记与末尾都写着。'),
    text: str('回复的话：改了什么、为什么没改，或者讨论的看法。'),
    status: str('list 列哪些：open 待处理（缺省）、answered 等作者看的、all 全部。', [...STATUS_FILTERS]),
  },

  actions: {
    list: {
      label: '列目录：哪几份文件有批注、每条一句（给了 path 就只列那一份）；缺省只列待处理的。内容用 open 看',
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
    open: {
      label: '看一份文件的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾',
      costly: false,
      gate: 'auto',
      uses: ['path'],
      requires: ['path'],
      async run(ctx, args) {
        const path = resolveToolPath(ctx.project, text(args.path));
        const why = annotatableReason(ctx.project, path);
        if (why) {
          throw new ArgError(why);
        }
        const view = await annotatedViewOf(ctx.workspace, ctx.project, path, describePath(path, ctx.project));
        if (view.open === 0) {
          return { text: `${describePath(path, ctx.project)}没有待处理的批注（annotations list 看全书还有哪几份有）。`, calls: 0 };
        }
        return { text: view.text, calls: 0 };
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
  const lines: string[] = [`${which || '全部'}批注 ${total} 条，在 ${picked.length} 份文件上。要处理哪一份就 open 它（path=…），拿到带标记的全文与处理要求。`];
  let shown = 0;
  for (const { file, items } of picked) {
    if (shown >= LIST_LIMIT) {
      break;
    }
    lines.push('', `## ${describePath(file.target, ctx.project)}（${file.target}）· ${items.length} 条`);
    if (file.targetMissing) {
      lines.push('这份文件现在读不到了（删了或搬走了），下面几条都没法定位。');
    }
    for (const item of items) {
      if (shown >= LIST_LIMIT) {
        break;
      }
      shown++;
      lines.push(renderItem(item));
    }
  }
  if (shown < total) {
    lines.push('', `只列了前 ${shown} 条，还有 ${total - shown} 条：给 path 按文件看。`);
  }
  return lines.join('\n');
}

/** 目录里的一条：编号、模式、轮到谁、在哪、作者说了什么（一行）。 */
function renderItem(item: LocatedAnnotation): string {
  const spec = modeSpec(item.mode);
  const where = item.hit ? `第 ${item.hit.para} 段` : '原文已改动';
  const note = item.note.trim() ? clip(item.note.replace(/\s*\n\s*/g, ' '), 80) : `（没写说明）${clipQuoteText(item.quote, 30)}`;
  return `- [${item.id}] ${spec.label} · ${ANNOTATION_STATUS_LABEL[item.status]} · ${where}：${note}`;
}
