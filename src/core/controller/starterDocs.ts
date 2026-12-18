/**
 * 可选的固定文档「点开就有」：敏感词表、审核指南这类新工程不建、作者用到才建的文件，**打开时不在就先按模板建一份**。
 *
 * - 建走网关（`workspace.write`，`mode: 'create'`：同名报错、不覆盖，第 3 / 7 条）；刚好在这一刻别处建了它（`exists`）照样
 *   打开那一份，不盖掉。新建是作者点的那一下（文件本来不在，没有可覆盖的），所以不弹覆盖审阅；之后保存走编辑器的乐观锁。
 * - 只认 {@link STARTER_TEMPLATES} 登记过的种类（`kindOfPath`，与网关同一张表），别的路径原样交给宿主——不在的照旧报「找不到」。
 * - 还不是小说工程（没有元数据目录）时不建：不因为点了一下就凭空长出 `.novelwarden/`（第 3 条）。
 *
 * 敏感词表的「编辑敏感词表…」（`check.ts`）与工程页「审核指南」那一行、内置编辑器打开这两份路径，都走这一个函数。
 */
import type { ChatController } from './index';
import { exists } from '../model/fs';
import { SENSITIVE_TEMPLATE } from '../model/sensitiveWords';
import { REVIEW_TEMPLATE } from '../model/reviewFile';
import { scoped } from '../runtime/logger';
import { WsError } from '../workspace/guard';
import { kindOfPath } from '../workspace/kind';
import type { ArtifactKind } from '../workspace/kind';

const log = scoped('面板');

/** 点开就有的种类 → 新建时的模板。要再加一种可选文档，登记在这里即可。 */
const STARTER_TEMPLATES: Partial<Record<ArtifactKind, string>> = {
  sensitive: SENSITIVE_TEMPLATE,
  review: REVIEW_TEMPLATE,
};

/**
 * `rel` 是登记过的可选文档、工程已初始化且文件不在时，按模板经网关建好。建了返回 true；不归这里管、已存在、
 * 别处抢先建了都是 false。其余写盘错误照常抛给调用方。
 */
export async function ensureStarterDoc(c: ChatController, rel: string): Promise<boolean> {
  const info = kindOfPath(c.project, rel);
  const template = STARTER_TEMPLATES[info.kind];
  if (template === undefined || info.rel === undefined) {
    return false;
  }
  if (!(await c.project.isInitialized()) || (await exists(c.project.pathOf(info.rel)))) {
    return false;
  }
  try {
    await c.workspace.write(info.rel, { text: template }, { mode: 'create' });
    log.info(`新建了 ${info.rel}`, '可选文档第一次打开，按模板建了一份');
    return true;
  } catch (err) {
    if (err instanceof WsError && err.code === 'exists') {
      return false;
    }
    throw err;
  }
}
