import * as crypto from 'crypto';
import { type Stats, renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { decodeFileText } from './textEncoding';

export function hash(text: string): string {
  return crypto.createHash('sha1').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
}

/** 中文按字符计，英文按词计，粗略但稳定。 */
export function countWords(text: string): number {
  const stripped = text.replace(/\s+/g, '');
  const cjk = (stripped.match(/[一-鿿㐀-䶿]/g) ?? []).length;
  const words = (text.match(/[A-Za-z0-9']+/g) ?? []).length;
  return cjk + words;
}

export function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

export function sanitizeFileName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || '未命名'
  );
}

/**
 * 角色卡、设定、叙事线、章的名字**就是文件名词干**（名字只存一处，docs/design/specs/2026-12-18-name-from-filename-design.md）。
 * 能原样当文件名的名字才收：去掉首尾空白后，文件名清洗前后一字不差。清洗会删字、换空格、截断的名字
 * （`A/B`、`John Smith`、超过 60 字）一律不收——收了就会出现「名字是一个、文件名是另一个」的两份。
 */
export function isFileSafeName(name: string): boolean {
  const t = name.trim();
  return t !== '' && sanitizeFileName(t) === t;
}

/**
 * 机器新建一张角色卡 / 一条设定的落点（区目录 `dirAbs` 下，`prefix` 是子目录或分类，如 `地点/`）：名字清洗成能当文件名的
 * 样子，清洗后的就是它的名字。这个文件已经在了给 undefined——**不覆盖、不加 `-2` 另起**（加了后缀就成了另一个名字），
 * 由调用方说一句、跳过。
 */
export async function newObjectSlug(
  dirAbs: string,
  name: string,
  prefix = ''
): Promise<{ slug: string; name: string } | undefined> {
  const clean = sanitizeFileName(name.trim());
  const slug = `${prefix}${clean}`;
  return (await exists(path.join(dirAbs, `${slug}.md`))) ? undefined : { slug, name: clean };
}

/** 名字不能原样当文件名时给作者 / agent 看的一句话（{@link isFileSafeName} 的反面）。 */
export function fileNameProblem(name: string): string | undefined {
  const t = name.trim();
  if (!t) {
    return '名字不能为空';
  }
  if (isFileSafeName(t)) {
    return undefined;
  }
  return t.length > 60
    ? '名字最长 60 字（名字就是文件名）'
    : '名字就是文件名：不能含 \\ / : * ? " < > | 与空白，也不能以 - 开头或结尾';
}

export async function exists(absPath: string): Promise<boolean> {
  try {
    await fs.stat(absPath);
    return true;
  } catch {
    return false;
  }
}

/** 读一份文字文件，认 GBK（textEncoding.ts）。作者的文件不要直接 `readFile(…, 'utf8')`。 */
export async function readText(absPath: string): Promise<string> {
  return decodeFileText(await fs.readFile(absPath));
}

/**
 * 读一个**可能不存在**的文件：读不到就给 undefined，不抛。
 *
 * 取代 `exists()` + `readText()` 两步走：那样每个文件要两次系统调用（工程页
 * 刷新时每章的细纲与摘要各占一次多余的 stat），而且中间那一瞬文件被删掉的话
 * 仍然会抛——作者随时在手改文件，这条竞态是真的会发生的。
 *
 * 「读不到」包含三种：不存在（ENOENT）、路径中间那一段不是目录（ENOTDIR）、
 * 目标本身是个目录（EISDIR）。对调用方它们是同一件事——**这一章没有这份产物**，
 * 而作者手里真的可能出现一个叫 `001-楔子.md` 的目录。其余错误（权限、编码）
 * 照常上抛：那些是调用方该知道的事，不该被悄悄当成「没有」。
 */
export async function readTextIfExists(absPath: string): Promise<string | undefined> {
  try {
    return await readText(absPath);
  } catch (err) {
    if (isMissingFile(err)) {
      return undefined;
    }
    throw err;
  }
}

/** 这个错误说的是「没有这份文件」（{@link readTextIfExists} 的三种）。 */
export function isMissingFile(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR';
}

/** 一份文件动没动过的戳：大小 + mtime + ctime。写过、改过名的 ctime 一定变（`utimes` 改不了它）。 */
export function fileStamp(st: Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs'>): string {
  return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
}

export async function writeText(absPath: string, text: string, opts: { durable?: boolean } = {}): Promise<void> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await writeFileAtomic(absPath, text, opts);
}

/** {@link writeFileAtomic} 的临时文件名：`.` 开头、`.nwtmp` 结尾，章节扫描、角色卡扫描与文件监听都不认它。 */
export const TMP_FILE_RE = /(^|[\\/])\.[^\\/]*\.nwtmp$/;
const TMP_ID_BYTES = 6;
/** 同一批文件写成 git 的 glob，不管在哪一级目录。只认本程序起的那种名字（12 位十六进制）：作者自己叫 `.草稿.nwtmp` 的不算。 */
export const TMP_FILE_GLOB = `**/.${'[0-9a-f]'.repeat(TMP_ID_BYTES * 2)}.nwtmp`;

/**
 * 整份覆盖一个文件，**写到一半失败时原来那份一个字节不动**：先写同目录的临时文件、落盘，再改名盖过去。
 * 直接 `writeFile` 是先截断再写，磁盘写满、断电、进程被杀都会把旧稿变成半截新稿。
 *
 * - 目标是符号链接：写到它指着的那份，链接留着。原来的权限位照旧（新文件用 `mode`，不给就是系统缺省）。
 * - 临时文件建不了、或改名换不过去（目录只读而文件可写、单个文件挂载进容器、Windows 上一直被别的程序占着）：
 *   退回直接写——那几种情况从前写得成，不能因为要更稳反而存不下。**空间不够不退回**，那正是要保住旧稿的时候。
 * - `durable`（缺省是）：改名之前先强制落盘，断电也不会只剩一个空文件。每次几毫秒，Windows 上几十毫秒；写得勤、丢掉最后
 *   一瞬也无妨的（对话记录）传 `false`——照样不会留半截，只是断电时可能退回上一次存的。
 * - `beforeSwap`：盖过去的前一刻再核一遍原来那份，抛出来就不换、旧稿不动。它与改名在同一个同步步骤里，本进程别处的保存、改名
 *   插不进来；提前核、再等几次读写才换，中间存进来的字就被盖掉了。
 */
export async function writeFileAtomic(
  absPath: string,
  data: string | Buffer,
  opts: { mode?: number; durable?: boolean; beforeSwap?: () => void } = {}
): Promise<void> {
  const target = await fs.realpath(absPath).catch(() => absPath);
  const before: Stats | undefined = await fs.stat(target).catch(() => undefined);
  const mode = before ? before.mode & 0o777 : opts.mode;
  const direct = () => fs.writeFile(target, data, { encoding: 'utf8', ...(mode !== undefined ? { mode } : {}) });
  const tmp = path.join(path.dirname(target), `.${crypto.randomBytes(TMP_ID_BYTES).toString('hex')}.nwtmp`);
  try {
    const handle = await fs.open(tmp, 'wx', mode);
    try {
      await handle.writeFile(data, 'utf8');
      // `open` 的 mode 会被 umask 削掉几位：原来是 0664 的别悄悄变成 0644。
      if (before) {
        await handle.chmod(mode!).catch(() => undefined);
      }
      if (opts.durable !== false) {
        await handle.datasync().catch(() => undefined);
      }
    } finally {
      await handle.close();
    }
    await renameOver(tmp, target, opts.beforeSwap);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    if (!CANNOT_SWAP.has((err as NodeJS.ErrnoException)?.code ?? '')) {
      throw err;
    }
    opts.beforeSwap?.();
    await direct();
  }
}

/** 改名被占用时每次等多久再试（毫秒），一共约半秒。 */
const RENAME_RETRY_MS = [10, 20, 40, 80, 160, 200];

/**
 * 改名盖过去。Windows 上目标正被谁读着（自己的另一次读、杀毒软件、同步盘）时会报「没有权限 / 被占用」，多半几毫秒就放开：
 * 先等一等再试。马上退回直接写的话，正在读的那一方就会读到半截。`check` 每次试之前都重跑，紧接着同步改名。
 */
async function renameOver(from: string, to: string, check?: () => void): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      if (check) {
        check();
        renameSync(from, to);
      } else {
        await fs.rename(from, to);
      }
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? '';
      if (i >= RENAME_RETRY_MS.length || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS[i]));
    }
  }
}

/** 换不过去、但直接写多半写得成的那几种错（见 {@link writeFileAtomic}）。 */
const CANNOT_SWAP: ReadonlySet<string> = new Set(['EACCES', 'EPERM', 'EBUSY', 'EXDEV', 'EROFS', 'ENOTSUP', 'EINVAL']);

/** 扫描时跳过的目录名。 */
export function isIgnoredDir(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules';
}

