import { LayerId } from '../types';
import {
  guidance,
  outlineDoc,
  plotAhead,
  plotList,
  plotNext,
  plotPrev,
  plotSelf,
  settingForProse,
  rosterDoc,
  settingDocs,
  structure,
} from './artifacts';
import {
  chapterFull,
  chapterSoFar,
  characters,
  evidence,
  globalSummary,
  lore,
  manuscriptFull,
  prevTail,
  recentFacts,
  revision,
  style,
  threads,
} from './background';
import { ask, attachments, history, system } from './dialog';
import { loreMaterial, loreSelf } from './loreFocus';
import { skill } from './skill';
import { written } from './written';
import type { LayerFn } from './assembly';

export const LAYERS: Record<LayerId, LayerFn> = {
  system,
  ask,
  attachments,
  history,
  settingDocs,
  guidance,
  settingForProse,
  rosterDoc,
  outlineDoc,
  structure,
  plotList,
  plotSelf,
  plotPrev,
  plotNext,
  plotAhead,
  chapterSoFar,
  style,
  globalSummary,
  characters,
  lore,
  prevTail,
  manuscriptFull,
  evidence,
  recentFacts,
  threads,
  chapterFull,
  revision,
  skill,
  written,
  loreSelf,
  loreMaterial,
};

export { resolveFocus } from './focus';
export type { Focus } from './focus';
export type { Assembly, LayerFn } from './assembly';
export { isPlaceholder, tailByChars } from './render';
