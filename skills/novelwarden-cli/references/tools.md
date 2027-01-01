<!-- 由 scripts/gen-cli-skill.js 从 src/core/tools/novel/ 自动生成，勿手改。 -->

# Novelwarden CLI 工具参数参考

## `catalog`（只读）

看全书有什么（只读）。缺省 scope=overview 一屏总览：开头是「一类信息只写一处」的规则，再是基础文档（config / premise / style / review / global）、各分卷的章号区间、章节进度与待同步的章、角色、设定、叙事线。scope=chapter 列章节表（对象名、标题、所在分卷、字数、同步状态与正文路径），from / to 限定章号；scope=character / lore / thread 列全部角色卡、设定条目、叙事线；scope=file 列对象以外的作者文件（只能按路径读、搜）。一次最多 limit 条（缺省 60，最多 200），超出会说还剩多少、怎么缩小。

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

读一个对象或其中一节，带行号（文件里的真实行号，edit 照着用）。target 是对象名：config、premise、style、review（审核指南，只给审核用）、global、chapter:N（正文）、plot:N（细纲）、character:名、lore:名 或 lore:分类/名、thread:名，可带 #小节 只读那一节（如 plot:12#连续性事实、review#逻辑审核），也可带 #行号 从那一行读起（搜索命中的 chapter:12#48 原样可用）；基础文档还没建时不报错，回一句怎么建；对象以外的文件传工程内相对路径。返回的首行写明读的是什么，带 16 位文件指纹（edit 的 baseHash）；正文另带正文指纹（记 ledger 时填 textHash、sync 的 expectedTextHash）。一次最多 400 行或 20000 字符（取先到的），截断时说明还剩哪几行、用 offset 接着读；offset 是起始行号，负数从末尾倒数（-50 是最后 50 行）；limit 是最多读几行。要读几份就用 targets 一次给齐（与 target 二选一）：按顺序逐项返回，某一项出错不影响别的；合计最多 40000 字符，装不下的不读、逐个列在末尾，再用 targets 接着读。只要文字、不要行号就带 plain=true。章节候选稿写 candidate:编号@版本，同一版本读到的永远是同一份。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 否 | 要读的对象名（如 chapter:12、plot:12#梗概、character:林默），或对象以外文件的工程内相对路径。与 targets 二选一，必须给一个。 |
| `targets` | string[] | 否 | 一次读几份：["chapter:11","chapter:12","plot:12#看点"]，每一项的写法同 target（要从某行读起写 chapter:12#48），不能再带 offset / limit。每份仍受 400 行 / 20000 字符的上限，合计最多 40000 字符，没读到的列在末尾；同一份重复给只返回一次。 |
| `offset` | integer | 否 | 起始行号，从 1 开始；负数从末尾倒数，-50 是最后 50 行。带 #小节 时只在这一节里数。只配 target。 |
| `limit` | integer | 否 | 最多读几行。留空按上限 400 行。只配 target。 |
| `plain` | boolean | 否 | true = 只给文字、不带行号（正文与前后的说明各隔一个空行）。缺省 false：每行前面是行号加一个制表符。 |

```sh
novelwarden mcp read --target chapter:1
```

## `search`（只读）

全文搜索，命中写成「对象名#行号  原文」（如 chapter:12#48，原样可交给 read）。这是普通全文检索，不是按章切片的安全读取：不传 to 或在 kinds 里点名无章号文件（角色卡、设定、叙事线、全局大纲等）时，结果可能包含后文内容与暗设；写第 N 章防剧透请对正文/细纲传 to=N-1，角色与设定请用 brief。默认 order=earliest 按章号升序（无章号文件在后），查最近变化时显式传 order=latest 按章号降序且单文件内优先留末几处（无章号文件仍在后）。默认按字面量搜，regex=true 才当正则。kinds 限定种类，可多个：config / premise / style / review / global / chapter / plot / character / lore / thread / annotation / sensitive / file（缺省全搜，不含草稿，也不含 review 审核指南、annotation 批注、sensitive 敏感词表，这三种点名才搜）；from / to 限定章号（只搜这几章的正文与细纲，查「前面说过没有」用 to=N-1；同时要搜角色卡、设定这类没有章号的，在 kinds 里点名）。不给 offset 时一次最多 40 条、每份文件最多 4 条；超上限时回执会分开说明单文件限条与全局上限各省略哪一头，那时不要断言「全书只有这几处」。要拿全（如查改名有没有漏网）：count=true 只报每份文件各几次（计数不随方向改变）；offset=0 起逐条翻页，不限每份条数，照末尾写的 offset 保持同一 order 翻到底。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `pattern` | string | 是 | 要找的字符串（或正则）。 |
| `kinds` | string[] | 否 | 限定种类，可多个。可用值：config / premise / style / review / global / chapter / plot / character / lore / thread / annotation / sensitive / file。缺省全搜（不含草稿、review、annotation、sensitive）。 |
| `from` | integer | 否 | 只搜第 from 章起的正文与细纲。 |
| `to` | integer | 否 | 只搜到第 to 章为止的正文与细纲（查「前面说过没有」用 to=N-1）。 |
| `order` | `earliest` \| `latest` | 否 | 排序与截断方向：earliest 从最早章往后（缺省）；latest 从最近章往前，查最近变化时显式选用（单文件内也优先留末几处，无章号文件仍在后）。 |
| `regex` | boolean | 否 | 把 pattern 当正则。缺省 false（按字面量搜）。 |
| `count` | boolean | 否 | 只报每份文件命中几次，不列原文；合计永远是全部的。缺省 false。 |
| `offset` | integer | 否 | 逐条翻页：跳过前几条，第一页给 0，之后照结果末尾写的填；count=true 时按文件翻。翻页途中改掉命中处，后面的会往前挪，先翻完再改。 |
| `limit` | integer | 否 | 最多返回几条，上限 40；count=true 时是最多列几份文件，上限 200。 |

```sh
novelwarden mcp search --pattern "<值>"
```

## `brief`（只读）

写或重写第 N 章正文之前必查的简报（只读、不花钱）：严格只看第 N 章之前的内容，补写旧章也不剧透。默认内联：新鲜度告警（前面有没同步或同步后改过的章、跳号）、文风指南、全局要求（放不下整份降为各节标题加首句）、相关设定（常驻底盘 alwaysInclude 置顶，再是细纲点名、细纲/出场角色卡明面/上一章正文末尾命中的整条含新事实尾巴，放不下降一句话，加前几章定稿出现过的、点名与命中条目明面里连带提到的、字面没提到但与本章细纲检索相关的设定一句话）、相关人物（角色卡整张→要点→处境一行：点名的与主角最先给整卡，本章细纲计划出场的整卡或要点，只因前 2 章出场带上的只给处境一行；保留处境来源章、未同步计划、断档与底稿提醒）；角色卡与设定按章切片：只带第 N 章之前的「变化」，暗设只带条首挂了〈伏笔名〉、那条伏笔在第 N 章之前收过的（本章计划收的，真相附在叙事线告警那一行），按切片没带的写进「省略」、全文大纲里整段在本章之前的阶段（跨过本章的段不带，和前 3 章细纲重叠的只给一行）、更早没进全文大纲的章一章一行梗概、前 3 章细纲梗概与关键事件、近期连续性事实（更早的按本章细纲检索补几条，标〔更早·相关〕；早期事实后面接着状态变更里讲同一件事的后续〔后来〕，优先保留相关度最高与章序最近的各一句并注明省略候选，核实请回正文；原句已不在正文里的标〔待核〕，已同步却没有事实的章在开头列为〔缺口〕，要自己 search 正文核对）、故事时间、进行中的叙事线与伏笔（断线、逾期、本章计划埋或收的置顶，收伏笔附种子所在章号，没到回收章的标「第 b 章前不要揭开」）、后文才登场不能提前露脸的人、本章细纲全文（plot:N）与后 3 章关键事件边界。「相关对象」只列未完整内联（被降级/丢弃/未附）的对象、细纲点名但没建条目的设定、叙事线全文与远期伏笔种子所在章，按需一轮并发 read。chapter 是章号；characters 补充要看的人（逗号或顿号分隔；留空按本章细纲计划出场 + 前 2 章出场 + 主角）；sections 只取其中几块（style,lore,cast,recap,prev,facts,time,threads,plot，缺省全给；style 含全局要求，cast 含提前登场名单，recap 含全文大纲与前情梗概，plot 含本章细纲与后 3 章边界）；includeEvidence=true 时每条连续性事实附正文原文段落；prevChapters 附前几章有字的正文（0–3；不传 sections 时缺省 1，传了 sections 时缺省 0；几章共享独立预算最多 20000 字、不占 maxChars，先保最新一章，超了从最早那章开头略）；includePrevChapter 是旧参数（false 等于 prevChapters=0，true 且没传 prevChapters 时附上一章 1 章）；maxChars 字数预算（缺省 12000，最多 24000，作者可在设置页调这个上限，超了按上限算并在「省略」里说明），放不下的自动降级或在末尾写明省略了什么、怎么补查。同一 MCP 会话里文风指南与全局要求整份给过、之后没改时，接下来最多 2 次不传 sections 的调用只给一行说明（再下一次照旧整份）；上下文里找不到那份了就 sections=style 补看。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chapter` | integer | 是 | 要写的章号（整数，≥ 1）。 |
| `characters` | string | 否 | 额外要看的人，逗号或顿号分隔。留空按本章细纲计划出场 + 前 2 章出场 + 主角。 |
| `sections` | string | 否 | 只取这几块，逗号分隔：style,lore,cast,recap,prev,facts,time,threads,plot。缺省全给。 |
| `includeEvidence` | boolean | 否 | 连续性事实附正文原文段落（缺省 false，只给事实陈述）。 |
| `prevChapters` | integer | 否 | 附前几章有字的正文，0–3（不传 sections 时缺省 1，传了 sections 时缺省 0）。 |
| `includePrevChapter` | boolean | 否 | 旧参数，建议用 prevChapters：false 等于 prevChapters=0；true 且没传 prevChapters 时附上一章（1 章）。 |
| `maxChars` | integer | 否 | 字数预算，缺省 12000，最多 24000（上限以设置页为准，超了按上限算）。 |

```sh
novelwarden mcp brief --chapter 1
```

## `check`（只读）

零成本的确定性体检（只读、不调模型），结论只是提示、不拦路。给 chapter（章号）查那一章正文的硬伤：结尾停在半句、全书禁用词、平台敏感词、后文才登场的人提前露脸、开头重演上一章结尾，外加字数与目标的偏差、英文缩写、这一章同步了没有。不给 chapter 做全书体检：待同步与细纲改过的章、细纲节奏、同步过的细纲里出场却还没建卡的人物、细纲点名却还没有条目的设定、重名与别名冲突、核心角色断档、按章切片的格式问题（「变化」里认不出的行、暗设挂了找不到的伏笔、底稿里写着章号的行）、旧版本留在文件里的名字副本（名字只认文件名）。每组最多列 20 条，多出来的会说还有几条。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chapter` | integer | 否 | 章号（整数 ≥ 1）。留空做全书体检。 |
| `target` | string | 否 | 只收章节候选稿 candidate:编号@版本：查那一版，命中分新增、原有、消除。与 chapter 二选一。 |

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
novelwarden mcp impact --target chapter:1
```

## `write`（写盘）

新建、覆盖或追加书里的一个对象，或其中一节、一个字段。target 写对象名：chapter:N 正文、plot:N 细纲、character:名、lore:[分类/]名、thread:名、config、premise、style、review（审核指南，只给审核用）、global；带 #小节 只写这一节（如 plot:12#状态变更、character:林默#身份、review#逻辑审核），带 #字段 只改这个字段（如 character:林默#aliases、plot:12#targetWords）。改已存在的文件也可以给工程内相对路径，新建只认对象名。mode=create 新建（缺省；对象已存在、或这一节已有内容时报错），overwrite 整份或整节替换，append 接在末尾（分小节的对象只能按节追加）。content 不必带小节标题，带了自动去掉；细纲与线文件的结构小节当场校验，格式认不出不落盘并给出正确写法，成功时回执说认出了什么；sourceHash、cast 这类程序记的账写了也会被忽略；细纲的「连续性事实」只由 sync 照正文生成，写、改、删都会被拒（整份覆盖时原样带回或不写都行）。title 只在新建 chapter:N / plot:N 时定文件名；volume 只在新建一章（正文与细纲都还没有）时选分卷，缺省跟上一章。写或重写第 N 章正文之前，先调 brief(chapter=N) 看写前简报；新建或整份覆盖一章正文后会当场做一次硬伤体检，有问题附在结果末尾（不拦落盘）。写入不等作者确认：改之前的那一版会存下来，作者可以在对话页撤销这一步。向章节候选稿交整份正文写 candidate:编号@版本（必须是当前版本），不用 mode，回执里给新版本，正式章节不动。删除、改名、移动没有对应的工具——那些由作者自己做。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 写哪个对象：chapter:12、plot:12#状态变更、character:林默#aliases、lore:势力/黑雾、thread:主线、config 这样的对象名；改已存在的文件也可以给工程内相对路径。 |
| `content` | string | 是 | 要写入的文本。按小节写只给这一节的内容，按字段写只给值（数组写成「甲、乙」）。 |
| `mode` | `create` \| `overwrite` \| `append` | 否 | 写入方式：create 新建（缺省，已存在或这一节已有内容会报错）、overwrite 替换、append 接在末尾。 |
| `title` | string | 否 | 新建 chapter:N / plot:N 时的标题（进文件名）；另一侧已经有了就沿用它的文件名。 |
| `volume` | string | 否 | 新建一章时放进哪个分卷（章节根下的一级目录名），缺省跟上一章。只能放进前一章或后一章所在的分卷，开新分卷只能接在全书最后。 |

```sh
novelwarden mcp write --target chapter:1 --content "<值>"
```

## `edit`（写盘）

把一个对象里的一段文字换成另一段。target 写对象名（chapter:12、plot:12、character:林默、lore:势力/黑雾、thread:主线、config 等），带 #小节 时只在这一节里找（如 plot:12#状态变更）；改已存在的文件也可以给工程内相对路径。old 必须与现有内容**逐字相同**（含标点与空格），并且在范围里**唯一**——命中多处会报错并告诉你几处，这时把 old 写长一点（带上前后文）让它唯一，或者传 all=true 全部替换。同一个对象要改几处时用 edits 一次交齐（与 old / new / all 二选一）：每一项的 old 都在改之前的原文里找，各自唯一、互不重叠，不能接着前一项改完的字再改；有一项不对整批不落盘，报错写明是第几项。怕读完之后作者又改过，就把 read 给的文件指纹填进 baseHash，对不上不落盘。改一个名字、修一句话、调一个数字用它，比整份重写省得多。改到细纲、线文件的结构小节时，新写的行当场校验，格式认不出不落盘；程序记的账（sourceHash 这类字段）与细纲的「连续性事实」（只由 sync 照正文生成）改不了，改可写字段用 write 的 #字段。拿不准现在写的是什么就先 read 一遍。章节候选稿写 candidate:编号@版本（必须是当前版本），一次调用只生成一个新版本，回执里给出来，正式章节不动。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 要改的对象：plot:12、plot:12#状态变更、character:林默 这样的对象名；改已存在的文件也可以给工程内相对路径。 |
| `old` | string | 否 | 要被替换掉的原文，逐字相同且在范围里唯一。只改一处时用，与 new 一起给。 |
| `new` | string | 否 | 替换成什么。留空表示删掉这段。 |
| `all` | boolean | 否 | 命中多处时是否全部替换。缺省 false：不唯一就报错，不猜改哪一处。 |
| `edits` | {old: string, new: string}[] | 否 | 一次改几处：[{"old":"原文","new":"改成"}, …]，与 old / new / all 二选一。每一项都在改之前的同一份原文里定位，一项不对整批不落盘。 |
| `baseHash` | string | 否 | 你读到的那一版的文件指纹（read 首行给的 16 位「文件指纹」，不是正文指纹）。对不上就不落盘。可以不给。 |

```sh
novelwarden mcp edit --target chapter:1 --old "<原文>" --new "<改成>"
```

## `rename`（写盘）

给书里的对象改名：chapter:N / plot:N（一章的名字是正文与细纲共用的文件名，两边一起改，章号不变）、character:名、lore:名、thread:名。名字就是文件名，只改文件名、文件内容一个字不动；作者可以在对话页撤销（改回原名）。新名字要能原样当文件名（不含 \ / : * ? " < > | 与空白）；设定可写「分类/名字」挪到已有的分类。撞名（别的卡的名字或别名、别的设定的标题或关键词、别的线）、一章正文与细纲有一边跟不过去时拒绝、什么都不动。别处写着旧名字的地方不替换：结果里列出来，需要改的用 edit 逐处改（旧名字也可能是该留的称呼）。不给删除、挪到别的分卷、改分卷名（请作者在工程页做）。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `target` | string | 是 | 要改名的对象：chapter:N、plot:N、character:名、lore:名（可带分类）、thread:名。 |
| `name` | string | 是 | 新名字。章只写标题（章号不变）；设定可写「分类/名字」挪到已有的分类。 |

```sh
novelwarden mcp rename --target chapter:1 --name "<值>"
```

## `sync`（写盘·调模型）

同步第 N 章：照正文反向更新这一章细纲（状态变更、连续性事实、设定；计划区的时间地点、关键事件、看点原样保留，梗概没明显偏离不动），再把这一章在叙事线上发生的事件（带原文证据，正文里新长出来的线与伏笔也认出来）和故事时间记进细纲。这是唯一调模型的工具：一章约 3–4 次调用、一两分钟，一次只同步一章；同步过、之后只改了一部分的章先花 1 次判断改动影不影响剧情，不影响就不再完整同步；待同步的章很多时请作者在工程页批量同步。没有正文的章同步不了；已同步、正文之后没改过的章直接跳过、不调模型（要重算请作者在工程页点）。正文写完或改完后调；同步之后用 check 看全书有没有未建卡的人物、还没有条目的设定，需要的自己用 write 补。作者说过这一章同步之后只改了文字、没改剧情（或改动明显只是措辞、错字）时带 plotUnchanged: true：不调模型，细纲照旧，只把这一章标回已同步；拿不准就不要带，正常同步。不用这里的模型同步时，先照正文用 write / edit 改完 plot:N 的状态变更、设定、叙事线与故事时间，再带 markSynced: true：不调模型，直接把这一章标为已同步（从没同步过的新章也行）；与 plotUnchanged 只能带一个。连续性事实 write / edit 写不进去，在这一步用 facts 交：每条一句陈述加一句正文原句，逐字核对，一条不过整批不写；不交就沿用细纲里原有的，已同步的章也可以单独补交。要只新增、替换或撤回单条事实时用 factEdits（与 facts 互斥，不调模型；单独带 factEdits 只改连续性事实，不会顺带把待同步的章标成已同步或未改剧情，无关条目与作者手写内容原样保留）。不调模型的调用可带 expectedTextHash（正文指纹）与 expectedPlotHash（细纲文件指纹）：版本变化就拒，什么都不写、也不改走调模型的同步。客户端等不到结果断开即取消，已经落盘的部分保留，改动清单附在结果末尾。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `chapter` | integer | 是 | 要同步的章号（细纲号 = 章号），≥ 1 的整数。 |
| `plotUnchanged` | boolean | 否 | true = 作者确认这一章同步之后只改了文字、没改剧情：不调模型，只标回已同步。缺省 false。 |
| `markSynced` | boolean | 否 | true = 外部 agent 已照正文直接更新完本章细纲（状态变更、设定、叙事线、故事时间；连续性事实用 facts 交），不调模型，直接落同步指纹标为已同步（含从未同步过的新章）。缺省 false。 |
| `facts` | {statement: string, evidence: string}[] | 否 | 只配 markSynced：这一章的连续性事实，整节换掉，最多 12 条，[] 是清空；不给就沿用原有的。只记后面各章必须保持一致的（伤势、能力与资格变化、物品去向、谁知道了什么、承诺），推翻了旧事实的变化一定要记。 |
| `factEdits` | {op: `add` \| `replace` \| `remove`, match?: string, statement?: string, evidence?: string}[] | 否 | 单条连续性事实增量维护（与 facts 互斥，不调模型；可单独使用而不顺带标为已同步，也可配 markSynced）：支持新增（add）、替换（replace）与撤回（remove），整批先校验再写入，未动过的条目与其余小节原样保留；每章上限 12 条。 |
| `expectedTextHash` | string | 否 | 只配 factEdits / plotUnchanged / markSynced：你核对过的那一版正文的指纹（read chapter:N 首行给的 16 位正文指纹）。落盘前比对，对不上就拒。 |
| `expectedPlotHash` | string | 否 | 只配 factEdits / markSynced / plotUnchanged：你读到的那一版细纲的文件指纹（read plot:N 首行给的 16 位文件指纹）。落盘前比对，对不上就拒。 |

```sh
novelwarden mcp sync --chapter 1
```

## `annotations`（写盘）

作者在编辑器里给正文、细纲、角色卡等文件留的批注：选中一段，标上删除 / 修改 / 增加 / 其它，可以附一句说明。支持待处理 / 已解决状态。可用的 action：list=列目录：按状态列出哪几份有批注、每条一句（默认 open 待处理，可传 status=resolved|all；给了 target 就只列那一份）。内容用 open 看（不调模型）；open=看一份的待处理批注：全文原样，批注处插着 <aN>…</aN> 编号标记，每条的说明与处理要求在末尾（不含已解决项）（不调模型，要 target）；resolve=标为已解决：保留编号、引文和意见，不再算待处理（与 done 删除不同；id=all 解决这一份全部待处理，先存一版可撤销）（不调模型，要 target / id）；reopen=重新打开已解决的批注，恢复为待处理（先存一版可撤销）（不调模型，要 target / id）；done=删除批注：从批注文件里移掉一条，或 id=all 清空这一份（先存一版可撤销；要保留处理记录请用 resolve）。拿不准的不要删（不调模型，要 target / id）。处理批注的流程：open 那个对象或文件（默认只给待处理项，拿到带 <aN>…</aN> 标记的全文，末尾是每条批注的说明与处理要求；全书的先用 annotations list 找出哪几份有，list 可传 status=open|resolved|all 按状态筛选）→ 照末尾的要求用 edit 改正文（old 照抄正文原字、不带标记）→ 改完后：要保留处理记录用 resolve 标为已解决（保留编号、引文和意见，id=all 解决全部待处理，reopen 可恢复待处理）；要直接从批注文件删掉用 done（id=all 清空这一份）。有拿不准的不改、不解决也不删，在对话里说清楚为什么，留给作者。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `list` \| `open` \| `resolve` \| `reopen` \| `done` | 是 | 要执行哪个动作。 |
| `target` | string | 否 | 被批的那一个：对象名（chapter:3、plot:3、character:名…）或任意可批注文件的工程内相对路径。open / resolve / reopen / done 必填；list 不给就列全书。 |
| `id` | string | 否 | 批注编号（如 a3），open 的标记与末尾都写着；resolve 写 all 解决这一份的全部待处理批注，done 写 all 清空这一份的全部批注。 |
| `status` | `open` \| `resolved` \| `all` | 否 | 按状态筛选（仅 list 生效）：open 待处理（默认）、resolved 已解决、all 全部。 |

```sh
novelwarden mcp annotations --action list
```

## `ledger`（写盘）

章节履历：外部工具对一章做过什么（AI 率检测、去 AI 改写、改写后的保真校准，或别的质检），一章一份、只追加。每条记着对着哪一版正文；某一类的当前状态就是它最新的那一条，那一条之后正文改过没有由这里现算。可用的 action：append=往一章的履历末尾记一条（只追加，不动旧的）（不调模型，要 target / kind）；show=看一章的履历：每一类最新的一条（对着的是不是此刻的正文）与最近几条原样（不调模型，要 target）；list=全书一览：有履历的章，每章每一类最新的一条；可按 kind / status / changed / 章号区间筛（不调模型）。记一笔用 append（kind 必填，是你这一类事的名字，如 zhuque / humanize / calibrate；status 是结论一个词；完整明细留在你自己那边，data 只放结论与定位，run 填留底编号）。测的是先前 read 到的那一版正文时，把 read 首行给的正文指纹填进 textHash，不填就按此刻的正文算。怕断线后不知道记没记上，就带一个自己起的 requestId，拿同一个编号原样重发不会多记一条。不要用 write / edit 改履历。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `append` \| `show` \| `list` | 是 | 要执行哪个动作。 |
| `target` | string | 否 | 哪一章：chapter:N。append / show 必填。 |
| `kind` | string | 否 | 哪一类事：小写字母开头的小写字母、数字、连字符，如 zhuque、humanize、calibrate。append 必填；show / list 给了就只看这一类。 |
| `status` | string | 否 | 结论一个词（同 kind 的写法），如 ok、high、done、needs-rerun。append 记下它；list 给了就只列这一类最新一条是它的章（要配 kind）。 |
| `summary` | string | 否 | append：一句话摘要（最多 200 字）。 |
| `data` | string | 否 | append：这一类自己的数据，JSON 对象的文本（最多 4096 字节），Novelwarden 原样存、不解读。 |
| `run` | string | 否 | append：外部留底的编号（产物目录名之类），完整明细到那里找。 |
| `textHash` | string | 否 | append：记的是哪一版正文——read 读这一章时首行给的 16 位正文指纹。不给就是此刻的正文。 |
| `requestId` | string | 否 | append：这一次追加的编号，自己起、一行、最多 80 个字符。同一章里同一个编号、同样的内容再发一次，回原来那一条、不多记；内容不同报冲突。 |
| `changed` | `yes` \| `no` | 否 | list：yes 只列这一类最新一条之后正文改过的章，no 只列没改过的（要配 kind）。 |
| `from` | integer | 否 | list：从第几章起（含）。 |
| `to` | integer | 否 | list：到第几章止（含）。 |
| `limit` | integer | 否 | show：原样列最近几条（缺省 20，最多 200）。 |

```sh
novelwarden mcp ledger --action append
```

## `candidate`（写盘）

章节候选稿：从某一章另开一份稿，几个写手可以同时各改各的，审核员按固定版本读，核准之后按版本写回正式章节。每改一次多一版，旧版本永远读得到；候选稿不影响正文、字数、同步状态与搜索。可用的 action：create=另开一份候选稿（不调模型，要 target）；list=列候选稿：版本、状态、原稿变没变、最近一次操作（不返回正文）（不调模型）；diff=看这一版改了什么：行号、改动片段、字数与比例、涉及的专名（不调模型，要 target）；share=把某一版分享成匿名只读的引用，给外部盲审取稿；带 shareId 与 revoke=true 是提前撤销（不调模型，要 target）；apply=把核准的那一版写回正式章节（改之前那一版会存下，作者可以撤销）（不调模型，要 target / baseHash / expectedTextHash）；discard=标为放弃（各版本都留着，之后还能从某一版另开；分出去的匿名引用一并撤销）（不调模型，要 target）。读一版用 read、改用 edit、交整份正文用 write、体检用 check，target 都写 candidate:编号@版本；改只认当前版本，回执里给新版本。要匿名盲审用 share：把给回的 blind: 引用原样交给审的人，对方只用 read(target=引用) 取稿，看不到书名、章号与工程。退回旧版、捡回放弃的稿：create 的 target 写 candidate:编号@版本，从那一版另开一份。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `action` | `create` \| `list` \| `diff` \| `share` \| `apply` \| `discard` | 是 | 要执行哪个动作。 |
| `target` | string | 否 | create：chapter:N（同号多份时给路径），或 candidate:编号@版本 从那一版另开。list：chapter:N 或 candidate:编号，只看这一章或这一份。其余动作：candidate:编号@版本。 |
| `mode` | `copy` \| `rewrite` \| `new` | 否 | create：copy 从已有正文开始；rewrite 绑定原章、给写手空稿（盲写）；new 写还没有的一章。从候选稿另开时不用给。 |
| `title` | string | 否 | create mode=new：新章标题（进文件名）；细纲已经有了就沿用细纲的文件名。 |
| `volume` | string | 否 | create mode=new：放进哪个分卷，规矩同 write 的 volume；缺省跟上一章。 |
| `from` | string | 否 | diff：与同一份稿的哪一版比，写 candidate:编号@版本 或版本号。不给就与创建时的原稿比。 |
| `showOriginal` | boolean | 否 | diff：盲写稿（rewrite）与原稿比时缺省只报字数与比例；true = 连改动片段与专名一起给，会带出原文，别转给写手。 |
| `ttlMinutes` | integer | 否 | share：几分钟后失效，缺省 120，最长 1440。 |
| `shareId` | string | 否 | share：要提前撤销的分享编号（分享时回执里给的），与 revoke=true 一起给。 |
| `revoke` | boolean | 否 | share：true = 撤销 shareId 那一份分享，不再分享新的。 |
| `status` | `open` \| `applied` \| `discarded` | 否 | list：只看进行中 open、已写回 applied 或已放弃 discarded 的。 |
| `baseHash` | string | 否 | apply：原章的文件指纹（create 的回执里有）；新章写 absent。 |
| `expectedTextHash` | string | 否 | apply：核准的那一版的正文指纹。 |

```sh
novelwarden mcp candidate --action create
```

## `books`（只读）

列出这条连接能访问的全部小说：书名、工程目录、是否已加载，并标出不带 `project` 时默认落到哪本。其余工具都可带 `project`（书名或工程目录）指定读写哪本书。

无参数。

```sh
novelwarden mcp books
```
