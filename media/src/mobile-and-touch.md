# 触屏与窄屏（手机、Android 壳）

返回上级：[media 前端总览](../README.md)

2026-10-24 在 Android 壳（WebView）与 360×640 的无头浏览器里逐项看过之后改的。**区分形态只用能力探测**：媒体查询 `(hover: none)`、`(pointer: coarse)`（与模拟器 / 容器里没登记触屏时的 `(pointer: none)`）、`(max-width: 900px)`、`(max-height: 480px)`，以及**这一次**指针的 `pointerType`——不看 UA、不问是不是 Android 壳（`tests/contract/shellPurity.test.js`）。桌面上的鼠标行为一处没变（关键画面前后逐像素比过）。`tests/dom/standalone/touch.test.js`、`tests/unit/view/menuPlace.test.js` 钉这一组。

- **`src/touch.ts`**：`trackPointer()` 在捕获阶段记下最近一次 `pointerdown / pointerover / pointermove` 的 `pointerType`；`lastPointerWasTouch()` / `isTouchEvent(e)` 分清「鼠标停在这儿」与「手指点了一下之后 Chromium 补发的 mouseover / mousemove / mousedown / click」——悬停浮窗、标题栏菜单、叙事线总览都靠它不把手指当悬停。同一台机器可以既有鼠标又有触屏，所以按这一次的指针认。`avoidSoftKeyboard()`：切页签、打开 / 切换文件时**不顺手聚焦**对话输入框与正文区（手机上一聚焦就弹软键盘盖住半屏；页面刚载入还没指针时看 `(hover: none)`），作者明确要打字的（弹窗、挑了命令、预览切回编辑）照旧聚焦。两个产物各打包一份、各装一次。
- **整页不横向溢出**：`body.workbench` 的列写死 `minmax(0, 1fr)`（标题栏里不折行的完整路径从前把 grid 的 auto 列撑到 min-content，手机把整页缩小、菜单也跟着像是被截）；高度用 `100%` 不用 `100vh`。窄屏标题栏只露书名（`welcome.ts` 写两份 `.wb-title-full` / `.wb-title-short`，CSS 按宽度挑，`title` 是完整目录），菜单按钮不折字。状态栏在窄屏上横着滚，不再挤成零宽。
- **菜单整个落在可视区里**（`view/menuPlace.ts`，纯函数）：右键菜单在点上——右边放不下往左翻、再不行贴边，下面放不下往上翻、再不行平移贴底，比可视区还高从顶上开始压 `max-height`、菜单里滚；标题栏下拉贴按钮下沿、伸出右边就与按钮右沿对齐；子菜单父项右边 → 左边 → 贴边。可视区认 `visualViewport`（软键盘顶起来之后那一块）。桌面上同样受益（右下角照旧往左上翻）。点子菜单的父项也展开（手指没有悬停），手指点之前补发的 `mouseenter` / `mouseover` **不**展开子菜单、不换菜单——不然窄屏上贴边的子菜单盖到手指底下，紧跟的 click 落在子菜单项上（实机上一点「打开最近打开的」就打开了第一本书）。
- **长按不选字**（`css/standalone/touch.css`，`(hover: none)`）：整页 `user-select: none`，再给输入框、正文区、预览、对话正文、报告卡、浮窗、日志、合并视图、`pre` / `code` 打开——长按菜单、行、按钮不再选中一片字，要复制的照常能选。悬停才露的行内按钮、气泡的 ⋯、标签上的 × 常显。
- **点击目标**（`(pointer: coarse), (pointer: none)`）：标题栏加高到 44px（`--nf-title-height`，窄屏覆盖层跟着它走）、菜单项与右键菜单项 40px、树的行与页签 40px、图标按钮 40×40、一排控件 34px、分隔条加宽。只在这两种指针下生效，桌面不变。
- **悬停才看得到的东西，手指的入口**（作者的点击语义：单击只选中 / 展开 / 去专门页，设置与改值走右键 = 长按；点一项显示它本身、不跳正文）：
  - 工程页三只浮窗：长按章节行，菜单最前面多「细纲速览」（挂着失败的还有「看失败原因」）、说明被截断的行多「看完整说明」——`view/menu.ts` 的 `onTouchPeek(provide)` 登记，只在这次是手指（`MenuContext.touch`）时加，鼠标右键没有。点了**钉住**浮窗（`unpin`），按在浮窗外面才收（`tip.ts` 的 `closeOnOutsidePress`，按下照常落到底下）；手指点感叹号直接钉住失败浮窗、不打开这一章。
  - 工作区卡：手指点入口就是钉住（不当悬停弹 / 收）。
  - 名词高亮、叙事线总览：见上面两节的「手指」。
  - 右键菜单登记函数现在拿到 `MenuContext { target, x, y, touch }`（`globals.ts`），按需要分手指与鼠标。
- **窄屏导航**（2026-10-31，`view/mobileNav.ts`、`editor/narrowTools.ts`，`tests/dom/standalone/mobileNav.test.js` 钉）：
  - 活动栏是**底栏**，只露对话 · 工程 · 正文 · 版本 · 更多；「正文」「更多」是 `data-nav`（不是页，`tabs.ts` 不认），「正文」翻上编辑区那层，「更多」弹菜单列 Agent / 文件 / 历史 / 日志 / 设置。编辑区盖着时亮的是「正文」。点侧栏的页签、「更多」里挑一页、编辑器要切侧栏（`revealTab`）都先把编辑区收下去；后端推来的 `tab` 不收（断线重连会重推）。
  - 标题栏藏菜单栏、只留书名、主题与「⋯」：「⋯」先列文件 / 编辑 / 视图 / 帮助，点一个换成它的下拉（`MenuEntry.menu`）。触屏设备不列「退出」「打开日志目录」，不显示快捷键提示与「外部打开」。
  - 编辑区顶上只留标签条与章节条：工具栏那一行收起，它直属的按钮列进标签条末尾的「⋯」，外加「补全名词」（`nf-names-command` 的 `trigger`，同 Alt+/）；「↶」「↷」「保存」单留（撤销亮灭看这份文件的撤销记录，保存亮灭跟着工具栏那颗；三颗按下不夺焦点，打字时点了软键盘不收；输入法组字中途撤销照旧不动）；章节条只露 ‹ › 与「操作 ▾」，菜单项照着那一排按钮现列、写「预计几次调用」，点了收起编辑区（生成在对话页）。
  - 正文区与输入框里**手指长按不弹我们的菜单**（`view/menu.ts`：不 `preventDefault`；`touch.css` 把整页关掉的 callout 还给这几样）——我们的菜单弹在手指底下，正好盖住刚选中的字和选区两头的把手。认长按用 `touch.ts` 的 `isLongPress`：手指按下之后不久来的 `contextmenu` 都算，不只看它报的 `pointerType`（2026-11-30 Android 壳实机上长按正文时我们的菜单照样弹了出来、叠在系统的选字条上）。输入框里是系统的选字菜单，正文区里是选字浮条（下一条）。鼠标右键照旧。状态栏「未保存」在触屏上不带（Ctrl+S）。
  - **选字浮条**（2026-11-30，`editor/selectionBar.ts`、`css/standalone/selbar.css`，`tests/dom/standalone/selectionBar.test.js` 钉）：手指在正文区选中一段（长按选词、拖把手），选区停稳 250ms 后在选区下面弹一排「批注｜复制｜剪切｜粘贴｜全选」（已全选时不挂「全选」）（功能模块经 `api.ts` 的 `addSelectionAction` 挂在前面，批注挂「批注」）；**手指连点两下**某一段选中这一整段（正文按分段格式，别的文件是那一行，不含缩进）、当场弹，第二下的 `click` 在捕获阶段截住、不再弹名词 / 批注浮窗。按钮按下不夺焦点。手机浏览器里系统的选字条还在（贴在选区上方），浮条摆在下面让开把手；正文区拿到焦点 / 失焦时在 window 上发 `nf-selection-ui { own }`，Android 壳据此在选中一段时不弹系统那一条（[../src/shells/android/README.md](../../src/shells/android/README.md)）。粘贴走 Clipboard API，WebView 里读不到剪贴板时提示一句，可改用输入法的剪贴板或光标那一下系统的「粘贴」。
  - 没有第二块编辑区：后端要开在第二块的开在主区；「打开这一章」带 `beside: false`（`narrow.ts`），后端不再顺带并排开细纲——开进同一块会顶掉正文的临时标签。
  - **返回键一层层收**：开着几层（编辑区一层、最上面的菜单 / 弹窗 / 面板一层；浮窗一碰就出，不另算，按返回时顺手收）就在历史里压几条 `{ nfLayer }`，按返回退一条、收一层（在那一层上按 Esc，不认的再点一下外面）；不是按返回收掉的自己 `history.go` 退掉。只在窄屏压；作者还没碰过页面不压（Chromium 跳过这种条目，按返回直接离开页面）。Android 壳不经网页历史，问 `window.nfBack()`。
- **软键盘**：页头声明 `interactive-widget=resizes-content`（键盘顶起来时缩布局视口；Android 壳另有 `adjustResize`）。窄屏上焦点在输入框里、可视高度比同一宽度下见过的最高矮了 150px 以上，`mobileNav.ts` 给 body 挂 `kb-open`：底栏让出来，正文区里打字收起标题栏与章节条（`--nf-title-height` 归零，编辑区顶到最上面），对话输入框里打字收起流水线条、下一步、输入框下那行小字；按返回收了键盘、高度回来就摘掉。可视高度 ≤480px（横屏）时另有一条 `:has(:focus)` 照样收。弹窗本来就在上半屏，输入框不被盖。
- **窄屏的欢迎页**：空窗口与「帮助 → 欢迎页面」把编辑区那层覆盖翻上来（欢迎页在里面），打开一本书之后收起、露出侧栏（`welcome.ts` 的 `revealNarrowEditor`）。
- **没做 / 做不到**：原生 `title=` 提示（流水线条大纲那一格的 ⚠、行上的小圆点、时间线卡片上的完整日期）手指看不到；界面与后端的提示里仍写「右键」（手机上是长按）；redroid 没有触屏设备，报的是 `(pointer: none)` 而不是 `coarse`，真机上的 `coarse` 没实测过（两种都写进了同一条媒体查询）。
