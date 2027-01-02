import { firstModelRef, normalizeProviders, resolveModelRef, seedFromLegacy } from './model/providers';
import { scoped } from './runtime/logger';
import { currentCallChoice } from './runtime/callScope';
import { NovelConfig } from './model/types';
import { isLlmTask, LlmTask, MODEL_TIERS, normalizeTaskTarget, TaskTarget, TierModels } from './model/tiers';
import {
  CONTEXT_DETAIL_LABEL,
  ContextDetail,
  ContextLimits,
  isContextDetail,
  normalizeContextDetail,
} from './model/contextDetail';

const log = scoped('配置');

/** 并发与 fallback 的取值范围。超出一律 clamp，并说明一次。 */
export const CONCURRENCY_RANGE = { min: 1, max: 16, def: 3 };
export const FALLBACK_RANGE = { min: 0, max: 5, def: 2 };
/**
 * 外部 agent 写前简报（`brief`）`maxChars` 的上限与下限：作者在设置页调上限，下限即 brief 能接受的最小预算。
 * 缺省 24000 是装箱实测的稳妥值；上限再大也只是允许 agent 要更多，不传 `maxChars` 的缺省预算照旧（不超上限）。
 */
export const BRIEF_CHARS_CAP_RANGE = { min: 1000, max: 100000, def: 24000 };

/**
 * 配置读取层。数据源由宿主注入（ConfigStore），core 不再直接碰
 * vscode.workspace.getConfiguration。
 */

/** 落盘的设置形状（与 SettingsPayload 对齐，另加 chaptersDir）。 */
export interface PersistedSettings {
  providers?: unknown[];
  /**
   * 默认模型列表，按顺序，第一个是首选。工程页的后台任务从这里取模型。
   *
   * 与 `model` 的关系：`model` 恒等于 `models[0]`，两者都写盘——
   * 前者是 0.2.x 就有的键（对话页下拉、上下文装配都读它），
   * 后者是本版新增的。只有 `model` 的旧配置会被自动升级成单元素列表。
   */
  models?: string[];
  model?: string;
  /**
   * 三档（快速 / 均衡 / 精标）各自的模型清单，与 `models` 同构。
   *
   * 某一档为空 = 该档的任务沿用 `models`。三档都空则整个分档不生效，
   * 行为与分档之前完全一致（见 model/tiers.ts 的两条硬约束）。
   */
  tierModels?: Record<string, unknown>;
  /**
   * 任务 → 档位的**覆盖**。只存与内置默认（`DEFAULT_TASK_TIERS`）不同的项，
   * 这样日后调整默认值时，没动过的任务会跟着新默认走。
   */
  taskTiers?: Record<string, unknown>;
  /** 决策模型的引用（`<服务商>/<模型>`，服务商须是决策接口）。缺席或空 = 不用。 */
  decisionModel?: string;
  /** 工程页批量任务的并发请求数。 */
  concurrency?: number;
  /** 一次调用失败后，换模型重试的次数上限。 */
  fallbackAttempts?: number;
  /** 独立版：已经开着工程时，打开另一个工程用新窗口。缺席 = 开。 */
  openInNewWindow?: boolean;
  /** 独立版：记录界面操作（runtime/usageLog.ts）。缺席 = 关。 */
  usageTrace?: boolean;
  /** @deprecated 旧版全局预算，仅作兼容兜底；设置页不再提供写入口。 */
  contextWindow?: number;
  /** @deprecated 旧版全局预算，仅作兼容兜底；设置页不再提供写入口。 */
  maxOutputTokens?: number;
  temperature?: number;
  /** 上下文详细度 1–4（model/contextDetail.ts）。缺席或认不出 = 3。 */
  contextDetail?: number;
  chaptersDir?: string;
  draftsDir?: string;
  summaryBatchSize?: number;
  requestTimeoutMs?: number;
  /** 外部 agent 写前简报 `maxChars` 的上限（{@link BRIEF_CHARS_CAP_RANGE}）。 */
  briefCharsCap?: number;
  /** 托管 ACP agent 的命令行覆盖、自定义项、超时、回收上限与额外 MCP 服务。 */
  agents?: unknown;
}

export interface ConfigStore {
  /** 未迁移/未保存过时返回 undefined。 */
  read(): PersistedSettings | undefined;
  write(settings: PersistedSettings): Promise<void>;
}

/**
 * 0.1.x 遗留配置读取器。VS Code 壳注入（读 settings.json 的 novel.*），
 * 用于尚未迁移到 ~/.novelwarden/config.json 的老用户；独立版不注入。
 */
export interface LegacyConfigReader { read(): PersistedSettings; }

let store: ConfigStore | undefined;
let legacy: LegacyConfigReader | undefined;

/** 由 initHost 调用：配置跟随宿主。 */
export function initConfigFromHost(host: { config: ConfigStore }): void {
  store = host.config;
}

export function setLegacyConfigReader(reader: LegacyConfigReader): void {
  legacy = reader;
}

function raw(): PersistedSettings {
  return store?.read() ?? legacy?.read() ?? {};
}

/** 读取未加工的落盘设置（供可选扩展读取其专属键）。 */
export function readRawSettings(): PersistedSettings {
  return raw();
}

/**
 * 解析后的配置。在调模型之前的确认框之后（`withCallChoice` 里）读，带着作者为这一次挑的
 * 模型（`pinnedModel`）与详细度——这是作者的选择唯一的落点（runtime/callScope.ts）。
 */
export function readConfig(): NovelConfig {
  const c = raw();
  const choice = currentCallChoice();
  let providers = normalizeProviders(c.providers ?? []);
  let models = normalizeModelList(c.models);
  let model = (c.model ?? '').trim();

  // 0.1.x 的单服务商设置。只在新结构为空且宿主提供了遗留读取器时兜底，
  // 不写回磁盘——用户一旦在设置页保存过，就以 providers 为准。
  if (providers.length === 0 && legacy) {
    const seeded = seedFromLegacyRaw(c);
    providers = seeded.providers;
    if (!model) {
      model = seeded.activeRef;
    }
  }
  // 只有 `model` 的旧配置自动升级成单元素列表；两者都空则取第一个可用模型。
  if (models.length === 0) {
    models = normalizeModelList([model || firstModelRef(providers)]);
  }
  // 列表是唯一真相：`model` 恒等于首项。
  model = models[0] ?? '';

  const active = resolveModelRef(providers, model);
  const fallbackBudget = readBudgetFallback();

  return {
    providers,
    models,
    model,
    active,
    tierModels: normalizeTierModels(c.tierModels),
    taskTiers: normalizeTaskTiers(c.taskTiers),
    ...(choice?.model ? { pinnedModel: choice.model } : {}),
    decisionModel: typeof c.decisionModel === 'string' ? c.decisionModel.trim() : '',
    // 模型自带的窗口优先——同一个服务商下 32k 和 200k 的模型常常并存。
    contextWindow: active?.model.contextWindow ?? fallbackBudget.contextWindow,
    maxOutputTokens: active?.model.maxOutputTokens ?? fallbackBudget.maxOutputTokens,
    temperature: c.temperature ?? 0.8,
    contextDetail: choice?.contextDetail ?? readContextDetail(c.contextDetail),
    ...(contextOverride ? { contextOverrides: { ...contextOverride } } : {}),
    chaptersDir: c.chaptersDir ?? 'chapters',
    draftsDir: c.draftsDir ?? 'drafts',
    summaryBatchSize: c.summaryBatchSize ?? 15,
    requestTimeoutMs: c.requestTimeoutMs ?? 300000,
    concurrency: clamp('并发请求数', c.concurrency, CONCURRENCY_RANGE),
    fallbackAttempts: clamp('换模型重试次数', c.fallbackAttempts, FALLBACK_RANGE),
    briefCharsCap: readBriefCharsCap(),
    openInNewWindow: c.openInNewWindow !== false,
  };
}

/** 写前简报 `maxChars` 的上限：`brief` 每次调用现读，设置页改了立刻生效，不必重开工程。 */
export function readBriefCharsCap(): number {
  return clamp('写前简报字数上限', raw().briefCharsCap, BRIEF_CHARS_CAP_RANGE);
}

/**
 * 默认模型列表的容错读取：去空、去重、保序。
 *
 * **不**在这里剔除解析不出的引用——保留才能让设置页说清「这个模型没了」，
 * 与 `model` 的处理一致（模型池会在构造时剔除并 warn）。
 */
export function normalizeModelList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return typeof raw === 'string' && raw.trim() ? [raw.trim()] : [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const ref = typeof entry === 'string' ? entry.trim() : '';
    if (!ref || seen.has(ref)) {
      continue;
    }
    seen.add(ref);
    out.push(ref);
  }
  return out;
}

/**
 * 三档模型清单的容错读取。每档都走 `normalizeModelList`（去空、去重、保序），
 * 缺席或类型不对的档退化为空数组 = 该档沿用默认模型清单。
 *
 * 与 `models` 一致，这里**不**剔除解析不出的引用——留着才能让设置页说清
 * 「这个模型没了」，模型池会在构造时剔除并 warn。
 */
export function normalizeTierModels(raw: unknown): TierModels {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as TierModels;
  for (const tier of MODEL_TIERS) {
    out[tier] = normalizeModelList(source[tier]);
  }
  return out;
}

/**
 * 任务 → 档位/指定模型覆盖的容错读取。
 *
 * 认不出的任务名（旧版本留下的键、手改配置写错）与非法值（既非档位名也非 `<服务商>/<模型>`）
 * 一律丢弃，那一项回落内置默认。配置文件被手改坏不该让工程页任务无法启动。
 */
export function normalizeTaskTiers(raw: unknown): Partial<Record<LlmTask, TaskTarget>> {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Partial<Record<LlmTask, TaskTarget>> = {};
  for (const [task, value] of Object.entries(source)) {
    const target = normalizeTaskTarget(value);
    if (isLlmTask(task) && target) {
      out[task] = target;
    }
  }
  return out;
}

/**
 * 数字设置项收进合法区间。
 *
 * readConfig 每次推状态都会跑，所以「被 clamp 了」只说一次：
 * 同一个越界值反复刷屏会把日志页挤没。
 */
const clampWarned = new Map<string, unknown>();

function clamp(label: string, value: unknown, range: { min: number; max: number; def: number }): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return range.def;
  }
  const n = Math.floor(value);
  const bounded = Math.min(range.max, Math.max(range.min, n));
  if (bounded !== n && clampWarned.get(label) !== n) {
    clampWarned.set(label, n);
    log.warn(`${label} 设为 ${n}，超出 ${range.min}~${range.max}，按 ${bounded} 生效`);
  }
  return bounded;
}

/**
 * 设置页上的那一级，**不看「这一次」**：工程页表单的缺省值用它。状态推送可能就发生在某一次任务的
 * 调用链上（任务收尾时推一次），从 `readConfig()` 取会把作者只给那一次挑的级别当成设置推出去。
 */
export function settingsContextDetail(): ContextDetail {
  return readContextDetail(raw().contextDetail);
}

/** 上下文详细度：认不出回落缺省，同一个坏值只说一次（理由同 `clamp`）。 */
let detailWarned: unknown;

function readContextDetail(value: unknown): ContextDetail {
  const detail = normalizeContextDetail(value);
  if (value !== undefined && !isContextDetail(value) && detailWarned !== value) {
    detailWarned = value;
    log.warn(`上下文详细度设为 ${JSON.stringify(value)}，认不出，按「${CONTEXT_DETAIL_LABEL[detail]}」生效`);
  }
  return detail;
}

/**
 * 单项覆盖上下文上限，**只给测试用**：走 `readConfig()` 的那几条链（如定稿、补齐等）没有地方
 * 递一份手写配置进去。生产代码从不调用——config.json 里不认这一项，作者能动的只有级别。
 */
let contextOverride: Partial<ContextLimits> | undefined;

export function setContextLimitsOverride(override: Partial<ContextLimits> | undefined): void {
  contextOverride = override;
}


/**
 * 单模型没有声明预算时的兼容兜底。
 *
 * 新设置页不再暴露全局预算：窗口与输出上限都应写在模型条目上。这里仍读取
 * 旧配置中的两个键，避免升级后让既有项目突然换预算；新用户使用内置值。
 */
export function readBudgetFallback(): { contextWindow: number; maxOutputTokens: number } {
  const c = raw();
  return {
    contextWindow: c.contextWindow ?? 128000,
    maxOutputTokens: c.maxOutputTokens ?? 4096,
  };
}

/** 整体落盘（merge 后写）。 */
export async function updateSettings(patch: PersistedSettings): Promise<void> {
  if (!store) {
    throw new Error('配置后端尚未初始化');
  }
  // 合并的基线必须是**解析后**的配置，不能是 raw()。
  // config.json 还不存在时 raw() 来自 legacy reader，其中的 providers 可能缺席；
  // 直接 merge 会把只改一个字段（例如下拉框切模型）的写入变成
  // 「一份没有 providers 的 config.json」，此后 model 指向的服务商再也解析不出来。
  const merged = { ...effectiveSettings(), ...patch };
  // 「列表是唯一真相」的落盘保证：只改了 models 的补丁也要把 model 带上，
  // 否则磁盘上会留下一个指向旧首选的 model，被 0.2.x 的读取器当真。
  const models = normalizeModelList(merged.models);
  if (models.length > 0) {
    merged.models = models;
    merged.model = models[0];
  }
  await store.write(merged);
}

/**
 * 把某个模型提到默认模型列表的首位（= 切换当前模型）。
 *
 * 「列表是唯一真相」的唯一写入口：`model` 由 `models[0]` 决定，所以
 * **不能只写 `model`**——那会在下一次 `updateSettings` 时被首项盖回去。
 * 对话页的下拉框与命令面板的「选择模型」都走这里。
 */
export async function promoteModel(ref: string): Promise<string[]> {
  const target = ref.trim();
  const models = [target, ...readConfig().models.filter((m) => m !== target)];
  await updateSettings({ models, model: target });
  return models;
}

/**
 * 落盘用的完整快照：raw() 打底，再补上兜底推导出的 providers/models/model。
 * 保证任何一次写入都不会产出「有 model、没 providers」的配置，
 * 也不会产出「有 model、没 models」的半截列表。
 *
 * 顺手丢掉 0.1.x 的带点键：它们只是 legacy reader 的输入，写进
 * config.json 既无人读取，又会在 providers 日后被清空时重新触发兜底。
 * 退役的键（{@link RETIRED_KEYS}）同理：下一次保存时从文件里清掉。
 */
function effectiveSettings(): PersistedSettings {
  const c = { ...raw() } as Record<string, unknown>;
  for (const key of Object.keys(c)) {
    if (key.includes('.') || key === 'provider' || RETIRED_KEYS.includes(key)) {
      delete c[key];
    }
  }
  const settings = c as PersistedSettings;
  const config = readConfig();
  if (normalizeProviders(settings.providers ?? []).length === 0 && config.providers.length > 0) {
    settings.providers = config.providers;
  }
  if (normalizeModelList(settings.models).length === 0 && config.models.length > 0) {
    settings.models = config.models;
  }
  settings.model = normalizeModelList(settings.models)[0] ?? settings.model ?? config.model;
  return settings;
}

/**
 * 不再读的键。「注入完整原文章数」「上一章结尾字数」并进了上下文详细度：设置页保存过一次的人，
 * 这两个数都已经写在文件里，分不清是不是手改的，所以一律不读，免得级别调了却被旧数字盖住。
 */
const RETIRED_KEYS = ['recentChaptersFullText', 'prevChapterTailChars', 'trimModifiers'];

/** seedFromLegacy 原本吃 vscode 配置的分散键；这里接受扁平 raw。 */
function seedFromLegacyRaw(c: PersistedSettings) {
  // 遗留键（novel.provider / novel.openai.baseUrl 等）只会出现在 legacy reader
  // 的返回值里，因此把 raw 里的带点键直接透传给 providers.ts 的宽松入口。
  const flat = c as Record<string, unknown>;
  return seedFromLegacy({
    provider: (flat.provider as string | undefined) ?? 'openai',
    openaiBaseUrl: (flat['openai.baseUrl'] as string | undefined) ?? 'https://api.openai.com/v1',
    openaiModel: (flat['openai.model'] as string | undefined) ?? 'gpt-4o',
    anthropicBaseUrl: (flat['anthropic.baseUrl'] as string | undefined) ?? 'https://api.anthropic.com',
    anthropicModel: (flat['anthropic.model'] as string | undefined) ?? 'claude-sonnet-4-5',
    vscodeLmFamily: (flat['vscodeLm.family'] as string | undefined) ?? 'gpt-4o',
  });
}
