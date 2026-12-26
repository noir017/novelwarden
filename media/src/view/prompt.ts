/**
 * 独立版的弹窗（仅独立版）。
 *
 * 插件形态里 `host.input/confirm/pick` 走 VS Code 原生的 QuickPick / InputBox；
 * 浏览器里没有那些，后端改推一条 `prompt`，由这里变成一个 modal，
 * 用户提交后回 `promptResult`。
 *
 * 复用 providerModal 的遮罩层，body 换成临时内容，共用一层省一套样式。后端一次只推一个（`promptHub.ts` 排队），
 * 所以这里同时只有一个开着：又来一个新的，说明开着的那个已经有了结果。
 *
 * 合并视图里手改的字在浏览器里留着底（`mergeBackup.ts`），这里管它什么时候拿出来：
 *
 * - 那一问还在等（一分钟内刷新、重连，后端会重推）：照底填回去接着改；点过「写入」而回答没送到的，直接再发一遍。
 * - 已经没在等了（`promptSync` 说的不是它）：开着的改成「存成草稿」；没开着的（刷新过、被后面的弹窗顶掉了）等手上没有别的弹窗时
 *   重新打开。存成草稿由后端另建一份文件，原来的文件不碰——那里可能已经有别人新写的。
 * - 「放回编辑器」的（带 `owner`）只有发起的那一页收得到结果：别的窗口里打开就只能存成草稿；发起的那一页收到后端的回执还不算，
 *   真放回编辑区了（`nf-merge-landed`）才清底——放回去的那一条可能跟着断掉的线一起没了。
 */
import { el as mk, setHidden } from '../dom';
import type { CallChoice, OutMessage } from '../protocol';
import { primaryBtn, secondaryBtn } from './buttons';
import { buildCallPicker } from './callFields';
import { openHostFilePicker } from './folderPicker';
import { flushMerge, renderMerge } from './merge';
import { mergeOwnerPrefix } from '../globals';
import { dropMerge, findMerge, saveMerge, unsettledMerges } from './mergeBackup';
import type { MergeBackup } from './mergeBackup';
import { el } from './refs';
import { vscode } from './store';

type PromptMessage = Extract<OutMessage, { type: 'prompt' }>;

/** 给后端的回答：确认框带下拉框时另有 `choice`；取消是 undefined。 */
export type PromptReply = (value?: string, choice?: CallChoice) => void;

/** 开着的那个弹窗：号、不回话地收起它；合并视图另有「已经失效」那一套。 */
interface Active {
  requestId: string;
  /** 后端已经不等它了，或者写不回原来的地方：只能存成草稿。 */
  expired: boolean;
  dismiss?: () => void;
  expire?: () => void;
}
let active: Active | undefined;
/** 后端此刻在等的那一问。 */
let waiting: string | undefined;
/** 这一页上已经答过的：别的标签页给同一问留的底不再拿出来。 */
const answered = new Set<string>();
/** 开着的是这里画的小弹窗时，它的「取消」。遮罩上的 ×、Esc 都走它；不是这里开的就是 undefined。 */
let cancelActive: (() => void) | undefined;

const send = (requestId: string, value?: string, choice?: CallChoice): void =>
  vscode.postMessage({ type: 'promptResult', requestId, value, ...(choice ? { choice } : {}) });

export function renderPrompt(msg: PromptMessage): void {
  waiting = msg.requestId;
  // 重连时没答的那个会再推一遍：已经开着的不重画，填了一半的字还在。
  if (active?.requestId === msg.requestId) {
    return;
  }
  active?.dismiss?.();
  active = undefined;
  const saved = msg.kind === 'merge' ? findMerge((b) => b.prompt.requestId === msg.requestId) : undefined;
  if (saved?.answer !== undefined) {
    waiting = undefined;
    answered.add(msg.requestId);
    send(msg.requestId, saved.answer);
    recoverMerge();
    return;
  }
  // 「放回编辑器」的结果只交给发起的那一页：不是这一页发起的，或这份底是重开之前那一页留的，都放不回去，存成草稿。
  const elsewhere = msg.owner !== undefined && !msg.owner.startsWith(mergeOwnerPrefix());
  show(msg, saved, elsewhere || (!!saved?.from && !!msg.applyLabel));
}

function show(msg: PromptMessage, saved?: MergeBackup, expired = false): void {
  const mine: Active = { requestId: msg.requestId, expired };
  active = mine;
  const answer: PromptReply = (value, choice) => {
    if (active !== mine) {
      return;
    }
    active = undefined;
    answered.add(mine.requestId);
    const live = waiting === mine.requestId;
    if (live) {
      waiting = undefined;
    }
    if (mine.expired && live) {
      // 那一问还等着：先放它走，后面那条才会当成没人在等的，存成草稿。
      send(mine.requestId);
    }
    if (!mine.expired || value !== undefined) {
      send((mine.expired && msg.owner) || mine.requestId, value, choice);
    }
    recoverMerge();
  };
  // 覆盖审阅（五期 W11）有它自己的一整块：两个版本并排、逐段挑，塞不进这个小弹窗。
  if (msg.kind === 'merge') {
    const view = renderMerge(msg, answer, saved, expired);
    mine.dismiss = view.dismiss;
    mine.expire = () => {
      mine.expired = true;
      view.expire();
    };
    return;
  }
  mine.dismiss = draw(msg, answer);
}

/** 手上没有弹窗时，把留着底、已经没人在等的合并视图重新打开（一次一个）。 */
function recoverMerge(): void {
  if (active) {
    return;
  }
  const left = findMerge((b) => b.answer === undefined && b.prompt.requestId !== waiting && !answered.has(b.prompt.requestId));
  if (left) {
    show(left.prompt, left, true);
  }
}

/** 连上来之后后端说此刻在等哪一问（没有是 undefined）：不是它的都失效了。 */
export function syncPrompts(requestId: string | undefined): void {
  waiting = requestId;
  if (active && active.requestId !== waiting) {
    active.expire?.();
  }
  for (const b of unsettledMerges()) {
    if (b.prompt.requestId !== waiting) {
      // 要放回编辑区的还留着底，就是没放回去：换成发起那次的号，后端认作没人在等的，存成草稿（弹窗那个号会被当成重发的）。
      send(b.prompt.owner ?? b.prompt.requestId, b.answer);
    }
  }
  recoverMerge();
}

/** 后端收到了一条回答：留着的底可以清了；没处放的接着留，重新打开给他看。 */
export function settlePrompt(requestId: string, lost: boolean): void {
  const sent = findMerge((b) => (b.prompt.requestId === requestId || b.prompt.owner === requestId) && b.answer !== undefined);
  if (!sent) {
    return;
  }
  if (!lost) {
    // 「放回编辑器」的：弹窗那个号的回执只是说收到了，存成草稿的那条（用发起那次的号）才算有着落。
    if (sent.prompt.owner === undefined || sent.prompt.owner === requestId) {
      dropMerge(sent.prompt.requestId, sent.from);
    }
    return;
  }
  const { answer: _answer, ...rest } = sent;
  saveMerge(rest);
  answered.delete(sent.prompt.requestId);
  waiting = waiting === requestId ? undefined : waiting;
  recoverMerge();
}

/** 画出来，返回「不回话地收起」。 */
function draw(msg: PromptMessage, answer: PromptReply): () => void {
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
  window.addEventListener('pagehide', flushMerge);
  window.addEventListener('nf-merge-landed', (e) => {
    const landed = findMerge((b) => b.prompt.owner === e.detail.owner && b.answer !== undefined);
    if (landed) {
      dropMerge(landed.prompt.requestId, landed.from);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushMerge();
    }
  });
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
