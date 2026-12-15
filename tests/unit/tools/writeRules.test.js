/**
 * 写入前的当场校验（tools/novel/writeRules.ts，设计稿 6.3、6.4）：每个结构小节「合法写法全收 + 每种认不出各一例」，
 * 字段校验器，「第 N 章」只提示，重新同步时每节的命运。纯函数，不要工程。
 *
 * 认不出的口径：model 层解析器会悄悄跳过或截断的那一行（agent 以为记上了，程序其实没认）。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let R;
before(() => {
  R = loadModule('src/core/tools/novel/writeRules.ts');
});

const ok = (r) => {
  assert.ok(!('error' in r), JSON.stringify(r));
  return r.recognized;
};
const bad = (r, ...wants) => {
  assert.ok('error' in r, JSON.stringify(r));
  for (const w of wants) {
    assert.ok(r.error.includes(w), `${w}｜${r.error}`);
  }
  assert.ok(r.error.endsWith('未落盘。'), r.error);
};

describe('状态变更', () => {
  const check = (text, facts) => R.validateSection('plot', '状态变更', text, facts);

  test('一人一行全收，回执列名字；没有卡的点名', () => {
    const got = ok(check('- 林默：左臂骨折未愈\n- 阿青：与林默结盟\n周叔：失踪', { people: [{ name: '林默', aliases: [] }, { name: '沈青', aliases: ['阿青'] }] }));
    assert.equal(got, '认出 3 条状态变更：林默、阿青、周叔（周叔还没有角色卡）');
  });

  test('整节「无」、空行、占位都放行', () => {
    assert.equal(ok(check('无')), '');
    assert.equal(ok(check('\n（待补充）\n')), '');
  });

  test('认不出是谁的：报第几行、原文与写法', () => {
    bad(check('- 林默：受伤\n- 左臂骨折，整晚没睡'), '第 2 行', '左臂骨折', '- 名字：这一章之后的处境');
  });

  test('只查这次新写的行（老行不规范不挡）', () => {
    const fresh = (raw) => raw === '- 林默：受伤';
    assert.equal(ok(R.validateSection('plot', '状态变更', '一段老的话\n- 林默：受伤', {}, fresh)), '认出 1 条状态变更：林默');
    bad(check('一段老的话\n- 林默：受伤', {}), '第 1 行');
  });
});

describe('连续性事实：档案区，agent 写不进来', () => {
  test('validateSection 一律拒（写入方先拦，这里再兜一道），文案指路改正文再 sync', () => {
    const r = R.validateSection('plot', '连续性事实', '- 玉佩是青色的', { chapter: 3 });
    bad(r, '档案区', 'chapter:3', 'sync(chapter=3)');
  });

  test('archiveSectionProblem 只认细纲的档案区；协作区与计划区、别的对象放行', () => {
    assert.ok(R.archiveSectionProblem('plot', '连续性事实', 7).includes('sync(chapter=7)'));
    assert.ok(R.archiveSectionProblem('plot', '连续性事实').includes('sync(chapter=N)'));
    for (const key of ['梗概', '关键事件', '状态变更', '设定', '叙事线', '故事时间']) {
      assert.equal(R.archiveSectionProblem('plot', key, 7), undefined, key);
    }
    assert.equal(R.archiveSectionProblem('character', '连续性事实', 7), undefined);
  });

  test('协作区（FACT_SECTIONS）不再含连续性事实，档案区（ARCHIVE_SECTIONS）只有它', () => {
    assert.ok(!R.FACT_SECTIONS.includes('连续性事实'));
    assert.deepEqual([...R.ARCHIVE_SECTIONS], ['连续性事实']);
  });
});

describe('设定（细纲里的那一节）', () => {
  const people = [{ name: '林默', aliases: ['阿默'] }];
  const lore = [{ slug: '势力/黑雾', relPath: 'x', title: '黑雾', keywords: [], brief: '', category: '势力', body: '' }];
  const check = (text) => R.validateSection('plot', '设定', text, { people, lore });

  test('带分类、只有名字、带说明都收；没有条目的点名', () => {
    assert.equal(ok(check('- 黑雾〔势力〕：本章确立吞人的规则\n- 青崖镇\n- 停舟渡：渡口')), '认出 3 条设定：黑雾〔势力〕、青崖镇、停舟渡（青崖镇、停舟渡还没有条目）');
    assert.equal(ok(check('（无）')), '');
  });

  test('一句话当名字（超过 32 字）拒', () => {
    bad(check(`- ${'这是一整句话'.repeat(6)}`), '第 1 行', '32');
  });

  test('说明超过 60 字拒（解析器会悄悄截断）', () => {
    bad(check(`- 黑雾：${'规'.repeat(61)}`), '60');
  });

  test('写了角色卡上的人拒（别名也认）', () => {
    bad(check('- 阿默'), '角色卡上的人');
  });

  test('同一个东西写两行拒；超过 12 行拒', () => {
    bad(check('- 黑雾\n- 「黑雾」'), '第 2 行', '已经写过');
    bad(check(Array.from({ length: 13 }, (_, i) => `- 地名${i}`).join('\n')), '最多 12 行');
  });
});

describe('叙事线（细纲里的那一节）', () => {
  const facts = { threads: ['主线', '沈家旧案'], foreshadowDefined: ['玉佩的来历'] };
  const check = (text) => R.validateSection('plot', '叙事线', text, facts);

  test('线上的事件、伏笔事件都收；没定义的伏笔点名', () => {
    assert.equal(
      ok(check('- 主线 · 推进：两人在镇口初遇 〔证据：「镇口」〕\n- 埋〈玉佩的来历〉：玉佩露出来\n- 埋〈黑雾的源头〉：雾里有声音\n无')),
      '认出 3 条叙事线：主线·推进、埋〈玉佩的来历〉、埋〈黑雾的源头〉（〈黑雾的源头〉还没有定义，算进未归属的伏笔）'
    );
  });

  test('认不出类型拒，给两种写法', () => {
    bad(check('- 主线：两人初遇'), '第 1 行', '线名 · 推进');
  });

  test('线名对不上任何一条线拒（这种行会被悄悄丢掉），指路建线', () => {
    bad(check('- 感情线 · 推进：牵手'), '线「感情线」还没有', 'thread:感情线', '主线、沈家旧案');
  });
});

describe('故事时间', () => {
  const check = (text, timeline = { calendar: '简单历' }) => R.validateSection('plot', '故事时间', text, { chapter: 5, timeline });

  test('几种写法都收；带依据的算机器写的，不带的算作者写的', () => {
    assert.ok(ok(check('+1 天，傍晚 → 深夜〔依据：「次日清晨」〕')).includes('算机器写的'));
    assert.ok(ok(check('第 12 天')).includes('算作者写的'));
    assert.ok(ok(check('回忆，约二十年前')).startsWith('认出故事时间：回忆'));
  });

  test('认不出拒；多于一行拒', () => {
    bad(check('过了好一阵子'), '认不出', '+1 天');
    bad(check('+1 天\n+2 天'), '只写一行');
  });

  test('写日期但配置里没有起点拒', () => {
    bad(check('八月十五'), '起点');
  });

  test('空的不行（这一节在不在是记号）', () => {
    assert.ok(R.emptySectionProblem('plot', '故事时间').includes('不能写空'));
    assert.ok(R.emptySectionProblem('plot', '设定').includes('（无）'));
    assert.ok(R.emptySectionProblem('plot', '叙事线').includes('无'));
    assert.equal(R.emptySectionProblem('plot', '梗概'), undefined);
    assert.equal(R.emptySectionProblem('character', '身份'), undefined);
  });
});

describe('线文件的「伏笔」', () => {
  const check = (text, elsewhere = []) => R.validateSection('thread', '伏笔', text, { foreshadowElsewhere: elsewhere });

  test('名：是什么，全收', () => {
    assert.equal(ok(check('- 玉佩的来历：林默的玉佩是沈家旧物\n- 〈黑雾的源头〉：雾是人放的')), '认出 2 条伏笔：玉佩的来历、黑雾的源头');
  });

  test('没有冒号、名字超长或是保留名、是什么超过 100 字都拒', () => {
    bad(check('- 玉佩的来历'), '第 1 行', '伏笔名：它是什么');
    bad(check(`- ${'名'.repeat(31)}：x`), '30');
    bad(check('- 未归属的伏笔：x'), '保留名');
    bad(check(`- 玉佩：${'长'.repeat(101)}`), '100');
  });

  test('事件行写进线文件拒，指路 plot:N#叙事线', () => {
    bad(check('- 第 3 章 · 埋〈玉佩〉：露出来'), 'plot:N#叙事线');
  });

  test('「无」拒（会被当成一条叫「无」的伏笔）', () => {
    bad(check('无'), '空着');
  });

  test('与全书别处的伏笔重名、同一节里重名都拒', () => {
    bad(check('- 玉佩的来历：x', ['玉佩的 来历']), '已经有叫「玉佩的来历」');
    bad(check('- 玉佩：x\n- 玉佩：y'), '第 2 行', '已经有了');
  });
});

describe('不是结构小节：放行、不报「认出」', () => {
  test('梗概、角色卡的身份、设定条目的概要', () => {
    assert.deepEqual(R.validateSection('plot', '梗概', '随便写什么'), { recognized: '' });
    assert.deepEqual(R.validateSection('character', '身份', '第 3 章才出现'), { recognized: '' });
    assert.deepEqual(R.validateSection('lore', '概要', 'x'), { recognized: '' });
  });
});

describe('字段', () => {
  const v = (f, raw) => R.validateField(f, raw);

  test('数组：顿号、逗号、方括号、逐行都认，去重去引号', () => {
    assert.deepEqual(v('aliases', '阿默、小林,阿默').value, ['阿默', '小林']);
    assert.deepEqual(v('tags', '[主角, "配角"]').value, ['主角', '配角']);
    assert.deepEqual(v('keywords', '- 黑雾\n- 雾').value, ['黑雾', '雾']);
    assert.ok(v('aliases', '[阿默, 小林').error.includes('aliases'));
  });

  test('gender：男女收成规范写法，别的说法 ≤8 字照原样，认不出与超长拒', () => {
    assert.equal(v('gender', 'female').value, '女');
    assert.equal(v('gender', '无性别').value, '无性别');
    assert.ok(v('gender', '未知').error);
    assert.ok(v('gender', '一个说不清楚的性别写法').error.includes('8'));
  });

  test('brief 一行 ≤40 字；kind 只认四种', () => {
    assert.equal(v('brief', '偏僻小镇').value, '偏僻小镇');
    assert.ok(v('brief', '长'.repeat(41)).error.includes('40'));
    assert.ok(v('brief', '一行\n两行').error.includes('一行'));
    assert.equal(v('kind', '感情').value, '感情线');
    assert.ok(v('kind', '暗线').error.includes('主线 / 支线 / 感情线 / 人物线'));
  });

  test('alwaysInclude：true / false 与中文写法都认，写进去的是布尔；认不出拒', () => {
    assert.equal(v('alwaysInclude', 'true').value, true);
    assert.equal(v('alwaysInclude', '是').value, true);
    assert.equal(v('alwaysInclude', 'False').value, false);
    assert.ok(v('alwaysInclude', '也许').error.includes('true 或 false'));
  });

  test('正整数字段；config 的枚举、历法、起点', () => {
    assert.equal(v('targetWords', '3000').value, 3000);
    assert.ok(v('targetWords', '三千').error);
    assert.ok(v('totalChapters', '0').error);
    assert.equal(v('structure', '三幕结构').value, 'three_act');
    assert.ok(v('structure', '五幕').error.includes('three_act'));
    assert.equal(v('pov', 'first_person').value, 'first_person');
    assert.equal(v('calendar', '公历').value, '公历');
    assert.ok(v('calendar', '农历').error);
    assert.equal(v('start', '2024-03-07').value, '2024-03-07');
    assert.ok(v('start', '某一天').error);
    assert.equal(v('genre', '玄幻').value, '玄幻');
  });
});

describe('「第 N 章」：只提示，不拒写', () => {
  test('阿拉伯数字、中文数字、全角数字都认', () => {
    assert.deepEqual(R.chapterNoRefs('第12章受伤\n第 三十 章\n第１２章\n第几章'), [
      { line: 1, text: '第12章受伤' },
      { line: 2, text: '第 三十 章' },
      { line: 3, text: '第１２章' },
    ]);
  });

  test('角色卡、设定、线文件各指一个去处；别的种类不提示', () => {
    assert.ok(R.chapterRefHint('character', '第 3 章断了左臂').includes('plot:N#状态变更'));
    assert.ok(R.chapterRefHint('lore', '第三章立下规矩').includes('plot:N#设定'));
    assert.ok(R.chapterRefHint('thread', '第 5 章埋下').includes('plot:N#叙事线'));
    assert.ok(R.chapterRefHint('character', '第 3 章').includes('已照常落盘'));
    assert.equal(R.chapterRefHint('plot', '第 3 章'), undefined);
    assert.equal(R.chapterRefHint('character', '没有章号'), undefined);
  });
});

describe('重新同步时这一节的命运（设计稿第 7 节）', () => {
  test('四个协作小节各一句；计划小节与档案区（写不进来）没有', () => {
    assert.ok(R.syncFateOf('状态变更', 12).includes('作参考'));
    assert.ok(R.syncFateOf('设定', 12).includes('作参考'));
    assert.equal(R.syncFateOf('连续性事实', 12), undefined);
    assert.ok(R.syncFateOf('叙事线', 12).includes('不带〔证据〕的行原样保留'));
    assert.ok(R.syncFateOf('故事时间', 12).includes('不带的算作者写的'));
    assert.equal(R.syncFateOf('梗概', 12), undefined);
    assert.ok(R.syncFateOf('状态变更', 12).startsWith('第 12 章同步过'));
  });
});

describe('validateFrontmatterShape', () => {
  test('各种类共用：坏的报出来，没有 frontmatter 的放行', () => {
    assert.ok(R.validateFrontmatterShape('细纲', '---\n---', '---\ntargetWords: 3000\n\n# x').includes('没有成对闭合'));
    assert.equal(R.validateFrontmatterShape('细纲', '---\n---', '## 梗概\n\nx'), undefined);
  });
});
