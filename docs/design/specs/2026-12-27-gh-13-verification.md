# GH-13 验收记录：全书/分卷/章节篇幅、每日实际码字趋势与自选写作目标

- 对应需求：评审稿 C4（分开呈现稿件篇幅与实际输入，支持查看全书、分卷和章节篇幅及每日实际码字趋势，并支持自选写作目标）
- 分支：`iterate-20`
- 范围：稿件篇幅沿用编辑器字数口径（中文按字、英文按词、不含标点空白与 Markdown 首行 `# 标题`，已打开章节实时计入编辑区未保存改动），未分卷章节单独归入「未分卷」组，空章与仅细纲准确区分；每日实际码字趋势沿用 `writingStats.ts` 实际输入口径，明确标明统计起点与设备范围，缺记录日期标为「未记录」，绝不按稿件修改时间补算；自选每日与全书写作目标可选，设置后显示进度与达标线，未设目标时只显示已有数据；跨日与多窗口按增量合并、不重复计数。

## 改动摘要

- 协议与后端索引：`src/core/protocol/views.ts`、`src/core/views/chapterIndex.ts`、`src/core/views/projectView.ts`、`src/core/controller/index.ts`、`src/shells/shared/icons.ts`
  - `ChapterIndexEntry` 补齐 `volume` 字段（由 `chapterIndexOf` / `chapterIndexEntryOf` 按 `volumeOf` 计算，与工程树一字不差），前端总览无需额外请求即可按分卷与「未分卷」归组。
  - 新增 `chart` 图标用于移动端「更多 → 工程 → 写作统计」。
- 纯统计口径与趋势逻辑：`media/src/editor/writingStats.ts`
  - 新增 `DailyStore`（`{ days, since? }`）、`parseDailyStore`、`mergeDailyStore`，跨 30 天滚动窗口仍单调保留最早记录日 `since`，向后兼容旧版无 `since` 存储。
  - 新增 `WritingGoals`、`parseWritingGoals`、`serializeWritingGoals`、`normalizeGoalInput`（空值清除、非法值拦截）。
  - 新增 `summarizeManuscript`（按分卷归组、未分卷单归「未分卷」、准确区分已写 / 空章 / 仅细纲）与 `buildDailyTrend`（7 / 14 / 30 天本地日期序列，缺记录日 `recorded: false` 不补算，仅在设置每日目标时计算达标天数）。
- 浏览器存储与多窗口同步：`media/src/editor/statsDaily.ts`
  - 升级每日码字持久化与 `flushDaily` 保留 `since`；新增 `dailySnapshot()` 合并已存与待刷增量不重算；新增按工程隔离的 `readWritingGoals()` / `saveWritingGoals()`（`novelforge.editor.stats.goals@<project>`）并监听 `storage` 事件跨窗口同步。
- 写作统计总览特殊标签与多端入口：`media/src/editor/statsOverview.ts`、`media/src/editor/{stats,statsPanel,index}.ts`、`media/src/globals.ts`、`media/src/view/{statsMenu,phoneBar}.ts`、`media/src/view/project/index.ts`、`media/src/css/standalone/stats.css`
  - 注册只读特殊标签 `writing-stats`（挂在 `.ed-stage` 上），分块呈现「稿件篇幅（全书 · 分卷 · 章节）」与「每日实际码字趋势（含 7/14/30 天切换、纯 CSS 柱图与可选目标线、倒序明细表）」，以及内联自选目标表单。
  - 入口覆盖桌面端工程章节栏「统计」按钮、状态栏弹层「篇幅与趋势…」、菜单栏「视图 → 写作统计总览…」，以及移动端底栏「更多 → 工程 → 写作统计」；桌面端与移动端样式均自适应，无横向溢出。
- 回归测试：`tests/unit/editor/writingStats.test.js`、`tests/integration/controller/chapterIndex.test.js`、`tests/dom/standalone/statsOverview.test.js`，并同步更新 `tests/helpers/dom.js`、`tests/dom/standalone/stats.test.js` 与 `tests/dom/standalone/mobileNav.test.js`。

## 自动化测试结果

1. 专项回归（纯逻辑 + 章节索引集成 + 状态栏/总览/移动端 DOM）：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'node scripts/build-media.js && node --test --test-reporter=./tests/reporters/quiet.mjs tests/unit/editor/writingStats.test.js tests/integration/controller/chapterIndex.test.js tests/dom/standalone/stats.test.js tests/dom/standalone/statsOverview.test.js tests/dom/standalone/mobileNav.test.js'`
   - 结果：`✓ 通过 178，178 条，8.6s`
2. 类型检查与全量 Node 测试（含契约测试）：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- npm run typecheck`：`tsc --noEmit && tsc --noEmit -p media/tsconfig.json` 零错误
   - `PATH="$HOME/.local/bin:$PATH" offload run -- npm run test:node`：`✓ 通过 8231 / 跳过 5，8236 条，348.2s`（0 失败）
3. 独立版 E2E（本机 Bun）：
   - `PATH="$HOME/.bun/bin:$PATH" OFFLOAD=0 npm run test:e2e`
   - 结果：`132 pass, 0 fail`（3 files，12.58s）

## 真实浏览器验证（桌面端 + 移动端）

使用合成工程（`山海纪行`：含「第一卷」下已写章 `001-雨夜启程.md`（带 `# 标题` 与中英文混排）、空章 `002-留白之页.md`（仅 `# 标题`）、仅细纲 `003-待写山门.md`，以及未分卷正文 `004-散落番外.txt`（文件 mtime 设为昨天）和空番外 `005-空番外.txt`；浏览器 `localStorage` 预置含缺记录日的多日实际码字记录）在独立版 WebUI 上完成实测：

- 桌面端（1280×800）：
  - 经工程章节栏「统计」打开总览，全书总字数 `187 字`（与编辑器口径一致，剔除首行 `# 标题` 与标点空白），分卷准确分为 `['第一卷', '未分卷']`，空章与仅细纲标记 `['空章', '仅细纲', '空章']`。
  - 未设目标时只展示已有数据（`goalWraps: 0`、`goalLine: false`）；趋势区明确展示 `统计起点` 与 `设备范围`，且昨天尽管有 `004-散落番外.txt` 的文件修改时间，仍标为 `2026-12-26 未记录`，未按修改时间补算。
  - 经「设置写作目标」设置每日 `1,000` 字与全书 `5,000` 字后，全书与今日卡片出现目标进度条（`goalWraps: 2`），趋势图出现目标参考线（`goalLine: true`），页面无横向溢出（`overflow: false`），零控制台错误。
- 移动端（`--mobile`，360×732）：
  - 经底栏 `更多 → 写作统计` 打开总览，稿件篇幅与每日趋势两屏均无横向溢出（`docOverflow: false`、`viewOverflow: false`），分卷、目标进度条、目标参考线与缺记录日均正常显示，零控制台错误。

脱敏截图存档：

- `docs/screenshots/gh-13/desktop-overview.png`
- `docs/screenshots/gh-13/desktop-goals.png`
- `docs/screenshots/gh-13/mobile-overview.png`
- `docs/screenshots/gh-13/mobile-trend.png`
