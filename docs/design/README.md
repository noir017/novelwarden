# 设计文档总索引

本目录收录 Novelwarden 的架构与功能设计稿。**当下实现与约束的唯一真相以以下文档与源码为准**：

- 项目总览与代理约定：[AGENTS.md](../../AGENTS.md)
- 1–29 条行为约束（固定编号锚点）：[docs/CONSTRAINTS.md](../CONSTRAINTS.md)
- 产品功能与使用手册：[README.md](../../README.md)
- 旧工程手工迁移指南（一类信息一个写入处）：[docs/migration/single-source.md](../migration/single-source.md)
- 旧工程迁移指南（名字就是文件名）：[docs/migration/name-from-filename.md](../migration/name-from-filename.md)

## 使用复盘（`specs/`）

- [长篇创作与审稿复盘](specs/2026-12-29-writing-workflow-review.md) 记录跨章衔接、连续性事实、改稿质量和作者审阅中的问题，附证据、修复进度与三个离线实验。

## 迭代计划（`specs/`）

- [Agent 维护全书知识的架构取舍与开发计划](specs/2027-01-01-agent-knowledge-plan.md) 依据 [P0 离线报告](specs/2027-01-01-agent-knowledge-p0-report.md)修订为三轮 14 项，保留按章存储，先改查询、单条事实编辑和旧章复核。Agent 实测待按[验证手册](specs/2027-01-01-agent-knowledge-validation.md)执行。
- [稿件安全与作者审稿](specs/2026-12-28-manuscript-safety-plan.md) 列出四批任务的复现步骤、交付范围与验收条件。
- [交付记录与剩余事项核对清单](specs/2026-12-31-delivery-audit.md) 按 `main` `fd979e0f` 逐项核对 GH-2 至 GH-13 与本轮 16 件任务，区分已发版、已合入未发版与待验证项。

## 当前有效设计稿（`specs/`）

| 文档 | 主题 | 说明 |
|---|---|---|
| [2026-12-27-chapter-ledger-design.md](specs/2026-12-27-chapter-ledger-design.md) | WebUI 章节履历浏览 | 单章履历、全书筛选与正文版本核对（[已实现并验收](specs/2026-12-27-gh-6-verification.md)） |
| [2026-12-27-candidate-review-design.md](specs/2026-12-27-candidate-review-design.md) | 作者审阅章节候选稿 | 章节列表与编辑区入口、手机连续阅读、版本对比、采纳与放弃、跨端刷新（B1.1–B2.3 已合入 `main`、未发版，Android 真机待实测） |
| [2026-12-27-brief-continuity-review-design.md](specs/2026-12-27-brief-continuity-review-design.md) | 写前上下文与审核改进 | 手动同步时交带正文原句的连续性事实，简报提示事实缺口、在旧事实后面接上后来的变化、核对原句，写手与审核员独立查证前文（产品部分已落地，C1 全书核对入口已合入 `main`、未发版，旧章回填待定） |
| [2026-12-27-chapter-candidates-design.md](specs/2026-12-27-chapter-candidates-design.md) | 章节候选稿与代理审改 | 跨会话传稿、匿名盲审、局部修改、版本核验与正式写回；允许多个写手同时交稿（已落地） |
| [2026-12-18-name-from-filename-design.md](specs/2026-12-18-name-from-filename-design.md) | 名字只存一处 | 章、角色卡、设定、叙事线的名字就是文件名；改名只改文件名（工程页与 MCP `rename` 共用），撤销即改回原名；旧工程「整理名字副本」 |
| [2026-12-16-chapter-sliced-cards-design.md](specs/2026-12-16-chapter-sliced-cards-design.md) | 角色卡与设定条目按章切片 | 底稿 + 带章号的「变化」行 + 挂伏笔才揭开的暗设，读侧统一切片，整理任务改了底稿记 `baseThrough` |
| [2026-12-14-workbench-layout-design.md](specs/2026-12-14-workbench-layout-design.md) | 工作台布局改版 | 照多面板工作台布局的思路重排独立版页面：侧栏只放列表、编辑区标签加标题栏、对话挪右侧栏、状态栏与「≡」菜单按钮、三档宽度；附线框稿 |
| [2026-12-12-mcp-domain-abstraction-design.md](specs/2026-12-12-mcp-domain-abstraction-design.md) | MCP 领域抽象重构与外部写作技能解耦 | 对象名 `target` 统一寻址、工具收为 10 个（只留单章 `sync` 调模型）、按小节写入并当场校验、支持分卷，同步瘦身外部写作技能（已于 v0.7.0 落地） |
| [2026-12-02-single-source-design.md](specs/2026-12-02-single-source-design.md) | 一类信息只有一个写入处 | 最新数据模型收口设计（架构、角色卡、设定、叙事线与故事时间单一真相源） |
| [2026-09-29-blueprint-pipeline-design.md](specs/2026-09-29-blueprint-pipeline-design.md) | 设定先行 + 一章一纲生成链路（历史参考） | 早期四层流水线设计；Waves 1–3 已裁剪情节大纲、结构化规划链、批量写章与审稿修稿，现状以 `AGENTS.md` 与各模块 `README.md` 为准 |
| [2026-08-15-agent-architecture-design.md](specs/2026-08-15-agent-architecture-design.md) | Agent 架构改造设计 | 分层思路与写盘网关边界（工具层现已独立至 `src/core/tools/` 与 `src/core/mcp/`，托管 ACP agent 已剥离为独立可选扩展 `extensions/acp/`） |
| [2026-08-04-standalone-web-app-design.md](specs/2026-08-04-standalone-web-app-design.md) | 独立 Web 程序设计 | 共享核心 + 多壳分离（VS Code / 独立 Web / 桌面 / Android） |
| [2026-08-20-empty-window-design.md](specs/2026-08-20-empty-window-design.md) | 空窗口启动页与标题栏菜单 | 独立版工作台空状态、欢迎页与菜单栏设计 |
| [2026-08-08-context-menu-enhancements-design.md](specs/2026-08-08-context-menu-enhancements-design.md) | 右键功能完善设计 | 编辑器、资源管理器与工程页右键交互 |

> 注：`specs/` 中早期的 [2026-08-14-idea-stage-design.md](specs/2026-08-14-idea-stage-design.md) 与 [2026-08-20-volume-layer-design.md](specs/2026-08-20-volume-layer-design.md) 为历史阶段设计参考（相关旧目录结构已在后续链路重构中移除，现状以 `src/core/model/README.md` 为准）。

## 验收与实验记录（`specs/`）

- 讨论页前缀缓存（`todo` #35 / D1，仍待真实模型 A/B 实测）：[离线取证](specs/2026-12-27-discuss-prefix-cache-eval.md)、[可复现对照实验与记录模板](specs/2026-12-31-discuss-prefix-cache-experiment.md)。
- GitHub 事项验收记录：[GH-6 章节履历](specs/2026-12-27-gh-6-verification.md)、[GH-7 改动影响](specs/2026-12-27-gh-7-verification.md)、[GH-8 章节筛选](specs/2026-12-27-gh-8-verification.md)、[GH-9 全书需核对](specs/2026-12-28-gh-9-verification.md)、[GH-10 回收站恢复](specs/2026-12-27-gh-10-verification.md)、[GH-11 分范围导出 TXT](specs/2026-12-28-gh-11-verification.md)、[GH-12 批注已解决](specs/2026-12-27-gh-12-verification.md)、[GH-13 写作统计与目标](specs/2026-12-27-gh-13-verification.md)。

## 历史归档（`archive/`）

已合入的历史分期施工计划与已撤下方案统一归档在 `docs/design/archive/`（已通过仓库根 [`.ignore`](../../.ignore) 排除出 ripgrep 默认检索，避免日常查阅误读过时路径）：

- `archive/plans/`：2026-08 至 2026-11 的 41 份已完结施工计划（双形态改造、Agent 五期、蓝图流水线一至七期、拆书、写作技能、设定名录、存档点、叙事线与故事时间、上下文分层等）。
- `archive/less-ai-tone/`：早期已撤下的去 AI 味技能原文归档。
