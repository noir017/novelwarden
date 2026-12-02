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
import * as fs from 'node:fs';
import * as path from 'node:path';
import { kindOfPath, normalizeRel } from '../../workspace';
import type { PathKind } from '../../workspace';
import { NOVEL_DIR, type NovelProject } from '../../model/project';
import { SETTING_DOC_LABEL } from '../../model/pipeline';

/** 覆盖审阅框上显示的名字。 */
export function describeForReview(path: PathKind, rel: string): string {
  const no = path.no;
  switch (path.kind) {
    case 'setting':
      return path.doc ? SETTING_DOC_LABEL[path.doc] : '小说配置';
    case 'outline':
      return '情节大纲';
    case 'style':
      return '文风指南';
    case 'globalSummary':
      return '全文大纲';
    case 'threads':
      return `叙事线 ${rel}`;
    case 'skill':
      return rel.endsWith('skills.json') ? '技能的阶段绑定' : `技能 ${rel}`;
    case 'sensitive':
      return '敏感词表';
    case 'annotation':
      return `批注 ${rel}`;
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

/** 参数取字符串，其余一律当没给。模型偶尔会塞个 null 进来。 */
export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 工具层的元数据目录兼容映射：未迁移的旧工程实际目录是 `.novelforge/` 或 `.novel/`，
 * 而工具文档统一写 `.novelwarden/...`。当调用方传入 `.novelwarden` 或 `.novelwarden/...`，
 * 且当前工程实际用旧目录、工程根下也不存在真正的 `.novelwarden/` 时，自动把前缀映射为
 * `project.novelDirName`——不修改磁盘目录，也不静默新建 `.novelwarden/`（AGENTS 第 3 条）。
 */
export function resolveToolPath(project: NovelProject, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return '';
  }
  const actualDir = project.novelDirName;
  if (actualDir === NOVEL_DIR) {
    return trimmed;
  }
  const norm = normalizeRel(trimmed);
  if (!norm || (norm !== NOVEL_DIR && !norm.startsWith(`${NOVEL_DIR}/`))) {
    return trimmed;
  }
  if (fs.existsSync(path.join(project.root, NOVEL_DIR))) {
    return trimmed;
  }
  return norm === NOVEL_DIR ? actualDir : `${actualDir}${norm.slice(NOVEL_DIR.length)}`;
}
