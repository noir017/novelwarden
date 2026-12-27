# GH-10 验收记录：WebUI 回收站查找、预览与恢复

- 对应需求：评审稿 C1（误删文件在界面里可直接查找、预览并恢复，细纲恢复区分文件本身与关联叙事线规划）
- 分支：`iterate-17`
- 范围：按原路径和删除时间查找 `.trash/` 文件并预览可读文本（安全处理二进制与超大文件）；恢复前明确列出目标路径、实际可恢复内容与不可恢复/不级联关联内容；目标已存在或编辑器存在未保存修改（`dirty`）时中止提示、绝不覆盖；不提供任何永久删除或清空回收站入口（红线第 6 条）；恢复仅经 `src/core/workspace/` 写入网关执行，失败时保留原回收站文件以便重试。

## 改动摘要

- 协议层：`src/core/protocol/trash.ts`、`src/core/protocol/{in,out,index}.ts`、`media/src/protocol.ts`
  - 新增 `listTrash` / `previewTrash` / `restoreTrash` 与 `trashList` / `trashPreview` / `trashRestored`，不包含任何永久删除或清空回收站消息。
- 工作区与唯一写入网关：`src/core/workspace/trash.ts`、`src/core/workspace/index.ts`、`src/core/workspace/README.md`
  - `trash.ts` 只读扫描 `.trash/`：按 `Math.max(stat.mtimeMs, stat.ctimeMs)` 计算删除时间，解析重名后缀 `-2` 还原原路径；文本预览经 `decodeFileText` 解码（支持 UTF-8/GBK），二进制文件安全标记 `binary`，超过 64 KB 显式标记 `truncated` 并提示前端。
  - 恢复范围分析区分细纲文件本身（含文件内 `## 叙事线` 小节）与外部叙事线定义（`.novelwarden/threads/<名>.md`）及关联叙事线规划，明确列出「实际可恢复」与「不会级联恢复 / 需手动确认」，绝不虚假宣称恢复外部叙事线规划。
  - `Workspace.restoreFromTrash(trashRel, targetRel)` 经 `guardCreate` + `copyOnDisk(..., COPYFILE_EXCL)` + `unlinkOnDisk` 原子写入，不覆盖既有文件；复制或校验失败时保留 `.trash/` 原文件完好。
- 控制器：`src/core/controller/trash.ts`、`src/core/controller/index.ts`
  - 恢复前校验 `busy`（长任务运行中）、`dirty`（未保存修改）与目标路径存在性，不满足条件时中止并返回明确提示；恢复成功后刷新工程树并广播 `trashRestored`。
- 前端界面与入口：`media/src/view/trash.ts`、`media/src/css/view/trash.css`、`media/src/css/view.css`、`media/src/view/{index,menubar,phoneBar}.ts`、`media/src/view/project/index.ts`、`src/shells/shared/{icons,panes}.ts`
  - 入口覆盖桌面端工程页签条 `♻`（位于 `⚑` 存档点左侧）、菜单栏 `文件 → 回收站…`、以及移动端底栏 `更多 → 工程 → 回收站`。
  - 弹窗复用 `providerModal`，支持原路径搜索（IME 组字安全）、删除时间筛选（全部 / 24 小时 / 7 天 / 30 天）、排序（最新 / 最早 / 路径）、文本预览、可恢复/不可恢复范围清单、冲突/未保存阻断提示、两步确认恢复，以及移动端列表↔详情切换；全程无永久删除或清空按钮。
- 回归测试：`tests/integration/workspace/trash.test.js`、`tests/integration/controller/trash.test.js`、`tests/dom/view/trash.test.js`，并同步更新工程页签条、存档点按钮相对位置与手机「更多」菜单断言（`tests/dom/view/projectTree.test.js`、`tests/dom/view/checkpoints.test.js`、`tests/dom/standalone/mobileNav.test.js`）。

## 自动化测试结果

1. 专项回归（工作区 + 控制器 + 前端 DOM）：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'node scripts/build-media.js && node --test --test-reporter=./tests/reporters/quiet.mjs tests/integration/workspace/trash.test.js tests/integration/controller/trash.test.js tests/dom/view/trash.test.js'`
   - 结果：`✓ 通过 7，7 条，1.6s`
2. 类型检查与全量 Node 测试（含契约测试 `gatewayWrites.test.js`）：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'npm run typecheck && npm run test:node'`
   - `npm run typecheck`：`tsc --noEmit && tsc --noEmit -p media/tsconfig.json` 零错误
   - `npm run test:node`：`✓ 通过 8190 / 跳过 5，8195 条，238.5s`（0 失败）
3. 独立版 E2E（本机 Bun）：
   - `PATH="$HOME/.bun/bin:$PATH" OFFLOAD=0 npm run test:e2e`
   - 结果：`132 pass, 0 fail`（3 files，27.42s）

## 真实浏览器验证（桌面端 + 移动端）

使用合成工程（含 5 份 `.trash/` 文件：细纲 `summaries/003-入城.md` 含已删除叙事线 `暗阁线`、无叙事线小节的细纲 `summaries/002-渡江.md`、与现存正文冲突的 `chapters/001-开篇.txt`、可正常恢复的 `chapters/004-暗巷.txt`、以及二进制样本）在独立版 WebUI 上完成实测：

- 桌面端（1280×800）：
  - 打开回收站显示全部 5 项，输入 `003` 精确筛出 `summaries/003-入城.md`。
  - 预览细纲 `003-入城.md` 时，清晰区分「实际可恢复（细纲文件及文件内 `## 叙事线` 记录）」与「不会级联恢复（缺失外部叙事线定义 `暗阁线` 及关联规划）」；页面无任何永久删除或清空按钮。
  - 选中与现存正文同名的 `chapters/001-开篇.txt` 时，展示目标已存在警告并禁用恢复按钮，未覆盖原文件。
  - 选中 `chapters/004-暗巷.txt` 经两步确认完成恢复：目标正文重新落盘、`.trash/` 原文件移除，列表计数由 5 更新为 4。
- 移动端（`--mobile`）：
  - 经底栏 `更多 → 回收站` 打开弹窗，列表页与详情页均无横向溢出（`scrollOverflow: false`、`modalOverflow: false`）。
  - 预览 `summaries/002-渡江.md` 正确展示细纲范围提示，点击 `← 返回列表` 正常切回列表视图。

脱敏截图存档：

- `docs/screenshots/gh-10/desktop-plot-preview.png`
- `docs/screenshots/gh-10/desktop-conflict.png`
- `docs/screenshots/gh-10/mobile-list.png`
- `docs/screenshots/gh-10/mobile-detail.png`
