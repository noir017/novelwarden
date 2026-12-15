import { LayerId } from '../types';
import {
  guidance,
  plotAhead,
  plotPrev,
  plotSelf,
  settingForProse,
} from './artifacts';
import {
  chapterSoFar,
  characters,
  evidence,
  globalSummary,
  lore,
  manuscriptFull,
  prevTail,
  storyTime,
  style,
  threads,
} from './background';
import { facts, onstage, threadAlerts } from './brief';
import { ask, attachments, history, system } from './dialog';
import type { LayerFn } from './assembly';

export const LAYERS: Record<LayerId, LayerFn> = {
  system,
  ask,
  attachments,
  history,
  guidance,
  settingForProse,
  plotSelf,
  plotPrev,
  plotAhead,
  chapterSoFar,
  style,
  globalSummary,
  characters,
  onstage,
  lore,
  prevTail,
  manuscriptFull,
  evidence,
  facts,
  storyTime,
  threadAlerts,
  threads,
};

export { resolveFocus } from './focus';
export type { Focus } from './focus';
export type { Assembly, LayerFn } from './assembly';
export { isPlaceholder, tailByChars } from './render';
