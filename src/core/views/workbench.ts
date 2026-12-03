/**
 * 工作区卡的内容：选定某一章时，悬停浮出该章细纲与篇幅信息（不占对话区空间）。
 */
import { basename } from 'node:path';
import { scoped } from '../runtime/logger';
import { NovelProject } from '../model/project';
import { PLOT_SECTION_KEYS, parsePlotFileName, plotContentHash } from '../model/plotFile';
import {
  CreationTarget,
  describeThinLore,
  describeThreadReminders,
  plotLabel,
  unrecordedBefore,
} from '../model/pipeline';
import { chapterOfPlotNo } from './pipeline';
import { thinLoreFor } from './lore';
import { threadReminders } from './threads';
import { WorkbenchSection, WorkbenchView } from '../protocol';

const log = scoped('工作区');

export async function buildWorkbench(
  project: NovelProject,
  target: CreationTarget
): Promise<WorkbenchView> {
  try {
    return await build(project, target);
  } catch (err) {
    log.warn('工作区卡取数失败', String(err));
    return { title: '全书 · 自由讨论', layer: '自由讨论', relPath: '', sections: [] };
  }
}

async function build(project: NovelProject, target: CreationTarget): Promise<WorkbenchView> {
  if (target.kind === 'book') {
    return {
      title: '全书 · 自由讨论',
      layer: '自由讨论',
      relPath: '',
      sections: [],
      empty: '直接输入问题自由讨论，或在下方选择某一章开始写正文。',
    };
  }

  const no = parsePlotFileName(basename(target.plotRelPath))?.no ?? 0;
  const plot = await project.resolvePlot(target.plotRelPath);
  const chapter = no > 0 ? chapterOfPlotNo(await project.listChapters(), no) : undefined;
  const head = plotLabel(no, plot?.title || chapter?.title);

  const book = await project.readBookConfig();
  const words = chapter?.wordCount ?? 0;
  const goal = plot?.targetWords ?? book.wordsPerChapter;
  const stale = !!chapter && !!plot?.writtenFrom && plotContentHash(plot) !== plot.writtenFrom;
  const thin =
    plot && !plot.sourceHash && words === 0 && (plot.lore?.length ?? 0) > 0 ? await thinLoreFor(project, [plot.no]) : [];
  const threads = no > 0 && words === 0 ? await threadReminders(project, [no]) : undefined;
  const notice = [
    thin.length > 0 ? describeThinLore('本章', thin.map((t) => t.name)) : '',
    threads ? describeThreadReminders('本章', threads.reminders, unrecordedBefore(threads.through, no)) : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    title: head,
    layer: '本章细纲',
    relPath: plot?.relPath ?? chapter?.relPath ?? '',
    sections: [
      {
        key: '篇幅',
        text: words === 0 ? '还没有正文' : goal ? `${words} / 约 ${goal} 字` : `${words} 字`,
      },
      ...(plot ? sectionsOf(plot.sections, PLOT_SECTION_KEYS) : []),
    ],
    warning: stale ? '这一章的细纲在正文写完（或同步）之后改过，现有正文可能已经与它对不上。' : undefined,
    ...(notice ? { notice } : {}),
    empty: plot ? undefined : '这一章没有细纲，写正文时模型只能照着前文往下编。',
  };
}

function sectionsOf(
  sections: Record<string, string>,
  keys: readonly string[]
): WorkbenchSection[] {
  const out: WorkbenchSection[] = [];
  for (const key of keys) {
    const text = (sections[key] ?? '').trim();
    if (text && text !== '（待补充）' && text !== '(待补充)') {
      out.push({ key, text });
    }
  }
  return out;
}
