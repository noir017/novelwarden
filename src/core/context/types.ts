/**
 * 装配器的公共类型。
 *
 * Wave 3 收敛为两种模式：`write`（单章正文生成）与 `discuss`（自由讨论）。
 */
import { ChatMessage } from '../llm/provider';
import type { ContextDetail } from '../model/contextDetail';
import { ChatMode, CreationTarget, WriteMode } from '../model/pipeline';
import { Attachment, ChatTurn } from '../model/session';

/** 上下文条目在 prompt 中的分层，数字越小越先保证。 */
export type Priority = 0 | 1 | 2 | 3 | 4;

/** 条目类别。前端只用它做分组显示。 */
export type ItemKind =
  | 'system'
  | 'ask'
  | 'attachment'
  | 'history'
  | 'setting'
  | 'guidance'
  | 'boundary'
  | 'chapterSoFar'
  | 'plot'
  | 'prevTail'
  | 'style'
  | 'globalSummary'
  | 'character'
  | 'manuscriptFull'
  | 'plotSummary'
  | 'evidence'
  | 'thread'
  | 'lore';

export type ItemStatus = 'included' | 'degraded' | 'dropped' | 'excluded';

/** 一条上下文明细，供 Webview 展示与勾选。 */
export interface ContextItem {
  id: string;
  kind: ItemKind;
  priority: Priority;
  label: string;
  source?: string;
  text: string;
  tokens: number;
  status: ItemStatus;
  note?: string;
}

/** 可装配的层。 */
export type LayerId =
  | 'system'
  | 'ask'
  | 'attachments'
  | 'history'
  | 'guidance'
  | 'settingForProse'
  | 'plotSelf'
  | 'plotPrev'
  | 'plotAhead'
  | 'chapterSoFar'
  | 'style'
  | 'globalSummary'
  | 'characters'
  | 'lore'
  | 'prevTail'
  | 'manuscriptFull'
  | 'evidence'
  | 'threads';

export interface LayerSpec {
  layer: LayerId;
  priority: Priority;
  cap?: number;
  force?: boolean;
}

export interface BuildRequest {
  /** `write`（写正文）或 `discuss`（自由讨论）。 */
  mode: ChatMode;
  /** 当前目标：全书讨论或某一章。 */
  target: CreationTarget;
  /** 用户这一轮说的话。 */
  ask: string;
  /** 目标章的细纲尚未落盘时用它定位前文边界。 */
  targetNo?: number;
  /** 目标字数，写进 prompt 指令。 */
  targetWords?: number;
  /**
   * 写正文的写法：`write`（新写）、`continue`（接着写，带本章已写末尾）、
   * `rewrite`（重写，**默认隔离旧稿**，绝不把旧正文喂进上下文）。
   */
  writeMode?: WriteMode;
  /** 额外写作指令。 */
  extraInstruction?: string;
  /** 写正文时「本章不出场」的人。 */
  notYet?: { name: string; no: number }[];
  /** 写正文时不该用的词。 */
  banned?: string[];
  /** 被用户手动取消勾选的条目 id。 */
  excludedIds?: string[];
  /** provider 的硬性输入上限，会与 contextWindow 取小。 */
  providerMaxInputTokens?: number;
  /** 用户本轮 @ 进来的文件 / 选区引用。 */
  attachments?: Attachment[];
  /** 本会话之前的对话轮次，按时间正序，不含本轮。 */
  history?: ChatTurn[];
}

export interface BuiltContext {
  messages: ChatMessage[];
  items: ContextItem[];
  usedTokens: number;
  budget: number;
  budgetClampedByProvider: boolean;
  detail: ContextDetail;
}
