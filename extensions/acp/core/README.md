# extensions/acp/core — 托管外部 ACP agent 核心

通过子进程与 NDJSON stdio（或远程 TCP，ACP JSON-RPC 2.0）托管外部 agent，把本工程能力经 `novelwarden-project` MCP 注入给它，同时锁死原生写盘与执行。本模块位于独立可选扩展 [extensions/acp/](../README.md) 下，零运行时依赖，只 import `./`、`node:` 与 `src/core/runtime/`（由 [tests/contract/layerBoundary.test.js](../../../tests/contract/layerBoundary.test.js) 守着）。

| 文件 | 职责 |
|---|---|
| [types.ts](types.ts) | `core/` 与 [../controller.ts](../controller.ts) 之间的唯一契约类型与 `AgentStartError` |
| [jsonrpc.ts](jsonrpc.ts) | 双向 NDJSON JSON-RPC 2.0 传输、请求关联、断连收尾与坏报文容错 |
| [process.ts](process.ts) | PATH / Windows PATHEXT 解析、`.cmd` 防注入垫片、环境变量白名单、4KB stderr 尾缓冲与进程树清理 |
| [transport.ts](transport.ts) | 远程 TCP ACP 连接（每会话独立 socket、半关闭收尾）与握手 `_meta` 令牌读取 |
| [harness.ts](harness.ts) | 内置五家与自定义 agent 配方、版本探测、锁写盘策略与 `ownMcp` 判定（先认结构化字段，标题整个就是工具名才算） |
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
| `agy` | `agy acp` | 无有效启动期锁法（`agy acp` 不接受 `--settings`） | 2026-11-29 / `1.5.20` | **可用（标「不受控」）**：默认模式下 `write_file` 不经 `session/request_permission` 直接落盘，第 29 条放宽后照常提供并在界面标注不受控；MCP 仅支持 stdio（不支持 HTTP） |
| `gemini` | `gemini --experimental-acp --approval-mode=default` | `--approval-mode=default` 配合权限策略拒绝 `edit`/`delete`/`move`/`execute` | 未实测（本机未安装） | 照文档编写，待有环境后实测验证 |
| 自定义 | 命令或远程 TCP | 支持 `command` 与 `connect` 二选一；`selfLocked` 仅决定是否标「不受控」；支持 `toolsVia: 'external'` | 2026-11-30 / 假 agent | 单测覆盖 `selfLocked` 标注、TCP 传输与完整协议链路 |
