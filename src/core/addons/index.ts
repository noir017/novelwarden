/**
 * 后端可选扩展注册表访问入口。
 * 唯一依赖构建期生成的 `generated.ts`（已 gitignore）；主工程其他模块只从这里读。
 */
import type { ChatController } from '../controller';
import { CORE_ADDONS } from './generated';
import type { AddonCapabilities, ControllerAddon, CoreAddon } from './types';

export * from './types';

/** 当前构建中已启用的全部后端可选扩展。 */
export function registeredCoreAddons(): readonly CoreAddon[] {
  return CORE_ADDONS;
}

/** 是否有任一已启用扩展声明了指定能力位（供各壳页面模板决定是否渲染对应入口）。 */
export function hasAddonCapability(cap: keyof AddonCapabilities): boolean {
  return CORE_ADDONS.some((addon) => addon.capabilities?.[cap] === true);
}

/** 所有已启用扩展声明需要额外引入的前端样式文件名（去重保序）。 */
export function addonMediaStyles(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const addon of CORE_ADDONS) {
    for (const file of addon.mediaStyles ?? []) {
      if (!seen.has(file)) {
        seen.add(file);
        out.push(file);
      }
    }
  }
  return out;
}

/** 为指定 `ChatController` 实例化全部已启用扩展。 */
export function createControllerAddons(controller: ChatController): ControllerAddon[] {
  return CORE_ADDONS.map((addon) => addon.createControllerAddon(controller));
}

/** 汇总所有已启用扩展要塞进 `SettingsPayload` 的设置字段。 */
export function readAddonSettings(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const addon of CORE_ADDONS) {
    if (addon.readSettings) {
      Object.assign(out, addon.readSettings());
    }
  }
  return out;
}

/** 让所有已启用扩展清洗前端提交的设置补丁。 */
export function normalizeAddonSettings(incoming: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const addon of CORE_ADDONS) {
    if (addon.normalizeSettings) {
      Object.assign(out, addon.normalizeSettings(incoming));
    }
  }
  return out;
}
