import type { ChatController, ViewHost } from './index';
import {
  normalizeModelList,
  normalizeTaskTiers,
  normalizeTierModels,
  promoteModel,
  updateSettings,
  readConfig,
} from '../config';
import { normalizeAddonSettings, readAddonSettings } from '../addons';
import { describeTierConfig } from '../model/tiers';
import { CONTEXT_DETAIL_LABEL, normalizeContextDetail } from '../model/contextDetail';
import { apiKeyStatus, pruneApiKeys } from '../llm/registry';
import {
  describeModelIssue,
  normalizeProviders,
  resolveModelRef,
} from '../model/providers';
import { AddonMessage, OutMessage, SerializedProvider, SettingsPayload } from '../protocol';
import { testConnection as runConnectionTest } from '../features/creation';
import { scoped } from '../runtime/logger';

const log = scoped('面板');

/** 设置读写不依赖 NovelProject：空窗口也能打开设置页。 */
export interface SettingsSink {
  post(message: OutMessage | AddonMessage): void;
  toast(message: string, level?: 'info' | 'error'): void;
}

/** 设置页。字段只给 controller/ 同包用。 */

export async function pushSettingsTo(sink: SettingsSink, ack?: 'saved' | 'rejected'): Promise<void> {
  const cfg = readConfig();
  sink.post({
    type: 'settings',
    ack,
    settings: {
      providers: cfg.providers.map((p) => ({
        id: p.id,
        label: p.label,
        kind: p.kind,
        baseUrl: p.baseUrl,
        models: p.models.map((m) => ({
          name: m.name,
          label: m.label,
          contextWindow: m.contextWindow,
          maxOutputTokens: m.maxOutputTokens,
        })),
      })),
      models: cfg.models,
      tierModels: cfg.tierModels,
      taskTiers: cfg.taskTiers,
      decisionModel: cfg.decisionModel,
      temperature: cfg.temperature,
      contextDetail: cfg.contextDetail,
      summaryBatchSize: cfg.summaryBatchSize,
      requestTimeoutMs: cfg.requestTimeoutMs,
      concurrency: cfg.concurrency,
      fallbackAttempts: cfg.fallbackAttempts,
      briefCharsCap: cfg.briefCharsCap,
      openInNewWindow: cfg.openInNewWindow,
      ...readAddonSettings(),
    },
    keys: await apiKeyStatus(cfg.providers),
  });
}

export async function pushSettings(c: ChatController, ack?: 'saved' | 'rejected', to?: ViewHost['post']): Promise<void> {
  await pushSettingsTo({ post: (msg) => c.post(msg, to), toast: (message, level) => c.toast(message, level) }, ack);
}

export async function saveSettingsFrom(
  s: SettingsPayload,
  sink: SettingsSink,
  afterSave?: () => Promise<void>
): Promise<void> {
  const before = readConfig().providers.map((p) => p.id);
  const providers = normalizeProviders(s.providers);
  if (s.providers.length > 0 && providers.length === 0) {
    log.error(
      '设置未保存：服务商配置不合法',
      'id 不能为空或含斜杠，且每个服务商至少要有一个模型。前端已收到 rejected 回执，编辑内容保留。'
    );
    sink.toast('服务商配置不合法：id 不能为空或含斜杠，且每个服务商至少要有一个模型。', 'error');
    // 回执必须发——前端据此知道这次没落盘，从而保住未保存的编辑。
    await pushSettingsTo(sink, 'rejected');
    return;
  }

  const models = normalizeModelList(s.models);
  // 档位清单与 models 同样容错：去空、去重、保序，认不出的档位名丢弃。
  const tierModels = normalizeTierModels(s.tierModels);
  const taskTiers = normalizeTaskTiers(s.taskTiers);
  const contextDetail = normalizeContextDetail(s.contextDetail);
  await updateSettings({
    providers,
    // 列表是唯一真相；updateSettings 会顺手把 model 对齐到首项。
    models,
    model: models[0] ?? '',
    tierModels,
    taskTiers,
    ...(typeof s.decisionModel === 'string' ? { decisionModel: s.decisionModel.trim() } : {}),
    temperature: s.temperature,
    contextDetail,
    summaryBatchSize: s.summaryBatchSize,
    requestTimeoutMs: s.requestTimeoutMs,
    concurrency: s.concurrency,
    fallbackAttempts: s.fallbackAttempts,
    // 输入框清空会送来 0：不当成「上限设成最小」，保持原值。
    ...(typeof s.briefCharsCap === 'number' && s.briefCharsCap > 0 ? { briefCharsCap: s.briefCharsCap } : {}),
    ...(typeof s.openInNewWindow === 'boolean' ? { openInNewWindow: s.openInNewWindow } : {}),
    ...normalizeAddonSettings(s as unknown as Record<string, unknown>),
  });

  // 删掉的服务商不该在钥匙串里留下孤儿 Key。
  await pruneApiKeys(providers, before);

  log.info(
    '设置已保存',
    `${providers.length} 个服务商｜默认模型 ${models.join('、') || '（未选）'}｜` +
      `${describeTierConfig(tierModels, taskTiers)}｜` +
      `决策模型 ${readConfig().decisionModel || '（不用）'}｜` +
      `温度 ${s.temperature}｜上下文详细度 ${CONTEXT_DETAIL_LABEL[contextDetail]}｜超时 ${s.requestTimeoutMs}ms｜` +
      `并发 ${s.concurrency}｜换模型重试 ${s.fallbackAttempts} 次｜写前简报上限 ${readConfig().briefCharsCap} 字`
  );
  await pushSettingsTo(sink, 'saved');
  if (afterSave) {
    await afterSave();
  }
  sink.toast('设置已保存。');
}

export async function saveSettings(c: ChatController, s: SettingsPayload): Promise<void> {
  await saveSettingsFrom(s, c, () => c.pushState());
}

/**
 * 输入框旁边的模型下拉框。只改选中项，不动服务商列表。
 *
 * 「默认模型列表」是唯一真相，所以这里不是覆盖某个字段，而是**把选中的
 * 模型提到列表头**——设置页里排的顺序其余部分原样保留。
 */
export async function selectModel(c: ChatController, ref: string): Promise<void> {
  const config = readConfig();
  if (!resolveModelRef(config.providers, ref)) {
    const issue = describeModelIssue(config.providers, ref);
    log.error(`切换模型失败：${issue}`, `请求的引用 ${ref}`);
    c.toast(issue, 'error');
    await c.pushState();
    return;
  }
  const models = await promoteModel(ref);
  log.info(`已切换到模型 ${ref}`, models.length > 1 ? `默认模型列表：${models.join('、')}` : undefined);
  await c.pushState();
  // 设置页开着时，列表顺序变了要立刻看得见。
  await pushSettings(c);
}

export async function testConnection(
  c: ChatController,
  ref?: string,
  provider?: SerializedProvider
): Promise<void> {
  await testConnectionTo(c, ref, provider, () => c.pushState());
}

export async function testConnectionTo(
  sink: SettingsSink,
  ref?: string,
  provider?: SerializedProvider,
  after?: () => Promise<void>
): Promise<void> {
  const target = ref ?? readConfig().model;
  const draft = provider ? normalizeProviders([provider])[0] : undefined;
  sink.toast(`正在测试 ${target}…`);
  const result = await runConnectionTest(ref, draft);
  sink.toast(result.message, result.ok ? 'info' : 'error');
  if (after) {
    await after();
  }
}
