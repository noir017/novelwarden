/**
 * 统一入口守卫。**六处各带一部分保护、谁也不认识谁**的局面到此为止。
 *
 * 从前的分布：
 *
 * | 位置 | 带哪些保护 |
 * | --- | --- |
 * | `files/fileOps.ts` | 区界限、同名不覆盖、`.trash` |
 * | `files/fileEditing.ts` | 工程根包含、扩展名白名单、大小上限、内容 hash 乐观锁 |
 * | `files/projectFiles.ts` | 工程根包含、`isProtectedPath`、同名不覆盖 |
 * | `features/creation.ts` | `confirmOverwrite` / `reviewReplace` |
 *
 * 这就是为什么从前不敢给 agent 一个 `write`。八条守卫收进这一份，
 * `workspace/index.ts` 的每个写盘方法全过一遍，**新代码不许绕过这里直接
 * `fs.writeFile`**。
 *
 * | # | 守卫 | 触发时怎么办 |
 * |---|---|---|
 * | 1 | 路径规范化（绝对路径 / `..` 逃逸 / 空串） | `WsError('outOfRoot')` |
 * | 2 | 工程根包含检查（解析成绝对路径再比一次） | `WsError('outOfRoot')` |
 * | 3 | 固定目录保护（改名/删除） | `WsError('protected')` |
 * | 4 | `.trash/` 内容不可**改**（读得到，作者要能找回东西）；历史版本 `.novelwarden/history/`（旧工程 `.novelforge/history/`）写不进去（同样读得到） | `WsError('inTrash')` / `WsError('inHistory')` |
 * | 5 | 大小上限 2MB（读、写各一次） | `WsError('tooLarge')` |
 * | 6 | 同名不覆盖（`mode: 'create'`） | `WsError('exists')` |
 * | 7 | 覆盖前审阅（`reviewReplace` 或确认框） | 用户拒绝 → 调用方 `{skipped:true}` |
 * | 8 | 内容 hash 乐观锁 | `WsConflictError(diskText, diskHash)` |
 *
 * 6 与 8 在换上去的前一刻还会同步再核一遍（{@link guardLanding}）。
 *
 * **区界限不在这里**：`fileOps` 的三区约束（章节挪不进角色目录）是**工程页
 * 的产品承诺**，比这里的工程根约束更严。那一层留在 `fileOps` 里，先判区再
 * 调网关。
 */
import { readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getHost } from '../host';
import { scoped } from '../runtime/logger';
import { hash, isMissingFile, readText } from '../model/fs';
import { decodeFileText } from '../model/textEncoding';
import { LEGACY_NOVEL_DIRS, NOVEL_DIR, NovelProject } from '../model/project';
import { normalizeRel } from './kind';

const log = scoped('工作区');

export type WsErrorCode =
  | 'outOfRoot'
  | 'protected'
  | 'inTrash'
  /** 历史版本（`.novelwarden/history/`，旧工程是 `.novelforge/history/`）里写不进去：那是网关自己存的副本。读得到。 */
  | 'inHistory'
  /** 目录复制进它自己里面。 */
  | 'intoSelf'
  | 'tooLarge'
  | 'exists'
  | 'notFound'
  | 'notFile'
  | 'notUnique'
  | 'conflict';

/** 守卫拒绝的统一形状。`code` 是给调用方分支用的，`message` 直接进 toast。 */
export class WsError extends Error {
  readonly name = 'WsError';
  constructor(
    readonly code: WsErrorCode,
    message: string
  ) {
    super(message);
  }
}

/**
 * 乐观锁失败：磁盘上的内容与调用方的基线不一致。
 *
 * 带上磁盘版本交回前端由用户取舍——**绝不静默覆盖**（AGENTS 第 3 条）。
 */
export class WsConflictError extends WsError {
  constructor(
    readonly diskText: string,
    readonly diskHash: string,
    readonly target?: string
  ) {
    super('conflict', '文件已被外部修改，保存已取消。');
  }
}

/**
 * 单文件大小上限。再大就不进编辑器、也不进网关——一个 textarea 装不下，
 * 塞进模型上下文更是纯烧钱。
 */
export const MAX_EDITABLE_BYTES = 2 * 1024 * 1024;

/**
 * 元数据目录名，从新到旧。旧工程没迁移时数据在旧目录里——**两个都保护**，
 * 免得哪条文件操作把作者还没迁移的那一份整个搬走或删掉。
 */
const METADATA_DIRS = [NOVEL_DIR, ...LEGACY_NOVEL_DIRS];

/**
 * 元数据目录下被代码写死名字的那些子目录。改了名就等于那批数据凭空消失，
 * **而界面上只会显示「还没生成过」**。所以这里列的是全部固定子目录，
 * 不只是作者常看见的那几个。
 */
const METADATA_SUBDIRS = [
  // 批注：一份被批的文件一份（model/annotation.ts）。整个目录搬走或删掉，所有批注一起丢。
  'annotations',
  'characters',
  'lore',
  'summaries',
  // 叙事线：一条线一个文件（model/threadFile.ts）。整个目录搬走或删掉，所有线一起「还没排过」。
  'threads',
  // 场景、卷、中转站三层都已经删掉（见 model/pipeline.ts 的文件头），细纲也从 `plots/`
  // 搬进了 `summaries/`，内置写作技能（`skills/`）也已移除，但老工程磁盘上那几个目录还在，而且是作者的文件。留在这张表里，
  // 免得哪条文件操作把它们整棵删掉——代码不再读它们，不等于可以替作者处置它们。
  'skills',
  'plots',
  'scenes',
  'volumes',
  'manuscripts',
  'sessions',
  '.trash',
  // 历史版本：网关自己存的副本（workspace/history.ts）。整个目录搬走或删掉，所有文件的历史一起没了。
  'history',
  // 存档点（workspace/checkpoints.ts）：内部文件，本来就碰不到；列在这里与历史版本一样多一道保险。
  'checkpoints',
  // 候选稿（workspace/candidates.ts）：同上。
  'candidates',
];

/**
 * 工程的固定目录：改名/搬走会让工程结构散架（章节索引、草稿镜像、
 * 元数据与会话）。
 *
 * 元数据目录按**磁盘上实际存在的那个**（{@link NovelProject.novelDirName}）与两级旧名字一起算：
 * 旧工程没迁移时读写落在旧目录，作者也不该经由文件页把它搬走。
 */
export function isProtectedPath(project: NovelProject, relPath: string): boolean {
  const rel = normalizeRel(relPath);
  if (!rel) {
    return true;
  }
  const fixed = new Set<string>([project.relPath(project.chaptersDir), project.relPath(project.draftsDir)]);
  for (const dir of new Set([...METADATA_DIRS, project.novelDirName])) {
    fixed.add(dir);
    for (const sub of METADATA_SUBDIRS) {
      fixed.add(`${dir}/${sub}`);
    }
  }
  return fixed.has(rel);
}

/** 工程库的文件名。改名前的库（`novelforge.db`）不删，也一样当内部文件。 */
export const DB_FILES = ['novelwarden.db', 'novelforge.db'];
const DB_SUFFIXES = ['', '-wal', '-shm', '-journal'];
/** 三个元数据目录下的两种库文件名（连同 WAL 带出的后缀）。 */
const DB_PATHS = new Set(
  METADATA_DIRS.flatMap((dir) => DB_FILES.flatMap((name) => DB_SUFFIXES.map((suffix) => `${dir}/${name}${suffix}`)))
);

/**
 * Novelwarden 自己的内部文件：工程库（`novelwarden.db` 与 WAL 模式带出的 `-wal` / `-shm`，
 * 旧库 `novelforge.db` 同理）、会话记录、存档点与章节候选稿。
 * 它们不是作品内容，读出来是二进制乱码、对话流水或一堆按 hash 命名的对象，改坏了是整页起不来、存档点退不回去。
 * 所以列目录、搜索里看不见，读当不存在，写、改、搬一律拒绝。存档点只经「存档点」面板看（workspace/checkpoints.ts）；
 * 候选稿是还没核准的正文，搜得到、读得到就会被当成现在的书，只经 `candidate:编号@版本` 点名（workspace/candidates.ts）。
 */
export function isInternalPath(project: NovelProject, rel: string): boolean {
  if (DB_PATHS.has(rel)) {
    return true;
  }
  return [project.sessionsDir, project.checkpointsDir, project.candidatesDir].some((abs) => {
    const dir = project.relPath(abs);
    return rel === dir || rel.startsWith(`${dir}/`);
  });
}

/** 回收站目录（新旧元数据目录都认）。`.trash/` 里躺着刚删掉的东西，不是操作对象。 */
function trashDirs(project: NovelProject): string[] {
  return [...new Set([project.relPath(project.trashDir), ...METADATA_DIRS.map((dir) => `${dir}/.trash`)])];
}

/** 这条路径在回收站里（当前工程的，或旧元数据目录下的）。 */
export function isInTrash(project: NovelProject, rel: string): boolean {
  return trashDirs(project).some((trash) => rel === trash || rel.startsWith(`${trash}/`));
}

/**
 * 这条路径在历史版本里（`.novelwarden/history/`，旧工程是 `.novelforge/history/`；见 workspace/history.ts）。那是一份份旧稿：检索跳过它，
 * 与回收站同一个理由——搜出来的不是现在的书。新旧目录都认。
 */
export function isInHistory(project: NovelProject, rel: string): boolean {
  const history = [
    ...new Set([project.relPath(project.historyDir), ...METADATA_DIRS.map((dir) => `${dir}/history`)]),
  ];
  return history.some((dir) => rel === dir || rel.startsWith(`${dir}/`));
}

/**
 * 守卫 1 + 2：相对路径 → 绝对路径，并保证不逃出工程根。
 *
 * 两道各拦一半：`normalizeRel` 挡的是字面上的越界（`../`、`C:\`、空串），
 * 这里挡的是**归一化之后仍然逃出去**的（`a/../../b`）与工程根自己。
 * 只做逻辑路径包含检查（不解析 symlink）：本机单用户场景下够了，
 * realpath 会让每次读写多一次系统调用。
 *
 * 只收 `root` 而不是整个 `NovelProject`：目录列举（`files/fileTree.ts`）
 * 手里只有一个路径字符串，它要的也正是这一条判据。
 */
export function resolveInRoot(root: string, relPath: string): string {
  const rel = normalizeRel(relPath);
  if (rel === undefined) {
    throw new WsError('outOfRoot', `路径超出工程目录：${relPath}`);
  }
  const base = path.resolve(root);
  const abs = path.resolve(base, rel);
  const back = path.relative(base, abs);
  if (back === '' || back.startsWith('..') || path.isAbsolute(back)) {
    throw new WsError('outOfRoot', `路径超出工程目录：${relPath}`);
  }
  return abs;
}

/** 绝对路径 → 工程内相对路径（正斜杠，跨平台一致）。 */
export function toRelPosix(root: string, absPath: string): string {
  return path.relative(path.resolve(root), absPath).replace(/\\/g, '/');
}

/**
 * 读之前过一遍：返回绝对路径。
 *
 * **回收站里的东西读得到**——作者要能翻进去找回删掉的稿子。不可操作的是
 * 改名/删除/写入，见 `guardMutate` / `guardWrite`。
 */
export async function guardRead(project: NovelProject, relPath: string): Promise<string> {
  const abs = resolveInRoot(project.root, relPath);
  if (isInternalPath(project, normalizeRel(relPath)!)) {
    throw new WsError('notFound', `文件不存在：${relPath}`);
  }

  let stat: import('node:fs').Stats;
  try {
    stat = await fs.stat(abs);
  } catch {
    throw new WsError('notFound', `文件不存在：${relPath}`);
  }
  if (!stat.isFile()) {
    throw new WsError('notFile', `不是文件：${relPath}`);
  }
  if (stat.size > MAX_EDITABLE_BYTES) {
    throw new WsError(
      'tooLarge',
      `文件超过 ${Math.round(MAX_EDITABLE_BYTES / 1024 / 1024)} MB，不读：${relPath}`
    );
  }
  return abs;
}

export interface GuardWriteOptions {
  mode: 'create' | 'overwrite' | 'append';
  /** 乐观锁基线。给了就比对，磁盘变过报冲突。 */
  baseHash?: string;
  /** 要写的内容。给了就一并做大小检查——写超限的东西不该等到落盘才发现。 */
  text?: string;
}

export interface GuardWriteResult {
  abs: string;
  existed: boolean;
  /** 目标已存在时的当前内容。供覆盖审阅比对，省掉调用方再读一次。 */
  current?: string;
}

/**
 * 写之前过一遍。返回绝对路径与「目标是否已存在」。
 *
 * 检查顺序是有意的：越界 → 内部文件 / 回收站 / 历史版本 → 大小 → 存在性 → 同名 → 乐观锁。
 * 先拦最便宜、最致命的，最后才读盘。
 */
export async function guardWrite(
  project: NovelProject,
  relPath: string,
  opts: GuardWriteOptions
): Promise<GuardWriteResult> {
  const abs = resolveInRoot(project.root, relPath);
  const rel = normalizeRel(relPath)!;

  guardArea(project, rel);
  if (opts.text !== undefined && Buffer.byteLength(opts.text, 'utf8') > MAX_EDITABLE_BYTES) {
    throw new WsError('tooLarge', '内容超过大小上限，未写入。');
  }

  let stat: import('node:fs').Stats | undefined;
  try {
    stat = await fs.stat(abs);
  } catch {
    stat = undefined;
  }
  if (stat && !stat.isFile()) {
    throw new WsError('notFile', `目标不是文件：${rel}`);
  }
  if (stat && opts.mode === 'create') {
    throw new WsError('exists', `已存在：${rel}`);
  }

  let current: string | undefined;
  if (stat) {
    current = await readText(abs);
  }

  // 守卫 8：磁盘上的当前 hash 与基线不一致 = 作者在别处改过（或另一个标签页
  // 存过）。**文件被删了不算冲突**，当作新建处理——逐字沿用 fileEditing 的行为。
  if (opts.baseHash && current !== undefined) {
    const diskHash = hash(current);
    if (diskHash !== opts.baseHash) {
      log.warn(
        `写入被拒：${rel} 在磁盘上已被改过`,
        `基线 ${opts.baseHash}，磁盘 ${diskHash}。已把磁盘版本交回调用方由用户取舍，未覆盖。`
      );
      throw new WsConflictError(current, diskHash);
    }
  }

  return { abs, existed: stat !== undefined, current };
}

/**
 * 守卫 6 与 8 在换上去的前一刻再过一遍：{@link guardWrite} 过了之后还要存历史、记账、写临时文件，作者的保存、改名、新建不占
 * 生成位，这期间都插得进来。**同步**，由 `writeFileAtomic` 紧挨着改名调；抛出来就什么都没写。
 *
 * 没给 `baseHash`、也不是新建的不核（调用方本来就没要乐观锁）；文件没了照旧当新建，除非 `mustExist`。
 */
export function guardLanding(
  rel: string,
  guarded: GuardWriteResult,
  opts: Pick<GuardWriteOptions, 'mode' | 'baseHash'> & { mustExist?: boolean }
): void {
  if (opts.mode !== 'create' && !opts.baseHash && !opts.mustExist) {
    return;
  }
  let now: string | undefined;
  try {
    now = decodeFileText(readFileSync(guarded.abs));
  } catch (err) {
    if (!isMissingFile(err)) {
      throw err;
    }
  }
  if (now === undefined) {
    if (opts.mustExist) {
      throw new WsError('notFound', `找不到：${rel}`);
    }
    return;
  }
  if (opts.mode === 'create') {
    throw new WsError('exists', `已存在：${rel}`);
  }
  // 比的是守卫当时读到的那一份（审阅过的是审阅时最新的那一份），不是调用方更早的基线。
  if (opts.baseHash && (guarded.current === undefined || hash(now) !== hash(guarded.current))) {
    log.warn(`写入被拒：${rel} 在落盘前一刻被改过`, '已把磁盘版本交回调用方由用户取舍，未覆盖。');
    throw new WsConflictError(now, hash(now));
  }
}

/**
 * 写、建、复制的落点共用的一道：这三处**不是作者的操作对象**，什么都写不进去——
 *
 * - Novelwarden 自己的内部文件（会话、工程库、存档点、候选稿）：`protected`
 * - 回收站：`inTrash`（里面躺着删掉的东西，往里写等于伪造一份「删掉过的」）
 * - 历史版本：`inHistory`（网关自己存的副本；往里塞文件，「历史」面板里就多出一份作者从没存过的「旧版」）
 *
 * 三处都**读得到**（内部文件除外，它们读当不存在）：回收站与历史版本是作者找回东西的地方。
 */
function guardArea(project: NovelProject, rel: string): void {
  if (isInternalPath(project, rel)) {
    throw new WsError('protected', `「${rel}」是 Novelwarden 自己的内部文件，不能写。`);
  }
  if (isInTrash(project, rel)) {
    throw new WsError('inTrash', `回收站里的内容不能写：${rel}`);
  }
  if (isInHistory(project, rel)) {
    throw new WsError('inHistory', `历史版本是网关自己存的副本，不能往里写：${rel}`);
  }
}

/**
 * 新建一个东西（目录，或复制出来的一份）之前过一遍：越界、写不进去的三处（{@link guardArea}）、落点上已经有东西。
 * 与 `guardWrite` 的 `mode: 'create'` 同一套，只是**落点上有什么都算同名**——目录也算（`guardWrite` 把它报成
 * `notFile`，对「建一个目录」「复制一个目录过去」来说那句话说反了）。返回绝对路径。
 */
export async function guardCreate(project: NovelProject, relPath: string): Promise<string> {
  const abs = resolveInRoot(project.root, relPath);
  const rel = normalizeRel(relPath)!;
  guardArea(project, rel);
  try {
    await fs.lstat(abs);
  } catch {
    return abs;
  }
  throw new WsError('exists', `已存在：${rel}`);
}

/**
 * 复制的来源过一遍：在工程内、存在、不是符号链接、不是固定目录（整个 `chapters/`、`.novelwarden/` 这种复制一份出来只是一堆
 * 重号的章，与文件页从前的规矩一样不收）、不是内部文件（会话与工程库读当不存在，也就复制不出来）。
 *
 * **回收站与历史版本里的东西可以复制出来**：复制只读来源，读得到就复制得出来——这是在工程里找回一份的入口，
 * 回收站与历史一个字节都不动（搬出来仍然不行，那是改回收站，见 `guardMutate`）。
 */
export async function guardCopySource(
  project: NovelProject,
  relPath: string
): Promise<{ abs: string; rel: string; isDir: boolean }> {
  const abs = resolveInRoot(project.root, relPath);
  const rel = normalizeRel(relPath)!;
  if (isProtectedPath(project, rel)) {
    throw new WsError('protected', `「${rel}」是工程的固定目录，不能整个复制。`);
  }
  if (isInternalPath(project, rel)) {
    throw new WsError('protected', `「${rel}」是 Novelwarden 自己的内部文件，不能复制。`);
  }
  let stat: import('node:fs').Stats;
  try {
    stat = await fs.lstat(abs);
  } catch {
    throw new WsError('notFound', `找不到：${rel}`);
  }
  // 符号链接不跟：链到工程外的东西不该被抄进工程（守卫 2 只比逻辑路径，不解析链接）。
  if (stat.isSymbolicLink()) {
    throw new WsError('notFile', `「${rel}」是符号链接，不复制。`);
  }
  return { abs, rel, isDir: stat.isDirectory() };
}

/**
 * 改名/移动/删除之前过一遍。比读多两条：保护路径、回收站。
 *
 * 目录也是合法对象（搬 `chapters/卷一/` 是正常操作），所以不判 `isFile`。
 */
export async function guardMutate(project: NovelProject, relPath: string): Promise<string> {
  const abs = resolveInRoot(project.root, relPath);
  const rel = normalizeRel(relPath)!;

  if (isProtectedPath(project, rel)) {
    throw new WsError('protected', `「${rel}」是工程的固定目录，不能改名或搬走。`);
  }
  if (isInternalPath(project, rel)) {
    throw new WsError('protected', `「${rel}」是 Novelwarden 自己的内部文件，不能改名、搬走或删除。`);
  }
  if (isInTrash(project, rel)) {
    throw new WsError('inTrash', `回收站里的内容不能操作：${rel}`);
  }
  try {
    await fs.stat(abs);
  } catch {
    throw new WsError('notFound', `找不到：${rel}`);
  }
  return abs;
}

/**
 * 覆盖前审阅。返回「可以写了吗」，以及要写的是哪一份。
 *
 * 有 `reviewReplace` 的宿主开 diff：插件是 diff 编辑器，作者能逐行看清改了什么；独立版是
 * 段级 diff / 合并视图（五期 W11），作者可以逐段挑、手改，交回来的 `text` 就是他挑过的那一份，
 * 写它而不是新版全文。没有的宿主退化成一个带字数对比的确认框。**都没有确认就不写。**
 *
 * 内容一模一样时不问——一字未变还弹个框，只会让人以为自己点错了。
 *
 * `landed` 原样交给宿主：作者挑过的那一份之后写成了没有（`Host.reviewReplace`）。`discarded` 是作者说了不要（关掉、断线太久不算）。
 *
 * 逐字搬自 `features/creation.ts` 的 `confirmOverwrite`：那两句文案
 * （`「${what}」已经有内容了，用新版本覆盖？`、`现有 N 字，新版 M 字`）
 * **是产品承诺的一部分，不要改措辞**。
 */
export async function reviewOverwrite(
  what: string,
  relPath: string,
  current: string,
  next: string,
  landed?: Promise<boolean>
): Promise<{ ok: boolean; text?: string; discarded?: boolean }> {
  if (current.trim() === next.trim()) {
    return { ok: true };
  }

  const host = getHost();
  // `reviewOverwrite` 只由 `Workspace.write` 在写前快照与 `ChangeJournal` 作用域内调用，
  // 因此可显式授权外部 agent 覆盖自动代答（第 25 条）。
  const answer = host.reviewReplace
    ? await host.reviewReplace(what, current, next, relPath, { merge: true, landed, agentApply: true })
    : undefined;
  if (typeof answer === 'object') {
    // 作者在合并视图里挑过：挑完与现有的一字不差（全保留原样）也照样算「写了」——落盘是幂等的。
    log.info(`按合并结果覆盖${what}`, `${answer.merged.length} 字（新版 ${next.length} 字，现有 ${current.length} 字）`);
    return { ok: true, text: answer.merged };
  }
  const verdict = host.reviewReplace
    ? answer
    : await host
        .confirm(`「${what}」已经有内容了，用新版本覆盖？`, ['覆盖', '保留原样'], {
          modal: true,
          detail: `现有 ${current.length} 字，新版 ${next.length} 字。\n${relPath}`,
          agentAction: '覆盖',
        })
        .then((pick) => (pick === '覆盖' ? 'apply' : pick === '保留原样' ? 'discard' : undefined));

  if (verdict !== 'apply') {
    log.info(`未覆盖${what}`, verdict === 'discard' ? '用户选择保留原样' : '用户取消');
    return { ok: false, discarded: verdict === 'discard' };
  }
  return { ok: true };
}
