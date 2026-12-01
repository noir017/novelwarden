/**
 * 批注的写（格式与定位在 model/annotation.ts，读在 views/annotations.ts）。界面（`controller/annotations.ts`）与 MCP 工具
 * （`tools/novel/annotations.ts`）都调这里，**不为外部 agent 另开一条路**。
 *
 * 一律经网关 `write`（存历史版本、外部 agent 那一步的改动账记得到，第 7 / 25 条），`review: false`——作者点的那一下、
 * agent 回的那句话就是这一次要改的全部，覆盖之前没有什么可审的；带读到时的 hash 当乐观锁。同一份批注文件的写与「正文写盘时
 * 批注跟着挪」排同一个队（`workspace/annotationFollow.ts`）。不调模型（第 4 条）。
 *
 * 正文改了之后批注的位置由网关挪（同上），这里不管；作者「重新圈定」一条（{@link reanchorAnnotation}）是唯一手动改位置的口子。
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
  hasPosition,
  locateAnnotation,
  modeSpec,
  parseAnnotationDoc,
  removeAnnotation,
  renderAnnotationDoc,
  replyAnnotation,
  setAnchor,
} from '../model/annotation';
import { hash } from '../model/fs';
import { Workspace, normalizeRel } from '../workspace';
import { withAnnotationLock } from '../workspace/annotationFollow';
import { annotatableReason, readRaw } from '../views/annotations';
import { snapshotNow } from '../workspace/history';

// ---------------------------------------------------------------- 写

/**
 * 同一份批注文件的改动排队：读此刻的 → 改 → 写回。`edit` 报 `changed: false` 时不写盘。`snapshot`：写之前跳过节流存一版。
 * 要写的时候顺手把旧格式（没有位置、记前后文）的几条按被批文件此刻的字定位好，换成位置。
 */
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
  return withAnnotationLock(project.pathOf(rel), async (): Promise<T> => {
    const raw = await readRaw(project, rel);
    const doc = parseAnnotationDoc(raw ?? '');
    const { changed, value } = edit(doc);
    if (changed) {
      await migrateLegacy(ws, target, doc);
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
  });
}

/** 旧格式的几条（只有前后文）按被批文件此刻的字定位，找到的换成位置。读不到被批文件就原样留着。 */
async function migrateLegacy(ws: Workspace, target: string, doc: AnnotationDoc): Promise<void> {
  const legacy = doc.items.filter((item) => !hasPosition(item) && item.quote);
  if (legacy.length === 0) {
    return;
  }
  let text: string;
  try {
    text = (await ws.read(target)).text.replace(/\r\n?/g, '\n');
  } catch {
    return;
  }
  for (const item of legacy) {
    const hit = locateAnnotation(text, item);
    if (hit) {
      setAnchor(item, { quote: text.slice(hit.start, hit.end), start: hit.start, end: hit.end });
    }
  }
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

/** 作者「重新圈定」一条：圈住编辑区里选中的那段（原文改得认不出了、圈错了地方）。 */
export async function reanchorAnnotation(
  ws: Workspace,
  project: NovelProject,
  targetRel: string,
  id: string,
  anchor: AnnotationAnchor
): Promise<void> {
  if (!anchor.quote.trim() || !hasPosition(anchor)) {
    throw new Error('没有选中要圈的字。');
  }
  await mutate(ws, project, targetRel, (doc) => {
    const item = mustFind(doc, id, targetRel);
    const changed = item.quote !== anchor.quote || item.start !== anchor.start || item.end !== anchor.end;
    setAnchor(item, anchor);
    return { changed, value: undefined };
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
