import type { ChatController } from './index';
import {
  dirBaseName,
  initProjectFlow,
  newChapterFlow,
  newPlotFlow,
} from '../actions';
import { newFolder, Section, sectionOf, sectionRoots } from '../files/fileOps';
import {
  createCardForCast,
  createCardsForAllCast,
  updateAllCharacterCards,
  updateCharacterCard,
} from '../features/characterCard';
import { cleanCharacterAliases, mergeDuplicateCharacterCards } from '../features/characterMaintenance';
import { extractCharacters, newCharacter, newLore } from '../features/characters';
import { buildLoreEntries, expandLoreEntries, integrateLore, organizeLore } from '../features/lore';
import { recordLore } from '../features/loreRecord';
import { completeSettings, generatePlots, writeManuscripts } from '../features/pipelineBatch';
import { extractStyle } from '../features/style';
import { importManuscript } from '../features/importManuscript';
import { exportBookText } from '../features/exportBook';
import { deriveFromText } from '../features/derive';
import { explainChapterGap } from '../features/chapterGap';
import { learnFromReference } from '../features/reference';
import { generateThreads, markThreadEnded } from '../features/threads';
import { backfillThreads } from '../features/threadsBackfill';
import { backfillTimeline, refreshTimeline } from '../features/timelineBackfill';
import { editTimelineEntry, setTimelineStart } from '../features/timelineEdit';
import { chapterForSummary, rebuildGlobalSummary, syncSummaries } from '../features/summarize';
import { askFinalizeChapterTask, finalizeChapterTask } from '../features/finalize';
import { reviewCharacterState } from '../features/characterState';
import { getHost } from '../host';
import { scoped } from '../runtime/logger';
import { CharacterAction, ProjectAction } from '../protocol';
import { normalizeRange } from '../model/session';
import { CallChoice, normalizeCallChoice } from '../model/callChoice';
import { isWriteBatchMode } from '../model/pipeline';
import { PARAGRAPH_STYLE_LABEL, isParagraphStyle } from '../model/paragraphFormat';
import { selectPlot } from './chat';
import { openChapter } from './files';

const log = scoped('面板');

/** 工程页与角色卡动作。字段只给 controller/ 同包用。 */

/**
 * 工程页的按钮直调 core 流程，webview 不直接碰文件系统。
 * 插件的命令面板也复用同一批 core 流程，行为不会分叉。
 *
 * `relPath` 是动作的作用对象（如要总结哪一章）；`dir` 是「在某个文件夹上点＋」
 * 时的落点目录，从工具栏点则不带，落在区根目录。
 */
export async function projectAction(
  c: ChatController,
  action: ProjectAction,
  relPath?: string,
  dir?: string,
  batch: {
    range?: { from: number; to: number };
    call?: CallChoice;
    mode?: 'draft' | 'finalize';
    review?: boolean;
    name?: string;
    expandLore?: boolean;
    open?: boolean;
    hostPath?: string;
  } = {}
): Promise<void> {
  // refresh 每次切页/刷盘都来一趟，记了只会淹掉别的；其余动作都值得留痕。
  if (action !== 'refresh') {
    log.info(
      `工程页动作：${action}`,
      [relPath ? `对象 ${relPath}` : '', dir ? `落点 ${dir}` : ''].filter(Boolean).join('｜') || undefined
    );
  }
  switch (action) {
    case 'initProject':
      await initProjectFlow(c.project, dirBaseName(c.project));
      break;
    case 'refresh':
      break; // pushState 本身就是刷新
    case 'newPlot': {
      const rel = await newPlotFlow(c.project);
      if (rel) {
        // 建完**进入这一章**，落在哪一层由状态机决定（空细纲 → 待写细纲 →
        // 主按钮「写第 N 章细纲」）。走 selectPlot 而不是自己拼 target：
        // 只有后端知道那一章处于什么状态，这与点章名同一条路。
        await selectPlot(c, rel);
      }
      break;
    }
    case 'newChapter': {
      // 手工新建一个章节文件。**不进创作页**——建它多半是作者要往里粘一段
      // 现成的正文。工程页「章节」还空着时那颗「新建第 1 章」带 `open`：建完就打开，接着就能写。
      const rel = await newChapterFlow(c.project, dir);
      if (rel && batch.open) {
        await openChapter(c, rel);
      }
      break;
    }
    case 'newCharacter':
      await newCharacter(c.project, dir);
      break;
    case 'newLore':
      await newLore(c.project, dir, batch.name);
      break;
    case 'newFolder': {
      // 落点目录决定建到哪个区；没给就问用户。
      const section = dir ? sectionOf(c.project, dir)?.section : await pickSection(c);
      if (!section) {
        break;
      }
      await newFolder(c.project, section, dir);
      break;
    }
    case 'finalizeChapter':
    case 'askFinalizeChapter': {
      if (!relPath) {
        break;
      }
      // 传进来的可能是细纲路径（从流水线那一侧点的），也可能是章节路径
      // （从工程页那一行点的）。定稿读的是正文，所以统一解析成章节。
      // 定稿 = 照正文更新细纲（带连续性事实）+ 出场角色的当前状态 + 叙事线（features/finalize.ts）。
      const chapter = await chapterForSummary(c.project, relPath);
      if (!chapter) {
        log.warn(`找不到 ${relPath} 对应的章节，可能还没写正文或刚被改名`);
        getHost().toast('这一章还没有正文，无法同步。', 'error');
        break;
      }
      // 工程页章节右键先问这一次用哪个模型；其余入口用对话页选定的那个。
      const calls =
        action === 'askFinalizeChapter'
          ? await askFinalizeChapterTask(c.project, chapter)
          : await finalizeChapterTask(c.project, chapter);
      if (calls > 0) {
        c.notifyChapterFinalized(chapter.relPath);
      }
      break;
    }
    case 'syncSummaries':
      await syncSummaries(c.project);
      c.notifyChapterFinalized();
      break;
    case 'rebuildGlobalSummary':
      await rebuildGlobalSummary(c.project);
      break;
    case 'generatePlots':
      // 区间与「弹窗已经问过」（`call`：作者在弹窗上挑的模型与详细度）来自工程页的拆细纲弹窗（W5）；
      // 不带就是下一批 5 章，先问。`expandLore`：弹窗上「拆完展开本批新设定」（完善设定三期），拆完后端再问一次次数。
      await generatePlots(c.project, {
        range: normalizeRange(batch.range),
        call: normalizeCallChoice(batch.call),
        expandLore: batch.expandLore === true,
      });
      break;
    case 'completeSettings':
      await completeSettings(c.project);
      break;
    case 'writeManuscripts':
      // 区间、模式与「弹窗已经问过」（`call`）来自批量写章弹窗（W9）；不带就是下一可写章起 3 章、只写正文，先问。
      await writeManuscripts(c.project, {
        range: normalizeRange(batch.range),
        mode: isWriteBatchMode(batch.mode) ? batch.mode : 'draft',
        review: batch.review === true,
        call: normalizeCallChoice(batch.call),
      });
      break;
    case 'extractCharacters':
      await extractCharacters(c.project);
      break;
    case 'recordLore':
      await recordLore(c.project, relPath);
      break;
    case 'buildLore':
      await buildLoreEntries(c.project, batch.name ? [batch.name] : undefined);
      break;
    case 'integrateLore':
      await integrateLore(c.project, relPath ? [relPath] : undefined);
      break;
    case 'expandLoreAll':
      await expandLoreEntries(c.project);
      break;
    case 'organizeLore':
      await organizeLore(c.project);
      break;
    case 'extractStyle':
      await extractStyle(c.project);
      break;
    case 'generateThreads':
      await generateThreads(c.project);
      break;
    case 'backfillThreads':
      await backfillThreads(c.project);
      break;
    case 'backfillTimeline':
      await backfillTimeline(c.project);
      break;
    case 'refreshTimeline':
      // 区间来自时间线组：右键一章「重推这一章」「从这一章起重推」；标题旁「重推」不带（全部）。
      await refreshTimeline(c.project, normalizeRange(batch.range) ?? {});
      break;
    case 'editTimeline': {
      // 时间线组右键一章「改时间…」：章号放在 name 里（还没有正文的章也能改）。
      const no = Number(batch.name);
      if (Number.isInteger(no) && no > 0) {
        await editTimelineEntry(c.project, no);
      }
      break;
    }
    case 'setTimelineStart':
      // 时间线组第一行：点了改历法与起点；右键「填为起点」带倒推出来的那一天（name），直接填。
      await setTimelineStart(c.project, batch.name);
      break;
    case 'closeThread':
    case 'abandonThread':
      if (relPath) {
        await markThreadEnded(c.project, relPath, action === 'closeThread' ? '收束' : '放弃');
      }
      break;
    case 'importManuscript':
      // 欢迎页「导入写好的书」建好工程之后带着那本 txt 的绝对路径来（表单上看过切分结果，不再问）；工程页右键不带。
      await importManuscript(c.project, batch.hostPath ? { hostPath: batch.hostPath } : {});
      break;
    case 'exportBook':
      await exportBookText(c.project);
      break;
    case 'deriveFromText':
      await deriveFromText(c.project);
      break;
    case 'chapterGap':
      await explainChapterGap(c.project);
      break;
    case 'learnFromReference':
      await learnFromReference(c.project);
      break;
  }

  // 这些流程大多会改动磁盘，且不一定触发 watcher（比如刚初始化的空工程）。
  // pushState 会顺带刷新当前页签。
  await c.pushState();
}

/**
 * 内置编辑器「编辑 → 段落格式」：切换正文的分段格式。只改 `config.md` frontmatter 的
 * `paragraphStyle` 这一个键，正文一个字节不动（`Workspace.setParagraphStyle`）。
 * 还不是小说工程时不写——写一份 `config.md` 也不会让它变成工程，只会多出一个没人认的文件。
 */
export async function setParagraphStyle(c: ChatController, style: unknown): Promise<void> {
  if (!isParagraphStyle(style)) {
    log.warn(`认不出的分段格式：${String(style)}，忽略`);
    return;
  }
  if (!(await c.project.isInitialized())) {
    getHost().toast('还不是小说工程，先初始化工程再设段落格式。', 'error');
    return;
  }
  const rel = await c.workspace.setParagraphStyle(style);
  if (rel) {
    log.info(`段落格式改为「${PARAGRAPH_STYLE_LABEL[style]}」`, rel);
  }
  // 前端的勾与编辑器的回车都跟着 state / project 走。
  await c.pushState();
}

/**
 * 内置编辑器「编辑 → 排版遇句号/问号换行」：只改 `config.md` frontmatter 的 `breakOnPeriod` 这一行，
 * 正文一个字节不动（`Workspace.setBreakOnPeriod`）。
 */
export async function setBreakOnPeriod(c: ChatController, enabled: unknown): Promise<void> {
  if (typeof enabled !== 'boolean') {
    log.warn(`认不出的 breakOnPeriod 值：${String(enabled)}，忽略`);
    return;
  }
  if (!(await c.project.isInitialized())) {
    getHost().toast('还不是小说工程，先初始化工程再改排版设置。', 'error');
    return;
  }
  const rel = await c.workspace.setBreakOnPeriod(enabled);
  if (rel) {
    log.info(`排版遇句号/问号换行已${enabled ? '开启' : '关闭'}`, rel);
  }
  await c.pushState();
}

/** 工具栏上的「＋ 文件夹」没有落点，先问建到哪个区。 */
export async function pickSection(c: ChatController): Promise<Section | undefined> {
  return getHost().pick<Section>(
    sectionRoots(c.project).map((s) => ({ label: s.label, detail: `${s.root}/`, value: s.section })),
    '在哪个区新建文件夹？'
  );
}

/**
 * 角色卡动作。作用对象是**一个角色**（用名字标识），不是文件或章节，
 * 因此与 fileAction / projectAction 分开走。
 */
export async function characterAction(
  c: ChatController,
  action: CharacterAction,
  name: string,
  relPath?: string
): Promise<void> {
  log.info(`角色动作：${action} ${name}`, relPath);
  switch (action) {
    case 'updateCard':
    case 'rebuildCard':
      if (!relPath) {
        log.warn(`${action} 缺少角色卡路径，忽略`);
        break;
      }
      await updateCharacterCard(
        c.project,
        relPath,
        action === 'updateCard' ? 'incremental' : 'full'
      );
      break;
    case 'createCard':
      await createCardForCast(c.project, name);
      break;
    case 'createAllCards':
      await createCardsForAllCast(c.project);
      break;
    case 'updateAllCards':
      await updateAllCharacterCards(c.project, 'incremental');
      break;
    case 'rebuildAllCards':
      await updateAllCharacterCards(c.project, 'full');
      break;
    case 'cleanAliases':
      await cleanCharacterAliases(c.project);
      break;
    case 'mergeDuplicates':
      await mergeDuplicateCharacterCards(c.project);
      break;
    case 'reviewState':
      // 定稿时没覆盖的那一版（作者改过这张卡的当前状态，D15）：对比后决定用不用。
      if (relPath) {
        await reviewCharacterState(c.project, relPath);
      }
      break;
  }
  await c.pushState();
}
