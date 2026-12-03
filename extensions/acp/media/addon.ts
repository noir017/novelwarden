/**
 * 托管 ACP agent 前端扩展入口（实现 `MediaAddon`）。
 * 由构建期探测脚本 `scripts/detect-addons.js` 自动装配进 `media/src/addons/generated.ts`。
 */
import type { MediaAddon } from '../../../media/src/addons/types';
import type { AddonMessage, OutMessage, SettingsPayload } from '../../../media/src/protocol';
import { avoidSoftKeyboard } from '../../../media/src/touch';
import { isTabActive } from '../../../media/src/view/tabs';
import { toast } from '../../../media/src/view/toast';
import type { AgentsSettings } from '../config';
import type { AcpOutMessage } from '../protocol';
import {
  appendAgentGenerated,
  appendAgentText,
  appendAgentToolCall,
  applyAgentState,
  installAgentPage,
  onAgentNotice,
  onAgentPlan,
  onAgentThought,
  onAgentUsage,
  renderAgentChips,
  renderAgentSession,
  renderAgentSessions,
  settleAgentElicitation,
  settleAgentPermission,
  settleAgentToolCall,
  showAgentElicitation,
  showAgentPermission,
  upsertAgentTurn,
} from './agent';
import {
  collectAgentsSettings,
  hasAgentsSettingsDraft,
  installAgentsSettings,
  renderAgentHarnessList,
  renderAgentsSettings,
  setHasAgentsSettingsDraft,
  validateAgentsSettings,
} from './settings';
import { agentDisplayName, agentStore } from './state';

export const acpMediaAddon: MediaAddon = {
  id: 'acp',

  install() {
    installAgentPage();
  },

  onStateUpdated() {
    renderAgentHarnessList();
    onAgentViewStateUpdatedSafe();
  },

  onTabShown(tab) {
    if (tab === 'agent' && !avoidSoftKeyboard()) {
      const agentInput = document.getElementById('agentInput') as HTMLTextAreaElement | null;
      if (agentInput && !agentInput.disabled) {
        agentInput.focus();
      }
    }
  },

  installSettings() {
    installAgentsSettings();
  },

  renderSettings(settings: SettingsPayload) {
    setHasAgentsSettingsDraft(settings.agents !== undefined);
    renderAgentsSettings(settings.agents as AgentsSettings | undefined);
  },

  collectSettings() {
    if (!hasAgentsSettingsDraft()) {
      return undefined;
    }
    const agents = collectAgentsSettings();
    const error = validateAgentsSettings(agents);
    if (error) {
      return { error };
    }
    return { patch: { agents } };
  },

  isStreaming(turnId, sessionId) {
    return Boolean(sessionId && agentStore.agentStreamingId === turnId);
  },

  agentDisplayName(harnessId) {
    return agentDisplayName(harnessId);
  },

  onMessage(raw: OutMessage | AddonMessage): boolean {
    // 1. 通用流式/工具消息带 sessionId 时归 Agent 页
    switch (raw.type) {
      case 'delta': {
        const msg = raw as Extract<OutMessage, { type: 'delta' }>;
        if (!msg.sessionId) return false;
        appendAgentText(msg.sessionId, msg.turnId, msg.text);
        return true;
      }
      case 'toolDelta': {
        const msg = raw as Extract<OutMessage, { type: 'toolDelta' }>;
        if (!msg.sessionId) return false;
        appendAgentGenerated(msg.sessionId, msg.turnId, msg.callId, msg.text);
        return true;
      }
      case 'toolCall': {
        const msg = raw as Extract<OutMessage, { type: 'toolCall' }>;
        if (!msg.sessionId) return false;
        appendAgentToolCall(
          msg.sessionId,
          msg.turnId,
          msg.callId,
          msg.name,
          msg.title ?? msg.name,
          msg.detail,
          msg.argsText,
          msg.native,
          msg.toolKind
        );
        return true;
      }
      case 'toolResult': {
        const msg = raw as Extract<OutMessage, { type: 'toolResult' }>;
        if (!msg.sessionId) return false;
        settleAgentToolCall(msg.sessionId, msg.turnId, msg);
        return true;
      }
      case 'turnDone': {
        const msg = raw as Extract<OutMessage, { type: 'turnDone' }>;
        if (!msg.sessionId) return false;
        upsertAgentTurn(msg.sessionId, msg.turn);
        return true;
      }
    }

    // 2. ACP 专属消息
    const msg = raw as AcpOutMessage;
    switch (msg.type) {
      case 'agentSession':
        renderAgentSession(msg.session);
        return true;
      case 'agentSessions':
        renderAgentSessions(msg.list);
        return true;
      case 'agentAttachments':
        agentStore.agentAttachments = msg.items;
        renderAgentChips();
        return true;
      case 'agentState':
        applyAgentState(msg.state);
        return true;
      case 'agentThought':
        onAgentThought(msg.sessionId, msg.turnId, msg.text);
        return true;
      case 'agentPlan':
        onAgentPlan(msg.sessionId, msg.turnId, msg.entries);
        return true;
      case 'agentUsage':
        onAgentUsage(msg.sessionId, msg.turnId, msg.usage);
        return true;
      case 'agentNotice':
        onAgentNotice(msg.sessionId, msg.turnId, msg.level, msg.text);
        return true;
      case 'agentPermission':
        showAgentPermission(msg.request);
        if (!isTabActive('agent')) {
          toast('托管 Agent 正在等你确认，去 Agent 页看看。');
        }
        return true;
      case 'agentPermissionDone':
        settleAgentPermission(msg.requestId, msg.optionId, msg.cancelled);
        return true;
      case 'agentElicitation':
        showAgentElicitation(msg.request);
        if (!isTabActive('agent')) {
          toast('托管 Agent 正在等你填写表单，去 Agent 页看看。');
        }
        return true;
      case 'agentElicitationDone':
        settleAgentElicitation(msg.requestId, msg.action);
        return true;
      default:
        return false;
    }
  },
};

import { onAgentViewStateUpdated } from './agent';
function onAgentViewStateUpdatedSafe(): void {
  onAgentViewStateUpdated();
}
