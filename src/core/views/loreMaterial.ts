import { NovelProject } from '../model/project';
import { hash } from '../model/fs';
import { Plot, PLOT_SECTION_KEYS } from '../model/plotFile';
import { isSynced } from '../model/syncFresh';
import { parseContinuityFacts } from '../model/continuity';
import { loreThin, splitLoreHidden } from '../model/loreFile';
import { LoreEntry } from '../model/types';
import type { LoreFact } from './lore';

/**
 * 一条设定的原料：定稿过的细纲里关于它的记录（建条目、整合共用），以及写完之后水位记到第几章、条目正文是不是机器写的。
 *
 * 纯读盘、不调模型、不落盘。从 features/lore.ts 挪过来（完善设定，2026-10-19）：装配器展开一条设定时要
 * 同一份原料，而 context/ 不依赖 features/（见 context/README.md）。挪过来的那几样行为一字不变。
 */

/** 建条目、整合时给模型的记录最多多少 token（原料是一句一句的记录，很少到这么多）。 */
export const MATERIAL_TOKENS = 6000;

// ---------------------------------------------------------------- 水位

/**
 * 整合能推到第几章：**第一处没定稿（或定稿之后正文又改过）的章之前**。第 5 章没定稿、第 6 章定稿了，
 * 水位最多到 4——否则第 5 章日后定稿，它的事实永远进不了条目（全文大纲的增量也是这么停的）。
 * 一章都没写是 0。
 */
export async function integrationWatermark(project: NovelProject): Promise<number> {
  const chapters = [...(await project.listChapters())].sort((a, b) => a.order - b.order);
  let through = 0;
  for (const chapter of chapters) {
    if (chapter.wordCount === 0) {
      continue;
    }
    const plot = await project.plotOfChapter(chapter);
    if (!isSynced(plot?.sourceHash, chapter)) {
      return chapter.order - 1;
    }
    through = chapter.order;
  }
  return through;
}

// ---------------------------------------------------------------- 定稿过的记录

/**
 * 一个名字在定稿过的细纲里的**所有记录**，带章号：「设定」一节冒号后那一句、连续性事实里提到它的、
 * 另外几节里提到它的句子。建条目的原料。
 */
export function recordsAbout(plots: readonly Plot[], words: readonly string[], notes: readonly LoreFact[]): LoreFact[] {
  const out: LoreFact[] = [...notes];
  const hit = (text: string): boolean => words.some((w) => w.length >= 2 && text.includes(w));
  for (const plot of plots) {
    for (const fact of parseContinuityFacts(plot.sections.连续性事实)) {
      if (hit(fact.statement)) {
        out.push({ no: plot.no, text: fact.statement, source: 'fact' });
      }
    }
    for (const key of PLOT_SECTION_KEYS) {
      if (key === '连续性事实' || key === '出场人物') {
        continue;
      }
      for (const sentence of plot.sections[key].split(/(?<=[。！？!?])|\n+/u)) {
        const s = sentence.replace(/^\s*[-*·•]\s*/u, '').trim();
        if (s && hit(s)) {
          out.push({ no: plot.no, text: s, source: 'lore' });
        }
      }
    }
  }
  const seen = new Set<string>();
  return out
    .filter((f) => {
      const key = `${f.no}|${f.text}`;
      return !seen.has(key) && (seen.add(key), true);
    })
    .sort((a, b) => a.no - b.no);
}

// ---------------------------------------------------------------- 谁写的

/**
 * 条目正文是不是机器写的：空的，或记下的指纹对得上。没盖过章的非空正文算作者的。从 features/lore.ts 挪过来
 * （完善设定三期）：名录算「待完善」时要判批量展开会不会写它（{@link loreBatchExpandable}），而 views/ 不依赖 features/。
 */
export function loreOwnedByMachine(entry: Pick<LoreEntry, 'body' | 'bodyHash'>): boolean {
  const body = entry.body.trim();
  return !body || (!!entry.bodyHash && hash(body) === entry.bodyHash);
}

/**
 * 批量展开（完善设定三期）会不会写这一条：还只有一句话（`loreThin`），而且没有作者的字。第 19 条批量那一面——
 * 没有卡片、不问，只写吞不掉东西的：明面空的、新建设定的占位（都没有暗设），以及机器写的（`bodyHash` 对得上，
 * 设定清单起步时留下的两节「（未交代）」就是这种）。两节全是「（未交代）」却没盖过章的、明面空着但写过暗设的，
 * 都可能是作者手写的，批量跳过——要展开就单条展开，先对比。
 */
export function loreBatchExpandable(entry: Pick<LoreEntry, 'body' | 'bodyHash'>): boolean {
  const thin = loreThin(entry);
  if (!thin) {
    return false;
  }
  if (loreOwnedByMachine(entry)) {
    return true;
  }
  return thin !== 'untold' && !splitLoreHidden(entry.body).hidden;
}
