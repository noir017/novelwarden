/**
 * `write` —— agent 的落盘口。**一次 `ws.write`，没有别的。**
 *
 * ## 这里为什么没有任何保护代码
 *
 * 越界、回收站、大小上限、同名不覆盖、覆盖前审阅、乐观锁——八条守卫全在
 * `workspace/guard.ts` 里做过一次，渲染、`upstreamHash` 记账、
 * 伴生搬迁在 handler 里做过一次。这一层要做的只有三件**属于 agent 的**事：
 *
 * 1. **把守卫的结论翻译成模型能照着改的话**（越界了、已存在了、没落盘）；
 * 2. **记账失败**（第 16 条）。
 *
 * 如果哪天要在这里写一段路径检查，说明绕过了 workspace——停下来重想。
 *
 * ## 三条硬约束
 *
 * 1. **`review` 永远 `true`，且不作为工具参数暴露。** 外部 agent 这条路上那一问由宿主替作者答「采纳」并记进这一步的代答
 *    （`host.ts`），改之前那一版由改动账存下——覆盖照样留痕、撤销得了（第 3 / 19 条）。
 * 2. **审阅放弃了这次写入 → 明说「没有落盘」**，让它别原地重试（重试同一个
 *    动作是最常见的烧钱方式）。
 * 3. **写失败 `recordFailure` 挂在对应细纲上，成功 `clearFailures`**（第 16 条）。
 *
 * ## 落盘之后的那一句体检提示
 *
 * 新建、整份覆盖一章正文之后，当场跑 `generation/chapterCheck.ts` 的五项硬伤（停在半句、禁用词、敏感词、提前登场、
 * 重演上一章结尾，与 `check` 单章同一份）。**全过一个字都不加**；有命中在结果末尾附一行「体检提示：…」——只提示、不拦、
 * 不回滚（写已经落了盘）。体检自己出了错也只当没查（第 1 条）。追加不查（只写了半截），`edit` 也不查。
 */
import type { ToolContext, ToolDef, ToolIntent, ToolResult } from '../types';
import { objectSchema, str } from '../schema';
import { clip, describeForReview, describePath, resolveToolPath, text } from './naming';
import { WsError, kindOfPath, normalizeRel } from '../../workspace';
import type { PathKind, WriteInput } from '../../workspace';
import { clearFailures, recordFailure } from '../../runtime/errorLog';
import { countWords } from '../../model/fs';
import { asString, inspectFrontmatter } from '../../model/markdown';
import { describeError, scoped } from '../../runtime/logger';
import { hasAnnotationMarker, stripAnnotationMarkers } from '../../model/annotation';
import type { NovelProject } from '../../model/project';
import { chapterCheckMaterial, describeHardHits, hardHits } from '../../generation/chapterCheck';

const log = scoped('MCP');

/** 写入模式。与 `WriteOptions.mode` 同一套值，不另造名字。 */
const MODES = ['create', 'overwrite', 'append'] as const;
type WriteMode = (typeof MODES)[number];

/** 失败记录的 op。清记录时按它筛，两处必须一致。 */
export const WRITE_OP = 'mcpWrite';

/**
 * 这一次 `write` 是不是**新建一章正文**：`mode` 是 create（缺省）、路径落在章节根下。是就回章号与规范化的路径，否则 undefined。
 * MCP 执行端据此提醒「写前没查 brief」（`controller/mcp.ts`）。零 I/O。
 */
export function chapterCreateTarget(project: NovelProject, args: Record<string, unknown>): { no: number; rel: string } | undefined {
  const mode = text(args.mode) || 'create';
  const raw = text(args.path);
  const rel = raw ? normalizeRel(resolveToolPath(project, raw)) : undefined;
  if (mode !== 'create' || !rel) {
    return undefined;
  }
  const kind = kindOfPath(project, rel);
  return kind.kind === 'chapter' && kind.no !== undefined ? { no: kind.no, rel } : undefined;
}

/** 新建第 N 章正文、这一会话却没查过 `brief(chapter=N)` 时附在结果末尾的那一行。 */
export function briefReminder(no: number): string {
  return `提醒：这一会话还没查过 brief(chapter=${no})。写第 ${no} 章之前先看一眼写前简报（新鲜度、叙事线、人物处境、提前登场名单），这次已照常落盘。`;
}

export const writeTool: ToolDef = {
  name: 'write',
  mutating: true,

  /** 写盘（`mutating`）：不等人点，改之前那一版由改动账存下（`workspace/journal.ts`），作者在对话页上撤销这一步。 */
  intent(args, project): ToolIntent {
    const mode = text(args.mode) || 'create';
    const rawTarget = text(args.path);
    const target = project ? resolveToolPath(project, rawTarget) : rawTarget;
    if (mode === 'overwrite') {
      return { gate: 'mutating', title: `覆盖「${describePath(target, project)}」` };
    }
    return {
      gate: 'mutating',
      title: `写入「${describePath(target, project)}」`,
      detail: `${target}（${mode === 'append' ? '追加到末尾' : '新建'}）`,
    };
  },

  description:
    '把内容写进工程里的一份文件。path 是工程内相对路径、用正斜杠。' +
    'content 直接给要写入的文本。' +
    'mode=create 新建（目标已存在会报错，这是缺省），mode=overwrite 整份替换，mode=append 追加到末尾。' +
    '写或重写第 N 章正文之前，先调 brief(chapter=N) 看写前简报；新建或整份覆盖一章正文后会当场做一次硬伤体检，有问题附在结果末尾（不拦落盘）。' +
    '写入不等作者确认：改之前的那一版会存下来，作者可以在对话页撤销这一步。' +
    '删除、改名、移动没有对应的工具——那些由作者自己做。',

  parameters: objectSchema(
    {
      path: str('要写的文件，工程内相对路径。'),
      content: str('直接写进去的文本。'),
      mode: str(
        '写入方式：create 新建（缺省，已存在会报错）、overwrite 整份替换、append 追加到末尾。',
        [...MODES]
      ),
    },
    ['path', 'content']
  ),

  async run(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
    const rawRel = typeof args.path === 'string' ? args.path.trim() : '';
    if (!rawRel) {
      return { text: '', error: 'path 是必填的：给一个工程内相对路径。' };
    }
    const rel = resolveToolPath(ctx.project, rawRel);

    const rawMode = typeof args.mode === 'string' ? args.mode.trim() : '';
    if (rawMode && !(MODES as readonly string[]).includes(rawMode)) {
      return { text: '', error: `mode 只能是 ${MODES.join(' / ')}，收到的是「${rawMode}」。` };
    }
    const mode = (rawMode || 'create') as WriteMode;

    const content = typeof args.content === 'string' ? args.content : undefined;
    if (content === undefined) {
      return {
        text: '',
        error: '没有要写的内容：content 是必填的。',
      };
    }

    let stripped = 0;
    // 照抄了 `annotations open` 那份带标记全文：这份文件里本来没有的 `<a3>` 去掉（标记不是正文）。
    let body = content;
    if (hasAnnotationMarker(body)) {
      let current = '';
      try {
        current = (await ctx.workspace.read(rel)).text;
      } catch {
        current = '';
      }
      const s = stripAnnotationMarkers(body, current);
      body = s.text;
      stripped = s.removed;
    }
    const input: WriteInput = { text: body };
    const words = countWords(body);

    const path = kindOfPath(ctx.project, rel);
    if (
      (mode === 'create' || mode === 'overwrite') &&
      (path.kind === 'character' || path.kind === 'lore')
    ) {
      const fmError = validateCardFrontmatter(path.kind, content);
      if (fmError) {
        return { text: '', error: fmError };
      }
    }
    const what = describeForReview(path, rel);

    try {
      const r = await ctx.workspace.write(rel, input, {
        // ★ 恒为 true。不接受参数，模型没有关掉它的口子。
        review: true,
        mode,
        what,
      });

      if (r.skipped) {
        // 覆盖审阅放弃了这次写入（外部 agent 这条路上替作者答「采纳」，走到这里是宿主交回了取消）。**说清楚**，否则它会原地重试。
        return {
          text: `这次写入没有落盘（${what}，${r.rel}），磁盘上那份一字未改。不要原样重试——先 read 看看现在的内容。`,
          display: { title: `write ${r.rel}`, detail: '未落盘' },
        };
      }

      await clearFailure(ctx, path);
      const side = r.side && r.side.length > 0 ? `\n连带：${r.side.join('；')}` : '';
      const strippedNote = stripped > 0 ? `\n（content 里照抄进来的 ${stripped} 个批注标记已去掉，标记不是正文）` : '';
      const checkNote =
        path.kind === 'chapter' && path.no !== undefined && (mode === 'create' || mode === 'overwrite')
          ? await hardCheckNote(ctx.project, path.no, body)
          : '';
      return {
        text: `已写入 ${r.rel}（${words} 字，${MODE_LABEL[mode]}）${side}${strippedNote}${checkNote}`,
        display: { title: `write ${r.rel}`, detail: `${MODE_LABEL[mode]} · ${words} 字` },
      };
    } catch (err) {
      const message = describe(err, rel, mode);
      await noteFailure(ctx, path, `写入 ${rel} 失败：${message}`);
      return { text: '', error: message };
    }
  },
};

const MODE_LABEL: Record<WriteMode, string> = {
  create: '新建',
  overwrite: '覆盖',
  append: '追加',
};

/** 五项硬伤：全过是空串，有命中是「\n体检提示：…」。体检出错只进日志（第 1 条：不连累已经落盘的这一次写）。 */
async function hardCheckNote(project: NovelProject, no: number, body: string): Promise<string> {
  try {
    const hits = describeHardHits(hardHits(body, await chapterCheckMaterial(project, no)));
    return hits.length > 0 ? `\n体检提示：${hits.join('；')}。（只是提示，已照常落盘；要改用 edit，细查用 check）` : '';
  } catch (err) {
    log.warn(`第 ${no} 章写后体检失败`, describeError(err));
    return '';
  }
}

/**
 * 异常 → 一句模型能照着改的话。
 *
 * `WsError` 的 message 本来就是人话，原样转述再补一句「那接下来该怎么办」——
 * 「已存在」这一条尤其要指路，否则它会换十个文件名继续试。
 */
function describe(err: unknown, rel: string, mode: WriteMode): string {
  if (err instanceof WsError) {
    switch (err.code) {
      case 'exists':
        return (
          `${err.message}。要替换它就用 mode=overwrite（改之前那一版会存下，作者可以撤销）；` +
          '要接在后面写用 mode=append。'
        );
      case 'outOfRoot':
        return `${err.message}。只能写工程目录之内的相对路径，不要用绝对路径或 ../。`;
      case 'protected':
      case 'inTrash':
        return err.message;
      case 'tooLarge':
        return `${err.message} 分几次写，或者只改需要改的那一段（用 edit）。`;
      default:
        return err.message;
    }
  }
  return `写 ${rel} 失败（${MODE_LABEL[mode]}）：${describeError(err)}`;
}

/**
 * 失败挂在**细纲**上（工程页那一行）——与 `generation/generate.ts` 同一套
 * 归属规则。不属于任何一章的产物（大纲、角色卡）只进日志。
 */
async function noteFailure(ctx: ToolContext, path: PathKind, message: string): Promise<void> {
  const plotRelPath = path.plotRelPath;
  if (!plotRelPath) {
    return;
  }
  await recordFailure(ctx.project, {
    scope: 'MCP',
    targetKind: 'plot',
    targetKey: plotRelPath,
    severity: 'error',
    op: WRITE_OP,
    message,
    detail: '这一次写入没有落盘，磁盘上那份未改动。',
  });
}

async function clearFailure(ctx: ToolContext, path: PathKind): Promise<void> {
  if (path.plotRelPath) {
    await clearFailures(ctx.project, 'plot', path.plotRelPath, WRITE_OP);
  }
}

const HEADING_FM_RE = /^#{1,3}\s+(?:name|title)\s*:/i;
const SQUASHED_NO_FENCE_RE =
  /^(?:name|title)\s*:\s*.*\s+(?:name|title|aliases|tags|gender|firstAppear|lastSeen|appearsIn|keywords|brief)\s*:/i;
const SQUASHED_FIELD_RE =
  /\s+(?:name|title|aliases|tags|gender|firstAppear|lastSeen|appearsIn|updatedThrough|keywords|brief|bodyHash)\s*:/;

/**
 * 角色卡 / 设定条目的 YAML frontmatter 轻量前置校验（供 `write` 纯文本新建/覆盖使用）。
 *
 * 复用 `model/markdown.ts` 的 `inspectFrontmatter` 与 `asString`，只拦截明显损坏的 frontmatter
 * （未闭合 `---`、压成标题行或单行、非法断行、数组未闭合、角色卡缺有效 `name`），
 * 遵循第 1 条容错精神：不带 frontmatter 的合法手写 Markdown 卡片照常放行。
 */
export function validateCardFrontmatter(kind: 'character' | 'lore', content: string): string | undefined {
  const label = kind === 'character' ? '角色卡' : '设定条目';
  const example =
    kind === 'character'
      ? '---\nname: 角色名\naliases: []\ntags: []\n---'
      : '---\ntitle: 设定名\nkeywords: []\n---';

  const normalized = content.replace(/^\uFEFF/, '');
  const firstLine = normalized.trimStart().split(/\r?\n/, 1)[0] ?? '';

  if (HEADING_FM_RE.test(firstLine)) {
    return (
      `${label}的 YAML frontmatter 被压成了标题行（${clip(firstLine, 60)}），未落盘。` +
      `请用单独的 --- 包裹并逐行写字段，例如：\n${example}`
    );
  }

  const inspected = inspectFrontmatter(normalized);
  if (inspected.brokenFence) {
    if (inspected.brokenFence === 'inlineOpen') {
      return (
        `${label}的 YAML frontmatter 开头 --- 必须单独占一行，不要把字段和 --- 写在同一行（${clip(firstLine, 60)}），未落盘。` +
        `正确写法：\n${example}`
      );
    }
    if (inspected.brokenFence === 'leadingSpace') {
      return `${label}的 YAML frontmatter 开头 --- 必须在文件第一行，前面不要留空行或空格，未落盘。`;
    }
    return (
      `${label}的 YAML frontmatter 开头 --- 没有成对闭合，未落盘。` +
      `请在元数据末尾单独加一行 ---，再接正文，例如：\n${example}`
    );
  }

  if (!inspected.hasFence) {
    if (SQUASHED_NO_FENCE_RE.test(firstLine)) {
      return (
        `${label}的 YAML frontmatter 缺少 --- 包裹且多个字段被压在同一行（${clip(firstLine, 60)}），未落盘。` +
        `请改写成：\n${example}`
      );
    }
    return undefined;
  }

  if (inspected.unclosedArrays.length > 0) {
    const first = inspected.unclosedArrays[0];
    return (
      `${label}的 YAML frontmatter 中「${first.key}」的数组未闭合（${clip(first.line, 60)}），未落盘。` +
      `行内数组请写在同一行「${first.key}: [甲, 乙]」，或改用多行「- 项」写法。`
    );
  }

  if (inspected.invalidLines.length > 0) {
    const first = inspected.invalidLines[0];
    return (
      `${label}的 YAML frontmatter 中存在无法解析的行（可能是非法断行或缺少冒号）：「${clip(first, 60)}」，未落盘。` +
      '每行应为「键: 值」格式，或接在空值键后的「- 列表项」。'
    );
  }

  for (const entry of inspected.entries) {
    const v = entry.rawValue;
    const quoted =
      v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")));
    if (!quoted && SQUASHED_FIELD_RE.test(v)) {
      return (
        `${label}的 YAML frontmatter 中多个字段被压在同一行（「${clip(entry.line, 60)}」），未落盘。` +
        '请将每个「键: 值」拆成单独一行。'
      );
    }
  }

  if (kind === 'character' && !asString(inspected.frontmatter.name).trim()) {
    return (
      `${label}的 YAML frontmatter 中缺少有效的 name 字段，未落盘。` +
      `请在 --- 之间写明角色名，例如：\n${example}`
    );
  }

  if (kind === 'lore' && 'title' in inspected.frontmatter && !asString(inspected.frontmatter.title).trim()) {
    return (
      `${label}的 YAML frontmatter 中 title 不能为空，未落盘。` +
      `请在 --- 之间写明设定标题，例如：\n${example}`
    );
  }

  return undefined;
}
