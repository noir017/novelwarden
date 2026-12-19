/**
 * 程序按格式直接拆（2026-12-19 起，features/formatParse.ts 与同步各步的 `parse`）：照提示词格式写的拆成转写合同那份 JSON，
 * 拆不准交回 undefined（交给转写模型）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 条目行 | 去行首「- 」与编号、去加粗、「无」不要；有一行不是条目交回 undefined |
 * | 细纲八节 | 列表节拆成数组、出场人物拆姓名与称呼、设定拆名字分类说明；少一节、一行几个人交回 undefined |
 * | 叙事线认事件 | 类型〈伏笔〉｜线名：说明。证据：「原句」三节都拆；证据里套「」照收；没照格式交回 undefined |
 * | 归并 | 「新 → 已有：理由」一行一条；有小标题、拆不开交回 undefined |
 * | 故事时间 | 九项、章内往后跳的子行、日子带节日与第几天、季节；少一项、天数不是数交回 undefined |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

const { f: F, s: S, th: TH, st: ST } = loadBundle({
  f: './src/core/features/formatParse.ts',
  s: './src/core/features/summarize.ts',
  th: './src/core/features/threads.ts',
  st: './src/core/features/storyTime.ts',
});

describe('features/formatParse.ts', () => {
  test('条目行：去行首与编号、去加粗、「无」不要；有一行不是条目交回 undefined', () => {
    assert.deepEqual(F.itemsOf('- 甲\n2. 乙\n\n* **丙**\n- 无\n无'), ['甲', '乙', '丙']);
    assert.equal(F.itemsOf('- 甲\n乙'), undefined);
    assert.equal(F.formatSections('好的，下面是档案：\n## 梗概\n…'), undefined);
    assert.equal(F.unquoteCorner('「他说「走」」'), '他说「走」');
  });
});

const SUMMARY = [
  '## 梗概',
  '林昭夜访客栈，认出沈青。',
  '## 出场人物',
  '- 林昭（阿昭）',
  '- 沈青',
  '## 时间地点',
  '（保留计划）',
  '## 关键事件',
  '- 林昭在沈青对面坐下',
  '- 沈青交出玉佩',
  '## 看点',
  '- 钩子：玉佩背面的字是谁刻的',
  '## 状态变更',
  '- 林昭：得到玉佩，起了疑心',
  '## 连续性事实',
  '无',
  '## 设定',
  '- 青云宗〔门派〕：外门弟子不得夜出',
  '- 玉佩',
].join('\n');

describe('features/summarize.ts · parseSummaryFormat', () => {
  test('八节拆成合同那份 JSON', () => {
    assert.deepEqual(S.parseSummaryFormat(SUMMARY), {
      梗概: '林昭夜访客栈，认出沈青。',
      时间地点: '（保留计划）',
      状态变更: '- 林昭：得到玉佩，起了疑心',
      关键事件: ['林昭在沈青对面坐下', '沈青交出玉佩'],
      看点: ['钩子：玉佩背面的字是谁刻的'],
      连续性事实: [],
      出场人物: [
        { name: '林昭', aliases: ['阿昭'] },
        { name: '沈青', aliases: [] },
      ],
      设定: [
        { name: '青云宗', category: '门派', fact: '外门弟子不得夜出' },
        { name: '玉佩', category: '', fact: '' },
      ],
    });
  });

  test('有计划时写的「（保留计划）」：计划区照字符串交出去，出场人物、设定里的去掉，都不回退转写', () => {
    const refine = SUMMARY.replace('- 林昭在沈青对面坐下\n- 沈青交出玉佩', '（保留计划）')
      .replace('- 钩子：玉佩背面的字是谁刻的', '- （保留计划）')
      .replace('- 沈青\n', '- 沈青\n- （保留计划）\n');
    const out = S.parseSummaryFormat(refine);
    assert.equal(out.关键事件, '（保留计划）');
    assert.equal(out.看点, '（保留计划）');
    assert.deepEqual(out.出场人物.map((c) => c.name), ['林昭', '沈青']);
  });

  test('少一节、出场人物一行写了几个人、列表节不是条目：交回 undefined', () => {
    assert.equal(S.parseSummaryFormat(SUMMARY.replace('## 看点', '## 爽点')), undefined);
    assert.equal(S.parseSummaryFormat(SUMMARY.replace('- 林昭（阿昭）\n- 沈青', '林昭、沈青')), undefined);
    assert.equal(S.parseSummaryFormat(SUMMARY.replace('- 林昭（阿昭）\n- 沈青', '- 林昭、沈青')), undefined);
    assert.equal(S.parseSummaryFormat(SUMMARY.replace('- 沈青交出玉佩', '沈青交出玉佩')), undefined);
  });
});

const FIND = [
  '## 事件',
  '- 推进｜林昭与沈青：两人夜谈，林昭认出玉佩。证据：「林昭看着她，忽然明白那块玉佩原来是沈家的旧物。」',
  '- 埋〈玉佩的来历〉｜林昭与沈青：玉佩背面刻着沈字。证据：「把那块玉佩翻过来，背面刻着一个小小的沈字」',
  '- 收〈旧伤〉：旧伤是剑伤。证据：「她说「是剑」，声音很轻」',
  '## 新线',
  '- 沈家旧案｜支线：沈家当年出了什么事。证据：「背面刻着一个小小的沈字」',
  '## 新伏笔',
  '- 提灯人：院外提灯的人是谁。证据：「院外有人提着灯走过，脚步很轻。」',
].join('\n');

describe('features/threads.ts · parseFindFormat / parseMergeFormat', () => {
  test('认事件三节都拆；证据里套「」照收', () => {
    assert.deepEqual(TH.parseFindFormat(FIND), {
      events: [
        { type: '推进', line: '林昭与沈青', what: '两人夜谈，林昭认出玉佩。', evidence: '林昭看着她，忽然明白那块玉佩原来是沈家的旧物。' },
        { type: '埋', foreshadowing: '玉佩的来历', line: '林昭与沈青', what: '玉佩背面刻着沈字。', evidence: '把那块玉佩翻过来，背面刻着一个小小的沈字' },
        { type: '收', foreshadowing: '旧伤', what: '旧伤是剑伤。', evidence: '她说「是剑」，声音很轻' },
      ],
      newThreads: [{ title: '沈家旧案', kind: '支线', intent: '沈家当年出了什么事。', evidence: '背面刻着一个小小的沈字' }],
      newForeshadowing: [{ title: '提灯人', what: '院外提灯的人是谁。', evidence: '院外有人提着灯走过，脚步很轻。' }],
    });
    assert.deepEqual(TH.parseFindFormat('## 事件\n无\n## 新线\n- 无\n## 新伏笔\n本章没有新的伏笔'), {
      events: [],
      newThreads: [],
      newForeshadowing: [],
    });
  });

  test('没照格式：缺证据、类型认不得、多一节、开场白，交回 undefined', () => {
    assert.equal(TH.parseFindFormat(FIND.replace('。证据：「背面刻着一个小小的沈字」', '。')), undefined);
    assert.equal(TH.parseFindFormat(FIND.replace('- 推进｜', '- 前进｜')), undefined);
    assert.equal(TH.parseFindFormat(`${FIND}\n## 说明\n就这些`), undefined);
    assert.equal(TH.parseFindFormat(`好的。\n${FIND}`), undefined);
  });

  test('归并一行一条；有小标题、拆不开交回 undefined', () => {
    assert.deepEqual(TH.parseMergeFormat('- 沈家的旧案 → 沈家旧案：都是沈家当年灭门的真相\n- 无'), {
      merges: [{ new: '沈家的旧案', into: '沈家旧案', reason: '都是沈家当年灭门的真相' }],
    });
    assert.equal(TH.parseMergeFormat('## 归并\n- 甲 → 乙：同一件事'), undefined);
    assert.equal(TH.parseMergeFormat('- 甲和乙是同一件事'), undefined);
  });
});

const TIME = [
  '## 第12章',
  '- 开头晚几天：1',
  '- 开头时段：清晨',
  '- 开头的依据：「次日清晨，雾还没散」',
  '- 判断理由：无',
  '- 章内往后跳：',
  '  - 2 天：「过了两日，雨停了」',
  '- 结尾时段：夜里',
  '- 整章回忆：无',
  '- 写明的日子：八月十五（中秋），开头之后第 2 天：「这天正是八月十五」',
  '- 季节：秋：「满院桂花」',
  '## 第13章',
  '- 开头晚几天：看不出',
  '- 开头时段：无',
  '- 开头的依据：无',
  '- 判断理由：场面接着上一章的打斗',
  '- 章内往后跳：无',
  '- 结尾时段：无',
  '- 整章回忆：无',
  '- 写明的日子：除夕：「除夕夜的鞭炮响了」',
  '- 季节：无',
].join('\n');

describe('features/storyTime.ts · parseTimeFormat', () => {
  test('九项与子行都拆；日子带节日与第几天；只写节日的给 festival', () => {
    assert.deepEqual(ST.parseTimeFormat(TIME), {
      times: [
        {
          chapter: 12,
          days: 1,
          part: '清晨',
          evidence: '次日清晨，雾还没散',
          reason: '无',
          jumps: [{ days: 2, evidence: '过了两日，雨停了' }],
          endPart: '夜里',
          flashback: '无',
          date: { date: '八月十五', festival: '中秋', offset: 2, evidence: '这天正是八月十五' },
          season: { season: '秋', evidence: '满院桂花' },
        },
        {
          chapter: 13,
          days: null,
          part: '无',
          evidence: '无',
          reason: '场面接着上一章的打斗',
          jumps: [],
          endPart: '无',
          flashback: '无',
          date: { date: '', festival: '除夕', offset: 0, evidence: '除夕夜的鞭炮响了' },
          season: null,
        },
      ],
    });
  });

  test('少一项、天数不是整数、多出认不得的行、小节不是第N章：交回 undefined', () => {
    assert.equal(ST.parseTimeFormat(TIME.replace('- 季节：无', '')), undefined);
    assert.equal(ST.parseTimeFormat(TIME.replace('开头晚几天：1', '开头晚几天：约莫一两天')), undefined);
    assert.equal(ST.parseTimeFormat(TIME.replace('- 结尾时段：夜里', '- 结尾时段：夜里\n大概是这样')), undefined);
    assert.equal(ST.parseTimeFormat(TIME.replace('## 第13章', '## 补充')), undefined);
  });
});
