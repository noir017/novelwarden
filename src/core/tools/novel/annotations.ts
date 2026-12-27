/**
 * `annotations` —— 作者留的批注：列目录、看带标记的全文、处理完删掉（格式在 model/annotation.ts，读写在 views / features）。
 *
 * 作者在内置编辑器里选中一段、标上「删除 / 修改 / 增加 / 其它」（可以附一句说明）。agent 用 `open` 拿到那份文件的
 * **全文**，批注处插着 `<a1>…</a1>` 编号标记，每条的说明与该怎么处理集中在末尾（`views/annotations.ts` 的
 * `annotatedViewOf`，与 Agent 页「交给 Agent」挂的附件同一份字）。改正文仍用 `edit`（不另开写盘的路，第 25 条：存版、
 * 撤销得了；混进 old / new 的标记由 edit 去掉），改完 `done` 把这一条删掉：批注不要回应，在文件里的就是还没处理的。
 * 删之前强制存一版，这一步与 edit 一样记在 agent 的改动账上，作者在 Agent 页上连正文一起撤销得了。
 *
 * 为什么给全文、不给一条条摘出来的原文：agent 看不到前后文就只能就地打补丁，改出来前后接不上；摘出来的原文再拿去和 `read`
 * 的带行号全文对，也平白多一层出错的机会。`list` 只当目录（全书哪几份有批注、每条一句），内容一律在 `open` 里看。
 *
 * 点名被批的那一份用 `target`：对象名（`chapter:3`、`character:林昭`）或任意可批注文件的路径（草稿、笔记也能批）。
 * **认不出时退回被批文件已经不在的那一份**（设计稿 9.2 第 8 条）：被批文件删了、搬走了，批注还在，`list` 的小标题就是
 * 那一份的名字（卡片删了仍写成对象名，正文删了写旧路径），必须还能照着 open / done；路径里的旧元数据目录照 locator 映射。
 * 输出里一律写对象名，换算不成的写路径。
 *
 * 只有 `done` 删得了批注：点名一条编号，或 `id=all` 清空这一份（作者一般一次交一章、agent 一次改完）；不给加批注：
 * 二期再说（「只提意见不动手」那条路）。
 */
import type { ToolContext, ToolIntent } from '../types';
import { str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import { clip, text } from './naming';
import { isTargetError, mapLegacyMeta, parseTarget, resolveForRead } from './locator';
import type { ParsedTarget } from './locator';
import { normalizeRel } from '../../workspace';
import {
  AnnotationStatusFilter,
  annotationStatus,
  clipQuoteText,
  isAnnotationOpen,
  isAnnotationResolved,
  modeSpec,
  statusLabel,
} from '../../model/annotation';
import {
  AnnotationFile,
  LocatedAnnotation,
  annotatableReason,
  annotatedRefOf,
  annotatedViewOf,
  listAnnotationFiles,
  readAnnotations,
} from '../../views/annotations';
import {
  clearAnnotations,
  closeAnnotation,
  reopenAnnotation,
  resolveAllAnnotations,
  resolveAnnotation,
} from '../../features/annotations';

/** `done` 的 `id` 写这个就是清空这一份。 */
const ALL_ID = 'all';

/** 一次 list 最多列几条（多了说一声，按文件缩小范围）。 */
const LIST_LIMIT = 60;

export const annotationsTool = defineActionTool({
  name: 'annotations',
  summary:
    '作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 其它，可以附一句说明。支持待处理 / 已解决状态。',
  usage:
    '处理批注的流程：open 那个对象或文件（默认只给待处理项，拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先用 annotations list 找出哪几份有，list 可传 status=open|resolved|all 按状态筛选）→ ' +
    '照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记）→ ' +
    '改完后：要保留处理记录用 resolve 标为已解决（保留编号、引文和意见，id=all 解决全部待处理，reopen 可恢复待处理）；要直接从批注文件删掉用 done（id=all 清空这一份）。' +
    '有拿不准的不改、不解决也不删，在对话里说清楚为什么，留给作者。',

  params: {
    target: str(
      '被批的那一个：对象名（chapter:3、plot:3、character:名…）或任意可批注文件的工程内相对路径。open / resolve / reopen / done 必填；list 不给就列全书。'
    ),
    id: str('批注编号（如 a3），open 的标记与末尾都写着；resolve 写 all 解决这一份的全部待处理批注，done 写 all 清空这一份的全部批注。'),
    status: str('按状态筛选（仅 list 生效）：open 待处理（默认）、resolved 已解决、all 全部。', ['open', 'resolved', 'all']),
  },

  actions: {
    list: {
      label: '列目录：按状态列出哪几份有批注、每条一句（默认 open 待处理，可传 status=resolved|all；给了 target 就只列那一份）。内容用 open 看',
      costly: false,
      gate: 'auto',
      uses: ['target', 'status'],
      async run(ctx, args) {
        const one = text(args.target) ? await annotatedOf(ctx, text(args.target)) : undefined;
        const rawStatus = text(args.status).toLowerCase();
        const status: AnnotationStatusFilter =
          rawStatus === 'resolved' || rawStatus === 'all' ? rawStatus : 'open';
        const files = one
          ? [await readAnnotations(ctx.workspace, ctx.project, one.rel)]
          : await listAnnotationFiles(ctx.project, ctx.workspace);
        return { text: await renderList(ctx, files, one, status), calls: 0 };
      },
    },
    open: {
      label: '看一份的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾（不含已解决项）',
      costly: false,
      gate: 'auto',
      uses: ['target'],
      requires: ['target'],
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        const view = await annotatedViewOf(ctx.workspace, ctx.project, one.rel);
        if (view.open === 0) {
          const file = await readAnnotations(ctx.workspace, ctx.project, one.rel);
          const resolved = file.items.filter(isAnnotationResolved).length;
          if (resolved > 0) {
            return {
              text: `${one.ref} 没有待处理批注（另有 ${resolved} 条已解决，可用 annotations list target=${one.ref} status=resolved 查看）。`,
              calls: 0,
            };
          }
          return { text: `${one.ref} 没有批注（annotations list 列出全书还有哪几份有）。`, calls: 0 };
        }
        return { text: [one.note, view.text].filter(Boolean).join('\n'), calls: 0 };
      },
    },
    resolve: {
      label: '标为已解决：保留编号、引文和意见，不再算待处理（与 done 删除不同；id=all 解决这一份全部待处理，先存一版可撤销）',
      costly: false,
      uses: ['target', 'id'],
      requires: ['target', 'id'],
      intent(args): ToolIntent {
        const all = text(args.id).toLowerCase() === ALL_ID;
        return {
          gate: 'mutating',
          title: all ? '将全部待处理批注标为已解决' : `将批注 ${text(args.id)} 标为已解决`,
          detail: text(args.target),
        };
      },
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        if (text(args.id).toLowerCase() === ALL_ID) {
          let n: number;
          try {
            n = await resolveAllAnnotations(ctx.workspace, ctx.project, one.rel);
          } catch (err) {
            throw new ArgError(err instanceof Error ? err.message : String(err));
          }
          return {
            text:
              n > 0
                ? `已将 ${one.ref} 的 ${n} 条待处理批注标为已解决（保留编号、引文与意见；需要恢复用 reopen，要删除用 done）。`
                : `${one.ref} 没有待处理批注。`,
            calls: 0,
          };
        }
        let res;
        try {
          res = await resolveAnnotation(ctx.workspace, ctx.project, one.rel, text(args.id));
        } catch (err) {
          throw new ArgError(err instanceof Error ? err.message : String(err));
        }
        return {
          text: res.changed
            ? `已将 ${one.ref} 的批注 ${res.item.id}（${modeSpec(res.item.mode).label}）标为已解决（保留编号、引文与意见；需要恢复用 reopen，要删除用 done）。`
            : `${one.ref} 的批注 ${res.item.id} 本来就是已解决状态。`,
          calls: 0,
        };
      },
    },
    reopen: {
      label: '重新打开已解决的批注，恢复为待处理（先存一版可撤销）',
      costly: false,
      uses: ['target', 'id'],
      requires: ['target', 'id'],
      intent(args): ToolIntent {
        return {
          gate: 'mutating',
          title: `重新打开批注 ${text(args.id)}`,
          detail: text(args.target),
        };
      },
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        let res;
        try {
          res = await reopenAnnotation(ctx.workspace, ctx.project, one.rel, text(args.id));
        } catch (err) {
          throw new ArgError(err instanceof Error ? err.message : String(err));
        }
        return {
          text: res.changed
            ? `已重新打开 ${one.ref} 的批注 ${res.item.id}（${modeSpec(res.item.mode).label}），恢复为待处理。`
            : `${one.ref} 的批注 ${res.item.id} 本来就是待处理状态。`,
          calls: 0,
        };
      },
    },
    done: {
      label: '删除批注：从批注文件里移掉一条，或 id=all 清空这一份（先存一版可撤销；要保留处理记录请用 resolve）。拿不准的不要删',
      costly: false,
      uses: ['target', 'id'],
      requires: ['target', 'id'],
      intent(args): ToolIntent {
        const all = text(args.id).toLowerCase() === ALL_ID;
        return {
          gate: 'mutating',
          title: all ? '处理完全部批注，清空' : `处理完批注 ${text(args.id)}，删掉`,
          detail: text(args.target),
        };
      },
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        if (text(args.id).toLowerCase() === ALL_ID) {
          let n: number;
          try {
            n = await clearAnnotations(ctx.workspace, ctx.project, one.rel);
          } catch (err) {
            throw new ArgError(err instanceof Error ? err.message : String(err));
          }
          return {
            text:
              n > 0
                ? `已清空 ${one.ref} 的 ${n} 条批注。改动本身用 edit 落盘，作者在对话页上能看到、能撤销。`
                : `${one.ref} 没有批注，什么都没删。`,
            calls: 0,
          };
        }
        let item;
        try {
          item = await closeAnnotation(ctx.workspace, ctx.project, one.rel, text(args.id));
        } catch (err) {
          throw new ArgError(err instanceof Error ? err.message : String(err));
        }
        return {
          text: `已删掉 ${one.ref} 的批注 ${item.id}（${modeSpec(item.mode).label}）。改动本身用 edit 落盘，作者在对话页上能看到、能撤销。`,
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
 * open / done 必须还能走通（设计稿 9.2 第 8 条）。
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
 *   绝不新建 `.novelwarden/`，第 3 条）。这一份有没有批注由 open / done 自己说。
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

function matchesStatus(item: LocatedAnnotation, status: AnnotationStatusFilter): boolean {
  if (status === 'all') {
    return true;
  }
  return status === 'resolved' ? isAnnotationResolved(item) : isAnnotationOpen(item);
}

async function renderList(
  ctx: ToolContext,
  files: AnnotationFile[],
  one: Annotated | undefined,
  status: AnnotationStatusFilter
): Promise<string> {
  const picked = files
    .map((f) => ({ file: f, items: f.items.filter((item) => matchesStatus(item, status)) }))
    .filter((f) => f.items.length > 0);
  const total = picked.reduce((n, f) => n + f.items.length, 0);
  if (total === 0) {
    const scope = one ? `${one.ref} ` : '全书';
    if (status === 'open') {
      const resolvedTotal = files.reduce((n, f) => n + f.items.filter(isAnnotationResolved).length, 0);
      if (resolvedTotal > 0) {
        return `${scope}没有待处理批注（另有 ${resolvedTotal} 条已解决，可用 status=resolved 或 status=all 查看）。`;
      }
      return `${scope}没有批注。`;
    }
    return status === 'resolved' ? `${scope}没有已解决批注。` : `${scope}没有批注。`;
  }
  const openTotal = picked.reduce((n, f) => n + f.items.filter(isAnnotationOpen).length, 0);
  const resolvedTotal = total - openTotal;
  const head =
    status === 'open'
      ? `待处理批注 ${total} 条，在 ${picked.length} 份文件上。要处理哪一份就 open 它（target=下面的小标题），拿到带标记的全文与处理要求。`
      : status === 'resolved'
        ? `已解决批注 ${total} 条，在 ${picked.length} 份文件上。需要恢复处理时用 reopen。`
        : `批注 ${total} 条（待处理 ${openTotal}、已解决 ${resolvedTotal}），在 ${picked.length} 份文件上。要处理待处理项就 open 它（target=下面的小标题）。`;
  const lines: string[] = [head];
  if (one?.note) {
    lines.push(one.note);
  }
  let shown = 0;
  for (const { file, items } of picked) {
    if (shown >= LIST_LIMIT) {
      break;
    }
    // 被批文件已经不在了：对象名换算不出来（formatTarget 带两份列表时认得出），小标题就是旧路径，照着 open / done 能走通。
    lines.push('', `## ${await annotatedRefOf(ctx.project, file.target)} · ${items.length} 条`);
    if (file.targetMissing) {
      lines.push('这份文件现在读不到了（删了或搬走了），下面几条都没法定位。');
    }
    for (const item of items) {
      if (shown >= LIST_LIMIT) {
        break;
      }
      shown++;
      lines.push(renderItem(item, status === 'all'));
    }
  }
  if (shown < total) {
    lines.push('', `只列了前 ${shown} 条，还有 ${total - shown} 条：给 target 按一份看。`);
  }
  return lines.join('\n');
}

/** 目录里的一条：编号、模式、在哪、作者说了什么（一行）。 */
function renderItem(item: LocatedAnnotation, showStatus = false): string {
  const spec = modeSpec(item.mode);
  const where = item.hit
    ? item.hit.state === 'moved'
      ? `第 ${item.hit.para} 段（位置已移）`
      : item.hit.state === 'fuzzy'
        ? `第 ${item.hit.para} 段（近似定位）`
        : `第 ${item.hit.para} 段`
    : '原文已改动';
  const statusPart = showStatus ? ` · ${statusLabel(annotationStatus(item))}` : '';
  const note = item.note.trim() ? clip(item.note.replace(/\s*\n\s*/g, ' '), 80) : `（没写说明）${clipQuoteText(item.quote, 30)}`;
  return `- [${item.id}] ${spec.label}${statusPart} · ${where}：${note}`;
}
