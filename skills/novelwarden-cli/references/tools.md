<!-- 由 scripts/gen-cli-skill.js 从 src/core/tools/novel/ 自动生成，勿手改。 -->

# Novelwarden CLI 工具参数参考

## `catalog`（只读）

看全书有什么（只读）。缺省 scope=overview 一屏总览：开头是「一类信息只写一处」的规则，再是基础文档（config / premise / style / global）、各分卷的章号区间、章节进度与待同步的章、角色、设定、叙事线。scope=chapter 列章节表（对象名、标题、所在分卷、字数、同步状态与正文路径），from / to 限定章号；scope=character / lore / thread 列全部角色卡、设定条目、叙事线；scope=file 列对象以外的作者文件（只能按路径读、搜）。一次最多 limit 条（缺省 60，最多 200），超出会说还剩多少、怎么缩小。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `scope` | `overview` \| `chapter` \| `character` \| `lore` \| `thread` \| `file` | 否 | 看什么：overview 总览（缺省）、chapter 章节表、character 角色卡、lore 设定、thread 叙事线、file 对象以外的文件。 |
| `from` | integer | 否 | 只对 scope=chapter：从第几章列起。 |
| `to` | integer | 否 | 只对 scope=chapter：列到第几章。 |
| `limit` | integer | 否 | 列表最多几条，缺省 60，最多 200。总览不看它。 |

```sh
novelwarden mcp catalog
```

## `read`（只读）

读一个对象或其中一节，带行号（文件里的真实行号，edit 照着用）。target 是对象名：config、premise、style、global、chapter:N（正文）、plot:N（细纲）、character:名、lore:名 或 lore:分类/名、thread:名，可带 #小节 只读那一节（如 plot:12#连续性事实），也可带 #行号 从那一行读起（搜索命中的 chapter:12#48 原样可用）；对象以外的文件传工程内相对路径。返回的首行写明读的是什么。一次最多 400 行或 20000 字符（取先到的），截断时说明还剩哪几行、用 offset 接着读；offset 是起始行号，负数从末尾倒数（-50 是最后 50 行）；limit 是最多读几行。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 要读的对象名（如 chapter:12、plot:12#梗概、character:林默），或对象以外文件的工程内相对路径。 |
| `offset` | integer | 否 | 起始行号，从 1 开始；负数从末尾倒数，-50 是最后 50 行。带 #小节 时只在这一节里数。 |
| `limit` | integer | 否 | 最多读几行。留空按上限 400 行。 |

```sh
novelwarden mcp read --target .novelwarden/premise.md
```

## `search`（只读）

全文搜索，命中写成「对象名#行号  原文」（如 chapter:12#48，原样可交给 read），按章号升序。默认按字面量搜，regex=true 才当正则。kinds 限定种类，可多个：config / premise / style / global / chapter / plot / character / lore / thread / file（缺省全搜，不含草稿）；from / to 限定章号（只搜这几章的正文与细纲，查「前面说过没有」用 to=N-1；同时要搜角色卡、设定这类没有章号的，在 kinds 里点名）。一次最多 40 条、每份文件最多 4 条；有命中因超上限被丢时会明说丢了几条，那时不要断言「全书只有这几处」。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `pattern` | string | 是 | 要找的字符串（或正则）。 |
| `kinds` | string[] | 否 | 限定种类，可多个。可用值：config / premise / style / global / chapter / plot / character / lore / thread / file。缺省全搜（不含草稿）。 |
| `from` | integer | 否 | 只搜第 from 章起的正文与细纲。 |
| `to` | integer | 否 | 只搜到第 to 章为止的正文与细纲（查「前面说过没有」用 to=N-1）。 |
| `regex` | boolean | 否 | 把 pattern 当正则。缺省 false（按字面量搜）。 |
| `limit` | integer | 否 | 最多返回几条，上限 40。 |

```sh
novelwarden mcp search --pattern "<值>"
```

## `brief`（只读）

写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。给出：新鲜度告警（前面有没同步或同步后改过的章、跳号）、故事时间、进行中的叙事线与伏笔（断线、逾期、本章计划埋或收的置顶，没到回收章的标「第 b 章前不要揭开」）、相关人物的处境（注明取自第几章、已同步还是未同步计划）与断档、近期连续性事实、本章细纲点名的设定、后文才登场不能提前露脸的人。最后一节「相关对象」列出本章该看原文的对象名（本章与后 3 章细纲、上一章正文、点名的角色卡、设定、叙事线），要看原文就一轮并发 read。chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；sections 只取其中几块（time,threads,cast,facts,lore，缺省全给，cast 含提前登场名单）；includeEvidence=true 时每条连续性事实附正文原文段落；maxChars 字数预算（缺省 6000，最多 12000），放不下的在末尾写明省略了什么、怎么补查。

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

零成本的确定性体检（只读、不调模型），结论只是提示、不拦路。给 chapter（章号）查那一章正文的硬伤：结尾停在半句、全书禁用词、平台敏感词、后文才登场的人提前露脸、开头重演上一章结尾，外加字数与目标的偏差、英文缩写、这一章同步了没有。不给 chapter 做全书体检：待同步与细纲改过的章、细纲节奏、同步过的细纲里出场却还没建卡的人物、细纲点名却还没有条目的设定、重名与别名冲突、核心角色断档。每组最多列 20 条，多出来的会说还有几条。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chapter` | integer | 否 | 章号（整数 ≥ 1）。留空做全书体检。 |

```sh
novelwarden mcp check
```

## `impact`（只读）

改动前看影响面（只读、不花钱）：改一章正文或细纲、一张角色卡、一条设定之后，后文哪几章、哪几份档案可能要跟着动。按细纲里已经结构化的几节认：同一条叙事线与伏笔的后续事件、同一个设定的后续章、状态变更的继承（直到那个人下一次变更）为强信号，只是出场为弱信号；另列角色卡、设定条目、全文大纲水位不早于这一章的（可能写着改动前的结论）与正文里只能全文搜的盲区。结果分两区：还没写正文的计划细纲（只对这一区起草联动修改）与已写正文的章（只读核对，有出入告诉作者）。target 是要改的那一个：chapter:N、plot:N、character:名、lore:名；after 只看第 after 章之后（章缺省是它自己的章号，角色卡与设定缺省 0）；limit 每组最多几条（缺省 30），超出会说还有几条。结果里计划区写 plot:N（可起草联动修改），已写区写 chapter:N（只读核对）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 要改的那一个：chapter:N、plot:N、character:名、lore:名（也认这几种文件的路径）。 |
| `after` | integer | 否 | 只看第 after 章之后。章缺省是它自己的章号，角色卡与设定缺省 0。 |
| `limit` | integer | 否 | 每组最多几条，缺省 30。 |

```sh
novelwarden mcp impact --target .novelwarden/premise.md
```

## `write`（写盘）

把内容写进工程里的一份文件。path 是工程内相对路径、用正斜杠。content 直接给要写入的文本。mode=create 新建（目标已存在会报错，这是缺省），mode=overwrite 整份替换，mode=append 追加到末尾。写或重写第 N 章正文之前，先调 brief(chapter=N) 看写前简报；新建或整份覆盖一章正文后会当场做一次硬伤体检，有问题附在结果末尾（不拦落盘）。写入不等作者确认：改之前的那一版会存下来，作者可以在对话页撤销这一步。删除、改名、移动没有对应的工具——那些由作者自己做。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 是 | 要写的文件，工程内相对路径。 |
| `content` | string | 是 | 直接写进去的文本。 |
| `mode` | `create` \| `overwrite` \| `append` | 否 | 写入方式：create 新建（缺省，已存在会报错）、overwrite 整份替换、append 追加到末尾。 |

```sh
novelwarden mcp write --path .novelwarden/premise.md --content "<值>"
```

## `edit`（写盘）

把一份文件里的一段文字换成另一段。path 是工程内相对路径、用正斜杠。old 必须与文件里的现有内容**逐字相同**（含标点与空格），并且在这份文件里**唯一**——命中多处会报错并告诉你几处，这时把 old 写长一点（带上前后文）让它唯一，或者传 all=true 全部替换。改一个名字、修一句话、调一个数字用它，比重新 generate 整份产物省得多。拿不准现在写的是什么就先 read 一遍。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | string | 是 | 要改的文件，工程内相对路径。 |
| `old` | string | 是 | 要被替换掉的原文，逐字相同且在文件里唯一。 |
| `new` | string | 是 | 替换成什么。留空表示删掉这段。 |
| `all` | boolean | 否 | 命中多处时是否全部替换。缺省 false：不唯一就报错，不猜改哪一处。 |

```sh
novelwarden mcp edit --path .novelwarden/premise.md --old "<值>" --new "<值>"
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

作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 讨论 / 其它，可以附一句说明。可用的 action：list=列目录：哪几份有批注、每条一句（给了 target 就只列那一份）；缺省只列待处理的。内容用 open 看（不调模型）；open=看一份的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾（不调模型，要 target）；reply=回复一条批注（改完了说改了什么、没改说为什么，讨论就是你的看法）；这一条变成「等你看」（不调模型，要 target / id / text）。处理批注的流程：open 那个对象或文件（拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先用 annotations list 找出哪几份有）→ 照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记；讨论只回话、不改）→ 每条 reply 回一句改了什么（拿不准就不改，在回复里说清楚为什么）。不要删批注，作者验收之后自己点完成。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `list` \| `open` \| `reply` | 是 | 要执行哪个动作。 |
| `target` | string | 否 | 被批的那一个：对象名（chapter:3、plot:3、character:名…）或任意可批注文件的工程内相对路径。open / reply 必填；list 不给就列全书。 |
| `id` | string | 否 | 批注编号（如 a3），open 的标记与末尾都写着。 |
| `text` | string | 否 | 回复的话：改了什么、为什么没改，或者讨论的看法。 |
| `status` | `open` \| `answered` \| `all` | 否 | list 列哪些：open 待处理（缺省）、answered 等作者看的、all 全部。 |

```sh
novelwarden mcp annotations --action list
```
