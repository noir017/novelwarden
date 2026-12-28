# core/features — 功能编排

面向用户动作的编排层：组合数据层（`model/`）、装配器（`context/`）、模型层（`llm/`）与写盘网关（`workspace/`），通过回调与 `Host` 窄接口交互，**零 `vscode` 依赖**。被 `vscode/extension.ts` 与 `core/controller/` 共用。

单章正文生成已抽至 [../generation/](../generation/README.md)；本层专注各类档案整理、拆书与编辑维护编排。

## 文件

| 文件 | 职责 |
|---|---|
| [creation.ts](creation.ts) | 设置页连接测试（`testConnection`）与正文输出清洗 `cleanOutput`、`suggestTitle`。 |
| [structuredJson.ts](structuredJson.ts) / [parse.ts](parse.ts) | 结构化 JSON 辅助、去代码围栏、去尾逗号与忠实度核对。 |
| [transcribe.ts](transcribe.ts) | ★ 转写流水线 `transcribeJson`：程序按格式拆（`parse`）→ 拆不准才照抄转写 → 「无」换空 → 核对出自原文 → 解码，不合格重转一次；转写不计调用次数；没配转写模型就不转写（拆不了用 JSON 重写一次，没有拆法的直接出 JSON）。 |
| [formatParse.ts](formatParse.ts) | 按格式直接拆的通用件：切小节、取条目行、去「」，拆不准交回 undefined。 |
| [askCall.ts](askCall.ts) | ★ 调模型前统一确认框：写明预计调用次数与模型/上下文详细度选择（第 4 条）。 |
| [poolIO.ts](poolIO.ts) | 工程页任务的分档模型池调用封装与惰性转写器（按工作模型窗口切批、不带思考深度）。 |
| [finalize.ts](finalize.ts) / [finalizeSteps.ts](finalizeSteps.ts) | ★ 定稿一章（反向更新细纲 → 叙事线 → 故事时间）及与「立即同步」共用的后置步骤。 |
| [plotUnchanged.ts](plotUnchanged.ts) | 工程页「标为未改剧情」：单章右键与黄条批量，不调模型，只刷同步指纹（批量先确认、先存存档点）。 |
| [editJudge.ts](editJudge.ts) | 同步前先问 1 次「改动影不影响剧情」（配了决策模型交给它，否则问同步那个模型）：不影响就标回已同步、不再完整同步；工程级开关在 `project.json` 的 `syncJudge`（缺省开）。 |
| [summarize.ts](summarize.ts) / [summarizePrompt.ts](summarizePrompt.ts) | 定稿第一步（细纲分区：计划区原样保留、梗概没明显偏离不动且 ≤ 150 字）、「立即同步」与分段全文大纲的追加/重建及其提示词与转写合同。 |
| [threads.ts](threads.ts) / [threadsBackfill.ts](threadsBackfill.ts) / [threadsPrompt.ts](threadsPrompt.ts) | 从 `premise.md` + 各章细纲梗概排线、定稿认事件归并、正文补记与三段提示词。 |
| [storyTime.ts](storyTime.ts) / [timelineBackfill.ts](timelineBackfill.ts) / [timelineEdit.ts](timelineEdit.ts) / [timePrompt.ts](timePrompt.ts) | 故事时间推导、批量补推/重推（仅动机器行）、作者手工修改与认时间提示词。 |
| [chapterGap.ts](chapterGap.ts) | 章节号缺口检查。 |
| [characters.ts](characters.ts) / [charactersPrompt.ts](charactersPrompt.ts) | 选定多章正文批量提取/更新角色卡及其提示词与转写合同。 |
| [characterCard.ts](characterCard.ts) / [characterCardParse.ts](characterCardParse.ts) / [characterCardPrompt.ts](characterCardPrompt.ts) | ★ 单个角色按出场索引分批精炼档案（控各节字数上限，第 15 条）及解析与提示词。 |
| [applyProposed.ts](applyProposed.ts) | ★ 机器改好的整份新版写回角色卡、设定、重建的全文大纲、文风指南：写盘一律带指纹、先存一版历史，等模型或对比期间文件被改过就不直接盖、拿最新的再对比（第 3 条）。 |
| [characterMaintenance.ts](characterMaintenance.ts) | 零调用角色卡整理：清理非专属别名、合并重复卡（只改 frontmatter）。 |
| [lore.ts](lore.ts) / [loreRecord.ts](loreRecord.ts) / [lorePrompt.ts](lorePrompt.ts) | ★ 设定建条目/整合/按目录整理、定稿与补记设定及提示词（第 27 条字数锚点）。 |
| [style.ts](style.ts) / [stylePrompt.ts](stylePrompt.ts) | 从样章归纳 `style.md` 与参考书学文风提示词（只学技法不复述情节）；等模型时 `style.md` 被改过就先对比再写。 |
| [bookText.ts](bookText.ts) / [importManuscript.ts](importManuscript.ts) / [derive.ts](derive.ts) / [reference.ts](reference.ts) | ★ 拆书全套：取 txt（上限 64 MiB）、导入原稿切章、从已写正文补齐档案（细纲→角色卡→设定→全文大纲→叙事线）、参考书学文风写进 `style.md`。 |
| [exportBook.ts](exportBook.ts) | 零调用导出 TXT：支持全书、单卷或起止章号预览、区分文件名、按预览校验快照（范围/内容/目标路径/目标版本）拦截同名覆盖、并发创建保护与空范围拦截（保留 `导出/<书名>.txt` 兼容）。 |
| [bookReplace.ts](bookReplace.ts) | ★ 零调用全书替换：跳过未保存与 hash 变动项，逐份强制快照后经网关写盘并修复指纹链；不改名，碰到谁的名字（文件名）汇总里提醒去重命名。 |
| [rename.ts](rename.ts) | ★ 给对象改名（工程页重命名与 MCP `rename` 共用）：名字就是文件名，只改文件名、不碰内容；撞名、名字不能当文件名、文件里还有名字副本、一章正文与细纲跟不齐一律拒。 |
| [tidyNames.ts](tidyNames.ts) | 零调用整理名字副本：只删旧版本在卡、设定、细纲、叙事线里另记的、与文件名一致的名字，原样写回不动指纹链；先确认、先存存档点，对不上的列出来不动。 |
| [annotations.ts](annotations.ts) | 零调用批注增改回完与重新圈定，经网关并与正文写盘挪批注同队列。 |
| [candidate.ts](candidate.ts) | 零调用的章节候选稿：建、列、比、交新版、体检、按核准的版本写回正式章节、匿名分享、放弃；写回只看正文此刻是什么，新章落点由调用方给。 |
| [candidateCleanup.ts](candidateCleanup.ts) | 零调用清理候选稿（工程页章节组右键）：先问清只清已写回和已放弃的还是全部，整份搬进回收站，弹框之后又动过的不清。 |
| [ledger.ts](ledger.ts) | 零调用往一章的履历末尾记一行：经网关追加、填信封（时刻、调用方、正文指纹与字数），同一份履历的追加在进程里排队；同一个 `requestId` 原样重发回原来那一行，内容不同是冲突。 |
| [checkpoint.ts](checkpoint.ts) / [agentUndo.ts](agentUndo.ts) | 批量前自动存档点与退回编排；按改动账撤销外部 agent 单步修改。 |
| [pickPlots.ts](pickPlots.ts) | 宿主单选限制下的多章序号列表输入封装。 |

## 核心契约与不变量

### 定稿解析与角色双流程

- **定稿两层解析**：先试 JSON（去尾逗号、逐字段容错，且梗概或关键事件非空），再退 Markdown 小节；两层均失败则挂红不写盘，绝不把未解析原文灌进梗概。定稿与全文大纲固定温度 `0.3`。
- **细纲分区（同步）**：计划区（时间地点 / 关键事件 / 看点）有计划就原样保留，只在空着时照正文写；梗概正文没明显偏离就原样保留，改写的截到 150 字；协作区（出场人物 / 状态变更 / 设定 / 叙事线 / 故事时间）照正文更新、保留手写行；档案区（连续性事实）只由同步照正文生成（`mergePlanSections`；不调模型的 `markSynced` 由 agent 交、程序核对原句，见 `tools/novel/sync.ts`）。合并用写盘前重读的那一份：等模型时别处改过的小节照改过的留（连续性事实除外）。
- **全文大纲分段、不自动更新**：重建按批各写一段、增量更新在末尾追加一段（带章号区间），不再合并成一段；重建有几批没成时照留旧的那几段（连同作者在区间段之外自己写的小节），没有旧段的缺着、水位停在缺口前面，由增量更新（拆书补齐）补上，哪几章没更新挂在全文大纲那一行上；写之前强制存一版，等模型时别处改过就转成对比；单章同步不调它（第 4 条）。
- **角色分工**：`characters.ts` 面向「刚写完几章批量提取新角色」（手输章号、一次装完）；`characterCard.ts` 面向「单角色按出场索引分批精炼」（确认框必报分批与调用次数，各节硬性控篇幅；长期改变写成带章号的「变化」行、只追加，暗设一字不改，改了底稿记 `baseThrough`，按章切片见 `model/slice.ts`）。
- **更新已有的卡、整合已有的设定只换变了的地方**：角色卡两条流程都在原文上换变了的字段与小节（`patchCharacterCard`），作者自己加的字段、小节与排版不动；整张渲染（`renderCharacterCard`）只用于新建。底稿五节里模型漏写或写「无」的照留原来的（`mergeBase`）。整合设定用 `patchLoreEntry`：正文换成新的，frontmatter 只换变了的字段。

### 调度、池、存档点与可观测性

- **模型分档池（第 12 / 13 条）**：除创作页单次生成与连接测试外，一律经 `llm/pool.ts` 按 `task` 建池（同一流程不同难度阶段各建各池）；切批预算走 `pool.primaryBudget` / `budgetForTask`，确认框模型说明走 `describeTaskModels`（第 4 条）。
- **并发与进度（第 11 条）**：长任务一律走 `runtime/progress.ts` 的 `runTask`；无先后依赖的批量项走 `runPool` 并发，有依赖的（同卡分批、流水线批量）严格串行；覆盖审阅经 `serialize()` 排队（`applyProposed.ts`）。
- **批量前自动存档点**：7 处大范围写盘动作（导入原稿、从已写正文补齐、立即同步、补记叙事线、补推/重推故事时间、设定按目录整理、全书替换）在 `runTask` 写盘前先调 `checkpointBefore`（相同不重存，失败只记 warn 绝不阻断，第 1 条；详见 [docs/design/archive/plans/2026-10-20-checkpoints.md](../../../docs/design/archive/plans/2026-10-20-checkpoints.md)）。
- **透明与安全**：超预算 `takeHead` 截断必打 `warn`（第 2 条）；逐项留痕日志不出现 API Key 与 prompt 全文（第 11 条）。
