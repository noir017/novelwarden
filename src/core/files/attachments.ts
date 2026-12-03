import { PickChoice } from '../host';
import { NovelProject } from '../model/project';
import { loreBrief } from '../model/loreFile';
import { Attachment, AttachmentKind } from '../model/session';
import { normalizeRel } from '../workspace/kind';

/**
 * 构建 @ 引用的候选列表；展示与选择交给 Host.pick。
 * 「浏览工作区」入口只存在于插件的 QuickPick 实现里（Host.browseFile）。
 */
export async function listAttachmentChoices(project: NovelProject): Promise<PickChoice<Attachment>[]> {
  const choices: PickChoice<Attachment>[] = [];

  const chapters = await project.listChapters();
  for (const c of [...chapters].reverse()) {
    choices.push({
      label: `${String(c.order).padStart(3, '0')} ${c.title}`,
      description: `${c.wordCount} 字`,
      detail: c.relPath,
      group: '章节',
      value: fileAttachment('chapter', `第${c.order}章 ${c.title}`, c.relPath),
    });
  }

  // 草稿单列一组。**只列磁盘上已存在的**——没建过草稿的章节列出来只会是
  // 一堆点了报错的空条目。草稿永远不自动进上下文，想用就在这里手动挑。
  const draftPaths = await project.listDraftPaths();
  for (const c of [...chapters].reverse()) {
    const draft = project.draftRelPathFor(c.relPath);
    if (!draft || !draftPaths.has(draft)) {
      continue;
    }
    choices.push({
      label: `${String(c.order).padStart(3, '0')} ${c.title} · 草稿`,
      detail: draft,
      group: '草稿',
      value: fileAttachment('file', `第${c.order}章 ${c.title} · 草稿`, draft),
    });
  }

  for (const card of await project.listCharacters()) {
    choices.push({
      label: card.name,
      description: card.tags.join(' · '),
      detail: card.relPath,
      group: '角色',
      value: fileAttachment('character', `角色 ${card.name}`, card.relPath),
    });
  }

  for (const entry of await project.listLore()) {
    choices.push({
      label: entry.title,
      // 一句话简介比关键词更说得清这是什么；都没有才退回关键词。
      description: loreBrief(entry) || entry.keywords.join('/'),
      detail: entry.relPath,
      group: '设定',
      value: fileAttachment('lore', `设定 ${entry.title}`, entry.relPath),
    });
  }

  const styleRel = project.relPath(project.stylePath);
  choices.push({
    label: '文风指南',
    detail: styleRel,
    group: '其他',
    value: fileAttachment('file', '文风指南', styleRel),
  });

  return choices;
}

function fileAttachment(kind: AttachmentKind, label: string, relPath: string): Attachment {
  return { id: `${kind}:${relPath}`, kind, label, relPath };
}

/**
 * 对话页从内置编辑器（独立版）带上来的一处选区 → 附件。存快照：选的时候是那个样子，之后文件改了
 * 不该让历史对话跟着变。id 与名字和插件壳读 VS Code 选区的那一份（shells/vscode/attachments.ts）一个样：
 * 同一处选区重复添加时 id 相同，前端去重。路径越界（绝对路径、`..`）就只留文字，不留一个点不开的路径。
 */
export function selectionAttachmentOf(relPath: string, text: string, range: { start: number; end: number }): Attachment {
  const rel = normalizeRel(relPath);
  if (!rel) {
    return { id: `sel:${Date.now().toString(36)}`, kind: 'selection', label: '选区', text };
  }
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  return {
    id: `sel:${rel}:${range.start}-${range.end}`,
    kind: 'selection',
    label: `${name}:${range.start}-${range.end}`,
    relPath: rel,
    range: { start: range.start, end: range.end },
    text,
  };
}
