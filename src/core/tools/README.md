# core/tools — 工具层

**「能对这个工程做什么」的那一份清单，与「谁拿着它做事」无关。**

拿着它做事的是**外部 agent**（Claude Code 之类），经 [mcp/](../mcp/README.md) 接进来；本项目自己没有对话循环。

**这一层管「做那件事」，调用方管「什么时候做、怎么记账、花了多少」。**

| 文件 | 职责 |
|---|---|
| [types.ts](types.ts) | ★ 契约。`ToolDef` / `ToolSpec` / `ToolContext` / `ToolResult` / `ToolIntent` / `ToolInvoker` |
| [schema.ts](schema.ts) | 参数 schema 的写法与校验（描述怎么写、为什么必须扁平） |
| [registry.ts](registry.ts) | ★ 一组 `ToolDef` + 一份环境 = 一个能被调用的工具集。执行、兜异常、记日志；`specOf` 给出对外的声明 |
| [novel/](novel/index.ts) | Novelwarden 这套：读三件、`generate`、`write` / `edit`，以及六个工程动作工具（`actions.ts` 把一张动作表变成一个工具） |

## 谁绑、谁跑

```
mcp/server.ts ──McpBackend──▶ controller/mcp.ts   createNovelTools({project, workspace, drafts, sessionId})
（只懂协议）                  （生成锁、代答、改动账）            │
                                   └──────────invoke──────────▶ ToolRegistry ──run──▶ workspace / generation / features
```

`mcp/` 只认 `ToolSpec` 与 `NOVEL_TOOLS`，绑环境、占生成锁、替作者作答与记改动账都在 `controller/mcp.ts`。
反过来，**`tools/` 一行都不 import `mcp/` 与 `controller/`**。由
[tests/contract/layerBoundary.test.js](../../../tests/contract/layerBoundary.test.js) 守着。

## 三个约定

### 1. 工具报数，调用方记账

工具**不知道上限是多少**，它只会说「我调了 2 次模型」：

```ts
ctx.usage.record(1);   // 发请求之前就记——请求发出去钱就花了，抛异常也一样
```

账记在哪、要不要设上限是调用方的事（MCP 那条路只记日志：外部 agent 的花销由它自己的宿主管，
`generate` 内部那次调用的次数在落盘卡片上照报）。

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

**唯一的例外是 `skills install`**：它写的是工程外的我的技能库（`~/.novelwarden/skills/`），没有网关可走。
所以路径不由 agent 给（固定落在 `<技能库>/<frontmatter 的 name>/SKILL.md`，名字过 `isSkillName`），
只装检查过、重新下载核对过 hash 的那一份；装好由技能库报一笔（`noteExternal`），撤销那一步就是卸掉它。见 [skills/README.md](../skills/README.md)。

## 十四个工具

| 工具 | 动作 / 用法 | 参数 |
|---|---|---|
| `list` / `read` / `search` | 看目录、读文件、全文搜 | 各自的 |
| `generate` | 为一份产物调一次创作模型；产出直接落盘（撤销得了） | `target` `capability` `ask` `targetWords` `writeMode` |
| `write` / `edit` | 写一份文件 / 改一段文字 | 各自的 |
| `pipeline` | `completeSettings` `batchPlots` `batchManuscripts` `newPlot` | `from` `to` `mode` `review` |
| `summary` | 定稿与全文大纲：`finalize`（照正文反向更新那一章的细纲，再更新角色状态、认这一章在叙事线上发生了什么：事件、当前进度、新长出来的线）`sync`（没定稿、或定稿后正文又改过的章逐章定稿：细纲、角色状态、叙事线）`rebuildGlobal`（从定稿过的细纲重建全文大纲） | `path` |
| `characters` | `extract` `create` `createAll` `update` `rebuild` `updateAll` `rebuildAll` `cleanAliases` `mergeDuplicates` `reviewState` | `path` `name` |
| `lore` | 设定名录：`record`（单独记一章 / 补记还没记过的定稿章，只换细纲「设定」一节）`build`（给出现过、还没有条目的建条目）`integrate`（把定稿里的新内容并进条目）。**没有「按目录整理」**：它会搬文件，移动不给外部 agent（第 25 条） | `path` `name` |
| `extract` | `style` `threads`（从情节大纲排出叙事线，与工程页「叙事线」页签的「从大纲排出」同一个函数）`threadsFromText`（从已写正文补记叙事线：定稿过、叙事线还没判的章逐章认事件，一条线都没有时先排线；与工程页「从正文补记」同一个函数，报回实际次数） | — |
| `book` | `import` `derive` `learn` | `path` |
| `skills` | `list` `inspect` `install` `bind` | `url` `id` `stage` |
| `annotations` | 作者留的批注：`list`（目录：哪几份有、每条一句，缺省只列待处理的）`open`（一份文件的全文，批注处插 `<aN>…</aN>` 编号标记，说明与处理要求在末尾）`reply`（回一句话，这一条变成「等你看」）。改正文仍用 `edit`（混进 old / new 的标记由它去掉）；不给删除批注 | `path` `id` `text` `status` |

**怎么分**：一个工具的参数就是它的全部用法——每个参数都对这个工具的大多数动作有意义，模型不必记
「哪个动作认哪个参数」；工具之间按作者心里的那几块分，与工程页按钮的分组一致。每个动作声明自己认
哪几个参数（`uses`）、哪几个必填（`requires`），给了不认的当场报错（[novel/actions.ts](novel/actions.ts)）。

后七个都是工程页按钮背后的同一个函数，**不为外部 agent 另开一条路**；途中的确认框由调用方替作者答掉，答了什么附在结果末尾。
大多数 feature 报回计划调用次数（`countedBy`），角色卡、设定条目与全文大纲那几个不报，只回一句「交出去了」
（`handed`），次数写在途中那一问里。

### `generate` 的写法

正文层这一章已经有字时，`writeMode` 说清是接着写（`continue`，落盘追加在末尾）还是整章重写（`rewrite`，
缺省；落盘覆盖、先逐行对比）。修稿只从审稿报告卡进来，这里不给；审稿由作者自己在对话页发起。

`target` 给一条设定条目的路径（`.novelwarden/lore/` 下的 `.md`）就是**展开那一条**（完善设定，2026-10-19）：
`kindOfPath` 直接给出单条设定目标，不用特判；走「故事架构」档（与设定清单同一档），写 1 次、转写模型照抄成 JSON 1 次，
转写不合格重转一次（`LORE_EXPAND_CALLS`）。设定目录本身仍是整批设定清单；角色目录本身（`.novelwarden/characters`）同理是角色图谱——这两个目录只在 `generate` 里认（`settingDirPath`），网关的种类表照旧把它们当 `other`。还没定的问题只上作者的落盘卡片，不回给 agent。

`settle` 一律不给：落定细纲、落定设定（完善设定二期，设定目录上的 `settle`）要沉淀的都是作者刚才的讨论，agent
那边的历史永远是空的，喂空历史只会凭空编一份「结论」。报错指路对话页的 `/落定细纲`、`/落定设定`；描述里架构那一层
不列 `settle`，「这一层可用」也不列 `settle` / `review`。

### 拆书

`import` 会新建章节文件——与不给的「新建章节文件」不同，建的是作者那本 txt 里的章，切分结果先给作者看，
同名不覆盖。要 `path` 的两个只认工程里的 txt（`features/bookText.ts` 的清单）：章节文件、隐藏目录、
工程外的路径当场报错，不花钱。

### 写作技能

移植自 AI-Novel-Writer 的三个工具（`inspect_writing_skill` / `install_writing_skill` / `bind_writing_skill`），
合成一个 `skills`——四件事共用 `url` / `id` / `stage`。多了一个 `list`：上游的模型在工具列表里就看得见
内置技能，这里得有个地方查 id。

| action | gate | 做什么 |
|---|---|---|
| `list` | `auto` | 内置 / 我的技能库 / 本工程的技能，一份一行，外加本工程每个阶段绑了哪份 |
| `inspect` | `auto` | 下载来看，不安装、不写文件。回话里说清「元数据来自不受信任的第三方文档」 |
| `install` | `mutating` | 装检查过的那一份。工具条上写明是哪一份、说明、正文开头 200 字；撤销就是卸掉 |
| `bind` | `mutating` | 绑到本工程的某个阶段。改的是往后每一次生成的提示词；`skills.json` 改之前存一版，撤销得了 |

## 与 MCP 的对应

| 这里 | MCP |
|---|---|
| `ToolDef.name` / `description` / `parameters` | `tools/list` 的一条（`inputSchema`） |
| `ToolInvoker.invoke` → `ToolInvocation` | `tools/call` 的请求与结果（`error` → `isError`） |
| `ToolDef.mutating` / `costly` | `destructiveHint` / `readOnlyHint` |
| `ToolIntent` | 没有对应物——让不让调是宿主的事；Novelwarden 这边的代答与改动账在 `controller/mcp.ts` |
