import { NovelProject } from '../../model/project';
import type { ContextDetail, ContextLimits } from '../../model/contextDetail';
import { BookConfig } from '../../model/settingFile';
import { CharacterCard, NovelConfig } from '../../model/types';
import { BuildRequest, ContextItem, LayerSpec } from '../types';
import type { Focus } from './focus';

/** 各层共享的可变状态。预算是一条流水线上的余额，层按配方顺序扣。 */
export interface Assembly {
  readonly project: NovelProject;
  readonly request: BuildRequest;
  readonly config: NovelConfig;
  /** 这一次按哪一级装（上下文详细度）。说明文字里点名用。 */
  readonly detail: ContextDetail;
  /** 这一级的各项上限（`contextLimitsOf(config)`，已叠上测试的单项覆盖）。层只从这里取。 */
  readonly limits: ContextLimits;
  readonly focus: Focus;
  /** 磁盘上那份 `config.md`：规模、类型、结构。提示词与结构指导都要它，只读一次。 */
  readonly book: BookConfig;
  /** 全部角色卡，装配器只读一遍：characters、evidence 两层与 `write` 兜底算 `notYetFor`（带别名）共用。 */
  readonly cards: readonly CharacterCard[];
  readonly budget: number;
  /** 剩余预算。**层可以直接改它**——降级路径需要自己算完再扣。 */
  remaining: number;
  readonly items: ContextItem[];
  readonly excluded: ReadonlySet<string>;
  /** 常规注入：算 token、判余额、登记。放不下就记为 dropped。 */
  admit(item: Omit<ContextItem, 'tokens' | 'status'>, opts?: { force?: boolean }): ContextItem;
  /** 已自行算好 token 的条目（降级路径）：登记并扣余额。 */
  accept(item: Omit<ContextItem, 'tokens'>, tokens: number): void;
  /** 装不下 / 被排除：登记原因，不扣余额。**绝不静默丢弃。** */
  reject(item: Omit<ContextItem, 'tokens' | 'status'>, status: 'dropped' | 'excluded', note: string): void;
  /**
   * 跨层协调的便签，只有三处用得上：上一章结尾与近章全文互斥、早前细纲跳过已经带了全文的章、
   * 定稿原文片段与近章全文互斥（整章进来了，它的片段就多余了）。
   */
  scratch: { prevTail?: ContextItem; evidence: Map<number, ContextItem> };
}

export type LayerFn = (a: Assembly, spec: LayerSpec) => Promise<void>;
