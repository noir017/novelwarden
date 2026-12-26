# 安装、部署与首次上手

返回：[README](../../README.md)

## 快速开始

### 独立 Web 版

```bash
# 方式一：源码直接跑（需要 Bun）
npm install
npm run standalone                                   # 空窗口；上次没关文件夹则恢复
npm run standalone -- sample-novel                   # 打开该目录
npm run standalone -- sample-novel --no-open --port 4000
npm run standalone -- init [目录]                    # 终端交互式初始化（缺省才是当前目录）

# 方式二：编译成单文件可执行
npm run dist                                         # 产出 dist/novelwarden（当前平台）
./dist/novelwarden sample-novel

# 方式三：npm 包
npm i -g novelwarden && novelwarden
```

服务缺省只绑定 `127.0.0.1`、无鉴权，只服务本机；WebSocket 额外校验 `Origin`，挡住恶意网页跨源写入。配置与 API Key 存在 `~/.novelwarden/config.json` / `secrets.json`；从旧版本升级的机器仍读原来的 `~/.novelforge/`（新目录不存在时回退过去，不会动旧文件）。

页面是一个 VS Code 式的工作台：左边活动栏切「对话 / 工程 / 文件 / 版本 / 历史 / 日志 / 设置」（启用可选扩展 `extensions/acp/` 时在「对话」之后增加「Agent」页签），右边是编辑器，中间的分隔条可拖（双击复位）。不带目录启动时是空窗口（编辑区是欢迎页，见[第一次用](#第一次用)），「文件 → 新建一本书 / 导入写好的书 / 打开文件夹」在同一进程里开工程，不必重启服务。每个浏览器窗口各开一个工程，网址上带着 `?project=<工程目录>`，刷新、收藏都回到这个工程。

### Docker（放到服务器上远程访问）

每次发版都会往 GHCR 推一份独立版镜像，amd64 / arm64 都有：`ghcr.io/noir017/novelwarden:latest`（或钉版本 `:X.Y.Z`；`:edge` 是在 CI 里手动点出来的最新构建）。

镜像里服务绑 `0.0.0.0`，别的机器连得进来，所以**必须配访问令牌**（环境变量 `NOVELWARDEN_TOKEN`，至少 16 位；旧名 `NOVELFORGE_TOKEN` 仍然认），没配就拒绝启动。用 docker compose：

```yaml
# docker-compose.yml；同目录的 .env 里写一行 NOVELWARDEN_TOKEN=…（可用 openssl rand -hex 24 生成）
services:
  novelwarden:
    image: ghcr.io/noir017/novelwarden:latest
    restart: unless-stopped
    ports:
      - "3680:3680"
    environment:
      NOVELWARDEN_TOKEN: ${NOVELWARDEN_TOKEN}
      TZ: Asia/Shanghai
    volumes:
      - ./data:/data
```

```bash
mkdir -p data && sudo chown -R 65532:65532 data   # 镜像以非 root 的 uid 65532 运行
docker compose up -d
```

- **一个卷全装下**：`/data` 是容器里的家目录，配置与 API Key 在 `/data/.novelwarden/`，书也放在 `/data` 下（「打开文件夹」从这里开始列）。备份它就够了。
- **用 git 同步书**：镜像里带 git 与 ssh，在容器里直接用，例如 `docker compose exec novelwarden git -C /data/我的书 pull`（要进 shell 就 `docker compose exec novelwarden bash`）。git 的身份（`git config --global user.name …`）记在 `/data/.gitconfig`，SSH 密钥放 `/data/.ssh/`，都在卷里、重建容器不丢。Novelwarden 自己不碰 `.git`——app 里的版本管理是存档点，git 只是你自己的同步工具。
- **登录**：浏览器打开 `http://<服务器>:3680/`，输一次令牌，记住 30 天。换令牌重启之后，旧的登录全部作废。
- **公网要套 HTTPS**：令牌在 http 上是明文传的，直连只适合内网。要经公网访问，就在前面加一层 HTTPS 反代，并且要转发 `Host`（或 `X-Forwarded-Host`）和 WebSocket 升级头（`Upgrade` / `Connection`），不然对话页连不上。没设令牌时只认本机地址（`127.0.0.1`、`localhost`），经域名或反代访问一律拒绝，先设令牌再用。
- **MCP**：`claude mcp add --transport http novelwarden http://<服务器>:3680/mcp --header "Authorization: Bearer <令牌>"`。这一条连接就能访问 `/data` 下一层里的全部书（镜像缺省 `NOVELWARDEN_LIBRARY=/data`），agent 调用时带 `project=书名` 指定哪本，不必先在网页里打开。
- **容器里用托管 agent（ACP）**：缺省镜像不带外部 agent CLI（保持精简）。需要时用可选构建参数自行构建，例如 `docker build --build-arg INSTALL_AGENTS=claude .`（支持逗号分隔 `claude`、`codex` 或 `all`；不传参数时与缺省镜像完全一致）。登录凭据放到容器家目录 `/data` 对应的卷里即可随重启保留（或直接传环境变量 `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`）：
  - Claude Code：挂宿主 `~/.claude` 到 `/data/.claude`（或 `docker compose exec novelwarden claude /login`）
  - Codex：挂宿主 `~/.codex` 到 `/data/.codex`（或 `docker compose exec novelwarden codex login`）
  - OpenCode：如自装 `opencode`，挂 `~/.config/opencode` 与 `~/.local/share/opencode` 到 `/data/` 下对应路径
  - 挂宿主目录时注意 uid 65532 权限（可 `chown -R 65532:65532` 或按需只读挂载）。
- 不用 Docker 也行：独立版可以用 `--host 0.0.0.0` 绑到别的地址，规则一样，绑非回环地址就必须设 `NOVELWARDEN_TOKEN`。只要设了令牌，即使只绑本机也照样要登录。

### 桌面 App（Windows / Linux）

双击就开的普通桌面应用。它是一层纯壳：里面装的就是独立 Web 版的单文件可执行，所以界面、功能、数据落点与独立 Web 版完全一致。

```bash
npm run app:dev      # 开发运行（需要 Rust 工具链）
npm run app:build    # 出安装包（Linux: AppImage / deb，Windows: NSIS）
```

Windows 安装包必须在 Windows 上构建，见 [.github/workflows/app.yml](../../.github/workflows/app.yml)；细节与已知坑见 [src/shells/desktop/README.md](../../src/shells/desktop/README.md)。

### Android App

手机上用：装 Release 里的 `Novelwarden-<版本>-android-arm64.apk`（arm64 手机，Android 8 起）。界面就是独立 Web 版的那个页面，手机上是窄屏布局。打开就是本机用法，要连服务器在返回键弹的菜单里点「服务端设置…」换：返回键先一层层收起菜单、弹窗和正文，收完了才弹这个菜单。

- **本机**：服务就跑在手机上，不用另外开电脑。书放在「Documents/Novelwarden」（旧版本是 `Documents/NovelForge`，已装的 app 继续读旧目录；要授「所有文件访问」，文件管理器、同步盘都看得到，卸载 app 也不删）；不授权就放在 app 自己的目录，卸载时一起删。API Key 留在 app 私有目录。用着的时候通知栏挂一条「本机服务在运行」：写一章要几分钟，切到别的 app 也不会断；从最近任务里划掉 app，服务一起关。
- **远程**：连一台已经部署好的服务（上面的 Docker，或用 `--host` 绑出去的独立版），填地址和令牌（令牌也可以空着、在网页登录页上输，输对一次 app 就记住）。书在服务器上，手机只是个窗口。

手机上（浏览器打开同样如此）：导航在底栏，有对话、工程、正文、版本，Agent、文件、历史、日志、设置收在「更多」里；标题栏右边的「⋯」是文件 / 编辑 / 视图 / 帮助菜单；返回键先收菜单、弹窗和正文。电脑上右键的地方改成**长按**（正文和输入框里长按是手机自带的选字菜单）；编辑区标签条上有撤销、重做、保存，「⋯」里有预览、细纲、补全名词这些；打字时顶上和底下的栏都让开。电脑上要悬停才看得到的，手指点一下或长按也看得到——点正文里的名字弹一句话（里面有「打开角色卡 / 设定条目」），长按章节行有「细纲速览」，叙事线总览点格子看这一格（长按打开那一章）。还有几处原生的悬停提示（行上的小圆点、时间线卡片上的完整日期）手机上看不到。构建与已知限制见 [src/shells/android/README.md](../../src/shells/android/README.md)。

### VS Code 插件

```bash
git clone https://github.com/noir017/novelwarden.git && cd novelwarden
npm install
npm run compile
```

在 VS Code 里打开本仓库，按 `F5` 启动 Extension Development Host（自动打开 `sample-novel/` 示例工程）。插件在扩展市场里叫 **Novelwarden**；命令面板里搜 `Novel:` 能看到全部命令。插件没有内置编辑器，写正文用 VS Code 自己的编辑器；整理与生成的功能都在。

### 第一次用

独立版与桌面版一打开是欢迎页，左边三条路：**新建一本书**、**导入写好的书（txt）**、**打开文件夹**；右边一段「怎么上手」。之后随时从「帮助 → 欢迎页面」再打开它。

**写一本新书**

1. 点「新建一本书…」，填书名（作者可以空着），「放在」缺省是上一本书所在的文件夹，点「选…」可以换。点「新建」，就在那里建一个以书名命名的文件夹，整本书都在里面。
2. 建好之后左边自动切到「工程 → 章节」，点「新建第 1 章」，起个章名（也可以空着），右边打开就能写。`Ctrl` + `S` 保存；写完一章，在「章节」页空白处右键「新建章节文件」接着建下一章。
3. 想让 AI 协助写作，可在对话页自由讨论或选定一章单次生成正文，或接入外部 MCP Agent 协作（见[也能接着写](project-and-writing.md#也能接着写)）。

**导入一本写好的书**

1. 点「导入写好的书（txt）…」，挑一本 txt（UTF-8 / GBK 都认）。每章开头要有单独一行的章标题，如「第一章 雪夜」「第12章」「楔子」。
2. 表单上先告诉你认出几章、多少字、丢掉了什么（书名简介、卷标题、目录）；书名缺省取文件名。点「导入」，建好一本书，原稿按章切成一章一份放进去，原 txt 不动。认不出章的话改好 txt 里的章标题再来。
3. 要把细纲、角色卡、设定、剧情线整理出来，先配一个模型（下一条），再在工程页「故事架构」组右键点「从已写正文补齐…」（见[已经写好的书](auto-organize.md#已经写好的书导入然后一键补齐)）。

**配模型（可选）**：光用编辑器不需要模型。要整理或生成时，到「设置」页点一个预设添加服务商 → 填 API Key → 点该模型的「测试」（见[配置](configuration.md#配置)）。之后每写完一章点一下「同步」，档案就跟到这一章。

**已经在用的书**（比如从 Git 拉下来的）用「打开文件夹」；还不是小说工程的文件夹，工程页会给「初始化小说工程」。正文本来就是一章一个文件的，直接放进 `chapters/`（文件名以章号开头，如 `001-雪夜.txt`；GBK 的也认，在这里改过一次就存成 UTF-8）。插件版没有欢迎页：打开文件夹后用命令面板 `Novel: 初始化小说工程`。

**旧工程照常打开**：以前用 Novel Forge 建的工程，元数据目录是 `.novelforge/`（更早的版本是 `.novel/`），照样能打开、能写。程序只读旧目录，不会自动搬；要迁到新的 `.novelwarden/`，只会在你确认后改名，旧目录不会删。
