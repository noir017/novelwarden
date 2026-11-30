/**
 * `NovelProject`：数据访问层，只读——写盘全在 `core/workspace/`（第 7 条）。
 *
 * - 新工程的脚手架：`scaffold` 建固定目录、`createManifest` 写 manifest（按设计不走网关）；空模板的落点与内容
 *   `newProjectTemplates` 是纯数据，写模板经网关的 `Workspace.initializeProject`。不放示例角色卡。
 * - 章节索引（manifest v1）、架构的读取（`readBookConfig` / `readSettingDoc` / `settingFilled`）。
 * - 细纲按路径配对（第 8 条）：`listPlots` 递归扫 `summaries/`；`plotPathForChapter` / `plotMirrorOf` 算正文的镜像、
 *   `chapterPathForPlot` 反推；`plotOfChapter` / `plotFor` / `getPlot` 有正文只认镜像那一份、没有正文按章号认计划，
 *   `resolvePlot` 不冒认别的正文的细纲。新一章落点 `subdirForNewChapter` / `plotPathOfNo`：跟上一章同一个子目录，
 *   接在最后、又有一卷还空着时落进那一卷；分卷 `listVolumes` 是章节根下的一级目录。
 * - 定稿的查询：`finalizedPlotOf`（`sourceHash` 对得上正文才算），`staleChapters` / `finalizedFacts` 都从它取。
 * - 草稿按章节路径镜像、`nextPlotNo` / `nextChapterNo`、`.novelforge` / `.novel` → `.novelwarden` 的迁移检测、
 *   各区目录的递归扫描，以及回收站落点 `trashPathFor`（保留原相对路径、同名加序号，第 6 条；放在这一层是因为
 *   `model/` 不能依赖网关）。
 */
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readConfig } from '../config';
import {
  CHARACTER_SECTION_KEYS,
  Chapter,
  CharacterCard,
  CharacterSections,
  LoreEntry,
  MANIFEST_VERSION,
  NovelConfig,
  ProjectManifest,
} from './types';
import {
  asArray,
  asNumber,
  asNumberArray,
  asString,
  extractH1,
  parseMarkdown,
  pickSections,
  stringifyFrontmatter,
  stringifySections,
  stripH1,
} from './markdown';
import { isChapterFileName, isMarkdownExt, isMarkdownPath, parseChapterFileName } from './chapterFile';
import { Plot, isPlotFileName, parsePlotFile, parsePlotFileName, plotFileName } from './plotFile';
import { loreCategoryOfSlug } from './loreFile';
import { outlineEntriesOf, renderOutline, renderOutlineDoc } from './outlineFile';
import {
  BookConfig,
  SETTING_FILE_DOCS,
  SettingDocFile,
  SettingFileDoc,
  isSettingFilled,
  parseBookConfig,
  parseSettingDoc,
  settingTemplate,
} from './settingFile';
import { SettingDoc, isFallbackChapterTitle, isLoreListFilled } from './pipeline';
import { TIMELINE_NAME, ThreadBook, ThreadsMark, UNFILED_NAME, parseThreadFile, parseUnfiledFile, threadsMarkOf } from './threadFile';
import { parseTimelineFile } from './timelineFile';
import {
  countWords,
  exists,
  hash,
  isIgnoredDir,
  readText,
  readTextIfExists,
  sanitizeFileName,
  writeText,
} from './fs';
import { FinalizedFacts, parseContinuityFacts } from './continuity';
import { normalizeGender } from './gender';
import { SENSITIVE_FILE_NAME } from './sensitiveWords';

/**
 * 元数据目录名。新工程只建这一个。
 *
 * 改名（2026-11）之前的工程还在 `.novelforge/`（0.2.x）或 `.novel/`（0.1.x）里：
 * 读写仍落在旧目录，迁移要作者确认，**绝不在旁边新建第二个元数据目录**。
 */
export const NOVEL_DIR = '.novelwarden';
/** 旧工程的元数据目录名，从新到旧。 */
export const LEGACY_NOVEL_DIRS = ['.novelforge', '.novel'] as const;
const MANIFEST_FILE = 'project.json';
/** 导出全文的目录名（工程根下）。 */
const EXPORT_DIR = '导出';

/** 递归扫描的深度上限。防御性的：正常工程不会有这么深的卷/册嵌套。 */
const MAX_TREE_DEPTH = 8;

/**
 * 小说工程的数据访问层。
 *
 * 约定：所有 read* 方法每次都读盘（作者随时可能在编辑器里手改文件），
 * 只有章节列表做了一层缓存，由 FileSystemWatcher 主动失效。
 *
 * ## 一条轴，细纲镜像正文的路径
 *
 * 细纲（`summaries/` 下）**镜像正文在章节根下的相对路径**，扩展名换成 `.md`：
 * `chapters/第一卷/003-深处.txt` ↔ `summaries/第一卷/003-深处.md`，与草稿（`drafts/`）同一套镜像。
 * 有正文的章**按路径**认它的细纲（{@link plotPathForChapter}），定稿反向更新的也是这一份；
 * 还没有正文的章只有细纲，按文件名的章号认，正文照它的路径反推着落（{@link chapterPathForPlot}）。
 * 章号仍取文件名数字前缀，界面上一律称「第 N 章」。
 *
 * 从前规划的单位是「剧情段」、发布的单位是章，两条轴之间隔着一个中转站（`manuscripts/`）；
 * 一章一纲之后那一层删掉了。细纲从前另放在 `plots/`、定稿另写一份单章摘要，两份并成一份之后
 * `plots/` 也不读了。老工程磁盘上的 `volumes/`、`manuscripts/`、`plots/` 一个字节都不动，
 * 这里只是不再读它们。
 *
 * 架构层的三份文档（`config.md` / `premise.md` / `world.md`）与大纲、文风同级，
 * 格式定义在 model/settingFile.ts。
 *
 * 章节 / 角色 / 设定三个目录都是**递归扫描**的：作者可以按卷、按阵营
 * 分子目录整理。角色 / 设定只认 `.md`（那是插件自己的数据格式）；章节
 * 则认「数字前缀 + 非二进制扩展名」的任意文件（见 model/chapterFile.ts）。
 * 章节的顺序始终由文件名的数字前缀决定，与它在哪一层无关。
 */
export class NovelProject {
  private chapterCache: Chapter[] | undefined;
  private plotCache: Plot[] | undefined;

  /**
   * 正在进行的 `listChapters()` / `listPlots()`。
   *
   * 缓存只在扫完之后才填得上，所以**并发**的两个调用方都会看到空缓存，
   * 各扫一遍全书。`buildProjectTree` 正是这样：`Promise.all` 里
   * `listChapters()` 与 `buildPipelineIndex()` 同时起跑，五百章工程于是
   * 把细纲读了两遍（流水线一遍、出场索引一遍）。记住这个在途的
   * promise，让后来者搭同一班车。
   */
  private chapterScan: Promise<Chapter[]> | undefined;
  private plotScan: Promise<Plot[]> | undefined;

  /**
   * 缓存的世代号。`invalidate()` 让它 +1。
   *
   * 光把 `*Scan` 清空不够：在途的那一轮**仍会跑完**，然后把变更之前的
   * 结果写进缓存，于是刚改过的东西又被旧数据盖回去。扫描结束时比一下世代号，
   * 对不上就只把结果给等它的人，不落缓存。两条轴共用一个号：`invalidate()`
   * 本来就是「磁盘变过了」这一件事，分开记没有意义。
   */
  private generation = 0;

  /** 解析出来的元数据目录名（见 {@link resolveNovelDirName}）。目录不在了就重新解析。 */
  private novelDirCache: string | undefined;

  private constructor(public readonly root: string) {}

  /** 以某目录为工程根打开实例（不做初始化检查）。 */
  static open(root: string): NovelProject {
    return new NovelProject(path.resolve(root));
  }

  // ---------------------------------------------------------------- 路径

  get config(): NovelConfig {
    return readConfig();
  }

  get chaptersDir(): string {
    return path.join(this.root, this.config.chaptersDir);
  }

  /**
   * 草稿根目录。与 chapters/ 平级的兄弟目录，**不从 chaptersDir 派生**——
   * 作者把正文目录改名成 `正文/` 时，草稿仍然落在 `drafts/` 下。
   */
  get draftsDir(): string {
    return path.join(this.root, this.config.draftsDir);
  }

  /**
   * 导出全文的落点（`features/exportBook.ts`，2026-10-24）：工程根下的 `导出/`，一本书一份 `<书名>.txt`。不是固定目录，
   * 用到才建；不扫章节、不进「导入原稿」的清单——导出的那份是照章节现拼的副本。
   */
  get exportDir(): string {
    return path.join(this.root, EXPORT_DIR);
  }

  /**
   * 元数据目录（`.novelwarden/`，旧工程是 `.novelforge/` 或 `.novel/`）。
   *
   * 解析规则见 {@link resolveNovelDirName}：已存在的目录优先，新名字只给还没初始化的工程用。
   * 所有读写路径（细纲、角色卡、设定、会话、回收站……）都从这里派生，旧工程因此原地可读写。
   */
  get novelDir(): string {
    return path.join(this.root, this.resolveNovelDirName());
  }

  /** 这个工程的元数据目录用的是哪个名字（`.novelwarden` / `.novelforge` / `.novel`）。 */
  get novelDirName(): string {
    return this.resolveNovelDirName();
  }

  /**
   * 元数据目录名的解析：**已经存在的那个优先**，从新到旧。
   *
   * - 旧工程没迁移：`.novelforge/`（0.2.x）或 `.novel/`（0.1.x）还在，读写就落在那儿，
   *   绝不在旁边新建一个空的 `.novelwarden/`（第 3 条：不静默覆盖）。
   * - 一个都没有：给新名字，初始化（`scaffold` / `createManifest`）才把它建出来。
   *
   * 解析结果缓存在实例上，`invalidate()` 清掉（磁盘变过了）；没有目录时不缓存，
   * 初始化建出目录之后下一次就能认到。
   */
  private resolveNovelDirName(): string {
    if (this.novelDirCache !== undefined) {
      return this.novelDirCache;
    }
    for (const name of [NOVEL_DIR, ...LEGACY_NOVEL_DIRS]) {
      if (fsSync.existsSync(path.join(this.root, name))) {
        this.novelDirCache = name;
        return name;
      }
    }
    return NOVEL_DIR;
  }

  get manifestPath(): string {
    return path.join(this.novelDir, MANIFEST_FILE);
  }

  get stylePath(): string {
    return path.join(this.novelDir, 'style.md');
  }

  /**
   * 情节大纲的**身份**：磁盘上没有这份文件，大纲是各章细纲「梗概」的汇总（{@link readOutline}）；这个路径给编辑器标签、
   * MCP 的读写与 `@` 引用认它，网关接住它的读写（docs/design/plans/2026-10-22-outline-from-plots.md）。老工程磁盘上若还有
   * 一份 `outline.md`，不读、不动。
   */
  get outlinePath(): string {
    return path.join(this.novelDir, 'outline.md');
  }

  /**
   * 叙事线（2026-10-20 重做）：一条线一个文件 `threads/<线名>.md`，格式见 model/threadFile.ts。可选：没有这个目录
   * 就是还没排过，初始化时不建。七期那一份 `threads.md` 不再认（判 `other`，不读、不显示、不删）。
   */
  get threadsDir(): string {
    return path.join(this.novelDir, 'threads');
  }

  /** 挂不上哪一条线的伏笔（`threads/未归属的伏笔.md`）。保留名：排线、定稿都不许用它当线名。 */
  get unfiledPath(): string {
    return path.join(this.threadsDir, `${UNFILED_NAME}.md`);
  }

  /** 故事时间（`threads/时间线.md`，2026-10-24，格式见 model/timelineFile.ts）。也是保留名。同步时第一次推出时间才建。 */
  get timelinePath(): string {
    return path.join(this.threadsDir, `${TIMELINE_NAME}.md`);
  }

  /**
   * 本工程的写作技能（`.novelwarden/skills/<名字>/SKILL.md`）。可选：作者手放进来的，
   * 初始化时不建。我的技能库在工程外（`~/.novelwarden/skills/`），见 core/skills/。
   */
  get skillsDir(): string {
    return path.join(this.novelDir, 'skills');
  }

  /** 这个工程每个阶段绑了哪份技能（`.novelwarden/skills.json`）。没绑过就没有这份文件。 */
  get skillBindingsPath(): string {
    return path.join(this.novelDir, 'skills.json');
  }

  /**
   * 自定义敏感词表（`.novelwarden/sensitive.txt`，格式见 `model/sensitiveWords.ts`）。可选：作者在内置编辑器里点
   * 「编辑敏感词表…」时才建。只给编辑器的写作体检用，不进生成链。
   */
  get sensitivePath(): string {
    return path.join(this.novelDir, SENSITIVE_FILE_NAME);
  }

  get charactersDir(): string {
    return path.join(this.novelDir, 'characters');
  }

  get loreDir(): string {
    return path.join(this.novelDir, 'lore');
  }

  /** `summaries/`：一章一份的细纲，外加全文大纲 `global.md`。 */
  get summariesDir(): string {
    return path.join(this.novelDir, 'summaries');
  }

  /**
   * 细纲（`.novelwarden/summaries/`）。一章一份，**镜像正文的相对路径**：`chapters/第一卷/012-夜入青云.md`
   * 的细纲是 `summaries/第一卷/012-夜入青云.md`。各级子目录里数字开头的 `.md` 都是细纲，根下的
   * `global.md` 是全文大纲。老工程的 `plots/` 不再扫描——那些文件一个字节都不动。
   */
  get plotsDir(): string {
    return this.summariesDir;
  }

  /** 小说配置（`.novelwarden/config.md`）：类型、卖点、规模参数。 */
  get configPath(): string {
    return path.join(this.novelDir, 'config.md');
  }

  /** 故事前提（`.novelwarden/premise.md`）。 */
  get premisePath(): string {
    return path.join(this.novelDir, 'premise.md');
  }

  /** 世界观（`.novelwarden/world.md`）。 */
  get worldPath(): string {
    return path.join(this.novelDir, 'world.md');
  }

  /** 架构文档的绝对路径。角色图谱、设定清单没有自己的文件，给的是角色目录、设定目录。 */
  settingPath(doc: SettingDoc): string {
    switch (doc) {
      case 'config':
        return this.configPath;
      case 'premise':
        return this.premisePath;
      case 'world':
        return this.worldPath;
      case 'characters':
        return this.charactersDir;
      case 'lore':
        return this.loreDir;
    }
  }

  get sessionsDir(): string {
    return path.join(this.novelDir, 'sessions');
  }

  /** 删除的东西搬这里，不真删。落点（保留原相对路径、同名加序号）见 {@link trashPathFor}，会话删除也用它。 */
  get trashDir(): string {
    return path.join(this.novelDir, '.trash');
  }

  /**
   * 历史版本（`.novelwarden/history/`）：网关覆盖一份创作产物之前存下的旧内容，镜像原文件的相对路径
   * （布局与节流见 workspace/history.ts）。是网关自己存的副本，不是作者的文件。
   */
  get historyDir(): string {
    return path.join(this.novelDir, 'history');
  }

  /**
   * 存档点（`.novelwarden/checkpoints/`）：整本书在某一刻的样子，按内容寻址去重（布局与保留见
   * workspace/checkpoints.ts）。Novelwarden 自己的内部文件，界面上只经「存档点」面板看。
   */
  get checkpointsDir(): string {
    return path.join(this.novelDir, 'checkpoints');
  }

  /**
   * 批注（`.novelwarden/annotations/`）：一份被批的文件一份批注文件，镜像它的工程相对路径、文件名再加 `.md`
   * （格式见 model/annotation.ts）。是作者的东西，存历史版本、进存档点。
   */
  get annotationsDir(): string {
    return path.join(this.novelDir, 'annotations');
  }

  /** 被批的那份文件（工程相对路径）→ 它的批注文件（工程相对路径）。 */
  annotationPathFor(targetRel: string): string {
    return `${this.relPath(this.annotationsDir)}/${targetRel.replace(/\\/g, '/')}.md`;
  }

  /** 反过来：批注文件 → 被批的那份。不是批注文件时 undefined。 */
  annotatedPathOf(annotationRel: string): string | undefined {
    const root = `${this.relPath(this.annotationsDir)}/`;
    const rel = annotationRel.replace(/\\/g, '/');
    return rel.startsWith(root) && rel.endsWith('.md') && rel.length > root.length + 3
      ? rel.slice(root.length, -3)
      : undefined;
  }

  /** 旧工程的元数据目录（绝对路径），从新到旧。只用于迁移检测，读写都经 {@link novelDir}。 */
  get legacyNovelDirs(): string[] {
    return LEGACY_NOVEL_DIRS.map((name) => path.join(this.root, name));
  }

  get globalSummaryPath(): string {
    return path.join(this.summariesDir, 'global.md');
  }

  /** 正文在章节根下的那段相对路径（正斜杠）。不在章节根下（配置被改坏等）时 undefined。 */
  private underChapters(chapterRelPath: string): string | undefined {
    const under = path.relative(this.chaptersDir, this.pathOf(chapterRelPath));
    if (!under || under.startsWith('..') || path.isAbsolute(under)) {
      return undefined;
    }
    return under.replace(/\\/g, '/');
  }

  /** 细纲在 `summaries/` 下的那段相对路径（正斜杠）。不在 `summaries/` 下时 undefined。 */
  private underPlots(plotRelPath: string): string | undefined {
    const under = path.relative(this.plotsDir, this.pathOf(plotRelPath));
    if (!under || under.startsWith('..') || path.isAbsolute(under)) {
      return undefined;
    }
    return under.replace(/\\/g, '/');
  }

  /**
   * 正文（文件或目录）→ 细纲那边的镜像（工作区相对路径，正斜杠）。不在章节根下时 undefined。
   *
   * 文件：扩展名换成 `.md`（{@link plotPathForChapter} 用的就是它）。
   * 目录：原样镜像——搬 `chapters/卷一/` 时 `summaries/卷一/` 整棵跟着走（`handlers/chapter.ts` 的 `carryPlot`）。
   * 纯计算，不碰磁盘。
   */
  plotMirrorOf(chapterRelPath: string, isDir = false): string | undefined {
    const under = this.underChapters(chapterRelPath);
    if (!under) {
      return undefined;
    }
    const parsed = path.posix.parse(under);
    const mirror = isDir ? under : path.posix.join(parsed.dir, `${parsed.name}.md`);
    return this.relPath(path.join(this.plotsDir, mirror));
  }

  /**
   * 正文 → 它的细纲落在哪（工作区相对路径，正斜杠）。纯计算，文件可能并不存在。
   *
   * **镜像正文在章节根下的相对路径**，扩展名换成 `.md`（与草稿 {@link draftRelPathFor} 同一套）：
   *   `chapters/第一卷/003-深处.txt` → `.novelwarden/summaries/第一卷/003-深处.md`
   *   `chapters/001 序.txt`          → `.novelwarden/summaries/001 序.md`
   * 同号的两个文件（`001 序.txt` 与 `001 正文.txt`）于是各有各的细纲，互不覆盖。
   * 正文不在章节根下（配置被改坏）时退回 `summaries/NNN.md`，绝不抛。
   */
  plotPathForChapter(chapterRelPath: string): string {
    const mirror = this.plotMirrorOf(chapterRelPath);
    if (mirror) {
      return mirror;
    }
    const order = parseChapterFileName(path.basename(chapterRelPath))?.order ?? 0;
    return this.relPath(path.join(this.plotsDir, plotFileName(order, '')));
  }

  /**
   * 细纲 → 照它写出来的正文该叫什么（{@link plotPathForChapter} 的逆运算，扩展名 `.txt`：正文一律出纯文本，2026-10-24 作者定的）：
   *   `.novelwarden/summaries/第二卷/010-雪夜.md` → `chapters/第二卷/010-雪夜.txt`
   * 不在 `summaries/` 下的路径给 undefined。纯计算，不碰磁盘。
   */
  chapterPathForPlot(plotRelPath: string): string | undefined {
    const under = path.relative(this.plotsDir, this.pathOf(plotRelPath));
    if (!under || under.startsWith('..') || path.isAbsolute(under)) {
      return undefined;
    }
    const parsed = path.posix.parse(under.replace(/\\/g, '/'));
    return this.relPath(path.join(this.chaptersDir, parsed.dir, `${parsed.name}.txt`));
  }

  /**
   * 还没有正文、也还没有细纲的第 N 章落在哪个子目录（相对章节根与 `summaries/` 的同一段，`''` = 根）：
   *
   * - **接在全书最后、又有一卷还空着**（作者右键「新建卷」刚建的，正文与细纲都还没有）：落进空着的最后一卷
   *   （{@link listVolumes} 的顺序）——新的一卷从这一章开始（2026-10-23 作者定：新建的默认放进最新一卷）。
   * - 否则**跟上一章放在一起**。上一章 = 章号比它小的里面最大的那一章；它有正文看正文所在的子目录，
   *   只有细纲看细纲所在的子目录。前面一章都没有就是根。
   *
   * 分卷的书写到第二卷时，新排的细纲与新写的正文于是都落进 `第二卷/`，不会掉回根下；
   * 补中间空着的章号时仍跟上一章，不会被拉进最新的一卷。
   */
  async subdirForNewChapter(no: number): Promise<string> {
    const [plots, chapters, volumes] = await Promise.all([this.listPlots(), this.listChapters(), this.listVolumes()]);
    let best: { no: number; dir: string } | undefined;
    let last = 0;
    const used = new Set<string>();
    const consider = (candidate: number, dir: string | undefined) => {
      last = Math.max(last, candidate);
      if (dir === undefined) {
        return;
      }
      used.add(dir.split('/')[0]);
      if (candidate < no && (!best || candidate > best.no)) {
        best = { no: candidate, dir };
      }
    };
    const written = new Set<number>();
    for (const chapter of chapters) {
      const under = this.underChapters(chapter.relPath);
      written.add(chapter.order);
      consider(chapter.order, under === undefined ? undefined : path.posix.dirname(under));
    }
    for (const plot of plots) {
      const under = this.underPlots(plot.relPath);
      if (!written.has(plot.no)) {
        // 正文在的章看正文：上一轮已经按正文算过了，细纲只补「还没有正文」的那几号。
        consider(plot.no, under === undefined ? undefined : path.posix.dirname(under));
      } else if (under !== undefined) {
        // 落点仍看正文，但细纲占着的卷也不算空。
        used.add(under.split('/')[0]);
      }
    }
    const empty = no > last ? volumes.filter((v) => !used.has(v)) : [];
    if (empty.length > 0) {
      return empty[empty.length - 1];
    }
    const dir = best?.dir ?? '';
    return dir === '.' ? '' : dir;
  }

  /**
   * 还没有正文、也还没有细纲的第 N 章，细纲**应该**落在哪：与上一章同一个子目录
   * （{@link subdirForNewChapter}），`NNN-标题.md`。纯推导，文件并不存在。
   *
   * **回落标题不进文件名**：没有名字的章（`009.md`）在 `listChapters` 那边会
   * 拿到「第 9 章」，那是「没有标题」的样子而不是标题——拼进去会得到
   * `009-第-9-章.md`，一个凭空的假名字。
   */
  async plotPathForNewChapter(no: number, title = ''): Promise<string> {
    const stem = isFallbackChapterTitle(no, title) ? '' : safeStem(title);
    const dir = await this.subdirForNewChapter(no);
    return this.relPath(path.join(this.plotsDir, dir, plotFileName(no, stem)));
  }

  /**
   * 第 N 章的细纲**应该**在哪：已有就是那一份；有正文就是正文的镜像（{@link plotPathForChapter}）；
   * 两样都没有就跟上一章放在一起（{@link plotPathForNewChapter}）。
   *
   * 给「这一章还没有细纲」时找落点用：界面上要能选中它、切到细纲层去补规划，那就需要一个
   * 稳定的落点路径，而且它必须就是之后真正落盘的那一份。
   */
  async plotPathOfNo(no: number, title = ''): Promise<string> {
    const plot = await this.getPlot(no);
    if (plot) {
      return plot.relPath;
    }
    const chapter = await this.getChapter(no);
    return chapter ? this.plotPathForChapter(chapter.relPath) : this.plotPathForNewChapter(no, title);
  }

  /** 绝对路径 → 工作区相对路径（正斜杠）。 */
  relPath(absPath: string): string {
    return path.relative(this.root, absPath).replace(/\\/g, '/');
  }

  /** relPath 的逆运算。 */
  pathOf(relPath: string): string {
    return path.join(this.root, relPath);
  }

  /** 这个工程初始化过没有：`novelDir` 下有没有 `project.json`。旧目录里的工程同样算初始化过。 */
  async isInitialized(): Promise<boolean> {
    return exists(this.manifestPath);
  }

  /** 只有旧目录、没有新目录时为真——需要迁移。`.novelforge/`（0.2.x）与 `.novel/`（0.1.x）都算。 */
  async needsMigration(): Promise<boolean> {
    if (await exists(path.join(this.root, NOVEL_DIR))) {
      return false;
    }
    return (await this.legacyDirToMigrate()) !== undefined;
  }

  /** 该搬到 `.novelwarden/` 的那个旧目录（从新到旧；只认有 manifest 的）。 */
  private async legacyDirToMigrate(): Promise<string | undefined> {
    for (const dir of this.legacyNovelDirs) {
      if (await exists(path.join(dir, MANIFEST_FILE))) {
        return dir;
      }
    }
    return undefined;
  }

  /**
   * 把旧目录整体搬到 `.novelwarden/`（`.novelforge/` 优先，其次 `.novel/`）。
   * 用 rename 而非复制，避免留下两份会各自漂移的元数据。没有可迁移的目录、或新目录
   * 已经存在（不能往已有的目录上 rename）时什么也不做——**绝不删除、绝不合并**。
   */
  async migrateLegacyDir(): Promise<void> {
    if (fsSync.existsSync(path.join(this.root, NOVEL_DIR))) {
      return;
    }
    const from = await this.legacyDirToMigrate();
    if (!from) {
      return;
    }
    await fs.rename(from, path.join(this.root, NOVEL_DIR));
    this.novelDirCache = undefined;
    this.invalidate();
  }

  invalidate(): void {
    this.chapterCache = undefined;
    this.plotCache = undefined;
    // 元数据目录可能刚被初始化 / 迁移 / 改名（磁盘变过了）：下一次访问重新解析。
    this.novelDirCache = undefined;
    // 在途的那一轮扫的是**变更之前**的磁盘状态：不能再让新调用方搭它的车，
    // 世代号 +1 也让它扫完后不要回填缓存（见 generation）。
    this.chapterScan = undefined;
    this.plotScan = undefined;
    this.generation++;
  }

  // ---------------------------------------------------------------- 初始化
  //
  // 新工程分三步，由网关的 `Workspace.initializeProject` 串起来：固定目录（`scaffold`）→ 空模板（经网关 `write`，
  // `mode: 'create'`）→ manifest（`createManifest`）。这一层只留元数据与脚手架——建目录、写 `project.json`——以及模板
  // 的落点与内容（纯数据）；**写模板不在这里**：模板是作者的创作产物，写盘只经网关（AGENTS 第 7 条），而 `model/`
  // 不能反过来依赖网关。

  /** 建固定目录（已有的不动）。不写任何文件。 */
  async scaffold(): Promise<void> {
    for (const dir of [this.chaptersDir, this.charactersDir, this.loreDir, this.summariesDir, this.sessionsDir]) {
      await fs.mkdir(dir, { recursive: true });
    }
  }

  /**
   * 新工程的几份空模板：架构三件、文风、全文大纲（情节大纲是各章细纲梗概的汇总，没有文件）。**只给落点（工作区相对路径）与内容，不碰磁盘。**
   *
   * 架构三件是结构完整、全是占位的空模板，`isSettingFilled` 为 false，主按钮于是从「生成小说配置」开始。
   * **不放示例角色卡**：角色图谱「有没有」看 `characters/` 下有没有卡，一张示例卡会让新工程一出生就跳过「生成角色图谱」
   * （卡的格式见 README）。示例设定条目同理（设定清单「有没有」看 `lore/` 下有没有条目），何况它的关键词「设定」会被
   * 任何一句带这两个字的话命中、混进上下文。
   */
  newProjectTemplates(): { rel: string; text: string }[] {
    return [
      ...SETTING_FILE_DOCS.map((doc) => ({ rel: this.relPath(this.settingPath(doc)), text: settingTemplate(doc) })),
      { rel: this.relPath(this.stylePath), text: STYLE_TEMPLATE },
      { rel: this.relPath(this.globalSummaryPath), text: GLOBAL_SUMMARY_TEMPLATE },
    ];
  }

  /** 写新工程的 manifest（`project.json`）并同步章节索引。有了它 `isInitialized` 才为真。 */
  async createManifest(meta: { title: string; author: string }): Promise<void> {
    this.invalidate();
    const manifest: ProjectManifest = {
      version: MANIFEST_VERSION,
      title: meta.title,
      author: meta.author,
      chapters: [],
    };
    await this.writeManifest(manifest);
    await this.syncManifest();
  }

  // ---------------------------------------------------------------- 章节（发布区）

  /**
   * 递归扫描 chapters/ 下所有章节文件，按序号排序。
   *
   * **章节是正文的唯一真相**：生成的正文直接落在这里，定稿、角色卡、设定、
   * 文风全都从这里读。
   *
   * 「什么算章节」由 model/chapterFile.ts 定义：数字前缀 + 扩展名不在
   * 二进制黑名单里。`001-楔子.md`、`001-楔子.txt`、`001-楔子`（无扩展名）、
   * `004.json` 都算；`001-封面.png` 不算。
   *
   * 子目录只是给作者分卷用的收纳，不参与排序：`卷一/003-x.md` 与
   * `003-x.md` 是同一个「第 3 章」。序号重复时按路径稳定排序，
   * 让两条都出现在树上（作者能看见冲突，才能去改）。
   */
  async listChapters(): Promise<Chapter[]> {
    if (this.chapterCache) {
      return this.chapterCache;
    }
    // 已经有人在扫了就等它，别再扫一遍。invalidate() 会把这个句柄一起清掉，
    // 所以「扫到一半磁盘变了」的那一轮不会被后来者当成新鲜结果。
    if (this.chapterScan) {
      return this.chapterScan;
    }
    this.chapterScan = this.scanChapters();
    try {
      return await this.chapterScan;
    } finally {
      this.chapterScan = undefined;
    }
  }

  private async scanChapters(): Promise<Chapter[]> {
    const generation = this.generation;
    const chapters: Chapter[] = [];
    for (const abs of await listFilesDeep(this.chaptersDir, isChapterFileName, this.chapterSkipDirs())) {
      const parsed = parseChapterFileName(path.basename(abs));
      if (!parsed) {
        continue; // 容错优先：accept 与 parse 用同一套规则，理论上到不了这里
      }
      const raw = await readText(abs);
      const body = raw.trim();
      // 只有 markdown 家族才认 `# 标题`。.txt 正文里一行「# 分隔」不是标题，
      // 认了它既会顶掉文件名标题，又会把那行留在正文里。
      const markdown = isMarkdownExt(parsed.ext);
      const title =
        (markdown ? extractH1(body) : undefined) ?? (parsed.stem.trim() || `第 ${parsed.order} 章`);
      chapters.push({
        order: parsed.order,
        title,
        relPath: this.relPath(abs),
        wordCount: countWords(markdown ? stripH1(body) : body),
        // 哈希的永远是整份正文（含标题行）——定稿对不对得上靠它，口径不能变。
        contentHash: hash(body),
      });
    }

    chapters.sort((a, b) => a.order - b.order || a.relPath.localeCompare(b.relPath));
    // 扫的过程中磁盘变过（invalidate 被调用）：结果照样交给等它的人——那是他们
    // 请求时的状态，不算错——但不进缓存，否则下一次读会拿到已经过时的全书列表。
    if (generation === this.generation) {
      this.chapterCache = chapters;
    }
    return chapters;
  }

  /**
   * 扫章节时要跳过的目录（绝对路径）。
   *
   * `drafts/` 正常情况下是 `chapters/` 的兄弟，本来就扫不到；这里是
   * `chaptersDir` 被配成 `.` 或空串时的唯一防线——那时草稿会落进章节根，
   * 每份草稿都会变成一章。导出全文的 `导出/` 同理（书名是数字开头的，那份导出就成了一章）。
   */
  private chapterSkipDirs(): ReadonlySet<string> {
    return new Set([this.draftsDir, this.exportDir]);
  }

  async getChapter(order: number): Promise<Chapter | undefined> {
    return (await this.listChapters()).find((c) => c.order === order);
  }

  /** 读章节正文（markdown 家族会去掉 `# 标题` 行）。 */
  async readChapterText(chapter: Chapter): Promise<string> {
    const raw = (await readText(this.pathOf(chapter.relPath))).trim();
    return isMarkdownPath(chapter.relPath) ? stripH1(raw) : raw;
  }

  /** 读章节原始内容（含标题行）。 */
  async readChapterRaw(chapter: Chapter): Promise<string> {
    return (await readText(this.pathOf(chapter.relPath))).trim();
  }

  /**
   * 工程里能拿来拆的整本 txt（导入原稿、从参考书学写法）：`.txt`，**章节文件、草稿与导出的全文除外**，按路径排序。
   * 隐藏目录照例不扫（`.novelwarden/` 里没有作者要导入的东西）。只列路径与大小，不读内容。
   */
  async listImportableTexts(): Promise<{ relPath: string; bytes: number }[]> {
    const chaptersRoot = path.resolve(this.chaptersDir);
    const isTxt = (name: string) => path.extname(name).toLowerCase() === '.txt';
    const out: { relPath: string; bytes: number }[] = [];
    for (const abs of await listFilesDeep(this.root, isTxt, new Set([this.draftsDir, this.exportDir]))) {
      const back = path.relative(chaptersRoot, abs);
      const inChapters = !back.startsWith('..') && !path.isAbsolute(back);
      if (inChapters && isChapterFileName(path.basename(abs))) {
        continue;
      }
      try {
        out.push({ relPath: this.relPath(abs), bytes: (await fs.stat(abs)).size });
      } catch {
        // 列完到 stat 之间被删了：当没有。
      }
    }
    return out;
  }

  /** 下一个可用章节序号。 */
  async nextChapterOrder(): Promise<number> {
    const chapters = await this.listChapters();
    return chapters.length === 0 ? 1 : Math.max(...chapters.map((c) => c.order)) + 1;
  }

  // 新建章节（createChapter）搬进了 `core/workspace/`：同名一律报错退出、
  // 落盘后要 syncManifest，那些是网关的活。这一层只留领域查询。

  // ---------------------------------------------------------------- 草稿

  /**
   * 章节 → 它草稿的工作区相对路径（正斜杠）。
   *
   * 镜像章节在**章节根之下**的那段相对路径，文件名（含扩展名）原样沿用：
   *   `chapters/卷一/003-夜访.md` → `drafts/卷一/003-夜访.md`
   *   `chapters/005-手记.txt`     → `drafts/005-手记.txt`
   * 章节不在章节根之下（配置被改坏等）时返回 undefined。
   *
   * 纯计算，不碰磁盘——调用方常常只是想知道「草稿该在哪」，
   * 而不是「草稿在不在」。
   */
  draftRelPathFor(chapterRelPath: string): string | undefined {
    const under = path.relative(this.chaptersDir, this.pathOf(chapterRelPath));
    if (!under || under.startsWith('..') || path.isAbsolute(under)) {
      return undefined;
    }
    return this.relPath(path.join(this.draftsDir, under));
  }

  // 草稿的按需创建（ensureDraft）搬进了 `core/workspace/`：它是**写盘**，
  // 而这一层只留领域查询。路径推导（draftRelPathFor）留在这里——
  // 调用方常常只是想知道「草稿该在哪」，而不是「草稿在不在」。

  /**
   * 磁盘上已存在的草稿路径集合（工作区相对路径）。
   *
   * 走一次递归遍历而不是每章一次 stat：工程页每次刷新都要为所有章节判断
   * 「有没有草稿」，五百章工程逐个 stat 会把 syscall 翻一倍。
   */
  async listDraftPaths(): Promise<Set<string>> {
    const files = await listFilesDeep(this.draftsDir, () => true);
    return new Set(files.map((abs) => this.relPath(abs)));
  }

  // ---------------------------------------------------------------- manifest

  async readManifest(): Promise<ProjectManifest> {
    try {
      const raw = await readText(this.manifestPath);
      const parsed = JSON.parse(raw) as Partial<ProjectManifest>;
      return {
        version: parsed.version ?? MANIFEST_VERSION,
        title: parsed.title ?? '未命名',
        author: parsed.author ?? '',
        // 读不出就是空数组。`syncManifest()` 每次都从磁盘重算，
        // 所以哪怕整份索引丢了，也只是这一次刷新多读几个文件。
        chapters: parsed.chapters ?? [],
        globalSummaryThrough: parsed.globalSummaryThrough,
        // 叙事线的水位（四期）：原样带着，`syncManifest` 重写索引时才不会把它冲掉；认法在 `threadsMarkOf`（手改坏了不崩）。
        ...(parsed.threadsThrough !== undefined ? { threadsThrough: parsed.threadsThrough } : {}),
        ...(parsed.threadsJudged !== undefined ? { threadsJudged: parsed.threadsJudged } : {}),
        ...(parsed.gitAutoSync === true ? { gitAutoSync: true } : {}),
      };
    } catch {
      return { version: MANIFEST_VERSION, title: '未命名', author: '', chapters: [] };
    }
  }

  async writeManifest(manifest: ProjectManifest): Promise<void> {
    await writeText(this.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  /** 读工程级「Git 自动同步」开关（`project.json` 的 `gitAutoSync`），默认关闭。 */
  async readGitAutoSync(): Promise<boolean> {
    return (await this.readManifest()).gitAutoSync === true;
  }

  /** 写工程级「Git 自动同步」开关（`project.json` 的 `gitAutoSync`）。关闭时省略该键，保持文件干净。 */
  async setGitAutoSync(enabled: boolean): Promise<void> {
    const manifest = await this.readManifest();
    if (enabled) {
      manifest.gitAutoSync = true;
    } else {
      delete manifest.gitAutoSync;
    }
    await this.writeManifest(manifest);
  }

  /**
   * 用磁盘上的实际章节刷新 manifest 索引。返回刷新后的 manifest。
   */
  async syncManifest(): Promise<ProjectManifest> {
    const manifest = await this.readManifest();
    manifest.chapters = (await this.listChapters()).map((chapter) => ({
      file: chapter.relPath,
      order: chapter.order,
      title: chapter.title,
      wordCount: chapter.wordCount,
      contentHash: chapter.contentHash,
    }));
    await this.writeManifest(manifest);
    return manifest;
  }

  /**
   * 这一章定稿过、而且对得上的那份细纲：正文镜像的那份细纲的 `sourceHash` 等于正文现在的 `contentHash`。
   * 没定稿过、或定稿之后正文又改过，都是 undefined。
   */
  async finalizedPlotOf(chapter: Chapter): Promise<Plot | undefined> {
    const plot = await this.plotOfChapter(chapter);
    return plot?.sourceHash && plot.sourceHash === chapter.contentHash ? plot : undefined;
  }

  /**
   * 该定稿还没定稿的章：有正文，镜像的那份细纲没有对得上的 `sourceHash`（从没定稿过，或定稿之后正文
   * 又改过）。以细纲 frontmatter 为准，不另记索引。
   *
   * **空章节不算**：那不是「定稿旧了」，是还没写。把它们混进来，批量定稿的确认框会报一个
   * 虚高的调用次数，而那几次调用只会撞上「这一章是空的，跳过」。
   */
  async staleChapters(): Promise<Chapter[]> {
    const stale: Chapter[] = [];
    for (const chapter of await this.listChapters()) {
      if (chapter.wordCount > 0 && !(await this.finalizedPlotOf(chapter))) {
        stale.push(chapter);
      }
    }
    return stale;
  }

  /**
   * 第 `beforeNo` 章之前、**定稿过**的各章留下的连续性事实，按章号升序。定稿之后正文又改过、
   * 或从没定稿过的章不收：拿一份过期的事实去判矛盾，判出来的可能正是作者改过的地方。没有事实的章也不收。
   * 预检、写前冲突检查与装配器的 `recentFacts` 层共用这一份。
   */
  async finalizedFacts(beforeNo = Number.POSITIVE_INFINITY): Promise<FinalizedFacts[]> {
    const out: FinalizedFacts[] = [];
    const chapters = (await this.listChapters()).filter((c) => c.order < beforeNo && c.wordCount > 0);
    for (const chapter of chapters.sort((a, b) => a.order - b.order)) {
      const plot = await this.finalizedPlotOf(chapter);
      const facts = plot ? parseContinuityFacts(plot.sections.连续性事实) : [];
      if (plot && facts.length > 0) {
        out.push({ no: chapter.order, title: chapter.title, relPath: plot.relPath, facts });
      }
    }
    return out;
  }

  /**
   * 下一个可用**章号**。只看 `chapters/`。空工程给 1。
   */
  async nextChapterNo(): Promise<number> {
    const nos = (await this.listChapters()).map((c) => c.order);
    return nos.length === 0 ? 1 : Math.max(...nos) + 1;
  }

  // ---------------------------------------------------------------- 细纲

  /**
   * 列出全部细纲，按章号升序。
   *
   * 顺序由**文件名的数字前缀**决定，与章节同一套规则——作者重排顺序的
   * 方式就是改文件名前缀。号码撞车（手改重名）时按路径稳定排序，两条都留在
   * 列表里，让作者看得见冲突。
   *
   * **`summaries/` 下各级子目录都扫**：细纲镜像正文的相对路径，分卷的书细纲就在卷目录里。
   * 根下的 `global.md` 没有数字前缀，天然不在里面。
   */
  async listPlots(): Promise<Plot[]> {
    if (this.plotCache) {
      return this.plotCache;
    }
    // 与 listChapters 同构：已经有人在扫了就搭它的车。工程页刷新时
    // 流水线索引与出场索引会同时要这份列表，各扫一遍等于把细纲读两遍。
    if (this.plotScan) {
      return this.plotScan;
    }
    this.plotScan = this.scanPlots();
    try {
      return await this.plotScan;
    } finally {
      this.plotScan = undefined;
    }
  }

  private async scanPlots(): Promise<Plot[]> {
    const generation = this.generation;
    const files = await listFilesDeep(this.plotsDir, isPlotFileName);
    const plots: Plot[] = [];
    for (const abs of files) {
      try {
        plots.push(parsePlotFile(await readText(abs), this.relPath(abs)));
      } catch {
        // 读盘失败（权限、编码）当作这一章没有细纲。解析失败在 parsePlotFile
        // 里已经退化过一层了，能走到这里的只有 I/O 异常。
      }
    }
    plots.sort((a, b) => a.no - b.no || a.relPath.localeCompare(b.relPath));
    // 扫的过程中磁盘变过：结果照样交给等它的人（那是他们请求时的状态），
    // 但不进缓存——否则下一次读会拿到已经过时的全书列表。
    if (generation === this.generation) {
      this.plotCache = plots;
    }
    return plots;
  }

  /** 读一章的细纲。没有不是错误——那个路径可能刚被改名或删除。 */
  async readPlot(plotRelPath: string): Promise<Plot | undefined> {
    const abs = this.pathOf(plotRelPath);
    try {
      // 直接读、读不到才当没有：省掉一次 stat，也堵掉「查到了、读之前被
      // 改名了」的竞态——作者随时在手改文件，那条竞态是真会发生的。
      const raw = await readTextIfExists(abs);
      return raw === undefined ? undefined : parsePlotFile(raw, plotRelPath);
    } catch {
      // 读盘本身失败（权限、编码）当作没有这份细纲：解析失败在 parsePlotFile
      // 里已经退化过一层了，能走到这里的只有 I/O 异常。
      return undefined;
    }
  }

  /**
   * 按 target 里的细纲路径找那一章的细纲。
   *
   * 路径上那一份正是某一章正文的镜像、或者这个号还没有正文（只有计划）时就是它；**否则按路径里的
   * 章号认这一章现在的那一份**（{@link getPlot}）。
   *
   * 主按钮给的落点常常是纯序号的占位路径（`summaries/003.md`——拆细纲那一刻标题还没定），
   * 而采纳时按产物带的标题落成了 `003-雪夜.md`。之后凡是「按 target 找细纲」的地方
   * 都要认得它：只按路径读的话，流水线会说「这一章还没有细纲」，再采纳一次就绕过了
   * 覆盖审阅（第 3 条）。反过来，路径上躺着一份**不归这一章**的细纲（作者在外面给正文改了名，
   * 旧的那份成了孤儿）也不冒认——对话页与工程页看到的必须是同一份。作者手里的文件路径
   * （工程页右键、编辑器）不走这里，那是实打实的路径。
   */
  async resolvePlot(plotRelPath: string): Promise<Plot | undefined> {
    const no = parsePlotFileNameOf(plotRelPath);
    if (no === undefined) {
      return undefined;
    }
    const [plots, chapters] = await Promise.all([this.listPlots(), this.listChapters()]);
    const rel = plotRelPath.replace(/\\/g, '/');
    const direct = plots.find((p) => p.relPath === rel);
    if (direct) {
      const sameNo = chapters.filter((c) => c.order === direct.no);
      if (sameNo.length === 0 || sameNo.some((c) => this.plotPathForChapter(c.relPath) === direct.relPath)) {
        return direct;
      }
    }
    return this.plotFor(no, plots, chapters);
  }

  /** 第 N 章的细纲（配对规则见 {@link plotFor}）。 */
  async getPlot(no: number): Promise<Plot | undefined> {
    const [plots, chapters] = await Promise.all([this.listPlots(), this.listChapters()]);
    return this.plotFor(no, plots, chapters);
  }

  /** 这一章正文的细纲：正文镜像的那一份（{@link plotPathForChapter}）。还没有就是 undefined。 */
  async plotOfChapter(chapter: Chapter): Promise<Plot | undefined> {
    const rel = this.plotPathForChapter(chapter.relPath);
    return (await this.listPlots()).find((p) => p.relPath === rel);
  }

  /**
   * 第 N 章的细纲，**按路径配对**：
   *
   * - 有正文：只认正文镜像的那一份。没有就是没有——作者在外面给正文改了名，那就是一章新的，
   *   旧的细纲不冒认（同号的正文有两份时认路径排序第一份，与流水线同一个口径）。
   * - 还没有正文：认同号的第一份（计划），正文照它的路径反推着落（{@link chapterPathForPlot}）。
   *
   * 手上已经有两份列表的调用方（流水线索引、装配器）直接用它，免得每章再读一遍。
   */
  plotFor(no: number, plots: readonly Plot[], chapters: readonly Chapter[]): Plot | undefined {
    const chapter = chapters.find((c) => c.order === no);
    if (chapter) {
      const rel = this.plotPathForChapter(chapter.relPath);
      return plots.find((p) => p.relPath === rel);
    }
    return plots.find((p) => p.no === no);
  }

  /**
   * 每个章号认下的那一份细纲（{@link plotFor}），按章号升序。孤儿（作者在外面给正文改了名，旧细纲
   * 没人认）不在里面——叙事线、出场统计、拆细纲区间这些「一章一份」的地方都吃这一份，与工程页
   * 一行一章的口径一致。
   */
  pairPlots(plots: readonly Plot[], chapters: readonly Chapter[]): Plot[] {
    const nos = [...new Set(plots.map((p) => p.no))].sort((a, b) => a - b);
    return nos.map((no) => this.plotFor(no, plots, chapters)).filter((p): p is Plot => !!p);
  }

  /** {@link pairPlots} 的读盘版。 */
  async listChapterPlots(): Promise<Plot[]> {
    const [plots, chapters] = await Promise.all([this.listPlots(), this.listChapters()]);
    return this.pairPlots(plots, chapters);
  }

  /**
   * 下一个可用章号。**跨细纲与 `chapters/` 取最大号再 +1。**
   *
   * 两边都要看：只看细纲的话，一个写了 99 章、从没用过本工具的老工程会
   * 从第 1 章开始规划，直接撞上已有的章；只看 `chapters/` 的话，规划了但还没写
   * 的章会被反复重号。工程页「新建细纲」用它。
   */
  async nextPlotNo(): Promise<number> {
    const [plots, chapters] = await Promise.all([this.listPlots(), this.listChapters()]);
    const nos = [...plots.map((p) => p.no), ...chapters.map((c) => c.order)];
    return nos.length === 0 ? 1 : Math.max(...nos) + 1;
  }

  // 细纲的写入（writePlot / deletePlot）搬进了 `core/workspace/`：写入要记
  // `upstreamHash`，删除要进 `.trash/`——那些是网关的活，不是数据访问的活。
  // 这一层只留领域查询。

  // ---------------------------------------------------------------- 架构

  /** 读小说配置。文件不在就是一份全空的配置（字段全部缺席），绝不抛。 */
  async readBookConfig(): Promise<BookConfig> {
    const raw = (await readTextIfExists(this.configPath).catch(() => undefined)) ?? '';
    return parseBookConfig(raw, this.relPath(this.configPath));
  }

  /** 读前提 / 世界观（配置也能读，只取小节）。文件不在就是全空的小节。 */
  async readSettingDoc(doc: SettingFileDoc): Promise<SettingDocFile> {
    const abs = this.settingPath(doc);
    const raw = (await readTextIfExists(abs).catch(() => undefined)) ?? '';
    return parseSettingDoc(doc, raw, this.relPath(abs));
  }

  /**
   * 架构五件各自填过没有。全书状态机的第一格读它。
   *
   * 角色图谱没有自己的文件，**至少有一张角色卡就算**——作者手写的卡、从正文里
   * 提取的卡都算数。设定清单同理（至少一条条目），另外**已经有正文的书一律算填过**
   * （`isLoreListFilled`）：在写的书的设定从定稿里长出来，不被推回架构。有正文时连目录都不必扫。
   *
   * `known` 收调用方手上已经读过的：工程页一次刷新里配置、角色卡、设定条目与章节都已经读过一遍，
   * 再读一遍只是多几次 I/O（`tests/integration/views/projectTreeReads.test.js` 盯着）。
   */
  async settingFilled(known?: {
    config?: BookConfig;
    characters?: CharacterCard[];
    lore?: readonly LoreEntry[];
    chapters?: readonly Chapter[];
  }): Promise<Record<SettingDoc, boolean>> {
    const [config, premise, world, characters, chapters] = await Promise.all([
      known?.config ? { sections: known.config.sections as Record<string, string> } : this.readSettingDoc('config'),
      this.readSettingDoc('premise'),
      this.readSettingDoc('world'),
      known?.characters ?? this.listCharacters(),
      known?.chapters ?? this.listChapters(),
    ]);
    const hasProse = chapters.some((c) => c.wordCount > 0);
    // 只要知道有没有：不读条目内容，列一下文件就够了。
    const entries = hasProse ? 0 : known?.lore ? known.lore.length : (await listMarkdownDeep(this.loreDir)).length;
    return {
      config: isSettingFilled('config', config.sections),
      premise: isSettingFilled('premise', premise.sections),
      world: isSettingFilled('world', world.sections),
      characters: characters.length > 0,
      lore: isLoreListFilled(entries, hasProse),
    };
  }

  // ---------------------------------------------------------------- 全文大纲 / 叙事线

  /**
   * 全文大纲（原全书摘要）的正文，去掉 H1。老文件里「已收伏笔 / 未收伏笔 / 人物关系变动」那三节当认不出的小节，
   * 不读（叙事线重做：伏笔与关系的变动归叙事线，同一样东西只留一份）——文件一个字不动，装配与增量更新都看不见它们，
   * 下一次更新只写「主线进展」。
   */
  async readGlobalSummary(): Promise<string> {
    if (!(await exists(this.globalSummaryPath))) {
      return '';
    }
    return dropRetiredGlobalSections(stripH1(parseMarkdown(await readText(this.globalSummaryPath)).body));
  }

  /**
   * 叙事线目录里的文件（工作区相对路径，只列不读）：`threads/` 这一层的 `.md`，各条线按文件名排在前，
   * 「未归属的伏笔」「时间线」（有的话）排在最后。线不分子目录，更深的不认（与 `kindOfPath` 同一个口径）。
   */
  async listThreadPaths(): Promise<string[]> {
    let names: string[];
    try {
      const dirents = await fs.readdir(this.threadsDir, { withFileTypes: true });
      names = dirents.filter((d) => d.isFile() && isMarkdownPath(d.name)).map((d) => d.name);
    } catch {
      return [];
    }
    const special = [this.relPath(this.unfiledPath), this.relPath(this.timelinePath)];
    const rels = names
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }))
      .map((name) => this.relPath(path.join(this.threadsDir, name)));
    return [...rels.filter((r) => !special.includes(r)), ...special.filter((r) => rels.includes(r))];
  }

  /**
   * 叙事线：一次把 `threads/` 读完——各条线（按文件名排，`index` 是这个顺序）、「未归属的伏笔」与故事时间（「时间线」）。没有目录、
   * 没有那两份保留文件都当空的。解析失败退化为认不出的行跳过，绝不抛（第 1 条）。
   */
  async readThreads(): Promise<ThreadBook> {
    const unfiledRel = this.relPath(this.unfiledPath);
    const timelineRel = this.relPath(this.timelinePath);
    const threads: ThreadBook['threads'] = [];
    let unfiledRaw = '';
    let timelineRaw = '';
    for (const rel of await this.listThreadPaths()) {
      const raw = await readText(this.pathOf(rel));
      if (rel === unfiledRel) {
        unfiledRaw = raw;
      } else if (rel === timelineRel) {
        timelineRaw = raw;
      } else {
        threads.push(parseThreadFile(raw, rel, threads.length));
      }
    }
    return { threads, unfiled: parseUnfiledFile(unfiledRaw, unfiledRel), timeline: parseTimelineFile(timelineRaw, timelineRel) };
  }

  /**
   * 叙事线判到哪（四期）：`project.json` 的水位 `threadsThrough` 与水位之后另外判过的 `threadsJudged`。手改坏了的不认（第 1 条）；
   * 没有这两项是一章都没判过。推水位在网关（`Workspace.markThreadsJudged`）。
   */
  async readThreadsMark(): Promise<ThreadsMark> {
    return threadsMarkOf(await this.readManifest());
  }

  // ---------------------------------------------------------------- 角色 / 设定 / 文风

  async listCharacters(): Promise<CharacterCard[]> {
    const files = await listMarkdownDeep(this.charactersDir);
    const cards: CharacterCard[] = [];
    for (const abs of files) {
      const raw = await readText(abs);
      const { frontmatter, body } = parseMarkdown(raw);
      const slug = this.slugUnder(this.charactersDir, abs);
      cards.push({
        slug,
        relPath: this.relPath(abs),
        name: asString(frontmatter.name) || extractH1(body) || baseName(abs),
        aliases: asArray(frontmatter.aliases),
        tags: asArray(frontmatter.tags),
        gender: normalizeGender(frontmatter.gender),
        firstAppear: asNumber(frontmatter.firstAppear),
        lastSeen: asNumber(frontmatter.lastSeen),
        appearsIn: asNumberArray(frontmatter.appearsIn),
        updatedThrough: asNumber(frontmatter.updatedThrough),
        stateThrough: asNumber(frontmatter.stateThrough),
        stateHash: asString(frontmatter.stateHash) || undefined,
        body: stripH1(body),
        sections: pickSections<keyof CharacterSections>(body, CHARACTER_SECTION_KEYS) as CharacterSections,
      });
    }
    cards.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return cards;
  }

  async listLore(): Promise<LoreEntry[]> {
    const files = await listMarkdownDeep(this.loreDir);
    const entries: LoreEntry[] = [];
    for (const abs of files) {
      const raw = await readText(abs);
      const { frontmatter, body } = parseMarkdown(raw);
      const slug = this.slugUnder(this.loreDir, abs);
      const updatedThrough = asNumber(frontmatter.updatedThrough);
      const bodyHash = asString(frontmatter.bodyHash);
      entries.push({
        slug,
        relPath: this.relPath(abs),
        title: asString(frontmatter.title) || extractH1(body) || baseName(abs),
        keywords: asArray(frontmatter.keywords),
        brief: asString(frontmatter.brief),
        category: loreCategoryOfSlug(slug),
        ...(updatedThrough !== undefined && updatedThrough >= 0 ? { updatedThrough } : {}),
        ...(bodyHash ? { bodyHash } : {}),
        body: stripH1(body),
      });
    }
    return entries;
  }

  /**
   * 本书的分类表：`lore/` 下的全部目录（相对 `lore/`，可多层，空目录也算）。每本书的分类不一样，
   * 没有固定表（model/loreFile.ts）。
   */
  async listLoreCategories(): Promise<string[]> {
    const root = this.relPath(this.loreDir);
    return (await this.listFolders(this.loreDir)).map((rel) => rel.slice(root.length + 1));
  }

  /**
   * 某个区目录下的文件标识：去掉扩展名的相对路径（正斜杠）。
   * 根目录下的文件与改造前一致（就是文件名），子目录里的形如 `主角/林昭`——
   * 上下文明细里的 `character:<slug>` 因此仍然唯一。
   */
  private slugUnder(dirAbs: string, fileAbs: string): string {
    return path.relative(dirAbs, fileAbs).replace(/\\/g, '/').replace(/\.md$/i, '');
  }

  /**
   * 递归列出某目录下的全部子目录（工作区相对路径，正斜杠，已排序）。
   * 空目录也在内——作者建好卷目录还没往里写，树上也该看得见。
   */
  async listFolders(dirAbs: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > MAX_TREE_DEPTH) {
        return;
      }
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || isIgnoredDir(entry.name)) {
          continue;
        }
        const abs = path.join(dir, entry.name);
        out.push(this.relPath(abs));
        await walk(abs, depth + 1);
      }
    };
    await walk(dirAbs, 1);
    out.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    return out;
  }

  /**
   * 分卷（2026-10-23）：章节根下的一级目录名，空的也在内（作者右键「新建卷」刚建好、还没往里放章）。
   * 按名字排（数字按大小：`第2卷` 在 `第10卷` 前面）。一卷就是一个目录，卷里还可以再分子目录；
   * 细纲在 `summaries/` 下镜像同一个目录，卷只是收纳——章号全书连续，不按卷重排。
   */
  async listVolumes(): Promise<string[]> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(this.chaptersDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((e) => e.isDirectory() && !isIgnoredDir(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));
  }

  async readStyleGuide(): Promise<string> {
    if (!(await exists(this.stylePath))) {
      return '';
    }
    return stripH1(parseMarkdown(await readText(this.stylePath)).body);
  }

  /**
   * 文风指南还没被作者动过：文件不在、是空的，或者一字不差还是初始化写的那份模板。
   *
   * 生成小说配置时模型会顺带给一段文风，只在这种时候才写进 `style.md`（D14 + 第 3 条）。
   * 模板是插件自己写的通用建议，替换它不会吞掉作者的任何一个字；作者改过一个字，
   * 它就是作者的文件了。
   */
  async styleGuideUntouched(): Promise<boolean> {
    const raw = (await readTextIfExists(this.stylePath).catch(() => undefined)) ?? '';
    return !raw.trim() || raw.replace(/\r\n/g, '\n').trim() === STYLE_TEMPLATE.trim();
  }

  /**
   * 情节大纲：各章细纲（每个章号认下的那一份）里梗概非空的，一章一条拼起来（`## 第N章：标题` + 梗概）。没有标题行与说明——
   * 装配器、状态机、排叙事线读的都是这一份。给编辑器的整份见 {@link readOutlineDoc}。
   */
  async readOutline(): Promise<string> {
    return renderOutline(outlineEntriesOf(await this.listChapterPlots()));
  }

  /** 编辑器、覆盖审阅、MCP 读到的整份情节大纲：标题行、一段说明、一章一条。存盘时按章号拆回各章细纲（网关的 `writeOutline`）。 */
  async readOutlineDoc(): Promise<string> {
    return renderOutlineDoc(outlineEntriesOf(await this.listChapterPlots()));
  }
}

// ---------------------------------------------------------------- 回收站落点

/**
 * 删掉的东西搬进回收站的哪里（绝对路径）：**保留原相对路径**（`.trash/<rel>`），同名冲突时加序号
 * （`003-深处-2.md`），不覆盖之前删掉的东西（AGENTS 第 6 条）。只算落点、只读（看一眼哪个名字没被占），不搬任何东西。
 *
 * 规则只有这一份：网关的 `remove` / `deletePlot` / 定稿前复制旧版（`core/workspace/` 重新导出它），与会话删除
 * （`session.ts`，会话是 Novelwarden 自己的内部文件，网关拒写 `sessions/`，所以会话不走网关、只共用这条落点规则）。
 * 放在数据层而不是网关里：`model/` 不能反过来依赖 `workspace/`。
 */
export async function trashPathFor(project: Pick<NovelProject, 'trashDir'>, rel: string): Promise<string> {
  const base = path.join(project.trashDir, rel);
  if (!(await exists(base))) {
    return base;
  }
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  for (let i = 2; ; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!(await exists(candidate))) {
      return candidate;
    }
  }
}

// ---------------------------------------------------------------- 渲染模板

/**
 * 写角色卡时的入参。
 *
 * `appearsIn` 可省：手工新建的空卡还没有出场记录，硬要调用方传个 `[]`
 * 只是噪音。读回来的 `CharacterCard.appearsIn` 则一定是数组（缺席即空）。
 */
export type WritableCharacterCard = Omit<CharacterCard, 'relPath' | 'body' | 'appearsIn'> & {
  appearsIn?: number[];
};

/**
 * 写设定条目时的入参。slug 可以带子目录前缀（就是分类）。`brief` / `updatedThrough` / `bodyHash`
 * 没给就不写——改写一条已有条目时由调用方把读回来的原样带上。
 */
export type WritableLoreEntry = Omit<LoreEntry, 'relPath' | 'category' | 'brief'> & { brief?: string };

export function renderCharacterCard(card: WritableCharacterCard): string {
  const fm = stringifyFrontmatter({
    name: card.name,
    aliases: card.aliases,
    tags: card.tags,
    gender: card.gender,
    firstAppear: card.firstAppear,
    lastSeen: card.lastSeen,
    // 出场章节列表落在卡里，角色页不必读全部细纲就能显示「出场 12 章」，
    // 也方便作者/日后的检索功能按人物找章节。
    appearsIn: card.appearsIn?.length ? card.appearsIn.map(String) : undefined,
    updatedThrough: card.updatedThrough,
    // 「当前状态」归谁（D15，model/characterState.ts）：原样带着走。维护类动作重写整张卡时
    // 不重新盖章——作者改过的那一节，换个别名不该让它变成「机器写的」。
    stateThrough: card.stateThrough,
    stateHash: card.stateHash,
  });
  const body = stringifySections(card.sections as unknown as Record<string, string>, CHARACTER_SECTION_KEYS, {
    keepEmpty: true,
  });
  return `${fm}\n\n# ${card.name}\n\n${body}\n`;
}

/** 将设定条目渲染成作者可继续手改的普通 Markdown。 */
export function renderLoreEntry(entry: WritableLoreEntry): string {
  const fm = stringifyFrontmatter({
    title: entry.title,
    keywords: entry.keywords,
    brief: entry.brief?.trim() || undefined,
    updatedThrough: entry.updatedThrough,
    bodyHash: entry.bodyHash || undefined,
  });
  return `${fm}\n\n# ${entry.title}\n\n${entry.body.trim()}\n`;
}

export function emptyCharacterSections(): CharacterSections {
  return {
    身份: '',
    外貌: '',
    性格: '',
    语言习惯: '',
    人物关系: '',
    当前状态: '',
    暗设: '',
  };
}

// ---------------------------------------------------------------- 工具函数

/**
 * 递归列出目录下满足 `accept` 的文件的绝对路径（按路径排序，保证稳定）。
 *
 * 隐藏目录与 node_modules 一律跳过：`.trash/` 里躺着刚删掉的东西，
 * 再扫出来就等于没删。`skipDirs` 是额外要跳过的目录绝对路径。
 */
async function listFilesDeep(
  dir: string,
  accept: (fileName: string) => boolean,
  skipDirs?: ReadonlySet<string>
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > MAX_TREE_DEPTH) {
      return;
    }
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!isIgnoredDir(entry.name) && !skipDirs?.has(abs)) {
          await walk(abs, depth + 1);
        }
      } else if (entry.isFile() && accept(entry.name)) {
        out.push(abs);
      }
    }
  };
  await walk(dir, 1);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * 只列 `.md`。角色 / 设定用这一条——那两个区是插件自己的数据格式
 * （frontmatter + 固定小节），不跟着章节一起放宽扩展名。只列路径、不读内容。名词补全的表（`views/nameIndex.ts`）
 * 用同一条列文件，好跟 `listCharacters` / `listLore` 认的是同一批；全书查找也按它列角色卡与设定条目（`views/bookFind.ts`）。
 */
export async function listMarkdownDeep(dir: string): Promise<string[]> {
  return listFilesDeep(dir, (name) => name.toLowerCase().endsWith('.md'));
}

function baseName(absPath: string): string {
  return path.basename(absPath).replace(/\.md$/i, '');
}

/**
 * 标题 → 文件名词干。**空标题给空串，不给「未命名」**。
 *
 * `sanitizeFileName` 的兜底名是「未命名」，那是给「作者输了一串全是非法
 * 字符的名字」用的。但细纲与场景都允许**没有标题**——流水线新建出来的章
 * 就是纯序号名 `030.md`（标题要等剧情排完才定得下来，见 actions.ts 的
 * `newPlotFlow`）。直接套 sanitize 会得到 `030-未命名.md`：那是个假标题，
 * 而且它会进文件名、进段落说法、进上下文，作者还得手动去掉。
 */
function safeStem(title: string): string {
  return title.trim() ? sanitizeFileName(title) : '';
}

/** 细纲路径的文件名里那个章号；认不出是 undefined。 */
function parsePlotFileNameOf(plotRelPath: string): number | undefined {
  return parsePlotFileName(path.basename(plotRelPath))?.no;
}

// ---------------------------------------------------------------- 初始化模板

const STYLE_TEMPLATE = `# 文风指南

> 这份文件会在每次续写时注入 LLM。可以手写，也可以用命令「Novel: 提取文风指南」从已写章节自动生成。

## 叙事视角

第三人称限知视角，跟随主角。

## 句式节奏

以短句为主，动作场面进一步压缩句长；描写段落可适当铺陈。

## 对白比例

对白约占三成，人物说话要有各自的口癖，不写「他说道」以外的花哨提示语。

## 修辞偏好

克制使用比喻，避免堆砌形容词。

## 禁用词表

- 不使用「不禁」「顿时」「仿佛整个世界」这类套话
- 不写「总之」「综上」等议论腔
`;

/**
 * 全文大纲（原全书摘要）的空模板：只有「主线进展」一节——已经写完的部分，主线是怎么走过来的。伏笔与关系的变动
 * 归叙事线（`threads/`），往后的计划是情节大纲。
 */
const GLOBAL_SUMMARY_TEMPLATE = `---
through: 0
generatedBy: novelwarden
---

# 全文大纲

## 主线进展

（尚未生成。写完若干章后运行命令「Novel: 重建全文大纲」。）
`;

/** 全文大纲从前另有的三节（全书摘要时代）。老文件里留着，不读（{@link NovelProject.readGlobalSummary}）。 */
const RETIRED_GLOBAL_SECTIONS = new Set(['已收伏笔', '未收伏笔', '人物关系变动']);

/**
 * 去掉 {@link RETIRED_GLOBAL_SECTIONS} 那三节：标题（`##` 或 `###`，只有一批时阶段那一份直接落盘，是三级标题）
 * 到下一个同级或更高的标题为止。别的小节、作者自己加的，原样留着。
 */
function dropRetiredGlobalSections(body: string): string {
  const out: string[] = [];
  let skipping = 0;
  for (const line of body.split(/\r?\n/)) {
    const h = /^(#{1,3})(?!#)\s*(.*?)\s*#*\s*$/u.exec(line);
    if (h && (!skipping || h[1].length <= skipping)) {
      const retired = h[1].length >= 2 && RETIRED_GLOBAL_SECTIONS.has(h[2].replace(/[\s·・、,，.。:：/-]/g, ''));
      skipping = retired ? h[1].length : 0;
    }
    if (!skipping) {
      out.push(line);
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
