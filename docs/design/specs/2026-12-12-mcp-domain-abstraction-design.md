# MCP 领域抽象重构与外部写作技能解耦设计

> 2026-12-12 草案（待作者确认后施工）。
> 关联约束：[docs/CONSTRAINTS.md](../../CONSTRAINTS.md)（第 1、2、3、4、7、8、14、18、19、23、24、25、27、28 条）；[2026-12-02-single-source-design.md](2026-12-02-single-source-design.md)。

## 1. 背景与问题诊断

当前外部 Agent 经 MCP 协作写长篇时，存在明显的结构性割裂：

1. **MCP 工具层停留在“文件系统薄包装”**：
   - `src/core/tools/novel/` 的 14 个工具中，除 `brief(chapter=N)` 外，其余核心读写与查询工具（`list`、`read`、`search`、`write`、`edit`、`check`、`impact`、`summary`、`characters`、`lore`、`annotations`）全部或部分暴露物理相对路径 `path`。
   - 章节支持分目录组织，细纲严格镜像正文相对路径（第 8 条），设定支持多级分类子目录，旧工程元数据目录还可能是 `.novelforge/` 或 `.novel/`。模型每次想读“第 12 章细纲”或“某条设定”，必须先 `list` 逐层翻目录再拼路径。
   - `characters`（`create` 收 `name`，`update`/`rebuild` 收 `path`）与 `lore`（`build` 收 `name`，`record`/`integrate` 收 `path`）在同一个工具内参数口径割裂。
   - `brief(chapter=N)` 只给切片不带关联对象定位符，也不支持按需内联写前小件（`config`、`style`、本章细纲、上章结尾），写章前仍需额外 4–6 次 `list`/`read` 往返。
2. **目录约定靠文档硬塞，且在 MCP 与外部 Skill 两边重复维护**：
   - `src/core/mcp/instructions.ts` 与 `list.ts` 的工具描述硬编码了一整套目录树教学；而多代理或桥接场景下，宿主未必将 `initialize.instructions` 完整透传给每次对话。
   - 外部写作技能被迫把 `.novelwarden/` 目录树、相对路径清单和「一类信息只写一处」文件映射表再写一遍，导致工程结构与写作方法论强耦合、双处维护易漂移。
3. **底层领域模型其实已就绪**：
   - `src/core/model/project.ts`（`NovelProject`）已经完整封装了领域对象到磁盘路径的解析与镜像推导（`settingPath`、`getChapter`、`getPlot`、`plotPathForChapter`、`chapterPathForPlot`、`subdirForNewChapter`、`plotPathForNewChapter`、`listCharacters`、`listLore`、`listThreadPaths` 等）。
   - 本次重构**不重写存储层与网关**，只在 `src/core/tools/novel/` 建立统一的领域寻址层，把 `NovelProject` 的领域抽象真正端给外部 Agent。

### 目标与非目标

- **目标**：
  1. MCP 对外彻底隐藏磁盘目录树、元数据目录名（`.novelwarden/` vs `.novelforge/`）、章节分组子目录、前导零与镜像命名规则。
  2. 所有工具统一采用逻辑领域定位符 `target` 作为输入与输出口径；底层仍 100% 经 `Workspace` 网关落盘。
  3. 写章前资料获取从“多次 `list` + `read` 拼装”收口为 `brief(chapter=N, bundle=true)` 一步到位（或按 `target` 精确补读）。
  4. 外部写作技能彻底剥离路径与目录约定，只保留创作方法论、审美规范与多代理协作流。
- **非目标**：
  1. 不改动磁盘文件格式与目录布局，不影响现有工程与四种壳的编辑器功能。
  2. 不削弱 `Workspace` 网关 8 条守卫、改前存版与按文件撤销机制（第 7、19、25 条）。
  3. 不开放删除、改名、移动、`bash` 或越界路径（第 25 条），不恢复 `generate` / `pipeline` 工具（第 24 条）。

## 2. 核心设计：统一领域定位符 `target` 与 `locator.ts`

新增单一模块 `src/core/tools/novel/locator.ts`，作为全部工具共用的领域寻址层（替代零散的 `resolveToolPath` 补丁）。

### 2.1 `target` 语法规范

采用单一扁平字符串短语法，所有工具输入与输出共享同一套规范表示：

| 逻辑 `target` | 归属对象 | 解析规则（读 / 改 / 查） | 新建落盘规则（`write mode=create`） |
| :--- | :--- | :--- | :--- |
| `config` | 全书配置 | `project.configPath` | 固定落于当前工程元数据目录 `config.md` |
| `premise` | 全书走向 | `project.premisePath` | 固定落于当前工程元数据目录 `premise.md` |
| `style` | 文风指南 | `project.styleGuidePath` | 固定落于当前工程元数据目录 `style.md` |
| `global` | 全文大纲 | `project.globalSummaryPath` | 固定落于当前工程元数据目录 `summaries/global.md` |
| `chapter:<N>` | 第 N 章正文 | `project.getChapter(N)`（`N` 为 ≥ 1 整数，自动归一 `chapter:012` → `chapter:12`） | 若已有 `plot:N`，严格走 `project.chapterPathForPlot(plot.relPath)`（守住第 8 条镜像）；否则按 `folder` 或 `project.subdirForNewChapter(N)` + `NNN[-标题].txt` 推导 |
| `plot:<N>` | 第 N 章细纲 | `project.getPlot(N)` | 若已有 `chapter:N`，严格走 `project.plotPathForChapter(chapter.relPath)`；否则按 `folder` 或 `project.subdirForNewChapter(N)` + `NNN[-标题].md` 推导 |
| `character:<名>` | 角色卡 | 在 `project.listCharacters()` 中按 `slug` → `name` → `aliases` 顺序匹配；多命中报错并列出全部候选 `character:<精确名>` | 对 `<名>` 做安全文件名清洗后落 `characters/<名>.md` |
| `lore:<名>` 或 `lore:<分类>/<名>` | 设定条目 | 在 `project.listLore()` 中按 `slug`（含分类）→ `title` 精确匹配；跨分类重名时报错并列出全部候选 `lore:<分类>/<名>` | 若带 `<分类>/` 前缀或传了 `category` 参数则落 `lore/<分类>/<名>.md`，否则落 `lore/<名>.md` |
| `thread:<线名>` | 叙事线 | 在 `project.listThreadPaths()` 中按文件名去 `.md` 后缀或线名匹配（含 `thread:未归属的伏笔`） | 安全清洗后落 `threads/<线名>.md` |

### 2.2 `locator.ts` 核心契约

export type TargetKind =
  | 'config'
  | 'premise'
  | 'style'
  | 'global'
  | 'chapter'
  | 'plot'
  | 'character'
  | 'lore'
  | 'thread';

export type ParsedTarget =
  | { kind: 'config' | 'premise' | 'style' | 'global' }
  | { kind: 'chapter' | 'plot'; no: number }
  | { kind: 'character' | 'thread'; name: string }
  | { kind: 'lore'; name: string; category?: string };

export interface ResolvedTarget {
  /** 内部工程相对路径（仅传给 Workspace / features，不回显给模型） */
  relPath: string;
  /** 对外唯一规范定位符，如 chapter:12 / lore:势力/黑雾 */
  canonical: string;
  /** 给作者看的人类可读名，如「第 12 章《夜访》」「角色卡 林默」 */
  label: string;
  kind: TargetKind;
  no?: number;
  exists: boolean;
}

提供四个核心函数：

1. **`parseTarget(raw: string): ParsedTarget | { error: string }`**（零 I/O）
   - 供各工具 `ToolDef.check` 在抢生成锁前做静态校验。
   - 对误传物理路径（如 `.novelwarden/...`、`.novelforge/...`、`chapters/...`、以 `.md`/`.txt` 结尾）给出定向纠正提示，例如：「不再接收文件路径，请使用逻辑定位符（如 `config`、`chapter:12`、`plot:12`、`character:林默`、`lore:黑雾`、`thread:主线`），可用 `catalog` 查看全书清单」。
   - 拦截非法字符（`..`、反斜杠、控制字符、空名、非正整数章号）。
2. **`resolveTargetForRead(project, parsed): Promise<ResolvedTarget>`**
   - 只解析已存在对象；不存在时抛出 `ArgError` 并提示 `catalog` 对应 `scope`；角色/设定存在重名或别名歧义时列出完整候选 `canonical`，绝不静默猜选。
3. **`resolveTargetForWrite(project, parsed, opts?: { mode; title?; folder?; category? }): Promise<ResolvedTarget>`**
   - `mode=overwrite` / `mode=append`：若目标已存在则复用原 `relPath`（保留原文件名与分组子目录，避免意外改名或破坏镜像）；若不存在，按新建规则推导落盘路径（`Workspace.write` 仍负责最终存在性守卫）。
   - `mode=create`：
     - `chapter:N` / `plot:N`：若对应章号已存在则返回原 `relPath`（交由 `Workspace` 报「已存在」并指引 `mode=overwrite`）；若不存在，优先镜像另一侧（细纲 ↔ 正文），其次采用显式 `folder`（校验为安全相对子目录，不含 `..`）或 `project.subdirForNewChapter(N)`。
     - `lore:<名>`：若同时给了 `lore:<分类>/<名>` 与 `category` 参数且冲突，当场报 `ArgError`。
4. **`formatTarget(project, relPath): string`**
   - 反向映射：将 `Workspace` / `views` / `ChangeJournal` 产出的内部 `relPath` 转为对外规范 `canonical`（例如 `chapters/上部/012-夜访.txt` → `chapter:12`，`.novelwarden/lore/势力/黑雾.md` → `lore:势力/黑雾`）。
   - 保证所有工具返回、搜索命中、影响面、批注目录、工程简报、改动账回执口径 100% 一致。

### 2.3 契约测试红线说明（`tests/contract/toolText.test.js`）

`tests/contract/toolText.test.js` 严格禁止在任何工具的 `description`、参数说明、枚举值及 `MCP_INSTRUCTIONS` 中出现旧链路词汇与单独的「卷」字（正则 `/(^|[^入试答画书])卷(?![入])/`）。
因此：
- 章节分组子目录参数统一命名为 **`folder`**（说明文案写「章节分组子目录」，不使用「卷」字）；
- 工具说明中不出现 `volumes/`、`manuscripts/`、`拆章`、`拆分` 等禁用词。

## 3. 14 个 MCP 工具逐一改造规格

保持工具总数仍为 **14 个**（`catalog` 替换 `list`，其余 13 个原地领域化升级），顺序不变（读/查在前、写在中间、工程动作在后）。

### 3.1 工具总览对照

| 序号 | 工具名 | 性质 | 旧定位参数 | 新定位参数 | 核心变化 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `catalog`（原 `list`） | 只读 | `path?` | `scope?` `from?` `to?` `folder?` `limit?` | 按领域一屏列出全书资产与规范 `target` |
| 2 | `read` | 只读 | `path` `offset?` `limit?` | `target` `offset?` `limit?` | 支持负 `offset` 读末尾行（读上章结尾免拉整章） |
| 3 | `search` | 只读 | `pattern` `path?` `kinds?` `regex?` `limit?` | `pattern` `scope?` `regex?` `limit?` | 去掉 `path`，命中行返回 `target:行号` |
| 4 | `brief` | 只读 | `chapter` `characters?` `sections?` `includeEvidence?` `maxChars?` | 增加 `bundle?` `tailChars?` | 输出附关联 `target` 清单；`bundle=true` 一键内联写前核心小件 |
| 5 | `check` | 只读 | `path?` | `target?` | 单章查只认 `chapter:N`，留空查全书；输出全用 `target` |
| 6 | `impact` | 只读 | `path` `after?` `limit?` | `target` `after?` `limit?` | 认 `chapter:N` / `plot:N` / `character:*` / `lore:*`；两区全用 `target` |
| 7 | `write` | 写盘 | `path` `content` `mode?` | `target` `content` `mode?` `title?` `folder?` `category?` | 服务端自动推导镜像路径与分组子目录，保留硬伤体检与快照 |
| 8 | `edit` | 写盘 | `path` `old` `new` `all?` | `target` `old` `new` `all?` | 按 `target` 精确替换，报错引导 `read(target=...)` |
| 9 | `summary` | 写盘·模型 | `action` `path?` `limit?` | `action` `chapter?` `limit?` | `finalize` 改收整数 `chapter` |
| 10 | `characters` | 写盘·模型 | `action` `path?` `name?` | `action` `name?` | `create` / `update` / `rebuild` 全部统一用 `name` |
| 11 | `lore` | 写盘·模型 | `action` `path?` `name?` | `action` `chapter?` `name?` | `record` 改收 `chapter?`，`build` / `integrate` 统一用 `name?` |
| 12 | `extract` | 写盘·模型 | `action` | `action`（不变） | 返回指引文案改为 `read(target="style")` |
| 13 | `book` | 写盘·模型 | `action` `path?` | `action` `file?` | `file` 来自 `catalog(scope="importable")` |
| 14 | `annotations` | 混合 | `action` `path?` `id?` `text?` `status?` | `action` `target?` `id?` `text?` `status?` | `list` / `open` / `reply` 全部按 `target` |

### 3.2 重点工具详细规格

#### 1. `catalog`（替代 `list`）

- **参数**：
  - `scope`：`overview`（缺省）| `chapters` | `characters` | `lore` | `threads` | `importable`
  - `from` / `to`：整数章号区间（仅 `scope=chapters` 有效）
  - `folder`：限定章节分组子目录（仅 `scope=chapters` 有效）
  - `limit`：最多列出条数（缺省 60，上限 100；超限按第 2 条明示剩余数量与翻页/缩小条件提示）
- **输出设计**：
  - `scope=overview`：一屏输出全书地图——
    - 基础文档：`config`、`premise`、`style`、`global`（各自字数、是否为空）
    - 章节概况：总章数、最新 5 章与待同步章（附 `chapter:N` / `plot:N` 及标题、状态）
    - 角色卡清单：总数 + 前 20 位（`character:名` + 别名）
    - 设定名录：按分类汇总（`lore:分类/名`）
    - 叙事线：全部线名与种类（`thread:名`）
  - `scope=chapters`：按章号升序逐行输出：
    `第 12 章《夜访》｜chapter:12（3200 字，待同步）｜plot:12（已填）｜分组：上部`
  - `scope=importable`：调用 `project.listImportableTexts()` 列出工程根可导入 txt 清单及大小，供 `book(action="import"|"learn", file=...)` 使用。

#### 2. `read`

- **参数**：`target`（必填）、`offset`（可选整数，缺省 `1`；支持**负数**如 `-50` 表示从末尾倒数 50 行读起）、`limit`（可选正整数，上限 `READ_LINE_LIMIT = 400`）。
- **截断与行号**：
  - 保留 `400 行 / 20000 字符` 双上限与 1-based 行号；
  - 负 `offset` 自动折算为 `Math.max(1, totalLines + offset + 1)`，并在首行注明起始行号范围，便于模型拿原文直接做 `edit` 或衔接续写；
  - 返回首行显示 `${resolved.canonical}（${resolved.label}）`，末尾批注提醒改为 `annotations open target=${resolved.canonical}`。

#### 3. `search`

- **参数**：`pattern`（必填）、`scope`（字符串数组，可选值：`setting` / `style` / `global` / `thread` / `plot` / `chapter` / `character` / `lore`）、`regex`（布尔）、`limit`（整数，上限 40）。
- **映射**：`scope` 内部映射到 `Workspace.search` 的 `ArtifactKind[]`（`global` → `globalSummary`，`thread` → `threads`；默认排除 `draft` 与 `other`，守住第 10 条“草稿不进上下文”）。
- **返回**：每条命中以 `formatTarget(project, h.rel)` 格式化，如 `chapter:12:48  他按住腰间断剑`；保留 `dropped > 0` 强制警告与按章号升序。

#### 4. `brief`（写前简报升级）

- **新增参数**：
  - `bundle`（布尔，缺省 `false`）：为 `true` 时在简报中打包内联写前核心小件，减少写章前多轮 `read`。
  - `tailChars`（整数，缺省 `800`，范围 `200..2000`）：仅 `bundle=true` 生效，控制内联上一章正文末尾的字数。
  - `maxChars`：`bundle=false` 时缺省 `6000`（上限 `12000`）；`bundle=true` 时缺省 `10000`（上限 `16000`）。
- **所有模式必带「关联定位符」区块**：
  - 本章细纲 `plot:N`（若存在）、后瞻细纲 `plot:N+1` / `plot:N+2`（若存在）、上一章正文 `chapter:N-1`（若存在）；
  - 点名角色卡 `character:<名>` 列表（仅列已建卡且非后文剧透者）；
  - 本章点名设定 `lore:<分类>/<名>` 列表；
  - 相关进行中叙事线 `thread:<名>` 列表。
- **`bundle=true` 内联内容与硬边界**：
  1. `config`（全书规矩与禁用词，跳过空节）与 `style`（文风指南）；
  2. 本章细纲 `plot:N` 全文；
  3. 上一章 `chapter:N-1` 末尾 `tailChars` 字（按段落边界对齐，不截断在句子中间）；
  4. **重写防泄漏硬红线**：哪怕第 N 章已有旧正文，`bundle=true` **绝不内联 `chapter:N` 现有正文**，避免盲写重写时旧句式回流。
  5. **预算裁剪与透明度（第 2 条）**：内联块同样参与分块预算分配；若预算不足被省略，末尾「省略」节明确写出具体 `read(target=...)` 指令。

#### 5. `write` 与 `edit`

- **`write`**：
  - `target`（必填）、`content`（必填）、`mode`（`create` | `overwrite` | `append`，缺省 `create`）；
  - 仅新建时生效的可选元参数：
    - `title`：新建 `chapter:N` 或 `plot:N` 时的章节标题（仅作用于文件名生成；若另一侧已存在并镜像，则沿用镜像文件名并在结果里提示）；
    - `folder`：新建 `chapter:N` 或 `plot:N` 时的分组子目录（留空则由 `subdirForNewChapter(N)` 自动继承上一章分组）；
    - `category`：新建 `lore:<名>` 时的分类子目录（若 `target` 已写成 `lore:<分类>/<名>` 则无需重复传）。
  - **守卫与后置检查全部保留**：`Workspace.write({ review: true })`、批注 `<aN>` 剥离、`character`/`lore` frontmatter 校验、新建/覆盖章节后的 5 项非阻塞硬伤体检、未查 `brief(chapter=N)` 的会话软提醒（`chapterCreateTarget` 改由 `parseTarget` 判定，零 I/O）。
  - 返回格式：`已写入 chapter:12（第 12 章《夜访》，3200 字，新建）`。
- **`edit`**：
  - `target`（必填）、`old`（必填）、`new`（必填）、`all`（布尔，缺省 `false`）。
  - 内部解析 `relPath` 后走 `ctx.workspace.edit`；`old` 不存在或命中多处时报错提示用 `read(target=...)` 核对。

#### 6. `check` / `impact` / 工程动作工具

- **`check`**：`target?` 只接受 `chapter:N`（传入其他类型当场报错，提示查全书留空）；内部复用 `chapterCheck` / `bookCheck`，文案全部用 `chapter:N` / `plot:N`。
- **`impact`**：`target` 必填，只接受 `chapter:N` / `plot:N` / `character:<名>` / `lore:<名>`；`views/impact.ts` 返回的每一条命中在 `impact.ts` 渲染时经 `formatTarget` 转成规范 `target`。
- **`summary`**：`finalize` 改收 `chapter`（必填正整数），内部调用 `project.getChapter(chapter)`；`sync` 与 `rebuildGlobal` 不变。
- **`characters`**：删除 `path` 参数；`update` 与 `rebuild` 改收 `name`（必填），内部经 `resolveTargetForRead(project, { kind: 'character', name })` 找到 `relPath` 再调 `updateCharacterCard`。
- **`lore`**：删除 `path` 参数；`record` 改收可选正整数 `chapter`（查对应章节 `relPath` 后调 `recordLore`）；`integrate` 改收可选 `name`（支持 `分类/名`，解析为 `relPath` 后调 `integrateLore`）。
- **`annotations`**：`path` 全部替换为 `target`；`list` 汇总每份文件时用 `formatTarget` 展示（如 `## 第 12 章《夜访》（chapter:12）· 2 条`），`open` 与 `reply` 直接接收该 `target`。
- **`book`**：`path` 改为 `file`（明确说明取值来自 `catalog(scope="importable")`），校验逻辑仍复用 `features/bookText.ts`。

## 4. 配套层改动清单

| 文件 / 模块 | 改动内容 | 边界与兼容性说明 |
| :--- | :--- | :--- |
| `src/core/controller/mcp.ts` | 1. `chapterCreateTarget` 改读 `args.target`；2. 回给 Agent 的改动摘要 `formatChanges` 经 `formatTarget` 输出 `target` | 对话页 `TurnToolCall`、落盘 `ChangeJournal` 与 `undoAgentStep` 仍保存真实 `relPath`，界面点击跳转与按文件撤销不受任何影响 |
| `src/core/views/stateBrief.ts` | 去掉「元数据目录：…」行；当前目标与待处理批注改用 `formatTarget` 输出 `target`（如 `plot:100`、`chapter:12`） | `extensions/acp/controller.ts` 复用 `buildStateBrief`，自动完成去路径化 |
| `src/core/mcp/instructions.ts` | 删掉全部目录树和 `.novelwarden/`/`.novelforge/` 路径描述；重写为「逻辑对象 `target` 速查 + 创作闭环 + 核心小节格式 + 批注与安全边界」 | 文本长度预计压缩约 35%，且不再依赖模型记忆物理目录 |
| `src/core/tools/novel/naming.ts` | 移除 `resolveToolPath`（已被 `locator.ts` 彻底取代）；保留 `describeForReview`、`describePath`、`clip`、`text` | 界面覆盖审阅框与工具条展示文案保持不变 |
| `scripts/gen-cli-skill.js` & `skills/novelwarden-cli/` | `exampleFor` 中 `target` 示例改为 `--target premise`；执行 `npm run skill:cli` 同步生成产物 | 同步满足 `npm run skill:cli -- --check` 校验 |
| `src/core/tools/README.md` | 更新工具表与 `locator.ts` / `catalog.ts` 职责说明（遵守「文件表一个文件一句话」） | 同步文档断言 |

## 5. 外部写作技能 同步重构方案

MCP 改造落地并验证通过后，同步精简外部写作技能（`SKILL.md` 与 `references/write-chapter.md`）：

| 区域 | 现状问题 | 重构处理 |
| :--- | :--- | :--- |
| `SKILL.md` 第 1 节（环境位置） | 混入 `.novelforge/`、`.novelwarden/` 与工程目录细节 | 删除工程内部目录结构说明；仅保留跨书卡片库位置与 MCP 不可用时的极简应急备注 |
| `SKILL.md` 第 2 节第 4 条（单处记录表） | 与 `MCP_INSTRUCTIONS` 重复列整张相对路径映射表 | 删除路径列，收口为逻辑对象边界说明（全书规则归 `config`/`style`，远期骨架归 `premise`，恒定事实归 `character:*`/`lore:*`/`thread:*`，单章事件归 `plot:N`，正文归 `chapter:N`），明确以 MCP 工具契约为准 |
| `references/write-chapter.md` A / B / C / D 节 | 处处写死 `premise.md`、`config.md`、`summaries/…/NNN.md`、`threads/` 等路径 | 全部改写为语义工具调用：`brief(chapter=N, bundle=true)`、`catalog`、`read(target=...)`、`write(target="chapter:N", ...)`、`check(target="chapter:N")`、`impact(target=...)`、`summary(action="finalize", chapter=N)` |
| `references/write-chapter.md` E 节（派单要素） | 要求主代理拼接「落盘路径」传给写章子代理 | 删掉「落盘路径」字段，派单只给书名、章号、任务目标与红线；子代理直接向 `chapter:N` 落盘 |
| 保留不变的核心资产 | — | `references/de-ai-prose.md`（去 AI 味规范）、`references/humanize-chapter.md`（Colab 去 AI 推理）、`references/deconstruct-book.md`（拆书与卡片库）、因果规划与节拍写法、写审分离与二审复用流 |

## 6. 边界情况与风险控制

1. **细纲与正文镜像一致性（第 8 条）**：
   - 先写 `plot:12`（落 `summaries/上部/012-夜访.md`），后写 `chapter:12` 时，`resolveTargetForWrite` 自动查到 `plot:12` 并推导镜像路径 `chapters/上部/012-夜访.txt`，即使调用方未传 `title` 或 `folder` 也不会错位。
   - 反之先写 `chapter:12` 后补 `plot:12`，同样自动镜像。
2. **角色与设定同名 / 别名消歧**：
   - `character:阿青` 若只命中一张卡（无论是主名还是别名）直接返回；若命中多张卡，拒绝猜测并报错列出所有候选 `character:<主名>`。
   - `lore:禁地` 若在多个分类下存在同名条目，报错列出 `lore:地点/禁地`、`lore:规则/禁地` 供模型精确指定。
3. **重写旧章防旧稿污染**：
   - `brief(chapter=N, bundle=true)` 严格只内联 `plot:N` 与 `chapter:N-1` 结尾，绝不读取或内联 `chapter:N` 旧正文。
4. **旧工程零感知兼容**：
   - 未迁移的 `.novelforge/` 与 `.novel/` 工程由 `NovelProject` 内部 `novelDir` 自动解析，模型无需再关心元数据目录名，也不再需要 `resolveToolPath` 路径前缀替换。
5. **CLI 与 HTTP REST 兼容**：
   - `novelwarden mcp` CLI 与 `/api/tools/:name` 直接从 `NOVEL_TOOLS` 生成参数定义，自动切到新参数；需同步更新 `scripts/gen-cli-skill.js` 与测试夹具。

## 7. 分阶段施工与验收清单

### Phase 1：领域寻址层（`locator.ts`）
- 实现 `src/core/tools/novel/locator.ts`（`parseTarget`、`resolveTargetForRead`、`resolveTargetForWrite`、`formatTarget`）。
- 新增单元测试 `tests/unit/tools/locator.test.js`，覆盖全部 9 类 `target` 解析、前导零归一、镜像推导、重名歧义、路径穿越拦截、旧路径错误提示、旧工程 `.novelforge/` 目录映射。

### Phase 2：`catalog` 与读写/查询工具改造
- 新增 `src/core/tools/novel/catalog.ts` 并移除 `list.ts`。
- 改造 `read.ts`（含负 `offset`）、`search.ts`、`brief.ts`（含关联 `target` 清单与 `bundle=true`）、`check.ts`、`impact.ts`、`write.ts`、`edit.ts`。
- 更新 `src/core/tools/novel/index.ts` 与 `naming.ts`。

### Phase 3：工程动作工具与配套层改造
- 改造 `summary.ts`、`characters.ts`、`lore.ts`、`extract.ts`、`book.ts`、`annotations.ts`。
- 改造 `src/core/controller/mcp.ts`、`src/core/views/stateBrief.ts`、`src/core/mcp/instructions.ts`、`scripts/gen-cli-skill.js`、`src/core/tools/README.md`。

### Phase 4：全量测试与契约验证
- 同步更新受影响测试：
  - `tests/contract/toolText.test.js`（确认 14 个工具、无旧链路词汇、无「卷」字违规）
  - `tests/unit/mcp/server.test.js`、`tests/unit/mcp/rest.test.js`
  - `tests/unit/tools/intent.test.js`、`tests/unit/tools/writeFrontmatter.test.js`（替换/迁移 `legacyPath.test.js`）
  - `tests/integration/shells/mcpGrants.test.js`
  - `tests/integration/tools/` 下全部工具集成测试（`readTools`、`queryTools`、`writeTool`、`editTool`、`summaryTool`、`charactersTool`、`bookTool`、`extractTool`、`actionTool` 等）
  - `tests/e2e/standalone/server.test.js`
- 运行 `npm run skill:cli`、`npm run typecheck`、`npm test` 全部零错误通过，提交并推送到远端。

### Phase 5：外部写作技能 重构与联调验收
- 更新 外部写作技能的 `SKILL.md` 与 `references/write-chapter.md`。
- 实测一条完整链路（`catalog` → `brief(chapter=N, bundle=true)` → `write(target="chapter:N")` → `check(target="chapter:N")` → `edit(target="chapter:N")`），确认全流程零物理路径出现。

## 8. 施工前待确认项

1. **寻址形式**：确认采用统一短语法 `target`（如 `chapter:12`、`character:林默`、`lore:势力/黑雾`），而非拆成 `kind` + `chapter` + `name` 多字段。（推荐：统一 `target`）
2. **旧 `path` 策略**：确认彻底移除对外 `path` 参数（传旧路径时给定向报错指引改用 `target`），不保留双轨兼容。（推荐：彻底切干净）
3. **`brief` 打包能力**：确认给 `brief(chapter=N)` 增加 `bundle: true` + `tailChars` 选项，按需一键带出 `config`、`style`、本章细纲与上章结尾。（推荐：加上）
