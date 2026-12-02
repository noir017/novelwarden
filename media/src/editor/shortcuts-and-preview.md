# 快捷键、Markdown 预览、外观与专注

返回上级：[editor 编辑器说明](README.md) · [media 前端总览](../../README.md)

## 快捷键（`editor/shortcuts.ts`）

快捷键的唯一一张表：每一条写着键（`Mod+Shift+F` 这样，`Mod` 是 Windows / Linux 的 Ctrl、Mac 的 ⌘）、做什么、分组、生效范围、补充说明（浏览器拦不住的写在这里）、菜单上哪一项写着它（`menu`）。纯数据加几个纯函数、零 DOM、没有模块状态（`tests/unit/editor/shortcuts.test.js` 钉着：不撞键、每条写全、按平台写、按法怎么认、筛选）。

- **生效范围四档**：`global` 哪里都行（焦点在对话输入框里也认：保存、转到、全书查找、专注、快捷键一览……）；`workbench` 编辑区里或页面上——焦点在对话输入框这类别的输入框里时不拦，留给浏览器（查找、F3、上一章 / 下一章、预览；该给哪一块用 `api.ts` 的 `paneForShortcut`）；`editor` 光标在正文里（`addKeyHandler`，组字中途收不到）；`context` 某个面板开着时或某个页面上（必须写 `where`：查找框里的回车、补全框里的方向键、文件页树上的 Ctrl+C……）。前三档会同时收到同一下按键，三档之间一种按法只许归一条；`context` 在同一个 `where` 里不许重。
- **新增快捷键**：先在表里加一条（菜单上也写着它就填 `menu`），再去处理按键的模块里认它——能用 `matchesShortcut(e, id)` 就用它：它不许多按修饰键（`Ctrl+Shift+S` 不是 `Ctrl+S`，`Ctrl+Alt+S` 也不是——AltGr 在一些键盘上就是 Ctrl+Alt），表与处理才对得齐。挑键之前先看表里有没有撞的、浏览器拦不拦得住：Chrome 的 `Ctrl+W` / `Ctrl+N` / `Ctrl+T` / `Ctrl+Tab` / `Ctrl+PageUp` / `Ctrl+PageDown` 页面拦不住，不拿来做新的快捷键（已有的 `Ctrl+W` 关标签、`Ctrl+N` 新建文件照旧处理——桌面版拦得到——表里写明了，⚑）。
- **写出来的键都从表取**：菜单（`view/menubar.ts` 与「视图」各组的 `kbd`）、快捷键一览、按钮与提示里的键（保存、预览、查找条的「展开替换」、上一章 / 下一章、外观面板的 −+、「转到…」底下那一行）用 `shortcutLabel(id)`：Windows / Linux 写 `Ctrl+Shift+F`，Mac 写 `⇧⌘F`（`isMacPlatform` 看 `navigator`）。view.js 打包这张表只为写键（上面「跨文件只经三样东西」那条说的）。
- **两头守着**（`tests/dom/standalone/shortcuts.test.js`）：表里每一条照它的生效范围摆好场面（正文里 / 页面上 / 对话输入框里 / `where` 说的那个面板）按一下，得被接走（`defaultPrevented`），浏览器自己的那几样（`native`：剪切、复制、粘贴、全选）反过来不许被接走——`where` 是新的、测试里没有摆场面的办法，就算没测到；反过来在正文里、页面上、对话输入框里把几百种按法（字母、数字、标点、F1–F12、方向键这些 × 修饰键组合）挨个按一遍，被接走的每一下都得是那一档认的某一条。菜单上写着键的每一项都得在表里（`menu`），字也一样。README「内置编辑器 → 快捷键一览」那张表由 `tests/unit/editor/shortcutsReadme.test.js` 逐格对着这张表核。

## 快捷键一览（Ctrl+/）

`editor/shortcutsPanel.ts` 是面板，标题栏「帮助」里那一项在 `view/shortcutsMenu.ts`，样式在 `css/standalone/keys.css`。

- **只在独立版**：它在 editor.js 里，探测不到 `#wbEditor` 就整个不装；插件形态没有内置编辑器、也没有标题栏。
- **写法照 `dialog.ts`**：DOM 现造现拆、页面模板里没有它，外观是 `modal.css` 那一套。它是模态的（外面那一层是 `.modal-overlay`，`Ctrl+P` 之类开着时不开），但不是一问一答：不算 `isDialogOpen()`（不拦自动保存），开着时别的快捷键照常；别的 `.modal-overlay`（服务商弹窗、表单、页内对话框）开着时它不开。
- **键 `Ctrl+/`**（⚑；Google 文档也是这个键）：document 的冒泡阶段，哪里都认（对话输入框里也开），组字中途不算。开着时面板在捕获阶段接走 `Esc` 与 `Ctrl+/`、关掉、焦点还回打开之前的地方；点外面那一层（`mousedown` 落在遮罩本身）、× 也关；`Tab` 不出面板（`focusin` 拉回筛选框）。
- **内容**：按分组（`SHORTCUT_GROUPS` 的顺序）列出整张表，一行三格：键（几种按法各一个 `<kbd>`）、做什么（补充说明在下面一行小字）、在哪儿管用。筛选框按说明、在哪儿、补充说明、分组与两种平台的按键写法筛（`filterShortcuts`，空白隔开的几段都得有），组字中途不筛。

## Markdown 预览

`editor/pane.ts` 的 `setPreviewing`；切块与换算是零 DOM 的 `editor/previewCore.ts`（`tests/unit/editor/previewCore.test.js`），量位置在 `editor/previewSync.ts`，渲染在 `editor/preview.ts`。

- **按标签记**（方案 D3）：预览还是编辑记在每份文件的 `OpenFile.markdownPreview` 上，`Pane.isPreviewing()` 说的是当前这一份。`setPreviewing(on)` 是唯一的切换入口：工具栏「预览 / 编辑」、`Ctrl+Shift+V`、要「先切回编辑」的模块（查找条、体检面板、`replace.ts` 放回内容、全书查找点一处、点引文 `reveal`）。**`activate` 只切标签、不改预览**——从前它顺手切回编辑，好几处模块靠这一下退出预览，现在都改调 `setPreviewing(false)`，新写的模块也照这样。切走时预览滚到哪记在 `previewScrollTop`，切回来放回去；从另一块搬过来（`CarriedDraft.markdownPreview`）、改名搬家、刷新恢复（快照里的 `markdownPreview`，⚑ 只记在前端、不随打开请求发出去）都照旧。只对 `.md` / `.markdown` 有意义（`canPreview`）。
- **滚动对应**：`renderPreview` 按 `previewBlocks` 切块，每一块（frontmatter、标题、段落、代码块、分隔线、引用、每一个列表项——不挂在 `<ul>` / `<ol>` 上，各块互不重叠）记 `data-line` / `data-line-end`（源文件第几行到第几行，从 0 数，`\r\n` 先归一，与 textarea 的行一致）。编辑 → 预览：`areaTopLine` 二分找编辑区视口顶上那一行，借高亮镜像层的 `measureOffset` 量行顶（只量 log₂(行数) 次，**不另起测量 DOM**），位置带小数——中文一段就是一行、能折成好几屏，滚到一段中间预览里也在那一段中间；`scrollPreviewToLine` 在对应那一块里按比例摆（两块之间的空行在上一块的底与下一块的顶之间摆）。预览 → 编辑反过来（`previewTopLine` → `areaScrollForLine`）。切回编辑时光标不在视口里就挪到视口顶上那一行的行首（⚑），在的话不动；先落光标、再滚，免得落选区时浏览器把视口拽回光标。量不了（30 万字以上、没有排版）按滚过的比例估。
- **重画不弹回顶上**：`showPreview` 重画之前记下预览的 `scrollTop`、画完放回——保存回执、磁盘上的新版进来都会重画预览。
- **键 `Ctrl+Shift+V`**（⚑，与 VS Code「打开预览」同一个键）：`index.ts` 的全局 keydown，`paneForShortcut` 认是哪一块（焦点在对话输入框里不拦）；那一份不是 Markdown 时也不拦，浏览器照常「粘贴为纯文本」。预览是 `tabIndex = -1`：切过去焦点进它（方向键与翻页键滚的是它，再按一下也认得出是这一块），`:focus` 不画框。

## 外观与专注

标题栏「视图」菜单的第二、三组（`view/lookMenu.ts`，接在 `viewMenu.ts` 的 `GROUPS` 里；顺序是标签 → 外观 → 专注 → 统计 → 体检 → 补全）。状态经 `nf-view-query` 的 `look` / `focus` 两个字段问编辑器（`editor/look.ts` / `editor/focus.ts` 各填各的，没人回答就是 `undefined`、整组置灰），开关经 `nf-view-command` 交过去。

- **外观**（`look.ts`，取值与校验在 `lookCore.ts`）：字体（宋体 / 黑体 / 楷体 / 仿宋 / 跟随系统，只列字体族名、不打包字体文件）、字号（12–32px，缺省 15）、行距（1.3–3 倍，步长 0.05，缺省 1.95）、版心宽度（一行最多 20–80 字，`0` 是铺满、缺省）。生效方式只有一种：写 `<html>` 上那组 CSS 变量（见上面「高亮镜像层」那条）；预览也读同一组。
  - **字号快捷键只在焦点在编辑区里时拦**：`Ctrl+=` / `Ctrl++` 放大、`Ctrl+-` 缩小、`Ctrl+0` 还原挂在 `addKeyHandler` 上——只有正文的 textarea 收得到，组字中途的不收。焦点在对话输入框、页面上时一律放行，浏览器照常缩放整页。菜单里那三项不看焦点。
  - **外观面板**（`lookPanel.ts`，「视图 → 外观设置…」）：写法与样式照 `dialog.ts`（DOM 现造现拆、`.modal` / `.modal-head` / `.modal-body` / `.modal-foot`、焦点进出、`Esc` 关），但**不是模态的**：外面那一层是透明、不拦点击的 `.ed-look-overlay`，**不是** `.modal-overlay`（别的模块拿「有没有 `.modal-overlay` 开着」判断有弹窗，`Ctrl+P` 会因此不开），也不算 `isDialogOpen()`（不拦自动保存）。改了当场生效；「恢复默认」从偏好里删掉排版那四项（以后缺省改了也跟着走），主题不动（⚑）。段间距不单列（⚑）：textarea 画不出段与段之间的额外间距，空行分段时段间距就是那一行空行（跟着行距变）。
  - **护眼主题**（`shell.ts`）：与深 / 浅同一个机制——`<html data-theme="sepia">`，`theme.css` 里一套与浅色同样全的变量（米黄底、深棕字），记在 `novelforge.theme`。管整个界面，不只编辑区（⚑）。标题栏按钮按深 → 浅 → 护眼轮着换，按钮上画的是下一套。
- **专注模式**（`focus.ts`，F8 ⚑，`Esc` 或再按一次退出）：`<body>` 挂 `nf-focus`，当前那一块编辑区挂 `ed-focused`（只专注 `activePane`，另一块藏起来；每次 `render` 重新认一次，从别处打开了另一块里的文件就跟过去），`css/standalone/focus.css` 藏起活动栏、侧栏、标题栏里菜单以外的杂项、标签条、工具栏、章节条，状态栏淡成一行（只是 `opacity`，字数那一格照样点得开码字统计面板——面板挂在 `body` 上、不跟着淡；鼠标移上去、焦点进来、面板开着时恢复清楚）。**冲突条、查找条、对比标签照常**。`Esc` 只在没人接走时退出：查找条先收（它 `preventDefault`）、「转到…」先关、页内对话框、外观面板、码字统计面板与快捷键一览在捕获阶段吞掉 `Esc`、标题栏菜单与右键菜单开着时只收菜单（捕获阶段先记一笔「按下时有菜单开着」——它们在冒泡阶段收自己，又不 `preventDefault`）。所以 `installFocus()` 要在 `installFind()` 之后装。
- **全屏**（`focus.ts`）：Fullscreen API，**能力探测**（`document.fullscreenEnabled` 且有 `requestFullscreen`），不支持时菜单项置灰、提示说不支持；全屏的是整个页面，不记进偏好。F11 是浏览器的，不抢。桌面壳：Linux（WebKitGTK）上元素全屏会把窗口真正全屏；Windows（WebView2）上只把页面撑满 webview、窗口不变——要真全屏得在 Rust 那边接 `ContainsFullScreenElementChanged` 调 `set_fullscreen`（页面拿不到 Tauri 的 IPC，前端做不了），见 [../src/shells/desktop/README.md](../../../src/shells/desktop/README.md)。
- **打字机滚动**（`typewriter.ts`）：`edit`（带 `change` 的；组字中途不带，不认）与方向键 / 翻页 / Home / End 之后下一帧，用 `measureOffset` 量光标那一行、按 `focusCore.typewriterScrollTop` 滚到视口中间。只在焦点在这块 textarea 里时滚（磁盘新版就地换进来时不替人滚）；不听 `scroll` 与鼠标点击——滚轮翻看前文时不拉回，下一次打字才回来。开着时 `<body>` 挂 `nf-typewriter`，`--nf-ed-pad-bottom` 垫半屏，最后一行也滚得到中间。
- **段落聚焦**（`paragraphFocus.ts`，只对正文 `isProse`）：⚑ textarea 的字整体调淡（`.ed-para-dim`：前景色 × 30% 的**半透明**色，`caret-color` 不变），高亮镜像层的 `focus` 图层把当前那一段包进 `<mark class="ed-hl-focus">`、用**实色**画字——镜像层在下，半透明的淡字叠在同一个字形的实色字上看起来就是实色。光标、选区、输入法全是 textarea 自己的。代价：当前段画了两遍（笔画边缘略重），镜像层与 textarea 万一差半个像素当前段会有重影；超过 `HIGHLIGHT_LIMIT` 不画也**不调淡**。没取「textarea 全透明、镜像层画全部文字」：那样光标画在看不见的字上、组字时的拼音也是透明的。当前段由 `focusCore.paragraphRangeAt` 按 `paragraphStyle` 认（空行分段：空行隔开的一块；段首缩进：有缩进的那一行另起、没缩进紧跟着的是续行；两者都要：两样都算；标题行与场景分隔行自成一段）。改了字之后**在微任务里**重算——`highlight.ts` 的订阅先把各层平移、压在改动上的丢掉，之后才落新的一段，浏览器两次绘制之间只画一次；光标挪了（`keyup` / `mouseup` / `select` / `selectionchange`）段落变了才重画。
