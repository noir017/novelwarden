/**
 * 往一章的履历末尾记一行（格式在 model/ledgerFile.ts，读在 views/ledger.ts）。
 *
 * - **只追加**：经网关 `write mode=append`（过守卫与 2 MB 上限），旧行一字不动。
 * - **信封由这里填**：`at`（此刻）、`by`（谁记的）、`textHash`（调用方没给就是此刻的正文）、`chars`（只在 textHash 就是此刻的
 *   正文时填，别的版本的字数这里算不出来）。
 * - **同一份文件排队**：网关的追加是「读 → 拼 → 写」，两次追加挤在一起会丢一行；脚本批量记录时并发是常态，所以同一份
 *   履历的追加在进程里串起来。
 */
import * as path from 'node:path';
import type { NovelProject } from '../model/project';
import type { Chapter } from '../model/types';
import type { Workspace } from '../workspace';
import { countWords, hash } from '../model/fs';
import { CheckedLedgerInput, LEDGER_LIMITS, LEDGER_VERSION, LedgerEvent, localIso, renderLedgerLine } from '../model/ledgerFile';

export interface AppendedLedger {
  /** 履历文件（工程相对路径）。 */
  rel: string;
  event: LedgerEvent;
  /** 这一行对着的就是此刻的正文。 */
  current: boolean;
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

/** 记一行。正文不在章节根下（推导不出镜像路径）、网关拒绝（太大等）时抛，调用方转成一句话。 */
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
      ...(by ? { by } : {}),
      ...(input.data ? { data: input.data } : {}),
    };
    await ws.write(rel, { text: renderLedgerLine(event) }, { mode: 'append', review: false, what: `第 ${chapter.order} 章的履历` });
    return { rel, event, current };
  });
}
