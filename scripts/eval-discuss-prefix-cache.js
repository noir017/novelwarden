#!/usr/bin/env node
/**
 * D1 · 讨论页前缀缓存可复现离线对照实验脚本（零外部调用，不改生产消息顺序与模型配置）。
 *
 * 沿用 docs/design/specs/2026-12-27-discuss-prefix-cache-eval.md 的评估口径，
 * 使用固定合成数据重放三类场景：
 *   1. 同主题连续讨论（A1 sample-novel / B1 合成 30 章）
 *   2. 跨角色与设定追问（A2 sample-novel / B2 合成 30 章）
 *   3. 紧预算历史滑窗挤出（B3 合成 30 章，12k 窗口）
 *
 * 输出严格区分：
 *   - 离线估算项：输入量、稳定前缀（消息边界 / 字符级 / 离线缓存估算）
 *   - 待实测留空项：服务商返回的缓存用量、费用、质量评分（离线一律置 null / 留空）
 *
 * 用法：
 *   node scripts/eval-discuss-prefix-cache.js
 *   node scripts/eval-discuss-prefix-cache.js --json
 *   node scripts/eval-discuss-prefix-cache.js --scenario B1,B2,B3
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ROOT, loadBundle } = require('../tests/helpers/load');

const SAMPLE_DIR = path.join(ROOT, 'sample-novel');
const SAMPLE_PLOT4 = '.novelwarden/summaries/004-空匣.md';
const SYNTH_PLOT31 = '.novelwarden/summaries/031-夜会试探.md';

const ARMS = ['baseline', 'naive', 'split'];

const SCENARIO_META = [
  {
    id: 'A1',
    category: 'steady_topic',
    categoryLabel: '同主题',
    label: 'A1 sample-novel 6 轮稳定',
    dataset: 'sample-novel',
    targetPlot: SAMPLE_PLOT4,
    contextWindow: 128000,
    maxOutputTokens: 4096,
    contextDetail: 3,
    turns: [
      {
        ask: '第 4 章开头怎么写更有压迫感？门虚掩、屋里翻乱的细节要多长？',
        reply: '开场可以直接从推开虚掩的门、踩到散落衣物的手感切入，三百字内交代完母亲失踪和空木匣，不要在路上铺垫。',
      },
      {
        ask: '年轻守卫交代脸伤那段，怎么避免写成干巴巴的口述？',
        reply: '让他一边翻衣柜找母亲留下的药包一边说，动作停顿处再吐出蒙面人只问令牌的细节，语气要压着慌。',
      },
      {
        ask: '两人回镇口质问李叔时，李叔先装糊涂再到压低声音的转折怎么控节奏？',
        reply: '前半段用周围路人和日常差事挡住对话，直到林昭亮出令牌，周围突然安静一拍，再让李叔吐出那一句。',
      },
      {
        ask: '这一章字数目标 650 字左右，四个关键事件怎么分配篇幅比较紧？',
        reply: '旧宅发现空匣 200 字，交代脸伤 120 字，镇口试探李叔 180 字，亮牌与赶人收尾 150 字，删掉路途转场。',
      },
      {
        ask: '章末的悬念放在李叔赶走他们之后，用动作还是心理收尾更克制？',
        reply: '用林昭把令牌重新按回袖口、回头看见镇口灯笼晃动的动作收尾，不直接点破心里怕什么。',
      },
      {
        ask: '通篇对白有没有需要避开的现代腔或解释过头的地方？',
        reply: '避开「信息差」「逻辑」这类词，李叔那句七年前的火只说半截，别顺嘴解释组织背景。',
      },
    ],
  },
  {
    id: 'A2',
    category: 'cross_character',
    categoryLabel: '跨角色追问',
    label: 'A2 sample-novel 6 轮动态',
    dataset: 'sample-novel',
    targetPlot: SAMPLE_PLOT4,
    contextWindow: 128000,
    maxOutputTokens: 4096,
    contextDetail: 3,
    turns: [
      {
        ask: '第 4 章开头怎么写更有压迫感？门虚掩、屋里翻乱的细节要多长？',
        reply: '开场直接切入推门与空木匣，三百字内立住紧迫感。',
      },
      {
        ask: '年轻守卫交代脸伤那段，怎么避免写成干巴巴的口述？',
        reply: '把交代拆进翻找旧物和照看门外的动作里，保持克制。',
      },
      {
        ask: '如果这里让林昭想起第 2 章客栈里的沈氏，她那种试探语气和李叔的回避怎么形成对照？',
        reply: '沈氏是笑着抛钩子、不成即抽身；李叔是先装傻再急着赶人，两人反应一松一紧能互相衬托。',
      },
      {
        ask: '这一章字数目标 650 字左右，四个关键事件怎么分配篇幅比较紧？',
        reply: '旧宅 200 字、脸伤 120 字、镇口试探 180 字、亮牌收尾 150 字。',
      },
      {
        ask: '李叔赶人时如果顺带提起镇口查过所，或者让林昭联想到那份名册，会不会透支后面几章？',
        reply: '过所可以作为李叔逐客的借口自然带出，但名册绝不能在对话里明说，只留七年前那场火的钩子。',
      },
      {
        ask: '章末的悬念放在李叔赶走他们之后，用动作还是心理收尾更克制？',
        reply: '用收牌与回望镇口的动作收尾，留给读者自己拼线索。',
      },
    ],
  },
  {
    id: 'B1',
    category: 'steady_topic',
    categoryLabel: '同主题',
    label: 'B1 合成 30 章 6 轮稳定',
    dataset: 'synthetic-30',
    targetPlot: SYNTH_PLOT31,
    contextWindow: 128000,
    maxOutputTokens: 4096,
    contextDetail: 3,
    turns: [
      {
        ask: '第 31 章茶楼密会的开场，顾衡和林清越谁先开口更符合两人当前的戒备关系？',
        reply: '让林清越先用茶盏试探，顾衡少说话、多看窗外街口，先稳住信息不对称。',
      },
      {
        ask: '密会里提到旧档缺页时，怎么把节度使府和盐运司的压力同时压出来？',
        reply: '借一封未拆的移文和楼下巡检司的换班鼓声把两边的盯梢合进同一场戏。',
      },
      {
        ask: '这一章要埋下第 32 章搜仓的引子，但不能提前把账册藏处说死，怎么拿捏？',
        reply: '只给一个装船日期的矛盾，让两人各自记在心里，不点明具体仓号。',
      },
      {
        ask: '中段两人互相试探底牌时，对白怎么保持短句和留白？',
        reply: '每轮问答控制在两句以内，把没说出口的怀疑放进倒茶、搁笔和换座的动作里。',
      },
      {
        ask: '章末楼下传来急促脚步声时，断在推门之前还是半开门更好？',
        reply: '断在门栓刚响、顾衡把字条按进茶渍里的那一拍，紧绷感最足。',
      },
      {
        ask: '整章大约 2500 字，四场小节的节奏怎么排才不拖？',
        reply: '入座试探 600 字、核对缺页 700 字、达成临时互保 700 字、楼下异动收束 500 字。',
      },
    ],
  },
  {
    id: 'B2',
    category: 'cross_character',
    categoryLabel: '跨角色追问',
    label: 'B2 合成 30 章 6 轮动态',
    dataset: 'synthetic-30',
    targetPlot: SYNTH_PLOT31,
    contextWindow: 128000,
    maxOutputTokens: 4096,
    contextDetail: 3,
    turns: [
      {
        ask: '第 31 章茶楼密会的开场，顾衡和林清越谁先开口更符合两人当前的戒备关系？',
        reply: '让林清越先试探，顾衡保持克制，先把各自筹码摆到台面上。',
      },
      {
        ask: '密会里提到旧档缺页时，怎么把节度使府和盐运司的压力同时压出来？',
        reply: '用移文日期和巡检司换班声并置，制造双线夹击感。',
      },
      {
        ask: '如果林清越忽然追问沈先生早年在冷门旧案10里留下的批注，顾衡该怎么接话才不露底？',
        reply: '顾衡只承认见过誊抄件、绝口不提原档下落，把球踢回给林清越试探她的消息来源。',
      },
      {
        ask: '中段两人互相试探底牌时，对白怎么保持短句和留白？',
        reply: '每轮对白压在两句内，用器物和视线停顿承接潜台词。',
      },
      {
        ask: '要不要在收尾前顺带点一句赵铁柱当年经手的冷门旧案11和冷门旧案12，还是留到下一卷？',
        reply: '只借一个旧印记带过冷门旧案11的影子，赵铁柱和冷门旧案12都压到下一卷再正面展开。',
      },
      {
        ask: '章末楼下传来急促脚步声时，断在推门之前还是半开门更好？',
        reply: '断在门栓刚响、毁掉草稿的那一拍。',
      },
    ],
  },
  {
    id: 'B3',
    category: 'tight_budget_window',
    categoryLabel: '紧预算滑窗',
    label: 'B3 合成 30 章 8 轮滑窗挤出',
    dataset: 'synthetic-30',
    targetPlot: SYNTH_PLOT31,
    contextWindow: 12000,
    maxOutputTokens: 2048,
    contextDetail: 3,
    turns: Array.from({ length: 8 }, (_, idx) => {
      const n = idx + 1;
      const detailBlock = `第 ${n} 轮细化讨论重点：核对茶楼二层雅间的视线死角、窗外码头的货船灯号、顾衡与林清越各自掌握的旧档页码差异、以及楼下巡检司换班时留出的半刻钟空当。`.repeat(5);
      const replyBlock = `第 ${n} 轮建议方案：保持顾衡先守后攻的节奏，把旧档缺页、移文日期与码头灯号分三拍抛出，每拍只交代一个可核对的物证，不替读者总结动机，同时控制对白短促，避免提前写到第 32 章搜仓结果。`.repeat(8);
      return {
        ask: `第 ${n} 轮追问：${detailBlock}`,
        reply: replyBlock,
      };
    }),
  },
];

let cachedRuntime = null;
function loadRuntime() {
  if (cachedRuntime) return cachedRuntime;
  cachedRuntime = loadBundle({
    builder: './src/core/context/builder.ts',
    tokenizer: './src/core/context/tokenizer.ts',
    prompts: './src/core/context/prompts.ts',
    dialog: './src/core/context/layers/dialog.ts',
    openai: './src/core/llm/openaiProvider.ts',
    anthropic: './src/core/llm/anthropicProvider.ts',
    project: './src/core/model/project.ts',
    timeline: './src/core/model/timelineFile.ts',
  });
  return cachedRuntime;
}

function sha16(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

/**
 * 构造固定合成 30 章中长篇《云州记事》（不含任何真实书稿或私有信息）。
 * 返回临时目录路径，调用方负责在 finally 中清理。
 */
function createSyntheticBook30() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-discuss-cache-eval-'));

  const chaptersMeta = [];
  for (let i = 1; i <= 30; i++) {
    const no = String(i).padStart(3, '0');
    const title = `云州风声${no}`;
    const chRel = `chapters/${no}-${title}.md`;
    const body = [
      `# 第${i}章 ${title}`,
      '',
      `云州秋雨连绵，顾衡在码头旧栈清点第 ${i} 批盐引账目，发现封条与节度使府的移文日期差了三日。`,
      `林清越在廊下翻看誊抄件，指出其中两处墨色偏新，似是近月补录，二人决定暂不惊动巡检司。`,
    ].join('\n');
    writeFile(dir, chRel, body);
    const hash = sha16(body);
    chaptersMeta.push({
      file: chRel,
      order: i,
      title,
      wordCount: body.length,
      contentHash: hash,
    });

    const cast = i <= 2
      ? '顾衡、沈先生、赵铁柱'
      : i >= 26
        ? '顾衡、林清越、周掌柜'
        : '顾衡、林清越';
    const loreLines = i >= 27
      ? [
          `- 盐运旧档：第 ${i} 章核对出缺页`,
          `- 巡检司腰牌：第 ${i} 章出现换班核验`,
          `- 码头暗灯：第 ${i} 章约定联络方式`,
          `- 霜降移文：第 ${i} 章比对印泥差异`,
        ].join('\n')
      : '- 盐运旧档：常规核验';

    const summary = [
      '---',
      `no: ${i}`,
      `title: ${title}`,
      'targetWords: 2500',
      `sourceHash: ${hash}`,
      'generatedBy: synthetic-eval',
      '---',
      '',
      `# 第${i}章 ${title}`,
      '',
      '## 梗概',
      '',
      `第 ${i} 章围绕云州码头与旧档核验推进，顾衡与林清越逐步收拢盐引缺页线索。`,
      '',
      '## 出场人物',
      '',
      cast,
      '',
      '## 时间地点',
      '',
      `景宁三年秋第 ${i} 日，云州码头与盐运司外院。`,
      '',
      '## 关键事件',
      '',
      `- 顾衡核验第 ${i} 批盐引封条并记下日期差。`,
      `- 林清越比对抄本墨色，确认有人提前动过账页。`,
      '',
      '## 看点',
      '',
      '- 账目细节逐步咬合，外部盯梢压力升高。',
      '',
      '## 状态变更',
      '',
      `- 顾衡：掌握第 ${i} 章核验记录`,
      `- 林清越：继续追踪移文来源`,
      '',
      '## 设定',
      '',
      loreLines,
      '',
      '## 连续性事实',
      '',
      `- 第 ${i} 批封条与移文相差三日。`,
    ].join('\n');
    writeFile(dir, `.novelwarden/summaries/${no}-${title}.md`, summary);
  }

  writeFile(
    dir,
    '.novelwarden/project.json',
    JSON.stringify(
      {
        version: 1,
        title: '云州记事',
        author: '合成测试',
        chapters: chaptersMeta,
        globalSummaryThrough: 25,
      },
      null,
      2
    )
  );

  writeFile(
    dir,
    '.novelwarden/config.md',
    [
      '# 全书配置',
      '',
      '- 题材：古风悬疑权谋',
      '- 视角：第三人称限知（顾衡为主）',
      '- 篇幅：60 章 × 2500 字',
      '- 基调：克制、重物证与对话留白',
    ].join('\n')
  );

  writeFile(
    dir,
    '.novelwarden/premise.md',
    [
      '# 故事架构',
      '',
      '景宁三年秋，云州盐运旧档接连缺页。账房幕僚顾衡与查案女官林清越各怀心思，在节度使府与盐运司夹缝中追查十年前一桩沉船旧案。',
      '前二十五章完成入局与初证收拢，第二十六至三十章将线索收束至码头仓单，第三十一章起进入茶楼夜会与反制阶段。',
    ].join('\n')
  );

  const globalSeg1 = '第 1–15 章：顾衡奉调入云州核查盐引，结识林清越，两人从码头失单与旧船册入手，确认缺页并非鼠患而是人为抽换，并先后试探节度使府与巡检司口风。'.repeat(6);
  const globalSeg2 = '第 16–25 章：沉船旧档的誊抄本在旧书肆现身，线索指向盐运司内鬼与节度使府暗线。顾衡借盘库拖住巡检司，林清越暗中核实旧年印泥与船工名录。'.repeat(6);
  writeFile(
    dir,
    '.novelwarden/summaries/global.md',
    [
      '# 全文大纲',
      '',
      '## 第 1–15 章',
      '',
      globalSeg1,
      '',
      '## 第 16–25 章',
      '',
      globalSeg2,
    ].join('\n')
  );

  // 第 31 章计划细纲（未写正文）
  writeFile(
    dir,
    SYNTH_PLOT31,
    [
      '---',
      'no: 31',
      'title: 夜会试探',
      'targetWords: 2500',
      'generatedBy: synthetic-eval',
      '---',
      '',
      '# 第31章 夜会试探',
      '',
      '## 梗概',
      '',
      '顾衡与林清越在云州临江茶楼夜会，核对旧档缺页与移文日期差，临时结成互保之约，门外忽闻巡检司脚步声。',
      '',
      '## 出场人物',
      '',
      '顾衡、林清越、周掌柜',
      '',
      '## 时间地点',
      '',
      '景宁三年秋第 31 日夜，临江茶楼二层雅间。',
      '',
      '## 关键事件',
      '',
      '- 二人各自亮出半份物证，确认节度使府与盐运司都在盯梢。',
      '- 周掌柜送茶时暗递楼下巡检司换班消息。',
      '- 顾衡与林清越约定明夜查仓分工，不把账册藏处落到纸面。',
      '- 门栓轻响，顾衡当机立断将草稿按入茶渍。',
      '',
      '## 看点',
      '',
      '- 两人表面互保、内里留手，对白短促克制。',
      '',
      '## 设定',
      '',
      '- 云州茶楼：二层雅间临街，便于观察巡检司换班',
      '- 节度使移文：比对印泥与落款日期的核心物证',
      '- 互保暗约：双方不留书面把柄的口头约定',
    ].join('\n')
  );

  // 8 张角色卡：顾衡（主角）、林清越、周掌柜（ch31/近期），其余 5 人（含沈先生、赵铁柱）为早期或旁支，不进 ch31 静态窗口
  const characters = [
    { name: '顾衡', tags: ['主角'], first: 1, last: 30, desc: '云州盐运账房幕僚，心思缜密，遇事重物证，言辞克制。' },
    { name: '林清越', tags: ['主要配角'], first: 2, last: 30, desc: '查案女官，善以轻缓问句逼出破绽，不轻易亮底牌。' },
    { name: '周掌柜', tags: ['配角'], first: 26, last: 30, desc: '临江茶楼东家，消息灵通，只认银钱与旧情。' },
    { name: '沈先生', tags: ['旧案关联'], first: 1, last: 2, desc: '十年前在盐运司任文书，留下多处隐晦批注后辞官归乡，极少露面。' },
    { name: '赵铁柱', tags: ['旧案关联'], first: 1, last: 2, desc: '老船头，曾押运十年前失事盐船，如今在北岸修船坞隐居。' },
    { name: '陆参军', tags: ['官府'], first: 6, last: 10, desc: '节度使府文职参军，负责移文签发与印信保管。' },
    { name: '韩巡检', tags: ['官府'], first: 8, last: 14, desc: '码头巡检司头目，夜间带队巡查货栈。' },
    { name: '苏掌柜', tags: ['商贾'], first: 11, last: 15, desc: '旧书肆老板，曾转手沉船旧档誊抄本。' },
  ];
  for (const c of characters) {
    writeFile(
      dir,
      `.novelwarden/characters/${c.name}.md`,
      [
        '---',
        `name: ${c.name}`,
        `tags: [${c.tags.join(', ')}]`,
        `firstAppear: ${c.first}`,
        `lastSeen: ${c.last}`,
        '---',
        '',
        `# ${c.name}`,
        '',
        '## 身份',
        '',
        c.desc,
        '',
        '## 性格与习惯',
        '',
        `${c.name}说话惜字如金，习惯先核对时间与票据，不轻信口头承诺。`,
      ].join('\n')
    );
  }

  // 16 条设定：2 常驻 + 3 R0（ch31 细纲点名）+ 4 R2（近章出现）+ 7 休眠 R1（冷门旧案08..14）
  const loreList = [
    { title: '云州府制', always: true, keywords: ['云州府制'], brief: '云州军政分管，节度使府掌兵，盐运司掌财赋', body: '云州虽归节度使节制，但盐税直解户部，两衙门素来互相掣肘。'.repeat(6) },
    { title: '景宁盐引', always: true, keywords: ['景宁盐引', '盐引'], brief: '官盐转运凭证，须盖盐运司与巡检司双印', body: '盐引分正副两联，正联随船，副联留档，缺一则以私盐论处。'.repeat(6) },
    { title: '云州茶楼', always: false, keywords: ['云州茶楼', '临江茶楼'], brief: '临江码头旁的二层茶楼，可俯瞰巡检司哨卡', body: '二层东雅间正对码头石阶，常被商贾与差役用作暗中传话之地。'.repeat(5) },
    { title: '节度使移文', always: false, keywords: ['节度使移文'], brief: '节度使府签发的调拨与核查公文', body: '正规移文须用朱砂官印并记明签发时辰，补印往往颜色发暗。'.repeat(5) },
    { title: '互保暗约', always: false, keywords: ['互保暗约'], brief: '查案双方不落纸面的口头互保默契', body: '不立字据、只约暗号，一旦一方被扣，另一方须按约定毁去抄件。'.repeat(5) },
    { title: '盐运旧档', always: false, keywords: ['盐运旧档'], brief: '近十年盐引副联与船期总册', body: '旧档分库封存，按年号编目，抽换一页便会露出装订线色差。'.repeat(4) },
    { title: '巡检司腰牌', always: false, keywords: ['巡检司腰牌'], brief: '夜巡差役出入码头的铜牌', body: '每旬换一次暗记，非当值不得持牌进栈。'.repeat(4) },
    { title: '码头暗灯', always: false, keywords: ['码头暗灯'], brief: '夜泊货船用的双盏绿纱灯号', body: '一盏常明表示待检，两盏齐亮表示巡检司刚换班。'.repeat(4) },
    { title: '霜降移文', always: false, keywords: ['霜降移文'], brief: '霜降前后集中下发的催运文书', body: '因封河在即，霜降前后移文最密，最易夹带假单。'.repeat(4) },
    ...Array.from({ length: 7 }, (_, i) => {
      const code = String(i + 8).padStart(2, '0');
      const title = `冷门旧案${code}`;
      return {
        title,
        always: false,
        keywords: [title],
        brief: `景宁元年编档的旁支旧案卷宗编号 ${code}`,
        body: `${title}记载了十年前云州外河一桩补税纠纷，卷末留有旧印与证人画押，平日封存不出，仅在追查特定人证时才会调阅。`.repeat(5),
      };
    }),
  ];

  for (const l of loreList) {
    writeFile(
      dir,
      `.novelwarden/lore/${l.title}.md`,
      [
        '---',
        `title: ${l.title}`,
        `keywords: [${l.keywords.join(', ')}]`,
        ...(l.always ? ['alwaysInclude: true'] : []),
        `brief: ${l.brief}`,
        '---',
        '',
        `# ${l.title}`,
        '',
        '## 概要',
        '',
        l.body,
      ].join('\n')
    );
  }

  writeFile(
    dir,
    '.novelwarden/threads.md',
    [
      '# 叙事线',
      '',
      '## 主线：云州盐引缺页案',
      '- 状态：进行中',
      '- 起始：第 1 章',
      '- 说明：追查盐运旧档缺页与十年前沉船旧案的关联。',
    ].join('\n')
  );

  writeFile(
    dir,
    '.novelwarden/timeline.md',
    [
      '# 故事时间',
      '',
      '- 历法：景宁年号',
      '- 第 30 章：景宁三年秋第 30 日',
    ].join('\n')
  );

  return dir;
}

function makeConfig(scenario) {
  return {
    providers: [
      { id: 'openai', kind: 'openai', baseUrl: 'https://api.openai.com/v1', models: [{ name: 'eval-model' }] },
    ],
    model: 'openai/eval-model',
    active: {
      ref: 'openai/eval-model',
      profile: { id: 'openai', kind: 'openai', baseUrl: 'https://api.openai.com/v1', models: [{ name: 'eval-model' }] },
      model: { name: 'eval-model' },
    },
    contextWindow: scenario.contextWindow,
    maxOutputTokens: scenario.maxOutputTokens,
    contextDetail: scenario.contextDetail,
    temperature: 0.8,
    chaptersDir: 'chapters',
    draftsDir: 'drafts',
    summaryBatchSize: 15,
    requestTimeoutMs: 300000,
  };
}

function byNoAsc(a, b) {
  const noOf = (item) => {
    const m = /:(\d+)$/.exec(item.id);
    return m ? Number(m[1]) : 0;
  };
  return noOf(a) - noOf(b);
}

/**
 * 按与 src/core/context/builder.ts 相同的分节规则把给定上下文条目渲染为段落数组。
 * 保持生产 builder.ts 不变，仅在离线对照中按相同顺序拼装子集。
 */
function renderContextSections(items, storyTimeLabel) {
  const pick = (kind) => items.filter((i) => i.kind === kind);
  const join = (list) => list.map((i) => i.text.trim()).join('\n\n');
  const sections = [];
  const section = (heading, list) => {
    if (list.length > 0) sections.push(`${heading}\n\n${join(list)}`);
  };

  section('# 文风指南（务必贴合）', pick('style'));
  section('# 全局要求（每一章都要遵守）', pick('guidance'));
  section('# 故事架构', pick('setting'));
  section('# 全文大纲（只含本章之前已完结的阶段）', pick('globalSummary').slice().sort(byNoAsc));
  section('# 前情梗概（更早的章，一章一行，没进全文大纲的部分）', pick('recap'));
  section('# 相关角色设定', pick('character'));

  const loreItems = pick('lore');
  const loreLines = loreItems.filter((i) => i.text.trimStart().startsWith('- '));
  const loreFull = loreItems.filter((i) => !loreLines.includes(i));
  if (loreItems.length > 0) {
    const parts = [
      join(loreFull),
      loreLines.length > 0
        ? `其余相关设定（只列一句话；提到它们时沿用这些名字）：\n${loreLines.map((i) => i.text.trim()).join('\n')}`
        : '',
    ].filter(Boolean);
    sections.push(`# 相关世界观设定\n\n${parts.join('\n\n')}`);
  }

  section('# 前几章细纲（前情，不要在本章重演；标「计划」的还没定稿，不一定是正文写成的样子）', pick('plotSummary'));
  section(
    '# 定稿原文片段（前情以这些原文为准；细纲、人物处境与它有出入时信原文）',
    pick('evidence').slice().sort(byNoAsc)
  );

  const storyTime = pick('thread').filter((i) => i.label === storyTimeLabel);
  if (storyTime.length > 0) {
    sections.push(`# 故事时间（日期由前文推算，照着接，不要和前面打架）\n\n${storyTime.map((i) => i.text.trim()).join('\n')}`);
  }
  const threadLines = pick('thread').filter((i) => i.label !== storyTimeLabel);
  if (threadLines.length > 0) {
    sections.push(
      `# 进行中的叙事线（只作提醒：以本章细纲为准，细纲没写到的线不要硬塞；没到回收章的伏笔不许提前揭开）\n\n${threadLines.map((i) => i.text.trim()).join('\n')}`
    );
  }

  const fullText = pick('manuscriptFull').slice().sort(byNoAsc);
  section('# 前文正文', fullText);
  const prevTail = pick('prevTail')[0];
  if (prevTail) {
    sections.push(`# 上一章结尾原文\n\n${prevTail.text}`);
  }
  section('# 细纲', pick('plot'));
  section('# 后续章节预告（仅供了解后续剧情发力点，绝对不要在本章提前写出这些内容）', pick('boundary'));
  section('# 本章已写正文（末尾，你要从这里接着写）', pick('chapterSoFar'));
  section('# 我引用的内容（请针对这些内容作答）', pick('attachment'));
  return sections;
}

function buildAskTail(live, request, runtime) {
  const askText = live.find((i) => i.kind === 'ask')?.text ?? request.ask;
  const reqParts = [
    `# 我的想法 / 问题\n\n${askText.trim() || '（没有额外要求，按上面的设定与契约来。）'}`,
  ];
  if (request.extraInstruction?.trim()) {
    reqParts.push(`额外要求：${request.extraInstruction.trim()}`);
  }
  const outputContract = runtime.prompts.buildOutputContract(request.mode, {});
  return [reqParts.join('\n\n'), outputContract];
}

/**
 * 基于同一次 buildContext() 的输出构造三组离线对照消息：
 *   - baseline: 生产 buildContext().messages 原样
 *   - naive: 全部上下文块前置至 system，history 居中，末条 user 仅留 ask + outputContract
 *   - split: 目标级静态上下文前置至 system，本轮 ask 动态触发的角色/设定与 @ 引用留在末条 user
 */
function buildComparisonArms(built, request, staticOrderMap, runtime) {
  const live = built.items.filter((i) => (i.status === 'included' || i.status === 'degraded') && i.text.trim());
  const storyTimeLabel = runtime.timeline.STORY_TIME_LABEL;
  const systemText = live.find((i) => i.kind === 'system')?.text ?? '';
  const historyById = new Map((request.history ?? []).map((t) => [`history:${t.id}`, t]));
  const historyMsgs = live
    .filter((i) => i.kind === 'history')
    .map((item) => {
      const turn = historyById.get(item.id);
      return turn ? { role: turn.role, content: item.text } : null;
    })
    .filter(Boolean);

  const contextItems = live.filter((i) => i.kind !== 'system' && i.kind !== 'history' && i.kind !== 'ask');
  const dynamicItems = contextItems.filter(
    (i) => i.kind === 'attachment' || ((i.kind === 'character' || i.kind === 'lore') && !staticOrderMap.has(i.id))
  );
  const dynamicIds = new Set(dynamicItems.map((i) => i.id));
  const staticItems = contextItems
    .filter((i) => !dynamicIds.has(i.id))
    .slice()
    .sort((a, b) => (staticOrderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (staticOrderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER));

  const tailSections = buildAskTail(live, request, runtime);

  const naiveSections = renderContextSections(contextItems, storyTimeLabel);
  const naiveMessages = [
    { role: 'system', content: [systemText, ...naiveSections].filter(Boolean).join('\n\n---\n\n') },
    ...historyMsgs,
    { role: 'user', content: tailSections.join('\n\n---\n\n') },
  ];

  const splitStaticSections = renderContextSections(staticItems, storyTimeLabel);
  const splitDynamicSections = renderContextSections(dynamicItems, storyTimeLabel);
  const splitMessages = [
    { role: 'system', content: [systemText, ...splitStaticSections].filter(Boolean).join('\n\n---\n\n') },
    ...historyMsgs,
    { role: 'user', content: [...splitDynamicSections, ...tailSections].join('\n\n---\n\n') },
  ];

  return {
    arms: {
      baseline: built.messages,
      naive: naiveMessages,
      split: splitMessages,
    },
    meta: {
      contextItemIds: contextItems.map((i) => i.id),
      staticItemIds: staticItems.map((i) => i.id),
      dynamicItemIds: dynamicItems.map((i) => i.id),
      historyCount: historyMsgs.length,
      droppedHistoryCount: built.items.filter((i) => i.kind === 'history' && i.status === 'dropped').length,
    },
  };
}

/**
 * 核对三组比较臂的输入内容一致性：
 *   1. baseline 严格等于生产 buildContext().messages；
 *   2. 各组 history 消息顺序与文本完全一致；
 *   3. 每条已装入/降级的 ContextItem 文本与输出契约在三组中全部原样出现、无遗漏无篡改；
 *   4. split 的静态集与动态集互斥且并集等于完整上下文条目集。
 */
function verifyArmParity(built, request, armPack, runtime) {
  const errors = [];
  const live = built.items.filter((i) => (i.status === 'included' || i.status === 'degraded') && i.text.trim());
  const outputContract = runtime.prompts.buildOutputContract(request.mode, {});
  const expectedHistory = live
    .filter((i) => i.kind === 'history')
    .map((item) => {
      const turn = (request.history ?? []).find((t) => `history:${t.id}` === item.id);
      return turn ? { role: turn.role, content: item.text } : null;
    })
    .filter(Boolean);

  if (JSON.stringify(armPack.arms.baseline) !== JSON.stringify(built.messages)) {
    errors.push('baseline 消息与生产 buildContext().messages 不一致');
  }

  const staticSet = new Set(armPack.meta.staticItemIds);
  const dynamicSet = new Set(armPack.meta.dynamicItemIds);
  for (const id of dynamicSet) {
    if (staticSet.has(id)) errors.push(`split 静态集与动态集存在交集：${id}`);
  }
  if (staticSet.size + dynamicSet.size !== armPack.meta.contextItemIds.length) {
    errors.push('split 静态集与动态集并集大小与上下文条目总数不一致');
  }

  for (const armName of ARMS) {
    const msgs = armPack.arms[armName];
    const joined = msgs.map((m) => m.content).join('\n');
    const armHistory = msgs.slice(1, -1);
    if (JSON.stringify(armHistory) !== JSON.stringify(expectedHistory)) {
      errors.push(`${armName} 的 history 消息序列与生产输出不一致`);
    }
    for (const item of live) {
      if (item.kind === 'history') continue;
      const needle = item.text.trim();
      if (needle && !joined.includes(needle)) {
        errors.push(`${armName} 缺失条目文本：${item.id}`);
      }
    }
    if (!joined.includes(outputContract)) {
      errors.push(`${armName} 缺失输出契约文本`);
    }
  }

  return { ok: errors.length === 0, errors };
}

function serializeResponsesSegments(messages, runtime) {
  const { instructions, input } = runtime.openai.toResponsesInput(messages);
  const segs = [];
  if (instructions) segs.push({ role: 'system', content: instructions });
  for (const item of input) {
    segs.push({ role: item.role, content: String(item.content ?? '') });
  }
  return segs;
}

function serializeAnthropicSegments(messages, runtime) {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const msgs = runtime.anthropic.toAnthropicMessages(messages);
  const segs = [];
  if (system) segs.push({ role: 'system', content: system });
  for (const m of msgs) {
    segs.push({ role: m.role, content: String(m.content ?? '') });
  }
  return segs;
}

function segmentsToText(segs) {
  return segs.map((s) => `${s.role}\n${s.content}`).join('\n\n');
}

function computePrefixMetrics(prevSegs, currSegs, estimateTokens) {
  const totalTokens = currSegs.reduce((sum, s) => sum + estimateTokens(s.content), 0);
  if (!prevSegs) {
    return {
      inputTokensEst: totalTokens,
      msgBoundaryStablePrefixTokens: 0,
      charLevelStablePrefixTokens: 0,
      openaiOfflineCacheEstTokens: 0,
      anthropicOfflineUpperBoundTokens: 0,
    };
  }

  let msgLcpTokens = 0;
  const minLen = Math.min(prevSegs.length, currSegs.length);
  for (let i = 0; i < minLen; i++) {
    if (prevSegs[i].role === currSegs[i].role && prevSegs[i].content === currSegs[i].content) {
      msgLcpTokens += estimateTokens(currSegs[i].content);
    } else {
      break;
    }
  }

  const prevText = segmentsToText(prevSegs);
  const currText = segmentsToText(currSegs);
  const maxChar = Math.min(prevText.length, currText.length);
  let lcpChars = 0;
  while (lcpChars < maxChar && prevText.charCodeAt(lcpChars) === currText.charCodeAt(lcpChars)) {
    lcpChars++;
  }
  const charLcpTokens = lcpChars > 0 ? estimateTokens(currText.slice(0, lcpChars)) : 0;
  const openaiOfflineCacheEstTokens = charLcpTokens >= 1024 ? Math.floor(charLcpTokens / 128) * 128 : 0;
  const anthropicOfflineUpperBoundTokens = msgLcpTokens >= 1024 ? msgLcpTokens : 0;

  return {
    inputTokensEst: totalTokens,
    msgBoundaryStablePrefixTokens: msgLcpTokens,
    charLevelStablePrefixTokens: charLcpTokens,
    openaiOfflineCacheEstTokens,
    anthropicOfflineUpperBoundTokens,
  };
}

function emptyOnlineSlots() {
  return {
    providerUsage: {
      inputTokens: null,
      cachedInputTokens: null,
      cacheCreationInputTokens: null,
      outputTokens: null,
    },
    cost: {
      currency: null,
      totalCost: null,
      inputCost: null,
      cachedInputCost: null,
      outputCost: null,
    },
    quality: {
      constraintAdherence: null,
      characterVoiceConsistency: null,
      noUnsolicitedDraft: null,
      overallScore: null,
      blindJudgeNotes: null,
    },
  };
}

async function runScenario(scenario, project, runtime) {
  const config = makeConfig(scenario);
  const target = { kind: 'manuscript', plotRelPath: scenario.targetPlot };

  // 先以空 ask / 空 history 跑一次基准，精准识别目标级静态条目集合（不依赖粗糙 note 字符串启发式）
  const staticProbe = await runtime.builder.buildContext(
    project,
    { mode: 'discuss', target, ask: '', history: [] },
    config
  );
  const staticOrderMap = new Map(
    staticProbe.items
      .filter((i) => (i.status === 'included' || i.status === 'degraded') && i.text.trim())
      .map((i, idx) => [i.id, idx])
  );

  const history = [];
  const prevSegsByArm = { baseline: null, naive: null, split: null };
  const armAgg = {};
  for (const arm of ARMS) {
    armAgg[arm] = {
      arm,
      totalInputTokensEst: 0,
      reusableInputTokensEst: 0,
      msgBoundaryStablePrefixTokens: 0,
      charLevelStablePrefixTokens: 0,
      openaiOfflineCacheEstTokens: 0,
      anthropicOfflineUpperBoundTokens: 0,
      anthropicCurrentCacheEstTokens: 0,
      turns: [],
      ...emptyOnlineSlots(),
    };
  }

  let parityOk = true;
  const parityErrors = [];
  let maxDroppedHistoryTurns = 0;
  let totalDynamicTriggerTurns = 0;

  for (let i = 0; i < scenario.turns.length; i++) {
    const t = scenario.turns[i];
    const request = {
      mode: 'discuss',
      target,
      ask: t.ask,
      history: history.slice(),
    };
    const built = await runtime.builder.buildContext(project, request, config);
    const armPack = buildComparisonArms(built, request, staticOrderMap, runtime);
    const parity = verifyArmParity(built, request, armPack, runtime);
    if (!parity.ok) {
      parityOk = false;
      for (const e of parity.errors) parityErrors.push(`T${i + 1}: ${e}`);
    }
    if (armPack.meta.droppedHistoryCount > maxDroppedHistoryTurns) {
      maxDroppedHistoryTurns = armPack.meta.droppedHistoryCount;
    }
    if (armPack.meta.dynamicItemIds.length > 0) {
      totalDynamicTriggerTurns++;
    }

    for (const arm of ARMS) {
      const msgs = armPack.arms[arm];
      const respSegs = serializeResponsesSegments(msgs, runtime);
      // 同时确认 Anthropic 消息规整链路可正常序列化（零报错）
      serializeAnthropicSegments(msgs, runtime);
      const m = computePrefixMetrics(prevSegsByArm[arm], respSegs, runtime.tokenizer.estimateTokens);
      prevSegsByArm[arm] = respSegs;

      const agg = armAgg[arm];
      agg.totalInputTokensEst += m.inputTokensEst;
      if (i > 0) {
        agg.reusableInputTokensEst += m.inputTokensEst;
        agg.msgBoundaryStablePrefixTokens += m.msgBoundaryStablePrefixTokens;
        agg.charLevelStablePrefixTokens += m.charLevelStablePrefixTokens;
        agg.openaiOfflineCacheEstTokens += m.openaiOfflineCacheEstTokens;
        agg.anthropicOfflineUpperBoundTokens += m.anthropicOfflineUpperBoundTokens;
      }
      agg.turns.push({
        turn: i + 1,
        historyTurnsIncluded: armPack.meta.historyCount,
        historyTurnsDropped: armPack.meta.droppedHistoryCount,
        dynamicItems: armPack.meta.dynamicItemIds,
        ...m,
        ...emptyOnlineSlots(),
      });
    }

    history.push(
      { id: `u${i + 1}`, role: 'user', content: t.ask },
      { id: `a${i + 1}`, role: 'assistant', content: t.reply }
    );
  }

  for (const arm of ARMS) {
    const agg = armAgg[arm];
    const denom = agg.reusableInputTokensEst || 1;
    agg.msgBoundaryStablePrefixRatio = Number(((agg.msgBoundaryStablePrefixTokens / denom) * 100).toFixed(1));
    agg.charLevelStablePrefixRatio = Number(((agg.charLevelStablePrefixTokens / denom) * 100).toFixed(1));
    agg.openaiOfflineCacheEstRatio = Number(((agg.openaiOfflineCacheEstTokens / denom) * 100).toFixed(1));
    agg.anthropicOfflineUpperBoundRatio = Number(((agg.anthropicOfflineUpperBoundTokens / denom) * 100).toFixed(1));
  }

  return {
    id: scenario.id,
    category: scenario.category,
    categoryLabel: scenario.categoryLabel,
    label: scenario.label,
    dataset: scenario.dataset,
    turnCount: scenario.turns.length,
    contextWindow: scenario.contextWindow,
    maxOutputTokens: scenario.maxOutputTokens,
    contextDetail: scenario.contextDetail,
    parityOk,
    parityErrors,
    maxDroppedHistoryTurns,
    totalDynamicTriggerTurns,
    arms: ARMS.map((a) => armAgg[a]),
  };
}

/**
 * 运行全部或指定场景的离线对照实验。
 * 保证：不改 sample-novel/、自动清理合成临时目录、外部网络调用为零。
 */
async function runDiscussPrefixCacheEval(options = {}) {
  const runtime = loadRuntime();
  const wanted = options.scenarios && options.scenarios.length > 0
    ? new Set(options.scenarios.map((s) => s.toUpperCase()))
    : null;
  const list = wanted ? SCENARIO_META.filter((s) => wanted.has(s.id)) : SCENARIO_META;
  if (list.length === 0) {
    throw new Error(`未匹配到任何场景：${[...wanted].join(', ')}`);
  }

  const needSample = list.some((s) => s.dataset === 'sample-novel');
  const needSynth = list.some((s) => s.dataset === 'synthetic-30');
  const synthDir = needSynth ? createSyntheticBook30() : null;

  let externalCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    externalCalls++;
    throw new Error(`离线实验禁止任何外部网络调用：${String(args[0] ?? '')}`);
  };

  try {
    const sampleProject = needSample ? runtime.project.NovelProject.open(SAMPLE_DIR) : null;
    const synthProject = needSynth ? runtime.project.NovelProject.open(synthDir) : null;
    const scenarios = [];
    for (const sc of list) {
      const proj = sc.dataset === 'sample-novel' ? sampleProject : synthProject;
      scenarios.push(await runScenario(sc, proj, runtime));
    }

    const allParityOk = scenarios.every((s) => s.parityOk);
    if (!allParityOk) {
      const detail = scenarios.flatMap((s) => s.parityErrors.map((e) => `[${s.id}] ${e}`)).join('\n');
      throw new Error(`比较组输入内容一致性校验失败：\n${detail}`);
    }

    return {
      mode: 'offline',
      productionMessageOrderUnchanged: true,
      productionModelConfigUnchanged: true,
      externalCalls,
      allParityOk,
      referenceEvidence: 'docs/design/specs/2026-12-27-discuss-prefix-cache-eval.md',
      scenarios,
    };
  } finally {
    globalThis.fetch = origFetch;
    if (synthDir) {
      fs.rmSync(synthDir, { recursive: true, force: true });
    }
  }
}

function fmtNum(n) {
  return typeof n === 'number' ? n.toLocaleString('en-US') : '';
}

function renderMarkdownReport(result) {
  const lines = [
    '# 讨论页前缀缓存离线对照结果（未知项留空）',
    '',
    `- 基准证据：\`${result.referenceEvidence}\``,
    `- 生产边界：消息顺序未改（\`${result.productionMessageOrderUnchanged}\`）、模型配置未改（\`${result.productionModelConfigUnchanged}\`）、外部调用次数 \`${result.externalCalls}\`、输入内容一致性校验 \`${result.allParityOk ? 'PASS' : 'FAIL'}\``,
    '',
    '| 场景 | 类型 | 方案 | 输入量（全程 / T2–TN 估算 tok） | 稳定前缀（消息边界 / 字符级 / OpenAI 离线估算） | 服务商返回缓存用量 | 费用 | 质量评分 |',
    '|---|---|---|---:|---:|---|---|---|',
  ];

  for (const sc of result.scenarios) {
    for (const a of sc.arms) {
      const inputCol = `${fmtNum(a.totalInputTokensEst)} / ${fmtNum(a.reusableInputTokensEst)}`;
      const prefixCol = `${fmtNum(a.msgBoundaryStablePrefixTokens)} (${a.msgBoundaryStablePrefixRatio}%) / ${fmtNum(a.charLevelStablePrefixTokens)} (${a.charLevelStablePrefixRatio}%) / ${fmtNum(a.openaiOfflineCacheEstTokens)} (${a.openaiOfflineCacheEstRatio}%)`;
      // 服务商返回缓存用量、费用、质量评分在离线实验中未知，严格留空
      lines.push(`| ${sc.label} | ${sc.categoryLabel} | \`${a.arm}\` | ${inputCol} | ${prefixCol} |  |  |  |`);
    }
  }

  lines.push(
    '',
    '注：服务商返回缓存用量、费用、质量评分三列仅在授权后的真实模型 A/B 实测中填写，离线估算不得换算为实际费用或命中率。'
  );
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const out = { json: false, scenarios: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      out.json = true;
    } else if (arg === '--scenario' && argv[i + 1]) {
      out.scenarios.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    }
  }
  return out;
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  runDiscussPrefixCacheEval(opts)
    .then((result) => {
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${renderMarkdownReport(result)}\n`);
      }
    })
    .catch((err) => {
      process.stderr.write(`${err && err.stack ? err.stack : String(err)}\n`);
      process.exitCode = 1;
    });
}

module.exports = {
  ARMS,
  SCENARIO_META,
  createSyntheticBook30,
  runDiscussPrefixCacheEval,
  renderMarkdownReport,
};
