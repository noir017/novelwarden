/**
 * 章节列表组合筛选栏（GH-8）：按卷、章号或标题、同步状态组合筛选。
 *
 * **纯前端**：筛选条件记在 `treeState.chapterView`，不发给后端、不进推送；打开章节再返回、
 * 保存或同步后后端重推整棵树，条件均保留且结果即时刷新。
 *
 * 筛选栏挂在 `plots` 分组的常驻 `toolbar` 槽里（章节组只建一次、推树只对行），输入过程中
 * `<input>` 不会离页；同时保留输入法组字保护与焦点兜底，确保连续输入与推树都不丢焦点。
 * 首次进入筛选态时记下列表滚动位置，清空筛选后连同原有的卷折叠状态一并恢复。
 */
import { el as mk, setHidden, syncChildren } from '../../dom';
import type { ProjectPlotNode, ProjectTree } from '../../protocol';
import { linkBtn } from '../buttons';
import { el } from '../refs';
import { rememberCurrentScroll, savedTabScroll } from './tabs';
import { chapterView, openGroups } from './treeState';
import type { ChapterStageFilter } from './treeState';

const ALL_VOLUMES = '__all__';
const UNVOLUMED = '__unvolumed__';

const STAGE_OPTIONS: readonly { value: ChapterStageFilter; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'empty', label: '未写正文' },
  { value: 'unsynced', label: '待同步' },
  { value: 'synced', label: '已同步' },
];

/** 筛选框里正在用输入法组字。 */
let composing = false;
/** 进入筛选态之前的列表滚动位置；退出筛选态时恢复。 */
let savedScrollTop: number | null = null;

export function chapterFilterComposing(): boolean {
  return composing;
}

export function isChapterFilterActive(): boolean {
  return chapterView.volume !== null || chapterView.query.trim() !== '' || chapterView.stage !== '';
}

function encodeVolume(volume: string | null): string {
  if (volume === null) {
    return ALL_VOLUMES;
  }
  return volume === '' ? UNVOLUMED : `v:${volume}`;
}

function decodeVolume(raw: string): string | null {
  if (raw === ALL_VOLUMES) {
    return null;
  }
  if (raw === UNVOLUMED) {
    return '';
  }
  return raw.startsWith('v:') ? raw.slice(2) : null;
}

/** 没分卷的书不保留卷筛选条件，避免卷下拉藏起来后卡在不可见的筛选态。 */
export function normalizeChapterFilter(tree: ProjectTree): void {
  if (tree.volumes.length === 0 && chapterView.volume !== null) {
    chapterView.volume = null;
  }
}

export function matchesChapter(p: ProjectPlotNode): boolean {
  if (chapterView.volume !== null && p.volume !== chapterView.volume) {
    return false;
  }
  if (chapterView.stage && p.stage !== chapterView.stage) {
    return false;
  }
  const q = chapterView.query.trim().toLowerCase();
  if (q) {
    const noStr = String(p.no);
    const padded = noStr.padStart(3, '0');
    const compact = `第${noStr}章`;
    const hit =
      p.label.toLowerCase().includes(q) ||
      p.title.toLowerCase().includes(q) ||
      noStr.includes(q) ||
      padded.includes(q) ||
      compact.includes(q);
    if (!hit) {
      return false;
    }
  }
  return true;
}

/** 没在筛选时返回 undefined，走原有未筛选渲染路径（保留卷折叠与空卷提示）。 */
export function chapterMatcher(tree: ProjectTree): ((p: ProjectPlotNode) => boolean) | undefined {
  normalizeChapterFilter(tree);
  return isChapterFilterActive() ? matchesChapter : undefined;
}

function updateFilter(mutate: () => void, rerender: () => void): void {
  const wasActive = isChapterFilterActive();
  const currentScroll = el.projectBody.clientHeight > 0 ? el.projectBody.scrollTop : savedTabScroll('chapters');
  mutate();
  const nowActive = isChapterFilterActive();
  if (!wasActive && nowActive) {
    savedScrollTop = currentScroll;
  }
  if (nowActive) {
    openGroups.plots = true;
  }
  rerender();
  if (wasActive && !nowActive && savedScrollTop !== null) {
    const top = savedScrollTop;
    savedScrollTop = null;
    el.projectBody.scrollTop = top;
    rememberCurrentScroll();
  }
}

/** 清空全部筛选条件，恢复原卷展开状态与列表滚动位置。 */
export function clearChapterFilter(rerender: () => void, focusInput = false): void {
  updateFilter(() => {
    chapterView.volume = null;
    chapterView.query = '';
    chapterView.stage = '';
  }, rerender);
  if (focusInput) {
    document.querySelector<HTMLInputElement>('#projectBody .chapter-filter-input')?.focus({ preventScroll: true });
  }
}

/** 切到指定同步状态筛选（供 GH-9 需核对汇总联动 GH-8 章节筛选）。 */
export function filterChaptersByStage(stage: ChapterStageFilter, rerender: () => void): void {
  updateFilter(() => {
    chapterView.volume = null;
    chapterView.query = '';
    chapterView.stage = stage;
  }, rerender);
}

export interface ChapterFilterBar {
  el: HTMLElement;
  sync: (tree: ProjectTree, matchedCount: number) => void;
}

export function buildChapterFilter(rerender: () => void): ChapterFilterBar {
  const box = mk('div', 'chapter-filter');

  const controls = mk('div', 'chapter-filter-controls');
  const volumeSelect = mk('select', 'chapter-filter-volume');
  volumeSelect.setAttribute('aria-label', '按卷筛选');
  volumeSelect.title = '按卷筛选';

  const searchBox = mk('span', 'chapter-filter-search');
  const input = mk('input', 'chapter-filter-input');
  input.type = 'text';
  input.placeholder = '筛章号或标题';
  input.setAttribute('aria-label', '按章号或标题筛选');
  input.title = '按章号或标题筛选（Esc 清空）';
  input.spellcheck = false;
  input.value = chapterView.query;

  const clearQueryBtn = mk('button', 'chapter-filter-clear', '×');
  clearQueryBtn.type = 'button';
  clearQueryBtn.title = '清空关键词（Esc）';
  clearQueryBtn.setAttribute('aria-label', '清空关键词');
  setHidden(clearQueryBtn, chapterView.query === '');
  searchBox.append(input, clearQueryBtn);

  controls.append(volumeSelect, searchBox);

  const stages = mk('div', 'chapter-filter-stages');
  stages.setAttribute('role', 'group');
  stages.setAttribute('aria-label', '按同步状态筛选');
  const stageButtons = new Map<ChapterStageFilter, HTMLButtonElement>();
  for (const opt of STAGE_OPTIONS) {
    const btn = mk('button', 'chip-btn chapter-stage-chip', opt.label);
    btn.type = 'button';
    btn.dataset.stage = opt.value;
    btn.addEventListener('click', () => {
      if (chapterView.stage === opt.value) {
        return;
      }
      updateFilter(() => {
        chapterView.stage = opt.value;
      }, rerender);
    });
    stageButtons.set(opt.value, btn);
    stages.appendChild(btn);
  }

  const statusBar = mk('div', 'chapter-filter-status hidden');
  const statusText = mk('span', 'meta chapter-filter-count');
  const resetBtn = linkBtn('清空', () => clearChapterFilter(rerender));
  resetBtn.classList.add('chapter-filter-reset');
  resetBtn.title = '清空全部筛选并恢复原卷展开状态与列表位置';
  statusBar.append(statusText, resetBtn);

  volumeSelect.addEventListener('change', () => {
    const next = decodeVolume(volumeSelect.value);
    if (next === chapterView.volume) {
      return;
    }
    updateFilter(() => {
      chapterView.volume = next;
    }, rerender);
  });

  input.addEventListener('input', (e) => {
    if ((e as InputEvent).isComposing || composing) {
      return;
    }
    if (input.value === chapterView.query) {
      return;
    }
    updateFilter(() => {
      chapterView.query = input.value;
    }, rerender);
  });
  input.addEventListener('compositionstart', () => {
    composing = true;
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    updateFilter(() => {
      chapterView.query = input.value;
    }, rerender);
  });
  input.addEventListener('blur', () => {
    if (composing) {
      composing = false;
      rerender();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) {
      return;
    }
    if (input.value !== '' || chapterView.query !== '') {
      e.preventDefault();
      input.value = '';
      updateFilter(() => {
        chapterView.query = '';
      }, rerender);
    } else if (isChapterFilterActive()) {
      e.preventDefault();
      clearChapterFilter(rerender, true);
    }
  });

  clearQueryBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    input.value = '';
    updateFilter(() => {
      chapterView.query = '';
    }, rerender);
    input.focus({ preventScroll: true });
  });

  box.append(controls, stages, statusBar);

  let lastVolumeSig = '';
  const sync = (tree: ProjectTree, matchedCount: number) => {
    normalizeChapterFilter(tree);
    const active = isChapterFilterActive();
    setHidden(box, tree.plots.length === 0 && !active);

    const hasVolumes = tree.volumes.length > 0;
    setHidden(volumeSelect, !hasVolumes);
    if (hasVolumes) {
      const names = tree.volumes.map((v) => v.name);
      const missingSelected = chapterView.volume !== null && !names.includes(chapterView.volume);
      const sig = JSON.stringify([names, missingSelected ? chapterView.volume : null]);
      if (sig !== lastVolumeSig) {
        lastVolumeSig = sig;
        const options: HTMLOptionElement[] = [];
        const allOpt = mk('option', undefined, '全部卷');
        allOpt.value = ALL_VOLUMES;
        options.push(allOpt);
        for (const v of tree.volumes) {
          const opt = mk('option', undefined, v.name || '未分卷');
          opt.value = encodeVolume(v.name);
          options.push(opt);
        }
        if (missingSelected && chapterView.volume !== null) {
          const opt = mk('option', undefined, `${chapterView.volume || '未分卷'}（已移除）`);
          opt.value = encodeVolume(chapterView.volume);
          options.push(opt);
        }
        syncChildren(volumeSelect, options);
      }
      const targetVal = encodeVolume(chapterView.volume);
      if (volumeSelect.value !== targetVal) {
        volumeSelect.value = targetVal;
      }
    }

    if (!composing && input.value !== chapterView.query) {
      input.value = chapterView.query;
    }
    setHidden(clearQueryBtn, chapterView.query === '');

    for (const [stage, btn] of stageButtons) {
      const selected = chapterView.stage === stage;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }

    setHidden(statusBar, !active);
    if (active) {
      statusText.textContent = `匹配 ${matchedCount} / ${tree.plots.length} 章`;
    }
  };

  return { el: box, sync };
}

/** 筛选后无匹配章节时的提示行，带一键清空筛选按钮。 */
export function buildChapterNoMatchRow(rerender: () => void): HTMLElement {
  const row = mk('div', 'row-empty row-hint-action row-no-match row-chapter-no-match');
  row.appendChild(mk('span', 'meta row-hint-text', '没有匹配的章节'));
  const btn = mk('button', 'chip-btn row-go chapter-filter-empty-clear', '清空筛选');
  btn.type = 'button';
  btn.addEventListener('click', () => clearChapterFilter(rerender));
  row.appendChild(btn);
  return row;
}

interface FilterFocus {
  start: number | null;
  end: number | null;
  direction: 'forward' | 'backward' | 'none' | null;
}

/** 重画前：焦点在章节筛选框里就记下光标（兜底保护）。 */
export function captureChapterFilterFocus(): FilterFocus | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLInputElement) || !active.classList.contains('chapter-filter-input')) {
    return null;
  }
  return { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection };
}

/** 重画后：如果焦点意外离开章节筛选框，把它与光标放回去。 */
export function restoreChapterFilterFocus(saved: FilterFocus | null): void {
  if (!saved) {
    return;
  }
  const input = document.querySelector<HTMLInputElement>('#projectBody .chapter-filter-input');
  if (!input) {
    return;
  }
  if (document.activeElement !== input) {
    input.focus({ preventScroll: true });
  }
  if (saved.start !== null && saved.end !== null) {
    const max = input.value.length;
    input.setSelectionRange(Math.min(saved.start, max), Math.min(saved.end, max), saved.direction ?? undefined);
  }
}
