/**
 * 章节列表跟着编辑器走：编辑区当前那份文件是哪一章的正文、细纲或草稿（`nf-editor-active`），那一行标出来（`.is-current`）；
 * 换了一章就把那一行滚进列表视野、放在中间——本来就看得见不动，作者自己滚到哪还在哪。
 *
 * 列表藏着（平板抽屉收着、宽屏侧栏收起、停在别的页签、树还没到、那一卷折着）量不出位置：记一笔，露出来（`tabs.ts` 的
 * `showProjectTab`）、重画（`index.ts` 的 `renderProject`）时再补。手机上编辑区那层只是盖在列表上、列表照常排版，
 * 换章当场就滚好了，点底栏「章节」回来就看得见。插件形态没有内置编辑器、没人发这个事件，不标也不滚。
 */
import type { ProjectPlotNode } from '../../protocol';
import { el } from '../refs';
import { lastTree } from './treeState';

/** 编辑区当前那份文件。 */
let activePath: string | null = null;
/** 换了章还没滚到过：列表当时藏着、或那一行还没画出来。 */
let pending = false;

/** 这一章是不是编辑区当前开着的（三面都算：正文、细纲、草稿）。 */
export function isCurrentPlot(p: ProjectPlotNode): boolean {
  return !!activePath && (activePath === p.chapterPath || activePath === p.plotPath || activePath === p.draftPath);
}

/** 只换标记，不整页重画：编辑器每切一个标签都发一次。 */
function markRows(): void {
  const current = lastTree?.plots.find(isCurrentPlot)?.relPath;
  for (const row of el.projectBody.querySelectorAll<HTMLElement>('.row-plot[data-plot]')) {
    row.classList.toggle('is-current', row.dataset.plot === current);
  }
}

/** 换章之后还没滚到过的话，把当前那一行滚进视野。列表还量不出位置就留着下次。 */
export function revealCurrentChapter(): void {
  if (!pending) {
    return;
  }
  const body = el.projectBody;
  const row = body.querySelector<HTMLElement>('.row-plot.is-current');
  // 藏着的（祖先 display: none）clientHeight 是 0，读写 scrollTop 都不作数。
  if (!row || body.clientHeight === 0 || row.closest('[hidden]')) {
    return;
  }
  pending = false;
  const view = body.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  if (box.top >= view.top && box.bottom <= view.bottom) {
    return;
  }
  body.scrollTop += box.top - view.top - (view.height - box.height) / 2;
}

export function installCurrentChapter(): void {
  window.addEventListener('nf-editor-active', (e) => {
    const path = e.detail.path || null;
    if (path === activePath) {
      return;
    }
    activePath = path;
    pending = true;
    markRows();
    revealCurrentChapter();
  });
}
