# GH-9 验证记录：工程页汇总全书需核对事项并支持跳回原处与筛选联动

## 改动摘要

- **协议与视图层**（`src/core/protocol/views.ts`、`src/core/protocol/index.ts`、`media/src/protocol.ts`、`src/core/views/projectView.ts`）：在 `ProjectTree` 新增 `pendingAnnotations?: PendingAnnotationsView`（含 `PendingAnnotationFileView`）；`buildProjectTree` 并行复用 GH-12 的 `summarizePendingAnnotations(project)`（只读、零模型调用、不写盘，只统计 `open` 批注并排除 `resolved`），通过 `describeEditorFile` 补齐文件展示名。
- **控制器层**（`src/core/controller/annotations.ts`）：`annotationOp` 执行成功（新增、编辑、删除、清空、标为已解决、重新打开等）后补一次 `c.pushState({ dedupe: true })`，使工程页 `pendingAnnotations` 计数与条目立即随批注变更刷新。
- **批注面板跳回桥接**（`media/src/globals.ts`、`media/src/editor/annotations.ts`、`media/src/editor/annotationsPanel.ts`）：扩展 `AnnotationsCommandName` 支持 `openForFile`；点击「待处理批注」条目时发 `openEditor` 打开目标文件，并在 `editorOpen` 到达后切换到「本文件 · 待处理」视图且调用 `revealSide()`，保证桌面端与手机端都能直接落到该文件的批注面板；无内置编辑器环境（VS Code 侧栏）自动退回 `openFile`。
- **工程页「需核对」汇总与样式**（`media/src/view/project/reviewSummaryCore.ts`、`reviewSummary.ts`、`chapterFilter.ts`、`treeState.ts`、`index.ts`、`README.md`、`media/src/css/view/project.css`、`media/src/css/standalone/touch.css`）：
  - 纯函数 `collectReviewSummary(tree)` 汇总六类只读维度：待同步章节（`stale`）、上游变更章节（`upstreamStale`）、待处理批注（`pendingAnnotations`）、角色冲突（`castConflicts`）、叙事线 / 伏笔 / 节奏 / 时间线告警（`threads.watch` 与 `threads.timeline.issues`，严格与 `threadFile.ts` 阈值一致）、未解决失败记录（`failures`）。
  - 独立使用 `.review-summary` 可折叠状态卡片（不改变「全书」/「故事架构」结构分组顺序契约）；全书无待核对项时返回 `null`，无空占位与残留红点。
  - 点击「待同步章节」筹码调用 `filterChaptersByStage('unsynced')` 联动 GH-8 章节筛选；点击明细直达对应章节/文件、批注面板或角色/叙事线页签；兼容独立版工作台（`projectNav` 章节页顶部）与 VS Code 侧栏（「概览」页顶部），支持超过 8 项时展开/收起与移动端触控折行。

## 自动化测试

- **新增 / 扩展测试**：
  - `tests/unit/view/reviewSummaryCore.test.js`：六类维度聚合、排序、空状态、`threads.through` 阈值对齐、目标跳转映射。
  - `tests/integration/controller/annotations.test.js`：验证 `annotationOp` 新增 / 标为已解决 / 重新打开后立即推送更新的 `ProjectTree.pendingAnnotations`。
  - `tests/dom/standalone/reviewSummary.test.js`：验证独立版工作台与 VS Code 侧栏概览页双形态渲染、GH-8 待同步筛选联动、批注面板打开与手机端 `revealSide`、角色/叙事线页签跳转、超过 8 项展开/收起、失败记录直达文件及清零后无残留；同步补齐 `tests/helpers/dom.js` `sampleTree()` 默认字段。
- **全量三段验证结果**：
  - `npm run typecheck`（`offload run`）：零错误（`tsc --noEmit && tsc --noEmit -p media/tsconfig.json`）。
  - `npm run test:node`（`offload run`）：通过 `8258` / 跳过 `5`，共 `8263` 条，0 失败（297.7s）。
  - `node scripts/embed-media.js && OFFLOAD=0 npm run test:e2e`（本机 Bun）：`132 pass / 0 fail`（3 files，14.73s）。

## 真实浏览器验证（合成测试书《霜港纪事》）

临时启动独立版服务（`127.0.0.1:36919`，隔离临时目录 `/tmp/nw-gh9-verify`，验完已停进程并删除），以 `playwright-cli` 验证桌面端（1280×800）与手机端（360×780，`--mobile`）：

- **桌面端（1280×800）**：
  - 打开工程后章节页顶部「需核对」卡片汇总 `5 项`（待同步章节 1、待处理批注 2（已排除 1 条 `resolved`）、叙事线与时间线 1、失败记录 1），`innerWidth = 1280`、`scrollWidth = 1280`、`overflowX = false`（[desktop-overview.png](../../screenshots/gh-9/desktop-overview.png)）。
  - 点击「待同步章节」筹码立即激活 GH-8 `unsynced` 筛选，正文列表收敛为 1 章待同步章节 `第 2 章 · 客栈里的女人`（[desktop-filter-unsynced.png](../../screenshots/gh-9/desktop-filter-unsynced.png)）。
  - 点击「待处理批注」明细 `001-楔子` 同时打开正文 `001-楔子.md` 并展开侧栏批注面板至「本文件 · 待处理 2」（[desktop-annotation-jump.png](../../screenshots/gh-9/desktop-annotation-jump.png)）。
  - 在批注面板点「已解决」处理其中 1 条后切回章节页，「需核对」立即刷新为 `4 项`、`待处理批注 1`（`001-楔子 1 条待处理`）。
  - Console errors：`0`；Warnings：`0`。
- **手机端（360×780，`--mobile`）**：
  - 「需核对」卡片筹码与明细自适应折行截断，`innerWidth = 360`、`docScrollWidth = 360`、`overflowX = false`、`reviewRight = 350`（[mobile-overview.png](../../screenshots/gh-9/mobile-overview.png)）。
  - 点击「待处理批注」明细 `001-楔子` 后直接展示该文件的批注面板（`annVisible = true`、`editorOpen = false`、`activeView = 本文件`、`activeFilter = 待处理 1`、`overflowX = false`；[mobile-annotation-jump.png](../../screenshots/gh-9/mobile-annotation-jump.png)）。
  - Console errors：`0`；Warnings：`0`。
