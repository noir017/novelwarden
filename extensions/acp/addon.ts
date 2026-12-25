/**
 * 托管 ACP agent 后端可选扩展入口（实现 `CoreAddon` / `ControllerAddon`）。
 * 由构建期探测脚本 `scripts/detect-addons.js` 自动装配进 `src/core/addons/generated.ts`。
 */
import type {
  AddonMessage,
  AddonShellDeps,
  ControllerAddon,
  CoreAddon,
} from '../../src/core/addons/types';
import type { ChatController, ViewHost } from '../../src/core/controller';
import { serializeAttachment, serializeSession } from '../../src/core/controller/serialize';
import type { Attachment, ChatSession } from '../../src/core/model/session';
import type { InMessage, Tab, ViewState } from '../../src/core/protocol';
import { normalizeAgentsSettings, readAgentRuntimeConfig, readAgentsSettings } from './config';
import { AgentSessionManager } from './controller';
import { createAcpRuntime } from './core';
import type { AgentRuntime } from './core/types';
import type { AcpInMessage } from './protocol';

export interface AcpControllerAddon extends ControllerAddon {
  readonly manager: AgentSessionManager;
}

class AcpControllerAddonImpl implements AcpControllerAddon {
  readonly id = 'acp';
  readonly manager: AgentSessionManager;
  private sessionsRestored = false;

  constructor(private readonly c: ChatController) {
    this.manager = new AgentSessionManager(c);
  }

  attach(deps: AddonShellDeps): void {
    if (!deps.mcpEndpoint) {
      return;
    }
    const override = deps.overrides?.acp;
    const runtime =
      (override?.runtime as AgentRuntime | undefined) ??
      createAcpRuntime(() => readAgentRuntimeConfig());
    const idleTimeoutMs =
      typeof override?.idleTimeoutMs === 'number' ? override.idleTimeoutMs : undefined;
    const cardTimeoutMs =
      typeof override?.cardTimeoutMs === 'number' ? override.cardTimeoutMs : undefined;
    this.manager.attach({
      runtime,
      mcpEndpoint: deps.mcpEndpoint,
      ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
      ...(cardTimeoutMs !== undefined ? { cardTimeoutMs } : {}),
    });
  }

  async handleMessage(msg: InMessage | AddonMessage): Promise<boolean> {
    const m = msg as AcpInMessage;
    switch (m.type) {
      case 'agentSend':
        await this.manager.send(m);
        return true;
      case 'agentStop':
        this.manager.stop(m.sessionId);
        return true;
      case 'refreshAgents':
        await this.manager.refreshHarnesses();
        await this.c.pushState();
        return true;
      case 'setAgentOption':
        await this.manager.setOption(m.optionId, m.value, m.sessionId);
        return true;
      case 'closeAgentSession':
        await this.manager.closeSession(m.sessionId);
        return true;
      case 'agentPermissionResult':
        this.manager.resolvePermission(
          m.requestId,
          m.cancelled || !m.optionId ? { cancelled: true } : { optionId: m.optionId }
        );
        return true;
      case 'agentElicitationResult':
        this.manager.resolveElicitation(
          m.requestId,
          m.action === 'accept'
            ? { action: 'accept', content: m.content ?? {} }
            : { action: m.action }
        );
        return true;
      case 'attachAnnotations':
        await this.manager.attachAnnotations(m.paths);
        return true;
      default:
        return false;
    }
  }

  async restoreSessions(): Promise<void> {
    if (this.c.current.agent) {
      const hosted = this.c.current;
      if (!this.manager.current) {
        this.manager.current = hosted;
      }
      const list = await this.c.store.list();
      const latestNormal = list.find((s) => !s.agent);
      const loaded = latestNormal ? await this.c.store.read(latestNormal.id) : undefined;
      this.c.current = loaded && !loaded.agent ? loaded : this.c.store.create();
    }
    if (!this.sessionsRestored) {
      this.sessionsRestored = true;
      if (!this.manager.current) {
        const list = await this.c.store.list();
        const latestHosted = list.find((s) => Boolean(s.agent));
        if (latestHosted) {
          const loaded =
            this.manager.liveSession(latestHosted.id) ?? (await this.c.store.read(latestHosted.id));
          if (loaded?.agent) {
            this.manager.current = loaded;
          }
        }
      }
    }
  }

  async resendFullState(to?: ViewHost['post']): Promise<void> {
    this.c.post(
      {
        type: 'agentSession',
        session: this.manager.current ? serializeSession(this.manager.current) : null,
      },
      to
    );
    this.c.post(
      {
        type: 'agentAttachments',
        items: this.manager.pending.map(serializeAttachment),
      },
      to
    );
    await this.pushAgentSessions(to);
    this.manager.resendForCurrent(to);
  }

  async pushTabData(tab: Tab, to?: ViewHost['post']): Promise<void> {
    if (tab === 'agent') {
      await this.pushAgentSessions(to);
      this.manager.resendForCurrent(to);
    }
  }

  async enrichViewState(state: ViewState): Promise<void> {
    state.agents = await this.manager.getHarnesses();
    state.agentSessionId = this.manager.currentId;
  }

  async refresh(): Promise<void> {
    await this.manager.refreshHarnesses();
  }

  async onNewSession(agentHarnessId?: string): Promise<boolean> {
    const harnessId =
      typeof agentHarnessId === 'string' && agentHarnessId.trim() ? agentHarnessId.trim() : undefined;
    if (!harnessId) {
      return false;
    }
    if (!this.manager.attached) {
      this.c.toast('当前环境未启用托管 agent。', 'error');
      return true;
    }
    const session = this.c.store.create({ agent: { harnessId } });
    this.manager.setCurrent(session);
    this.c.tab = 'agent';
    this.c.post({ type: 'tab', tab: 'agent' });
    await this.pushAgentSessions();
    return true;
  }

  async onOpenSession(session: ChatSession): Promise<boolean> {
    if (!session.agent) {
      return false;
    }
    this.manager.setCurrent(session);
    this.c.tab = 'agent';
    this.c.post({ type: 'tab', tab: 'agent' });
    await this.pushAgentSessions();
    return true;
  }

  liveSession(sessionId: string): ChatSession | undefined {
    return (
      this.manager.liveSession(sessionId) ??
      (this.manager.currentId === sessionId ? (this.manager.current ?? undefined) : undefined)
    );
  }

  async onBeforeDeleteSession(sessionId: string): Promise<void> {
    await this.manager.closeSession(sessionId, '删除会话');
  }

  async onAfterDeleteSession(sessionId: string, target: ChatSession | undefined): Promise<boolean> {
    const isAgent = Boolean(target?.agent) || sessionId === this.manager.currentId;
    if (!isAgent) {
      return false;
    }
    if (sessionId === this.manager.currentId) {
      const remaining = (await this.c.store.list()).find((s) => Boolean(s.agent) && s.id !== sessionId);
      const next = remaining
        ? (this.manager.liveSession(remaining.id) ?? (await this.c.store.read(remaining.id)))
        : null;
      this.manager.setCurrent(next ?? null);
    }
    await this.pushAgentSessions();
    return true;
  }

  async onRenameSession(sessionId: string, target: ChatSession, nextTitle: string): Promise<boolean> {
    if (!target.agent) {
      return false;
    }
    target.title = nextTitle;
    if (sessionId === this.manager.currentId && this.manager.current) {
      this.manager.current.title = nextTitle;
      this.c.post({ type: 'agentSession', session: serializeSession(this.manager.current) });
    }
    await this.pushAgentSessions();
    return true;
  }

  async onPersistSession(session: ChatSession): Promise<boolean> {
    if (!session.agent) {
      return false;
    }
    await this.pushAgentSessions();
    return true;
  }

  async onDeleteTurn(turnId: string, sessionId?: string): Promise<boolean> {
    if (!sessionId || sessionId !== this.manager.currentId || !this.manager.current) {
      return false;
    }
    const idx = this.manager.current.turns.findIndex((t) => t.id === turnId);
    if (idx === -1) {
      return true;
    }
    const drop =
      this.manager.current.turns[idx].role === 'user' &&
      this.manager.current.turns[idx + 1]?.role === 'assistant'
        ? 2
        : 1;
    this.manager.current.turns.splice(idx, drop);
    await this.c.store.write(this.manager.current);
    this.c.post({ type: 'agentSession', session: serializeSession(this.manager.current) });
    await this.pushAgentSessions();
    return true;
  }

  onAddAttachment(att: Attachment, target: string): boolean {
    if (target !== 'agent') {
      return false;
    }
    this.manager.addAttachment(att);
    return true;
  }

  onAddSelection(att: Attachment, tab: Tab): boolean {
    if (tab !== 'agent') {
      return false;
    }
    this.manager.addAttachment(att);
    return true;
  }

  resolveMcpTurn(origin?: { sessionId: string }) {
    const managed = origin?.sessionId
      ? this.manager.activeTurnFor(origin.sessionId)
      : this.manager.soleExternalActiveTurn();
    if (!managed) {
      return undefined;
    }
    const { session, turn } = managed;
    return {
      session,
      turn,
      isVisible: () => this.manager.currentId === session.id,
      agentName: session.agent ? this.manager.harnessName(session.agent.harnessId) : undefined,
      onSessionUpdated: (updated: ChatSession) => {
        this.c.post({ type: 'agentSession', session: serializeSession(updated) });
      },
    };
  }

  findUndoTarget(turnId: string, sessionId?: string) {
    if (sessionId) {
      const agentSess =
        this.manager.currentId === sessionId ? this.manager.current : this.manager.liveSession(sessionId);
      if (agentSess) {
        const turn = agentSess.turns.find((t) => t.id === turnId);
        if (turn) {
          return { session: agentSess, turn };
        }
      }
      return undefined;
    }
    if (this.manager.current) {
      const turn = this.manager.current.turns.find((t) => t.id === turnId);
      if (turn) {
        return { session: this.manager.current, turn };
      }
    }
    return undefined;
  }

  async closeAll(reason?: string): Promise<void> {
    await this.manager.closeAll(reason);
  }

  dispose(): void {
    this.manager.dispose();
  }

  private async pushAgentSessions(to?: ViewHost['post']): Promise<void> {
    const disk = (await this.c.store.list()).filter((s) => Boolean(s.agent));
    const currentId = this.manager.currentId;
    const list = disk.map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      turnCount: s.turnCount,
      preview: s.preview,
      active: s.id === currentId,
      ...(s.agent ? { agent: s.agent } : {}),
    }));
    const cur = this.manager.current;
    if (cur?.agent && !list.some((s) => s.id === cur.id)) {
      list.unshift({
        id: cur.id,
        title: cur.title,
        updatedAt: cur.updatedAt,
        turnCount: cur.turns.length,
        preview: '',
        active: true,
        agent: cur.agent.harnessId,
      });
    }
    this.c.post({ type: 'agentSessions', list }, to);
  }
}

export const acpCoreAddon: CoreAddon = {
  id: 'acp',
  capabilities: { hostedAgents: true },
  mediaStyles: ['acp.css'],
  readSettings: () => ({ agents: readAgentsSettings() }),
  normalizeSettings: (incoming) =>
    incoming.agents !== undefined ? { agents: normalizeAgentsSettings(incoming.agents) } : {},
  createControllerAddon: (controller) => new AcpControllerAddonImpl(controller),
};
