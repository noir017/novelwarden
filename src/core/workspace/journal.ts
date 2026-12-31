/**
 * 外部 agent 一次调用的改动账：**这一步动过哪几份文件、每份改之前是哪一版、改完是什么样**。
 *
 * MCP 的写盘调用跑在 {@link withJournal} 里（`controller/mcp.ts`）。网关在这一次里动任何一份文件之前——写、追加、改名、
 * 搬进回收站、复制出来——都先经 `disk.ts` 调到 {@link noteChange}：这份文件第一次被碰到时，把磁盘上此刻的它存一版历史
 * （`history.ts`，跳过节流，备注「Agent：<动作> 之前」），记下它在不在。调用结束时 {@link ChangeJournal.finish} 逐份看现在的
 * 样子，得出改了 / 新建了 / 删掉了哪几份（`FileChange`）。撤销这一步就是按这份账把每份放回改之前那一版
 * （`features/agentUndo.ts`）。
 *
 * - **按文件记，不存整本**：只记这一步碰到的；作者同时在编辑器里保存的不在这个作用域里（别的消息、别的异步链），记不进来。
 * - **第一次碰到才存**：同一步里一份文件被写了几遍，账上只有「这一步之前」那一版。
 * - **不是创作产物的也存**（`anyKind`）：agent 动过的每一份都要找得回来。回收站、历史版本、内部文件不记——它们不是作者的文件，
 *   搬进回收站的那一头记在原路径上（删掉了）。
 * - **工程里的两个进度**（全文大纲、叙事线判到第几章）记在 `project.json` 里，书名、几个工程级开关也在那一份，整份按文件退会把
 *   之后拨的开关一起退掉：所以单记这两个值（{@link noteMarks}），撤销时只退它们。
 * - **结了账就不再记**：作用域里留下的回调（定时器、监听）在调用结束之后才触发，那是另一件事。
 * - **存不下改之前那一版**（太大、磁盘满）照常写盘（历史版本「绝不挡住保存」），账上记 `unsaved`，那一份撤销不了。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AgentStepChanges, FileChange, ProgressMarks, sameMarks } from '../model/agentStep';
import { countWords, hash, readText } from '../model/fs';
import type { NovelProject } from '../model/project';
import { scoped } from '../runtime/logger';
import { isInHistory, isInTrash, isInternalPath } from './guard';
import { SnapshotResult, snapshotNow } from './history';
import { normalizeRel } from './kind';

const log = scoped('Agent 改动');

/** 一步动了哪几份文件、两个进度推没推（工程外的由 `runtime/agentCall.ts` 另记）。 */
export type JournalResult = Omit<AgentStepChanges, 'external'>;

/** 严格存版失败（覆盖已存在文件前无法保存原稿历史快照，阻止落盘）。 */
export class StrictSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrictSnapshotError';
  }
}

/** 改动账选项。 */
export interface ChangeJournalOptions {
  /**
   * 覆盖已存在文件前严格要求先存下原稿历史快照：存版失败直接抛 {@link StrictSnapshotError}，
   * 阻止后续落盘，且不留下残缺账目。默认 false（普通编辑与外部 agent 保持「绝不挡写盘」）。
   */
  strictSnapshot?: boolean;
}

interface Before {
  existed: boolean;
  hash?: string;
  words?: number;
  snapshot?: string;
  unsaved?: string;
}

export class ChangeJournal {
  private readonly files = new Map<string, Promise<Before>>();
  /** 这一步里的搬家：新路径 → 原路径（逐个文件）。结账时据此把「原路径删掉 + 新路径新建」并成一条改名。 */
  private readonly moves = new Map<string, string>();
  private marks?: Promise<ProgressMarks>;
  private closed = false;
  private readonly strictSnapshot: boolean;

  /** `note` 是存下的那几版的备注（如「Agent：write 之前」）。 */
  constructor(
    readonly project: NovelProject,
    private readonly note: string,
    opts: ChangeJournalOptions = {}
  ) {
    this.strictSnapshot = opts.strictSnapshot === true;
  }

  /** 这份文件马上要被动了（`rel` 已规范化）。第一次碰到时存下改之前那一版。 */
  touch(rel: string): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    let pending = this.files.get(rel);
    if (!pending) {
      pending = this.before(rel).catch((err) => {
        this.files.delete(rel);
        throw err;
      });
      this.files.set(rel, pending);
    }
    return pending.then(() => undefined);
  }

  /** 账上有没有这一份。 */
  has(rel: string): boolean {
    return this.files.has(rel);
  }

  /**
   * 这一份到底没动成（落盘前一刻核出别处刚改过它）：从账上拿掉。留着的话，结账时看到的是别处那次改动，会算成这一步改的，
   * 撤销就把作者刚存的字退掉了。
   */
  drop(rel: string): void {
    this.files.delete(rel);
  }

  /** `from` 马上要被搬到 `to`（都已规范化）。两头照常 {@link touch}，另记下这一对。 */
  async touchMove(from: string, to: string): Promise<void> {
    if (this.closed) {
      return;
    }
    await this.touch(from);
    await this.touch(to);
    this.moves.set(to, from);
  }

  /** 两个进度马上要被推了。第一次时记下推之前的值。 */
  touchMarks(): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    this.marks ??= readMarks(this.project);
    return this.marks.then(() => undefined);
  }

  /**
   * 结账：逐份看现在的样子。之后再碰什么都不记。前后一字不差的、建了又删掉的不算改动。
   *
   * 搬家记成一条 `moved`（新路径、原路径），不记成「原路径删掉 + 新路径新建」：搬家时历史版本跟着搬到新路径下
   * （`history.ts` 的 `moveHistory`），按「删掉的建回来」撤销就读不到原路径上改之前那一版，「新建的搬进回收站」反倒把
   * 搬过去的文件扔了。只认原路径这一步之前在、现在不在，新路径这一步之前不在、现在在的那一对；同一步里接连搬了几次
   * （甲 → 乙 → 丙）记成甲 → 丙。
   */
  async finish(): Promise<JournalResult> {
    this.closed = true;
    const files: FileChange[] = [];
    const states = new Map<string, { before: Before; now: Awaited<ReturnType<typeof readState>> }>();
    for (const [rel, pending] of this.files) {
      states.set(rel, { before: await pending, now: await readState(this.project, rel) });
    }
    const done = new Set<string>();
    for (const to of this.moves.keys()) {
      let from = this.moves.get(to)!;
      const seen = new Set([to]);
      while (this.moves.has(from) && !seen.has(from) && !states.get(from)?.before.existed) {
        seen.add(from);
        from = this.moves.get(from)!;
      }
      const src = states.get(from);
      const dst = states.get(to);
      if (!src || !dst || done.has(from) || done.has(to) || !src.before.existed || src.now || dst.before.existed || !dst.now) {
        continue;
      }
      files.push({
        path: to,
        status: 'moved',
        from,
        ...(src.before.hash !== dst.now.hash ? { edited: true } : {}),
        ...(src.before.snapshot ? { before: src.before.snapshot } : {}),
        ...(src.before.unsaved ? { unsaved: src.before.unsaved } : {}),
        after: dst.now.hash,
        wordsAfter: dst.now.words,
        ...(src.before.words !== undefined ? { wordsBefore: src.before.words } : {}),
      });
      for (const rel of [...seen, from]) {
        done.add(rel);
      }
    }
    for (const [rel, { before, now }] of states) {
      if (done.has(rel)) {
        continue;
      }
      if (!before.existed && !now) {
        continue;
      }
      if (before.existed && now && before.hash === now.hash) {
        continue;
      }
      files.push({
        path: rel,
        status: !before.existed ? 'created' : !now ? 'deleted' : 'modified',
        ...(before.snapshot ? { before: before.snapshot } : {}),
        ...(before.unsaved ? { unsaved: before.unsaved } : {}),
        ...(now ? { after: now.hash, wordsAfter: now.words } : {}),
        ...(before.words !== undefined ? { wordsBefore: before.words } : {}),
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    let marks: JournalResult['marks'];
    if (this.marks) {
      const before = await this.marks;
      const after = await readMarks(this.project);
      if (!sameMarks(before, after)) {
        marks = { before, after };
      }
    }
    return { files, ...(marks ? { marks } : {}) };
  }

  private async before(rel: string): Promise<Before> {
    const state = await readState(this.project, rel);
    if (!state) {
      return { existed: false };
    }
    const r = await snapshotNow(this.project, rel, { anyKind: true, note: this.note });
    const snapshot = r.saved ?? r.latest;
    if (!snapshot) {
      const reason = describeUnsaved(r);
      if (this.strictSnapshot) {
        log.warn(`严格存版失败，中止覆盖 ${rel}`, reason);
        throw new StrictSnapshotError(`替换前无法保存原稿历史版本（${reason}），已中止写入，原稿未改动。`);
      }
      log.warn(`没能存下 ${rel} 改之前那一版，这一份撤销不了`, reason);
    }
    return { existed: true, hash: state.hash, words: state.words, ...(snapshot ? { snapshot } : { unsaved: describeUnsaved(r) }) };
  }
}

const scope = new AsyncLocalStorage<ChangeJournal>();

/** 在这本账下跑 `fn`：里面经网关动的每一份文件都记进 `journal`。 */
export function withJournal<T>(journal: ChangeJournal, fn: () => Promise<T>): Promise<T> {
  return scope.run(journal, fn);
}

/**
 * 网关动 `abs` 之前调（`disk.ts`）。不在哪本账下、不是这个工程、不是作者的文件（回收站、历史版本、内部文件、工程外）
 * 什么都不做。目录逐个文件记。返回的函数把这一次才记上的撤回去（没动成时调；这一步里早先动过的照旧留着）。
 */
export async function noteChange(project: NovelProject, abs: string): Promise<() => void> {
  const journal = journalFor(project);
  if (!journal) {
    return () => undefined;
  }
  const fresh: string[] = [];
  for (const rel of await filesUnder(project, abs)) {
    if (!journal.has(rel)) {
      fresh.push(rel);
    }
    await journal.touch(rel);
  }
  return () => fresh.forEach((rel) => journal.drop(rel));
}

/** 网关把 `from` 搬到 `to` 之前调：两头都记，结账时并成一条改名（{@link ChangeJournal.finish}）。目录逐个文件对应着记。 */
export async function noteMove(project: NovelProject, fromAbs: string, toAbs: string): Promise<void> {
  const journal = journalFor(project);
  if (!journal) {
    return;
  }
  for (const rel of await filesUnder(project, fromAbs)) {
    const sub = path.relative(fromAbs, project.pathOf(rel));
    const target = trackedRel(project, sub ? path.join(toAbs, sub) : toAbs);
    if (target === undefined) {
      // 搬进回收站、搬出工程：只有原路径这一头（记成删掉了）。
      await journal.touch(rel);
    } else {
      await journal.touchMove(rel, target);
    }
  }
}

/** 网关推 `project.json` 里那两个进度之前调。 */
export async function noteMarks(project: NovelProject): Promise<void> {
  await journalFor(project)?.touchMarks();
}

function journalFor(project: NovelProject): ChangeJournal | undefined {
  const journal = scope.getStore();
  return journal && path.resolve(journal.project.root) === path.resolve(project.root) ? journal : undefined;
}

/** 工程里作者的文件的相对路径；工程外、回收站、历史版本、内部文件给 undefined。 */
function trackedRel(project: NovelProject, abs: string): string | undefined {
  const rel = normalizeRel(project.relPath(abs));
  if (rel === undefined || isInTrash(project, rel) || isInHistory(project, rel) || isInternalPath(project, rel)) {
    return undefined;
  }
  return rel;
}

/** `abs` 是文件就是它自己；是目录就是它下面的每一份文件（不跟符号链接）；不在也算它自己（马上要建出来）。 */
async function filesUnder(project: NovelProject, abs: string): Promise<string[]> {
  let stat: import('node:fs').Stats;
  try {
    stat = await fs.lstat(abs);
  } catch {
    const rel = trackedRel(project, abs);
    return rel === undefined ? [] : [rel];
  }
  if (!stat.isDirectory()) {
    const rel = trackedRel(project, abs);
    return rel === undefined || stat.isSymbolicLink() ? [] : [rel];
  }
  const out: string[] = [];
  for (const entry of await fs.readdir(abs, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) {
      out.push(...(await filesUnder(project, path.join(abs, entry.name))));
    }
  }
  return out;
}

/** 磁盘上此刻这一份：指纹与字数。不在（或不是文件）给 undefined。 */
async function readState(project: NovelProject, rel: string): Promise<{ hash: string; words: number } | undefined> {
  try {
    const text = await readText(project.pathOf(rel));
    return { hash: hash(text), words: countWords(text) };
  } catch {
    return undefined;
  }
}

async function readMarks(project: NovelProject): Promise<ProgressMarks> {
  const m = await project.readManifest();
  return {
    ...(m.globalSummaryThrough !== undefined ? { globalSummaryThrough: m.globalSummaryThrough } : {}),
  };
}

function describeUnsaved(r: SnapshotResult): string {
  if (r.error) {
    return `存的时候出错：${r.error}`;
  }
  switch (r.skipped) {
    case 'tooLarge':
      return '超过 2 MB，不存历史版本';
    case 'notTracked':
      return '这里还不是小说工程（没有 .novelwarden/），不存历史版本';
    default:
      return '没存下';
  }
}
