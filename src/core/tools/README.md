# core/tools — 工具层

**「能对这个工程做什么」的那一份清单，与「谁拿着它做事」无关。**

拿着它做事的是**外部 agent**（Claude Code 之类），经 [mcp/](../mcp/README.md) 接进来；本项目自己没有对话循环。

**这一层管「做那件事」，调用方管「什么时候做、怎么记账、花了多少」。**

| 文件 | 职责 |
|---|---|
| [types.ts](types.ts) | ★ 契约。`ToolDef` / `ToolSpec` / `ToolContext` / `ToolResult` / `ToolIntent` / `ToolInvoker` |
| [schema.ts](schema.ts) | 参数 schema 的写法与校验（描述怎么写、为什么必须扁平） |
| [registry.ts](registry.ts) | ★ 一组 `ToolDef` + 一份环境 = 一个能被调用的工具集。执行、兜异常、记日志；`specOf` 给出对外的声明 |
| [novel/](novel/index.ts) | Novelwarden 这套 14 个工具：读三件（`list` / `read` / `search`）、只读查询三件（`brief` / `check` / `impact`）、写两件（`write` / `edit`），以及六个工程动作工具（`actions.ts` 把一张动作表变成一个工具） |

## 谁绑、谁跑

```
mcp/server.ts ──McpBackend──▶ controller/mcp.ts   createNovelTools({project, workspace, sessionId})
（只懂协议）                  （生成锁、代答、改动账）            │
                                   └──────────invoke──────────▶ ToolRegistry ──run──▶ workspace / features
```

`mcp/` 只认 `ToolSpec` 与 `NOVEL_TOOLS`，绑环境、占生成锁、替作者作答与记改动账都在 `controller/mcp.ts`；「这一会话查过哪几章 `brief`、新建正文时要不要附一行软提醒」也在那里，记在 MCP 会话的小本子上（`McpSessionMemo`），判据用工具这边导出的 `briefedChapter` / `chapterCreateTarget`。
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
（AGENTS 第 19 / 25 条）。**哪个工具归哪一档由工具自己说**；动作工具里查询类动作报 `auto`，其余缺省 `mutating`。

### 3. 保护不在这一层

越界、回收站、保护目录、大小上限、同名不覆盖、覆盖前审阅、乐观锁——**八条守卫
全在 `workspace/guard.ts`**。工具体里一行路径检查都没有；哪天要在这里写一段，
说明绕过了网关，停下来重想（AGENTS 第 7 / 25 条）。

## 十四个工具

| 工具 | 动作 / 用法 | 参数 |
|---|---|---|
| `list` / `read` / `search` | 看目录、读文件、全文搜 | 各自的 |
| `brief` | 写或重写第 N 章正文前的写前简报，严格只看第 N 章之前（新鲜度、故事时间、叙事线与伏笔、人物处境与断档、连续性事实、本章设定、提前登场名单），按字数预算裁剪并写明省略 | `chapter` `characters` `sections` `includeEvidence` `maxChars` |
| `check` | 确定性体检：给正文路径查五项硬伤（停在半句、禁用词、敏感词、提前登场、重演上一章结尾）与字数、同步；不给做全书体检（待同步、节奏、未建卡、撞名、断档） | `path` |
| `impact` | 改一章 / 角色卡 / 设定前看后文波及面（`views/impact.ts`），分「计划细纲（可调整）」与「已写正文（只读核对）」两区 | `path` `after` `limit` |
| `write` / `edit` | 写一份文件 / 改一段文字；`write` 新建或覆盖一章正文后跑五项硬伤，有命中才在末尾附「体检提示」 | 各自的 |
| `summary` | 定稿与全文大纲：`finalize`（照正文反向更新那一章的细纲，再认这一章在叙事线上发生了什么、推故事时间）`sync`（没定稿、或定稿后正文又改过的章逐章定稿）`rebuildGlobal`（从定稿过的细纲重建全文大纲） | `path` |
| `characters` | `extract` `create` `createAll` `update` `rebuild` `updateAll` `rebuildAll` `cleanAliases` `mergeDuplicates` | `path` `name` |
| `lore` | 设定名录：`record`（单独记一章 / 补记还没记过的定稿章，只换细纲「设定」一节）`build`（给出现过、还没有条目的建条目）`integrate`（把定稿里的新内容并进条目）。**没有「按目录整理」**：它会搬文件，移动不给外部 agent（第 25 条） | `path` `name` |
| `extract` | `style` `threads`（从 `premise.md` + 各章细纲梗概排出叙事线）`threadsFromText`（从已写正文补记叙事线：定稿过、叙事线还没判的章逐章认事件，一条线都没有时先排线；与工程页「从正文补记」同一个函数，报回实际次数） | — |
| `book` | `import` `derive`（从已写正文补齐档案）`learn`（从参考书学文风写进 `style.md`） | `path` |
| `annotations` | 作者留的批注：`list`（目录：哪几份有、每条一句，缺省只列待处理的）`open`（一份文件的全文，批注处插 `<aN>…</aN>` 编号标记，说明与处理要求在末尾）`reply`（回一句话，这一条变成「等你看」）。改正文仍用 `edit`（混进 old / new 的标记由它去掉）；不给删除批注 | `path` `id` `text` `status` |

**怎么分**：一个工具的参数就是它的全部用法——每个参数都对这个工具的大多数动作有意义，模型不必记
「哪个动作认哪个参数」；工具之间按作者心里的那几块分，与工程页按钮的分组一致。每个动作声明自己认
哪几个参数（`uses`）、哪几个必填（`requires`），给了不认的当场报错（[novel/actions.ts](novel/actions.ts)）。

后六个都是工程页按钮背后的同一个函数，**不为外部 agent 另开一条路**；途中的确认框由调用方替作者答掉，答了什么附在结果末尾。
大多数 feature 报回计划调用次数（`countedBy`），角色卡、设定条目与全文大纲那几个不报，只回一句「交出去了」
（`handed`），次数写在途中那一问里。

### 拆书

`import` 会新建章节文件——与不给的「新建章节文件」不同，建的是作者那本 txt 里的章，切分结果先给作者看，
同名不覆盖。要 `path` 的两个只认工程里的 txt（`features/bookText.ts` 的清单）：章节文件、隐藏目录、
工程外的路径当场报错，不花钱。

## 与 MCP 的对应

| 这里 | MCP |
|---|---|
| `ToolDef.name` / `description` / `parameters` | `tools/list` 的一条（`inputSchema`） |
| `ToolInvoker.invoke` → `ToolInvocation` | `tools/call` 的请求与结果（`error` → `isError`） |
| `ToolDef.mutating` / `costly` | `destructiveHint` / `readOnlyHint` |
| `ToolIntent` | 没有对应物——让不让调是宿主的事；Novelwarden 这边的代答与改动账在 `controller/mcp.ts` |
