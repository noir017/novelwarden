/**
 * 装配配方：三套——`write`（单章正文生成）、`discuss`（自由讨论）与 `brief`（外部 agent 的写前简报）。
 *
 * 关键规则：
 * - `write` 配方不含 `revision` 层：当作者选择「重写」（`rewrite`）时绝不把写僵的旧正文喂进上下文，
 *   让模型按细纲骨架 + 设定 + 上下章衔接全新起草。
 * - `prevTail` 在 `writeMode === 'continue'` 时由层内跳过；`chapterSoFar` 仅在 `continue` 时带。
 * - `plotAhead` 按 `PLOT_AHEAD = 3` 滚动带后 2–3 章细纲边界。
 * - `write` 不带 `facts`、`threadAlerts`、`onstage`：单次出稿的模型看到断线 / 逾期容易硬塞细纲没写的线，「本章不出场」
 *   照旧由系统提示点名（`dialog.ts`）。
 * - `brief` 公平装箱、按字数计、固定第 3 档（不随作者界面上的详细度变），顺序即预算优先级：按级依次分（0 级本章细纲与禁止提前登场
 *   先扣，再 1 级文风指南等，最后 2 级人物、设定、前情，给低一级留保底，`pack.ts`）；输出顺序由 `tools/novel/brief.ts` 的 `renderBrief` 排。
 * - 三套都带「近—中—远」剧情回顾（`layers/recap.ts`）：近景是前几章细纲与前文正文，中景 `recap` 是更早没进全文大纲的章一章一行梗概，
 *   远景 `globalSummary` 是全文大纲里区间整段在本章之前的段（防剧透），和前几章细纲窗口重叠的段只给一行（`discuss` 没有窗口）。
 */
import { ContextLimits } from '../model/contextDetail';
import { FACTS_RELATED_TAG } from './layers/brief';
import { ContextConfig, ContextMode, LayerSpec, Recipe } from './types';

/** 单条附件最多吃掉多少预算——用户 @ 一个大文件不该把前文全挤掉。 */
const ATTACHMENT_CAP = 0.35;

/** `brief` 的全文大纲（远景）与前情梗概（中景）两块各最多占字数预算的几成（只在还要别的块时管）：几百章的书全文大纲有十几段。 */
export const BRIEF_RECAP_SHARE = 0.2;

/** `brief` 前文正文几章共享的独立预算（字），不占简报的字数预算：先保最新一章，超了从最早那一章开头略。 */
export const BRIEF_PREV_CHARS = 20000;

/**
 * `brief` 的连续性事实一块最多占字数预算的几成（只在还要别的块时管；只要事实时给满）。长篇里一章十几条事实，
 * 不封顶的话这一块把剩下的预算吃光，模型读到的几乎全是事实流水账。
 */
export const BRIEF_FACTS_SHARE = 0.4;

/**
 * `brief` 的连续性事实一块预算再紧也先保几条：按装箱先后是相关的早期事实与最近的各一半（`layers/brief.ts` 的 `packOrder`）。
 * 真书里文风、人物、设定占满 12000 字时，只保一条的话这一块常常就剩一条，早先的转折进不来。
 */
export const BRIEF_FACTS_LEAST = 6;

/**
 * `brief` 固定的单项（叠在第 3 档上）：设定与叙事线不按条数、字数封顶（只受字数预算管，放不下的写进「省略」），
 * 前文正文缺省 1 章，连续性事实近 3 章全列、再往前 10 章按角色筛（其余的按本章细纲检索补几条「更早·相关」，条数在 `layers/brief.ts`）。
 */
const BRIEF_LIMITS: Partial<ContextLimits> = {
  fullTextChapters: 1,
  essentialCards: false,
  castSummaries: 2,
  prevPlots: 3,
  loreTail: 3,
  loreFull: Number.POSITIVE_INFINITY,
  loreLines: Number.POSITIVE_INFINITY,
  loreChars: Number.POSITIVE_INFINITY,
  threadCount: Number.POSITIVE_INFINITY,
  threadChars: Number.POSITIVE_INFINITY,
  factsAll: 3,
  factsByCast: 10,
  factsEvidence: false,
};

export const MODE_RECIPES: Record<ContextMode, Recipe> = {
  write: {
    layers: [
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
      { layer: 'storyTime', priority: 1 },
      { layer: 'threads', priority: 1 },
      { layer: 'history', priority: 1 },
      { layer: 'evidence', priority: 2 },
      { layer: 'globalSummary', priority: 2 },
      { layer: 'recap', priority: 2 },
      { layer: 'lore', priority: 2 },
      { layer: 'manuscriptFull', priority: 3 },
    ],
  },
  discuss: {
    layers: [
      { layer: 'system', priority: 0, force: true },
      { layer: 'ask', priority: 0, force: true },
      { layer: 'attachments', priority: 0, cap: ATTACHMENT_CAP },
      { layer: 'history', priority: 1 },
      { layer: 'plotSelf', priority: 1 },
      { layer: 'settingForProse', priority: 1 },
      { layer: 'characters', priority: 1 },
      { layer: 'globalSummary', priority: 2 },
      { layer: 'recap', priority: 2 },
      { layer: 'lore', priority: 2 },
      { layer: 'storyTime', priority: 2 },
      { layer: 'threads', priority: 2 },
    ],
  },
  brief: {
    fair: true,
    detail: 3,
    limits: BRIEF_LIMITS,
    layers: briefLayers(),
  },
};

function briefLayers(): LayerSpec[] {
  const facts = `近期连续性事实（近 ${BRIEF_LIMITS.factsAll} 章全列，再往前 ${BRIEF_LIMITS.factsByCast} 章只列涉及本章角色的，${FACTS_RELATED_TAG}是按本章细纲检索补的）`;
  return [
    { layer: 'plotSelf', priority: 0, block: { title: '本章细纲', whole: true } },
    { layer: 'onstage', priority: 0, block: { title: '禁止提前登场（后文才首次出场）' } },
    { layer: 'storyTime', priority: 1, block: { title: '故事时间' } },
    { layer: 'threadAlerts', priority: 1, block: { title: '叙事线与伏笔' } },
    { layer: 'threads', priority: 1, block: { title: '叙事线与伏笔' } },
    { layer: 'plotAhead', priority: 1, block: { title: '后续章节预告（边界，不要在本章提前写掉）' } },
    { layer: 'style', priority: 1, block: { title: '文风指南', whole: true } },
    { layer: 'guidance', priority: 1, block: { title: '全局要求', whole: true } },
    { layer: 'characters', priority: 2, block: { title: '相关人物（按章切片，暗设只带已揭开的，含处境与断档）', sep: '\n\n' } },
    { layer: 'lore', priority: 2, block: { title: '相关设定（按章切片，暗设只带已揭开的，常驻/点名/命中给整条，近章出现、连带与检索相关给一句话）', sep: '\n\n' } },
    { layer: 'plotPrev', priority: 2, block: { title: '前几章细纲', sep: '\n\n' } },
    { layer: 'facts', priority: 2, cap: BRIEF_FACTS_SHARE, block: { title: facts, least: BRIEF_FACTS_LEAST } },
    { layer: 'recap', priority: 2, cap: BRIEF_RECAP_SHARE, block: { title: '前情梗概（更早没进全文大纲的章，一章一行，从近到远）' } },
    { layer: 'globalSummary', priority: 2, cap: BRIEF_RECAP_SHARE, block: { title: '全文大纲（只含本章之前已完结的阶段，从近到远）', sep: '\n\n' } },
    { layer: 'manuscriptFull', priority: 3, ownBudget: BRIEF_PREV_CHARS },
  ];
}

export function recipeFor(mode: ContextMode): Recipe {
  return MODE_RECIPES[mode] ?? MODE_RECIPES.discuss;
}

/**
 * `brief` 的装配配置：不调模型、按字数计预算，窗口、输出上限与温度都用不上；档位由配方定死，调用方只给这一次的单项覆盖
 * （前文正文几章 `fullTextChapters`、事实附原文 `factsEvidence`）。作者界面上的详细度进不来。
 */
export function briefConfig(overrides: Partial<ContextLimits>): ContextConfig {
  return { contextWindow: 0, maxOutputTokens: 0, temperature: 0, contextDetail: MODE_RECIPES.brief.detail!, contextOverrides: overrides };
}
