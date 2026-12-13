---
name: novelwarden-cli
description: 通过 Novelwarden CLI（novelwarden mcp）或同端口 HTTP API 操作运行中的 Novelwarden 独立版服务：查工程状态与进度、读写检索工程文件、调用同步、全文大纲、角色卡、设定、叙事线、拆书与批注等工程整理工具。适用于无原生 MCP 连接或需要命令行操控 Novelwarden 的场景。
---

<!-- 由 scripts/gen-cli-skill.js 从源码自动生成，修改工具后运行 npm run skill:cli 更新，勿手改。 -->

# Novelwarden CLI 操控技能

通过 `novelwarden mcp` 命令（底层调用同端口 `/api/*` HTTP REST 接口）操作正在运行的 Novelwarden 独立版服务。

## 1. 连接与环境变量

| 环境变量 | 说明 | 缺省值 |
|---|---|---|
| `NOVELWARDEN_URL` | Novelwarden 独立版服务地址 | `http://127.0.0.1:36800` |
| `NOVELWARDEN_PROJECT` | 目标小说工程目录（已初始化目录可按需自动加载） | 服务端当前默认工程 |
| `NOVELWARDEN_TOKEN` | 访问令牌（开启鉴权时必填，禁止经命令行参数传入） | 无 |

若服务跑在本地未安装全局命令，可用仓库内的 `node bin/novelwarden.js mcp ...` 或 `bun run src/shells/standalone/main.ts mcp ...`。

## 2. 命令速查

```sh
# 查看工作流、单源规范与文件格式指引（首次接入必读）
novelwarden mcp guide [--url URL] [--json]

# 查看已打开工程与客观状态简报
novelwarden mcp status [--url URL] [--project DIR] [--json]

# 列出全部工具 / 查看单个工具的参数定义
novelwarden mcp tools [工具名] [--json]

# 调用工具（支持 call <工具名> 或直接省略 call）
novelwarden mcp call <工具名> [--<参数> <值> ...] [--arg k=v ...] [--data '<json>'|@file|-]
novelwarden mcp <工具名> [--<参数> <值> ...] [--project DIR] [--json] [--no-stream]
```

- 长任务（如 `summary`、`characters`、`lore`、`book`）默认走 SSE 心跳保活，不会因空闲超时断开；按 `Ctrl+C` 断开连接即中断服务端任务。
- 参数传递：`--<参数> <值>` 自动还原布尔、无前导零数字与 JSON 数组/对象（`001` 这类前导零保留为字符串）；长文本或多行 Markdown 可用 `--<参数>-file <路径|->` 按纯文本读入，或用 `--data @payload.json` / `--data -`（stdin）。
- 纯 HTTP 直调（如 `curl`）：`GET /api/guide`、`GET /api/status`、`GET /api/tools`、`POST /api/tools/<工具名>[?project=DIR]`，鉴权头为 `Authorization: Bearer $NOVELWARDEN_TOKEN`。

## 3. 工作原则

Novelwarden 是作者本人的小说创作工具。这些工具读写的是作者在 Novelwarden 里打开的小说工程（普通 Markdown / 文本文件）。

## 一类信息只写一处（单源边界）
- 写作规矩/体量/卖点 → `config.md`；文风与禁词 → `style.md`；尚未排细纲的远期走向 → `premise.md`（均在元数据目录下）。
- 跨章恒定事实 → `characters/<名>.md`、`lore/<分类>/<名>.md`（一物一文件，不写章号、经历与当前状态）。
- 叙事线与伏笔定义 → `threads/<线名>.md`（不写章号与进度）。
- 某一章发生的事、状态变更、线事件、故事时间 → 只写那一章细纲 `summaries/…/NNN.md`（镜像正文相对路径）。人物现状、线进度、时间线与节奏提醒均由程序从已同步细纲现算，不另建副本。
- 元数据目录默认 `.novelwarden/`，旧工程可能是 `.novelforge/` 或 `.novel/`，以「# 当前工程」简报为准。

## 创作闭环顺序
1. 先读：看状态简报，用 `list` / `read` / `search` 核对单源档案与前后章细纲，再动手。
2. 排细纲：用 `write` 写本章计划细纲（滚动排前 2–3 章即可，不一口气铺全书细纲）。
3. 写正文：写或重写第 N 章正文之前**必须先调 `brief(chapter=N)`**（写前简报：只看第 N 章之前，含新鲜度告警、叙事线与伏笔、人物处境、连续性事实、提前登场名单）；再用 `write` / `edit` 落盘到 `chapters/`（`.txt` 写纯文本，不加 Markdown 标题或分隔线；整章重写时避开写僵的旧正文）。新建或覆盖一章后结果末尾若附「体检提示」，按需用 `edit` 修。
4. 同步定稿：正文写完或改完后调 `summary finalize`（或 `sync`），照正文反向刷新细纲、状态变更、叙事线与故事时间。
5. 按需整理：同步后再调 `characters`（建/更角色卡）、`lore`（记/建/整合设定）、`summary rebuildGlobal`（重建全文大纲）；文风/排线在 `extract`，导入原稿/拆书在 `book`。

## 只读查询（不花钱）
- `brief(chapter=N)`：写前简报，见上。补写、重写旧章同样按「第 N 章之前」切片，不剧透。
- `check(path)`：一章正文的确定性硬伤体检（停在半句、禁用词、敏感词、提前登场、重演上一章结尾、字数偏差）；不给 path 做全书体检（待同步、节奏、未建卡人物、撞名、断档）。都只是提示。
- `impact(path)`：改一章正文或细纲、一张角色卡、一条设定之前看后文波及面。只对「未定稿的计划细纲」区起草联动修改；「已写正文」区只读核对，有出入告诉作者。

## 核心文件格式（其余容错）
- 细纲 `summaries/…/NNN.md`：frontmatter 可选 `targetWords`；小节 `## 梗概 / 出场人物 / 时间地点 / 关键事件 / 看点 / 状态变更 / 连续性事实`（`状态变更` 一人一行），可选 `## 设定`（`- 名〔分类〕：说明`）、`## 叙事线`（`- 线名 · 推进|关系|收束|放弃：…` 或 `- 埋|强化|收|弃〈伏笔名〉：…`）、`## 故事时间`（如 `+1 天，清晨 → 夜里`）。
- 角色卡 `characters/<名>.md`：frontmatter 可选 `gender`、`aliases`；小节 `## 身份 / 外貌 / 性格 / 语言习惯 / 人物关系 / 暗设`。
- 设定 `lore/<分类>/<名>.md`：子目录即分类；小节 `## 概要 / 规则与边界 / 暗设`。
- 叙事线 `threads/<线名>.md`：frontmatter `kind`（`主线|支线|感情线|人物线`）；小节 `## 意图 / 伏笔`（`- 伏笔名：是什么`）。

## 批注与安全边界
- 作者批注用 `annotations`：`list` 查待处理 → `open` 拿带 `<aN>…</aN>` 标记的全文与末尾要求 → 用 `edit` 改正文（`old` 照抄正文、不带标记；讨论只回话不改）→ 每条 `reply` 说明改了什么或为何不改；不要删批注，作者验收后自行点完成。
- 工具结果末尾有时附「# 当前工程」客观简报（进度、待同步章、上游变更、节奏提醒、待处理批注），内容变化时才出现。
- 写盘工具不等作者确认：途中确认按缺省作答，每份文件改前自动存版供作者撤销；改动摘要附在结果末尾，据此核对勿重复执行。没有删除、改名、移动工具——那些由作者自行操作。

## 4. 工具一览（共 14 个）

完整参数与枚举说明见 [references/tools.md](references/tools.md)，或随时运行 `novelwarden mcp tools <工具名>` 查看实时定义。

| 工具 | 性质 | 必填参数 | 用途 |
|---|---|---|---|
| `catalog` | 只读 | — | 看全书有什么（只读）。 |
| `read` | 只读 | `target` | 读一个对象或其中一节，带行号（文件里的真实行号，edit 照着用）。 |
| `search` | 只读 | `pattern` | 全文搜索，命中写成「对象名#行号  原文」（如 chapter:12#48，原样可交给 read），按章号升序。 |
| `brief` | 只读 | `chapter` | 写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。 |
| `check` | 只读 | — | 零成本的确定性体检（只读、不调模型），结论只是提示、不拦路。 |
| `impact` | 只读 | `target` | 改动前看影响面（只读、不花钱）：改一章正文或细纲、一张角色卡、一条设定之后，后文哪几章、哪几份档案可能要跟着动。 |
| `write` | 写盘 | `path`, `content` | 把内容写进工程里的一份文件。 |
| `edit` | 写盘 | `path`, `old`, `new` | 把一份文件里的一段文字换成另一段。 |
| `summary` | 写盘·调模型 | `action` | 同步与全文大纲。 |
| `characters` | 写盘·调模型 | `action` | 角色卡。 |
| `lore` | 写盘·调模型 | `action` | 设定条目（地点、势力、物品、概念……）。 |
| `extract` | 写盘·调模型 | `action` | 从已写的正文、全书走向与各章细纲梗概里提炼一份参考材料。 |
| `book` | 写盘·调模型 | `action` | 拆书：作者有写好的稿子要接上来，或想学别人的书怎么写。 |
| `annotations` | 写盘 | `action` | 作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 讨论 / 其它，可以附一句说明。 |
