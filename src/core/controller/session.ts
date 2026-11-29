import type { ChatController } from './index';
import { getHost } from '../host';
import { THINKING_LABEL, ThinkingDepth, normalizeThinkingDepth } from '../model/thinking';
import { scoped } from '../runtime/logger';
import { serializeSession } from './serialize';
import { restoreTarget, pushPipeline } from './chat';
import { cancelGates } from './gate';
import { persist } from './persist';

const log = scoped('面板');

/** 会话落盘与会话列表操作。接收 ChatController，字段只给 controller/ 同包用。 */

/**
 * 换这个会话的思考深度。
 *
 * 落在会话上而不是配置里（见 model/session.ts）。**当场落盘**：作者选完
 * 「深思考」就去泡茶，回来发现面板重开后又变回不思考，是最容易让人以为
 * 「这个开关没用」的一种表现。
 */
export async function setThinking(c: ChatController, depth: ThinkingDepth): Promise<void> {
  const next = normalizeThinkingDepth(depth);
  if ((c.current.thinking ?? 'off') === next) {
    return;
  }
  c.current.thinking = next;
  log.info(`思考深度改为「${THINKING_LABEL[next]}」`, `会话 ${c.current.id}`);
  await persist(c);
  c.post({ type: 'session', session: serializeSession(c.current) });
}

export async function newSession(c: ChatController, agentHarnessId?: string): Promise<void> {
  const harnessId = typeof agentHarnessId === 'string' && agentHarnessId.trim() ? agentHarnessId.trim() : undefined;
  if (harnessId) {
    if (!c.agents.attached) {
      c.toast('当前环境未启用托管 agent。', 'error');
      return;
    }
    // 托管会话属于 Agent 页：独立于对话页 c.current，不占单步生成锁，也不清对话页的草稿与闸门。
    const session = c.store.create({ agent: { harnessId } });
    c.agents.setCurrent(session);
    c.tab = 'agent';
    c.post({ type: 'tab', tab: 'agent' });
    await c.pushAgentSessions();
    return;
  }
  if (c.busy) {
    c.toast('正在生成，请先停止。', 'error');
    return;
  }
  await persist(c);
  // 换会话 = 上一条气泡走出视野，挂在它上面那张还没答的落盘卡片一并作废。
  cancelGates(c);
  // 走掉的那个会话的草稿留在它自己的 JSON 里，内存这份扔掉——不然开一天
  // 面板会攒下几十份没人再看的正文。
  c.drafts.dropBySession(c.current.id);
  c.current = c.store.create({
    target: c.current.target,
    stage: c.current.stage,
    targetNo: c.current.targetNo,
    thinking: c.current.thinking,
  });
  c.pending = [];
  c.tab = 'chat';
  c.post({ type: 'tab', tab: 'chat' });
  c.post({ type: 'session', session: serializeSession(c.current) });
  c.post({ type: 'attachments', items: [] });
}

export async function openSession(c: ChatController, id: string): Promise<void> {
  // 如果目标会话正有活着的托管 agent 在跑，优先取内存里最新的会话对象，避免丢掉进行中的段。
  const loaded = c.agents.liveSession(id) ?? (await c.store.read(id));
  if (!loaded) {
    c.toast('这个会话读不出来，可能已被删除或损坏。', 'error');
    await c.pushSessions();
    await c.pushAgentSessions();
    return;
  }
  // 按会话有没有 agent 字段自动归页：托管会话归 Agent 页，不碰对话页 c.current，也不受 c.busy 限制。
  if (loaded.agent) {
    c.agents.setCurrent(loaded);
    c.tab = 'agent';
    c.post({ type: 'tab', tab: 'agent' });
    await c.pushAgentSessions();
    return;
  }
  if (c.busy) {
    c.toast('正在生成，请先停止。', 'error');
    return;
  }
  await persist(c);
  cancelGates(c);
  await restoreTarget(c, loaded);
  c.drafts.dropBySession(c.current.id);
  c.current = loaded;
  // 把落盘的那批草稿装回内存：`write draftId=…` 认的是它们，翻回一个旧会话
  // 接着让 agent 干活时，那几份草稿还得在。
  // （**落盘不再靠它**：写不写在产出的当下就问过了，气泡上没有采纳按钮。）
  c.drafts.load(loaded.id, loaded.drafts);
  c.pending = [];
  c.tab = 'chat';
  c.post({ type: 'tab', tab: 'chat' });
  c.post({ type: 'session', session: serializeSession(c.current) });
  c.post({ type: 'attachments', items: [] });
  await pushPipeline(c);
}

export async function deleteSession(c: ChatController, id: string): Promise<void> {
  const target = c.agents.liveSession(id) ?? (c.agents.currentId === id ? c.agents.current : undefined) ?? (await c.store.read(id));
  const pick = await getHost().confirm(
    `删除对话「${target?.title ?? id}」？`,
    ['删除'],
    { modal: true, detail: '会移到 .novelwarden/.trash/，可手动找回。' }
  );
  if (pick !== '删除') {
    return;
  }
  const isAgent = Boolean(target?.agent) || id === c.agents.currentId;
  await c.agents.closeSession(id, '删除会话');
  await c.store.delete(id);
  if (isAgent) {
    if (id === c.agents.currentId) {
      const remaining = (await c.store.list()).find((s) => Boolean(s.agent) && s.id !== id);
      const next = remaining ? (c.agents.liveSession(remaining.id) ?? (await c.store.read(remaining.id))) : null;
      c.agents.setCurrent(next ?? null);
    }
    await c.pushAgentSessions();
    return;
  }
  if (id === c.current.id) {
    c.current = c.store.create({
      target: c.current.target,
      stage: c.current.stage,
      targetNo: c.current.targetNo,
      thinking: c.current.thinking,
    });
    c.post({ type: 'session', session: serializeSession(c.current) });
  }
  await c.pushSessions();
}

export async function renameSession(c: ChatController, id: string): Promise<void> {
  const target = c.agents.liveSession(id) ?? (c.agents.currentId === id ? c.agents.current : undefined) ?? (await c.store.read(id));
  if (!target) {
    return;
  }
  const title = await getHost().input({
    title: '重命名对话',
    value: target.title,
    validate: (v) => (v.trim() ? undefined : '不能为空'),
  });
  if (!title) {
    return;
  }
  const updated = await c.store.rename(id, title);
  const nextTitle = updated?.title ?? title.trim();
  if (target.agent) {
    target.title = nextTitle;
    if (id === c.agents.currentId && c.agents.current) {
      c.agents.current.title = nextTitle;
      c.post({ type: 'agentSession', session: serializeSession(c.agents.current) });
    }
    await c.pushAgentSessions();
    return;
  }
  if (updated && id === c.current.id) {
    c.current.title = updated.title;
    c.post({ type: 'session', session: serializeSession(c.current) });
  }
  await c.pushSessions();
}
