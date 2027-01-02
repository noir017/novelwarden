# media — 前端资源

面板的全部前端代码，两个形态共用。插件形态由 [../src/shells/vscode/webviewHtml.ts](../src/shells/vscode/webviewHtml.ts) 生成 HTML 加载（侧边栏 / 编辑器标签页），独立形态由 [../src/shells/standalone/page.ts](../src/shells/standalone/page.ts) 加载。两份页面的 pane 结构来自同一处：[../src/shells/shared/panes.ts](../src/shells/shared/panes.ts)。

## 仓库里只有源码，产物在 `dist/media/`

`media/` 下入库的只有 `src/`（TypeScript 与 CSS 片段）、`icon.svg` 与本文件。`view.js` / `editor.js` / `explorer.js` / `bridge.js` / `view.css` / `standalone.css` 由 [`../scripts/build-media.js`](../scripts/build-media.js) 生成到 **`dist/media/`**——和 `dist/extension.js` 同一个去处，整个 `dist/` 都不入库。

```
npm run media          # 构建一次（→ dist/media/）
npm run compile        # 连同扩展主体一起构建（F5 调试前跑这个）
npm run watch          # 监听重建
npm run typecheck      # 含 media/tsconfig.json，前端与协议对不上会报错
```

`embed-media.js`、`standalone`、`dist` 都会先跑一次构建，所以克隆下来直接 `npm run standalone` 不会撞上「找不到 view.js」。**没跑过构建就按 F5，webview 会 404 一片白**——两个宿主的 `localResourceRoots` 里现在有 `dist/media/`，那儿空着就什么都加载不到。

产物是 IIFE 格式的 classic script，不是 ES module：webview 的 CSP 用 nonce 放行脚本，而 nonce 不传递给 `import` 进来的模块——原生模块要么得开 `strict-dynamic`，要么就打包，这里选打包。顺带 jsdom 的 `window.eval` 也只吃得下 classic script。

独立版的 `/media/*` 是**路由名不是路径**：字节全部来自 `embed-media.js` 内嵌进 `mediaAssets.ts` 的表，URL 不必跟着产物目录改。

## 目录与子模块索引

| 路径 | 产物（在 `dist/media/`） | 加载于 | 职责与详细文档 |
|---|---|---|---|
| [`src/view/`](src/view/README.md) | `view.js` | 两者 | 面板主体：消息流、极简创作页、日志页、设置页、合并视图、闸门、右键菜单、存档点弹窗；工程页见 [`src/view/project/`](src/view/project/README.md) |
| `src/addons/` | 并入 `view.js` | 两者 | 前端可选扩展槽契约（`MediaAddon`）与构建期探测注册表（如 `extensions/acp/media/` 托管 Agent 页签与设置面板） |
| [`src/editor/`](src/editor/README.md) | `editor.js` | 仅独立版 | 内置编辑器：双编辑区、标签与乐观锁保存、撤销/重做、高亮镜像层、查找替换与段落排版；专题见 [总览页](src/editor/overviews.md)、[快捷键/预览/外观专注](src/editor/shortcuts-and-preview.md)、[写作辅助工具](src/editor/tools.md) |
| [`src/explorer/`](src/explorer/README.md) | `explorer.js` | 仅独立版 | 侧栏「文件」页的真实目录树懒加载资源管理器 |
| `src/bridge/` | `bridge.js` | 仅独立版 | 把 WebSocket 伪装成 webview API（含断线 outbox、自动重连、心跳与「登录已失效」提示） |
| `src/usage/` | 并入 `bridge.js` | 仅独立版 | 操作记录（缺省关，关着时不挂监听）：捕获阶段记点击有没有反应、弹层开合、快捷键与动作名，攒着送给服务端；不记内容 |
| `src/css/view/` | `view.css` | 两者 | 面板样式，全部走 `--vscode-*` 变量 |
| `src/css/standalone/` | `standalone.css` | 仅独立版 | 深 / 浅 / 护眼三套主题变量、工作台布局与正文排版变量（`look.css`） |
| `src/protocol.ts` | — | — | 从 `core/protocol` 转出全部前后端消息类型（纯类型，零运行时代码） |
| `src/globals.ts` | — | — | 跨产物通信交集（`__nfToast`、`__nfContextMenu` / `__nfShowMenu` 与 `nf-*` 自定义事件） |
| `src/dom.ts` / `src/vscodeApi.ts` | — | — | 建 DOM 工具（`el()`）、取 webview API 与消息监听封装 |
| `src/touch.ts` / `src/narrow.ts` | — | — | 触屏指针与软键盘探测、三档宽度（手机 < 640px、平板 640–1023px、宽屏）判断；适配细节见 [触屏与窄屏](src/mobile-and-touch.md) |
| `src/systemOpen.ts` | — | — | 服务那台机器上有没有能打开文件的系统程序（容器里没有），没有就不给「在系统中打开」「外部打开」 |
| [icon.svg](icon.svg) | —（静态文件） | 两者 | 活动栏与编辑器标签页图标（`stroke="currentColor"`，跟随主题色） |

## 类型是真的会被检查的

`src/protocol.ts` 用 `import type` 直接从 [../src/core/protocol/](../src/core/protocol/index.ts) 转出 `InMessage` / `OutMessage` 等全部类型（只有类型跨过这条边界，一行运行时代码都不会被打包进来）。**改协议后端加了字段、改了名字，前端对不上会直接编译不过**——这以前只是一句「记得同时改 view.js」的注释约定。

`media/tsconfig.json` 是独立的一份（`lib` 带 DOM，`moduleResolution: Bundler`），`npm run typecheck` 会连它一起跑。

## 前端关键契约

- **前端无状态**：一切数据来自 `ViewState` / `ProjectTree` 全量推送，前端只保留 UI 状态（草稿、展开/折叠、正在编辑的回复）。webview 销毁重建后一条 `ready` 就能完整恢复。
- **DOM 结构只有一份**：共享面板骨架统一在 [../src/shells/shared/panes.ts](../src/shells/shared/panes.ts)；独立版外壳在 `standalone/page.ts`，第二块编辑区与动态工具条由 `editor/` 按需生成（详见 [`src/editor/README.md`](src/editor/README.md)）。
- **宿主差异用能力探测，不判断环境**：通过 `maybeById`、`document.getElementById('wbEditor')`、媒体查询与 `pointerType` 探测能力，不看 UA 或环境标志（见 [../src/shells/README.md](../src/shells/README.md) 与 [触屏与窄屏](src/mobile-and-touch.md)）。
- **CSP 与零外部依赖**：webview CSP 只允许本地资源与 nonce 脚本，两个形态均不引任何外部脚本或 CDN。
- **两形态隔离**：`standalone.css`、`editor.js`、`explorer.js` 仅由独立版加载；独立版样式只在 `src/css/standalone/` 改动，不动 `src/css/view/`。
- **跨产物通信只经 `src/globals.ts` 三样东西**：`window.__nfToast`、`window.__nfContextMenu` / `window.__nfShowMenu`、以及 `nf-*` 自定义事件（`nf-editor-*`、`nf-files-moved`、`nf-reveal-in-files`、`nf-*-query` / `nf-*-command`、`nf-selection-query`、`nf-dirty-query` 等）。`editor/shortcuts.ts` 是零状态纯数据表，供菜单写快捷键标签，不作通信通道。
- **不拼 HTML 字符串渲染用户内容**：一律 `createElement` + `textContent`（`src/dom.ts` 的 `el()`）。
- **预览与等宽字体分离**：无扩展名或 `.txt` 章节隐藏 Markdown 预览但保持正文字体；仅 `.json` / `.yml` 等结构化文件使用 `.mono`。
- **两处 `countWords` 口径不同，勿合并**：`editor/words.ts` 与 core 口径一致（中文按字、英文按词）；`view/format.ts` 统计去空白字符数用于模型回复长度。
- **更多细则**：面板各页、浮窗与右键菜单见 [`src/view/README.md`](src/view/README.md)；工程页五页签见 [`src/view/project/README.md`](src/view/project/README.md)；内置编辑器乐观锁、镜像层与工具链见 [`src/editor/README.md`](src/editor/README.md)；触屏与窄屏交互见 [src/mobile-and-touch.md](src/mobile-and-touch.md)。

## 测试

- [`../tests/dom/`](../tests/dom/) 使用 jsdom 测**构建产物**（`dist/media/*.js`），从两套 HTML 模板提取 body，按 `view/` 与 `standalone/` 分模块覆盖，清单见 [../tests/README.md](../tests/README.md)。改了 `media/src/**` 需先 `npm run media`（`npm run test:dom` / `npm test` 会自动构建）。
- [`../scripts/verify-css.js`](../scripts/verify-css.js) 比对两份 CSS 规则集合与同选择器属性顺序是否等价，用于样式拆分校验。

## 新增产物

加一个新的 `.js` / `.css` 产物：先写源码入口，再改三处配置（AGENTS.md 与 `standalone/README.md` 说的「三处」就是下面的 2–4 步）：

1. `media/src/<名字>/index.ts`（或 `src/css/<名字>.css`）放源码；
2. [`../scripts/build-media.js`](../scripts/build-media.js) 的 `JS_ENTRIES` / `CSS_ENTRIES` 加一条；
3. [`../scripts/embed-media.js`](../scripts/embed-media.js) 的 `built` 数组加一条——漏了这步，`bun build --compile` 出的单文件会 404；
4. 页面里引用：独立版 `standalone/page.ts`，需要时插件 `vscode/webviewHtml.ts`。

**在已有产物内部拆模块不用改任何配置**，直接 import 即可——这正是这次改造要换来的东西。
