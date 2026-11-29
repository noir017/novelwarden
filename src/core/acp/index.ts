/**
 * 托管 ACP agent 核心入口。
 * 导出全部契约类型 + `createAcpRuntime(getConfig)`。
 */
export * from './types.js';
import type { AgentRuntime, AgentRuntimeConfig } from './types.js';
import { listHarnessStatuses } from './harness.js';
import { openSession } from './session.js';

export function createAcpRuntime(getConfig: () => AgentRuntimeConfig): AgentRuntime {
  return {
    harnesses: () => listHarnessStatuses(getConfig()),
    open: (launch, handlers, signal) => openSession(launch, getConfig(), handlers, signal),
  };
}
