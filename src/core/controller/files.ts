import type { ChatController, ViewHost } from './index';
import {
  deleteEntry,
  deletePlot,
  isPlotPath,
  moveEntry,
  renameEntry,
  renamePlot,
} from '../files/fileOps';
import { listDirs } from '../files/fileTree';
import { copyInto, moveInto, renameAny } from '../files/projectFiles';
import { getHost } from '../host';
import { scoped } from '../runtime/logger';
import { EditorOpenIntent, EditorPane, FileOpResult, InMessage } from '../protocol';
import { retargetPlot } from './chat';
import { Workspace } from '../workspace';
import { ensureChapterPlot } from '../actions';
import type { Chapter } from '../model/types';
import { parsePlotFileName } from '../model/plotFile';
import { parseChapterFileName } from '../model/chapterFile';
import { basename } from 'node:path';

const log = scoped('面板');

/** 文件页与草稿。字段只给 controller/ 同包用。 */

/**
 * 列举资源管理器要的目录并广播。
 *
 * 顺带把 `dirs` 记成新的关注集合——工程有变动时 `pushTabData` 会照着
 * 再推一遍。空数组是合法输入（前端把树全折叠了），此时只更新集合。
 */
export async function pushDirListings(
  c: ChatController,
  dirs: string[],
  ephemeral?: boolean,
  to?: ViewHost['post']
): Promise<void> {
  // 选择器一次性列举不能改掉资源管理器的关注集合，否则展开着的树会被冲掉。
  if (!ephemeral) {
    c.watchedDirs = dirs;
  }
  if (dirs.length === 0) {
    return;
  }
  c.post({ type: 'dirListings', listings: await listDirs(c.project.root, dirs) }, to);
}

/**
 * 打开某章的草稿。首次点击按需创建，已存在原样打开（绝不覆盖）。之后点开一章，旁边并排开的换成草稿（`companion`）。
 * 带 `at`（独立版标题栏「正文｜细纲｜草稿」）就开在那一块、按 `replace` 在原位换掉，不算「并排」，`companion` 不动。
 *
 * **必须先在真实章节列表里查到这一章**：这条路径会写盘，拿前端传上来的
 * 任意相对路径去拼 `drafts/<任意>` 就等于开了一个绕过区守卫的写入口子。
 * 别为了省一次扫描把这一步优化掉。
 */
export async function openDraft(c: ChatController, chapterRelPath: string, at?: PaneTarget): Promise<void> {
  const chapter = await knownChapter(c, chapterRelPath);
  if (!chapter) {
    return;
  }
  const rel = await new Workspace(c.project).ensureDraft(chapter);
  log.info(`打开第 ${chapter.order} 章的草稿`, rel);
  if (at) {
    await openInPane(rel, at);
  } else {
    c.companion = 'draft';
    await openCompanion(rel);
  }
  // 刚建出来的草稿要让 hasDraft 立刻翻过来，菜单文案跟着变。
  await c.pushState();
}

/**
 * 内置编辑器工具栏的「细纲」（2026-10-23）：并排打开这一章的细纲，还没有就按模板建一份（`ensureChapterPlot`）。
 * 之后点开一章，旁边并排开的换回细纲（`companion`）。与 {@link openDraft} 同一个守法：先在真实章节列表里查到这一章；
 * `at` 也同它。
 */
export async function openPlot(c: ChatController, chapterRelPath: string, at?: PaneTarget): Promise<void> {
  const chapter = await knownChapter(c, chapterRelPath);
  if (!chapter) {
    return;
  }
  const plot = await ensureChapterPlot(c.project, new Workspace(c.project), chapter);
  if (!plot) {
    c.toast('这一章不在章节目录下，推不出细纲该放在哪。', 'error');
    return;
  }
  log.info(`打开第 ${chapter.order} 章的细纲`, plot.rel);
  if (at) {
    await openInPane(plot.rel, at);
  } else {
    c.companion = 'plot';
    await openCompanion(plot.rel);
  }
  if (plot.created) {
    // 工程页那一行的「打开细纲」、浮窗都认 plotExists，刚建的要立刻翻过来。
    await c.pushState();
  }
}

/** 前端给的章节路径 → 真实章节列表里的那一章。找不到就说一句、重推一次（多半刚被改名或删除）。 */
async function knownChapter(c: ChatController, chapterRelPath: string): Promise<Chapter | undefined> {
  const chapter = (await c.project.listChapters()).find((ch) => ch.relPath === chapterRelPath);
  if (!chapter) {
    log.warn(`找不到章节 ${chapterRelPath}，可能刚被改名或删除`);
    c.toast('找不到这一章，可能刚被改名或删除。', 'error');
    await c.pushState();
  }
  return chapter;
}

/** 草稿、细纲这类伴生文件：宿主能并排就开在旁边，不能就照常打开。 */
async function openCompanion(rel: string): Promise<void> {
  const host = getHost();
  if (host.openBeside) {
    await host.openBeside(rel);
  } else {
    await host.openFile(rel);
  }
}

/** 开在指定的那一块编辑区（`openDraft` / `openPlot` 带了 `pane`）：内置编辑器的宿主才有这个能力，没有就照常打开。 */
export interface PaneTarget {
  pane: EditorPane;
  replace?: string;
}

/** 消息上带了 `pane` 就是开在那一块。 */
export function inPane(msg: { pane?: EditorPane; replace?: string }): PaneTarget | undefined {
  if (msg.pane !== 'main' && msg.pane !== 'draft') {
    return undefined;
  }
  return typeof msg.replace === 'string' && msg.replace ? { pane: msg.pane, replace: msg.replace } : { pane: msg.pane };
}

async function openInPane(rel: string, at: PaneTarget): Promise<void> {
  const host = getHost();
  if (host.openInEditor) {
    await host.openInEditor(rel, at.pane, at.replace ? { replace: at.replace } : undefined);
  } else {
    await host.openFile(rel);
  }
}

/**
 * 打开一章：正文在主区，这一章的细纲并排在旁边（W6 章节工作台）。
 *
 * 从前点工程页的行名只开一份（有正文开正文，否则开细纲），对照着看要再去右键开另一份。
 * **并排是宿主的能力，不是壳的名字**：有 `openBeside` 的（独立版落在第二块编辑区，VS Code
 * 落在 `ViewColumn.Beside`）两份都开，没有的只开正文——与 `openDraft` 同一个判法。
 * 还没写正文的章只开细纲；两样都没有才说找不到。
 *
 * 细纲是**正文镜像的那一份**（`summaries/` 下与正文相同的相对路径）；给的是章节路径时就认那个文件，
 * 同号的正文有两份也开得准。**有正文却还没有细纲**时按模板建一份再开（2026-10-23 作者定，`ensureChapterPlot`）。
 *
 * **旁边开哪一份跟上一次走**（2026-10-23）：上一次并排开的是草稿（`c.companion`），就开这一章的草稿（没有就建），
 * 不开细纲。
 *
 * `intent.preview`：工程页单击那一行的名字，两份都开成临时标签（内置编辑器认，原样带回 `editorOpen`）。
 * `beside: false`：前端眼下没有第二块编辑区（窄屏），与宿主没有 `openBeside` 一样只开正文——并排的那份开进同一块会顶掉正文的临时标签。
 */
export async function openChapter(c: ChatController, plotRelPath: string, intent?: EditorOpenIntent, beside = true): Promise<void> {
  const chapters = await c.project.listChapters();
  const direct = chapters.find((ch) => ch.relPath === plotRelPath);
  const no = direct?.order ?? chapterNoOf(plotRelPath);
  const chapter = direct ?? (no !== undefined ? chapters.find((ch) => ch.order === no) : undefined);
  const plot = chapter ? await c.project.plotOfChapter(chapter) : no !== undefined ? await c.project.getPlot(no) : undefined;
  const host = getHost();
  if (!plot && !chapter) {
    c.toast('这一章还没有细纲也没有正文。', 'error');
    return;
  }
  const open = intent?.preview ? { preview: true } : undefined;
  if (!chapter) {
    await host.openFile(plot!.relPath, open);
    return;
  }
  await host.openFile(chapter.relPath, open);
  if (!host.openBeside || !beside) {
    log.info(`打开第 ${chapter.order} 章`, chapter.relPath);
    return;
  }
  const ws = new Workspace(c.project);
  let companion = plot?.relPath;
  // 刚建了东西就重推：工程页那一行的 hasDraft / plotExists 要立刻翻过来。
  let refresh = false;
  if (c.companion === 'draft') {
    companion = await ws.ensureDraft(chapter);
    // 草稿可能是刚建的——与 openDraft 一样每次都推。
    refresh = true;
  } else if (!companion) {
    const made = await ensureChapterPlot(c.project, ws, chapter);
    companion = made?.rel;
    refresh = !!made?.created;
  }
  if (companion) {
    await host.openBeside(companion, open);
  }
  log.info(`打开第 ${chapter.order} 章`, `${chapter.relPath}${companion ? ` ｜ 并排 ${companion}` : ''}`);
  if (refresh) {
    await c.pushState();
  }
}

/**
 * 点审稿报告上的引文（五期 W10）：在编辑器里打开那一章、选中那一句。
 *
 * 宿主有 `revealText` 就交给它（独立版选中内置编辑器里那一段，插件用 `revealRange`）；没有就
 * 只打开文件，并把那一句写进提示——作者自己 Ctrl+F 也找得到。能力探测，不判断是哪个壳。
 */
export async function revealQuote(c: ChatController, relPath: string, quote: string): Promise<void> {
  const host = getHost();
  const clip = quote.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (host.revealText) {
    const found = await host.revealText(relPath, quote);
    if (!found) {
      c.toast(`这一句在现在的正文里找不到了（正文可能改过）：「${clip}」`, 'error');
    }
    return;
  }
  await host.openFile(relPath);
  c.toast(`在编辑器里找这一句：「${clip}」`);
}

/** 细纲路径或章节路径 → 章号（细纲号 = 章号）。 */
function chapterNoOf(relPath: string): number | undefined {
  const name = basename(relPath);
  return parsePlotFileName(name)?.no ?? parseChapterFileName(name)?.order;
}

/**
 * 类文件操作。工程页的 rename/move/delete 走 core/files/fileOps（三区锁定），
 * 文件页的 renameAny/paste 走 core/files/projectFiles（根范围）。
 * 有逐项结果的动作额外推 filesOpDone，前端据此 remap 编辑器标签。
 *
 * **细纲单独分流**：它镜像正文的路径，改名只改标题（有正文时文件名跟着正文不动，没有时由章号与
 * 标题共同决定），而 `summaries/` 根本不是三个可管理区之一，照走 fileOps 会被
 * 区守卫直接拒掉（新建出来的细纲是纯序号名，第一次命名走的正是这条路）。
 */
export async function fileAction(
  c: ChatController,
  msg: Extract<InMessage, { type: 'fileAction' }>
): Promise<void> {
  const { action, relPath, relPaths, op, targetDir } = msg;
  log.info(
    `文件动作：${action}`,
    [relPath ?? '', relPaths ? relPaths.join('、') : '', targetDir !== undefined ? `目标目录 ${targetDir || '（根）'}` : '']
      .filter(Boolean)
      .join('｜') || undefined
  );
  let results: FileOpResult[] | undefined;
  // 改名/移动过的路径。当前创作目标正指着其中某一条时要跟着走，否则创作页
  // 会拿到一份「这一章找不到」的空壳。
  const moved: { from: string; to: string }[] = [];
  const isPlot = !!relPath && isPlotPath(c.project, relPath);
  switch (action) {
    case 'rename':
      if (relPath) {
        // 两条路：细纲的文件名由章号与标题决定，其余是普通文件。
        const to = isPlot ? await renamePlot(c.project, relPath) : await renameEntry(c.project, relPath);
        if (to) {
          moved.push({ from: relPath, to });
        }
      }
      break;
    case 'renameAny':
      if (relPath) {
        results = [await renameAny(c.project, relPath)];
      }
      break;
    case 'move':
      // 细纲没有「移动到…」：它镜像正文的路径，单挪它就与正文对不上了（搬正文时它自己跟着走）。
      // 前端不给这一项，这里兜一层。
      if (relPath && !isPlot) {
        const to = await moveEntry(c.project, relPath, targetDir);
        if (to) {
          moved.push({ from: relPath, to });
        }
      }
      break;
    case 'delete':
      if (relPath) {
        await (isPlot ? deletePlot(c.project, relPath) : deleteEntry(c.project, relPath));
      }
      break;
    case 'paste':
      results =
        op === 'copy'
          ? await copyInto(c.project, relPaths ?? [], targetDir ?? '')
          : await moveInto(c.project, relPaths ?? [], targetDir ?? '');
      break;
  }
  // 复制不动原路径，目标照旧指着原来那一章，不必跟。
  if (results && op !== 'copy') {
    for (const r of results) {
      if (r.ok && r.to) {
        moved.push({ from: r.from, to: r.to });
      }
    }
  }
  for (const m of moved) {
    await retargetPlot(c, m.from, m.to);
    // 搬的是正文时细纲跟着搬了（handlers/chapter.ts 的 carryPlot）：目标指着那份细纲的也跟上。
    const fromPlot = c.project.plotMirrorOf(m.from);
    const toPlot = c.project.plotMirrorOf(m.to);
    if (fromPlot && toPlot) {
      await retargetPlot(c, fromPlot, toPlot);
    }
  }
  if (results && results.length > 0) {
    c.post({
      type: 'filesOpDone',
      op: action === 'renameAny' ? 'rename' : op === 'copy' ? 'copy' : 'move',
      results,
    });
  }
  await c.pushState();
}
