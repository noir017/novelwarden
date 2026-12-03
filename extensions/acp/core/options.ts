/**
 * ACP 会话选项归一与写入：把新版 `configOptions` 与旧版 `modes` / `models`
 * 统一成 `AgentOption[]`，并记住每个 id 应该走哪条 RPC（set_config_option / set_mode / set_model）。
 */
import type { AgentOption, AgentOptionValue } from './types.js';

export type OptionRoute = 'config_option' | 'mode' | 'model';

interface RawSelectOption {
  value?: unknown;
  name?: unknown;
  description?: unknown;
}

interface RawSelectGroup {
  group?: unknown;
  name?: unknown;
  options?: unknown;
}

interface RawConfigOption {
  id?: unknown;
  name?: unknown;
  category?: unknown;
  type?: unknown;
  currentValue?: unknown;
  options?: unknown;
}

interface RawModes {
  currentModeId?: unknown;
  availableModes?: unknown;
}

interface RawModels {
  currentModelId?: unknown;
  availableModels?: unknown;
}

export interface NormalizedOptions {
  options: AgentOption[];
  routes: Map<string, OptionRoute>;
}

/** 从 session/new 或 session/load 的返回体中归一选项列表与路由表。 */
export function normalizeSessionOptions(raw: Record<string, unknown> | null | undefined): NormalizedOptions {
  const options: AgentOption[] = [];
  const routes = new Map<string, OptionRoute>();
  if (!raw || typeof raw !== 'object') {
    return { options, routes };
  }

  const seenIds = new Set<string>();
  const seenCategories = new Set<string>();

  if (Array.isArray(raw.configOptions)) {
    for (const item of raw.configOptions) {
      const norm = normalizeConfigOption(item as RawConfigOption);
      if (!norm) continue;
      options.push(norm);
      routes.set(norm.id, 'config_option');
      seenIds.add(norm.id);
      if (norm.category) seenCategories.add(norm.category);
    }
  }

  // 旧式 modes：仅当 configOptions 里尚未提供 mode 类选项时补上。
  if (raw.modes && typeof raw.modes === 'object' && !seenCategories.has('mode') && !seenIds.has('mode')) {
    const modeOpt = normalizeLegacyModes(raw.modes as RawModes);
    if (modeOpt) {
      options.push(modeOpt);
      routes.set(modeOpt.id, 'mode');
      seenIds.add(modeOpt.id);
    }
  }

  // 旧式 models：仅当 configOptions 里尚未提供 model 类选项时补上。
  if (raw.models && typeof raw.models === 'object' && !seenCategories.has('model') && !seenIds.has('model')) {
    const modelOpt = normalizeLegacyModels(raw.models as RawModels);
    if (modelOpt) {
      options.push(modelOpt);
      routes.set(modelOpt.id, 'model');
      seenIds.add(modelOpt.id);
    }
  }

  return { options, routes };
}

/** 合并一次 `config_option_update`（保留未由 configOptions 覆盖的旧式 mode/model）。 */
export function applyConfigOptionUpdate(
  current: NormalizedOptions,
  rawConfigOptions: unknown
): NormalizedOptions {
  const nextOptions: AgentOption[] = [];
  const nextRoutes = new Map<string, OptionRoute>();
  const seenIds = new Set<string>();
  const seenCategories = new Set<string>();

  if (Array.isArray(rawConfigOptions)) {
    for (const item of rawConfigOptions) {
      const norm = normalizeConfigOption(item as RawConfigOption);
      if (!norm) continue;
      nextOptions.push(norm);
      nextRoutes.set(norm.id, 'config_option');
      seenIds.add(norm.id);
      if (norm.category) seenCategories.add(norm.category);
    }
  }

  // 保留此前通过旧式 modes / models 归一出来的项（若新 configOptions 未接管同类）。
  for (const old of current.options) {
    const route = current.routes.get(old.id);
    if (route === 'config_option') continue;
    if (seenIds.has(old.id)) continue;
    if (old.category && seenCategories.has(old.category)) continue;
    nextOptions.push(old);
    if (route) nextRoutes.set(old.id, route);
  }

  return { options: nextOptions, routes: nextRoutes };
}

/** 合并一次 `current_mode_update`，原地更新 mode 项的 current。 */
export function applyCurrentModeUpdate(
  current: NormalizedOptions,
  modeId: string
): NormalizedOptions {
  let changed = false;
  const nextOptions = current.options.map((opt) => {
    if (opt.category === 'mode' || opt.id === 'mode') {
      changed = true;
      return { ...opt, current: modeId };
    }
    return opt;
  });
  return changed ? { options: nextOptions, routes: new Map(current.routes) } : current;
}

/** 更新某个选项的当前值（用于 set_mode / set_model 这类无返回体的 RPC 成功后本地同步）。 */
export function updateOptionCurrent(
  current: NormalizedOptions,
  id: string,
  value: string
): NormalizedOptions {
  const nextOptions = current.options.map((opt) => (opt.id === id ? { ...opt, current: value } : opt));
  return { options: nextOptions, routes: new Map(current.routes) };
}

function normalizeConfigOption(raw: RawConfigOption | null | undefined): AgentOption | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : id;
  if (!id) return undefined;
  const category = typeof raw.category === 'string' && raw.category ? raw.category : undefined;

  if (raw.type === 'boolean') {
    const current = String(Boolean(raw.currentValue));
    return {
      id,
      name,
      ...(category ? { category } : {}),
      current,
      values: [
        { value: 'true', name: '开启' },
        { value: 'false', name: '关闭' },
      ],
    };
  }

  const values: AgentOptionValue[] = [];
  if (Array.isArray(raw.options)) {
    for (const entry of raw.options) {
      if (!entry || typeof entry !== 'object') continue;
      if ('options' in entry && Array.isArray((entry as RawSelectGroup).options)) {
        for (const sub of (entry as RawSelectGroup).options as RawSelectOption[]) {
          const v = toOptionValue(sub);
          if (v) values.push(v);
        }
      } else {
        const v = toOptionValue(entry as RawSelectOption);
        if (v) values.push(v);
      }
    }
  }
  const current = typeof raw.currentValue === 'string' ? raw.currentValue : '';
  return {
    id,
    name,
    ...(category ? { category } : {}),
    current,
    values,
  };
}

function toOptionValue(raw: RawSelectOption | null | undefined): AgentOptionValue | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = typeof raw.value === 'string' ? raw.value : '';
  if (!value) return undefined;
  const name = typeof raw.name === 'string' && raw.name ? raw.name : value;
  const description = typeof raw.description === 'string' && raw.description ? raw.description : undefined;
  return description ? { value, name, description } : { value, name };
}

function normalizeLegacyModes(raw: RawModes): AgentOption | undefined {
  if (!Array.isArray(raw.availableModes) || raw.availableModes.length === 0) return undefined;
  const values: AgentOptionValue[] = [];
  for (const m of raw.availableModes) {
    if (!m || typeof m !== 'object') continue;
    const rec = m as { id?: unknown; name?: unknown; description?: unknown };
    if (typeof rec.id !== 'string' || !rec.id) continue;
    const name = typeof rec.name === 'string' && rec.name ? rec.name : rec.id;
    const description = typeof rec.description === 'string' && rec.description ? rec.description : undefined;
    values.push(description ? { value: rec.id, name, description } : { value: rec.id, name });
  }
  if (values.length === 0) return undefined;
  const current = typeof raw.currentModeId === 'string' ? raw.currentModeId : values[0].value;
  return { id: 'mode', name: '模式', category: 'mode', current, values };
}

function normalizeLegacyModels(raw: RawModels): AgentOption | undefined {
  if (!Array.isArray(raw.availableModels) || raw.availableModels.length === 0) return undefined;
  const values: AgentOptionValue[] = [];
  for (const m of raw.availableModels) {
    if (!m || typeof m !== 'object') continue;
    const rec = m as { modelId?: unknown; id?: unknown; name?: unknown; description?: unknown };
    const value = typeof rec.modelId === 'string' ? rec.modelId : typeof rec.id === 'string' ? rec.id : '';
    if (!value) continue;
    const name = typeof rec.name === 'string' && rec.name ? rec.name : value;
    const description = typeof rec.description === 'string' && rec.description ? rec.description : undefined;
    values.push(description ? { value, name, description } : { value, name });
  }
  if (values.length === 0) return undefined;
  const current = typeof raw.currentModelId === 'string' ? raw.currentModelId : values[0].value;
  return { id: 'model', name: '模型', category: 'model', current, values };
}
