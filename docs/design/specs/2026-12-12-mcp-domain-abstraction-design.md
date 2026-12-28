# MCP 领域抽象重构与外部写作技能解耦设计

> 已于 v0.7.0 落地。之后工具清单、`annotations` 动作、连续性事实的写权限与 `sync` 参数都改过，现状以 [src/core/tools/README.md](../../../src/core/tools/README.md) 为准。
> 关联约束：[docs/CONSTRAINTS.md](../../CONSTRAINTS.md)（第 1、2、3、4、7、8、14、18、19、24、25、28 条）；[2026-12-02-single-source-design.md](2026-12-02-single-source-design.md)。

## 1. 底层思想

**agent 只按书里的对象说话（第 12 章、第 12 章细纲、林默这张卡、黑雾这条设定），磁盘上怎么放只有 Novelwarden 知道，由它负责换算。**

1. **结构知识只放一处**：元数据目录名、分卷子目录、前导零、细纲镜像正文——只在服务端 `locator` 换算一次；外部技能只讲写法，不讲目录。
2. **规则由代码保证**：镜像位置、单源边界、机器字段由写入口守住，不靠 agent 自觉（「写不错」而不是「别写错」）。
3. **模型调用收口**：本期 MCP 只有「同步一章」调模型；角色卡、设定、叙事线定义等事实由 agent 自己写，Novelwarden 负责校验与记账。

`locator` 之于寻址，等同 `Workspace` 之于写盘：唯一入口，底层仍 100% 经 `Workspace` 网关落盘。

## 2. 目标与非目标

**目标**

1. 所有工具以对象名 `target` 为主要口径，输出一律用对象名。
2. 工具从 14 个收为 10 个：去掉 `characters` / `lore` / `extract` / `book` 与 `summary` 的批量同步、重建全文大纲；同步只留单章 `sync`。
3. 写入支持按小节、当场校验、守单源边界、保护机器字段。
4. 支持分卷。
5. 外部写作技能剥离路径与目录约定。

**非目标**

1. 不改磁盘格式与目录布局，不影响四种壳的编辑器功能。
2. 不削弱网关守卫、改前存版与按文件撤销（第 7、19、25 条）。
3. 不开放删除、改名、移动、`bash`、越界路径；不恢复 `generate` / `pipeline`（第 24、25 条）。
4. 不删工程页按钮：MCP 去掉的动作在工程页照常可用。
5. `brief` 不内联原文（不做 bundle）：靠「相关对象」清单 + 一轮并发 `read`。

## 3. 对象名 `target`

### 3.1 种类与新建落点

| 对象名 | 指什么 | 新建落点 |
|---|---|---|
| `config` / `premise` / `style` / `global` | 小说配置 / 全书走向 / 文风指南 / 全文大纲 | 元数据目录下固定位置 |
| `chapter:N` | 第 N 章正文 | 已有 `plot:N` 照它镜像（`chapterPathForPlot`）；否则按 `volume` 或 `subdirForNewChapter(N)`，`NNN[-标题].txt` |
| `plot:N` | 第 N 章细纲 | 已有 `chapter:N` 照它镜像（`plotPathForChapter`）；否则按 `volume` 或 `plotPathOfNo(N, title)` |
| `character:名` | 角色卡 | `characters/<名>.md` |
| `lore:名` / `lore:分类/名` | 设定条目 | `lore/[<分类>/]<名>.md` |
| `thread:名` | 叙事线（含 `thread:未归属的伏笔`） | `threads/<名>.md` |

### 3.2 写法规则

- 全角、半角冒号都认；章号前导零归一（`chapter:012` → `chapter:12`）。`第12章` 等自由写法不认，报错给出规范写法。
- `#小节` 只认精确小节名或白名单 frontmatter 字段（3.5），认不出报错并列出该对象可用的小节。
- 名字含 `#`、`:` 不做转义，改用路径。
- **路径**：新建只认对象名；读、搜、批注、改已存在文件可传工程内相对路径，进来先换算成对象名，换算不出按普通文件处理。

### 3.3 歧义不猜

- 同号多份正文（`listChapters` 允许并存）：读写都报歧义，列出候选路径，要求用路径点名。
- 孤儿细纲（正文改名留下的）：沿用 `plotFor` 配对，结果里提示孤儿存在。
- 角色卡：读按 slug → name → aliases 匹配；写只认 name / slug，别名命中报错并给出正式名；多命中报错列候选。
- 设定跨分类重名：报错列出全部 `lore:分类/名`。

### 3.4 输出口径

- 输出一律用对象名；路径只在 `read` / `write` 回执首行与 `catalog` 章节表各出现一次，如 `chapter:12（chapters/第一卷/012-夜访.txt）`。
- 搜索命中写成 `chapter:12#48`。
- 对话页工具条、改动账（`ChangeJournal`）、按文件撤销仍记真实路径。

### 3.5 小节与字段

| 种类 | 小节（以 model 常量为准） | 可写 frontmatter 字段 |
|---|---|---|
| `plot` | `PLOT_SECTION_KEYS` 七节 + 设定 / 叙事线 / 故事时间 | `targetWords` |
| `character` | `CHARACTER_SECTION_KEYS`（身份 / 外貌 / 性格 / 语言习惯 / 人物关系 / 暗设） | `aliases` `gender` `tags` |
| `lore` | `LORE_BODY_KEYS` + 暗设 | `keywords` `brief` |
| `thread` | 意图 / 伏笔 | `kind` |
| `config` / `premise` | `CONFIG_SECTION_KEYS` / `PREMISE_SECTION_KEYS` | —（`config` 字段待第 9 节定） |

机器字段一律不可写：`sourceHash` `writtenFrom` `upstreamHash` `cast` `updatedThrough` `bodyHash` `appearsIn` `firstAppear` `lastSeen`。`name` / `title` 只在新建时由对象名生成。

## 4. 分卷

- `write` 的 `volume` 参数**只在新建 `chapter:N` / `plot:N` 且另一侧不存在时生效**；正文与细纲同落该子目录。
- 不传 `volume`：沿用 `subdirForNewChapter`（跟上一章；接在全书最后且有作者新建的空卷时落进**第一个**空卷，按卷序号排）。
- 另一侧已存在且 `volume` 与它不同：拒写（第 8 条，正文与细纲同目录）。
- 连续性：新章的卷只能是前一章或后一章所在的卷；开新卷只能接在全书最后。否则拒写——移动是作者的事（第 25 条），放错 agent 挪不回来。
- 卷名只能是一级目录名，不含 `/`、`..`；同名已存在即复用。
- 移动章节、卷改名由作者在工程页做。
- 卷级规划照旧写在 `premise#分卷走向`。
- **顺带修复**：`listVolumes` 按卷名 `localeCompare` 排序，中文数字按拼音排（实测：`第二卷 第三卷 第十卷 第十一卷 第四卷 第一卷`），`subdirForNewChapter` 挑空卷因此会挑错。改为有章的卷按卷内最小章号排、空卷按卷序号排在最后；`subdirForNewChapter` 改挑第一个空卷。
- 契约测试 `tests/contract/toolText.test.js` 只放行「分卷」一词（正则排除字加「分」），工具说明里不出现「第二卷」这类例子。

## 5. 工具清单（10 个）

| # | 工具 | 干什么 | 参数 | 模型 | gate |
|---|---|---|---|---|---|
| 1 | `catalog` | 看全书有什么：缺省一屏总览（开头附「一类信息只写一处」规则，基础文档、各卷章号区间、章节进度与待同步章、角色、设定、叙事线）；按种类列全；`file` 列对象以外的文件 | `scope` `from` `to` `limit` | 否 | auto |
| 2 | `read` | 读一个对象或其中一节，带行号；`offset` 可负，从末尾读起 | `target` `offset` `limit` | 否 | auto |
| 3 | `search` | 全文搜索，按章号排；按种类与章号区间限定；截断明说丢了几条 | `pattern` `kinds` `from` `to` `regex` `limit` | 否 | auto |
| 4 | `brief` | 写第 N 章前必查简报，只看第 N 章之前；末尾加「相关对象」清单 | `chapter` `characters` `sections` `includeEvidence` `maxChars` | 否 | auto |
| 5 | `check` | 给章号查那一章五项硬伤；不给查全书，新增「细纲点名、还没有条目的设定」 | `chapter` | 否 | auto |
| 6 | `impact` | 改前文前看后文与档案会被波及哪些 | `target` `after` `limit` | 否 | auto |
| 7 | `write` | 新建、覆盖、追加一个对象或其中一节；当场校验 | `target` `content` `mode` `title` `volume` | 否 | mutating |
| 8 | `edit` | 精确替换一段文字，可限定在一节内 | `target` `old` `new` `all` | 否 | mutating |
| 9 | `sync` | 同步一章：照正文反向更新那一章细纲的事实（即现 `summary finalize`） | `chapter` | **是（唯一）** | mutating |
| 10 | `annotations` | 作者批注：`list` / `open` / `reply`；`target` 可为任意可批注文件的路径 | `action` `target` `id` `text` `status` | 否 | list/open auto，reply mutating |

各工具要点：

- `catalog`：替代 `list`；`scope` 取 `overview`（缺省）/ `chapter` / `character` / `lore` / `thread` / `file`；`from` / `to` 只对 `chapter` 有效；超限按第 2 条写明剩余与缩小方法。
- `read`：保留 400 行 / 20000 字符双上限；负 `offset` 折算为 `max(1, total + offset + 1)`；批注提醒改为 `annotations open target=…`。
- `search`：去掉 `path`；`kinds` 取对象种类名（`config` `premise` `style` `global` `chapter` `plot` `character` `lore` `thread` `file`），缺省排除草稿；`from` / `to` 限定章号（查「前面说过没有」用 `to=N-1`）。
- `brief`：参数不变；「相关对象」列 `plot:N`、`plot:N+1..N+3`、`chapter:N-1`、点名角色卡、设定、叙事线（已有的才列，后文才登场的不列）。
- `check`：`path` 改为整数 `chapter`。
- `impact`：只认 `chapter` / `plot` / `character` / `lore`。
- `write`：`title` 只在新建 `chapter` / `plot` 时用，另一侧已存在则沿用镜像文件名并在回执说明；写正文后的五项硬伤提示与未查 `brief` 软提醒保留。
- `sync`：已同步且正文没改过的章直接跳过（不提供强制重算，要重算由作者在工程页点）；没有正文、同号多份、正文为空、没配模型分开报错；长任务随调用断链取消；预计调用次数写进工具条 `intent.detail`（第 4 条）。
- 去掉的 MCP 动作（`characters` 全部、`lore` 全部、`extract` 全部、`book` 全部、`summary sync` / `rebuildGlobal`）不再出现在 `NOVEL_TOOLS`；对应 feature 与工程页按钮不动。

## 6. 写入强化

### 6.1 按小节写

| `mode` | 写整个对象 | 写 `#小节` |
|---|---|---|
| `create`（缺省） | 新建，已存在报错 | 这一节不存在或为空才写 |
| `overwrite` | 整份替换 | 替换整节 |
| `append` | 追加到文件末尾 | 追加到这一节末尾 |

- `content` 不必带 `## 小节名`，带了自动去掉。
- 小节原本不存在时按标准位置插入，不追加到文末。
- 对象不存在时可直接写小节：按模板建出文件（frontmatter 由对象名生成 `name` / `title`）再写这一节。
- `edit` 带 `#小节` 时只在该节内匹配 `old`。

### 6.2 保护机器字段

- 现状（已实测）：`write` 整份覆盖一份已同步细纲，`sourceHash` / `cast` / `writtenFrom` / `upstreamHash` 全丢，这一章退回「待同步」；content 里写的 `sourceHash` 会原样落盘，等于能伪造同步。
- `Handler` 契约里已没有渲染（`handlers/types.ts:35-48`，`handlers/plot.ts` 头注释过时），所以在工具层做：读盘 → 只改动到的小节与白名单字段 → 整份交回 `ws.write`（`writePlan.ts`，纯函数）。
- 整份覆盖时：保留磁盘 frontmatter，只按 content 改白名单字段，机器字段一律忽略并在回执说明；细纲的设定 / 叙事线 / 故事时间三节 content 没写就沿用磁盘那份（这三节在不在本身表示「同步时判过没有」）。
- 结构化对象（细纲、角色卡、设定、线文件、config、premise）不许整份 `append`，指路 `#小节`。

### 6.3 当场校验

- 结构小节（细纲的状态变更 / 连续性事实 / 设定 / 叙事线 / 故事时间，线文件的伏笔，白名单 frontmatter 字段）写入前用 model 层现有解析器解析。
- **认不出的行拒写**：指出哪一行、给出正确格式（同现有 frontmatter 校验）。
- 写成功时回执说明程序认出了什么，如「认出 3 条状态变更：林默、阿青、周叔」。
- 各小节的确切格式与拒写文案见第 9 节。

### 6.4 守单源边界

- 只能新建 3.1 的九类对象。
- 细纲不许自定义小节（同步会抹掉）。
- 角色卡、设定、线文件里写「第 N 章」**只提示不拒写**（会误伤「《剑经》第三章」这类书中书），提示这类内容归那一章细纲的状态变更或叙事线。原则：格式认不出拒写（确定判断），内容疑似越界只提示（启发式）。
- 机器字段不可写（3.5）。

### 6.5 水位

agent 用 `write`（新建、整份、按小节）写角色卡、设定条目、全文大纲后，水位（`updatedThrough`；全文大纲是 `globalSummaryThrough`）自动记为**写入时从第 1 章起连续同步到的最后一章**（只升不降；全文大纲写分段时不超过段写到的那一章）。这个数同时是工程页「更新角色卡 / 整合设定」的起点，也是设定条目在简报中附带待整合新事实的起点，记得比它大会让那几章以后同步了也不再被整合。

`edit` 局部改角色卡、设定条目、全文大纲**不推进水位**（保持原值，原文件无该字段时不新增）：局部改字不代表已把中间各章的新事实整理进去；少记只会让增量更新多看几章，多记会漏章，所以宁可少记。

### 6.6 回执说后果

- 改了已同步章细纲的事实小节：回执按节说明重新同步时的命运（见第 7 节）。
- 设定条目：agent 写的按作者写的算，工程页整合不覆盖（`bodyHash` 对不上即判作者改过，`loreMaterial.ts:86`）。角色卡没有这套保护，作者在工程页选「全部直接采纳」会覆盖 agent 写的卡——与作者手写的卡同等待遇，不另加。

## 7. 谁写什么

| 内容 | 谁写 |
|---|---|
| 正文 `chapter:N` | agent |
| 细纲计划小节（梗概、出场人物、时间地点、关键事件、看点） | agent 排；`sync` 照正文改写 |
| 细纲事实小节（状态变更、连续性事实、设定、叙事线、故事时间） | `sync` 生成；agent 可勘误。重新同步那一章时：状态变更、设定把现内容交给模型作参考；连续性事实整节照正文重写，勘误丢失；叙事线不带证据的行原样保留；故事时间带〔依据〕〔推测〕〔推不出〕的行照正文重推，不带的算作者写的不动。要长期成立的事实得写进正文 |
| 角色卡、设定条目、叙事线定义 | agent；`sync` 只追加新线与新伏笔定义 |
| `config` / `premise` / `style` / `global` | agent |

闭环：写正文 → `sync` → `check`（全书：未建卡人物、未建条目设定、断档）→ agent 自己补卡、补设定、补线定义。

## 8. 配套改动

| 位置 | 改动 |
|---|---|
| `src/core/tools/novel/locator.ts`（新） | `parseTarget`（零 I/O）、`resolveForRead`、`resolveForWrite`、`formatTarget` |
| `src/core/tools/novel/catalog.ts`（新）、`sync.ts`（新） | 替代 `list.ts`、`summary.ts`；删 `characters.ts` `lore.ts` `extract.ts` `book.ts` |
| `src/core/tools/novel/naming.ts` | 删旧元数据目录的路径映射（改由 locator 的 `mapLegacyMeta` 负责），其余保留 |
| `src/core/controller/mcp.ts` | `chapterCreateTarget` 改读 `target`；回给 agent 的改动摘要经 `formatTarget` |
| `src/core/views/stateBrief.ts` | 去掉「元数据目录」行，当前目标与待处理批注用对象名（ACP 扩展复用，自动跟上） |
| `src/core/mcp/instructions.ts` | 删目录树与元数据目录说明，改为对象名速查 + 创作闭环 + 结构小节格式 + 批注与安全边界 |
| `src/core/tools/schema.ts` | 头注释「路径就是它们的身份」改为对象名口径 |
| `src/core/model/project.ts` | `listVolumes` 排序修复（第 4 节） |
| `tests/contract/toolText.test.js` | 放行「分卷」；工具数改 10 |
| `scripts/gen-cli-skill.js`、`skills/novelwarden-cli/` | 示例改用 `--target`，重新生成 |
| `src/core/tools/README.md`、`src/core/mcp/README.md` | 工具表与文件表同步 |
| 根 `package.json` | 对外接口破坏性改动，按 minor 发版 |

外部写作技能（不在本仓库）：

- 删「环境位置」里的工程目录细节；MCP 不可用时停下汇报，不再直写工程文件。
- 「一类信息只写一处」表删路径列，只留对象边界，注明以 `catalog` 给的规则为准。
- `references/write-chapter.md` 全部改为对象名调用；派单删「落盘路径」字段；原 `characters` / `lore` / `extract` 步骤改为「`sync` → `check` → 自己写卡与设定」。
- 去 AI 味、拆书、Colab 去 AI 推理等写作方法论不动。

## 9. 实现细则

逐工具细则（签名、报错文案、测试用例清单）在施工交接材料里，本节只记定下来的接口与规则。

### 9.1 模块落点

| 模块 | 内容 |
|---|---|
| `tools/novel/locator.ts`（新） | `parseTarget`（零 I/O）、`labelOfParsed`、`resolveForRead`、`resolveForWrite(project, p, { title, volume })`、`checkVolume`；小节与字段表 `SECTIONS_OF` / `FIELDS_OF` / `MACHINE_FIELDS`（全工程唯一一份）；旧元数据目录前缀映射从 `naming.ts` 挪进来 |
| `workspace/` 层（`kindOfPath` 旁） | `formatTarget` / `describeTarget` 纯函数：路径 → 对象名，供 views（`stateBrief`、`annotations`）与 tools 共用，不让 views 反向依赖 tools |
| `model/markdown.ts` | `sectionSpan` / `spliceSection` / `appendToSection`：按标准位置插节，`read #小节` 与 `edit #小节` 共用同一套行号 |
| `model/project.ts`、`chapterFile.ts` | `volumeLayout()`；`listVolumes` 新排序；`subdirForNewChapter` 挑第一个空卷；`chapterFileName` 纯函数（落点与 `createChapter` 逐字一致） |
| `tools/novel/writeRules.ts`（新） | 各结构小节与字段的严格校验、拒写文案、「认出 N 条」回执（现有解析器什么都收，不能直接判「认不出」） |
| `tools/novel/writePlan.ts`（新） | 纯函数：磁盘原文 + 入参 → 要落盘的全文 |
| `tools/novel/catalog.ts`、`sync.ts`（新） | 见第 5 节 |
| `tools/` 层常量 `SINGLE_SOURCE_RULES` | 「一类信息只写一处」五行，`catalog` 与 `mcp/instructions.ts` 共用 |

### 9.2 拍板项

1. `#纯数字` 是行号，只有 `read` 认；搜索命中 `chapter:12#48` 可原样交给 `read`。
2. 第 0 章（`000-楔子.txt`）：`chapter:0` 只能读和改已有文件，`plot:0` 报错。
3. 角色卡、设定的对象名用文件 slug（零 I/O 可逆）；新建时名字须 `sanitizeFileName(名) === 名`。
4. `config` 可写字段：`genre` `subGenre` `audience` `structure` `pov` `totalChapters` `wordsPerChapter` `calendar` `start`；顺带修覆盖 config 丢 `paragraphStyle` 等字段的现有 bug。
5. 文风指南、全文大纲不分小节，整份读写。
6. `check` 遇同号多份正文：查第一份并列出全部路径。全书体检的「还没有条目的设定」按出现 1 章即列（与 `features/lore.ts:77` 一致）。
7. `search` 不含草稿；设了 `from` / `to` 时在扫描前过滤文件，没有章号的种类须在 `kinds` 里点名才搜。
8. `annotations` 解析失败但输入像路径时退回原路径（被批文件删了也能打开、回复）。
9. `actions.ts` 的 `REFUSED` 只留删除、改名、移动；`countedBy` / `handed` / `toInt` 删掉。
10. agent 不能在工程里新建笔记类文件；测试里新建 `notes/`、`world.md` 的用例改写 `style` / `premise`。
11. `instructions.ts` 每种格式只留一行示例；12 处运行时文案里的 `summary finalize` / `用 list` / `path=` 一并改成新口径。
12. MCP 不提供批量同步：导入、批量同步都在工程页。

## 10. 施工与验收

一次交付，分三步：地基（`locator`、`formatTarget`、小节工具函数、分卷与排序修复）→ 三路并行（写入强化 / 只读工具 / `sync`、删减与配套）→ 合并联调；外部写作技能在合并后由作者过目再更新。

验收：

- `npm run typecheck`、`npm test` 零错误；`npm run skill:cli -- --check` 通过。
- 实测一条链路全程不出现路径：`catalog` → `brief(chapter=N)` → `write(target="chapter:N")` → `check(chapter=N)` → `sync(chapter=N)` → `write(target="character:某人#身份")` → `impact(target="character:某人")`。
- 实测开新卷：`write(target="plot:N", volume="第二卷")` 后续章自动落进同一卷。
