/**
 * `edit` 一次要改什么：单处 `old` / `new` / `all`，或一批 `edits`，外加可选的 `baseHash`。参数规则与归一只在这里写一遍，
 * 普通对象（edit.ts）与候选稿（candidateTarget.ts）说的是同一套话。纯函数。
 */
import { given } from './naming';
import { hasAnnotationMarker, stripAnnotationMarkers } from '../../model/annotation';
import { TEXT_HASH_RE } from '../../model/ledgerFile';

/** 要改的那几处：单处带 `all`，批量一次给几项。 */
export type EditRequest = { old: string; new: string; all: boolean } | { edits: { old: string; new: string }[] };

/** 除 target 外的参数对不对，不对时回一句给模型的话。零 I/O。 */
export function editArgsIssue(args: Record<string, unknown>): string | undefined {
  if (given(args.baseHash) && !(typeof args.baseHash === 'string' && TEXT_HASH_RE.test(args.baseHash.trim()))) {
    return 'baseHash 是 read 首行给的 16 位文件指纹；不知道就不传。';
  }
  if (given(args.edits)) {
    const both = ['old', 'new', 'all'].filter((key) => given(args[key]));
    if (both.length > 0) {
      return `edits 与 old / new / all 二选一（同时给了 ${both.join('、')}）：改一处用 old + new，改几处全写进 edits。`;
    }
    // 每一项的形状（缺字段、多字段、类型）由通用校验说（schema.ts 的 checkArgs）。
    if (Array.isArray(args.edits)) {
      if (args.edits.length === 0) {
        return 'edits 是空的：至少给一项 {old, new}。';
      }
      const blank = args.edits.findIndex((e) => (e as { old?: unknown } | null)?.old === '');
      if (blank >= 0) {
        return `edits 第 ${blank + 1} 项的 old 是空的：给一段现有的、逐字相同的文字。`;
      }
    }
    return undefined;
  }
  if (typeof args.old !== 'string' || !args.old) {
    return 'old 是必填的，而且不能是空串：给一段现有的、逐字相同的文字。';
  }
  // `new` 允许是空串（删掉这一段），所以只校验类型不校验长度。
  if (typeof args.new !== 'string') {
    return 'new 是必填的：要替换成什么。删掉这一段就传空字符串。';
  }
  return undefined;
}

/** 参数 → 要改的那几处。形状由 {@link editArgsIssue} 与通用校验把过关之后才调。 */
export function editRequestOf(args: Record<string, unknown>): EditRequest {
  return given(args.edits)
    ? { edits: args.edits as { old: string; new: string }[] }
    : { old: args.old as string, new: args.new as string, all: args.all === true };
}

export function baseHashOf(args: Record<string, unknown>): string | undefined {
  return typeof args.baseHash === 'string' ? args.baseHash.trim() : undefined;
}

/**
 * 换行统一成 `\n`；照抄了 `annotations open` 那份带标记全文里的 `<a3>` 的：old 在 `region` 里原样对不上才去掉，
 * new 里 `file` 本来没有的去掉。`stripped` 是去掉了几个标记。
 */
export function cleanPair(raw: { old: string; new: string }, region: string, file: string): { old: string; new: string; stripped: number } {
  let oldText = raw.old.replace(/\r\n/g, '\n');
  let newText = raw.new.replace(/\r\n/g, '\n');
  let stripped = 0;
  if (hasAnnotationMarker(oldText) || hasAnnotationMarker(newText)) {
    if (!region.includes(oldText)) {
      const o = stripAnnotationMarkers(oldText, file);
      oldText = o.text;
      stripped += o.removed;
    }
    const n = stripAnnotationMarkers(newText, file);
    newText = n.text;
    stripped += n.removed;
  }
  return { old: oldText, new: newText, stripped };
}
