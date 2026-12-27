# GH-6 验收记录：WebUI 浏览章节履历

- 对应设计稿：`docs/design/specs/2026-12-27-chapter-ledger-design.md`
- 分支：`iterate-10`
- 范围：单章履历详情、全书履历总览、入口与权限门控、版本比对与未保存提示、错行/读失败隔离、移动端适配、只读与隔离不变量。

## 改动摘要

- 协议与视图：`src/core/protocol/chapterLedger.ts`、`src/core/protocol/{in,out,index}.ts`、`media/src/protocol.ts`、`src/core/views/ledger.ts`、`src/core/controller/index.ts`
  - 新增 `requestLedgerOverview` / `ledgerOverview` 与 `requestChapterLedger` / `chapterLedger`。
  - `readChapterLedger(..., { fresh: true })` 显式透传正文重读失败（`textError`），不再把缓存指纹当成可靠比对依据；详情与总览据此输出 `versionState: 'unknown'` 与错误提示。
- 前端与样式：`media/src/globals.ts`、`media/src/view/project/{index,rows}.ts`、`media/src/editor/{chapterLedger,index}.ts`、`media/src/css/standalone.css`、`media/src/css/standalone/{ledger,narrow}.css`
  - 入口受内置编辑器能力（`nf-ledger-query`）门控；「正文」分组标题旁常驻「履历」按钮，已有正文的章行右键/长按提供「章节履历」，仅细纲无正文的章不出现该菜单项。
  - 单章详情：顶部按 `kind` 汇总最新记录（点击可筛选），下方倒序分页（首屏 20 条 + 「加载更早记录」），展开显示完整字段与 `data`（纯文本防 XSS）；支持「打开正文」、未保存/保存后提示、返回保留筛选与滚动位置。
  - 全书总览：按章号升序去重计数，支持章号范围、`kind`、`status`、`versionState` 组合筛选（`status`/`versionState` 依赖 `kind` 且要求命中的是同一条最新记录）；移动端折叠筛选区并保留已选条件条。
- 回归测试：`tests/integration/views/chapterLedger.test.js`、`tests/dom/standalone/chapterLedger.test.js`

## 自动化测试结果

1. 专项回归（履历集成 + 独立版 DOM + 隔离契约 + MCP ledger 工具）：
   - `tests/integration/views/chapterLedger.test.js`、`tests/dom/standalone/chapterLedger.test.js`、`tests/contract/ledgerIsolation.test.js`、`tests/integration/tools/ledger.test.js`
   - 结果：`✓ 通过 50，50 条，2.7s`
2. 全量三段验证：
   - 命令：`PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'npm run typecheck && npm run test:node' && PATH="$HOME/.bun/bin:$PATH" OFFLOAD=0 npm run test:e2e`
   - `npm run typecheck`：`tsc --noEmit && tsc --noEmit -p media/tsconfig.json` 零错误
   - `npm run test:node`：`✓ 通过 7825 / 跳过 3，7828 条，223.0s`
   - `npm run test:e2e`：`118 pass, 0 fail`（2 files，12.13s）

## 真实浏览器验证（桌面端 + 移动端）

使用合成测试工程在独立版 WebUI 上完成端到端交互与视觉验收：

- 桌面端（1280×800）：
  - 核对「履历」入口、无正文细纲章隐藏右键项、有正文已写章直达单章详情。
  - 组合筛选 `zhuque + high` 排除被旧记录误匹配的第 1 章，命中 `[2, 4]`（`符合条件 2 章`），同时保留第 3 章读失败告警。
  - 详情展开全部字段；修改正文未保存时显示「有未保存的修改，当前结果按已保存的正文比对」；保存后显示「正文已保存，请刷新比对」；刷新后版本关系变为「与现稿不同」，恢复原文保存刷新后回到「与现稿一致」。
- 移动端（`--mobile`）：
  - 默认折叠筛选栏，展开筛选 `zhuque + 与现稿不同` 后顶部显示 `已选：朱雀检测 · 与现稿不同`。
  - 进入第 4 章验证首屏 20 条 → 点击「加载更早记录」扩至 25 条 → 展开第 21 条记录并正确折行 → 返回全书总览保留原筛选条件。

脱敏截图存档：

- `docs/screenshots/gh-6/desktop-overview.png`
- `docs/screenshots/gh-6/desktop-detail.png`
- `docs/screenshots/gh-6/mobile-overview.png`
- `docs/screenshots/gh-6/mobile-detail.png`
