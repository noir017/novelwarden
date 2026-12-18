import * as path from 'node:path';

/**
 * 「什么文件算章节」的唯一定义。
 *
 * 纯函数、无 I/O，因此扫描器（model/project.ts）、内置编辑器的可编辑判定
 * （core/files/fileEditing.ts）、独立版的文件监听（standalone/fileHost.ts）
 * 三处共用同一份规则，不会各写一遍再慢慢跑偏。
 *
 * 规则：**数字前缀 + 扩展名不在二进制黑名单里 + 标题不是笔记**。
 *
 * 用黑名单而不是白名单，是因为正文的花样挡不完——作者可能从别处导入
 * `.txt`，可能存成无扩展名，也可能用 `.json` 存一份结构化稿。这些都该是
 * 章节。反过来「打开必然是乱码」的那批（图片、音视频、压缩包、Office
 * 文档、可执行文件）是可枚举的，把它们挡在外面就够了——否则往 chapters/
 * 里丢一张 `001-封面.png` 就会凭空多出「第 1 章」，还会被 utf8 读成乱码
 * 塞进 LLM 上下文。
 *
 * 笔记同理：作者顺手在卷目录里放 `047 细纲.txt`、`048 作话.txt`，那是作者视角的文字，
 * 当成正文会被提取角色读成「反派」「主角」两个人，同号时还会顶掉真正的第 47 章
 * （空格排在 `-` 前面，流水线认路径排序第一份）。
 */

/** 不当作章节正文的扩展名。小写、含点。 */
export const NON_CHAPTER_EXTENSIONS: ReadonlySet<string> = new Set([
  // 图片
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg',
  '.tif', '.tiff', '.avif', '.heic',
  // 音视频
  '.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a',
  '.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv',
  // 压缩包
  '.zip', '.rar', '.7z', '.gz', '.tar', '.bz2', '.xz',
  // 富文档容器（.rtf 刻意不列：它是 ASCII 标记，编辑器打得开）
  '.docx', '.doc', '.pdf', '.odt', '.epub', '.mobi', '.azw3',
  '.xls', '.xlsx', '.ppt', '.pptx',
  // 字体
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  // 可执行 / 二进制
  '.exe', '.dll', '.so', '.dylib', '.bin', '.msi', '.apk',
  '.jar', '.class', '.wasm', '.pyc',
  // 数据库
  '.db', '.sqlite', '.sqlite3',
]);

/**
 * 笔记的标题：去掉序号后**整个**标题就是这几个词之一（可以再带个编号，`细纲2`）。
 * 不按前缀、后缀认——「设定崩塌」「草稿纸上的名字」「大纲之外」都是真章节。
 */
const NOTE_STEM = /^(细纲|大纲|提纲|作话|笔记|备忘|设定|草稿|备份|灵感|notes?|outline)\d*$/i;

/** markdown 家族。只有这一族开头的 `# 标题` 当标题行剥掉（数字数、喂上下文时），不当章名。 */
const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.markdown']);

export interface ChapterFileName {
  order: number;
  /** 去掉序号前缀与扩展名后的词干，可能为空（如 `003.md`）。 */
  stem: string;
  /** 小写扩展名，含点；无扩展名为 ''。 */
  ext: string;
}

/**
 * 文件名 → 章节信息。无数字前缀、扩展名在黑名单里、或标题是笔记（`047 细纲.txt`），返回 undefined。
 *
 * 必须**先剥扩展名再匹配序号前缀**：前缀分隔符里含 `.`，直接对整个文件名
 * 跑正则的话，`003.md` 会被吃成「序号 003 + 词干 md」。
 *
 * 边角：`001.楔子` 会被 path.extname 认成扩展名 `.楔子`——它不在黑名单里，
 * 于是解析为第 1 章、词干为空、标题回落「第 1 章」。够合理，不额外处理。
 */
export function parseChapterFileName(fileName: string): ChapterFileName | undefined {
  const ext = path.extname(fileName).toLowerCase();
  if (ext && NON_CHAPTER_EXTENSIONS.has(ext)) {
    return undefined;
  }
  const base = ext ? fileName.slice(0, fileName.length - ext.length) : fileName;
  const m = /^(\d{1,5})[-_.\s]*(.*)$/.exec(base);
  if (!m || NOTE_STEM.test(m[2].trim())) {
    return undefined;
  }
  return { order: Number(m[1]), stem: m[2], ext };
}

export function isChapterFileName(fileName: string): boolean {
  return parseChapterFileName(fileName) !== undefined;
}

/**
 * 新建一章的文件名：`NNN-词干.txt`，没有词干就是 `NNN.txt`（{@link parseChapterFileName} 的逆运算）。
 *
 * 词干由调用方先清洗好（`sanitizeFileName`；回落标题「第 N 章」不进文件名）。`Workspace.createChapter` 与 MCP 预先算
 * 落点（tools/novel/locator.ts）都用它，算出来的路径与真正落盘的才逐字一致。前缀补到三位，与 `model/fs.ts` 的 `pad3`
 * 同一个规矩（这里不引 fs.ts：本文件保持零依赖）。
 */
export function chapterFileName(no: number, safeStem: string, ext = '.txt'): string {
  const prefix = String(no).padStart(3, '0');
  return safeStem ? `${prefix}-${safeStem}${ext}` : `${prefix}${ext}`;
}

export function isMarkdownExt(ext: string): boolean {
  return MARKDOWN_EXTENSIONS.has(ext.toLowerCase());
}

export function isMarkdownPath(relPath: string): boolean {
  return isMarkdownExt(path.extname(relPath));
}
