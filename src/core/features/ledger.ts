/**
 * 往一章的履历末尾记一行（格式在 model/ledgerFile.ts，读在 views/ledger.ts）。
 *
 * - **只追加**：经网关 `write mode=append`（过守卫与 2 MB 上限），旧行一字不动。
 * - **信封由这里填**：`at`（此刻）、`by`（谁记的）、`textHash`（调用方没给就是此刻的正文）、`chars`（只在 textHash 就是此刻的
 *   正文时填，别的版本的字数这里算不出来）。
 * - **同一份文件排队**：网关的追加是「读 → 拼 → 写」，两次追加挤在一起会丢一行；脚本批量记录时并发是常态，所以同一份
 *   履历的追加在进程里串起来。
 * - **同一个 `requestId` 只记一行**：写回之后断了线，调用方不知道记没记上，拿同一个编号原样重发就行。查重在队列里面做，
 *   两次重发挤在一起也只落一行；内容不同就是冲突，抛，不猜哪一份对。
 */
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { NovelProject } from '../model/project';
import type { Chapter } from '../model/types';
import type { Workspace } from '../workspace';
import { readChapterLedger } from '../views/ledger';
import { countWords, hash } from '../model/fs';
import { CheckedLedgerInput, LEDGER_LIMITS, LEDGER_VERSION, LedgerEvent, localIso, renderLedgerLine } from '../model/ledgerFile';

export interface AppendedLedger {
  /** 履历文件（工程相对路径）。 */
  rel: string;
  event: LedgerEvent;
  /** 这一行对着的就是此刻的正文。 */
  current: boolean;
  /** 这个 `requestId` 之前就记过：`event` 是原来那一行，这一次没有追加。 */
  replayed?: boolean;
}

/** 每份履历文件（绝对路径）上一次追加的那个 promise：同一份排队，不同份各走各的。 */
const queues = new Map<string, Promise<unknown>>();

function serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) {
      queues.delete(key);
    }
  });
  return next;
}

/**
 * 重发的这一份与原来那一行哪几样不同。只比调用方给的：时间、字数、谁记的由这里填，不算内容。
 *
 * 没给 `textHash` 时不比它——那一行记的是当时的正文，重发之前正文可能又改过，那仍是同一次请求。
 */
function differingFields(input: CheckedLedgerInput, event: LedgerEvent): string[] {
  const out = (['kind', 'status', 'summary', 'run'] as const).filter((key) => (input[key] ?? '') !== (event[key] ?? '')) as string[];
  if (input.textHash !== undefined && input.textHash !== event.textHash) {
    out.push('textHash');
  }
  // 过一遍 JSON 再比：读回来的那一份就是这么存下去的（`-0` 之类存完会变样）。键的顺序不算不同。
  const stored = input.data === undefined ? undefined : JSON.parse(JSON.stringify(input.data));
  if (!isDeepStrictEqual(stored, event.data)) {
    out.push('data');
  }
  return out;
}

/** 记一行。同一个 `requestId` 内容不同、正文不在章节根下（推导不出镜像路径）、网关拒绝（太大等）时抛，调用方转成一句话。 */
export async function appendLedger(
  ws: Workspace,
  project: NovelProject,
  chapter: Chapter,
  input: CheckedLedgerInput,
  opts: { by?: string; now?: Date } = {}
): Promise<AppendedLedger> {
  const rel = project.ledgerMirrorOf(chapter.relPath);
  if (!rel) {
    throw new Error(`第 ${chapter.order} 章的正文不在章节根下（${chapter.relPath}），推导不出履历放哪。`);
  }
  return serialize(path.resolve(project.pathOf(rel)), async () => {
    const body = (await ws.read(chapter.relPath)).text.trim();
    const now = hash(body);
    if (input.requestId !== undefined) {
      const had = await readChapterLedger(ws, project, chapter);
      if (had.error) {
        throw new Error(`履历读不出来，没法核对 requestId 记没记过：${had.error}`);
      }
      const event = had.events.find((e) => e.requestId === input.requestId);
      if (event) {
        const diff = differingFields(input, event);
        if (diff.length > 0) {
          throw new Error(
            `requestId「${input.requestId}」在第 ${chapter.order} 章已经记过一条内容不同的（${event.at} 的 ${event.kind}，不同的是 ${diff.join('、')}）。` +
              '是同一次就照原内容重发，是新的一条就换一个 requestId。'
          );
        }
        return { rel, event, current: event.textHash === now, replayed: true };
      }
    }
    const textHash = input.textHash ?? now;
    const current = textHash === now;
    const by = (opts.by ?? '').trim().slice(0, LEDGER_LIMITS.by);
    const event: LedgerEvent = {
      v: LEDGER_VERSION,
      at: localIso(opts.now ?? new Date()),
      kind: input.kind,
      ...(input.status ? { status: input.status } : {}),
      textHash,
      ...(current ? { chars: now === chapter.contentHash ? chapter.wordCount : countWords(body) } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.run ? { run: input.run } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
      ...(by ? { by } : {}),
      ...(input.data ? { data: input.data } : {}),
    };
    await ws.write(rel, { text: renderLedgerLine(event) }, { mode: 'append', review: false, what: `第 ${chapter.order} 章的履历` });
    return { rel, event, current };
  });
}
