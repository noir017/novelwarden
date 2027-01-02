# 配置与工程目录结构

返回：[README](../../README.md)

## 配置

设置页分「模型配置」「上下文管理」「通用」三个页签（启用可选扩展 `extensions/acp/` 时增加「托管 Agent」页签）。API Key 按服务商存在 `~/.novelwarden/secrets.json`，不写进配置文件。

### 服务商与模型

两种协议：`kind: "openai"` 走 OpenAI 的 Responses 接口（`/responses`），`kind: "anthropic"` 走 Anthropic 的 Messages 接口。**只认 `/chat/completions` 的服务商（DeepSeek、智谱、Kimi、通义、本地 Ollama 等）在 `openai` 下会 404**，要在 `baseUrl` 填一个自己那侧的 `/responses` 兼容网关。设置页备了 OpenAI / Anthropic / Copilot 三个预设，每个模型行右边有「测试」。

模型用 **`前缀/模型名`** 引用，前缀就是服务商的 id；**只在第一个斜杠处切分**，`openrouter/z-ai/glm-4.6` 的服务商是 `openrouter`：

```jsonc
"novel.providers": [
  {
    "id": "openrouter",
    "kind": "openai",                                         // openai / anthropic / vscode-lm
    "baseUrl": "https://openrouter.ai/api/v1",
    "models": [
      { "name": "z-ai/glm-4.6", "contextWindow": 200000 }     // 模型名自带斜杠
    ]
  }
],
"novel.model": "openrouter/z-ai/glm-4.6"
```

### 模型分档

工程页的后台任务可以按难度分三档用不同的模型，每档是一份有序清单（第一个失败就在同档里换人，绝不跨档）：

| 档位 | 放什么模型 | 内置默认包含的任务 |
|---|---|---|
| **快速档** | 便宜、快的 | 同步 · 照正文更新细纲、全文大纲 · 分批汇总、设定 · 记设定、转写 · 整理成 JSON |
| **均衡档** | 折中的 | 设定 · 建条目与整合、角色卡 · 更新 / 建卡 |
| **精标档** | 最聪明的 | 提取角色、提取文风（「全文大纲 · 最终合并」已停用：全文大纲改成分段之后不再合并） |

不配就是不分档，全部沿用「默认模型」。对话页的单次生成不走分档，永远用你在输入框旁选的那个模型。

唯一的例外是**转写**：凡是要整理成固定结构的整理步骤（细纲同步、叙事线、故事时间、角色卡、设定……），模型都按格式写自然语言（不再要它直接写 JSON——那样写出来的东西明显差，还容易因为少一个引号整批作废），写完由「转写」那一档的模型照抄成程序要的 JSON，每一段字都得出自原文，改了字就重转。确认框上为这一次换的模型也不管它；那一档没配就用默认模型。所以这些步骤每写一次都多一次调用（写 1 次、转写 1 次）。

### 上下文详细度

设置 → 上下文管理，四级：1 精简 / 2 标准 / **3 详细（默认）** / 4 完整。级别越高，每次带的前文、细纲、设定与剧情线越多、越贵；**不改调用次数**，只改每次带多少。工程页动作的确认框上可以只为这一次换模型、换级别，不写回设置。

### 其余设置项

| 设置项 | 默认值 | 说明 |
|---|---|---|
| `novel.providers` | `[]` | 服务商与模型清单，见上 |
| `novel.models` | 第一个可用 | **默认模型列表**（有序）。工程页任务串行时用第一个，失败随机换用其余；并发时轮转负载均衡。也是**所有未配置档位的兜底清单** |
| `novel.model` | 列表第一项 | 当前模型引用，如 `glm/glm-4-plus`。恒等于 `novel.models[0]`，兼容保留 |
| `novel.tierModels` | `{}` | **模型分档**：快速 / 均衡 / 精标三档各自的模型清单，见下 |
| `novel.taskTiers` | `{}` | 每项工程页任务归在哪一档，或直接指定某一个模型（`<服务商>/<模型>`）；只需写与内置默认不同的项 |
| `novel.concurrency` | `3` | 工程页批量任务的并发请求数，1 表示串行 |
| `novel.fallbackAttempts` | `2` | 一次调用失败后换用**同档**其它模型重试的次数上限，0 表示不重试 |
| `novel.temperature` | `0.8` | 摘要类任务内部固定用 0.3 |
| `contextDetail` | `3` | 上下文管理：[上下文详细度](#上下文详细度) 1–4，认不出的值按 3 |
| `novel.chaptersDir` | `chapters` | 章节（正文）目录（相对工作区根） |
| `novel.draftsDir` | `drafts` | 章节草稿目录（相对工作区根） |
| `novel.summaryBatchSize` | `15` | 上下文管理：重建全文大纲的批大小（多少章一批） |
| `novel.requestTimeoutMs` | `300000` | 空闲超时：流式还在吐字时不计时，卡住这么久没数据才中止 |
| `usageTrace` | `false` | 通用 → 操作记录（独立版）：记下怎么点界面，用来找出难用的地方。不记正文、输入、书名和人名；存在配置目录的 `usage/`，留 30 天，不上传。开着时按 `F9` 可以标一句「这里不好用」 |

---

## 目录结构

```
chapters/                    正文，唯一真相；一级目录就是一卷，章号全书连续
├── 001-楔子.txt
└── 第二卷/003-夜访.txt       新建的正文是 .txt；扩展名不挑：.md、.txt、没有扩展名都算章节
drafts/                      章节草稿，路径镜像 chapters/，按需创建
导出/<书名>.txt               导出的全文（章节组右键「导出全文（txt）」），再导一次就覆盖
.novelwarden/
├── summaries/               每章细纲，路径镜像 chapters/（扩展名换成 .md），含状态变更、叙事线与故事时间
│   └── global.md            全文大纲
├── characters/<名字>.md      角色卡
├── lore/<分类>/<条目>.md      设定条目：目录就是分类，可以嵌套
├── threads/<线名>.md         剧情线定义（不留章号）；挂不上线的伏笔在「未归属的伏笔.md」
├── config.md                小说配置（含分段格式 paragraphStyle、故事时间历法 calendar 与起点 start）
├── premise.md               全书走向（细纲还没排到的远期走向）
├── style.md                 文风指南
├── review.md                审核指南（可选，工程页点开才建）：只给审核 agent 看，写前简报与写正文都不读
├── project.json             书名、作者、工程级开关与全文大纲水位
├── sensitive.txt            敏感词表（只给编辑器的写作体检用）
├── annotations/             批注，路径镜像被批的那份文件、再加 .md，如 annotations/chapters/第二卷/003-夜访.txt.md
├── ledger/                  章节履历：外部工具（AI 率检测、去 AI 改写、校准等）经 MCP `ledger` 记下的执行记录，路径镜像 chapters/（扩展名换成 .jsonl），一行一条、只追加，进 Git
├── sessions/                对话历史（Git 自动同步默认不收）
├── history/                 历史版本（Git 默认不收）
├── checkpoints/             存档点（Git 默认不收）
├── candidates/              章节候选稿：外部 agent 从某一章另开的稿子，一份一个目录、每版一个文件，核准后才写回正文（Git 默认不收；攒多了在工程页章节分组右键「清理候选稿…」搬进回收站）
├── novelwarden.db            失败记录与日志历史（SQLite，可随时删）
└── .trash/                  回收站（Git 自动同步默认不收）
```

- **细纲跟着正文的路径走**：`chapters/第二卷/003-夜访.txt` 的细纲是 `.novelwarden/summaries/第二卷/003-夜访.md`，草稿是 `drafts/第二卷/003-夜访.txt`，履历是 `.novelwarden/ledger/第二卷/003-夜访.jsonl`。在工具里改名、挪目录时它们跟着搬；在工具之外改了正文的文件名，旧细纲不会被认过来，那算一章新的。
- **名字就是文件名**：章名是正文与细纲共用的文件名，角色卡、设定、叙事线的名字是文件名，文件里不另记名字。改名就是改文件名（工程页右键「重命名」），内容一个字不动；旧工程文件里另记的名字用章节组右键「整理名字副本」删掉（见 [迁移指南](../migration/name-from-filename.md)）。
- **旧工程**：Novel Forge 时代的工程元数据在 `.novelforge/`（更早是 `.novel/`），打开时照旧认；迁到 `.novelwarden/` 只在作者确认后改名，不删除旧目录。
- **章节顺序只看文件名前面的数字**，和放在第几层目录无关。图片、Office 文档、压缩包这类不算章节；`047 细纲.txt`、`048 作话.txt` 这种去掉数字后整个名字就是「细纲」「大纲」「作话」「笔记」「设定」「草稿」之类的也不算——那是你放在卷目录里的笔记，照样能打开、不进正文（叫「设定崩塌」的照样是章节）。角色卡与设定条目只认 `.md`。
- **`novelwarden.db` 可以删**：里面只有失败记录与日志历史，作品内容一个字都不在里面，删了下次自动重建。
- 老工程里从前的 `volumes/`、`manuscripts/`、`scenes/`、`.novelforge/plots/` 一个字节都不动，只是不再读；需要把旧格式工程迁到新结构时，按 [docs/migration/single-source.md](../migration/single-source.md) 手动迁移。
