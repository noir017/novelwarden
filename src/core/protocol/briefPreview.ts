/**
 * 作者端「预览写前简报」要的那一份：外部 agent 写第 N 章正文前调 `brief chapter=N` 拿到的原样，按块拆开的字数，与「省略」「相关对象」各行。
 *
 * 工程页章节行右键「预览写前简报」时前端发 `requestBriefPreview`，后端回 `briefPreview`（同一个 `requestId`）——按需要、不常驻推送。
 * 构建见 `views/briefPreview.ts`（简报本身是 `tools/novel/brief.ts` 的 `previewBrief`）：只读、不调模型、不写盘，也不进 MCP 会话的
 * 去重账（作者看的永远是整份）。前端只画（`media/src/view/briefPreview.ts`）。
 */

/** 简报里的一块（切片头、各 `## ` 块、前文正文、「相关对象」、「省略」）。 */
export interface BriefPreviewSection {
  /** 块名（`## ` 后面那一行去掉括号里的说明）；切片头叫「切片头」。 */
  title: string;
  /** 连标题与块间空行共几个字。 */
  chars: number;
  /** 前文正文：独立预算，不占 maxChars。 */
  own?: true;
}

export interface BriefPreview {
  chapter: number;
  /** 外部 agent 拿到的原样（Markdown）。 */
  text: string;
  /** 字数预算（工具的缺省）。 */
  maxChars: number;
  /** 预算内用了几个字（不含前文正文）。 */
  used: number;
  /** 前文正文另占几个字（独立预算）。 */
  ownChars: number;
  /** 按输出顺序。 */
  sections: BriefPreviewSection[];
  /** 「省略」逐行（去掉行首 `- `）；没有是空数组。 */
  omitted: string[];
  /** 「相关对象」逐行（去掉行首 `- `）。 */
  related: string[];
}
