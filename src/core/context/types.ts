/**
 * 装配器的公共类型。
 *
 * 三种模式：`write`（单章正文生成）、`discuss`（自由讨论）与 `brief`（外部 agent 写前简报，只产出条目、不拼消息）。
 */
import { ChatMessage } from '../llm/provider';
import type { ContextDetail, ContextLimits } from '../model/contextDetail';
import { ChatMode, CreationTarget, WriteMode } from '../model/pipeline';
import { Attachment, ChatTurn } from '../model/session';
import { NovelConfig } from '../model/types';

/**
 * 装配模式：对话页的两种（`ChatMode`，前端与会话状态在用，不动它）加上 MCP `brief`。
 */
export type ContextMode = ChatMode | 'brief';

/**
 * 正文阶段：写正文与写前简报（`brief` 交给外部 agent 写正文）为真，讨论为假。角色卡、设定、@ 引用的「暗设」只看它剥不剥
 * （第 27 条）——新加模式时在这里认，别在各层里再写 `mode === 'write'`，不然新模式会把暗设整份带出去。
 */
export function isProseMode(mode: ContextMode): boolean {
  return mode === 'write' || mode === 'brief';
}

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
  | 'recap'
  | 'character'
  | 'manuscriptFull'
  | 'plotSummary'
  | 'evidence'
  | 'thread'
  | 'threadAlert'
  | 'fact'
  | 'onstage'
  | 'lore';

export type ItemStatus = 'included' | 'degraded' | 'dropped' | 'excluded';

/** 一条能降级的形态：从最完整到最精简（整张 → 要点 → 处境一行；整条 → 一句话）。 */
export type VariantLevel = 'full' | 'essential' | 'line' | 'state';

export interface ItemVariant {
  level: VariantLevel;
  text: string;
}

/**
 * 条目对应的对象的旁注。没完整内联的对象，调用方据此告诉读的人去哪补查（`brief` 的「相关对象」）。
 */
export interface ItemMeta {
  /** 角色卡底稿含到第几章（`baseThrough`，model/slice.ts）：不早于本章时底稿可能写着之后的事。 */
  baseThrough?: number;
  /** 后文才首次登场的人：不该提前露脸，也不引读的人去翻他的卡。 */
  later?: boolean;
  /** 设定是常驻 / 细纲点名 / 关键词命中召回的（不是近几章出现过的那一句话）。 */
  ranked?: boolean;
  /** 本章细纲点名、还没建条目的设定（展示名）。 */
  unfiled?: string;
  /** 本章计划收的伏笔：种子埋在第几章。 */
  seed?: { name: string; chapter: number };
}

/** 一条上下文明细，供 Webview 展示与勾选。 */
export interface ContextItem {
  id: string;
  kind: ItemKind;
  priority: Priority;
  label: string;
  source?: string;
  text: string;
  /** 占的预算：按 token 计；请求给了 `charBudget` 时按字数计。 */
  tokens: number;
  status: ItemStatus;
  note?: string;
  /** 哪一层装的（装配器盖章）。 */
  layer?: LayerId;
  /** 候选形态（{@link Assembly.offer} 交来的）：公平装箱按预算挑一档，重排（`repackContext`）也从这里挑。 */
  variants?: ItemVariant[];
  /** 挑中的是哪一档。 */
  level?: VariantLevel;
  /** 块里要紧的条目（`brief` 你点名的人与主角）：公平装箱时全员先拿最精简形态之后，它们最先直接升到最完整。 */
  core?: boolean;
  /** 公平装箱时块内谁先占位：从小到大，缺省 0，同号按登记顺序。只管预算紧时留谁，渲染仍按登记顺序。 */
  packOrder?: number;
  meta?: ItemMeta;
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
  | 'recap'
  | 'characters'
  | 'onstage'
  | 'lore'
  | 'prevTail'
  | 'manuscriptFull'
  | 'evidence'
  | 'facts'
  | 'storyTime'
  | 'threadAlerts'
  | 'threads';

/** 公平装箱时这一层归哪一块：块按 `## 标题` 一节渲染，几层同一个标题就是同一块（共用标题开销与预算份额）。 */
export interface LayerBlock {
  title: string;
  /** 条目之间的分隔，缺省 `\n`。 */
  sep?: string;
  /** 整块一个条目（文风指南、全局要求、本章细纲）：最精简的那一档也放不下就整块不带。 */
  whole?: boolean;
  /** 只对一条一行的列表块：预算紧时第一台阶先保几条（缺省 1）。要小：几百章的书里这一块有几十条，保多了别的块就没了。 */
  least?: number;
}

export interface LayerSpec {
  layer: LayerId;
  /**
   * 优先级。逐层扣的配方里只是标在条目上；公平装箱时按级依次分：0 级先整块扣，再 1 级、2 级，同一级的块平分（`pack.ts`）。
   */
  priority: Priority;
  /**
   * 这一层最多占预算的几成。逐层扣的配方由层自己用（@ 引用是单条封顶、对话历史是整层封顶）；
   * 公平装箱时由装箱统一管，**只在还有别的块同出时生效**（只要这一块就是要它占满）。
   */
  cap?: number;
  force?: boolean;
  /**
   * 独立预算槽：这一层不占主预算，另给这么多（同一计量单位）。`brief` 的前文正文用它（20000 字、先保最新一章，
   * 超了从最早那章开头略）；`write` 的近章全文不给，照旧在主预算里降级。
   */
  ownBudget?: number;
  /** 公平装箱时的分块（{@link LayerBlock}）。 */
  block?: LayerBlock;
}

/** 一套配方：哪几层、按什么顺序、怎么分预算。 */
export interface Recipe {
  layers: LayerSpec[];
  /**
   * 公平装箱（`pack.ts`）：层只交候选（{@link Assembly.offer}），装完再统一分——按级依次分（0 级先整块扣，再 1 级、2 级，
   * 给低一级留保底），同一级的块先满足需要少的、剩下的平分，零头按顺序补给；块内先全员最精简、再逐档升级。缺省按配方顺序逐层扣。
   */
  fair?: boolean;
  /** 固定的上下文详细度：不看作者在界面上选的那一档。 */
  detail?: ContextDetail;
  /** 叠在这一档上的固定单项覆盖（调用方的 `contextOverrides` 再叠在它上面）。 */
  limits?: Partial<ContextLimits>;
}

/** 装配要用到的那几项配置（`NovelConfig` 是它的超集）。按字数计预算时不看窗口与输出上限。 */
export type ContextConfig = Pick<NovelConfig, 'contextWindow' | 'maxOutputTokens' | 'temperature' | 'contextDetail' | 'contextOverrides'>;

export interface BuildRequest {
  /** `write`（写正文）、`discuss`（自由讨论）或 `brief`（写前简报）。 */
  mode: ContextMode;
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
  /** 额外点名要看的人：挑角色卡时排最前（`brief` 的 `characters` 参数）。 */
  extraCharacters?: string[];
  /**
   * 只装这几层：其余层照常取数、条目记为 `excluded`（不占预算，调用方仍看得到有哪些对象没装）。缺省全装。
   */
  onlyLayers?: LayerId[];
  /** 按字数计的预算：给了就按字数算（确定，不随 token 计数器变），不按模型窗口算。 */
  charBudget?: number;
}

/** 公平装箱时一块的账（`pack.ts`）：块的定义加上这一次分到多少、用了多少。 */
export interface PackedBlock {
  title: string;
  layers: LayerId[];
  sep: string;
  whole: boolean;
  /** 列表块第一台阶保几条（{@link LayerBlock.least}），没写算 1。 */
  least?: number;
  /** 这一块的级别（块里第一层的 `LayerSpec.priority`）：按级依次分，0 级先整块扣。 */
  priority: Priority;
  share?: number;
  /** 全部最完整形态连标题要多少。 */
  need: number;
  /** 这一块的上限（`share` 生效时），没有是 `Infinity`。 */
  cap: number;
  used: number;
}

export interface BuiltContext {
  /** `brief` 不拼消息，是空数组。 */
  messages: ChatMessage[];
  items: ContextItem[];
  usedTokens: number;
  budget: number;
  budgetClampedByProvider: boolean;
  detail: ContextDetail;
  /** 公平装箱的配方才有：每一块的账（重排、写「省略」用）。 */
  blocks?: PackedBlock[];
  /** 按字数计的（请求给了 `charBudget`）：`usedTokens` / `budget` 是字数。 */
  measuredBy?: 'chars';
}
