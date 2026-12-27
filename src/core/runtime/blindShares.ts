/**
 * 匿名取稿的登记表：统筹把某一版正文分享成一个随机引用，盲审的 agent 只用 `read(target=blind:引用)` 取带行号的正文。
 *
 * **不认识工程**：分享时存下正文快照，取稿只查这张表，不选书、不读盘，所以答不出书名、目录、章号，也没有简报可贴。
 * 两种传输（[mcp/server.ts](../mcp/server.ts)、[mcp/rest.ts](../mcp/rest.ts)）在取 `project`、选书**之前**先问
 * {@link blindRead}，它认了就原样回：选书失败会把全部书名列进报错，成功了又会贴《书名》开头的简报，晚一步就漏。
 *
 * - **只在进程内存里**：不落盘，重启即失效，重新分享就是。独立版是单进程，CLI 也走 HTTP，一张表够用。
 * - **写歪了也认得出**：agent 会漏掉 `blind:`、包上反引号、把整句 `read(target=…)` 抄进来、写错参数名。引用自带固定记号
 *   {@link MARK}，参数里哪一层出现它都算匿名取稿，写法不对就拒绝并说清怎么写，绝不往下交给选书。
 * - **没有就是没有**：不存在、过期、已撤销回同一句话（{@link GONE}），试不出一个引用是否存在过。
 * - **快照原样给**：正文自己写着的字（比如 `.md` 开头的 `# 标题`）这里不认也不删，要不要遮由分享的一方决定。
 * - **日志不记引用与正文**：只记分享编号与行号；万一别处把引用写进了日志，`logger.ts` 的 `redact` 也会按记号抹掉。
 *
 * 分页与行号照普通 `read`（tools/novel/read.ts），审核意见里的行号拿回候选稿上对得上；
 * tests/integration/mcp/blindRead.test.js 拿两边的输出逐字比。
 */
import { randomBytes } from 'node:crypto';
import { READ_CHAR_LIMIT, READ_LINE_LIMIT } from '../model/readLimits';
import { scoped } from './logger';

const log = scoped('匿名取稿');

/** 缺省两小时：够一轮盲审。 */
const DEFAULT_TTL_MINUTES = 120;
/** 最长一天。要得更长按一天算，回执里的失效时间就是实际生效的。 */
const MAX_TTL_MINUTES = 24 * 60;
/** 同时有效的分享上限。满了拒绝新的、不挤掉旧的：挤掉的那份可能正有人在读。 */
const MAX_SHARES = 200;
/** 引用的随机字节数（128 bit，base64url 后 22 字符）。 */
const REF_BYTES = 16;
/** 每个引用开头的固定记号。正文与对象名里不会有它，所以在哪儿见到都能断定是引用；`logger.ts` 的 `redact` 认同一个。 */
const MARK = 'nwb_';

const GONE = '这个匿名引用不存在或已失效，请找分发稿件的人重新要一个。';
const MISUSE =
  '匿名引用只能这样读：read(target=blind:引用)，引用原样照抄、前后不加别的字符，可带 offset、limit。' +
  '不能用在别的工具、批量读取或其他参数里。';

/** 能取稿的写法。与别的对象名一样宽：大小写、全角冒号、空格都认，前缀拼重了也认。 */
const BLIND_TARGET = /^\s*(?:blind\s*[:：]\s*)+([A-Za-z0-9_-]+)\s*$/i;
const HAS_MARK = new RegExp(MARK, 'i');
/**
 * 没有记号（引用是编的、截短了）但看得出想写 `blind:…`：在开头，或紧跟在引号、括号、等号、逗号后面。
 * 只用在 {@link addresses} 的参数上：正文恰好以 `blind:` 开头、名字里带 `blind:` 的旧调用不能误拒。
 */
const BLINDISH = /(?:^[^\p{L}\p{N}]*|["'`“‘「『(（<\[{=,，、]\s*)blind\s*(?:[:：]|%3a)/iu;

interface Share {
  shareId: string;
  owner: string;
  lines: readonly string[];
  expiresAt: number;
}

/** 引用（不含 `blind:`）→ 分享。 */
const shares = new Map<string, Share>();

/**
 * 分享一份正文。`owner` 由调用方给（一份候选稿一个），撤销时按它认，不会回给取稿的人。
 * 回来的 `ref` 带着 `blind:` 前缀，原样填进 `read` 的 target。
 */
export function createShare(input: {
  text: string;
  owner: string;
  ttlMinutes?: number;
}): { ref: string; shareId: string; expiresAt: string } | { error: string } {
  if (!input.text.trim()) {
    return { error: '这一版还没有正文，没有可分享的内容。' };
  }
  const asked = input.ttlMinutes ?? DEFAULT_TTL_MINUTES;
  if (!Number.isFinite(asked) || asked <= 0) {
    return { error: `有效时间要大于 0 分钟（缺省 ${DEFAULT_TTL_MINUTES}，最长 ${MAX_TTL_MINUTES}）。` };
  }
  dropExpired();
  if (shares.size >= MAX_SHARES) {
    return { error: `同时有效的匿名引用已有 ${MAX_SHARES} 个，到上限了。先撤销不用的，或等旧的过期。` };
  }
  const minutes = Math.min(asked, MAX_TTL_MINUTES);
  const ref = MARK + randomBytes(REF_BYTES).toString('base64url');
  const shareId = randomBytes(6).toString('hex');
  const expiresAt = Date.now() + minutes * 60_000;
  shares.set(ref, { shareId, owner: input.owner, lines: splitLines(input.text), expiresAt });
  log.info('分享了一份匿名正文', `分享编号 ${shareId}，${minutes} 分钟后失效，现有 ${shares.size} 份`);
  return { ref: `blind:${ref}`, shareId, expiresAt: new Date(expiresAt).toISOString() };
}

/** 提前撤销一份。不是这个 `owner` 的、已经失效的都回 false。 */
export function revokeShare(owner: string, shareId: string): boolean {
  return revokeWhere((s) => s.owner === owner && s.shareId === shareId) > 0;
}

/** 撤销这个 `owner` 的全部分享，回撤了几份。 */
export function revokeSharesOf(owner: string): number {
  return revokeWhere((s) => s.owner === owner);
}

/**
 * 传输层在选书之前问的那一句：这次调用与匿名引用有没有关系。无关回 undefined，照旧往下走；
 * 有关就回最终结果（成功、失效、用错地方），调用方原样回给客户端。
 */
export function blindRead(tool: string, args: Record<string, unknown>): { text: string; isError: boolean } | undefined {
  if (!mentionsBlind(tool, args)) {
    return undefined;
  }
  const { target, offset, limit, ...others } = args;
  const ref = typeof target === 'string' ? BLIND_TARGET.exec(target)?.[1] : undefined;
  if (tool !== 'read' || !ref || (others.targets ?? null) !== null || mentionsBlind(tool, others)) {
    return failed(MISUSE);
  }
  dropExpired();
  const share = shares.get(ref);
  return share ? page(share.lines, offset, limit) : failed(GONE);
}

// ---------------------------------------------------------------- 内部

const failed = (text: string): { text: string; isError: boolean } => ({ text, isError: true });

function mentionsBlind(tool: string, args: Record<string, unknown>): boolean {
  return (
    HAS_MARK.test(tool) ||
    Object.entries(args).some(([key, value]) => {
      const loose = addresses(tool, key);
      return HAS_MARK.test(key) || stringsIn(value).some((s) => HAS_MARK.test(s) || (loose && BLINDISH.test(s)));
    })
  );
}

/**
 * 这个参数是不是用来寻址的。`read` 除了 `project`（书名可以就叫《Blind: …》）都算，参数名写错了也拦得住；
 * `arguments` 是 MCP 客户端没把参数传成对象时的原样（见 mcp/server.ts）。
 */
function addresses(tool: string, key: string): boolean {
  return tool === 'read' ? key !== 'project' : ['target', 'targets', 'from', 'arguments'].includes(key);
}

/** 一个值里的全部字符串，数组与对象逐层摊开（对象的键也算）。不递归：参数嵌多深由客户端说了算。 */
function stringsIn(value: unknown): string[] {
  const out: string[] = [];
  const stack = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v === 'string') {
      out.push(v);
    } else if (Array.isArray(v)) {
      for (const x of v) {
        stack.push(x);
      }
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        out.push(k);
        stack.push(x);
      }
    }
  }
  return out;
}

function dropExpired(): void {
  const now = Date.now();
  for (const [ref, s] of shares) {
    if (s.expiresAt <= now) {
      shares.delete(ref);
    }
  }
}

function revokeWhere(match: (s: Share) => boolean): number {
  dropExpired();
  let n = 0;
  for (const [ref, s] of shares) {
    if (match(s)) {
      shares.delete(ref);
      n++;
    }
  }
  if (n > 0) {
    log.info(`撤销了 ${n} 份匿名分享`);
  }
  return n;
}

/** 取一页：行号、上限、`offset` 负数倒数与续读那一句都照普通 `read`，只是没有写着对象名的首行。 */
function page(lines: readonly string[], offsetArg: unknown, limitArg: unknown): { text: string; isError: boolean } {
  const offset = intArg(offsetArg);
  const limit = intArg(limitArg);
  if (offset === null || limit === null) {
    return failed(`${offset === null ? 'offset' : 'limit'} 应该是整数。`);
  }
  const total = lines.length;
  const start = offset === undefined ? 1 : offset < 0 ? Math.max(1, total + offset + 1) : Math.max(1, offset);
  if (start > total) {
    return failed(`第 ${start} 行超出了：共 ${total} 行。`);
  }
  const want = Math.min(READ_LINE_LIMIT, Math.max(1, limit ?? READ_LINE_LIMIT));
  const kept: string[] = [];
  let chars = 0;
  for (let n = start; n <= total && kept.length < want; n++) {
    const line = lines[n - 1];
    // 超了停在上一行，不切在行中间；第一行再长也整行给，否则读不下去。
    if (chars + line.length > READ_CHAR_LIMIT && kept.length > 0) {
      break;
    }
    kept.push(`${n}\t${line}`);
    chars += line.length + 1;
  }
  const last = start - 1 + kept.length;
  const more = last < total ? `\n（第 ${last + 1}–${total} 行未读，共 ${total} 行。用 offset=${last + 1} 接着读）` : '';
  log.debug('取走一页匿名正文', `第 ${start}–${last} 行，共 ${total} 行`);
  return { text: `${kept.join('\n')}${more}`, isError: false };
}

/** 没给回 undefined，不是整数回 null。数字写成字符串也认：这条路不过工具的 schema 校验。 */
function intArg(value: unknown): number | undefined | null {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
}

/** 口径同 `read`：按 `/\r?\n/` 切，末尾换行不多算一行。 */
function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}
