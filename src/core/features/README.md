# core/features — 功能编排

面向用户动作的编排层：组合数据层（`model/`）、装配器（`context/`）、模型层（`llm/`）与写盘网关（`workspace/`），通过回调与 `Host` 窄接口交互，**零 `vscode` 依赖**。被 `vscode/extension.ts` 与 `core/controller/` 共用。

单步创作编排已抽至 [../generation/](../generation/README.md)；本层保留产物解码（`artifact.ts`）与各类批量/维护/整理编排。

## 文件

| 文件 | 职责 |
|---|---|
| [creation.ts](creation.ts) | 设置页连接测试（`testConnection`）与正文输出清洗 `cleanOutput`、`suggestTitle`。 |
| [artifact.ts](artifact.ts) | ★ 模型输出 → 可采纳结构化产物（三层降级；细纲区间按批次严格解码）。 |
| [blueprint.ts](blueprint.ts) | 细纲批次（章节蓝图）严格解码、覆盖检查与叙事线计划 `threads` 提取。 |
| [roster.ts](roster.ts) | 角色图谱两段式解码（身份清单 → 按冻结清单补详情 → 拼角色卡）。 |
| [loreList.ts](loreList.ts) / [loreExpand.ts](loreExpand.ts) / [loreSettle.ts](loreSettle.ts) | 设定清单两段式、单条展开（明面 600 / 暗设 200 / 一句话 40）与落定设定（≤12 条）解码。 |
| [novelConfig.ts](novelConfig.ts) | 小说配置 JSON 合同、「全局要求」质检与草稿规范化。 |
| [structuredJson.ts](structuredJson.ts) / [parse.ts](parse.ts) | 结构化 JSON 辅助、去代码围栏、去尾逗号与忠实度核对。 |
| [transcribe.ts](transcribe.ts) | ★ 转写流水线 `transcribeJson`：照抄 → 「无」换空 → 核对出自原文 → 解码，不合格重转一次。 |
| [askCall.ts](askCall.ts) | ★ 调模型前统一确认框：写明预计调用次数与模型/上下文详细度选择（第 4 条）。 |
| [poolIO.ts](poolIO.ts) | 工程页任务的 `ChainIO`（分档池、工作模型窗口、无思考深度）与惰性转写器。 |
| [pipelineBatch.ts](pipelineBatch.ts) | ★ 工程页三条批量流水线（补齐架构、批量拆细纲、批量写章）：串行、只补空白、遇错即停。 |
| [finalize.ts](finalize.ts) / [finalizeSteps.ts](finalizeSteps.ts) | ★ 定稿一章（反向更新细纲 → 叙事线 → 故事时间）及与「立即同步」共用的后置步骤。 |
| [summarize.ts](summarize.ts) / [summarizePrompt.ts](summarizePrompt.ts) | 定稿第一步、「立即同步」与全文大纲更新/重建及其提示词与转写合同。 |
| [threads.ts](threads.ts) / [threadsBackfill.ts](threadsBackfill.ts) / [threadPlan.ts](threadPlan.ts) / [threadsPrompt.ts](threadsPrompt.ts) | 叙事线排线、定稿认事件归并、正文补记、计划事件落细纲与三段提示词。 |
| [storyTime.ts](storyTime.ts) / [timelineBackfill.ts](timelineBackfill.ts) / [timelineEdit.ts](timelineEdit.ts) / [timePrompt.ts](timePrompt.ts) | 故事时间推导、批量补推/重推（仅动机器行）、作者手工修改与认时间提示词。 |
| [plotCheck.ts](plotCheck.ts) / [preflight.ts](preflight.ts) / [chapterGap.ts](chapterGap.ts) | 批量写前冲突检查、零调用一致性预检取数与章节号缺口检查。 |
| [characters.ts](characters.ts) / [charactersPrompt.ts](charactersPrompt.ts) | 选定多章正文批量提取/更新角色卡及其提示词与转写合同。 |
| [characterCard.ts](characterCard.ts) / [characterCardParse.ts](characterCardParse.ts) / [characterCardPrompt.ts](characterCardPrompt.ts) | ★ 单个角色按出场索引分批精炼档案（控各节字数上限，第 15 条）及解析与提示词。 |
| [characterMaintenance.ts](characterMaintenance.ts) | 零调用角色卡整理：清理非专属别名、合并重复卡（只改 frontmatter）。 |
| [lore.ts](lore.ts) / [loreRecord.ts](loreRecord.ts) / [lorePrompt.ts](lorePrompt.ts) | ★ 设定建条目/整合/按目录整理/批量展开、定稿与补记设定及提示词（第 27 条字数锚点）。 |
| [style.ts](style.ts) / [stylePrompt.ts](stylePrompt.ts) | 从样章归纳 `style.md` 与参考书学写法提示词（只学技法不复述情节）。 |
| [bookText.ts](bookText.ts) / [importManuscript.ts](importManuscript.ts) / [derive.ts](derive.ts) / [reference.ts](reference.ts) | ★ 拆书全套：取 txt（上限 64 MiB）、导入原稿切章、从已写正文只补空白补齐、参考书学写法。 |
| [outlineRewrite.ts](outlineRewrite.ts) / [exportBook.ts](exportBook.ts) | 分段重写未写正文的大纲（20 章一段一次审阅）；零调用导出全文 `导出/<书名>.txt`。 |
| [bookReplace.ts](bookReplace.ts) | ★ 零调用全书替换：跳过未保存与 hash 变动项，逐份强制快照后经网关写盘并修复指纹链。 |
| [annotations.ts](annotations.ts) | 零调用批注增改回完与重新圈定，经网关并与正文写盘挪批注同队列。 |
| [checkpoint.ts](checkpoint.ts) / [agentUndo.ts](agentUndo.ts) | 批量前自动存档点与退回编排；按改动账撤销外部 agent 单步修改。 |
| [pickPlots.ts](pickPlots.ts) | 宿主单选限制下的多章序号列表输入封装。 |

## 核心契约与不变量

### 单步生成 vs 工程页批量

| 维度 | `generation/`（单步） | `pipelineBatch.ts`（批量） |
|---|---|---|
| 覆盖已有产物 | 落盘前 `reviewReplace` 当场过人（第 19 条） | 一律跳过已有产物（补齐架构保留作者已写小节） |
| 解析失败 | 单份文档允许全文兜底；细纲批次不兜底 | 绝不兜底，记 `errorLog` 并立即停下 |
| 质量问题（重演/未写够） | 落盘卡标注由作者判断 | 落盘但不定稿、挂黄 ❗ 并停下 |

两条路共用 `buildContext`、`structured.ts` 与 `continuation.ts`；生成与落盘严格两步分离，落盘时按当前文本重解析。

### 定稿解析与角色双流程

- **定稿两层解析**：先试 JSON（去尾逗号、逐字段容错，且梗概或关键事件非空），再退 Markdown 小节；两层均失败则挂红不写盘，绝不把未解析原文灌进梗概。定稿与全文大纲固定温度 `0.3`。
- **角色分工**：`characters.ts` 面向「刚写完几章批量提取新角色」（手输章号、一次装完）；`characterCard.ts` 面向「单角色按出场索引分批精炼」（确认框必报分批与调用次数，各节硬性控篇幅，「暗设」只做减法）。

### 调度、池、存档点与可观测性

- **模型分档池（第 12 / 13 条）**：除创作页单次生成与连接测试外，一律经 `llm/pool.ts` 按 `task` 建池（同一流程不同难度阶段各建各池）；切批预算走 `pool.primaryBudget` / `budgetForTask`，确认框模型说明走 `describeTaskModels`（第 4 条）。
- **并发与进度（第 11 条）**：长任务一律走 `runtime/progress.ts` 的 `runTask`；无先后依赖的批量项走 `runPool` 并发，有依赖的（同卡分批、全文大纲归并、流水线批量）严格串行；覆盖审阅经 `serialize()` 排队。
- **批量前自动存档点**：11 处大范围写盘动作（批量写章、补齐架构、批量拆细纲、全书替换、设定按目录整理/批量展开、导入原稿、从正文补齐、立即同步、补记叙事线、补推/重推故事时间）在 `runTask` 写盘前先调 `checkpointBefore`（相同不重存，失败只记 warn 绝不阻断，第 1 条；详见 [docs/design/archive/plans/2026-10-20-checkpoints.md](../../../docs/design/archive/plans/2026-10-20-checkpoints.md)）。
- **透明与安全**：超预算 `takeHead` 截断必打 `warn`（第 2 条）；逐项留痕日志不出现 API Key 与 prompt 全文（第 11 条）。
