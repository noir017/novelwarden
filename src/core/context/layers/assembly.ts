import { NovelProject } from '../../model/project';
import type { ContextDetail, ContextLimits } from '../../model/contextDetail';
import { BookConfig } from '../../model/settingFile';
import { CharacterCard } from '../../model/types';
import { BuildRequest, ContextConfig, ContextItem, ItemVariant, LayerSpec } from '../types';
import type { Focus } from './focus';

/** 交给 {@link Assembly.offer} 的候选：条目本身（不含正文）加上从完整到精简的几档。 */
export type Offer = Omit<ContextItem, 'tokens' | 'status' | 'text' | 'variants' | 'level'> & { variants: ItemVariant[] };

/** 各层共享的可变状态。预算是一条流水线上的余额，层按配方顺序扣。 */
export interface Assembly {
  readonly project: NovelProject;
  readonly request: BuildRequest;
  readonly config: ContextConfig;
  /** 这一次按哪一级装（上下文详细度）。说明文字里点名用。 */
  readonly detail: ContextDetail;
  /** 这一级的各项上限（`contextLimitsOf(config)`，已叠上配方与测试的单项覆盖）。层只从这里取。 */
  readonly limits: ContextLimits;
  readonly focus: Focus;
  /** 磁盘上那份 `config.md`：规模、类型、结构、历法。提示词与结构指导都要它，只读一次。 */
  readonly book: BookConfig;
  /** 全部角色卡，装配器只读一遍：挑人、evidence 层、提前登场名单（带别名）共用。 */
  readonly cards: readonly CharacterCard[];
  readonly budget: number;
  /** 公平装箱的配方（`Recipe.fair`）：层交候选（{@link offer}），装完统一分。 */
  readonly fair: boolean;
  /** 剩余预算。**层可以直接改它**——降级路径需要自己算完再扣。 */
  remaining: number;
  readonly items: ContextItem[];
  readonly excluded: ReadonlySet<string>;
  /** 一段文字占多少预算：按 token 估，请求给了 `charBudget` 时按字数（确定，不随计数器变）。 */
  measure(text: string): number;
  /** 常规注入：算 token、判余额、登记。放不下就记为 dropped。 */
  admit(item: Omit<ContextItem, 'tokens' | 'status'>, opts?: { force?: boolean }): ContextItem;
  /** 已自行算好 token 的条目（降级路径）：登记并扣余额。 */
  accept(item: Omit<ContextItem, 'tokens'>, tokens: number): void;
  /** 装不下 / 被排除：登记原因，不扣余额。**绝不静默丢弃。** */
  reject(item: Omit<ContextItem, 'tokens' | 'status'>, status: 'dropped' | 'excluded', note: string): void;
  /**
   * 交一条能降级的候选（形态从完整到精简）。公平装箱时先登记、装完由 `pack.ts` 统一挑档；逐层扣的配方当场挑
   * 第一档放得下的，一档都放不下就 dropped。
   */
  offer(item: Offer): ContextItem;
  /** 层与层之间共用的一份取数（挑人、提前登场名单、叙事线……）：同一个 key 只算一次。 */
  share<T>(key: string, make: () => Promise<T>): Promise<T>;
  /**
   * 跨层协调的便签，只有三处用得上：上一章结尾与近章全文互斥、前几章细纲在带了全文的章上只留一行梗概（`plotPrev`，按章号）、
   * 定稿原文片段与近章全文互斥（整章进来了，它的片段就多余了）。
   */
  scratch: { prevTail?: ContextItem; evidence: Map<number, ContextItem>; plotPrev: Map<number, ContextItem> };
}

export type LayerFn = (a: Assembly, spec: LayerSpec) => Promise<void>;
