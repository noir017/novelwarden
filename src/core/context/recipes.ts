/**
 * 装配配方：只保留两套——`write`（单章正文生成）与 `discuss`（自由讨论）。
 *
 * 关键规则：
 * - `write` 配方不含 `revision` 层：当作者选择「重写」（`rewrite`）时绝不把写僵的旧正文喂进上下文，
 *   让模型按细纲骨架 + 设定 + 上下章衔接全新起草。
 * - `prevTail` 在 `writeMode === 'continue'` 时由层内跳过；`chapterSoFar` 仅在 `continue` 时带。
 * - `plotAhead` 按 `PLOT_AHEAD = 3` 滚动带后 2–3 章细纲边界。
 */
import { ChatMode } from '../model/pipeline';
import { LayerSpec } from './types';

/** 单条附件最多吃掉多少预算——用户 @ 一个大文件不该把前文全挤掉。 */
const ATTACHMENT_CAP = 0.35;

export const MODE_RECIPES: Record<ChatMode, LayerSpec[]> = {
  write: [
    { layer: 'system', priority: 0, force: true },
    { layer: 'ask', priority: 0, force: true },
    { layer: 'attachments', priority: 0, cap: ATTACHMENT_CAP },
    { layer: 'style', priority: 0, force: true },
    { layer: 'guidance', priority: 0, force: true },
    { layer: 'plotSelf', priority: 0, force: true },
    { layer: 'prevTail', priority: 0, force: true },
    { layer: 'plotAhead', priority: 0, force: true },
    { layer: 'chapterSoFar', priority: 0, force: true },
    { layer: 'characters', priority: 1 },
    { layer: 'settingForProse', priority: 1 },
    { layer: 'plotPrev', priority: 1 },
    { layer: 'threads', priority: 1 },
    { layer: 'history', priority: 1 },
    { layer: 'evidence', priority: 2 },
    { layer: 'globalSummary', priority: 2 },
    { layer: 'lore', priority: 2 },
    { layer: 'manuscriptFull', priority: 3 },
  ],
  discuss: [
    { layer: 'system', priority: 0, force: true },
    { layer: 'ask', priority: 0, force: true },
    { layer: 'attachments', priority: 0, cap: ATTACHMENT_CAP },
    { layer: 'history', priority: 1 },
    { layer: 'plotSelf', priority: 1 },
    { layer: 'settingForProse', priority: 1 },
    { layer: 'characters', priority: 1 },
    { layer: 'globalSummary', priority: 2 },
    { layer: 'lore', priority: 2 },
    { layer: 'threads', priority: 2 },
  ],
};

export function recipeFor(mode: ChatMode): LayerSpec[] {
  return MODE_RECIPES[mode] ?? MODE_RECIPES.discuss;
}
