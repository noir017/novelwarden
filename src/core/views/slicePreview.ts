/**
 * 工程页「按章看…」（`protocol/slicePreview.ts`）：写第 N 章时一张角色卡、一条设定按章切好的样子。切片与渲染同 `brief` / `write`
 * （model/slice.ts 的 `sliceDoc`、context/layers/render.ts 的 `renderCharacter` / `renderLoreFull`），设定条目连同水位之后的细纲尾巴
 * （`views/lore.ts` 的 `pending`，最近 3 条，同 `brief`）。只读、不调模型、不写盘（第 4 条）。
 */
import type { NovelProject } from '../model/project';
import { bodyDoc, cardDoc, describeBaseThrough, describeRevealed, describeSliceCut, revealIndexOf, sliceDoc } from '../model/slice';
import type { SlicePreview } from '../protocol/slicePreview';
import { renderCharacter, renderLoreFull } from '../context/layers/render';
import { buildLoreIndex } from './lore';

/** 设定条目带几条细纲尾巴：与 `brief` 的固定档（`recipes.ts` 的 `loreTail`）同一个数。 */
const TAIL = 3;

/** `relPath` 不是角色卡也不是设定条目时抛（调用方回 `error`）。 */
export async function buildSlicePreview(project: NovelProject, relPath: string, chapter: number): Promise<SlicePreview> {
  const [cards, entries, book] = await Promise.all([project.listCharacters(), project.listLore(), project.readThreads()]);
  const reveals = revealIndexOf([...book.threads.flatMap((t) => t.events), ...book.unfiled.events]);
  const opts = { mode: 'prose' as const, no: chapter, reveals };
  const card = cards.find((c) => c.relPath === relPath);
  if (card) {
    const slice = sliceDoc(cardDoc(card), opts);
    return {
      relPath,
      kind: 'character',
      name: card.name,
      chapter,
      text: renderCharacter(card, false, slice, undefined, chapter),
      warning: describeBaseThrough(slice, chapter),
      cut: describeSliceCut(slice, chapter),
      revealed: slice.revealed.map(describeRevealed),
      hidden: slice.hidden.length,
    };
  }
  const entry = entries.find((e) => e.relPath === relPath);
  if (!entry) {
    throw new Error(`${relPath} 不是角色卡，也不是设定条目`);
  }
  const slice = sliceDoc(bodyDoc(entry.body, entry.baseThrough), opts);
  const index = await buildLoreIndex(project, { entries, cards });
  const pending = index.known.find((r) => r.entry.slug === entry.slug)?.pending.filter((f) => f.no < chapter) ?? [];
  return {
    relPath,
    kind: 'lore',
    name: entry.title,
    chapter,
    text: renderLoreFull(entry, slice, pending.slice(-TAIL), chapter),
    warning: describeBaseThrough(slice, chapter),
    cut: describeSliceCut(slice, chapter),
    revealed: slice.revealed.map(describeRevealed),
    hidden: slice.hidden.length,
  };
}
