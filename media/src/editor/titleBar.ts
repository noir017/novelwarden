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
 * 新加的东西都挂在工具栏末尾、包在 span 里：别的模块往工具栏里插按钮认的是原有那几颗（`.ed-path` 后面、「还原」前面、
 * `button.primary` 前面），窄屏「⋯」只列工具栏直属的按钮。横着怎么排靠 CSS 的 `order`（editor.css）。
 */
import { el } from '../dom';
import { menuGroup, showDrop, showMenuAt } from '../globals';
import type { MenuItem, TitleMenuGroup } from '../globals';
import { iconButton } from '../icons';
import { FINALIZE_CALLS, ONE_CALL, describeCalls } from '../protocol';
import type { CallEstimate, ChapterAction, ChapterIndexEntry, InMessage } from '../protocol';
import { touchDevice } from '../touch';
import type { MenuEntry } from '../view/menubar';
import { onMessage } from '../vscodeApi';
import { onEditorChange } from './api';
import { SIDE_LABEL, chapterOfFile, onChapterIndex, pathOn } from './chapterIndex';
import type { ChapterFace } from './chapterIndex';
import { goChapter, neighborsOf } from './chapterNav';
import type { PaneRefs } from './paneElements';
import { isNarrow, revealSide } from './shell';
import { shortcutLabel } from './shortcuts';
import type { Pane } from './store';
import { activePane, announceActive, paneOwning, setActivePane } from './store';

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

  prev.addEventListener('click', () => {
    claim();
    goChapter(-1);
  });
  next.addEventListener('click', () => {
    claim();
    goChapter(1);
  });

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
    if (!at || !file || at.side === face) {
      return;
    }
    claim();
    const { entry } = at;
    const replace = file.draft === file.text ? file.path : undefined;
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
    // 生成在对话栏流式输出、在那儿问写不写：窄屏上编辑区盖着它，收下去。
    if (isNarrow()) {
      revealSide();
    }
  }

  main.addEventListener('click', () => {
    const at = current();
    const action = main.dataset.action as ChapterAction | undefined;
    if (at && action && !main.disabled) {
      claim();
      act(at.entry, action);
    }
  });

  function primaryEntries(entry: ChapterIndexEntry): MenuEntry[] {
    const plotReady = entry.plotExists;
    return [
      { label: '同步', note: briefCalls(FINALIZE_CALLS), detail: `${SYNC_HINT}${describeCalls(FINALIZE_CALLS)}`, disabled: busy, run: () => act(entry, 'finalize') },
      { label: 'sep' },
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
      { label: 'sep' },
      {
        label: '同步前先判断改动',
        checked: initialized && syncJudge,
        disabled: !initialized,
        detail: '同步过、之后又改了正文的章，同步前先花 1 次调用问模型这次改动影不影响剧情：不影响就直接标回已同步，省下一整章的同步',
        run: () => post({ type: 'setSyncJudge', enabled: !syncJudge }),
      },
    ];
  }

  caret.addEventListener('click', (e) => {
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
      ...(at ? [besideEntry(at)] : []),
    ];
    const group = (name: TitleMenuGroup) => menuGroup(name);
    const tail: MenuEntry[] = [
      own(refs.revertBtn, '还原（放弃修改）'),
      // 「外部打开」用的是服务端那台机器上的程序，手机、平板上点了没反应。
      ...(touchDevice() ? [] : [own(refs.externalBtn, '外部打开')]),
      ...group('saveAs'),
    ];
    return joinGroups([view, group('annotations'), group('format'), group('versions'), tail]);
  }

  more.addEventListener('click', (e) => {
    e.stopPropagation();
    claim();
    open(moreEntries(), more);
  });

  function open(entries: MenuEntry[], anchor: HTMLElement): void {
    if (!showDrop(entries, anchor)) {
      const rect = anchor.getBoundingClientRect();
      showMenuAt(asMenuItems(entries), rect.right, rect.bottom);
    }
  }

  // ---------------------------------------------------------------- 画

  function render(): void {
    const file = pane.activeFile();
    const at = file ? chapterOfFile(file.path) : undefined;
    bar.classList.toggle('is-chapter', !!at);
    for (const part of [meta, seg, primary]) {
      part.classList.toggle('hidden', !at);
    }
    nav.classList.toggle('hidden', !at || at.side === 'draft');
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

    for (const face of FACES) {
      const b = segs[face];
      const on = face === side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    segs.chapter.disabled = !entry.chapterPath && side !== 'chapter';
    segs.chapter.title = entry.chapterPath ? '这一章的正文' : '这一章还没有正文';
    segs.plot.disabled = !entry.plotExists && !entry.chapterPath;
    segs.plot.title = entry.plotExists ? '这一章的细纲' : '还没有细纲：按模板建一份';
    segs.draft.disabled = !entry.chapterPath && side !== 'draft';
    segs.draft.title = entry.chapterPath ? '这一章的草稿（还没有就建一份）' : '有了正文才有草稿';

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

  renders.add(render);
  onEditorChange((ev) => {
    if (ev.pane === pane && ev.type === 'render') {
      render();
    }
  });
  render();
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
