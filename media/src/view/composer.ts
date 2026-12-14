/**
 * 输入区：顶部标题条、单章写作动作条、附件标签、发送与下拉框联动。
 *
 * ## 两条发送路径，一个出口
 *
 * - **写作动作按钮**（选定某一章时显示在输入框上方）：「写第 N 章」或「接着写」「重写（隔离旧稿）」，点了就跑，输入框可写要求也可留空
 * - **直接发送**：自由讨论（`discuss`），不修改任何工程文件
 *
 * 两条都共用同一套附件、草稿、busy 管理。
 */
import { el as mk, setHidden } from '../dom';
import { querySelection } from '../globals';
import {
  DEFAULT_THINKING_DEPTH,
  ONE_CALL,
  describeCalls,
  isThinkingDepth,
  plotLabel,
  plotOfTarget,
} from '../protocol';
import type {
  SendPayload,
  ThinkingDepth,
  WriteMode,
} from '../protocol';
import { scrollToBottom } from './messages';
import { renderChatContext } from './chatContext';
import { el } from './refs';
import { hasWorkspace, persistDraft, store, vscode } from './store';
import { setBusy } from './state';
import { toast } from './toast';

/** 当前输入框里的那一套参数。发送与「重新生成」共用。 */
export function payload(): SendPayload {
  return {
    text: el.input.value,
    mode: 'discuss',
    target: store.session.target,
    // 插件形态取输入框旁的下拉；独立版没有它，取会话自己记的章号。
    targetNo: (el.targetSelect ? Number(el.targetSelect.value) : store.session.targetNo) || 1,
    attachments: store.attachments,
    excludedIds: [...store.excluded],
  };
}

/** 根据当前目标与章节状态，更新顶部面包屑、重命名按钮与输入框上方的单章写作动作条。 */
export function renderChatBar(): void {
  const target = store.session.target;
  const plotRelPath = plotOfTarget(target);
  const matchedPlot = plotRelPath ? store.state?.plots.find((p) => p.relPath === plotRelPath) : undefined;
  const pipe = store.pipeline && plotRelPath && store.pipeline.plotRelPath === plotRelPath ? store.pipeline : null;

  if (target.kind === 'manuscript') {
    const no = pipe?.no ?? matchedPlot?.no ?? store.session.targetNo ?? 1;
    const label = matchedPlot?.label ?? plotLabel(no, pipe?.title);
    el.chatCrumb.textContent = `${label} · 写正文 / 讨论`;
    setHidden(el.renamePlotBtn, false);
  } else {
    el.chatCrumb.textContent = '全书 · 自由讨论';
    setHidden(el.renamePlotBtn, true);
  }
  // 独立版的上下文行（跟随编辑器 / 固定某一章 / 全书）自己画那一格（chatContext.ts）。
  renderChatContext();

  el.writeActions.innerHTML = '';
  const canWrite = hasWorkspace() && !!store.state?.initialized && target.kind === 'manuscript';
  setHidden(el.writeActions, !canWrite);
  if (!canWrite) {
    return;
  }

  const no = pipe?.no ?? matchedPlot?.no ?? store.session.targetNo ?? 1;
  const wordCount = pipe?.chapter.words ?? matchedPlot?.wordCount ?? 0;
  const written = wordCount > 0;
  const locked = store.busy || !hasWorkspace();
  const callHint = describeCalls(ONE_CALL);

  if (!written) {
    const btn = mk('button', 'primary write-action-btn', `写第 ${no} 章`);
    btn.dataset.writeMode = 'write';
    btn.title = `照本章细纲与设定单次流式写正文。${callHint}`;
    btn.disabled = locked;
    btn.addEventListener('click', () => runWrite('write'));
    el.writeActions.appendChild(btn);
  } else {
    const cont = mk('button', 'primary write-action-btn', '接着写');
    cont.dataset.writeMode = 'continue';
    cont.title = `从本章已有正文末尾往下写，写入时追加到末尾。${callHint}`;
    cont.disabled = locked;
    cont.addEventListener('click', () => runWrite('continue'));

    const rewrite = mk('button', 'chip-btn write-action-btn', '重写（隔离旧稿）');
    rewrite.dataset.writeMode = 'rewrite';
    rewrite.title = `不喂入旧正文，照本章细纲全新起草；写入前先对比。${callHint}`;
    rewrite.disabled = locked;
    rewrite.addEventListener('click', () => runWrite('rewrite'));

    el.writeActions.append(cont, rewrite);
  }
}

export function renderChips(): void {
  el.chips.innerHTML = '';
  for (const att of store.attachments) {
    const chip = mk('span', 'chip');

    const label = mk('span', 'chip-label', att.label);
    label.title = att.relPath || att.label;
    chip.appendChild(label);

    const x = mk('button', 'chip-x', '×');
    x.title = '移除';
    x.addEventListener('click', () => {
      store.attachments = store.attachments.filter((a) => a.id !== att.id);
      renderChips();
    });
    chip.appendChild(x);

    el.chips.appendChild(chip);
  }
}

// ---------------------------------------------------------------- 发送

function send(): void {
  if (store.busy || !hasWorkspace()) {
    return;
  }
  const p = payload();
  if (!p.text.trim()) {
    toast('自由讨论需要先说点什么。', true);
    el.input.focus();
    return;
  }
  setBusy(true);
  vscode.postMessage({ type: 'send', payload: p });
  el.input.value = '';
  store.attachments = [];
  renderChips();
  persistDraft();
  scrollToBottom(true);
}

/** 执行单章正文生成（写第 N 章 / 接着写 / 重写（隔离旧稿）），输入框内容会作为本章指导附带发送。 */
export function runWrite(writeMode: WriteMode): void {
  if (store.busy || !hasWorkspace() || store.session.target.kind !== 'manuscript') {
    return;
  }
  setBusy(true);
  vscode.postMessage({
    type: 'send',
    payload: {
      ...payload(),
      mode: 'write',
      writeMode,
    },
  });
  el.input.value = '';
  store.attachments = [];
  renderChips();
  persistDraft();
  scrollToBottom(true);
}

/** 下拉框的值是字符串；认不出一律当「不思考」，与后端的容错读取同规矩。 */
function asDepth(value: string): ThinkingDepth {
  return isThinkingDepth(value) ? value : DEFAULT_THINKING_DEPTH;
}

export function installComposer(): void {
  el.sendBtn.addEventListener('click', send);
  el.stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
  el.atBtn.addEventListener('click', () => vscode.postMessage({ type: 'pickAttachment' }));
  // 内置编辑器（独立版）里选着字就直接带上：宿主取不到网页里的选区，只会弹粘贴框。没选中、或者没有内置编辑器（插件）
  // 时照旧交给宿主——插件读 VS Code 编辑器的选区，独立版弹粘贴框。
  el.selBtn.addEventListener('click', () => {
    const selection = querySelection();
    vscode.postMessage(selection ? { type: 'addSelection', selection } : { type: 'addSelection' });
  });
  el.newSessionBtn.addEventListener('click', () => {
    if (store.busy || !hasWorkspace()) {
      return;
    }
    vscode.postMessage({ type: 'newSession' });
  });
  el.renamePlotBtn.addEventListener('click', () => {
    const relPath = plotOfTarget(store.session.target);
    if (!relPath || store.busy || !hasWorkspace()) {
      return;
    }
    vscode.postMessage({ type: 'fileAction', action: 'rename', relPath });
  });

  el.input.addEventListener('input', () => {
    persistDraft();
  });
  el.targetSelect?.addEventListener('change', () => {
    const relPath = el.targetSelect!.selectedOptions[0]?.dataset.rel;
    if (relPath) {
      vscode.postMessage({ type: 'selectPlot', plotRelPath: relPath });
      return;
    }
    vscode.postMessage({ type: 'setTarget', target: { kind: 'book' } });
  });
  el.modelSelect.addEventListener('change', () =>
    vscode.postMessage({ type: 'selectModel', ref: el.modelSelect.value })
  );
  // 思考深度落在会话上（后端当场落盘），所以这里只发意图、不改本地状态——
  // 值由回来的那条 session 消息回填（前端无状态那条基本盘）。
  el.thinkSelect.addEventListener('change', () =>
    vscode.postMessage({ type: 'setThinking', depth: asDepth(el.thinkSelect.value) })
  );

  el.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
      return;
    }
    // 输入 @ 直接打开引用选择器，跟 Cursor 一致。
    if (e.key === '@') {
      e.preventDefault();
      vscode.postMessage({ type: 'pickAttachment' });
    }
  });
}
