/**
 * 批注（格式与定位在 `model/annotation.ts`）在前后端之间怎么传。
 *
 * - **一份文件的**：编辑区开着一份文件就发 `requestAnnotations`（带手上那份的 `have`），后端回 `annotations`——指纹对得上只回
 *   `sig`。条目原样给，**定位由前端做**：编辑区里可能有没保存的字，按磁盘定位会对不上（同一个 `locateAnnotation`）。
 *   磁盘上变过（外部 agent 处理完删了一条、正文写盘时网关挪了批注的位置、作者手改了批注文件）时前端在下一次 `state` 推送、
 *   或者保存回执到了之后重问一次，没变的只回指纹。
 * - **全书的**：批注面板「全书」那一页发 `requestAnnotationsOverview`，后端按磁盘定位好再给（`views/annotations.ts`）。
 * - **改**：`annotationOp`，做完回 `annotationOpDone`（同一个 `requestId`），随后广播那一份的新 `annotations`
 *   （不带 `requestId`，两个视图都认）。
 */
import type { Annotation, AnnotationAnchor, AnnotationMode, AnchorState } from '../model/annotation';

export type AnnotationOp =
  /** 作者在编辑器里批了一段：原文与位置由前端按编辑区里的字算（`makeAnchor`）。 */
  | ({ kind: 'add'; mode: AnnotationMode; note?: string } & AnnotationAnchor)
  /** 改模式或说明。 */
  | { kind: 'edit'; id: string; mode?: AnnotationMode; note?: string }
  /** 「删掉」：从文件里移掉（旧版在历史版本里）。 */
  | { kind: 'close'; id: string }
  /** 「清空本文件批注」：这一份的全部移掉（旧版在历史版本里，编号不重置）。 */
  | { kind: 'clear' }
  /** 「标为已解决」：保留编号、引文与说明，不再算待处理（旧版在历史版本里）。 */
  | { kind: 'resolve'; id: string }
  /** 「重新打开」：恢复为待处理（旧版在历史版本里）。 */
  | { kind: 'reopen'; id: string }
  /** 「重新圈定」：这一条改圈编辑区里选中的那段（见 `features/annotations.ts` 的 `reanchorAnnotation`）。 */
  | ({ kind: 'reanchor'; id: string } & AnnotationAnchor);

/** 面板「全书」那一页的一条：多带它此刻落在第几段、现在那段字（按磁盘）。 */
export interface AnnotationOverviewItem extends Annotation {
  hit?: { para: number; state: AnchorState; text: string };
}

export interface AnnotationOverviewFile {
  /** 被批的那份文件。 */
  path: string;
  /** 怎么称呼它（「第 3 章 夜访」「细纲 · 第 3 章」「角色 · 林晚」，`views/editorLabel.ts`）。 */
  label: string;
  items: AnnotationOverviewItem[];
  /** 被批的那份读不到了（删了、搬走了）。 */
  missing?: boolean;
}
