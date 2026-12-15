# Brief 与 Context 装配器统一设计

> 状态：待审核（2026-12-15）
> 涉及模块：`src/core/model/`、`src/core/context/`、`src/core/tools/novel/brief.ts`、`src/core/generation/chapterCheck.ts`

## 1. 背景与痛点

当前 Novelwarden 存在两套并行的写前上下文装配逻辑：

- **内置装配器**（`src/core/context/`）：服务对话页单章生成（`write`）与自由讨论（`discuss`），已具备优先级预算、暗设自动剔除、R2 近章设定粘性、`loreTail` 水位后新事实尾巴、角色卡/设定/正文多态降级，以及 `manuscriptFull` 与 `prevTail`/`evidence` 自动去重退预算。
- **MCP `brief` 工具**（`src/core/tools/novel/brief.ts`，947 行）：服务外部主力 Agent，具备防剧透时间切片、新鲜度告警、禁止提前登场、叙事线断线/逾期/埋收置顶，但另起炉灶写了字符级 `waterFill` 均分裁剪与各块渲染。

这套分裂导致了四个实际痛点：

1. **既重又不完整，强迫二次并发 `read`**：`brief` 默认塞入最多 20,000 字的前 2 章正文与占预算 25% 的全书 `loreIndex`，却未内联写本章最必需的材料（文风指南、全局要求、本章细纲 `plot:N`、后 3 章边界、常驻/点名设定正文、出场角色要点）。外部 Agent 调完 `brief` 仍必走第二轮并发 `read`，且直接 `read` 角色卡/设定会把「暗设」带进写正文上下文。
2. **前文记忆断层**：只有前 2 章全文 + 近 3/13 章连续性事实硬切，缺少近几章细纲梗概（`plotPrev`）和跨章伏笔种子的精准定位。
3. **设定召回短板与预算浪费**：`brief` 未接入内置装配器已有的 R2（近章出现过的设定）与 `loreTail`，也未扫描上一章正文末尾，跨章连续场景易丢设定；同时 `loreIndexBlock` 每章重复吐出剩余设定索引，白烧预算。
4. **预算裁剪与注意力位置不佳**：`waterFill` 均分丢行没有多态降级（正文→细纲、整张→要点、整条→一句）；强约束（禁止提前登场、伏笔红线）夹在简报中段，后面压着大段前文，离生成位过远。

## 2. 设计原则与约束对齐

- **单一装配核**：正向收编——把 `brief` 融合为 `core/context/` 的第三套配方，而不是把 `background.ts` 塞进 `tools/`（避免 `generation/` 反向依赖 `tools/`）。
- **零额外 LLM 开销（第 4 条）**：`brief` 保持 100% 纯确定性、只读、不写盘。
- **不静默截断（第 2 条）**：所有降级与丢弃继续由 `ContextItem.status` / `note` 统一记录，`brief` 的 `## 省略` 直接由此生成，不再维护两套省略文案。
- **暗设隔离（第 27 条）**：`brief` 与 `write` 共用同一套暗设剔除口径，内联的角色卡与设定正文不泄暗设。
- **单向依赖红线**：`core/context/` 仅依赖 `model/` 与 `llm/`，不依赖 `generation/`、`features/`、`tools/`。因此将纯函数 `notYetFor` 从 `generation/chapterCheck.ts` 下沉到 `model/manuscriptCheck.ts`（旧处保留 re-export 兼容）。
- **无特判堆砌**：所有新增能力（`onstage` 层、上一章末尾扫设定、伏笔断线/逾期告警、按需层过滤与点名）都做成 `core/context/` 的通用机制，内置 `write` 与 MCP `brief` 同步受益。

## 3. 目标架构

src/core/model/manuscriptCheck.ts   ← 下沉纯函数 notYetFor（原 generation/chapterCheck.ts re-export）
        │
        ▼
src/core/context/                   ← 唯一上下文装配核
  ├── types.ts                      ← 新增 ContextMode = ChatMode | 'brief'；BuildRequest 增通用可选参数
  ├── recipes.ts                    ← 新增 MODE_RECIPES.brief（复用 write 核心层 + onstage）
  ├── layers/
  │   ├── background.ts             ← 复用并增强 characters / lore / threads / evidence / manuscriptFull / prevTail
  │   ├── artifacts.ts              ← 复用 style / guidance / plotSelf / plotPrev / plotAhead
  │   └── onstage.ts（或放 background.ts）← 新增 onstage 层（禁止提前登场）
  └── builder.ts                    ← buildContext() 支持 ContextMode，返回 BuiltContext
        │
        ├──▶ assembleMessages()     ← write / discuss → ChatMessage[]（内置流式生成）
        └──▶ tools/novel/brief.ts   ← 薄适配层：参数校验 → buildContext(mode='brief') → renderBrief() Markdown

`tools/novel/brief.ts` 预计从 947 行瘦身至 ~250–300 行，只保留：

1. MCP 工具定义与入参校验（完全兼容旧参数）。
2. 新鲜度与切片告警头（`headLines`，依赖 `buildPipelineIndex`）。
3. `renderBrief()`：按注意力顺序渲染 `BuiltContext.items`，并基于 `items` 的状态自动生成 `## 相关对象`（仅列未内联或被降级/截断项）与 `## 省略`。

## 4. `brief` 配方与各层设计

### 4.1 配方定义（`MODE_RECIPES.brief`）

按优先级从高到低填充预算；加粗为 `force: true`（永不被挤掉）：

| 优先级 | 层（`LayerId`） | 默认行为与降级路径 | 相对旧 `brief.ts` 的变化 |
| --- | --- | --- | --- |
| **P0** | **`style`** | 内联文风指南（`style.md`） | 新增默认内联，省去外部 Agent 单独 `read style` |
| **P0** | **`guidance`** | 内联小说配置中的「全局要求」 | 新增默认内联 |
| **P0** | **`plotSelf`** | 内联本章细纲 `plot:N` | 新增默认内联，省去必读 `plot:N` |
| **P0** | **`plotAhead`** | 内联后 `PLOT_AHEAD = 3` 章关键事件边界 | 新增默认内联，省去并发 `read plot:N+1..N+3` |
| **P0** | **`onstage`** | 禁止提前登场名单（`notYetFor`，全书无上限向后看） | 抽为通用层，内置 `write` 也可复用 |
| **P0** | **`prevTail`** | 上一章结尾原文（默认 1500 字）；若 `manuscriptFull` 装入上一章全文则自动撤掉并退回预算 | 与 `manuscriptFull` 自动去重，不再重复占用 |
| **P1** | **`threads`** | 故事时间 + 断线/逾期/本章计划埋收置顶（收伏笔带种子文案与种子所在章号）+ 进行中叙事线 | 合并旧 `brief.ts` 的告警置顶与 `background.ts` 的预算条数控制 |
| **P1** | **`characters`** | 挑人：`extraCharacters` + 本章计划出场 + 前 2 章出场 + 主角；剥暗设 + 处境（注明来源章与是否同步）+ 断档 + 水位剧透提醒；**整张 → 要点 → 丢弃** | 从“只给 120 字处境”升级为“带剥暗设角色卡 + 处境 + 断档”，放不下自动降级为要点 |
| **P1** | **`plotPrev`** | 前 3 章细纲梗概（标明计划/已同步/同步后改过） | 新增中距离前情脉络，配合 `prevChapters` 收紧为 1 |
| **P2** | **`lore`** | 常驻底盘（`alwaysInclude`）→ R0 细纲点名 → R1 关键词命中（扫 `plot:N` + 出场角色卡明面 + **上一章正文末尾**）→ R2 前几章出现过的设定；整条含 `loreTail` 且剥暗设；**整条 → 一句话 → 丢弃** | 补齐 R2 粘性、上一章末尾扫描与 `loreTail`；**移除默认全书 `loreIndexBlock`** |
| **P2** | **`evidence`** | 近 3 章连续性事实全列 + 更早 10 章仅列涉及本章角色；`includeEvidence=false`（默认）出紧凑事实列表，`true` 时 `locateEvidence` 回正文取原文；与 `manuscriptFull` 同章自动去重退预算 | 统一到 `evidence` 层，避免前文已附全文的章再重复列事实原文 |
| **P3** | **`manuscriptFull`** | 前 `prevChapters` 章有字的正文（**默认 1 章**，支持 `0–3`）；放不下自动降级为该章细纲，再放不下丢弃 | 默认从 2 章收紧为 1 章；放不下优雅降级而非硬截断 |

**明确不带入 `brief`**：`system`、`ask`、`attachments`、`history`、`chapterSoFar`、`globalSummary`、`settingForProse`（`premise` 与 `config` 其余字段变动极少，由外部 Agent 按需 `read`）。

### 4.2 对 `core/context/` 现有层的最小增量改造

1. **`types.ts`**：
   - 新增 `export type ContextMode = ChatMode | 'brief';`（不改动 `ChatMode`，零影响前端与会话状态）。
   - `ItemKind` 增加 `'onstage'`；`LayerId` 增加 `'onstage'`。
   - `BuildRequest` 增加通用可选字段：
     - `budgetTokens?: number`（显式覆盖 `config.contextWindow` 计算出的预算）
     - `onlyLayers?: readonly LayerId[]`（仅运行指定层，用于 `brief` 的 `sections` 过滤）
     - `extraCharacters?: readonly string[]`（额外点名角色）
     - `prevChapters?: number`（覆盖 `limits.fullTextChapters`）
     - `includeEvidencePassages?: boolean`（`evidence` 层是否回正文取原文段落；`write` 默认 `true`，`brief` 默认 `false` 只出紧凑事实列表）
     - `notYetAhead?: number`（`onstage` 层向后看几章；`write` 传 `PLOT_AHEAD`，`brief` 传 `Infinity`）
2. **`layers/background.ts`**：
   - `lore` 层：R1 关键词扫描源增加「上一章正文末尾（前 1500 字）」，补齐跨章连续场景的设定召回；`brief` 与 `write` 同时受益。
   - `characters` 层：合入 `extraCharacters` 点名、断档标注（`CastMember.gap`）、未同步计划处境提示（`newerPlan`）及卡片水位剧透提醒（`updatedThrough >= no`）。
   - `threads` 层：合入 `brief.ts` 的断线/逾期/本章计划埋收置顶告警，并在「收」伏笔时附带种子所在章号（方便 Agent 按需回读远期章节）；第 1 章或无时间线时补出历法与故事起点提示。
   - `evidence` 层：支持 `includeEvidencePassages === false` 时输出紧凑事实行（不读历史正文原文，节省 IO 与 token），仍保留与 `manuscriptFull` 的去重退预算逻辑。
   - 新增 `onstage` 层：调用 `model/manuscriptCheck.ts` 的 `notYetFor`，产出 `kind: 'onstage'` 条目。
3. **`builder.ts`**：
   - 当 `request.mode === 'brief'` 时跳过 `assembleMessages()`（返回空 `messages: []`，只产出 `items`、`usedTokens`、`budget`、`detail`），避免无意义的对话消息拼接。

## 5. `brief` 渲染顺序与注意力布局

`renderBrief()` 将 `BuiltContext.items` 按**静态底盘置顶 → 前情居中 → 强约束与本章任务置底**的顺序输出 Markdown，兼顾外部 Agent 的前缀稳定性与近因注意力：

# 第 N 章写前简报（只看第 N 章之前，防剧透）
目标 / 细纲状态 / 正文状态 / 上一章新鲜度告警 / 跳号与孤儿细纲告警

## 文风指南                 ← 静态底盘（置顶）
## 全局要求
## 相关设定                 ← 常驻/R0/R1 整条（含 loreTail，无暗设）+ 降级/R2 一句话
## 相关人物                 ← 出场角色卡（无暗设，含处境与断档；预算紧时自动降级为要点）

## 前几章细纲               ← 前情脉络（中段）
## 近期连续性事实           ← includeEvidence=true 时为定稿原文片段
## 前文正文                 ← 默认前 1 章全文（放不下时退化为「上一章结尾原文」）

## 故事时间                 ← 强约束与本章任务（置底，贴近生成位）
## 叙事线与伏笔             ← 断线/逾期/本章埋收置顶 + 进行中主支线
## 禁止提前登场
## 本章细纲                 ← plot:N 全文
## 后续章节预告（边界）      ← plot:N+1..N+3 关键事件

## 相关对象（按需补查）      ← 仅列：未内联对象、被降级为要点/一句的对象、被丢弃的对象
## 省略                     ← 从 BuiltContext.items 的 dropped/degraded 自动汇总 + 设计裁剪说明

**`## 相关对象` 的瘦身规则**：

- 已完整内联进简报的 `plot:N`、前文正文、整张角色卡、整条设定**不再重复列出**；
- 仅列出以下三类需要 Agent 按需并发 `read` 的对象：
  1. 被降级为要点/一句话、或因预算被 `dropped` 的角色卡、设定、前文正文；
  2. 本章细纲点名但尚未建条目的设定 / 涉及的 `thread:名` 完整时间线；
  3. 细纲中提及、但未被默认带入的远期伏笔种子所在章（如 `chapter:3`）。

## 6. 参数兼容与预算策略

### 6.1 MCP 入参 100% 向后兼容

| 参数 | 默认值 | 映射行为 |
| --- | --- | --- |
| `chapter` | 必填（≥ 1） | `target: { kind: 'chapter', ... }` + `targetNo: no` |
| `characters` | 空 | 拆分为 `extraCharacters` |
| `sections` | 空（全给） | 映射为 `onlyLayers` 白名单：`time`→`threads`(仅时间)、`threads`→`threads`、`cast`→`characters,onstage`、`facts`→`evidence`、`lore`→`lore`；另支持新增可选键 `style`、`plot`、`prev`；传了 `sections` 时不附 `style`/`guidance`/`plotSelf`/`plotAhead`/`manuscriptFull` |
| `includeEvidence` | `false` | 映射为 `includeEvidencePassages` |
| `prevChapters` | 不传 `sections` 时默认 **`1`**（原 `2`）；传 `sections` 时默认 `0`；范围 `0–3` | 映射为 `prevChapters`（覆盖 `fullTextChapters`） |
| `includePrevChapter` | 兼容旧参数 | `false` → `0`；`true` 且未传 `prevChapters` → `1` |
| `maxChars` | 默认 `12000`，范围 `1000–24000` | 换算为结构化简报的 token 预算（按中文字符估算 `estimateTokens`）；当 `prevChapters > 0` 时，额外为 `manuscriptFull` 预留独立预算上限（默认单章 8,000 字 / 多章共享 18,000 字对应的 token），确保 P3 前文正文不挤占 P0–P2 核心设定，也不因 12,000 字总上限把唯一一章前文直接挤没 |

### 6.2 长度与性能预期

- **典型长篇第 30 章（默认参数 `prevChapters=1, maxChars=12000`）**：
  - 结构化部分（文风 + 全局要求 + 本章细纲 + 后 3 章边界 + 出场角色卡 + 相关设定正文 + 叙事线/时间/禁止提前登场 + 前 3 章梗概 + 近期事实）：约 6,000–10,000 字；
  - 上一章全文：约 3,000–5,000 字；
  - 总计约 **10,000–15,000 字**（比旧版「12,000 字简报 + 20,000 字前 2 章 + 第二轮并发 `read` 5–10 个文件」总吞吐量明显更低，且外部 Agent 绝大多数情况下 **1 次工具调用即可直接动笔**）。

## 7. 文件改动清单与验证计划

### 预计改动文件

1. `src/core/model/manuscriptCheck.ts`：移入纯函数 `notYetFor`。
2. `src/core/generation/chapterCheck.ts`：改为从 `model/manuscriptCheck.ts` re-export `notYetFor`。
3. `src/core/context/types.ts`：新增 `ContextMode`、`onstage` 层/类别、`BuildRequest` 通用可选字段。
4. `src/core/context/recipes.ts`：新增 `MODE_RECIPES.brief`；在 `write` 中可选接入 `onstage` 或保持原行为（本次保持 `write` 现有 `notYet` 提示词行为不变，仅让 `brief` 使用 `onstage` 层，避免无谓改动现有对话测试）。
5. `src/core/context/layers/background.ts` & `layers/index.ts` & `layers/focus.ts`：补齐 `lore` 扫上一章末尾、`characters` 点名/断档/水位提示、`threads` 断线/逾期/埋收置顶与种子章号、`evidence` 紧凑模式、`onstage` 层。
6. `src/core/context/builder.ts`：支持 `ContextMode`、显式 `budgetTokens`、`onlyLayers`、`prevChapters` 覆盖；`brief` 模式跳过 `assembleMessages`。
7. `src/core/tools/novel/brief.ts`：重构为薄适配层 + `renderBrief()` 渲染器，移除重复的挑人、挑设定、挑线、截前文与 `waterFill` 逻辑。
8. `src/core/mcp/instructions.ts`、`src/core/tools/README.md`、`src/core/context/README.md`、`docs/design/README.md`：同步更新工具说明与文档索引。

### 验证计划

- 更新并补充单元测试与集成测试：
  - `tests/integration/tools/queryTools.test.js`（覆盖 `brief` 默认内联 `style`/`guidance`/`plotSelf`/`plotAhead`、暗设隔离、`prevChapters` 默认 1、降级与 `## 省略`、`## 相关对象` 去重、`sections` 过滤、防剧透时间切片）
  - `tests/integration/context/builder.test.js` & `lore.test.js`（覆盖 `mode: 'brief'`、上一章末尾关键词命中、`onlyLayers` 与多态降级）
  - `tests/contract/`（确保架构分层与工具文案契约全部通过）
- 执行 `npm run typecheck` 与全量 `npm test`，必须零错误通过。
