/**
 * `ViewState` 的渲染：输入框旁的模型下拉、写入目标下拉、活动栏上的待办圆点，
 * 以及生成中的按钮状态。
 *
 * 后端全量推 state，这里整块重画——数据量只有几十行，增量更新换来的那点
 * 开销不值得多维护一份状态。
 */
import { maybeById, setHidden } from '../dom';
import { THINKING_DEPTHS, THINKING_HINT, ThinkingDepth, plotOfTarget } from '../protocol';

/** 下拉框只在这里用英文短标签，日志那边的中文说法（THINKING_LABEL）不受影响。 */
const THINKING_LABEL_DISPLAY: Record<ThinkingDepth, string> = {
  off: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};
import type { ViewState } from '../protocol';
import { renderAgentMeta, syncAgentChrome } from './agent';
import { setCommandsDisabled } from './commands';
import { syncReviewCards } from './review';
import { renderAgentHarnessList } from './settings';
import { fmt } from './format';
import { el } from './refs';
import { hasWorkspace, isAgentSession, isEffectiveBusy, store } from './store';

export function renderState(state: ViewState): void {
  store.state = state;
  // 这里从前有一段「如果是独立版就把 VS Code 专属入口 hidden 掉、把存储说明
  // 改一改」。现在那两处差异由壳在渲染页面时决定要不要产出（见
  // src/shells/shared/panes.ts 的 nativeSettings），前端不再认得环境。
  renderModelSelect(state);
  renderThinkingSelect();
  renderAgentHarnessList();
  if (isAgentSession()) {
    syncAgentChrome();
  }

  el.input.disabled = !hasWorkspace();
  if (!hasWorkspace()) {
    el.sendBtn.disabled = true;
  }

  // 打开了文件夹但还不是小说工程：消息区换成「下一步：初始化」那一块（W12）。没打开文件夹时
  // 不显示——那时独立版有空窗口的遮罩，插件没有这个状态。
  el.messages.classList.toggle('uninit', hasWorkspace() && !state.initialized);
  if (!state.initialized) {
    // 从前这里写「先运行「Novel: 初始化小说工程」」——那是 VS Code 的命令名，独立版里找不到。
    el.providerMeta.textContent = '当前工作区还不是小说工程。';
    el.sendBtn.disabled = true;
    return;
  }

  el.sendBtn.disabled = isEffectiveBusy() || !hasWorkspace();
  if (isAgentSession()) {
    renderAgentMeta();
  } else {
    el.providerMeta.textContent = state.modelIssue
      ? state.modelIssue
      : `${state.modelLabel} · 窗口 ${fmt(state.contextWindow)} / 输出 ${fmt(state.maxOutputTokens)}`;
    el.providerMeta.classList.toggle('warn', !!state.modelIssue);
  }

  renderTargetSelect(state);

  // 没定稿的提示只在工程页出现（那份横幅由 project/groups.ts 画，还带进度条）。
  // 对话页不再挂一份纯文字版——同一句话说两遍，占的却是消息流的地方。
  // 独立版的活动栏上给「工程」挂一个小圆点，切走了也看得见待办。
  const dot = maybeById('projectStaleDot');
  if (dot) {
    setHidden(dot, state.staleCount === 0);
  }
}

/**
 * 当前创作目标是哪一章。
 *
 * 它不只是「采纳写到哪」了——装配的每一层都跟着它走，所以选项里带上
 * `relPath`（目标一律按路径标识，章号会撞）。第一项「全书（架构 · 大纲）」没有
 * relPath：选它就是回到全书那一层，主按钮是全书的下一步。它与下面那一串章之间隔一条
 * 选不中的分隔线——不隔开的话它看着就像列表里的又一章（2026-10-24，作者找不到回全书的路）。
 * 停在一章上时，流水线条上的「大纲」那一格也回到这一层。
 *
 * 列的是**每个章号一行**，最近的在上面。说法由后端给（`p.label`）。
 */
function renderTargetSelect(state: ViewState): void {
  el.targetSelect.innerHTML = '';

  const bookOpt = document.createElement('option');
  bookOpt.value = '0';
  bookOpt.textContent = '全书（架构 · 大纲）';
  el.targetSelect.appendChild(bookOpt);

  if (state.plots.length > 0) {
    const sep = document.createElement('option');
    sep.disabled = true;
    sep.value = '';
    sep.textContent = '──────────';
    el.targetSelect.appendChild(sep);
  }

  for (const p of [...state.plots].reverse()) {
    const opt = document.createElement('option');
    opt.value = String(p.no);
    opt.textContent = p.label;
    opt.dataset.rel = p.relPath;
    el.targetSelect.appendChild(opt);
  }

  // 以会话里的目标为准（后端是唯一真相）。目标是架构或大纲、或它指向的那一章
  // 不在列表里（刚被删/改名、还没有细纲也没有正文）时停在「全书」那一项。
  const relPath = plotOfTarget(store.session.target);
  const matched = relPath
    ? [...el.targetSelect.options].find((o) => o.dataset.rel === relPath)
    : undefined;
  el.targetSelect.value = matched?.value ?? '0';
}

/** 输入框旁的模型下拉框，按服务商分组。 */
function renderModelSelect(state: ViewState): void {
  el.modelSelect.innerHTML = '';
  const models = state.models || [];

  if (models.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '未配置模型';
    el.modelSelect.appendChild(opt);
    el.modelSelect.disabled = true;
    return;
  }
  el.modelSelect.disabled = false;

  let group: string | null = null;
  let optgroup: HTMLOptGroupElement | null = null;
  for (const m of models) {
    if (m.group !== group) {
      group = m.group;
      optgroup = document.createElement('optgroup');
      optgroup.label = group;
      el.modelSelect.appendChild(optgroup);
    }
    const opt = document.createElement('option');
    opt.value = m.ref;
    // 显示完整引用，因为它才是用户在别处（配置文件、文档）看到的东西。
    opt.textContent = m.ref;
    opt.title = `${m.group} · ${m.label}`;
    optgroup?.appendChild(opt);
  }

  // 当前引用可能指向一个已被删掉的模型，这时补一条占位项，
  // 否则下拉框会静默跳到第一个模型，用户以为自己在用另一个。
  if (state.model && !models.some((m) => m.ref === state.model)) {
    const opt = document.createElement('option');
    opt.value = state.model;
    opt.textContent = `${state.model}（未配置）`;
    el.modelSelect.appendChild(opt);
  }
  el.modelSelect.value = state.model || models[0].ref;
}

/**
 * 输入框旁的思考深度下拉框。
 *
 * 选项是**固定五档**（后端那张表，前端直接打包同一份），所以只在首次渲染
 * 时建；当前值跟着会话走，由 `syncThinkingSelect` 在每次收到 session 时回填。
 */
function renderThinkingSelect(): void {
  if (el.thinkSelect.options.length === 0) {
    for (const depth of THINKING_DEPTHS) {
      const opt = document.createElement('option');
      opt.value = depth;
      opt.textContent = THINKING_LABEL_DISPLAY[depth];
      opt.title = THINKING_HINT[depth];
      el.thinkSelect.appendChild(opt);
    }
  }
  syncThinkingSelect();
}

/** 把会话里那一档回显到下拉框上。后端是唯一真相，这里只是画它。 */
export function syncThinkingSelect(): void {
  el.thinkSelect.value = store.session.thinking;
}

export function setBusy(value: boolean): void {
  store.busy = value;
  syncBusyUI();
}

/** 根据普通生成与托管 agent 运行态同步发送/停止与各操作按钮的禁用状态。 */
export function syncBusyUI(): void {
  const busy = isEffectiveBusy();
  setHidden(el.sendBtn, busy);
  setHidden(el.stopBtn, !busy);
  const locked = !hasWorkspace();
  el.sendBtn.disabled = busy || locked;
  el.atBtn.disabled = busy || locked;
  el.selBtn.disabled = busy || locked;
  // 托管 agent 跑在后台不占单步生成锁，允许切去新建普通会话或其它会话；只有单步生成期间才禁用。
  el.newSessionBtn.disabled = store.busy || locked;
  // 生成期间不给改名：改名会动这一章的路径，而正在跑的那一轮攥着旧路径，
  // 采纳时会写到一个已经不存在的地方去。
  el.renamePlotBtn.disabled = busy || locked;
  // 主按钮与命令面板在生成期间都禁用：两者都会发起新的一轮。面板要是正开着
  // 也一并收掉——一个点不动的候选列表挂在输入框上方只会挡住消息流。
  el.nextStepBtn.disabled = busy || locked;
  setCommandsDisabled(busy || locked);
  // 审稿报告卡上的「按勾选的 n 条修稿」也会发起新的一轮。
  syncReviewCards();
}
