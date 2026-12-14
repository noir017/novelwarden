import type { ChatController } from './index';
import { ChatSession, nowIso } from '../model/session';

/** 落盘当前会话，并在需要时刷新历史列表。 */
export async function persist(c: ChatController): Promise<void> {
  await persistSession(c, c.current);
}

/** 落盘指定会话（供后台运行的托管 agent 会话使用，不限于 `c.current`）。 */
export async function persistSession(c: ChatController, session: ChatSession): Promise<void> {
  // 空会话不落盘——历史列表里不该出现一堆没说过话的占位。
  if (session.turns.length === 0) {
    return;
  }
  session.updatedAt = nowIso();
  await c.store.write(session);
  let handled = false;
  for (const addon of c.addons) {
    if (await addon.onPersistSession?.(session)) {
      handled = true;
    }
  }
  if (!handled && c.isShowing('history')) {
    await c.pushSessions();
  }
}
