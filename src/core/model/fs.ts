import * as crypto from 'crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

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

export async function readText(absPath: string): Promise<string> {
  return fs.readFile(absPath, 'utf8');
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
    return await fs.readFile(absPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      return undefined;
    }
    throw err;
  }
}

export async function writeText(absPath: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, text, 'utf8');
}

/** 扫描时跳过的目录名。 */
export function isIgnoredDir(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules';
}

