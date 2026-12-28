# GH-11 验证记录：支持按全书、单卷或起止章号预览并导出 TXT

## 改动摘要

- **协议层**（`src/core/protocol/exportBook.ts`、`in.ts`、`out.ts`、`index.ts`、`media/src/protocol.ts`）：新增 `previewExportBook` / `runExportBook` 与 `exportBookPreview` / `exportBookDone` 消息及范围类型 `ExportBookScope`（`all` / `volume` / `range`）。
- **功能层**（`src/core/features/exportBook.ts`、`src/core/features/README.md`）：引入 `prepareExportBook` 共享计算路径，确保预览与实际导出 TXT 范围、跳过的空章列表、字数与输出路径完全一致；新增 `previewExportBook`、`executeExportBook`、`exportFileName`、`exportTargetRel`、`sanitizeExportScope`、`volumeOfChapter`，保留 `exportBookText(project, opts?)` 向后兼容；所有落盘统一走 `Workspace.writeExport`，目标文件已存在且未传 `overwrite: true` 时返回 `needsConfirm: true`（遵守第 3、7 条约束）。
- **控制器层**（`src/core/controller/exportBook.ts`、`src/core/controller/index.ts`）：路由 `previewExportBook` / `runExportBook`，导出成功后广播常规书库刷新并记日志。
- **前端视图与入口**（`media/src/view/exportBook.ts`、`media/src/css/view/export-book.css`、`media/src/css/view.css`、`media/src/view/index.ts`、`media/src/view/project/index.ts`、`rows.ts`、`menubar.ts`、`phoneBar.ts`）：复用 `providerModal` 提供全书 / 单卷 / 起止章号切换、预览卡片（首尾章、导出章数、总字数、跳过空章列表、当前编辑器未保存修改提醒）、同名文件行内 `alertdialog` 覆盖确认、空范围拦截；兼容原有「导出全文（txt）」入口（默认全书范围），并在章节栏头部、分卷菜单（「导出本卷（txt）…」）、文件菜单与手机端「更多 → 导出 TXT」提供统一入口。

## 自动化测试

- **新增 / 扩展测试**：
  - `tests/unit/features/exportBook.test.js`：文件名规则、范围归一化、起止章号与单卷筛选、跳过空章与未保存修改汇总、空范围 / 非法范围拦截。
  - `tests/integration/features/exportBook.test.js`：全书兼容输出、单卷 / 范围落盘严格不越界、同名文件未确认拦截与确认覆盖、空范围不写盘。
  - `tests/integration/controller/exportBook.test.js`：`previewExportBook` / `runExportBook` 消息往返、未保存路径透传、确认覆盖链路。
  - `tests/dom/view/exportBook.test.js`：弹窗预览渲染、同名覆盖确认取消/确认、空范围禁用、范围输入框失焦不重复触发预览、各入口触发；同步更新 `tests/dom/standalone/mobileNav.test.js` 与 `tests/dom/view/volumes.test.js` 菜单项断言。
- **全量三段验证结果**：
  - `npm run typecheck`（`offload run`）：零错误（`tsc --noEmit && tsc --noEmit -p media/tsconfig.json`）。
  - `npm run test:node`（`offload run`）：通过 `8247` / 跳过 `5`，共 `8252` 条，0 失败（282.3s）。
  - `node scripts/embed-media.js && OFFLOAD=0 npm run test:e2e`（本机 Bun）：`132 pass / 0 fail`（3 files，13.58s）。

## 真实浏览器验证（合成测试书《灯塔纪事》）

临时启动独立版服务（`127.0.0.1:36911`，隔离临时目录 `/tmp/nw-gh11-verify`，验完已停进程并删除），以 `playwright-cli` 验证桌面端（1280×800）与手机端（360×780，`--mobile`）：

- **桌面端（1280×800）**：
  - 编辑第 2 章制造未保存改动后打开「导出 TXT」：全书预览正确显示目标路径 `导出/灯塔纪事.txt`、首尾章 `第一章 潮声 → 第四章 暗礁`、跳过空章 `第三章 空章` / `第五章 未写` 与未保存修改提醒 `第二章 灯火`（[desktop-preview-all.png](../../screenshots/gh-11/desktop-preview-all.png)）。
  - 切换单卷「第一卷」首次导出生成 `导出/灯塔纪事-第一卷.txt`（仅含第一卷第 2 章正文，无越界）；再次点击弹出 `alertdialog` 同名覆盖确认框，点「取消」关闭确认框、点「确认覆盖」成功覆盖（[desktop-overwrite-confirm.png](../../screenshots/gh-11/desktop-overwrite-confirm.png)）。
  - 切换起止章号 `1–2` 导出生成 `导出/灯塔纪事-第1-2章.txt`（核对磁盘内容与预览一致，仅含第 1–2 章及卷标，正文段落格式保留；[desktop-range-exported.png](../../screenshots/gh-11/desktop-range-exported.png)）。
  - 输入空范围 `10–12`：显示拦截提示「第 10–12 章内没有章节，没有可导出的。」并禁用导出按钮，磁盘未生成文件。
  - 验证中发现并修复：范围输入框在防抖预览完成后失焦触发 `change` 会重复拉起预览导致紧随其后的导出点击被禁用状态吞掉，已在 `onRangeCommit` 中跳过未变更值的重复请求并补充 DOM 回归断言。
  - Console errors：`0`；Page errors：`0`。
- **手机端（360×780，`--mobile`）**：
  - 经底部「更多 → 导出 TXT」打开弹窗，预览卡片自适应单列，`innerWidth = 360`、`docScrollWidth = 360`、`modalRight = 349`、`modalOverflowX = false`（[mobile-preview.png](../../screenshots/gh-11/mobile-preview.png)）。
  - Console errors：`0`；Page errors：`0`。
