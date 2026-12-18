import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getHost } from '../host';
import { describeError, scoped } from '../runtime/logger';
import { parseChapterFileName } from '../model/chapterFile';
import { exists, fileNameProblem, sanitizeFileName } from '../model/fs';
import { NovelProject } from '../model/project';
import { plannedFor } from '../model/threadFile';
import { kindOfPath, normalizeRel } from '../workspace/kind';
import { WsError, isProtectedPath } from '../workspace/guard';
import { trashPathFor } from '../workspace';
import { Workspace } from '../workspace';
import { applyRename, isRenameError, nameUses, planRename } from '../features/rename';

const log = scoped('文件');

/**
 * 工程页的类文件操作：新建文件夹、重命名、移动、删除。
 *
 * 三条硬约束：
 *
 * 1. **不越界**：每个操作都锁在它所属的区（chapters/ 、characters/ 、lore/）里。
 *    章节挪不进角色目录，任何路径也出不了工程根——`..` 一律拒绝。
 * 2. **不静默覆盖**：目标已存在就报错退出，绝不覆盖作者的文件。
 * 3. **不真删**：删除是搬进 `.novelwarden/.trash/`，与会话删除同一套做法。
 *
 * 章节改名/移动时，`drafts/` 里对应的草稿与 `summaries/` 里对应的细纲一并搬走（由网关的
 * chapter handler 做）——两样都不是可管理区，但位置都由章节路径推导，章节动了就必须跟着动。
 *
 * **改名只改文件名**：名字只存一处——章、角色卡、设定、叙事线的名字就是文件名（`features/rename.ts`），文件内容一个字节不动。
 * 细纲没有自己的名字：一章的名字是正文与细纲共用的文件名，给细纲改名就是给这一章改名（有正文时正文跟着改）。
 */

/** 三个可管理的区。每个区有自己的根目录，操作不跨区。 */
export type Section = 'chapters' | 'characters' | 'lore';

export interface SectionInfo {
  section: Section;
  /** 该区根目录的工作区相对路径。 */
  root: string;
  /** 该区根目录的绝对路径。 */
  rootAbs: string;
  label: string;
}

export function sectionRoots(project: NovelProject): SectionInfo[] {
  return [
    { section: 'chapters', root: project.relPath(project.chaptersDir), rootAbs: project.chaptersDir, label: '章节' },
    {
      section: 'characters',
      root: project.relPath(project.charactersDir),
      rootAbs: project.charactersDir,
      label: '角色',
    },
    { section: 'lore', root: project.relPath(project.loreDir), rootAbs: project.loreDir, label: '设定' },
  ];
}

/** 某个相对路径属于哪个区。不在任何区里（或越界）时返回 undefined。 */
export function sectionOf(project: NovelProject, relPath: string): SectionInfo | undefined {
  const normalized = normalizeRel(relPath);
  if (normalized === undefined) {
    return undefined;
  }
  return sectionRoots(project).find((s) => normalized === s.root || normalized.startsWith(`${s.root}/`));
}

/**
 * 「在这个目录里新建」的落点收敛：给定的目录必须落在该区内，
 * 否则退回区根目录。新建类流程都经这里，`dir` 越界不会把文件写到工程外面去。
 */
export function resolveSectionDir(project: NovelProject, section: Section, dir?: string): string {
  const info = sectionRoots(project).find((s) => s.section === section)!;
  return resolveDirWithin(info, dir) ?? info.root;
}

/**
 * 把用户/前端给来的相对路径收敛为「工程内的、用正斜杠的」相对路径。
 * 绝对路径、`..` 逃逸、空路径一律返回 undefined。
 *
 * 实现搬进了 `workspace/kind.ts`（网关的第一条守卫要用同一份口径），
 * 这里保留导出名，调用方不动。
 */
export { normalizeRel };

/**
 * 工程的固定目录：改名/搬走会让工程结构散架（章节索引、草稿镜像、
 * 元数据与会话）。文件页的根范围操作对这些路径一律拒绝。
 *
 * 实现搬进了 `workspace/guard.ts`（守卫第 3 条），这里保留导出名。
 */
export { isProtectedPath };

// ---------------------------------------------------------------- 新建文件夹

/**
 * 在某个区里新建文件夹。`parentRel` 缺省为该区根目录。
 * 返回新目录的相对路径；用户取消或失败返回 undefined。
 */
export async function newFolder(
  project: NovelProject,
  section: Section,
  parentRel?: string
): Promise<string | undefined> {
  const info = sectionRoots(project).find((s) => s.section === section)!;
  const parent = resolveDirWithin(info, parentRel) ?? info.root;
  // 章节根下的一级目录就是一卷（2026-10-23）：「章节」页签右键「新建卷…」走这里，说法换成卷。
  const volume = section === 'chapters' && parent === info.root;

  const name = await getHost().input({
    title: volume ? '新建卷' : '新建文件夹',
    prompt: volume ? `卷名（建在 ${parent}/ 下，接下来新建的章默认落进最新的一卷）` : `在 ${parent}/ 下新建文件夹`,
    placeHolder: volume ? '如「第二卷」' : '如「第一卷」',
    validate: (v) => validateName(v),
  });
  if (!name) {
    return undefined;
  }

  const rel = `${parent}/${sanitizeFileName(name)}`;
  // 经网关建（第 7 条）：落点过守卫——出不了工程根、建不进回收站 / 会话目录 / 历史版本；已有同名（目录或文件）就拒绝。
  try {
    await new Workspace(project).mkdir(rel);
  } catch (err) {
    const why = err instanceof WsError && err.code === 'exists' ? `已存在：${rel}` : describeWsError(err);
    log.warn(`新建文件夹被拒：${why}`, rel);
    getHost().toast(why, 'error');
    return undefined;
  }
  log.info(`已新建${volume ? '卷' : '文件夹'} ${rel}`);
  getHost().toast(volume ? `已新建卷 ${rel}，接下来新建的章默认落进这一卷` : `已新建文件夹 ${rel}`);
  return rel;
}

// ---------------------------------------------------------------- 细纲
//
// 细纲**不是**可管理区：它镜像正文的相对路径（`summaries/第一卷/003-深处.md` 跟着
// `chapters/第一卷/003-深处.txt`），还没有正文时文件名由「章号 + 标题」决定。挪到别处它就与正文
// 对不上了，所以改名与删除绕开 resolveTarget 那套区守卫，交给网关的领域写入器做；也没有
// 「移动到…」——搬正文时它自己跟着走（`handlers/chapter.ts` 的 `carryPlot`）。

/**
 * 这个路径是不是一份细纲。工程页的 rename/move/delete 据此分流。
 *
 * 判定在 `workspace/kind.ts` 的种类表里，这里只转发。
 */
export function isPlotPath(project: NovelProject, relPath: string): boolean {
  return kindOfPath(project, relPath).kind === 'plot';
}

/**
 * 重命名一份细纲 = 给这一章改名（名字只存一处：一章的名字是正文与细纲共用的文件名）。返回细纲的新路径。
 *
 * 还没有正文：细纲改名，章号前缀不动。手工新建的细纲是纯序号名（`007.md`，标题要等细纲排完才定），所以这条路也是
 * 「给这一章起个名字」的第一次命名入口。已经有正文：正文与细纲一起改名（正文改名，细纲、草稿跟着走），要么都改、要么都不动。
 */
export async function renamePlot(project: NovelProject, relPath: string): Promise<string | undefined> {
  const plot = await project.readPlot(relPath);
  if (!plot) {
    log.warn(`重命名被拒：找不到细纲 ${relPath}`);
    getHost().toast('找不到这份细纲，可能刚被改名或删除。', 'error');
    return undefined;
  }
  const chapter = (await project.listChapters()).find((c) => project.plotPathForChapter(c.relPath) === plot.relPath);
  const input = await getHost().input({
    title: `重命名第 ${plot.no} 章`,
    prompt: chapter
      ? `正文与细纲一起改名，章号前缀会保留｜当前：${chapter.relPath}`
      : `章号前缀会保留｜当前：${relPath}`,
    value: plot.title,
    validate: (v) => fileNameProblem(v),
  });
  if (input === undefined || input.trim() === plot.title) {
    return undefined;
  }
  const done = await renameObject(project, relPath, input);
  return done ? (project.plotMirrorOf(done) ?? done) : undefined;
}

/**
 * 删一章的细纲：搬进 `.trash/`。**正文不受影响。** 它写进叙事线里的那一章的计划事件一起删（网关的 `deletePlot`，第 28 条
 * 「计划事件随细纲走」），确认框上先说有几条（第 3 条：删之前给一个判断的机会）。
 */
export async function deletePlot(project: NovelProject, relPath: string): Promise<boolean> {
  const plot = await project.readPlot(relPath);
  if (!plot) {
    log.warn(`删除被拒：找不到细纲 ${relPath}`);
    getHost().toast('找不到这份细纲，可能刚被改名或删除。', 'error');
    return false;
  }
  const plans = plannedFor(await project.readThreads(), plot.no).length;

  const pick = await getHost().confirm(`删除第 ${plot.no} 章的细纲${plot.title ? `《${plot.title}》` : ''}？`, ['删除'], {
    modal: true,
    detail: [
      // 说出来免得作者以为正文也没了。
      '这一章的正文不受影响。',
      ...(plans > 0 ? [`它写进叙事线里的 ${plans} 条计划（第 ${plot.no} 章）一起删掉，各条线改之前存一版历史。`] : []),
      '会移到 .novelwarden/.trash/，可手动找回。',
    ].join('\n'),
  });
  if (pick !== '删除') {
    log.info(`用户取消了删除 ${relPath}`);
    return false;
  }

  await new Workspace(project).deletePlot(relPath);
  await project.syncManifest();
  project.invalidate();
  log.info(`已移到回收站：第 ${plot.no} 章的细纲`, relPath);
  getHost().toast(`已移到回收站：${relPath}${plans > 0 ? `；叙事线里第 ${plot.no} 章的计划一起删了` : ''}`);
  return true;
}

// ---------------------------------------------------------------- 重命名

/**
 * 重命名文件或文件夹。改的是**磁盘上的名字**，文件内容一个字节不动。
 *
 * 章、角色卡、设定、叙事线是书里的对象，名字就是文件名：走 `features/rename.ts` 那一份规则（不撞名、一章正文与细纲一起改、
 * 名字能原样当文件名），与 MCP 的 `rename` 同一套。章节文件的 `NNN-` 序号前缀由重命名保留：序号决定全书顺序，
 * 不该在改个标题时被顺手改掉。其余文件与文件夹（分卷）照旧只改名字。
 */
export async function renameEntry(project: NovelProject, relPath: string): Promise<string | undefined> {
  return renameEntryImpl(project, relPath, true);
}

/**
 * 工程根范围的重命名（文件页用）。不再要求路径在三个管理区内，
 * 但固定目录受 isProtectedPath 保护；章、角色卡、设定、叙事线照样走对象改名的那一份规则。
 */
export async function renameEntryInRoot(project: NovelProject, relPath: string): Promise<string | undefined> {
  return renameEntryImpl(project, relPath, false);
}

/** 走对象改名规则的种类（`features/rename.ts`）。 */
const OBJECT_KINDS = new Set(['chapter', 'character', 'lore', 'threads']);

async function renameEntryImpl(
  project: NovelProject,
  relPath: string,
  requireSection: boolean
): Promise<string | undefined> {
  const target = requireSection
    ? await resolveTarget(project, relPath)
    : await resolveTargetInRoot(project, relPath);
  if (!target) {
    return undefined;
  }
  const { rel, isDir } = target;
  if (!isDir && OBJECT_KINDS.has(kindOfPath(project, rel).kind)) {
    return renameObjectAsk(project, rel);
  }

  const base = path.basename(rel);
  const ext = isDir ? '' : path.extname(base);
  const stem = isDir ? base : base.slice(0, base.length - ext.length);
  const input = await getHost().input({
    title: isDir ? '重命名文件夹' : '重命名文件',
    prompt: `当前：${rel}`,
    value: stem,
    validate: (v) => validateName(v),
  });
  if (input === undefined || input.trim() === stem) {
    return undefined;
  }
  const nextRel = `${path.posix.dirname(rel)}/${sanitizeFileName(input)}${ext}`;
  if (nextRel === rel) {
    return undefined;
  }
  // 经网关搬：同名不覆盖、固定目录保护、草稿跟随（整卷改名时卷里的草稿、细纲跟着走）、manifest 同步都在那一层。
  try {
    await new Workspace(project).move(rel, nextRel);
  } catch (err) {
    const why = describeWsError(err);
    log.warn(`重命名被拒：${why}`, `${rel} → ${nextRel}`);
    getHost().toast(why, 'error');
    return undefined;
  }
  log.info(`已重命名${isDir ? '文件夹' : ''}`, `${rel} → ${nextRel}`);
  getHost().toast(`已重命名为 ${nextRel}`);
  return nextRel;
}

/** 章、角色卡、设定、叙事线：输入框里只编辑名字（章不含序号前缀），交给 {@link renameObject}。 */
async function renameObjectAsk(project: NovelProject, rel: string): Promise<string | undefined> {
  const kind = kindOfPath(project, rel).kind;
  const base = path.basename(rel);
  const chapter = kind === 'chapter' ? parseChapterFileName(base) : undefined;
  const current = chapter ? chapter.stem.trim() : base.replace(/\.md$/i, '');
  const what = chapter ? `第 ${chapter.order} 章` : kind === 'character' ? '角色卡' : kind === 'lore' ? '设定' : '叙事线';
  const input = await getHost().input({
    title: `重命名${what}`,
    prompt: chapter
      ? `正文与细纲一起改名，序号前缀会保留｜当前：${rel}`
      : kind === 'lore'
        ? `名字就是文件名；写「分类/名字」可以挪到已有的分类｜当前：${rel}`
        : `名字就是文件名｜当前：${rel}`,
    value: current,
    validate: (v) => (kind === 'lore' ? fileNameProblem(v.slice(v.lastIndexOf('/') + 1)) : fileNameProblem(v)),
  });
  if (input === undefined || input.trim() === current) {
    return undefined;
  }
  return renameObject(project, rel, input);
}

/**
 * 按 `features/rename.ts` 的规则改名并报结果：拒了说为什么；改成了说新路径，全书还有几处写着旧名字（不替换，
 * 指路全书替换）。返回新路径。
 */
async function renameObject(project: NovelProject, rel: string, newName: string): Promise<string | undefined> {
  const plan = await planRename(project, rel, newName);
  if (isRenameError(plan)) {
    log.warn(`重命名被拒：${plan.error}`, rel);
    getHost().toast(plan.error, 'error');
    return undefined;
  }
  let to: string;
  try {
    to = await applyRename(project, plan);
  } catch (err) {
    const why = describeWsError(err);
    log.warn(`重命名被拒：${why}`, `${plan.from} → ${plan.to}`);
    getHost().toast(why, 'error');
    return undefined;
  }
  log.info('已重命名', `${plan.from} → ${to}`);
  const uses = await nameUses(project, plan.oldName).catch(() => ({ hits: [], dropped: 0 }));
  const left = uses.hits.length + uses.dropped;
  getHost().toast(
    `已重命名为 ${to}` +
      (left > 0 ? `；全书还有${uses.dropped > 0 ? '至少 ' : ' '}${left} 处写着「${plan.oldName}」，没替换（要换用全书替换）` : '') +
      (plan.notes.length > 0 ? `；${plan.notes.join('；')}` : '')
  );
  return to;
}

/**
 * 网关的拒绝 → 工程页的一句人话。
 *
 * 逐字保留原来那几条文案：`已存在同名项：X` 是作者最常撞见的一条，
 * 换了措辞他会以为是另一个毛病。
 */
function describeWsError(err: unknown): string {
  if (err instanceof WsError) {
    return err.code === 'exists' ? `已存在同名项：${err.message.replace(/^已存在：/, '')}` : err.message;
  }
  return describeError(err);
}

// ---------------------------------------------------------------- 移动

/**
 * 把文件或文件夹移到同区的另一个目录下。
 * `targetDir` 缺省时弹目录选择（含该区根目录）。
 */
export async function moveEntry(
  project: NovelProject,
  relPath: string,
  targetDir?: string
): Promise<string | undefined> {
  const target = await resolveTarget(project, relPath);
  if (!target) {
    return undefined;
  }
  const { rel, info, isDir } = target;

  let destRel = targetDir === undefined ? undefined : resolveDirWithin(info, targetDir);
  if (targetDir !== undefined && destRel === undefined) {
    log.warn(`移动被拒：目标目录不在「${info.label}」区里`, `${rel} → ${targetDir}`);
    getHost().toast(`目标目录不在「${info.label}」区里：${targetDir}`, 'error');
    return undefined;
  }
  if (destRel === undefined) {
    destRel = await pickDestination(project, info, rel, isDir);
    if (destRel === undefined) {
      return undefined;
    }
  }

  const currentParent = path.posix.dirname(rel);
  if (destRel === currentParent) {
    getHost().toast('已经在这个目录里了。');
    return undefined;
  }
  // 目录不能移进自己的子孙里——那会把这棵子树从文件系统上摘下来。
  if (isDir && (destRel === rel || destRel.startsWith(`${rel}/`))) {
    log.warn(`移动被拒：不能把文件夹移进自己里面`, `${rel} → ${destRel}`);
    getHost().toast('不能把文件夹移动到它自己里面。', 'error');
    return undefined;
  }
  if (!(await exists(project.pathOf(destRel)))) {
    log.warn(`移动被拒：目标目录不存在 ${destRel}`);
    getHost().toast(`目标目录不存在：${destRel}`, 'error');
    return undefined;
  }

  const nextRel = `${destRel}/${path.basename(rel)}`;
  const nextAbs = project.pathOf(nextRel);
  if (await exists(nextAbs)) {
    log.warn(`移动被拒：目标目录里已有同名项 ${nextRel}`);
    getHost().toast(`目标目录里已有同名项：${nextRel}`, 'error');
    return undefined;
  }

  try {
    await new Workspace(project).move(rel, nextRel);
  } catch (err) {
    log.warn(`移动被拒：${describeWsError(err)}`, `${rel} → ${nextRel}`);
    getHost().toast(describeWsError(err), 'error');
    return undefined;
  }
  log.info(`已移动${isDir ? '文件夹' : ''}`, `${rel} → ${nextRel}`);
  getHost().toast(`已移动到 ${nextRel}`);
  return nextRel;
}

// 草稿跟随搬进了 `core/workspace/handlers/chapter.ts` 的 `carryDraft`：
// 章节改名/移动经网关走，伴生动作由 handler 做一次，不再在这里各做一份。

async function pickDestination(
  project: NovelProject,
  info: SectionInfo,
  rel: string,
  isDir: boolean
): Promise<string | undefined> {
  const folders = await project.listFolders(info.rootAbs);
  const candidates = [info.root, ...folders].filter(
    // 自己和自己的子孙都不能当落点。
    (dir) => !(isDir && (dir === rel || dir.startsWith(`${rel}/`)))
  );
  const currentParent = path.posix.dirname(rel);
  return getHost().pick(
    candidates.map((dir) => ({
      label: dir === info.root ? `${info.label}（根目录）` : dir.slice(info.root.length + 1),
      description: dir === currentParent ? '当前位置' : undefined,
      detail: dir,
      value: dir,
    })),
    `把「${path.basename(rel)}」移动到`
  );
}

// ---------------------------------------------------------------- 删除

/**
 * 删除文件或文件夹：搬进 `.novelwarden/.trash/`，不真删。
 * 目录连同里面的东西整体搬走，垃圾箱里保留原来的相对路径以便找回。
 */
export async function deleteEntry(project: NovelProject, relPath: string): Promise<boolean> {
  const target = await resolveTarget(project, relPath);
  if (!target) {
    return false;
  }
  const { rel, info, isDir } = target;

  const detail = isDir ? await describeFolder(project, rel) : undefined;
  // 草稿不跟着删——那是作者另写的东西，删正文不代表要连草稿一起丢。
  // 但得说一句，否则「删了这一章」之后草稿还在，下次看见会以为闹鬼。
  const draftNote = await describeDraft(project, rel, info.section);
  const pick = await getHost().confirm(`删除${isDir ? '文件夹' : ''}「${path.basename(rel)}」？`, ['删除'], {
    modal: true,
    detail: [detail, draftNote, '会移到 .novelwarden/.trash/，可手动找回。'].filter(Boolean).join('\n'),
  });
  if (pick !== '删除') {
    log.info(`用户取消了删除 ${rel}`);
    return false;
  }

  // 经网关删：搬进 `.trash/` 并保留原相对路径、章节还要 syncManifest，
  // 都在那一层。**草稿不跟着删**（第 10 条）——上面的确认框已经说过了。
  try {
    await new Workspace(project).remove(rel);
  } catch (err) {
    log.warn(`删除被拒：${describeWsError(err)}`, rel);
    getHost().toast(describeWsError(err), 'error');
    return false;
  }
  log.info(`已移到回收站：${rel}`, detail ?? '');
  getHost().toast(`已移到回收站：${rel}`);
  return true;
}

/** 有草稿时在确认框里说一声——它不会跟着删。 */
async function describeDraft(project: NovelProject, rel: string, section: Section): Promise<string | undefined> {
  if (section !== 'chapters') {
    return undefined;
  }
  const draft = project.draftRelPathFor(rel);
  if (!draft || !(await exists(project.pathOf(draft)))) {
    return undefined;
  }
  return `草稿 ${draft} 不会一起删除。`;
}

/** 删文件夹前先说清楚里面有多少东西——整棵子树一起没了不该是个意外。 */
async function describeFolder(project: NovelProject, rel: string): Promise<string> {
  const abs = project.pathOf(rel);
  let files = 0;
  let dirs = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8) {
      return;
    }
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        dirs++;
        await walk(path.join(dir, entry.name), depth + 1);
      } else {
        files++;
      }
    }
  };
  await walk(abs, 1);
  if (files === 0 && dirs === 0) {
    return '这个文件夹是空的。';
  }
  return `里面有 ${files} 个文件${dirs > 0 ? `、${dirs} 个子文件夹` : ''}，会一并移走。`;
}

// 垃圾箱落点的计算（trashPathFor）在数据层（`model/project.ts`），由 `core/workspace/` 重新导出：删除一律经网关、
// 会话删除也用它，「保留原相对路径、同名加序号」这条规则只该有一份。
export { trashPathFor };

// ---------------------------------------------------------------- 内部工具

interface ResolvedTarget {
  abs: string;
  rel: string;
  info: SectionInfo;
  isDir: boolean;
}

/** 解析操作对象：必须存在、必须在某个区里、且不能是区的根目录本身。 */
async function resolveTarget(project: NovelProject, relPath: string): Promise<ResolvedTarget | undefined> {
  const rel = normalizeRel(relPath);
  if (!rel) {
    log.warn(`操作被拒：路径不合法`, `原始输入 ${JSON.stringify(relPath)}`);
    getHost().toast('路径不合法。', 'error');
    return undefined;
  }
  const info = sectionOf(project, rel);
  if (!info) {
    log.warn(`操作被拒：${rel} 不在章节/角色/设定三个区里`);
    getHost().toast('只能操作章节、角色、设定目录里的内容。', 'error');
    return undefined;
  }
  if (rel === info.root) {
    log.warn(`操作被拒：${rel} 是「${info.label}」区的固定根目录`);
    getHost().toast(`「${info.label}」是工程的固定目录，不能重命名或删除。`, 'error');
    return undefined;
  }

  const abs = project.pathOf(rel);
  let isDir: boolean;
  try {
    isDir = (await fs.stat(abs)).isDirectory();
  } catch {
    log.warn(`操作被拒：找不到 ${rel}（可能刚被改名或删除）`);
    getHost().toast(`找不到：${rel}`, 'error');
    return undefined;
  }
  return { abs, rel, info, isDir };
}

/** 根范围解析：路径合法、不是固定目录、存在即可（不要求在三区内）。 */
async function resolveTargetInRoot(project: NovelProject, relPath: string): Promise<ResolvedTarget | undefined> {
  const rel = normalizeRel(relPath);
  if (!rel) {
    log.warn(`操作被拒：路径不合法`, `原始输入 ${JSON.stringify(relPath)}`);
    getHost().toast('路径不合法。', 'error');
    return undefined;
  }
  if (isProtectedPath(project, rel)) {
    log.warn(`操作被拒：${rel} 是工程的固定目录`);
    getHost().toast(`「${rel}」是工程的固定目录，不能改名或搬走。`, 'error');
    return undefined;
  }
  const abs = project.pathOf(rel);
  let isDir: boolean;
  try {
    isDir = (await fs.stat(abs)).isDirectory();
  } catch {
    log.warn(`操作被拒：找不到 ${rel}（可能刚被改名或删除）`);
    getHost().toast(`找不到：${rel}`, 'error');
    return undefined;
  }
  // 区外路径 info 为 undefined：下游用 `target.info?.section` 守卫。
  const info = sectionOf(project, rel);
  return { abs, rel, info: info as SectionInfo, isDir };
}

/** 把一个「目录相对路径」收敛到某个区内；不在区里返回 undefined。 */
function resolveDirWithin(info: SectionInfo, dirRel?: string): string | undefined {
  if (dirRel === undefined || dirRel.trim() === '') {
    return info.root;
  }
  const rel = normalizeRel(dirRel);
  if (!rel) {
    return undefined;
  }
  return rel === info.root || rel.startsWith(`${info.root}/`) ? rel : undefined;
}

export function validateName(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return '不能为空';
  }
  if (/[\\/]/.test(trimmed)) {
    return '名字里不能有斜杠';
  }
  if (trimmed === '.' || trimmed === '..') {
    return '这个名字不能用';
  }
  // sanitizeFileName 会把非法字符全删掉，只剩兜底名——那等于用户什么也没输入。
  if (/^[\\/:*?"<>|\s]+$/.test(trimmed)) {
    return '名字里的字符都不能用于文件名';
  }
  return undefined;
}
