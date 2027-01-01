# workspace — 工程的唯一读写网关

`list` / `read` / `write` / `edit` / `move` / `copy` / `mkdir` / `remove` / `search` 九个方法，加上领域写入器与字节原样退回 `restoreBytes`，是整个工程**唯一**允许写盘的地方（AGENTS 第 7 条）。`tests/contract/gatewayWrites.test.js` 逐文件守护，网关外新增写盘会直接标红。

允许在网关之外写盘的仅限非创作产物：会话文件（`model/session.ts`，删除仍共用 `trashPathFor`）、新工程脚手架与 manifest（`model/project.ts`）、旧目录确认后改名迁移、工程 SQLite 痕迹库（第 17 条）与工程外全局配置（`~/.novelwarden/`）。

## 文件

| 文件 | 职责 |
|---|---|
| [index.ts](index.ts) | ★ `Workspace` 门面：9 个基础文件方法、只读预检 `checkMove`、领域写入器与 `initializeProject`。 |
| [kind.ts](kind.ts) | ★ `kindOfPath(project, relPath)`：纯函数、零 I/O、绝不抛；判定路径种类并屏蔽越界路径。 |
| [target.ts](target.ts) | 路径 → 对象名（`formatTarget` / `describeTarget`）：纯函数、零 I/O、绝不抛；换不回来的退回路径，views 与 tools 共用。 |
| [guard.ts](guard.ts) | ★ 统一入口八条守卫与「写不进去的三处」检查，以及 `copy` 来源守卫 `guardCopySource`。 |
| [disk.ts](disk.ts) | 改作者文件的唯一底层出口：写/改名/复制/删前先记账（`journal`），写有批注文件时同步挪批注；覆盖写先写临时文件再改名（`model/fs.ts` 的 `writeFileAtomic`），写到一半失败旧稿不动。 |
| [journal.ts](journal.ts) | 单步改动账（`withJournal`）：外部 agent 与作者采纳候选稿动文件前强制存历史快照（支持 `strictSnapshot` 存版失败即停），结账产出 `FileChange` 供撤销。 |
| [history.ts](history.ts) | 历史版本：覆盖创作产物前按字节存旧版快照（`.novelwarden/history/`），搬家时快照跟随。 |
| [checkpoints.ts](checkpoints.ts) | 存档点：整本内容寻址快照（`.novelwarden/checkpoints/`）、差异对比、保留裁剪与进程内排队。 |
| [syncBase.ts](syncBase.ts) | 同步基线：同步那一刻的正文按同步指纹存在 `checkpoints/syncbase/`，供判微改与出改动清单；覆盖已同步正文前补存，没人记着的放 30 天后清（一天最多清一遍）。 |
| [candidates.ts](candidates.ts) | 章节候选稿的版本存储（`.novelwarden/candidates/<编号>/`）：版本只追加、索引原子换掉、一份稿一个队列，支持从回收站校验并原子整份恢复。 |
| [annotationFiles.ts](annotationFiles.ts) | 批注文件跟随被批文件改名/搬家（含章节伴生与细纲改标题），绝不覆盖、绝不抛。 |
| [annotationFollow.ts](annotationFollow.ts) | 写盘时按改动前后差异平移批注位置并排队写回，绝不挡写盘。 |
| [gitVersions.ts](gitVersions.ts) | 只读读取工程所在 git 仓库的单文件历史提交与 blob，不写 `.git`、不碰工作区。 |
| [gitSync.ts](gitSync.ts) | 工程级「Git 自动同步」开启后的自动提交与推送；合并远端在 `.git` 里的临时工作树做，合得上才换过来；工程库、临时文件、会话（`sessions/`）、回收站（`.trash/`）与候选稿（`candidates/`）默认挡在 Git 外面。 |
| [gitLock.ts](gitLock.ts) | 自动同步的 git 被强杀留下的 `index.lock`：确认是自己留下、没人在用才清。 |
| [search.ts](search.ts) | 全文检索：零模型调用朴素扫描，跳过 `.trash/` 与历史版本，支持 `order=earliest|latest`（缺省升序），分开统计单文件与全局截断。 |
| [trash.ts](trash.ts) | 回收站原路径元数据（`.trash-meta.json`）、只读查询（含候选稿按稿件聚合）、文本预览、内容指纹与恢复范围/歧义/冲突分析。 |
| [handlers/index.ts](handlers/index.ts) | 种类 → handler 注册表，未识别路径落回 `plain`，绝不抛。 |
| [handlers/types.ts](handlers/types.ts) | Handler 契约：`render` / `resolve` / `booked` / `after` / `companions` / `afterCopy`。 |
| [handlers/setting.ts](handlers/setting.ts) | 架构文件（`config.md` / `premise.md`）按原文直接写，无记账。 |
| [handlers/plot.ts](handlers/plot.ts) | 细纲渲染、写 `upstreamHash`、`renderFinalizedPlot` 定稿写回与副本清定稿指纹（`afterCopy`）。 |
| [handlers/chapter.ts](handlers/chapter.ts) | 章节伴生跟随（草稿、细纲及各自历史快照）；没初始化过的文件夹存下一章时补一份 `project.json`。 |
| [handlers/doc.ts](handlers/doc.ts) | `style` / `review` / `globalSummary` / `threads` / `character` / `lore` 读写处理。 |
| [handlers/plain.ts](handlers/plain.ts) | `other` / `draft` 纯文本直通处理，无记账。 |

## 核心契约与不变量

### 八条守卫（`guard.ts`）

| # | 守卫 | 触发结果 |
|---|---|---|
| 1 | 路径规范化（绝对路径 / `..` 逃逸 / 空串） | `WsError('outOfRoot')` |
| 2 | 工程根包含检查（解析绝对路径复核） | `WsError('outOfRoot')` |
| 3 | 固定目录保护（禁改名/删除） | `WsError('protected')` |
| 4 | `.trash/` 与 `.novelwarden/history/` 禁写入/搬入/复制入/建目录（均只读可读） | `WsError('inTrash')` / `WsError('inHistory')` |
| 5 | 读写大小上限 2 MB（`copy` / `move` / `writeExport` 例外） | `WsError('tooLarge')` |
| 6 | 同名不覆盖（`mode: 'create'`、目标已存在） | `WsError('exists')` |
| 7 | 覆盖前审阅（`reviewReplace` 或合并视图 `opts.merge`；已确认调用方可传 `review: false`）；审阅期间别处又存过就拿最新的再审一次；作者手改过的没写进去就说明原因、拿它再审一次 | 拒绝 → `{ skipped: true }` |
| 8 | 内容 hash 乐观锁（内置编辑器对磁盘消失更严，见 `files/fileEditing.ts`） | `WsConflictError(diskText, diskHash)` |

- **落盘前一刻再核一遍**：第 6、8 条在换上去的前一刻同步重核（`guardLanding`），守卫过后别处的保存、改名、新建插不进来；核没过的不写、不进改动账。
- **写不进去的三处**：内部文件（`sessions/`、工程库、`checkpoints/`、`candidates/`）、`.trash/`、`.novelwarden/history/`。区界限（如章节不能挪进角色目录）属工程页规则，由 `files/fileOps.ts` 先判再调网关。
- **不真删（第 6 条）**：`remove` 与 `deletePlot` 均经 `trashPathFor` 保留原相对路径搬入 `.novelwarden/.trash/`（同名加序号）。
- **改名先预检**：名字就是文件名，改名只 `move` 不写内容；先调只读 `checkMove(from, to, { plot: true })`，一章正文与细纲要么都改名、要么都不动。
- **复制（`copy`）与建目录（`mkdir`）**：均过守卫；`copy` 整棵树预检全过才动盘、原样字节拷贝（`COPYFILE_EXCL`）、不带伴生文件；细纲副本走 `afterCopy` 清掉 `writtenFrom` / `sourceHash` / `cast` 并保留原 `upstreamHash`（章号变更时清除）。

### 种类与新鲜度指纹链（`kind.ts` · 第 9 / 10 / 18 条）

- **种类**：`setting`、`style`、`globalSummary`、`threads`（`threads/*.md`）、`sensitive`（`.novelwarden/sensitive.txt`，存历史但不进指纹链）、`review`（`.novelwarden/review.md` 审核指南，存历史但不进指纹链与任何上下文）、`plot`（`summaries/` 下镜像路径）、`chapter`（不认扩展名）、`character`、`lore`、`draft`（永不自动进上下文）、`annotation`（`.novelwarden/annotations/` 镜像路径）、`ledger`（`.novelwarden/ledger/` 下镜像正文路径的 `.jsonl` 章节履历：只经 `ledger` 工具追加，通用 write / edit 拒写；不存历史版本、不进存档点，随正文改名搬家）、`other`。老目录 `scenes/`、`volumes/`、`manuscripts/`、`plots/`、`skills/` 判 `other` 但仍受 `isProtectedPath` 保护。
- **记账下沉与不变量（第 18 条）**：
  - 手写产物（无 `upstreamHash` / `writtenFrom`）永不标脏。
  - `plotContentHash` 只哈希小节，不含 frontmatter 与 `status: done`。
  - 任何 `write` 到 `plot` 均按当前梗概刷新 `upstreamHash`；写正文经 `recordWrittenFrom` 记 `writtenFrom`；`finalizePlot` 先把旧细纲备份进 `.trash/` 与历史版本，再更新七节与「设定」、写 `sourceHash` / `cast` 并刷新 `writtenFrom`。

### 历史版本、存档点、改动账与全文检索

- **历史版本（`history.ts`）**：覆盖创作产物前按原字节存 `.novelwarden/history/<relPath>/<时间戳>.txt`（每份最多留 50 个，10 分钟内小改节流，`snapshotNow` 与 `journal` 跳过节流；`.notes.json` 存备注）；首次建目录写入 `.gitignore`（`*`）；搬家跟随、失败只打 warn 绝不挡写盘或搬家（第 1 条）。
- **存档点（`checkpoints.ts`）**：`.novelwarden/checkpoints/` 按 sha256 内容寻址存整本快照（不碰 `.git`）；手动永留、自动留 30 个并按锁清理孤立对象；单份超 2 MB 记进 `skipped`（第 2 条）；退回走 `restoreBytes` 原样写回且不重跑 handler。
- **同步基线（`syncBase.ts`）**：`finalizePlot`、`markPlotUnchanged`、`markSynced` 与覆盖一章已同步正文之前各存一份 `checkpoints/syncbase/<sourceHash>.txt`；内容对不上文件名当没有，找不到时到这一章的历史版本里找（第 18 条 (c)）。
- **外部 agent 改动账（`journal.ts` + `disk.ts`）**：`withJournal` 内动文件前必存快照（`anyKind`），搬家记成一条 `moved`（原路径 → 新路径），结账输出供 `features/agentUndo.ts` 按文件撤销：改了的放回、建的进回收站、删的建回、改名的改回原名（`restoreMove`，第 25 条）。
- **章节候选稿（`candidates.ts`）**：内部文件，列目录、检索、存档点、Git 与普通读写改名都碰不到，只经 `candidate:编号@版本` 点名；变更不进改动账（第 25 条的例外），写回正式章节走 `write`。
- **全文检索（`search.ts`）**：跳过 `.trash/`、`history/` 与二进制，超限文件计入 `dropped`、路径列在 `oversize`，并分开记单文件与全局省略条数（`perFileDropped` / `limitDropped`，第 2 条）；每份文件的命中数（`files`）不受上限与方向影响，坏正则降级字面量，支持 `order=earliest|latest`（缺省按章号升序，无章号文件始终在后）。

## 领域写入器（`index.ts`）

| 方法 | 用途与落点规则 |
|---|---|
| `writePlot` / `deletePlot` | 按正文镜像路径（无正文按子目录+章号标题）写/删细纲；删细纲同步清除对应章的计划叙事线事件。 |
| `recordWrittenFrom` / `restampPlotChain` | 仅改细纲 frontmatter 对应指纹键，不动正文、不存历史、不给无 frontmatter 手写细纲补头。 |
| `patchPlotLore` | 单独/补记设定时仅替换细纲「设定」一节。 |
| `dropNameCopies` | 删掉一份对象文件里与文件名一致的名字副本（旧版本另记的 `name` / `title` / `no` 与标题行），原样写回不跑 handler；细纲跟着新正文改名之前调。 |
| `finalizePlot` | 定稿反向更新正文镜像细纲（无则新建），备份旧版进 `.trash/` 与历史并刷指纹。 |
| `restoreBytes` | 存档点按原字节退回，过守卫与乐观锁、跳过节流存历史、不跑 handler。 |
| `restoreFromTrash` | 从回收站按原字节恢复到原路径，复核内容指纹并经 `guardCreate` 与 `COPYFILE_EXCL` 禁止覆盖，失败保留原件可重试。 |
| `restoreMove` | 撤销外部 agent 的一次改名：搬回原路径（带乐观锁、历史版本与批注跟着回去），不带伴生——伴生在改动账上各有一条。 |
| `createChapter` / `createChapterAt` / `createChapters` / `ensureDraft` | 新建章节（默认 `.txt`，不写标题行：章名就是文件名）与空草稿镜像。 |
| `writeExport` | 导出全文到 `导出/<书名>.txt`，豁免 2 MB 上限、不存历史不审阅，支持 `mode: 'create'` 防并发覆盖与 `expectedTargetHash` 落盘前核对，仍拦越界与禁写区。 |
| `writeCharacter` / `writeLore` / `writeGlobalSummary` | 按各自 slug 或固定路径写入并存历史。 |
| `createThread` / `updateThread` | 新建叙事线（同名跳过，第 19/28 条）；外科式更新单条线或「未归属的伏笔」。 |
| `setParagraphStyle` | 仅改 `config.md` frontmatter 的 `paragraphStyle`，带乐观锁、不弹覆盖审阅。 |
| `initializeProject` | 建固定目录 → 经网关 `create` 写空模板（已有不动）→ 最后写 manifest。 |

详细算法、边界与历史背景见各 `.ts` 文件头部注释及 [docs/design/archive/plans/2026-10-20-checkpoints.md](../../../docs/design/archive/plans/2026-10-20-checkpoints.md)、[2026-10-22-outline-from-plots.md](../../../docs/design/archive/plans/2026-10-22-outline-from-plots.md)。
