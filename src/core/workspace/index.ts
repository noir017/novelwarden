/**
 * Workspace —— 工程的**唯一读写网关**。
 *
 * ## 为什么要有它
 *
 * 写盘从前散在六处（`model/project.ts`、`features/creation.ts` 的
 * `acceptArtifact`、`files/fileOps.ts`、`files/fileEditing.ts`、
 * `files/projectFiles.ts`、拆章），**每处各带一部分保护，谁也不认识谁**。
 * 既有落盘路径背着一批不变量，绕过任何一条都会安静地损坏工程：
 *
 * - 细纲文件名由「章号 + 标题」决定，改标题要清掉旧文件名
 * - 写细纲要记 `upstreamHash`、写正文要在细纲上记 `writtenFrom`，漏了新鲜度链就断
 * - 删除一律进 `.trash/`；同名目标一律报错退出
 *
 * 所以 `write` 不是「往这个路径写字节」，而是「按这个路径**应有的种类**写一份
 * 合法产物」——种类判定（`kind.ts`）、守卫（`guard.ts`）、渲染/记账/伴生
 * （`handlers/`）在这一层各做一次。
 *
 * ## 记账下沉
 *
 * `upstreamHash` 从前**只在采纳路径上记**。作者在内置编辑器里
 * 改一份细纲，指纹链就断了——那一章从此再也不挂 ⟳。下沉到写入路径本身之后，
 * **谁写都记**。
 *
 * ## 新代码不许绕过这里
 *
 * 不要在别处 `fs.writeFile`。八条守卫（见 `guard.ts`）只在这条路上做，
 * 绕过去等于给自己开一个后门，而后门在界面上看不出来。
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants as fsConstants, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { getHost } from '../host';
import { describeError, scoped } from '../runtime/logger';
import { decodeFileText } from '../model/importText';
import {
  countWords,
  exists,
  hash,
  isMissingFile,
  readText,
  readTextIfExists,
  sanitizeFileName,
} from '../model/fs';
import { Chapter, SummaryCast } from '../model/types';
import {
  removeSection,
  replaceSection,
  replaceSectionText,
  rewriteFrontmatter,
  setFrontmatterField,
  stringifyFrontmatter,
} from '../model/markdown';
import { ContinuityFact, renderContinuityFacts } from '../model/continuity';
import { LoreLine, PLOT_LORE_KEY, renderLoreLines } from '../model/loreFile';
import { NewThread, renderThreadFile, threadFileName } from '../model/threadFile';
import { setConfigBreakOnPeriod, setConfigParagraphStyle, setConfigStoryTime } from '../model/settingFile';
import type { ParagraphStyle } from '../model/paragraphFormat';
import { chapterFileName } from '../model/chapterFile';
import { NameCopyKind, scanNameCopies } from '../model/nameCopies';
import { isFallbackChapterTitle } from '../model/pipeline';
import { endsMidSentence } from '../model/manuscriptCheck';
import {
  NovelProject,
  WritableCharacterCard,
  WritableLoreEntry,
  renderCharacterCard,
  renderLoreEntry,
  trashPathFor,
} from '../model/project';
import {
  PLOT_SECTION_KEYS,
  PLOT_TIME_KEY,
  PlotSections,
  THREADS_PENDING_KEY,
  WritablePlot,
  parsePlotFile,
  parsePlotFileName,
  plotContentHash,
  plotFileName,
  renderPlotFile,
} from '../model/plotFile';
import { PLOT_THREADS_KEY } from '../model/plotThreads';
import {
  ArtifactKind,
  PathKind,
  kindOfPath,
  normalizeRel,
} from './kind';
import {
  MAX_EDITABLE_BYTES,
  WsConflictError,
  WsError,
  guardCopySource,
  guardCreate,
  guardLanding,
  guardMutate,
  guardRead,
  guardWrite,
  isInTrash,
  isInternalPath,
  resolveInRoot,
  reviewOverwrite,
} from './guard';
import { HandlerCtx, handlerFor } from './handlers';
import {
  hashTrashFile,
  isTrashInternalFile,
  recordTrashedPath,
  removeTrashMetaEntry,
} from './trash';
import { renderFinalizedPlot } from './handlers/plot';
import { copyOnDisk, renameOnDisk, unlinkOnDisk, writeOnDisk } from './disk';
import { moveHistory, snapshotBeforeWrite, snapshotNow } from './history';
import { keepSyncBaseBeforeWrite, storeSyncBase } from './syncBase';
import { moveAnnotations } from './annotationFiles';
import { noteMarks } from './journal';
import { ProgressMarks, sameMarks } from '../model/agentStep';
import { SearchOptions, SearchResult, search } from './search';

const log = scoped('工作区');

export interface WsEntry {
  name: string;
  rel: string;
  type: 'file' | 'dir';
  kind: ArtifactKind;
  /** 文本文件给字数，其余给字节数。 */
  words?: number;
  bytes: number;
}

export interface WsFile {
  rel: string;
  text: string;
  hash: string;
  bytes: number;
  kind: ArtifactKind;
  /** 按 offset/limit 截过。**必须说出来**（AGENTS 第 2 条：不静默截断）。 */
  truncated?: { from: number; total: number };
}

export type WriteInput = { text: string };

export interface WriteOptions {
  /** 缺省 `create`（同名报错）。 */
  mode?: 'create' | 'overwrite' | 'append';
  /**
   * 覆盖前是否审阅。缺省 true。
   *
   * **agent 路径不允许传 false**——「不静默覆盖」是产品承诺，不是偏好设置
   * （AGENTS 第 3 / 19 条）；外部 agent 那条路上这一问由宿主替作者答「采纳」并记下，改之前那一版由改动账存着（`journal.ts`）。留这个开关只给**已经有自己那道闸**的调用方：批量路径（它跳过已有
   * 产物，根本走不到覆盖）、内置编辑器（乐观锁）、`edit` 与 `setParagraphStyle`（改的就是作者点的那几个字）、
   * 候选稿写回（核准的就是这一版对着这一份原稿，两个指纹都验过，`features/candidate.ts`），
   * 以及功能层自己问过作者的覆盖（更新角色卡 / 提取角色的审阅采纳、批量更新时的「全部直接采纳」、整理名字副本
   * 的确认框）——同一件事不问第二次。传了 false 照样过守卫、照样存历史版本。
   */
  review?: boolean;
  /** 乐观锁基线。给了就比对，磁盘变过报冲突；换上去的前一刻还会再比一次（`guardLanding`）。 */
  baseHash?: string;
  /** 目标必须还在：改名、移走、删掉了报 `notFound`，不在原路径上重建。缺省是当新建处理。 */
  mustExist?: boolean;
  /** 换上去的前一刻再核一次调用方自己的条件，同步，抛出来就不写（候选稿写回新章：章号还没被别处占掉）。 */
  lastCheck?: () => void;
  /** 覆盖审阅框里显示的名字，如「第 12 章的细纲」。 */
  what?: string;
}

export interface WriteResult {
  rel: string;
  skipped?: boolean;
  message: string;
  /** 这次写入连带做了什么（记了哪个 hash、搬了哪个伴生目录）。进日志用。 */
  side?: string[];
  /** `write` 写完、记完账之后磁盘上的全文。接着还要改这一份的调用方拿它当基线，别拿自己交进来的那份。 */
  text?: string;
}

export interface TextEdit {
  old: string;
  new: string;
  /** 命中多处时是否全替换。缺省 false——不唯一就报错，不猜作者要改哪一处。 */
  all?: boolean;
}

export class Workspace {
  constructor(private readonly project: NovelProject) {}

  // ---------------------------------------------------------------- list

  /**
   * 列一个目录的直接子项（不递归）。缺省列工程根。
   *
   * **不抛**：越界、不存在、读不动都给空数组。这是常驻界面的取数路径，
   * 作者在别处删掉一个正展开的目录时整页不该跟着炸。
   */
  async list(relDir?: string): Promise<WsEntry[]> {
    const rel = (relDir ?? '').trim() === '' ? '' : normalizeRel(relDir!);
    if (rel === undefined) {
      return [];
    }
    const abs = rel === '' ? this.project.root : this.project.pathOf(rel);

    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return [];
    }

    const out: WsEntry[] = [];
    for (const dirent of dirents) {
      const childRel = rel === '' ? dirent.name : `${rel}/${dirent.name}`;
      if (isInternalPath(this.project, childRel)) {
        continue;
      }
      const childAbs = path.join(abs, dirent.name);
      let isDir = dirent.isDirectory();
      let bytes = 0;
      try {
        const stat = await fs.stat(childAbs);
        isDir = stat.isDirectory();
        bytes = stat.isFile() ? stat.size : 0;
      } catch {
        if (!isDir && !dirent.isFile()) {
          continue;
        }
      }
      const kind = kindOfPath(this.project, childRel).kind;
      out.push({
        name: dirent.name,
        rel: childRel,
        type: isDir ? 'dir' : 'file',
        kind: isDir ? 'other' : kind,
        // 大文件不为了报个字数去整份读盘——那是全量遍历时的几百次多余 I/O。
        words: !isDir && bytes <= MAX_EDITABLE_BYTES ? await wordsOf(childAbs) : undefined,
        bytes,
      });
    }
    out.sort((a, b) => (a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true })));
    return out;
  }

  // ---------------------------------------------------------------- read

  /**
   * 读一份文件。
   *
   * `offset` / `limit` 按**行**切。截过必须在 `truncated` 里说出来——
   * 三期的 agent 工具会把它转述给模型，模型不知道自己只看了一半的话，
   * 会拿着半份正文去下结论。
   */
  async read(rel: string, opts?: { offset?: number; limit?: number }): Promise<WsFile> {
    const abs = await guardRead(this.project, rel);
    const normalized = normalizeRel(rel)!;
    const full = decodeFileText(await fs.readFile(abs));
    const kind = kindOfPath(this.project, normalized).kind;

    const offset = Math.max(0, Math.trunc(opts?.offset ?? 0));
    const limit = opts?.limit === undefined ? undefined : Math.max(0, Math.trunc(opts.limit));
    if (offset === 0 && limit === undefined) {
      return {
        rel: normalized,
        text: full,
        hash: hash(full),
        bytes: Buffer.byteLength(full, 'utf8'),
        kind,
      };
    }

    const lines = full.split(/\r?\n/);
    const sliced = lines.slice(offset, limit === undefined ? undefined : offset + limit);
    const text = sliced.join('\n');
    const truncated = sliced.length < lines.length ? { from: offset, total: lines.length } : undefined;
    return {
      rel: normalized,
      text,
      // hash 恒是**整份文件**的 hash：它是乐观锁基线，按半份算就永远对不上。
      hash: hash(full),
      bytes: Buffer.byteLength(text, 'utf8'),
      kind,
      truncated,
    };
  }

  // ---------------------------------------------------------------- write

  /**
   * 写一份产物。
   *
   * 五步，顺序不能换：
   *
   * 1. `kindOfPath` 判种类 → 取 handler
   * 2. handler 定最终落点（场景的文件名由磁盘上那份的标题决定）
   * 3. `guardWrite` 过八条守卫（越界 / 回收站 / 大小 / 同名 / 乐观锁）
   * 4. 覆盖前审阅（`mode: 'overwrite'` 且目标已有不同内容时）；审阅期间别处又存过就拿最新的再审一次
   * 5. 落盘 → handler 记账与伴生
   */
  async write(rel: string, input: WriteInput, opts: WriteOptions = {}): Promise<WriteResult> {
    const mode = opts.mode ?? 'create';
    const normalized = normalizeRel(rel);
    if (normalized === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${rel}`);
    }

    const ctx = this.ctxOf(normalized);
    const handler = handlerFor(ctx.path.kind);
    const target = ctx.rel;

    let text = input.text;

    const guarded = await guardWrite(this.project, target, {
      mode,
      baseHash: opts.baseHash,
      text: mode === 'append' ? undefined : text,
    });
    if (opts.mustExist && !guarded.existed) {
      throw new WsError('notFound', `找不到：${target}`);
    }
    const check = (): void => {
      guardLanding(target, guarded, { mode, baseHash: opts.baseHash, mustExist: opts.mustExist });
      opts.lastCheck?.();
    };

    const land = async (final: string): Promise<void> => {
      if (guarded.existed) {
        // 覆盖（含追加）之前先把磁盘上的旧内容存一版（history.ts：只管创作产物、有节流）。绝不抛——存不下也照常写盘。
        await snapshotBeforeWrite(this.project, target, final);
        // 盖掉的是一章同步那一版的正文、还没有同步基线：先存一份，之后才认得出微改（syncBase.ts）。
        if (ctx.path.kind === 'chapter' && guarded.current !== undefined) {
          await keepSyncBaseBeforeWrite(this.project, target, guarded.current);
        }
      }
      await writeOnDisk(this.project, guarded.abs, final, { mkdir: true, check });
      this.project.invalidate();
    };

    // 步骤 4：覆盖前审阅。**append 不走这一条**——追加不覆盖任何东西。
    // 独立版的合并视图可能交回作者挑过的那一份：写它，记账与伴生照常跑在最终文本上。
    if (mode === 'overwrite' && guarded.existed && opts.review !== false) {
      const reviewed = await this.landReviewed(opts.what ?? target, target, guarded, text, land);
      if (reviewed === undefined) {
        return { rel: target, skipped: true, message: `没有改动 ${target}。` };
      }
      text = reviewed;
    } else {
      text = mode === 'append' ? appendText(guarded, text, ctx.path.kind) : text;
      await land(text);
    }
    const final = text;

    const booked = await handler.after?.(ctx, final);
    const side = booked?.side ?? [];
    if (side.length > 0) {
      log.debug(`写入 ${target} 时连带`, side.join('｜'));
    }
    return { rel: target, message: `已写入 ${target}`, side, text: booked?.text ?? final };
  }

  /**
   * 审阅并写下去，返回写下去的那一份；作者没点头是 undefined，文件不动。
   *
   * 作者手改过的字这时只在内存里，写不进去就抛的话跟着就没了：说清原因，拿它再问一次——处理好了再点就是；宿主那边
   * 也等有了着落才清它自己留的底（`Host.reviewReplace` 的 `opts.landed`）。没有手改的照旧抛给调用方。
   */
  private async landReviewed(
    what: string,
    target: string,
    guarded: { abs: string; current?: string },
    text: string,
    land: (final: string) => Promise<void>
  ): Promise<string | undefined> {
    let settle!: (kept: boolean) => void;
    const landed = new Promise<boolean>((resolve) => (settle = resolve));
    let handEdited = false;
    try {
      for (;;) {
        const review = await reviewOverwrite(what, target, guarded.current ?? '', text, landed);
        if (!review.ok) {
          settle(!!review.discarded);
          return undefined;
        }
        handEdited ||= review.text !== undefined;
        text = review.text ?? text;
        try {
          // 对比可能开了几分钟（断线、去忙别的）：这期间别处存过，作者点头时看的就不是现在这一份，拿最新的再比一次（第 3 条）。
          const now = await readTextIfExists(guarded.abs);
          if (now !== undefined && now !== guarded.current) {
            guarded.current = now;
            getHost().toast(`「${what}」在对比的时候又被改过，请照最新的再对比一次。`);
            continue;
          }
          await land(text);
          settle(true);
          return text;
        } catch (err) {
          // 跟盘上一样的不用保（再问也不会弹出来，会一直转下去）。
          if (!handEdited || text.trim() === (guarded.current ?? '').trim()) {
            throw err;
          }
          log.error(`手改过的「${what}」没写进去，再问一次`, describeError(err));
          getHost().toast(`「${what}」没写进去：${describeError(err)}。你改好的字都在，处理好之后再点一次「写入」。`, 'error');
        }
      }
    } finally {
      settle(false);
    }
  }

  /** 把 `text` 写到 `rel`、记完账之后，磁盘上那一份的全文（细纲会多一笔梗概指纹）。只算不写。 */
  bookedText(rel: string, text: string): string {
    const ctx = this.ctxOf(rel);
    return handlerFor(ctx.path.kind).booked?.(ctx, text) ?? text;
  }

  // ---------------------------------------------------------------- edit

  /**
   * 定点替换。
   *
   * **要么全成要么全不成**：多条编辑里有一条对不上就整批不落盘。半截状态
   * （前两条改了、第三条没改）比报错难收拾得多——作者看不出改到哪了。
   *
   * `old` 命中多处且没给 `all` 时报错，不猜他要改哪一处。
   */
  async edit(rel: string, edits: TextEdit[]): Promise<WriteResult> {
    const current = await readText(await guardRead(this.project, rel));
    const normalized = normalizeRel(rel)!;
    const { text, replaced } = applyTextEdits(current, edits, normalized);

    // 走 write 而不是直接落盘：记账与伴生对 edit 一样要做（作者在编辑器里
    // 改一份细纲，指纹链现在会断——这一期修的正是它）。
    // review: false 是安全的：edit 本来就是「在这份内容上改几个字」，
    // 拿它和自己 diff 一遍没有意义。
    const r = await this.write(normalized, { text }, { mode: 'overwrite', review: false });
    return { ...r, message: `已替换 ${replaced} 处：${normalized}` };
  }

  // ---------------------------------------------------------------- move

  /**
   * 改名/移动。**目标已存在一律拒绝**（第 3 条：不静默覆盖）。
   *
   * 伴生搬迁交给 handler：章节带走草稿与细纲（两样都镜像正文的路径，正文一搬就得跟着走）。
   * 历史版本也跟着走（`history.ts` 的 `moveHistory`）：搬的这一份（或整个目录）的快照目录挪到新路径下，伴生的草稿、
   * 细纲各自的快照由 handler 那边跟着挪。搬快照失败只记 warn，不挡搬家。
   */
  async move(from: string, to: string): Promise<WriteResult> {
    const { fromAbs, fromRel, toRel } = await this.guardMove(from, to);

    const ctx = this.ctxOf(fromRel);
    // 目录不进种类表（`chapters/第一卷` 没有数字前缀），但草稿镜像跟着**整棵
    // 子树**走——移动 `chapters/卷一/` 时 `drafts/卷一/` 得跟着。所以落在
    // 章节根之下的目录也按章节处理。
    const handler = handlerFor(
      ctx.path.kind === 'other' && this.project.draftRelPathFor(fromRel) ? 'chapter' : ctx.path.kind
    );

    await renameOnDisk(this.project, fromAbs, this.project.pathOf(toRel));
    this.project.invalidate();

    // 主文件已经搬过去了：快照先跟上（绝不抛），伴生那一步出了错也不会把它们落在旧路径下。
    const history = await moveHistory(this.project, fromRel, toRel);
    const notes = await moveAnnotations(this.project, fromRel, toRel);
    const side = [...history, ...notes, ...(handler.companions ? await handler.companions(ctx, fromRel, toRel) : [])];
    if (side.length > 0) {
      log.info(`${fromRel} → ${toRel} 时连带`, side.join('｜'));
    }
    return { rel: toRel, message: `已移动到 ${toRel}`, side };
  }

  /**
   * 搬家之前的预检，**只读、不碰磁盘上的任何东西**：与 {@link move} 同一套守卫——来源在、不是固定目录 / 内部文件 /
   * 回收站里的东西；落点在工程内、不在回收站、没有同名。能搬就正常返回，搬不成抛 `WsError`（与 `move` 抛的同一种）。
   *
   * `plot: true` 再多查一样：这是一章正文，它镜像的细纲在、新路径镜像的位置上却已经有东西。`move` 遇到这种情况照样搬
   * 正文，细纲留在原处、说一句（第 7 条：目标已有就不动）；但**改名**（工程页的重命名、MCP 的 `rename`）要把它当成搬不成——
   * 章名就是文件名，正文改了名、细纲却留在旧名字上，这一章就没有细纲了，还多出一份孤儿细纲（第 3 条：要么都改，要么都不动）。
   *
   * 预检过了不等于一定搬得成（预检与搬家之间别处可能刚建了同名文件）：调用方仍要接住 `move` 的失败。
   */
  async checkMove(from: string, to: string, opts: { plot?: boolean } = {}): Promise<void> {
    const { fromRel, toRel } = await this.guardMove(from, to);
    if (!opts.plot || this.ctxOf(fromRel).path.kind !== 'chapter') {
      return;
    }
    const mine = this.project.plotMirrorOf(fromRel);
    const next = this.project.plotMirrorOf(toRel);
    if (!mine || !next || mine === next) {
      return;
    }
    if ((await exists(this.project.pathOf(mine))) && (await exists(this.project.pathOf(next)))) {
      throw new WsError('exists', `已存在：${next}（新名字对应的细纲位置上已经有一份，这一章的细纲 ${mine} 跟不过去）`);
    }
  }

  /**
   * `move` 与 `checkMove` 共用的守卫。来源过「改名 / 删除」那一套（固定目录、内部文件、回收站、存在），落点过写入那一套：
   * 把一份细纲搬成 `.novelwarden/plots` 本身，或者搬进回收站装作删掉，都不该放行；同名一律拒绝（第 3 条）。
   */
  private async guardMove(from: string, to: string): Promise<{ fromAbs: string; fromRel: string; toRel: string }> {
    const fromAbs = await guardMutate(this.project, from);
    const fromRel = normalizeRel(from)!;
    const toRel = normalizeRel(to);
    if (toRel === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${to}`);
    }
    await guardWrite(this.project, toRel, { mode: 'create' });
    return { fromAbs, fromRel, toRel };
  }

  // ---------------------------------------------------------------- remove

  /**
   * 删除：**搬进 `.novelwarden/.trash/` 并保留原相对路径**，不真删
   * （AGENTS 第 6 条）。同名冲突时加序号，不覆盖之前删掉的东西。
   */
  async remove(rel: string): Promise<WriteResult> {
    const abs = await guardMutate(this.project, rel);
    const normalized = normalizeRel(rel)!;
    const dest = await trashPathFor(this.project, normalized);
    await renameOnDisk(this.project, abs, dest);
    await recordTrashedPath(this.project, normalized, dest);
    this.project.invalidate();

    log.info(`已移到回收站：${normalized}`, `落点 ${this.project.relPath(dest)}`);
    return { rel: normalized, message: `已移到回收站：${normalized}` };
  }

  /**
   * 从回收站恢复单份文件到原路径：只经网关写盘（第 7 条），**绝不覆盖已有目标**（第 3 条）。
   *
   * 1. 校验来源必须在 `.trash/` 内、存在且为普通文件（非符号链接、非回收站自身元数据）。
   * 2. 若调用方传入 `expectedContentHash`，落盘前复核原件字节指纹，防止预览与执行之间副本被替换。
   * 3. 校验落点经 `guardCreate`（工程根内、非内部/回收站/历史目录、目标不存在）。
   * 4. 先经 `copyOnDisk(..., COPYFILE_EXCL)` 字节原样落盘（内核级防竞态覆盖）：若此步失败，回收站原件完好保留可重试。
   * 5. 落盘成功后再经 `unlinkOnDisk` 移出回收站原件并清理对应元数据；若移出偶发失败则保留原件与元数据并记录警告。
   */
  async restoreFromTrash(
    trashRel: string,
    targetRel: string,
    opts?: { expectedContentHash?: string }
  ): Promise<WriteResult> {
    const fromRel = normalizeRel(trashRel);
    if (fromRel === undefined || !isInTrash(this.project, fromRel) || isTrashInternalFile(fromRel)) {
      throw new WsError('inTrash', `来源不在回收站内：${trashRel}`);
    }
    const fromAbs = resolveInRoot(this.project.root, fromRel);
    let stat: import('node:fs').Stats;
    try {
      stat = await fs.lstat(fromAbs);
    } catch {
      throw new WsError('notFound', `回收站中找不到：${fromRel}`);
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new WsError('notFile', `不是可恢复的普通文件：${fromRel}`);
    }
    if (opts?.expectedContentHash) {
      const actualHash = await hashTrashFile(fromAbs);
      if (actualHash !== opts.expectedContentHash) {
        throw new WsError('conflict', '回收站副本内容已变化，请重新预览后再恢复。');
      }
    }

    const toRel = normalizeRel(targetRel);
    if (toRel === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${targetRel}`);
    }
    const toAbs = await guardCreate(this.project, toRel);
    await fs.mkdir(path.dirname(toAbs), { recursive: true });
    try {
      await copyOnDisk(this.project, fromAbs, toAbs, fsConstants.COPYFILE_EXCL);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        throw new WsError('exists', `已存在：${toRel}`);
      }
      throw err;
    }
    let unlinked = false;
    try {
      await unlinkOnDisk(this.project, fromAbs);
      unlinked = true;
    } catch (err) {
      log.warn(`已恢复到 ${toRel}，但清理回收站副本失败（原件保留）`, describeError(err));
    }
    if (unlinked) {
      await removeTrashMetaEntry(this.project, fromRel);
    }
    this.project.invalidate();
    log.info(`已从回收站恢复：${toRel}`, `来源 ${fromRel}`);
    return { rel: toRel, message: `已从回收站恢复：${toRel}` };
  }

  // ---------------------------------------------------------------- copy

  /**
   * 复制一份文件或一整个目录（文件页的「复制 → 粘贴」）。**目标已有就拒绝**：不加序号、不覆盖（第 3 条）。
   *
   * 守卫两头都过：
   *
   * - **来源**（`guardCopySource`）：在工程内、存在、不是固定目录、不是内部文件（会话、工程库）、不是符号链接。
   *   回收站与历史版本里的东西**复制得出来**——复制只读来源，读得到就复制得出来，原件一个字节不动。
   * - **落点**（`guardCreate`）：在工程内、不在回收站 / 会话目录 / 历史版本里、没有同名；目录不能复制进它自己里面。
   *   复制目录时先把整棵树列出来、**逐个文件**过一遍，全过了才动手，守卫拦下一份就整个不复制。
   *
   * 字节原样拷贝（`COPYFILE_EXCL`：竞态里也绝不盖掉别处刚建的文件）：GBK 的章节、图片都不转码。没有大小上限——与 `move`
   * 一样，复制不把内容读进编辑器或模型。目录里的符号链接不跟进去，跳过并在 `side` 里说出来（链到工程外的东西不该被抄进来）。
   *
   * 拷完按**副本**的种类补账（handler 的 `afterCopy`）：细纲副本去掉定稿那一侧的指纹（`handlers/plot.ts`，第 18 条）。
   * **没有伴生**：复制一章不带草稿、也不带细纲——副本是
   * 一章新的（第 8 条：细纲按路径认，旧细纲不冒认），草稿是作者对原章的笔记，跟着复制会变成两份各自漂移的东西。
   * 没覆盖任何东西，所以不存历史版本；原件的历史也不抄过去。
   */
  async copy(from: string, to: string): Promise<WriteResult> {
    const source = await guardCopySource(this.project, from);
    const toRel = normalizeRel(to);
    if (toRel === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${to}`);
    }
    if (source.isDir && toRel.startsWith(`${source.rel}/`)) {
      throw new WsError('intoSelf', `不能把「${source.rel}」复制进它自己里面：${toRel}`);
    }
    await guardCreate(this.project, toRel);

    const plan = source.isDir
      ? await copyPlanOf(this.project, source.rel, toRel)
      : { dirs: [], files: [{ from: source.rel, to: toRel }], skipped: [] };
    for (const rel of [...plan.dirs, ...plan.files.map((f) => f.to)]) {
      await guardCreate(this.project, rel);
    }

    if (!source.isDir) {
      await fs.mkdir(path.dirname(this.project.pathOf(toRel)), { recursive: true });
    }
    for (const dir of plan.dirs) {
      await fs.mkdir(this.project.pathOf(dir), { recursive: true });
    }
    for (const file of plan.files) {
      await copyOnDisk(this.project, this.project.pathOf(file.from), this.project.pathOf(file.to), fsConstants.COPYFILE_EXCL);
    }
    this.project.invalidate();

    const side = plan.skipped.map((rel) => `${rel} 是符号链接，没复制`);
    for (const file of plan.files) {
      const ctx = this.ctxOf(file.to);
      const handler = handlerFor(ctx.path.kind);
      if (handler.afterCopy) {
        side.push(...(await handler.afterCopy(ctx, file.from)));
      }
    }
    // 与 move 同一个口径：有连带的事才记一条（去掉了哪份细纲的指纹、跳过了哪个链接）。
    if (side.length > 0) {
      log.info(`${source.rel} → ${toRel} 复制时连带`, side.join('｜'));
    }
    return { rel: toRel, message: `已复制到 ${toRel}`, side };
  }

  // ---------------------------------------------------------------- mkdir

  /**
   * 建一个目录，可以一次建几层（`宗门/正道`）。工程页 / 文件页的「新建文件夹」走它。
   *
   * 守卫与复制的落点同一套（`guardCreate`）：在工程内、不在回收站 / 会话目录 / 历史版本里；落点上已经有东西（目录或文件）
   * 报 `exists`、什么都不动（第 3 条）。只建目录，不写任何文件，所以没有种类、没有记账。
   */
  async mkdir(rel: string): Promise<WriteResult> {
    const abs = await guardCreate(this.project, rel);
    const normalized = normalizeRel(rel)!;
    await fs.mkdir(abs, { recursive: true });
    this.project.invalidate();
    return { rel: normalized, message: `已新建文件夹 ${normalized}` };
  }

  // ---------------------------------------------------------------- restoreBytes

  /**
   * 把一份文件写回成存档点里的那一份（`features/checkpoint.ts` 的退回），**字节原样**。
   *
   * 与 `write` 不同的地方都是有意的：
   *
   * - **不跑 handler**（不渲染、不定落点、不记账）：退回要的是当时那一份一个字节不差——细纲 frontmatter 里的
   *   `upstreamHash` / `writtenFrom` / `sourceHash` 一起回到当时，不按大纲此刻的指纹重记（第 18 条：整本退回之后
   *   就是当时那条链）。
   * - **不弹覆盖审阅**：面板上点了两下「退回」就是那一问（第 3 条），乐观锁挡住这期间别处的改动。
   *
   * 守卫照过：越界、写不进去的三处（内部文件 / 回收站 / 历史版本）、大小上限、乐观锁——`absent: true` 表示作者看到时
   * 磁盘上没有这一份，这期间又被建出来就报 `exists`；给了 `baseHash` 就比对，磁盘变过报冲突。覆盖之前照样给旧内容存
   * 一版历史（跳过节流：退回是一次大改，被盖掉的那一份得在「历史」面板里找得到）。父目录不在就补齐（存档点之后整个
   * 卷目录被删了）。
   */
  async restoreBytes(rel: string, bytes: Buffer, opts: { baseHash?: string; absent?: boolean } = {}): Promise<WriteResult> {
    const normalized = normalizeRel(rel);
    if (normalized === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${rel}`);
    }
    if (bytes.length > MAX_EDITABLE_BYTES) {
      throw new WsError('tooLarge', `内容超过大小上限，未写入：${normalized}`);
    }
    const guarded = await guardWrite(this.project, normalized, {
      mode: opts.absent ? 'create' : 'overwrite',
      baseHash: opts.baseHash,
    });
    if (guarded.existed) {
      await snapshotNow(this.project, normalized);
    }
    await writeOnDisk(this.project, guarded.abs, bytes, { mkdir: true });
    this.project.invalidate();
    return { rel: normalized, message: `已退回 ${normalized}` };
  }

  /**
   * 删掉一份对象文件里与文件名一致的名字副本（`model/nameCopies.ts`）：旧版本在 frontmatter 里另记的 `name` / `title` / `no`、
   * 开头的标题行。只删与文件名一致的（删了不丢东西），对不上的一份不动。返回删没删。
   *
   * 细纲要跟着改名挪走之前调（照细纲新写一章、新建章节配上排好的细纲）：挪过去之后，与旧名字一致的副本就成了对不上的旧名字。
   * 原样写回、不跑 handler（同 {@link restoreBytes}）：细纲的指纹链一个字节不动；乐观锁带着读到时的指纹。
   */
  async dropNameCopies(rel: string, kind: NameCopyKind): Promise<boolean> {
    const normalized = normalizeRel(rel);
    if (normalized === undefined) {
      return false;
    }
    const text = await readTextIfExists(this.project.pathOf(normalized)).catch(() => undefined);
    if (text === undefined) {
      return false;
    }
    const base = path.posix.basename(normalized);
    const parsed = kind === 'plot' ? parsePlotFileName(base) : undefined;
    const id = kind === 'plot' ? { name: parsed?.stem ?? '', no: parsed?.no } : { name: base.replace(/\.md$/i, '') };
    const { stripped } = scanNameCopies(kind, text, id);
    if (stripped === undefined) {
      return false;
    }
    await this.restoreBytes(normalized, Buffer.from(stripped, 'utf8'), { baseHash: hash(text) });
    return true;
  }

  /**
   * 把一次搬家退回去（撤销外部 agent 的改名，`features/agentUndo.ts`）：`rel` 搬回 `back`，历史版本与批注跟着搬回。
   *
   * 与 {@link move} 不同：**不带伴生**——章节改名时跟着搬的细纲、草稿在改动账上各有一条，各自退回，这里只管这一份，
   * 不然先退正文时把细纲带回去，轮到细纲那一条就成了「已经不在了」。守卫同 `move`（来源能动、落点能建、同名不覆盖），
   * 另带乐观锁：`baseHash` 给了就比对，这期间被改过报冲突、不搬。
   */
  async restoreMove(rel: string, back: string, opts: { baseHash?: string } = {}): Promise<WriteResult> {
    const { fromAbs, fromRel, toRel } = await this.guardMove(rel, back);
    if (opts.baseHash !== undefined) {
      const now = await readTextIfExists(fromAbs).catch(() => undefined);
      if (now === undefined || hash(now) !== opts.baseHash) {
        throw new WsConflictError(now ?? '', now === undefined ? '' : hash(now));
      }
    }
    await renameOnDisk(this.project, fromAbs, this.project.pathOf(toRel));
    this.project.invalidate();
    await moveHistory(this.project, fromRel, toRel);
    await moveAnnotations(this.project, fromRel, toRel);
    return { rel: toRel, message: `已改回 ${toRel}` };
  }

  // ---------------------------------------------------------------- search

  /**
   * 全文检索。**零模型调用的朴素扫描**，实现在 `search.ts`。
   *
   * 跳过 `.trash/` 与二进制、单文件读入有上限、超上限的条数在 `dropped` 里
   * 报出来、默认按章号排序——作者问「他前面说过吗」，时间线顺序才有意义。
   */
  async search(pattern: string, opts?: SearchOptions): Promise<SearchResult> {
    return search(this.project, pattern, opts);
  }

  // ---------------------------------------------------------------- 领域写入器
  //
  // 上面那几个方法收的是**路径**。下面这几个收的是**领域对象**（一份细纲、
  // 一章正文），因为它们的落点由内容决定：细纲的文件名是「章号 + 标题」，
  // 改标题就是改文件名。调用方手里只有对象，让它自己去拼路径等于把命名规则
  // 复制一份出去。
  //
  // 它们仍然经同一套 handler 记账与伴生，只是路径由这一层算出来。

  /**
   * 写一章的细纲，返回工作区相对路径。
   *
   * 落点（细纲镜像正文的相对路径，见 model/project.ts 的 `plotPathForChapter`）：
   *
   * - **这一章已经有正文**：正文的镜像。文件名跟着正文走，改标题只改 frontmatter 里那个标题。
   * - **还没有正文、已有细纲**：留在那一份所在的子目录，文件名按「章号 + 标题」重拼——改标题会改
   *   文件名，改章号也会。
   * - **都没有**：`at`（调用方给的落点，如主按钮的占位路径 `summaries/第二卷/003.md`）所在的子目录；
   *   没给就跟上一章放在一起（`plotPathForNewChapter`）。
   *
   * 旧文件必须删掉，否则 `007-入宗.md` 与 `007-入宗风波.md` 并存会变成同一章的两份细纲。
   * 「旧文件是哪一份」有两种问法：
   *
   * - **改标题**（章号没变）：按 `plot.no` 就找得到，这是绝大多数调用。
   * - **改章号**：新号上根本没有旧文件，必须由调用方把原路径经 `fromRelPath`
   *   传进来。不传的话旧文件会留在原地成为孤儿。
   *
   * **`upstreamHash` 以调用方给的为准**，不在这里补：手工新建的细纲传的就是空串，
   * 它才永远不会挂 ⟳。
   *
   * @param fromRelPath 改章号时传原细纲路径；改标题或新建时不必传。
   * @param at 新建时调用方想要的落点（只取它的子目录）；不是细纲路径就不认。
   */
  async writePlot(plot: WritablePlot, fromRelPath?: string, at?: string): Promise<string> {
    // 换号时新号上是空的，只有调用方知道原来那份在哪。
    const previous = fromRelPath
      ? await this.project.readPlot(fromRelPath)
      : await this.project.getPlot(plot.no);
    const rel = await this.plotRelPathOf(plot, previous?.relPath, at);
    // 落点上已经有一份**别的**细纲（不是这一章要替换的那份）：不静默盖掉它（第 3 条）。
    // 手改文件名撞了号、或两章起了同一个标题都会走到这里。
    if (rel !== previous?.relPath && (await readTextIfExists(this.project.pathOf(rel)).catch(() => undefined)) !== undefined) {
      throw new WsError('exists', `已经有一份细纲叫 ${rel}，没有覆盖它。`);
    }

    const text = renderPlotFile(plot);
    if (previous) {
      // 换掉的是这一章原来那份（改标题、改章号时它在旧路径上），旧内容先存一版。
      await snapshotBeforeWrite(this.project, previous.relPath, text);
    }
    await writeOnDisk(this.project, this.project.pathOf(rel), text, { mkdir: true });

    if (previous && previous.relPath !== rel) {
      await unlinkOnDisk(this.project, this.project.pathOf(previous.relPath)).catch(() => undefined);
      // 改标题（还没有正文）、改章号都换了文件名：这一份的快照（连同刚存的那一版）跟着搬到新路径下，绝不抛。
      await moveHistory(this.project, previous.relPath, rel);
      await moveAnnotations(this.project, previous.relPath, rel);
    }
    // 细纲列表有缓存，写完不失效的话下一次读到的还是写之前那份——新建的章
    // 不出现在工程页上，改过标题的章还挂着旧名字。
    this.project.invalidate();
    return rel;
  }

  /** {@link writePlot} 的落点。规则见那里。 */
  private async plotRelPathOf(plot: WritablePlot, previousRel?: string, at?: string): Promise<string> {
    const chapter = await this.project.getChapter(plot.no);
    if (chapter) {
      return this.project.plotPathForChapter(chapter.relPath);
    }
    const anchor = previousRel ?? (at && kindOfPath(this.project, at).kind === 'plot' ? normalizeRel(at) : undefined);
    const dir = anchor
      ? path.posix.dirname(anchor)
      : this.project.relPath(path.join(this.project.plotsDir, await this.project.subdirForNewChapter(plot.no)));
    return `${dir}/${plotFileName(plot.no, safeStem(plot.title))}`;
  }

  /**
   * 删一章的细纲：搬进 `.trash/`，不真删（AGENTS 第 6 条）。返回是否确实删掉了。
   *
   * **不碰 `chapters/`**：那是已经写出来的正文。删掉细纲只是放弃这一章的规划稿
   * （定稿过的话连同档案），不该顺手把正文一起带走。
   *
   * 落点与 `remove`、`finalizePlot` 同一套（`trashPathFor`：保留原相对路径，同名加序号）——定稿时
   * 复制进回收站的那一版旧计划，不能被这一次删除盖掉。
   *
   * 这一章在叙事线上的计划写在细纲自己的「叙事线」一节里（2026-12-02），跟着细纲一起进回收站，不用另删。
   */
  async deletePlot(plotRelPath: string): Promise<boolean> {
    const plot = await this.project.readPlot(plotRelPath);
    if (!plot) {
      return false;
    }
    const normalized = normalizeRel(plotRelPath) ?? plotRelPath;
    const dest = await trashPathFor(this.project, normalized);
    await renameOnDisk(this.project, this.project.pathOf(normalized), dest);
    await recordTrashedPath(this.project, normalized, dest);
    this.project.invalidate();
    return true;
  }

  /**
   * 在细纲上记下「正文据以写成的细纲指纹」（`writtenFrom`）。正文落盘那一步调它。
   *
   * 为什么记在细纲这一侧：章节是作者的文件，可以是 `.txt`、没有 frontmatter
   * （第 9 条），这条链只能从细纲指过去（见 model/plotFile.ts 的文件头）。
   * `rewriteFrontmatter` 只改 `---` 之间那一段，正文一个字节不动；细纲没有
   * frontmatter（作者手写的）就不补——那份细纲不在这条链上。
   *
   * 返回是否确实记上了。
   */
  async recordWrittenFrom(plotRelPath: string, plotHash: string): Promise<boolean> {
    const abs = this.project.pathOf(plotRelPath);
    const raw = await readTextIfExists(abs).catch(() => undefined);
    if (raw === undefined || !plotHash) {
      return false;
    }
    const next = rewriteFrontmatter(raw, { writtenFrom: plotHash });
    if (next === undefined || next === raw) {
      return next !== undefined;
    }
    await writeOnDisk(this.project, abs, next);
    this.project.invalidate();
    return true;
  }

  /**
   * 全书替换收尾时给细纲的指纹链补账（`features/bookReplace.ts`，第 18 条）：只改 frontmatter 里给出的那几个
   * 指纹键——`upstreamHash` / `writtenFrom` / `sourceHash`，值为 undefined 就是删掉这个键——正文一个字节不动。
   * 与 {@link recordWrittenFrom} 同一种写法：只改 `---` 之间那一段、不存历史版本（不吞任何内容）、没有 frontmatter
   * 的手写细纲不补。不是细纲路径就不动。返回是否改了。
   */
  async restampPlotChain(
    plotRelPath: string,
    patch: { upstreamHash?: string; writtenFrom?: string; sourceHash?: string }
  ): Promise<boolean> {
    const rel = normalizeRel(plotRelPath);
    if (rel === undefined || kindOfPath(this.project, rel).kind !== 'plot') {
      return false;
    }
    const allowed: Record<string, string | undefined> = {};
    for (const key of ['upstreamHash', 'writtenFrom', 'sourceHash'] as const) {
      if (key in patch) {
        allowed[key] = patch[key] || undefined;
      }
    }
    const abs = this.project.pathOf(rel);
    const raw = await readTextIfExists(abs).catch(() => undefined);
    if (raw === undefined || Object.keys(allowed).length === 0) {
      return false;
    }
    const next = rewriteFrontmatter(raw, allowed);
    if (next === undefined || next === raw) {
      return false;
    }
    await writeOnDisk(this.project, abs, next);
    this.project.invalidate();
    return true;
  }

  /**
   * 单独记设定（设定名录）：只换掉这一章细纲的「设定」一节，没有就加在末尾，另外七节与 frontmatter
   * 一个字不动（`replaceSection`）。「设定」一节不进内容指纹，所以这样补记不会让正文挂 ⟳。返回是否写了。
   */
  async patchPlotLore(plotRelPath: string, lines: readonly LoreLine[]): Promise<boolean> {
    const abs = this.project.pathOf(plotRelPath);
    const raw = await readTextIfExists(abs).catch(() => undefined);
    if (raw === undefined) {
      return false;
    }
    const next = replaceSection(raw, PLOT_LORE_KEY, renderLoreLines(lines));
    if (next !== raw) {
      await writeOnDisk(this.project, abs, next);
      this.project.invalidate();
    }
    return true;
  }

  /**
   * 新建章节文件，返回工作区相对路径。
   *
   * `dir` 是工作区相对的落点目录（如 `chapters/第一卷`），缺省落在 chapters/ 根下。
   * `ext` 默认 `.txt`：正文一律出纯文本（2026-10-24 作者定的，从前是 `.md`）；扫描时认任意扩展名。
   * 正文里**不写标题行**（`.md` 也不写）：章名就是文件名（名字只存一处），文件里不留第二份。
   *
   * **`title` 留空是合法的**，落成纯序号名 `001.txt`（细纲还没起标题的章就是
   * 这个样子，标题等作者自己改）。
   */
  async createChapter(
    order: number,
    title: string,
    content = '',
    dir?: string,
    ext = '.txt'
  ): Promise<string> {
    const { rel, text } = this.chapterFileOf(order, title, content, dir, ext);

    // 走 write：同名一律报错退出（第 3 条）。
    await this.write(rel, { text }, { mode: 'create' });
    return rel;
  }

  /**
   * 在给定路径新建一章，返回那个路径。正文照细纲写出来时用：落点由 views/pipeline.ts 的
   * `chapterTargetOf` 给（细纲所在的子目录）。与 {@link createChapter} 同一个规矩：不写标题行。
   *
   * `plotRelPath` 是这一章照着写的细纲。它的路径与新正文的镜像对不上（细纲是还没起名时建的
   * `030.md`，正文按标题落成了 `030-雪夜.txt`）就把细纲改名过去——细纲镜像正文的路径，不改的话
   * 正文一落盘，这一章就「没有细纲」了。镜像位置已有别的文件时不动（不静默覆盖），记一条 warn。
   */
  async createChapterAt(rel: string, content = '', plotRelPath?: string): Promise<string> {
    await this.write(rel, { text: `${content.trim()}\n` }, { mode: 'create' });

    const mirror = this.project.plotMirrorOf(rel);
    if (plotRelPath && mirror && mirror !== plotRelPath) {
      try {
        await this.dropNameCopies(plotRelPath, 'plot');
        await this.move(plotRelPath, mirror);
        log.info('细纲跟着新正文改名', `${plotRelPath} → ${mirror}`);
      } catch (err) {
        log.warn('细纲没能改名到新正文的镜像，这一章暂时认不出细纲', `${plotRelPath} → ${mirror}｜${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return rel;
  }

  /**
   * 一次新建好几章（导入原稿，features/importManuscript.ts）。每一章与 {@link createChapter} 走同一条
   * `write`（同名报错退出、大小上限一样不少），不重扫别的章。
   *
   * 一章写不进去就抛（前面写好的留着）；`signal` 取消了就停在下一章前面。
   * `onEach` 每写好一章报一次。
   */
  async createChapters(
    items: readonly { order: number; title: string; content: string }[],
    opts: { signal?: AbortSignal; onEach?: (rel: string, index: number) => void } = {}
  ): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < items.length && !opts.signal?.aborted; i++) {
      const { rel, text } = this.chapterFileOf(items[i].order, items[i].title, items[i].content);
      await this.write(rel, { text }, { mode: 'create' });
      out.push(rel);
      opts.onEach?.(rel, i);
    }
    return out;
  }

  /** 新建章节的落点与内容（不写标题行，见 {@link createChapter}）。 */
  private chapterFileOf(order: number, title: string, content: string, dir?: string, ext = '.txt'): { rel: string; text: string } {
    const fileName = chapterFileName(order, safeStem(title), ext);
    const parent = dir ? normalizeRel(dir) : this.project.relPath(this.project.chaptersDir);
    const rel = parent ? `${parent}/${fileName}` : fileName;
    return { rel, text: `${content.trim()}\n` };
  }

  /**
   * 按需创建草稿，返回它的工作区相对路径。
   *
   * **已存在就原样返回，绝不覆盖**——第二次点「打开草稿」不能把上次写的
   * 东西抹掉。这是「不静默覆盖」在草稿上的落法。
   */
  async ensureDraft(chapter: Chapter): Promise<string> {
    const rel = this.project.draftRelPathFor(chapter.relPath);
    if (!rel) {
      throw new Error(
        `这一章不在 ${this.project.config.chaptersDir}/ 下，无法建草稿：${chapter.relPath}`
      );
    }
    const abs = this.project.pathOf(rel);
    if ((await readTextIfExists(abs)) === undefined) {
      // 空文件：草稿跟着正文改名（`carryDraft`），往里写一行带章名的标题就是一份改名时跟不上的副本。
      await writeOnDisk(this.project, abs, '', { mkdir: true });
    }
    return rel;
  }

  /**
   * 导出全文（`features/exportBook.ts`，2026-10-24）：整份写到 `rel`，已有就直接覆盖，返回规范化后的路径。
   *
   * 与 {@link write} 不一样的地方都因为它是**照章节现拼出来的副本**，不是作者的产物：
   * - **不过 2MB 上限**：一本书动辄几 MB（百万字约 3MB），这份文件也不进编辑器、不进上下文；
   * - **不审阅、不存历史**：每次导出整份重拼，盖掉的只是上一次导出（作者选的「重复导出直接覆盖」）；
   * - **不跑 handler**：落在 `导出/`，不在任何一条链上，没有记账与伴生。
   *
   * 越界、内部文件、回收站、历史版本照常拦（`guardWrite`）。
   */
  async writeExport(rel: string, text: string, opts: WriteExportOptions = {}): Promise<string> {
    const normalized = normalizeRel(rel);
    if (normalized === undefined) {
      throw new WsError('outOfRoot', `路径超出工程目录：${rel}`);
    }
    const mode = opts.mode ?? 'overwrite';
    const guarded = await guardWrite(this.project, normalized, { mode });
    if (mode === 'create') {
      try {
        await writeOnDisk(this.project, guarded.abs, text, { mkdir: true, flag: 'wx' });
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
          throw new WsError('exists', `已存在：${normalized}`);
        }
        throw err;
      }
      return normalized;
    }
    const expectedTargetHash = opts.expectedTargetHash;
    const check =
      expectedTargetHash !== undefined
        ? (): void => {
            let buf: Buffer | undefined;
            try {
              buf = readFileSync(guarded.abs);
            } catch (err) {
              if (!isMissingFile(err)) {
                throw err;
              }
            }
            const diskHash = buf ? crypto.createHash('sha256').update(buf).digest('hex') : undefined;
            if (diskHash !== expectedTargetHash) {
              throw new WsError('conflict', `目标文件「${normalized}」已变化，导出已取消。`);
            }
          }
        : undefined;
    await writeOnDisk(this.project, guarded.abs, text, { mkdir: true, ...(check ? { check } : {}) });
    return normalized;
  }

  /**
   * 定稿：把反向更新过的细纲写回**这一章正文镜像的那一份**（还没有就在镜像位置新建一份）。返回落点，
   * 以及旧版在回收站里的位置（原来没有细纲时没有）。
   *
   * 渲染规矩在 `handlers/plot.ts` 的 `renderFinalizedPlot`：七节整体替换，作者定的 frontmatter 留着，
   * `sourceHash` 记正文的 `contentHash`（指纹链的最后一环），`writtenFrom` 刷成更新之后的指纹。
   *
   * **旧版先复制一份进 `.trash/`**（保留原相对路径，同名加序号，与第 6 条同一个落点）：定稿按钮本身就是
   * 作者的确认，所以直接写；但改的是一份作者可能逐字推敲过的计划，旧的那一版要找得回来。
   */
  async finalizePlot(
    chapter: Chapter,
    sections: PlotSections,
    cast: SummaryCast[],
    lore?: LoreLine[]
  ): Promise<{ rel: string; trashed?: string }> {
    // 直接读盘：全书细纲的缓存可能还停在作者在外面改之前，照它拼会把刚改的目标字数、故事时间盖回去。
    const current = await this.project.readPlot(this.project.plotPathForChapter(chapter.relPath));
    const title = isFallbackChapterTitle(chapter.order, chapter.title) ? '' : chapter.title;
    const rel = this.project.plotPathForChapter(chapter.relPath);
    const text = renderFinalizedPlot({
      rel,
      no: chapter.order,
      title,
      current,
      sections,
      cast,
      sourceHash: chapter.contentHash,
      lore,
    });

    let trashed: string | undefined;
    if (current) {
      const normalizedPlot = normalizeRel(current.relPath) ?? current.relPath;
      const dest = await trashPathFor(this.project, normalizedPlot);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await copyOnDisk(this.project, this.project.pathOf(normalizedPlot), dest);
      await recordTrashedPath(this.project, normalizedPlot, dest);
      trashed = this.project.relPath(dest);
    }
    // 回收站那一份照旧（永不裁剪，定稿完成提示里说的就是它）；历史版本里再存一版，编辑器的「历史」面板里
    // 找得到、对比得了——七节整体换掉，节流拦不住它。
    await snapshotBeforeWrite(this.project, rel, text);
    await writeOnDisk(this.project, this.project.pathOf(rel), text, { mkdir: true });
    this.project.invalidate();
    // 同步基线：只在正文还是同步时读的那一版时存（同步途中作者又改了正文，那就不是这一次同步的基线）。
    const body = await this.project.readChapterRaw(chapter).catch(() => '');
    if (hash(body) === chapter.contentHash) {
      await storeSyncBase(this.project, body);
    }
    return { rel, trashed };
  }

  /**
   * 「未改剧情」：作者（或经 MCP `sync` 的 `plotUnchanged`）说这一章同步之后只改了文字、没改剧情——
   * **不调模型**，细纲一个字不动，只把同步指纹 `sourceHash` 刷成正文现在的指纹，并把这一版存成同步基线。
   *
   * 只对同步过的章（细纲有 `sourceHash`）：没同步过的细纲还是计划，刷上指纹等于伪造同步。改之前细纲先存
   * 一版历史（`force`，不受节流），撤销走历史版本或改动账。返回细纲路径；没同步过、正文不在了返回 undefined。
   *
   * 给了 `expectedTextHash`（调用方核准的那一版正文的指纹）：落指纹之前拿此刻磁盘上的正文比，对不上抛
   * {@link WsConflictError}，什么都不写。{@link markSynced} 同。
   */
  async markPlotUnchanged(
    chapter: Chapter,
    opts: { expectedTextHash?: string; expectedPlotHash?: string } = {}
  ): Promise<string | undefined> {
    return this.stampSynced(chapter, { ...opts, firstTime: false, note: '标为未改剧情之前' });
  }

  /**
   * 「标为已同步」（MCP `sync` 的 `markSynced`）：外部 agent 已照正文用 `write` / `edit` 改完这一章细纲的同步小节，
   * **不调模型**，只落同步指纹、存同步基线。与 {@link markPlotUnchanged} 的区别只有一处：不要求事先同步过，
   * 从没同步过的新章也能首次落指纹（细纲已由 agent 照正文整理过，不再是计划）。改之前细纲先存一版历史，可撤销。
   * 返回细纲路径；没有细纲、正文读不出返回 undefined。
   *
   * 给了 `facts`（调用方已经回正文核对过原句，`verifyFacts`）：一并换掉细纲的「连续性事实」一节。
   */
  async markSynced(
    chapter: Chapter,
    opts: { expectedTextHash?: string; expectedPlotHash?: string; facts?: readonly ContinuityFact[] | string } = {}
  ): Promise<string | undefined> {
    return this.stampSynced(chapter, { ...opts, firstTime: true, note: '标为已同步之前' });
  }

  /**
   * 只改细纲的「连续性事实」一节（MCP `sync` 的已同步补交 `facts` 或增量 `factEdits`）：
   * 同步指纹、同步基线与待判的叙事线都不动——这一次没有人说过那几样照正文改好了。改之前细纲先存一版。
   * 正文已经不是 `expectedTextHash` 那一版、或细纲已经不是 `expectedPlotHash` 那一版就抛 {@link WsConflictError}，什么都不写。
   * 没有细纲、正文读不出返回 undefined。
   */
  async writePlotFacts(
    chapter: Chapter,
    facts: readonly ContinuityFact[] | string,
    expectedTextHash: string,
    opts: { expectedPlotHash?: string; note?: string } = {}
  ): Promise<string | undefined> {
    const rel = this.project.plotPathForChapter(chapter.relPath);
    const abs = this.project.pathOf(rel);
    const plotRaw = await readTextIfExists(abs);
    const body = await this.project.readChapterRaw(chapter).catch(() => undefined);
    if (plotRaw === undefined || body === undefined) {
      return undefined;
    }
    if (hash(body) !== expectedTextHash) {
      throw new WsConflictError(body, hash(body), 'chapter');
    }
    if (opts.expectedPlotHash !== undefined && hash(plotRaw) !== opts.expectedPlotHash) {
      throw new WsConflictError(plotRaw, hash(plotRaw), 'plot');
    }
    await this.replacePlotFacts(rel, facts, { expectedPlotHash: opts.expectedPlotHash ?? hash(plotRaw), note: opts.note ?? '补交连续性事实之前' });
    this.project.invalidate();
    return rel;
  }

  /**
   * 换掉细纲的「连续性事实」一节，别的节一字不动。这一节进内容指纹（`plotContentHash`），而事实是照正文记的：原来与正文对得上的
   * `writtenFrom` 跟着刷新，不然正文会平白挂 ⟳；原来就对不上的留着，那是细纲别处改过的记号。
   */
  private async replacePlotFacts(
    rel: string,
    facts: readonly ContinuityFact[] | string,
    opts: { expectedPlotHash?: string; note?: string } = {}
  ): Promise<void> {
    const abs = this.project.pathOf(rel);
    const raw = await readTextIfExists(abs);
    if (raw === undefined) {
      return;
    }
    if (opts.expectedPlotHash !== undefined && hash(raw) !== opts.expectedPlotHash) {
      throw new WsConflictError(raw, hash(raw), 'plot');
    }
    const sectionText = typeof facts === 'string' ? facts : renderContinuityFacts(facts);
    let next = replaceSectionText(raw, '连续性事实', sectionText, [
      ...PLOT_SECTION_KEYS,
      PLOT_LORE_KEY,
      PLOT_THREADS_KEY,
      PLOT_TIME_KEY,
    ]);
    const before = parsePlotFile(raw, rel);
    if (before.writtenFrom && before.writtenFrom === plotContentHash(before)) {
      next = rewriteFrontmatter(next, { writtenFrom: plotContentHash(parsePlotFile(next, rel)) }) ?? next;
    }
    if (next !== raw) {
      if (opts.note) {
        await snapshotBeforeWrite(this.project, rel, undefined, { force: true, note: opts.note });
      }
      const expectedPlotHash = opts.expectedPlotHash;
      await writeOnDisk(
        this.project,
        abs,
        next,
        expectedPlotHash === undefined
          ? {}
          : {
              check: () => {
                const disk = decodeFileText(readFileSync(abs));
                const diskHash = hash(disk);
                if (diskHash !== expectedPlotHash) {
                  throw new WsConflictError(disk, diskHash, 'plot');
                }
              },
            }
      );
    }
  }

  /** {@link markPlotUnchanged} 与 {@link markSynced} 共用：把细纲的 `sourceHash` 刷成正文现在的指纹并存同步基线。 */
  private async stampSynced(
    chapter: Chapter,
    opts: {
      firstTime: boolean;
      note: string;
      expectedTextHash?: string;
      expectedPlotHash?: string;
      facts?: readonly ContinuityFact[] | string;
    }
  ): Promise<string | undefined> {
    // 只读这一份，不列全书的细纲：批量标几十章时逐章走到这里，每标一章列表就失效一次。
    const rel = this.project.plotPathForChapter(chapter.relPath);
    const plot = await this.project.readPlot(rel);
    if (!plot || (!opts.firstTime && !plot.sourceHash)) {
      return undefined;
    }
    const plotAbs = this.project.pathOf(plot.relPath);
    const plotRaw = opts.expectedPlotHash !== undefined ? await readTextIfExists(plotAbs) : undefined;
    if (opts.expectedPlotHash !== undefined && plotRaw === undefined) {
      return undefined;
    }
    let body: string;
    try {
      body = await this.project.readChapterRaw(chapter);
    } catch {
      return undefined;
    }
    const now = hash(body);
    // 校验与下面落的指纹出自同一次读：核对过的是哪一版，标的就是哪一版。
    if (opts.expectedTextHash !== undefined && opts.expectedTextHash !== now) {
      throw new WsConflictError(body, now, 'chapter');
    }
    if (opts.expectedPlotHash !== undefined && plotRaw !== undefined && opts.expectedPlotHash !== hash(plotRaw)) {
      throw new WsConflictError(plotRaw, hash(plotRaw), 'plot');
    }
    if (plot.sourceHash !== now || opts.facts !== undefined) {
      await snapshotBeforeWrite(this.project, plot.relPath, undefined, { force: true, note: opts.note });
    }
    if (opts.facts !== undefined) {
      await this.replacePlotFacts(plot.relPath, opts.facts, { expectedPlotHash: opts.expectedPlotHash });
    }
    if (plot.sourceHash !== now) {
      if (!(await this.restampPlotChain(plot.relPath, { sourceHash: now }))) {
        // 只有首次落指纹会走到这里：没有 frontmatter 的手写细纲 restampPlotChain 不补（第 18a 条）。标为已同步是
        // 明说这份细纲照正文整理过了，与定稿重写细纲一样给它补一段 frontmatter；补不上就如实返回没标成。
        const abs = this.project.pathOf(plot.relPath);
        const raw = await readTextIfExists(abs).catch(() => undefined);
        if (raw === undefined) {
          return undefined;
        }
        await writeOnDisk(this.project, abs, setFrontmatterField(raw, 'sourceHash', now));
      }
    }
    // 「标为已同步」是明说这份细纲（含「叙事线」一节）已经照正文改好了：不再等着重判。「标为未改剧情」没说这个，留着。
    if (opts.firstTime && plot.threadsPending) {
      const abs = this.project.pathOf(plot.relPath);
      const raw = await readTextIfExists(abs).catch(() => undefined);
      if (raw !== undefined) {
        await writeOnDisk(this.project, abs, setFrontmatterField(raw, THREADS_PENDING_KEY, undefined));
      }
    }
    await storeSyncBase(this.project, body);
    this.project.invalidate();
    return plot.relPath;
  }

  /**
   * 写一张角色卡。slug 可以带子目录前缀（如 `主角/林昭`），中间目录自动补齐。
   *
   * 角色卡**不在生产链上**：它是横切的记忆，被装配进 prompt，但不由某一层
   * 产物「生出来」，所以没有上游指纹要记。
   */
  async writeCharacter(card: WritableCharacterCard): Promise<string> {
    const rel = `${this.project.relPath(this.project.charactersDir)}/${card.slug}.md`;
    await this.overwrite(rel, renderCharacterCard(card));
    return rel;
  }

  /** 写一条设定。与角色卡同类：链外的横切知识，无上游指纹。 */
  async writeLore(entry: WritableLoreEntry): Promise<string> {
    const rel = `${this.project.relPath(this.project.loreDir)}/${entry.slug}.md`;
    await this.overwrite(rel, renderLoreEntry(entry));
    return rel;
  }

  /**
   * 在设定区里建分类目录（`宗门/正道` 这样的相对 `lore/` 的路径，可多层）。设定清单落盘时用：分类就是
   * 目录，空的也建，作者看得到这本书的分类表。已有的不动；每一段过一遍文件名清洗，`.` 开头的段不要，
   * 出不了 `lore/`（第 7 条）。返回新建了哪几个。
   */
  async ensureLoreFolders(categories: readonly string[]): Promise<string[]> {
    const root = this.project.loreDir;
    const created: string[] = [];
    for (const category of categories) {
      const parts = category
        .split('/')
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith('.'))
        .map(sanitizeFileName);
      const abs = path.join(root, ...parts);
      const inside = path.relative(root, abs);
      if (parts.length === 0 || !inside || inside.startsWith('..') || path.isAbsolute(inside) || (await exists(abs))) {
        continue;
      }
      await fs.mkdir(abs, { recursive: true });
      created.push(parts.join('/'));
    }
    if (created.length > 0) {
      this.project.invalidate();
    }
    return created;
  }

  /**
   * 写全文大纲，并把水位线记进 manifest。
   *
   * 它的上游是全部定稿过的细纲，但那是一次显式的重建动作（`through` 水位线），
   * 不是 hash 传播——所以没有 `upstreamHash`。
   */
  async writeGlobalSummary(content: string, through: number): Promise<string> {
    const rel = this.project.relPath(this.project.globalSummaryPath);
    await this.overwrite(rel, this.globalSummaryText(content, through));
    await this.markGlobalSummary(through);
    return rel;
  }

  /** {@link writeGlobalSummary} 写下去的全文。重建要先跟盘上的比过再写（features/summarize.ts），所以单给。 */
  globalSummaryText(content: string, through: number): string {
    return `${stringifyFrontmatter({ through, generatedBy: 'novelwarden' })}\n\n# 全文大纲\n\n${content.trim()}\n`;
  }

  /** 把全文大纲的水位记进 manifest。 */
  async markGlobalSummary(through: number): Promise<void> {
    await noteMarks(this.project);
    await this.project.updateManifest((manifest) => {
      manifest.globalSummaryThrough = through;
    });
  }

  /**
   * 全文大纲的水位只升不降（MCP 的 agent 自己写了全文大纲之后，tools/novel/write.ts）：比 manifest 里记的大才记，
   * 改之前先 `noteMarks`，这一步撤销时一并放回去（第 25 条）。返回记下之后的值。
   */
  async raiseGlobalSummaryThrough(through: number): Promise<number> {
    const current = (await this.project.readManifest()).globalSummaryThrough ?? 0;
    if (!(through > current)) {
      return current;
    }
    await noteMarks(this.project);
    const saved = await this.project.updateManifest((manifest) => {
      manifest.globalSummaryThrough = Math.max(through, manifest.globalSummaryThrough ?? 0);
    });
    return saved?.globalSummaryThrough ?? current;
  }

  /**
   * 撤销外部 agent 的一步时把 `project.json` 里的进度放回去（`features/agentUndo.ts`）：只换这个值，别的键照旧。
   * `expect` 是那一步结束时的值，现在已经不是它（之后又推过）就不动，返回 false。
   */
  async restoreMarks(marks: ProgressMarks, expect: ProgressMarks): Promise<boolean> {
    const marksOf = (m: { globalSummaryThrough?: number }): ProgressMarks => ({ globalSummaryThrough: m.globalSummaryThrough });
    if (!sameMarks(marksOf(await this.project.readManifest()), expect)) {
      return false;
    }
    await noteMarks(this.project);
    let restored = false;
    await this.project.updateManifest((manifest) => {
      // 排队等着的那一会儿又推过：照样不动。
      if (!sameMarks(marksOf(manifest), expect)) {
        return;
      }
      restored = true;
      if (marks.globalSummaryThrough === undefined) {
        delete manifest.globalSummaryThrough;
      } else {
        manifest.globalSummaryThrough = marks.globalSummaryThrough;
      }
    });
    return restored;
  }

  /**
   * 新建一条叙事线（排线、定稿时从正文认出新线）：`threads/<线名>.md`。**同名跳过**——这个文件已经在了（作者建的、
   * 这几十秒里别处建的）就一个字节不动，返回 undefined（第 19 条：机器只追加，已有的线不改）。名字归一后撞上
   * 已有的线（「玉佩 的来历」与「玉佩的来历」）由调用方先判，这里只看文件名。链外文件，没有上游指纹。
   */
  async createThread(thread: NewThread): Promise<string | undefined> {
    const rel = `${this.project.relPath(this.project.threadsDir)}/${threadFileName(thread.name)}`;
    if (await exists(this.project.pathOf(rel))) {
      return undefined;
    }
    try {
      await this.write(rel, { text: renderThreadFile(thread) }, { mode: 'create' });
    } catch (err) {
      // 刚查过不在、写的时候却有了：与已有的一样，不动它。
      if (err instanceof WsError && (err.code === 'exists' || err.code === 'notFile')) {
        return undefined;
      }
      throw err;
    }
    return rel;
  }

  /**
   * 改写一份叙事线文件（一条线，或「未归属的伏笔」）：读**此刻**磁盘上的原文（还没有这份文件当空串）→ `edit`
   * 给出新原文 → 写回（覆盖之前存一版历史）。`edit` 返回 undefined 或原样返回就不写。
   *
   * 为什么不让调用方先读好再交一份全文进来：排线、定稿那一次调用要几十秒，这期间作者可能正在编辑器里改这份
   * 文件。在写之前那一刻重读、只在上面外科式地改（model/threadFile.ts），作者那几十秒里的改动才不会被一份
   * 旧的全文冲掉（第 3 条）。只认叙事线目录里的文件（种类不是 `threads` 的拒写）。
   */
  async updateThread(rel: string, edit: (raw: string) => string | undefined): Promise<string | undefined> {
    const normalized = normalizeRel(rel);
    if (normalized === undefined || kindOfPath(this.project, normalized).kind !== 'threads') {
      throw new WsError('protected', `「${rel}」不是叙事线目录里的文件`);
    }
    const raw = (await readTextIfExists(this.project.pathOf(normalized))) ?? '';
    const next = edit(raw);
    if (next === undefined || next === raw) {
      return undefined;
    }
    await this.overwrite(normalized, next);
    return normalized;
  }

  /**
   * 换一章细纲里的一节（2026-12-02：这一章在叙事线上的事、这一章的故事时间只记在细纲里）：只换这一节，其余一个字不动；没有这一节
   * 就接在文件末尾。`content` 是 undefined 就删掉这一节。经 `overwrite` 写（改之前存一版历史）。细纲不在、没有变化返回 undefined。
   */
  async updatePlotSection(plotRelPath: string, key: string, content: string | undefined): Promise<string | undefined> {
    const normalized = normalizeRel(plotRelPath);
    if (normalized === undefined || kindOfPath(this.project, normalized).kind !== 'plot') {
      throw new WsError('protected', `「${plotRelPath}」不是一份细纲`);
    }
    const raw = await readTextIfExists(this.project.pathOf(normalized));
    if (raw === undefined) {
      return undefined;
    }
    let next = content === undefined ? removeSection(raw, key) : replaceSection(raw, key, content);
    // 「叙事线」一节写成了：它不再是等着重判的旧内容。
    if (key === PLOT_THREADS_KEY) {
      next = setFrontmatterField(next, THREADS_PENDING_KEY, undefined);
    }
    if (next === raw) {
      return undefined;
    }
    await this.overwrite(normalized, next);
    this.project.invalidate();
    return normalized;
  }

  /**
   * 切换正文的分段格式（内置编辑器「编辑 → 段落格式」）：**只改 `config.md` frontmatter 的
   * `paragraphStyle` 这一行**，正文一个字节不动（`setConfigParagraphStyle`）。没有 `config.md` 时新建一份
   * 只有这一段 frontmatter 的——它没有任何小节，「小说配置」照旧算没填，主按钮不变。
   *
   * 走 `write` 这一条网关（越界、大小这些守卫照过），不弹覆盖审阅：改的只是作者自己在菜单里点的那一个键，
   * 没有内容会被吞掉。带上读到时的 hash 当乐观锁——读与写之间作者在编辑器里存过，就报冲突、不覆盖。
   * 返回写到的相对路径；已经是这个值时不写，返回 undefined。
   */
  async setParagraphStyle(style: ParagraphStyle): Promise<string | undefined> {
    const rel = this.project.relPath(this.project.configPath);
    // 读不到（不存在）当空串；权限之类的错误照常上抛——吞掉它会拿一份最小的配置盖掉作者那份。
    const raw = await readTextIfExists(this.project.configPath);
    const next = setConfigParagraphStyle(raw ?? '', style);
    if (raw !== undefined && next === raw) {
      return undefined;
    }
    await this.write(
      rel,
      { text: next },
      { mode: 'overwrite', review: false, baseHash: raw === undefined ? undefined : hash(raw) }
    );
    return rel;
  }

  /**
   * 切换一键排版「遇句号自动换行」：只改 `config.md` frontmatter 的 `breakOnPeriod` 这一行，
   * 其余与 {@link setParagraphStyle} 一致。
   */
  async setBreakOnPeriod(enabled: boolean): Promise<string | undefined> {
    const rel = this.project.relPath(this.project.configPath);
    const raw = await readTextIfExists(this.project.configPath);
    const next = setConfigBreakOnPeriod(raw ?? '', enabled);
    if (raw !== undefined && next === raw) {
      return undefined;
    }
    await this.write(
      rel,
      { text: next },
      { mode: 'overwrite', review: false, baseHash: raw === undefined ? undefined : hash(raw) }
    );
    return rel;
  }

  /**
   * 改 `config.md` frontmatter 里故事时间的历法（`calendar`）与起点（`start`）：只改这两行，
   * 其余与 {@link setParagraphStyle} 一致。
   */
  async setStoryTime(head: { calendar?: string; start?: string }): Promise<string | undefined> {
    const rel = this.project.relPath(this.project.configPath);
    const raw = await readTextIfExists(this.project.configPath);
    const next = setConfigStoryTime(raw ?? '', head);
    if (raw !== undefined && next === raw) {
      return undefined;
    }
    await this.write(
      rel,
      { text: next },
      { mode: 'overwrite', review: false, baseHash: raw === undefined ? undefined : hash(raw) }
    );
    return rel;
  }

  // ---------------------------------------------------------------- 新工程

  /**
   * 初始化一个新工程（`actions.ts` 的 `initProjectFlow`：插件命令、网页按钮、CLI 共用）：固定目录 → 空模板 → manifest。
   * 返回新建了哪几份模板。
   *
   * **分层**：建固定目录、写 manifest 是元数据与脚手架，留在 `model/project.ts`（`scaffold` / `createManifest`，按设计不走
   * 网关）；几份模板的落点与内容也在那里定义（`newProjectTemplates`，纯数据）；**写模板经这里的 `write`**——`model/`
   * 不能反过来依赖网关。
   *
   * 每份模板 `mode: 'create'`，**落点上已经有东西（文件或目录）就一个字节不动**——与从前 `writeIfAbsent` 同一个口径：在一个
   * 已经写了一部分的文件夹里初始化，作者的配置、文风原样留着（情节大纲是各章细纲梗概的汇总，不建文件）。经网关不多出别的动作：
   *
   * - 不弹审阅（只有 `overwrite` 才问）、不存历史版本（没覆盖任何东西）；
   * - 不碰指纹链（第 18 条）：这几份的种类是 setting / style / globalSummary，它们的 handler 都不记账；没有一份
   *   细纲被写，已有的细纲不会被补上 `upstreamHash`，也就没有东西因此挂 ⟳；
   * - 不刷日志：`write` 只在有伴生时记一条 debug，这几种没有伴生。
   *
   * manifest 最后写：`isInitialized` 看的是它。模板写到一半失败（磁盘满、没权限）时工程不算建好，作者再点一次就补齐。
   */
  async initializeProject(meta: { title: string; author: string }): Promise<string[]> {
    await this.project.scaffold();
    const created: string[] = [];
    for (const { rel, text } of this.project.newProjectTemplates()) {
      if (await exists(this.project.pathOf(rel))) {
        continue;
      }
      try {
        await this.write(rel, { text }, { mode: 'create' });
        created.push(rel);
      } catch (err) {
        // 刚查过不在、写的时候却有了（别处刚建）：与已有的一样，不动它。
        if (err instanceof WsError && (err.code === 'exists' || err.code === 'notFile')) {
          continue;
        }
        throw err;
      }
    }
    await this.project.createManifest(meta);
    return created;
  }

  // ---------------------------------------------------------------- 内部

  /**
   * 领域写入器的落盘：目标已有内容就先存一版历史（history.ts，绝不抛），再整份写下去。
   * 只改 frontmatter 一个键的记账（`recordWrittenFrom`）不走这里——它们不吞任何内容。
   */
  private async overwrite(rel: string, text: string): Promise<void> {
    await snapshotBeforeWrite(this.project, rel, text);
    await writeOnDisk(this.project, this.project.pathOf(rel), text, { mkdir: true });
  }

  private ctxOf(rel: string): HandlerCtx {
    const path: PathKind = kindOfPath(this.project, rel);
    return { project: this.project, rel, path };
  }
}

/**
 * 定点替换的纯函数部分：{@link Workspace.edit} 与 MCP 的 `edit` 工具（只在某一节里匹配、改完先校验再落盘，
 * tools/novel/edit.ts）共用同一套计数与报错。**要么全成要么全不成**：有一条对不上就抛，`text` 不动。
 *
 * - `old` 一处都找不到 → `WsError('notFound')`；
 * - 命中多处又没给 `all` → `WsError('notUnique')`，不猜改哪一处。
 *
 * `relForMsg` 只进报错文案。替换按字面量拼接，不走 `String.replace`：`new` 里的 `$&`、`$1` 是作者的字，不是替换模式。
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[], relForMsg: string): { text: string; replaced: number } {
  let out = text;
  let replaced = 0;
  for (const edit of edits) {
    const count = countOccurrences(out, edit.old);
    if (count === 0) {
      throw new WsError('notFound', `找不到要替换的内容：${clip(edit.old)}`);
    }
    if (count > 1 && !edit.all) {
      throw new WsError('notUnique', `「${clip(edit.old)}」在 ${relForMsg} 里出现 ${count} 处，没有指定 all 就不猜改哪一处。`);
    }
    if (edit.all) {
      out = out.split(edit.old).join(edit.new);
    } else {
      const at = out.indexOf(edit.old);
      out = `${out.slice(0, at)}${edit.new}${out.slice(at + edit.old.length)}`;
    }
    replaced += edit.all ? count : 1;
  }
  return { text: out, replaced };
}

/** 出现次数。用 split 而不是全局正则：`old` 是字面量，不该被当正则解释。 */
function countOccurrences(text: string, needle: string): number {
  if (!needle) {
    return 0;
  }
  return text.split(needle).length - 1;
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 30 ? `${one.slice(0, 30)}…` : one;
}

/**
 * 追加时拼出最终内容：接在已有内容后面空一行；文件还不存在就是这一段本身。
 *
 * 从前 handler 能给「首次追加带的头」与「两段之间的分隔符」——那是中转站正文用的
 * （拆章的 `---` 断点）。中转站删掉之后再没有种类要它们，钩子一并删了。
 *
 * **正文停在半句上时直接接上**：被截断的那一章「接着写」，新写的是那半句的后半截，中间空一行
 * 就把一句话断成两段（百章实验第 57 章）。只对章节这么做——别的文件结尾没有标点是常事。
 */
function appendText(guarded: { existed: boolean; current?: string }, text: string, kind: ArtifactKind): string {
  if (!guarded.existed) {
    return `${text.trim()}\n`;
  }
  const existing = (guarded.current ?? '').replace(/\s+$/, '');
  // 章节履历一行一个事件（JSON Lines），行与行之间不空行；正文停在半句上时接着写，不另起段。
  const glue = kind === 'ledger' ? (existing ? '\n' : '') : kind === 'chapter' && endsMidSentence(existing) ? '' : '\n\n';
  return `${existing}${glue}${text.trim()}\n`;
}

/**
 * 垃圾箱落点：保留原相对路径，同名冲突时加序号，不覆盖之前删掉的东西。实现下沉在数据层（`model/project.ts`），
 * 会话删除（`model/session.ts`）也用这一份——`model/` 不能反过来依赖网关。这里重新导出，调用方不动。
 */
export { trashPathFor };

/**
 * 复制一个目录要建哪些目录、拷哪些文件（工作区相对路径，父目录在前）。符号链接不跟进去，记进 `skipped`；
 * 别的特殊文件（管道、套接字）不认，直接略过。
 */
async function copyPlanOf(
  project: NovelProject,
  fromRel: string,
  toRel: string
): Promise<{ dirs: string[]; files: { from: string; to: string }[]; skipped: string[] }> {
  const plan = { dirs: [toRel], files: [] as { from: string; to: string }[], skipped: [] as string[] };
  const walk = async (from: string, to: string): Promise<void> => {
    for (const dirent of await fs.readdir(project.pathOf(from), { withFileTypes: true })) {
      const childFrom = `${from}/${dirent.name}`;
      const childTo = `${to}/${dirent.name}`;
      if (dirent.isSymbolicLink()) {
        plan.skipped.push(childFrom);
      } else if (dirent.isDirectory()) {
        plan.dirs.push(childTo);
        await walk(childFrom, childTo);
      } else if (dirent.isFile()) {
        plan.files.push({ from: childFrom, to: childTo });
      }
    }
  };
  await walk(fromRel, toRel);
  return plan;
}

async function wordsOf(abs: string): Promise<number | undefined> {
  try {
    return countWords(decodeFileText(await fs.readFile(abs)));
  } catch {
    // 二进制/权限问题：不给字数，也不因此让整次列举失败。
    return undefined;
  }
}

/**
 * 标题 → 文件名词干。**空标题给空串，不给「未命名」**。
 *
 * `sanitizeFileName` 的兜底名是「未命名」，那是给「作者输了一串全是非法
 * 字符的名字」用的。但细纲与场景都允许**没有标题**——流水线新建出来的章
 * 就是纯序号名 `030.md`（标题要等剧情排完才定得下来）。直接套 sanitize 会
 * 得到 `030-未命名.md`：那是个假标题，而且它会进文件名、进段落说法、进
 * 上下文，作者还得手动去掉。
 */
function safeStem(title: string): string {
  return title.trim() ? sanitizeFileName(title) : '';
}

export { WsError, WsConflictError, MAX_EDITABLE_BYTES } from './guard';
export type { WsErrorCode } from './guard';
export { kindOfPath, normalizeRel, pathOfTarget } from './kind';
export type { ArtifactKind, PathKind } from './kind';
// 路径 → 对象名：tools（MCP 回执）与 views（工程简报、批注指引）共用，所以放在网关这一层而不是 tools。
export { describeTarget, formatTarget, nameShapeProblem } from './target';
export type { NameShapeProblem, TargetIndex } from './target';
// 检索既是 `Workspace` 上的一个方法，也直接导出：三期的 agent 工具手里只有
// 一个 `NovelProject`，不必为了搜一次而先造一个门面。
export { search } from './search';
export type { SearchHit, SearchOptions, SearchOrder, SearchResult } from './search';
export interface WriteExportOptions {
  /**
   * 写入模式：
   * - `'create'`：仅当目标不存在时独占创建（`wx`），防止原目标不存在时并发创建被静默覆盖；
   * - `'overwrite'`（默认）：覆盖写入；提供 `expectedTargetHash` 时在落盘前一刻核对目标原字节指纹。
   */
  mode?: 'create' | 'overwrite';
  /** 仅 `mode: 'overwrite'` 有效：目标文件当前磁盘原始字节的 SHA-256；缺失或不匹配时抛 `WsError('conflict')`。 */
  expectedTargetHash?: string;
}

