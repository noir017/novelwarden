import { getHost } from '../host';
import { CancelledError } from '../llm/provider';
import { describeError, elapsed, formatDuration, scoped } from './logger';

/**
 * 长任务登记处。
 *
 * `Host.progress` 只把进度交给宿主自己的 UI（VS Code 的通知条 / 独立版的
 * toast），网页里看不见——「同步 76 章细纲」跑起来之后界面上什么都没有，
 * 只能干等。这里在它外面补一层：把每次进度同时记进一张进程内的表，
 * 由 `ChatController` 订阅后广播给所有前端，工程页据此画进度条。
 *
 * 三件事一次做完，调用方只写一遍：
 * 1. 宿主原生进度（通知条、可取消）照旧；
 * 2. 结构化进度（第几项/共几项）推给网页；
 * 3. 开始 / 每步 / 结束都进日志，附耗时。
 */

export interface TaskSnapshot {
  id: string;
  /** 展示名，如「同步章节细纲」。不带「Novelwarden：」前缀。 */
  title: string;
  /** 当前在做什么，如「第 12 章《夜访》」。 */
  message: string;
  /** 已完成项数 / 总项数。两者都有才画进度条。 */
  current?: number;
  total?: number;
  /** 已运行毫秒数（快照时刻）。前端自己续着走秒。 */
  elapsedMs: number;
  /**
   * 能在「这一项做完之后」停下（可暂停长任务只在项与项之间停，从前用于批量写章，D10）。前端据此多给一颗
   * 「写完这一章就停」。
   */
  pausable?: boolean;
  /** 作者已经点过「写完这一章就停」：这一项做完就收。 */
  stopping?: boolean;
}

/**
 * 任务结束时的那一句（D24）。前端出一条带按钮的提示——「打开第 3 章」直接开那一章，
 * 而不是像上游那样跳到输出面板。给了它的任务不再另外 `toast`（不重复）。
 */
export interface TaskNotice {
  message: string;
  level?: 'info' | 'error';
  /** 提示条上的按钮：打开这一章（`plotRelPath`），或者打开一个会话（`sessionId`）。 */
  open?: TaskOpen;
}

export type TaskOpen = { plotRelPath: string; label: string } | { sessionId: string; label: string };

export interface TaskFinished extends TaskNotice {
  id: string;
  title: string;
  /** 任务属于哪个工程（{@link setTaskOwnerResolver}）。没有归属的人人都看得见。 */
  owner?: string;
}

export interface TaskContext {
  /** 取消信号：用户点了宿主的取消，或前端点了进度条上的「停止」。 */
  readonly signal: AbortSignal;
  /**
   * 汇报进度。传字符串只改文案；传对象可同时给出 `current` / `total`，
   * 前端据此画进度条。字段留空表示沿用上一次的值。
   */
  report(update: string | { message?: string; current?: number; total?: number }): void;
  /**
   * 作者点过「写完这一项就停」没有（`pausable` 的任务才会有）。任务在每一项之间看一眼，
   * 是就收——正在做的那一项照常做完，与「停止」（中断正在做的）是两回事。
   */
  stopRequested(): boolean;
  /** 任务结束时说的那一句（{@link TaskNotice}）。多次调用以最后一次为准。 */
  finish(notice: TaskNotice): void;
}

interface TaskState extends TaskSnapshot {
  startedAt: number;
  abort: AbortController;
  owner?: string;
}

const log = scoped('任务');
const tasks = new Map<string, TaskState>();
const listeners = new Set<() => void>();
const finishers = new Set<(t: TaskFinished) => void>();
let counter = 0;
let ownerResolver: () => string | undefined = () => undefined;

/**
 * 任务开跑时记下它属于哪个工程（独立版一个进程同时开着几个工程，进度条只该出现在
 * 那个工程的窗口里）。插件一个进程一个工程，不设。
 */
export function setTaskOwnerResolver(fn: () => string | undefined): void {
  ownerResolver = fn;
}

/**
 * 这个任务该不该给 `owner` 那个工程的窗口看。不问归属（undefined）的都看；没有归属的任务谁都看；
 * `null` 是没开工程的窗口，只看没有归属的。
 */
export function visibleTo(taskOwner: string | undefined, owner: string | null | undefined): boolean {
  return owner === undefined || !taskOwner || taskOwner === owner;
}

/** 当前在跑的任务快照，按开始时间正序。`owner` 的意思见 {@link visibleTo}。 */
export function activeTasks(owner?: string | null): TaskSnapshot[] {
  return [...tasks.values()]
    .filter((t) => visibleTo(t.owner, owner))
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((t) => ({
      id: t.id,
      title: t.title,
      message: t.message,
      current: t.current,
      total: t.total,
      elapsedMs: Date.now() - t.startedAt,
      ...(t.pausable ? { pausable: true, stopping: !!t.stopping } : {}),
    }));
}

/** 任务说完那一句（{@link TaskNotice}）时回调。返回的 dispose 必须在宿主销毁时调用。 */
export function onTaskFinished(fn: (t: TaskFinished) => void): { dispose(): void } {
  finishers.add(fn);
  return { dispose: () => void finishers.delete(fn) };
}

/**
 * 前端点「写完这一章就停」。只对 `pausable` 的任务有效；未知 id（任务刚好结束）当作无事发生。
 */
export function requestStop(id: string): boolean {
  const task = tasks.get(id);
  if (!task || !task.pausable) {
    return false;
  }
  if (!task.stopping) {
    log.info(`用户要求「${task.title}」做完这一项就停`, `已运行 ${formatDuration(Date.now() - task.startedAt)}`);
    task.stopping = true;
    notify();
  }
  return true;
}

/** 任务表有变化时回调（新增/进度/结束）。返回的 dispose 必须在宿主销毁时调用。 */
export function onTasksChanged(fn: () => void): { dispose(): void } {
  listeners.add(fn);
  return { dispose: () => void listeners.delete(fn) };
}

/** 前端点「停止」。未知 id（任务刚好结束）当作无事发生。 */
export function cancelTask(id: string): boolean {
  const task = tasks.get(id);
  if (!task) {
    return false;
  }
  log.info(`用户取消「${task.title}」`, `已运行 ${formatDuration(Date.now() - task.startedAt)}`);
  task.abort.abort(new CancelledError());
  return true;
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 订阅者出错不影响任务本身 */
    }
  }
}

/** 调长任务的 feature 收的那一份：调用方（MCP 一次工具调用、对话页的生成位）手里的取消信号，透传给 {@link runTask}。 */
export interface TaskRunOptions {
  signal?: AbortSignal;
}

/**
 * 跑一个长任务。
 *
 * @param title 展示名，如「同步章节细纲」。
 * @param fn 任务体。拿到 `signal` 与 `report`。
 * @param opts.scope 日志来源名，缺省用 title。
 * @param opts.signal 外层的取消信号（MCP 调用断链、对话页点停止）：它一断，任务体拿到的 `signal` 跟着断。
 */
export async function runTask<T>(
  title: string,
  fn: (ctx: TaskContext) => Promise<T>,
  opts: { scope?: string; pausable?: boolean; signal?: AbortSignal } = {}
): Promise<T> {
  const id = `task-${++counter}`;
  const scope = opts.scope ?? title;
  const taskLog = scoped(scope);
  const startedAt = Date.now();
  const outer = opts.signal;

  return getHost().progress(`Novelwarden：${title}`, async (hostSignal, hostReport) => {
    // 自己持一个 controller：宿主的取消（通知条上的 ×）、前端进度条上的「停止」与外层调用方的取消
    // 都要能中断，几条来源在这里并成一个 signal。外层那条不接的话，MCP 请求断了任务照跑，占着生成位成了没人等的幽灵任务。
    const abort = new AbortController();
    const relay = () => abort.abort(hostSignal.reason ?? new CancelledError());
    if (hostSignal.aborted) {
      relay();
    } else {
      hostSignal.addEventListener('abort', relay, { once: true });
    }
    const relayOuter = () => {
      if (!abort.signal.aborted) {
        taskLog.info(`调用方已取消（断链或停止），一并取消「${title}」`, `已运行 ${elapsed(startedAt)}`);
        abort.abort(outer?.reason instanceof CancelledError ? outer.reason : new CancelledError());
      }
    };
    if (outer?.aborted) {
      relayOuter();
    } else {
      outer?.addEventListener('abort', relayOuter, { once: true });
    }

    const state: TaskState = {
      id,
      title,
      message: '准备中…',
      elapsedMs: 0,
      startedAt,
      abort,
      owner: ownerResolver(),
      ...(opts.pausable ? { pausable: true, stopping: false } : {}),
    };
    let notice: TaskNotice | undefined;
    tasks.set(id, state);
    taskLog.info(`开始：${title}`);
    notify();

    const report: TaskContext['report'] = (update) => {
      if (typeof update === 'string') {
        state.message = update;
      } else {
        if (update.message !== undefined) {
          state.message = update.message;
        }
        if (update.current !== undefined) {
          state.current = update.current;
        }
        if (update.total !== undefined) {
          state.total = update.total;
        }
      }
      // 宿主原生进度只吃字符串，把 n/N 拼进去。
      const suffix =
        state.current !== undefined && state.total !== undefined ? `（${state.current}/${state.total}）` : '';
      hostReport(`${state.message}${suffix}`);
      taskLog.debug(`${state.message}${suffix}`);
      notify();
    };

    try {
      const result = await fn({
        signal: abort.signal,
        report,
        stopRequested: () => !!state.stopping,
        finish: (n) => {
          notice = n;
        },
      });
      if (abort.signal.aborted) {
        taskLog.warn(`已取消：${title}`, `已运行 ${elapsed(startedAt)}`);
      } else {
        taskLog.info(`完成：${title}`, `耗时 ${elapsed(startedAt)}`);
      }
      if (notice) {
        const done: TaskFinished = { ...notice, id, title, owner: state.owner };
        for (const f of finishers) {
          try {
            f(done);
          } catch {
            /* 订阅者出错不影响任务本身 */
          }
        }
      }
      return result;
    } catch (err) {
      if (err instanceof CancelledError || (err as Error)?.name === 'CancelledError') {
        taskLog.warn(`已取消：${title}`, `已运行 ${elapsed(startedAt)}`);
      } else {
        taskLog.error(`失败：${title}——${describeError(err)}`, err);
      }
      throw err;
    } finally {
      hostSignal.removeEventListener('abort', relay);
      // 外层信号（MCP 会话、生成位）往往比任务活得久：不摘掉，每跑一次任务就在它上面多挂一个闭包。
      outer?.removeEventListener('abort', relayOuter);
      tasks.delete(id);
      notify();
    }
  });
}
