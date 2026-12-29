# AGENTS.md

Novelwarden 首先是**长篇小说编辑器**（编辑器功能优先），其次**照正文自动整理全书**（机器维护细纲、角色卡、设定、叙事线与故事时间，不覆盖作者改过的内容），最后是内置极简单章正文生成（自由讨论 + 单次流式写章）；多步规划与复杂协作以外部 MCP Agent 为主力，并可通过独立可选扩展 `extensions/acp/` 托管 ACP agent。四种壳（独立 Web / 桌面 / Android / VS Code 插件）共用一套核心；数据为 `.novelwarden/` 下的普通 Markdown（旧 `.novelforge/`、`.novel/` 兼容可开，确认后才迁移）；默认只读 `.git` 历史，仅开启工程级「Git 自动同步」后才自动提交推送。产品文档见 [README.md](README.md)。

**一条轴：细纲号 = 章号。** `config.md` / `premise.md` / `characters/` / `lore/` → `summaries/…/NNN-标题.md`（镜像正文相对路径）→ `chapters/…/NNN-标题.txt`（正文，唯一真相）→ 定稿（界面称「同步」，照正文反向更新细纲，含状态变更、连续性事实、设定、叙事线与故事时间）。数据格式与废弃目录见 [src/core/model/README.md](src/core/model/README.md)。

## 代理工作约定

- **文档只写断言**：本文件的约束一条一句；模块 README 的文件表一个文件一句话；机制、例外与理由写进代码注释。
- **`.mcp.json` 不写实例地址与令牌**：地址用 `${NOVELWARDEN_MCP_URL:-本机开发实例}`、令牌用 `${NOVELWARDEN_TOKEN:-}` 引用，由 MCP 客户端从环境变量展开。
- **单本小说设定与写作约束严禁写入项目记忆库**：单书设定与纠偏一律落盘到该书自己的 `.novelwarden/`（或 `.novelforge/`），避免跨书串台。

## 常用命令

```bash
npm run compile          # 打包 dist/extension.js 与 dist/media/
npm run typecheck        # 含 media/，必须零错误
npm test                 # typecheck + 全量测试（无需 API Key）
npm run test:unit        # 另有 test:integration / test:dom / test:e2e（需 Bun）
```

改 `src/core/**` 必跑 `npm test`；改任何 TS 必过 `npm run typecheck`。单跑：`node --test --test-name-pattern="关键字" "tests/unit/**/*.test.js"`（glob 带引号）。F5 见 [.vscode/README.md](.vscode/README.md)。

分级验证、取证标准、模块→测试索引与收尾清理见 [docs/verification.md](docs/verification.md)。

## 模块地图

各目录均有 `README.md`（★ 为改动前必查）：

| 模块 | 职责 |
|---|---|
| `src/` | 两层架构总览与创作请求全链路 |
| `src/core/` | 核心入口：`protocol/`、`files/`、`controller/` |
| `src/core/addons/` | 可选扩展槽契约与构建期探测注册表（零静态依赖 `extensions/*`） |
| `src/core/model/` | 数据层：领域查询（不写盘）、文件格式、章节状态（`empty`/`unsynced`/`synced`）与引文定位 |
| `src/core/workspace/` | ★ 唯一读写网关：守卫、指纹记账、历史版本、存档点、章节候选稿的版本存储 |
| `src/core/context/` | ★ 三套装配配方（`write` 默认隔离旧稿重写、滚动后瞻 `PLOT_AHEAD = 3`；`discuss` 自由讨论；`brief` 外部 agent 写前简报，按字数公平装箱）、近—中—远剧情回顾（分段全文大纲严格只带第 N 章之前的段）、提示词与 token 计数 |
| `src/core/generation/` | ★ 极简单章生成：单次流式生成、确定性体检（算法在 `src/core/model/manuscriptCheck.ts`）、手动接着写与仅正文落盘 |
| `src/core/features/` | 功能编排：定稿与同步、叙事线、故事时间、角色卡、设定、拆书（含 `derive` 补齐）、全书替换、批注、存档点 |
| `src/core/tools/` · `mcp/` | ★ `novel/` 13 个工具（按对象名 `target` 寻址，`locator.ts` 唯一换算；只有 `sync` 调模型；无 `generate` / `pipeline`）与 MCP / REST 暴露层（互不 import） |
| `extensions/acp/` | 独立可选托管 ACP agent 扩展（删掉后主工程照常构建与测试，界面不渲染 Agent 页签与设置项） |
| `src/core/views/` | 只读聚合与界面快照 |
| `src/core/runtime/` | 日志、SQLite 痕迹库、失败记录、长任务、并发、`callScope.ts` |
| `src/core/llm/` | 模型服务商 |
| `src/shells/` | ★ 四个壳 + `shared/panes.ts`（pane DOM 唯一来源）与壳契约 |
| `media/` | 前端原生 TS/CSS（源码 `media/src/`，含 `addons/` 扩展槽，产物 `dist/media/`） |
| `tests/` · `scripts/` | 分类测试；构建与诊断脚本 |
| `sample-novel/` | 测试夹具，勿随手改正文（会破坏 hash 断言） |

设计稿见 `docs/design/`，按需查阅。

## 架构要点

- **文件镜像**：全项目按源文件存放的关联数据一律镜像源文件的相对目录和名称，同一源文件的多份数据归入同名目录，随机编号只用于区分目录内的各份数据。
- **改名联动**：程序改名或撤销改名时，同步更新关联数据的镜像路径和绑定路径。
- **两层、单向依赖**：`core/` → `shells/`，`core/` 零 vscode 依赖，壳间不互相 import（`tests/contract/` 守着）。
- **壳只做三件事**：实现 `Host`、传输与生命周期、平台入口；差异表达为能力探测。
- **消息协议是前后端唯一契约**：`src/core/protocol/` 的 `InMessage` / `OutMessage`。
- **前端无状态**：靠 `ViewState` 全量推送重建；加新前端产物改 `build-media.js`、`embed-media.js`、`page.ts` 三处。

## 核心红线

**完整 1–29 条行为约束见 [docs/CONSTRAINTS.md](docs/CONSTRAINTS.md)**（源码注释以「第 N 条」固定引用，改动核心模块前先查对应条目，编号不可重排合并）。最常触发的红线：

- **第 1 条 容错优先**：解析失败退化忽略，绝不抛崩。
- **第 3 / 6 条 不静默覆盖、不真删**：覆盖前先让作者确认（外部 agent 见第 25 条）；删除一律进 `.novelwarden/.trash/`。
- **第 4 条 不偷偷烧 token**：不自动补、不自动定稿；调模型前经 `features/askCall.ts` 写明预计次数。
- **第 7 条 写盘唯一网关**：所有工程写盘只经 `core/workspace/`，不得越界。
- **第 18 / 19 条 落盘过人、状态现算**：单章正文落盘前当场过人（档案补齐只补空白）；新鲜度靠 hash 传播，章节状态从磁盘推导不落盘。
- **第 24 / 25 / 29 条 外部 agent 边界**：外部 agent 是主力协作与调度方（MCP 无 `generate` / `pipeline`）；写前存版可撤销，改名只改文件名（撤销即改回原名），不给删/移动/`bash`/越界路径；候选稿的变更不进改动账，只有写回正式章节进；`extensions/acp/` 托管 agent 能锁就锁，锁不住标「不受控」。

## 提交与发版

提交前缀 `feat/refactor/chore/docs`，正文可用中文，不提交 `dist/`。版本号**只记在根 `package.json`**（`tests/contract/version.test.js` 守着）。发版：`npm version patch|minor|major`（工作区要干净，先跑测试；不用带字母的预发布号）→ `git push --follow-tags`，tag 触发 `release.yml` 直接发布正式 Release。
