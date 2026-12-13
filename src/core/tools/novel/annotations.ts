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
 * 点名被批的那一份用 `target`：对象名（`chapter:3`、`character:林昭`）或任意可批注文件的路径（草稿、笔记也能批）。
 * **认不出时退回被批文件已经不在的那一份**（设计稿 9.2 第 8 条）：被批文件删了、搬走了，批注还在，`list` 的小标题就是
 * 那一份的名字（卡片删了仍写成对象名，正文删了写旧路径），必须还能照着 open / reply；路径里的旧元数据目录照 locator 映射。
 * 输出里一律写对象名，换算不成的写路径。
 *
 * **不给删除批注**：删是作者验收的那一下（REFUSED 表里的 delete / remove 当场回一句为什么）。也不给加批注：二期再说
 * （「只提意见不动手」那条路）。
 */
import type { ToolContext, ToolIntent } from '../types';
import { str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import { clip, text } from './naming';
import { isTargetError, mapLegacyMeta, parseTarget, resolveForRead } from './locator';
import type { ParsedTarget } from './locator';
import { normalizeRel } from '../../workspace';
import { ANNOTATION_STATUS_LABEL, AnnotationStatus, clipQuoteText, modeSpec } from '../../model/annotation';
import {
  AnnotationFile,
  LocatedAnnotation,
  annotatableReason,
  annotatedRefOf,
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
    '处理批注的流程：open 那个对象或文件（拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先用 annotations list 找出哪几份有）→ ' +
    '照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记；讨论只回话、不改）→ 每条 reply 回一句改了什么（拿不准就不改，' +
    '在回复里说清楚为什么）。不要删批注，作者验收之后自己点完成。',

  params: {
    target: str(
      '被批的那一个：对象名（chapter:3、plot:3、character:名…）或任意可批注文件的工程内相对路径。open / reply 必填；list 不给就列全书。'
    ),
    id: str('批注编号（如 a3），open 的标记与末尾都写着。'),
    text: str('回复的话：改了什么、为什么没改，或者讨论的看法。'),
    status: str('list 列哪些：open 待处理（缺省）、answered 等作者看的、all 全部。', [...STATUS_FILTERS]),
  },

  actions: {
    list: {
      label: '列目录：哪几份有批注、每条一句（给了 target 就只列那一份）；缺省只列待处理的。内容用 open 看',
      costly: false,
      gate: 'auto',
      uses: ['target', 'status'],
      async run(ctx, args) {
        const status = (text(args.status) || 'open') as StatusFilter;
        if (!STATUS_FILTERS.includes(status)) {
          throw new ArgError(`status 只认 ${STATUS_FILTERS.join(' / ')}。`);
        }
        const one = text(args.target) ? await annotatedOf(ctx, text(args.target)) : undefined;
        const files = one
          ? [await readAnnotations(ctx.workspace, ctx.project, one.rel)]
          : await listAnnotationFiles(ctx.project, ctx.workspace);
        return { text: await renderList(ctx, files, status, one), calls: 0 };
      },
    },
    open: {
      label: '看一份的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾',
      costly: false,
      gate: 'auto',
      uses: ['target'],
      requires: ['target'],
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        const view = await annotatedViewOf(ctx.workspace, ctx.project, one.rel);
        if (view.open === 0) {
          return { text: `${one.ref} 没有待处理的批注（annotations list 列出全书还有哪几份有）。`, calls: 0 };
        }
        return { text: [one.note, view.text].filter(Boolean).join('\n'), calls: 0 };
      },
    },
    reply: {
      label: '回复一条批注（改完了说改了什么、没改说为什么，讨论就是你的看法）；这一条变成「等你看」',
      costly: false,
      uses: ['target', 'id', 'text'],
      requires: ['target', 'id', 'text'],
      intent(args): ToolIntent {
        return {
          gate: 'mutating',
          title: `回复批注 ${text(args.id)}`,
          detail: [text(args.target), clip(text(args.text), 120)].filter(Boolean).join('\n'),
        };
      },
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        let item;
        try {
          item = await replyToAnnotation(ctx.workspace, ctx.project, one.rel, text(args.id), ctx.agentName || 'agent', text(args.text));
        } catch (err) {
          throw new ArgError(err instanceof Error ? err.message : String(err));
        }
        const spec = modeSpec(item.mode);
        return {
          text:
            `已回复 ${one.ref} 的批注 ${item.id}（${spec.label}），这一条现在是「${ANNOTATION_STATUS_LABEL[item.status]}」。` +
            (spec.edits ? '改动本身用 edit 落盘，作者在对话页上能看到、能撤销。' : ''),
          calls: 0,
        };
      },
    },
  },
});

/** 被批的那一份：工程相对路径、对象名（换算不成就是路径），以及要附在结果前面的一句说明（带了 `#小节` 时）。 */
interface Annotated {
  rel: string;
  ref: string;
  note?: string;
}

/**
 * target → 被批的那一份。先照 locator 认（对象名、路径都行）；**认不出时退回被批文件已经不在的那一份**
 * （{@link missingAnnotated}）：被批文件删了或搬走了，批注还挂在旧路径上（`targetMissing`），list 给出的就是它，
 * open / reply 必须还能走通（设计稿 9.2 第 8 条）。
 * 认出来之后照旧过 `annotatableReason`（批注文件本身、回收站、历史版本、内部文件不能批）。
 */
async function annotatedOf(ctx: ToolContext, raw: string): Promise<Annotated> {
  const parsed = parseTarget(raw);
  if (isTargetError(parsed)) {
    throw new ArgError(parsed.error);
  }
  const resolved = await resolveForRead(ctx.project, parsed);
  let rel: string;
  if (isTargetError(resolved)) {
    const gone = await missingAnnotated(ctx, parsed);
    if (gone === undefined) {
      throw new ArgError(resolved.error);
    }
    rel = gone;
  } else {
    rel = resolved.relPath;
  }
  const why = annotatableReason(ctx.project, rel);
  if (why) {
    throw new ArgError(why);
  }
  const ref = await annotatedRefOf(ctx.project, rel);
  const part = parsed.section ?? parsed.line;
  return { rel, ref, ...(part !== undefined ? { note: `（批注按整份算，#${part} 不起作用）` } : {}) };
}

/**
 * locator 认不出时，被批文件已经不在的那一份：
 * - 给的是路径：原样退回，旧元数据目录照 locator 同一份规则映射（旧技能写的 `.novelwarden/…` 落到 `.novelforge/…`，
 *   绝不新建 `.novelwarden/`，第 3 条）。这一份有没有批注由 open / reply 自己说。
 * - 给的是对象名：list 的小标题是 {@link annotatedRefOf} 换出来的名字，卡片、设定、线文件删了照样换成
 *   `character:名` 这类对象名（正文与细纲删了会退回路径），所以按这个名字在被批文件已不在的批注里反查。
 * 都对不上是 undefined，调用方报 locator 的原错。
 */
async function missingAnnotated(ctx: ToolContext, parsed: ParsedTarget): Promise<string | undefined> {
  const { project } = ctx;
  if (parsed.kind === 'file' && parsed.path) {
    return mapLegacyMeta(project, normalizeRel(parsed.path) ?? parsed.path);
  }
  // 带上 workspace 才判得出被批文件还在不在（targetMissing）；只在认不出时走到这里，多读几份不碍事。
  for (const f of await listAnnotationFiles(project, ctx.workspace)) {
    if (f.targetMissing && (await annotatedRefOf(project, f.target)) === parsed.canonical) {
      return f.target;
    }
  }
  return undefined;
}

function keep(item: LocatedAnnotation, status: StatusFilter): boolean {
  return status === 'all' || item.status === (status as AnnotationStatus);
}

async function renderList(ctx: ToolContext, files: AnnotationFile[], status: StatusFilter, one: Annotated | undefined): Promise<string> {
  const which = status === 'all' ? '' : `「${ANNOTATION_STATUS_LABEL[status as AnnotationStatus]}」的`;
  const picked = files
    .map((f) => ({ file: f, items: f.items.filter((i) => keep(i, status)) }))
    .filter((f) => f.items.length > 0);
  const total = picked.reduce((n, f) => n + f.items.length, 0);
  if (total === 0) {
    const where = one ? `${one.ref} ` : '全书';
    const other = files.reduce((n, f) => n + f.items.length, 0) - total;
    return `${where}没有${which}批注。${other > 0 ? `另有 ${other} 条别的状态（status=all 全列）。` : ''}`;
  }
  const lines: string[] = [
    `${which || '全部'}批注 ${total} 条，在 ${picked.length} 份文件上。要处理哪一份就 open 它（target=下面的小标题），拿到带标记的全文与处理要求。`,
  ];
  if (one?.note) {
    lines.push(one.note);
  }
  let shown = 0;
  for (const { file, items } of picked) {
    if (shown >= LIST_LIMIT) {
      break;
    }
    // 被批文件已经不在了：对象名换算不出来（formatTarget 带两份列表时认得出），小标题就是旧路径，照着 open / reply 能走通。
    lines.push('', `## ${await annotatedRefOf(ctx.project, file.target)} · ${items.length} 条`);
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
    lines.push('', `只列了前 ${shown} 条，还有 ${total - shown} 条：给 target 按一份看。`);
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
