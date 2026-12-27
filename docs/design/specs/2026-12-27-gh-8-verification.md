# GH-8 验收记录：章节列表组合筛选

- 对应需求：评审稿 B3（长篇工程直接找到某卷待同步章节），先于 GH-9 实现
- 分支：`iterate-15`
- 范围：按卷、章号或标题、同步状态（未写正文 / 待同步 / 已同步）组合筛选；无匹配清空并恢复原卷展开状态与列表位置；桌面/手机打开章节再返回保留条件；保存或同步后随最新状态更新；连续输入与输入法组字不丢焦点。

## 改动摘要

- 状态与筛选模块：`media/src/view/project/treeState.ts`、`media/src/view/project/chapterFilter.ts`、`media/src/view/project/tabs.ts`
  - 新增前端状态 `chapterView`（`volume`、`query`、`stage`），纯前端维护、不发后端请求；`stage` 直接沿用 `PlotStage`（`empty` 未写正文 / `unsynced` 待同步 / `synced` 已同步）。
  - 筛选栏挂在 `plots` 分组常驻 `toolbar` 槽中（`groups.ts` 新增可选 `toolbar`），推树与连续输入期间不替换 `<input>` 节点，并配合 IME 组字保护与焦点兜底。
  - 首次进入筛选态时记录 `#projectBody.scrollTop`，退出筛选态时恢复列表位置并同步页签滚动缓存。
- 列表渲染与装配：`media/src/view/project/groups.ts`、`media/src/view/project/rows.ts`、`media/src/view/project/index.ts`、`media/src/view/project/README.md`
  - `buildChapterRows` / `buildVolumeRows` 支持传入 `match`：筛选时仅渲染含匹配章的卷并强制展开（不改动 `foldedVolumes`，清空后恢复原有折起/展开状态）。
  - 无匹配时展示「没有匹配的章节」与「清空筛选」按钮，一键清空全部条件并恢复原卷展开状态与列表位置。
- 样式与触屏适配：`media/src/css/view/project.css`、`media/src/css/standalone/touch.css`
  - 桌面窄侧栏与移动端自适应折行，触屏下放大下拉框、输入框与状态切换按钮点击区域。
- 回归测试：`tests/dom/standalone/chapterFilter.test.js`

## 自动化测试结果

1. 专项回归（章节筛选 + 分卷 + 列表滚动）：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'node scripts/build-media.js && node --test --test-reporter=./tests/reporters/quiet.mjs tests/dom/standalone/chapterFilter.test.js tests/dom/view/volumes.test.js tests/dom/standalone/chapterListScroll.test.js'`
   - 结果：`✓ 通过 31，31 条，4.6s`
2. 类型检查与契约测试：
   - `PATH="$HOME/.local/bin:$PATH" offload run -- sh -c 'npm run typecheck && npm run test:contract'`
   - `npm run typecheck`：`tsc --noEmit && tsc --noEmit -p media/tsconfig.json` 零错误
   - `npm run test:contract`：`✓ 通过 172，172 条，4.9s`
3. 全量 DOM 回归：
   - `tests/dom/view/**/*.test.js`：`✓ 通过 741，741 条，38.3s`
   - `tests/dom/standalone/[a-f]*.test.js`：`✓ 通过 492，492 条，31.5s`
   - `tests/dom/standalone/[g-p]*.test.js`：`✓ 通过 366，366 条，22.3s`
   - `tests/dom/standalone/[q-z]*.test.js`：`✓ 通过 513，513 条，39.1s`
   - 合计：`2112 / 2112` 通过
4. 独立版 E2E（本机 Bun）：
   - `PATH="$HOME/.bun/bin:$PATH" OFFLOAD=0 npm run test:e2e`
   - 结果：`132 pass, 0 fail`（3 files，12.78s）

## 真实浏览器验证（桌面端 + 移动端）

使用合成多卷工程（12 章，含未分卷、第一卷、第二卷、空卷第三卷，覆盖未写正文 / 待同步 / 已同步三种状态）在独立版 WebUI 上完成实测：

- 桌面端（1280×800）：
  - 先折起「第一卷」，再组合筛选「第二卷 + 待同步」，命中 2 章（`第 8 章 · 北塔密谈`、`第 10 章 · 赤星照野`，显示 `匹配 2 / 12 章`）。
  - 打开第 8 章正文后切到「角色」页签再切回「正文」，筛选条件与结果完整保留。
  - 筛选输入框连续键入「北」「塔」，焦点始终保持在输入框并实时缩窄为 `第 8 章 · 北塔密谈`。
  - 输入无匹配词显示「没有匹配的章节」与「清空筛选」；点击清空后恢复「第一卷」原折起状态（`▸`）与列表位置。
  - 筛选「第一卷 + 待同步」（初始 2 章）时将第 3 章细纲标记为已同步并落盘，前端收到推送后即时更新为 1 章（`第 4 章 · 夜访青石巷`，`匹配 1 / 12 章`）。
- 移动端（`--mobile`）：
  - 折起「第一卷」后组合筛选「第二卷 + 待同步」，命中 2 章。
  - 点击第 8 章进入正文编辑层（`body.editor-open`），再点底栏「章节」返回，筛选条件与 2 条结果完整保留。
  - 连续输入无匹配词不丢焦点并展示无匹配提示，点击「清空筛选」后恢复「第一卷」折起状态。

脱敏截图存档：

- `docs/screenshots/gh-8/desktop-filtered.png`
- `docs/screenshots/gh-8/desktop-empty.png`
- `docs/screenshots/gh-8/mobile-filtered.png`
- `docs/screenshots/gh-8/mobile-empty.png`
