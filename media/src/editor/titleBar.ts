/**
 * 编辑器标题栏（独立版工作台 2026-12-14 P2，docs/design/specs/2026-12-14-workbench-layout-design.md）：标签下面一条，
 * 由原来的章节条（W6）与工具栏合成。每块编辑区一条，说的是这一块当前那份文件。
 *
 * - 章节的正文、细纲、草稿：‹ › 上下章、章名（面包屑那一格）、状态（未写 / 未同步 / 已同步）、字数 / 目标；右边
 *   「正文｜细纲｜草稿」在同一个标签里换（没改过就原位换掉，改过另开，同上一章 / 下一章）、主按钮、「⋯」。
 * - 别的文件（角色卡、设定、叙事线、大纲……）：名字 +「⋯」，没有的部分不画。
 *
 * **主按钮**按这一章的状态：还没有正文是「写这一章」（细纲没排好置灰）；有正文是「同步」，▾ 里接着写、重写（隔离旧稿）与
 * 「同步前先判断改动」（工程设置，`setSyncJudge`）。点下去走的仍是 `chapterAction`：生成照旧在对话栏流式输出、落盘前当场问
 * 写不写（第 18、19 条）。调用次数照 `describeCalls`（第 4 条）。
 *
 * **「⋯」**：预览、并排打开细纲、加批注、批注面板、一键排版、半角转全角、段落格式 ▸、历史版本、存档点、还原、外部打开、另存为。
 * 归编辑器的几项就是点工具栏上原来那几颗按钮（它们还在 DOM 里：宽屏上藏着，窄屏标签条的「⋯」照旧列它们）；归 view 的几组经
 * `menuGroup` 要「≡」各菜单里那几项，用同一套下拉引擎弹（`showDrop`）——不另写一套。
 *
 * **候选稿是第四面**：它是特殊标签、不对应文件，标签给了 `chapterFace`（`store.ts`）就照章节那样画——同一组分段、状态、字数、主按钮
 * （「采纳」）、「⋯」、‹ ›，只是内容由它给。切过来切过去控件不换、不挪地方，别在候选稿那边另画一份。
 *
 * 新加的东西都挂在工具栏末尾、包在 span 里：别的模块往工具栏里插按钮认的是原有那几颗（`.ed-path` 后面、「还原」前面、
 * `button.primary` 前面），窄屏「⋯」只列工具栏直属的按钮。横着怎么排靠 CSS 的 `order`（editor.css）。
 *
 * **手机**（2026-12-14 P3）：主区这一条的主按钮与「⋯」另有一份在页面顶栏里（`#wbTopEditor`，正文页那一组，连同章名与
 * 「书名 · 第几章」那行小字）：主按钮就是点这一条上的那颗；「⋯」弹底部面板，接着写、重写（带调用次数）放最前面，后面是这一条「⋯」
 * 里的那些与「补全名词」「同步前先判断改动」。这一条自己在手机上只留「正文｜细纲｜草稿」、状态与字数（narrow.css）。
 * 命令面板（`quickOpen.ts`）要的「▾」「⋯」里的项也从这里取（`titleBarCommands`，当前那一块的）。
 */
import { el } from '../dom';
import { bookName, commandCandidateReview, commandNames, menuGroup, showDrop, showMenuAt } from '../globals';
import type { MenuItem, PaletteCommand, TitleMenuGroup } from '../globals';
import { iconButton } from '../icons';
import { FINALIZE_CALLS, ONE_CALL, describeCalls } from '../protocol';
import type { CallEstimate, ChapterAction, ChapterIndexEntry, InMessage } from '../protocol';
import { canOpenInSystem } from '../systemOpen';
import { touchDevice } from '../touch';
import type { MenuEntry } from '../view/menubar';
import { onMessage } from '../vscodeApi';
import { onEditorChange } from './api';
import { candidatesForChapterEntry, onCandidateReviewIndex } from './candidateReviewIndex';
import { SIDE_LABEL, chapterOfFile, onChapterIndex, pathOn } from './chapterIndex';
import type { ChapterFace } from './chapterIndex';
import { goChapter, neighborsOf } from './chapterNav';
import { flattenMenu } from './commandPaletteCore';
import type { PaneRefs } from './paneElements';
import { revealChat, singleEditor } from './shell';
import { shortcutLabel } from './shortcuts';
import type { Pane, SpecialChapterFace } from './store';
import { activePane, announceActive, paneOwning, setActivePane, specialTabOf } from './store';

/** 状态标签：说法与颜色。 */
const STAGE_PILL: Record<ChapterIndexEntry['stage'], { text: string; cls: string }> = {
  empty: { text: '未写', cls: 'idle' },
  unsynced: { text: '未同步', cls: 'warn' },
  synced: { text: '已同步', cls: 'ok' },
};

const FACES: readonly ChapterFace[] = ['chapter', 'plot', 'draft'];
const FACE_LABEL: Record<ChapterFace, string> = { chapter: '正文', plot: '细纲', draft: '草稿' };

const SYNC_HINT = '照正文更新细纲（带人物处境与连续性事实），再认这一章在叙事线上发生了什么、推这一章的故事时间。';

// ---------------------------------------------------------------- 各块共用的几样状态

/** 对话栏正在跑一轮生成（`busy`）：主按钮与 ▾ 里的写法置灰。 */
let busy = false;
/** 工程级「同步前先判断改动」（`ViewState.syncJudge`，缺省开）与是不是小说工程。 */
let syncJudge = true;
let initialized = false;
const renders = new Set<() => void>();
let sharedInstalled = false;
/** 各块标题栏的「▾」「⋯」里的项摊成命令（命令面板取当前那一块的）。 */
const commandSources = new Map<Pane, () => PaletteCommand[]>();

/** 命令面板里「标题栏」那几条：当前那一块编辑区标题栏的主按钮「▾」与「⋯」里的每一项。 */
export function titleBarCommands(): PaletteCommand[] {
  return (activePane && commandSources.get(activePane)?.()) || [];
}

/** 各块的标题栏重画一遍（候选稿那一面的内容变了时由它叫）。 */
export function rerenderTitleBars(): void {
  rerenderAll();
}

function rerenderAll(): void {
  for (const render of renders) {
    render();
  }
}

function installShared(): void {
  if (sharedInstalled) {
    return;
  }
  sharedInstalled = true;
  onMessage((msg) => {
    if (msg.type === 'busy') {
      busy = !!msg.value;
      rerenderAll();
    } else if (msg.type === 'init' || msg.type === 'state') {
      initialized = !!msg.state?.initialized;
      syncJudge = msg.state?.syncJudge !== false;
      rerenderAll();
    }
  });
  onChapterIndex(rerenderAll);
  onCandidateReviewIndex(rerenderAll);
}

/** 菜单项上写的调用次数：只写「预计几次」，最多几次与为什么留给提示（菜单一行装不下）。 */
function briefCalls(c: CallEstimate): string {
  return describeCalls({ ...c, max: c.high, why: undefined });
}

/** 一组一组拼菜单：空组不留分隔线。 */
function joinGroups(groups: MenuEntry[][]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const group of groups) {
    if (group.length === 0) {
      continue;
    }
    if (out.length > 0) {
      out.push({ label: 'sep' });
    }
    out.push(...group);
  }
  return out;
}

/** 没有 view.js 的下拉引擎时（不该发生在独立版里）退回右键菜单那一套：子菜单摊平成几项。 */
function asMenuItems(entries: MenuEntry[]): MenuItem[] {
  const items: MenuItem[] = [];
  for (const e of entries) {
    if (e.label === 'sep') {
      items.push({ sep: true });
    } else if (e.submenu) {
      for (const sub of e.submenu) {
        items.push({ label: `${e.label}：${sub.label}`, disabled: e.disabled || sub.disabled, run: sub.run });
      }
    } else {
      items.push({ label: e.note ? `${e.label}（${e.note}）` : e.label, disabled: e.disabled, run: e.run });
    }
  }
  return items;
}

// ---------------------------------------------------------------- 一块的标题栏

export function installTitleBar(refs: PaneRefs, pane: Pane, post: (msg: InMessage) => void): void {
  installShared();
  const bar = refs.toolbar;
  bar.classList.add('ed-titlebar');

  const nav = el('span', 'ed-tb-nav');
  const prev = iconButton('left', 'icon-btn ed-tb-step', '上一章');
  prev.dataset.nav = 'prev';
  const next = iconButton('right', 'icon-btn ed-tb-step', '下一章');
  next.dataset.nav = 'next';
  nav.append(prev, next);

  const meta = el('span', 'ed-tb-meta');
  const pill = el('span', 'ed-pill');
  const words = el('span', 'ed-tb-words');
  meta.append(pill, words);

  const actions = el('span', 'ed-tb-actions');
  const seg = el('span', 'ed-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', '正文、细纲、草稿');
  const segs = {} as Record<ChapterFace, HTMLButtonElement>;
  for (const face of FACES) {
    const b = el('button', 'ed-seg-btn', FACE_LABEL[face]);
    b.type = 'button';
    b.dataset.face = face;
    b.addEventListener('click', () => switchFace(face));
    segs[face] = b;
    seg.appendChild(b);
  }
  const candSeg = el('button', 'ed-seg-btn ed-seg-candidate', '候选稿');
  candSeg.type = 'button';
  candSeg.dataset.face = 'candidate';
  candSeg.hidden = true;
  candSeg.addEventListener('click', () => {
    const at = current();
    if (!at) {
      return;
    }
    claim();
    const { entry } = at;
    const cands = candidatesForChapterEntry(entry);
    commandCandidateReview(
      {
        kind: 'chapter',
        ...(entry.chapterPath ? { chapterPath: entry.chapterPath } : {}),
        ...(entry.plotExists && entry.plotPath ? { plotPath: entry.plotPath } : {}),
        no: entry.no,
        volume: cands[0]?.volume ?? '',
        title: entry.title || entry.label,
      },
      pane.id
    );
  });
  seg.appendChild(candSeg);
  const primary = el('span', 'ed-primary');
  const main = el('button', 'primary ed-primary-main');
  main.type = 'button';
  const caret = iconButton('down', 'primary ed-primary-caret', '接着写、重写……');
  primary.append(main, caret);
  const more = iconButton('more', 'icon-btn ed-tb-more', '更多：预览、并排、批注、排版、历史版本……');
  actions.append(seg, primary, more);
  bar.append(nav, meta, actions);

  /** 标题栏上点的就是这一块：先认下它（「⋯」里那几组问的是当前那一块）。 */
  function claim(): void {
    if (activePane !== pane) {
      setActivePane(pane);
      announceActive();
    }
  }

  function current(): { entry: ChapterIndexEntry; side: ChapterFace } | undefined {
    const file = pane.activeFile();
    return file ? chapterOfFile(file.path) : undefined;
  }

  /** 正显示着的是候选稿那样的特殊标签：它给的内容。 */
  function special(): SpecialChapterFace | undefined {
    const id = pane.activeSpecial();
    return id ? specialTabOf(id)?.chapterFace?.() : undefined;
  }

  const go = (step: -1 | 1) => {
    claim();
    const face = special();
    if (face) {
      (step < 0 ? face.prev : face.next).run?.();
    } else {
      goChapter(step);
    }
  };
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));

  // ---------------------------------------------------------------- 正文｜细纲｜草稿

  /** 在这一块里换到这一份：已经开着（这一块或旁边那一块）就切过去，否则请后端打开，没改过就原位换掉。 */
  function openHere(path: string, replace: string | undefined): void {
    const owner = paneOwning(path);
    if (owner) {
      owner.activate(path, { focus: true });
      return;
    }
    post({ type: 'openEditor', path, pane: pane.id, ...(replace ? { replace } : {}) });
  }

  function switchFace(face: ChapterFace): void {
    const at = current();
    const file = pane.activeFile();
    const entry = at?.entry ?? special()?.entry;
    if (!entry || at?.side === face) {
      return;
    }
    claim();
    const replace = file && file.draft === file.text ? file.path : undefined;
    const at2 = replace ? { replace } : {};
    if (face === 'chapter') {
      if (entry.chapterPath) {
        openHere(entry.chapterPath, replace);
      }
    } else if (face === 'plot') {
      if (entry.plotExists) {
        openHere(entry.plotPath, replace);
      } else if (entry.chapterPath) {
        // 还没有细纲：后端按模板建一份，开在这一块。
        post({ type: 'openPlot', path: entry.chapterPath, pane: pane.id, ...at2 });
      }
    } else if (entry.chapterPath) {
      if (entry.draftPath && paneOwning(entry.draftPath)) {
        openHere(entry.draftPath, replace);
      } else {
        // 草稿可能还没有：后端按需建，开在这一块。
        post({ type: 'openDraft', path: entry.chapterPath, pane: pane.id, ...at2 });
      }
    }
  }

  // ---------------------------------------------------------------- 主按钮

  function act(entry: ChapterIndexEntry, action: ChapterAction): void {
    post({ type: 'chapterAction', plotRelPath: entry.relPath, action });
    // 生成在对话栏流式输出、在那儿问写不写：平板上拉开对话抽屉，手机上换到对话那一页。
    revealChat();
  }

  main.addEventListener('click', () => {
    const face = special();
    if (face) {
      if (!main.disabled) {
        claim();
        face.primary.run();
      }
      return;
    }
    const at = current();
    const action = main.dataset.action as ChapterAction | undefined;
    if (at && action && !main.disabled) {
      claim();
      act(at.entry, action);
    }
  });

  /** 接着写、重写（隔离旧稿）：「▾」里与手机「⋯」最前面的那两项。 */
  function writeEntries(entry: ChapterIndexEntry): MenuEntry[] {
    const plotReady = entry.plotExists;
    return [
      {
        label: '接着写',
        note: briefCalls(ONE_CALL),
        detail: `从末尾往下写，新写的追加在后面。${describeCalls(ONE_CALL)}`,
        disabled: busy,
        run: () => act(entry, 'continue'),
      },
      {
        label: '重写（隔离旧稿）',
        note: briefCalls(ONE_CALL),
        detail: plotReady ? `隔离旧稿照细纲整章重写，写入前会让你先对比。${describeCalls(ONE_CALL)}` : '先建好这一章的细纲',
        disabled: busy || !plotReady,
        run: () => act(entry, 'rewrite'),
      },
    ];
  }

  function judgeEntry(): MenuEntry {
    return {
      label: '同步前先判断改动',
      checked: initialized && syncJudge,
      disabled: !initialized,
      detail: '同步过、之后又改了正文的章，同步前先花 1 次调用问模型这次改动影不影响剧情：不影响就直接标回已同步，省下一整章的同步',
      run: () => post({ type: 'setSyncJudge', enabled: !syncJudge }),
    };
  }

  function primaryEntries(entry: ChapterIndexEntry): MenuEntry[] {
    return joinGroups([
      [{ label: '同步', note: briefCalls(FINALIZE_CALLS), detail: `${SYNC_HINT}${describeCalls(FINALIZE_CALLS)}`, disabled: busy, run: () => act(entry, 'finalize') }],
      writeEntries(entry),
      [judgeEntry()],
    ]);
  }

  /** 这一章写过正文（主按钮是「同步」，「▾」里有接着写、重写）。 */
  function isWritten(entry: ChapterIndexEntry): boolean {
    return !!entry.chapterPath && entry.wordCount > 0;
  }

  caret.addEventListener('click', (e) => {
    const face = special();
    if (face) {
      e.stopPropagation();
      claim();
      open(face.primary.menu(), caret);
      return;
    }
    const at = current();
    if (!at) {
      return;
    }
    e.stopPropagation();
    claim();
    open(primaryEntries(at.entry), caret);
  });

  // ---------------------------------------------------------------- 「⋯」

  /** 工具栏上原来那一颗：点了就是点它。 */
  function own(btn: HTMLButtonElement, label: string): MenuEntry {
    return { label, disabled: btn.disabled, detail: btn.title || undefined, run: () => btn.click() };
  }

  function besideEntry(at: { entry: ChapterIndexEntry; side: ChapterFace }): MenuEntry {
    const { entry, side } = at;
    const otherId = pane.id === 'main' ? 'draft' : 'main';
    if (side === 'plot') {
      return {
        label: '并排打开正文',
        disabled: !entry.chapterPath,
        detail: entry.chapterPath ? '把这一章的正文开在旁边那一块' : '这一章还没有正文',
        run: () => (paneOwning(entry.chapterPath) ? paneOwning(entry.chapterPath)!.activate(entry.chapterPath) : post({ type: 'openEditor', path: entry.chapterPath, pane: otherId })),
      };
    }
    const plot = pathOn(entry, 'plot');
    return {
      label: '并排打开细纲',
      disabled: !plot && !entry.chapterPath,
      detail: plot ? '把这一章的细纲开在旁边那一块' : '这一章还没有细纲：按模板建一份，开在旁边那一块',
      run: () => {
        if (plot && paneOwning(plot)) {
          paneOwning(plot)!.activate(plot);
        } else if (plot) {
          post({ type: 'openEditor', path: plot, pane: otherId });
        } else {
          post({ type: 'openPlot', path: entry.chapterPath });
        }
      },
    };
  }

  function moreEntries(): MenuEntry[] {
    const at = current();
    const showing = pane.isPreviewing();
    const view: MenuEntry[] = [
      {
        label: showing ? '回到编辑' : '预览 Markdown',
        kbd: shortcutLabel('preview'),
        disabled: !pane.canPreview(),
        detail: pane.canPreview() ? undefined : '只有 Markdown 文件能预览',
        run: () => refs.previewBtn.click(),
      },
      // 平板、手机上编辑区只有一块，并排不起来。
      ...(at && !singleEditor() ? [besideEntry(at)] : []),
    ];
    const group = (name: TitleMenuGroup) => menuGroup(name);
    const tail: MenuEntry[] = [
      own(refs.revertBtn, '还原（放弃修改）'),
      // 「外部打开」用的是服务端那台机器上的程序：手机、平板上点了没反应，容器里根本没有。
      ...(touchDevice() || !canOpenInSystem() ? [] : [own(refs.externalBtn, '外部打开')]),
      ...group('saveAs'),
    ];
    return joinGroups([view, group('annotations'), group('format'), group('versions'), tail]);
  }

  more.addEventListener('click', (e) => {
    e.stopPropagation();
    claim();
    open(special()?.more() ?? moreEntries(), more);
  });

  /** 手机顶栏的「⋯」：接着写、重写在最前面，后面是这一条「⋯」里的那些、补全名词与「同步前先判断改动」。 */
  function phoneMoreEntries(): MenuEntry[] {
    const at = current();
    const written = !!at && isWritten(at.entry);
    return joinGroups([
      written ? writeEntries(at!.entry) : [],
      moreEntries(),
      [{ label: '补全名词', kbd: shortcutLabel('names'), run: () => commandNames('trigger') }],
      written ? [judgeEntry()] : [],
    ]);
  }

  /** 这一份怎么称呼：章节是「第 2 章 客栈里的女人」，别的文件是编辑器广播的称呼（「角色 · 林昭」），都没有就是文件名。 */
  function sheetTitle(): string {
    const face = special();
    if (face) {
      return faceTitle(face);
    }
    const at = current();
    if (at) {
      return at.entry.label;
    }
    return lastLabel || pane.activeFile()?.path.split('/').pop() || '';
  }

  function open(entries: MenuEntry[], anchor: HTMLElement, title?: string): void {
    if (!showDrop(entries, anchor, { title: title ?? sheetTitle() })) {
      const rect = anchor.getBoundingClientRect();
      showMenuAt(asMenuItems(entries), rect.right, rect.bottom);
    }
  }

  // ---------------------------------------------------------------- 手机顶栏里正文页那一组（只有主区那一条有）

  /** 编辑器最近一次广播的「正在编辑什么」的称呼（设置、叙事线总览这类没有文件的标签也有）。 */
  let lastLabel = '';
  const topSlot = pane.id === 'main' ? document.getElementById('wbTopEditor') : null;
  let top: { title: HTMLElement; sub: HTMLElement; main: HTMLButtonElement; more: HTMLButtonElement } | undefined;
  if (topSlot) {
    const title = el('span', 'wb-top-title');
    const name = el('b', 'wb-top-name');
    const sub = el('small', 'wb-top-sub');
    title.append(name, sub);
    const topMain = el('button', 'primary wb-top-primary');
    topMain.type = 'button';
    const topMore = iconButton('more', 'icon-btn wb-top-more', '更多：接着写、重写、预览、批注、排版、历史版本……');
    topSlot.append(title, topMain, topMore);
    top = { title: name, sub, main: topMain, more: topMore };
    // 就是点这一条上的那颗（亮灭、字、点了做什么都跟着它）。
    topMain.addEventListener('click', () => main.click());
    topMore.addEventListener('click', (e) => {
      e.stopPropagation();
      claim();
      open(special()?.more() ?? phoneMoreEntries(), topMore);
    });
    window.addEventListener('nf-editor-active', (e) => {
      lastLabel = e.detail.label ?? '';
      renderTop();
    });
  }

  function renderTop(): void {
    if (!top) {
      return;
    }
    const file = pane.activeFile();
    const at = file ? chapterOfFile(file.path) : undefined;
    const face = special();
    const book = bookName();
    if (face) {
      top.title.textContent = face.title || faceTitle(face);
      top.sub.textContent = [book, face.no !== undefined ? `第 ${face.no} 章` : ''].filter(Boolean).join(' · ');
    } else if (at) {
      top.title.textContent = at.entry.title || at.entry.label;
      top.sub.textContent = [book, `第 ${at.entry.no} 章`].filter(Boolean).join(' · ');
    } else {
      // 没打开书：编辑区里是欢迎页。
      const empty = document.body.classList.contains('no-workspace');
      top.title.textContent = empty ? 'Novelwarden' : lastLabel || file?.path.split('/').pop() || '正文';
      top.sub.textContent = book;
    }
    top.main.classList.toggle('hidden', !at && !face);
    top.main.textContent = main.textContent;
    top.main.disabled = main.disabled;
    top.main.title = main.title;
    top.more.classList.toggle('hidden', !file && !face);
  }

  commandSources.set(pane, () => {
    if (!pane.activeFile()) {
      return [];
    }
    const at = current();
    return [...(at ? flattenMenu(primaryEntries(at.entry), ['标题栏']) : []), ...flattenMenu(moreEntries(), ['标题栏'])];
  });

  // ---------------------------------------------------------------- 画

  function render(): void {
    renderSelf();
    renderTop();
  }

  function renderSelf(): void {
    const file = pane.activeFile();
    const at = file ? chapterOfFile(file.path) : undefined;
    const face = special();
    bar.classList.toggle('is-chapter', !!at || !!face);
    for (const part of [meta, seg, primary]) {
      part.classList.toggle('hidden', !at && !face);
    }
    nav.classList.toggle('hidden', !face && (!at || at.side === 'draft'));
    if (face) {
      renderSpecial(face);
      return;
    }
    if (!file || !at) {
      return;
    }
    const { entry, side } = at;

    const around = neighborsOf(file.path);
    if (around) {
      stepButton(prev, -1, around.prev, around.side);
      stepButton(next, 1, around.next, around.side);
    }

    const stage = STAGE_PILL[entry.stage] ?? STAGE_PILL.empty;
    pill.textContent = stage.text;
    pill.className = `ed-pill ${stage.cls}`;
    const written = !!entry.chapterPath && entry.wordCount > 0;
    words.textContent = written ? (entry.targetWords ? `${entry.wordCount} / ${entry.targetWords} 字` : `${entry.wordCount} 字`) : '';
    words.classList.toggle('hidden', !written);

    renderSegs(entry, side, candidatesForChapterEntry(entry).length);

    primary.classList.toggle('split', written);
    caret.classList.toggle('hidden', !written);
    if (written) {
      main.textContent = '同步';
      main.dataset.action = 'finalize';
      main.title = `${SYNC_HINT}${describeCalls(FINALIZE_CALLS)}`;
      main.disabled = busy;
      caret.disabled = false;
    } else {
      main.textContent = '写这一章';
      main.dataset.action = 'write';
      main.title = entry.plotExists ? `照这一章的细纲与设定写正文，写进去之前先问你。${describeCalls(ONE_CALL)}` : '先建好这一章的细纲';
      main.disabled = busy || !entry.plotExists;
    }
    if (busy) {
      main.title = '正在生成，写完再说';
    }
  }

  /** 「正文｜细纲｜草稿｜候选稿」：哪一面亮着、哪几面点不了。 */
  function renderSegs(entry: ChapterIndexEntry | undefined, side: ChapterFace | 'candidate', count: number): void {
    for (const face of FACES) {
      const b = segs[face];
      const on = face === side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    segs.chapter.disabled = !entry?.chapterPath && side !== 'chapter';
    segs.chapter.title = entry?.chapterPath ? '这一章的正文' : '这一章还没有正文';
    segs.plot.disabled = !entry?.plotExists && !entry?.chapterPath;
    segs.plot.title = entry?.plotExists ? '这一章的细纲' : entry?.chapterPath ? '还没有细纲：按模板建一份' : '这一章还没有细纲';
    segs.draft.disabled = !entry?.chapterPath && side !== 'draft';
    segs.draft.title = entry?.chapterPath ? '这一章的草稿（还没有就建一份）' : '有了正文才有草稿';

    const on = side === 'candidate';
    candSeg.hidden = count === 0 && !on;
    candSeg.textContent = count > 1 ? `候选稿 ${count}` : '候选稿';
    candSeg.title = `只读审阅本章 ${count} 份待审候选稿（不替换当前未保存编辑）`;
    candSeg.classList.toggle('active', on);
    candSeg.setAttribute('aria-pressed', String(on));
  }

  /** 候选稿那一面：与上面同一批控件，内容由它给。 */
  function renderSpecial(face: SpecialChapterFace): void {
    refs.path.replaceChildren(el('span', 'ed-crumb ed-crumb-file', faceTitle(face)));
    refs.path.title = '';
    for (const [btn, to] of [[prev, face.prev], [next, face.next]] as const) {
      btn.disabled = !to.run;
      btn.title = to.title;
      btn.setAttribute('aria-label', to.title);
    }
    pill.textContent = face.pill.text;
    pill.className = `ed-pill ${face.pill.cls}`;
    pill.classList.toggle('hidden', !face.pill.text);
    words.textContent = face.words;
    words.classList.toggle('hidden', !face.words);
    renderSegs(face.entry, 'candidate', face.count);
    // 「▾」露不露与正文那一面一样，切过来整组不挪位置。
    const split = !!face.entry && isWritten(face.entry);
    primary.classList.toggle('split', split);
    caret.classList.toggle('hidden', !split);
    caret.disabled = false;
    main.textContent = face.primary.label;
    main.title = face.primary.title;
    main.disabled = face.primary.disabled;
    delete main.dataset.action;
  }

  renders.add(render);
  onEditorChange((ev) => {
    if (ev.pane === pane && ev.type === 'render') {
      render();
    }
  });
  render();
}

function faceTitle(face: SpecialChapterFace): string {
  return [face.no !== undefined ? `第 ${face.no} 章` : '', face.title].filter(Boolean).join(' ') || '候选稿';
}

/** 「‹」「›」：到头了禁用；相邻那一章还没有这一面时照样能点（点了说一句），提示里先写明。 */
function stepButton(b: HTMLButtonElement, step: -1 | 1, to: ChapterIndexEntry | undefined, side: 'chapter' | 'plot'): void {
  const key = shortcutLabel(step < 0 ? 'prevChapter' : 'nextChapter');
  b.disabled = !to;
  const tip = !to
    ? step < 0
      ? '已经是第一章了'
      : '已经是最后一章了'
    : pathOn(to, side)
      ? `${step < 0 ? '上一章' : '下一章'}：${to.label}的${SIDE_LABEL[side]}（${key}）`
      : `${to.label}还没有${SIDE_LABEL[side]}（${key}）`;
  b.title = tip;
  b.setAttribute('aria-label', tip);
}
