/**
 * 路径 → 对象名（`chapter:12`、`plot:12`、`character:林默`、`lore:势力/黑雾`、`thread:主线`、`config`……）。
 * **纯函数、零 I/O、绝不抛**（第 1 条），与 {@link kindOfPath} 同一层。
 *
 * 外部 agent 只按书里的对象说话，磁盘上怎么放只有 Novelwarden 知道（MCP 领域抽象设计稿第 1、3 节）。寻址的另一半
 * ——对象名 → 路径、要读盘认名字与歧义——在 tools/novel/locator.ts；这一半放在 workspace 层，是因为 views
 * （`stateBrief`、批注指引）也要把路径说成对象名，而 views 不能反过来依赖 tools。
 *
 * 换算规则（与 locator 的 `parseTarget` / `resolveForRead` 互为逆运算，往返测试在 tests/unit/tools/locator.test.js）：
 *
 * - 角色卡、设定的对象名用**文件 slug**（相对各自目录、去掉 `.md`），不用卡里的 name：只有 slug 能零 I/O 换回来
 *   （设计稿 9.2 第 3 条）。中文书里 slug 基本就是名字。
 * - 叙事线用文件名词干；「未归属的伏笔」是 `thread:未归属的伏笔`。
 * - 换不回来的一律退回路径：名字里有 `#`、`:`、`：`（再 parse 会被切错）、有 `..` 或以 `.` 开头的段、扩展名不是 `.md`
 *   的角色卡与设定；给了 {@link TargetIndex} 时，同号多份正文与孤儿细纲也退回路径——它们没法用章号点名。
 */
import * as path from 'node:path';
import type { NovelProject } from '../model/project';
import type { Chapter } from '../model/types';
import type { Plot } from '../model/plotFile';
import { kindOfPath, normalizeRel } from './kind';

/** 同一轮里已经读好的章节与细纲两份列表，用来判同号多份与孤儿（tools/novel/locator.ts 的 `loadTargetIndex` 读）。 */
export interface TargetIndex {
  chapters: readonly Chapter[];
  plots: readonly Plot[];
}

/**
 * 对象名里名字那一段的形状问题（不管文件在不在）：
 * `empty` 空、`backslash` 有反斜杠、`dot` 有空段 / `.` / `..` / 以 `.` 开头的段（段首尾带空白也算：parse 会把它 trim 掉，
 * 换不回同一个文件）、`slash` 不许分段却有 `/`、`separator` 有 `#` `:` `：`（对象名的分隔符，不做转义，这样的文件只能
 * 用路径点名）。合格是 undefined。
 *
 * locator 的 `parseTarget` 按它给报错，{@link formatTarget} 按它判能不能换成对象名——两边同一把尺子，往返才对得上。
 */
export type NameShapeProblem = 'empty' | 'backslash' | 'dot' | 'slash' | 'separator';

export function nameShapeProblem(name: string, opts: { slash: boolean }): NameShapeProblem | undefined {
  if (!name) {
    return 'empty';
  }
  if (name.includes('\\')) {
    return 'backslash';
  }
  if (/[#:：]/.test(name)) {
    return 'separator';
  }
  const segments = name.split('/');
  if (segments.length > 1 && !opts.slash) {
    return 'slash';
  }
  if (segments.some((s) => !s || s.startsWith('.') || s.trim() !== s)) {
    return 'dot';
  }
  return undefined;
}

/** `dir/` 下的 `.md` 文件 → 去掉 `.md` 的相对路径（与 `NovelProject.slugUnder` 同一个算法）。不是 `.md` 是 undefined。 */
function slugUnder(rel: string, dirRel: string): string | undefined {
  const inner = rel.slice(dirRel.length + 1);
  return /\.md$/i.test(inner) ? inner.replace(/\.md$/i, '') : undefined;
}

function named(kind: 'character' | 'lore' | 'thread', name: string | undefined): string | undefined {
  return name !== undefined && nameShapeProblem(name, { slash: kind !== 'thread' }) === undefined
    ? `${kind}:${name}`
    : undefined;
}

/**
 * 路径 → 对象名；换不成对象名（对象以外的文件、换不回来的名字、同号与孤儿）就是路径本身（规范化之后的）。
 * 越界、空串原样返回入参。旧元数据目录（`.novelforge/`）下的路径同样认得出，换出来的对象名里看不到目录名。
 */
export function formatTarget(project: NovelProject, relPath: string, index?: TargetIndex): string {
  const rel = normalizeRel(relPath);
  if (rel === undefined) {
    return relPath;
  }
  return objectNameOf(project, rel, index) ?? rel;
}

function objectNameOf(project: NovelProject, rel: string, index?: TargetIndex): string | undefined {
  const k = kindOfPath(project, rel);
  switch (k.kind) {
    case 'setting':
      return k.doc;
    case 'style':
      return 'style';
    case 'review':
      return 'review';
    case 'globalSummary':
      return 'global';
    case 'chapter': {
      if (k.no === undefined) {
        return undefined;
      }
      if (index) {
        const same = index.chapters.filter((c) => c.order === k.no);
        // 同号多份正文：章号点不准是哪一份。只有一份、却不是这个路径（文件已不在列表里）：章号会点到另一份。
        if (same.length !== 1 || same[0].relPath !== rel) {
          return undefined;
        }
      }
      return `chapter:${k.no}`;
    }
    case 'plot': {
      if (k.no === undefined) {
        return undefined;
      }
      if (index) {
        // 同号多份正文时 plot:N 本身就有歧义；孤儿（不是这一章认下的那一份）用章号点会点到别的文件。
        const same = index.chapters.filter((c) => c.order === k.no);
        if (same.length > 1 || project.plotFor(k.no, index.plots, index.chapters)?.relPath !== rel) {
          return undefined;
        }
      }
      return `plot:${k.no}`;
    }
    case 'character':
      return named('character', slugUnder(rel, project.relPath(project.charactersDir)));
    case 'lore':
      return named('lore', slugUnder(rel, project.relPath(project.loreDir)));
    case 'threads': {
      if (rel === project.relPath(project.unfiledPath)) {
        return 'thread:未归属的伏笔';
      }
      return named('thread', path.posix.basename(rel).replace(/\.(md|markdown)$/i, ''));
    }
    default:
      return undefined;
  }
}

/**
 * 回执首行与工程目录里给的写法：对象在元数据目录以外（正文）时带上真实路径，`chapter:12（chapters/第一卷/012-夜访.txt）`；
 * 元数据目录里的对象（细纲、角色卡……）只给对象名，目录名不让 agent 看见（设计稿 3.4）；对象以外的文件就是路径。
 */
export function describeTarget(project: NovelProject, relPath: string, index?: TargetIndex): string {
  const rel = normalizeRel(relPath);
  if (rel === undefined) {
    return relPath;
  }
  const name = objectNameOf(project, rel, index);
  if (name === undefined) {
    return rel;
  }
  const meta = project.relPath(project.novelDir);
  return rel === meta || rel.startsWith(`${meta}/`) ? name : `${name}（${rel}）`;
}
