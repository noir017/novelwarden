# core/tools — 工具层

**「能对这个工程做什么」的那一份清单，与「谁拿着它做事」无关。**

拿着它做事的是**外部 agent**（Claude Code 之类），经 [mcp/](../mcp/README.md) 接进来；本项目自己没有对话循环。

**这一层管「做那件事」，调用方管「什么时候做、怎么记账、花了多少」。**

| 文件 | 职责 |
|---|---|
| [types.ts](types.ts) | ★ 契约。`ToolDef` / `ToolSpec` / `ToolContext` / `ToolResult` / `ToolIntent` / `ToolInvoker` |
| [schema.ts](schema.ts) | 参数 schema 的写法与校验（描述怎么写、为什么必须扁平、只放行哪一种对象数组） |
| [registry.ts](registry.ts) | ★ 一组 `ToolDef` + 一份环境 = 一个能被调用的工具集。执行、兜异常、记日志；`specOf` 给出对外的声明 |
| [novel/](novel/index.ts) | Novelwarden 这套 13 个工具：查三件（`catalog` / `read` / `search`）、只读查询三件（`brief` / `check` / `impact`）、写两件（`write` / `edit`，按对象名或小节写、当场校验）、`rename`（改名只改文件名）、`sync`（同步一章，唯一调模型）、`annotations`、`ledger` 与 `candidate`（`actions.ts` 把一张动作表变成一个工具） |
| [novel/rename.ts](novel/rename.ts) | `rename` 的薄适配层：参数校验、对象名换算、回执（新对象名、全书还写着旧名字的地方）；规则在 `features/rename.ts` |
| [novel/locator.ts](novel/locator.ts) | ★ 对象名 → 路径的唯一换算（`parseTarget` / `resolveForRead` / `resolveForWrite`、小节与字段表）；反方向 `formatTarget` 在 `workspace/target.ts` |
| [novel/rules.ts](novel/rules.ts) | 「一类信息只写一处」的单源规则，`catalog` 总览开头与 MCP 说明共用这一份 |
| [novel/brief.ts](novel/brief.ts) | `brief` 的薄适配层：参数校验（旧参数全兼容）、`sections` 一对一映射到装配层、切片头与 `renderBrief`（「省略」「相关对象」由条目状态生成）、同一会话不重发文风指南与全局要求、作者端预览的原样简报 `previewBrief`；装配是 [core/context/](../context/README.md) 的 `brief` 配方 |
| [novel/catalog.ts](novel/catalog.ts) | 看全书有什么：按对象（章、细纲、角色卡、设定、叙事线）列，取代按目录列文件的旧 `list` |
| [novel/writePlan.ts](novel/writePlan.ts) | `write` 的落盘计划（纯函数）：磁盘原文 + 入参 → 要落盘的全文，只换动到的小节与可写字段，机器字段沿用磁盘 |
| [novel/writeRules.ts](novel/writeRules.ts) | `write` / `edit` 落盘前的当场校验（纯函数）：格式认不出拒写并给标准写法，内容疑似越界只提示 |
| [novel/candidate.ts](novel/candidate.ts) | `candidate` 的动作表与回执：建、列、比、匿名分享、写回、放弃；规则在 `features/candidate.ts` |
| [novel/editRequest.ts](novel/editRequest.ts) | `edit` 的参数规则（单处 / 一批 `edits`、`baseHash`）与归一，书里的对象与候选稿共用（纯函数） |
| [novel/readPage.ts](novel/readPage.ts) | `read` 切行、定起点、按两条上限取一页、排成带行号或纯文字，书里的对象与候选稿共用（纯函数） |
| [novel/candidateTarget.ts](novel/candidateTarget.ts) | `read` / `edit` / `write` / `check` 的目标是候选稿时走的那一支，四个工具只在开头分流 |
| [novel/sync.ts](novel/sync.ts) | 同步一章：整数 `chapter`，跑工程页「同步」背后的同一个函数（同步过、之后改了一部分的先判断 1 次改动）；已同步（含只有微改）的不调模型；`plotUnchanged: true` 不调模型标回已同步；`markSynced: true` 不调模型给 agent 照正文改好的细纲落同步指纹（含新章），可带 `facts` 整节替换连续性事实；`factEdits` 单条增量新增 / 替换 / 撤回（与 `facts` 互斥，可单独用且不顺带确认整章同步，整批先校验再写、未动条目逐字保留）；不调模型时均支持 `expectedTextHash` 与 `expectedPlotHash` 并发校验 |

## 谁绑、谁跑

```
mcp/server.ts ──McpBackend──▶ controller/mcp.ts   createNovelTools({project, workspace, sessionId})
（只懂协议）                  （生成锁、代答、改动账）            │
                                   └──────────invoke──────────▶ ToolRegistry ──run──▶ workspace / features
```

`mcp/` 只认 `ToolSpec` 与 `NOVEL_TOOLS`，绑环境、占生成锁、替作者作答与记改动账都在 `controller/mcp.ts`；「这一会话查过哪几章 `brief`、新建正文时要不要附一行软提醒」也在那里，记在 MCP 会话的小本子上（`McpSessionMemo`），判据用工具这边导出的 `chapterArg`（naming.ts）/ `chapterCreateTarget`；同一本小本子经 `ToolEnv.memo` 交给工具（`brief` 记文风指南与全局要求发没发过），没有会话的调用方不给。
改动清单回给 agent 时经 `formatTarget` 换成对象名，改动账与撤销仍记真实路径。
反过来，**`tools/` 一行都不 import `mcp/` 与 `controller/`**。由
[tests/contract/layerBoundary.test.js](../../../tests/contract/layerBoundary.test.js) 守着。

## 三个约定

### 1. 工具报数，调用方记账

工具**不知道上限是多少**，它只会说「我调了 2 次模型」：

```ts
ctx.usage.record(1);   // 发请求之前就记——请求发出去钱就花了，抛异常也一样
```

账记在哪、要不要设上限是调用方的事（MCP 那条路只记日志：外部 agent 的花销由它自己的宿主管）。

### 2. 工具自报意图，不自己弹框

工具只描述这一步是什么性质、在工具条上怎么称呼它：

```ts
intent: (args, project) => ({
  gate: 'mutating',                       // 两档之一，见 types.ts
  title: `写入「${describePath(...)}」`,  // 动词短语，主语由调用方加
  detail: `${target}（新建）`,
})
```

`gate` 两档（`auto` / `mutating`），处理在 [controller/mcp.ts](../controller/mcp.ts)：`auto` 直接跑、不进对话页；
`mutating` 占生成锁、挂在对话页上，**不等人点**——途中的确认替作者答掉、网关动每份文件之前存一版，作者在那一行上撤销
（AGENTS 第 19 / 25 条）。**哪个工具归哪一档由工具自己说**；动作工具里查询类动作报 `auto`，其余缺省 `mutating`；只追加、不碰作者文件的（`ledger append`、候选稿的变更）也报 `auto`。

### 3. 保护不在这一层

越界、回收站、保护目录、大小上限、同名不覆盖、覆盖前审阅、乐观锁——**八条守卫
全在 `workspace/guard.ts`**。工具体里一行路径检查都没有；哪天要在这里写一段，
说明绕过了网关，停下来重想（AGENTS 第 7 / 25 条）。

## 十三个工具

| 工具 | 动作 / 用法 | 参数 |
|---|---|---|
| `catalog` | 看全书有什么：缺省一屏总览（开头附「一类信息只写一处」，基础文档含审核指南 `review` 的状态），按种类列全，`file` 列对象以外的文件 | `scope` `from` `to` `limit` |
| `read` | 读一个对象或其中一节（如 `review#逻辑审核`），带行号；`offset` 可负，从末尾读起；基础文档还没建不报错；首行给文件指纹（正文另有正文指纹）；`targets` 一次读几份（逐项报错、合计 40000 字符、没读到的列出来、重复的只给一次）；`plain=true` 不带行号 | `target` 或 `targets`、`offset` `limit` `plain` |
| `search` | 全文搜索，默认 `order=earliest` 按章号升序，查最近变化显式传 `order=latest` 按章号降序且单文件内留末几处（无章号文件仍在后）；按种类与章号区间限定；审核指南（写审隔离）、批注、敏感词表缺省不搜，点名 `kinds=review` / `annotation` / `sensitive` 才搜；缺省每份最多 4 条、一次 40 条（分开说明单文件与全局各省略哪一头），`offset=0` 起逐条翻页拿全，`count=true` 只报每份文件各几次（计数不随方向改变） | `pattern` `kinds` `from` `to` `order` `regex` `count` `offset` `limit` |
| `brief` | 写或重写第 N 章正文前的写前简报，严格只看第 N 章之前（新鲜度、文风指南与全局要求（放不下整份降精简版）、按章切片的相关设定整条与近章一句话、按章切片的角色卡与处境断档（点名与主角先给整卡，只因前几章出场的只给处境一行；只带第 N 章之前的「变化」，暗设只带挂的伏笔收过的，本章计划收的附在叙事线告警，按切片没带的写进「省略」）、全文大纲里整段在第 N 章之前的段（和前 3 章细纲重叠的只给一行）与更早没进大纲的章一行梗概（`recap`）、前 3 章细纲（梗概与关键事件，可降一行）、近期连续性事实、故事时间、叙事线与伏笔、提前登场名单、本章细纲（不带连续性事实）与后 3 章边界；全文大纲落后连续同步 15 章以上时切片头提示一句；「相关对象」只列未完整内联或需补查的），按字数预算公平装箱（按级依次分）、逐档降级/裁剪并写明省略（`maxChars` 缺省 12000、上限缺省 24000，作者可在设置页「写前简报」调，`config.ts` 的 `briefCharsCap` 每次现读；装配走 `core/context/` 的 `brief` 配方，与写正文同一套挑人、设定与暗设口径）；附前 `prevChapters` 章正文（0–3，不传 `sections` 时缺省 1，共享独立预算 20000 字、先保最新一章；`includePrevChapter` 为兼容旧参数）。同一 MCP 会话里文风指南与全局要求整份给过、没改时，接下来最多 2 次只给一行（`BRIEF_STYLE_REUSE`，记在会话小本子上）；作者端预览走 `previewBrief`，永远整份、不记账 | `chapter` `characters` `sections` `includeEvidence` `prevChapters` `includePrevChapter` `maxChars` |
| `check` | 确定性体检：给章号查那一章五项硬伤（停在半句、禁用词、敏感词、提前登场、重演上一章结尾）与字数、同步；不给做全书体检（待同步、节奏、未建卡人物、细纲点名还没有条目的设定、撞名、断档、按章切片的格式问题、旧版本留下的名字副本）；给候选稿查那一版，命中分新增、原有、消除；规则要的原料读不出来说「检查失败」 | `chapter` `target` |
| `impact` | 改一章 / 细纲 / 角色卡 / 设定前看后文波及面（`views/impact.ts`），分「计划细纲（可调整）」与「已写正文（只读核对）」两区 | `target` `after` `limit` |
| `write` | 新建、覆盖、追加一个对象或其中一节，当场校验格式、守单源边界与机器字段，细纲的连续性事实（档案区）写改删一律拒；新建或覆盖一章正文后跑五项硬伤，有命中才在末尾附「体检提示」 | `target` `content` `mode` `title` `volume` |
| `edit` | 精确替换一段文字，可限定在一节内；改不了机器字段与细纲的连续性事实；`edits` 一次改几处，都在同一份原文里定位，一项不对整批不落盘；给了 `baseHash`（文件指纹）就先核对是不是读到的那一版 | `target`、`old` `new` `all` 或 `edits`、`baseHash` |
| `rename` | 给一章（正文与细纲一起）、角色卡、设定（可挪到已有分类）、叙事线改名：名字就是文件名，只改文件名、不碰内容；撞名、名字不能当文件名、文件里还有旧版本的名字副本时拒；改动账记一条「改名」，撤销即改回原名；回执列出全书还写着旧名字的地方（不替换） | `target` `name` |
| `sync` | 同步一章：照正文反向更新那一章细纲（状态变更、连续性事实、设定；计划区原样保留、梗概没明显偏离不动），再认叙事线事件、推故事时间——工程页「同步」背后的同一个函数，**唯一调模型的工具**；agent 自己改好细纲时用 `markSynced` 不调模型标为已同步，连续性事实整节替换用 `facts`、单条新增/替换/撤回用 `factEdits`（与 `facts` 互斥，单独用不顺带确认整章同步，整批先校验再写）；免模型调用支持 `expectedTextHash` / `expectedPlotHash` 并发校验 | `chapter`、`plotUnchanged`、`markSynced`、`facts`、`factEdits`、`expectedTextHash`、`expectedPlotHash` |
| `annotations` | 作者留的批注：`list`（目录：哪几份有、每条一句）`open`（一份文件的全文，批注处插 `<aN>…</aN>` 编号标记，说明与处理要求在末尾）`done`（处理完删掉一条，`id=all` 清空这一份；先存一版、可随 agent 改动撤销）。改正文仍用 `edit`（混进 old / new 的标记由它去掉） | `action` `target` `id` |
| `ledger` | 章节履历（外部工具对一章做过什么：检测、改写、校准）：`append`（往一章的履历末尾记一行，信封由 Novelwarden 填；带 `requestId` 的原样重发不多记，内容不同报冲突）`show`（一章：每一类最新一条、对着的是不是此刻的正文、最近几条原样）`list`（全书一览，按 `kind` / `status` / `changed` / 章号区间筛）。三个动作都报 `auto`：不占生成位、不进对话页、不进改动账（只追加机器记录，第 25 条的例外）；工具整体仍报 `mutating` | `action` `target` `kind` `status` `summary` `data` `run` `textHash` `requestId` `changed` `from` `to` `limit` |
| `candidate` | 章节候选稿：`create`（`copy` 从已有正文开始、`rewrite` 绑定原章给空稿、`new` 写还没有的一章；target 给某一版就从那一版另开）`list`（版本、状态、原稿变没变、最近一次操作）`diff`（与创建时的原稿或同稿另一版比；盲写稿与原稿比缺省只报字数与比例，`showOriginal` 才出原文）`share`（把某一版分享成匿名只读的引用，盲审用 `read(target=引用)` 取稿；带 `shareId` 与 `revoke` 是撤销）`apply`（按核准的版本写回正式章节，两个指纹都要对上；同一版再提交按正文现状判）`discard`（标为放弃，各版本都留着，匿名引用一并撤销）。读、改、交稿、体检用 `read` / `edit` / `write` / `check`，target 写 `candidate:编号@版本`。只有 `apply` 报 `mutating`（第 25 条的例外） | `action` `target` `mode` `title` `volume` `from` `showOriginal` `ttlMinutes` `shareId` `revoke` `status` `baseHash` `expectedTextHash` |

**怎么分**：一个工具的参数就是它的全部用法——每个参数都对这个工具的大多数用法有意义，模型不必记
「哪个动作认哪个参数」。二选一的几组参数（`read` 的 `target` / `targets`、`edit` 的 `old` + `new` / `edits`）由工具自己的 `check` 说清。带动作的是 `annotations`、`ledger` 与 `candidate`：每个动作声明自己认哪几个参数（`uses`）、哪几个必填（`requires`），
给了不认的当场报错（[novel/actions.ts](novel/actions.ts)）。

`sync` 是工程页「同步」背后的同一个函数，**不为外部 agent 另开一条路**。批量同步、重建全文大纲、建卡、设定整合、提炼、
拆书只在工程页做（一次几十次调用，作者看着确认框决定）；角色卡、设定、叙事线定义由 agent 自己写，Novelwarden 管校验与记账
（MCP 领域抽象设计稿，2026-12-12）。

## 与 MCP 的对应

| 这里 | MCP |
|---|---|
| `ToolDef.name` / `description` / `parameters` | `tools/list` 的一条（`inputSchema`） |
| `ToolInvoker.invoke` → `ToolInvocation` | `tools/call` 的请求与结果（`error` → `isError`） |
| `ToolDef.mutating` / `costly` | `destructiveHint` / `readOnlyHint` |
| `ToolIntent` | 没有对应物——让不让调是宿主的事；Novelwarden 这边的代答与改动账在 `controller/mcp.ts` |
