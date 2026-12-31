/**
 * MCP 的执行端：**外部 agent 的一次工具调用，落到当前打开的这个工程上。**
 *
 * 协议在 [mcp/server.ts](../mcp/server.ts)，它只认 {@link McpBackend}。这里把那两个方法绑到
 * 一个 `ChatController` 上。每次调用各自做完，没有循环：
 *
 * | 调用的性质（工具自报的 `gate`） | 这里做什么 |
 * |---|---|
 * | `auto`（catalog / read / search / brief / check / impact、annotations list / open、候选稿除写回外的一切） | 直接跑，只进日志。不占生成位、不进对话页 |
 * | `mutating`（write / edit / sync、annotations done、candidate apply） | 占生成位、走 `runTask`（看得见、能停），在对话页挂一条工具条；**不等人点**，每一步记账、可撤销 |
 *
 * ## 不等人点，靠撤销兜底（第 19 / 25 条）
 *
 * 外部 agent 的操作从前要作者在对话页上一步步点头（`edit` 先问一句、`generate` 的产物等作者点写入、功能层的确认框照弹），
 * agent 一停就是半天。现在一次写盘调用跑在两个作用域里：
 *
 * - **替作者作答**（`runtime/agentCall.ts`）：功能层的确认框、调模型之前那一问、覆盖审阅、落盘卡片当场答掉，答了什么记下来；
 * - **改动账**（`workspace/journal.ts`）：网关动每一份文件之前先存一版历史（备注「Agent：<这一步> 之前」），结束时算出改了、
 *   建了、删了哪几份。
 *
 * 两样都记在对话页那一行工具条上（随会话落盘），也简短地回给 agent。作者在那一行上点「撤销这一步」
 * （{@link undoAgentStepFor}）就按文件放回改之前那一版；之后又被改过的不盖。宿主（Claude Code 之类）自己那一层
 * 「让不让调这个工具」的权限照旧是宿主的事。
 *
 * 回给 agent 的改动清单用对象名（`plot:12`、`character:林默`，经 `formatTarget` 换算；设计稿 3.4），
 * 对话页工具条、改动账与按文件撤销仍记真实路径。
 *
 * ## 对话页上的样子
 *
 * 外部 agent 的调用挂在当前会话里一个标着 MCP 的气泡上，连着几次调用接在同一个气泡里，
 * 作者在中间说了话就另起一个。
 *
 * ## 写前简报的软提醒
 *
 * 这一条 MCP 会话查过哪几章的 `brief` 记在会话的小本子上（`McpSessionMemo`，会话没了就没了）。新建一章正文（`write`
 * mode=create、target 是 `chapter:N`）而这一会话没查过那一章的 `brief`：照常落盘，结果末尾附一行提醒（{@link briefReminder}）。
 * 不拦、不重试；没有会话 id 的请求（REST、CLI）没有小本子，不提醒。
 *
 * 同一本小本子也经 `ToolEnv.memo` 交给工具：`brief` 在上面记文风指南与全局要求整份发过的指纹，同一会话再调、内容没变时换成一行
 * （`tools/novel/brief.ts`）。键各记各的，这里不认识工具记了什么。
 */
import type { ChatController } from './index';
import type { AddonMcpTurnBinding } from '../addons/types';
import type { McpBackend, McpCallResult, McpSessionMemo } from '../mcp/server';
import { createNovelTools } from '../tools/novel';
import { chapterArg } from '../tools/novel/naming';
import { loadTargetIndex } from '../tools/novel/locator';
import { briefReminder, chapterCreateTarget } from '../tools/novel/write';
import type { ToolRun } from '../tools/types';
import { buildStateBrief } from '../views/stateBrief';
import { TaskSnapshot, activeTasks, runTask } from '../runtime/progress';
import { describeError, scoped } from '../runtime/logger';
import { AgentCall, newAgentCall, withAgentCall } from '../runtime/agentCall';
import { AgentAnswer, AgentStepChanges, FileChange, hasChanges, normalizeAgentStep } from '../model/agentStep';
import { ChatTurn, TurnToolCall, makeTurnId, nowIso } from '../model/session';
import { formatTarget, kindOfPath } from '../workspace';
import type { TargetIndex } from '../workspace';
import { ChangeJournal, withJournal } from '../workspace/journal';
import { describeUndo, undoAgentStep } from '../features/agentUndo';
import { pushPipeline } from './chat';
import { persistSession } from './persist';
import { serializeSession, serializeTurn } from './serialize';

const log = scoped('MCP');

/** 参数那一段的上限。路径与查询词都短，几百字够看，一大段内嵌文本没必要全留。 */
const ARGS_LIMIT = 800;
/** 返回那一段的上限。工具按契约本就回短文本，这道闸只防写坏了的那一个。 */
const RESULT_LIMIT = 2000;
/** 替作者答掉的那一问随会话落盘：问题与说明各留多长（说明里可能列着几十章）。 */
const QUESTION_LIMIT = 300;
const ANSWER_DETAIL_LIMIT = 600;
/** 回给 agent 的那份清单：改动、代答各列几条（其余说「另有 N 份」）。它每走一步都重烧一遍上下文。 */
const AGENT_LIST_LIMIT = 8;
/** 会话小本子上记「查过 brief 的章号」那一项的键。 */
const BRIEFED_KEY = 'briefedChapters';
/** 外部 agent 每一次写盘调用外面套的那个长任务的展示名（进度条上那一行）。 */
const MCP_TASK = 'MCP';

/** MCP 调用来源（B 在 `mcp/server.ts` 给 `McpBackend.call` 加的可选第 4 参数）。 */
export interface McpCallOrigin {
  sessionId: string;
}

/** 支持 `origin` 的 `McpBackend`（可选第 4 参数，完全兼容旧 `McpBackend` 接口）。 */
export interface OriginAwareMcpBackend extends McpBackend {
  call(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    origin?: McpCallOrigin,
    client?: string,
    memo?: McpSessionMemo
  ): Promise<McpCallResult>;
}

/** 把这个工程端给 MCP。**每次调用现取**当前会话：作者可能在中途换了会话。 */
export function createMcpBackend(c: ChatController): OriginAwareMcpBackend {
  return {
    brief: () => buildStateBrief(c.project, c.current.target),
    call: (name, args, signal, origin, client, memo) => callTool(c, name, args, signal, origin, client, memo),
  };
}

/** 这一会话查过 brief 的章号（小本子上那一项，没有就建）。 */
function briefedChapters(memo: McpSessionMemo): Set<number> {
  const had = memo.get(BRIEFED_KEY);
  if (had instanceof Set) {
    return had as Set<number>;
  }
  const fresh = new Set<number>();
  memo.set(BRIEFED_KEY, fresh);
  return fresh;
}

async function callTool(
  c: ChatController,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  origin?: McpCallOrigin,
  client?: string,
  memo?: McpSessionMemo
): Promise<McpCallResult> {
  // 让已注册扩展按 origin（或启发式）认领当前托管轮次；未认领则落回对话页 MCP 气泡。
  let managed: AddonMcpTurnBinding | undefined;
  for (const addon of c.addons) {
    managed = addon.resolveMcpTurn?.(origin);
    if (managed) break;
  }
  const session = managed?.session ?? c.current;
  const isVisible = () => (managed ? managed.isVisible() : true);
  const sidField = managed ? { sessionId: session.id } : {};

  const tools = createNovelTools({
    project: c.project,
    workspace: c.workspace,
    drafts: c.drafts,
    sessionId: session.id,
    // 回复批注时署的名：托管 agent 用它的名字，外面连进来的用 MCP 客户端报的名字。
    agentName: (managed?.agentName ?? client) || 'agent',
    // 会话的小本子（`brief` 同一会话不重发文风指南与全局要求）；没有会话 id 的请求没有。
    ...(memo ? { memo } : {}),
  });
  const intent = tools.intent(name, args);

  // 查询：不花钱不改东西，挂上对话页只会把作者要看的那几条淹掉。认不出的名字也走这条——
  // 注册表会回一句「没有叫 X 的工具，可用的是…」。
  if (!intent || intent.gate === 'auto') {
    const r = await tools.invoke(name, args, quietRun(signal));
    const no = name === 'brief' && r.ok ? chapterArg(args.chapter) : undefined;
    if (memo && no !== undefined) {
      briefedChapters(memo).add(no);
    }
    return { text: r.text, isError: !r.ok };
  }

  // 参数本来就不对的调用当场回话：不占锁、不挂气泡。
  const issue = tools.check(name, args);
  if (issue) {
    return { text: issue, isError: true };
  }

  // 与对话页的单步创作共用同一把锁：那边正在流式出稿、这边又改同一章，落盘会互相盖。
  const action = typeof args.action === 'string' && args.action.trim() ? ` ${args.action.trim()}` : '';
  const lease = c.beginGeneration(`Agent 调用「${name}${action}」`);
  if (!lease) {
    return { text: describeBusy(c.generationHolder(), activeTasks(c.project.root)), isError: true };
  }
  const relay = () => lease.abort();
  if (signal.aborted) {
    relay();
  } else {
    signal.addEventListener('abort', relay, { once: true });
  }
  // 外部 MCP 气泡属于对话页，同步对话页忙碌态；托管 agent 的写盘工具只逐次占锁，不搅动对话页的忙碌态。
  if (!managed && isVisible()) {
    c.post({ type: 'busy', value: true });
  }

  const turn = managed ? managed.turn : openTurn(c);
  const row: TurnToolCall = {
    callId: makeTurnId(),
    name,
    title: intent.title,
    ok: false,
    summary: '进行中…',
    elapsedMs: 0,
    argsText: describeArgs(args),
  };
  turn.segments = [...(turn.segments ?? []), { kind: 'tool', call: row }];
  if (isVisible()) {
    c.post({
      type: 'toolCall',
      turnId: turn.id,
      callId: row.callId,
      name,
      title: row.title,
      detail: intent.detail,
      argsText: row.argsText,
      ...sidField,
    });
  }

  const call = newAgentCall();
  const journal = new ChangeJournal(c.project, `Agent：${intent.title} 之前`);
  // 新建一章正文、这一会话又没查过那一章的 brief：落盘之后附一行提醒（见文件头）。
  const created = name === 'write' && memo ? chapterCreateTarget(args) : undefined;
  const remind = created && memo && !briefedChapters(memo).has(created.no) ? created : undefined;
  let settled: AgentStepChanges | undefined;
  /** 结账（只结一次）：改动与代答记到那一行上，回一段给 agent 的清单。出错的那条路上也结——改了一半的也要退得回去。 */
  let ledger: string | undefined;
  const settle = async (): Promise<string> => {
    if (ledger === undefined) {
      const step: AgentStepChanges = { ...(await journal.finish()), ...(call.external.length > 0 ? { external: call.external } : {}) };
      settled = step;
      recordStep(row, step, call);
      // 同号多份正文、孤儿细纲要靠两份列表才认得出（认不出就给路径），所以有改动时现读一次；读不出就不带，名字照样换得出。
      const index: TargetIndex | undefined = hasChanges(step)
        ? await loadTargetIndex(c.project).catch((err) => {
            log.debug('改动清单换对象名时读章节列表失败，按单份算', describeError(err));
            return undefined;
          })
        : undefined;
      ledger = describeStepForAgent(step, call.answers, (rel) => formatTarget(c.project, rel, index));
      if (hasChanges(step)) {
        log.info(`Agent「${intent.title}」改了 ${step.files.length} 份文件`, step.files.map((f) => `${f.status} ${f.path}`).join('｜'));
      }
    }
    return ledger;
  };

  try {
    return await runTask(
      MCP_TASK,
      async (task) => {
        // 进度条上的「停止」与对话页的「停止」是同一件事。
        if (task.signal.aborted) {
          relay();
        } else {
          task.signal.addEventListener('abort', relay, { once: true });
        }
        task.report({ message: intent.title });

        // 写盘的工具都自己落盘（经网关、写前存版），没有要替作者「采纳」的草稿，也不往对话页流正文。
        const r = await withAgentCall(call, () =>
          withJournal(journal, () =>
            tools.invoke(name, args, {
              signal: lease.signal,
              report: (message) => c.toast(message),
              usage: { record: (calls) => log.info(`${name} 调了 ${calls} 次模型`) },
            })
          )
        );
        settleRow(row, {
          ok: r.ok,
          summary: r.error ?? r.display?.detail ?? firstLine(r.text),
          elapsedMs: r.elapsedMs,
          text: r.text,
        });
        const ledgerText = await settle();
        // 新建前不知道落点（写入时由 locator 算出来，镜像细纲、分卷），所以按「这一步新建的文件是不是第 N 章正文」认。
        const made =
          remind &&
          r.ok &&
          settled?.files.some((f) => {
            const k = f.status === 'created' ? kindOfPath(c.project, f.path) : undefined;
            return k?.kind === 'chapter' && k.no === remind.no;
          });
        const text = [r.text, ledgerText, made ? briefReminder(remind.no) : ''].filter(Boolean).join('\n\n');
        return { text, isError: !r.ok };
      },
      { scope: 'MCP' }
    );
  } catch (err) {
    const message = describeError(err);
    log.warn(`MCP 调用 ${name} 失败`, message);
    settleRow(row, { ok: false, summary: message, elapsedMs: 0, text: message });
    return { text: [`执行失败：${message}`, await settle()].filter(Boolean).join('\n\n'), isError: true };
  } finally {
    signal.removeEventListener('abort', relay);
    await settle().catch((err) => log.warn('结 Agent 这一步的改动账失败', describeError(err)));
    if (isVisible()) {
      postRow(c, turn.id, row, managed ? session.id : undefined);
    }
    lease.release();
    if (isVisible()) {
      if (!managed) {
        c.post({ type: 'busy', value: false });
      }
      c.post({ type: 'turnDone', turn: serializeTurn(turn), ...sidField });
    }
    await persistSession(c, session);
    // write / edit / sync 会真的改磁盘，流水线必须刷。
    await pushPipeline(c);
    // 有实际落盘变动时通知工程级 Git 自动同步（未开启时内部直接忽略，开启后按节流合并提交推送）。
    if (settled && hasChanges(settled)) {
      const paths = settled.files.map((f) => f.path);
      if (name === 'sync') {
        for (const p of paths.slice(1)) {
          c.notifyFileSaved(p);
        }
        c.notifyChapterFinalized(paths[0]);
      } else if (paths.length > 0) {
        for (const p of paths) {
          c.notifyFileSaved(p);
        }
      } else {
        c.notifyFileSaved();
      }
    }
    if (isVisible()) {
      if (managed) {
        managed.onSessionUpdated?.(session);
      } else {
        c.post({ type: 'session', session: serializeSession(c.current) });
      }
    }
  }
}

/** 按可选 sessionId 查找要撤销的会话与轮次（兼容对话页 MCP 气泡与 Agent 页托管轮次）。 */
function findUndoTarget(
  c: ChatController,
  turnId: string,
  sessionId?: string
): { session: ChatController['current']; turn: ChatTurn; isAgent: boolean } | undefined {
  if (sessionId) {
    for (const addon of c.addons) {
      const hit = addon.findUndoTarget?.(turnId, sessionId);
      if (hit) {
        return { ...hit, isAgent: true };
      }
    }
  }
  const chatTurn = c.current.turns.find((t) => t.id === turnId);
  if (chatTurn) {
    return { session: c.current, turn: chatTurn, isAgent: false };
  }
  for (const addon of c.addons) {
    const hit = addon.findUndoTarget?.(turnId);
    if (hit) {
      return { ...hit, isAgent: true };
    }
  }
  return undefined;
}

/**
 * 撤销外部 agent 的一步（对话页那一行上的「撤销这一步」）：照那一行记的改动账逐份放回改之前那一版
 * （`features/agentUndo.ts`）。找不到那一行、撤销过了、没有改动都只说一句；有任务在跑不撤。
 */
export async function undoAgentStepFor(
  c: ChatController,
  msg: { turnId: string; callId: string; dirty?: string[]; sessionId?: string }
): Promise<void> {
  const found = findUndoTarget(c, msg.turnId, msg.sessionId);
  const turn = found?.turn;
  const row = turn?.segments?.find((s) => s.kind === 'tool' && s.call.callId === msg.callId);
  const call = row?.kind === 'tool' ? row.call : undefined;
  if (!found || !turn || !call) {
    c.toast('找不到这一步了（会话换过或被改过）。', 'error');
    return;
  }
  if (call.undone) {
    c.toast(`这一步已经撤销过了：${call.undone.summary}`);
    return;
  }
  const step = normalizeAgentStep(call.changes);
  if (!hasChanges(step)) {
    c.toast('这一步没有改动任何东西，没什么可撤销的。');
    return;
  }
  // 撤销的时候占着生成位：不让外部 agent 的下一步与它同时写。
  const lease = c.beginGeneration('撤销 Agent 的一步');
  const busy = !lease || activeTasks(c.project.root).length > 0;
  try {
    const outcome = await undoAgentStep(c.project, step, {
      busy,
      dirty: Array.isArray(msg.dirty) ? msg.dirty.filter((p): p is string => typeof p === 'string') : [],
      label: call.title,
    });
    const summary = describeUndo(outcome);
    if (outcome.refused) {
      c.toast(summary, 'error');
      return;
    }
    call.undone = { at: nowIso(), summary };
    c.toast(`已撤销「${call.title}」：${summary}`, outcome.restored.length + outcome.trashed.length === 0 && outcome.skipped.length > 0 ? 'error' : 'info');
    const sid = found.isAgent ? found.session.id : undefined;
    postRow(c, turn.id, call, sid);
    c.post({ type: 'turnDone', turn: serializeTurn(turn), ...(sid ? { sessionId: sid } : {}) });
    await persistSession(c, found.session);
    await c.pushState({ immediateCandidates: true });
    if (outcome.restored.length + outcome.trashed.length > 0) {
      c.notifyFileSaved();
    }
  } finally {
    lease?.release();
  }
}

/**
 * 撤销这一轮里所有未撤销的 MCP 写盘步骤（托管 agent 气泡或 MCP 气泡上的「撤销这一轮」）：
 * 按发生顺序**倒序**逐个撤销，复用 `features/agentUndo.ts` 的规则（之后又被改过的跳过、撤之前先存一版）。
 */
export async function undoAgentTurnFor(
  c: ChatController,
  msg: { turnId: string; dirty?: string[]; sessionId?: string }
): Promise<void> {
  const found = findUndoTarget(c, msg.turnId, msg.sessionId);
  const turn = found?.turn;
  if (!found || !turn) {
    c.toast('找不到这一轮了（会话换过或被改过）。', 'error');
    return;
  }
  const sid = found.isAgent ? found.session.id : undefined;
  const sidField = sid ? { sessionId: sid } : {};
  const steps: { call: TurnToolCall; changes: AgentStepChanges }[] = [];
  for (const seg of turn.segments ?? []) {
    if (seg.kind !== 'tool' || seg.call.native || seg.call.undone) {
      continue;
    }
    const step = normalizeAgentStep(seg.call.changes);
    if (hasChanges(step)) {
      steps.push({ call: seg.call, changes: step });
    }
  }
  if (steps.length === 0) {
    c.toast('这一轮没有可撤销的写盘步骤。');
    c.post({ type: 'turnDone', turn: serializeTurn(turn), ...sidField });
    return;
  }

  const lease = c.beginGeneration('撤销 Agent 的一轮');
  const busy = !lease || activeTasks(c.project.root).length > 0;
  const dirty = Array.isArray(msg.dirty) ? msg.dirty.filter((p): p is string => typeof p === 'string') : [];
  try {
    let undoneSteps = 0;
    let restored = 0;
    let trashed = 0;
    let skipped = 0;
    // 倒序逐个撤：后一步改过的同一份文件先退回，前一步才能对上指纹。
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const { call, changes } = steps[i];
      const outcome = await undoAgentStep(c.project, changes, {
        busy,
        dirty,
        label: call.title,
      });
      const summary = describeUndo(outcome);
      if (outcome.refused) {
        c.toast(summary, 'error');
        if (undoneSteps > 0) {
          await persistSession(c, found.session);
        }
        c.post({ type: 'turnDone', turn: serializeTurn(turn), ...sidField });
        return;
      }
      call.undone = { at: nowIso(), summary };
      undoneSteps += 1;
      restored += outcome.restored.length;
      trashed += outcome.trashed.length;
      skipped += outcome.skipped.length;
      postRow(c, turn.id, call, sid);
    }
    const detail = [
      `共撤销 ${undoneSteps} 步`,
      restored > 0 ? `放回 ${restored} 份` : '',
      trashed > 0 ? `搬进回收站 ${trashed} 份` : '',
      skipped > 0 ? `跳过 ${skipped} 份` : '',
    ]
      .filter(Boolean)
      .join('，');
    c.toast(`已撤销这一轮：${detail}`, restored + trashed === 0 && skipped > 0 ? 'error' : 'info');
    await persistSession(c, found.session);
    c.post({ type: 'turnDone', turn: serializeTurn(turn), ...sidField });
    await c.pushState({ immediateCandidates: true });
    if (restored + trashed > 0) {
      c.notifyFileSaved();
    }
  } finally {
    lease?.release();
  }
}

/**
 * 生成位被占时回给 agent 的那一句：谁占着、跑了多久、怎么办（从前一律说「对话页里正在跑另一个生成任务」，agent 以为是作者在用，
 * 其实多半是它自己上一次超时断开的调用还在跑）。
 *
 * 占位方是一次 MCP 调用（任务表里有它套的那一行 MCP）、那次调用又开了长任务（同步细纲之类）时，报那个长任务的名字（拿锁之后才开的），
 * 比工具名好懂；对话页的生成、撤销不开任务，任务表里别的是工程页上另开的、与锁无关，只报占位方。占位方说不上来时退回任务表里最近开的那一个。
 * 纯函数：`holder` 与 `tasks` 由调用方现取。
 */
export function describeBusy(
  holder: { label: string; elapsedMs: number } | undefined,
  tasks: readonly TaskSnapshot[]
): string {
  // 拿锁之后开的（两份快照前后差几毫秒，放一点余量）。
  const since = (t: TaskSnapshot): boolean => !holder || t.elapsedMs <= holder.elapsedMs + 50;
  const viaAgent = !holder || tasks.some((t) => t.title === MCP_TASK && since(t));
  const inner = viaAgent ? tasks.filter((t) => t.title !== MCP_TASK && since(t)) : [];
  const task = inner[inner.length - 1];
  const what = task?.title ?? holder?.label;
  if (!what) {
    return 'Novelwarden 正在跑另一个生成任务。等它结束再试，或者请作者先停掉它。';
  }
  const ms = holder?.elapsedMs ?? task?.elapsedMs ?? 0;
  const by = task && holder && holder.label !== task.title ? `，由${holder.label}发起` : '';
  const progress = task?.current !== undefined && task.total !== undefined ? `，进度 ${task.current}/${task.total}` : '';
  return (
    `Novelwarden 当前正在运行「${what}」（已运行 ${describeSeconds(ms)}${progress}${by}），同一时刻只能跑一个写盘或生成任务。` +
    '请等它结束再试，或者请作者在 Novelwarden 的进度条上先取消它。'
  );
}

/** `42 秒`、`3 分 5 秒`（锁冲突那一句用；不足 1 秒按 1 秒说）。 */
function describeSeconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

/** 查询那一条路的 `ToolRun`：没人看，说的话进日志。 */
function quietRun(signal: AbortSignal): ToolRun {
  return {
    signal,
    report: (message) => log.debug(message),
    usage: { record: () => undefined },
  };
}

/**
 * 这次调用挂在哪个气泡上：会话最后一轮就是 MCP 的气泡就接着用，否则另起一个。
 * 作者在中间说过话，那就是另一段事了。
 */
/**
 * 在当前对话会话中记录一次带改动账的作者操作（如作者采纳候选稿），提供与外部 agent 同一套单次撤销入口。
 * 仅在真正改动了磁盘文件时调用；取消、冲突或重复提交不调用，避免产生空记录。
 */
export async function recordAuthorStep(
  c: ChatController,
  info: {
    name: string;
    title: string;
    summary: string;
    ok: boolean;
    elapsedMs: number;
    changes: AgentStepChanges;
    args?: Record<string, unknown>;
    resultText?: string;
  }
): Promise<void> {
  const turn = openTurn(c);
  const row: TurnToolCall = {
    callId: makeTurnId(),
    name: info.name,
    title: info.title,
    ok: info.ok,
    summary: info.summary,
    elapsedMs: info.elapsedMs,
    ...(info.args ? { argsText: describeArgs(info.args) } : {}),
    ...(info.resultText ? { resultText: clip(info.resultText, RESULT_LIMIT) } : {}),
    changes: info.changes,
  };
  turn.segments = [...(turn.segments ?? []), { kind: 'tool', call: row }];
  c.post({
    type: 'toolCall',
    turnId: turn.id,
    callId: row.callId,
    name: row.name,
    title: row.title,
    ...(row.argsText ? { argsText: row.argsText } : {}),
  });
  postRow(c, turn.id, row);
  c.post({ type: 'turnDone', turn: serializeTurn(turn) });
  await persistSession(c, c.current);
  c.post({ type: 'session', session: serializeSession(c.current) });
}

function openTurn(c: ChatController): ChatTurn {
  const turns = c.current.turns;
  const last = turns[turns.length - 1];
  if (last?.role === 'assistant' && last.mcp) {
    return last;
  }
  const turn: ChatTurn = { id: makeTurnId(), role: 'assistant', content: '', at: nowIso(), mcp: true };
  turns.push(turn);
  c.post({ type: 'turnDone', turn: serializeTurn(turn) });
  return turn;
}

/** 把这一步的改动账与代答记到那一行上。代答截短（它随会话落盘）；没有就不留这两个键。 */
function recordStep(row: TurnToolCall, step: AgentStepChanges, call: AgentCall): void {
  if (hasChanges(step)) {
    row.changes = step;
  }
  if (call.answers.length > 0) {
    row.answers = call.answers.map((a) => ({
      kind: a.kind,
      question: clip(a.question, QUESTION_LIMIT),
      ...(a.detail ? { detail: clip(a.detail, ANSWER_DETAIL_LIMIT) } : {}),
      answer: clip(a.answer, QUESTION_LIMIT),
    }));
  }
}

/**
 * 回给 agent 的那份清单：改了哪几份、替作者答了什么。**要短**——它每走一步都重烧一遍上下文，所以每样只列前几条，
 * 问题只留第一行。没有改动也没有代答就是空串。`name` 把路径说成对象名（缺省原样给路径）：agent 只按对象说话。
 */
export function describeStepForAgent(
  step: AgentStepChanges,
  answers: readonly AgentAnswer[],
  name: (rel: string) => string = (rel) => rel
): string {
  const parts: string[] = [];
  if (hasChanges(step)) {
    const lines = step.files.slice(0, AGENT_LIST_LIMIT).map((f) => `- ${describeChange(f, name)}`);
    if (step.files.length > AGENT_LIST_LIMIT) {
      lines.push(`- 另有 ${step.files.length - AGENT_LIST_LIMIT} 份`);
    }
    if (step.marks) {
      lines.push('- 推了工程进度（全文大纲 / 叙事线判到第几章）');
    }
    for (const ext of step.external ?? []) {
      lines.push(`- 我的技能库里装了「${ext.name}」`);
    }
    parts.push(`这一步的改动（作者可以在 Novelwarden 对话页上撤销）：\n${lines.join('\n')}`);
  }
  if (answers.length > 0) {
    const lines = answers.slice(0, AGENT_LIST_LIMIT).map((a) => `- ${short(firstLine(a.question), 80)} → ${short(a.answer, 40)}`);
    if (answers.length > AGENT_LIST_LIMIT) {
      lines.push(`- 另有 ${answers.length - AGENT_LIST_LIMIT} 处`);
    }
    parts.push(`途中的确认已按缺省作答：\n${lines.join('\n')}`);
  }
  return parts.join('\n');
}

function describeChange(f: FileChange, name: (rel: string) => string): string {
  const words =
    f.wordsBefore !== undefined && f.wordsAfter !== undefined ? `，${f.wordsBefore} → ${f.wordsAfter} 字` : f.wordsAfter !== undefined ? `，${f.wordsAfter} 字` : '';
  const unsaved = f.unsaved ? `（改之前那一版没存下：${f.unsaved}）` : '';
  if (f.status === 'moved') {
    return `改名 ${name(f.from ?? '')} → ${name(f.path)}${f.edited ? `，内容也改了${words}` : ''}${unsaved}`;
  }
  const verb = f.status === 'created' ? '新建' : f.status === 'deleted' ? '删除（进回收站）' : '修改';
  return `${verb} ${name(f.path)}${words}${unsaved}`;
}

function settleRow(row: TurnToolCall, r: { ok: boolean; summary: string; elapsedMs: number; text: string }): void {
  row.ok = r.ok;
  row.summary = r.summary;
  row.elapsedMs = r.elapsedMs;
  row.resultText = r.text ? clip(r.text, RESULT_LIMIT) : undefined;
}

function postRow(c: ChatController, turnId: string, row: TurnToolCall, sessionId?: string): void {
  c.post({
    type: 'toolResult',
    turnId,
    callId: row.callId,
    name: row.name,
    ok: row.ok,
    summary: row.summary,
    elapsedMs: row.elapsedMs,
    argsText: row.argsText,
    resultText: row.resultText,
    ...(row.changes ? { changes: row.changes } : {}),
    ...(row.answers ? { answers: row.answers } : {}),
    ...(row.undone ? { undone: row.undone } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
}

/** 截一段给界面看的文本。**说出自己截了**（第 2 条：不静默截断）。 */
function clip(text: string, limit: number): string {
  const trimmed = text.trimEnd();
  return trimmed.length <= limit
    ? trimmed
    : `${trimmed.slice(0, limit)}\n…（还有 ${trimmed.length - limit} 字，已截断）`;
}

/** 一行里的短引：超长就截断，末尾一个省略号。 */
function short(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function describeArgs(args: Record<string, unknown>): string | undefined {
  if (Object.keys(args).length === 0) {
    return undefined;
  }
  try {
    return clip(JSON.stringify(args, null, 2), ARGS_LIMIT);
  } catch {
    return undefined;
  }
}

function firstLine(text: string): string {
  const idx = text.indexOf('\n');
  return idx === -1 ? text : text.slice(0, idx);
}
