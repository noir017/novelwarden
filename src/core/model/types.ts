import { ActiveModel, ProviderProfile } from './providers';
import { LlmTask, TaskTarget, TierModels } from './tiers';
import type { ContextDetail, ContextLimits } from './contextDetail';

/**
 * 章节：chapters/NNN-标题.txt（老工程也有 .md）中的一篇正文。
 *
 * **正文的唯一真相。** 生成的正文直接落在这里（细纲是它在 `summaries/` 下的镜像，相对路径相同、扩展名 `.md`），
 * 定稿、角色卡、设定、文风都从这里读。
 */
export interface Chapter {
  /** 序号，来自文件名前缀，决定顺序。 */
  order: number;
  /** 标题，只来自文件名（去掉序号前缀与扩展名）：名字只存一处，`.md` 正文首行的 `# xxx` 是正文里的字、不当标题。 */
  title: string;
  /** 相对工作区根目录的路径，例如 `chapters/001-楔子.md`。 */
  relPath: string;
  /** 正文字数（去掉空白后的字符数）。 */
  wordCount: number;
  /** 正文内容的 hash，与细纲的 `sourceHash` 比对：对不上就是定稿之后正文又改过。 */
  contentHash: string;
  /**
   * 同步之后正文只有微改时，是那一次同步的指纹（细纲的 `sourceHash`）：判据见 model/syncFresh.ts，
   * 扫章节时现算、不落盘。没同步过、没改过、改得不止微改都没有。
   */
  minorOf?: string;
  /** 有 `minorOf` 时，相对同步那一版改了几个字（不计空白）。 */
  minorChars?: number;
}

/** 定稿过的细纲里的一位出场人物（frontmatter `cast` 的一项）。 */
export interface SummaryCast {
  /** 正式姓名（模型被要求沿用已有角色卡的名字）。 */
  name: string;
  /** 本章出现的别名/称呼。 */
  aliases: string[];
}

/** 角色卡，存于 .novelwarden/characters/<slug>.md。 */
export interface CharacterCard {
  /** 文件名（不含扩展名）。 */
  slug: string;
  relPath: string;
  name: string;
  aliases: string[];
  tags: string[];
  /**
   * 性别（「男」「女」，非人之类的照原样写）。缺席 = 没写。
   *
   * 落在 frontmatter 而不是正文那七节里：写正文时模型只能拿名字猜性别，「陆清河」这种
   * 名字一猜就是男的。机器只在卡上没写时补，作者写了的永远不改。
   */
  gender?: string;
  /** 首次出场的章号。 */
  firstAppear?: number;
  /** 最后出场的章号。 */
  lastSeen?: number;
  /**
   * 该角色出场的全部章号（升序）。
   *
   * 由定稿过的细纲的 `cast` 反向聚合后写回 frontmatter，**是缓存而非真相**——
   * 真相始终是各章定稿过的细纲。落在卡里是为了两件事：不读全部细纲就能在角色页上
   * 显示「出场 12 章」，以及日后按人物检索。重新定稿后这里会跟着更新。
   */
  appearsIn: number[];
  /**
   * 上次「更新角色卡」时读到了第几章。
   *
   * 增量更新的依据：只关联这一章之后的出场章。undefined 表示从未更新过
   * （手写的卡也是这个状态），此时增量等于全量。
   */
  updatedThrough?: number;
  /**
   * 底稿里可能含到第几章的事（frontmatter `baseThrough`，按章切片，model/slice.ts）：整理任务改了底稿就记成那一批读到的
   * 最后一章（取大），作者与外部 agent 可改可删。写第 N 章且 N ≤ 它时提醒「底稿可能含第 N 章及之后的事」。
   */
  baseThrough?: number;
  /**
   * 归档（frontmatter `archived: true`）：退场角色的沉底开关，与 `alwaysInclude` 同一把尺子，只管「要不要参与自动装配」，
   * 跟死没死、叛没叛无关——死而复生还会闪回出镜的不该归档，活着但彻底退场的该归档。归档后关键词命中（`ask` 隐式匹配）跳过它，
   * 但 `extra` 点名、本章细纲 `plot.characters` 计划出场、主角标记、手动 @ 引用与全局搜索照常生效（见 context/layers/select.ts）。
   * 缺省没有（= false）。
   */
  archived?: boolean;
  /** 除 frontmatter 外的正文全文。 */
  body: string;
  sections: CharacterSections;
}

/**
 * 角色卡的底稿只放**不随章节变的事**（一类信息一个写入处，2026-12-02；按章切片修订，2026-12-16）。长期改变（身份、关系、
 * 外貌的永久变化）记在「变化」一节、一行一条带章号，写第 N 章时只带第 N 章之前的（model/slice.ts）。某一章之后她一时处于
 * 什么样子写在那一章细纲的「状态变更」里，截至某章的处境现算（model/castState.ts），卡上没有这一节。
 */
export interface CharacterSections {
  身份: string;
  外貌: string;
  性格: string;
  语言习惯: string;
  人物关系: string;
  /** 带章号的长期改变：`- 第 K 章 · 节名〔替换〕：内容`，格式与切片在 model/slice.ts。 */
  变化: string;
  /**
   * 此人读者还不知道的事（身世、秘密、真实目的）——真相是什么。叙事线重做（设计稿「六、角色卡」⚑ 定案 B）之前叫
   * 「未收伏笔」：伏笔并进了叙事线（「什么时候、怎么揭开」归叙事线），这一节只管真相。与设定条目的「暗设」（第 27 条）
   * 同一个口径：规划时（架构 / 大纲 / 细纲）整份带、逐条标揭开没有；写正文、续写、正文阶段的 @ 引用只带条首挂了
   * `〈伏笔名〉`、那条伏笔在本章之前「收」过的（model/slice.ts）。老卡里的「未收伏笔」当认不出的小节，不读。
   */
  暗设: string;
}

/** 角色卡文件里各节的标准顺序：底稿五节、「变化」、「暗设」。 */
export const CHARACTER_SECTION_KEYS: (keyof CharacterSections)[] = [
  '身份',
  '外貌',
  '性格',
  '语言习惯',
  '人物关系',
  '变化',
  '暗设',
];

/** 「变化」一节的标题：角色卡与设定条目共用（model/slice.ts）。 */
export const CHANGES_KEY = '变化' satisfies keyof CharacterSections;

/** 角色卡的底稿五节（不含「变化」「暗设」）：切片按章应用变化的就是这几节。 */
export const CHARACTER_BASE_KEYS: (keyof CharacterSections)[] = ['身份', '外貌', '性格', '语言习惯', '人物关系'];

/** 角色卡的「暗设」那一节（{@link CharacterSections.暗设}）。 */
export const CHARACTER_HIDDEN_KEY = '暗设' satisfies keyof CharacterSections;

/**
 * 角色图谱生成详情时各节的字数上限（第 15 条：角色卡不能无限膨胀）。「人物关系」不在里面：
 * 它由身份清单生成，不让模型写。提示词（context/prompts.ts）与解码（features/roster.ts）共用。
 */
export const CHARACTER_DETAIL_LIMITS: Record<Exclude<keyof CharacterSections, '人物关系' | '变化'>, number> = {
  身份: 200,
  外貌: 120,
  性格: 120,
  语言习惯: 120,
  暗设: 120,
};

/**
 * 预算不足（或上下文详细度「精简」）时只留的角色卡小节。「暗设」写正文时本来就不带，规划时它是排伏笔、守秘密
 * 最要紧的那一节，留着。此刻的处境不在卡上，另算一行带上（context/layers/background.ts）。
 */
export const CHARACTER_ESSENTIAL_KEYS: (keyof CharacterSections)[] = ['身份', '暗设'];

/**
 * 设定条目，存于 `.novelwarden/lore/<分类>/<名>.md`。格式与认法在 model/loreFile.ts。
 */
export interface LoreEntry {
  /** 去掉扩展名的相对路径（`宗门/正道/青云宗`）。 */
  slug: string;
  relPath: string;
  title: string;
  /** 别称与触发词：认「同一个东西」、关键词命中都用它。 */
  keywords: string[];
  /**
   * 一句话简介（frontmatter `brief`）。没写是空串——名录与上下文里「一行带」用
   * `loreBrief`（model/loreFile.ts）取，它会回落到正文第一句。
   */
  brief: string;
  /** 分类：所在目录相对 `lore/` 的路径（可多层），根目录下是空串（未分类）。由路径推出，不是字段。 */
  category: string;
  /** 整合到第几章（水位）。没有 = 从没整合过。 */
  updatedThrough?: number;
  /** 底稿里可能含到第几章的事（同 {@link CharacterCard.baseThrough}）。 */
  baseThrough?: number;
  /**
   * 常驻底盘（frontmatter `alwaysInclude: true`）：写前简报与写正文的上下文总带上它、排在最前，不靠点名或关键词命中。
   * 缺省没有（= false）；认不出的写法当没写（第 1 条）。
   */
  alwaysInclude?: boolean;
  /**
   * 归档（frontmatter `archived: true`）：废弃设定的沉底开关，与 `alwaysInclude` 相反方向、同一把尺子——`alwaysInclude` 把条目
   * 强行推到最前，`archived` 把条目从关键词命中（R1）、一层连带（{@link cascadeLore}）与词法检索兜底（R3，`relatedLoreOf`）里
   * 摘出去，但本章细纲显式点名（R0）、手动 @ 引用与全局搜索不受影响——归档不是删除，随时能被显式找回。两个字段同时为 true 时
   * 以 `archived` 为准（容错优先，不猜哪个是笔误）。缺省没有（= false）。
   */
  archived?: boolean;
  /** 机器最后一次写入正文时正文的指纹；与现在的正文对不上 = 作者改过。 */
  bodyHash?: string;
  body: string;
}

/** .novelwarden/project.json 的结构。 */
export interface ProjectManifest {
  /** 数据格式版本，便于日后迁移。 */
  version: number;
  title: string;
  author: string;
  /** 章节索引。 */
  chapters: ManifestChapter[];
  /** 上次重建全文大纲时，已覆盖到的最大章号。 */
  globalSummaryThrough?: number;
  /** 工程级设置：开启后保存文件或同步章节按节流自动 git commit，有远端时在空闲时 pull --rebase && push。默认关闭。 */
  gitAutoSync?: boolean;
  /**
   * 工程级设置：同步一章之前先问一次模型「这次改动影不影响剧情」（features/editJudge.ts）。缺省开；
   * 只有关掉时写 `false`。
   */
  syncJudge?: false;
}

/**
 * manifest 里的一章。
 *
 * 索引的是章节（`chapters/`）而不是细纲：这里的字段——字数、正文 hash——描述的全是正文。
 *
 * **只放可以重算的索引信息**：真相在 `chapters/` 的文件里，这里是为了「不必读几百个文件
 * 就能画出工程页」。正文与细纲之间的指纹（`writtenFrom`、定稿的 `sourceHash`）**不在这里**
 * ——它们记在细纲自己的 frontmatter 里（见 model/plotFile.ts）。
 */
export interface ManifestChapter {
  /** 章节文件的工作区相对路径。 */
  file: string;
  order: number;
  title: string;
  wordCount: number;
  /** 这一章正文的 hash。 */
  contentHash: string;
}

/**
 * 数据格式版本。
 *
 * 1：`chapters` 索引发布章节。曾经短暂改成过 `plots`（流水线换轴到「剧情段」
 * 那一版），但那一版把创作单位与发布单位拆成了两套并存的编号，随即被推翻——
 * 一份细纲对应一章，索引自然回到章节这一侧。老 manifest 无论哪一版，
 * `syncManifest()` 每次都从磁盘重算，读不出 `chapters` 就是空数组。
 */
export const MANIFEST_VERSION = 1;

/** 从设置读出的运行时配置。 */
export interface NovelConfig {
  /** 已配置的服务商（含各自的模型清单）。 */
  providers: ProviderProfile[];
  /**
   * 默认模型列表，按顺序，第一个是首选。至少一项（配不出来时为空数组）。
   *
   * 工程页的后台任务从这里取模型：串行调用恒用第一个、失败随机换用其余，
   * 并发调用在列表里轮转。对话页续写不走这套，严格用 `model`。
   */
  models: string[];
  /** 当前模型引用，形如 `glm/glm-4-plus`。恒等于 `models[0]`。 */
  model: string;
  /** 当前模型解析结果；引用无效时为 undefined。 */
  active?: ActiveModel;
  /**
   * 三档（快速 / 均衡 / 精标）各自的模型清单。每档都在，可能是空数组——
   * 空 = 该档的任务沿用 `models`。只作用于工程页的后台任务。
   */
  tierModels: TierModels;
  /** 任务 → 档位或指定模型的覆盖，缺席的任务用 `DEFAULT_TASK_TIERS`。 */
  taskTiers: Partial<Record<LlmTask, TaskTarget>>;
  /**
   * 作者在调模型之前的确认框上为这一次指定的模型（runtime/callScope.ts），不从 config.json 读。
   * 有它时分档池只用它、不换人（`refsForTask`）；对话页那个模型（`model` / `active`）不受影响。
   */
  pinnedModel?: string;
  /**
   * 决策模型的引用（服务商须是决策接口，llm/decision.ts）；空 = 不用。配了就由它答「同步之后的改动影不影响剧情」
   * （features/editJudge.ts），不配照旧用同步那个模型问。
   */
  decisionModel: string;
  /** 当前模型的上下文窗口（模型配置优先，缺省使用兼容值）。 */
  contextWindow: number;
  maxOutputTokens: number;
  temperature: number;
  /**
   * 上下文详细度（model/contextDetail.ts）：每一次调用带多少前文与设定。各层与后台任务
   * 经 `contextLimitsOf(config)` 取上限，不直接读这个数。确认框上为这一次换过级别的，
   * 在那之后读到的是换过的（runtime/callScope.ts）。
   */
  contextDetail: ContextDetail;
  /**
   * 单项覆盖级别那一行，**只给代码与测试用**，不从 config.json 读：作者能动的只有级别。
   * 缺席 = 原样用级别那一行。
   */
  contextOverrides?: Partial<ContextLimits>;
  chaptersDir: string;
  /** 草稿根目录（相对工作区根）。镜像章节在 chaptersDir 之下的相对路径。 */
  draftsDir: string;
  summaryBatchSize: number;
  /** 空闲超时（毫秒）：流式还在吐字时不计时，卡住这么久没数据才中止。 */
  requestTimeoutMs: number;
  /** 工程页批量任务的并发请求数。1 表示串行。 */
  concurrency: number;
  /** 一次调用失败后，换用列表里其它模型重试的次数上限。0 表示不重试。 */
  fallbackAttempts: number;
  /** 外部 agent 写前简报 `maxChars` 的上限（core/config.ts 的 `BRIEF_CHARS_CAP_RANGE`）。 */
  briefCharsCap: number;
  /** 独立版：已经开着工程时，打开另一个工程用新的浏览器窗口，而不是换掉当前窗口里的那个。 */
  openInNewWindow: boolean;
}
