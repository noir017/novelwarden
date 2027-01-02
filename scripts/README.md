# scripts — 构建与诊断工具

这里只放构建与诊断脚本。**自动化测试在 [`tests/`](../tests/README.md)**（`npm test`）。

| 脚本 | 用途 |
|---|---|
| [detect-addons.js](detect-addons.js) | 构建期探测 `extensions/*` 可选扩展目录，生成 gitignored 的 `src/core/addons/generated.ts` 与 `media/src/addons/generated.ts`；目录被删掉时生成空注册表，主工程与前端零静态依赖 `extensions/*`。 |
| [build-media.js](build-media.js) | 把 `media/src/` 下的前端源码（TS + CSS 片段）用 esbuild 打包成 `dist/media/` 的四个 `.js` 与两个 `.css`（IIFE，classic script；`dist/` 整个不入库）。`compile` / `watch` / `embed-media` / `typecheck` / `test:dom` 前都会跑到。**加新产物**要在 `JS_ENTRIES` / `CSS_ENTRIES` 里加一条；在已有产物内部拆模块不必动它。 |
| [embed-media.js](embed-media.js) | 把前端资源 base64 内嵌成 `src/shells/standalone/mediaAssets.ts`（生成文件，已 gitignore），供 `bun build --compile` 的单文件可执行使用；**顺带写进 `PRODUCT_VERSION`**（仓库根 `package.json` 的版本号，「关于」显示它——单文件旁边没有 `package.json`，运行时去读只能读到 0.0.0）。`.js` / `.css` 从 `dist/media/` 取（构建产物），`icon.svg` 从 `media/` 取（仓库静态文件）。会先跑一次 `build-media`，所以内嵌的永远不是过期产物。`typecheck` / `test:e2e` / `dist` 前会自动跑。**新增产物后要把它加进这里的 `built` 数组。** |
| [ui-texts.js](ui-texts.js) | 扫出源码里写死的中文文案，由 `embed-media.js` 写成 `UI_TEXTS`；操作记录只留这里面的字。 |
| [usage-report.js](usage-report.js) | 分析操作记录，按别扭程度出一份 Markdown。用法 `node scripts/usage-report.js [文件或目录…] [--days N]`，不给就读配置目录下的 `usage/`。 |
| [gen-cli-skill.js](gen-cli-skill.js) | 从 `NOVEL_TOOLS` 与 `MCP_INSTRUCTIONS` 自动生成/更新 `skills/novelwarden-cli/`（`SKILL.md` 与 `references/tools.md`）。用法 `npm run skill:cli`，`--check` 校验同步，`--out <目录>` 同步到指定技能目录。 |
| [build-sidecar.js](build-sidecar.js) | 把独立版编译成**带 target triple 后缀**的单文件可执行，落到 `src/shells/desktop/binaries/`，供桌面壳（Tauri）当 sidecar 打包。与 `npm run dist` 同源同产物，只有文件名和落点不同——Tauri 的 `externalBin` 认「同名 + `-<triple>`」这个约定。用法 `npm run sidecar`（当前平台）/ `npm run sidecar:all`（连 Windows 一起，Bun 交叉编译）。由 `tauri.conf.json` 的 `beforeDevCommand` / `beforeBuildCommand` 自动触发，一般不必手动跑。**加平台**要在 `TARGETS` 里加一行，同时给 CI 的 matrix 加一台 runner（sidecar 能交叉编译，Rust 壳不能）。 |
| [build-android-server.js](build-android-server.js) | 把独立版用 esbuild 打成**node 跑的单文件**（`server.cjs`，`ws` 一起打进去），给 Android 壳当内置服务端——手机上没有 Bun，别的出单文件的路（`bun build --compile`）走不通。先跑 `embed-media`。用法 `node scripts/build-android-server.js <输出文件>`，由 `src/shells/android/scripts/build.sh` 调；`tests/integration/shells/nodeServer.test.js` 也调它的 `bundleServer`（前端资源用占位，免得并行的测试撞上重建中的 `dist/media`）。 |
| [verify-css.js](verify-css.js) | 比对两份 CSS 是否等价：规则集合一条不多一条不少，且「同选择器 + 同属性」的相对顺序没被改变（那才影响层叠）。拆分或重排 `media/src/css/` 的片段后拿它对着旧产物验一遍。用法 `node scripts/verify-css.js <旧> <新>`。 |
| [verify-vsix.js](verify-vsix.js) | 解析 `.vsix` 实际 ZIP 中央目录并按白名单校验交付清单：缺必要运行/展示文件、含重复条目或夹带白名单外文件均失败，供本地验证与 `release.yml` 闸门调用。用法 `node scripts/verify-vsix.js <vsix 路径>`。 |
| [diag-stream.js](diag-stream.js) | 诊断用：对着真实服务商跑一次流式请求，把分块与解析结果打出来。需要真实 API Key，不进任何自动化流程。 |
| [eval-discuss-prefix-cache.js](eval-discuss-prefix-cache.js) | 离线对照脚本（D1 / Todo 35）：用固定合成样本重放同主题、跨角色追问与紧预算滑窗讨论，校验比较组输入一致性并输出未知项留空的结果模板（零外部调用，不改生产顺序）。 |
| [eval-knowledge/](eval-knowledge/) | 离线对照实验：现状、只改查询、统一文档三种资料维护方式的合成剧本与书稿副本测量，原型不进 `src/`。结论见 [P0 报告](../docs/design/specs/2027-01-01-agent-knowledge-p0-report.md)。 |
| [smoke-acp-agents.ts](smoke-acp-agents.ts) | 托管 ACP agent 端到端冒烟脚本：对本机已安装的外部 agent CLI 实测启动期锁写盘与 HTTP/stdio MCP 注入。 |

> `check-core-purity.js` 已迁去 [`tests/contract/corePurity.test.js`](../tests/contract/corePurity.test.js)——它是一条架构断言，属于测试。
> 十九个 `smoke-*.js` 已迁去 `tests/`，按测试类型分目录，见 [tests/README.md](../tests/README.md)。
