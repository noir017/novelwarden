# GH-12 验证记录：批注已解决状态、状态筛选与全书统计联动

日期：2026-12-27  
分支：`iterate-19`

## 1. 变更摘要

- **数据模型（`src/core/model/annotation.ts`）**：
  - 新增 `AnnotationStatus`（`'open' | 'resolved'`）、`AnnotationStatusFilter`（`'all' | 'open' | 'resolved'`）以及 `annotationStatus` / `isAnnotationOpen` / `isAnnotationResolved` / `parseAnnotationStatus` / `statusLabel` / `markAnnotationResolved` / `markAnnotationOpen`。
  - 既有无状态批注（含旧格式未识别状态标记）默认按 `open`（待处理）解析；仅在已解决时写出 `## aN · 模式 · 已解决` 与 `- 解决时间：…`。
  - 解决 / 重开保留 `id`、`quote`、`note`、`mode`、`time` 与位置；正文变动触发 `followTextChange` 时，已解决批注保留原始 `quote`。
  - `renderAnnotatedView` 仅渲染待处理批注。
- **全书摘要与视图（`src/core/views/annotations.ts`、`src/core/views/stateBrief.ts`、`src/core/tools/novel/catalog.ts`）**：
  - `openAnnotationCount` 与新增的 `summarizePendingAnnotations(project)` 仅统计待处理批注；`stateBrief`、`catalog` 与后续 GH-9 全书汇总共用同一口径。
  - `annotatedViewOf` 仅在存在待处理批注时才读取并生成带标记正文。
- **功能、协议与控制器（`src/core/features/annotations.ts`、`src/core/protocol/annotations.ts`、`src/core/controller/annotations.ts`）**：
  - 新增 `resolveAnnotation`、`resolveAllAnnotations`、`reopenAnnotation`（走网关快照落盘，幂等，保留原字段）。
  - `AnnotationOp` 新增 `resolve` / `reopen`，控制器处理并广播刷新。
- **MCP 工具与说明（`src/core/tools/novel/annotations.ts`、`src/core/mcp/instructions.ts`、`skills/novelwarden-cli/`）**：
  - `annotations list` 新增 `status=open|resolved|all`（默认 `open`）；`renderItem` 在 `status=all` 时标状态并附位置状态（`位置已移` / `近似定位` / `原文已改动`）。
  - 新增 `annotations resolve`（支持单条与 `id=all`）与 `annotations reopen`，与保留删除语义的 `annotations done` 明确区分。
  - `annotations open` 仅返回待处理批注，全已解决时提示另有已解决记录。
  - 已运行 `npm run skill:cli` 同步 `skills/novelwarden-cli/` 并通过 `gen-cli-skill.js --check`。
- **前端面板、编辑器与样式（`media/src/protocol.ts`、`media/src/editor/annotationsCore.ts`、`media/src/editor/annotations.ts`、`media/src/editor/annotationsPanel.ts`、`media/src/css/standalone/annotations.css`）**：
  - 面板「本文件」与「全书」均支持 `待处理 / 已解决 / 全部` 状态筛选与实时计数（默认 `待处理`）。
  - 工具栏徽标与「交给 Agent」/「复制指令」仅统计并传递待处理批注；全已解决时按钮禁用。
  - 卡片显示状态徽标与定位状态（`原文已改动` / `位置已移` / `近似定位` / `原文件缺失` / `原文已删`），原文改动时保留原始 `quote`。
  - 面板、右键菜单、悬停与触屏提示均支持「已解决 / 重新打开」切换。

## 2. 自动化测试验证

| 检查项 | 命令 | 结果 |
|---|---|---|
| CLI 技能同步 | `npm run skill:cli && node scripts/gen-cli-skill.js --check` | 通过（`SKILL.md`、`references/tools.md` 同步） |
| 类型检查 + 全量 Node 测试（含 unit / integration / dom / contract） | `offload run -- sh -c 'npm run typecheck && npm run test:node'` | 通过：**8224 通过 / 0 失败 / 5 跳过（共 8229 条）** |
| 独立版 Bun 端到端测试 | `node scripts/embed-media.js && OFFLOAD=0 npm run test:e2e` | 通过：**132 通过 / 0 失败（3 文件）** |

新增回归测试覆盖：
- `tests/unit/model/annotation.test.js`：旧批注默认待处理、解决/重开往返保 `id/quote/note`、原文改动保 `quote`、`renderAnnotatedView` 排除已解决项。
- `tests/integration/features/annotations.test.js`：MCP `resolve`（单条与 `id=all`）、`reopen`、`list(status=open|resolved|all)`、`open` 过滤与提示、`done` 删除语义区分、`summarizePendingAnnotations` 与 `openAnnotationCount` 仅计待处理。
- `tests/integration/controller/annotations.test.js`：`annotationOp` `resolve/reopen`、仅含已解决批注时 `attachAnnotations` 不挂附件。
- `tests/dom/standalone/annotations.test.js`：「本文件」与「全书」状态筛选、解决/重开、原文改动保留 `quote` 并标 `原文已改动`、工具栏与「交给 Agent」仅计待处理。

## 3. 真实浏览器验证（合成工程 `雾港夜行`）

使用临时合成工程（2 章，共 3 条待处理 + 2 条已解决，其中第 1 章 `a2` 为已解决且原文已改动的批注）启动临时独立版服务（端口 `36912`，无真实书目与令牌），经远程浏览器验证：

- **桌面端（1280×800）**：
  - 打开第 1 章：工具栏显示 `批注 2`（提示「这份文件有 2 条待处理批注（另有 1 条已解决）」），面板默认「待处理」列出 2 条。
  - 切「已解决」：列出 1 条 `a2`，保留原始引文「他轻轻叹了口气，转身望向窗外的霓虹。」，定位状态显示 `原文已改动`，动作按钮为 `重新打开`。
  - 在「待处理」将 `a1` 标为已解决：工具栏计数即时降为 `批注 1`，列表剩 1 条；切「已解决」点 `重新打开` 后恢复为 `批注 2`。
  - 切「全书 + 全部」：顶部汇总 `全书 2 份文件 · 待处理 3 · 已解决 2`，列出全部 5 条。
  - Console / Page 错误：**0**。
- **移动端（360px 视口，`--mobile`）**：
  - 面板与状态筛选条正常换行展示，实测 `innerWidth=360`、`docScrollWidth=360`、`panelScrollWidth=360`、`panelClientWidth=360`（无横向溢出），Console / Page 错误：**0**。

脱敏截图：
- `docs/screenshots/gh-12/desktop-file-open.png`
- `docs/screenshots/gh-12/desktop-resolved-changed.png`
- `docs/screenshots/gh-12/desktop-book-all.png`
- `docs/screenshots/gh-12/mobile-panel.png`
