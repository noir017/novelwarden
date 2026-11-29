/**
 * MCP 一次性授权令牌（壳无关，独立版与 VS Code 壳共用）。
 *
 * 托管 ACP agent 拉起时，宿主为该会话颁发一枚绑定工程根与 `sessionId` 的随机令牌；
 * agent 经 `/mcp` 回连时携带此令牌，服务端据此：
 * 1. 视为已鉴权（即使启用了 `NOVELWARDEN_TOKEN`）；
 * 2. 锁定目标工程为令牌绑定的 `project`（不能借 `?project=` 越权访问别的工程）；
 * 3. 注入可信的 `origin = { sessionId }`（客户端无法伪造）。
 *
 * 令牌仅存进程内存（且只存 SHA-256 摘要，不留原文），重启即失效；校验全程使用
 * `timingSafeEqual` 常量时间比较并遍历全部有效条目，避免长度与早停侧信道。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 授权令牌绑定的作用域。 */
export interface McpGrant {
  /** 工程根绝对路径。 */
  project: string;
  /** 对应的托管会话 ID，作为工具调用的 `origin.sessionId`。 */
  sessionId: string;
}

interface GrantEntry {
  digest: Buffer;
  grant: McpGrant;
}

/** 令牌随机熵字节数（32 字节 = 256 bit，base64url 后 43 字符）。 */
const TOKEN_BYTES = 32;

function sha256(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export class McpGrantStore {
  private readonly entries = new Map<string, GrantEntry>();

  /** 颁发一枚新的随机令牌并绑定 `{ project, sessionId }`。 */
  mint(grant: McpGrant): string {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const digest = sha256(token);
    this.entries.set(digest.toString('hex'), {
      digest,
      grant: { project: grant.project, sessionId: grant.sessionId },
    });
    return token;
  }

  /** 校验令牌；有效返回绑定的 `{ project, sessionId }` 副本，无效返回 undefined。 */
  verify(token: string | undefined | null): McpGrant | undefined {
    if (!token || typeof token !== 'string') {
      return undefined;
    }
    const target = sha256(token);
    let matched: McpGrant | undefined;
    for (const entry of this.entries.values()) {
      if (timingSafeEqual(entry.digest, target)) {
        matched = entry.grant;
      }
    }
    return matched ? { ...matched } : undefined;
  }

  /** 作废指定令牌；若原本存在返回 true。 */
  revoke(token: string): boolean {
    if (!token || typeof token !== 'string') {
      return false;
    }
    return this.entries.delete(sha256(token).toString('hex'));
  }

  /** 清空全部令牌（服务关闭时调用）。 */
  clear(): void {
    this.entries.clear();
  }

  /** 当前有效令牌数。 */
  get size(): number {
    return this.entries.size;
  }
}
