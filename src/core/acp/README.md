# core/acp — 托管外部 ACP agent

通过子进程与 NDJSON stdio（ACP JSON-RPC 2.0）托管外部 agent，把本工程能力经 `novelwarden-project` MCP 注入给它，同时锁死原生写盘与执行。本模块零运行时依赖，只 import `./`、`node:` 与 `../runtime/`（由 [tests/contract/layerBoundary.test.js](../../../tests/contract/layerBoundary.test.js) 守着）。

| 文件 | 职责 |
|---|---|
| [types.ts](types.ts) | `acp/` 与 `controller/agent.ts` 之间的唯一契约类型与 `AgentStartError` |
| [jsonrpc.ts](jsonrpc.ts) | 双向 NDJSON JSON-RPC 2.0 传输、请求关联、断连收尾与坏报文容错 |
| [process.ts](process.ts) | PATH / Windows PATHEXT 解析、`.cmd` 防注入垫片、环境变量白名单、4KB stderr 尾缓冲与进程树清理 |
| [harness.ts](harness.ts) | 内置五家与自定义 agent 配方、版本探测、锁写盘策略与 `ownMcp` 判定 |
| [options.ts](options.ts) | 新版 `configOptions` 与旧版 `modes` / `models` 归一为 `AgentOption[]` |
| [translate.ts](translate.ts) | `session/update` 翻译为 `AgentEvent`，合并 `tool_call` / `tool_call_update` |
| [policy.ts](policy.ts) | `session/request_permission`（本工程 MCP 与只读放行、写盘/执行直接拒、其余问作者）与 `elicitation/create` |
| [session.ts](session.ts) | 会话生命周期：`initialize`、`session/load`（吞回放）/ `session/new`、`prompt`、`cancel`、`setOption`、`close` |
| [index.ts](index.ts) | 导出全部契约类型与 `createAcpRuntime(getConfig)` |

## 配方与实测结论

| Harness | 命令 | 锁写盘办法 | 实测日期与版本 | 实测结果 |
|---|---|---|---|---|
| `claude` | `claude-agent-acp` | `session/new` `_meta.claudeCode.options.disallowedTools` 禁用 `Write`/`Edit`/`MultiEdit`/`NotebookEdit`/`Bash`/`PowerShell`/`KillShell`/`BashOutput`/`TaskStop`/`mcp__novelwarden`；`_meta.systemPrompt = { append }` | 2026-11-29 / `0.81.2` | **可用**：原生写盘与 shell 工具完全消失，未落盘；HTTP MCP 注入成功，调用 `nw_probe_ping` 返回预期结果且 `ownMcp=true` |
| `codex` | `codex-acp` | 环境变量 `CODEX_CONFIG` 关 `features.shell_tool` / `unified_exec` + `INITIAL_AGENT_MODE=read-only`（任何补丁写盘走权限审批被策略拒绝） | 2026-11-29 / `2.5.0` | **可用（部分受上游网关限制）**：握手回显 `mode=read-only`，未落盘；HTTP MCP 完成 `initialize`/`tools/list` 且 `ownMcp=true`；本机上游网关超时未返回生成正文 |
| `opencode` | `opencode acp` | 环境变量 `OPENCODE_CONFIG_CONTENT` 设置 `permission.{edit,write,bash,patch,multiedit}="deny"` | 2026-11-29 / `v2.2.5` | **可用**：原生写盘与 shell 工具完全禁用，未落盘；HTTP MCP 注入成功，调用 `nw_probe_ping` 返回预期结果 |
| `agy` | `agy acp` | 无有效启动期锁法（`agy acp` 不接受 `--settings`） | 2026-11-29 / `1.5.20` | **不可用（`available=false`）**：默认模式下 `write_file` 不经 `session/request_permission` 直接落盘，锁不住写盘边界；MCP 仅支持 stdio（不支持 HTTP） |
| `gemini` | `gemini --experimental-acp --approval-mode=default` | `--approval-mode=default` 配合权限策略拒绝 `edit`/`delete`/`move`/`execute` | 未实测（本机未安装） | 照文档编写，待有环境后实测验证 |
| 自定义 | 配置指定 | 需作者显式声明 `selfLocked: true`；未声明则 `available=false` | 2026-11-29 / 假 agent | 单测覆盖 `selfLocked` 门禁与完整协议链路 |
