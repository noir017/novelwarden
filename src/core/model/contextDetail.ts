/**
 * 上下文详细度：**每一次调用带多少前文与设定。**
 *
 * 与 `thinking.ts` 同一个位置的东西——级别、界面上的说法、每一级的上限在数据层定义一次
 * （纯数据 + 纯函数、零 import，所以前端可以直接打包这一份）。装配器的各层与后台任务
 * 只经 {@link contextLimitsOf} 取上限，不再各自写死常量。
 *
 * ## 为什么是全局设置
 *
 * 它是成本偏好，不是某一轮的难度：批量写章最费上下文，而批量不跟对话走。所以与
 * `trimModifiers` 一样存在 `~/.novelwarden/config.json`，对话页、工程页批量、外部 agent
 * 三条路都经 `readConfig()` 拿到同一个值。调模型之前的确认框上可以只为这一次换一级
 * （`runtime/callScope.ts`，不写回设置）：那之后 `readConfig()` 读到的就是换过的那一级。
 *
 * ## 第 3 级就是从前的行为
 *
 * 「详细」那一行逐项等于这个开关出现之前写死的常量。从前另有一项「更早章的细纲最多带最近几章」
 * （`summaryChapters`），2026-10-21 情节大纲一章一条之后写正文、写大纲都不再带更早几十章的细纲，那一项删了。
 * 2026-10-24 规划时又收了两样（docs/design/plans/2026-10-24-planning-roster-plotlist.md）：前序细纲一览从 100 章
 * 降到 30 章（`plotListMax`，大纲的中段另成 `outlineBriefMax`、数不变），角色图谱只给近 20 章出场的带身份
 * （`rosterRecent`，从前全员）。
 *
 * ## 不分级的东西
 *
 * - **后 5 章边界**（`AHEAD_PLOTS`）：它是「不许提前写」的边界，`planWriting` 算「本章不出场」
 *   也用同一个窗口，两边必须一致。
 * - **本章已写末尾**、**@ 引用**、**落定细纲时的历史**：前两样是这一次任务本身，后一样是
 *   `settle` 要沉淀的讨论。
 * - **定稿、全文大纲、角色状态、建卡、设定扫描**：输入就是那一章本身，或按窗口分批——
 *   调低只会截掉要整理的东西、或多拆几次调用，不会少花。
 *
 * 任何一级都不改调用次数（第 4 条）。
 */

export type ContextDetail = 1 | 2 | 3 | 4;

export const CONTEXT_DETAILS: ContextDetail[] = [1, 2, 3, 4];

/** 缺省「详细」：逐项等于这个开关出现之前的行为。 */
export const DEFAULT_CONTEXT_DETAIL: ContextDetail = 3;

/** 下拉框、装配清单与日志共用这一份说法，前端不另写。 */
export const CONTEXT_DETAIL_LABEL: Record<ContextDetail, string> = {
  1: '精简',
  2: '标准',
  3: '详细',
  4: '完整',
};

export const CONTEXT_DETAIL_HINT: Record<ContextDetail, string> = {
  1: '只带写这一章必需的，最省 token；规划时一章一行：大纲最近 30 章、细纲最近 10 章，更早的靠全文大纲',
  2: '近一章全文、少量原文片段，日常够用',
  3: '近两章全文、原文片段；规划时一章一行：大纲最近 100 章、细纲最近 30 章（缺省）',
  4: '近三章全文、更多片段；规划时一章一行不封顶、角色图谱全员，窗口能装多少装多少',
};

/**
 * 一级的全部上限。**扁平**：测试覆盖某一项只是一层浅合并。
 *
 * 数字 0 = 不带；`Infinity` = 不限（只在核心里用，绝不经协议发给前端——
 * `JSON.stringify` 会把它变成 `null`）。
 */
export interface ContextLimits {
  /** 写正文第一次调用带前几章的正文全文（`manuscriptFull`）。 */
  readonly fullTextChapters: number;
  /** 上一章结尾原文带多少字（`prevTail`）。 */
  readonly prevTailChars: number;
  /** 定稿原文片段：前几章的连续性事实全取（`evidence`）。 */
  readonly evidenceRecent: number;
  /** 定稿原文片段：最多从几章里取。0 = 整层不带。 */
  readonly evidenceChapters: number;
  /** 定稿原文片段：一共多少字。 */
  readonly evidenceChars: number;
  /** 近章连续性事实最多从几章里取（`recentFacts`，以及写前冲突检查）。 */
  readonly factsChapters: number;
  /** 近章连续性事实一共多少字。 */
  readonly factsChars: number;
  /** 写正文时带几条叙事线（`threads`）。 */
  readonly threadCount: number;
  /** 叙事线一共多少字（只算各行）。 */
  readonly threadChars: number;
  /**
   * 拆细纲时带几条线（`plot` 配方的 `threads` 层，叙事线二期）。拆细纲是一批几章一起排，要知道的线比写一章多，
   * 另设一组，不与写正文的 {@link threadCount} 共用。
   */
  readonly plotThreadCount: number;
  /** 拆细纲时带几条没收的伏笔。 */
  readonly plotForeshadowCount: number;
  /** 拆细纲时线、伏笔各一共多少字（只算各行；两样各按这个数封顶）。 */
  readonly plotThreadChars: number;
  /**
   * 大纲阶段一章一行最多带几章（`outlineDoc` 只带第一行的那一段，中段）。更早的不逐章列，交给全文大纲（2026-10-22）。
   */
  readonly outlineBriefMax: number;
  /**
   * 细纲阶段的前序细纲一览（`plotList`）最多带几章，更早的交给全文大纲。从前与大纲的中段共用一个数（缺省 100），
   * 写到八十章时一览与全文大纲把同一段前情各说一遍，2026-10-24 单独一组、调小。
   */
  readonly plotListMax: number;
  /**
   * 规划时（大纲、细纲）角色图谱里带身份、关系、此刻处境的：近几章出场的（与这一次提到的）。其余只列名字；
   * `Infinity` = 全员都带（2026-10-24）。
   */
  readonly rosterRecent: number;
  /** 细纲单章与写正文：带前几章的细纲（`plotPrev`）。写正文时这就是全部的前几章细纲，更早的不带。 */
  readonly prevPlots: number;
  /** 细纲单章：带后几章的细纲（`plotNext`）。 */
  readonly nextPlots: number;
  /** 对话历史最多占预算的几成（落定细纲另有固定的 0.6）。 */
  readonly historyCap: number;
  /** 角色卡一律只带要点：身份 / 人物关系 / 暗设（写正文时暗设不带，`context/layers/render.ts` 的 `essentialCardKeys`）。 */
  readonly essentialCards: boolean;
  /** 挑出场角色时看前几章定稿过的细纲的「出场人物」。 */
  readonly castSummaries: number;
  /** 从已写正文补齐架构时均匀抽样几章（`written`）。 */
  readonly deriveSamples: number;
  /** 提取文风：默认勾前几章当样章（作者仍可改，最多 3 章）。 */
  readonly styleSamples: number;
  /** 提取角色：默认勾最近几章。 */
  readonly characterChapters: number;
  /** 从参考书学写法：文风抽样几章。 */
  readonly referenceSamples: number;
  /** 排叙事线：情节大纲最多带多少字。 */
  readonly threadPlanOutlineChars: number;
  /** 定稿认叙事线：最多送几条线去认。 */
  readonly threadJudge: number;
  /** 定稿认叙事线：最多送几条伏笔去认（叙事线重做，伏笔并进了叙事线）。 */
  readonly foreshadowJudge: number;
  /** 设定：整条带（正文 + 还没整合的新事实）最多几条（`lore`）。 */
  readonly loreFull: number;
  /** 设定：只带一句话的最多几条。 */
  readonly loreLines: number;
  /** 设定：整层一共多少字。 */
  readonly loreChars: number;
  /** 设定：整条带时，水位之后还没整合进条目的新事实跟几行。 */
  readonly loreTail: number;
  /**
   * 近期连续性事实（`facts` 层，`brief` 用；`write` 照旧用定稿原文片段 `evidence`）：近几章的全列。按章号开窗，不跳过没写的章。
   */
  readonly factsAll: number;
  /** 再往前几章只列提到本章角色的。 */
  readonly factsByCast: number;
  /** 每条事实附正文原文段落（`brief` 的 `includeEvidence`）。 */
  readonly factsEvidence: boolean;
  /**
   * 中景「前情梗概带」（`recap` 层）最多列几章：早于前几章细纲窗口、又没被已带上的全文大纲分段覆盖的章，从近到远一章一行梗概
   * （读细纲现拼，不调模型）。
   */
  readonly recapChapters: number;
}

/**
 * 每一级的上限。第 3 级逐项等于从前写死的常量，只多三样：设定从前命中就整条塞、不排序不封顶，几百条的书
 * 会把窗口填满，现在按 `lore*` 四项封顶（设定名录，2026-10-18）；前序细纲一览与角色图谱（2026-10-24，见文件头）。
 */
export const CONTEXT_DETAIL_LIMITS: Readonly<Record<ContextDetail, ContextLimits>> = Object.freeze({
  1: Object.freeze({
    fullTextChapters: 0,
    prevTailChars: 1000,
    evidenceRecent: 0,
    evidenceChapters: 0,
    evidenceChars: 0,
    factsChapters: 6,
    factsChars: 1500,
    threadCount: 3,
    threadChars: 600,
    plotThreadCount: 4,
    plotForeshadowCount: 6,
    plotThreadChars: 800,
    outlineBriefMax: 30,
    plotListMax: 10,
    rosterRecent: 10,
    prevPlots: 1,
    nextPlots: 1,
    historyCap: 0.15,
    essentialCards: true,
    castSummaries: 1,
    deriveSamples: 3,
    styleSamples: 1,
    characterChapters: 1,
    referenceSamples: 3,
    threadPlanOutlineChars: 4000,
    threadJudge: 6,
    foreshadowJudge: 8,
    loreFull: 2,
    loreLines: 10,
    loreChars: 1500,
    loreTail: 1,
    factsAll: 3,
    factsByCast: 10,
    factsEvidence: false,
    recapChapters: 10,
  }),
  2: Object.freeze({
    fullTextChapters: 1,
    prevTailChars: 1500,
    evidenceRecent: 3,
    evidenceChapters: 6,
    evidenceChars: 3000,
    factsChapters: 8,
    factsChars: 2000,
    threadCount: 4,
    threadChars: 900,
    plotThreadCount: 6,
    plotForeshadowCount: 10,
    plotThreadChars: 1200,
    outlineBriefMax: 50,
    plotListMax: 20,
    rosterRecent: 15,
    prevPlots: 2,
    nextPlots: 1,
    historyCap: 0.2,
    essentialCards: false,
    castSummaries: 2,
    deriveSamples: 4,
    styleSamples: 2,
    characterChapters: 2,
    referenceSamples: 4,
    threadPlanOutlineChars: 6000,
    threadJudge: 9,
    foreshadowJudge: 12,
    loreFull: 4,
    loreLines: 20,
    loreChars: 3000,
    loreTail: 2,
    factsAll: 3,
    factsByCast: 10,
    factsEvidence: false,
    recapChapters: 15,
  }),
  3: Object.freeze({
    fullTextChapters: 2,
    prevTailChars: 1500,
    evidenceRecent: 5,
    evidenceChapters: 12,
    evidenceChars: 6000,
    factsChapters: 12,
    factsChars: 3000,
    threadCount: 6,
    threadChars: 1200,
    plotThreadCount: 8,
    plotForeshadowCount: 14,
    plotThreadChars: 1800,
    outlineBriefMax: 100,
    plotListMax: 30,
    rosterRecent: 20,
    prevPlots: 3,
    nextPlots: 1,
    historyCap: 0.3,
    essentialCards: false,
    castSummaries: 2,
    deriveSamples: 5,
    styleSamples: 2,
    characterChapters: 3,
    referenceSamples: 5,
    threadPlanOutlineChars: 8000,
    threadJudge: 12,
    foreshadowJudge: 16,
    loreFull: 6,
    loreLines: 40,
    loreChars: 5000,
    loreTail: 3,
    factsAll: 3,
    factsByCast: 10,
    factsEvidence: false,
    recapChapters: 20,
  }),
  4: Object.freeze({
    fullTextChapters: 3,
    prevTailChars: 2000,
    evidenceRecent: 8,
    evidenceChapters: 20,
    evidenceChars: 10000,
    factsChapters: 20,
    factsChars: 5000,
    threadCount: 8,
    threadChars: 1800,
    plotThreadCount: 12,
    plotForeshadowCount: 20,
    plotThreadChars: 2600,
    outlineBriefMax: Infinity,
    plotListMax: Infinity,
    rosterRecent: Infinity,
    prevPlots: 5,
    nextPlots: 2,
    historyCap: 0.4,
    essentialCards: false,
    castSummaries: 3,
    deriveSamples: 8,
    styleSamples: 3,
    characterChapters: 5,
    referenceSamples: 8,
    threadPlanOutlineChars: 12000,
    threadJudge: 16,
    foreshadowJudge: 24,
    loreFull: 10,
    loreLines: 80,
    loreChars: 8000,
    loreTail: 5,
    factsAll: 3,
    factsByCast: 10,
    factsEvidence: false,
    recapChapters: 40,
  }),
});

export function isContextDetail(value: unknown): value is ContextDetail {
  return typeof value === 'number' && (CONTEXT_DETAILS as number[]).includes(value);
}

/** 容错读取：认不出（缺席、越界、小数、字符串）一律回落缺省，绝不抛。 */
export function normalizeContextDetail(value: unknown): ContextDetail {
  return isContextDetail(value) ? value : DEFAULT_CONTEXT_DETAIL;
}

/**
 * 取这一份配置的上限：级别那一行，再叠上 `contextOverrides`。
 *
 * **唯一的解析入口**。参数只要求这两个字段，测试里手写的半截配置（没有 `contextDetail`）
 * 照样拿到缺省那一行。`contextOverrides` 只给代码与测试用，不从 config.json 读——
 * 作者能动的只有级别（见 config.ts）。
 */
export function contextLimitsOf(config: {
  readonly contextDetail?: unknown;
  readonly contextOverrides?: Partial<ContextLimits>;
}): ContextLimits {
  const row = CONTEXT_DETAIL_LIMITS[normalizeContextDetail(config.contextDetail)];
  return config.contextOverrides ? { ...row, ...config.contextOverrides } : row;
}

/**
 * 取最后 n 个。n ≤ 0 是空，`Infinity` 是全部。
 *
 * 不直接写 `slice(-n)`：n 为 0 时 `slice(-0)` 等于 `slice(0)`，「一章都不带」会变成整份都带
 * （四期修过一次「注入完整原文章数设成 0」就是这个坑）。
 */
export function takeLast<T>(list: readonly T[], n: number): T[] {
  if (!(n > 0)) {
    return [];
  }
  return Number.isFinite(n) ? list.slice(-n) : list.slice();
}

/** 设置页说明行：这一级具体带多少。 */
export function describeContextDetail(detail: ContextDetail): string {
  const l = CONTEXT_DETAIL_LIMITS[detail];
  const n = (v: number, unit: string): string => (v === Infinity ? '不限' : v <= 0 ? '不带' : `${v} ${unit}`);
  return [
    `近章全文 ${n(l.fullTextChapters, '章')}`,
    `上一章结尾 ${n(l.prevTailChars, '字')}`,
    `前几章细纲 ${n(l.prevPlots, '章')}`,
    `前情梗概 ${n(l.recapChapters, '章')}`,
    `大纲一章一行 ${n(l.outlineBriefMax, '章')}`,
    `细纲一览 ${n(l.plotListMax, '章')}`,
    `角色图谱 ${l.rosterRecent === Infinity ? '全员' : `近 ${l.rosterRecent} 章出场的`}`,
    `原文片段 ${l.evidenceChapters <= 0 ? '不带' : `${l.evidenceChapters} 章内 ${l.evidenceChars} 字`}`,
    `叙事线 ${l.threadCount} 条`,
    `对话历史 ${Math.round(l.historyCap * 100)}%`,
    ...(l.essentialCards ? ['角色卡只带要点'] : []),
  ].join(' · ');
}
