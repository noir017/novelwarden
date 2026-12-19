/**
 * 程序按格式直接拆（2026-12-19 起）：干活的模型照提示词的格式写自然语言，各步按小标题与条目行把它拆成转写合同那份 JSON
 * 的样子（`TranscribeSpec.parse`），交给 features/transcribe.ts 照转写出来的一样过查（照抄、解码）。拆不准就交回
 * undefined，由转写模型兜底——宁可多转一次，不能拆错。各步的拆法挨着各自的规格，这里只放与哪一步无关的那几样。
 */
import { normalizeSectionKey, splitSections } from '../model/markdown';
import { stripCodeFence } from './parse';

/**
 * 原文按「## 小节」切开，小节名归一（{@link normalizeSectionKey}）后作键。小标题之前还写了别的（开场白、解释）交回
 * undefined：照格式写的不会有，有就说明这一次没照格式，交给转写。
 */
export function formatSections(source: string): Map<string, string> | undefined {
  const out = new Map<string, string>();
  for (const [name, body] of splitSections(stripCodeFence(source))) {
    if (name === '') {
      if (body.trim()) {
        return undefined;
      }
      continue;
    }
    out.set(normalizeSectionKey(name), body);
  }
  return out;
}

/** 整行只写了「无」（含括号、句号）。 */
export const NONE_ITEM = /^[（(]?\s*(?:无|没有|暂无)\s*[)）]?[。.]?$/u;

/** 条目行的行首：「- 」「* 」「• 」，或编号「1.」「1、」「1）」。 */
const ITEM_HEAD = /^\s*(?:[-*•]|\d+\s*[.、)）])\s*/u;

/**
 * 一节里的条目：一行一条，去掉行首的「- 」或编号；空行与「无」不要。有一行不是条目行（行首没有「- 」也不是编号）交回
 * undefined——那是这一节没照格式写，交给转写。
 */
export function itemsOf(section: string): string[] | undefined {
  const out: string[] = [];
  for (const raw of section.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || NONE_ITEM.test(line)) {
      continue;
    }
    const head = ITEM_HEAD.exec(line);
    if (!head) {
      return undefined;
    }
    // 加粗记号不是内容（「**林昭**（阿昭）」），留着会让姓名带上星号。
    const item = line.slice(head[0].length).replace(/\*\*|__/g, '').trim();
    if (item && !NONE_ITEM.test(item)) {
      out.push(item);
    }
  }
  return out;
}

/** 去掉最外面那一对「」（没有就原样）。 */
export function unquoteCorner(s: string): string {
  const t = s.trim();
  const m = /^「([\s\S]*)」$/u.exec(t);
  return m ? m[1] : t;
}
