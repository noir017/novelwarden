# src — 源码总览

两层结构，依赖方向自上而下，反向不允许：

```
src/
├── core/        核心逻辑：数据、上下文装配、功能编排、LLM 接入（见 core/README.md）
│   ├── addons/      可选扩展槽契约与构建期探测注册表（零静态依赖 extensions/*）
│   ├── model/       数据层：NovelProject、Markdown 解析、章节状态、引文定位、服务商配置、会话
│   ├── context/     ★ 三套装配配方（write / discuss / brief）+ 提示词 + token 粗估
│   ├── generation/  ★ 极简单章生成：单次流式出稿、确定性体检、手动接着写与正文落盘
│   ├── features/    定稿与全文大纲 / 叙事线 / 故事时间 / 角色卡 / 设定 / 文风 / 拆书 / 全书替换 / 批注 / 存档点
│   ├── llm/         LlmProvider 接口与 OpenAI / Anthropic 实现
│   ├── tools/       ★ 工具层：契约 + 注册表 + novel/ 那十二个工具（不认识 mcp/）
│   ├── mcp/         ★ 把工具经 MCP / HTTP REST 端给外部 agent（协议 + HTTP 传输）
│   ├── protocol/    webview ↔ 扩展消息协议（前后端唯一契约；对外仍是 core/protocol）
│   ├── controller/  ★ ChatController：宿主无关的面板逻辑
│   ├── views/       ★ 只读聚合：工程树、I/O 章节索引、客观工程简报、出场人物索引
│   ├── runtime/     ★ 运行时设施：日志、SQLite 痕迹库、失败记录、长任务、并发
│   └── stores.ts    文件后端的配置与密钥存储
└── shells/      四个宿主壳，并排放（见 shells/README.md 的壳契约）
    ├── shared/      两个以上壳共用的页面骨架（所有 pane 的 DOM 唯一来源）
    ├── vscode/      VS Code 壳：extension 入口、两个 webview 宿主、vscode-lm
    ├── standalone/  独立 Web 服务壳：Bun 服务（Android 退回 Node）+ WorkspaceHub + 页面装配
    ├── desktop/     桌面壳（Tauri，Rust）：把独立版当 sidecar 装进一个窗口
    └── android/     Android 壳（Java / WebView）：本机 Node 子进程 + 远程连接

> 托管外部 ACP agent 已剥离为仓库根独立可选扩展 [extensions/acp/](../extensions/acp/core/README.md)，通过 `core/addons/` 扩展槽与构建期探测脚本 `scripts/detect-addons.js` 装配。
```

各模块详见：

- [core/README.md](core/README.md)
- [core/model/README.md](core/model/README.md) · [core/context/README.md](core/context/README.md) · [core/features/README.md](core/features/README.md) · [core/llm/README.md](core/llm/README.md)
- [core/tools/README.md](core/tools/README.md) · [core/mcp/README.md](core/mcp/README.md) · [extensions/acp/core/README.md](../extensions/acp/core/README.md) —— 「能做什么」「怎么端给外部 agent」与「怎么托管外部 ACP agent」各分一层
- [shells/README.md](shells/README.md) —— 壳的契约（三件事该做、三件事不该做）
- [shells/vscode/README.md](shells/vscode/README.md) · [shells/standalone/README.md](shells/standalone/README.md) · [shells/desktop/README.md](shells/desktop/README.md) · [shells/android/README.md](shells/android/README.md)

`core/views/pipeline.ts` 是读取磁盘产物的 I/O 聚合器；`core/model/pipeline.ts` 仍是零 I/O 的纯章节状态与领域纯函数，不属于 `views/`。

## 一条创作请求的完整链路

内置对话页只走一条极简链路（`mode: 'write' | 'discuss'`，见 [core/generation/README.md](core/generation/README.md)）：

1. webview 前端（[media/src/view/](../media/src/view/README.md)）发 `send` 消息，带上 `mode`（`write` / `discuss`）、`target`（`book` 或某章 `manuscript`）与可选 `writeMode`（`write` / `continue` / `rewrite`）→ 宿主转给 `core/ChatController`。
2. `ChatController`（`controller/chat.ts`）记进会话，交给 `core/generation/generate.ts` 的 `generate()`。
3. `generate()` 先经 `core/llm/registry` 拿到 provider；`write` 模式下经 `planWriting` 准备本地约束（`rewrite` 严禁读取旧正文），再调 `core/context/builder.buildContext()` 按 `recipeFor(mode)`（[core/context/recipes.ts](core/context/recipes.ts)）装配上下文。
4. provider 单次流式返回增量文本，经 `GenerateHandlers` 回到 `ChatController`，以 `OutMessage` 广播给所有挂接的宿主。
5. `write` 模式收尾时跑确定性体检（`checkManuscriptNotes`）并算出「落点 + 字数 + 会不会覆盖」，**当场在对话里问一句「写不写」**（`controller/gate.ts` 推一条 `gate` 权限卡）；不够长由作者手动点「接着写」。
6. 用户可以在气泡里改字，改完点「写入」→ 后端取气泡当下文本交 `acceptManuscript()` 经 `workspace/` 落盘（已有正文覆盖时走 `reviewReplace` 对比），并在细纲记 `writtenFrom`；点「不采纳」则一个字不写。

全程 `core/runtime/logger.ts` 记下：阶段·能力与目标产物、装配用了多少 token / 哪几项被降级丢弃、首字延迟、产出字数与总耗时、最终写到哪个文件。

### 托管 ACP agent 的链路

当构建包含独立可选扩展 `extensions/acp/` 时，对话页与 Agent 页在后端各自维护一份当前会话（`ChatController.current` 只指普通会话，扩展的 `AgentSessionManager.current` 只指托管会话，经 `src/core/addons/` 扩展槽挂载）：

1. `ChatController` 将未认领的扩展消息分发给已注册 `ControllerAddon`（`extensions/acp/controller.ts`）；首句懒启动时向壳申请本工程 `/mcp` 端点与一次性授权令牌（保留名 `novelwarden-project`），经 `extensions/acp/core/` 以子进程或远程 TCP 拉起目标 agent（启动期尽量关掉原生写盘与执行）。
2. 扩展将前情摘要（续不上会话时）、客观工程简报（变了才带）、`@` 附件与作者原话拼成 `prompt` 发给外部 agent；流式文本、思考、计划与原生工具事件均附带 `sessionId` 实时推回前端 Agent 页并落段。
3. 子进程调用注入的 `novelwarden-project` MCP 工具时，请求携带一次性授权令牌落到 `/mcp` → `mcp/` 透传 `origin = { sessionId }` → `controller/mcp.ts` 经 `ControllerAddon.resolveMcpTurn` 把工具条挂回对应托管会话（不带 `origin` 的外部 MCP 调用仍落回对话页当前普通会话），写盘经 `workspace/` 网关留历史版本并可按轮撤回。

## 一次批量同步细纲的链路

与上面那条并列，是「长任务」的样板——新加批量功能照着这条接：

1. 前端在工程页点「立即同步」发 `projectAction: 'syncSummaries'` → `ChatController` 调 `core/features/summarize.syncSummaries()`。
2. 先扫一遍哪些章写了正文却没定稿、或定稿之后正文又改过（`NovelProject.staleChapters`），**记进日志**（共几章、待同步几章、哪几章），再弹确认框——不偷偷烧 token。
3. `core/runtime/progress.runTask('同步章节细纲', …)` 起任务。它一次做三件事：包住 `Host.progress` 拿到宿主原生进度与取消信号；把 `report({ message, current, total })` 登记进任务表；开始/结束进日志附耗时。
4. 任务表一变，`ChatController` 构造时挂的 `onTasksChanged` 就把 `tasks` 快照广播给所有前端 → 页头的任务条动起来（所有页签都看得见）；任务说完那一句（`finish`）时推 `taskDone`，前端出一条带「打开第 N 章」的提示。
5. 逐章 `summarizeChapter`：照 `chapters/` 里的正文更新这一章的细纲（`summaries/` 下与正文相对路径相同的那一份；只做定稿的第一步，不动角色状态与叙事线；旧版先复制一份进 `.novelwarden/.trash/`），每章一条 `info`（用时、平均速度、预计剩余）。**失败不中断整批**，记 `error` 后继续；`signal.aborted` 则停在当前章，已更新的细纲保留。
6. 每条日志同时经 `addLogSink` 推成 `log` 消息 → 日志页实时追加。

## 构建

入口由 [esbuild.js](../esbuild.js) 打包为 `dist/extension.js`（`main` 指向它）。TypeScript 配置在根目录 [tsconfig.json](../tsconfig.json)，strict 全开。
