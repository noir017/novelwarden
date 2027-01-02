# Novelwarden

**写长篇小说的编辑器，边写边把整本书整理清楚。**

写长篇难的常常不是写不出字，而是管不住：写到几十上百章，谁在哪几章出过场、现在是什么状况，某个门派的规矩当初是怎么定的，哪条伏笔埋了还没收，哪条支线已经二十章没动静——全靠自己记，或者另开一堆笔记手工维护，越写越乱。

Novelwarden 做三件事：

1. **小说编辑器**（核心）——专为长篇打造：双编辑区并排看正文与细纲、按书分段排版、码字统计、写作体检（禁用词/敏感词）、角色与设定名补全/高亮、批注、全书查找替换、乐观锁保存、历史版本与整本存档点。详见 [内置编辑器手册](docs/guide/editor.md)。
2. **自动整理**——照你写下的正文自动维护四份档案：**每章细纲**、**角色卡**、**设定**、**剧情线与故事时间**。已写好的书导入后一键补齐；每写完一章点一下「同步」，档案自动跟进，且永不覆盖你手改过的内容。详见 [自动整理手册](docs/guide/auto-organize.md)。
3. **单章 AI 续写与外部 Agent 协作**——对话页提供自由讨论与极简单章正文生成（单次流式出稿、默认隔离旧稿重写、写后确定性体检）；多步规划与复杂协作通过外部 MCP Agent（13 个工程工具，按书里的对象读写，含写前简报、体检、影响面三个只读查询、改名、单章同步、章节履历与章节候选稿）或独立可选扩展 `extensions/acp/`（托管 ACP agent）完成。详见 [工程页与 AI 续写](docs/guide/project-and-writing.md)。

![编辑器：左边工程页按章列出同步状态与字数，中间是第 3 章正文（角色名、设定名标了底色），右边并排开着这一章的细纲](docs/screenshots/editor.png)

所有数据都是工程目录里的普通 Markdown（`.novelwarden/`，兼容旧 `.novelforge/`、`.novel/`）：可以用别的编辑器改，可以用 Git 管，程序挂了数据也还在。

四种形态共用同一套核心：**独立 Web 版（含 Docker）**、**桌面 App**、**Android App**、**VS Code 插件**（内置编辑器在前三种中，插件复用 VS Code 编辑器）。

## 快速开始

| 形态 | 启动方式 | 详细说明 |
|---|---|---|
| **独立 Web 版** | `npm install && npm run standalone`（需 Bun）或 `npm i -g novelwarden && novelwarden` | [独立 Web 版](docs/guide/getting-started.md#独立-web-版) |
| **Docker 远程部署** | `ghcr.io/noir017/novelwarden:latest`（需配 `NOVELWARDEN_TOKEN` ≥ 16 位，挂载 `/data`） | [Docker 部署](docs/guide/getting-started.md#docker放到服务器上远程访问) |
| **桌面 App** | 下载 Release 安装包，或 `npm run app:dev` / `npm run app:build`（需 Rust） | [桌面 App](docs/guide/getting-started.md#桌面-appwindows--linux) |
| **Android App** | 安装 Release 的 `Novelwarden-*-android-arm64.apk`（支持本机运行与连接远程服务） | [Android App](docs/guide/getting-started.md#android-app) |
| **VS Code 插件** | 扩展市场搜索 **Novelwarden**，或克隆后 `npm install && npm run compile` 按 `F5` | [VS Code 插件](docs/guide/getting-started.md#vs-code-插件) |

首次上手（新建一本书、导入 txt 原稿、配置模型与打开旧工程）见 [首次上手指南](docs/guide/getting-started.md#第一次用)。

## 文档导航

| 文档 | 内容 |
|---|---|
| [安装、部署与首次上手](docs/guide/getting-started.md) | 四种壳详细安装、Docker/HTTPS/MCP/ACP 容器配置与新手流程 |
| [内置编辑器手册](docs/guide/editor.md) | 标签与双区、排版与批注、查找/全书替换、保存冲突、历史版本、存档点、外观专注、统计体检与名词补全 |
| [自动整理手册](docs/guide/auto-organize.md) | 细纲、连续性事实、角色卡、设定名录、叙事线总览、故事时间与时间线总览 |
| [工程页与 AI 续写](docs/guide/project-and-writing.md) | 工程页五页签操作、极简单章正文生成、外部 MCP 工具与可选 ACP 托管协作 |
| [配置与目录结构](docs/guide/configuration.md) | 服务商与模型协议、模型分档与转写、上下文详细度、全部设置项与工程目录树 |
| [旧工程迁移指南](docs/migration/single-source.md) | 旧格式工程手工迁移至单一真相源结构 |
| [按章切片迁移指南](docs/migration/chapter-sliced-cards.md) | 旧角色卡与设定条目手工迁成「底稿 + 变化 + 暗设挂伏笔」，重写旧章不剧透 |
| [名字迁移指南](docs/migration/name-from-filename.md) | 名字只认文件名：工程页「整理名字副本」删掉旧版本在文件里另记的名字 |
| [AGENTS.md](AGENTS.md) · [docs/CONSTRAINTS.md](docs/CONSTRAINTS.md) | 开发者/代理架构地图、常用命令与 1–29 条行为红线 |
| [docs/design/README.md](docs/design/README.md) | 当前有效设计稿索引与历史施工计划归档说明 |

## 快捷键

下面列出独立版与桌面版内置编辑器的快捷键（Windows / Linux；Mac 上 `Ctrl` 换 `⌘`、`Alt` 换 `⌥`），编辑器里按 `Ctrl` + `/` 可随时调出同款面板。

#### 快捷键一览

标题栏「帮助 → 快捷键一览」或 `Ctrl` + `/` 打开一个面板，按分组列出全部快捷键，顶上可以筛（打键名或说明都行，比如 `Ctrl+F`、`预览`）；`Esc`、点面板外面、或再按一下 `Ctrl` + `/` 关掉。菜单上写的键与面板、与下面这张表是同一份；Mac 上自动写成 `⌘` / `⌥`。

「在哪儿管用」：**哪里都行**——焦点在左边对话输入框里也认；**编辑区里或页面上**——焦点在对话输入框这类别的输入框里时不拦，留给浏览器；**光标在编辑区里**——只在正文里，别处照常是浏览器自己的。标着「浏览器多半拦不住」的两个（`Ctrl` + `W`、`Ctrl` + `N`）在浏览器里会被浏览器拿去，桌面版里管用。

| 分组 | 按键 | 做什么 | 在哪儿管用 | 说明 |
|---|---|---|---|---|
| 文件与标签 | `Ctrl` + `P` | 转到一章或一个文件（「转到…」） | 哪里都行 |  |
|  | `Ctrl` + `S` | 保存当前这一份 | 哪里都行 |  |
|  | `Ctrl` + `W` | 关掉当前标签（有没保存的修改先问） | 哪里都行 | 浏览器多半拦不住：在浏览器里会关掉整个网页（有没保存的内容时浏览器先问一句）；桌面版里管用 |
|  | `Ctrl` + `N` | 新建文件 | 哪里都行 | 浏览器多半拦不住：在浏览器里会开一个新窗口；桌面版里管用 |
|  | `Ctrl` + `O` | 打开文件夹… | 哪里都行 |  |
|  | `Alt` + `PageUp` | 上一章 | 编辑区里或页面上 | 正开着某一章的正文或细纲时 |
|  | `Alt` + `PageDown` | 下一章 | 编辑区里或页面上 | 正开着某一章的正文或细纲时 |
| 编辑 | `Ctrl` + `Z` | 撤销（每个文件各记各的） | 光标在编辑区里 |  |
|  | `Ctrl` + `Y` / `Ctrl` + `Shift` + `Z` | 重做 | 光标在编辑区里 |  |
|  | `Ctrl` + `X` | 剪切 | 能打字的地方（浏览器自己的） |  |
|  | `Ctrl` + `C` | 复制 | 能打字的地方（浏览器自己的） |  |
|  | `Ctrl` + `V` | 粘贴 | 能打字的地方（浏览器自己的） |  |
|  | `Ctrl` + `A` | 全选 | 能打字的地方（浏览器自己的） |  |
|  | `Tab` | 缩进；选中几行时每行行首加一级 | 光标在编辑区里 | 正文一级是两个全角空格，其余文件两个半角空格 |
|  | `Shift` + `Tab` | 去掉一级缩进 | 光标在编辑区里 |  |
|  | `Enter` | 另起一段 | 光标在编辑区里 | 正文按这本书的分段格式（空一行或段首缩进）；Markdown 列表接着往下写 |
|  | `Shift` + `Enter` | 只换行、不缩进 | 光标在编辑区里 |  |
|  | `Ctrl` + `Alt` + `M` | 加批注（选中的字；没选中就是光标那一段） | 光标在编辑区里 |  |
|  | `Alt` + `1` | 挑批注的模式 | 加批注的小框里 | Alt+1 到 Alt+4 依次是删除、修改、增加、其它 |
| 段落 | `Alt` + `↑` / `Alt` + `↓` | 这一段与上 / 下一段对调 | 光标在编辑区里 |  |
|  | `Shift` + `Alt` + `↓` / `Shift` + `Alt` + `↑` | 把这一段复制一份放在下面 / 上面 | 光标在编辑区里 |  |
|  | `Ctrl` + `Shift` + `K` | 删掉这一段 | 光标在编辑区里 |  |
|  | `Ctrl` + `Enter` | 不管光标在哪，在这一段下面另起一段 | 光标在编辑区里 |  |
| 查找替换 | `Ctrl` + `F` | 查找（这一份文件） | 编辑区里或页面上 | 焦点在左边对话输入框里时还是浏览器自己的查找 |
|  | `Ctrl` + `H` | 替换（这一份文件） | 编辑区里或页面上 |  |
|  | `F3` | 下一处 | 编辑区里或页面上 |  |
|  | `Shift` + `F3` | 上一处 | 编辑区里或页面上 |  |
|  | `Enter` | 下一处 | 查找条的查找框里 |  |
|  | `Shift` + `Enter` | 上一处 | 查找条的查找框里 |  |
|  | `Enter` | 替换当前这一处、跳到下一处 | 查找条的替换框里 |  |
|  | `Ctrl` + `Shift` + `F` | 全书查找 | 哪里都行 |  |
|  | `Ctrl` + `Shift` + `H` | 全书替换（光标进替换框） | 哪里都行 |  |
| 名词补全 | `Alt` + `/` | 名词补全：列出角色名、地名这些名字 | 光标在编辑区里 | 只在正文、草稿、细纲、角色卡、设定、叙事线里 |
|  | `↑` / `↓` | 选上一个 / 下一个名字 | 补全框开着时 |  |
|  | `Enter` / `Tab` | 插入选中的名字 | 补全框开着时 | 边打边弹出来的框只认 Tab，回车照常换段 |
| 视图 | `Ctrl` + `Shift` + `V` | 预览 / 编辑切换 | 编辑区里或页面上 | 只对 Markdown（.md）文件；别的文件照常是粘贴 |
|  | `Ctrl` + `=` | 正文字号放大 | 光标在编辑区里 | 光标不在正文里时是浏览器自己的整页缩放 |
|  | `Ctrl` + `-` | 正文字号缩小 | 光标在编辑区里 |  |
|  | `Ctrl` + `0` | 正文字号还原 | 光标在编辑区里 |  |
|  | `Ctrl` + `B` | 显示 / 收起左侧栏 | 哪里都行 |  |
|  | `Ctrl` + `Alt` + `B` | 显示 / 收起对话栏 | 哪里都行 |  |
|  | `Ctrl` + `J` | 显示 / 收起底部面板（日志） | 哪里都行 |  |
|  | `F8` | 专注模式：进去 / 出来 | 哪里都行 |  |
|  | `Esc` | 退出专注模式 | 专注模式里 | 查找条、面板、菜单开着时先收它们 |
| 面板与帮助 | `Ctrl` + `/` | 快捷键一览（就是这一张） | 哪里都行 |  |
|  | `Ctrl` + `K` | 命令面板：搜菜单里的每一项，回车就是点它 | 哪里都行 |  |
|  | `F9` | 标一句「这里不好用」 | 哪里都行 | 先在「设置 → 通用 → 操作记录」里打开 |
|  | `↑` / `↓` | 选上一条 / 下一条 | 「转到…」面板里 |  |
|  | `Enter` | 打开选中的那一条 | 「转到…」面板里 |  |
|  | `Ctrl` + `Enter` | 开在右边第二块编辑区 | 「转到…」面板里 |  |
|  | `Esc` | 收起面板、弹窗或菜单 | 面板、弹窗、菜单开着时 | 查找条、全书查找替换、补全框、码字统计、体检、外观面板、对话框都是 |
| 文件页 | `Ctrl` + `C` | 复制选中的文件或文件夹 | 「文件」页的树上选中一行时 |  |
|  | `Ctrl` + `X` | 剪切选中的文件或文件夹 | 「文件」页的树上选中一行时 |  |
|  | `Ctrl` + `V` | 粘贴到选中的文件夹 | 「文件」页的树上选中一行时 |  |


## 开发

```bash
npm install
npm run compile      # 打包插件与前端资源（F5 调试前必须有）
npm run watch        # 监听构建
npm run typecheck    # tsc --noEmit
npm test             # typecheck + 全部测试（不需要 API Key）
npm run standalone   # 起独立 Web 服务（改完样式需重启）
npm run dist         # 编译独立版单文件可执行（dist/novelwarden）
```

测试在 [`tests/`](tests/README.md)，按类型分 unit / integration / dom / e2e / contract，运行器是 Node 自带的 `node:test`。三个壳的 F5 配置见 [.vscode/README.md](.vscode/README.md)。代码结构、模块地图与必须遵守的行为约束见 [AGENTS.md](AGENTS.md) 与 [src/README.md](src/README.md)。

## 致谢

- [AI-Novel-Writer](https://github.com/EthanYoQ/AI-Novel-Writer)（GPL-3.0）：拆书与叙事线排线的做法参考自它
- [Humanizer-zh](https://github.com/op7418/Humanizer-zh)、[fiction-humanizer-zh](https://github.com/deedeekong07-alt/fiction-humanizer-zh)（MIT）：写作体检禁用词与文风约束的部分条目参考自它们

## License

[AGPL-3.0](LICENSE)
