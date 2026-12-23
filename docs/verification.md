# 验证规范

改完怎么证明改对了：环境前提、分级命令、取证标准、模块索引、收尾清理。命令均在仓库根执行，耗时为 4 核 Linux 开发机上的实测参考值。

## 1. 环境与前提

| 项 | 要求 |
|---|---|
| Node | CI 用 22，开发机 24 实测可用；`node:test` 跑 unit / integration / dom / contract |
| Bun | 跑 `test:e2e`、`standalone`、`dist`、`sidecar`；缺 Bun 时 e2e 直接报 127 |
| 依赖 | `npm ci`；不需要任何 API Key 或外部服务，测试一律用假模型 `tests/helpers/fakeProvider.js` |
| Rust 工具链 + 系统 WebKit 库 | 只有桌面壳（Tauri）要；本机没有就走 CI `app.yml`（手动触发） |
| JDK 17+ / Android SDK 34 | 只有 Android 壳要；aapt2 只出 x86_64，arm64 机器默认走 CI `android.yml`（手动触发） |

环境变量（只列名字，值一律自己给）：

| 变量 | 用途 |
|---|---|
| `NOVELWARDEN_HOME`（旧名 `NOVELFORGE_HOME`） | 全局配置目录；手工起服务时指到临时目录，别污染自己的配置 |
| `NOVELWARDEN_TOKEN`（旧名 `NOVELFORGE_TOKEN`） | 独立版令牌；绑非回环地址时必填，手工烟测时 `env -u` 掉，免得继承外部值 |
| `NF_TEST_LOGS` / `NF_TEST_STACK` / `NF_TEST_MAX_FAILS` | 测试失败时多打日志 / 调用位置 / 展开条数，见 `tests/README.md` |
| `NOVELFORGE_KEYSTORE` / `NOVELFORGE_KEYSTORE_PASSWORD` / `NOVELFORGE_KEY_ALIAS` | 仅 Android release 签名；不给就只能出 debug 包 |

运行边界：

- 推 main 触发 `docker.yml`：先跑 `npm test`，过了才出镜像；其余流水线只在手动触发或推 `v*` tag 时跑，出包前也都先跑 `npm test`。
- `tests/e2e/standalone/server.test.js` 写死监听 3995–3999，被占用时 e2e 会挂；别在这段端口上起手工服务，也别并行跑两份 e2e。
- 本机与 CI 的 Node / Bun 版本不同，本机全绿不保证 CI 绿，发版后要盯 `release.yml`。
- 生成文件（`dist/`、`src/shells/standalone/mediaAssets.ts`、`src/core/addons/generated.ts`、`media/src/addons/generated.ts`）都不入库，靠脚本钩子现生成，见第 3 节假阳性。

## 2. 分级验证命令

### 小改动（单文件 / 单模块）

```bash
npm run typecheck                                                            # ~20s，根 + media/ 两套 tsconfig，会先跑 embed-media
node --test --test-reporter=./tests/reporters/quiet.mjs tests/unit/model/markdown.test.js   # 单文件 <1s，换成对应测试
npm run test:unit                                                            # ~15s，2270 条
npm run test:contract                                                        # ~2s，架构边界与版本号等不变式
```

- 单跑 `tests/dom/**` 前先 `node scripts/build-media.js`（~0.3s），单个 dom 文件 ~2.5s。
- `--test-name-pattern` 配 `"tests/unit/**/*.test.js"` 仍会逐个起进程（~14s），能指定文件就指定文件。
- 改了工具的 description 或参数说明：`npm run skill:cli` 后再跑 `node scripts/gen-cli-skill.js --check`。

### 核心改动（`src/core/**`、协议、壳、前端）

```bash
npm run test:integration   # ~38s，真临时工程 + 假模型
npm run test:dom           # ~112s，jsdom 跑 dist/media（pre 钩子自动构建）
npm run test:e2e           # ~15s，Bun 起真 HTTP/WS 服务（pre 钩子自动 embed）
npm test                   # ~190s，typecheck + test:node + test:e2e；改 src/core/** 必跑
```

手工烟测独立版（只用临时目录与临时端口）：

```bash
mkdir -p /tmp/nw-verify-smoke/home && cp -r sample-novel /tmp/nw-verify-smoke/book
node scripts/embed-media.js
env -u NOVELWARDEN_TOKEN -u NOVELFORGE_TOKEN NOVELWARDEN_HOME=/tmp/nw-verify-smoke/home \
  bun run src/shells/standalone/main.ts /tmp/nw-verify-smoke/book --port 36899 --no-open \
  > /tmp/nw-verify-smoke/server.log 2>&1 &
echo $! > /tmp/nw-verify-smoke/pid
for i in $(seq 30); do curl -sf -o /dev/null http://127.0.0.1:36899/media/view.js && break; sleep 0.5; done
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:36899/media/view.js   # 期望 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:36899/api/tools       # 期望 200
bun run src/shells/standalone/main.ts mcp status --url http://127.0.0.1:36899   # 期望 exit 0，列出当前工程
```

页面交互用真浏览器（如 Playwright）打开 `http://127.0.0.1:36899/` 截图验证。收尾见第 5 节。

### 发版前

```bash
git status --short          # 必须为空，npm version 要求工作区干净
npm ci && npm test          # 全量门禁（preversion 也会再跑一次）
npm run compile             # VS Code 扩展 dist/extension.js，~0.5s
npm run dist                # 单文件可执行 dist/novelwarden；新增前端产物时把第 2 节烟测里的
                            # `bun run src/shells/standalone/main.ts` 换成 `./dist/novelwarden` 再跑，验 /media/<产物> 为 200
node scripts/gen-cli-skill.js --check
```

桌面壳与 Android 壳在本机缺工具链时，发版前手动触发一次 `app.yml` / `android.yml` 确认能编出来；正式发版只走 `npm version patch|minor|major` → `git push --follow-tags`。

## 3. 客观取证标准

| 场景 | 判定为通过的证据 |
|---|---|
| node 组测试 | 退出码 0，且输出最后一行 `✓ 通过 N，N 条，…s`；失败行以 `✗ 文件:行号` 开头 |
| e2e | 退出码 0，且 `N pass` / `0 fail`；ACP 组被跳过时会标 skip |
| typecheck | 退出码 0、无 `error TS` 行；两个 `tsc` 都要跑到 |
| 独立版启动 | 日志出现 `服务已启动：`、`MCP 已就绪：`、`HTTP API 已就绪：` 三行 |
| 接口 | `/media/view.js` 200、`/api/tools` 200 且 JSON 含 `"tools"`；配了令牌时未登录访问 `/` 为 401 |
| CLI | `novelwarden mcp status --url <地址>` 退出码 0，打印「当前工程」 |
| 前端 | jsdom 断言（`tests/dom/**`）或真浏览器截图；只看源码改动不算验证 |

常见假阳性：

- **测了旧前端**：单跑 `node --test tests/dom/...` 或 `bun test tests/e2e/` 不经 npm 钩子时，读的是上次构建的 `dist/media/` 与 `mediaAssets.ts`；先跑 `node scripts/build-media.js` / `node scripts/embed-media.js`。
- **直接 `bun run src/shells/standalone/main.ts` 也是旧资源**：独立版 `/media/*` 一律取自内嵌的 `mediaAssets.ts`，不读磁盘，改了 `media/src/` 必须重新 embed。
- **名字过滤没命中也是绿的**：`--test-name-pattern` 一条都没匹配上时照样 `✓ 通过 1`、退出码 0，要核对条数。
- **ACP 组被跳过**：`extensions/acp/addon.ts` 不存在时 `acpAgents.test.js` 整组 skip，`0 fail` 不代表测过 ACP。
- **取消类测试**：假模型不看 `signal`，取消后后续步骤照样拿到应答，断言要看调用次数而不只看结果。
- **只跑了根 tsconfig**：单独 `npx tsc --noEmit` 漏掉 `media/`，要用 `npm run typecheck`。
- **边跑边改**：测试现场用 esbuild 打包 `src/`（`tests/helpers/load.js`），`npm test` 没跑完就改同一个工作区的源码，结果混着新旧代码；要边改边跑基线，就在另一个 checkout 里跑。
- **本机绿 ≠ CI 绿**：Node / Bun 版本不同，见第 1 节。

已知偶发红（假阴性）：e2e「选中一章 → 切到单章目标并推状态 › 全书讨论不带单章流水线」是测试自身竞态（上一步迟到的推送被当成本步的），约五次挂一次；单独重跑 `npm run test:e2e` 能过即可，连续挂才是真问题。

## 4. 高频模块功能索引

| 模块 | 入口文件 | 对应测试 | 验证命令 |
|---|---|---|---|
| 数据层 | `src/core/model/*.ts` | `tests/unit/model/<同名>.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs tests/unit/model/chapterFile.test.js` 换文件名；再跑 `npm run test:unit` |
| 写盘网关 | `src/core/workspace/index.ts`、`guard.ts`、`history.ts`、`checkpoints.ts`、`gitSync.ts` | `tests/integration/workspace/`、`tests/unit/workspace/`、`tests/contract/gatewayWrites.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/workspace/*.test.js"` |
| 上下文装配 | `src/core/context/recipes.ts`、`builder.ts`、`pack.ts`、`layers/select.ts`、`layers/recap.ts`、`prompts.ts` | `tests/integration/context/`、`tests/unit/context/`；`brief` 配方的渲染基线在 `tests/integration/tools/queryTools.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/context/*.test.js" tests/integration/tools/queryTools.test.js` |
| 单章生成 | `src/core/generation/generate.ts`、`chapterCheck.ts`、`continuation.ts` | `tests/integration/generation/`、`tests/unit/generation/` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/generation/*.test.js"` |
| 定稿与整理 | `src/core/features/finalize.ts`、`threads.ts`、`storyTime.ts`、`characterCard.ts`、`lore.ts`、`derive.ts` | `tests/integration/features/finalize.test.js`、`threads.test.js`、`storyTimeline.test.js`、`characterCard.test.js`、`lore.test.js`、`derive.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/integration/features/*.test.js"` |
| novel 工具 | `src/core/tools/novel/index.ts`、`locator.ts`、`write.ts`、`sync.ts` | `tests/integration/tools/`、`tests/unit/tools/`、`tests/contract/cliSkillSync.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/tools/*.test.js" && node scripts/gen-cli-skill.js --check` |
| MCP / REST | `src/core/mcp/server.ts`、`rest.ts`、`grants.ts` | `tests/unit/mcp/`、`tests/integration/mcp/backend.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/mcp/*.test.js"` |
| 控制器 | `src/core/controller/index.ts` | `tests/integration/controller/`、`tests/unit/controller/` | `node --test --test-reporter=./tests/reporters/quiet.mjs "tests/{unit,integration}/controller/*.test.js"` |
| 消息协议 | `src/core/protocol/in.ts`、`out.ts` | 两套 tsconfig + 前端用例 | `npm run typecheck && npm run test:dom` |
| 前端 | `media/src/view/index.ts`、`editor/index.ts`、`explorer/index.ts`、`bridge/index.ts`、`css/` | `tests/dom/view/`、`tests/dom/standalone/`、`tests/unit/editor/` | `node scripts/build-media.js && node --test --test-reporter=./tests/reporters/quiet.mjs tests/dom/standalone/editor.test.js` 换文件名 |
| 独立版壳 | `src/shells/standalone/main.ts`、`server.ts`、`cli.ts`、`auth.ts` | `tests/e2e/standalone/server.test.js`、`tests/unit/shells/` | `npm run test:e2e`，再按第 2 节手工烟测 |
| Android 内置服务端 | `scripts/build-android-server.js`、`src/shells/standalone/nodeServe.ts` | `tests/integration/shells/nodeServer.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs tests/integration/shells/nodeServer.test.js`；出包走 CI `android.yml` |
| VS Code 壳 | `src/shells/vscode/extension.ts` | `tests/integration/shells/vscodeMcp.test.js` | `npm run compile && node --test --test-reporter=./tests/reporters/quiet.mjs tests/integration/shells/vscodeMcp.test.js` |
| 桌面壳 | `src/shells/desktop/tauri.conf.json`、`src/shells/desktop/src/` | 无本地用例 | `npm run sidecar`（sidecar 能本机出）；安装包走 CI `app.yml` |
| ACP 扩展 | `extensions/acp/addon.ts` | `tests/unit/acpProcess.test.js`、`tests/unit/acpRuntime.test.js`、`tests/integration/shells/acpStandaloneNode.test.js`、`tests/e2e/standalone/acpAgents.test.js` | `node --test --test-reporter=./tests/reporters/quiet.mjs tests/unit/acpProcess.test.js tests/unit/acpRuntime.test.js && npm run test:e2e` |
| 架构边界 | 全仓 | `tests/contract/layerBoundary.test.js`、`corePurity.test.js`、`shellPurity.test.js` | `npm run test:contract` |

## 5. 收尾清理清单

- **进程**：按 pid 杀，`kill "$(cat /tmp/nw-verify-smoke/pid)"`；查残留用 `pgrep -af '[s]tandalone/main.ts'`，且要单独一条命令跑——同一条命令行里还出现字面 `standalone/main.ts` 时它会匹配到自己的 shell。禁止 `pkill -f <词>`。
- **e2e 临时目录**：`tests/e2e/standalone/server.test.js` 每跑一次会在系统临时目录留下 `nf-e2e-win-*`、`nf-e2e-empty-*`、`nf-e2e-multi-*`、`nf-e2e-other-*`、`nf-e2e-auth-*` 各一个；跑前记下 `ls /tmp`，跑后用 `comm` 对出本次新增的确切路径再逐个删，不用通配符。
- **手工烟测目录**：`rm -rf /tmp/nw-verify-smoke`（只删这一个确切路径）。
- **名字过滤的残留**：带 `--test-name-pattern` 跑 unit 时部分用例的收尾被跳过，会留下 `novelwarden-edlabel-*`、`novelwarden-write-fm-*`、`novelwarden-wskind-*`，同样按 `comm` 对出的确切路径删。
- **端口**：`ss -ltn | grep ':36899 '` 无输出才算回收。
- **worktree**：建在 `.worktrees/<名>`，用完 `git worktree remove .worktrees/<名>` 并删掉对应临时分支。
- **工作区**：`git status --short` 只剩本次有意的改动；`sample-novel/` 不得有任何变化（`tests/contract/sampleNovel.test.js` 有 hash 断言）。
