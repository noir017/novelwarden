/**
 * 工程页章节、细纲、角色、设定行右键「查看改动影响」：改这一份之后，后文哪几章、哪几份档案可能要跟着动
 * （`views/impact.ts` 的 `buildImpact`，与 MCP `impact` 同一个聚合；只读、不调模型、不写盘）。
 *
 * 前端发 `requestImpactPreview`，后端回 `impactPreview`（同一个 `requestId`）——按需要、不常驻推送。
 * 前端只画（`media/src/view/impactPreview.ts`）。
 */

/** 认得的目标种类。 */
export type ImpactKind = 'chapter' | 'plot' | 'character' | 'lore';

/** 要查的那一份：种类、工程内相对路径、章号（正文与细纲才有）；`ref` 是调用方给的对象名，报错时用它说话。 */
export interface ImpactTarget {
  kind: ImpactKind;
  relPath: string;
  no?: number;
  ref?: string;
}

/** 一组默认最多几条。 */
export const IMPACT_LIMIT = 30;

/** 可能受影响的一章。 */
export interface ImpactHit {
  no: number;
  title: string;
  /** 正文写了是正文路径，否则是细纲路径。 */
  relPath: string;
  /** `planned`：还没写正文（计划细纲，可调整）；`written`：已经写了正文（只读核对）。 */
  zone: 'planned' | 'written';
  /** 「计划」「已同步」「待同步」「同步后改过」。 */
  state: string;
  /** 有伏笔、设定、状态继承这类强信号。 */
  strong: boolean;
  reasons: string[];
}

/** 一条档案水位滞后或关联档案。`kind` / `name` 是哪一张卡、哪一条设定、还是全文大纲；对象名由调用方按 `relPath` 换算。 */
export interface ImpactArchive {
  kind: 'character' | 'lore' | 'global';
  /** 卡上的名字、条目标题；全文大纲是「全文大纲」。 */
  name: string;
  label: string;
  relPath: string;
  note: string;
}

export interface ImpactGroup<T> {
  items: T[];
  /** 超出 `limit` 没列的条数。 */
  dropped: number;
}

export interface ImpactReport {
  /** `title`：章的标题（细纲上的），角色卡的名字、设定的标题；没有是空串。 */
  target: { kind: ImpactKind; relPath: string; label: string; title: string; no?: number; ref?: string };
  /** 只看这一章之后。 */
  after: number;
  limit: number;
  /** 置顶的告警（旧快照、撞名、缺细纲……）。 */
  warnings: string[];
  /** 「关联：…」一行：这一份牵出了哪些人、线、设定。 */
  links: string[];
  planned: ImpactGroup<ImpactHit>;
  written: ImpactGroup<ImpactHit>;
  archives: ImpactGroup<ImpactArchive>;
  blind: { facts: number; keywords: string[]; missingPlots?: number[] };
}
