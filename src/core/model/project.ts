/**
 * `NovelProject`：数据访问层，只读——写盘全在 `core/workspace/`（第 7 条）。
 *
 * - 新工程的脚手架：`scaffold` 建固定目录、`createManifest` 写 manifest（按设计不走网关）；空模板的落点与内容
 *   `newProjectTemplates` 是纯数据，写模板经网关的 `Workspace.initializeProject`。不放示例角色卡。
 * - 章节列表（现扫 `chapters/`，不落盘）、`project.json` 的读写、架构的读取（`readBookConfig` / `readSettingDoc` / `settingFilled`）。
 * - 细纲按路径配对（第 8 条）：`listPlots` 递归扫 `summaries/`；`plotPathForChapter` / `plotMirrorOf` 算正文的镜像、
 *   `chapterPathForPlot` 反推；`plotOfChapter` / `plotFor` / `getPlot` 有正文只认镜像那一份、没有正文按章号认计划，
 *   `resolvePlot` 不冒认别的正文的细纲。新一章落点 `subdirForNewChapter` / `plotPathOfNo`：跟上一章同一个子目录，
 *   接在最后、又有卷还空着时落进第一个空卷；分卷 `listVolumes` 是章节根下的一级目录，布局（各卷章号区间、卷序、
 *   空卷）由 `volumeLayout` 一次算出。
 * - 定稿的查询：`finalizedPlotOf`（`sourceHash` 对得上正文才算），`staleChapters` / `finalizedFacts` 都从它取。
 * - 草稿按章节路径镜像、`nextPlotNo` / `nextChapterNo`、`.novelforge` / `.novel` → `.novelwarden` 的迁移检测、
 *   各区目录的递归扫描，以及回收站落点 `trashPathFor`（保留原相对路径、同名加序号，第 6 条；放在这一层是因为
 *   `model/` 不能依赖网关）。
 */
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readConfig } from '../config';
import { describeError, scoped } from '../runtime/logger';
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
  asBoolean,
  asNumber,
  asNumberArray,
  asString,
  hasContent,
  parseMarkdown,
  pickSections,
  replaceSectionText,
  rewriteFrontmatter,
  setFrontmatterField,
  stringifyFrontmatter,
  stringifySections,
  stripH1,
} from './markdown';
import { isChapterFileName, isMarkdownExt, isMarkdownPath, parseChapterFileName } from './chapterFile';
import { Plot, isPlotFileName, parsePlotFile, parsePlotFileName, plotFileName } from './plotFile';
import { FileCache } from './fileCache';
import { isMinorEdit, isSynced, measureEdit } from './syncFresh';
import { loreCategoryOfSlug } from './loreFile';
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
import { ThreadBook, ThreadsMark, UNFILED_NAME, markOfJudged, parseThreadFile, parseUnfiledFile } from './threadFile';
import { assembleThreadBook, judgedThreadChapters } from './plotThreads';
import { assembleTimeline, parseNumber } from './timelineFile';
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
import { REVIEW_FILE_NAME, reviewState } from './reviewFile';
import { LEDGER_DIR_NAME, LEDGER_EXT } from './ledgerFile';

const log = scoped('工程');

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

/** 分卷布局里的一章：章号与它所在的子目录（相对章节根与 `summaries/` 的同一段，`''` 是根）。见 {@link NovelProject.volumeLayout}。 */
export interface VolumeSlot {
  no: number;
  dir: string;
}

/** {@link NovelProject.volumeLayout} 的结果。 */
export interface VolumeLayout {
  slots: readonly VolumeSlot[];
  /** 卷（`dir` 的第一段，根是 `''`）→ 卷内的章号区间。只记有章的卷（正文或细纲在里面）。 */
  spans: ReadonlyMap<string, { from: number; to: number }>;
  /** 章节根下的一级目录，有章的按最小章号、其余按卷序号排。 */
  volumes: readonly string[];
  /** `volumes` 里正文与细纲都还没有的卷，顺序同上。 */
  empty: readonly string[];
  /** 全书最大的章号；一章都没有是 0。 */
  last: number;
}

/** 每份 `project.json` 一条队（`NovelProject.updateManifest`）：键是绝对路径，几个实例开着同一个工程也排在一起。 */
const manifestQueue = new Map<string, Promise<unknown>>();

/** 程序认识的键。其余的（作者或别的工具加的）写回时原样留着。 */
const MANIFEST_KEYS = ['version', 'title', 'author', 'globalSummaryThrough', 'gitAutoSync', 'syncJudge'] as const satisfies readonly (keyof ProjectManifest)[];

/** 从前写过、现在不记的键（章节清单，见 `MANIFEST_VERSION`）：不读，下次写入时去掉。 */
const RETIRED_MANIFEST_KEYS = ['chapters'] as const;

const manifestText = (manifest: object): string => `${JSON.stringify(manifest, null, 2)}\n`;

/** 不是一个 JSON 对象就是 undefined。 */
function parseManifestJson(raw: string): Partial<ProjectManifest> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Partial<ProjectManifest>) : undefined;
  } catch {
    return undefined;
  }
}

/** 缺的键补上缺省。 */
function manifestOf(parsed: Partial<ProjectManifest> = {}): ProjectManifest {
  return {
    version: parsed.version ?? MANIFEST_VERSION,
    title: parsed.title ?? '未命名',
    author: parsed.author ?? '',
    globalSummaryThrough: parsed.globalSummaryThrough,
    ...(parsed.gitAutoSync === true ? { gitAutoSync: true } : {}),
    ...(parsed.syncJudge === false ? { syncJudge: false as const } : {}),
  };
}

/**
 * 小说工程的数据访问层。
 *
 * 约定：所有 read* 方法每次都读盘（作者随时可能在编辑器里手改文件）。章节与细纲两份列表整份缓存，由 FileSystemWatcher
 * 主动失效；失效之后重列，以及每次列角色卡、设定，每份文件都去看一眼磁盘，没动过的不重读（model/fileCache.ts）。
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
 * 架构层的两份文档（`config.md` / `premise.md`）与大纲、文风同级，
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
  private bookConfigCache: BookConfig | undefined;
  /** 逐份文件的解析结果。每次用之前都核对磁盘，所以 `invalidate()` 不清它们。 */
  private readonly chapterFiles = new FileCache<Chapter>();
  private readonly plotFiles = new FileCache<Plot>();
  private readonly characterFiles = new FileCache<CharacterCard>();
  private readonly loreFiles = new FileCache<LoreEntry>();
  /**
   * 微改判定的结果（{@link markMinorEdits}）。键是「同步指纹 | 正文指纹」，另记判的时候那份名单的指纹，全由内容定，
   * 所以 `invalidate()` 不清它：磁盘变了，键自然跟着变。
   */
  private minorCache = new Map<string, { names: string; minor: boolean; changed: number }>();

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
  private bookConfigRead: Promise<BookConfig> | undefined;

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

  /**
   * 自定义敏感词表（`.novelwarden/sensitive.txt`，格式见 `model/sensitiveWords.ts`）。可选：作者在内置编辑器里点
   * 「编辑敏感词表…」时才建。只给编辑器的写作体检用，不进生成链。
   */
  get sensitivePath(): string {
    return path.join(this.novelDir, SENSITIVE_FILE_NAME);
  }

  /**
   * 审核指南（`.novelwarden/review.md`，格式见 `model/reviewFile.ts`）。可选：作者在工程页点「审核指南」或 agent 写它时才建。
   * **写审隔离**：只给审核 agent 读，`context/`、`generation/` 不许读它（tests/contract/reviewIsolation.test.js）。
   */
  get reviewPath(): string {
    return path.join(this.novelDir, REVIEW_FILE_NAME);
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

  /** 全书走向（`.novelwarden/premise.md`）。 */
  get premisePath(): string {
    return path.join(this.novelDir, 'premise.md');
  }

  /** 架构文档的绝对路径。角色图谱、设定清单没有自己的文件，给的是角色目录、设定目录。 */
  settingPath(doc: SettingDoc): string {
    switch (doc) {
      case 'config':
        return this.configPath;
      case 'premise':
        return this.premisePath;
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
   * 同步基线（`.novelwarden/checkpoints/syncbase/<同步指纹>.txt`）：同步（或标为未改剧情）那一刻的正文原样，
   * 文件名就是那一次记进细纲的 `sourceHash`。扫章节时拿它与现在的正文比，判微改（model/syncFresh.ts）。
   * 放在存档点目录下：同是 Novelwarden 自己的内部快照，界面与检索看不见、不进 git、不进存档点；
   * 写与清理在 workspace/syncBase.ts。
   */
  get syncBaseDir(): string {
    return path.join(this.checkpointsDir, 'syncbase');
  }

  /**
   * 章节候选稿（`.novelwarden/candidates/<编号>/`）：外部 agent 从某一章另开的稿子，每一版一个不可变的文件（布局见
   * workspace/candidates.ts）。不是现在的书：界面、检索、上下文、存档点与 Git 自动同步都看不见它。
   */
  get candidatesDir(): string {
    return path.join(this.novelDir, 'candidates');
  }

  /** 同步指纹为 `sourceHash` 的那一版正文（已 trim）。没有、读不出、内容对不上指纹都是 undefined。 */
  async readSyncBase(sourceHash: string): Promise<string | undefined> {
    if (!/^[0-9a-f]{16}$/.test(sourceHash)) {
      return undefined;
    }
    try {
      const raw = await readTextIfExists(path.join(this.syncBaseDir, `${sourceHash}.txt`));
      const body = raw?.trim();
      return body !== undefined && hash(body) === sourceHash ? body : undefined;
    } catch {
      return undefined;
    }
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

  /**
   * 章节履历（`.novelwarden/ledger/`）：一章一份、只追加的工具执行记录（格式见 model/ledgerFile.ts）。镜像正文在章节根下的
   * 相对路径、扩展名换成 `.jsonl`，正文改名或搬家时跟着走（`handlers/chapter.ts` 的 `carryLedger`）。进 git，不存历史版本、
   * 不进存档点；**写手那一侧不读它**。
   */
  get ledgerDir(): string {
    return path.join(this.novelDir, LEDGER_DIR_NAME);
  }

  /**
   * 正文（文件或目录）→ 履历那边的镜像（工作区相对路径，正斜杠）。不在章节根下时 undefined。纯计算，不碰磁盘。
   *   `chapters/第一卷/003-深处.txt` → `.novelwarden/ledger/第一卷/003-深处.jsonl`
   * 目录原样镜像（搬分卷时整棵跟着走），同 {@link plotMirrorOf}。
   */
  ledgerMirrorOf(chapterRelPath: string, isDir = false): string | undefined {
    const under = this.underChapters(chapterRelPath);
    if (!under) {
      return undefined;
    }
    const parsed = path.posix.parse(under);
    const mirror = isDir ? under : path.posix.join(parsed.dir, `${parsed.name}${LEDGER_EXT}`);
    return this.relPath(path.join(this.ledgerDir, mirror));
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
   * - **接在全书最后、又有一卷还空着**（作者右键「新建卷」刚建的，正文与细纲都还没有）：落进**第一个**空卷
   *   （按卷序号排，{@link volumeLayout}）——新的一卷从这一章开始（2026-10-23 作者定：新建的默认放进最新一卷；
   *   2026-12-13 MCP 分卷设计稿第 4 节改为「第一个」：预建了第二卷、第三卷时下一章该进第二卷。从前按拼音排卷名、
   *   取最后一个，`第一卷 第二卷` 碰巧挑对，`第二卷 第三卷` 就挑成了第三卷）。
   * - 否则**跟上一章放在一起**。上一章 = 章号比它小的里面最大的那一章；它有正文看正文所在的子目录，
   *   只有细纲看细纲所在的子目录。前面一章都没有就是根。
   *
   * 分卷的书写到第二卷时，新排的细纲与新写的正文于是都落进 `第二卷/`，不会掉回根下；
   * 补中间空着的章号时仍跟上一章，不会被拉进最新的一卷。
   */
  async subdirForNewChapter(no: number): Promise<string> {
    const layout = await this.volumeLayout();
    if (no > layout.last && layout.empty.length > 0) {
      return layout.empty[0];
    }
    let best: VolumeSlot | undefined;
    for (const slot of layout.slots) {
      // slots 按章号升序；同号取第一份（正文按路径排的第一份），与流水线同一个口径。
      if (slot.no < no && (!best || slot.no > best.no)) {
        best = slot;
      }
    }
    return best?.dir ?? '';
  }

  /**
   * 全书的分卷布局：每一章落在哪个子目录、各卷的章号区间、卷的顺序、哪些卷还空着。{@link subdirForNewChapter}、
   * {@link listVolumes} 与 MCP 的 `volume` 参数（tools/novel/locator.ts）共用这一份，落点与界面上的卷序才说的是同一件事。
   *
   * - `slots`：一章一条（同号多份正文各一条），按章号升序。有正文看正文所在的子目录，只有细纲看细纲所在的子目录；
   *   `dir` 相对章节根与 `summaries/` 的同一段，`''` 是根。不在章节根 / `summaries/` 下的（配置被改坏）不进来。
   * - `spans`：按卷（`dir` 的第一段，根是 `''`）记章号区间。
   * - `volumes`：章节根下的一级目录（空的也在，{@link listVolumes} 就是它）。有章的卷按卷内最小章号排（章号全书连续，
   *   卷的先后跟着章走）；其余按卷序号（卷名里第一段数字，中文数字也认）排在后面，取不到序号的最后、按名字排。
   *   从前一律按卷名 `localeCompare`，中文数字按拼音排成「第二卷 第三卷 第十卷 第十一卷 第四卷 第一卷」。
   * - `empty`：`volumes` 里正文与细纲都还没有的卷（顺序同上）。细纲占着的卷不算空，哪怕那是一份没配上正文的孤儿。
   * - `last`：全书最大的章号（正文与细纲都算），0 是一章都没有。
   *
   * 只多读一次章节根目录；章节、细纲两份列表有缓存，并发调用合并成同一次扫描。
   */
  async volumeLayout(): Promise<VolumeLayout> {
    const [plots, chapters, names] = await Promise.all([this.listPlots(), this.listChapters(), this.readVolumeDirs()]);
    const slots: VolumeSlot[] = [];
    const used = new Set<string>();
    let last = 0;
    const dirOf = (under: string): string => {
      const parent = path.posix.dirname(under);
      return parent === '.' ? '' : parent;
    };
    const consider = (no: number, under: string | undefined) => {
      last = Math.max(last, no);
      if (under === undefined) {
        return;
      }
      const dir = dirOf(under);
      used.add(volumeOfDir(dir));
      slots.push({ no, dir });
    };
    const written = new Set<number>();
    for (const chapter of chapters) {
      written.add(chapter.order);
      consider(chapter.order, this.underChapters(chapter.relPath));
    }
    for (const plot of plots) {
      const under = this.underPlots(plot.relPath);
      if (!written.has(plot.no)) {
        // 正文在的章看正文：上一轮已经按正文算过了，细纲只补「还没有正文」的那几号。
        consider(plot.no, under);
      } else if (under !== undefined) {
        // 落点仍看正文，但细纲占着的卷也不算空。
        used.add(volumeOfDir(dirOf(under)));
      }
    }
    // 稳定排序：同号的几条保持「正文按路径排」的先后。
    slots.sort((a, b) => a.no - b.no);
    const spans = new Map<string, { from: number; to: number }>();
    for (const slot of slots) {
      const vol = volumeOfDir(slot.dir);
      const span = spans.get(vol);
      if (span) {
        span.from = Math.min(span.from, slot.no);
        span.to = Math.max(span.to, slot.no);
      } else {
        spans.set(vol, { from: slot.no, to: slot.no });
      }
    }
    const byName = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true });
    const byOrdinal = (a: string, b: string) => {
      const x = volumeOrdinal(a);
      const y = volumeOrdinal(b);
      if (x !== undefined && y !== undefined && x !== y) {
        return x - y;
      }
      if ((x === undefined) !== (y === undefined)) {
        return x === undefined ? 1 : -1;
      }
      return byName(a, b);
    };
    const filled = names.filter((n) => spans.has(n));
    const others = names.filter((n) => !spans.has(n));
    filled.sort((a, b) => (spans.get(a)?.from ?? 0) - (spans.get(b)?.from ?? 0) || byOrdinal(a, b));
    others.sort(byOrdinal);
    return {
      slots,
      spans,
      volumes: [...filled, ...others],
      empty: others.filter((n) => !used.has(n)),
      last,
    };
  }

  /**
   * 正文或细纲落在哪一卷：章节根（或 `summaries/`）下第一级目录名，直接在根下是 `''`，两边都不在是 undefined。
   * 先认细纲：`chaptersDir` 配成 `.` 时 `summaries/` 也在章节根下面，先认章节会把元数据目录当成一卷。纯计算，不碰磁盘。
   */
  volumeOf(relPath: string): string | undefined {
    const under = this.underPlots(relPath) ?? this.underChapters(relPath);
    if (under === undefined) {
      return undefined;
    }
    const parent = path.posix.dirname(under);
    return parent === '.' ? '' : volumeOfDir(parent);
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
    this.bookConfigCache = undefined;
    // 元数据目录可能刚被初始化 / 迁移 / 改名（磁盘变过了）：下一次访问重新解析。
    this.novelDirCache = undefined;
    // 在途的那一轮扫的是**变更之前**的磁盘状态：不能再让新调用方搭它的车，
    // 世代号 +1 也让它扫完后不要回填缓存（见 generation）。
    this.chapterScan = undefined;
    this.plotScan = undefined;
    this.bookConfigRead = undefined;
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

  /** 写新工程的 manifest（`project.json`）。有了它 `isInitialized` 才为真。 */
  async createManifest(meta: { title: string; author: string }): Promise<void> {
    this.invalidate();
    const manifest: ProjectManifest = {
      version: MANIFEST_VERSION,
      title: meta.title,
      author: meta.author,
    };
    await this.writeManifest(manifest);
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
    // 这一趟真的读过的正文，判微改时不必再读一遍；没动过的章不在里面。
    const bodies = new Map<string, string>();
    const files = await listFilesDeep(this.chaptersDir, isChapterFileName, this.chapterSkipDirs());
    for (const abs of files) {
      const parsed = parseChapterFileName(path.basename(abs));
      if (!parsed) {
        continue; // 容错优先：accept 与 parse 用同一套规则，理论上到不了这里
      }
      let chapter: Chapter | undefined;
      try {
        chapter = await this.chapterFiles.read(abs, (raw) => {
          const body = raw.trim();
          // 章名只认文件名（名字只存一处）。`.md` 正文开头的 `# 标题` 是正文里的一行字（算进指纹、不当章名），
          // 只在数字数、喂上下文时剥掉（`readChapterText`）；.txt 正文里一行「# 分隔」原样是正文。
          const markdown = isMarkdownExt(parsed.ext);
          const title = parsed.stem.trim() || `第 ${parsed.order} 章`;
          const relPath = this.relPath(abs);
          bodies.set(relPath, body);
          return {
            order: parsed.order,
            title,
            relPath,
            wordCount: countWords(markdown ? stripH1(body) : body),
            // 哈希的永远是整份正文（含标题行）——定稿对不对得上靠它，口径不能变。
            contentHash: hash(body),
          };
        });
      } catch (err) {
        // 第 1 条容错优先：个别章节文件不可读（如 EACCES）时跳过并记日志，不拖垮整次扫描或进程。
        log.warn(`跳过不可读章节：${this.relPath(abs)}`, describeError(err));
        continue;
      }
      if (!chapter) {
        continue; // 列完到读它之间被删了（作者删文件、Git 切分支）：当没有，不连累整次扫描
      }
      chapters.push(chapter);
    }
    this.chapterFiles.keepOnly(files);

    chapters.sort((a, b) => a.order - b.order || a.relPath.localeCompare(b.relPath));
    await this.markMinorEdits(chapters, bodies);
    // 扫的过程中磁盘变过（invalidate 被调用）：结果照样交给等它的人——那是他们
    // 请求时的状态，不算错——但不进缓存，否则下一次读会拿到已经过时的全书列表。
    if (generation === this.generation) {
      this.chapterCache = chapters;
    }
    return chapters;
  }

  /**
   * 同步之后正文只有微改的章，记上 `minorOf` / `minorChars`（第 18 条 (c)，判据在 model/syncFresh.ts）。
   *
   * 只看同步过、正文变过、而且找得到同步基线的章；名单是全部角色卡的名字与别名、设定条目名与关键词，
   * 加上这一章细纲记的出场人物。名单读不出就一章都不记（宁可多同步，不能把改了人的章当成微改）。
   * 结果按内容缓存，正文不动时重扫不重算。
   */
  private async markMinorEdits(chapters: Chapter[], bodies: ReadonlyMap<string, string>): Promise<void> {
    let plots: Plot[] | undefined;
    let names: string[] | undefined | null;
    for (const chapter of chapters) {
      if (chapter.wordCount <= 0) {
        continue;
      }
      plots ??= await this.listPlots().catch(() => [] as Plot[]);
      const mirror = this.plotPathForChapter(chapter.relPath);
      const plot = plots.find((p) => p.relPath === mirror);
      const sourceHash = plot?.sourceHash;
      if (!plot || !sourceHash || sourceHash === chapter.contentHash) {
        continue;
      }
      const key = `${sourceHash}|${chapter.contentHash}`;
      let verdict = this.minorCache.get(key);
      // 判过的不必再读基线与正文，只核对名单变没变。
      let base = verdict ? undefined : await this.readSyncBase(sourceHash);
      if (!verdict && base === undefined) {
        continue;
      }
      if (names === undefined) {
        names = await this.knownNames().catch(() => null);
      }
      if (names === null) {
        return;
      }
      const chapterNames = [...names, ...plot.characters, ...plot.cast.flatMap((c) => [c.name, ...c.aliases])];
      const namesHash = hash(chapterNames.join('\n'));
      if (verdict?.names !== namesHash) {
        base ??= await this.readSyncBase(sourceHash);
        const body = bodies.get(chapter.relPath) ?? (await this.bodyIfUnchanged(chapter));
        if (base === undefined || body === undefined) {
          continue;
        }
        const m = measureEdit(base, body, chapterNames);
        verdict = { names: namesHash, minor: isMinorEdit(m), changed: m.changed };
        if (this.minorCache.size >= 1000) {
          this.minorCache.clear();
        }
        this.minorCache.set(key, verdict);
      }
      if (verdict.minor) {
        chapter.minorOf = sourceHash;
        chapter.minorChars = verdict.changed;
      }
    }
  }

  /**
   * 磁盘上此刻有哪几份第 `no` 章的正文与细纲（工程相对路径）。同步扫目录、不走缓存、不读内容：给写下新章的前一刻核对用，
   * 那时等一次异步读写，别处就又能插进来建一章。
   */
  filesOfNoNow(no: number): { chapters: string[]; plots: string[] } {
    const walk = (dir: string, accept: (name: string) => boolean, skip?: ReadonlySet<string>, depth = 1): string[] => {
      let entries: import('node:fs').Dirent[];
      try {
        entries = depth > MAX_TREE_DEPTH ? [] : fsSync.readdirSync(dir, { withFileTypes: true });
      } catch {
        return [];
      }
      return entries.flatMap((e) => {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          return isIgnoredDir(e.name) || skip?.has(abs) ? [] : walk(abs, accept, skip, depth + 1);
        }
        return e.isFile() && accept(e.name) ? [this.relPath(abs)] : [];
      });
    };
    return {
      chapters: walk(this.chaptersDir, (name) => parseChapterFileName(name)?.order === no, this.chapterSkipDirs()),
      plots: walk(this.plotsDir, (name) => parsePlotFileName(name)?.no === no),
    };
  }

  /** 这一章的正文（已 trim）。扫完之后又被改过、读不到都是 undefined：下一次扫再判。 */
  private async bodyIfUnchanged(chapter: Chapter): Promise<string | undefined> {
    const body = (await readTextIfExists(this.pathOf(chapter.relPath)).catch(() => undefined))?.trim();
    return body !== undefined && hash(body) === chapter.contentHash ? body : undefined;
  }

  /** 判微改用的名单：角色卡的名字与别名、设定条目名与关键词。 */
  async knownNames(): Promise<string[]> {
    const [cards, lore] = await Promise.all([this.listCharacters(), this.listLore()]);
    return [...cards.flatMap((c) => [c.name, ...c.aliases]), ...lore.flatMap((e) => [e.title, ...e.keywords])];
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
    return this.listLooseFiles((name) => path.extname(name).toLowerCase() === '.txt');
  }

  /**
   * 工程里文件名过得了 `accept` 的作者文件：**章节文件、草稿与导出的全文除外**，按路径排序（{@link listImportableTexts}
   * 是它的 `.txt` 版；MCP 的 `catalog scope=file` 拿它列「对象以外的作者文件」，再按 `kindOfPath` 去掉细纲、角色卡这类对象）。
   * 隐藏目录不扫（元数据目录与 `.git` 都在里面）。只列路径与大小，不读内容。
   */
  async listLooseFiles(accept: (fileName: string) => boolean): Promise<{ relPath: string; bytes: number }[]> {
    const chaptersRoot = path.resolve(this.chaptersDir);
    const out: { relPath: string; bytes: number }[] = [];
    for (const abs of await listFilesDeep(this.root, accept, new Set([this.draftsDir, this.exportDir]))) {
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
    // readdir 的顺序随文件系统而定：排一下，同一份工程两次列出来一样。
    return out.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-Hans-CN', { numeric: true }));
  }

  /** 下一个可用章节序号。 */
  async nextChapterOrder(): Promise<number> {
    const chapters = await this.listChapters();
    return chapters.length === 0 ? 1 : Math.max(...chapters.map((c) => c.order)) + 1;
  }

  // 新建章节（createChapter）搬进了 `core/workspace/`：同名一律报错退出是网关的活。这一层只留领域查询。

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
    const raw = await readText(this.manifestPath).catch(() => undefined);
    return manifestOf(raw === undefined ? undefined : parseManifestJson(raw));
  }

  /**
   * 改 `project.json` 的唯一入口（新建工程那一次除外）：排队读、改、写，两处同时改不会互相盖掉；程序不认识的键原样留着，
   * 不再记的键（{@link RETIRED_MANIFEST_KEYS}）顺手去掉；改完一字不差就不写。
   *
   * **读不懂就不写**，返回 undefined：里面是冲突标记或半截 JSON 时，按缺省值写回去会把书名、水位、自动同步这些开关一起
   * 冲掉，留着原样作者还能手工修。
   */
  async updateManifest(edit: (manifest: ProjectManifest) => void): Promise<ProjectManifest | undefined> {
    const file = this.manifestPath;
    const run = (manifestQueue.get(file) ?? Promise.resolve()).then(async () => {
      const raw = await readTextIfExists(file);
      const parsed = raw === undefined ? {} : parseManifestJson(raw);
      if (!parsed) {
        return undefined;
      }
      const manifest = manifestOf(parsed);
      edit(manifest);
      const ours = new Set<string>([...MANIFEST_KEYS, ...RETIRED_MANIFEST_KEYS]);
      const extra = Object.fromEntries(Object.entries(parsed).filter(([key]) => !ours.has(key)));
      const next = manifestText({ ...manifest, ...extra });
      if (next !== raw) {
        await writeText(file, next);
      }
      return manifest;
    });
    const settled = run.catch(() => undefined);
    manifestQueue.set(file, settled);
    try {
      return await run;
    } finally {
      if (manifestQueue.get(file) === settled) {
        manifestQueue.delete(file);
      }
    }
  }

  /** 没有 `project.json` 就照缺省值建一份；有就不动，读不懂的也不动。 */
  async ensureManifest(): Promise<void> {
    if (!(await this.isInitialized())) {
      await this.updateManifest(() => undefined);
    }
  }

  /** 作者在界面上拨的开关：没存下要说出来（{@link updateManifest} 读不懂时返回 undefined）。 */
  private async setManifestSwitch(edit: (manifest: ProjectManifest) => void): Promise<void> {
    if (!(await this.updateManifest(edit))) {
      throw new Error(`${this.relPath(this.manifestPath)} 里的内容读不懂（不是合法的 JSON，可能留着 Git 冲突标记），这次没有保存。请先把它修好。`);
    }
  }

  async writeManifest(manifest: ProjectManifest): Promise<void> {
    await writeText(this.manifestPath, manifestText(manifest));
  }

  /** 读工程级「Git 自动同步」开关（`project.json` 的 `gitAutoSync`），默认关闭。 */
  async readGitAutoSync(): Promise<boolean> {
    return (await this.readManifest()).gitAutoSync === true;
  }

  /** 写工程级「Git 自动同步」开关（`project.json` 的 `gitAutoSync`）。关闭时省略该键，保持文件干净。 */
  async setGitAutoSync(enabled: boolean): Promise<void> {
    await this.setManifestSwitch((manifest) => {
      if (enabled) {
        manifest.gitAutoSync = true;
      } else {
        delete manifest.gitAutoSync;
      }
    });
  }

  /** 读工程级「同步前先判断改动」开关（`project.json` 的 `syncJudge`），缺省开。 */
  async readSyncJudge(): Promise<boolean> {
    return (await this.readManifest()).syncJudge !== false;
  }

  /** 写工程级「同步前先判断改动」开关。开着时省略该键（缺省就是开）。 */
  async setSyncJudge(enabled: boolean): Promise<void> {
    await this.setManifestSwitch((manifest) => {
      if (enabled) {
        delete manifest.syncJudge;
      } else {
        manifest.syncJudge = false;
      }
    });
  }

  /**
   * 这一章定稿过、而且对得上的那份细纲：正文镜像的那份细纲的 `sourceHash` 等于正文现在的 `contentHash`，
   * 或者之后正文只有微改（判据在 model/syncFresh.ts）。没定稿过、或定稿之后正文又改过（不止微改），都是 undefined。
   */
  async finalizedPlotOf(chapter: Chapter): Promise<Plot | undefined> {
    const plot = await this.plotOfChapter(chapter);
    return plot && isSynced(plot.sourceHash, chapter) ? plot : undefined;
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
        const plot = await this.plotFiles.read(abs, (raw) => parsePlotFile(raw, this.relPath(abs)));
        if (plot) {
          plots.push(plot);
        }
      } catch {
        // 读盘失败（权限、编码）当作这一章没有细纲。解析失败在 parsePlotFile
        // 里已经退化过一层了，能走到这里的只有 I/O 异常。
      }
    }
    this.plotFiles.keepOnly(files);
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
    if (this.bookConfigCache) {
      return this.bookConfigCache;
    }
    if (this.bookConfigRead) {
      return this.bookConfigRead;
    }
    const gen = this.generation;
    const p = (async () => {
      const raw = (await readTextIfExists(this.configPath).catch(() => undefined)) ?? '';
      const parsed = parseBookConfig(raw, this.relPath(this.configPath));
      if (this.generation === gen) {
        this.bookConfigCache = parsed;
      }
      return parsed;
    })();
    this.bookConfigRead = p;
    try {
      return await p;
    } finally {
      if (this.bookConfigRead === p) {
        this.bookConfigRead = undefined;
      }
    }
  }

  /** 读全书走向（配置也能读，只取小节）。文件不在就是全空的小节。 */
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
    const [config, premise, characters, chapters] = await Promise.all([
      known?.config ? { sections: known.config.sections as Record<string, string> } : this.readSettingDoc('config'),
      this.readSettingDoc('premise'),
      known?.characters ?? this.listCharacters(),
      known?.chapters ?? this.listChapters(),
    ]);
    const hasProse = chapters.some((c) => c.wordCount > 0);
    // 只要知道有没有：不读条目内容，列一下文件就够了。
    const entries = hasProse ? 0 : known?.lore ? known.lore.length : (await listMarkdownDeep(this.loreDir)).length;
    return {
      config: isSettingFilled('config', config.sections),
      premise: isSettingFilled('premise', premise.sections),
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
    const special = [this.relPath(this.unfiledPath)];
    const rels = names
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }))
      .map((name) => this.relPath(path.join(this.threadsDir, name)));
    return [...rels.filter((r) => !special.includes(r)), ...special.filter((r) => rels.includes(r))];
  }

  /**
   * 叙事线：线文件（只有定义：各条线按文件名排，`index` 是这个顺序；「未归属的伏笔」）+ 各章细纲的「叙事线」一节（事件）+ 故事时间
   * （`config.md` 的历法与起点 + 各章细纲的「故事时间」一节），拼成一份（model/plotThreads.ts、model/timelineFile.ts）。没有目录、
   * 没有那份保留文件都当空的。解析失败退化为认不出的行跳过，绝不抛（第 1 条）。
   */
  async readThreads(): Promise<ThreadBook> {
    const unfiledRel = this.relPath(this.unfiledPath);
    const threads: ThreadBook['threads'] = [];
    let unfiledRaw = '';
    for (const rel of await this.listThreadPaths()) {
      const raw = await readTextIfExists(this.pathOf(rel));
      if (raw === undefined) {
        continue; // 列完到读它之间被删了：当没有
      }
      if (rel === unfiledRel) {
        unfiledRaw = raw;
      } else {
        threads.push(parseThreadFile(raw, rel, threads.length));
      }
    }
    const [plots, book] = await Promise.all([this.listPlots(), this.readBookConfig()]);
    const assembled = assembleThreadBook({ threads, unfiled: parseUnfiledFile(unfiledRaw, unfiledRel) }, plots);
    const timeline = assembleTimeline(
      { relPath: this.relPath(this.configPath), calendar: book.calendar, start: book.storyStart },
      plots
    );
    return { ...assembled, timeline };
  }

  /**
   * 叙事线判到哪：定稿过、细纲里有「叙事线」一节的章（「无」也算）。从第 1 章起连续判过的是水位，之后零散判过的另列。
   * 不落盘：判没判过就看细纲里有没有这一节（model/plotThreads.ts）。
   */
  async readThreadsMark(): Promise<ThreadsMark> {
    return markOfJudged(judgedThreadChapters(await this.listPlots()));
  }

  // ---------------------------------------------------------------- 角色 / 设定 / 文风

  async listCharacters(): Promise<CharacterCard[]> {
    const files = await listMarkdownDeep(this.charactersDir);
    const cards: CharacterCard[] = [];
    for (const abs of files) {
      const card = await this.characterFiles.read(abs, (raw) => {
        const { frontmatter, body } = parseMarkdown(raw);
        const slug = this.slugUnder(this.charactersDir, abs);
        return {
          slug,
          relPath: this.relPath(abs),
          // 名字就是文件名词干（名字只存一处）；旧卡 frontmatter 的 `name` 与 `# 名字` 不读（工程页「整理名字副本」删掉它们）。
          name: baseName(abs),
          aliases: asArray(frontmatter.aliases),
          tags: asArray(frontmatter.tags),
          gender: normalizeGender(frontmatter.gender),
          firstAppear: asNumber(frontmatter.firstAppear),
          lastSeen: asNumber(frontmatter.lastSeen),
          appearsIn: asNumberArray(frontmatter.appearsIn),
          updatedThrough: asNumber(frontmatter.updatedThrough),
          ...throughField(frontmatter.baseThrough),
          archived: asBoolean(frontmatter.archived) || undefined,
          body: stripH1(body),
          sections: pickSections<keyof CharacterSections>(body, CHARACTER_SECTION_KEYS) as CharacterSections,
        };
      });
      if (card) {
        cards.push(card); // 没有的是列完到读它之间被删了
      }
    }
    this.characterFiles.keepOnly(files);
    cards.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return cards;
  }

  async listLore(): Promise<LoreEntry[]> {
    const files = await listMarkdownDeep(this.loreDir);
    const entries: LoreEntry[] = [];
    for (const abs of files) {
      const entry = await this.loreFiles.read(abs, (raw) => {
        const { frontmatter, body } = parseMarkdown(raw);
        const slug = this.slugUnder(this.loreDir, abs);
        const updatedThrough = asNumber(frontmatter.updatedThrough);
        const bodyHash = asString(frontmatter.bodyHash);
        return {
          slug,
          relPath: this.relPath(abs),
          // 同角色卡：标题就是文件名词干，旧条目 frontmatter 的 `title` 与 `# 标题` 不读。
          title: baseName(abs),
          keywords: asArray(frontmatter.keywords),
          brief: asString(frontmatter.brief),
          category: loreCategoryOfSlug(slug),
          ...(updatedThrough !== undefined && updatedThrough >= 0 ? { updatedThrough } : {}),
          ...throughField(frontmatter.baseThrough),
          ...(asBoolean(frontmatter.alwaysInclude) ? { alwaysInclude: true } : {}),
          ...(asBoolean(frontmatter.archived) ? { archived: true } : {}),
          ...(bodyHash ? { bodyHash } : {}),
          body: stripH1(body),
        };
      });
      if (entry) {
        entries.push(entry); // 没有的是列完到读它之间被删了
      }
    }
    this.loreFiles.keepOnly(files);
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
   * 分卷（2026-10-23）：章节根下的一级目录名，空的也在内（作者右键「新建卷」刚建好、还没往里放章）。一卷就是一个目录，
   * 卷里还可以再分子目录；细纲在 `summaries/` 下镜像同一个目录，卷只是收纳——章号全书连续，不按卷重排。
   * 顺序见 {@link volumeLayout}：有章的卷按卷内最小章号，空卷按卷序号排在后面。
   */
  async listVolumes(): Promise<string[]> {
    return [...(await this.volumeLayout()).volumes];
  }

  /** 章节根下的一级目录名（不排序；隐藏目录与 `node_modules` 不算）。读不了章节根就是空的。 */
  private async readVolumeDirs(): Promise<string[]> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(this.chaptersDir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.filter((e) => e.isDirectory() && !isIgnoredDir(e.name)).map((e) => e.name);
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

  /** 审核指南写了没有（`reviewState`）：catalog 总览用。读不动当没有（第 1 条）。 */
  async reviewGuideState(): Promise<'missing' | 'template' | 'written'> {
    return reviewState(await readTextIfExists(this.reviewPath).catch(() => undefined));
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
 * 写角色卡时的入参。名字就是 `slug` 的最后一段（文件名词干），卡里不再另记一份 `name`。
 *
 * `appearsIn` 可省：手工新建的空卡还没有出场记录，硬要调用方传个 `[]`
 * 只是噪音。读回来的 `CharacterCard.appearsIn` 则一定是数组（缺席即空）。
 */
export type WritableCharacterCard = Omit<CharacterCard, 'relPath' | 'body' | 'appearsIn' | 'name'> & {
  appearsIn?: number[];
};

/**
 * 写设定条目时的入参。slug 可以带子目录前缀（就是分类），最后一段就是标题，条目里不再另记一份 `title`。
 * `brief` / `updatedThrough` / `bodyHash` 没给就不写——改写一条已有条目时由调用方把读回来的原样带上。
 */
export type WritableLoreEntry = Omit<LoreEntry, 'relPath' | 'category' | 'brief' | 'title'> & { brief?: string };

/** 角色卡 frontmatter 里机器认识的那几个字段。**不写名字**：名字就是文件名（名字只存一处）。 */
function characterFields(card: WritableCharacterCard) {
  return {
    aliases: card.aliases,
    tags: card.tags,
    gender: card.gender,
    firstAppear: card.firstAppear,
    lastSeen: card.lastSeen,
    // 出场章节列表落在卡里，角色页不必读全部细纲就能显示「出场 12 章」，
    // 也方便作者/日后的检索功能按人物找章节。
    appearsIn: card.appearsIn?.length ? card.appearsIn.map(String) : undefined,
    updatedThrough: card.updatedThrough,
    baseThrough: card.baseThrough,
    archived: card.archived ? true : undefined,
  };
}

/**
 * **新建**一张角色卡时的落盘格式，没有 `# 名字` 标题行。改已有的卡用 {@link patchCharacterCard}：这里只写认识的字段与小节，
 * 作者自己加的会丢。
 */
export function renderCharacterCard(card: WritableCharacterCard): string {
  const fm = stringifyFrontmatter(characterFields(card));
  const body = stringifySections(card.sections as unknown as Record<string, string>, CHARACTER_SECTION_KEYS, {
    keepEmpty: true,
  });
  return `${fm}\n\n${body}\n`;
}

/**
 * 把一张已有的卡从 `before`（照 `raw` 解析出来的）改成 `after`：只在原文上换变了的字段与小节，其余一个字节不动——作者自己加的
 * 字段、小节、备注与排版都在（第 3 条）。
 */
export function patchCharacterCard(raw: string, before: WritableCharacterCard, after: WritableCharacterCard): string {
  let text = patchFields(raw, characterFields(before), characterFields(after));
  const contentOf = (value: string) => (hasContent(value) ? value.trim() : '');
  for (const key of CHARACTER_SECTION_KEYS) {
    if (contentOf(before.sections[key]) !== contentOf(after.sections[key])) {
      text = replaceSectionText(text, key, after.sections[key], CHARACTER_SECTION_KEYS);
    }
  }
  return text;
}

type FrontmatterFields = Parameters<typeof stringifyFrontmatter>[0];

/** 在原文的 frontmatter 上只换变了的那几个字段；没有 frontmatter 就补一段。 */
function patchFields(raw: string, before: FrontmatterFields, after: FrontmatterFields): string {
  const changed = Object.entries(after).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]));
  return (
    rewriteFrontmatter(raw, Object.fromEntries(changed)) ??
    changed.reduce((out, [key, value]) => setFrontmatterField(out, key, value), raw)
  );
}

/** 设定条目 frontmatter 里机器认识的那几个字段。 */
function loreFields(entry: WritableLoreEntry) {
  return {
    keywords: entry.keywords,
    brief: entry.brief?.trim() || undefined,
    alwaysInclude: entry.alwaysInclude ? true : undefined,
    archived: entry.archived ? true : undefined,
    updatedThrough: entry.updatedThrough,
    baseThrough: entry.baseThrough,
    bodyHash: entry.bodyHash || undefined,
  };
}

/**
 * **新建**一条设定时的落盘格式：作者可继续手改的普通 Markdown，不写标题（标题就是文件名）。改已有的条目用 {@link patchLoreEntry}。
 */
export function renderLoreEntry(entry: WritableLoreEntry): string {
  return `${stringifyFrontmatter(loreFields(entry))}\n\n${entry.body.trim()}\n`;
}

/**
 * 把一条已有的设定从 `before`（照 `raw` 解析出来的）改成 `after`：frontmatter 只换变了的字段，正文换成 `after.body`；作者自己加的字段、
 * `#` 备注、`# 标题` 行与换行符都不动（第 3 条）——它们不在 `bodyHash` 里，照样算机器写的，丢了连对比都没有。
 */
export function patchLoreEntry(raw: string, before: WritableLoreEntry, after: WritableLoreEntry): string {
  const text = patchFields(raw, loreFields(before), loreFields(after));
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const next = after.body.trim().replace(/\r?\n/g, eol);
  // 读进来的正文就是文件的最后一段（parseMarkdown + stripH1），从后往前找得到的就是它。
  const own = stripH1(parseMarkdown(text).body);
  if (!own) {
    return `${text.trimEnd()}${eol}${eol}${next}${eol}`;
  }
  const at = text.lastIndexOf(own);
  return `${text.slice(0, at)}${next}${text.slice(at + own.length) || eol}`;
}

export function emptyCharacterSections(): CharacterSections {
  return {
    身份: '',
    外貌: '',
    性格: '',
    语言习惯: '',
    人物关系: '',
    变化: '',
    暗设: '',
  };
}

/** frontmatter 里的 `baseThrough`（底稿含到第几章，model/slice.ts）：认不出、负数当没写（第 1 条）。 */
function throughField(value: string | string[] | undefined): { baseThrough?: number } {
  const n = asNumber(value);
  return n !== undefined && n > 0 ? { baseThrough: Math.floor(n) } : {};
}

// ---------------------------------------------------------------- 工具函数

/**
 * 递归列出目录下满足 `accept` 的文件的绝对路径（按路径排序，保证稳定）。
 *
 * 隐藏目录与 node_modules 一律跳过：`.trash/` 里躺着刚删掉的东西，
 * 再扫出来就等于没删。`skipDirs` 是额外要跳过的目录绝对路径。
 */
export async function listFilesDeep(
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

/** 子目录（相对章节根，`''` 是根）→ 它属于哪一卷：第一段。根还是 `''`。 */
function volumeOfDir(dir: string): string {
  return dir.split('/')[0];
}

/**
 * 卷序号：卷名里第一段数字（阿拉伯、全角或中文数字，`第十一卷` → 11、`卷三` → 3、`Vol2` → 2）。取不到是 undefined。
 * 只给空卷排序用——有章的卷按章号排，用不着它。
 */
function volumeOrdinal(name: string): number | undefined {
  const m = /[0-9０-９]+|[零〇一二两三四五六七八九十百千万廿卅]+/u.exec(name);
  return m ? parseNumber(m[0]) : undefined;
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
