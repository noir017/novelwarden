# core/context — 上下文装配

在有限预算内，按「模式配方（`write` / `discuss` / `brief`）× 详细度级别 × 优先级」把文风、架构、细纲、角色卡、设定、叙事线与故事时间、定稿原文片段、近章正文、会话历史与 `@` 引用装配成条目，并如实记录每条的装入、降级与丢弃原因（AGENTS 第 2 条）。`write` / `discuss` 再拼成模型消息；`brief`（MCP 写前简报）只产出条目，由 `tools/novel/brief.ts` 渲染。

**依赖关系**：依赖 `model/`、`views/lore` 与 `views/cast`（只读聚合）、`llm/`，**不依赖 `generation/`、`features/`、`tools/`**（`tests/contract/layerBoundary.test.js`）。供 `generation/` 单次流式生成、上下文预览与 MCP `brief` 调用。

## 文件

| 文件 | 职责 |
|---|---|
| [builder.ts](builder.ts) | ★ `buildContext()` 主入口：算预算 → 按配方跑层 → 拼 messages 与明细；`repackContext()` 按另一个预算重排公平装箱的结果。 |
| [recipes.ts](recipes.ts) | ★ 三套装配配方：`write`（单章正文生成，默认隔离旧稿重写、滚动后瞻 `PLOT_AHEAD = 3`）、`discuss`（自由讨论）与 `brief`（写前简报，固定第 3 档、按字数公平装箱）。 |
| [pack.ts](pack.ts) | ★ 公平装箱：按级依次分（0 级先整块扣，再 1 级、2 级，给低一级留最多三成保底）、同级块间按台阶 max-min 平分、单块上限、块内先全员最精简再要紧条目升整张与两趟升级、零头补给。纯函数。 |
| [layers/](layers/index.ts) | ★ `LAYERS` 注册表与各层取数（`assembly` / `dialog` / `artifacts` / `background` / `brief` / `focus` / `render`）及 `resolveFocus`。 |
| [layers/select.ts](layers/select.ts) | ★ 各配方共用的挑选口径：挑人与 `brief` 人物主次、此刻处境与断档、设定分档与 R1 扫描源、一层连带与词法检索兜底、提前登场名单、一次装配共用的取数。 |
| [layers/brief.ts](layers/brief.ts) | `brief` 那一份的候选（按块渲染的正文）与只进 `brief` 的 `onstage` / `facts` / `threadAlerts` 层、前文正文独立预算槽。 |
| [layers/recap.ts](layers/recap.ts) | ★ 远景 `globalSummary`（分段全文大纲只带区间整段在第 N 章之前的段，和前几章细纲窗口重叠的只给一行）与中景 `recap`（更早没进全文大纲的章一章一行梗概，不调模型）。 |
| [prompts.ts](prompts.ts) | ★ `write` 与 `discuss` 两种模式的系统提示与输出契约（含年代用词与暗设隔离规则）。 |
| [tokenCounter.ts](tokenCounter.ts) | ★ `TokenCounter` 可插拔接口、注册表、`HeuristicTokenCounter` 默认实现与估算、实测差多少的那句日志。 |
| [tokenizer.ts](tokenizer.ts) | `estimateTokens` 与按预算截断的 `takeHead` / `takeTail` 门面。 |
| [replay.ts](replay.ts) | 重演检测纯函数：8 字 n-gram 比对上一章结尾与新稿开头，连续覆盖 ≥ 80 字判重演。 |
| [types.ts](types.ts) | `ContextMode` / `isProseMode` / `BuildRequest` / `BuiltContext` / `ContextItem` / `LayerId` / `LayerSpec` / `Recipe` 类型定义。 |

## 配方总览（`recipes.ts`）

`write` / `discuss` 顺序即填充顺序，加粗项为 P0 `force`（永不被挤掉）；`brief` 顺序即预算优先级：

| 模式配方 | 主要装入层 | 明确不带 |
|---|---|---|
| **`write`（单章正文）** | **系统提示、作者要求、`@` 引用（封顶 35%）、文风指南、全局要求、本章细纲（不带连续性事实）、上一章结尾（`continue` 跳过）、后 3 章边界（`PLOT_AHEAD = 3`）、已写末尾（仅 `continue`）**；出场角色卡、架构、前 3 章细纲、故事时间、叙事线、对话历史（P1）；定稿原文片段 `evidence`、全文大纲（只含 N 之前的段）、前情梗概、设定（P2）；近章正文（P3） | 旧正文底稿（`rewrite` 彻底隔离旧稿）、`facts` / `threadAlerts` / `onstage` |
| **`discuss`（自由讨论）** | **系统提示、作者要求、`@` 引用（封顶 35%）**；对话历史、本章细纲（照带连续性事实）、架构、出场角色卡（P1）；全文大纲、前情梗概、设定、故事时间、叙事线（P2） | 写正文强约束、近章全文 |
| **`brief`（写前简报）** | 本章细纲（不带连续性事实）、禁止提前登场 `onstage`（0 级先扣）；故事时间、叙事线告警 `threadAlerts` 与叙事线、后 3 章边界、文风指南、全局要求（1 级，放不下整份降精简版：各节标题加首句）；相关人物（点名与主角 → 本章计划出场 → 只因前几章出场的只给处境一行）、相关设定、前 3 章细纲、近期连续性事实 `facts`（含「更早·相关」、早期事实后面接的后续「后来」、原句失效的「待核」、没有事实的章「缺口」，与别的块同出时封顶 40%）、前情梗概与全文大纲（各封顶 20%）（2 级）；前文正文（独立预算 20000 字） | 系统提示与消息、对话历史、`@` 引用、架构、定稿原文片段 |

- **写审隔离**：审核指南 `review.md`（只给审核 agent）不在任何一套配方里，装配器与 `brief` 一个字都不读它（[tests/contract/reviewIsolation.test.js](../../../tests/contract/reviewIsolation.test.js)）。
- **重写隔离旧稿**：`write` 配方刻意不含 `revision` 层——选择「重写（`rewrite`）」时绝不把写僵的旧正文喂进上下文，只按细纲、设定与上下章衔接全新起草；正文阶段的本章细纲也不带「连续性事实」（同步时从旧稿摘的原句），近章正文放不下退化成细纲时同样不带。
- **细纲分视图去重**：前几章细纲只给梗概与关键事件（人物处境由角色层现算），放不下降成一行梗概；正文全文（或退化成的整份细纲）已经带上的章只留一行梗概（`scratch.plotPrev`）。`brief` 本章细纲「设定」一节里已有条目的只列名字（条目连同本章说明在「相关设定」），还没有条目的照列。
- **近—中—远剧情回顾**：近景是前几章细纲与前文正文；中景 `recap` 是早于前几章细纲窗口、又没被带上的全文大纲段覆盖的章，一章一行梗概（读细纲现拼，按详细度最多 10/15/20/40 章）；远景 `globalSummary` 是分段全文大纲（`model/globalSummary.ts`）里区间整段在第 N 章之前的段，跨过 N 的段与覆盖不早于 N 的旧版不带、写进明细，中景把它们里 N 之前的章补上；和前几章细纲窗口重叠的段只给一行、写进明细，中景补上它们里窗口之前的章（中景补不全时照旧整段带；`discuss` 没有窗口不受影响）。
- **按章切片**（`model/slice.ts`，`select.ts` 的 `sliceOf`）：正文阶段（`isProseMode`：`write`、`brief`、正文期 `@` 引用）角色卡与设定条目只带第 N 章之前的「变化」（应用进底稿），底稿里写着第 N 章及之后章号的行不带，暗设只带条首挂的伏笔在 N 之前收过的（当明面，「已揭开的暗设」），其余剔除；本章计划收的伏笔，挂着它的暗设真相接在 `brief` 叙事线告警、`write` 那条线的一行（第 27 条）；`baseThrough ≥ N` 时提醒底稿可能含后文；按切片没带的写进明细与「省略」（第 2 条）。`discuss` 不切：变化原样列，暗设逐条标揭开没有。连带召回、词法检索、R1 扫角色卡都只看切过的明面。
- **挑人与设定一套口径**（`layers/select.ts`）：点名的 → 本章细纲计划出场 → 这一轮要求提到的 → 前几份细纲出场（没同步的标计划）→ 主角；此刻处境同步过的优先、未同步计划另写，附断档与底稿提醒（`baseThrough`）。设定按常驻 → R0 本章细纲点名 → R1 关键词最长匹配（扫要求、本章细纲、出场角色卡明面、上一章正文末尾 1500 字、续写尾巴）→ R2 近章出现装配，超限降级或合并上报。`brief` 在 R2 之后再补两档一句话：R0/R1 条目明面里提到的别的条目（一层连带，常驻不当源）、字面没提到但与本章细纲 BM25 相关的前 3 条（`model/lexSearch.ts`），都写进「省略」；暗设不参与连带与检索。
- **故事时间独立成层**（`storyTime`）：按 `asOf` 截止到目标章前现算，消息里单独成节排在叙事线前、不占叙事线名额；`brief` 第 1 章或之前没记时间时补出历法与起点。
- **旧事实不单独摆着**（`brief` 的 `facts` 层）：早期事实后面接上之后各章「状态变更」里讲同一件事的至多两句，写在同一条里、一起进出，没查到也照实说；每条事实都回正文核原句，找不到的标待核。
- **事实块两头都留**（`brief`）：装箱先后（`ContextItem.packOrder`）是相关的早期事实与近 3 章的一条隔一条，预算再紧先保 6 条（`LayerBlock.least`）；显示仍按近 → 远 → 更早·相关。
- **`brief` 固定档位**：配方定死第 3 档与固定单项（设定、叙事线不按条数封顶，事实近 3 章全列、更早 10 章按角色筛，其余按本章细纲加出场人名 BM25 补前 5 条标「更早·相关」），不随作者界面上的详细度变；前文正文章数（`fullTextChapters`）与事实附原文（`factsEvidence`）走调用方的单项覆盖，`sections` 一对一映射到 `onlyLayers`（其余层照常取数、条目记 `excluded`、不占预算）。

## 预算、降级与详细度（`model/contextDetail.ts`）

预算 = `min(contextWindow - maxOutputTokens - 512, maxInputTokens)`。

- **`brief` 按字数计**（请求给 `charBudget`）：确定、不随 token 计数器变；层只交候选（`offer`，几档形态），装完由 `pack.ts` 统一分，`repackContext` 可按别的预算重排；独立预算槽（`LayerSpec.ownBudget`）不占主预算，先保最新一章、超了从最早那章开头略并写进 note。
- **降级顺序**：P0 `force` 永留；`@` 引用单条封顶 35%（头截不丢）；会话历史按详细度封顶、跳过已落盘 `acceptedTo` 轮与旧内置 agent 轮；角色卡降级为身份；近章正文降级为细纲 → 丢弃。
- **四级详细度**（全局设置，不改变调用次数，第 4 条；后 3 章边界、已写末尾、`@` 引用及定稿/整理类任务不分级）：

| 项 | 1 精简 | 2 标准 | **3 详细（缺省）** | 4 完整 |
|---|---|---|---|---|
| 近章全文 / 上一章结尾字数 | 0 / 1000 | 1 / 1500 | 2 / 1500 | 3 / 2000 |
| 定稿原文片段（全取/最多章/字数） | 不带 | 3 / 6 / 3000 | 5 / 12 / 6000 | 8 / 20 / 10000 |
| 近章连续性事实（章 / 字） | 6 / 1500 | 8 / 2000 | 12 / 3000 | 20 / 5000 |
| 叙事线（正文条/字；拆细纲线/伏笔/字） | 3/600；4/6/800 | 4/900；6/10/1200 | 6/1200；8/14/1800 | 8/1800；12/20/2600 |
| 大纲简行 / 前序细纲一览 / 近期活跃窗口 | 30 / 10 / 10 | 50 / 20 / 15 | 100 / 30 / 20 | 不限 / 不限 / 全员 |
| 前情梗概（中景）章数 | 10 | 15 | 20 | 40 |
| 细纲前后章 / 对话历史封顶 / 角色卡形态 | 1/1 · 15% · 要点 | 2/1 · 20% · 整张 | 3/1 · 30% · 整张 | 5/2 · 40% · 整张 |
| 设定（整条/一句/总字/尾巴行） | 2/10/1500/1 | 4/20/3000/2 | 6/40/5000/3 | 10/80/8000/5 |

## 核心契约与不变量

- **Token 计数纯函数与可替换**：`useTokenCounter` 失败保持原计数器并退回 `HeuristicTokenCounter`；真实 `usage` 只进日志，绝不改估算值，保证明细可复现。
- **不静默截断（第 2 条）**：每条 `ContextItem` 带 `status` 与人类可读 `note`；上一章未定稿或过期时明细明示（D23）；对话页首轮 `built.messages` 原样存进 `ChatTurn.contextMessages` 供复制。
- **按配方读盘与去重**：`resolveFocus` 只读配方需要的磁盘文件；整章正文已装入时自动撤掉该章的结尾片段与 `evidence` 去重。
- **讨论不写盘**：`discuss` 模式只用于构思与问答，系统提示不要求产出可落盘正文，也不触发落盘卡。
- **`brief` 不拼消息**：`messages` 是空数组，渲染（切片头、各块、「相关对象」与「省略」）在 `tools/novel/brief.ts`；同一 MCP 会话不重发文风指南与全局要求也在那里做（装配照旧交全部候选，省掉的两层在重排前记为 `excluded`）。

各层细节与演进背景见对应 `.ts` 注释及 [docs/design/specs/2026-12-15-brief-context-unification-design.md](../../../docs/design/specs/2026-12-15-brief-context-unification-design.md)、 [docs/design/archive/plans/2026-09-30-blueprint-pipeline-roadmap.md](../../../docs/design/archive/plans/2026-09-30-blueprint-pipeline-roadmap.md)、[2026-10-24-planning-roster-plotlist.md](../../../docs/design/archive/plans/2026-10-24-planning-roster-plotlist.md)、[2026-10-25-context-aging.md](../../../docs/design/archive/plans/2026-10-25-context-aging.md)。
