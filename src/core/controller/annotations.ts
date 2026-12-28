/**
 * 批注的后端一半（格式在 `model/annotation.ts`，读在 `views/annotations.ts`，写在 `features/annotations.ts`，消息在
 * `protocol/annotations.ts`）：编辑区要一份文件的批注、面板要全书的、作者加 / 改 / 删一条。
 *
 * **不调模型**（第 4 条）。写都经网关（存历史版本）；作者点的那一下就是要改的全部，所以不弹覆盖审阅。
 * 做完广播那一份的新批注（两个视图、两块编辑区都认），不必等文件监听转一圈。
 */
import type { ChatController } from './index';
import { describeError, scoped } from '../runtime/logger';
import type { AnnotationOp, AnnotationOverviewFile } from '../protocol/annotations';
import { parseAnnotationDoc } from '../model/annotation';
import { hash } from '../model/fs';
import { annotatableReason, listAnnotationFiles, readRaw } from '../views/annotations';
import { describeEditorFile } from '../views/editorLabel';
import {
  addAnnotationTo,
  clearAnnotations,
  closeAnnotation,
  editAnnotation,
  reanchorAnnotation,
  reopenAnnotation,
  resolveAnnotation,
} from '../features/annotations';
import { normalizeRel } from '../workspace/kind';

const log = scoped('批注');

/** 一份文件的批注（不定位：前端按编辑区里的字找）。`have` 对得上只回指纹。 */
export async function sendAnnotations(c: ChatController, path: string, opts: { requestId?: string; have?: string } = {}): Promise<void> {
  const target = normalizeRel(path) ?? path;
  const raw = annotatableReason(c.project, target) ? '' : ((await readRaw(c.project, c.project.annotationPathFor(target))) ?? '');
  const sig = hash(raw);
  c.post({
    type: 'annotations',
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
    path: target,
    sig,
    ...(opts.have === sig ? {} : { items: parseAnnotationDoc(raw).items }),
  });
}

/** 面板「全书」那一页。 */
export async function sendAnnotationsOverview(c: ChatController, requestId: string): Promise<void> {
  const files: AnnotationOverviewFile[] = (await listAnnotationFiles(c.project, c.workspace)).map((f) => ({
    path: f.target,
    label: labelOf(c, f.target),
    ...(f.targetMissing ? { missing: true } : {}),
    items: f.items.map(({ hit, ...item }) => ({
      ...item,
      ...(hit ? { hit: { para: hit.para, state: hit.state, text: hit.text } } : {}),
    })),
  }));
  c.post({ type: 'annotationsOverview', requestId, files });
}

function labelOf(c: ChatController, rel: string): string {
  try {
    const label = describeEditorFile(c.project, rel);
    return label.tag ? `${label.tag} · ${label.title}` : label.title;
  } catch {
    return rel;
  }
}

/** 加、改、删、重新圈定一条。出错回一句给前端（它 toast），不抛。 */
export async function annotationOp(c: ChatController, requestId: string, path: string, op: AnnotationOp): Promise<void> {
  const target = normalizeRel(path) ?? path;
  let ok = false;
  try {
    let id: string | undefined;
    switch (op.kind) {
      case 'add':
        id = await addAnnotationTo(c.workspace, c.project, target, { mode: op.mode, note: op.note, quote: op.quote, start: op.start, end: op.end });
        log.info(`在 ${target} 上加了批注 ${id}（${op.mode}）`);
        break;
      case 'edit':
        await editAnnotation(c.workspace, c.project, target, op.id, { mode: op.mode, note: op.note });
        break;
      case 'close':
        await closeAnnotation(c.workspace, c.project, target, op.id);
        log.info(`${target} 的批注 ${op.id} 删掉了`);
        break;
      case 'clear': {
        const n = await clearAnnotations(c.workspace, c.project, target);
        log.info(`${target} 的 ${n} 条批注清空了`);
        break;
      }
      case 'resolve':
        await resolveAnnotation(c.workspace, c.project, target, op.id);
        log.info(`${target} 的批注 ${op.id} 已标为已解决`);
        break;
      case 'reopen':
        await reopenAnnotation(c.workspace, c.project, target, op.id);
        log.info(`${target} 的批注 ${op.id} 已重新打开`);
        break;
      case 'reanchor':
        await reanchorAnnotation(c.workspace, c.project, target, op.id, { quote: op.quote, start: op.start, end: op.end });
        log.info(`${target} 的批注 ${op.id} 重新圈定`);
        break;
    }
    c.post({ type: 'annotationOpDone', requestId, path: target, ok: true, ...(id ? { id } : {}) });
    ok = true;
  } catch (err) {
    const error = describeError(err);
    log.warn(`批注没改成：${target}`, error);
    c.post({ type: 'annotationOpDone', requestId, path: target, ok: false, error });
  }
  await sendAnnotations(c, target);
  if (ok) {
    await c.pushState({ dedupe: true });
  }
}
