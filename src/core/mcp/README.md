# core/mcp — 把工具端给外部 agent

**多步的活交给外部 agent（Claude Code、Codex……），Novelwarden 只提供工具。**

本项目不自带对话循环。上下文压缩、多步规划、权限模式、各家服务商的 tool calling 兼容——这些通用
agent 做得更好，自己再做一份只是更弱的重复。工程读写经 `workspace/` 守卫留历史版本，同步与批注的不变量在 `features/` 里（`sync` / `annotations` 转发过去）。

所以这一层只做一件事：把 [`tools/`](../tools/README.md) 那套工具经 MCP 端出去，外部 agent 自带循环。

| 文件 | 职责 |
|---|---|
| [server.ts](server.ts) | ★ 协议：`initialize` / `ping` / `tools/list` / `tools/call` / `notifications/cancelled`，会话（含执行端跨调用记事的小本子 `McpSessionMemo`），`origin` 透传，匿名取稿分流，状态简报 |
| [books.ts](books.ts) | 多书寻址：给每个工具补可选参数 `project`、加只读工具 `books`，按书名或工程目录选书，锁定的会话只认绑定的那本 |
| [grants.ts](grants.ts) | 一次性授权令牌：内存 `mint` / `verify`（常量时间）/ `revoke`，绑定工程根与托管 `sessionId` |
| [http.ts](http.ts) | Streamable HTTP 传输：POST 回 JSON（`tools/call` 回 SSE 带进度保活）、会话头、DELETE、一天没动静的会话自动清掉、GET 405、Origin 校验。只用标准 `Request` / `Response` |
| [nodeHttp.ts](nodeHttp.ts) | `node:http` 与标准 `Request` / `Response` 的轻量适配器（含 SSE 流式刷头、背压与断连取消），供 VS Code 等纯 Node 宿主接入 `McpHttpHandler` |
| [rest.ts](rest.ts) | 普通 HTTP REST 传输：`GET /api/guide`、`GET /api/status`、`GET /api/tools[/:name]`、`POST /api/tools/:name`（支持 JSON 与 SSE 保活，匿名取稿同样分流），给 curl 与 CLI 用 |
| [instructions.ts](instructions.ts) | 外部 agent 单源使用指引（对象名速查、单源边界、创作闭环、结构小节格式、批注与安全边界），供 MCP `initialize`、`GET /api/guide` 与 CLI 技能复用 |
| [index.ts](index.ts) | `createNovelMcp` / `createNovelRest`：工具清单 + 说明 + 两种 HTTP 传输，壳只给「当前工程的执行端」 |

执行端在 [controller/mcp.ts](../controller/mcp.ts)：一次调用落到一个工程上，落到哪个由壳决定（`backend(project)`）。

## 怎么接

独立版（含桌面版的 sidecar）启动时在同一个端口上挂 `/mcp`，日志里会打一行：

```
MCP 已就绪：http://127.0.0.1:3000/mcp
    claude mcp add --transport http novelwarden http://127.0.0.1:3000/mcp
HTTP API 已就绪：http://127.0.0.1:3000/api/tools
    CLI：novelwarden mcp status --url http://127.0.0.1:3000
```

**一条连接访问全部小说**（[books.ts](books.ts)）：独立版给出书单（开着的、最近打开的、书库目录下一层里已初始化的），`books` 列出它们，每个工具都可带 `project`（书名或工程目录）指定落到哪本，已初始化的书按需加载、不必先在网页里打开。不带 `project` 时看地址上的 `?project=`（每次请求都看地址，不必重新 initialize），再不然落在**最近操作的那个网页窗口开着的工程**上；都没有而书单里只有一本就用它，好几本就回书单让 agent 挑。简报与会话小本子按书分开记。VS Code 壳不给书单，维持单书。
VS Code 壳在首个托管 ACP 会话启动时懒起一个仅监听 `127.0.0.1` 随机端口的 `node:http` `/mcp` 服务，只认 `McpGrantStore` 授权令牌（不开 `/api`、不出页面、不提供 `stdio` 桥）。

托管 ACP agent（独立可选扩展 [extensions/acp](../../../extensions/acp/core/README.md)）接入时不需要作者手动配置地址或令牌：独立版为每个托管会话内存颁发一枚一次性 Bearer 授权令牌（[grants.ts](grants.ts)），经 `novelwarden-project` 注入给子进程。该令牌**只认 `/mcp`**（`/api/*`、页面、WebSocket 一律拒绝）、强制锁定绑定的工程根（不能借 `?project=` 越权），并注入可信的 `origin = { sessionId }` 使工具条落回对应的托管会话轮次；会话关闭、崩溃或服务退出时立即作废。

## 分层

```
外部 agent ──HTTP──▶ mcp/http.ts ──▶ mcp/server.ts ──McpBackend──▶ controller/mcp.ts ──▶ tools/（ToolRegistry）
                                       （只懂协议）                    （生成位、对话页、代答与改动账）
```

`mcp/` 只认 `tools/` 的契约（`ToolSpec`、`NOVEL_TOOLS`），**不认识 `Workspace` / `DraftStore` /
`ChatController`**；`tools/` 一行都不 import `mcp/` 与 `controller/`。两条由
[tests/contract/layerBoundary.test.js](../../../tests/contract/layerBoundary.test.js) 守着。

## 三条约束

### 1. 不等人点，每一步撤销得了（第 19 / 25 条）

花钱或写盘的调用（`gate: 'mutating'`）不在对话页上等作者点：跑在两个作用域里（`controller/mcp.ts`）——

- **替作者作答**（`runtime/agentCall.ts`）：确认框（`confirm` / `confirmCall`）与覆盖/合并审阅（`reviewReplace` / `mergeTexts`）
  必须由调用方显式授权（`agentAction` / `agentApply: true`）才自动代答，未授权一律取消，不按按钮顺序猜第一颗；
  输入框用缺省值（没有就取消）、好几项的挑选框取消；答了什么记下来。
- **改动账**（`workspace/journal.ts`）：网关动每一份文件之前先存一版历史（备注「Agent：<这一步> 之前」），结束时算出改了、
  建了、删了哪几份；`project.json` 里的两个进度单记。

两样都记在对话页那一行工具条上（随会话落盘），也简短地附在工具结果末尾回给 agent。作者在那一行上点两下「撤销」
（`features/agentUndo.ts`）就按文件放回改之前那一版：之后又被改过的、编辑器里有未保存修改的跳过；撤销之前先把 agent 写的
那一版也存一版。宿主（Claude Code 之类）自己那一层「让不让调这个工具」的权限照旧是宿主的事。
### 2. 客观工程简报（`views/stateBrief.ts`）

MCP 没有「每回合往 system 里注入」这个口子，于是纯客观的工程简报
（[views/stateBrief.ts](../views/stateBrief.ts)）贴在工具结果末尾，**只在它变了的时候贴**：会话的第一次
调用必贴，之后与上一次贴出去的那份逐字比。仍然没有 `status` 工具。
带 `origin` 的托管 ACP 会话调用**不在工具结果末尾重复贴简报**——该简报已由 `extensions/acp/controller.ts` 在每轮 prompt 开头按同样规则注入。

### 3. 与对话页共用一把生成锁

花钱或写盘的调用占的是与对话页单步创作同一个生成位（两条路都往对话页里流正文、挂卡片，同时跑会互相盖）。
占不到就当场回 `isError`（说清谁占着、跑了多久，`controller/mcp.ts` 的 `describeBusy`），不排队——排着的调用作者看不见，等它突然开始写盘时他早就忘了这回事。占到了就走 `runTask`：
进度条上看得见、能停；停止会中断那一次调用。客户端断开（超时、取消）同样中断：工具把调用的 `signal` 透传进 feature 的 `runTask`，不留占着锁的幽灵任务。查询（`catalog` / `read` / `search` / `brief` / `check` / `impact`、`annotations list/open`）不占锁、不进对话页；章节候选稿的变更（`candidate` 除 `apply` 外、目标是候选稿的 `edit` / `write`）同样如此，几个写手可以同时交稿。

## 匿名取稿

引用由 `candidate share` 给出，盲审的 agent 只用 `read(target=blind:引用)` 取稿，可带 `offset`、`limit`，上限与普通 `read` 一致；响应里只有行号、正文与续读位置。

- **在选书之前分流**：`tools/call` 与 `POST /api/tools/:name` 先问 [`blindRead`](../runtime/blindShares.ts)，它认了就直接回。`project`（参数与地址上的）一律忽略，没打开工程也取得到；不取执行端、不贴简报，也不算这条会话「贴过简报」。
- **失败也不带工程信息**：不存在、过期、已撤销回同一句话；引用写歪了（漏掉 `blind:`、包上引号、抄成整句），或用在别的工具、`targets`、其他参数里，同样在选书之前拒绝。引用自带记号 `nwb_`，写在参数的哪一层都认得出；没带记号的，只有寻址参数里 `blind:` 在开头，或紧跟在引号、括号、等号、逗号后面时才认得出，其余当成普通调用。
- **只保证输出脱敏**：同一条连接照样能调别的工具。要强隔离，由宿主限制盲审 agent 可用的工具与凭据。

## 长调用

同步一章要一两分钟。客户端两道上限都会撞上：等响应头（Claude Code 缺省 60 秒，
报「The operation timed out.」）与等结果的空闲上限（HTTP 缺省 5 分钟，收到进度通知才重新计时）。
所以 `tools/call` 在客户端收 `text/event-stream` 时回 SSE：响应头当场回，跑的期间每 15 秒发一条
`notifications/progress`（请求没带 `progressToken` 就发 SSE 注释），跑完把回复当最后一个事件发出去。
其余请求、以及只收 JSON 的客户端，照旧回整份 JSON。
Bun 缺省 10 秒空闲就断连接，所以壳对 `/mcp` 的请求调 `server.timeout(req, 0)`。

取消有两条路：客户端发 `notifications/cancelled`，或者连接断了——都会中断那一次调用。
