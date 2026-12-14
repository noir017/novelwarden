/**
 * 对话页头上那一行上下文（独立版工作台 2026-12-14 P2，`PaneOptions.followEditor`）：对话讨论的是哪一章。
 *
 * - **跟随编辑器**（缺省）：编辑区当前那份文件是某一章的正文、细纲或草稿，就讨论那一章；是角色卡、设定这类文件（或设置标签），
 *   显示它的名字、讨论全书。编辑区那一章变了，前端替作者发 `selectPlot` / `setTarget`，带 `follow`——后端只换会话的目标，
 *   不切页签、不替作者打开收起的对话栏。
 * - **固定在某一章 / 全书讨论**：点开这一行挑，之后不再跟着编辑区走（发的是同一条消息）。
 *
 * **会话的 `target` 仍是唯一真相**：这一行画的是它，跟随只是替作者说那一句。生成跑着的时候不换（那一轮攥着目标），跑完再对一次。
 * 打开一段旧对话不替它改目标；新开的空对话照跟随的那一章来。跟不跟随按浏览器记（localStorage），不进会话。
 * 插件形态没有这一行（`#chatCtxBtn` 不在），照旧是输入框旁的下拉。
 */
import { maybeById } from '../dom';
import type { EditorActive } from '../globals';
import type { ChapterIndexEntry, CreationTarget } from '../protocol';
import { onMessage } from '../vscodeApi';
import { showDropAt } from './menubar';
import type { MenuEntry } from './menubar';
import { el } from './refs';
import { hasWorkspace, store, vscode } from './store';

const FOLLOW_KEY = 'novelwarden.chatFollow';

let button: HTMLElement | null = null;
let modeEl: HTMLElement | null = null;
let follow = true;
let active: EditorActive = { path: null };
let chapters: ChapterIndexEntry[] = [];
/** 刚替作者发出去、会话还没回来的那个目标（免得回音到之前又发一遍）。 */
let pending = '';
let lastSession = '';

function readFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_KEY) !== 'false';
  } catch {
    return true;
  }
}

function setFollow(on: boolean): void {
  follow = on;
  try {
    localStorage.setItem(FOLLOW_KEY, String(on));
  } catch {
    /* 记不进去就只在这一次生效 */
  }
}

function keyOf(target: CreationTarget): string {
  return target.kind === 'manuscript' ? `manuscript:${target.plotRelPath}` : 'book';
}

/** 这个路径是哪一章（正文、细纲，或草稿该在的位置）。 */
function chapterOfPath(path: string | null): ChapterIndexEntry | undefined {
  if (!path) {
    return undefined;
  }
  return chapters.find((c) => (c.chapterPath && c.chapterPath === path) || (c.plotExists && c.plotPath === path) || (!!c.draftPath && c.draftPath === path));
}

/** 会话的目标指的是哪一章（细纲路径、主路径或正文路径都认）。 */
function chapterOfTarget(target: CreationTarget): ChapterIndexEntry | undefined {
  if (target.kind !== 'manuscript') {
    return undefined;
  }
  const rel = target.plotRelPath;
  return chapters.find((c) => c.plotPath === rel || c.relPath === rel || (!!c.chapterPath && c.chapterPath === rel));
}

function sameChapter(target: CreationTarget, entry: ChapterIndexEntry): boolean {
  return chapterOfTarget(target) === entry;
}

/** 跟随时该讨论什么：编辑区开着某一章就是那一章，开着别的就是全书；什么都没开着不动。 */
function wanted(): { target: CreationTarget; entry?: ChapterIndexEntry } | undefined {
  if (!active.path && !active.label) {
    return undefined;
  }
  const entry = chapterOfPath(active.path);
  return entry ? { target: { kind: 'manuscript', plotRelPath: entry.plotPath }, entry } : { target: { kind: 'book' } };
}

function canChange(): boolean {
  return hasWorkspace() && !!store.state?.initialized && !store.busy;
}

/** 替作者发那一句（会话的目标已经是它就不发）。 */
function send(target: CreationTarget, entry?: ChapterIndexEntry): void {
  const current = store.session.target;
  if (entry ? sameChapter(current, entry) : current.kind === target.kind && keyOf(current) === keyOf(target)) {
    pending = '';
    return;
  }
  const key = keyOf(target);
  if (key === pending) {
    return;
  }
  pending = key;
  if (target.kind === 'manuscript') {
    vscode.postMessage({ type: 'selectPlot', plotRelPath: entry?.relPath ?? target.plotRelPath, follow: true });
  } else {
    vscode.postMessage({ type: 'setTarget', target: { kind: 'book' }, follow: true });
  }
}

function sync(): void {
  if (!follow || !canChange()) {
    return;
  }
  const want = wanted();
  if (want) {
    send(want.target, want.entry);
  }
}

/** 画那一行。`composer.ts` 的 `renderChatBar` 末尾也调它（那里先把面包屑写成插件的说法）。 */
export function renderChatContext(): void {
  if (!button) {
    return;
  }
  const target = store.session.target;
  const entry = chapterOfTarget(target);
  let label: string;
  if (target.kind === 'manuscript') {
    label = entry?.label ?? store.state?.plots.find((p) => p.relPath === target.plotRelPath)?.label ?? '这一章';
  } else {
    // 跟着一个不是章节的标签（角色卡、设定……）：写它的名字，讨论的是全书。
    label = follow && active.label && !chapterOfPath(active.path) ? active.label : '全书';
  }
  el.chatCrumb.textContent = label;
  if (modeEl) {
    modeEl.textContent = follow ? '跟随编辑器' : target.kind === 'manuscript' ? '已固定' : '全书讨论';
  }
  button.classList.toggle('is-follow', follow);
  button.title = follow
    ? '跟随编辑器：编辑区换到哪一章，对话就讨论哪一章。点开可以固定在某一章，或改成全书讨论'
    : '对话讨论的是哪一章：点开可以改回跟随编辑器';
}

function menuEntries(): MenuEntry[] {
  const target = store.session.target;
  const locked = !canChange();
  const why = store.busy ? '正在生成，写完再换' : undefined;
  const current = chapterOfTarget(target);
  const pinCurrent: MenuEntry[] =
    follow && current
      ? [{ label: `固定在${current.label}`, detail: '不再跟着编辑区走，一直讨论这一章', run: () => (setFollow(false), renderChatContext()) }]
      : [];
  return [
    {
      label: '跟随编辑器',
      checked: follow,
      disabled: locked && !follow,
      detail: why ?? '编辑区换到哪一章，对话就讨论哪一章；开着角色卡、设定这类文件时讨论全书',
      run: () => {
        setFollow(true);
        pending = '';
        sync();
        renderChatContext();
      },
    },
    ...pinCurrent,
    {
      label: '固定在…',
      disabled: locked || chapters.length === 0,
      detail: why,
      submenu: [...chapters].reverse().map((c) => ({
        label: c.label,
        checked: !follow && !!current && current === c,
        run: () => {
          setFollow(false);
          pending = '';
          send({ kind: 'manuscript', plotRelPath: c.plotPath }, c);
          renderChatContext();
        },
      })),
    },
    {
      label: '全书讨论',
      checked: !follow && target.kind === 'book',
      disabled: locked,
      detail: why ?? '讨论全书，不跟着编辑区走',
      run: () => {
        setFollow(false);
        pending = '';
        send({ kind: 'book' });
        renderChatContext();
      },
    },
    ...(current
      ? [
          { label: 'sep' },
          { label: '重命名这一章…', disabled: el.renamePlotBtn.disabled, run: () => el.renamePlotBtn.click() },
        ]
      : []),
  ];
}

export function installChatContext(): void {
  button = maybeById('chatCtxBtn');
  if (!button) {
    return;
  }
  modeEl = maybeById('chatCtxMode');
  follow = readFollow();
  const btn = button;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    showDropAt(menuEntries(), btn);
  });

  window.addEventListener('nf-editor-active', (e) => {
    active = e.detail ?? { path: null };
    sync();
    renderChatContext();
  });

  onMessage((msg) => {
    if (msg.type === 'chapterIndex') {
      chapters = Array.isArray(msg.chapters) ? msg.chapters : [];
      sync();
      renderChatContext();
    } else if (msg.type === 'busy' && !msg.value) {
      // 跑完了：跑的那一阵编辑区换过章的话，这时候补上。
      queueMicrotask(() => sync());
    } else if (msg.type === 'session') {
      const id = msg.session.id;
      const fresh = id !== lastSession && msg.session.turns.length === 0;
      lastSession = id;
      pending = '';
      // 新开的空对话照跟随的那一章来；打开一段旧对话不替它改目标。store 由 index.ts 的监听先更新，这里排到后面再看。
      if (fresh) {
        queueMicrotask(() => sync());
      }
    }
  });
  window.addEventListener('nf-workspace-reset', () => {
    chapters = [];
    pending = '';
    renderChatContext();
  });
  renderChatContext();
}
