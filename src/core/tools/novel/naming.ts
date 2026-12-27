/**
 * 路径 → 说给作者听的名字。**三个框共用一份**。
 *
 * 覆盖审阅那个框（`workspace.write` 的 `what`）、动手前的确认框
 * （工具自报的 `intent`）、以及采纳写入那条路，说的是同一份东西——
 * 「第 12 章的细纲」。三处各写各的话，作者就会在两个框里看到同一份东西的
 * 两个名字，然后不确定它们是不是一回事。
 *
 * 措辞逐字沿用采纳路径（`generation/accept.ts`）。
 */
import { kindOfPath } from '../../workspace';
import type { PathKind } from '../../workspace';
import type { NovelProject } from '../../model/project';
import { SETTING_DOC_LABEL } from '../../model/pipeline';
import { REVIEW_DOC_LABEL } from '../../model/reviewFile';

/** 覆盖审阅框上显示的名字。 */
export function describeForReview(path: PathKind, rel: string): string {
  const no = path.no;
  switch (path.kind) {
    case 'setting':
      return path.doc ? SETTING_DOC_LABEL[path.doc] : '小说配置';
    case 'style':
      return '文风指南';
    case 'review':
      return REVIEW_DOC_LABEL;
    case 'globalSummary':
      return '全文大纲';
    case 'threads':
      return `叙事线 ${rel}`;
    case 'sensitive':
      return '敏感词表';
    case 'annotation':
      return `批注 ${rel}`;
    case 'ledger':
      return no === undefined ? `履历 ${rel}` : `第 ${no} 章的履历`;
    case 'plot':
      return no === undefined ? '这一章的细纲' : `第 ${no} 章的细纲`;
    case 'chapter':
      return no === undefined ? '这一章' : `第 ${no} 章`;
    case 'character':
      return `角色卡 ${rel}`;
    case 'lore':
      return `设定 ${rel}`;
    case 'draft':
      return `草稿 ${rel}`;
    default:
      return rel;
  }
}

/**
 * 确认框上显示的名字。**零 I/O**（`kindOfPath` 是纯函数），所以确认框上的
 * 名字与随后 diff 上的名字逐字一致。
 *
 * 拿不到 project（纯单测）时退回路径本身——名字变糙，但不会因为少一个参数
 * 就说不出这一步要动哪份东西。
 */
export function describePath(rel: string, project?: NovelProject): string {
  if (!rel) {
    return '（没给路径）';
  }
  return project ? describeForReview(kindOfPath(project, rel), rel) : rel;
}

/** 摘一段短的进确认框。整段正文摊在框里没人读得完。 */
export function clip(value: string, max = 60): string {
  const one = value.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/** 这个参数给没给（`null` 当没给，与 `schema.ts` 的 `checkArgs` 同一个口径）。几组参数二选一时用。 */
export function given(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** 参数取字符串，其余一律当没给。模型偶尔会塞个 null 进来。 */
export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 章号参数：≥ 1 的整数，其余一律当没给（undefined）。`brief` / `sync` / `check` 的 `chapter` 与 MCP 执行端记
 * 「这一会话查过哪几章 brief」共用这一把尺子。第 0 章（楔子）只能读和改，不进这几个工具（设计稿 9.2 第 2 条）。
 */
export function chapterArg(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}
