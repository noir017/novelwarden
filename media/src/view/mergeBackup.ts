/**
 * 合并视图的底：作者逐处挑过、手改过的字存在浏览器里，断线、刷新、页面被系统收走都找得回来（`prompt.ts` 定什么时候用）。
 * 从前它们只在页面的内存里，后端那一问断线满一分钟就取消，刷新一下就没了。
 *
 * - 一问一个键，键里带这个标签页的标记（`tabTag`）：同一个浏览器里两个标签页开着同一问，各存各的。别的标签页（或重开之前那一页）
 *   留下的也拿得来用，但先不动它（那一页可能还开着）：自己这份了结时，它还是当时那个样子才一起清掉。
 * - 存的是那一问的原样加逐处的状态，不存「合并好的全文」：重画出来还能接着挑、接着改。两边怎么分段也一起存着：发新版改了分段
 *   的算法，手改的字也不会贴到别的段上。
 * - 清掉只有两处：作者点了「放弃」；点了「写入」而且有了着落——后端真写进去了才回话（`promptSettled`），「放回编辑器」的是真放回编辑区了
 *   （`nf-merge-landed`）或存成了草稿。
 */
import { projectStorageKey, tabTag } from '../globals';
import type { MergeSegment, OutMessage } from '../protocol';

type PromptMessage = Extract<OutMessage, { type: 'prompt' }>;

export interface MergeBackup {
  prompt: PromptMessage;
  segments: MergeSegment[];
  /** 改动那一截的下标 → 挑了哪边、手改成了什么（没手改过不带 `text`）。没动过的不在里面。 */
  hunks: Record<number, { choice?: 'new' | 'old'; text?: string }>;
  /** 点过「写入」、还没等到回执的那条回答。 */
  answer?: string;
  at: number;
  /** 是照别的标签页留的哪一份接着改的。 */
  from?: { key: string; at: number };
}

const PREFIX = 'novelforge.merge:';

/**
 * 浏览器里存不下的那几份（满了、隐私模式），只活在这一页里，比同一个键下存着的新。不能只当没存：存着的是先前那一版，写成之后
 * 认不出它已经了结，刷新又弹出来；没写成时拿出来的也是旧字。
 */
const unsaved = new Map<string, MergeBackup>();

const ownKey = (requestId: string): string => projectStorageKey(`${PREFIX}${requestId}:${tabTag()}`);

/** 存一份（盖掉这一问在这个标签页的上一份）。存不下（隐私模式、满了）是 false：只留在这一页里，上一份还存着。 */
export function saveMerge(backup: MergeBackup): boolean {
  const key = ownKey(backup.prompt.requestId);
  try {
    localStorage.setItem(key, JSON.stringify(backup));
    unsaved.delete(key);
    return true;
  } catch {
    unsaved.set(key, backup);
    return false;
  }
}

/** 这一问了结了：清掉自己的底，连同它照着接着改的那一份。 */
export function dropMerge(requestId: string, from?: MergeBackup['from']): void {
  unsaved.delete(ownKey(requestId));
  try {
    localStorage.removeItem(ownKey(requestId));
    if (from && parse(localStorage.getItem(from.key))?.at === from.at) {
      localStorage.removeItem(from.key);
    }
  } catch {
    /* 读都读不到，也就没有要清的 */
  }
}

interface Stored {
  key: string;
  backup: MergeBackup;
}

/** 这个工程留着的底：自己这一页的在前，其余新的在前。认不出的跳过。 */
function stored(): Stored[] {
  const suffix = projectStorageKey('');
  const ours = (key: string): boolean => key.startsWith(PREFIX) && (suffix ? key.endsWith(suffix) : !key.includes('@'));
  const out: Stored[] = [...unsaved].filter(([key]) => ours(key)).map(([key, backup]) => ({ key, backup }));
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      const backup = ours(key) && !unsaved.has(key) ? parse(localStorage.getItem(key)) : undefined;
      if (backup) {
        out.push({ key, backup });
      }
    }
  } catch {
    /* 读不到存着的，手上那几份照样算 */
  }
  const own = (s: Stored): number => Number(s.key === ownKey(s.backup.prompt.requestId));
  return out.sort((a, b) => own(b) - own(a) || b.backup.at - a.backup.at);
}

function parse(raw: string | null): MergeBackup | undefined {
  try {
    const b = JSON.parse(raw ?? 'null') as MergeBackup | null;
    return typeof b?.prompt?.requestId === 'string' && Array.isArray(b.segments) && b.hunks && typeof b.hunks === 'object' ? b : undefined;
  } catch {
    return undefined;
  }
}

/** 第一份合条件的底。别的标签页（或重开之前那一页）留下的，`from` 记着是哪一份。 */
export function findMerge(want: (b: MergeBackup) => boolean): MergeBackup | undefined {
  const found = stored().find((s) => want(s.backup));
  if (!found || found.key === ownKey(found.backup.prompt.requestId)) {
    return found?.backup;
  }
  return { ...found.backup, from: { key: found.key, at: found.backup.at } };
}

/** 点过「写入」、还没等到回执的那几份。 */
export function unsettledMerges(): MergeBackup[] {
  return stored()
    .map((s) => s.backup)
    .filter((b) => b.answer !== undefined);
}
