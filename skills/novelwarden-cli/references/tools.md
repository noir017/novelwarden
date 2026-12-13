<!-- 由 scripts/gen-cli-skill.js 从 src/core/tools/novel/ 自动生成，勿手改。 -->

# Novelwarden CLI 工具参数参考

## `list`（只读）

列出工程里某个目录的直接子项（不递归），带类型与字数。path 是工程内相对路径、用正斜杠，留空则列工程根。几个固定位置：小说配置、全书走向是 .novelwarden/config.md、premise.md，细纲在 .novelwarden/summaries/（一章一份，与正文同样的相对路径、扩展名 .md：chapters/上部/003-夜访.txt 的细纲是 .novelwarden/summaries/上部/003-夜访.md；同步会照正文改它），正文在章节根目录（默认 chapters/，可以分子目录），全文大纲是 .novelwarden/summaries/global.md，角色卡在 .novelwarden/characters/，设定在 .novelwarden/lore/，叙事线（剧情线，一条线一个文件，伏笔挂在线下，可选）在 .novelwarden/threads/，挂不上线的伏笔在 .novelwarden/threads/未归属的伏笔.md。一次最多返回 60 项，超出会截断并告诉你还有多少。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 否 | 要列的目录，工程内相对路径。留空列工程根。 |

```sh
novelwarden mcp list
```

## `read`（只读）

读一份文件的内容，返回带行号的文本。path 是工程内相对路径、用正斜杠。一次最多返回 400 行或 20000 字符（取先到的），截断时会告诉你还剩多少行，用 offset 接着读下一段。offset 是起始行号（从 1 开始），limit 是最多读几行。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 是 | 要读的文件，工程内相对路径。 |
| `offset` | integer | 否 | 从第几行开始读，从 1 开始。留空从头读。 |
| `limit` | integer | 否 | 最多读几行。留空按上限 400 行。 |

```sh
novelwarden mcp read --path .novelwarden/premise.md
```

## `search`（只读）

在工程里全文检索，返回命中的行（带路径与行号），**按章号升序**。默认按字面量搜（作者搜的多半是人名地名），regex=true 才当正则。path 可限定目录，kinds 可限定产物种类（setting=小说配置 / 全书走向，plot=细纲（情节大纲就是各章细纲的「梗概」，搜它就搜到了），chapter=正文，character=角色卡，lore=设定，style=文风指南，globalSummary=全文大纲，threads=叙事线（.novelwarden/threads/ 下一条线一个文件），draft=章节草稿）。一次最多返回 40 条、每个文件最多 4 条；有命中因为超上限被丢掉时会明确告诉你丢了几条——那时不要断言「全书只有这几处」。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `pattern` | string | 是 | 要找的字符串（或正则）。 |
| `path` | string | 否 | 限定在这个目录下搜，工程内相对路径。留空搜全工程。 |
| `kinds` | string[] | 否 | 限定产物种类，可多个。可用值：setting / style / globalSummary / threads / plot / chapter / draft / character / lore / other。 |
| `regex` | boolean | 否 | 把 pattern 当正则。缺省 false（按字面量搜）。 |
| `limit` | integer | 否 | 最多返回几条，上限 40。 |

```sh
novelwarden mcp search --pattern "<值>"
```

## `brief`（只读）

写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。给出：新鲜度告警（前面有没同步或同步后改过的章、跳号）、故事时间、进行中的叙事线与伏笔（断线、逾期、本章计划埋或收的置顶，没到回收章的标「第 b 章前不要揭开」）、相关人物的处境（注明取自第几章、已同步还是未同步计划）与断档、近期连续性事实、本章细纲点名的设定、后文才登场不能提前露脸的人。chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；sections 只取其中几块（time,threads,cast,facts,lore，缺省全给，cast 含提前登场名单）；includeEvidence=true 时每条连续性事实附正文原文段落；maxChars 字数预算（缺省 6000，最多 12000），放不下的在末尾写明省略了什么、怎么补查。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chapter` | integer | 是 | 要写的章号（整数，≥ 1）。 |
| `characters` | string | 否 | 额外要看的人，逗号或顿号分隔。留空按本章细纲计划出场 + 前 2 章出场 + 主角。 |
| `sections` | string | 否 | 只取这几块，逗号分隔：time,threads,cast,facts,lore。缺省全给。 |
| `includeEvidence` | boolean | 否 | 连续性事实附正文原文段落（缺省 false，只给事实陈述）。 |
| `maxChars` | integer | 否 | 字数预算，缺省 6000，最多 12000。 |

```sh
novelwarden mcp brief --chapter 1
```

## `check`（只读）

零成本的确定性体检（只读、不调模型），结论只是提示、不拦路。给 path（一章正文的路径，如 chapters/012-入宗.txt）查这一章的硬伤：结尾停在半句、全书禁用词、平台敏感词、后文才登场的人提前露脸、开头重演上一章结尾，外加字数与目标的偏差、英文缩写、这一章同步了没有。不给 path 做全书体检：待同步与细纲改过的章、细纲节奏问题、定稿里出场却还没建卡的人物、重名与别名冲突、核心角色断档。每组最多列 20 条，多出来的会说还有几条。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 否 | 一章正文的路径（工程内相对路径）。留空做全书体检。 |

```sh
novelwarden mcp check
```

## `impact`（只读）

改动前看影响面（只读、不花钱）：改一章正文或细纲、一张角色卡、一条设定之后，后文哪几章、哪几份档案可能要跟着动。按细纲里已经结构化的几节认：同一条叙事线与伏笔的后续事件、同一个设定的后续章、状态变更的继承（直到那个人下一次变更）为强信号，只是出场为弱信号；另列角色卡、设定条目、全文大纲水位不早于这一章的（可能写着改动前的结论）与正文里只能全文搜的盲区。结果分两区：还没写正文的计划细纲（只对这一区起草联动修改）与已写正文的章（只读核对，有出入告诉作者）。path 是正文、细纲、角色卡或设定条目的路径；after 只看第 after 章之后（正文与细纲缺省是它自己的章号，角色卡与设定缺省 0）；limit 每组最多几条（缺省 30），超出会说还有几条。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 是 | 要改的那一份：正文、细纲、角色卡或设定条目的路径（工程内相对路径）。 |
| `after` | integer | 否 | 只看第 after 章之后。正文与细纲缺省是它自己的章号，角色卡与设定缺省 0。 |
| `limit` | integer | 否 | 每组最多几条，缺省 30。 |

```sh
novelwarden mcp impact --path .novelwarden/premise.md
```

## `write`（写盘）

新建、覆盖或追加书里的一个对象，或其中一节、一个字段。target 写对象名：chapter:N 正文、plot:N 细纲、character:名、lore:[分类/]名、thread:名、config、premise、style、global；带 #小节 只写这一节（如 plot:12#状态变更、character:林默#身份），带 #字段 只改这个字段（如 character:林默#aliases、plot:12#targetWords）。改已存在的文件也可以给工程内相对路径，新建只认对象名。mode=create 新建（缺省；对象已存在、或这一节已有内容时报错），overwrite 整份或整节替换，append 接在末尾（分小节的对象只能按节追加）。content 不必带小节标题，带了自动去掉；细纲与线文件的结构小节当场校验，格式认不出不落盘并给出正确写法，成功时回执说认出了什么；sourceHash、cast 这类程序记的账写了也会被忽略。title 只在新建 chapter:N / plot:N 时定文件名；volume 只在新建一章（正文与细纲都还没有）时选分卷，缺省跟上一章。写或重写第 N 章正文之前，先调 brief(chapter=N) 看写前简报；新建或整份覆盖一章正文后会当场做一次硬伤体检，有问题附在结果末尾（不拦落盘）。写入不等作者确认：改之前的那一版会存下来，作者可以在对话页撤销这一步。删除、改名、移动没有对应的工具——那些由作者自己做。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 写哪个对象：chapter:12、plot:12#状态变更、character:林默#aliases、lore:势力/黑雾、thread:主线、config 这样的对象名；改已存在的文件也可以给工程内相对路径。 |
| `content` | string | 是 | 要写入的文本。按小节写只给这一节的内容，按字段写只给值（数组写成「甲、乙」）。 |
| `mode` | `create` \| `overwrite` \| `append` | 否 | 写入方式：create 新建（缺省，已存在或这一节已有内容会报错）、overwrite 替换、append 接在末尾。 |
| `title` | string | 否 | 新建 chapter:N / plot:N 时的标题（进文件名）；另一侧已经有了就沿用它的文件名。 |
| `volume` | string | 否 | 新建一章时放进哪个分卷（章节根下的一级目录名），缺省跟上一章。只能放进前一章或后一章所在的分卷，开新分卷只能接在全书最后。 |

```sh
novelwarden mcp write --target .novelwarden/premise.md --content "<值>"
```

## `edit`（写盘）

把一个对象里的一段文字换成另一段。target 写对象名（chapter:12、plot:12、character:林默、lore:势力/黑雾、thread:主线、config 等），带 #小节 时只在这一节里找（如 plot:12#状态变更）；改已存在的文件也可以给工程内相对路径。old 必须与现有内容**逐字相同**（含标点与空格），并且在范围里**唯一**——命中多处会报错并告诉你几处，这时把 old 写长一点（带上前后文）让它唯一，或者传 all=true 全部替换。改一个名字、修一句话、调一个数字用它，比整份重写省得多。改到细纲、线文件的结构小节时，新写的行当场校验，格式认不出不落盘；程序记的账（sourceHash 这类字段）改不了，改可写字段用 write 的 #字段。拿不准现在写的是什么就先 read 一遍。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 要改的对象：plot:12、plot:12#状态变更、character:林默 这样的对象名；改已存在的文件也可以给工程内相对路径。 |
| `old` | string | 是 | 要被替换掉的原文，逐字相同且在范围里唯一。 |
| `new` | string | 是 | 替换成什么。留空表示删掉这段。 |
| `all` | boolean | 否 | 命中多处时是否全部替换。缺省 false：不唯一就报错，不猜改哪一处。 |

```sh
novelwarden mcp edit --target .novelwarden/premise.md --old "<值>" --new "<值>"
```

## `summary`（写盘·调模型）

同步与全文大纲。同步 = 照正文反向更新那一章的细纲，没有正文的章同步不了。可用的 action：finalize=同步一章（照正文反向更新它的细纲（含状态变更、连续性事实与设定），再把这一章在叙事线上发生的事件记进细纲（带原文证据，正文里新长出来的线与伏笔也认出来）、把这一章的故事时间记进细纲）（调模型，要 path）；sync=把所有没同步、或同步后正文又改过的章逐章同步（照正文更新细纲，含状态变更、叙事线事件与故事时间）；给了 limit 只同步按章号最前面的那几章（调模型）；rebuildGlobal=从同步过的各章细纲重建全文大纲（调模型）。同步一章要调几次模型、跑一两分钟：待同步的章多时，sync 分批传 limit（如 limit=5，按章号从前往后同步那几章），或逐章 finalize，别一次同步几十章——客户端等不到结果会超时断开，断开即取消（已经更新的细纲保留）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `finalize` \| `sync` \| `rebuildGlobal` | 是 | 要执行哪个动作。 |
| `path` | string | 否 | 那一章的章节路径或细纲路径（按章号认到同一章）。 |
| `limit` | integer | 否 | sync 这一次最多同步几章（正整数，按章号从前往后取）。缺省不限。 |

```sh
novelwarden mcp summary --action finalize
```

## `characters`（写盘·调模型）

角色卡。出场人物以各章同步过的细纲为准：先同步（summary finalize）再建卡、更新卡。可用的 action：extract=通读已写正文，提取主要角色写成角色卡（调模型）；create=给一位还没有卡的出场人物建卡（调模型，要 name）；createAll=给同步过的章里所有还没有卡的出场人物建卡（调模型）；update=按新出场的章增量更新一张角色卡（调模型，要 path）；rebuild=按全部出场章重写一张角色卡（调模型，要 path）；updateAll=把所有角色卡按新出场的章增量更新一遍（调模型）；rebuildAll=按全部出场章重写所有角色卡（调模型）；cleanAliases=清理角色卡别名里的泛称与别人的名字（只改 aliases，正文不动）（不调模型）；mergeDuplicates=找出指向同一个人的重复角色卡并合并（每组留出场最多的那张，其余并进去）（不调模型）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `extract` \| `create` \| `createAll` \| `update` \| `rebuild` \| `updateAll` \| `rebuildAll` \| `cleanAliases` \| `mergeDuplicates` | 是 | 要执行哪个动作。 |
| `path` | string | 否 | 那张角色卡的工程内相对路径。 |
| `name` | string | 否 | 出场人物的名字，与细纲里的写法一致。 |

```sh
novelwarden mcp characters --action extract
```

## `lore`（写盘·调模型）

设定条目（地点、势力、物品、概念……）。出现在哪几章以各章同步过的细纲为准：先同步再建条目、整合。可用的 action：record=记设定：给了 path 就单独记那一章（只换细纲的「设定」一节），没给就补记所有同步过、还没记过设定的章（调模型）；build=给同步过的章里出现过、还没有条目的设定建条目；给了 name 就建那一条，没给就建出现 2 章以上的全部（调模型）；integrate=把同步过的章里的新内容并进设定条目；给了 path 就整合那一条，没给就是有新内容的全部（调模型）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `record` \| `build` \| `integrate` | 是 | 要执行哪个动作。 |
| `path` | string | 否 | 章节路径（record），或设定条目的工程内相对路径（integrate）。 |
| `name` | string | 否 | 名录里还没有条目的设定名字，与细纲里的写法一致。 |

```sh
novelwarden mcp lore --action record
```

## `extract`（写盘·调模型）

从已写的正文、全书走向与各章细纲梗概里提炼一份参考材料。可用的 action：style=从已写的正文里提取文风指南（写进 style.md，覆盖已有的那份；旧版存进历史版本）（调模型）；threads=从全书走向与各章细纲梗概排出叙事线（剧情线，伏笔挂在线下；一条线一个文件，写进 .novelwarden/threads/；已有的不动、同名跳过）（调模型）；threadsFromText=从已写正文补记叙事线：同步过、细纲里还没有「叙事线」一节的章按章号逐章认这一章在叙事线上发生了什么，事件写进各章细纲、新线与新伏笔定义写进 .novelwarden/threads/（一条线都没有时先从全书走向与各章细纲梗概排一次）（调模型）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `style` \| `threads` \| `threadsFromText` | 是 | 要执行哪个动作。 |

```sh
novelwarden mcp extract --action style
```

## `book`（写盘·调模型）

拆书：作者有写好的稿子要接上来，或想学别人的书怎么写。txt 要先放在工程里。典型顺序：import 导入原稿 → derive 从已写正文补齐细纲、角色卡、架构与大纲。可用的 action：import=导入原稿：把一本 txt 按章标题切成章节，接在已有章节之后（导入本身不调模型；导入完接着从已写正文补齐，那一步要调模型）（调模型，要 path）；derive=从已写正文补齐：照第 1 章起连续写成的正文，补上缺的细纲（梗概就是情节大纲那一条）、角色卡、架构几件、设定条目与全文大纲（只补空白，已有的不动；动手前报调用次数）（调模型）；learn=从一本参考书学文风：归纳文风指南写进 style.md（只学怎么写，不复述原书的情节与人名，原文不进工程）（调模型，要 path）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `import` \| `derive` \| `learn` | 是 | 要执行哪个动作。 |
| `path` | string | 否 | 工程里那本 txt 的相对路径。 |

```sh
novelwarden mcp book --action import
```

## `annotations`（写盘）

作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 讨论 / 其它，可以附一句说明。可用的 action：list=列目录：哪几份文件有批注、每条一句（给了 path 就只列那一份）；缺省只列待处理的。内容用 open 看（不调模型）；open=看一份文件的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾（不调模型，要 path）；reply=回复一条批注（改完了说改了什么、没改说为什么，讨论就是你的看法）；这一条变成「等你看」（不调模型，要 path / id / text）。处理批注的流程：open 那份文件（拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先 list 看哪几份有）→ 照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记；讨论只回话、不改）→ 每条 reply 回一句改了什么（拿不准就不改，在回复里说清楚为什么）。不要删批注，作者验收之后自己点完成。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `list` \| `open` \| `reply` | 是 | 要执行哪个动作。 |
| `path` | string | 否 | 被批的那份文件（工程内相对路径，如 chapters/003-夜访.txt）。open / reply 必填；list 不给就列全书。 |
| `id` | string | 否 | 批注编号（如 a3），open 的标记与末尾都写着。 |
| `text` | string | 否 | 回复的话：改了什么、为什么没改，或者讨论的看法。 |
| `status` | `open` \| `answered` \| `all` | 否 | list 列哪些：open 待处理（缺省）、answered 等作者看的、all 全部。 |

```sh
novelwarden mcp annotations --action list
```
