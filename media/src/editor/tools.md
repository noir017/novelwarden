# 编辑器写作辅助工具

返回上级：[editor 编辑器说明](README.md) · [media 前端总览](../../README.md)

包含：码字统计、写作体检、全书查找替换、「转到…」、名词补全、名词高亮与悬停浮窗、批注。

## 码字统计

`editor/stats.ts` 装配，口径在零 DOM 的 `editor/writingStats.ts`（`tests/unit/editor/writingStats.test.js` 钉着），「今日码字」的存法在 `editor/statsDaily.ts`，面板在 `editor/statsPanel.ts`，「视图 → 统计」在 `view/statsMenu.ts`。`pane.ts` 只在 `updateStatus` 里调一句 `renderWordStatus`，别的都是模块自己挂的（`onEditorChange`、章节索引、`storage` 事件）。

- **状态栏字数那一格**（每块编辑区一格，`#edStatusWords` 与草稿区那一格；class、子节点、点击都由 `stats.ts` 第一次画时挂上，`page.ts` / `createPaneElements` 里仍是一个空 `<span>`）：「全文 N 字」；有选区「选中 N 字 / 全文 M 字」；当前标签是某一章的**正文**（`chapterAt` 认出是 `chapter` 那一面）且章节索引里这一章有 `targetWords` 时换成「3,120 / 4,000 字，还差 880」（超了「超出 120」，正好「正好写够」）＋一条细进度条，到八成（第 21 条「写够了」的线）加 `enough` 换色。目标只认章节索引的 `targetWords`：后端 `views/pipeline.ts` 的 `plot?.targetWords ?? config.wordsPerChapter`，与写正文时判写够没有（`controller/chat.ts` 的 `targetWordsOf`、`generation/generate.ts`）同一个式子。细纲、草稿、角色卡，没写目标、索引里还没有这一章，都不显示目标。「· 本次 +356 字」「· 今日 1,820 字」两项按偏好显示（缺省关）。字符数在 `title` 里。按下鼠标 `preventDefault`（不夺编辑区焦点），点击 / 回车 / 空格开面板。
- **字数与后端同一个数法**：章节（`kind === 'chapter'` 且是 `.md` / `.markdown`）不算开头那行 `# 标题`（`headingWords`，与 core `stripH1` 同一条正则、单测对拍）——后端数章节字数是 `countWords(stripH1(body))`，状态栏、章节条、工程页三处说的才是同一个数。
- **码字口径**（「本次」「今日」同一套）：作者亲手打进去的净字数。算 `typing`、带 `change` 的 `composition`（输入法上屏那一下）与 `completion`（名词补全里挑了一个名字补上的那几个字，⚑ 与输入法挑候选词同理——`Pane.applyEdit` 带 `opts.source: 'completion'`），删掉的倒扣；**不算** `input`（粘贴、剪切、拖放）与一切 `program`（回车与 Tab 补的空白、成对符号的半边、段落快捷键、一键排版、半角转全角、替换 / 全部替换、对比合并、历史版本恢复、还原、用磁盘版本覆盖、磁盘同步、右键粘贴），组字中途也不算。**撤销 / 重做跟着那一步走**（⚑）：`EditHistory.topId` 给每一步一个编号，`StepLedger` 记每一步计入过几个字，撤销那一步就减回去、重做再加上；撤销粘贴、排版不动码字数。重新开始计时换一批新账本，之前打的字撤销了也不倒扣这一次。一处改动算几个字用 `wordDelta`：中文逐字，英文两头扩到词边界再比，等于前后各数一遍全文再相减，但只看改动那一段。
- **时长**：`typing` / `composition`（组字中途也算）是心跳；两下之间不超过 2 分钟（⚑ `IDLE_MS`）那段记进去，更长的整段不算；记在后一下落笔的文件上，各文件加起来就是总时长。速度 = 净字数 ÷ 时长，写够 1 分钟（`MIN_SPEED_MS`）且净字数为正才报。
- **本次**：从加载页面起，「重新开始计时」（面板里与「视图」里）、换工程（`nf-workspace-reset`）重来；按文件分别记（`nf-files-moved` 时明细跟着改名）。只在内存里，刷新从 0 起。
- **今日**：localStorage `novelforge.editor.stats.daily@<工程>`（`projectStorageKey`；网址上没有 `?project=` 时只在内存里），`{ v: 1, days: { 'YYYY-MM-DD': { words, ms } } }`，按落笔那一刻的本地日期记、留 30 天，坏值当没有（`parseDaily`）。**不进工程目录、不进 SQLite**：工程里放的是作品（第 17 条：内容的唯一真相是 Markdown），码字习惯是这个浏览器上这个人的，丢了无所谓。**多窗口**：每个窗口只往「待写」里记自己的增量，至多 2 秒（以及 `pagehide` / 藏起来 / 换工程时）现读、相加、写回，绝不写自己的总数；别的窗口写了，这边收 `storage` 事件丢掉缓存重画。显示的是「上次读到的 + 自己还没写进去的」。读写抛过就只在内存里算，面板上照实说。
- **大章节不卡**：`countWords` 一趟循环；每份文件缓存「数过的是哪一份文字」，带 `change` 的改动核对缓存正是改动之前那一份就只数改动那一段（`wordDelta`）；撤销 / 重做、组字中途这类没有 `change` 的，两万字以内当场重数、更长的至多 300ms 重数一次（其间显示上一次的数）；选中字数只数选中的那段并按（文字、起止）记住；本次 / 今日只看改动那一段。`pane.ts` 的 `updateStatus` 在 `edit` 事件之前调到——那一刻缓存还没跟上，长文字先显示旧数，紧跟着的 `edit` 监听补上再重画。
- **面板**（`statsPanel.ts`）：挂在 `body` 上 `position: fixed`、贴着那一格往上弹，不是遮罩；点外面（捕获阶段 `mousedown`）、`Esc`、再点那一格收起；同一时刻一个；开着时打字、章节索引更新、别的窗口记了今日码字都重画。用户内容一律 `textContent`。

## 写作体检

`editor/check.ts` 装配，口径在零 DOM 的 `editor/checkCore.ts`（`tests/unit/editor/checkCore.test.js` 钉着），面板在 `editor/checkPanel.ts`，「视图 → 体检」在 `view/checkMenu.ts`，样式在 `css/standalone/check.css`。**不调模型**（第 4 条），只是按词表在正文里找字；不替作者改字（替换是作者点的那一下，走 `applyEdit`）。`pane.ts`、`page.ts`、`createPaneElements` 一行都没改：那一格、图层、钩子都是模块自己挂的。

- **只看正文**：`isProse`（后端给的 `kind`，前端不拿路径猜）。细纲、角色卡、敏感词表本身（`kind: 'sensitive'`）、没给 `kind` 的都不查，那一格藏起来。
- **词从哪来、口径在哪**：禁用词与敏感词表由后端算好推来（`checkTerms` 消息，`core/protocol/check.ts`；`controller/check.ts` 每次 `pushState` 现算、内容变了才推、只给有 `openInEditor` 的宿主推）。禁用词**与生成链同一个函数、同一份输入**：后端 `views/checkTerms.ts` 的 `readBannedTerms`，`generation/generate.ts` 的 `planWriting` 也调它。找位置的函数在 core 的 `model/manuscriptCheck.ts`（`locateTerms` / `latinAcronymRanges`，零 import，前端经 `protocol.ts` 打包；生成链的 `countBanned` / `countSimiles` / `latinAcronyms` 都建在它们上面），比喻词表与上限（`SIMILE_WORDS` / `SIMILE_LIMIT`）也是那一份。
- **四类**：敏感词（`foldCase`：英文不分大小写、全角当半角）、禁用词（区分大小写，与 `countBanned` 一样）、比喻词（全章超过上限才算、才画，算超出的那几个）、英文缩写。同一段字可以同时落在几类里，各算各的；同一个词每一处都算。状态栏「体检 N」的 N 是四类加起来（⚑ 比喻词按超出的个数算），没有问题写「体检 ✓」（⚑）。
- **`check` 图层**：`<mark class="ed-hl ed-hl-chk-<类>">`。只用 `text-decoration`（不占排版；颜色明写，镜像里的字是透明的）：敏感词实线 + 淡底色、禁用词红波浪、比喻词黄波浪、缩写蓝点线，颜色是 `check.css` 里三套主题各一份的 `--nf-chk-*`。`dom/standalone/check.test.js` 钉着：这几条规则不许出现内边距、外边距、边框、字重、字色，选择器必须是 `:where(.ed-mirror) mark.ed-hl-chk-*`。
- **什么时候重查**（「几万字的章节每敲一下也不卡」，这一套在 `editor/liveLayer.ts`，名词高亮共用）：每份文件缓存「查过的是哪一份文字、哪一版词表」。两万字以内改了字在**微任务**里重查（`highlight.ts` 的同步订阅先平移各层，之后才落新的一份，两次绘制之间只画一次）；更长的至多 300ms 一次（尾随，`LIVE_RECHECK_MS`），其间已经画着的由 `highlight.ts` 跟着改动平移。模块自己记着「镜像层上此刻画着的那几段」（照 `highlight.ts` 同一条平移规则，`checkCore.shiftRanges`），重查结果一模一样就不再 `setHighlights`。撤销 / 重做、组字中途、上屏这些改动对不上「上一份文字」的，按前后文字差（`diffChange`）挪过去并标脏、微任务里重画一次。**组字中途不重查**（`compositionstart` / `compositionend` 挂在 textarea 上；pane 自己的 `compositionend` 先跑、上屏那一下的 `edit` 先发）：拼音字母不当英文敏感词、计数不跟着拼音跳，上屏之后再查。
- **状态栏那一格**（`.ed-check`，插在 `.ed-status` 的 `.spacer` 前面、紧跟字数那一格，两块编辑区各一格、第一次 `render` 时现造）：样子、`aria-expanded`、按下鼠标不夺焦点、回车 / 空格打开都照码字统计那一格；专注模式里状态栏淡掉时照样点得开（`focus.css` 认 `aria-expanded`）。
- **面板**（`checkPanel.ts`）：开合照码字统计面板——挂 `body`、`position: fixed`、贴着那一格往上弹、点外面（捕获阶段 `mousedown`）/ `Esc`（捕获阶段吞掉，专注模式不跟着退）/ 再点一下收起，同一时刻一个；面板上的按钮按下鼠标不夺焦点。按类列词与次数，点一个词：先 `freshEntry`（节流中就当场重查，位置是此刻的），预览里先切回编辑，选中下一处（选区正好是第 k 处就去 k+1，到底绕回，`nextOccurrence`），焦点进 textarea（`preventScroll`）、`scrollToOffset(…, { onlyIfHidden })`，那一行写「k/N」。有替换词的敏感词多「替换本处」（选区正好是某一处才换，换完选中下一处；不是就这一下只选中——与查找替换的「替换」同一个规矩）与「全部替换」（`checkCore.replaceAllEdit` 算第一处到最后一处那一段，一次 `applyEdit`、一步撤销——与查找替换的全部替换同一条路，位置用体检找出来的那几处，高亮在哪就换哪）。用户内容一律 `textContent`。
- **「编辑敏感词表…」**（面板底下、「视图 → 体检」里）：发 `editSensitiveWords`，后端没有就经网关新建模板（`mode: 'create'`）再 `openInEditor`；保存走编辑器那条路（乐观锁、存历史版本）。没打开工程（`body.no-workspace`）时菜单项置灰、面板里点了只说一句。
- 换工程（`nf-workspace-reset`）：词表作废、面板收起，等新工程的 `checkTerms`。

## 全书查找替换（Ctrl+Shift+F）

`editor/bookFind.ts` 是面板（画、按键、停顿再搜、点一处、预览与勾选、两段式、汇总），`editor/bookFindCore.ts` 是它的纯函数
（`tests/unit/editor/bookFindCore.test.js`），标题栏那一项在 `view/bookFindMenu.ts`，样式在 `css/standalone/bookfind.css`。
后端：查找在 `core/views/bookFind.ts`、替换在 `core/features/bookReplace.ts`、一份文件的口径在 `core/model/bookFind.ts`、
消息在 `core/protocol/bookFind.ts`（`bookFind` / `cancelBookFind` / `bookReplace` → `bookFindResult` / `bookReplaceDone`）。

- **只在独立版**：在 editor.js 里，探测不到 `#wbEditor` 就整个不装（插件形态 `Ctrl+Shift+F` 原样放行）。`Ctrl+Shift+F` 开面板、焦点进
  查找框，`Ctrl+Shift+H` 焦点进替换框（查找框空着时仍进查找框）；挂在 document 上，焦点在对话输入框里也开（这个键在那里没有别的用处）；
  组字中途、页内对话框与 `.modal-overlay` 开着时不开；没开工程（`body.no-workspace`）说一句、不开。查找条（`find.ts`）不接带 Shift 的那两下；
  名词补全的 `Alt+/` 带 Alt、这两下带 Ctrl+Shift，互不相干，补全只认编辑区的 textarea（`addKeyHandler` / `onEditorChange`），面板里的输入框不弹。
- **放在哪（⚑）**：**压在侧栏上**，与 VS Code 的「搜索」视图一样——面板现造、挂进 `#wbSide`，侧栏挂 `bf-open`、`css/standalone/bookfind.css`
  把那几页 `.pane` 藏起来（页头任务条照常），编辑区一点都不挡：点一处，右边跳过去，左边的结果还在。不是遮罩、不进 `.modal-overlay`。
  点活动栏任一页签（document 上的 `click`，认 `.tabbar .tab`）、×、面板里任何一处的 `Esc` 收起（不删 DOM，结果、勾选、展开状态都留着）；
  `Esc` 关掉时焦点还回打开之前的地方。换工程（`nf-workspace-reset`）清空。页面模板里没有它（`bookFind.test.js` 守着）。专注模式藏起侧栏，
  但开着的面板照常露出来（`body.nf-focus .wb-side.bf-open`，与查找条、对比标签同一个说法）；面板里的 `Esc` 不往上冒，先收面板、不退出专注。
- **停顿再搜**：查找框的 `input`（组字中途不算，`compositionend` 再算）停顿 `BOOK_FIND_DEBOUNCE_MS`（300ms）才发 `bookFind`；开关、范围一换、
  查找框里按 `Enter` 当场发。新的一次发出去之前先 `cancelBookFind` 上一次并作废它的 requestId（`replace.ts` 的 `newRequestId` / `claimRequest`，
  回复是广播），「停止」同理。叫停**按请求认**：后端几个窗口共用一个 controller，不能「新的一次顶掉同一个 controller 上的上一次」。
- **结果**：按范围分组（`groupByScope`，组标题「正文 · 2 个文件 3 处」）、一份文件一块（`.bf-file[data-path]`：三角、称呼——后端按编辑器标签
  的短标记 + 面包屑最后一段给的——、处数，没列全写「列了 / 一共」），每一处一行（`.bf-hit`：行号、同一行前后一截、命中的字 `<mark>`）。
  点文件那一行收起 / 展开。到了上限、没搜的文件、正则写错照实说（`resultNotes` / `resultStatus`）。用户内容一律 `textContent`。
- **用的是磁盘上的内容（⚑）**：编辑器里开着、有未保存修改的文件（`store.allOpenFiles()` 里 `draft !== text` 的）在结果上标「未保存」（列的是磁盘
  上那一份）；预览里那一份的勾选框勾不了，替换时照样带上、列进 `dirty`，后端跳过并在汇总里说。打字、保存之后停一下重画这些标记（`onEditorChange` /
  `editorSaved`）。
- **点一处**：那份文件开着就 `activate` 过去（在预览里就 `setPreviewing(false)` 切回编辑），没开着就发 `openEditor { path, pane: 'main' }`（**不带 `preview`**，开成正常标签），等它的
  `editorOpen`（3 秒之内）再定位——所以 `installBookFind` **要在 `index.ts` 自己的 `onMessage` 之后装**。定位按后端给的「行 + 列」认回编辑区里的下标
  （`offsetAt`：磁盘上的 `\r\n` 进了 textarea 是 `\n`，按下标会差），再交给查找条（`revealFindMatch`）选中离它最近的那一处；一处都没有（有没保存的
  修改）就说一句。窄屏先 `revealEditor`。
- **预览与替换**：「预览替换」把 `bookFind` 带上 `replacement` 再发一次；回来的每一处画成 `<del>` 旧字 + `<ins>` 新字，每一处、每份文件都有勾选框
  （文件那一格三态，`fileCheck`）。勾掉的按 `hitKey`（路径 + 位置）记，预览重推时还认得出（`pruneExcluded` 拿掉没了的）。改了勾选只就地改勾选框与数，
  不整个重画（滚动位置不动）。「替换所选」**两段式**（⚑，与表单的 `confirm` 同一个做法）：第一下只把字换成「再点一下：替换 N 个文件 M 处」，4 秒
  没点第二下、或改了勾选与输入框就退回；预览之后又改了输入框，新的预览回来之前不能点（`sameQuery`）。第二下发 `bookReplace`（`buildReplaceRequest`：
  勾着的那几处、每份预览时的 hash、`dirty`）。回 `bookReplaceDone`：汇总（`summaryLines`）画在结果上面；换过了就回到只查找、自动再搜一次（列出来的是
  还剩下的）；什么都没做（上一次还没换完）预览留着。
- **已打开的标签**这里什么都不做：后端替换完 `pushState`，`state` 一到 `diskSync.ts` 照常核对——没改过的就地换成新内容（一步撤销），改过的挂冲突条。

## 「转到…」（Ctrl+P）

`editor/quickOpen.ts` 是面板（画、按键、打开、焦点、最近打开的），`editor/quickOpenCore.ts` 是匹配与排序（纯函数、零 DOM，`tests/unit/editor/quickOpenCore.test.js` 钉口径），标题栏那一项在 `view/quickOpenMenu.ts`。

- **命令面板**（2026-12-14 P3，`tests/dom/standalone/commandPalette.test.js` 钉）：同一块面板，输入以 `>` 开头就是找命令；Ctrl+K、「≡ → 命令面板…」打开时先填好 `>`，删掉它回到转到。命令是「≡」四份菜单（`view/menubar.ts` 的 `menuCommands`）与当前那一块标题栏的「▾」「⋯」（`titleBar.ts` 的 `titleBarCommands`）摊平的每一项（`commandPaletteCore.ts`，同名只留一条），打开面板那一刻取一份（焦点还在原处，置灰与菜单上一样）；每行写 ✓、名字、在菜单里的位置、快捷键或调用次数。回车先关面板、焦点还回去，再点那一项；置灰的说为什么。没打开工程也开得了。

- **只在独立版**：它在 editor.js 里，`editor/index.ts` 探测不到 `#wbEditor` 就整个不装（能力探测），插件形态 Ctrl+P 原样交给 VS Code。
- **数据按需要**：打开时发 `requestQuickOpen { requestId }`，后端回 `quickOpenIndex`（`core/views/quickOpen.ts`：章节、角色卡、设定、架构几件与大纲 / 文风 / 叙事线 / 全文大纲、草稿；读了哪些盘写在那个文件头上），认 requestId（回复是广播）。不进 `ProjectTree` / `ViewState`——那两份每次文件变动都全量重推。面板开着时工程变了不刷新；上一份索引留着，再打开先拿它画、新的到了换掉（输入没变时停在原来那一条上）。换工程（`nf-workspace-reset`）作废。
- **键盘照 `/` 命令面板的教训**：过滤串从输入框的值算，重算挂在 `input` 上（组字中途的 `input` 不算，`compositionend` 再算），不在 keydown 里攒字；输入框只接管 ↑↓ / Enter / Ctrl+Enter / Esc / Tab，组字中途一个都不拦。全局的 Ctrl+P 挂在 document 的冒泡阶段：焦点在编辑区之外的输入框里（对话输入框）**照样开**——与查找（`find.ts`）不同，这个键在那些地方没有别的用处；组字中不响应；页内对话框（它在捕获阶段吞掉 Ctrl 组合键）、`.modal-overlay` 开着时不开；没开工程（`body.no-workspace`）时不开、说一句，「打印」照样拦下。
- **不是遮罩**：挂在 `body` 上、`position: fixed` 顶部居中（`css/standalone/quickopen.css`），点外面（document 捕获阶段的 `mousedown`）关、不还焦点；Esc 关、焦点还回打开之前的地方。行上 `mousedown` 先 `preventDefault`，点一行焦点不离开输入框。
- **打开什么**：章节发 `openChapter`（与工程页点章节行同一条：正文进主区、有细纲并排；没有正文给细纲路径），Ctrl+Enter / Ctrl+点击发 `openEditor { pane: 'draft' }` 开正文（没有正文开细纲）；其余发 `openEditor { pane: 'main' | 'draft' }`。**不带临时标签那类标记**（`preview`）——从这里打开是作者明确要去的地方，开成正常标签；按编辑器「被不带 `preview` 的打开请求打开一次就转正」那一条，要去的那一份正好是临时标签时它就此转正，别的临时标签不被换掉。后端的 `openChapter` 在一条消息里先开正文再开细纲，两份 `editorOpen` 按顺序到；就算先后反了（独立版对每条 WebSocket 消息并发处理），哪一份到了都把焦点放回拥有 `focusAfter.path` 的那一块，结果一样（`tests/dom/standalone/quickOpen.test.js` 两种顺序都钉着）。打开之后等那份文件的 `editorOpen`（3 秒之内）把焦点放进拥有它的那一块；章节并排的细纲随后才到（`index.ts` 那时把 `activePane` 认成第二块），到了也把焦点与 `activePane` 拉回正文那一块。所以 `installQuickOpen` **要在 `index.ts` 自己的 `onMessage` 之后装**：编辑区先收下文件，它才找得到拥有者。
- **最近打开的**：编辑器每激活一份文件（`nf-editor-active`，不论从哪打开）记一笔，localStorage `novelforge.quickopen.recent` 按工程分键（`projectStorageKey`），最多 20 条；写不进去就算了。空输入时按路径认回条目（同一章的正文与细纲算一条，删了的、不在索引里的跳过），最多 8 条，后面接前 10 章。

## 名词补全（Alt+/ 与边打边弹）

`editor/names.ts` 是装配（按键、候选框、插入、名词表的收发、「视图 → 补全」的编辑器一半），`editor/namesCore.ts` 是口径（取查询词、匹配排序、边打边弹的判定、替换范围，纯函数、零 DOM，`tests/unit/editor/namesCore.test.js` 钉着），菜单那一半在 `view/namesMenu.ts`。**不调模型**（第 4 条）。

- **名词表按需要**：第一次要用时发 `requestNameIndex { requestId, have? }`，后端回 `nameIndex { requestId, sig, index? }`（`core/views/nameIndex.ts`：角色卡的名字与别名、设定条目的标题 / 关键词 / 分类、设定名录里出现过还没建条目的名字，各带一句话；读盘代价写在那个文件头上），认 requestId。收到 `state` / `init`（磁盘上变过）记一笔「可能过期」，下一次要用时带着手上那份的 `sig` 再问，没变后端只回指纹；问的工夫里照样拿手上那份筛，手上还没有时按键那一下等表到了再弹（3 秒之内）。边打边弹时至多 3 秒问一次。不进 `ProjectTree` / `ViewState`。换工程作废。
- **快捷键 `Alt+/`**（⚑，Mac 上是 Option+/，按 `e.code === 'Slash'` 认，拦下打出 `÷` 的缺省动作）：挂在 `addKeyHandler` 上，只有正文区收得到、组字中途收不到。`Ctrl+Space` 在 Windows / Linux 上常被系统拿去切输入法，不用；浏览器与编辑器都没占 `Alt+/`。也可以点「视图 → 名词补全」（焦点不在编辑区时先放回去）。
- **查询词**：光标前 1~4 个字里（碰到空白、标点就停），能匹配上某个名字或别名开头的最长那段；匹配不上就是空查询、列全部。之后接着打字按「起点到光标」那一段重筛（`queryBetween`），碰到空白标点、光标退到起点前面、一条都对不上就收起。
- **排序**：查询词开头之前 2 万字里最近出现过的在前（越近越前）→ 只在光标后面 5 千字里出现过的 → 没出现过的；同一档里角色 → 设定 → 未建条目、正名先于别名、短的先于长的。一个名词只列一行；别名命中写「别名 → 正名」，插入的是那个别名（⚑）。拼音首字母不认：`/` 命令面板的拼音键是每条命令手写的，没有现成的汉字转拼音表（⚑）。
- **边打边弹**（「视图 → 边打边弹名词补全」，缺省关，`nameAutoPopup`）：只认带 `change` 的 `typing` / `composition`（上屏那一下）、刚插入了字、光标就在插进来的字后面、没有选区；查询词至少 2 个字（⚑）、不是哪个叫法的全称（打完整了不弹）、剩下那截不在光标后面（`autoPopQuery`）。框里只列还没打完的。**不抢回车**：回车照常换段（框收起，按键放给 `enter.ts`），`Tab` 接受（⚑），`↑↓` 在框里选；接着打字按同一个判定重看，不再成立就收起。
- **输入法**：组字中途的键根本到不了 `addKeyHandler`；自动弹只认上屏那一下；框开着时一开始组字就先藏起来（document 捕获阶段的 `compositionstart`，比编辑区自己的监听先跑），上屏之后按新的文字重筛，取消组字（编辑区不发 `edit`）也在下一拍重看一眼。
- **插入**：`insertionFor` 算出换掉哪一段（查询词，连同选区），经 `Pane.applyEdit(…, { source: 'completion' })`，一步撤销，光标落在名字后面；自己那一下的 `edit` 不当成作者在打字。
- **只对作者会写到名字的文件**：后端给的 `kind`（`completionApplies`：`chapter` / `draft` / `plot` / `character` / `lore` / `outline` / `threads`），前端不拿路径猜；小说配置、前提、世界观后端都给 `setting`、分不出哪份是配置，一律不补（⚑）；敏感词表（`sensitive`）、文风、全文大纲这些也不补——是白名单，以后新加的种类缺省不补。按键时说一句、不发请求。
- **候选框**：挂在 `body` 上 `position: fixed`（`css/standalone/names.css`），现造现拆。位置借高亮镜像层的 `measureOffset` 量查询词开头那个字（**不另起测量 DOM**），放在那一行下面、放不下翻到上面、两边都不够压 `max-height`、横向夹进视口；量不了（30 万字以上、textarea 藏着）就摆在编辑区左上角附近。框里按下鼠标 `preventDefault`（不夺编辑区焦点），点一行接受。**收起**：document 捕获阶段 `mousedown` 在框外、编辑区换了文件或切了预览、滚轮、别处滚动、窗口改大小、编辑区失焦、撤销 / 重做、改动落在查询词前面；编辑区自己滚（打字机滚动、打到底自动滚）时在微任务里重摆，光标那一行滚出视口才收。用户内容一律 `textContent`。
- **Esc**：收起并 `stopPropagation`——查找条的 Esc 监听不看 `defaultPrevented`，不拦的话一下 Esc 会把查找条也收了；专注模式同理。

## 名词高亮与悬停浮窗

`editor/nameMarks.ts` 装配（`names` 图层、浮窗、Ctrl+点击、「视图 → 名词高亮」的编辑器一半），认哪几段是名字在 `editor/namesCore.ts` 的 `nameRanges`（`tests/unit/editor/namesCore.test.js`），样式在 `css/standalone/names.css` 后半，`tests/dom/standalone/nameMarks.test.js` 钉整条链路。**不调模型**（第 4 条）。

- **名词表与补全同一份**：`names.ts` 管收发（`currentNameCatalog` / `refreshNameIndex` / `onNameCatalog`）。打开一份归这一层管的文件（与补全同一份白名单 `completionApplies`）就要表；收到 `state`（磁盘上变过）且正对着这样的文件就再问一次，没变的话后端只回指纹；表换了整层重画。开关关着时不要表。
- **认名字**（`nameRanges`）：正名与别名一趟扫完（`locateTerms`，折大小写）；长的优先、不重叠；一个字的叫法不认（⚑，满屏）；英文叫法要整词；**卡或条目自己那一份里不标它自己**（⚑，按 `path` 认）；两条叫法撞了归表里排前面的（角色 → 设定 → 未建条目）。每份文件按「哪一份文字、哪一张表」缓存。
- **`names` 图层**：`<mark class="ed-hl ed-hl-name-<来源>">`，角色 / 设定各一种淡底色，未建条目虚下划线（作者定的）。什么时候重算、打字 / 输入法 / 撤销时怎么跟上与体检同一套（`liveLayer.ts`）。选择器与 `check` 图层一样重（`:where(.ed-mirror, .ed-marked) mark.…`，后一个是只读正文），`names.css` 在 `standalone.css` 里排在 `check.css` 前面：撞在同一段字上时体检的下划线与敏感词淡底色盖过名字的；查找的底色更重，盖过两者。
- **只读正文**（候选稿审阅）：`createNameReader` 把全文连同名字的 `<mark>` 填进正文，匹配、颜色、浮窗、Ctrl+点击、右键、手指与编辑区同一份（都只认 `NameSurface`）；换表、开关由它重画，标记没变就不动；「看改动」不画。
- **悬停浮窗**：`mousemove` 记下位置，下一帧用 `rangeAtPoint` 量是不是名字、按那一段的字认回表里那一条（`nameItemOf`）；换了一个名字重新计时，停够 `HOVER_DELAY_MS`（400ms）再认一次、还是它才弹。框挂 `body`、`position: fixed`、`pointer-events: none`（不挡鼠标），贴着鼠标往下摆、靠近底边翻上去。写正名、类型（角色 / 分类 / 「分类 · 未建条目」）、别名命中时「这里写的是……」、一句话（没有就说没有）、底下一行 Ctrl+点击能打开什么。移开、移出编辑区、打字（光按修饰键不算）、滚动、滚轮、组字、失焦、换文件、编辑区重画就收起；按着鼠标拖选区时不弹；关着名词高亮时不弹（浮窗靠画着的那一层认名字）。
- **手指**（2026-10-24；2026-10-31 改）：手指点在名字上**当场弹浮窗**（不等悬停；点之后补发的 mousemove / mouseleave 不当鼠标），浮窗底下是一颗「打开角色卡 / 设定条目」（整只浮窗接住手指，按钮按下不夺焦点——正文区一失焦浮窗就收了）；点别的字、长按收起；软键盘弹着（`kb-open`，正在打字、点名字是在挪光标）时不弹。软键盘顶起来之后跟着名字挪（`resize` 时重量，挪出编辑区就收）。手指长按正文走系统的选字菜单（`view/menu.ts`），没有我们那一项；鼠标右键名字，菜单最前面「打开「X」的角色卡 / 设定条目」（`api.ts` 的 `addAreaMenu`，未建条目不给）。
- **Ctrl+点击**（Mac 上 ⌘+点击，`isMacPlatform`：Mac 的 Ctrl+点击是右键）：`mousedown` 时量是不是名字，是就 `preventDefault`（不挪光标）、发 `openEditor { path, pane: 这一块 }`（正常标签，与「转到…」一样）；未建条目没有文件，`toast` 说一句。按住修饰键指着能打开的名字时 textarea 加 `nm-link`（手形），`keydown` / `keyup` 修饰键时跟着重量。快捷键表只收键盘（`shortcuts.test.js` 逐条去按），Ctrl+点击写在浮窗、菜单说明与 README 里。

## 批注

`editor/annotations.ts` 装配（`annotations` 图层、加批注的小框、悬停卡片、右键几项、保存后重问、重新圈定），面板在 `editor/annotationsPanel.ts`，纯函数在 `editor/annotationsCore.ts`（`tests/unit/editor/annotationsCore.test.js`），样式在 `css/standalone/annotations.css`，`tests/dom/standalone/annotations.test.js` 测这一整条。模式表、格式与定位是 core 的 `model/annotation.ts`（经 `protocol.ts` 转出，前后端同一份）。

- **收发**：打开一份文件就发 `requestAnnotations`（带手上那份的 `have`）；收到 `state` 后显示着的几份当场再问，其余记一笔、切过去时再问。后端只给条目，**定位由前端按编辑区里的字做**（没保存的字也算）。改动经 `annotationOp`，回执 `annotationOpDone`，随后后端广播那一份的新批注。
- **跟着字走**：每份开着的文件记一份「批注 id → 编辑区里的位置」，改字时按 `mapLiveRange` 挪——压在批过的那段上就撑开或缩小（⚑ 与镜像层平移图层「压上就丢」不一样），整段删掉才没了；画在微任务里（镜像层的同步订阅先平移完）。批注换了一份时圈的字与位置都没变的、或者跟到现在的那段正好就是新原文的几条沿用跟到现在的位置。磁盘上的位置由网关在写盘时挪好（core 的 `workspace/annotationFollow.ts`），保存回执到了就重问一次；`reanchor` 只剩面板上「圈选中的字」这一个用处。
- **加批注的小框**：入口是右键「加批注…」、选字浮条上的「批注」（`selectionBar.ts`，见「触屏与窄屏」）、`Ctrl+Alt+M`、「编辑 → 加批注…」、面板上的「＋」。外观复用 `.modal`；五颗模式按钮（`Alt+1`…`Alt+5` 按键位认，Mac 上 ⌥1 打出的是别的字），「其它」不写说明发不出去；`Enter` 加、`Shift+Enter` 换行、`Esc` 取消；按键不往外传（作者写说明时 `Ctrl+S` 之类不被页面抢走）。上一次挑的模式记在偏好 `annotationMode`。
- **悬停卡片与右键**：与名词浮窗同一个做法（`rangeAtPoint` 量 `annotations` 图层，几条叠着挑最短的；批注一段的 class 是几个拼的，`rangeAtPoint` 要 `<mark>` 上全有才算——2026-11-30 之前只比单个 class，这一层一次都没认出来）；卡片不接鼠标，动作在右键里。
- **手指点批过的字**（2026-11-30）：软键盘开着也弹卡片（批过的那段正是要回头改的），底下一排「修改｜回复｜完成或删掉｜面板」，与右键几项一样，按下不夺焦点；「修改」开改批注的小框。卡片摆在点的那一行上面（名词浮窗摆在下面，两只不叠），跟着点下去的那个字走：键盘起落（`resize`）、正文滚动、重画时按它现在的位置重摆，滚出编辑区才收；打字、按在卡片外面、换文件就收。认手指用 `lastPressWasTouch`；连点两下的第二下归选字浮条（选中整段）。
- **面板**：压在侧栏上（`#wbSide` 挂 `an-open`），与全书查找替换同一时刻只露一块。工具栏「批注 N」由面板模块现造（插在「还原」前面），窄屏上跟着工具栏进「⋯」。「交给 Agent」发 `nf-agent-prefill`，view.js 的 `agent.ts` 接住就切到 Agent 页、把指令接在输入框后面（不替作者发），接住了再发 `attachAnnotations` 给这几份各挂一个「批注」附件（发送那一刻后端生成带 `<aN>` 标记的全文）；没人接就复制到剪贴板。「本文件」那一页每条多一颗「圈选中的字」。
