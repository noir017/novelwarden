/**
 * `candidate` —— 章节候选稿：从某一章另开一份稿，写手各改各的，审核员按固定版本读，核准之后按版本写回正式章节
 * （设计稿 docs/design/specs/2026-12-27-chapter-candidates-design.md；规则在 features/candidate.ts，存储在 workspace/candidates.ts）。
 *
 * 这里管稿件本身：建、列、比、匿名分享、写回、放弃。读一版用 `read`、改用 `edit` / `write`、体检用 `check`，target 都写
 * `candidate:编号@版本`（candidateTarget.ts）。
 *
 * 只有 `apply` 是写盘档（占生成位、进改动账、作者能撤销）；其余一律 `auto`：候选稿不是作者的文件，版本只追加，几个写手要能同时交。
 */
import type { ToolContext, ToolDef } from '../types';
import { bool, int, str } from '../schema';
import { ArgError, defineActionTool } from './actions';
import type { ActionResult } from './actions';
import { given, text } from './naming';
import { isTargetError, parseTarget, resolveForRead } from './locator';
import {
  anyRef,
  candidateEnv,
  candidateRefIssue,
  chapterOf,
  describeAmount,
  describeCheckLine,
  describeHunks,
  percent,
  isCandidateTarget,
  messageOf,
  pinnedRef,
} from './candidateTarget';
import {
  CANDIDATE_ABSENT,
  CANDIDATE_MODES,
  CANDIDATE_MODE_LABEL,
  CANDIDATE_STATUSES,
  CandidateError,
  CandidateIndex,
  CandidateOp,
  CandidateStatus,
  OriginState,
  currentVersion,
  formatCandidateRef,
  parseCandidateRef,
} from '../../model/candidate';
import { localIso } from '../../model/ledgerFile';
import type { SyncFreshness } from '../../model/syncFresh';
import {
  CandidateView,
  applyCandidate,
  checkCandidate,
  compareCandidate,
  createForNew,
  createFromChapter,
  createFromVersion,
  discardCandidate,
  listCandidateViews,
  shareCandidate,
  unshareCandidate,
} from '../../features/candidate';
import { WsError } from '../../workspace';

/** list 最多列几份、diff 最多列几处。 */
const LIST_LIMIT = 100;
const HUNK_LIMIT = 60;

const STATUS_LABEL: Record<CandidateStatus, string> = { open: '进行中', applied: '已写回', discarded: '已放弃' };
const ORIGIN_LABEL: Record<Exclude<OriginState, 'earlier'>, string> = {
  same: '原稿没变',
  applied: '正文就是写回的这一版',
  changed: '原稿之后改过，不能写回',
  missing: '原章不在原处了，不能写回',
  created: '这一章已被别处创建，不能写回',
};
function describeOrigin(index: CandidateIndex, origin: OriginState): string {
  return origin === 'earlier'
    ? `正文是写回的第 ${index.applied?.version} 版，当前第 ${currentVersion(index).n} 版没写回`
    : ORIGIN_LABEL[origin];
}
const SYNC_LABEL: Record<SyncFreshness, string> = {
  none: '还没同步',
  fresh: '已同步',
  minor: '已同步（之后有微改）',
  stale: '同步之后又改过',
};
const OP_LABEL: Record<CandidateOp, string> = { create: '创建', write: '交稿', edit: '修改', apply: '写回', discard: '放弃' };

export const candidateTool: ToolDef = defineActionTool({
  name: 'candidate',
  summary:
    '章节候选稿：从某一章另开一份稿，几个写手可以同时各改各的，审核员按固定版本读，核准之后按版本写回正式章节。' +
    '每改一次多一版，旧版本永远读得到；候选稿不影响正文、字数、同步状态与搜索。',
  usage:
    '读一版用 read、改用 edit、交整份正文用 write、体检用 check，target 都写 candidate:编号@版本；改只认当前版本，回执里给新版本。' +
    '要匿名盲审用 share：把给回的 blind: 引用原样交给审的人，对方只用 read(target=引用) 取稿，看不到书名、章号与工程。' +
    '退回旧版、捡回放弃的稿：create 的 target 写 candidate:编号@版本，从那一版另开一份。',

  params: {
    target: str(
      'create：chapter:N（同号多份时给路径），或 candidate:编号@版本 从那一版另开。list：chapter:N 或 candidate:编号，只看这一章或这一份。其余动作：candidate:编号@版本。'
    ),
    mode: str('create：copy 从已有正文开始；rewrite 绑定原章、给写手空稿（盲写）；new 写还没有的一章。从候选稿另开时不用给。', [...CANDIDATE_MODES]),
    title: str('create mode=new：新章标题（进文件名）；细纲已经有了就沿用细纲的文件名。'),
    volume: str('create mode=new：放进哪个分卷，规矩同 write 的 volume；缺省跟上一章。'),
    from: str('diff：与同一份稿的哪一版比，写 candidate:编号@版本 或版本号。不给就与创建时的原稿比。'),
    showOriginal: bool('diff：盲写稿（rewrite）与原稿比时缺省只报字数与比例；true = 连改动片段与专名一起给，会带出原文，别转给写手。'),
    ttlMinutes: int('share：几分钟后失效，缺省 120，最长 1440。'),
    shareId: str('share：要提前撤销的分享编号（分享时回执里给的），与 revoke=true 一起给。'),
    revoke: bool('share：true = 撤销 shareId 那一份分享，不再分享新的。'),
    status: str('list：只看进行中 open、已写回 applied 或已放弃 discarded 的。', [...CANDIDATE_STATUSES]),
    baseHash: str('apply：原章的文件指纹（create 的回执里有）；新章写 absent。'),
    expectedTextHash: str('apply：核准的那一版的正文指纹。'),
  },

  actions: {
    create: {
      label: '另开一份候选稿',
      costly: false,
      gate: 'auto',
      uses: ['target', 'mode', 'title', 'volume'],
      requires: ['target'],
      check: createIssue,
      run: (ctx, args) => guarded('建候选稿', () => runCreate(ctx, args)),
    },
    list: {
      label: '列候选稿：版本、状态、原稿变没变、最近一次操作（不返回正文）',
      costly: false,
      gate: 'auto',
      uses: ['target', 'status'],
      check: (args) => {
        const status = text(args.status);
        if (status && !(CANDIDATE_STATUSES as readonly string[]).includes(status)) {
          return `status 只能是 ${CANDIDATE_STATUSES.join(' / ')}。`;
        }
        return isCandidateTarget(args.target) ? candidateRefIssue(args.target, false) : undefined;
      },
      run: (ctx, args) => guarded('列候选稿', () => runList(ctx, args)),
    },
    diff: {
      label: '看这一版改了什么：行号、改动片段、字数与比例、涉及的专名',
      costly: false,
      gate: 'auto',
      uses: ['target', 'from', 'showOriginal'],
      requires: ['target'],
      check: (args) => {
        const from = fromVersion(args);
        return candidateRefIssue(args.target, false) ?? (typeof from === 'string' ? from : undefined);
      },
      run: (ctx, args) => guarded('比候选稿', () => runDiff(ctx, args)),
    },
    share: {
      label: '把某一版分享成匿名只读的引用，给外部盲审取稿；带 shareId 与 revoke=true 是提前撤销',
      costly: false,
      gate: 'auto',
      uses: ['target', 'ttlMinutes', 'shareId', 'revoke'],
      requires: ['target'],
      check: shareIssue,
      run: (ctx, args) => guarded('分享候选稿', () => runShare(ctx, args)),
    },
    apply: {
      label: '把核准的那一版写回正式章节（改之前那一版会存下，作者可以撤销）',
      costly: false,
      uses: ['target', 'baseHash', 'expectedTextHash'],
      requires: ['target', 'baseHash', 'expectedTextHash'],
      check: (args) => candidateRefIssue(args.target, true),
      intent: (args) => ({
        gate: 'mutating',
        title: `把候选稿 ${text(args.target)} 写回正式章节`,
        detail: `核准的正文指纹：${text(args.expectedTextHash)}`,
      }),
      run: (ctx, args) => guarded('写回候选稿', () => runApply(ctx, args)),
    },
    discard: {
      label: '标为放弃（各版本都留着，之后还能从某一版另开；分出去的匿名引用一并撤销）',
      costly: false,
      gate: 'auto',
      uses: ['target'],
      requires: ['target'],
      check: (args) => candidateRefIssue(args.target, true),
      run: (ctx, args) => guarded('放弃候选稿', () => runDiscard(ctx, args)),
    },
  },
});

/** 规则层与网关说的都是人话，原样回给 agent；别的异常留给动作表兜。 */
async function guarded(what: string, fn: () => Promise<string>): Promise<ActionResult> {
  try {
    return { text: await fn(), calls: 0 };
  } catch (err) {
    if (err instanceof CandidateError || err instanceof WsError) {
      throw new ArgError(messageOf(err, what));
    }
    throw err;
  }
}

// ---------------------------------------------------------------- create

function createIssue(args: Record<string, unknown>): string | undefined {
  const mode = text(args.mode);
  const placed = text(args.title) || text(args.volume);
  if (isCandidateTarget(args.target)) {
    return mode || placed ? '从候选稿另开时沿用它的创建方式与基线，不用给 mode / title / volume。' : candidateRefIssue(args.target, true);
  }
  if (!(CANDIDATE_MODES as readonly string[]).includes(mode)) {
    return 'create 要写 mode：copy 从已有正文开始，rewrite 绑定原章给空稿，new 写还没有的一章。';
  }
  if (placed && mode !== 'new') {
    return 'title / volume 只在 mode=new 时用。';
  }
  const p = parseTarget(args.target);
  if (isTargetError(p)) {
    return p.error;
  }
  if (p.section !== undefined || p.line !== undefined) {
    return '候选稿按整章开：target 不带 #…。';
  }
  if (mode === 'new' && p.kind !== 'chapter') {
    return 'mode=new 的 target 写 chapter:N。';
  }
  return p.kind === 'chapter' || p.kind === 'file' ? undefined : `候选稿按章开：target 写 chapter:N（收到的是 ${p.canonical}）。`;
}

async function runCreate(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const env = candidateEnv(ctx);
  if (isCandidateTarget(args.target)) {
    return describeCreated(await createFromVersion(env, pinnedRef(args.target)));
  }
  const p = parseTarget(args.target);
  if (isTargetError(p)) {
    throw new CandidateError(p.error);
  }
  const mode = text(args.mode);
  if (mode === 'new') {
    return describeCreated(
      await createForNew(env, p.no ?? 0, { title: text(args.title) || undefined, volume: text(args.volume) || undefined })
    );
  }
  const r = await resolveForRead(ctx.project, p);
  if (isTargetError(r)) {
    throw new CandidateError(`${r.error}${p.kind === 'chapter' && !r.candidates ? '还没有的一章用 mode=new。' : ''}`);
  }
  if (r.kind !== 'chapter') {
    throw new CandidateError(`候选稿按章开：${r.label}不是正文。`);
  }
  return describeCreated(await createFromChapter(env, r.relPath, mode === 'rewrite' ? 'rewrite' : 'copy'));
}

function describeCreated(index: CandidateIndex): string {
  const { base } = index;
  const v = currentVersion(index);
  const isNew = base.fileHash === CANDIDATE_ABSENT;
  return [
    `已建 ${formatCandidateRef(index.id, v.n)}：${chapterOf(index)}，${CANDIDATE_MODE_LABEL[index.mode]}${index.from ? `，从 ${index.from} 另开` : ''}`,
    isNew
      ? `绑定：第 ${base.no} 章还不存在，写回时建 ${base.relPath}（baseHash 写 ${CANDIDATE_ABSENT}）`
      : `绑定原稿 ${base.relPath}：文件指纹 ${base.fileHash}（写回时填 baseHash）· 正文指纹 ${base.textHash} · 创建时${SYNC_LABEL[base.sync ?? 'none']}`,
    v.words > 0 ? `这一版：正文指纹 ${v.textHash} · ${v.words} 字` : '这一版是空稿，用 write 交整份正文。',
  ].join('\n');
}

// ---------------------------------------------------------------- list

async function runList(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const status = (text(args.status) || undefined) as CandidateStatus | undefined;
  const target = text(args.target);
  const filter: { no?: number; relPath?: string; id?: string } = {};
  if (isCandidateTarget(target)) {
    filter.id = anyRef(target).id;
  } else if (target) {
    const p = parseTarget(target);
    if (isTargetError(p)) {
      throw new CandidateError(p.error);
    }
    if (p.kind === 'chapter') {
      // 按章号筛、不去认正文：还没写的那一章也可能有候选稿。
      filter.no = p.no;
    } else if (p.kind === 'file') {
      filter.relPath = p.path;
    } else {
      throw new CandidateError(`候选稿按章列：target 写 chapter:N 或 candidate:编号（收到的是 ${p.canonical}）。`);
    }
  }
  const views = await listCandidateViews(candidateEnv(ctx), { ...filter, ...(status ? { status } : {}) });
  if (views.length === 0) {
    return target || status ? '没有符合条件的候选稿。' : '这本书还没有候选稿。用 candidate action=create 从某一章另开一份。';
  }
  const lines = [`候选稿 ${views.length} 份（新建的在前）：`, ...views.slice(0, LIST_LIMIT).map(describeView)];
  if (views.length > LIST_LIMIT) {
    lines.push(`只列了前 ${LIST_LIMIT} 份，还有 ${views.length - LIST_LIMIT} 份：用 target / status 缩小范围。`);
  }
  return lines.join('\n');
}

function describeView(view: CandidateView): string {
  const { record } = view;
  if (record.damaged !== undefined) {
    const kept = record.numbers.length > 0 ? `读得到第 ${record.numbers.join('、')} 版` : '一版正文也没找到';
    const where = record.partial.base ? `${chapterOf({ base: record.partial.base })} · ` : '';
    return `- ${formatCandidateRef(record.id)} · ${where}索引坏了（${record.damaged}）：${kept}，不能改也不能写回`;
  }
  const { index } = record;
  const v = currentVersion(index);
  const { last } = index;
  const cells = [
    formatCandidateRef(index.id, v.n),
    chapterOf(index),
    CANDIDATE_MODE_LABEL[index.mode],
    STATUS_LABEL[view.status ?? 'open'],
    describeOrigin(index, view.origin ?? 'same'),
    `${v.words} 字 · 正文指纹 ${v.textHash}`,
    index.from ? `从 ${index.from} 另开` : '',
    last ? `最近：${OP_LABEL[last.op]}${last.ok ? '成功' : '失败'} ${last.at}${last.by ? ` ${last.by}` : ''}${last.note ? `（${last.note}）` : ''}` : '',
  ];
  return `- ${cells.filter(Boolean).join(' · ')}`;
}

// ---------------------------------------------------------------- diff

/** `from` → 版本号；没给是 undefined，写得不对是一句话。 */
function fromVersion(args: Record<string, unknown>): number | undefined | string {
  const raw = text(args.from);
  if (!raw) {
    return undefined;
  }
  const bare = /^@?(\d{1,6})$/.exec(raw.normalize('NFKC'));
  if (bare) {
    return Number(bare[1]);
  }
  const from = parseCandidateRef(raw);
  const target = parseCandidateRef(args.target);
  if ('error' in from || from.version === undefined) {
    return 'from 写 candidate:编号@版本 或版本号。';
  }
  return 'error' in target || target.id === from.id ? from.version : 'from 要是同一份稿的另一版；两份稿之间不比。';
}

async function runDiff(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const from = fromVersion(args);
  if (typeof from === 'string') {
    throw new CandidateError(from);
  }
  const c = await compareCandidate(candidateEnv(ctx), anyRef(args.target), from);
  const against = c.from ? `第 ${c.from.n} 版` : c.index.mode === 'new' ? '空稿（新章没有原稿）' : '创建时的原稿';
  const head = `# ${formatCandidateRef(c.index.id, c.version.n)} 对${against}（${chapterOf(c.index)}）`;
  // 盲写稿与原稿比，片段和专名都来自原稿：写手自己也会调 diff，缺省不能把旧稿端给他。同一份稿的两版之间比没有原文，照常给。
  if (c.index.mode === 'rewrite' && !c.from && args.showOriginal !== true) {
    const ratio = c.diff.ratio !== undefined ? `（占改前的 ${percent(c.diff.ratio)}）` : '';
    return `${head}\n改动：${c.diff.changed} 字${ratio}\n（盲写稿缺省不出原文与专名；统筹要看改动片段就带 showOriginal=true。）`;
  }
  return [
    head,
    `改动：${describeAmount(c.diff, c.namesUnread)}`,
    ...describeHunks(c.diff, HUNK_LIMIT),
  ].join('\n');
}

// ---------------------------------------------------------------- share

function shareIssue(args: Record<string, unknown>): string | undefined {
  const revoke = args.revoke === true;
  if (revoke !== !!text(args.shareId)) {
    return revoke ? '撤销哪一份要写 shareId（分享时回执里给的分享编号）。' : 'shareId 只在撤销时用，要同时给 revoke=true。';
  }
  if (revoke && given(args.ttlMinutes)) {
    return '撤销不用给 ttlMinutes。';
  }
  // 撤销认的是分享编号，版本写不写都行。
  return candidateRefIssue(args.target, !revoke);
}

async function runShare(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const env = candidateEnv(ctx);
  if (args.revoke === true) {
    const { id } = anyRef(args.target);
    const shareId = text(args.shareId);
    if (!unshareCandidate(env, id, shareId)) {
      throw new CandidateError(`${formatCandidateRef(id)} 没有 ${shareId} 这份分享，或者它已经失效了。`);
    }
    return `已撤销 ${formatCandidateRef(id)} 的分享 ${shareId}，那个引用再也取不到稿。`;
  }
  const r = await shareCandidate(env, pinnedRef(args.target), typeof args.ttlMinutes === 'number' ? args.ttlMinutes : undefined);
  return [
    `已分享 ${formatCandidateRef(r.index.id, r.version.n)}（正文指纹 ${r.version.textHash}），匿名只读：`,
    r.ref,
    `分享编号 ${r.shareId} · ${localIso(new Date(r.expiresAt))} 失效，服务重启也会失效。`,
    '把上面那个引用原样交给盲审，对方用 read(target=引用) 取稿，行号与这一版一致；别把书名、章号和分享编号一起给。',
  ].join('\n');
}

// ---------------------------------------------------------------- apply / discard

async function runApply(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const env = candidateEnv(ctx);
  const r = await applyCandidate(env, pinnedRef(args.target), {
    baseHash: text(args.baseHash),
    expectedTextHash: text(args.expectedTextHash),
  });
  const { base } = r.index;
  const ref = formatCandidateRef(r.index.id, r.version.n);
  const head = r.already
    ? `第 ${base.no} 章的正文已经是 ${ref}，没有重复写入。写回于 ${r.receipt.at}${r.receipt.by ? `（${r.receipt.by}）` : ''}。`
    : `已把 ${ref} 写回第 ${base.no} 章（${r.receipt.relPath}）。`;
  const lines = [
    head,
    `正文指纹 ${r.receipt.textHash} · 文件指纹 ${r.receipt.fileHash} · ${r.version.words} 字`,
    describeCheckLine(await checkCandidate(env, r.index, r.version)),
  ];
  if (r.drifted) {
    lines.push('⚠ 写进去之后正文马上又变了（改过、改名或移走），已经不是这一版：先读一遍再决定，不要同步，也不要重复提交。');
  }
  if (r.wasSynced) {
    lines.push(`第 ${base.no} 章原来的同步过期了：剧情没变且作者同意时用 sync(chapter=${base.no}, plotUnchanged=true)，否则照常 sync。`);
  }
  if (r.unrecorded) {
    lines.push('（写回成功，但没能记进候选稿；再提交一次同一版会补上，不会重复写入。）');
  }
  return lines.join('\n');
}

async function runDiscard(ctx: ToolContext, args: Record<string, unknown>): Promise<string> {
  const { index, already, revoked } = await discardCandidate(candidateEnv(ctx), pinnedRef(args.target));
  const ref = formatCandidateRef(index.id, currentVersion(index).n);
  const shares = revoked > 0 ? `连带撤销了 ${revoked} 份匿名分享。` : '';
  return already
    ? `${ref} 之前就已经放弃了。${shares}`
    : `已放弃 ${ref}（${chapterOf(index)}），正文没动，各版本还读得到。${shares}要捡回来用 candidate action=create target=${ref}。`;
}
