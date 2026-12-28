/**
 * 工程页「清理候选稿…」（章节组右键，零调用）：候选稿只追加、放弃也只是打个标，用久了越攒越多；删东西是作者的事
 * （第 25 条：不给外部 agent 删除），所以入口只在工程页。
 *
 * 扫 → 弹框说清各有几份 → 整份搬进回收站（第 6 条）→ 报结果。缺省那颗按钮只清写回了的和放弃了的；还在进行中的、
 * 索引坏了的单列出来，要点「全部清理」才动。弹框开着的时候外部 agent 可能还在交稿：点了之后按现状重新判一遍，
 * 状态变了的、又交了新版的都留着。
 */
import { currentVersion, formatCandidateRef } from '../model/candidate';
import type { NovelProject } from '../model/project';
import { getHost } from '../host';
import { describeError, scoped } from '../runtime/logger';
import { Workspace } from '../workspace';
import { CandidateView, listCandidateViews, readCandidateView, removeCandidate, viewCandidate } from './candidate';

const log = scoped('候选稿');

/** 弹框里逐份列出来的进行中的最多几份。 */
const LIST_LIMIT = 10;

const isFinished = (v: CandidateView): boolean => v.status === 'applied' || v.status === 'discarded';
const isUnchanged = (seen: CandidateView, now: CandidateView): boolean =>
  now.status === seen.status && JSON.stringify(now.record) === JSON.stringify(seen.record);

/** 返回清掉了几份（取消、没得清是 0）。 */
export async function cleanCandidates(project: NovelProject): Promise<number> {
  const host = getHost();
  const env = { project, workspace: new Workspace(project) };
  const views = await listCandidateViews(env);
  if (views.length === 0) {
    host.toast('没有候选稿，不用清理。');
    return 0;
  }
  const finished = views.filter(isFinished);
  const unfinished = views.filter((v) => !isFinished(v));
  const some = `清理已写回和已放弃的（${finished.length} 份）`;
  const all = `全部清理（${views.length} 份）`;
  const pick = await host.confirm(
    `共 ${views.length} 份候选稿：${finished.length} 份已写回或已放弃，${unfinished.length} 份还在进行中。清理哪些？`,
    [...(finished.length > 0 ? [some] : []), ...(unfinished.length > 0 ? [all] : [])],
    {
      modal: true,
      detail: [
        '候选稿是外部 agent 另开的稿子，清理不影响正文。清掉的整份搬进回收站，每一版都还在；分给盲审的匿名引用一并失效。',
        ...(unfinished.length > 0 ? ['还在进行中的，点「全部清理」才会动：', ...unfinished.slice(0, LIST_LIMIT).map(describe)] : []),
        ...(unfinished.length > LIST_LIMIT ? [`· 另有 ${unfinished.length - LIST_LIMIT} 份`] : []),
      ].join('\n'),
    }
  );
  if (pick !== some && pick !== all) {
    return 0;
  }
  // 保留弹窗时看到的每一份记录与状态，只逐份复核并搬移未变的那一批；弹窗后新增或已变的一律跳过。
  const selected = pick === all ? views : finished;
  let done = 0;
  let skipped = 0;
  let failed = 0;
  for (const seen of selected) {
    try {
      const now = await readCandidateView(env, seen.record.id);
      if (!now || !isUnchanged(seen, now)) {
        skipped++;
        continue;
      }
      const seenIndex = seen.record.damaged === undefined ? seen.record.index : undefined;
      const statusUnchanged = seenIndex
        ? async () => {
            env.project.invalidate();
            return (await viewCandidate(env, seenIndex)).status === seen.status;
          }
        : undefined;
      if (await removeCandidate(project, seen.record, statusUnchanged)) {
        done++;
      } else {
        skipped++;
      }
    } catch (err) {
      failed++;
      log.warn(`没能清理 ${formatCandidateRef(seen.record.id)}`, describeError(err));
    }
  }
  log.info('清理候选稿', `搬进回收站 ${done} 份｜刚又动过没清 ${skipped} 份｜失败 ${failed} 份`);
  host.toast(
    `已清理 ${done} 份候选稿，在回收站里。` +
      (skipped > 0 ? `${skipped} 份刚才又有改动，没清。` : '') +
      (failed > 0 ? `${failed} 份没搬动，原因在日志里。` : ''),
    failed > 0 ? 'error' : 'info'
  );
  return done;
}

function describe({ record }: CandidateView): string {
  if (record.damaged !== undefined) {
    return `· ${formatCandidateRef(record.id)}：索引坏了，读得到 ${record.numbers.length} 版`;
  }
  const { index } = record;
  const at = (index.last?.at ?? index.createdAt).slice(0, 10);
  return `· 第 ${index.base.no} 章，第 ${currentVersion(index).n} 版，最近一次 ${at}（${formatCandidateRef(index.id)}）`;
}
