/**
 * 面板的前端入口。插件与独立版共用同一份，差异全靠**能力探测**
 * （`#wbEditor` 在不在），不判断环境字符串。
 *
 * **前端无状态**：一切数据来自 `ViewState` / `ProjectTree` 的全量推送，
 * webview 销毁重建后一条 `ready` 就能完整恢复；展开/折叠等纯 UI 状态
 * 留在前端各自的模块里。
 *
 * 消息契约是 [core/protocol](../../../src/core/protocol/index.ts) 的
 * `InMessage` / `OutMessage`，经 src/protocol.ts 引进来——改协议这边
 * 对不上会直接编译不过。
 */
import { el as mk } from '../dom';
import { installComposer, payload, renderChips, runNextStep, setPendingCommand } from './composer';
import { bindCommandPick } from './commands';
import { renderSessions } from './history';
import { appendLog, installLogs, prependLogHistory, renderLogs } from './logs';
import { installMenubar } from './menubar';
import { installMenus } from './menu';
import { installMobileNav } from './mobileNav';
import {
  bindPayload,
  buildContextDetails,
  buildGenCard,
  buildPendingToolRow,
  buildReasoningDetails,
  buildTextBlock,
  buildToolRow,
  bubbleOf,
  dropEmptyText,
  installMessages,
  lastSegment,
  onContextText,
  renderSession,
  scrollToBottom,
  segmentAnchor,
  toolStripOf,
  upsertTurn,
} from './messages';
import {
  appendAgentGenerated,
  appendAgentText,
  appendAgentToolCall,
  applyAgentState,
  installAgentPage,
  onAgentNotice,
  onAgentPlan,
  onAgentThought,
  onAgentUsage,
  renderAgentChips,
  renderAgentSession,
  renderAgentSessions,
  settleAgentToolCall,
  settleAgentElicitation,
  settleAgentPermission,
  showAgentElicitation,
  showAgentPermission,
  upsertAgentTurn,
} from './agent';
import { settleGate, showGate } from './gate';
import { applySummary, installProject, invalidateSummaries, renderProject } from './project';
import { baseMenuItems } from './project/actions';
import { bindNextStepRunner, installNewSession, installRenamePlot, renderPipeline } from './pipeline';
import { renderWorkbench, installWorkbench } from './workbench';
import { installPrompt, renderPrompt } from './prompt';
import { installSettings, renderSettings } from './settings';
import { renderSkillInspection, renderSkills } from './settings/skills';
import { installGitSync, renderGitSync, syncGitSyncAvailability } from './gitSync';
import { renderState, setBusy } from './state';
import { restoreDraft, store, vscode } from './store';
import { installTabs, isTabActive, showTab } from './tabs';
import { renderTasks } from './tasks';
import { countWords } from './format';
import { exposeToast, toast } from './toast';
import { installFolderPicker } from './folderPicker';
import { installForm } from './form';
import { installCheckpoints, renderCheckpointDiff, renderCheckpoints } from './checkpoints';
import { applyBookInspected, applyProjectCreated, applyWorkspaces, installWelcome } from './welcome';
import { onMessage } from '../vscodeApi';
import { openChapterMessage } from '../narrow';
import type { SerializedToolCall } from '../protocol';

restoreDraft();
exposeToast();
installMenus(baseMenuItems);
installTabs();
installComposer();
installMessages();
installAgentPage();
bindPayload(payload);
// 主按钮走 composer 的发送路径（它管附件、草稿、busy）；`/` 面板挑中的命令
// 变成待执行 chip。两条线都不在各自模块里另起一套发送逻辑。
bindNextStepRunner(runNextStep);
installNewSession();
installRenamePlot();
bindCommandPick(setPendingCommand);
installProject();
installForm();
installPrompt();
installCheckpoints();
installLogs();
installSettings();
installGitSync();
installWorkbench();
installMenubar();
installMobileNav();
installWelcome();
installFolderPicker();

onMessage((msg) => {
  switch (msg.type) {
    case 'init':
    case 'state':
      renderState(msg.state);
      syncGitSyncAvailability();
      break;

    case 'tab':
      showTab(msg.tab);
      break;

    case 'session':
      renderSession(msg.session);
      break;

    case 'agentSession':
      renderAgentSession(msg.session);
      break;

    case 'sessions':
      renderSessions(msg.list);
      break;

    case 'agentSessions':
      renderAgentSessions(msg.list);
      break;

    case 'project':
      // 后端推树 = 磁盘上有东西变了（可能正是某一章的正文或细纲）。
      // 细纲缓存一律作废，宁可再取一次也不拿旧细纲糊弄人。折叠文件夹走的是
      // rerenderProject()，不经这里，缓存留着。
      invalidateSummaries();
      renderProject(msg.tree);
      break;

    case 'summary':
      applySummary(msg.summary);
      break;

    case 'pipeline':
      renderPipeline(msg.pipeline, msg.next);
      renderWorkbench(msg.workbench);
      break;

    case 'attachments':
      store.attachments = msg.items;
      renderChips();
      break;

    case 'agentAttachments':
      store.agentAttachments = msg.items;
      renderAgentChips();
      break;

    case 'delta':
      if (msg.sessionId) {
        appendAgentText(msg.sessionId, msg.turnId, msg.text);
        break;
      }
      store.streamingId = msg.turnId;
      appendText(msg.turnId, msg.text);
      break;

    case 'toolDelta':
      if (msg.sessionId) {
        appendAgentGenerated(msg.sessionId, msg.turnId, msg.callId, msg.text);
        break;
      }
      appendGenerated(msg.turnId, msg.callId, msg.text);
      break;

    case 'reasoning':
      appendReasoning(msg.turnId, msg.text);
      break;

    // ---- 写正文：气泡顶上的进度（W7），与丢弃一轮时的退回
    case 'writeProgress':
      showWriteProgress(msg.turnId, msg.round, msg.words, msg.target);
      break;

    case 'streamReset':
      resetStreamText(msg.turnId, msg.text);
      break;

    case 'toolCall':
      if (msg.sessionId) {
        appendAgentToolCall(
          msg.sessionId,
          msg.turnId,
          msg.callId,
          msg.name,
          msg.title ?? msg.name,
          msg.detail,
          msg.argsText,
          msg.native,
          msg.toolKind
        );
        break;
      }
      appendToolCall(
        msg.turnId,
        msg.callId,
        msg.name,
        msg.title ?? msg.name,
        msg.detail,
        msg.argsText,
        msg.native,
        msg.toolKind
      );
      break;

    case 'toolResult':
      if (msg.sessionId) {
        settleAgentToolCall(msg.sessionId, msg.turnId, msg);
        break;
      }
      settleToolCall(msg.turnId, msg);
      break;

    case 'agentState':
      applyAgentState(msg.state);
      break;

    case 'agentThought':
      onAgentThought(msg.sessionId, msg.turnId, msg.text);
      break;

    case 'agentPlan':
      onAgentPlan(msg.sessionId, msg.turnId, msg.entries);
      break;

    case 'agentUsage':
      onAgentUsage(msg.sessionId, msg.turnId, msg.usage);
      break;

    case 'agentNotice':
      onAgentNotice(msg.sessionId, msg.turnId, msg.level, msg.text);
      break;

    case 'agentPermission':
      showAgentPermission(msg.request);
      if (!isTabActive('agent')) {
        toast('托管 Agent 正在等你确认，去 Agent 页看看。');
      }
      break;

    case 'agentPermissionDone':
      settleAgentPermission(msg.requestId, msg.optionId, msg.cancelled);
      break;

    case 'agentElicitation':
      showAgentElicitation(msg.request);
      if (!isTabActive('agent')) {
        toast('托管 Agent 正在等你填写表单，去 Agent 页看看。');
      }
      break;

    case 'agentElicitationDone':
      settleAgentElicitation(msg.requestId, msg.action);
      break;

    // ---- 动手之前那一句问：卡片固定在输入框上方，不弹全局模态框
    case 'gate':
      // 位置在 gate.ts 里定：**不在消息流里**——循环正卡在这一问上，一张跟着
      // 内容滚出视野的卡片等于没人看见。
      showGate(msg);
      // 顺手把消息流滚到底：作者要判断的依据（它刚读了什么、刚生成了什么）
      // 就在最后那几行上。
      scrollToBottom();
      // 人在别的页签上时那一格看不见，而循环正卡在这里等他——喊一声。
      // 不替他切页：他多半正是去工程页翻那个文件，好决定点不点头。
      if (!isTabActive('chat')) {
        toast('有一件事在等你点头，去对话页看看。');
      }
      break;

    case 'gateDone':
      // 另一个视图上答了，或者这一轮被取消了。两处的卡片都要收。
      settleGate(msg.requestId, msg.verdict);
      break;

    case 'turnDone':
      if (msg.sessionId) {
        upsertAgentTurn(msg.sessionId, msg.turn);
        break;
      }
      // 生成开始时控制器先插一条空回复，后续 delta 都挂在它上面。
      // 必须在这一刻就标成 streaming：否则气泡会以「可编辑」建出来，
      // 用户在生成途中的改动会被随后的 delta 追加和收尾重建冲掉。
      // 收尾的那次 turnDone 带着完整内容、busy 已为 false，于是解锁。
      store.streamingId =
        store.busy &&
        msg.turn.role === 'assistant' &&
        !msg.turn.content &&
        !(msg.turn.segments && msg.turn.segments.length > 0) &&
        !msg.turn.error &&
        !msg.turn.agentError
          ? msg.turn.id
          : null;
      upsertTurn(msg.turn);
      break;

    case 'context': {
      const node = bubbleOf(msg.turnId);
      if (node && !node.querySelector('details.ctx')) {
        node.insertBefore(buildContextDetails(msg.digest), node.querySelector('.msg-actions'));
      }
      break;
    }

    case 'contextText':
      onContextText(msg);
      break;

    case 'busy':
      setBusy(msg.value);
      break;

    case 'settings':
      renderSettings(msg.settings, msg.keys, msg.ack);
      break;

    case 'gitSync':
      renderGitSync(msg.status);
      break;

    case 'skills':
      renderSkills(msg.view, msg.installed);
      break;

    case 'skillInspection':
      renderSkillInspection(msg.url, msg.inspection, msg.error);
      break;

    case 'tasks':
      renderTasks(msg.tasks);
      break;

    // 长任务说完了那一句（D24）：带「打开第 N 章」时点了就开那一章（W6 章节工作台那一条）；
    // 批量审稿带的是「打开审稿报告」——开那个会话（五期补遗 §4）。
    case 'taskDone': {
      const open = msg.open;
      toast(
        msg.message,
        msg.level === 'error',
        open
          ? {
              label: open.label,
              run: () =>
                vscode.postMessage(
                  'sessionId' in open ? { type: 'openSession', id: open.sessionId } : openChapterMessage(open.plotRelPath)
                ),
            }
          : undefined
      );
      break;
    }

    case 'logs':
      renderLogs(msg.entries);
      break;

    case 'logHistory':
      prependLogHistory(msg.entries, msg.exhausted);
      break;

    case 'log':
      appendLog(msg.entry);
      break;

    case 'toast':
      toast(msg.message, msg.level === 'error');
      break;

    case 'prompt':
      renderPrompt(msg);
      break;

    // 工程页「存档点…」弹窗（view/checkpoints.ts）：没开着时不认。
    case 'checkpoints':
      renderCheckpoints(msg);
      break;

    case 'checkpointDiff':
      renderCheckpointDiff(msg);
      break;

    case 'workspaces':
      applyWorkspaces(msg);
      syncGitSyncAvailability();
      break;

    // 欢迎页「新建一本书」「导入写好的书」（view/welcome.ts）。
    case 'projectCreated':
      applyProjectCreated(msg);
      break;

    case 'bookInspected':
      applyBookInspected(msg);
      break;
  }
});

/**
 * 思考增量：气泡里没有折叠块就建一个（默认收起），有就往里追加。
 * **就地追加而不是重建节点**——重建会把用户展开的状态和滚动位置弄丢。
 */
function appendReasoning(turnId: string, text: string): void {
  const node = bubbleOf(turnId);
  if (!node) {
    return;
  }
  node.classList.add('streaming');

  let det = node.querySelector<HTMLDetailsElement>('details.reasoning');
  if (!det) {
    det = buildReasoningDetails('');
    // 排在**段区之前**：它是正文迟迟不来时的进度反馈，不是流水账里的一条。
    // 段区可能以工具条或 generate 卡开头（不一定有正文块），所以三样一起找。
    node.insertBefore(det, node.querySelector('.msg-body, .tools, .gen') ?? segmentAnchor(node));
  }
  const box = det.querySelector<HTMLElement>('.reasoning-body');
  if (box) {
    box.textContent += text;
    const summary = det.querySelector('summary');
    if (summary) {
      summary.textContent = `思考过程 · ${countWords(box.textContent ?? '')} 字`;
    }
    // 展开着看的时候，让它跟着滚到最新。
    if (det.open) {
      box.scrollTop = box.scrollHeight;
    }
  }
  scrollToBottom();
}

/**
 * 写正文的进度：「第 2 轮 · 已写 1860 / 目标 3000 字」+ 一条进度条（W7）。
 *
 * 挂在气泡顶上、正文之前（与思考折叠块同一个位置）：正文在往下涨，进度得待在
 * 一眼看得到的地方。**就地更新**——重建节点会冲掉正在流的正文。收尾的 turnDone
 * 会整条重建气泡，进度条随之消失，那时落盘卡片上已经写着最后的字数。
 */
function showWriteProgress(turnId: string, round: number, words: number, target?: number): void {
  const node = bubbleOf(turnId);
  if (!node) {
    return;
  }
  node.classList.add('streaming');
  let box = node.querySelector<HTMLElement>('.write-progress');
  if (!box) {
    const made = mk('div', 'write-progress');
    made.appendChild(mk('div', 'write-progress-label'));
    const bar = mk('div', 'write-progress-bar');
    bar.appendChild(mk('div', 'write-progress-fill'));
    made.appendChild(bar);
    node.insertBefore(made, node.querySelector('details.reasoning, .msg-body, .tools, .gen') ?? segmentAnchor(node));
    box = made;
  }
  const phase = round > 0 ? `续写第 ${round} 轮` : '正在写';
  const label = box.querySelector<HTMLElement>('.write-progress-label')!;
  label.textContent = target ? `${phase} · 已写 ${words} / 目标 ${target} 字` : `${phase} · 已写 ${words} 字`;
  const fill = box.querySelector<HTMLElement>('.write-progress-fill')!;
  fill.style.width = `${target ? Math.min(100, Math.round((words / target) * 100)) : 100}%`;
  // 到了八成就算写够（与后端 MANUSCRIPT_DONE_RATIO 同一个比例）：颜色换一档。
  box.classList.toggle('reached', !!target && words >= target * 0.8);
  box.classList.toggle('indeterminate', !target);
}

/**
 * 气泡里的正文退回到这一份：续写丢弃了一轮，那一轮已经流进来了。只动文字块，
 * 进度条与思考折叠块不动。
 */
function resetStreamText(turnId: string, text: string): void {
  const node = bubbleOf(turnId);
  if (!node) {
    return;
  }
  const blocks = [...node.querySelectorAll<HTMLElement>('.msg-body[data-seg="text"]')];
  if (blocks.length === 0) {
    node.insertBefore(buildTextBlock(text), segmentAnchor(node));
    return;
  }
  blocks[0].textContent = text;
  for (const extra of blocks.slice(1)) {
    extra.remove();
  }
}

/**
 * 模型说的话又来了一段：追加到**最后那一块文字**上，没有就新开一块。
 *
 * 「没有就新开」正是交替：上一段是工具调用（或 generate 卡）时，这句话是新的
 * 一块，接到前一块上就等于把顺序抹平——那是从前所有话挤进同一个文本节点的
 * 由来。就地追加而不重建气泡：重建会冲掉正在流的内容。
 */
function appendText(turnId: string, text: string): void {
  const node = bubbleOf(turnId);
  if (!node) {
    return;
  }
  node.classList.add('streaming');
  const blocks = node.querySelectorAll<HTMLElement>('.msg-body[data-seg="text"]');
  const last = blocks[blocks.length - 1];
  // 末尾那一块才接得上；它后面已经排了工具条或卡片的话，得另开一块。
  if (last && last === lastSegment(node)) {
    last.textContent += text;
  } else {
    const block = buildTextBlock(text);
    node.insertBefore(block, segmentAnchor(node));
  }
  scrollToBottom();
}

/**
 * `generate` 流出来的正文又来了一段：进它那一张卡。
 *
 * **卡内滚动，不动整条对话**：这几千字正在往下涨，要是让它把消息流一路往下顶，
 * 作者连上面刚说的那句话都看不成了。
 */
function appendGenerated(turnId: string, callId: string, text: string): void {
  const body = bubbleOf(turnId)?.querySelector<HTMLElement>(`.gen[data-call="${callId}"] .gen-body`);
  if (!body) {
    return;
  }
  body.textContent += text;
  body.scrollTop = body.scrollHeight;
}

/**
 * 工具调用开始：在气泡里挂一条「进行中…」的行，或者给 generate 开一张卡。
 *
 * **就地追加而不是重建气泡**：重建会把正在流的内容冲掉（文字块是纯文本节点，
 * delta 靠 `textContent +=` 追加）。
 */
function appendToolCall(
  turnId: string,
  callId: string,
  name: string,
  title: string,
  detail?: string,
  argsText?: string,
  native?: boolean,
  toolKind?: string
): void {
  const node = bubbleOf(turnId);
  if (!node) {
    return;
  }
  // 一轮刚开始留的那块空正文（给「它在想」留的位）到这里就没意义了。
  dropEmptyText(node);
  if (name === 'generate') {
    // 卡片当场就建：正文马上要顺着 `toolDelta` 流进来，晚一步就没地方放。
    node.insertBefore(
      buildGenCard({ callId, name, title, ok: true, summary: '', elapsedMs: -1, argsText, output: '' }),
      segmentAnchor(node)
    );
    scrollToBottom();
    return;
  }
  const strip = toolStripOf(turnId);
  if (!strip) {
    return;
  }
  strip.appendChild(buildPendingToolRow(callId, title, detail, argsText, native, toolKind));
  scrollToBottom();
}

/**
 * 工具跑完了：把那一行（或那张卡）换成带耗时与结果摘要的最终形态。
 *
 * **展开状态要跟过去**：作者点开这一条是想盯着它看，整条重建时把它合回去，
 * 等于每次有结果就把他刚翻开的东西合上。
 *
 * generate 那张卡还有一件事：**正文不能丢**。它是顺着 `toolDelta` 一段段攒在
 * 卡里的，而这条 `toolResult` 里根本没有它——重建时得把卡里当下那份带过去。
 * （落盘的结论随后还会重推一次同样的 `toolResult`，那时同样不能把正文抹掉。）
 */
function settleToolCall(turnId: string, result: Omit<SerializedToolCall, 'title' | 'output'>): void {
  const node = bubbleOf(turnId);
  const card = node?.querySelector<HTMLDetailsElement>(`.gen[data-call="${result.callId}"]`);
  if (card) {
    const title = card.querySelector('.gen-title')?.textContent ?? result.name;
    const output = card.querySelector('.gen-body')?.textContent ?? '';
    card.replaceWith(buildGenCard({ ...result, title, output, open: card.open }));
    scrollToBottom();
    return;
  }
  const row = node?.querySelector<HTMLElement>(`.tool-row[data-call="${result.callId}"]`);
  if (!row) {
    return;
  }
  const title = row.querySelector('.tool-title')?.textContent ?? result.name;
  const open = row instanceof HTMLDetailsElement && row.open;
  row.replaceWith(buildToolRow({ ...result, title, open }));
  scrollToBottom();
}

renderChips();
vscode.postMessage({ type: 'ready' });