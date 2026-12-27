# core/generation — 极简单章流式生成与正文落盘

Wave 3 收敛后的极简生成层：只做「自由讨论（`discuss`）」与「单章正文生成（`write` / `continue` / `rewrite`）」两件事——**单次流式出稿 → 确定性体检 → 当场确认 → 仅正文落盘**。无多轮自动续写、无自动切尾、无结构化规划链、无审稿/修稿/删修饰。

| 文件 | 职责 |
|---|---|
| [generate.ts](generate.ts) | ★ 无状态单次流式生成（`generate`、`previewContext`）与写前本地准备（`planWriting`：`rewrite` 隔离旧正文、`continue` 读已写正文）。 |
| [continuation.ts](continuation.ts) | ★ 写后零模型确定性体检（`checkManuscriptNotes`：禁用词、停在半句、比喻词、提前登场、重演）与手动「接着写」去重叠拼接（`joinContinuation`、`lowerBound`）。 |
| [chapterCheck.ts](chapterCheck.ts) | ★ 一章正文的五项硬伤体检（停在半句、禁用词、敏感词、提前登场、重演上一章结尾）与「本章不出场」名单（`notYetFor`），MCP `check` 单章、`write` 落盘后的提示与 `planWriting` 共用；改前改后两份命中的对照（`compareHardHits`）；原料读不出来记进 `unread`，不当成没有命中。 |
| [accept.ts](accept.ts) | ★ 仅正文落盘（`acceptManuscript`）：新建章节、追加（`continue`）或覆盖 diff 审阅（`write` / `rewrite`），落盘后在细纲记 `writtenFrom`。 |
| [drafts.ts](drafts.ts) | ★ `DraftStore`：未落盘的正文草稿，按会话分桶存内存并随会话 JSON 落盘（单会话上限 `MAX_DRAFTS_PER_SESSION = 20`）。 |

## 核心约束

- **生成不写盘，落盘必过人（第 3 / 7 / 19 条）**：`generate()` 只返回 `Draft`，不写内容文件（仅在出错时经 `errorLog` 记失败、成功时 `clearFailures`，第 16 / 17 条）；作者在当场权限卡点「写入」后，取气泡当下文本（允许落盘前手改）交 `acceptManuscript()` 经 `workspace/` 写盘。
- **重写彻底隔离旧稿**：`writeMode === 'rewrite'` 时 `planWriting` 不读取也不传递旧正文，`write` 配方不含旧稿层，避免模型顺着写僵的旧文惯性复写。
- **单次出稿 + 手动接着写**：每次 `generate()` 恒为 1 次模型调用；若字数未达 `targetWords * 0.8` 或被截断，仅在体检说明中提示，由作者手动点「接着写（`continue`）」去重叠追加。
- **输出清洗与实测用量**：`cleanOutput` 仅作用于 `write` 模式；实测 `usage` 只在日志里跟估算比一句；日志绝不记录 prompt 或正文全文（第 11 条）。
- **并发控制不在本层**：生成锁由 `controller/index.ts` 持有，`generate()` 只透传 `AbortSignal`。

## 依赖关系

依赖 `context/`（装配）、`llm/`（provider）、`workspace/`（落盘）、`model/`、`views/checkTerms.ts`、`runtime/`。被 `controller/chat.ts` 与 `shells/vscode/quickContinue.ts` 调用；`chapterCheck.ts` 另被 `tools/novel/`（`check`、`write`、`brief`）调用。
