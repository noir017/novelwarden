/**
 * 设置页的装配：收后端推来的设置、渲染、保存。
 */
import { byId, maybeById } from '../../dom';
import {
  CONTEXT_DETAILS,
  CONTEXT_DETAIL_HINT,
  CONTEXT_DETAIL_LABEL,
  DEFAULT_CONTEXT_DETAIL,
  MODEL_TIERS,
  describeContextDetail,
  isModelTier,
  normalizeContextDetail,
} from '../../protocol';
import type { LlmTask, SettingsPayload, TaskTarget } from '../../protocol';
import { vscode } from '../store';
import { toast } from '../toast';
import { allRefs, draft, touch, validateProviders } from './draft';
import { NUMERIC_FIELDS } from './presets';
import type { NumericField } from './presets';
import { bindOpenModal, renderProviders } from './providerList';
import { installProviderModal, openProviderModal, refreshProviderModal } from './providerModal';
import { installSkillsPanel, requestSkills } from './skills';
import {
  collectAgentsSettings,
  installAgentsSettings,
  renderAgentHarnessList,
  renderAgentsSettings,
  validateAgentsSettings,
} from './agents';
import { renderTaskTiers } from './taskTiers';

type SettingsCategory = 'models' | 'context' | 'general' | 'skills' | 'agents';

const SETTINGS_CATEGORIES: readonly SettingsCategory[] = ['models', 'context', 'general', 'skills', 'agents'];

export { renderAgentHarnessList };

/** 页面上真有的那几页（「通用」只有独立版有），按显示顺序。 */
function presentCategories(): SettingsCategory[] {
  return SETTINGS_CATEGORIES.filter((c) => document.querySelector(`[data-settings-tab="${c}"]`));
}

export function renderSettings(
  settings: SettingsPayload,
  keys: Record<string, boolean> | undefined,
  ack: 'saved' | 'rejected' | undefined
): void {
  const nextKeys = keys || {};

  // 保存成功的回执：磁盘上已是用户的版本，可以清掉本地编辑状态。
  // 被拒（ack === 'rejected'）则保持 dirty，别把用户刚填的东西冲掉。
  if (ack === 'saved') {
    draft.dirty = false;
  }

  if (draft.dirty) {
    // 有未保存的编辑，不能拿磁盘上的值覆盖。但 Key 状态得更新——
    // 用户刚在弹窗里输完 Key 就等着看这个。
    if (JSON.stringify(nextKeys) !== JSON.stringify(draft.keys)) {
      draft.keys = nextKeys;
      renderProviders();
      refreshProviderModal();
    }
    return;
  }

  draft.providers = JSON.parse(JSON.stringify(settings.providers || []));
  draft.models = [...(settings.models || [])];
  draft.tierModels = {
    fast: [...(settings.tierModels?.fast || [])],
    balanced: [...(settings.tierModels?.balanced || [])],
    quality: [...(settings.tierModels?.quality || [])],
  };
  draft.taskTiers = { ...(settings.taskTiers || {}) };
  draft.keys = nextKeys;
  for (const [key, id] of Object.entries(NUMERIC_FIELDS)) {
    const node = maybeById<HTMLInputElement>(id);
    if (node) {
      node.value = String(settings[key as NumericField]);
    }
  }
  const trim = maybeById<HTMLInputElement>(TRIM_FIELD);
  if (trim) {
    trim.checked = settings.trimModifiers === true;
  }
  const newWindow = maybeById<HTMLInputElement>(NEW_WINDOW_FIELD);
  if (newWindow) {
    newWindow.checked = settings.openInNewWindow !== false;
  }
  const detail = maybeById<HTMLSelectElement>(DETAIL_FIELD);
  if (detail) {
    detail.value = String(normalizeContextDetail(settings.contextDetail));
    renderDetailHint();
  }
  renderProviders();
  renderTaskTiers();
  refreshProviderModal();
  draft.hasAgents = settings.agents !== undefined;
  renderAgentsSettings(settings.agents);
}

/** 「写完正文删修饰」那个勾选框的 id。 */
const TRIM_FIELD = 'setTrimModifiers';
/** 「新窗口中打开项目」那个勾选框的 id。只有独立版的页面上有。 */
const NEW_WINDOW_FIELD = 'setOpenInNewWindow';
/** 「上下文详细度」下拉框与它下面那一行说明的 id。 */
const DETAIL_FIELD = 'setContextDetail';
const DETAIL_HINT = 'contextDetailHint';

/** 选项只建一次：标签与每一级带多少都来自 `contextDetail.ts`，前端不另写。 */
function installDetailSelect(): void {
  const select = maybeById<HTMLSelectElement>(DETAIL_FIELD);
  if (!select) {
    return;
  }
  for (const d of CONTEXT_DETAILS) {
    const option = document.createElement('option');
    option.value = String(d);
    option.textContent = `${d} · ${CONTEXT_DETAIL_LABEL[d]}${d === DEFAULT_CONTEXT_DETAIL ? '（默认）' : ''}`;
    select.appendChild(option);
  }
  select.value = String(DEFAULT_CONTEXT_DETAIL);
  renderDetailHint();
  select.addEventListener('change', () => {
    touch();
    renderDetailHint();
  });
}

/** 下拉框下面那一行：这一级是干什么的，具体带多少。 */
function renderDetailHint(): void {
  const select = maybeById<HTMLSelectElement>(DETAIL_FIELD);
  const hint = maybeById(DETAIL_HINT);
  if (!select || !hint) {
    return;
  }
  const d = normalizeContextDetail(Number(select.value));
  hint.textContent = `${CONTEXT_DETAIL_HINT[d]}。${describeContextDetail(d)}`;
}

function save(): void {
  const settings = {
    providers: draft.providers,
    models: draft.models,
    tierModels: draft.tierModels,
    taskTiers: draft.taskTiers,
  } as SettingsPayload;
  for (const [key, id] of Object.entries(NUMERIC_FIELDS)) {
    settings[key as NumericField] = Number(byId<HTMLInputElement>(id).value);
  }
  settings.trimModifiers = maybeById<HTMLInputElement>(TRIM_FIELD)?.checked === true;
  const detail = maybeById<HTMLSelectElement>(DETAIL_FIELD);
  settings.contextDetail = normalizeContextDetail(detail ? Number(detail.value) : undefined);
  const newWindow = maybeById<HTMLInputElement>(NEW_WINDOW_FIELD);
  if (newWindow) {
    settings.openInNewWindow = newWindow.checked;
  }
  const problem = validateProviders(draft.providers);
  if (problem) {
    toast(problem, true);
    return;
  }
  if (draft.hasAgents) {
    const agents = collectAgentsSettings();
    const agentProblem = validateAgentsSettings(agents);
    if (agentProblem) {
      toast(agentProblem, true);
      return;
    }
    settings.agents = agents;
  }

  // 列表里指向已删模型的项要摘掉，而不是保存一串指向空气的引用；
  // 全摘光了退回第一个可用的，别让工程页任务无模型可用。
  const refs = allRefs();
  settings.models = draft.models.filter((m) => refs.includes(m));
  if (settings.models.length === 0 && refs.length > 0) {
    settings.models = [refs[0]];
  }
  if (settings.models.length !== draft.models.length) {
    toast('默认模型列表里有已删除的模型，已自动摘掉。');
  }

  // 档位清单同样摘掉指向已删模型的项，但**摘空了就让它空着**——
  // 空档位是有意义的（沿用默认模型），不该像默认模型那样兜底塞一个进去。
  let droppedFromTiers = 0;
  settings.tierModels = { fast: [], balanced: [], quality: [] };
  for (const tier of MODEL_TIERS) {
    const kept = draft.tierModels[tier].filter((m) => refs.includes(m));
    droppedFromTiers += draft.tierModels[tier].length - kept.length;
    settings.tierModels[tier] = kept;
  }
  if (droppedFromTiers > 0) {
    toast(`档位里有 ${droppedFromTiers} 个已删除的模型，已自动摘掉。`);
  }

  // 任务直接指定的模型若已被删，自动恢复默认档位并提示，不把指向空气的引用存盘。
  let droppedFromTasks = 0;
  const cleanedTaskTiers: Partial<Record<LlmTask, TaskTarget>> = {};
  for (const [task, target] of Object.entries(draft.taskTiers) as [LlmTask, TaskTarget | undefined][]) {
    if (!target) {
      continue;
    }
    if (!isModelTier(target) && !refs.includes(target)) {
      droppedFromTasks++;
      continue;
    }
    cleanedTaskTiers[task] = target;
  }
  settings.taskTiers = cleanedTaskTiers;
  if (droppedFromTasks > 0) {
    toast(`任务档位里有 ${droppedFromTasks} 个已删除的指定模型，已自动恢复默认档位。`);
  }

  vscode.postMessage({ type: 'saveSettings', settings });
}

export function installSettings(): void {
  bindOpenModal(openProviderModal);
  installProviderModal();
  installCategoryTabs();
  installAdvancedToggle();
  installSkillsPanel();
  installAgentsSettings();

  for (const id of Object.values(NUMERIC_FIELDS)) {
    maybeById(id)?.addEventListener('input', touch);
  }
  maybeById(TRIM_FIELD)?.addEventListener('change', touch);
  maybeById(NEW_WINDOW_FIELD)?.addEventListener('change', touch);
  installDetailSelect();

  byId('saveSettingsBtn').addEventListener('click', save);
  // 能力探测：只有带原生设置界面的宿主（VS Code）才渲染这颗按钮，
  // 独立版的页面里根本没有它——不是渲染出来再 hidden 掉。
  maybeById('nativeSettingsBtn')?.addEventListener('click', () =>
    vscode.postMessage({ type: 'openNativeSettings' })
  );
}

/**
 * 「高级设置」折叠开关：默认收起模型分档/任务档位/请求与调度。
 * 展开状态是纯 UI 状态，留在前端；重启后回到默认折叠。
 */
function installAdvancedToggle(): void {
  const toggle = maybeById<HTMLButtonElement>('settingsAdvancedToggle');
  const box = maybeById('settingsAdvanced');
  if (!toggle || !box) {
    return;
  }
  const sync = () => {
    const open = !box.hidden;
    toggle.setAttribute('aria-expanded', String(open));
    const caret = toggle.querySelector('.caret');
    if (caret) {
      caret.textContent = open ? '▾' : '▸';
    }
  };
  toggle.addEventListener('click', () => {
    box.hidden = !box.hidden;
    sync();
  });
  sync();
}

export function showSettingsCategory(category: SettingsCategory, focus = false): void {
  showCategory(category, focus);
}

function showCategory(category: SettingsCategory, focus = false): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]')) {
    const active = button.dataset.settingsTab === category;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    if (active && focus) {
      button.focus();
    }
  }
  for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-panel]')) {
    const active = panel.dataset.settingsPanel === category;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  }
  // 「技能」那一页改了当场生效：底下那颗「保存设置」与存储说明在那一页上只会让人以为还要再点一下。
  const skills = category === 'skills';
  for (const id of ['settingsSaveRow', 'settingsStorageHint']) {
    const node = maybeById(id);
    if (node) {
      node.hidden = skills;
    }
  }
  if (skills) {
    requestSkills();
  }
}

function installCategoryTabs(): void {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-settings-tab]')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      const category = button.dataset.settingsTab as SettingsCategory | undefined;
      if (category && SETTINGS_CATEGORIES.includes(category)) {
        showCategory(category);
      }
    });
    button.addEventListener('keydown', (event) => {
      const tabs = presentCategories();
      const current = tabs.indexOf(button.dataset.settingsTab as SettingsCategory);
      let next = current;
      if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
      if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next !== current) {
        event.preventDefault();
        showCategory(tabs[next], true);
      }
    });
  }
  showCategory('models');
}
