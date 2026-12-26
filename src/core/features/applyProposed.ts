/**
 * 把机器改好的整份新版写回一份作者也在改的文件（角色卡、设定条目、重建的全文大纲、文风指南）。
 *
 * 新版是照**读到的那一版**写的，而等模型、排队、开着对比要几十秒到几分钟，作者可能在这期间存过这份文件——不带指纹直接写，
 * 他刚存的字就没了（第 3 条）。所以这里写盘一律带指纹（网关的守卫 8）：
 *
 * - 作者已经选了「直接采纳」（`over` 给的是生成新版时读到的原文）：盘上还是那一版就直接写；变过就不写，说一声，转成先对比。
 * - 其余的先对比，左边是此刻盘上的。点了采纳、开着对比的时候又被改过：拿最新的再比一次。
 *
 * 写之前先存一版历史，不受节流：换掉的是整份，刚存过一版、改动又小时平常那一道不存。
 *
 * 对比经 `serialize` 排队：几份同时分析完，同时弹三个 diff，作者不知道自己在看谁。
 */
import { getHost, plainVerdict } from '../host';
import { hash, readTextIfExists } from '../model/fs';
import { NovelProject } from '../model/project';
import { serialize } from '../runtime/concurrency';
import { Workspace, WsConflictError } from '../workspace';
import { snapshotNow } from '../workspace/history';

export interface ProposedTarget {
  relPath: string;
  /** 对比标题与提示里怎么称呼它（外面会再套一层「」）：角色名、`设定「停舟客栈」`。 */
  name: string;
  /** 没有对比能力的宿主上问的那一句。 */
  question: string;
}

/** 此刻盘上的原文。这期间被删掉、改了名就报错：在老位置上再写一份，删掉的又冒出来、改名的变成两份。 */
export async function readTarget(project: NovelProject, target: Pick<ProposedTarget, 'relPath' | 'name'>): Promise<string> {
  const text = await readTextIfExists(project.pathOf(target.relPath));
  if (text === undefined) {
    throw new Error(`「${target.name}」已经不在原来的位置（删掉了或改了名），没有写`);
  }
  return text;
}

/** 写回（见文件头）。写了是 `apply`；作者放弃是 `discard`，关掉对比、任务停了是 undefined，文件都不动。 */
export async function applyProposed(
  project: NovelProject,
  target: ProposedTarget,
  proposed: string,
  opts: { over?: string; signal?: AbortSignal } = {}
): Promise<'apply' | 'discard' | undefined> {
  /**
   * 盘上还是 `base` 那一版才写，返回写了没有。`review: false`：作者已经点过头，同一件事不问第二次。
   * 按原路径写，不按 slug 拼 `<slug>.md`：作者的文件若是 `林昭.MD`，那样会在旁边另起一份。
   */
  const writeOver = async (base: string): Promise<boolean> => {
    try {
      await snapshotNow(project, target.relPath);
      await new Workspace(project).write(target.relPath, { text: proposed }, { mode: 'overwrite', review: false, baseHash: hash(base) });
      return true;
    } catch (err) {
      if (err instanceof WsConflictError) {
        return false;
      }
      throw err;
    }
  };

  if (opts.over !== undefined) {
    await readTarget(project, target);
    if (await writeOver(opts.over)) {
      return 'apply';
    }
    getHost().toast(`「${target.name}」在等模型的时候被改过，没有直接写，请对比后决定。`);
  }
  return serialize(async () => {
    for (;;) {
      const current = await readTarget(project, target);
      const verdict = await ask(target, current, proposed);
      if (verdict !== 'apply') {
        return verdict;
      }
      if (opts.signal?.aborted) {
        return undefined;
      }
      if (await writeOver(current)) {
        return 'apply';
      }
      getHost().toast(`「${target.name}」在对比的时候又被改过，请照最新的再对比一次。`);
    }
  });
}

/**
 * 整份重写一个固定位置的文件（全文大纲、文风指南）：`agreed` 是作者点头时盘上的那一版，那时还没有这份文件是 undefined。
 * 盘上还是那一版就直接写、还没有就新建；这期间变过、冒出来的，先对比（{@link applyProposed}）。
 */
export async function replaceWhole(
  project: NovelProject,
  target: ProposedTarget,
  proposed: string,
  agreed: string | undefined,
  signal?: AbortSignal
): Promise<'apply' | 'discard' | undefined> {
  if ((await readTextIfExists(project.pathOf(target.relPath))) === undefined) {
    await new Workspace(project).write(target.relPath, { text: proposed }, { mode: 'create' });
    return 'apply';
  }
  return applyProposed(project, target, proposed, { over: agreed ?? '', signal });
}

async function ask(target: ProposedTarget, current: string, proposed: string): Promise<'apply' | 'discard' | undefined> {
  const host = getHost();
  if (host.reviewReplace) {
    return plainVerdict(await host.reviewReplace(target.name, current, proposed, target.relPath));
  }
  const pick = await host.confirm(target.question, ['采纳', '跳过'], { modal: true });
  return pick === '采纳' ? 'apply' : pick === '跳过' ? 'discard' : undefined;
}
