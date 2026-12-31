# D2 · 交付记录与剩余事项核对清单

- 核对日期：2026-12-31
- 核对基线：`main` `fd979e0f`（当前 `package.json` 版本与最新 GitHub Release 均为 `v0.17.0` / `2afb590b`）
- 对应计划：[2026-12-28-manuscript-safety-plan.md](2026-12-28-manuscript-safety-plan.md) §D2
- 范围边界：本清单仅基于仓库提交、测试文件、验收记录与只读 GitHub Issue/Release 查询整理，**不对外发布、不关闭或修改任何 GitHub Issue、不发版、不部署**。

## 一、状态口径

| 状态 | 定义 |
|---|---|
| 已发版 | 已合入 `main` 且包含在已发布的 GitHub Release（`v0.15.0`–`v0.17.0`）中 |
| 已合入未发版 | 已合入 `main`（位于 `2afb590b` 之后），尚未打 tag 发布正式版本 |
| 部分完成 / 待验证 | 离线证据或代码已合入，但仍缺实测条件（真机、干净环境安装或付费模型 A/B），不得标完成 |
| 未开始 / 尚未合入 | 尚未实现或尚未合入 `main` |

## 二、已有 GitHub Issue（GH-2 至 GH-13）逐项核对

| Issue | GitHub 状态 | 主题（对应 `todo`） | 合入提交（功能 / Merge） | 发版状态 | 验收证据 | 仍缺条件 / 后续动作 |
|---|---|---|---|---|---|---|
| GH-2 | OPEN | Git 自动同步无法确认排除项时停止并提示（`todo` #37、#16） | `6cfbac66` / `27ef6232`；`c102abf2` / `4e8f5760` | 已发版（`v0.15.0`） | [gitSync 单测](../../../tests/unit/workspace/gitSync.test.js)、[gitSync 集成](../../../tests/integration/workspace/gitSync.test.js)、[todo](../../../todo) #16/#37 | 无代码缺口；待人工复核后关闭 Issue |
| GH-3 | OPEN | 核对 MCP 写操作的自动确认与撤销范围（`todo` #7） | `d55d0228` / `1505c1b7` | 已发版（`v0.15.0`） | [agentCall 单测](../../../tests/unit/runtime/agentCall.test.js)、[mcp backend 集成](../../../tests/integration/mcp/backend.test.js)、[mcp README](../../../src/core/mcp/README.md)、[todo](../../../todo) #7 | 无代码缺口；待人工复核后关闭 Issue |
| GH-4 | OPEN | 限制 VSIX 打包范围并收紧发布权限（`todo` #29A/#29B） | 29A `f0772147`；29B `4efc5705` / `27ed56d3` | 已发版（29B `v0.15.0`；29A `v0.16.0`） | [verify-vsix.js](../../../scripts/verify-vsix.js)、[vsixPackage 契约](../../../tests/contract/vsixPackage.test.js)、[workflows 契约](../../../tests/contract/workflows.test.js)、[todo](../../../todo) #29 | 已有包清单闸门与本地解包加载校验；缺少干净环境在 VS Code 中交互安装并打开工程读章的实测记录，待人工确认后关闭 Issue |
| GH-5 | OPEN | 停止分发失效的自动写章技能，说明现有替代方式（`todo` #6） | `a12a57ce` | 已发版（`v0.15.0`） | [novelwarden-cli SKILL](../../../skills/novelwarden-cli/SKILL.md)、[removedFeatureText 契约](../../../tests/contract/removedFeatureText.test.js)、[cliSkillSync 契约](../../../tests/contract/cliSkillSync.test.js)、[验证规范](../../verification.md) | 无代码缺口；待人工复核后关闭 Issue |
| GH-6 | CLOSED | WebUI 浏览单章履历和全书检测结果 | `06abfe8c` / `dc0b40d2`（文档状态 `831bf204`） | 已发版（`v0.15.0`） | [GH-6 验收记录](2026-12-27-gh-6-verification.md)、[chapterLedger 集成](../../../tests/integration/views/chapterLedger.test.js)、[chapterLedger DOM](../../../tests/dom/standalone/chapterLedger.test.js) | 无；`831bf204` 已更新设计稿与索引，本次复核无误 |
| GH-7 | CLOSED | 查看章节、细纲、角色和设定的改动影响 | `09294493` / `e02a871a` | 已发版（`v0.16.0`） | [GH-7 验收记录](2026-12-27-gh-7-verification.md)、[impactPreview 集成](../../../tests/integration/controller/impactPreview.test.js)、[impactPreview DOM](../../../tests/dom/view/impactPreview.test.js) | 无 |
| GH-8 | CLOSED | 在章节列表按卷、章名和同步状态筛选 | `4a8feb39` / `4eacf6ba` | 已发版（`v0.16.0`） | [GH-8 验收记录](2026-12-27-gh-8-verification.md)、[chapterFilter DOM](../../../tests/dom/standalone/chapterFilter.test.js) | 无 |
| GH-9 | CLOSED | 汇总全书需要核对的事项并跳回原处 | `079b7dcd` / `58bbba8e` | 已合入未发版 | [GH-9 验证记录](2026-12-28-gh-9-verification.md)、[reviewSummaryCore 单测](../../../tests/unit/view/reviewSummaryCore.test.js)、[reviewSummary DOM](../../../tests/dom/standalone/reviewSummary.test.js) | 尚未包含在正式 Release，待下次发版 |
| GH-10 | CLOSED | 在 WebUI 预览并恢复回收站文件 | `1b72c3a1` / `5eab2254` | 已发版（`v0.17.0`） | [GH-10 验收记录](2026-12-27-gh-10-verification.md)、[trash 工作区集成](../../../tests/integration/workspace/trash.test.js)、[trash 控制器集成](../../../tests/integration/controller/trash.test.js)、[trash DOM](../../../tests/dom/view/trash.test.js) | 无 |
| GH-11 | CLOSED | 按卷或章号范围预览并导出 TXT | `d2078c24` / `cfb0ae14` | 已合入未发版 | [GH-11 验证记录](2026-12-28-gh-11-verification.md)、[exportBook 集成](../../../tests/integration/controller/exportBook.test.js)、[exportBook DOM](../../../tests/dom/view/exportBook.test.js) | 尚未包含在正式 Release，待下次发版 |
| GH-12 | CLOSED | 批注支持标记已解决和重新打开 | `622a70b1` / `c8715bf5` | 已合入未发版 | [GH-12 验证记录](2026-12-27-gh-12-verification.md)、[annotation 单测](../../../tests/unit/model/annotation.test.js)、[annotations 集成](../../../tests/integration/features/annotations.test.js)、[annotations DOM](../../../tests/dom/standalone/annotations.test.js) | 尚未包含在正式 Release，待下次发版 |
| GH-13 | CLOSED | 查看分卷字数、章节长度和每日写作趋势 | `6049d6cd` / `83049d98` | 已合入未发版 | [GH-13 验收记录](2026-12-27-gh-13-verification.md)、[writingStats 单测](../../../tests/unit/editor/writingStats.test.js)、[statsOverview DOM](../../../tests/dom/standalone/statsOverview.test.js) | 尚未包含在正式 Release，待下次发版 |

## 三、本轮「稿件安全与作者审稿」16 件任务核对（A1–D2）

以下 15 件已合入 `main` 的改动均在 `v0.17.0`（`2afb590b`）之后，**目前均未发版**；D2 本件在分支 `iterate-16` 准备中，尚未合入 `main`。

| 任务 | 优先级 | 关联 Issue | 合入提交（功能 / Merge） | 当前状态 | 自动化与文档证据 | 仍缺条件 |
|---|---|---|---|---|---|---|
| A1 | P0 | GH-14（CLOSED） | `cfee2b24` / `5357dad2` | 已合入未发版 | [reconnect DOM](../../../tests/dom/standalone/reconnect.test.js) | 待正式发版 |
| A2 | P1 | GH-15（CLOSED） | `f9c9b9dc` / `e7b15b69` | 已合入未发版 | [candidateCleanup 集成](../../../tests/integration/features/candidateCleanup.test.js) | 待正式发版 |
| A3 | P1 | GH-16（CLOSED） | `ef6a740c` / `40d3cc3c` | 已合入未发版 | [exportBook 功能集成](../../../tests/integration/features/exportBook.test.js)、[exportBook 控制器集成](../../../tests/integration/controller/exportBook.test.js)、[exportBook DOM](../../../tests/dom/view/exportBook.test.js) | 待正式发版 |
| A4 | P1 | GH-17（CLOSED） | `1c17609c` / `a0a8a64e` | 已合入未发版 | [trash 工作区集成](../../../tests/integration/workspace/trash.test.js)、[trash 控制器集成](../../../tests/integration/controller/trash.test.js)、[trash DOM](../../../tests/dom/view/trash.test.js) | 待正式发版 |
| B1.1 | P0 | — | `35cab551` / `c3b4a76b` | 已合入未发版 | [candidateReview 集成](../../../tests/integration/controller/candidateReview.test.js)、[workspaceHub 单测](../../../tests/unit/shells/workspaceHub.test.js) | 待正式发版 |
| B1.2 | P0 | — | `440245cd` / `8a7b25c5` | 已合入未发版 | [candidateReview DOM](../../../tests/dom/standalone/candidateReview.test.js) | 待正式发版 |
| B1.3 | P0 | — | `b2fc9787` / `1c8fcce1` | 已合入未发版 | [versionDiffCore 单测](../../../tests/unit/editor/versionDiffCore.test.js)、[candidateReview 集成](../../../tests/integration/controller/candidateReview.test.js)、[candidateReview DOM](../../../tests/dom/standalone/candidateReview.test.js) | 待正式发版 |
| B1.4 | P0 | — | `a87d253c` + `7bb6ac5a` / `b40a412d` | 已合入未发版（部分平台待实测） | [candidateReview 集成](../../../tests/integration/controller/candidateReview.test.js)、[candidateReview DOM](../../../tests/dom/standalone/candidateReview.test.js)、[workspaceHub 单测](../../../tests/unit/shells/workspaceHub.test.js) | 待正式发版；Android 真机（本机与远程模式）实测尚未执行 |
| B2.1 | P0 | — | `4c4f3cce` / `28909ebd` | 已合入未发版 | [candidateReviewAction 集成](../../../tests/integration/features/candidateReviewAction.test.js)、[candidateReview 集成](../../../tests/integration/controller/candidateReview.test.js) | 待正式发版 |
| B2.2 | P0 | — | `d39f81c8` + `ff07b273` / `af56ff2b` | 已合入未发版 | [candidateReview DOM](../../../tests/dom/standalone/candidateReview.test.js)、[socket DOM](../../../tests/dom/standalone/socket.test.js) | 待正式发版 |
| B2.3 | P0 | — | `e97af520` / `685283e3` | 已合入未发版 | [candidateReview 集成](../../../tests/integration/controller/candidateReview.test.js)、[candidateReview DOM](../../../tests/dom/standalone/candidateReview.test.js)、[candidate E2E](../../../tests/e2e/standalone/candidate.test.js)、[candidateIsolation 契约](../../../tests/contract/candidateIsolation.test.js) | 待正式发版 |
| B3 | P1 | — | `abb59ffa` / `e1a9c5b8` | 已合入未发版 | [trash 工作区集成](../../../tests/integration/workspace/trash.test.js)、[trash 控制器集成](../../../tests/integration/controller/trash.test.js)、[trash DOM](../../../tests/dom/view/trash.test.js) | 待正式发版 |
| C1 | P1 | — | `f7a3dffc` / `873bd780` | 已合入未发版 | [continuityReview 集成](../../../tests/integration/views/continuityReview.test.js)、[reviewSummaryCore 单测](../../../tests/unit/view/reviewSummaryCore.test.js)、[reviewSummary DOM](../../../tests/dom/standalone/reviewSummary.test.js) | 待正式发版；旧章批量回填与区分主动留空不在本轮范围 |
| C2 | P1 | — | `dae151b3` / `6468f719` | 已合入未发版（部分平台待实测） | [workspaceStatusCore 单测](../../../tests/unit/view/workspaceStatusCore.test.js)、[workspaceStatus DOM](../../../tests/dom/standalone/workspaceStatus.test.js) | 待正式发版；Android 真机（本机与远程模式）实测尚未执行，目前仅浏览器模拟与 DOM/单测验证 |
| D1 | P2 | 对应 `todo` #35 | `dc252098` / `fd979e0f` | 离线部分已合入未发版；`todo` #35 仍待实测 | [eval-discuss-prefix-cache.js](../../../scripts/eval-discuss-prefix-cache.js)、[discussPrefixCacheEval 集成](../../../tests/integration/context/discussPrefixCacheEval.test.js)、[D1 实验与模板](2026-12-31-discuss-prefix-cache-experiment.md)、[离线取证原稿](2026-12-27-discuss-prefix-cache-eval.md) | 缺少真实服务商缓存用量解析与付费 A/B 实测，离线前缀比例不得换算为节省金额 |
| D2 | P2 | — | 本件（分支 `iterate-16`，待合入） | 尚未合入 `main` | 本核对清单及同步更新的设计稿状态、索引与 `todo` | 待审阅合入 `main` |

## 四、设计稿与索引复核记录

| 文档 | 核对结果 |
|---|---|
| [2026-12-27-chapter-ledger-design.md](2026-12-27-chapter-ledger-design.md) | 复核通过：`831bf204` 已更新为 `06abfe8c` 实现并附 [GH-6 验收记录](2026-12-27-gh-6-verification.md)，与 `v0.15.0` 一致 |
| [2026-12-27-candidate-review-design.md](2026-12-27-candidate-review-design.md) | 本次已更新：由「待实现」改为「B1.1–B2.3 已合入 `main`（未发版），Android 真机待实测」 |
| [2026-12-27-brief-continuity-review-design.md](2026-12-27-brief-continuity-review-design.md) | 本次已更新：补充 C1（`f7a3dffc`）已在 `main` 落地全书「需核对」连续性事实定位（未发版）；旧章回填仍待定 |
| [2026-12-28-manuscript-safety-plan.md](2026-12-28-manuscript-safety-plan.md) | 本次已更新：头部补充指向本核对清单的链接 |
| [docs/design/README.md](../README.md) | 本次已更新：同步上述设计稿状态，并补齐本核对清单、D1 实验文档及 GH-6 至 GH-13 验收记录索引 |
| [todo](../../../todo) | 本次已复核并更新：保留原 1–38 编号，#35 维持「部分完成 / 待实测」并补充 D1（`dc252098`）入口，#38 维持「待办」 |

## 五、待人工确认的剩余事项清单

1. **GitHub 开放 Issue 处理（由作者确认后再操作）**：
   - 可按已发版证据核对关闭：`GH-2`、`GH-3`、`GH-5`（均已于 `v0.15.0` 发版，测试与契约齐全）。
   - 需先确认是否补干净环境 VS Code 安装实测再关闭：`GH-4`（29B 于 `v0.15.0`、29A 于 `v0.16.0` 发版，已有 VSIX 包清单闸门与本地解包加载校验）。
2. **集中发版**：`v0.17.0`（`2afb590b`）之后的 GH-9、GH-11、GH-12、GH-13 与本轮 A1–D1 均仅在 `main`，待全量门禁与版本号确认后按 [验证规范](../../verification.md) 发版。
3. **未实测平台补测**：B1.4 与 C2 的 Android 真机（本机与远程模式）及桌面壳安装包，本机缺工具链时先经 CI `android.yml` / `app.yml` 出包再实测。
4. **`todo` 剩余两项**：
   - `#35`（部分完成 / 待实测）：先补齐 `TokenUsage`、`openaiProvider.ts`、`anthropicProvider.ts` 缓存字段解析，再由作者确认模型、调用上限、费用上限与盲评判据后执行真实 A/B 实测。
   - `#38`（待办）：候选稿目录镜像正文路径改造与旧目录迁移，尚未排期。
