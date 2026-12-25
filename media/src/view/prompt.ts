/**
 * 独立版的弹窗（仅独立版）。
 *
 * 插件形态里 `host.input/confirm/pick` 走 VS Code 原生的 QuickPick / InputBox；
 * 浏览器里没有那些，后端改推一条 `prompt`，由这里变成一个 modal，
 * 用户提交后回 `promptResult`。
 *
 * 复用 providerModal 的遮罩层，body 换成临时内容，共用一层省一套样式。后端一次只推一个（`promptHub.ts` 排队），
 * 所以这里同时只有一个开着：又来一个新的，说明开着的那个已经有了结果。
 */
import { el as mk, setHidden } from '../dom';
import type { CallChoice, OutMessage } from '../protocol';
import { primaryBtn, secondaryBtn } from './buttons';
import { buildCallPicker } from './callFields';
import { openHostFilePicker } from './folderPicker';
import { renderMerge } from './merge';
import { el } from './refs';
import { vscode } from './store';

type PromptMessage = Extract<OutMessage, { type: 'prompt' }>;

/** 给后端的回答：确认框带下拉框时另有 `choice`；取消是 undefined。 */
export type PromptReply = (value?: string, choice?: CallChoice) => void;

/** 开着的那个弹窗：号，以及不回话地收起它。 */
let active: { requestId: string; dismiss?: () => void } | undefined;
/** 开着的是这里画的小弹窗时，它的「取消」。遮罩上的 ×、Esc 都走它；不是这里开的就是 undefined。 */
let cancelActive: (() => void) | undefined;

export function renderPrompt(msg: PromptMessage): void {
  // 重连时没答的那个会再推一遍：已经开着的不重画，填了一半的字还在。
  if (active?.requestId === msg.requestId) {
    return;
  }
  active?.dismiss?.();
  const mine: typeof active = { requestId: msg.requestId };
  active = mine;
  mine.dismiss = draw(msg, (value, choice) => {
    if (active !== mine) {
      return;
    }
    active = undefined;
    vscode.postMessage({ type: 'promptResult', requestId: msg.requestId, value, ...(choice ? { choice } : {}) });
  });
}

/** 画出来，返回「不回话地收起」。 */
function draw(msg: PromptMessage, answer: PromptReply): () => void {
  // 覆盖审阅（五期 W11）有它自己的一整块：两个版本并排、逐段挑，塞不进这个小弹窗。
  if (msg.kind === 'merge') {
    return renderMerge(msg, answer);
  }
  // 选本机文件：要逐层翻目录，用的是「打开文件夹」那个选择器，不是这个小弹窗。
  if (msg.kind === 'file') {
    return openHostFilePicker(msg.title, msg.value ?? '', msg.options ?? [], answer);
  }
  const body = el.providerModalBody;
  el.providerModalTitle.textContent = msg.title;
  body.innerHTML = '';

  const close = () => {
    cancelActive = undefined;
    setHidden(el.providerModal, true);
    body.innerHTML = '';
  };
  const reply: PromptReply = (value, choice) => {
    if (cancelActive !== cancel) {
      return;
    }
    close();
    answer(value, choice);
  };
  // 与「取消」按钮同一个回答：undefined。
  const cancel = () => reply(undefined);
  cancelActive = cancel;

  if (msg.message) {
    body.appendChild(mk('p', 'hint', msg.message));
  }

  if (msg.kind === 'confirm') {
    // 补充说明（Host.confirm 的 detail）：要调几次、看哪几章、会覆盖什么——作者点按钮前要看得见。
    for (const line of (msg.value ?? '').split('\n').filter((l) => l.trim())) {
      body.appendChild(mk('p', 'hint prompt-detail', line));
    }
    // 调模型之前的那一问（Host.confirmCall）：按钮上面多两个下拉框，回答带上作者的选择。
    const picker = msg.call ? buildCallPicker(msg.call) : undefined;
    if (picker) {
      body.appendChild(picker.element);
    }
    // 一个 action 一颗按钮（第一颗是主按钮），回的是按钮上的字。
    const actions = msg.actions?.length ? msg.actions : ['确定'];
    body.appendChild(
      actionRow(
        ...actions.map((a, i) => (i === 0 ? primaryBtn : secondaryBtn)(a, () => reply(a, picker?.choice()))),
        secondaryBtn('取消', cancel)
      )
    );
  } else if (msg.kind === 'pick') {
    body.appendChild(buildPickList(msg.options ?? [], reply));
    body.appendChild(actionRow(secondaryBtn('取消', () => reply(undefined))));
  } else {
    const input = buildInput(msg, reply);
    body.appendChild(input);
    body.appendChild(
      actionRow(primaryBtn('确定', () => reply(input.value)), secondaryBtn('取消', () => reply(undefined)))
    );
    input.focus();
  }

  // 命令面板开得出「存档点」这些借同一层遮罩的面板：被它们换掉了就按取消回话，不然后端一直等，之后的弹窗全排在它后头。
  const content = body.lastElementChild;
  const watch = new MutationObserver(() => {
    if (content?.isConnected) {
      return;
    }
    watch.disconnect();
    if (cancelActive === cancel) {
      cancelActive = undefined;
      answer(undefined);
    }
  });
  watch.observe(body, { childList: true });

  setHidden(el.providerModal, false);
  return close;
}

/**
 * 遮罩上的 ×、Esc（点空白不关）：弹窗是这里开的才由这里关，并且照「取消」回后端——
 * 只把遮罩藏起来的话，后端那一头的 confirm / pick 会一直等着。服务商弹窗与表单各有自己的一套。
 */
export function installPrompt(): void {
  el.providerModalClose.addEventListener('click', () => cancelActive?.());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      cancelActive?.();
    }
  });
}

function buildPickList(options: string[], reply: (value?: string) => void): HTMLElement {
  const list = mk('div', 'picklist');
  for (const opt of options) {
    const btn = mk('button', 'pick-item', opt);
    btn.addEventListener('click', () => reply(opt));
    list.appendChild(btn);
  }
  return list;
}

function buildInput(
  msg: PromptMessage,
  reply: (value?: string) => void
): HTMLInputElement | HTMLTextAreaElement {
  const input = msg.multiline ? mk('textarea') : mk('input');
  if (input instanceof HTMLTextAreaElement) {
    input.rows = 6;
  } else if (msg.password) {
    input.type = 'password';
  }
  input.placeholder = msg.placeholder ?? '';
  input.value = msg.value ?? '';
  input.style.width = '100%';

  // 挂在 HTMLElement 上而不是那个联合类型：两种元素的 keydown 事件映射
  // 各是各的，联合之后 TS 只认得回最宽的 Event。
  (input as HTMLElement).addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    // 多行输入里 Enter 是换行，不能拿去提交。
    if (key === 'Enter' && !msg.multiline) {
      e.preventDefault();
      reply(input.value);
    }
    if (key === 'Escape') {
      reply(undefined);
    }
  });
  return input;
}

function actionRow(...buttons: HTMLElement[]): HTMLElement {
  const row = mk('div', 'actions');
  row.append(...buttons);
  return row;
}
