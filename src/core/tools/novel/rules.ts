/**
 * 「一类信息只写一处」：给外部 agent 看的单源边界（docs/design/specs/2026-12-02-single-source-design.md 的对象口径版）。
 *
 * `catalog` 总览开头与 MCP 的 `instructions` 共用这一份（mcp → tools 合法，反过来不行，所以放在 tools 层）。
 * 一行一条、不带列表记号，由使用方自己排版。只用对象名说话：不出现元数据目录与路径，「卷」只以「分卷」出现
 * （tests/contract/toolText.test.js 的口径；tests/unit/tools/rules.test.js 守着）。
 */
export const SINGLE_SOURCE_RULES: readonly string[] = [
  '写作规矩、体量、卖点写 config；文风与禁词写 style；本书专属的审核条目（反例、踩坑清单）写 review，只给审核用、写前简报不带；还没排细纲的远期走向与分卷规划写 premise。',
  '跨章不变的人物、设定写 character:名、lore:名（一物一份；底稿不写章号、经历和当前状态，某一章之后的长期改变写进它的「变化」一节、带章号）；叙事线与伏笔的定义写 thread:名（不写进度）。',
  '某一章的计划（梗概、出场人物、时间地点、关键事件、看点）、状态变更、线事件、故事时间只写 plot:N 的对应小节；连续性事实只经 sync 落盘（模型照正文生成，或 markSynced 时用 facts 交陈述加正文原句），write / edit 写不了；细纲不加自定义小节（同步会抹掉）。',
  '人物现状、线进度、时间线由程序从已同步的细纲现算，不另建副本；global 是按章号区间分段的阶段大纲（## 第 a–b 章），只写已经同步的章的主线进展。',
  '正文 chapter:N 是唯一真相：要长期成立的事实写进正文，再 sync。',
];
