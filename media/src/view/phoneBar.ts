/**
 * 手机（< 640px，`../narrow.ts`）的顶栏与「更多」那一页（设计稿 `?gallery=1` / `?gallery=2`）。
 *
 * - **这一页是哪一页**：章节 / 资料 / 正文 / 对话 / 更多，从 body 上的类与左侧栏露着哪一页现算（`editor-open` 是正文、`narrow-chat`
 *   是对话、`phone-more` 是更多；左侧栏是工程页的角色 / 设定 / 叙事线就是资料，文件、版本算在「更多」底下），写在
 *   `body[data-phone-page]` 上：顶栏露哪一组（`.wb-top-page[data-page]`）、底栏亮哪一颗都按它（narrow.css）。宽屏、平板上照样写，样式不认。
 * - **顶栏**：「≡」（`menubar.ts` 接，弹底部面板）+ 这一页的标题、一行小字（书名、几章几字）+ 这一页的动作：章节页搜索、新建一章；
 *   资料页搜索、新建（角色卡 / 设定）；对话页会话历史、新对话（点的就是对话栏头上那两颗）；正文页那一组归 editor.js 的标题栏。
 *   资料页下面一行「角色｜设定｜叙事线」三段。
 * - **「更多」**：分组列表——工程（文件、版本、存档点）、运行（长任务、Git 同步、日志）、其它（设置、使用说明）。状态栏在手机上
 *   不显示，长任务、Git 同步、日志那几格的状态写在行右边；长任务点开是一块底部面板，每个任务一项「停止」。
 */
import { el } from '../dom';
import { bookName, commandQuickOpen, commandStats, queryStats } from '../globals';
import { icon as iconNode } from '../icons';
import type { IconName } from '../icons';
import type { OutMessage } from '../protocol';
import { onMessage } from '../vscodeApi';
import { openCheckpoints } from './checkpoints';
import { openTrash } from './trash';
import { openExportBook } from './exportBook';
import { openWorkspaceStatus, workspaceStatusSummary } from './workspaceStatus';
import { setPanelOpen } from './layout';
import type { MenuEntry } from './menubar';
import { LIBRARY_TABS, revealSidePage, showLibrary } from './mobileNav';
import { projectAction } from './project/actions';
import { currentProjectTab, onProjectTabChange } from './project/tabs';
import type { ProjectTab } from './project/tabs';
import { openSheet } from './sheet';
import { vscode } from './store';
import { isTabActive, revealTab } from './tabs';

export type PhonePage = 'chapters' | 'library' | 'prose' | 'chat' | 'more';

/** 这一刻手机上露着的是哪一页。 */
export function phonePage(): PhonePage {
  const body = document.body.classList;
  if (body.contains('editor-open')) {
    return 'prose';
  }
  if (body.contains('narrow-chat')) {
    return 'chat';
  }
  if (body.contains('phone-more')) {
    return 'more';
  }
  if (isTabActive('project')) {
    return LIBRARY_TABS.includes(currentProjectTab()) ? 'library' : 'chapters';
  }
  return 'more';
}

let chapterSummary = '';

/** 页面上露哪一页、小字行写什么：跟上现在的样子。 */
function sync(): void {
  const page = phonePage();
  if (document.body.dataset.phonePage !== page) {
    document.body.dataset.phonePage = page;
  }
  const book = bookName();
  for (const node of document.querySelectorAll<HTMLElement>('[data-top-book]')) {
    if (node.textContent !== book) {
      node.textContent = book;
    }
  }
  const chapters = document.getElementById('wbTopChaptersSub');
  if (chapters) {
    const text = [book, chapterSummary].filter(Boolean).join(' · ');
    if (chapters.textContent !== text) {
      chapters.textContent = text;
    }
  }
  const tab = currentProjectTab();
  for (const seg of document.querySelectorAll<HTMLElement>('[data-library-tab]')) {
    const on = seg.dataset.libraryTab === tab;
    seg.classList.toggle('active', on);
    seg.setAttribute('aria-selected', String(on));
  }
  // 叙事线没有「新建」（线是同步时认出来的）。
  const newLib = document.querySelector<HTMLElement>('[data-top-action="newLibrary"]');
  if (newLib) {
    newLib.hidden = tab === 'threads';
    newLib.title = tab === 'lore' ? '新建一条设定' : '新建一张角色卡';
    newLib.setAttribute('aria-label', newLib.title);
  }
  // 对话页顶栏的会话历史、新对话：Agent 那一页有它自己头上的那几颗。
  const agent = isTabActive('agent');
  for (const action of ['sessions', 'newSession']) {
    const btn = document.querySelector<HTMLElement>(`[data-top-action="${action}"]`);
    if (btn) {
      btn.hidden = agent;
    }
  }
  if (page === 'more') {
    renderMore();
  }
}

/** 点了对话栏头上的那一颗（它的监听会 stopPropagation，这一下也别冒到 document 上把刚开的下拉收掉）。 */
function clickThrough(id: string): void {
  document.getElementById(id)?.click();
}

function onTopAction(action: string): void {
  switch (action) {
    case 'palette':
      commandQuickOpen('open');
      return;
    case 'newChapter':
      vscode.postMessage({ type: 'projectAction', action: 'newChapter', open: true });
      return;
    case 'newLibrary':
      projectAction(currentProjectTab() === 'lore' ? 'newLore' : 'newCharacter');
      return;
    case 'sessions':
      clickThrough('wbSessionBtn');
      return;
    case 'newSession':
      clickThrough('newSessionBtn');
      return;
  }
}

// ---------------------------------------------------------------- 「更多」那一页

interface MoreRow {
  icon: IconName;
  label: string;
  /** 右边那一格淡色的字（长任务进行到哪、Git 同步的状态）。不给就画 ›。 */
  detail?: string;
  /** 右边那一格是要紧的（日志里有没看过的错误）。 */
  alert?: boolean;
  run: () => void;
}

/** 长任务那一行：有几个在跑、第一个跑到哪；一个都没有就说没有。 */
function tasksSummary(): { text: string; tasks: HTMLElement[] } {
  const tasks = [...document.querySelectorAll<HTMLElement>('#taskList .task')];
  if (tasks.length === 0) {
    return { text: '没有', tasks };
  }
  const first = tasks[0];
  const title = first.querySelector('.task-title')?.textContent ?? '';
  const counter = first.querySelector('.task-counter')?.textContent ?? '';
  const head = [title, counter].filter(Boolean).join(' ');
  return { text: tasks.length > 1 ? `${head} 等 ${tasks.length} 个` : head, tasks };
}

/** 长任务的底部面板：每个任务一项，名字下面写它说到哪了，点了就是点它那颗「停止」。 */
function showTasks(tasks: HTMLElement[]): void {
  const entries: MenuEntry[] = tasks.map((task) => {
    const title = task.querySelector('.task-title')?.textContent ?? '';
    const msg = task.querySelector('.task-msg')?.textContent ?? '';
    const counter = task.querySelector('.task-counter')?.textContent ?? '';
    const stop = [...task.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '停止');
    return {
      label: `停止：${title}`,
      note: counter || undefined,
      detail: msg || undefined,
      disabled: !stop,
      run: () => stop?.click(),
    };
  });
  openSheet({ title: '长任务', entries: () => (entries.length > 0 ? entries : [{ label: '没有在跑的长任务', disabled: true }]) });
}

function moreGroups(): { title: string; rows: MoreRow[] }[] {
  const git = document.getElementById('wbGitSync');
  const gitOn = !!git && !git.classList.contains('hidden');
  const unseen = !!document.getElementById('logsErrorDot') && !document.getElementById('logsErrorDot')!.classList.contains('hidden');
  const running = tasksSummary();
  const wsStatus = workspaceStatusSummary();
  return [
    {
      title: '工程',
      rows: [
        { icon: 'folder', label: '文件', run: () => revealSidePage('files') },
        { icon: 'history', label: '版本', run: () => revealSidePage('versions') },
        { icon: 'flag', label: '存档点', run: () => openCheckpoints() },
        { icon: 'trash', label: '回收站', run: () => openTrash() },
        { icon: 'doc', label: '导出 TXT', run: () => openExportBook({ kind: 'all' }) },
        ...(queryStats().available ? [{ icon: 'chart' as const, label: '写作统计', run: () => commandStats('openOverview') }] : []),
      ],
    },
    {
      title: '运行',
      rows: [
        {
          icon: 'sync',
          label: '工程与连接',
          detail: wsStatus.text,
          ...(wsStatus.alert ? { alert: true } : {}),
          run: () => openWorkspaceStatus(),
        },
        { icon: 'sync', label: '长任务', detail: running.text, run: () => showTasks(running.tasks) },
        // 点的就是状态栏上那一格（它藏着照样能点）：打开设置标签「通用」，Git 自动同步在那儿开关。
        { icon: 'sync', label: 'Git 同步', detail: gitOn ? git!.textContent?.replace(/^⎇\s*/u, '') ?? '' : '没开', run: () => git?.click() },
        {
          icon: 'log',
          label: '日志',
          ...(unseen ? { detail: '有新的错误', alert: true } : {}),
          run: () => {
            revealTab('logs');
            setPanelOpen(true);
          },
        },
      ],
    },
    {
      title: '其它',
      rows: [
        { icon: 'gear', label: '设置', run: () => revealTab('settings') },
        { icon: 'doc', label: '使用说明', run: () => vscode.postMessage({ type: 'openReadme' }) },
      ],
    },
  ];
}

/** 上一次画的样子（一模一样就不重画：长任务每秒刷计时，这一页跟着它的 DOM 变化重算）。 */
let lastMore = '';

function renderMore(): void {
  const page = document.getElementById('wbMorePage');
  if (!page) {
    return;
  }
  const groups = moreGroups();
  const sig = JSON.stringify(groups.map((g) => g.rows.map((r) => [r.label, r.detail ?? '', !!r.alert])));
  if (sig === lastMore && page.childElementCount > 0) {
    return;
  }
  lastMore = sig;
  page.replaceChildren();
  for (const group of groups) {
    page.appendChild(el('div', 'wb-more-group', group.title));
    for (const r of group.rows) {
      const row = el('button', 'wb-more-row');
      row.type = 'button';
      const icon = el('span', 'wb-more-icon');
      icon.appendChild(iconNode(r.icon));
      row.append(icon, el('span', 'wb-more-label', r.label));
      if (r.detail !== undefined) {
        row.appendChild(el('span', `wb-more-detail${r.alert ? ' alert' : ''}`, r.detail));
      } else {
        row.appendChild(el('span', 'wb-more-chev', '›'));
      }
      // 这一下别冒到 document 上：那儿「点外面就收」的监听会把刚弹出来的底部面板（长任务）当场收掉。
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        r.run();
      });
      page.appendChild(row);
    }
  }
}

// ---------------------------------------------------------------- 装

export function installPhoneBar(): void {
  const head = document.getElementById('wbPhoneHead');
  if (!head) {
    return;
  }
  head.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const action = target?.closest<HTMLElement>('[data-top-action]')?.dataset.topAction;
    if (action) {
      e.stopPropagation();
      onTopAction(action);
      return;
    }
    const seg = target?.closest<HTMLElement>('[data-library-tab]')?.dataset.libraryTab as ProjectTab | undefined;
    if (seg) {
      showLibrary(seg);
    }
  });

  let scheduled = false;
  const schedule = () => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      sync();
    });
  };
  new MutationObserver(schedule).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // 左侧栏、对话栏里换了一页（工程 → 文件、对话 → Agent），状态栏那几格（长任务、Git、日志的红点）变了。
  for (const pane of document.querySelectorAll('#wbSide > .pane, #wbChat > .pane')) {
    new MutationObserver(schedule).observe(pane, { attributes: true, attributeFilter: ['class'] });
  }
  for (const id of ['taskList', 'wbGitSync', 'logsErrorDot', 'wbTitleText', 'wbEnvStatus']) {
    const node = document.getElementById(id);
    if (node) {
      new MutationObserver(schedule).observe(node, { attributes: true, childList: true, subtree: true, characterData: true });
    }
  }
  window.addEventListener('nf-connection-status', schedule);
  window.addEventListener('nf-save-state-change', schedule);
  onProjectTabChange(schedule);
  onMessage((msg: OutMessage) => {
    if (msg.type === 'chapterIndex') {
      const words = msg.chapters.reduce((sum, c) => sum + (c.wordCount || 0), 0);
      chapterSummary = msg.chapters.length > 0 ? `${msg.chapters.length} 章 · ${words.toLocaleString('zh-CN')} 字` : '';
      schedule();
    }
  });
  sync();
}
