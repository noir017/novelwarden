# Todo 35 离线取证：讨论页连续多轮对话的稳定前缀与输入 Token 评估

- 评估日期：2026-12-27
- 对应待办：`todo` #35（仅离线取证，未调用付费模型，未修改 `src/core/context/builder.ts` 消息顺序）
- 可复跑离线对照与结果记录模板（D1 补齐）：[scripts/eval-discuss-prefix-cache.js](../../../scripts/eval-discuss-prefix-cache.js)、[2026-12-31-discuss-prefix-cache-experiment.md](2026-12-31-discuss-prefix-cache-experiment.md)
- 核对基线源码：
  - `src/core/context/builder.ts:201-307`（`assembleMessages`）
  - `src/core/context/recipes.ts:80-95`（`MODE_RECIPES.discuss`）
  - `src/core/context/layers/dialog.ts:153-252`（`history` 滑窗与 `historyCap`）
  - `src/core/context/layers/select.ts:52-102, 310-335`（`pickCast` / `rankedLoreOf` 对 `request.ask` 的动态扫描）
  - `src/core/llm/provider.ts:4-7`、`src/core/llm/openaiProvider.ts:256-289, 319-325`、`src/core/llm/anthropicProvider.ts:81-100, 137-143, 318-351`

## 一、源码事实核查

1. **消息顺序与大块上下文位置**：`builder.ts:211-306` 拼装顺序为 `[system, ...history, user(全部上下文节 + ask + outputContract)]`。连续讨论中，第 1 轮 `messages[1]` 是「大块上下文 + 第 1 轮问题」，第 2 轮起 `messages[1]` 变成纯历史 `user(ask_1)`，大块上下文被推到最后一条 `user` 消息尾部，始终无法进入跨轮共享前缀。
2. **`discuss` 配方实际内容**：`recipes.ts:80-95` 中 `discuss` 配方实际包含 `system / ask / attachments / history / plotSelf / settingForProse / characters / globalSummary / recap / lore / storyTime / threads`，**不含** `style`（文风指南）与 `guidance`（全局要求）（这两层仅在 `write` / `brief` 中；`write` 共用 `assembleMessages`）。
3. **动态挑选导致的隐性前缀漂移**：`select.ts:86`（`pickCast`）与 `select.ts:326`（`rankedLoreOf`）会扫描当前轮 `request.ask`。若仅把整个上下文块机械挪到 `history` 前，作者在后续轮次提及新角色或新设定词时，会中途插入新角色卡/设定条目，直接打断上下文前缀。
4. **服务商缓存协议与用量可观测性现状**：
   - `openaiProvider.ts` 走 `/responses`（`system` → `instructions`，其余 → `input[]`），OpenAI 侧默认具备自动前缀缓存（阈值 ≥ 1024 token，128 token 步进），但 `readResponsesEvent` 目前未读取 `usage.input_tokens_details.cached_tokens`。
   - `anthropicProvider.ts` 走 `/v1/messages`，请求体**未发送** `cache_control` 断点，且 `AnthropicUsage` 未读取 `cache_read_input_tokens` / `cache_creation_input_tokens`。
   - `TokenUsage`（`provider.ts:4-7`）仅含 `inputTokens` / `outputTokens`，尚无缓存读写字段。

## 二、可复现样本与离线评估方法

### 合成样本（不触碰真实书与私有数据）

- **样本 A（仓库内置夹具 `sample-novel/`，只读）**：目标为第 4 章 `.novelwarden/summaries/004-空匣.md`，`contextWindow = 128000`、`maxOutputTokens = 4096`、`contextDetail = 3`（默认）。
  - **A1（6 轮稳定实体）**：6 轮围绕第 4 章节奏、对白、悬念与篇幅的连续讨论，不引入细纲外新角色/设定词。首轮各层估算 token：`system=308, ask=22, plot=581, setting=485, character=2084, globalSummary=575, lore=598`。
  - **A2（6 轮动态提及实体）**：同 A1，但第 3 轮 `ask` 提及未在第 4 章出场的角色「李叔」，第 5 轮 `ask` 提及设定「过所」「名册」。
- **样本 B（临时目录合成 30 章中长篇《云州记事》，跑完即删）**：含 `config.md`、`premise.md`、2 段 `global.md`（覆盖第 1–25 章）、30 章已同步细纲与正文（第 26–30 章进 `recap`）、8 张角色卡、16 条设定（2 常驻 + 3 R0 + 4 R2 + 7 休眠待 R1 触发）、叙事线、故事时间及第 31 章计划细纲。首轮各层估算 token：`system=308, ask=26, plot=354, setting=122, character=115, globalSummary=1076, recap=363, lore=2295`。
  - **B1（6 轮稳定实体，128k 窗口）**：围绕第 31 章密会与试探的 6 轮讨论。
  - **B2（6 轮动态提及实体，128k 窗口）**：同 B1，第 3 轮提及「沈先生」「冷门旧案10」，第 5 轮提及「赵铁柱」「冷门旧案11」「冷门旧案12」。
  - **B3（紧预算 12k 触发历史滑窗挤出，8 轮）**：`contextWindow = 12000`、`maxOutputTokens = 2048`（预算 `9440`，`historyCap = 30% = 2832`），较长问答在第 5 轮起触发 `history` 淘汰最早轮次（`dropHist = 1, 2, 4, 6`）。

### 评估方法

通过 `tests/helpers/load.js` 直接加载源码 `buildContext`、`estimateTokens`（`HeuristicTokenCounter`）、`toResponsesInput` 与 `toAnthropicMessages`，对每轮 `k` 与上一轮 `k-1` 计算：

1. **总输入 token**：按 `estimateTokens` 汇总序列化后的全部消息段。
2. **稳定前缀 token**：分别计算消息边界级最长公共前缀（`msgLcp`）与字符级最长公共前缀（`charLcp`）。
3. **离线缓存估算口径**：
   - OpenAI Responses 离线估算：若 `charLcp >= 1024`，取 `floor(charLcp / 128) * 128`，否则为 `0`。
   - Anthropic Messages 现状：因未发 `cache_control`，恒为 `0`；另给「若在稳定前缀末尾加 `cache_control` 且 `msgLcp >= 1024`」的离线理论上限。
4. **对照方案（纯离线模拟，不改源码）**：
   - `baseline`：现行 `builder.ts` 输出。
   - `naive`：把全部大块上下文整块前置进 `system`（排在 `history` 之前），未拆分动态项。
   - `split`：将目标级静态上下文前置进 `system`，把本轮 `ask` 动态触发的角色/设定与 `@` 引用留在末条 `user`。

## 三、三类证据分开报告

### 1. 离线估算（已测，基于合成数据与 `HeuristicTokenCounter`）

下表统计各场景 T2–TN（可复用缓存轮次）的累计输入 token、稳定前缀与离线缓存估算占比：

| 场景 | 方案 | 全程总输入 (tok) | T2–TN 输入 (tok) | 消息边界稳定前缀 | 字符级稳定前缀 | OpenAI 离线缓存估算 | Anthropic 现状 / 若加断点估算 |
|---|---|---:|---:|---:|---:|---:|---:|
| A1 `sample-novel` 6 轮稳定 | `baseline` | 30,766 | 25,983 | 2,915 (11.2%) | 2,915 (11.2%) | 0 (0.0%) | 0 (0.0%) / 0 (0.0%) |
| A1 `sample-novel` 6 轮稳定 | `naive` | 30,766 | 25,983 | 24,880 (95.8%) | 24,880 (95.8%) | 24,320 (93.6%) | 0 (0.0%) / 24,880 (95.8%) |
| A1 `sample-novel` 6 轮稳定 | `split`（注 1） | 30,796 | 26,008 | 21,820 (83.9%) | 21,820 (83.9%) | 21,504 (82.7%) | 0 (0.0%) / 21,820 (83.9%) |
| A2 `sample-novel` 6 轮动态 | `baseline` | 31,002 | 26,219 | 2,941 (11.2%) | 2,941 (11.2%) | 0 (0.0%) | 0 (0.0%) / 0 (0.0%) |
| A2 `sample-novel` 6 轮动态 | `naive` | 31,002 | 26,219 | 14,516 (55.4%) | 21,552 (82.2%) | 21,120 (80.6%) | 0 (0.0%) / 14,516 (55.4%) |
| A2 `sample-novel` 6 轮动态 | `split` | 31,030 | 26,242 | 21,846 (83.2%) | 21,846 (83.2%) | 21,504 (81.9%) | 0 (0.0%) / 21,846 (83.2%) |
| B1 合成 30 章 6 轮稳定 | `baseline` | 31,327 | 26,465 | 2,970 (11.2%) | 2,970 (11.2%) | 0 (0.0%) | 0 (0.0%) / 0 (0.0%) |
| B1 合成 30 章 6 轮稳定 | `naive` / `split` | 31,331 | 26,468 | 25,310 (95.6%) | 25,310 (95.6%) | 24,960 (94.3%) | 0 (0.0%) / 25,310 (95.6%) |
| B2 合成 30 章 6 轮动态 | `baseline` | 32,323 | 27,461 | 2,994 (10.9%) | 2,994 (10.9%) | 0 (0.0%) | 0 (0.0%) / 0 (0.0%) |
| B2 合成 30 章 6 轮动态 | `naive` | 32,326 | 27,463 | 4,776 (17.4%) | 12,944 (47.1%) | 12,416 (45.2%) | 0 (0.0%) / 4,776 (17.4%) |
| B2 合成 30 章 6 轮动态 | `split` | 32,431 | 27,568 | 25,334 (91.9%) | 25,334 (91.9%) | 24,960 (90.5%) | 0 (0.0%) / 25,334 (91.9%) |
| B3 合成 30 章 8 轮滑窗挤出 | `baseline` | 56,100 | 51,092 | 5,144 (10.1%) | 5,148 (10.1%) | 2,944 (5.8%) | 0 (0.0%) / 3,088 (6.0%) |
| B3 合成 30 章 8 轮滑窗挤出 | `naive` / `split` | 56,108 | 51,099 | 36,420 (71.3%) | 36,424 (71.3%) | 36,096 (70.6%) | 0 (0.0%) / 35,904 (70.3%) |

- 注 1：离线模拟脚本按 `ContextItem.note` 粗分动态设定时，将 `sample-novel` 中由细纲/前文触发的 R1 设定也归入了动态段；若在正式实现中按 `select.ts:326` 的 `where === '这一轮的要求'` 精确区分，A1/A2 的 `split` 稳定前缀还可进一步贴近 `95%` 上限。
- **离线结论**：
  1. `baseline` 在常规 6 轮讨论（A1/A2/B1/B2）中，逐轮稳定前缀仅 `308 → 884 tok`（占 T2–T6 输入约 `11%`），因低于 1024 token 阈值，OpenAI 离线估算缓存命中率为 **0.0%**；即便在 B3 长历史场景下，T3–T4 刚跨过 1024 token，T5 触发 `history` 滑窗淘汰后前缀立刻跌回 `308–652 tok`，全段离线估算仅 **5.8%**。
  2. 静态上下文前置可把 T2–T6 离线可缓存比例提升至 **82%–94%**（滑窗挤出场景 B3 仍保底 **70.6%**），但**必须拆分 `ask` 动态触发项**——否则在 B2 动态提及场景下，机械前置（`naive`）的消息级稳定前缀会从 `95.6%` 暴跌至 `17.4%`（OpenAI 字符级估算跌至 `45.2%`）。

### 2. 实际缓存命中（未验证）

- **当前状态**：无实测数据（本次遵守约束未调用任何付费模型）。
- **前置缺口**：
  1. `TokenUsage`、`openaiProvider.ts`、`anthropicProvider.ts` 尚未解析和记录服务商返回的真实缓存命中字段；
  2. `anthropicProvider.ts` 未发送 `cache_control`，现行代码对 Anthropic 实测命中必然为 0。

### 3. 回答质量证据（未验证）

- **当前状态**：无实测对比数据（未调用付费模型，未改装配顺序）。
- **待验证风险**：将大块设定/角色/细纲前置到 `system` 或对话前部后，多轮讨论进入第 5–8 轮时，模型对设定约束、角色语气边界以及「不擅自输出整章成稿」的遵循度是否出现近因衰减或退化。

## 四、下一步待确认方案

因补齐「实际缓存命中」与「回答质量」证据需要修改可观测性代码并调用付费模型，且调整装配顺序前需实测依据，建议按以下三步推进，待确认后再执行：

1. **补齐缓存可观测性（不改消息顺序，零费用）**：扩展 `TokenUsage` 增加可选 `cachedInputTokens` / `cacheCreationInputTokens`，在 `openaiProvider.ts` 与 `anthropicProvider.ts` 解析上游缓存用量并在日志中展示；该步不改变任何发送给模型的消息内容与顺序。
2. **小额度付费 A/B 实测（需确认预算与目标模型）**：使用上述合成样本（B1 稳定 6 轮 + B2 动态 6 轮，约 6–7 万输入 token/组），分别在 1 个 OpenAI Responses 模型与 1 个 Anthropic Messages 模型上对比「现行 `baseline`」与「实验分支 `split`（Anthropic 带 `cache_control: { type: 'ephemeral' }`）」，记录真实 `cached_tokens` / `cache_read_input_tokens`、首字延迟与盲评回答质量。
3. **依据实测决策**：若实测缓存收益明确且回答质量无退化，再正式调整 `builder.ts` 装配顺序（仅对 `discuss` 或按模式评估）并补齐单元/集成回归测试。
