/**
 * 批注在编辑区里的那一半的纯函数（零 DOM）：批过的那段字跟着打字怎么挪、画成哪几段、「交给 Agent」那句话怎么写。
 * DOM 与收发在 `annotations.ts`；格式与定位在 core 的 `model/annotation.ts`（前后端同一份）。
 *
 * ## 跟着改动挪：与高亮镜像层平移图层不一样（⚑）
 *
 * `highlight.ts` 的平移规则是「压在改动上的那几段丢掉」（查找、体检、名词那几层下一帧就重算，丢了也马上回来）。批注不能这样：
 * 作者在批过的句子里改几个字，批注要照样贴着、跟着伸缩。所以这里自己算：改动整个在前面就平移，整个在后面就不动，压在上面就把
 * 这一段撑开或缩小；整段都被删掉了才算没了。这只管编辑区里还没保存的那一截：保存之后磁盘上的位置由网关按改前改后挪好
 * （core 的 `followTextChange`，压在批注上的改动并进批注——agent 改的、整份写回的走那一条），前端重问一次批注就对上了。
 */
import { ANNOTATION_MODES, locateAnnotation } from '../protocol';
import type { AnchorState, Annotation, AnnotationMode } from '../protocol';
import type { TextChange } from './history';

/** 一条批注此刻在编辑区里的位置。 */
export interface LiveRange {
  start: number;
  end: number;
  state?: AnchorState;
}

/** 一处改动之后这一段挪到哪里。整段都删掉了是 undefined。在两头紧挨着的插入算在外面。 */
export function mapLiveRange(r: LiveRange, change: TextChange): LiveRange | undefined {
  const cs = change.at;
  const ce = change.at + change.removed.length;
  const delta = change.inserted.length - change.removed.length;
  if (ce <= r.start && !(cs === ce && cs === r.start && r.start === r.end)) {
    // 整个在前面（含紧挨着开头的插入）：平移。
    return ce === r.start && cs < r.start ? { start: cs + change.inserted.length, end: r.end + delta } : { start: r.start + delta, end: r.end + delta };
  }
  if (cs >= r.end) {
    return r;
  }
  // 压在上面：从改动起点（或原来的起点）到原来的终点（或改动之后的终点）。
  const start = cs < r.start ? cs + change.inserted.length : r.start;
  const end = ce >= r.end ? cs + change.inserted.length : r.end + delta;
  return end > start ? { start, end } : undefined;
}

/** 高亮镜像层上的一段：模式定颜色，已解决降噪展示，当前看着的那一条另加一个 class。 */
export function annotationClass(mode: AnnotationMode, current = false, resolved = false): string {
  return `ed-hl-ann ed-hl-ann-${mode}${resolved ? ' ed-hl-ann-resolved' : ''}${current ? ' ed-hl-ann-current' : ''}`;
}

/** 按编辑区里的字定位全部批注（第一次拿到、或者批注换了）。找不到的不在结果里。 */
export function locateLive(text: string, items: readonly Annotation[]): Map<string, LiveRange> {
  const out = new Map<string, LiveRange>();
  for (const item of items) {
    const hit = locateAnnotation(text, item);
    if (hit) {
      out.set(item.id, { start: hit.start, end: hit.end, state: hit.state });
    }
  }
  return out;
}

/**
 * 「交给 Agent」那句话：一份文件的，或者全书的。Agent 页上同时挂了带标记全文的附件（`attachAnnotations`），这句话只说去处理；
 * 附件没挂上（还没选 agent、超了份数、复制给外面连进来的 agent）时照着后半句用 `annotations open` 自己看。
 * 前端手上只有路径、换不成对象名：`target` 也认工程内相对路径（MCP 领域抽象设计稿 3.2）。
 */
export function agentPrompt(scope: { path?: string; count: number }): string {
  const how =
    '照每条批注末尾的说明与处理要求改，改正文用 edit；处理完可用 annotations resolve 标为已解决（保留记录）或用 annotations done id=all 清空，有拿不准的只逐条处理已完成的，拿不准的不改不删，在对话里说清楚。';
  return scope.path
    ? `处理 ${scope.path} 上的 ${scope.count} 条待处理批注。带 <aN> 标记的全文在附件里；没有附件就先用 annotations open target=${scope.path} 看。${how}`
    : `处理全书 ${scope.count} 条待处理批注。带 <aN> 标记的全文在附件里；没挂上的几份先用 annotations list 找、annotations open 看。${how}`;
}

/** 模式按钮上的字与提示（同一张表，见 core 的 `ANNOTATION_MODES`）。 */
export const MODE_CHOICES = ANNOTATION_MODES.map((m, i) => ({ ...m, key: String(i + 1) }));
