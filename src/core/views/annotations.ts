/**
 * 批注的读（格式与定位在 model/annotation.ts；写在 features/annotations.ts）。纯读盘、不调模型、绝不抛。
 *
 * 每条批注都按被批文件**此刻**的文字现定位（`locateAnnotation`），定位不到的照样列出来（界面上标「原文已改动」，
 * agent 那边说清楚），不静默丢（第 2 条）。界面（`controller/annotations.ts`）、MCP 工具（`tools/novel/annotations.ts`）、
 * Agent 页的「批注」附件（`extensions/acp/controller.ts`）与状态简报（`stateBrief.ts`）读的是同一份。
 *
 * 给 agent 看的带标记全文（{@link annotatedViewOf}）也在这里：MCP 的 `annotations open` 与「交给 Agent」挂的附件是同一份字。
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { NovelProject } from '../model/project';
import {
  ANNOTATION_SCOPE_RULE,
  Annotation,
  AnchorState,
  AnnotatedView,
  isAnnotationOpen,
  locateAnnotation,
  paragraphAt,
  parseAnnotationDoc,
  renderAnnotatedView,
} from '../model/annotation';
import { hash, readText } from '../model/fs';
import type { Workspace } from '../workspace';
import { normalizeRel } from '../workspace/kind';
import { isInternalPath, isInHistory, isInTrash } from '../workspace/guard';
import { formatTarget } from '../workspace/target';

/** 一条批注，连同它此刻落在被批文件的哪里。 */
export interface LocatedAnnotation extends Annotation {
  /** 找不到（原文已改动）时 undefined。位置按把 `\r\n` 归一成 `\n` 之后的文字算（与编辑区一样）。 */
  hit?: { start: number; end: number; state: AnchorState; para: number; text: string };
}

/** 一份被批文件的批注。 */
export interface AnnotationFile {
  /** 被批的那份文件。 */
  target: string;
  /** 批注文件自己。 */
  rel: string;
  /** 批注文件此刻的指纹（还没有这份文件时是空串的指纹）。 */
  sig: string;
  items: LocatedAnnotation[];
  /** 被批的那份读不到了（删了、搬走了）：条目照列，都没有位置。 */
  targetMissing?: boolean;
}

/** 能不能批这一份：工程里的、不是批注本身、不是回收站 / 历史版本 / 内部文件。不能就给一句为什么。 */
export function annotatableReason(project: NovelProject, targetRel: string): string | undefined {
  const rel = normalizeRel(targetRel);
  if (!rel) {
    return `路径不在工程里：${targetRel}`;
  }
  const root = project.relPath(project.annotationsDir);
  if (rel === root || rel.startsWith(`${root}/`)) {
    return '批注文件本身不能再批。';
  }
  if (isInTrash(project, rel) || isInHistory(project, rel) || isInternalPath(project, rel)) {
    return '回收站、历史版本与内部文件不能批。';
  }
  return undefined;
}

function shown(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

export async function readRaw(project: NovelProject, rel: string): Promise<string | undefined> {
  try {
    return await readText(project.pathOf(rel));
  } catch {
    return undefined;
  }
}

/** 定位一份文件里的全部批注。`text` 是被批文件此刻的文字（编辑区里的或磁盘上的）。 */
export function locateAll(items: readonly Annotation[], text: string | undefined): LocatedAnnotation[] {
  const body = text === undefined ? undefined : shown(text);
  return items.map((item) => {
    const hit = body === undefined ? undefined : locateAnnotation(body, item);
    return hit
      ? { ...item, hit: { ...hit, para: paragraphAt(body!, hit.start), text: body!.slice(hit.start, hit.end) } }
      : { ...item };
  });
}

/** 读一份被批文件的批注，按它此刻在磁盘上的样子定位。 */
export async function readAnnotations(ws: Workspace, project: NovelProject, targetRel: string): Promise<AnnotationFile> {
  const target = normalizeRel(targetRel) ?? targetRel;
  const rel = project.annotationPathFor(target);
  const raw = (await readRaw(project, rel)) ?? '';
  const doc = parseAnnotationDoc(raw);
  let text: string | undefined;
  if (doc.items.length > 0) {
    try {
      text = (await ws.read(target)).text;
    } catch {
      text = undefined;
    }
  }
  return {
    target,
    rel,
    sig: hash(raw),
    items: locateAll(doc.items, text),
    ...(doc.items.length > 0 && text === undefined ? { targetMissing: true } : {}),
  };
}

/**
 * 全书有批注的文件（还有条目的），按路径排。给了 `workspace` 才读被批文件、逐条定位（面板、`annotations list`）；
 * 不给只要数目与状态（状态简报）。批注目录里认不出被批文件的（不是 `.md`）跳过。
 */
export async function listAnnotationFiles(project: NovelProject, ws?: Workspace): Promise<AnnotationFile[]> {
  const out: AnnotationFile[] = [];
  for (const rel of await walk(project.annotationsDir, project)) {
    const target = project.annotatedPathOf(rel);
    if (!target) {
      continue;
    }
    if (ws) {
      const file = await readAnnotations(ws, project, target);
      if (file.items.length > 0) {
        out.push(file);
      }
      continue;
    }
    const raw = (await readRaw(project, rel)) ?? '';
    const doc = parseAnnotationDoc(raw);
    if (doc.items.length > 0) {
      out.push({ target, rel, sig: hash(raw), items: doc.items.map((item) => ({ ...item })) });
    }
  }
  return out.sort((a, b) => a.target.localeCompare(b.target));
}

/** 批注目录下全部 `.md`（工程相对路径）。镜像 `.novelwarden/` 的那一截是隐藏目录，照样走进去。深度封顶。 */
async function walk(dir: string, project: NovelProject, depth = 0): Promise<string[]> {
  if (depth > 12) {
    return [];
  }
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        out.push(...(await walk(abs, project, depth + 1)));
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push(project.relPath(abs));
    }
  }
  return out;
}

/** 这一份文件有几条待处理批注（已解决不计；`read` 工具、Agent 附件与全书汇总用）。读不到当 0。 */
export async function openAnnotationCount(project: NovelProject, targetRel: string): Promise<number> {
  const target = normalizeRel(targetRel);
  if (!target) {
    return 0;
  }
  const raw = await readRaw(project, project.annotationPathFor(target));
  return raw ? parseAnnotationDoc(raw).items.filter(isAnnotationOpen).length : 0;
}

/** 全书待处理批注汇总（仅统计待处理项，供工程简报、目录总览与 GH-9 全书汇总复用）。 */
export interface PendingAnnotationSummary {
  total: number;
  files: Array<{ target: string; open: number }>;
}

export async function summarizePendingAnnotations(project: NovelProject): Promise<PendingAnnotationSummary> {
  const files = (await listAnnotationFiles(project))
    .map((f) => ({ target: f.target, open: f.items.filter(isAnnotationOpen).length }))
    .filter((f) => f.open > 0);
  return { total: files.reduce((n, f) => n + f.open, 0), files };
}

/**
 * 给外部 agent 的「怎么处理」：改正文用 `edit`、处理完用 `annotations done` 删掉。`ref` 是被批那一份的对象名
 * （`chapter:3`），换算不成对象的是路径——两个工具都认（设计稿 3.2）。
 */
export function agentHowLines(ref: string): string[] {
  return [
    `改正文用 edit（target=${ref}）：old 照抄正文原字，不带批注标记。${ANNOTATION_SCOPE_RULE}`,
    `需要保留处理记录时用 annotations resolve（target=${ref}，id=批注编号 或 all）标为已解决；重开用 annotations reopen。`,
    `全部处理完用 annotations done（target=${ref}，id=all）一次清空，不用回应。`,
    `有拿不准的就只逐条 annotations done（target=${ref}，id=批注编号）删处理好的；拿不准的不改也不删，在对话里说清楚为什么，留给作者。`,
  ];
}

/**
 * 被批那一份的对象名（`chapter:3`、`character:林昭`）；对象以外的文件、同号多份正文与孤儿细纲（章号点不准）、被批文件已经
 * 不在了的，都退回路径（`formatTarget` 带上两份列表的口径）。只读两份有缓存的列表，不读被批文件。
 */
export async function annotatedRefOf(project: NovelProject, targetRel: string): Promise<string> {
  const [chapters, plots] = await Promise.all([project.listChapters(), project.listPlots()]);
  return formatTarget(project, targetRel, { chapters, plots });
}

/**
 * 一份文件的待处理批注，带标记的全文（model 的 `renderAnnotatedView`），按磁盘上此刻的样子。首行与处理要求里用对象名
 * （{@link annotatedRefOf}），不带路径（设计稿 3.4）；`label` 是给人看的称呼（Agent 页附件用），给了就写成「称呼（对象名）」。
 * 这份文件没有批注时 `open` 是 0（调用方自己说一句，不必把全文发过去）。
 */
export async function annotatedViewOf(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  label?: string
): Promise<AnnotatedView & { target: string; missing?: boolean }> {
  const target = normalizeRel(targetRel) ?? targetRel;
  const raw = (await readRaw(project, project.annotationPathFor(target))) ?? '';
  const items = parseAnnotationDoc(raw).items;
  let text: string | undefined;
  if (items.some(isAnnotationOpen)) {
    try {
      text = (await ws.read(target)).text;
    } catch {
      text = undefined;
    }
  }
  const ref = await annotatedRefOf(project, target);
  const view = renderAnnotatedView(text, items, { path: ref, label, how: agentHowLines(ref) });
  return { ...view, target, ...(text === undefined && view.open > 0 ? { missing: true } : {}) };
}
