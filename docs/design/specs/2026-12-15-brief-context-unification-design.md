# Brief 与 Context 装配器统一设计（两期定案）

> 状态：已完成（一期、二期均于 2026-12-15 落地）
> 涉及模块：`src/core/model/`、`src/core/generation/chapterCheck.ts`、`src/core/context/`、`src/core/tools/novel/brief.ts`、`src/core/mcp/instructions.ts`

## 1. 背景与痛点

Novelwarden 原有两套并行的写前上下文装配逻辑：

- **内置装配器**（`src/core/context/`）：服务对话页单章生成（`write`）与自由讨论（`discuss`），已具备优先级预算、暗设自动剔除、R2 近章设定粘性、`loreTail` 水位后新事实尾巴、角色卡/设定/正文多态降级，以及 `manuscriptFull` 与 `prevTail`/`evidence` 自动去重退预算（已允许依赖 `src/core/views/lore.ts`）。
- **MCP `brief` 工具**（`src/core/tools/novel/brief.ts`）：服务外部主力 Agent，具备防剧透时间切片、新鲜度告警、禁止提前登场、叙事线断线/逾期/埋收置顶，但另起炉灶写了字符级 `waterFill` 与各块渲染。

这套分裂带来四个痛点：

1. **既重又不完整，强迫二次并发 `read`**：旧 `brief` 默认附前 2 章正文与全书 `loreIndex`，却未内联文风指南、全局要求、本章细纲 `plot:N`、后 3 章边界、常驻/点名设定正文与出场角色卡明面，外部 Agent 调完仍必走第二轮并发 `read`，且直接 `read` 角色卡/设定容易把「暗设」带入写正文上下文。
2. **前文记忆断层**：只有前文正文与近 3/13 章连续性事实硬切，缺少前几章细纲梗概（`plotPrev`）和伏笔种子的章号定位。
3. **设定召回短板与预算浪费**：旧 `brief` 缺少 R2（近章定稿设定粘性）、`loreTail` 与上一章正文末尾扫描；同时 `loreIndexBlock` 每章重复吐出剩余全书设定索引，消耗预算。
4. **重复维护与逻辑漂移**：`notYetFor` 放在 `generation/chapterCheck.ts`，`context/layers/dialog.ts` 的兜底逻辑与其不一致；两套挑人、挑设定、预算裁剪各自演进。

## 2. 两期拆分策略

- **一期（产品面落地 + 测试基线）**：先在 `brief.ts` 与 `model/manuscriptCheck.ts` 落地全部面向外部 Agent 的行为变更、文档更新与验收基线测试，让外部 Agent 立即享受「一次 `brief` 直接动笔」，并把新行为钉进 `tests/integration/tools/queryTools.test.js` 作为二期重构的回归基线。
- **二期（装配核统一）**：在测试基线护航下，将 `brief` 收编为 `src/core/context/` 的第三套配方（`mode: 'brief'`），`tools/novel/brief.ts` 瘦身为薄适配层 + Markdown 渲染器，消除两套并行装配代码。

## 3. 设计原则与红线

- **单向依赖边界**：`core/context/` 只能依赖 `model/`、`views/lore`（既有合法依赖）与 `llm/`，**禁止 import `generation/`、`features/`、`tools/`**（由 `tests/contract/layerBoundary.test.js` 守着）。
- **零额外 LLM 开销（第 4 条）**：`brief` 全程纯确定性、只读、不写盘。
- **不静默截断（第 2 条）**：一切降级与丢弃必须在 `## 省略` 说明省略了什么与如何补查。
- **暗设隔离（第 27 条）**：写正文与 `brief` 共享同一暗设剥离口径，角色卡与设定正文零字泄暗设。
- **同一会话不重发文风指南与全局要求**（2026-12-16 起，取代原「一章一个会话」的建议）：同一 MCP 会话里这两块整份发过、内容没变时，接下来最多 2 次不传 `sections` 的 `brief` 换成切片头里的一行，再下一次照旧整份；首次、改过、显式 `sections=style`、没有会话（REST、CLI、作者端预览）都整份发。记账只在内存里的会话小本子上。

## 4. 一期定案（已完成）

一期已完成以下 12 项交付，并在 `tests/integration/tools/queryTools.test.js` 建立完整验收基线：

1. **下沉 `notYetFor`**：纯函数 `notYetFor` 移入 `src/core/model/manuscriptCheck.ts`（零 I/O，浏览器安全，兼容 `media/` 打包），`src/core/generation/chapterCheck.ts` 改为 re-export；`src/core/context/layers/dialog.ts` 兜底分支切换为 `notYetFor`（`builder.ts` 在 `mode === 'write' && !request.notYet` 时加载角色卡供兜底使用，补齐原兜底未检查角色卡别名与 `PLOT_AHEAD` 窗口的短板）。
2. **默认内联四项**：`brief` 复用 `layers/render.ts` 与 `layers/artifacts.ts`（导出 `renderPlotAheadLines`），默认内联 `## 文风指南`（`style.md`）、`## 全局要求`（`config.md#全局要求`）、`## 本章细纲`（`plot:N` 全文）与 `## 后续章节预告`（后 `PLOT_AHEAD = 3` 章关键事件边界）；内联 Markdown 的标题整体下移两级（`#`→`###`、`##`→`####`……）避免撞级、保住层级，在剥暗设之后做。
3. **`cast` 升级**：角色卡经 `renderCharacter(card, false/true, false)` 剥除暗设，支持三档降级（整张 → 要点 → 处境一行），保留处境来源章、未同步 `newerPlan`、断档与卡片水位剧透提醒，零字输出 `暗设`。
4. **`lore` 升级**：`alwaysInclude` / R0 点名 / R1 关键词命中输出明面整条（含 `loreTail`，剥除暗设），预算紧时降级为一句话；新增 R2（最近 2 份已同步且有「设定」一节的细纲里出现过的条目，一句话；与 `write` 的 `castSummaries` 同口径）；R1 扫描源新增上一章正文末尾 1500 字；删除 `loreIndexBlock`（全书设定索引）。
5. **新增 `plotPrev`**：内联前 3 章细纲梗概/关键事件/状态变更（复用 `renderPlotBrief`），标明 `计划` / `已同步` / `同步后改过`。
6. **`threads` 补种子章号**：本章计划 `收` 的伏笔附带种子所在章号，便于回读远期章节。
7. **`prevChapters` 默认值调整**：不传 `sections` 时默认从 `2` 收紧为 `1`（范围仍为 `0–3`），保持 20,000 字独立预算不占 `maxChars`。
8. **注意力输出顺序**：切片头 → 文风指南 / 全局要求 / 相关设定 / 相关人物 → 前几章细纲 / 近期连续性事实 / 前文正文 → 故事时间 / 叙事线与伏笔 / 禁止提前登场 / 本章细纲 / 后续章节预告 → 相关对象 → 省略。
9. **瘦身 `## 相关对象`**：已完整内联的对象不再重复列出；仅列被降级/丢弃/未内联的对象、细纲点名但未建条目的设定、`thread:名` 全文与远期伏笔种子所在章。
10. **硬守 `maxChars` 上限**（不含独立预算的前文正文）：所有新增块参与预算分配与多档降级，`## 省略` 写明降级/丢弃原因与补查方式。审核修复后的规则：本章细纲、禁止提前登场按优先级先扣预算，其余块再平分；「相关对象」与「省略」的留位逐轮加大、不设轮数上限，每轮至少多留一条条目的长度；逐条写的「省略」写不下（块全丢还超，或挤掉了本章细纲 / 禁止提前登场）时压成一行——列全没放全的块名、补查按块写 `sections=`、越界提示与「按设计没列」各自单独一行——并按压紧后的长度重排、回填空出的预算；出循环再兜一道必不超的检查。
11. **文档与 CLI 技能同步**：更新 `src/core/mcp/instructions.ts`、`src/core/tools/README.md`、`docs/guide/project-and-writing.md`，并重新生成 `skills/novelwarden-cli/`；明确写入「不建议同一会话连写多章，建议一章一个会话」。
12. **测试基线**：更新并扩充 `tests/integration/tools/queryTools.test.js`，覆盖内联四项、暗设隔离、多档降级、上一章末尾 R1 与 R2 召回、瘦身相关对象、输出顺序、`sections` 过滤、防剧透切片与硬预算上限。

## 5. 二期定案：装配核统一（已完成）

二期目标：将 `brief` 正式收编为 `src/core/context/` 的第三套配方（`ContextMode = ChatMode | 'brief'`），`src/core/tools/novel/brief.ts` 瘦身为参数校验 + 新鲜度头 + `renderBrief()` 薄适配层（约 250–350 行），同时保持一期 `tests/integration/tools/queryTools.test.js` 全部基线断言 100% 通过。

二期实施必须严格落实以下 12 项规格（a–l）：

### (a) 写正文阶段谓词替代 `mode === 'write'`

- 在 `src/core/context/` 中引入语义谓词（例如 `isProseMode(mode: ContextMode): boolean`，对 `'write'` 与 `'brief'` 返回 `true`，对 `'discuss'` 返回 `false`），统一替换各层中分散的 `mode === 'write'` 暗设剥离判断（`characters`、`lore` 及 `render.ts` 相关分支）。
- 保证 `write` 与 `brief` 永不泄暗设，`discuss` 照常可看暗设。

### (b) 通用化 `LayerSpec.cap`、角色卡两趟装箱与前文独立预算机制

- **`LayerSpec.cap` 通用化**：为配方层声明增加可选单层占比上限（如 `share` 或 `cap`），仅在存在其他层同出时生效（单层过滤时不封顶），统一承载 `facts` 层 40% 封顶等规则，而非在层实现里硬编码 `brief` 特判。
- **角色卡两趟装箱**：`characters` 层在预算紧张时先用精简档（要点/处境）按优先级保住所有应出场人物，再按剩余预算两趟从精简向完整升级，避免第一位长卡吃光预算导致后排人物整张被丢。
- **`manuscriptFull` 通用独立预算机制**：在 `builder.ts` / `LayerSpec` 中提供通用的「独立预算槽（不占主预算）」能力（供 `brief` 的 `prevChapters` 20,000 字独立预算使用；`write` 仍走主预算），支持先保最新一章、超限从最早章开头略写并记录 `status`/`note`。

### (c) `brief` 固定档位，不受作者 `contextDetail` 影响

- `brief` 面向外部 Agent，必须使用固定不变的档位预设，**不受作者在界面配置的 `contextDetail`（精简/标准/详尽）波动**。
- 通过 `contextOverrides`（而非在 `BuildRequest` 堆砌一堆 `brief` 专用字段）覆盖具体数字：`prevChapters` → `fullTextChapters`、连续性事实近 3 章全列 + 更早 10 章按角色筛 → `facts` 层自己的 limits 项（见 (k)，不借用 `evidence` 的 `evidenceRecent` / `evidenceChapters`）。保持 `BuildRequest` 精简通用。

### (d) 拆分独立 `storyTime` 层与 1 对 1 `sections` 映射

- 将故事时间从 `threads` 层拆分为独立的 `storyTime` 层（`LayerId` 新增 `'storyTime'`），`write` 与 `brief` 均复用该层（第 1 章或无时间记录时补出历法与起点）。
- `brief` 的 `sections` 参数与 `onlyLayers` 建立清晰映射：
  - `style` → `['style', 'guidance']`
  - `lore` → `['lore']`
  - `cast` → `['characters', 'onstage']`
  - `prev` → `['plotPrev']`
  - `facts` → `['facts']`（见 (k)）
  - `time` → `['storyTime']`
  - `threads` → `['threadAlerts', 'threads']`（见 (l)）
  - `plot` → `['plotSelf', 'plotAhead']`
- 传 `sections` 时默认 `prevChapters = 0`（除非显式传入 `prevChapters` 或 `includePrevChapter=true`）。

### (e) 新增 `onstage` 层（禁止提前登场）

- 在 `src/core/context/layers/` 新增 `onstage` 层，调用 `src/core/model/manuscriptCheck.ts` 的 `notYetFor`。
- `brief` 配方中 `onstage` 默认全书向后看（不限 `PLOT_AHEAD`）；`write` 配方保持现有 `request.notYet` 行为（传入 `notYet` 时直接用，未传时由 `dialog.ts` 兜底 `PLOT_AHEAD`），不破坏既有对话提示词与测试。

### (f) 统一挑人逻辑与设定 R1 扫描源（并列出 `write` 预期变化）

- **统一挑人**：`characters` 层统一采用 `brief` 的挑人口径（`extraCharacters` + 本章细纲计划出场 + 前 2 章出场 + 主角），合并断档标注（`gap`）、未同步计划处境（`newerPlan`）与卡片水位剧透提醒（`updatedThrough >= no`）。
- **统一设定 R1 扫描源**：`lore` 层 R1 关键词扫描源统一为：`ask`（仅 `write`/`discuss`）+ 本章细纲全文 + 「本章细纲计划出场 + `characters` 点名」的角色卡明面（剥暗设；**不含**前 2 章出场与主角，与一期 `rankBriefLore` 一致）+ **上一章正文末尾 1500 字** + 续写尾巴（仅 `write` 续写）。
- **`write` 预期行为变化（二期实施时需在测试与汇报中明确核对）**：
  1. 跨章连续场景下，上一章末尾 1500 字里出现的设定关键词会在 `write` 中自动召回（此前未扫上一章末尾）。
  2. `write` 的角色卡区会新增断档提示、未同步计划处境与卡片水位剧透提醒，并补齐前 2 章出场与主角兜底。
  3. 故事时间拆为独立 `storyTime` 层后，`BuiltContext.items` 中故事时间与叙事线分列两条（对发给模型的最终文本语义等价，单测如断言 `items` 列表需同步更新）。

### (g) `brief` 采用确定性字符预算并跳过 `assembleMessages()`

- `brief` 的 `maxChars`（默认 12,000，上限 24,000）必须走**确定性字符长度计费**，不依赖可变的 token 计数估算器，确保预算上限严格可预测、不超 `maxChars`。
- `brief` 配方里 `plotSelf`、`onstage` 优先级最高（先扣预算），其余层再分；与一期审核修复后的行为一致。
- `builder.ts` 在 `request.mode === 'brief'` 时跳过 `assembleMessages()`（返回 `messages: []`），只产出 `items`、`used`、`budget`、`detail`。

### (h) 从 `BuiltContext.items` 自动生成 `## 省略` 与 `## 相关对象`

- `renderBrief()` 根据 `BuiltContext.items` 的 `status`（`included` / `degraded` / `dropped`）、`note` 与对象元信息自动汇总：
  - `## 省略`：列出所有降级、丢弃、独立预算截断与设计裁剪说明（第 2 条）。
  - `## 相关对象`：自动过滤掉 `status === 'included'` 且未降级的对象，仅保留降级/丢弃/未内联对象、未建条目设定、`thread:名` 全文与远期伏笔种子章。
- 逐条写的 `## 省略` 写不下时压成一行的规则（见一期第 10 项）照旧，由基线测试守着。

### (i) 依赖边界红线

- `src/core/context/**` **严禁** import `src/core/generation/**`、`src/core/features/**`、`src/core/tools/**`。
- 允许依赖 `src/core/model/**`、`src/core/views/lore.ts`、`src/core/llm/**`（与既有 `tests/contract/layerBoundary.test.js` 一致）。

### (j) 二期需同步更新的文档

二期完成装配核统一后，必须同步更新：
- `src/core/context/README.md`（从「两套装配配方」更新为「三套装配配方：`write` / `discuss` / `brief`」，补全 `storyTime` / `onstage` / `facts` / `threadAlerts` 层与独立预算说明）
- `src/core/tools/README.md`（说明 `brief` 已收编为 `core/context/` 配方薄适配层）
- `AGENTS.md` 模块地图的 `src/core/context/` 一行（更新为三套装配配方）

### (k) 连续性事实另立 `facts` 层，不并进 `evidence`

- 两者口径不同：`evidence` 是原文片段、按有正文的章计数、跳过没同步的章、按字数封顶；`brief` 的事实是陈述、`includeEvidence` 时才附原文、按章号近 3 章全列 + 更早 10 章按角色筛、与别的层同出时占预算 40%。
- `facts` 是通用层（`LayerId` 新增 `'facts'`）：`brief` 配方用它，`write` 配方不用（照旧用 `evidence`）；`sections` 的 `facts` 映射到 `facts` 层。

### (l) 叙事线告警另立 `threadAlerts` 层

- 断线、逾期、伏笔逾期、本章计划埋/收（收附种子原句与种子章号）是给规划方看的，进 `threadAlerts` 层（`LayerId` 新增 `'threadAlerts'`），**不进 `write`**：单次出稿的模型看到断线 / 逾期容易硬塞细纲没写的线。
- `brief` 配方带 `threadAlerts` + `threads`，`write` 配方不变；`sections` 的 `threads` 映射到这两层。

### 落地说明（与上面写法不一致处）

- **(b) 两趟装箱只在公平装箱里**：块内先全员最精简、再升级是 `pack.ts` 公平装箱的一部分（`brief`）；`write` 仍逐层扣、逐张试整张再降要点，预算宽松时两者结果一样，只有挤的时候不同——按「write 只变 (f) 写明的」没动它。
- **(b) `LayerSpec.cap`**：公平装箱时由装箱统一管（只在别的块同出时生效）；逐层扣的配方仍由层自己用（`@` 引用单条封顶、对话历史整层封顶），语义不变。
- **(c) 固定档位**：配方上写 `detail: 3` 与固定单项（`Recipe.limits`），调用方的 `contextOverrides` 叠在上面；`brief.ts` 经 `briefConfig()` 只传 `fullTextChapters` 与 `factsEvidence`。连续性事实的单项叫 `factsAll` / `factsByCast` / `factsEvidence`（已有的 `factsChapters` / `factsChars` 是另一个用途）。
- **(d) 历法与起点只在 `brief` 补**：`write` 的故事时间语义不变（没有时间线就不出）。
- **(f) `write` 的角色卡**：仍是卡上「此刻处境」一节，内容换成同一个口径（标「已同步 / 未同步计划」、另写更晚的未同步计划、断档 > 0 时写上次出场、水位不早于本章时提醒），不照搬 `brief` 那一行的格式；没有卡的人仍不造条目。
- **(h) `brief.ts` 601 行**：比估的 250–350 行多，多在 `renderBrief` 的留位重排、压成一行与必不超兜底（一期审核修复的那套规则，照搬未改）。
- **(i) 依赖**：`context/` 另依赖 `views/cast`（出场索引、处境原料，`views/lore` 本来就经它）；契约测试守的是不 import `generation/`、`features/`、`tools/`。

## 6. 验收标准

- 一期验收：`npm run typecheck`、`node scripts/gen-cli-skill.js --check`、全量 `npm test` 全部通过；`tests/integration/tools/queryTools.test.js` 覆盖一期全部 12 项要点。
- 二期验收：`tests/integration/tools/queryTools.test.js` 基线零回退；`tests/integration/context/` 新增 `mode: 'brief'`、`storyTime`、`onstage`、`facts`、`threadAlerts`（且 `write` 不带）、字符预算、两趟装箱与上一章末尾 R1 召回测试；`tests/contract/layerBoundary.test.js` 与全量 `npm test` 全部通过。
