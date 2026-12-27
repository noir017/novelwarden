/**
 * `read` / `edit` / `write` / `check` 的目标是候选稿（`candidate:编号@版本`）时走的那一支，以及 `candidate` 工具共用的说法。
 * 四个工具只在开头分流一下，规则都在 features/candidate.ts：候选稿不是书里的对象，没有路径、小节与批注，不进 locator。
 *
 * 改候选稿一律报 `auto`（{@link candidateIntent}）：不占生成位、不进对话页、不触发 Git 同步，几个写手才能同时交稿
 * （第 25 条的例外）。写回正式章节是 `candidate apply`，那一步才走写盘档。
 */
import type { ToolContext, ToolIntent, ToolResult } from '../types';
import { text } from './naming';
import { isTargetError, parseTarget, resolveForWrite } from './locator';
import {
  CANDIDATE_MODE_LABEL,
  CandidateDiff,
  CandidateError,
  CandidateIndex,
  CandidateRef,
  CandidateVersion,
  currentVersion,
  dressLike,
  formatCandidateRef,
  isCandidateTarget,
  keepShape,
  parseCandidateRef,
  toLf,
  versionOf,
} from '../../model/candidate';
import { stripAnnotationMarkers } from '../../model/annotation';
import { hash } from '../../model/fs';
import { LEDGER_LIMITS } from '../../model/ledgerFile';
import { CandidateCheck, CandidateEnv, SubmittedVersion, checkCandidate, needCandidate, submitCandidate } from '../../features/candidate';
import { describeHardHits } from '../../generation/chapterCheck';
import { describeError, scoped } from '../../runtime/logger';
import { WsError, applyTextEdits } from '../../workspace';
import { noSuchCandidate, readCandidate, readCandidateText } from '../../workspace/candidates';

export { isCandidateTarget } from '../../model/candidate';

const log = scoped('MCP');

/** 工具这边的环境：新章落点与 `write target=chapter:N` 同一套换算。 */
export function candidateEnv(ctx: ToolContext): CandidateEnv {
  // 名字是客户端自己报的：压成一行、限长，免得把 list 的一行撑成几行。
  const by = (ctx.agentName ?? '').replace(/\s+/g, ' ').trim().slice(0, LEDGER_LIMITS.by);
  return {
    workspace: ctx.workspace,
    project: ctx.project,
    ...(by ? { by } : {}),
    async landing(no, opts) {
      const p = parseTarget(`chapter:${no}`);
      const r = isTargetError(p) ? p : await resolveForWrite(ctx.project, p, opts);
      if (isTargetError(r)) {
        return { error: r.error };
      }
      return r.exists
        ? { error: `第 ${no} 章已经有正文文件了（${r.relPath}，空文件也算）。改它用 mode=copy，整章重写用 mode=rewrite。` }
        : { relPath: r.relPath };
    },
  };
}

/** 候选稿目标那一支的 `intent`。 */
export function candidateIntent(args: Record<string, unknown>, verb: string): ToolIntent {
  return { gate: 'auto', title: `${verb}候选稿 ${text(args.target)}` };
}

/** 引用写得对不对；`pinned` 时一定要带版本。零 I/O。 */
export function candidateRefIssue(raw: unknown, pinned: boolean): string | undefined {
  const ref = parseCandidateRef(raw);
  if ('error' in ref) {
    return ref.error;
  }
  return pinned && ref.version === undefined
    ? `要写明改的是哪一版：${formatCandidateRef(ref.id)}@版本（版本见上一步的回执，或 candidate action=list）。`
    : undefined;
}

/** 过了 {@link candidateRefIssue} 之后取引用；直接调 `run` 没先过 `check` 的，在这里抛。 */
export function pinnedRef(raw: unknown): Required<CandidateRef> {
  const issue = candidateRefIssue(raw, true);
  const ref = parseCandidateRef(raw);
  if (issue || 'error' in ref || ref.version === undefined) {
    throw new CandidateError(issue ?? '认不出候选稿的引用。');
  }
  return { id: ref.id, version: ref.version };
}

export function anyRef(raw: unknown): CandidateRef {
  const ref = parseCandidateRef(raw);
  if ('error' in ref) {
    throw new CandidateError(ref.error);
  }
  return ref;
}

/** 出错变成一句给模型的话，不抛。 */
async function answering(what: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof CandidateError || err instanceof WsError)) {
      log.warn(`${what}失败`, describeError(err));
    }
    return { text: '', error: messageOf(err, what) };
  }
}

export function messageOf(err: unknown, what: string): string {
  return err instanceof CandidateError || err instanceof WsError ? err.message : `${what}失败：${describeError(err)}`;
}

// ---------------------------------------------------------------- 说法

/** `第 12 章「标题」`。 */
export function chapterOf(index: Pick<CandidateIndex, 'base'>): string {
  return `第 ${index.base.no} 章${index.base.title ? `「${index.base.title}」` : ''}`;
}

/** 一处改动里最多显示几个字。 */
const FRAGMENT_LIMIT = 200;

export function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/** `3 处，12 字（占改前的 1.0%）· 涉及专名：林默`。 */
export function describeAmount(d: CandidateDiff, namesUnread: boolean): string {
  const amount =
    d.hunks.length > 0 ? `${d.hunks.length} 处，${d.changed} 字${d.ratio !== undefined ? `（占改前的 ${percent(d.ratio)}）` : ''}` : '文字没有改动';
  const names = namesUnread ? '专名没法核对（角色卡或设定读不出来）' : d.names.length > 0 ? `涉及专名：${d.names.join('、')}` : '';
  return [amount, names, ...d.shape].filter(Boolean).join(' · ');
}

const lineRange = ([a, b]: readonly [number, number]): string => (a === b ? `第 ${a} 行` : `第 ${a}–${b} 行`);

export function describeHunks(d: CandidateDiff, limit: number): string[] {
  const lines = d.hunks.slice(0, limit).map((h) => {
    const change = `〔${fragment(h.removed) || '（无）'} → ${fragment(h.inserted) || '（删掉）'}〕`;
    return `- 改前${lineRange(h.before)} → 改后${lineRange(h.after)}：${flat(h.left)}${change}${flat(h.right)}`;
  });
  if (d.hunks.length > limit) {
    lines.push(`- 另有 ${d.hunks.length - limit} 处没列：读两版全文对着看。`);
  }
  return lines;
}

const flat = (s: string): string => s.replace(/\n/g, '⏎');

function fragment(s: string): string {
  const chars = Array.from(flat(s));
  return chars.length > FRAGMENT_LIMIT ? `${chars.slice(0, FRAGMENT_LIMIT).join('')}…（这一段共 ${chars.length} 字，没列全）` : chars.join('');
}

/** 体检的结论一行说完，附在回执里。 */
export function describeCheckLine(c: CandidateCheck): string {
  const groups = hitGroups(c).map(([name, hits]) => `${name} ${hits.join('；')}`);
  if (c.failure) {
    return [`机检：${c.failure}`, ...groups].join(' ');
  }
  return `机检：${groups.length > 0 ? groups.join('｜') : '通过（五项硬伤都没有）'}`;
}

/** 有命中的几组：与原稿比过分新增 / 原有 / 消除，没比过就是「命中」。 */
function hitGroups(c: CandidateCheck): [string, string[]][] {
  const all: [string, string[]][] = [
    [c.compared ? '新增' : '命中', describeHardHits(c.added)],
    ['原有', describeHardHits(c.kept)],
    ['消除', describeHardHits(c.removed)],
  ];
  return all.filter(([, hits]) => hits.length > 0);
}

/** 交新版的回执。盲写稿只报字数：改了什么要拿旧稿比，那正是不该给写手看的。 */
function describeSubmitted(r: SubmittedVersion, check: CandidateCheck | undefined, verb: string): string {
  const ref = formatCandidateRef(r.index.id, r.version.n);
  if (r.version.n === r.from.n) {
    return `内容与 ${ref} 一字不差，没有生成新版本。`;
  }
  return [
    `已${verb} ${ref}（${chapterOf(r.index)}的候选稿，接在第 ${r.from.n} 版之后）`,
    `正文指纹 ${r.version.textHash} · 文件指纹 ${r.version.fileHash} · ${r.version.words} 字`,
    ...(r.index.mode === 'rewrite' ? [] : [`改动：${describeAmount(r.diff, r.namesUnread)}`]),
    ...(check ? [describeCheckLine(check)] : []),
  ].join('\n');
}

// ---------------------------------------------------------------- read

/** 读候选稿的一版，带行号。没写版本读当前那一版，首行写明读的是第几版。 */
export function readCandidateTarget(
  ctx: ToolContext,
  args: Record<string, unknown>,
  limits: { lines: number; chars: number }
): Promise<ToolResult> {
  return answering('读候选稿', async () => {
    const ref = anyRef(args.target);
    const record = await readCandidate(ctx.project, ref.id);
    if (!record) {
      throw new CandidateError(noSuchCandidate(ref.id));
    }
    const numbers = record.damaged === undefined ? record.index.versions.map((v) => v.n) : record.numbers;
    const n = ref.version ?? numbers[numbers.length - 1];
    if (n === undefined) {
      throw new CandidateError(`${formatCandidateRef(ref.id)} 的索引坏了（${record.damaged}），一版正文也没找到。`);
    }
    const full = await readCandidateText(ctx.project, record, n);
    const about =
      record.damaged === undefined
        ? `${chapterOf(record.index)}的候选稿，第 ${n} 版，共 ${numbers.length} 版${record.index.state === 'discarded' ? '，已放弃' : ''}`
        : `索引坏了：${record.damaged}。只读得出正文，没法核对是不是当时那一版，也不能写回`;
    const head = `${formatCandidateRef(ref.id, n)}（${about}） · 正文指纹 ${hash(full.trim())} · 文件指纹 ${hash(full)}`;
    const page = pageOf(full, toInt(args.offset), toInt(args.limit), limits);
    if (typeof page === 'string') {
      throw new CandidateError(page);
    }
    return { text: `${head}\n${page.body}`, display: { title: `read ${formatCandidateRef(ref.id, n)}`, detail: `${page.count} 行` } };
  });
}

/** 一页带行号的正文；行号口径、负数 offset 与两条上限同 `read`（read.ts）。起点超出时回一句话。 */
function pageOf(
  full: string,
  offset: number | undefined,
  limit: number | undefined,
  limits: { lines: number; chars: number }
): { body: string; count: number } | string {
  const lines = full === '' ? [] : full.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const total = lines.length;
  if (total === 0) {
    return { body: '（空稿，还没有正文）', count: 0 };
  }
  const start = offset === undefined ? 1 : offset < 0 ? Math.max(1, total + offset + 1) : Math.max(1, offset);
  if (start > total) {
    return `第 ${start} 行超出了：这一版共 ${total} 行。`;
  }
  const want = Math.min(limits.lines, Math.max(1, limit ?? limits.lines));
  const kept: string[] = [];
  let chars = 0;
  for (const line of lines.slice(start - 1, start - 1 + want)) {
    if (chars + line.length > limits.chars && kept.length > 0) {
      break;
    }
    kept.push(line);
    chars += line.length + 1;
  }
  const last = start - 1 + kept.length;
  const more = last < total ? `\n（第 ${last + 1}–${total} 行未读，共 ${total} 行。用 offset=${last + 1} 接着读，target 写明同一个版本）` : '';
  return { body: kept.map((line, i) => `${start + i}\t${line}`).join('\n') + more, count: kept.length };
}

function toInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

// ---------------------------------------------------------------- edit / write

export function candidateEditIssue(args: Record<string, unknown>): string | undefined {
  if (typeof args.old === 'string' && !args.old) {
    return 'old 不能是空串：给一段现有的、逐字相同的文字。';
  }
  return candidateRefIssue(args.target, true);
}

/** 在指定版本上替换一段，生成新版本。没动的地方一个字节都不变（`keepShape`）。 */
export function editCandidateTarget(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const { old, new: next } = args;
  if (typeof old !== 'string' || !old || typeof next !== 'string') {
    return Promise.resolve({ text: '', error: 'old / new 是必填的，old 不能是空串。' });
  }
  return submit(ctx, args, 'edit', '改成', (raw) => {
    const lf = toLf(raw);
    try {
      // new 里照抄进来的批注标记（`<a3>`）不是正文。
      const fresh = stripAnnotationMarkers(toLf(next), lf).text;
      const edited = applyTextEdits(lf, [{ old: toLf(old), new: fresh, all: args.all === true }], text(args.target));
      return keepShape(raw, edited.text);
    } catch (err) {
      if (err instanceof WsError && (err.code === 'notFound' || err.code === 'notUnique')) {
        const how = err.code === 'notFound' ? '。先 read 这一版，照着上面的原文（含标点与空格）再来一次。' : ' 把 old 写长一点让它唯一，或者传 all=true。';
        throw new CandidateError(`${err.message}${how}没有生成新版本。`);
      }
      throw err;
    }
  });
}

export function candidateWriteIssue(args: Record<string, unknown>): string | undefined {
  if (text(args.title) || text(args.volume)) {
    return 'title / volume 在 candidate action=create mode=new 时给，交稿不带。';
  }
  if (text(args.mode) === 'append') {
    return '候选稿每次交整份正文，不能追加：把全文放进 content，mode 不用写。';
  }
  if (typeof args.content !== 'string' || !args.content.trim()) {
    return '没有正文：content 要是这一章的完整正文。';
  }
  return candidateRefIssue(args.target, true);
}

/** 向指定版本交一份完整正文，生成新版本。 */
export function writeCandidateTarget(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  const issue = candidateWriteIssue(args);
  if (issue) {
    return Promise.resolve({ text: '', error: issue });
  }
  return submit(ctx, args, 'write', '交', async (raw, baseText) => {
    // 照抄了 `annotations open` 那份带标记全文：标记不是正文。
    const next = stripAnnotationMarkers(toLf(String(args.content)), raw).text;
    // 上一版有字就只换改了的行；空稿没有样子可照，用原稿的 BOM 与换行。
    return raw.trim() ? keepShape(raw, next) : dressLike(next, (await baseText()) ?? '');
  });
}

function submit(
  ctx: ToolContext,
  args: Record<string, unknown>,
  op: 'write' | 'edit',
  verb: string,
  make: Parameters<typeof submitCandidate>[3]
): Promise<ToolResult> {
  return answering('改候选稿', async () => {
    const env = candidateEnv(ctx);
    const r = await submitCandidate(env, pinnedRef(args.target), op, make);
    // 体检只读，放在这份稿的队列之外：别让下一个交稿的等它扫全书。
    const check = r.version.n === r.from.n ? undefined : await checkCandidate(env, r.index, r.version);
    return {
      text: describeSubmitted(r, check, verb),
      display: { title: `${op} ${formatCandidateRef(r.index.id, r.version.n)}`, detail: `${r.version.words} 字` },
    };
  });
}

// ---------------------------------------------------------------- check

export function candidateCheckIssue(args: Record<string, unknown>): string | undefined {
  if (args.chapter !== undefined && args.chapter !== null) {
    return 'chapter 与 target 只能给一个：正文给 chapter，候选稿给 target。';
  }
  return isCandidateTarget(args.target)
    ? candidateRefIssue(args.target, false)
    : 'target 只收候选稿 candidate:编号@版本；查正文给 chapter（章号）。';
}

/** 体检候选稿的一版：规则照绑定的那一章，命中分新增、原有、消除。 */
export function checkCandidateTarget(ctx: ToolContext, args: Record<string, unknown>): Promise<ToolResult> {
  return answering('体检候选稿', async () => {
    const issue = candidateCheckIssue(args);
    if (issue) {
      throw new CandidateError(issue);
    }
    const ref = anyRef(args.target);
    const index = await needCandidate(ctx.project, ref.id);
    const version = versionOf(index, ref.version ?? currentVersion(index).n);
    if (!version) {
      throw new CandidateError(`没有 ${formatCandidateRef(ref.id, ref.version)} 这一版，现在到第 ${currentVersion(index).n} 版。`);
    }
    const c = await checkCandidate(candidateEnv(ctx), index, version);
    return {
      text: describeCheck(index, version, c),
      display: { title: `check ${formatCandidateRef(ref.id, version.n)}`, detail: '候选稿体检' },
    };
  });
}

function describeCheck(index: CandidateIndex, version: CandidateVersion, c: CandidateCheck): string {
  const groups = hitGroups(c);
  // 只剩「消除」的那一组不算命中：这一版自己是干净的。
  const hit = groups.some(([name]) => name !== '消除');
  const target = c.targetWords
    ? `（目标 ${c.targetWords}，${c.words >= c.targetWords ? '+' : ''}${Math.round(((c.words - c.targetWords) / c.targetWords) * 100)}%）`
    : '';
  return [
    `# 体检：${formatCandidateRef(index.id, version.n)}（${chapterOf(index)}，${CANDIDATE_MODE_LABEL[index.mode]}）`,
    `正文指纹：${version.textHash}`,
    `结论：${c.failure ? '检查失败' : hit ? '有命中' : '通过'}`,
    ...(c.failure ? [c.failure] : []),
    `字数：${c.words}${target}`,
    ...groups.map(([name, hits]) => `${name}：\n${hits.map((h) => `- ${h}`).join('\n')}`),
    ...(c.compared ? [] : [index.mode === 'rewrite' ? '（盲写稿不与原稿比，命中不分新旧。）' : '（新章没有原稿可比，命中不分新旧。）']),
    ...(c.acronyms.length > 0 ? [`提示：出现英文缩写 ${c.acronyms.join('、')}，注意贴合故事年代。`] : []),
  ].join('\n');
}
