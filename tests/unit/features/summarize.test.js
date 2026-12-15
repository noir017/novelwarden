/**
 * 定稿解析的两层：JSON → Markdown 小节；两层都不中就什么都不收。
 * 迁自 scripts/smoke.js 的 `== summarize.ts · parseSummaryResponse ==` 一节。
 *
 * 能解析的一定要解析出来：解析失败等于这一章的连续性事实与出场人物进不了上下文。
 * 解析不了的一个字都不收：定稿写回的是这一章的细纲，把没解析开的原文塞进去等于毁掉作者的计划。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { ROOT, loadModule } = require('../../helpers/load');

const SAMPLE = path.join(ROOT, 'sample-novel');

const JSON_REPLY = JSON.stringify({
  梗概: '林昭进镇。',
  出场人物: [{ name: '林昭', aliases: ['阿昭'] }, { name: '李叔', aliases: [] }],
  时间地点: '傍晚，镇口',
  关键事件: ['递上令牌', '掌柜多看了他两眼'],
  状态变更: '',
});

const STANDARD_MD = `## 梗概\n\n林昭进镇。\n\n## 出场人物\n\n林昭、李叔\n\n## 时间地点\n\n傍晚，镇口\n\n## 关键事件\n\n- 递上令牌\n\n## 状态变更\n\n无`;

describe('summarize.ts · parseSummaryResponse', () => {
  let sum;
  before(() => {
    sum = loadModule('src/core/features/summarize.ts');
  });

  describe('第一层：JSON 路径（现在的提示词要求的形状）', () => {
    let j;
    before(() => {
      j = sum.parseSummaryResponse(JSON_REPLY);
    });

    test('JSON：解析梗概', () => {
      assert.equal(j.sections.梗概, '林昭进镇。');
    });

    test('JSON：数组小节渲染成列表', () => {
      assert.equal(j.sections.关键事件, '- 递上令牌\n- 掌柜多看了他两眼');
    });

    test('JSON：空字段为空串而非「无」', () => {
      assert.equal(j.sections.状态变更, '');
    });

    // 四期：连续性事实是字符串数组，解析成一条一行；证据在定稿时另挂（summarizeChapter）。
    test('JSON：连续性事实一条一行；老提示词没有这一项时是空的', () => {
      const withFacts = sum.parseSummaryResponse(JSON.stringify({ ...JSON.parse(JSON_REPLY), 连续性事实: ['林昭左臂受伤', '李叔认出了令牌'] }));
      assert.equal(withFacts.sections.连续性事实, '- 林昭左臂受伤\n- 李叔认出了令牌');
      assert.equal(j.sections.连续性事实, '');
    });

    test('JSON：看点一条一行；老摘要没有这一项时是空的', () => {
      const withHighlight = sum.parseSummaryResponse(JSON.stringify({ ...JSON.parse(JSON_REPLY), 看点: ['掌柜当众认出令牌，满堂哗然', '李叔为何变了脸色'] }));
      assert.equal(withHighlight.sections.看点, '- 掌柜当众认出令牌，满堂哗然\n- 李叔为何变了脸色');
      assert.equal(j.sections.看点, '');
    });

    test('JSON：出场人物结构化', () => {
      assert.equal(j.cast.length, 2, JSON.stringify(j.cast));
      assert.equal(j.cast[0].name, '林昭', JSON.stringify(j.cast));
    });

    test('JSON：保留 cast 别名', () => {
      assert.equal(j.cast[0].aliases[0], '阿昭');
    });

    // 出场人物小节从 cast 渲染回来，两者始终一致。
    test('JSON：出场人物小节由 cast 渲染', () => {
      assert.equal(j.sections.出场人物, '林昭(阿昭)、李叔');
    });

    test('JSON：代码块包裹', () => {
      assert.equal(sum.parseSummaryResponse('```json\n' + JSON_REPLY + '\n```').sections.梗概, '林昭进镇。');
    });

    test('JSON：前后有废话', () => {
      assert.equal(sum.parseSummaryResponse('好的：\n' + JSON_REPLY + '\n以上。').cast.length, 2);
    });

    // 出场人物写成字符串（模型没照做）也要收下。
    test('JSON：出场人物写成字符串也解析', () => {
      const loose = sum.parseSummaryResponse('{"梗概":"x","出场人物":"林昭、沈氏","关键事件":[]}');
      assert.equal(loose.cast.length, 2, JSON.stringify(loose.cast));
      assert.equal(loose.cast[1].name, '沈氏', JSON.stringify(loose.cast));
    });

    // 正文里夹着作者笔记时模型会把称谓当名字：换成别名里的真名，同一个人并成一条，光一个称谓的不列。
    test('JSON：出场人物里的剧作称谓换成真名', () => {
      const labeled = sum.parseSummaryResponse(
        JSON.stringify({
          梗概: 'x',
          关键事件: ['甲'],
          出场人物: [{ name: '林昭', aliases: [] }, { name: '主角', aliases: ['林昭', '阿昭'] }, { name: '反派', aliases: [] }],
        })
      );
      assert.deepEqual(labeled.cast, [{ name: '林昭', aliases: ['阿昭'] }]);
      assert.equal(labeled.sections.出场人物, '林昭(阿昭)');
    });

    // 语法合法但不相干的 JSON 不能被认成一份细纲：降级到小节解析也拿不到东西，七节全空，
    // 定稿那一步据此报失败、细纲不动。
    test('JSON：不相干的 JSON 不被当成细纲', () => {
      const irrelevant = sum.parseSummaryResponse('{"text":"模型答非所问"}');
      assert.ok(Object.values(irrelevant.sections).every((v) => v === ''), JSON.stringify(irrelevant.sections));
    });

    // 真实模型试跑里撞上的：数组最后一项后面多一个逗号。JSON.parse 不认，自己去掉再解析。
    test('JSON：尾逗号去掉再解析', () => {
      const trailing = sum.parseSummaryResponse('{"梗概":"沈安回镇。","关键事件":["遇见云娘，",\n  "决定同行。",\n],"出场人物":[{"name":"沈安","aliases":[]},],}');
      assert.equal(trailing.sections.梗概, '沈安回镇。');
      assert.equal(trailing.sections.关键事件, '- 遇见云娘，\n- 决定同行。');
      assert.equal(trailing.cast.length, 1, JSON.stringify(trailing.cast));
    });

    // 同上：模型把六小节写成 markdown 但外面裹了个 JSON 壳时，仍要拿到小节。
    test('JSON：壳外的小节仍能解析', () => {
      const wrapped = sum.parseSummaryResponse('{"summary": "x"}\n\n## 梗概\n\n林昭进镇。\n\n## 关键事件\n\n- 递上令牌');
      assert.equal(wrapped.sections.梗概, '林昭进镇。');
    });
  });

  describe('第二层：Markdown 降级（旧格式 / 模型不听话 / 作者手改）', () => {
    let parsed;
    before(() => {
      parsed = sum.parseSummaryResponse(STANDARD_MD);
    });

    test('降级：解析标准六小节', () => {
      assert.equal(parsed.sections.梗概, '林昭进镇。');
      assert.equal(parsed.sections.出场人物, '林昭、李叔');
    });

    test('降级：关键事件保留列表', () => {
      assert.equal(parsed.sections.关键事件, '- 递上令牌');
    });

    // 没有结构化 cast 时从「出场人物」小节文本反解，角色页不该因此少人。
    test('降级：从小节文本反解出场人物', () => {
      assert.equal(parsed.cast.length, 2, JSON.stringify(parsed.cast));
      assert.equal(parsed.cast[0].name, '林昭', JSON.stringify(parsed.cast));
    });

    test('降级：剥离代码块围栏', () => {
      assert.equal(sum.parseSummaryResponse('```markdown\n' + STANDARD_MD + '\n```').sections.梗概, '林昭进镇。');
    });

    test('降级：行内写法兜底', () => {
      const inline = sum.parseSummaryResponse('梗概：林昭进镇。\n出场人物：林昭、李叔\n关键事件：递上令牌');
      assert.equal(inline.sections.梗概, '林昭进镇。');
      assert.equal(inline.sections.出场人物, '林昭、李叔');
    });

    test('降级：加粗行内写法兜底', () => {
      assert.equal(sum.parseSummaryResponse('**梗概**：林昭进镇。\n**出场人物**：林昭').sections.梗概, '林昭进镇。');
    });
  });

  describe('两层都不中：什么都不收', () => {
    test('完全无结构时七节全空（定稿报失败，细纲不动）', () => {
      const none = sum.parseSummaryResponse('模型胡说了一通完全没有结构的内容。');
      assert.ok(Object.values(none.sections).every((v) => v === ''), JSON.stringify(none.sections));
    });

    test('无结构时 cast 为空', () => {
      assert.equal(sum.parseSummaryResponse('模型胡说了一通完全没有结构的内容。').cast.length, 0);
    });

    // 「无」这类占位不是人名。
    test('降级：出场人物写「无」不产生假人', () => {
      assert.equal(sum.parseSummaryResponse('## 梗概\n\nx\n\n## 出场人物\n\n无').cast.length, 0);
    });
  });

  describe('真实示例摘要文件', () => {
    let realParsed;
    before(() => {
      const real = fs.readFileSync(path.join(SAMPLE, '.novelwarden/summaries/002-客栈里的女人.md'), 'utf8');
      const md = loadModule('src/core/model/markdown.ts');
      realParsed = sum.parseSummaryResponse(md.parseMarkdown(real).body);
    });

    test('解析真实摘要文件', () => {
      assert.ok(realParsed.sections.出场人物.includes('沈氏'), realParsed.sections.出场人物);
    });

    test('真实摘要的关键事件非空；没有「新增伏笔」这一节了（叙事线二期）', () => {
      assert.ok(realParsed.sections.关键事件.length > 10);
      assert.ok(!('新增伏笔' in realParsed.sections));
    });

    test('真实摘要能反解出出场人物', () => {
      assert.ok(realParsed.cast.some((c) => c.name === '沈氏'), JSON.stringify(realParsed.cast));
    });
  });
});

/**
 * 同步时细纲分区合并（`mergePlanSections`）：计划区原样保留、梗概没明显偏离不动、改写也截到 150 字。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 计划里有内容的时间地点 / 关键事件 / 看点原样留下，模型写什么都不收；计划空着的那一节才收模型的 | 计划归作者与 agent，同步不重写、不扩写（不膨胀） |
 * | 梗概：模型写「保留计划」、写空、只差标点空格时留计划那一句；真改写了才收 | 正文没明显偏离就不动 |
 * | 模型改写的梗概超 150 字在句末截断；作者自己写的超长梗概不截 | 控长只管机器写的 |
 * | 其余各节照模型；误写在别处的「保留计划」换回计划那一节 | 协作区照正文更新 |
 */
describe('summarize.ts · mergePlanSections（细纲分区）', () => {
  let sum;
  const sections = (o) => ({ 梗概: '', 出场人物: '', 时间地点: '', 关键事件: '', 看点: '', 状态变更: '', 连续性事实: '', ...o });
  const PLAN = sections({
    梗概: '林昭冒雨投宿客栈，夜里遭青鳞伏击，天亮前独自离镇。',
    出场人物: '林昭、沈氏',
    时间地点: '青崖镇客栈，雨夜。',
    关键事件: '- 林昭投宿\n- 青鳞夜袭，林昭负伤',
    看点: '- 青鳞从暗处扑出来的那一下。',
    状态变更: '（待补充）',
  });

  before(() => {
    sum = loadModule('src/core/features/summarize.ts');
  });

  test('计划区有内容：原样保留，模型扩写的、照正文改写的都不收', () => {
    const fresh = sections({
      梗概: '（保留计划）',
      时间地点: '青崖镇客栈，雨夜三更到天亮。',
      关键事件: '- 林昭投宿\n- 掌柜多看了他两眼\n- 青鳞夜袭\n- 林昭负伤\n- 沈氏收起残令\n- 天亮离镇',
      看点: '（保留计划）',
      状态变更: '- 林昭：左臂带伤，离开青崖镇往北',
      连续性事实: '- 林昭左臂被划伤',
    });
    const { sections: out, notes } = sum.mergePlanSections(PLAN, fresh);
    assert.equal(out.时间地点, PLAN.时间地点);
    assert.equal(out.关键事件, PLAN.关键事件);
    assert.equal(out.看点, PLAN.看点);
    assert.equal(out.状态变更, '- 林昭：左臂带伤，离开青崖镇往北');
    assert.equal(out.连续性事实, '- 林昭左臂被划伤');
    assert.ok(notes.some((n) => n.includes('计划区原样保留：时间地点、关键事件、看点')), notes.join('；'));
  });

  test('计划里空着的计划区小节：收模型照正文写的；模型写了「保留计划」就照计划那一节（这里是「无」）', () => {
    const plan = sections({ 梗概: '计划。', 关键事件: '- 甲', 看点: '（待补充）', 时间地点: '无' });
    const { sections: out } = sum.mergePlanSections(plan, sections({ 梗概: '计划。', 关键事件: '- 乙', 看点: '- 章末吊着的那一下', 时间地点: '（保留计划）' }));
    assert.equal(out.关键事件, '- 甲');
    assert.equal(out.看点, '- 章末吊着的那一下');
    assert.equal(out.时间地点, '无');
  });

  test('梗概：模型写「保留计划」/ 写空 / 只差标点空格，都原样留下计划那一句', () => {
    for (const now of ['（保留计划）', '保留计划', '', '无', '林昭冒雨投宿客栈 夜里遭青鳞伏击，天亮前独自离镇']) {
      const { sections: out } = sum.mergePlanSections(PLAN, sections({ 梗概: now, 关键事件: '（保留计划）' }));
      assert.equal(out.梗概, PLAN.梗概, JSON.stringify(now));
    }
  });

  test('梗概：正文明显偏离时收模型改写的', () => {
    const { sections: out } = sum.mergePlanSections(PLAN, sections({ 梗概: '林昭在客栈识破埋伏，反手擒下青鳞，留在镇上等沈氏。' }));
    assert.equal(out.梗概, '林昭在客栈识破埋伏，反手擒下青鳞，留在镇上等沈氏。');
  });

  test('模型改写的梗概超过 150 字：在上限内最后一个句末标点处截断', () => {
    const long = `${'林昭冒雨赶路，'.repeat(15)}终于进了镇。${'他又累又饿，'.repeat(10)}`;
    const { sections: out, notes } = sum.mergePlanSections(PLAN, sections({ 梗概: long }));
    assert.ok(Array.from(out.梗概).length <= 150, out.梗概);
    assert.ok(out.梗概.endsWith('终于进了镇。'), out.梗概);
    assert.ok(notes.some((n) => n.startsWith('梗概超过 150 字')), notes.join('；'));
    // 没有计划（拆书导入）也一样截。
    assert.ok(Array.from(sum.mergePlanSections(undefined, sections({ 梗概: long })).sections.梗概).length <= 150);
  });

  test('作者自己写的超长梗概（计划）不截', () => {
    const plan = sections({ 梗概: '长'.repeat(200) });
    assert.equal(sum.mergePlanSections(plan, sections({ 梗概: '（保留计划）' })).sections.梗概, '长'.repeat(200));
  });

  test('没有计划：「保留计划」落空成空串，别的照模型', () => {
    const { sections: out } = sum.mergePlanSections(undefined, sections({ 梗概: '照正文写的。', 关键事件: '- 甲', 看点: '（保留计划）' }));
    assert.deepEqual([out.梗概, out.关键事件, out.看点], ['照正文写的。', '- 甲', '']);
  });

  test('clampSynopsis：句末标点太靠前（不到一半）就按字数硬截；没超原样', () => {
    assert.equal(sum.clampSynopsis('短。'), '短。');
    const hard = `开头。${'字'.repeat(200)}`;
    assert.equal(Array.from(sum.clampSynopsis(hard)).length, 150);
  });

  test('isKeepPlanMark 认几种写法，正常句子不认', () => {
    for (const x of ['（保留计划）', '(保留计划)', '保留计划', '【保留原样】', '保留。']) {
      assert.ok(sum.isKeepPlanMark(x), x);
    }
    assert.ok(!sum.isKeepPlanMark('林昭保留了计划'));
  });
});
