/**
 * 连续性事实（D18）：定稿时挂证据、写正文时定位原文，两头都不调模型。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 证据是正文里的原句 | 写正文时要拿它回到正文里逐字定位 |
 * | 事实里的人名不算命中 | 「林昭」两个字不该让任何一句提到林昭的话都当证据 |
 * | 找不到证据的事实丢掉 | 没有原文撑着的「事实」多半是模型编的（上游同） |
 * | 手改的写法都认 | 第 1 条：作者会手改 |
 * | 定位不到的那条报出来 | 第 2 条：调用方要把它降级并写进明细 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const c = loadModule('src/core/model/continuity.ts');

const TEXT = [
  '雨下了一整夜。林昭推开客栈的门，檐下的灯笼被风吹得直晃。',
  '青鳞从暗处扑出来，他侧身躲开，血顺着左臂往下淌，他把袖子扎紧了。',
  '沈氏在柜台后看着他，没说话。她把那块残令收进了袖中。',
  '天亮时，林昭离开了青崖镇，往北去了。',
].join('\n\n');

describe('continuity.ts · 挂证据', () => {
  test('找到的是正文里的原句', () => {
    const { facts, dropped } = c.attachEvidence(['林昭左臂被青鳞划伤，血流不止'], TEXT, ['林昭', '沈氏']);
    assert.deepEqual(dropped, []);
    assert.equal(facts.length, 1);
    assert.ok(TEXT.includes(facts[0].evidence), facts[0].evidence);
    assert.match(facts[0].evidence, /左臂/);
  });

  // 人名出现一次之后正文多半换成「他」：只在含人名的句子里找，最该当证据的那句反而找不到。
  test('含人名的句子里没有，就在全部句子里按更严的门槛找', () => {
    const { facts } = c.attachEvidence(['沈氏把残令收进袖中'], TEXT, ['林昭', '沈氏']);
    assert.equal(facts[0].evidence, '她把那块残令收进了袖中。');
  });

  test('含人名的句子优先', () => {
    const text = '沈氏也离开了青崖镇。\n\n天亮时，林昭离开了青崖镇，往北去了。';
    const { facts } = c.attachEvidence(['林昭离开青崖镇'], text, ['林昭', '沈氏']);
    assert.match(facts[0].evidence, /林昭/);
  });

  test('只有人名对得上不算证据', () => {
    const { facts, dropped } = c.attachEvidence(['林昭学会了御剑飞行'], TEXT, ['林昭']);
    assert.deepEqual(facts, []);
    assert.deepEqual(dropped, ['林昭学会了御剑飞行']);
  });

  test('找不到证据的事实丢掉，报出来', () => {
    const { facts, dropped } = c.attachEvidence(['城主暗中投靠了魔教', '林昭离开青崖镇往北'], TEXT, ['林昭']);
    assert.equal(facts.length, 1);
    assert.deepEqual(dropped, ['城主暗中投靠了魔教']);
  });

  test('一章最多留 12 条，多出来的也报出来', () => {
    const many = Array.from({ length: 14 }, () => '林昭离开青崖镇往北');
    const { facts, dropped } = c.attachEvidence(many, TEXT, ['林昭']);
    assert.equal(facts.length, c.CONTINUITY_FACT_LIMIT);
    assert.equal(dropped.length, 2);
  });

  test('模型自己加的「- 」「1.」去掉', () => {
    const { facts } = c.attachEvidence(['- 林昭离开青崖镇往北', '2. 沈氏把残令收进袖中'], TEXT, ['林昭', '沈氏']);
    assert.deepEqual(facts.map((f) => f.statement), ['林昭离开青崖镇往北', '沈氏把残令收进袖中']);
  });
});

describe('continuity.ts · 核对 agent 交来的事实', () => {
  const ok = { statement: '沈氏收着残令', evidence: '她把那块残令收进了袖中' };
  const problem = (fact) => {
    const { facts, problems } = c.verifyFacts([ok, fact], TEXT);
    assert.deepEqual(facts, [], '一条不过整批不收');
    assert.equal(problems.length, 1, problems.join('\n'));
    return problems[0];
  };

  test('原句在正文里：照收；只差标点、空白的换成正文里的写法', () => {
    const { facts, problems } = c.verifyFacts([{ statement: '- 林昭 左臂受伤', evidence: '血顺着左臂往下淌, 他把袖子 扎紧了' }, ok], TEXT);
    assert.deepEqual(problems, []);
    assert.deepEqual(facts, [{ statement: '林昭 左臂受伤', evidence: '血顺着左臂往下淌，他把袖子扎紧了' }, ok]);
    assert.deepEqual(c.locateEvidence(TEXT, facts.map((f) => f.evidence)).hits, [true, true]);
  });

  test('对不上的说清第几条，附最接近的一句', () => {
    assert.equal(
      problem({ statement: '林昭走了', evidence: '天亮以后林昭离开了青崖镇往北去' }),
      '第 2 条「林昭走了」：原句在正文里找不到，最接近的是「天亮时，林昭离开了青崖镇，往北去了。」'
    );
    assert.ok(problem({ statement: '城主投敌', evidence: '城主暗中投靠了魔教' }).endsWith('原句在正文里找不到'));
  });

  test('没陈述、原句太短、太长、跨段、自带证据记号：都拒', () => {
    assert.ok(problem({ statement: ' ', evidence: ok.evidence }).includes('没写陈述'));
    assert.ok(problem({ statement: '林昭在', evidence: '林昭' }).includes('太短'));
    assert.ok(problem({ statement: '林昭在', evidence: '字'.repeat(241) }).includes('最多 240 字'));
    assert.ok(problem({ statement: '林昭在', evidence: '没说话。她把那块残令收进了袖中。天亮时，林昭离开了青崖镇' }).includes('跨了段'));
    assert.ok(problem({ statement: '林昭受伤〔证据：左臂〕', evidence: ok.evidence }).includes('别写「证据：」'));
  });

  test('超过 12 条整批拒，不悄悄截掉；空的是清空', () => {
    const { facts, problems } = c.verifyFacts(Array.from({ length: 13 }, () => ok), TEXT);
    assert.deepEqual(facts, []);
    assert.ok(problems[0].includes('最多 12 条，这次交了 13 条'), problems[0]);
    assert.deepEqual(c.verifyFacts([], TEXT), { facts: [], problems: [] });
  });
});

describe('continuity.ts · 渲染与读回', () => {
  test('往返', () => {
    const facts = [
      { statement: '林昭左臂受伤', evidence: '血顺着左臂往下淌，他把袖子扎紧了。' },
      { statement: '沈氏收起了残令' },
    ];
    const text = c.renderContinuityFacts(facts);
    assert.equal(text, '- 林昭左臂受伤 〔证据：「血顺着左臂往下淌，他把袖子扎紧了。」〕\n- 沈氏收起了残令');
    assert.deepEqual(c.parseContinuityFacts(text), facts);
  });

  test('手改的写法都认：半角括号、没有引号、没有「- 」', () => {
    const text = [
      '- 林昭左臂受伤 [证据: 血顺着左臂往下淌]',
      '沈氏收起了残令（证据：“她把那块残令收进了袖中”）',
      '',
      '（待补充）',
    ].join('\n');
    assert.deepEqual(c.parseContinuityFacts(text), [
      { statement: '林昭左臂受伤', evidence: '血顺着左臂往下淌' },
      { statement: '沈氏收起了残令', evidence: '她把那块残令收进了袖中' },
    ]);
  });

  test('证据里带引号的对白也读得回来', () => {
    const facts = [{ statement: '沈氏答应了', evidence: '她说：「好。」' }];
    assert.deepEqual(c.parseContinuityFacts(c.renderContinuityFacts(facts)), facts);
  });
});

describe('continuity.ts · 写正文时定位原文', () => {
  test('取命中那一段与前后各一段', () => {
    const { passages, hits } = c.locateEvidence(TEXT, ['她把那块残令收进了袖中']);
    assert.deepEqual(hits, [true]);
    assert.equal(passages.length, 1);
    assert.match(passages[0], /血顺着左臂/);
    assert.match(passages[0], /天亮时/);
    assert.doesNotMatch(passages[0], /雨下了一整夜/);
  });

  test('相邻的窗口合并成一段，不重复', () => {
    const { passages } = c.locateEvidence(TEXT, ['血顺着左臂往下淌', '她把那块残令收进了袖中']);
    assert.equal(passages.length, 1);
    assert.equal(passages[0], TEXT);
  });

  test('空白不计：正文换了行也认得', () => {
    const { hits } = c.locateEvidence(TEXT.replace('往下淌，', '往下淌，\n'), ['血顺着左臂往下淌，他把袖子扎紧了']);
    assert.deepEqual(hits, [true]);
  });

  test('evidenceStands：只润色了标点、空白的还算在，字改了的不算', () => {
    assert.equal(c.evidenceStands(TEXT, '血顺着左臂往下淌、他把袖子扎紧了'), true);
    assert.equal(c.evidenceStands(TEXT, '血顺着右臂往下淌，他把袖子扎紧了'), false);
    assert.equal(c.evidenceStands('', '血顺着左臂往下淌'), false);
  });

  test('作者改过正文：那一句报找不到', () => {
    const { passages, hits } = c.locateEvidence(TEXT, ['他拔出了剑', '天亮时，林昭离开了青崖镇']);
    assert.deepEqual(hits, [false, true]);
    assert.equal(passages.length, 1);
  });
});

// ⚑ 复跑之后（叙事线定稿 a 的证据）：逐字找不到的 7 条多半只是把「他」换成了人名、删了几个字、两句拼成一句。找最接近的原句，
// 两字词 Dice ≥ 0.6 才算；意译、编的在 0.4 以下。例子照复跑里的几条改写。
describe('continuity.ts · 引文逐字找不到时找最接近的原句', () => {
  const text = [
    '雾气越来越浓，压得人喘不过气，绝望到了极点。沈默猛地抬头，盯着雾气中那团模糊的黑影，眼中没有丝毫怯意，只有一种绝望的狠戾。',
    '“你怕火。”沈默声音干瘪。',
    '她没有废话，直接将手中一根尖细的骨片探了过来，那骨片尖端泛着一股阴冷的灰白。',
    '阿婆的右臂，根本不是活人的手。他瞬间明白了，这个满口民俗禁忌、看似唯一的幸存者阿婆，同样不是个纯粹的活人。',
  ].join('\n\n');

  test('删了几个字、代词换人名：换成那一句原文', () => {
    assert.equal(
      c.nearestSentence(text, '沈默死死盯着雾气中那团模糊的黑影，眼中没有丝毫怯意，只有一种绝望的狠戾。').sentence,
      '沈默猛地抬头，盯着雾气中那团模糊的黑影，眼中没有丝毫怯意，只有一种绝望的狠戾。'
    );
    assert.equal(
      c.nearestSentence(text, '阿婆直接将手中一根尖细的骨片探了过来，那骨片尖端泛着一股阴冷的灰白。').sentence,
      '她没有废话，直接将手中一根尖细的骨片探了过来，那骨片尖端泛着一股阴冷的灰白。'
    );
    const r = c.nearestSentence(text, '沈默瞬间明白了，这个满口民俗禁忌、看似唯一的幸存者阿婆，同样不是个纯粹的活人。');
    assert.equal(r.sentence, '他瞬间明白了，这个满口民俗禁忌、看似唯一的幸存者阿婆，同样不是个纯粹的活人。');
    assert.ok(r.score >= c.NEAR_QUOTE_MIN && r.score < 1, String(r.score));
  });

  test('两句拼成一句：取连着的两句；句末的右引号跟着前一句', () => {
    assert.equal(
      c.nearestSentence(text, '阿婆的右臂，根本不是活人的手。沈默瞬间明白了，这个幸存者阿婆，同样不是个纯粹的活人。').sentence,
      '阿婆的右臂，根本不是活人的手。他瞬间明白了，这个满口民俗禁忌、看似唯一的幸存者阿婆，同样不是个纯粹的活人。'
    );
    assert.equal(c.nearestSentence(text, '“你怕火。”沈默的声音干瘪极了，像砂纸。')?.sentence, '“你怕火。”沈默声音干瘪。');
  });

  test('意译、编的、太短的：不认', () => {
    assert.equal(c.nearestSentence(text, '沈默盯着雾中的黑影，眼中满是狠戾。'), undefined);
    assert.equal(c.nearestSentence(text, '沈默用火折子点燃了祭坛，火光冲天。'), undefined);
    assert.equal(c.nearestSentence(text, '他瞬间明白了'), undefined, '归一之后不到 10 个字');
    // 两句加起来超过上限的那一段不要，只在单句里挑。
    assert.equal(c.nearestSentence(text, '阿婆的右臂，根本不是活人的手。他瞬间明白了，这个满口民俗禁忌。', 20)?.sentence, '阿婆的右臂，根本不是活人的手。');
  });
});

describe('continuity.ts · 后文状态变更检索（A2）', () => {
  const srcOf = (entries) => entries.map(([no, text]) => ({ no, sections: { 状态变更: text } }));

  test('手册第 1 节钥匙样例：默认两句含第 32 章、按章排、注明省略、无关人物不混入', () => {
    const history = srcOf([
      [10, '小林：仓库钥匙仍由自己保管。'],
      [16, '小林：将仓库钥匙随身保管。'],
      [32, '小林：仓库钥匙已经交还给了管理员。'],
      [33, '小周：听说仓库钥匙的事，与自己无关。'],
      ...Array.from({ length: 11 }, (_, i) => [34 + i, '小周：养伤期间没有外出。']),
    ]);
    const def = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }, { names: ['小周'] }], history);
    assert.equal(def.checked, true);
    assert.deepEqual(def.hits.map((x) => x.chapter), [16, 32]);
    assert.equal(def.total, 3);
    assert.equal(def.omitted, 1);
    assert.ok(def.hits.every((x) => x.name === '小林'), '无关人物小周不得混入');

    const all = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }, { names: ['小周'] }], history, { max: 10 });
    assert.deepEqual(all.hits.map((x) => x.chapter), [10, 16, 32]);
    assert.equal(all.total, 3);
    assert.equal(all.omitted, 0);
  });

  test('同一句同时满足相关度最高和章序最近：去重后按相关度补位，按章展示', () => {
    const history = srcOf([
      [10, '小林：仓库钥匙的去向还没人问起，先放在抽屉里。'],
      [20, '小林：随身保管仓库钥匙。'],
      [32, '小林：保管仓库钥匙。'],
      ...Array.from({ length: 8 }, (_, i) => [33 + i, '小周：在北院抄账。']),
    ]);
    const r = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], history);
    assert.equal(r.checked, true);
    assert.deepEqual(r.hits.map((x) => x.chapter), [20, 32]);
    assert.equal(r.total, 3);
    assert.equal(r.omitted, 1);
  });

  test('同章多句：最近一句取该章靠后那一句，仍按章内顺序展示', () => {
    const history = srcOf([
      [10, '小林：将仓库钥匙随身保管。'],
      [32, '小林：清点仓库钥匙；仓库钥匙已经交还给了管理员。'],
      ...Array.from({ length: 8 }, (_, i) => [33 + i, '小周：在北院抄账。']),
    ]);
    const r = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], history);
    assert.deepEqual(r.hits.map((x) => x.chapter), [10, 32]);
    assert.equal(r.hits[1].text, '仓库钥匙已经交还给了管理员');
    assert.equal(r.total, 3);
    assert.equal(r.omitted, 1);

    const sameCh = srcOf([
      [32, '小林：保管仓库钥匙；整理仓库钥匙编号并登记在册；仓库钥匙已经交还给了管理员。'],
      ...Array.from({ length: 8 }, (_, i) => [33 + i, '小周：在北院抄账。']),
    ]);
    const r2 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], sameCh);
    assert.deepEqual(r2.hits.map((x) => x.text), ['保管仓库钥匙', '仓库钥匙已经交还给了管理员']);
    assert.equal(r2.total, 3);
    assert.equal(r2.omitted, 1);
  });

  test('空候选与 max=0：区分无状态变更、查了无命中与上限为 0', () => {
    const onlyOther = srcOf([[10, '小周：在北院抄账。']]);
    assert.deepEqual(c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], onlyOther), {
      checked: false,
      hits: [],
      total: 0,
      omitted: 0,
    });

    const noMatch = srcOf([
      [10, '小林：在南院修补屋顶。'],
      [12, '小林：给门房送去新灯油。'],
    ]);
    assert.deepEqual(c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], noMatch), {
      checked: true,
      hits: [],
      total: 0,
      omitted: 0,
    });

    const matched = srcOf([
      [10, '小林：保管仓库钥匙。'],
      [16, '小林：保管仓库钥匙。'],
      ...Array.from({ length: 4 }, (_, i) => [20 + i, '小周：在北院抄账。']),
    ]);
    const zero = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], matched, { max: 0 });
    assert.deepEqual(zero, { checked: true, hits: [], total: 2, omitted: 2 });
  });

  test('并列分数：同分按较新破平、去重后补位并按章展示', () => {
    const tiedAll = srcOf([
      [10, '小林：保管仓库钥匙。'],
      [20, '小林：保管仓库钥匙。'],
      [32, '小林：保管仓库钥匙。'],
      ...Array.from({ length: 8 }, (_, i) => [33 + i, '小周：在北院抄账。']),
    ]);
    const r1 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], tiedAll);
    assert.deepEqual(r1.hits.map((x) => x.chapter), [20, 32]);
    assert.equal(r1.total, 3);
    assert.equal(r1.omitted, 1);

    const tiedTopTwo = srcOf([
      [10, '小林：将仓库钥匙随身保管。'],
      [20, '小林：将仓库钥匙随身保管。'],
      [32, '小林：仓库钥匙已经交还给了管理员。'],
      ...Array.from({ length: 8 }, (_, i) => [33 + i, '小周：在北院抄账。']),
    ]);
    const r2 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], tiedTopTwo);
    assert.deepEqual(r2.hits.map((x) => x.chapter), [20, 32]);
    assert.equal(r2.total, 3);
    assert.equal(r2.omitted, 1);
  });

  test('章号上界与下界：严格只看 (since, before) 开区间', () => {
    const history = srcOf([
      [3, '小林：开始保管仓库钥匙。'],
      [10, '小林：将仓库钥匙随身保管。'],
      [32, '小林：仓库钥匙已经交还给了管理员。'],
      [55, '小林：重新领回仓库钥匙。'],
      ...Array.from({ length: 8 }, (_, i) => [11 + i, '小周：在北院抄账。']),
    ]);
    const before32 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 32, [{ names: ['小林'] }], history);
    assert.deepEqual(before32.hits.map((x) => x.chapter), [10]);
    assert.equal(before32.omitted, 0);

    const before33 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 33, [{ names: ['小林'] }], history);
    assert.deepEqual(before33.hits.map((x) => x.chapter), [10, 32]);
    assert.equal(before33.omitted, 0);

    const before55 = c.findFactFollowUps('小林保管仓库钥匙。', 3, 55, [{ names: ['小林'] }], history);
    assert.deepEqual(before55.hits.map((x) => x.chapter), [10, 32]);
  });
});

describe('applyFactEdits（单条事实增量维护）', () => {
  const BODY = [
    '小林把北库的铜钥匙交给了小周，小周顺手揣进了棉袄内袋。',
    '',
    '账房先生把两把算盘登记在册，甲盘换了竹档，乙盘全是木档。',
    '',
    '傍晚起风，林昭把偏门反锁后独自下山去了。',
  ].join('\n');

  test('新增、替换、撤回混合批：未动过的作者手写行逐字保留', () => {
    const existing = [
      '* 作者手写格式：甲盘有一根竹档 【证据：「甲盘换了竹档，乙盘全是木档」】',
      '- 小林把铜钥匙交给小周 〔证据：「小林把北库的铜钥匙交给了小周」〕',
      '- 待撤回旧记录 〔证据：「傍晚起风，林昭把偏门反锁后独自下山去了」〕',
    ].join('\n');
    const r = c.applyFactEdits(
      existing,
      [
        { op: 'replace', match: '小林把铜钥匙交给小周', statement: '小周接过北库铜钥匙并揣进内袋', evidence: '小周顺手揣进了棉袄内袋' },
        { op: 'remove', match: '待撤回旧记录' },
        { op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' },
      ],
      BODY,
      { chapterNo: 32 }
    );
    assert.deepEqual(r.problems, []);
    assert.equal(r.changed, true);
    assert.equal(r.beforeCount, 3);
    assert.equal(r.afterCount, 3);
    assert.equal(r.added, 1);
    assert.equal(r.replaced, 1);
    assert.equal(r.removed, 1);
    const lines = r.section.split('\n');
    assert.equal(lines[0], '* 作者手写格式：甲盘有一根竹档 【证据：「甲盘换了竹档，乙盘全是木档」】', '无关条目逐字不改');
    assert.equal(lines[1], '- 小周接过北库铜钥匙并揣进内袋 〔证据：「小周顺手揣进了棉袄内袋」〕');
    assert.equal(lines[2], '- 林昭傍晚反锁偏门后下山 〔证据：「林昭把偏门反锁后独自下山去了」〕');
  });

  test('重复新增幂等：已存在同陈述同证据不追加两遍；同陈述不同证据提示改用 replace', () => {
    const existing = '- 林昭傍晚反锁偏门后下山 〔证据：「林昭把偏门反锁后独自下山去了」〕';
    const dup = c.applyFactEdits(
      existing,
      [
        { op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' },
        { op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '林昭把偏门反锁后独自下山去了' },
      ],
      BODY,
      { chapterNo: 32 }
    );
    assert.deepEqual(dup.problems, []);
    assert.equal(dup.changed, false);
    assert.equal(dup.added, 0);
    assert.equal(dup.skippedDuplicates, 2);
    assert.equal(dup.afterCount, 1);
    assert.equal(dup.section, existing);

    const diffEvidence = c.applyFactEdits(
      existing,
      [{ op: 'add', statement: '林昭傍晚反锁偏门后下山', evidence: '小林把北库的铜钥匙交给了小周' }],
      BODY,
      { chapterNo: 32 }
    );
    assert.ok(diffEvidence.problems.some((p) => p.includes('op="replace"') && p.includes('read plot:32#连续性事实')), JSON.stringify(diffEvidence));
    assert.equal(diffEvidence.changed, false);
  });

  test('定位规则：精确优先于子串；歧义、找不到与同批撞同一条均整批拒绝并提示重读', () => {
    const existing = [
      '- 小林保管钥匙 〔证据：「小林把北库的铜钥匙交给了小周」〕',
      '- 小林保管钥匙且能独自开库 〔证据：「小周顺手揣进了棉袄内袋」〕',
    ].join('\n');
    // 精确匹配命中第一条，不被第二条子串干扰
    const exact = c.applyFactEdits(existing, [{ op: 'remove', match: '小林保管钥匙' }], BODY, { chapterNo: 32 });
    assert.deepEqual(exact.problems, []);
    assert.equal(exact.afterCount, 1);
    assert.ok(exact.section.includes('小林保管钥匙且能独自开库'));

    // 子串命中两条 → 歧义拒绝
    const amb = c.applyFactEdits(existing, [{ op: 'remove', match: '小林保管' }], BODY, { chapterNo: 32 });
    assert.ok(amb.problems.some((p) => p.includes('命中了 2 条') && p.includes('read plot:32#连续性事实')), JSON.stringify(amb));
    assert.equal(amb.changed, false);

    // 找不到 → 拒绝
    const miss = c.applyFactEdits(existing, [{ op: 'remove', match: '不存在的记录' }], BODY, { chapterNo: 32 });
    assert.ok(miss.problems.some((p) => p.includes('找不到匹配') && p.includes('read plot:32#连续性事实')), JSON.stringify(miss));

    // 同批两项撞同一条 → 拒绝
    const collide = c.applyFactEdits(
      existing,
      [
        { op: 'replace', match: '小林保管钥匙', statement: '小林已交出钥匙', evidence: '小林把北库的铜钥匙交给了小周' },
        { op: 'remove', match: '小林保管钥匙' },
      ],
      BODY,
      { chapterNo: 32 }
    );
    assert.ok(collide.problems.some((p) => p.includes('命中了同一条原记录')), JSON.stringify(collide));
  });

  test('整批先校验再写：后一项证据无效或超 12 条上限时不改任何内容；12 条里撤 1 增 1 允许', () => {
    const existing = '- 已有记录 〔证据：「小林把北库的铜钥匙交给了小周」〕';
    const badEvidence = c.applyFactEdits(
      existing,
      [
        { op: 'remove', match: '已有记录' },
        { op: 'add', statement: '编造的事实', evidence: '正文里根本没有出现过这句话' },
      ],
      BODY,
      { chapterNo: 32 }
    );
    assert.ok(badEvidence.problems.some((p) => p.includes('原句在正文里找不到') && p.includes('read chapter:32')), JSON.stringify(badEvidence));
    assert.equal(badEvidence.changed, false);
    assert.equal(badEvidence.section, existing);

    const twelve = Array.from(
      { length: c.CONTINUITY_FACT_LIMIT },
      (_, i) => `- 事实${i + 1} 〔证据：「小林把北库的铜钥匙交给了小周」〕`
    ).join('\n');
    const over = c.applyFactEdits(
      twelve,
      [{ op: 'add', statement: '第十三条', evidence: '林昭把偏门反锁后独自下山去了' }],
      BODY,
      { chapterNo: 32 }
    );
    assert.ok(over.problems.some((p) => p.includes('超过每章最多 12 条') && p.includes('read plot:32#连续性事实')), JSON.stringify(over));
    assert.equal(over.changed, false);

    const swap = c.applyFactEdits(
      twelve,
      [
        { op: 'remove', match: '事实1' },
        { op: 'add', statement: '新补第十二条', evidence: '林昭把偏门反锁后独自下山去了' },
      ],
      BODY,
      { chapterNo: 32 }
    );
    assert.deepEqual(swap.problems, []);
    assert.equal(swap.afterCount, c.CONTINUITY_FACT_LIMIT);
    assert.equal(swap.removed, 1);
    assert.equal(swap.added, 1);
  });

  test('撤回最后一条后返回空串；从占位新增时清掉占位行', () => {
    const one = '- 唯一一条 〔证据：「小林把北库的铜钥匙交给了小周」〕';
    const empty = c.applyFactEdits(one, [{ op: 'remove', match: '唯一一条' }], BODY, { chapterNo: 32 });
    assert.deepEqual(empty.problems, []);
    assert.equal(empty.afterCount, 0);
    assert.equal(empty.section, '');
    assert.equal(empty.changed, true);

    const fromPlaceholder = c.applyFactEdits(
      '（待补充）',
      [{ op: 'add', statement: '新事实', evidence: '小林把北库的铜钥匙交给了小周' }],
      BODY,
      { chapterNo: 32 }
    );
    assert.deepEqual(fromPlaceholder.problems, []);
    assert.equal(fromPlaceholder.section, '- 新事实 〔证据：「小林把北库的铜钥匙交给了小周」〕');
  });
});

describe('inspectMinorEditEvidence (A4 微改后的原文对照)', () => {
  const quoteModule = loadModule('src/core/model/quote.ts');
  const BASE = [
    '第 19 天，院子里照常点名。',
    '管事当众宣布，准许独自入库的人里添上小林。',
    '天黑以后各自散了。',
  ].join('\n\n');
  const QUOTE = '管事当众宣布，准许独自入库的人里添上小林。';

  test('句中否定：原句失效且给出修改前后句段与增删片段', () => {
    const current = BASE.replace('准许独自入库', '未准许独自入库');
    const r = c.inspectMinorEditEvidence(BASE, current, QUOTE);
    assert.equal(r.evidenceStands, false);
    assert.equal(r.status, 'changed');
    assert.equal(r.before, '管事当众宣布，准许独自入库的人里添上小林。');
    assert.equal(r.after, '管事当众宣布，未准许独自入库的人里添上小林。');
    assert.deepEqual(r.changes, [{ removed: '', inserted: '未' }]);
  });

  test('句后追加反转（同段与另起一段）：原句仍在，但能看到原句附近新增的反转改动', () => {
    const samePara = BASE.replace('里添上小林。', '里添上小林。管事笑了笑，说刚才只是演练，作不得数。');
    const r1 = c.inspectMinorEditEvidence(BASE, samePara, QUOTE);
    assert.equal(r1.evidenceStands, true);
    assert.equal(r1.status, 'changed');
    assert.equal(r1.before, '管事当众宣布，准许独自入库的人里添上小林。');
    assert.match(r1.after, /刚才只是演练，作不得数/);
    assert.ok(r1.changes.some((ch) => ch.inserted.includes('刚才只是演练')));

    const nextPara = BASE.replace('里添上小林。', '里添上小林。\n\n管事笑了笑，说刚才只是演练，作不得数。');
    const r2 = c.inspectMinorEditEvidence(BASE, nextPara, QUOTE);
    assert.equal(r2.evidenceStands, true);
    assert.equal(r2.status, 'changed');
    assert.match(r2.after, /刚才只是演练，作不得数/);
  });

  test('远处标点微调：原句仍在且判定为原句附近未改，不判失效', () => {
    const punct1 = BASE.replace('照常点名。', '照常点名！');
    const r1 = c.inspectMinorEditEvidence(BASE, punct1, QUOTE);
    assert.equal(r1.evidenceStands, true);
    assert.equal(r1.status, 'unchanged');
    assert.equal(r1.before, undefined);

    const punctInsert = BASE.replace('照常点名。', '照常点名。！');
    const r2 = c.inspectMinorEditEvidence(BASE, punctInsert, QUOTE);
    assert.equal(r2.evidenceStands, true);
    assert.equal(r2.status, 'unchanged');

    const punctTail = BASE.replace('各自散了。', '各自散了！');
    const r3 = c.inspectMinorEditEvidence(BASE, punctTail, QUOTE);
    assert.equal(r3.evidenceStands, true);
    assert.equal(r3.status, 'unchanged');
  });

  test('重复引文与基线缺失：明确标明无法核实', () => {
    const dupBase = `${BASE}\n\n回屋后众人又复述了一遍：管事当众宣布，准许独自入库的人里添上小林。`;
    assert.equal(quoteModule.locateAllQuotes(dupBase, QUOTE).length, 2);
    const dupCurrent = dupBase.replace('复述了一遍：管事当众宣布，准许独自入库', '复述了一遍：管事当众宣布，未准许独自入库');
    const rDup = c.inspectMinorEditEvidence(dupBase, dupCurrent, QUOTE);
    assert.equal(rDup.evidenceStands, true);
    assert.equal(rDup.status, 'ambiguousQuote');
    assert.equal(rDup.matchCount, 2);
    assert.match(rDup.unverifiedReason, /出现 2 次.*无法唯一定位/);

    const dupOnlyCurrent = `${BASE}\n\n又有人重复：${QUOTE}`;
    const rDupNow = c.inspectMinorEditEvidence(BASE, dupOnlyCurrent, QUOTE);
    assert.equal(rDupNow.status, 'ambiguousQuote');
    assert.equal(rDupNow.matchCount, 2);

    const rMissingBase = c.inspectMinorEditEvidence(undefined, BASE, QUOTE);
    assert.equal(rMissingBase.evidenceStands, true);
    assert.equal(rMissingBase.status, 'missingBaseline');
    assert.match(rMissingBase.unverifiedReason, /同步基线缺失/);

    const rMissingInBase = c.inspectMinorEditEvidence('完全无关的旧基线正文。', BASE, QUOTE);
    assert.equal(rMissingInBase.evidenceStands, true);
    assert.equal(rMissingInBase.status, 'quoteMissingInBase');
    assert.match(rMissingInBase.unverifiedReason, /同步基线中找不到/);
  });
});
