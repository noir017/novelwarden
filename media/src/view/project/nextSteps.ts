/**
 * 空状态：空分组给出直接可点的入门按钮，不直接调模型。
 */
import { el as mk } from '../../dom';
import type { ProjectTree } from '../../protocol';
import { vscode } from '../store';
import { projectAction } from './actions';

interface HintButton {
  label: string;
  title: string;
  run(): void;
}

/** 一行说明 + 几颗小按钮。不是 `.row`：它不是树上的一项，没有右键菜单。 */
function hintRow(text: string, buttons: HintButton[]): HTMLElement {
  const row = mk('div', 'hint row-empty row-hint-action');
  row.appendChild(mk('span', 'row-hint-text', text));
  for (const b of buttons) {
    const btn = mk('button', 'chip-btn row-go', b.label);
    btn.title = b.title;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      b.run();
    });
    row.appendChild(btn);
  }
  return row;
}

/** 章节组为空：新建第 1 章或导入原稿。都不调模型。 */
export function chaptersEmptyRow(tree: ProjectTree): HTMLElement {
  return hintRow('还没有章节。自己写就新建一章，建好就打开；已经写好的书导入一本 txt，按章标题切成一章一份。', [
    {
      label: `新建第 ${tree.nextChapterNo || 1} 章`,
      title: '先问章节名称（可以空着），建好就在右边打开，同时配一份空细纲。不调模型',
      run: () => vscode.postMessage({ type: 'projectAction', action: 'newChapter', open: true }),
    },
    {
      label: '导入原稿…',
      title: '挑一本 txt，按「第一章 雪夜」这样单独一行的章标题切成一章一份；先告诉你切出几章再导入。不调模型',
      run: () => projectAction('importManuscript'),
    },
  ]);
}

/** 已经写过正文没有（老工程直接把章放进来的也算）。 */
function hasText(tree: ProjectTree): boolean {
  return tree.totalWords > 0;
}

/** 角色组为空。 */
export function charactersEmptyRow(tree: ProjectTree): HTMLElement {
  if (hasText(tree)) {
    return hintRow('还没有角色卡。已经写过正文，可以从正文里把出场的人提取成角色卡。', [
      { label: '提取角色卡…', title: '通读选定的几章，一次建一批角色卡；动手前会告诉你调用几次', run: () => projectAction('extractCharacters') },
    ]);
  }
  return hintRow('还没有角色卡。可以手动新建角色卡，或在写完几章正文后从正文提取。', [
    { label: '＋ 角色卡', title: '新建一张空白角色卡（不调模型）', run: () => projectAction('newCharacter') },
  ]);
}

/** 设定组为空。 */
export function loreEmptyRow(tree: ProjectTree): HTMLElement {
  const buttons: HintButton[] = [
    { label: '＋ 设定', title: '新建一条设定（不调模型）', run: () => projectAction('newLore') },
  ];
  if (tree.loreUnrecorded > 0) {
    buttons.push({
      label: '补记设定…',
      title: `${tree.loreUnrecorded} 章同步过、还没记过设定：读这几章正文，记下出现了哪些设定；动手前会告诉你调用几次`,
      run: () => projectAction('recordLore'),
    });
  }
  return hintRow(
    '还没有设定条目。地点、势力、物品、概念这类要前后一致的东西各写一条；每章同步时会记下这一章出现了哪些设定，出现过却还没建条目的会列在下面。',
    buttons
  );
}
