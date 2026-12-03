/**
 * 前端可选扩展注册表访问入口。
 */
import { MEDIA_ADDONS } from './generated';
import type { MediaAddon } from './types';

export * from './types';

export function registeredMediaAddons(): readonly MediaAddon[] {
  return MEDIA_ADDONS;
}

export function isAddonStreaming(turnId: string, sessionId?: string): boolean {
  return MEDIA_ADDONS.some((addon) => addon.isStreaming?.(turnId, sessionId) === true);
}

export function addonAgentDisplayName(harnessId?: string): string | undefined {
  for (const addon of MEDIA_ADDONS) {
    const name = addon.agentDisplayName?.(harnessId);
    if (name) {
      return name;
    }
  }
  return undefined;
}
