# GH-7 验收记录：查看改动影响（章节 / 细纲 / 角色 / 设定）

- 分支：`iterate-14`
- 范围：在章节、细纲、角色、设定四类对象的右键菜单提供「查看改动影响」，复用 MCP `impact`（`buildImpact`）语义，纯只读、不自动改稿、不调模型；分别列出已写正文、计划细纲与相关档案并支持点击打开原文件；说明关联理由并区分直接/强关联与弱关联；显式提示缺细纲、结果截断与正文隐含提及等局限。

## 改动摘要

- 协议与后端视图：`src/core/protocol/impactPreview.ts`、`src/core/protocol/{in,out,index}.ts`、`media/src/protocol.ts`、`src/core/views/impact.ts`、`src/core/controller/index.ts`
  - 抽取改动影响报告协议类型（`ImpactKind`、`ImpactTarget`、`ImpactHit`、`ImpactArchive`、`ImpactGroup`、`ImpactReport`、`IMPACT_LIMIT = 30`），新增 `requestImpactPreview` / `impactPreview` 消息。
  - `buildImpact` 补充 `blind.missingPlots`（位于 `after` 之后、已有正文但缺少对应细纲文件的章号），其余计算逻辑与 MCP `impact` 完全一致，保持只读且零 LLM 调用。
  - Controller 新增 `pushImpactPreview`，校验 `target` / `after` / `limit` 后调用 `buildImpact`，异常时通过 `error` 字段回传而不抛错。
- 前端弹窗、菜单与样式：`media/src/view/impactPreview.ts`、`media/src/css/view/impact-preview.css`、`media/src/css/view.css`、`media/src/view/index.ts`、`media/src/view/project/rows.ts`
  - 在 `buildPlotRow`（有正文按 `chapter`、仅细纲按 `plot`）、`buildCharacterRow`（`character`）与 `buildLoreRow`（`lore`）的右键菜单接入「查看改动影响」。
  - 复用 `providerModal` 展示影响报告（桌面端、移动端与 VS Code 视图通用）：支持调整「只看第 N 章之后」与「每组上限」并刷新；分组展示「已写正文（只读核对）」「计划细纲（可先调整）」「相关档案与水位滞后」；每条展示「直接关联 / 弱关联」徽章与具体理由，点击任意条目直接打开原文件并关闭弹窗；当 `dropped > 0` 显示截断提示；底部展示「局限与盲区说明」（正文隐含提及、缺细纲章号、未写入的连续性事实与检索关键词）。
- 回归测试：`tests/integration/controller/impactPreview.test.js`（7 条）、`tests/dom/view/impactPreview.test.js`（5 条）

## 自动化测试结果

1. 全量三段验证：
   - `npm run typecheck`（`offload run`）：`tsc --noEmit && tsc --noEmit -p media/tsconfig.json` 零错误
   - `npm run test:node`（`offload run`）：`✓ 通过 8176 / 跳过 5，8181 条，521.7s`（含 GH-7 新增 12 条回归与 `loreThin`、`briefPreview`、`slicePreview`、`queryViews`、`queryTools` 等全部用例）
   - `npm run test:e2e`（本机 Bun）：`132 pass, 0 fail`（3 files，13.04s）

## 真实浏览器验证（桌面端 + 移动端）

使用合成测试工程（9 章含缺细纲第 8 章、计划细纲第 7/9 章、角色「林昭」、设定「青玉佩」）在独立版 WebUI 上完成交互与视觉验收：

- 桌面端（1280×800）：
  - 已写章节第 4 章《交手》：显示 `已写正文 2 章 · 计划细纲 2 章 · 相关档案 2 份 · 只看第 4 章之后`，区分 2 条直接关联与 2 条弱关联，局限区提示第 8 章缺细纲与正文隐含提及。
  - 将每组上限改为 `1` 并刷新，显示截断提示（`另有 1 章未列出…`）；点击已写正文第 5 章打开 `005-结盟.txt` 并关闭弹窗。
  - 计划细纲第 7 章《沈家》、缺细纲第 8 章《无细纲》均正常展示告警；角色「林昭」（`已写正文 6 章 · 计划细纲 2 章 · 相关档案 1 份`）与设定「青玉佩」（`已写正文 2 章 · 计划细纲 1 章 · 相关档案 0 份`）均正确命中并展示关联理由。
- 移动端（`--mobile`）：
  - 第 4 章《交手》与移动端底栏「资料 → 设定 → 青玉佩」均正常弹出并渲染，`scrollOverflow: false`、`boxOverflow: false` 无横向溢出。
  - 点击计划细纲第 7 章《沈家》直接打开 `007-沈家.md` 并关闭弹窗。

脱敏截图存档：

- `docs/screenshots/gh-7/desktop-chapter.png`
- `docs/screenshots/gh-7/desktop-character.png`
- `docs/screenshots/gh-7/mobile-chapter.png`
- `docs/screenshots/gh-7/mobile-lore.png`
