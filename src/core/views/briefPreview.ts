/**
 * 作者端「预览写前简报」（`protocol/briefPreview.ts`）：外部 agent 只传章号调 `brief` 拿到的原样，拆成块、数字数，摘出「省略」与
 * 「相关对象」各行。简报本身由 `tools/novel/brief.ts` 的 `previewBrief` 拼（同一套缺省、不给会话小本子，所以永远整份、不进去重的账）；
 * 这里只拆。只读、不调模型、不写盘（第 4 条）。
 */
import type { NovelProject } from '../model/project';
import type { BriefPreview, BriefPreviewSection } from '../protocol/briefPreview';
import { BriefForPreview, previewBrief } from '../tools/novel/brief';

/** 简报开头那一段（`# 第 N 章写前简报` 与新鲜度告警）在块表里的叫法。 */
export const BRIEF_HEAD_TITLE = '切片头';
const RELATED = '相关对象';
const OMITTED = '省略';

export async function buildBriefPreview(project: NovelProject, no: number): Promise<BriefPreview> {
  return splitBrief(no, await previewBrief(project, no));
}

/**
 * 按块拆（纯函数）：只认块间空行之后、标题以已知前缀开头的 `## ` 行——内联的 Markdown 标题已整体下移两级，正文里碰巧有的 `## ` 行
 * 也不在前缀表里，都不拆。一块的字数连标题与它后面的空行，各块加起来就是全文长度。
 */
export function splitBrief(no: number, brief: BriefForPreview): BriefPreview {
  const { text } = brief;
  const starts: { at: number; line: string; own: boolean }[] = [{ at: 0, line: BRIEF_HEAD_TITLE, own: false }];
  for (const m of text.matchAll(/\n\n## ([^\n]*)/g)) {
    const line = m[1];
    if (brief.titles.some((t) => line.startsWith(t))) {
      starts.push({ at: (m.index ?? 0) + 2, line, own: brief.ownTitles.some((t) => line.startsWith(t)) });
    }
  }
  const sections: BriefPreviewSection[] = [];
  let omitted: string[] = [];
  let related: string[] = [];
  starts.forEach((s, i) => {
    const end = starts[i + 1]?.at ?? text.length;
    const title = s.line.replace(/（.*$/u, '');
    sections.push({ title, chars: end - s.at, ...(s.own ? { own: true as const } : {}) });
    if (title === OMITTED || title === RELATED) {
      const lines = text
        .slice(s.at, end)
        .split('\n')
        .slice(1)
        .map((l) => l.trim().replace(/^- /u, ''))
        .filter(Boolean);
      if (title === OMITTED) {
        omitted = lines;
      } else {
        related = lines;
      }
    }
  });
  const ownChars = sections.filter((s) => s.own).reduce((n, s) => n + s.chars, 0);
  return { chapter: no, text, maxChars: brief.maxChars, used: text.length - ownChars, ownChars, sections, omitted, related };
}
