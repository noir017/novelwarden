/**
 * 内置编辑器「写作体检」要的那份词表（`checkTerms` 消息，类型在 `protocol/check.ts`），以及**这本书的禁用词从
 * 哪几份文件、按什么规则取**——写正文的生成链（`generation/generate.ts` 的 `planWriting`）与编辑器的体检都调
 * {@link readBannedTerms}，同一个函数、同一份输入，编辑器里标出来的与写完一章之后数的不会是两份词表。
 */
import { NovelProject } from '../model/project';
import { bannedTerms } from '../model/manuscriptCheck';
import { pickSections } from '../model/markdown';
import { readTextIfExists } from '../model/fs';
import { parseSensitiveWords } from '../model/sensitiveWords';
import type { CheckTermsView } from '../protocol/check';

/** 写作提示、章节体检和编辑器共用文风指南里的禁用词表。 */
export async function readBannedTerms(project: NovelProject): Promise<string[]> {
  const style = await project.readStyleGuide();
  return bannedTerms({ styleBanList: pickSections(style, ['禁用词表']).禁用词表 });
}

/** 编辑器的体检词表：禁用词 + 自定义敏感词表。读不到的当没有（第 1 条：绝不抛）。 */
export async function buildCheckTerms(project: NovelProject): Promise<CheckTermsView> {
  const banned = await readBannedTerms(project).catch(() => [] as string[]);
  const raw = await readTextIfExists(project.sensitivePath).catch(() => undefined);
  const list = parseSensitiveWords(raw);
  return {
    banned,
    sensitive: list.terms.map((t) => (t.replacement !== undefined ? { term: t.term, replacement: t.replacement } : { term: t.term })),
    sensitivePath: project.relPath(project.sensitivePath),
    sensitiveExists: raw !== undefined,
    sensitiveBad: list.bad.map((b) => ({ line: b.line, reason: b.reason })),
  };
}
