/**
 * 批注在编辑区里的那一半的纯函数（零 DOM）：批过的那段字跟着改动怎么挪、画成哪几段、保存时哪几条要跟上改过的字、
 * 「交给 Agent」那句话怎么写。DOM 与收发在 `annotations.ts`；格式与定位在 core 的 `model/annotation.ts`（前后端同一份）。
 *
 * ## 跟着改动挪：与高亮镜像层平移图层不一样（⚑）
 *
 * `highlight.ts` 的平移规则是「压在改动上的那几段丢掉」（查找、体检、名词那几层下一帧就重算，丢了也马上回来）。批注不能这样：
 * 作者在批过的句子里改几个字，批注要照样贴着、跟着伸缩——这正是「保存时把批注记的原文换成现在那一段」的依据。所以这里
 * 自己算：改动整个在前面就平移，整个在后面就不动，压在上面就把这一段撑开或缩小；整段都被删掉了才算没了。
 */
import { ANNOTATION_MODES, ANCHOR_CONTEXT_CHARS, locateAnnotation } from '../protocol';
import type { Annotation, AnnotationAnchor, AnnotationMode } from '../protocol';
import type { TextChange } from './history';

/** 一条批注此刻在编辑区里的位置。 */
export interface LiveRange {
  start: number;
  end: number;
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

/** 高亮镜像层上的一段：模式定颜色，当前看着的那一条另加一个 class。 */
export function annotationClass(mode: AnnotationMode, current = false): string {
  return `ed-hl-ann ed-hl-ann-${mode}${current ? ' ed-hl-ann-current' : ''}`;
}

/** 按编辑区里的字定位全部批注（第一次拿到、或者批注换了）。找不到的不在结果里。 */
export function locateLive(text: string, items: readonly Annotation[]): Map<string, LiveRange> {
  const out = new Map<string, LiveRange>();
  for (const item of items) {
    const hit = locateAnnotation(text, item);
    if (hit) {
      out.set(item.id, { start: hit.start, end: hit.end });
    }
  }
  return out;
}

/**
 * 保存之后哪几条要跟上改过的字：编辑区里它现在那一段（连同前后各几个字）与批注记的不一样了。整段删掉了的不在里面
 * （那是 agent 或作者删掉了它，批注留着、标「原文已改动」）。
 */
export function reanchorUpdates(
  text: string,
  items: readonly Annotation[],
  live: ReadonlyMap<string, LiveRange>
): ({ id: string } & AnnotationAnchor)[] {
  const out: ({ id: string } & AnnotationAnchor)[] = [];
  for (const item of items) {
    const r = live.get(item.id);
    if (!r || r.end <= r.start || r.end > text.length) {
      continue;
    }
    const quote = text.slice(r.start, r.end);
    if (!quote.trim()) {
      continue;
    }
    const before = text.slice(Math.max(0, r.start - ANCHOR_CONTEXT_CHARS), r.start);
    const after = text.slice(r.end, r.end + ANCHOR_CONTEXT_CHARS);
    if (quote !== item.quote || before !== item.before || after !== item.after) {
      out.push({ id: item.id, quote, before, after });
    }
  }
  return out;
}

/** 「交给 Agent」填进 Agent 页输入框的那句话：一份文件的，或者全书的。 */
export function agentPrompt(scope: { path?: string; count: number }): string {
  const how = '看每条的模式和「该做的事」，再逐条处理，每条改完用 annotations reply 回一句改了什么。';
  return scope.path
    ? `处理 ${scope.path} 上的 ${scope.count} 条待处理批注：先用 annotations list path=${scope.path} ${how}`
    : `处理全书 ${scope.count} 条待处理批注：先用 annotations list ${how}`;
}

/** 模式按钮上的字与提示（同一张表，见 core 的 `ANNOTATION_MODES`）。 */
export const MODE_CHOICES = ANNOTATION_MODES.map((m, i) => ({ ...m, key: String(i + 1) }));
