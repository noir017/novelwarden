/**
 * 故事时间（`config.md` 历法/起点 + 各章细纲「故事时间」一节，由 `assembleTimeline` 拼出，日期现算）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 汉字数字两种写法都认、读法写得对 | 「大衍三年三月十四」「二〇二六年」「廿一」「初七」 |
 * | 起点几种写法都认，输出照起点的样子写；简单历每月 30 天，公历按真实月份 | 作者定的历法 |
 * | 几种值都认（+N 天 / 个月 / 年、同日、次日、+?、回忆、第 N 天、日期），认不出的行不崩、当「没推」 | 第 1 条 |
 * | 写回的一行再读得出同样的东西 | `renderTimelineLine` / `parseTimelineLine` 往返 |
 * | 值与时段之间不必用逗号（`+4 天半夜`、`+4 天傍晚至入夜`），行尾普通括号注释不参与解析，〔依据〕〔文中〕照认 | 真实长篇里作者这样写，从前整行认不出、被当成「没记」 |
 * | 写了却认不出（bad）与真没记（missing）分开说：认不出的点名章号、给一句标准写法 | 从前一律说「还没记」，作者去补推，补完照旧认不出 |
 * | 没填起点时日子本来就是「第 N 天」，不再括一遍「（故事第 N 天）」 | 重复 |
 * | 推算：没推、推不出按紧接上一章；锚点之后的章跟着顺延；回忆不推进；第一章的差值不算 | 设计稿「推算」 |
 * | 模型的输出：证据逐字校验、找不到改推测，days 为 null 记推不出，离谱的不收 | 设计稿「一、同步时推」 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const t = loadModule('src/core/model/timelineFile.ts');

const REL = '.novelwarden/config.md';

/** 把 `'- 第 N 章：内容'` 或 `{ no, storyTime }` 转成 `assembleTimeline` 的输入。 */
function toPlots(lines) {
  return lines.map((item) => {
    if (typeof item !== 'string') {
      return item;
    }
    const m = /^\s*(?:[-*]\s+)?第\s*(\d+)\s*章\s*[:：]\s*(.*)$/u.exec(item);
    return { no: Number(m[1]), storyTime: m[2] };
  });
}
const tlOf = (start, lines = [], calendar = '简单历') => t.assembleTimeline({ relPath: REL, calendar, start }, toPlots(lines));

describe('数字', () => {
  test('汉字读法、逐位写法、农历日子都认', () => {
    assert.equal(t.parseNumber('十四'), 14);
    assert.equal(t.parseNumber('廿一'), 21);
    assert.equal(t.parseNumber('初七'), 7);
    assert.equal(t.parseNumber('三十'), 30);
    assert.equal(t.parseNumber('一百零五'), 105);
    assert.equal(t.parseNumber('二〇二六'), 2026);
    assert.equal(t.parseNumber('两万三千'), 23000);
    assert.equal(t.parseNumber('１２'), 12);
    assert.equal(t.parseNumber('元'), 1);
    assert.equal(t.parseNumber('三天'), undefined);
  });

  test('读法写得对', () => {
    assert.equal(t.cnNumber(1), '一');
    assert.equal(t.cnNumber(10), '十');
    assert.equal(t.cnNumber(14), '十四');
    assert.equal(t.cnNumber(20), '二十');
    assert.equal(t.cnNumber(105), '一百零五');
    assert.equal(t.cnNumber(1010), '一千零一十');
    assert.equal(t.cnNumber(23000), '二万三千');
  });
});

describe('历法', () => {
  const simple = (start) => tlOf(start);

  test('简单历：年号、汉字年月、农历日子，照起点的写法输出', () => {
    const tl = simple('大衍三年三月初七');
    assert.deepEqual(t.dayLabel(tl, 1), { full: '大衍三年三月初七', short: '初七', month: '大衍三年三月', monthName: '三月' });
    assert.equal(t.dayLabel(tl, 8).full, '大衍三年三月十四');
    // 每月 30 天：三月初七往后 24 天是四月初一。
    assert.equal(t.dayLabel(tl, 25).full, '大衍三年四月初一');
    // 一年 360 天：跨年，年份往上加。
    assert.equal(t.dayLabel(tl, 361).full, '大衍四年三月初七');
  });

  test('简单历：起点没写年份时跨年写「次年」「第三年」', () => {
    const tl = simple('三月初七');
    assert.equal(t.dayLabel(tl, 1).full, '三月初七');
    assert.equal(t.dayLabel(tl, 361).full, '次年三月初七');
    assert.equal(t.dayLabel(tl, 721).full, '第三年三月初七');
  });

  test('简单历：阿拉伯数字的起点输出阿拉伯数字；正月、腊月照写', () => {
    assert.equal(t.dayLabel(simple('3月7日'), 8).full, '3月14日');
    const trad = simple('腊月廿八');
    // 每月 30 天：廿八、廿九、三十，第 4 天是次年正月初一。
    assert.equal(t.dayLabel(trad, 4).full, '次年正月初一');
  });

  test('公历：真实的月份长短与闰年，照起点的写法', () => {
    const iso = tlOf('2024-02-28', [], '公历');
    assert.equal(iso.calendar, '公历');
    assert.equal(t.dayLabel(iso, 2).full, '2024-02-29');
    assert.equal(t.dayLabel(iso, 3).full, '2024-03-01');
    assert.equal(t.dayLabel(iso, 3).month, '2024-03');
    const cn = tlOf('2026年3月7日', [], '公历');
    assert.equal(t.dayLabel(cn, 26).full, '2026年4月1日');
  });

  test('没填起点、起点认不出：只写第几天', () => {
    assert.deepEqual(t.dayLabel(simple(''), 46), { full: '第 46 天', short: '46' });
    const bad = simple('很久很久以前');
    assert.equal(bad.start, undefined);
    assert.equal(bad.startText, '很久很久以前');
    assert.equal(t.dayLabel(bad, 3).full, '第 3 天');
    // 简单历没有三月三十一。
    assert.equal(simple('三月三十一').start, undefined);
  });
});

describe('解析', () => {
  test('几种值都认，时段、历时、依据各归各的', () => {
    const tl = tlOf('三月初七', [
      { no: 1, storyTime: '+0 天，傍晚〔依据：「连日大雨的第三天傍晚」〕' },
      { no: 2, storyTime: '同日，夜里' },
      { no: 3, storyTime: '次日' },
      { no: 4, storyTime: '+1 天，清晨，历时 2 天 [依据：「次日清晨，雨停了」]' },
      { no: 5, storyTime: '+3 个月' },
      { no: 6, storyTime: '+半年' },
      { no: 7, storyTime: '回忆，约二十年前〔依据：「那是二十年前的冬天」〕' },
      { no: 8, storyTime: '+?〔推不出：正文没交代过了多久〕' },
      { no: 9, storyTime: '+0 天，上午〔推测：紧接上一章的审讯〕' },
      { no: 10, storyTime: '八月十五，傍晚' },
      { no: 11, storyTime: '第 200 天' },
      { no: 12, storyTime: '-2 天' },
    ]);
    const by = new Map(tl.entries.map((e) => [e.chapter, e]));
    assert.deepEqual(by.get(1), {
      chapter: 1,
      value: { kind: 'delta', days: 0 },
      part: '傍晚',
      span: 1,
      basis: { kind: '依据', text: '连日大雨的第三天傍晚' },
    });
    assert.deepEqual(by.get(2).value, { kind: 'delta', days: 0 });
    assert.equal(by.get(2).part, '夜里');
    assert.deepEqual(by.get(3).value, { kind: 'delta', days: 1 });
    assert.equal(by.get(4).span, 2);
    assert.equal(by.get(4).basis.text, '次日清晨，雨停了');
    assert.deepEqual(by.get(5).value, { kind: 'delta', days: 90 });
    assert.deepEqual(by.get(6).value, { kind: 'delta', days: 180 });
    assert.deepEqual(by.get(7).value, { kind: 'flashback', ago: '约二十年前' });
    assert.deepEqual(by.get(8).value, { kind: 'unknown' });
    assert.equal(by.get(8).basis.kind, '推不出');
    assert.equal(by.get(9).basis.kind, '推测');
    assert.deepEqual(by.get(10).value, { kind: 'date', text: '八月十五' });
    assert.deepEqual(by.get(11).value, { kind: 'day', day: 200 });
    assert.deepEqual(by.get(12).value, { kind: 'delta', days: -2 });
    assert.deepEqual(tl.bad, []);
  });

  test('认不出的值不崩：记进 bad，空的跳过，同章重复认第一条', () => {
    const tl = tlOf('', [
      { no: 1, storyTime: '+0 天' },
      { no: 2, storyTime: '过了好一阵子' },
      { no: 3, storyTime: '' },
      { no: 1, storyTime: '+5 天' },
    ]);
    assert.deepEqual(tl.entries.map((e) => e.chapter), [1]);
    assert.deepEqual(tl.entries[0].value, { kind: 'delta', days: 0 });
    assert.deepEqual(tl.bad, [2]);
  });

  test('写回的一行再读得出同样的东西', () => {
    const e = { chapter: 4, value: { kind: 'flashback', ago: '约二十年前' }, span: 1, basis: { kind: '依据', text: '那年冬天' } };
    assert.equal(t.renderTimelineLine(e), '第 4 章：回忆，约二十年前〔依据：「那年冬天」〕');
    assert.deepEqual(t.parseTimelineLine(t.renderTimelineLine(e)).entry, e);
    const d = { chapter: 2, value: { kind: 'delta', days: -3 }, part: '清晨', span: 2, basis: { kind: '推测', text: '倒回去写' } };
    assert.deepEqual(t.parseTimelineLine(t.renderTimelineLine(d)).entry, d);
  });
});

describe('推算', () => {
  const calc = (lines, start = '三月初七', upTo) => {
    const tl = tlOf(start, lines);
    return { tl, r: t.computeTimeline(tl, upTo) };
  };

  test('相对量累加；没推、推不出按紧接上一章；历时推后结尾', () => {
    const { r } = calc([
      '- 第 1 章：+3 天〔依据：「第三天」〕',
      '- 第 2 章：+1 天，历时 3 天〔依据：「次日」〕',
      '- 第 4 章：+?〔推不出：没交代〕',
      '- 第 5 章：+2 天〔推测：赶路〕',
    ]);
    // 第一章的差值不算：开头就是第 1 天。
    assert.deepEqual(
      r.days.map((d) => [d.chapter, d.state, d.start, d.end]),
      [
        [1, 'evidence', 1, 1],
        [2, 'evidence', 2, 4],
        [3, 'missing', 4, 4],
        [4, 'unknown', 4, 4],
        [5, 'guess', 6, 6],
      ]
    );
    assert.equal(r.days[1].delta, 1);
    assert.equal(r.elapsed, 6);
    assert.equal(r.last, 5);
  });

  test('锚点：作者定的那一天，后面机器推的跟着顺延；没写年份取上一章结尾当天或之后最近的那一个', () => {
    const lines = ['- 第 1 章：+0 天〔依据：「起」〕', '- 第 2 章：+1 天〔依据：「次」〕', '- 第 3 章：八月十五', '- 第 4 章：+2 天〔依据：「两日后」〕'];
    const { tl, r } = calc(lines);
    // 三月初七是第 1 天；八月十五 = 第 1 + (5 个月 × 30 + 8) = 第 159 天。
    assert.equal(r.days[2].state, 'anchor');
    assert.equal(r.days[2].start, 159);
    assert.equal(r.days[3].start, 161);
    assert.equal(t.dayLabel(tl, r.days[3].start).full, '八月十七');
    // 锚点在上一章之前（三月初一）：取下一年的那一天。
    const back = calc(['- 第 1 章：+0 天', '- 第 2 章：+10 天', '- 第 3 章：三月初一']).r;
    assert.equal(back.days[2].start, 355);
    assert.equal(t.dayLabel(calc([], '三月初七').tl, 355).full, '次年三月初一');
  });

  test('第 N 天的锚点不要起点；日期锚点没有起点算不出，当认不出', () => {
    const { r } = calc(['- 第 1 章：+0 天', '- 第 2 章：第 30 天', '- 第 3 章：八月十五', '- 第 4 章：+1 天'], '');
    assert.equal(r.days[1].start, 30);
    assert.equal(r.days[2].state, 'bad');
    assert.equal(r.days[2].start, 30);
    assert.equal(r.days[3].start, 31);
  });

  test('回忆不推进时间；第一个不是回忆的章当第 1 天', () => {
    const { r } = calc(['- 第 1 章：回忆，约二十年前', '- 第 2 章：+5 天', '- 第 3 章：回忆', '- 第 4 章：+1 天']);
    assert.equal(r.days[0].state, 'flashback');
    assert.equal(r.days[0].start, undefined);
    assert.equal(r.days[0].ago, '约二十年前');
    assert.equal(r.days[1].start, 1);
    assert.equal(r.days[3].start, 2);
  });

  test('upTo：写第 N 章时只看第 N 章之前的行', () => {
    const lines = ['- 第 1 章：+0 天', '- 第 2 章：+1 天', '- 第 3 章：+1 天'];
    const { tl, r } = calc(lines, '三月初七', 2);
    assert.equal(r.days.length, 2);
    assert.equal(r.elapsed, 2);
    const last = t.lastKnownBefore(tl, 3);
    assert.equal(last.day.chapter, 2);
    assert.equal(last.gap, 0);
    assert.equal(t.describeDaySpan(tl, last.day), '三月初八（故事第 2 天）');
    assert.equal(t.lastKnownBefore(tl, 1), undefined);
  });

  test('作者手写的相对量（没有那一段、或者改了值还挂着〔推不出〕）算作者定的', () => {
    const { r } = calc(['- 第 1 章：+0 天', '- 第 2 章：+3 个月', '- 第 3 章：+4 天〔推不出：没交代〕']);
    assert.equal(r.days[1].state, 'anchor');
    assert.equal(r.days[2].state, 'anchor');
    assert.equal(r.days[2].start, 1 + 90 + 4);
  });
});

describe('模型的输出', () => {
  const text = '次日清晨，雨停了。林昭推开窗，镇口已经有人在等。';

  test('证据逐字找得到：记依据；时段、跨度照收', () => {
    const v = t.verifyTime({ days: 1, span: 2, part: '清晨', evidence: '次日清晨，雨停了' }, { chapter: 4, text });
    assert.deepEqual(v.entry, {
      chapter: 4,
      value: { kind: 'delta', days: 1 },
      part: '清晨',
      span: 2,
      basis: { kind: '依据', text: '次日清晨，雨停了' },
    });
    assert.deepEqual(v.notes, []);
  });

  test('证据找不到：换成最接近的原句；还找不到改记推测；那一句没写时间也改记推测（重做）', () => {
    const long = '次日清晨，连下了三天的雨终于停了。林昭推开窗，镇口已经有人在等。';
    const near = t.verifyTime({ days: 1, evidence: '次日清晨，下了三天的雨终于停了' }, { chapter: 4, text: long });
    assert.equal(near.entry.basis.kind, '依据');
    assert.equal(near.entry.basis.text, '次日清晨，连下了三天的雨终于停了。');
    assert.equal(near.notes.length, 1);
    const scene = t.verifyTime({ days: 1, evidence: '林昭推开窗，镇口已经有人在等。' }, { chapter: 4, text });
    assert.deepEqual(scene.entry.basis, { kind: '推测', text: '依据那一句没写时间' });
    const lost = t.verifyTime({ days: 1, evidence: '三个月之后的一个黄昏' }, { chapter: 4, text });
    assert.deepEqual(lost.entry.basis, { kind: '推测', text: '依据在正文里找不到' });
  });

  test('没给证据：推测（有理由写理由，没有写紧接上一章）', () => {
    assert.deepEqual(t.verifyTime({ days: 0, reason: '接着上一章的打斗' }, { chapter: 4, text }).entry.basis, {
      kind: '推测',
      text: '接着上一章的打斗',
    });
    assert.deepEqual(t.verifyTime({ days: '0' }, { chapter: 4, text }).entry.basis, { kind: '推测', text: '紧接上一章' });
  });

  test('days 为 null、离谱：推不出；整章回忆：不推进；不是对象：不写', () => {
    const unknown = t.verifyTime({ days: null, reason: '没交代' }, { chapter: 4, text });
    assert.deepEqual(unknown.entry.value, { kind: 'unknown' });
    assert.deepEqual(unknown.entry.basis, { kind: '推不出', text: '没交代' });
    const wild = t.verifyTime({ days: 9e9 }, { chapter: 4, text });
    assert.deepEqual(wild.entry.value, { kind: 'unknown' });
    assert.equal(wild.notes.length, 1);
    const back = t.verifyTime({ days: 3, flashback: '约二十年前' }, { chapter: 4, text });
    assert.deepEqual(back.entry.value, { kind: 'flashback', ago: '约二十年前' });
    assert.equal(t.verifyTime(undefined, { chapter: 4, text }), undefined);
    assert.equal(t.verifyTime([1], { chapter: 4, text }), undefined);
  });

  test('完成提示里那一句', () => {
    assert.equal(
      t.describeTimeEntry({ chapter: 4, value: { kind: 'delta', days: 2 }, span: 1, basis: { kind: '依据', text: '两日后' } }),
      '时间：+2 天（依据「两日后」）'
    );
    assert.match(t.describeTimeEntry({ chapter: 4, value: { kind: 'unknown' }, span: 1 }), /推不出/);
  });
});

describe('宽松的写法（真实长篇里作者这样写）', () => {
  const entry = (line) => t.parseTimelineLine(line).entry;

  test('值后面直接连着时段，不用逗号：空格或紧挨着都认', () => {
    assert.deepEqual(entry('第 5 章：+4 天半夜'), { chapter: 5, value: { kind: 'delta', days: 4 }, part: '半夜', span: 1 });
    assert.deepEqual(entry('第 5 章：+4 天 半夜'), { chapter: 5, value: { kind: 'delta', days: 4 }, part: '半夜', span: 1 });
    assert.deepEqual(entry('第 5 章：+4天傍晚至入夜'), {
      chapter: 5,
      value: { kind: 'delta', days: 4 },
      part: '傍晚',
      endPart: '入夜',
      span: 1,
    });
    assert.deepEqual(entry('第 5 章：次日清晨'), { chapter: 5, value: { kind: 'delta', days: 1 }, part: '清晨', span: 1 });
    assert.deepEqual(entry('第 5 章：第 12 天傍晚'), { chapter: 5, value: { kind: 'day', day: 12 }, part: '傍晚', span: 1 });
  });

  test('「+4 天半夜 → 回溯至 +4 天傍晚」：值认 +4 天，结尾那一截认不出就只收开头的时段', () => {
    assert.deepEqual(entry('第 5 章：+4 天半夜 → 回溯至 +4 天傍晚'), { chapter: 5, value: { kind: 'delta', days: 4 }, part: '半夜', span: 1 });
  });

  test('「至」「到」也是时段范围（逗号隔开的那一格同样认）', () => {
    const e = entry('第 5 章：+1 天，清晨到夜里');
    assert.equal(e.part, '清晨');
    assert.equal(e.endPart, '夜里');
  });

  test('行尾普通括号注释不参与解析，前后的〔依据〕〔文中〕〔季节〕照认', () => {
    assert.deepEqual(entry('第 5 章：+4 天半夜（满月尾声）'), { chapter: 5, value: { kind: 'delta', days: 4 }, part: '半夜', span: 1 });
    assert.deepEqual(entry('第 5 章：+1 天，清晨 → 夜里（熄灯后不久……）'), {
      chapter: 5,
      value: { kind: 'delta', days: 1 },
      part: '清晨',
      endPart: '夜里',
      span: 1,
    });
    // 注夹在标签前、后都行；标签里的括号与引号里的括号不当注。
    const e = entry('第 5 章：+2 天，历时 3 天（满月尾声）〔依据：「次日清晨（雨停了」〕（熄灯后）〔文中：八月十五（中秋），开头后 1 天「今夜便是中秋」〕');
    assert.deepEqual(e.value, { kind: 'delta', days: 2 });
    assert.equal(e.span, 3);
    assert.deepEqual(e.basis, { kind: '依据', text: '次日清晨（雨停了' });
    assert.deepEqual(e.dateMark, { date: '八月十五', festival: '中秋', offset: 1, quote: '今夜便是中秋' });
    // 只有日期加括号的节日注：照旧认日期。
    assert.deepEqual(entry('第 5 章：八月十五（中秋）').value, { kind: 'date', text: '八月十五' });
  });

  test('回忆那一行的括号照旧当「多久以前」；拿不准的照旧认不出（不硬拆）', () => {
    assert.deepEqual(entry('第 5 章：回忆（二十年前）').value, { kind: 'flashback', ago: '（二十年前）' });
    // `+3 月初` 拆成 `+3`（缺省按天）就错了三倍以上：宁可认不出。
    assert.deepEqual(t.parseTimelineLine('第 5 章：+3 月初'), { chapter: 5, bad: true });
    assert.deepEqual(t.parseTimelineLine('第 5 章：大约三天后'), { chapter: 5, bad: true });
    assert.deepEqual(t.parseTimelineLine('第 5 章：（满月尾声）'), { chapter: 5, bad: true });
  });

  test('拼时间线：宽松写法的章进 entries，不进 bad', () => {
    const tl = tlOf('', [
      { no: 1, storyTime: '+0 天，清晨' },
      { no: 2, storyTime: '+4 天半夜（满月尾声）' },
      { no: 3, storyTime: '+4 天傍晚至入夜' },
    ]);
    assert.deepEqual(tl.bad, []);
    assert.deepEqual(tl.entries.map((e) => e.chapter), [1, 2, 3]);
  });
});

describe('认不出（bad）与没记（missing）分开说', () => {
  const lines = [
    { no: 1, storyTime: '+0 天，清晨' },
    { no: 2, storyTime: '+1 天' },
    { no: 3, storyTime: '过了好一阵子' },
  ];

  test('lastKnownBefore：空档里认不出的章号单列在 bad', () => {
    const tl = tlOf('', lines);
    const last = t.lastKnownBefore(tl, 5);
    assert.equal(last.day.chapter, 2);
    assert.equal(last.gap, 2);
    assert.deepEqual(last.bad, [3]);
    assert.deepEqual(t.lastKnownBefore(tl, 3).bad, []);
  });

  test('timeContextText：第 3 章说格式认不出、给标准写法；第 4 章才是没记', () => {
    const text = t.timeContextText(tlOf('', lines), 5, 'write');
    assert.ok(text.startsWith('已记到第 2 章：第 2 天（第 4 章的时间还没记）。'), text);
    assert.ok(text.includes('⚠ 第 3 章的「故事时间」格式认不出，未计入推算'), text);
    assert.ok(text.includes(`标准写法如「${t.TIME_LINE_EXAMPLE}」`), text);
    assert.ok(text.includes('第 3 章 格式认不出；第 4 章 没记'), text);
    assert.ok(!text.includes('第 3–4 章的时间还没记'), text);
  });

  test('空档里只有认不出的章：不说「还没记」', () => {
    const text = t.timeContextText(tlOf('', lines), 4, 'plot');
    assert.ok(text.startsWith('已写到第 2 章：第 2 天。'), text);
    assert.ok(!text.includes('还没记'), text);
    assert.ok(text.includes('第 3 章的「故事时间」格式认不出'), text);
    assert.ok(t.timeContextText(tlOf('', lines), 4, 'write').startsWith('推得出的最近一章（第 2 章）：第 2 天。'));
  });

  test('前面一章都推不出、只有认不出的：照样点名（从前什么都不出，看着像「还没记」）', () => {
    const tl = tlOf('', [{ no: 1, storyTime: '过了好一阵子' }, { no: 2, storyTime: '第二日的早上吧' }]);
    const text = t.timeContextText(tl, 3, 'write');
    assert.ok(text.startsWith('前面能推出时间的章一章都没有：第 1、2 章的「故事时间」格式认不出'), text);
    assert.equal(t.timeContextText(tlOf('', []), 3, 'write'), undefined);
  });

  test('认不出的章号多时只列前几章', () => {
    assert.equal(t.describeBadTime([]), '');
    assert.ok(t.describeBadTime([1, 2, 3, 4, 5, 6, 7, 8]).startsWith('第 1、2、3、4、5、6 章等 8 章的「故事时间」格式认不出'));
  });
});

describe('没填起点时不重复说第几天', () => {
  test('同一天：只说「第 N 天」，不括「（故事第 N 天）」', () => {
    const tl = tlOf('', ['- 第 1 章：+0 天', '- 第 2 章：+1 天，清晨 → 夜里']);
    const last = t.lastKnownBefore(tl, 3);
    assert.equal(t.describeDaySpan(tl, last.day), '第 2 天 清晨 → 夜里');
  });

  test('跨几天：不括「（故事第 N 天）」「（第 N 天）」', () => {
    const tl = tlOf('', ['- 第 1 章：+0 天', '- 第 2 章：+1 天，清晨 → 夜里，历时 3 天']);
    const last = t.lastKnownBefore(tl, 3);
    assert.equal(t.describeDaySpan(tl, last.day), '第 2 天 清晨起，历时 3 天，到第 4 天 夜里');
  });

  test('填了起点照旧括出故事第几天', () => {
    const tl = tlOf('三月初七', ['- 第 1 章：+0 天', '- 第 2 章：+1 天，历时 2 天']);
    const last = t.lastKnownBefore(tl, 3);
    assert.equal(t.describeDaySpan(tl, last.day), '三月初八（故事第 2 天）起，历时 2 天，到三月初九（第 3 天）');
  });
});
