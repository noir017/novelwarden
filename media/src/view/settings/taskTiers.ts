/**
 * 「哪个任务交给哪一档」的对照表。
 *
 * 每个任务一行、最后一行是决策模型，每行一个下拉框。默认值来自后端的 `DEFAULT_TASK_TIERS`（同一份定义，
 * 经 protocol.ts 引入）——设置页上写着「定稿 → 快速档」，跑起来就必须是
 * 快速档，两边各写一份迟早会漂。
 *
 * 只有与内置默认不同的项才会写进配置：这样日后调整默认值时，用户没动过的
 * 任务会跟着新默认走，而不是被一份「当年抄下来的默认值」钉死。
 *
 * 「转写」那一行例外（2026-12-19，model/tiers.ts 的 `transcribeConfigured`）：缺省是「不转写」，选了哪一档都照写进配置。
 */
import { el as mk, maybeById } from '../../dom';
import {
  DEFAULT_TASK_TIERS,
  LLM_TASKS,
  MODEL_TIERS,
  TASK_HINT,
  TASK_LABEL,
  TIER_LABEL,
  isModelTier,
} from '../../protocol';
import type { LlmTask, TaskTarget } from '../../protocol';
import { allRefs, decisionRefs, draft, touch } from './draft';

export function renderTaskTiers(): void {
  const box = maybeById<HTMLElement>('taskTierTable');
  if (!box) {
    return;
  }
  box.innerHTML = '';
  const available = allRefs();
  for (const task of LLM_TASKS) {
    box.appendChild(buildRow(task, available));
  }
  box.appendChild(buildDecisionRow());
}

/**
 * 最后一行：决策模型（core/llm/decision.ts）。它不是档位里的模型，只能选决策接口下的模型；
 * 缺省「不用」= 同步前判断改动照旧用同步那个模型问。
 */
function buildDecisionRow(): HTMLElement {
  const row = mk('div', 'task-tier-row');
  const label = mk('div', 'task-tier-label');
  label.appendChild(mk('span', 'task-tier-name', '决策模型 · 同步前判断改动'));
  label.appendChild(
    mk(
      'span',
      'task-tier-hint',
      '同步过、之后正文改过的章，先判断改动影不影响剧情。选一个决策接口的模型就交给它判（只答概率，便宜、快）；不用就由同步那个模型问一句'
    )
  );
  row.appendChild(label);

  const sel = document.createElement('select');
  sel.className = 'task-tier-select';
  const options: [string, string][] = [['', '不用（同步那个模型问）'], ...decisionRefs().map((ref): [string, string] => [ref, ref])];
  if (draft.decisionModel && !options.some(([v]) => v === draft.decisionModel)) {
    options.push([draft.decisionModel, `${draft.decisionModel}（未配置）`]);
  }
  for (const [value, text] of options) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  }
  sel.value = draft.decisionModel;
  sel.addEventListener('change', () => {
    draft.decisionModel = sel.value;
    touch();
  });
  row.appendChild(sel);
  return row;
}

function buildRow(task: LlmTask, available: string[]): HTMLElement {
  const row = mk('div', 'task-tier-row');

  const label = mk('div', 'task-tier-label');
  label.appendChild(mk('span', 'task-tier-name', TASK_LABEL[task]));
  label.appendChild(mk('span', 'task-tier-hint', TASK_HINT[task]));
  row.appendChild(label);

  // 转写可以不要：缺省「不转写」（空值），选了哪一档都算配了。
  const optional = task === 'transcribe';
  const current = draft.taskTiers[task] ?? (optional ? '' : DEFAULT_TASK_TIERS[task]);
  const sel = document.createElement('select');
  sel.className = 'task-tier-select';
  if (optional) {
    const off = document.createElement('option');
    off.value = '';
    off.textContent = '不转写（直接输出 JSON，默认）';
    sel.appendChild(off);
  }

  const tierGroup = document.createElement('optgroup');
  tierGroup.label = '按档位';
  for (const tier of MODEL_TIERS) {
    const opt = document.createElement('option');
    opt.value = tier;
    // 标出哪个是内置默认，用户改乱了能找回来。
    opt.textContent = !optional && tier === DEFAULT_TASK_TIERS[task] ? `${TIER_LABEL[tier]}（默认）` : TIER_LABEL[tier];
    tierGroup.appendChild(opt);
  }
  sel.appendChild(tierGroup);

  const missingRef = current && !isModelTier(current) && !available.includes(current) ? current : '';
  if (available.length > 0 || missingRef) {
    const modelGroup = document.createElement('optgroup');
    modelGroup.label = '指定模型';
    if (missingRef) {
      const opt = document.createElement('option');
      opt.value = missingRef;
      opt.textContent = `${missingRef}（未配置）`;
      modelGroup.appendChild(opt);
    }
    for (const ref of available) {
      const opt = document.createElement('option');
      opt.value = opt.textContent = ref;
      modelGroup.appendChild(opt);
    }
    sel.appendChild(modelGroup);
  }

  sel.value = current;
  sel.addEventListener('change', () => {
    const picked = sel.value as TaskTarget;
    if (optional ? !picked : picked === DEFAULT_TASK_TIERS[task]) {
      // 选回默认就把覆盖删掉，配置里只留真正改过的项。
      delete draft.taskTiers[task];
    } else {
      draft.taskTiers[task] = picked;
    }
    touch();
  });
  row.appendChild(sel);
  return row;
}
