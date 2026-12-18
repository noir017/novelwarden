/**
 * 给书里的对象改名：一章（正文与细纲一起）、角色卡、设定（可换到已有的分类）、叙事线。工程页的「重命名」与 MCP 的 `rename`
 * 共用这一份规则。
 *
 * **名字只存一处：名字就是文件名**（docs/design/specs/2026-12-18-name-from-filename-design.md），所以改名 = 经网关改文件名，
 * 文件内容一个字节不动——不会改错字。章节改名时细纲、草稿、历史版本、批注跟着走（`Workspace.move`）。
 *
 * 规则（{@link planRename}），不满足的一律拒、什么都不动：
 *
 * - 新名字能原样当文件名（`isFileSafeName`）；与原来一样的不算改。
 * - 不撞名：落点已有文件（网关拒）；角色卡的新名字不能是别的卡的名字或别名，设定的不能是别的条目的标题或关键词，
 *   叙事线的不能与别的线同名（归一之后）——撞了以后按名字点名就认不准是哪一份。
 * - 文件里还留着旧版本记的名字副本（`model/nameCopies.ts`）的先不改：改了名，那份副本就成了对不上的旧名字。
 *   先在工程页「整理名字副本」删掉它们。
 * - 一章改名正文与细纲要么都改、要么都不动：新名字的细纲位置上已经有东西就拒（`checkMove` 的 `plot`）。
 * - 「未归属的伏笔」是固定文件，不改名；分卷（目录）、挪到别的卷不在这里。
 *
 * 别处写着旧名字的地方（正文、细纲、别的卡）**不碰**：{@link nameUses} 列出来，由作者或 agent 逐处改（或全书替换）。
 */
import * as path from 'node:path';
import { NovelProject } from '../model/project';
import { fileNameProblem, readTextIfExists } from '../model/fs';
import { parseChapterFileName } from '../model/chapterFile';
import { parsePlotFileName } from '../model/plotFile';
import { isReservedThreadName, isUnfiledName, threadKey } from '../model/threadFile';
import { NameCopyKind, scanNameCopies } from '../model/nameCopies';
import { Workspace, kindOfPath, normalizeRel, search } from '../workspace';
import type { SearchHit } from '../workspace';

export type RenameKind = 'chapter' | 'character' | 'lore' | 'thread';

export interface RenamePlan {
  kind: RenameKind;
  /** 要改名的那一份（一章：有正文是正文，还没有正文是细纲）。 */
  from: string;
  to: string;
  oldName: string;
  newName: string;
  /** 章号（一章才有）。 */
  no?: number;
  /** 给人看的附带说明：新名字原是这张卡的别名，等等。 */
  notes: string[];
}

export type RenameResult = RenamePlan | { error: string };

export const isRenameError = (r: RenameResult): r is { error: string } => 'error' in r;

/**
 * 算出改名计划（只读）。`rel` 是要改名的对象的任一份文件：一章的正文或细纲、角色卡、设定条目、叙事线文件。
 * 设定的新名字可以带分类（`地点/北岭`），分类必须是已有的目录；不带分类就留在原来的分类里。
 */
export async function planRename(project: NovelProject, rel: string, newNameRaw: string): Promise<RenameResult> {
  const normalized = normalizeRel(rel);
  if (normalized === undefined) {
    return { error: `认不出这份文件：${rel}` };
  }
  const kind = kindOfPath(project, normalized).kind;
  switch (kind) {
    case 'chapter':
    case 'plot':
      return planChapter(project, normalized, kind, newNameRaw.trim());
    case 'character':
      return planCharacter(project, normalized, newNameRaw.trim());
    case 'lore':
      return planLore(project, normalized, newNameRaw.trim());
    case 'threads':
      return planThread(project, normalized, newNameRaw.trim());
    default:
      return { error: `${normalized} 不是章、角色卡、设定或叙事线，这里只给这四类改名。` };
  }
}

/** 照计划改名：先预检（章节连细纲一起看），再经网关搬。返回新路径。失败抛网关的 `WsError`，什么都没动。 */
export async function applyRename(project: NovelProject, plan: RenamePlan): Promise<string> {
  const ws = new Workspace(project);
  await ws.checkMove(plan.from, plan.to, { plot: true });
  const r = await ws.move(plan.from, plan.to);
  project.invalidate();
  return r.rel;
}

/**
 * 改名之后，全书哪里还写着旧名字（字面量搜，正文、细纲、角色卡、设定、叙事线、全文大纲、配置）。`limit` 条为止，
 * `dropped` 是超出没列的条数。改不改、怎么改由作者或 agent 定：旧名字可能就是该留的（别人的称呼、回忆里的旧名）。
 */
export async function nameUses(
  project: NovelProject,
  oldName: string,
  limit = 30
): Promise<{ hits: SearchHit[]; dropped: number }> {
  const name = oldName.trim();
  if (!name) {
    return { hits: [], dropped: 0 };
  }
  const r = await search(project, name, {
    kinds: ['chapter', 'plot', 'character', 'lore', 'threads', 'globalSummary', 'setting'],
    perFile: 5,
    limit,
    context: 0,
  });
  return { hits: r.hits, dropped: r.dropped };
}

// ---------------------------------------------------------------- 各种类

async function planChapter(
  project: NovelProject,
  rel: string,
  kind: 'chapter' | 'plot',
  newName: string
): Promise<RenameResult> {
  // 一章的名字是正文与细纲共用的文件名：有正文就改正文（细纲跟着走），还没有正文就改细纲。
  let from = rel;
  if (kind === 'plot') {
    const chapters = await project.listChapters();
    const mirrored = chapters.find((c) => project.plotPathForChapter(c.relPath) === rel);
    if (mirrored) {
      from = mirrored.relPath;
    }
  }
  const base = path.posix.basename(from);
  const isChapter = kindOfPath(project, from).kind === 'chapter';
  const parsed = isChapter ? parseChapterFileName(base) : parsePlotFileName(base);
  if (!parsed) {
    return { error: `认不出 ${from} 的章号。` };
  }
  const no = 'order' in parsed ? parsed.order : parsed.no;
  // 扩展名照原样（`parseChapterFileName` 给的是小写的），改名不顺手改扩展名的大小写。
  const ext = isChapter ? base.slice(base.length - (parsed as { ext: string }).ext.length) : path.posix.extname(base);
  // 序号前缀从去掉扩展名的词干上取：纯序号名 `040.md` 里那个点是扩展名的，不是序号后面的分隔符。
  const prefix = /^(\d{1,5}[-_.\s]*)/.exec(base.slice(0, base.length - ext.length))?.[1] ?? '';
  const oldName = parsed.stem.trim();
  const problem = fileNameProblem(newName);
  if (problem) {
    return { error: `新名字「${newName}」不能用：${problem}。` };
  }
  if (newName === oldName) {
    return { error: `第 ${no} 章已经叫「${newName}」了。` };
  }
  const plotRel = isChapter ? project.plotMirrorOf(from) : from;
  const copies = plotRel ? await leftoverCopies(project, 'plot', plotRel, { name: oldName, no }) : undefined;
  if (copies) {
    return { error: copies };
  }
  // 纯序号名（`007.txt`）第一次起名：序号后面补一个 `-`，与新建章节的命名一致。
  const sep = prefix && !/[-_.\s]$/.test(prefix) ? '-' : '';
  const to = `${path.posix.dirname(from)}/${prefix}${sep}${newName}${ext}`.replace(/^\.\//, '');
  return { kind: 'chapter', from, to, oldName, newName, no, notes: [] };
}

async function planCharacter(project: NovelProject, rel: string, newName: string): Promise<RenameResult> {
  const cards = await project.listCharacters();
  const card = cards.find((c) => c.relPath === rel);
  if (!card) {
    return { error: `找不到这张角色卡：${rel}` };
  }
  const problem = fileNameProblem(newName);
  if (problem) {
    return { error: `新名字「${newName}」不能用：${problem}。` };
  }
  if (newName === card.name) {
    return { error: `这张卡已经叫「${newName}」了。` };
  }
  const clash = cards.find((c) => c !== card && (c.name === newName || c.aliases.includes(newName)));
  if (clash) {
    return {
      error:
        clash.name === newName
          ? `已经有一张卡叫「${newName}」（${clash.relPath}）。`
          : `「${newName}」是「${clash.name}」的别名（${clash.relPath}）：改成它以后按名字认不准是哪一张。先改掉那张卡的别名。`,
    };
  }
  const copies = await leftoverCopies(project, 'character', rel, { name: card.name });
  if (copies) {
    return { error: copies };
  }
  const notes = card.aliases.includes(newName) ? [`「${newName}」原是这张卡的别名，别名里的这一项可以删掉了。`] : [];
  return { kind: 'character', from: rel, to: `${path.posix.dirname(rel)}/${newName}.md`, oldName: card.name, newName, notes };
}

async function planLore(project: NovelProject, rel: string, raw: string): Promise<RenameResult> {
  const entries = await project.listLore();
  const entry = entries.find((e) => e.relPath === rel);
  if (!entry) {
    return { error: `找不到这条设定：${rel}` };
  }
  const at = raw.lastIndexOf('/');
  const newName = at < 0 ? raw : raw.slice(at + 1).trim();
  const category = at < 0 ? entry.category : raw.slice(0, at).trim();
  const problem = fileNameProblem(newName);
  if (problem) {
    return { error: `新名字「${newName}」不能用：${problem}。` };
  }
  if (category && category !== entry.category && !(await project.listLoreCategories()).includes(category)) {
    return { error: `没有「${category}」这个分类：分类就是 lore/ 下的目录，请作者先在工程页建好，或者写已有的分类。` };
  }
  if (newName === entry.title && category === entry.category) {
    return { error: `这条设定已经叫「${newName}」了。` };
  }
  const clash = entries.find((e) => e !== entry && (e.title === newName || e.keywords.includes(newName)));
  if (clash) {
    return {
      error:
        clash.title === newName
          ? `已经有一条设定叫「${newName}」（${clash.relPath}）。`
          : `「${newName}」是设定「${clash.title}」的关键词（${clash.relPath}）：改成它以后按名字认不准是哪一条。先改掉那条的关键词。`,
    };
  }
  const copies = await leftoverCopies(project, 'lore', rel, { name: entry.title });
  if (copies) {
    return { error: copies };
  }
  const root = project.relPath(project.loreDir);
  const to = `${root}/${category ? `${category}/` : ''}${newName}.md`;
  const notes = entry.keywords.includes(entry.title) ? [`关键词里还有旧名字「${entry.title}」，要不要留着由你定。`] : [];
  return { kind: 'lore', from: rel, to, oldName: entry.title, newName, notes };
}

async function planThread(project: NovelProject, rel: string, newName: string): Promise<RenameResult> {
  const book = await project.readThreads();
  const thread = book.threads.find((t) => t.relPath === rel);
  if (!thread || isUnfiledName(thread.name)) {
    return { error: isUnfiledName(path.posix.basename(rel, '.md')) ? '「未归属的伏笔」是固定文件，不改名。' : `找不到这条叙事线：${rel}` };
  }
  const problem = fileNameProblem(newName);
  if (problem) {
    return { error: `新名字「${newName}」不能用：${problem}。` };
  }
  if (isReservedThreadName(newName)) {
    return { error: `「${newName}」是保留名，不能用。` };
  }
  if (newName === thread.name) {
    return { error: `这条线已经叫「${newName}」了。` };
  }
  const clash = book.threads.find((t) => t !== thread && threadKey(t.name) === threadKey(newName));
  if (clash) {
    return { error: `已经有一条线叫「${clash.name}」（${clash.relPath}）。` };
  }
  const copies = await leftoverCopies(project, 'thread', rel, { name: thread.name });
  if (copies) {
    return { error: copies };
  }
  return { kind: 'thread', from: rel, to: `${path.posix.dirname(rel)}/${newName}.md`, oldName: thread.name, newName, notes: [] };
}

/** 文件里还留着旧版本记的名字副本时，拒绝改名的那一句；没有副本是 undefined。 */
async function leftoverCopies(
  project: NovelProject,
  kind: NameCopyKind,
  rel: string,
  id: { name: string; no?: number }
): Promise<string | undefined> {
  const text = await readTextIfExists(project.pathOf(rel)).catch(() => undefined);
  if (text === undefined) {
    return undefined;
  }
  const scan = scanNameCopies(kind, text, id);
  if (scan.same.length === 0 && scan.differ.length === 0) {
    return undefined;
  }
  return (
    `${rel} 里还留着旧版本另记的名字（${[...scan.same, ...scan.differ].map(describeCopy).join('、')}）：名字现在只认文件名，` +
    '改了名这份副本就成了对不上的旧名字。请作者先在工程页章节组右键「整理名字副本」，再改名。'
  );
}

export function describeCopy(c: { where: string; value: string }): string {
  return c.where === '#' ? `标题行「# ${c.value}」` : `${c.where}: ${c.value}`;
}
