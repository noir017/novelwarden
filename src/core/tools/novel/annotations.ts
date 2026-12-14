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
import { clipQuoteText, modeSpec } from '../../model/annotation';
import {
  AnnotationFile,
  LocatedAnnotation,
  annotatableReason,
  annotatedRefOf,
  annotatedViewOf,
  listAnnotationFiles,
  readAnnotations,
} from '../../views/annotations';
import { clearAnnotations, closeAnnotation } from '../../features/annotations';

/** `done` 的 `id` 写这个就是清空这一份。 */
const ALL_ID = 'all';

/** 一次 list 最多列几条（多了说一声，按文件缩小范围）。 */
const LIST_LIMIT = 60;

export const annotationsTool = defineActionTool({
  name: 'annotations',
  summary:
    '作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 其它，可以附一句说明。',
  usage:
    '处理批注的流程：open 那个对象或文件（拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先用 annotations list 找出哪几份有）→ ' +
    '照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记）→ 全部处理完用 done id=all 一次清空（批注不要回应）；' +
    '有拿不准的就只逐条 done 处理好的，拿不准的不改也不删，在对话里说清楚为什么，留给作者。',

  params: {
    target: str(
      '被批的那一个：对象名（chapter:3、plot:3、character:名…）或任意可批注文件的工程内相对路径。open / done 必填；list 不给就列全书。'
    ),
    id: str('批注编号（如 a3），open 的标记与末尾都写着；done 写 all 清空这一份的全部批注。'),
  },

  actions: {
    list: {
      label: '列目录：哪几份有批注、每条一句（给了 target 就只列那一份）。内容用 open 看',
      costly: false,
      gate: 'auto',
      uses: ['target'],
      async run(ctx, args) {
        const one = text(args.target) ? await annotatedOf(ctx, text(args.target)) : undefined;
        const files = one
          ? [await readAnnotations(ctx.workspace, ctx.project, one.rel)]
          : await listAnnotationFiles(ctx.project, ctx.workspace);
        return { text: await renderList(ctx, files, one), calls: 0 };
      },
    },
    open: {
      label: '看一份的批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾',
      costly: false,
      gate: 'auto',
      uses: ['target'],
      requires: ['target'],
      async run(ctx, args) {
        const one = await annotatedOf(ctx, text(args.target));
        const view = await annotatedViewOf(ctx.workspace, ctx.project, one.rel);
        if (view.open === 0) {
          return { text: `${one.ref} 没有批注（annotations list 列出全书还有哪几份有）。`, calls: 0 };
        }
        return { text: [one.note, view.text].filter(Boolean).join('\n'), calls: 0 };
      },
    },
    done: {
      label: '批注处理完了：删掉一条，或 id=all 清空这一份（先存一版，作者在 Agent 页上能连正文一起撤销）。拿不准的不要删',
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

async function renderList(ctx: ToolContext, files: AnnotationFile[], one: Annotated | undefined): Promise<string> {
  const picked = files.filter((f) => f.items.length > 0).map((f) => ({ file: f, items: f.items }));
  const total = picked.reduce((n, f) => n + f.items.length, 0);
  if (total === 0) {
    return `${one ? `${one.ref} ` : '全书'}没有批注。`;
  }
  const lines: string[] = [
    `批注 ${total} 条，在 ${picked.length} 份文件上。要处理哪一份就 open 它（target=下面的小标题），拿到带标记的全文与处理要求。`,
  ];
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
      lines.push(renderItem(item));
    }
  }
  if (shown < total) {
    lines.push('', `只列了前 ${shown} 条，还有 ${total - shown} 条：给 target 按一份看。`);
  }
  return lines.join('\n');
}

/** 目录里的一条：编号、模式、在哪、作者说了什么（一行）。 */
function renderItem(item: LocatedAnnotation): string {
  const spec = modeSpec(item.mode);
  const where = item.hit ? `第 ${item.hit.para} 段` : '原文已改动';
  const note = item.note.trim() ? clip(item.note.replace(/\s*\n\s*/g, ' '), 80) : `（没写说明）${clipQuoteText(item.quote, 30)}`;
  return `- [${item.id}] ${spec.label} · ${where}：${note}`;
}
