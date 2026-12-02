# 叙事线总览与时间线总览

返回上级：[editor 编辑器说明](README.md) · [media 前端总览](../../README.md)

## 叙事线总览（编辑区里的特殊标签）

`editor/threadsOverview.ts`，样式在 `css/standalone/threads.css`，后端的矩阵在 `core/views/threads.ts` 的 `buildThreadsOverview`（消息在 `core/protocol/threadsOverview.ts`），`tests/dom/standalone/threadsOverview.test.js` 钉整条链路。设计见 [../docs/design/archive/plans/2026-10-20-narrative-threads.md](../../../docs/design/archive/plans/2026-10-20-narrative-threads.md)「八」。**不调模型**（第 4 条）、不写盘。

- **只在独立版**：在 editor.js 里，探测不到 `#wbEditor` 就整个不装；工程页的入口先问 `nf-threads-query`，没人回答（插件形态）就不画（设计稿 ⚑11：插件先不做，以后要做再开一个 webview panel）。
- **是一个特殊标签**（上面「标签」那一条）：缺省开在主区，已经开在某一块就切过去；`nf-threads-command` 带 `focus`（一条线、或「未归属的伏笔」那份文件的路径）就标出那一行（`.tov-focus`，换了数据重画也标着）、数据到了滚过去一次。覆盖层 `.tov` 挂在那一块的 `.ed-stage` 里（`position: absolute; inset: 0; z-index: 3`，压过正文区），第一次用到时现造，页面模板里没有它。
- **数据按需要**（同「转到…」）：显示出来时发 `requestThreadsOverview { requestId }`，回 `threadsOverview`，认 requestId（`replace.ts` 的 `newRequestId` / `claimRequest`，回复是广播）。显示着收到 `state` / `init`（磁盘上变过）停 600ms 再要一次（连着几条只要一次）；藏着时只记一笔过期，下次显示再要；点「总览」总是再要一次。不进 `ProjectTree` / `ViewState`。换工程作废。
- **画法**：一切说法与判断（偏差、连线、逾期、状态、一行的说法）都是后端算好的，前端只画。`.tov-scroll` 是唯一的滚动容器：表头 `.tov-header` sticky top、左列 `.tov-name` sticky left、左上角两样都 sticky，横着竖着都能滚。一列 24px（`CELL`，CSS 经 `--tov-cell` 拿同一个数）、左列 220px。**格子是稀疏的**：一行只给有事件的章造 `.tov-cell`（绝对定位），列的分隔线是 `.tov-track` 的背景——几千章的书一行也只有几个节点。左列压在格子上面，所以它的底色必须不透明（收束了的行压暗字、不压整格；定位到的那一行的选中色叠在编辑区底色上），不然横着滚时底下的记号会透上来。
  - 列头：章号（`.tov-col-<state>`：已定稿 / 写了没定稿 / 只有细纲 / 都没有，底下一道颜色；定稿了、叙事线还没判的另加 `.tov-col-unjudged`——那道绿换成虚的、字压暗，四期），分卷的书上面一行卷名（相邻同卷的并成一格）；「定稿到第 N 章」是网格里一条绝对定位的竖线 `.tov-now`，叙事线落后于定稿时另一条虚的 `.tov-judged` 标「叙事线判到第 M 章」（一章都没判过不画，表头那一行说「叙事线还没判过」）。
  - 线的格子借流水线条的 `pstage-mark`：`.tov-mark-plan` ○、`.tov-mark-actual` ●、`.tov-mark-both` ◉（实心外加一圈 `box-shadow`）、`.tov-mark-dev` 红圈；计划区间 `.tov-band` 一条淡底。
  - 伏笔一行：埋 `.tov-fmark-plant`（`pstage-mark`，实际的实心、计划的空心）、收 `.tov-fmark-resolve`（转 45° 的方块，计划的空心）、弃 `.tov-fmark-drop` ✕，一格里实际的先画（弃 → 收 → 埋），没有实际的画计划的；连线 `.tov-span-done / -open / -planned`（实线 / 虚线 / 淡点线，逾期 `.tov-overdue` 标红），没收的在回收章那一格一道竖线 `.tov-due`。
- **交互**：`.tov-scroll` 上的事件委托。悬停 `.tov-cell` 弹 `.tov-tip`（`position: fixed`、`pointer-events: none`，挂在覆盖层里）：第几章、哪一行、计划与实际的事件、证据、偏差说一句；移开、滚动就收。点 `.tov-cell` / 列头 `.tov-col` 发 `openChapter`（有正文给正文路径，只有细纲给细纲路径——同工程页点章节行：正文进主区、细纲并排；都没有就 toast、不发）；点线名、伏笔名、「未归属的伏笔」（`.tov-link`）发 `openEditor`，开在总览所在的这一块（正常标签）。窄屏打开时 `revealEditor()`。用户内容一律 `textContent`。
  - **手指**（2026-10-24，见[触屏与窄屏](../mobile-and-touch.md)）：点格子 / 列头**只弹浮窗看这一格**、不打开那一章（作者定的点击语义：点一项显示它本身，不跳正文），列头浮窗里「点击打开」换成「长按打开这一章」，点别处收；兼容鼠标事件不当悬停。右键 / 长按格子与列头给「打开第 N 章」（只有细纲的「打开第 N 章的细纲」，都没有置灰）与「刷新」，空白处只有「刷新」——鼠标右键也有这一份。窄屏（≤600px）左列收到 128px（`currentNameWidth()`，量一次、宽度变了下次重画跟上）。
- **故事时间**（2026-10-24）：列头与格子的悬停带上「这一章是哪天」（`ThreadsOverviewChapter.time`，一句话）。同日「时间线总览」：原来主线组前面的「时间线」一组、「故事时间」一行与表头的月份带都挪去了[时间线总览](#时间线总览编辑区里的另一个特殊标签)，这里只管线与伏笔。

## 时间线总览（编辑区里的另一个特殊标签）

`editor/timelineOverview.ts`，样式在 `css/standalone/timeline.css`，后端在 `core/views/timeline.ts` 的 `buildTimelineMatrix`（读盘那一半是 `core/views/threads.ts` 的 `buildTimelineOverview`，消息在 `core/protocol/timelineOverview.ts`），`tests/dom/standalone/timelineOverview.test.js` 钉整条链路与工程页的入口。设计见 [../docs/design/archive/plans/2026-10-24-timeline-page.md](../../../docs/design/archive/plans/2026-10-24-timeline-page.md)。**不调模型**。

- **只在独立版、同叙事线总览的做法**：探测 `nf-timeline-query`、打开 `nf-timeline-command`（带 `chapter` 就展开、选中那一张，数据到了滚过去一次；那一张被筛选藏起来时放开筛选）；数据按需要（`requestTimelineOverview` → `timelineOverview`，认 requestId；显示着收到 `state` / `init` 停 600ms 再要一次）。覆盖层 `.tlp` 挂在那一块的 `.ed-stage` 上。
- **画法**：`.tlp-scroll` 是唯一的滚动容器。月份变了插一行 `.tlp-month`（sticky top，带季节）；一个日子一行 `.tlp-day`（grid：左列日子 `.tlp-when`、中间竖轴 `.tlp-rail` 一个点、右边卡片 `.tlp-cards`）；相邻两个日子之间空了 2 天以上插一行 `.tlp-gap`「N 天后」（照上一行卡片里最晚的 `end` 算；前端算，筛选之后照留下的重算）。卡片 `.tlp-card.tlp-<state>`：状态点、章号章名、时段与比上一章、依据，事件（线名小标签 `.tlp-chip.tlp-c<n>`，色块 `--tlp-c0`…`--tlp-c7` 是一套校验过色盲区分度的分类色、不循环，第 9 条线起与「未归属的伏笔」一样 `.tlp-cx` 灰；名字照正文的颜色写）收着时最多 3 条，没有事件给梗概；对账报了的 `.has-issue` 左边一道红、红字一条一行；回忆 `.tlp-flashback` 虚线框、缩进。
- **交互**：单击卡片展开 / 收起（`.is-open`，详情 `.tlp-detail` 与全部事件带原文）、选中（`.is-selected`），只换那一张、不整页重画（保住滚动位置）。右键卡片：改时间、重推这一章（机器写的、还没推的才给）、从这一章起重推、打开这一章（`openChapter`）、打开细纲、打开小说配置——改时间、重推发工程页同一个 `projectAction`，后端照旧先问。右键标题栏与空白处：改历法与起点、填为起点、补推、重推、打开小说配置、刷新（设置都在右键：标题栏上只有「只看有问题的」「线」两个筛选与「刷新」）。筛选只在前端、不记住。
