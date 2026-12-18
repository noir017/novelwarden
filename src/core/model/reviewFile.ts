/**
 * 审核指南 `.novelwarden/review.md`：这本书专属的审核条目（反例、踩坑清单、必查项），**只给审核 agent 看**。
 *
 * **纯数据 + 纯函数、零 import**，与 settingFile.ts 同类；路径在 model/project.ts（`reviewPath`），小节表经
 * tools/novel/locator.ts 的 `SECTIONS_OF` 接进 read / write / edit（`review#逻辑审核`）。
 *
 * ## 写审隔离（硬红线）
 *
 * 写手看到审核指南里的反例，等于把「别这么写」的样本塞进它的上下文——反例会被模仿，踩坑清单会被拿来对答案。
 * 所以这份文件**不在生成链上**：`context/`（三套配方、写前简报 `brief`）与 `generation/`（单章生成、写作体检
 * `manuscriptCheck` / 禁用词）一个字都不读它，`search` 缺省也不搜它（点名 `kinds=review` 才搜）。
 * tests/contract/reviewIsolation.test.js 守着。
 *
 * ## 可选文件
 *
 * 新工程不建它（初始化模板里没有）；作者在工程页点「审核指南」、或 agent `write target=review` 时才按 {@link REVIEW_TEMPLATE} 建。
 * 两节之外作者自己加的小节、节里的 `###` 子标题原样留着（审核条目是自由文本，不校验格式）。
 */

/** 文件名（在元数据目录下）。 */
export const REVIEW_FILE_NAME = 'review.md';

/** 界面与工具回执上的称呼。 */
export const REVIEW_DOC_LABEL = '审核指南';

/** 两个原生小节，**按标准顺序**：逻辑（剧情、设定、时间线、动机）在前，语感（语言、节奏、AI 腔）在后。 */
export const REVIEW_SECTION_KEYS = ['逻辑审核', '语感审核'] as const;

/** 新建时的模板：两节都是占位（`（待补充）`，`hasContent` 不算内容），按节 `mode=create` 写得进去。 */
export const REVIEW_TEMPLATE = `# 审核指南

> 只给审核 agent 看的本书专属审核条目（反例、踩坑清单、必查项）。写前简报与写正文都不读这份文件，写手看不到。
> 「逻辑审核」写剧情、设定、时间线、人物动机上要查的；「语感审核」写语言、节奏、AI 腔上要查的。

## 逻辑审核

（待补充）

## 语感审核

（待补充）
`;

/** 占位不算内容（与 `model/markdown.ts` 的 `hasContent` 同一个口径；这里零 import，抄一份最小的）。 */
function filled(text: string): boolean {
  const t = text.trim();
  return t !== '' && t !== '（待补充）' && t !== '(待补充)';
}

/**
 * 审核指南写了没有：`missing` 文件不在，`template` 在但两节都还是空的（或只有占位），`written` 至少一节有字。
 * 只认 `##` / `###` 标题下到下一个同级标题之间的字；frontmatter、H1、引用说明不算。绝不抛。
 */
export function reviewState(text: string | undefined): 'missing' | 'template' | 'written' {
  if (text === undefined) {
    return 'missing';
  }
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const norm = (s: string) => s.replace(/[\s·・、,，.。:：/-]/g, '');
  const keys = REVIEW_SECTION_KEYS.map(norm);
  let current: string[] | undefined;
  let level = 0;
  for (const line of lines) {
    const h = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (h && (current === undefined || h[1].length <= level)) {
      if (current && filled(current.join('\n'))) {
        return 'written';
      }
      current = keys.includes(norm(h[2])) && h[1].length >= 2 ? [] : undefined;
      level = h[1].length;
      continue;
    }
    current?.push(line);
  }
  return current && filled(current.join('\n')) ? 'written' : 'template';
}
