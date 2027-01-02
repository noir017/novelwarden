/**
 * 独立版的「文件 / 编辑 / 视图 / 帮助」：活动栏顶上那颗「≡」（`#wbMenubar` 里，没有它就直接 return——插件）。
 * 「≡」先列这四个与「命令面板…」「转到…」「全书查找替换…」「最近打开的书」：鼠标移到四个之一在旁边展开它的整份菜单（宽屏），
 * 点一下是把下拉换成它的、仍贴着「≡」（手指没有悬停，贴边的级联会盖住手指）。「最近打开的书」与状态栏左端的书名（`#wbTitle`）
 * 点开的是同一份「最近打开 / 换书」：开着「新窗口中打开项目」时点一本是在新窗口里开，多开几本书不必再进「打开文件夹…」。
 * 手机上（`../narrow.ts`）「≡」在顶栏（`#wbTopMenuBtn`），这几份菜单与别处借这套引擎弹的下拉都换成底部面板（`sheet.ts`），
 * 「≡」那一层另加「主题」一项，最近打开的书不收进下一层、直接列在最后（一点开就看得到，状态栏在手机上不显示）。
 * 命令面板（`editor/quickOpen.ts`，Ctrl+K）要的命令也从这里的项现生成（`menuCommands`，经 `window.__nfMenuCommands`）。
 *
 * 不复用右键菜单引擎：缺悬停切菜单和子菜单。
 */
import { el as mk } from '../dom';
import { flattenMenu } from '../editor/commandPaletteCore';
import { matchesShortcut, shortcutLabel } from '../editor/shortcuts';
import { commandEditor, commandRecovery, queryEditor, queryRecovery } from '../globals';
import type { DropOptions, PaletteCommand } from '../globals';
import { usageMenuEntries } from './usageTrace';
import { versionsMenuEntry } from './versionsMenu';
import { openCheckpoints } from './checkpoints';
import { openTrash } from './trash';
import { openExportBook } from './exportBook';
import { openWorkspaceStatus } from './workspaceStatus';
import { commandPaletteMenuEntry, quickOpenMenuEntry } from './quickOpenMenu';
import { bookFindMenuEntry } from './bookFindMenu';
import { annotationsMenuEntries } from './annotationsMenu';
import {
  closeFolder,
  hideAbout,
  hideWelcome,
  openRecent,
  requestImportBook,
  requestNewProject,
  requestOpenFile,
  requestOpenFolder,
  showAbout,
  showWelcome,
} from './welcome';
import { hasWorkspace, store, vscode } from './store';
import { phoneScreen } from '../narrow';
import { placeNear, visibleArea } from './menuPlace';
import type { Placement } from './menuPlace';
import { closeSheet, openSheet } from './sheet';
import type { SheetHooks, SheetLevel } from './sheet';
import { lastPointerWasTouch, touchDevice, trackPointer } from '../touch';
import { formatMenuEntries, paragraphMenuEntries } from './paragraphMenu';
import { shortcutsMenuEntry } from './shortcutsMenu';
import { viewMenuEntries } from './viewMenu';
import type { TitleMenuGroup } from '../globals';

type MenuAction = string;

export interface MenuEntry {
  label: string;
  action?: MenuAction;
  disabled?: boolean;
  kbd?: string;
  submenu?: SubEntry[];
  /** 可勾选的项：给了就在左边画 ✓（true）或留空（false）。 */
  checked?: boolean;
  /** 点了做什么。给了就不走 `action` 那张表（功能模块自带的项用它，不必往 `run` 里加分支）。 */
  run?: () => void;
  /** 悬停提示（置灰时说为什么）。 */
  detail?: string;
  /** 右边一格淡色的字（「3–4 次调用」）：有 `kbd` 时不画。 */
  note?: string;
  /** 名字下面一行淡色小字，一直显示（候选稿的版本：修订、字数、时间）。 */
  sub?: string;
  /** 「≡」里的文件 / 编辑 / 视图 / 帮助：在旁边展开那一份菜单（窄屏上换成它的下拉，贴着同一颗按钮）。 */
  menu?: string;
  /** 一组的小标题（「布局」），不是一项、点不了。 */
  heading?: boolean;
  /** 一组里挑一个（最近打开的书）：手机的底部面板上画 ✓、点了就收；不给的勾选项画成拨动开关、点了不收。 */
  radio?: boolean;
}

export interface SubEntry {
  label: string;
  detail?: string;
  action?: MenuAction;
  arg?: string;
  disabled?: boolean;
  checked?: boolean;
  run?: () => void;
}

let openKey: string | null = null;
let drop: HTMLElement | undefined;
/** 「≡」里移到「文件」等四项之一时，旁边展开的那一整份菜单。 */
let cascade: HTMLElement | undefined;
let subDrop: HTMLElement | undefined;
/** 开着的下拉贴着的那颗按钮（「≡」或状态栏的书名）。 */
let anchor: HTMLElement | undefined;

/** 「≡」先列的那一层。 */
const MAIN_KEY = 'main';
/** 状态栏书名的下拉：最近打开、换书。 */
const BOOK_KEY = 'book';
/** 别处借这套引擎弹的下拉（编辑器标题栏的「⋯」「▾」、对话栏的上下文行）：项由调用方给。 */
const DROP_KEY = 'drop';

/** 底部面板（手机）上每一层的标题。 */
const MENU_TITLE: Record<string, string> = { main: '菜单', book: '最近打开的书', file: '文件', edit: '编辑', view: '视图', help: '帮助' };
/** 命令面板里列哪几份菜单（「≡」那一层与书名下拉的项都在这四份里有）。 */
const COMMAND_MENUS = ['file', 'edit', 'view', 'help'] as const;

export function installMenubar(): void {
  const bar = document.getElementById('wbMenubar');
  if (!bar) {
    return;
  }
  trackPointer();
  // 编辑器（editor.js）标题栏的「⋯」「▾」借这一套引擎与这里各 *Menu.ts 的项（globals.ts 的 showDrop / menuGroup）。
  window.__nfShowDrop = showDropAt;
  window.__nfMenuGroup = titleMenuGroup;
  window.__nfMenuCommands = menuCommands;

  // 点菜单不抢焦点：「编辑」里的撤销 / 剪切 / 粘贴作用于点菜单之前光标所在的那个输入框，
  // 按钮在 mousedown 时把焦点拿走的话（Chromium 会），那几项就一律置灰、也没处可作用。
  bar.addEventListener('mousedown', keepFocus);

  bar.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.wb-menu-btn');
    if (!btn?.dataset.menu) {
      return;
    }
    e.stopPropagation();
    // 开着的下拉贴着的正是它（哪怕已经换成了「文件」那一份）：再点一下收起。
    if (openKey !== null && anchor === btn) {
      closeMenubar();
      return;
    }
    openMenu(btn.dataset.menu, btn);
  });

  // 手机顶栏的「≡」（`#wbTopMenuBtn`，phoneBar.ts 那一条顶栏里）：同一份菜单，弹成底部面板。
  const top = document.getElementById('wbTopMenuBtn');
  if (top) {
    top.addEventListener('mousedown', keepFocus);
    top.addEventListener('click', (e) => {
      e.stopPropagation();
      openMenu(MAIN_KEY, top);
    });
  }

  // 状态栏左端的书名：最近打开、换一本书。
  const book = document.getElementById('wbTitle');
  if (book instanceof HTMLButtonElement) {
    book.addEventListener('mousedown', keepFocus);
    book.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openKey === BOOK_KEY) {
        closeMenubar();
        return;
      }
      openMenu(BOOK_KEY, book);
    });
  }

  // 已经开着一个菜单时移到别的菜单按钮上就换过去。手指点别的按钮之前补发的 mouseover 不算：
  // 不然先换过去、紧接着的 click 又看见「点的正是开着的那个」就把它关了——手指想换菜单却全关掉。
  bar.addEventListener('mouseover', (e) => {
    if (!openKey || lastPointerWasTouch()) {
      return;
    }
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.wb-menu-btn');
    if (!btn?.dataset.menu || btn.dataset.menu === openKey) {
      return;
    }
    openMenu(btn.dataset.menu, btn);
  });

  document.addEventListener('click', () => closeMenubar());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenubar();
      hideWelcome();
      hideAbout();
    }
    // 键登记在 editor/shortcuts.ts（Ctrl+N 在浏览器里多半拦不住，那一条上写着）。组字中途的是输入法的。
    if (e.isComposing || e.keyCode === 229) {
      return;
    }
    if (matchesShortcut(e, 'openFolder')) {
      e.preventDefault();
      requestOpenFolder();
      closeMenubar();
    } else if (matchesShortcut(e, 'newFile')) {
      e.preventDefault();
      if (hasWorkspace()) {
        run('newFile');
      }
      closeMenubar();
    }
  });
}

function openMenu(key: string, btn: HTMLElement): void {
  closeMenubar();
  openKey = key;
  anchor = btn;
  if (phoneScreen()) {
    openSheet(sheetLevel(key), sheetHooks);
    return;
  }
  btn.classList.add('open');
  drop = buildDrop(fullEntriesOf(key));
  document.body.appendChild(drop);
  // 整个落在可视区里（窄屏上「帮助」的下拉从前伸出右边，见 menuPlace.ts）：「≡」在活动栏左上角，菜单开在它右边；
  // 书名在页底状态栏上，往上开。
  const mode = btn.closest('#wbStatus') ? 'above' : btn.closest('.tabbar') ? 'side' : 'below';
  place(drop, placeNear(btn.getBoundingClientRect(), drop.offsetWidth, drop.offsetHeight, visibleArea(), mode));
}

/** 底部面板上的一层：那份菜单的标题与项（现取）。 */
function sheetLevel(key: string): SheetLevel {
  return { title: MENU_TITLE[key] ?? '', entries: () => fullEntriesOf(key) };
}

const sheetHooks: SheetHooks = {
  menu: (key) => sheetLevel(key),
  action: (action, arg) => {
    if (action === 'recent' && arg) {
      openRecent(arg);
    } else {
      run(action);
    }
  },
  closed: () => {
    openKey = null;
    anchor = undefined;
  },
};

/**
 * 在一颗按钮底下弹一份下拉（编辑器标题栏的「⋯」「▾」、对话栏的上下文行）：与「≡」同一套引擎（子菜单、✓、右边的字），
 * 再点同一颗就收起。调用方的点击要 `stopPropagation`，不然冒到 document 上当场就收了。手机上弹成底部面板（`opts.title` 是面板的标题）。
 */
export function showDropAt(entries: MenuEntry[], btn: HTMLElement, opts: DropOptions = {}): void {
  if (openKey !== null && anchor === btn) {
    closeMenubar();
    return;
  }
  closeMenubar();
  openKey = DROP_KEY;
  anchor = btn;
  if (phoneScreen()) {
    openSheet({ title: opts.title ?? '', entries: () => entries }, sheetHooks);
    return;
  }
  btn.classList.add('open');
  drop = buildDrop(entries);
  document.body.appendChild(drop);
  place(drop, placeNear(btn.getBoundingClientRect(), drop.offsetWidth, drop.offsetHeight, visibleArea(), 'below'));
}

/** 编辑器标题栏「⋯」里归这边的那几组：同「≡」各菜单里的那几项，不另写一套。 */
function titleMenuGroup(group: TitleMenuGroup): MenuEntry[] {
  switch (group) {
    case 'annotations':
      return annotationsMenuEntries();
    case 'format':
      return formatMenuEntries();
    case 'versions':
      return [versionsMenuEntry(), checkpointsEntry()];
    case 'saveAs':
      return [saveAsEntry()];
    default:
      return [];
  }
}

/** 整本书的存档点（工程页工具栏上那颗 ⚑ 的同一个弹窗）：那颗只是个图标，这里给它一个名字。 */
function checkpointsEntry(): MenuEntry {
  return {
    label: '存档点…',
    disabled: !hasWorkspace(),
    detail: '整本书存一版、看之后改了哪几份，整本或单份退回去',
    run: () => openCheckpoints(),
  };
}

function trashEntry(): MenuEntry {
  return {
    label: '回收站…',
    disabled: !hasWorkspace(),
    detail: '按原路径和删除时间查找、预览并恢复误删文件（不提供永久删除）',
    run: () => openTrash(),
  };
}

function exportBookEntry(): MenuEntry {
  return {
    label: '导出 TXT…',
    disabled: !hasWorkspace(),
    detail: '按全书、单卷或起止章号预览并导出纯文本',
    run: () => openExportBook({ kind: 'all' }),
  };
}

function saveAsEntry(): MenuEntry {
  return { label: '另存为…', action: 'saveAs', disabled: !queryEditor().hasFile };
}

/** 一个菜单的全部项：功能模块自带的项接在后面（「编辑」里段落那一组，见 paragraphMenu.ts）。 */
function fullEntriesOf(key: string): MenuEntry[] {
  return [...entriesOf(key), ...(key === 'edit' ? paragraphMenuEntries() : [])];
}

/** 「≡」里的「文件」等四项：在旁边展开那一整份菜单（它里面的子菜单照旧再往旁边开一层）。 */
function openCascade(key: string, item: HTMLElement): void {
  if (cascade?.dataset.menu === key) {
    return;
  }
  closeCascade();
  item.classList.add('open');
  cascade = buildDrop(fullEntriesOf(key), true);
  cascade.classList.add('wb-menu-cascade');
  cascade.dataset.menu = key;
  document.body.appendChild(cascade);
  place(cascade, placeNear(item.getBoundingClientRect(), cascade.offsetWidth, cascade.offsetHeight, visibleArea(), 'side'));
}

function closeCascade(): void {
  hideSubmenu();
  drop?.querySelectorAll('.wb-menu-item.open').forEach((n) => n.classList.remove('open'));
  cascade?.remove();
  cascade = undefined;
}

function place(menu: HTMLElement, at: Placement): void {
  menu.style.left = `${Math.round(at.left)}px`;
  menu.style.top = `${Math.round(at.top)}px`;
  if (at.maxHeight !== undefined) {
    menu.style.maxHeight = `${Math.floor(at.maxHeight)}px`;
  }
}

function closeMenubar(): void {
  openKey = null;
  closeSheet();
  closeCascade();
  drop?.remove();
  drop = undefined;
  subDrop?.remove();
  subDrop = undefined;
  anchor?.classList.remove('open');
  anchor = undefined;
  for (const btn of document.querySelectorAll('.wb-menu-btn.open')) {
    btn.classList.remove('open');
  }
}

function entriesOf(key: string): MenuEntry[] {
  const ws = hasWorkspace();
  const editing = isEditing();
  const ed = queryEditor();
  // 手机、平板上没用的几项不列（touch.ts 的 touchDevice）。
  const desktop = !touchDevice();
  if (key === MAIN_KEY) {
    return [
      { label: '文件', menu: 'file' },
      { label: '编辑', menu: 'edit' },
      { label: '视图', menu: 'view' },
      { label: '帮助', menu: 'help' },
      { label: 'sep' },
      commandPaletteMenuEntry(),
      quickOpenMenuEntry(),
      bookFindMenuEntry(),
      ...(phoneScreen() ? phoneMainExtras() : [{ label: 'sep' }, { label: MENU_TITLE[BOOK_KEY], menu: BOOK_KEY }]),
    ];
  }
  if (key === BOOK_KEY) {
    return [
      ...recentBookEntries(),
      { label: 'sep' },
      { label: '打开文件夹…', action: 'openFolder', kbd: shortcutLabel('openFolder') },
      { label: '新建一本书…', action: 'newProject' },
      { label: '导入写好的书（txt）…', action: 'importBook' },
      { label: 'sep' },
      { label: '关闭文件夹', action: 'closeFolder', disabled: !ws },
    ];
  }
  if (key === 'file') {
    const rec = queryRecovery();
    return [
      { label: '新建文件', action: 'newFile', disabled: !ws, kbd: shortcutLabel('newFile') },
      { label: '新建一本书…', action: 'newProject' },
      { label: '导入写好的书（txt）…', action: 'importBook' },
      { label: 'sep' },
      { label: '打开文件…', action: 'openFile', disabled: !ws },
      quickOpenMenuEntry(),
      { label: '打开文件夹…', action: 'openFolder', kbd: shortcutLabel('openFolder') },
      { label: '打开最近打开的', submenu: recentEntries() },
      { label: 'sep' },
      { label: '保存', action: 'save', disabled: !ed.dirtyCurrent, kbd: shortcutLabel('save') },
      saveAsEntry(),
      versionsMenuEntry(),
      checkpointsEntry(),
      trashEntry(),
      exportBookEntry(),
      { label: '全部保存', action: 'saveAll', disabled: !ed.dirtyAny },
      { label: '自动保存', checked: ed.autoSave, run: () => commandEditor('toggleAutoSave') },
      {
        label: '恢复未保存草稿…',
        note: rec.count > 0 ? `${rec.count} 份` : undefined,
        disabled: !ws || !rec.available || rec.count === 0,
        detail: rec.count > 0 ? undefined : '当前没有待恢复的未保存草稿',
        run: () => commandRecovery('open'),
      },
      { label: 'sep' },
      { label: '关闭编辑器', action: 'closeEditor', disabled: !ed.hasFile },
      { label: '关闭文件夹', action: 'closeFolder', disabled: !ws },
      ...(desktop ? [{ label: 'sep' }, { label: '退出', action: 'quit' }] : []),
    ];
  }
  if (key === 'view') {
    // 「视图」整个由 viewMenu.ts 给（一组一个函数，之后的阶段往里加）。
    return viewMenuEntries();
  }
  if (key === 'edit') {
    return [
      { label: '撤销', action: 'undo', disabled: !editing, kbd: shortcutLabel('undo') },
      { label: '重做', action: 'redo', disabled: !editing, kbd: shortcutLabel('redo') },
      { label: 'sep' },
      { label: '剪切', action: 'cut', disabled: !editing, kbd: shortcutLabel('cut') },
      { label: '复制', action: 'copy', disabled: !editing, kbd: shortcutLabel('copy') },
      { label: '粘贴', action: 'paste', disabled: !editing, kbd: shortcutLabel('paste') },
      { label: 'sep' },
      { label: '全选', action: 'selectAll', disabled: !editing, kbd: shortcutLabel('selectAll') },
      { label: 'sep' },
      { label: '查找', action: 'find', disabled: !ws, kbd: shortcutLabel('find') },
      { label: '替换', action: 'replace', disabled: !ws, kbd: shortcutLabel('replace') },
      bookFindMenuEntry(),
      { label: 'sep' },
      ...annotationsMenuEntries(),
    ];
  }
  return [
    { label: '欢迎页面', action: 'welcome' },
    { label: '使用说明', action: 'readme' },
    shortcutsMenuEntry(),
    { label: '工程与连接状态…', run: () => openWorkspaceStatus() },
    ...usageMenuEntries(),
    ...(desktop ? [{ label: '打开日志目录', action: 'openLogDir' }] : []),
    { label: 'sep' },
    { label: '关于', action: 'about' },
  ];
}

/** 最近打开的书，一本一项、这本打 ✓：状态栏书名那份下拉与手机「≡」那一层共用。 */
function recentBookEntries(): MenuEntry[] {
  if (store.recents.length === 0) {
    return [{ label: '没有最近打开的工程', disabled: true }];
  }
  return store.recents.map((r) => ({ label: r.name, detail: r.root, checked: r.root === store.currentId, radio: true, run: () => openRecent(r.root) }));
}

/**
 * 手机上「≡」那一层（状态栏在手机上不显示）：多一项切换主题（状态栏右端那颗），再把最近打开的书整组列在最后，不收进下一层。
 * 主题那一项点的就是状态栏上那颗按钮（它藏着、照样能点），说法跟着它的提示走（「切换到浅色主题」）。
 * 书多了面板自己往下滚；打开文件夹、新建、导入在「文件」里。
 */
function phoneMainExtras(): MenuEntry[] {
  const theme = document.getElementById('wbThemeBtn');
  return [
    ...(theme ? [{ label: 'sep' }, { label: theme.title || '切换主题', run: () => theme.click() }] : []),
    { label: 'sep' },
    { label: MENU_TITLE[BOOK_KEY], heading: true },
    ...recentBookEntries(),
  ];
}

/**
 * 命令面板的命令：「文件 / 编辑 / 视图 / 帮助」四份菜单里的每一项（子菜单摊开、「视图 → 布局」那一组带着组名），
 * 状态（置灰、✓、快捷键）是这一刻菜单上的样子。点了等于点那一项。
 */
export function menuCommands(): PaletteCommand[] {
  const out: PaletteCommand[] = [];
  for (const key of COMMAND_MENUS) {
    out.push(...flattenMenu(fullEntriesOf(key), [MENU_TITLE[key]], (action, arg) => sheetHooks.action!(action, arg)));
  }
  return out;
}

function recentEntries(): SubEntry[] {
  if (store.recents.length === 0) {
    return [{ label: '没有最近打开的工程', disabled: true }];
  }
  return store.recents.map((r) => ({
    label: r.name,
    detail: r.root,
    action: 'recent',
    arg: r.root,
  }));
}

function buildDrop(entries: MenuEntry[], submenu = false): HTMLElement {
  const menu = mk('div', submenu ? 'wb-menu-drop submenu' : 'wb-menu-drop');
  // 级联出来的那一份里移到一项上只收它自己的子菜单；「≡」那一层移到别的项上连级联一起收。
  const hideBelow = submenu ? hideSubmenu : closeCascade;
  for (const entry of entries) {
    if (entry.label === 'sep') {
      menu.appendChild(mk('div', 'wb-menu-sep'));
      continue;
    }
    if (entry.heading) {
      menu.appendChild(mk('div', 'wb-menu-head', entry.label));
      continue;
    }
    const btn = mk('button', 'wb-menu-item');
    btn.type = 'button';
    if (entry.disabled) {
      btn.disabled = true;
    }
    if (entry.detail) {
      btn.title = entry.detail;
    }
    addCheck(btn, entry.checked);
    const label = mk('span', 'wb-menu-label', entry.label);
    if (entry.sub) {
      btn.classList.add('has-sub');
      label.appendChild(mk('small', 'wb-menu-sub', entry.sub));
    }
    btn.appendChild(label);
    if (entry.kbd) {
      btn.appendChild(mk('span', 'wb-menu-kbd', entry.kbd));
    } else if (entry.note) {
      btn.appendChild(mk('span', 'wb-menu-kbd wb-menu-note', entry.note));
    } else if (entry.submenu || entry.menu) {
      btn.appendChild(mk('span', 'wb-menu-arrow', '›'));
    }
    if (entry.menu) {
      const key = entry.menu;
      btn.addEventListener('mouseenter', () => {
        if (!lastPointerWasTouch()) {
          openCascade(key, btn);
        }
      });
      // 点一下（键盘、手指、没先移上去的鼠标）：下拉换成这一份，仍贴着「≡」。已经移上去展开了就不动它。
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cascade?.dataset.menu !== key && anchor) {
          openMenu(key, anchor);
        }
      });
    } else if (entry.submenu) {
      // 置灰的子菜单不展开（「段落格式」在没开工程时就是这样）。
      // 手指点之前补发的 mouseenter 不展开：窄屏上子菜单会贴边盖住手指底下这一点，紧跟着的 click 就落到子菜单的某一项上
      // （Android 实机上点「打开最近打开的」直接打开了最近的第一本书）。手指靠下面的 click 展开。
      btn.addEventListener('mouseenter', () => {
        if (lastPointerWasTouch()) {
          return;
        }
        if (entry.disabled) {
          hideBelow();
        } else {
          showSubmenu(btn, entry.submenu!);
        }
      });
      // 点一下也展开：手指没有「移上去」。
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!entry.disabled) {
          showSubmenu(btn, entry.submenu!);
        }
      });
    } else {
      btn.addEventListener('mouseenter', () => hideBelow());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (entry.disabled || (!entry.action && !entry.run)) {
          return;
        }
        if (entry.run) {
          entry.run();
        } else {
          run(entry.action!);
        }
        closeMenubar();
      });
    }
    menu.appendChild(btn);
  }
  menu.addEventListener('click', (e) => e.stopPropagation());
  menu.addEventListener('mousedown', keepFocus);
  return menu;
}

/** 可勾选的项在左边距里画一个 ✓（没勾时留空位），不挤动标签，与不可勾选的项对齐。 */
function addCheck(btn: HTMLElement, checked: boolean | undefined): void {
  if (checked === undefined) {
    return;
  }
  btn.classList.add('checkable');
  btn.setAttribute('role', 'menuitemcheckbox');
  btn.setAttribute('aria-checked', String(checked));
  btn.appendChild(mk('span', 'wb-menu-check', checked ? '✓' : ''));
}

/** 菜单按钮与菜单项上按下鼠标时不夺走焦点（只拦默认动作，click 照常触发）。 */
function keepFocus(e: MouseEvent): void {
  if ((e.target as HTMLElement | null)?.closest('.wb-menu-btn, .wb-menu-item')) {
    e.preventDefault();
  }
}

function showSubmenu(anchor: HTMLElement, entries: SubEntry[]): void {
  hideSubmenu();
  anchor.classList.add('open');
  subDrop = mk('div', 'wb-menu-drop submenu');
  for (const entry of entries) {
    const btn = mk('button', 'wb-menu-item');
    btn.type = 'button';
    if (entry.disabled) {
      btn.disabled = true;
    }
    addCheck(btn, entry.checked);
    const label = mk('span', 'wb-menu-label', entry.label);
    btn.appendChild(label);
    if (entry.detail) {
      btn.title = entry.detail;
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (entry.disabled) {
        return;
      }
      if (entry.run) {
        entry.run();
      } else if (entry.action === 'recent' && entry.arg) {
        openRecent(entry.arg);
      }
      closeMenubar();
    });
    subDrop.appendChild(btn);
  }
  subDrop.addEventListener('mousedown', keepFocus);
  document.body.appendChild(subDrop);
  // 父菜单项右边、顶对齐；右边放不下翻到左边，再不行就贴边盖住一点父菜单（窄屏上从前直接伸出屏幕）。
  place(subDrop, placeNear(anchor.getBoundingClientRect(), subDrop.offsetWidth, subDrop.offsetHeight, visibleArea(), 'side'));
}

function hideSubmenu(): void {
  // 只摘子菜单父项上的「open」：级联那一份的父项（「≡」里的「视图」）仍亮着。
  (cascade ?? drop)?.querySelectorAll('.wb-menu-item.open').forEach((n) => n.classList.remove('open'));
  subDrop?.remove();
  subDrop = undefined;
}

function run(action: MenuAction): void {
  switch (action) {
    case 'newFile':
      newFile();
      return;
    case 'newProject':
      requestNewProject();
      return;
    case 'importBook':
      requestImportBook();
      return;
    case 'openFile':
      requestOpenFile();
      return;
    case 'openFolder':
      requestOpenFolder();
      return;
    case 'save':
      commandEditor('save');
      return;
    case 'saveAs':
      saveAs();
      return;
    case 'saveAll':
      commandEditor('saveAll');
      return;
    case 'closeEditor':
      commandEditor('close');
      return;
    case 'closeFolder':
      closeFolder();
      return;
    case 'quit':
      window.close();
      return;
    case 'undo':
    case 'redo':
      // 焦点在内置编辑器的正文区：撤销 / 重做是编辑器自己记的（每个文件一份），不走浏览器原生的。
      if (queryEditor().areaFocused) {
        commandEditor(action === 'undo' ? 'undo' : 'redo');
        return;
      }
      document.execCommand(action);
      return;
    case 'cut':
    case 'copy':
    case 'paste':
    case 'selectAll':
      document.execCommand(action === 'selectAll' ? 'selectAll' : action);
      return;
    case 'find':
      commandEditor('find');
      return;
    case 'replace':
      commandEditor('replace');
      return;
    case 'welcome':
      showWelcome();
      return;
    case 'readme':
      vscode.postMessage({ type: 'openReadme' });
      return;
    case 'openLogDir':
      vscode.postMessage({ type: 'openLogDir' });
      return;
    case 'about':
      showAbout();
      return;
    default:
      return;
  }
}

function newFile(): void {
  if (!hasWorkspace()) {
    return;
  }
  const rel = window.prompt('工程内相对路径（已存在则拒绝）', '');
  if (rel?.trim()) {
    vscode.postMessage({ type: 'createFile', relPath: rel.trim() });
  }
}

function saveAs(): void {
  const ed = queryEditor();
  if (!ed.hasFile) {
    return;
  }
  const rel = window.prompt('另存为（工程内相对路径，不覆盖已有）', '');
  if (!rel?.trim()) {
    return;
  }
  vscode.postMessage({ type: 'createFile', relPath: rel.trim(), text: ed.text });
}

function isEditing(): boolean {
  const node = document.activeElement;
  return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
}
