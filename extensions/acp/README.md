# extensions/acp — 托管外部 ACP Agent 可选扩展

独立可选扩展目录：为独立 Web 版、桌面版与 VS Code 插件提供「Agent」页签与「托管 Agent」设置子页签，通过 ACP JSON-RPC 2.0 托管 Claude Code / Codex / OpenCode / Gemini CLI / Antigravity 及自定义外部 agent。

主工程通过 `src/core/addons/`、`media/src/addons/` 与构建期脚本 `scripts/detect-addons.js` 装配本扩展，**零静态依赖 `extensions/acp/`**；删掉整个 `extensions/acp/` 目录后主工程照常构建与测试，界面不渲染 Agent 页签与相关设置项。

## 文件

| 文件 / 目录 | 职责 |
|---|---|
| [addon.ts](addon.ts) | 后端 `CoreAddon` 入口：声明 `hostedAgents` 能力、设置读写与控制器工厂。 |
| [config.ts](config.ts) | 托管 agent 配置结构（内置覆盖、自定义项、额外 MCP、并发与空闲回收）及规范化。 |
| [controller.ts](controller.ts) | `AgentSessionManager` 扩展控制器：会话生命周期、懒启动与 `/mcp` 授权令牌注入、权限与表单闸门、按轮撤回。 |
| [protocol.ts](protocol.ts) | 扩展专属前后端消息类型与载荷定义。 |
| [core/](core/README.md) | 零运行时依赖的 ACP 协议传输、进程/TCP 管理、配方锁写盘与权限策略核心。 |
| [media/](media/addon.ts) | 前端 `MediaAddon` 入口（`addon.ts` / `agent.ts` / `settings.ts` / `state.ts` / `agent.css`）。 |
