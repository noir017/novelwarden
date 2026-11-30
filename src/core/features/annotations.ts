/**
 * 批注的写（格式与定位在 model/annotation.ts，读在 views/annotations.ts）。界面（`controller/annotations.ts`）与 MCP 工具
 * （`tools/novel/annotations.ts`）都调这里，**不为外部 agent 另开一条路**。
 *
 * 一律经网关 `write`（存历史版本、外部 agent 那一步的改动账记得到，第 7 / 25 条），`review: false`——作者点的那一下、
 * agent 回的那句话就是这一次要改的全部，覆盖之前没有什么可审的；带读到时的 hash 当乐观锁。同一份批注文件的写在进程里
 * 排队（作者在面板上点「完成」的同时 agent 正回话，后一个读到的是前一个写完的）。不调模型（第 4 条）。
 */
import type { NovelProject } from '../model/project';
import {
  ANNOTATION_NOTE_MAX,
  AUTHOR_NAME,
  Annotation,
  AnnotationAnchor,
  AnnotationDoc,
  AnnotationMode,
  addAnnotation,
  findAnnotation,
  modeSpec,
  parseAnnotationDoc,
  removeAnnotation,
  renderAnnotationDoc,
  replyAnnotation,
} from '../model/annotation';
import { hash } from '../model/fs';
import { Workspace, normalizeRel } from '../workspace';
import { annotatableReason, readRaw } from '../views/annotations';
import { snapshotNow } from '../workspace/history';

// ---------------------------------------------------------------- 写

const queues = new Map<string, Promise<unknown>>();

/** 同一份批注文件的改动排队：读此刻的 → 改 → 写回。`edit` 报 `changed: false` 时不写盘。`snapshot`：写之前跳过节流存一版。 */
async function mutate<T>(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  edit: (doc: AnnotationDoc) => { changed: boolean; value: T },
  opts: { snapshot?: boolean } = {}
): Promise<T> {
  const target = normalizeRel(targetRel);
  const why = annotatableReason(project, targetRel);
  if (!target || why) {
    throw new Error(why ?? `路径不在工程里：${targetRel}`);
  }
  const rel = project.annotationPathFor(target);
  const key = project.pathOf(rel);
  const run = async (): Promise<T> => {
    const raw = await readRaw(project, rel);
    const doc = parseAnnotationDoc(raw ?? '');
    const { changed, value } = edit(doc);
    if (changed) {
      if (opts.snapshot && raw !== undefined) {
        // 删掉一条（完成）：跳过节流强制存一版——历史版本的节流按「改了几个字」算，一条短批注总在门槛以下，
        // 不强制的话点完成之后就找不回来了。存不下不挡（snapshotNow 绝不抛）。
        await snapshotNow(project, rel);
      }
      await ws.write(
        rel,
        { text: renderAnnotationDoc(target, doc) },
        raw === undefined ? { mode: 'create' } : { mode: 'overwrite', review: false, baseHash: hash(raw) }
      );
    }
    return value;
  };
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(run, run);
  const settled = next.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) {
      queues.delete(key);
    }
  });
  return next;
}

/** 加一条批注（作者在编辑器里批的）。返回它的编号。 */
export async function addAnnotationTo(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  input: AnnotationAnchor & { mode: AnnotationMode; note?: string },
  now = new Date()
): Promise<string> {
  const note = (input.note ?? '').trim();
  if (modeSpec(input.mode).needsNote && !note) {
    throw new Error(`「${modeSpec(input.mode).label}」要写一句说明。`);
  }
  if (!input.quote.trim()) {
    throw new Error('没有选中要批的字。');
  }
  return mutate(ws, project, targetRel, (doc) => ({
    changed: true,
    value: addAnnotation(doc, { ...input, note }, now).id,
  }));
}

/** 作者改一条的模式或说明。 */
export async function editAnnotation(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  id: string,
  patch: { mode?: AnnotationMode; note?: string }
): Promise<void> {
  await mutate(ws, project, targetRel, (doc) => {
    const item = mustFind(doc, id, targetRel);
    const mode = patch.mode ?? item.mode;
    const note = patch.note === undefined ? item.note : patch.note.trim().slice(0, ANNOTATION_NOTE_MAX);
    if (modeSpec(mode).needsNote && !note) {
      throw new Error(`「${modeSpec(mode).label}」要写一句说明。`);
    }
    const changed = mode !== item.mode || note !== item.note;
    item.mode = mode;
    item.note = note;
    return { changed, value: undefined };
  });
}

/**
 * 回一句话。`who` 是 {@link AUTHOR_NAME} 时是作者回的（回到「待处理」，轮到 agent），否则是 agent 回的（变成「等你看」）。
 * 返回这一条现在的样子。
 */
export async function replyToAnnotation(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  id: string,
  who: string,
  text: string,
  now = new Date()
): Promise<Annotation> {
  return mutate(ws, project, targetRel, (doc) => {
    const item = mustFind(doc, id, targetRel);
    replyAnnotation(item, who, text, now);
    return { changed: true, value: { ...item, replies: [...item.replies] } };
  });
}

/** 作者点「完成」（或删掉）：这一条从文件里移掉，旧版在历史版本里。 */
export async function closeAnnotation(ws: Workspace, project: NovelProject, targetRel: string, id: string): Promise<void> {
  await mutate(ws, project, targetRel, (doc) => {
    mustFind(doc, id, targetRel);
    return { changed: removeAnnotation(doc, id), value: undefined };
  }, { snapshot: true });
}

/**
 * 编辑器保存时顺手把批注跟上改过的字（作者在批过的句子里改了几个字，批注记的原文换成现在那一段）。
 * 只换给了的、与磁盘上不一样的那几条；一条都没变不写盘。
 */
export async function reanchorAnnotations(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  updates: readonly ({ id: string } & AnnotationAnchor)[]
): Promise<number> {
  if (updates.length === 0) {
    return 0;
  }
  return mutate(ws, project, targetRel, (doc) => {
    let n = 0;
    for (const u of updates) {
      const item = findAnnotation(doc, u.id);
      if (!item || !u.quote.trim()) {
        continue;
      }
      if (item.quote !== u.quote || item.before !== u.before || item.after !== u.after) {
        item.quote = u.quote;
        item.before = u.before;
        item.after = u.after;
        n++;
      }
    }
    return { changed: n > 0, value: n };
  });
}

function mustFind(doc: AnnotationDoc, id: string, targetRel: string): Annotation {
  const item = findAnnotation(doc, id);
  if (!item) {
    throw new Error(`${targetRel} 上没有编号 ${id} 的批注（可能已经被作者点了完成）。`);
  }
  return item;
}

export { AUTHOR_NAME };
