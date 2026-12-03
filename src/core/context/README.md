# core/context — 上下文装配

在有限 token 预算内，按「模式配方（`write` / `discuss`）× 详细度级别 × 优先级」把文风、架构、细纲、角色卡、设定、叙事线与故事时间、定稿原文片段、近章正文、会话历史与 `@` 引用装配成模型消息，并如实记录每条的装入、降级与丢弃原因（AGENTS 第 2 条）。

**依赖关系**：依赖 `model/` 与 `llm/`，**不依赖 `features/`**。供 `generation/` 单次流式生成与上下文预览调用。

## 文件

| 文件 | 职责 |
|---|---|
| [builder.ts](builder.ts) | ★ `buildContext()` 主入口：算预算 → 按配方跑层 → 拼 messages 与明细。 |
| [recipes.ts](recipes.ts) | ★ 两套装配配方：`write`（单章正文生成，默认隔离旧稿重写、滚动后瞻 `PLOT_AHEAD = 3`）与 `discuss`（自由讨论）。 |
| [layers/](layers/index.ts) | ★ `LAYERS` 注册表与各层取数（`assembly` / `dialog` / `artifacts` / `background` / `focus` / `render`）及 `resolveFocus`。 |
| [prompts.ts](prompts.ts) | ★ `write` 与 `discuss` 两种模式的系统提示与输出契约（含年代用词与暗设隔离规则）。 |
| [tokenCounter.ts](tokenCounter.ts) | ★ `TokenCounter` 可插拔接口、注册表、`HeuristicTokenCounter` 默认实现与实测校准统计。 |
| [tokenizer.ts](tokenizer.ts) | `estimateTokens` 与按预算截断的 `takeHead` / `takeTail` 门面。 |
| [replay.ts](replay.ts) | 重演检测纯函数：8 字 n-gram 比对上一章结尾与新稿开头，连续覆盖 ≥ 80 字判重演。 |
| [types.ts](types.ts) | `BuildRequest` / `BuiltContext` / `ContextItem` / `LayerId` / `LayerSpec` 类型定义。 |

## 配方总览（`recipes.ts`）

顺序即填充顺序；加粗项为 P0 `force`（永不被挤掉）：

| 模式配方 | 主要装入层 | 明确不带 |
|---|---|---|
| **`write`（单章正文）** | **系统提示、作者要求、`@` 引用（封顶 35%）、文风指南、全局要求、本章细纲、上一章结尾（`continue` 跳过）、后 3 章边界（`PLOT_AHEAD = 3`）、已写末尾（仅 `continue`）**；出场角色卡、架构、前 3 章细纲、叙事线与故事时间、对话历史（P1）；定稿原文片段 `evidence`、全文大纲、设定（P2）；近章正文（P3） | 旧正文底稿（`rewrite` 彻底隔离旧稿）、更早细纲 |
| **`discuss`（自由讨论）** | **系统提示、作者要求、`@` 引用（封顶 35%）**；对话历史、本章细纲、架构、出场角色卡（P1）；全文大纲、设定、叙事线（P2） | 写正文强约束、近章全文 |

- **重写隔离旧稿**：`write` 配方刻意不含 `revision` 层——选择「重写（`rewrite`）」时绝不把写僵的旧正文喂进上下文，只按细纲、设定与上下章衔接全新起草。
- **暗设隔离**：设定条目与角色卡的「暗设（读者还不知道）」在正文生成及正文期 `@` 引用中均剔除并在明细注明（第 2 条），揭开暗设必须写在细纲关键事件里。
- **设定排序与最长匹配**：按 R0（本章细纲点名）→ R1（关键词最长匹配，整条+新事实尾巴）→ R2（近章出现）→ R3（近 `rosterRecent` 章优先的一句话）装配，超限降级或合并上报。
- **叙事线与故事时间（`threads` 层）**：按 `asOf` 截止到目标章前现算，故事时间独立成节排在叙事线前、不占叙事线名额。

## 预算、降级与详细度（`model/contextDetail.ts`）

预算 = `min(contextWindow - maxOutputTokens - 512, maxInputTokens)`。

- **降级顺序**：P0 `force` 永留；`@` 引用单条封顶 35%（头截不丢）；会话历史按详细度封顶、跳过已落盘 `acceptedTo` 轮与旧内置 agent 轮；角色卡降级为身份；近章正文降级为细纲 → 丢弃。
- **四级详细度**（全局设置，不改变调用次数，第 4 条；后 3 章边界、已写末尾、`@` 引用及定稿/整理类任务不分级）：

| 项 | 1 精简 | 2 标准 | **3 详细（缺省）** | 4 完整 |
|---|---|---|---|---|
| 近章全文 / 上一章结尾字数 | 0 / 1000 | 1 / 1500 | 2 / 1500 | 3 / 2000 |
| 定稿原文片段（全取/最多章/字数） | 不带 | 3 / 6 / 3000 | 5 / 12 / 6000 | 8 / 20 / 10000 |
| 近章连续性事实（章 / 字） | 6 / 1500 | 8 / 2000 | 12 / 3000 | 20 / 5000 |
| 叙事线（正文条/字；拆细纲线/伏笔/字） | 3/600；4/6/800 | 4/900；6/10/1200 | 6/1200；8/14/1800 | 8/1800；12/20/2600 |
| 大纲简行 / 前序细纲一览 / 近期活跃窗口 | 30 / 10 / 10 | 50 / 20 / 15 | 100 / 30 / 20 | 不限 / 不限 / 全员 |
| 细纲前后章 / 对话历史封顶 / 角色卡形态 | 1/1 · 15% · 要点 | 2/1 · 20% · 整张 | 3/1 · 30% · 整张 | 5/2 · 40% · 整张 |
| 设定（整条/一句/总字/尾巴行） | 2/10/1500/1 | 4/20/3000/2 | 6/40/5000/3 | 10/80/8000/5 |

## 核心契约与不变量

- **Token 计数纯函数与可替换**：`useTokenCounter` 失败保持原计数器并退回 `HeuristicTokenCounter`；真实 `usage` 校准仅用于日志展示，绝不改估算值，保证明细可复现。
- **不静默截断（第 2 条）**：每条 `ContextItem` 带 `status` 与人类可读 `note`；上一章未定稿或过期时明细明示（D23）；对话页首轮 `built.messages` 原样存进 `ChatTurn.contextMessages` 供复制。
- **按配方读盘与去重**：`resolveFocus` 只读配方需要的磁盘文件；整章正文已装入时自动撤掉该章的结尾片段与 `evidence` 去重。
- **讨论不写盘**：`discuss` 模式只用于构思与问答，系统提示不要求产出可落盘正文，也不触发落盘卡。

各层细节与演进背景见对应 `.ts` 注释及 [docs/design/archive/plans/2026-09-30-blueprint-pipeline-roadmap.md](../../../docs/design/archive/plans/2026-09-30-blueprint-pipeline-roadmap.md)、[2026-10-24-planning-roster-plotlist.md](../../../docs/design/archive/plans/2026-10-24-planning-roster-plotlist.md)、[2026-10-25-context-aging.md](../../../docs/design/archive/plans/2026-10-25-context-aging.md)。
