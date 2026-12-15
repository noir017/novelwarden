/**
 * 定稿：照正文反向更新这一章的细纲（带人物处境与连续性事实，证据另找）；叙事线那一步
 * （认事件每次都跑，叙事线重做）这里一条线都没有、什么都认不出，只算 1 次——它自己的断言在 features/threads.test.js；故事时间
 * 那一步（2026-10-24 重做：单独一次）也算 1 次——它自己的断言在 features/storyTimeline.test.js。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 连续性事实每条带一句正文原句，找不到依据的丢掉 | D18：证据确定性地找，不调模型 |
 * | 有细纲时拿它与正文对照着改（`REFINE_SYSTEM`，先给当前细纲再给正文） | 作者定案 3：这是修改，不是重写 |
 * | 有细纲时分区：计划区（时间地点 / 关键事件 / 看点）原样保留，梗概没明显偏离不动（不挂 ⟳），状态变更照正文 | 计划归作者与 agent，同步不膨胀细纲 |
 * | 当前细纲里的旧连续性事实不给模型 | 证据要回原文逐字校验，旧句子照抄只会抄到对不上的 |
 * | 没有细纲、或七节全空时照正文从头整理（`SUMMARY_SYSTEM`） | 拆书导入、作者手写的正文也能直接定稿 |
 * | 定稿保留 targetWords / upstreamHash / title，记 sourceHash、cast，刷新 writtenFrom | 计划那一侧的账定稿不该动；不刷 writtenFrom 正文会立刻挂 ⟳ |
 * | 旧版细纲先复制进 `.trash/` | 七节整体替换，作者要能找回原来的计划 |
 * | 带着细纲也不多调：更新细纲仍是 1 次 | 调用次数和从前写摘要那一次一样（`FINALIZE_CALLS` 不变） |
 * | 人物处境写在细纲「状态变更」里，角色卡一个字不动 | 一类信息一个写入处：卡只放不随章节变的事 |
 * | 每章 3 次：细纲、认叙事线、故事时间 | 第 4 条：预计 6–10 次（写 3–5 次、转写 3–5 次；假模型直接给 JSON 不转），不白调 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let h;
let fake;
let t;
let project;

const TEXT = [
  '雨下了一整夜。林昭推开客栈的门，檐下的灯笼被风吹得直晃。',
  '青鳞从暗处扑出来，他侧身躲开，血顺着左臂往下淌，他把袖子扎紧了。',
  '沈氏在柜台后看着他，没说话。她把那块残令收进了袖中。',
  '天亮时，林昭离开了青崖镇，往北去了。',
].join('\n\n');

const CH = (no) => `chapters/00${no}-第${no}章.md`;
const CARD = (name) => `.novelwarden/characters/${name}.md`;
/** 「更新细纲」那条规则只在 REFINE_SYSTEM 里有：拿它认出这一次是不是照着当前细纲改。 */
const REFINE_RULE = '关于「当前细纲」';

/** 给了就拿它当定稿那一次的回答（解析失败那一节）。 */
let summaryReply;
function reply(messages) {
  const system = messages[0]?.content ?? '';
  // SUMMARY_SYSTEM 与 REFINE_SYSTEM 开头同一句：两种定稿都走这一支。
  if (system.includes('建立可检索的章节档案')) {
    if (summaryReply) {
      return summaryReply;
    }
    return JSON.stringify({
      梗概: '林昭夜里在客栈遇袭，天亮后离开。',
      出场人物: [{ name: '林昭', aliases: [] }, { name: '沈氏', aliases: [] }, { name: '李叔', aliases: [] }],
      时间地点: '青崖镇，夜。',
      关键事件: ['遇袭', '离镇'],
      状态变更: '- 林昭：左臂带伤，离开青崖镇往北\n- 沈氏：收起了残令',
      连续性事实: ['林昭左臂被青鳞划伤，血流不止', '沈氏把残令收进袖中', '城主暗中投靠了魔教'],
    });
  }
  // 叙事线认事件：一条线都没有，什么都认不出。
  if (system.includes('你是小说定稿事实审查员')) {
    return JSON.stringify({ events: [], newThreads: [], newForeshadowing: [] });
  }
  // 故事时间：同一天。
  if (system.includes('你是小说的时间校对员')) {
    const no = Number(/【第(\d+)章 /.exec(messages[messages.length - 1].content)?.[1] ?? 0);
    return JSON.stringify({ times: [{ chapter: no, days: 0, reason: '紧接上一章' }] });
  }
  return '（认不出这一步）';
}

function card(name, extra = '') {
  t.write(CARD(name), `---\nname: ${name}\n---\n\n# ${name}\n\n## 身份\n\n${name}的身份\n${extra}`);
}

async function chapterNo(no) {
  project.invalidate();
  return (await project.listChapters()).find((c) => c.order === no);
}

async function failuresOf(key) {
  return (await bundle.errorLog.listActiveFailures(project))[key] ?? [];
}

/** 定稿那一次（第一次调用）发给模型的 system 与 user。 */
function finalizeCall() {
  const [system, user] = fake.calls[0];
  return { system: system.content, user: user.content };
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    registry: './src/core/llm/registry.ts',
    finalize: './src/core/features/finalize.ts',
    castState: './src/core/model/castState.ts',
    plotFile: './src/core/model/plotFile.ts',
    pipeline: './src/core/model/pipeline.ts',
    db: './src/core/runtime/db.ts',
    errorLog: './src/core/runtime/errorLog.ts',
  });
  // 多配一个模型 strong：右键「重新定稿」的确认框上为这一次换它。对话页选定的（`models` 首项）仍是 m。
  h = makeFakeHost({
    supportsVscodeLm: true,
    settings: makeSettings({
      contextWindow: 16000,
      maxOutputTokens: 1000,
      providers: [{ id: 'fake', kind: 'vscode-lm', models: [{ name: 'm' }, { name: 'strong' }] }],
    }),
  });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, { reply });
  t = await makeTempProject(bundle.project, { prefix: 'finalize', title: '定稿测试' });
  project = t.project;
  for (const no of [1, 2, 3]) {
    t.write(CH(no), `# 第${no}章\n\n${TEXT}\n`);
  }
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('定稿：没有细纲时照正文整理一份，带连续性事实', () => {
  let outcome;
  let plotText;

  before(async () => {
    card('林昭', '\n## 我的笔记\n\n作者自己加的一节\n');
    card('沈氏');
    fake.reset();
    outcome = await bundle.finalize.finalizeChapter(project, await chapterNo(2));
    plotText = t.read('.novelwarden/summaries/002-第2章.md');
  });

  test('一共 3 次：细纲一次、认叙事线一次、故事时间一次（人物处境就在细纲里，不另调）', () => {
    assert.equal(fake.callCount(), 3);
  });

  test('outcome 记的调用次数与实际一致', () => {
    assert.equal(outcome.calls, 3);
  });

  test('没有细纲：用 SUMMARY_SYSTEM，不带「当前细纲」那段规则', () => {
    assert.ok(!finalizeCall().system.includes(REFINE_RULE));
  });

  test('没有细纲：user 消息请模型照正文整理细纲', () => {
    assert.match(finalizeCall().user, /请为下面这一章整理细纲。\n\n【第2章 第2章】\n\n/);
  });

  test('每条事实都带一句正文原句', () => {
    assert.match(plotText, /## 连续性事实\n\n- 林昭左臂被青鳞划伤，血流不止 〔证据：「[^」]*左臂[^」]*」〕/);
    assert.match(plotText, /- 沈氏把残令收进袖中 〔证据：「她把那块残令收进了袖中。」〕/);
  });

  test('找不到依据的事实丢掉，并报出来', () => {
    assert.doesNotMatch(plotText, /城主/);
    assert.deepEqual(outcome.summary.dropped, ['城主暗中投靠了魔教']);
    assert.match(bundle.finalize.describeFinalize(2, outcome), /1 条在正文里找不到依据/);
  });

  test('原来没有细纲：没有东西进回收站，完成提示说「整理了一份」', () => {
    assert.equal(outcome.summary.trashed, undefined);
    assert.match(bundle.finalize.describeFinalize(2, outcome), /^第 2 章已同步：细纲照正文整理了一份，2 条连续性事实/);
  });

  test('读回来：细纲的「连续性事实」一节带着证据', async () => {
    project.invalidate();
    const plot = await project.getPlot(2);
    assert.match(plot.sections.连续性事实, /证据/);
  });

  test('读回来：这一章算定稿过（sourceHash 对得上正文）', async () => {
    const chapter = await chapterNo(2);
    assert.ok(await project.finalizedPlotOf(chapter));
  });
});

describe('定稿：人物处境只写在细纲里', () => {
  test('细纲「状态变更」一人一行', () => {
    assert.match(t.read('.novelwarden/summaries/002-第2章.md'), /## 状态变更\n\n- 林昭：左臂带伤，离开青崖镇往北\n- 沈氏：收起了残令\n/);
  });

  test('角色卡一个字不动：卡上没有「当前状态」，也没有状态的账', () => {
    const text = t.read(CARD('林昭'));
    assert.equal(text, '---\nname: 林昭\n---\n\n# 林昭\n\n## 身份\n\n林昭的身份\n\n## 我的笔记\n\n作者自己加的一节\n');
  });

  test('此刻的处境从细纲现算', async () => {
    project.invalidate();
    const plots = await project.listPlots();
    assert.deepEqual(bundle.castState.stateOf(['林昭'], plots, Infinity), { chapter: 2, text: '左臂带伤，离开青崖镇往北' });
  });
});

describe('定稿：失败挂在出错的东西上', () => {
  // 试跑报告第 11 条：批量写章没写够八成停在这一章，挂在细纲上的黄 ❗ 只有批量把这一章写成才清，单章定稿之后一直挂着。
  test('批量停在这一章挂在细纲上的黄 ❗：单章定稿之后收掉', async () => {
    const plotRel = '.novelwarden/summaries/003-第3章.md';
    await bundle.errorLog.recordFailure(project, {
      scope: '流水线',
      targetKind: 'plot',
      targetKey: plotRel,
      severity: 'warn',
      op: 'manuscript',
      message: '批量写章：这一章写进去了，但只写到 1957 / 3000 字，不到目标的八成',
      detail: '批量在这一章停下，没有同步，也没有往下写。',
    });
    assert.equal((await failuresOf(plotRel)).length, 1);
    await bundle.finalize.finalizeChapter(project, await chapterNo(3));
    assert.deepEqual(await failuresOf(plotRel), []);
  });
});

describe('定稿：有细纲时照正文反向更新它', () => {
  const PLAN_REL = '.novelwarden/summaries/004-夜雨.md';
  const PLAN = [
    '---',
    'no: 4',
    'title: 夜雨',
    'targetWords: 2400',
    'upstreamHash: 0a1b2c3d4e5f6789',
    'writtenFrom: 1111111111111111',
    'factCheckOk: true',
    'generatedBy: novelwarden',
    '---',
    '',
    '# 第4章 夜雨',
    '',
    '## 梗概',
    '',
    '林昭冒雨投宿客栈，夜里遭青鳞伏击，天亮前独自离镇。',
    '',
    '## 出场人物',
    '',
    '林昭、沈氏',
    '',
    '## 时间地点',
    '',
    '青崖镇客栈，雨夜。',
    '',
    '## 关键事件',
    '',
    '林昭投宿；青鳞夜袭，林昭负伤；沈氏收起残令；天亮离镇。',
    '',
    '## 看点',
    '',
    '- 青鳞从暗处扑出来的那一下。',
    '',
    '## 状态变更',
    '',
    '（待补充）',
    '',
    '## 连续性事实',
    '',
    '- 林昭在客栈留下了佩剑 〔证据：「他把佩剑留在了柜台上」〕',
    '',
  ].join('\n');

  let outcome;
  let chapter;
  let plot;

  before(async () => {
    t.write('chapters/004-夜雨.md', `# 夜雨\n\n${TEXT}\n`);
    t.write(PLAN_REL, PLAN);
    fake.reset();
    chapter = await chapterNo(4);
    outcome = await bundle.finalize.finalizeChapter(project, chapter);
    project.invalidate();
    plot = await project.getPlot(4);
  });

  test('用 REFINE_SYSTEM：带着「当前细纲」那段规则', () => {
    assert.ok(finalizeCall().system.includes(REFINE_RULE));
  });

  test('REFINE_SYSTEM 是在 SUMMARY_SYSTEM 后面接一段：字段与规则一字不差', () => {
    assert.ok(finalizeCall().system.startsWith('你是小说编辑，负责为长篇小说建立可检索的章节档案。'));
  });

  test('user 消息先给当前细纲：标题是【第4章 夜雨 · 当前细纲】，后面接着它的小节', () => {
    assert.match(
      finalizeCall().user,
      /请照下面这一章的正文，把它的当前细纲改成正文实际写成的样子。\n\n【第4章 夜雨 · 当前细纲】\n\n## 梗概\n林昭冒雨投宿客栈，夜里遭青鳞伏击，天亮前独自离镇。\n\n## 出场人物\n林昭、沈氏\n/
    );
  });

  test('当前细纲之后才是正文：【第4章 夜雨 · 正文】', () => {
    const { user } = finalizeCall();
    const planAt = user.indexOf('【第4章 夜雨 · 当前细纲】');
    const proseAt = user.indexOf('【第4章 夜雨 · 正文】\n\n雨下了一整夜。');
    assert.ok(planAt >= 0 && proseAt > planAt, user);
  });

  test('当前细纲只给填了的小节：占位的「状态变更」不给', () => {
    assert.doesNotMatch(finalizeCall().user, /## 状态变更/);
  });

  test('旧的连续性事实不给模型：它要照正文重新摘、证据重新校验', () => {
    assert.doesNotMatch(finalizeCall().user, /佩剑/);
  });

  test('细纲落回原来那份文件，不另起一份', () => {
    assert.equal(outcome.summary.relPath, PLAN_REL);
  });

  test('梗概照正文改写了（模型交的是改写的一句）：收新的那一句', () => {
    assert.equal(plot.sections.梗概, '林昭夜里在客栈遇袭，天亮后离开。');
  });

  test('计划区（时间地点 / 关键事件 / 看点）原样保留：模型照正文改的、扩写的都不收', () => {
    assert.deepEqual(
      { 时间地点: plot.sections.时间地点, 关键事件: plot.sections.关键事件, 看点: plot.sections.看点 },
      { 时间地点: '青崖镇客栈，雨夜。', 关键事件: '林昭投宿；青鳞夜袭，林昭负伤；沈氏收起残令；天亮离镇。', 看点: '- 青鳞从暗处扑出来的那一下。' }
    );
  });

  test('协作区照正文：状态变更换成模型照正文写的', () => {
    assert.equal(plot.sections.状态变更, '- 林昭：左臂带伤，离开青崖镇往北\n- 沈氏：收起了残令');
  });

  test('REFINE_SYSTEM 写明分区：计划区写「（保留计划）」、梗概没明显偏离不改、状态变更只写变了的人', () => {
    const { system } = finalizeCall();
    assert.ok(system.includes('计划区「时间地点」「关键事件」「看点」') && system.includes('（保留计划）'), system.slice(-600));
    assert.ok(system.includes('正文没有明显偏离当前细纲的计划'), system.slice(-600));
    assert.ok(system.includes('每行 50 字以内') && system.includes('处境没变的人不要重抄'), system);
  });

  // 梗概照正文改了（它就是大纲里这一章那一条）：记过的上游指纹刷成新梗概的，不然一定稿就挂 ⟳。
  test('保留计划那一侧的账：标题、目标字数；上游指纹刷成新梗概的', () => {
    assert.deepEqual(
      { title: plot.title, targetWords: plot.targetWords, upstreamHash: plot.upstreamHash },
      { title: '夜雨', targetWords: 2400, upstreamHash: bundle.plotFile.plotSynopsisHash('林昭夜里在客栈遇袭，天亮后离开。') }
    );
  });

  test('写前冲突检查的放行（factCheckOk）原样留着', () => {
    assert.equal(plot.factCheckOk, true);
  });

  test('sourceHash 记的是正文的 contentHash：这一章算定稿过', () => {
    assert.equal(plot.sourceHash, chapter.contentHash);
  });

  test('writtenFrom 刷成更新之后的内容指纹：正文不会因为定稿立刻挂 ⟳', () => {
    assert.equal(plot.writtenFrom, bundle.plotFile.plotContentHash(plot));
  });

  test('writtenFrom 不再是原来那一版的', () => {
    assert.notEqual(plot.writtenFrom, '1111111111111111');
  });

  test('cast 记下实际出场：frontmatter 里一项一人', () => {
    assert.match(t.read(PLAN_REL), /^cast: \[林昭, 沈氏, 李叔\]$/m);
  });

  test('读回来的出场人物取 cast（定稿过的是实际出场）', () => {
    assert.deepEqual(plot.characters, ['林昭', '沈氏', '李叔']);
  });

  test('旧版先复制一份进 .novelwarden/.trash/，原样一个字节不差', () => {
    assert.equal(t.read(`.novelwarden/.trash/${PLAN_REL}`), PLAN);
  });

  test('outcome 报出旧版在回收站里的位置', () => {
    assert.equal(outcome.summary.trashed, `.novelwarden/.trash/${PLAN_REL}`);
  });

  test('完成提示说「旧版已放进回收站」', () => {
    assert.match(
      bundle.finalize.describeFinalize(4, outcome),
      /^第 4 章已同步：细纲照正文更新（旧版已放进回收站），2 条连续性事实/
    );
  });

  test('带着细纲也不多调：更新细纲 1 次、认叙事线 1 次、故事时间 1 次，一共 3 次', () => {
    assert.equal(fake.callCount(), 3);
  });

  test('outcome 记的调用次数与实际一致', () => {
    assert.equal(outcome.calls, 3);
  });

  // 2026-10-25 起每一次写完都转写一次（low / high 翻倍），转写不合格各重转一次（max 再加一份）。
  test('定稿的次数估算：写 3–5 次、转写 3–5 次，最多 15 次（叙事线重做：认事件每次都跑；故事时间单独一次）', () => {
    const { low, high, max } = bundle.pipeline.FINALIZE_CALLS;
    assert.deepEqual({ low, high, max }, { low: 6, high: 8, max: 12 });
  });

  test('再定稿一次：回收站里同名的旧版不被覆盖，新的一份加 -2', async () => {
    fake.reset();
    const again = await bundle.finalize.finalizeChapter(project, chapter);
    assert.equal(again.summary.trashed, '.novelwarden/.trash/.novelwarden/summaries/004-夜雨-2.md');
  });
});

describe('定稿：正文没明显偏离计划，模型写「（保留计划）」', () => {
  const REL = '.novelwarden/summaries/007-晨雾.md';
  const SYNOPSIS = '林昭在晨雾里出镇，沈氏送到渡口。';
  let plot;

  before(async () => {
    t.write('chapters/007-晨雾.md', `# 晨雾\n\n${TEXT}\n`);
    t.write(
      REL,
      `---\nno: 7\ntitle: 晨雾\nupstreamHash: ${bundle.plotFile.plotSynopsisHash(SYNOPSIS)}\n---\n\n# 第7章 晨雾\n\n## 梗概\n\n${SYNOPSIS}\n\n## 时间地点\n\n清晨，渡口。\n\n## 关键事件\n\n- 出镇\n- 渡口告别\n`
    );
    summaryReply = JSON.stringify({
      梗概: '（保留计划）',
      出场人物: [{ name: '林昭', aliases: [] }],
      时间地点: '（保留计划）',
      关键事件: '（保留计划）',
      看点: ['- 沈氏回头那一眼'],
      状态变更: '- 林昭：出了青崖镇',
      连续性事实: ['林昭左臂被青鳞划伤，血流不止'],
    });
    fake.reset();
    try {
      await bundle.finalize.finalizeChapter(project, await chapterNo(7));
    } finally {
      summaryReply = undefined;
    }
    project.invalidate();
    plot = await project.getPlot(7);
  });

  test('梗概一个字不动，上游指纹也就不变（不挂 ⟳）', () => {
    assert.equal(plot.sections.梗概, SYNOPSIS);
    assert.equal(plot.upstreamHash, bundle.plotFile.plotSynopsisHash(SYNOPSIS));
  });

  test('计划区原样；计划里空着的看点收模型照正文写的', () => {
    assert.equal(plot.sections.时间地点, '清晨，渡口。');
    assert.equal(plot.sections.关键事件, '- 出镇\n- 渡口告别');
    assert.equal(plot.sections.看点, '- 沈氏回头那一眼');
  });

  test('照样算同步过：记上 sourceHash，连续性事实照正文生成', async () => {
    assert.equal(plot.sourceHash, (await chapterNo(7)).contentHash);
    assert.ok(plot.sections.连续性事实.includes('林昭左臂被青鳞划伤'), plot.sections.连续性事实);
  });
});

describe('定稿：细纲只起了个头（七节全空）时照正文从头整理', () => {
  const SHELL_REL = '.novelwarden/summaries/005-空壳.md';

  before(async () => {
    t.write('chapters/005-空壳.md', `# 空壳\n\n${TEXT}\n`);
    t.write(
      SHELL_REL,
      '---\nno: 5\ntitle: 空壳\ntargetWords: 1800\ngeneratedBy: novelwarden\n---\n\n# 第5章 空壳\n\n' +
        ['梗概', '出场人物', '时间地点', '关键事件', '看点', '状态变更', '连续性事实']
          .map((k) => `## ${k}\n\n（待补充）`)
          .join('\n\n') +
        '\n'
    );
    fake.reset();
    await bundle.finalize.finalizeChapter(project, await chapterNo(5));
  });

  test('用 SUMMARY_SYSTEM：空壳不算「当前细纲」', () => {
    assert.ok(!finalizeCall().system.includes(REFINE_RULE));
  });

  test('user 消息请模型照正文整理细纲，不带「当前细纲」那一块', () => {
    assert.match(finalizeCall().user, /^请为下面这一章整理细纲。\n\n【第5章 空壳】\n\n雨下了一整夜。/m);
  });

  test('照样落回那份空壳，目标字数留着', async () => {
    project.invalidate();
    const plot = await project.getPlot(5);
    assert.deepEqual({ relPath: plot.relPath, targetWords: plot.targetWords }, { relPath: SHELL_REL, targetWords: 1800 });
  });
});

// 真实模型试跑里撞上的：定稿那次回答没解析开时，从前把整段原文塞进「梗概」、其余七节写成占位，
// 还记上 sourceHash——细纲被毁、这一章却显示已定稿。现在解析不了就报失败，细纲一个字不动。
describe('定稿：模型返回解析不了', () => {
  const PLAN_REL = '.novelwarden/summaries/006-雾巷.md';
  const PLAN =
    '---\nno: 6\ntitle: 雾巷\ntargetWords: 2000\nupstreamHash: 0a1b2c3d4e5f6789\ngeneratedBy: novelwarden\n---\n\n# 第6章 雾巷\n\n' +
    '## 梗概\n\n林昭在雾巷里甩掉跟踪的人。\n\n## 关键事件\n\n- 林昭发现有人跟踪\n- 他钻进雾巷甩掉对方\n';
  let error;

  before(async () => {
    t.write('chapters/006-雾巷.md', `# 雾巷\n\n${TEXT}\n`);
    t.write(PLAN_REL, PLAN);
    summaryReply = '好的，这一章主要写了林昭在客栈遇袭然后离开，整体节奏紧凑。';
    fake.reset();
    try {
      await bundle.finalize.finalizeChapter(project, await chapterNo(6));
    } catch (err) {
      error = err;
    }
    summaryReply = undefined;
  });

  test('报失败，不当成定稿完成', () => {
    assert.ok(error && /同步失败/.test(error.message), String(error));
  });

  test('细纲一个字都没动', () => {
    assert.equal(t.read(PLAN_REL), PLAN);
  });

  test('这一章不算定稿过：细纲上没有 sourceHash', async () => {
    project.invalidate();
    assert.ok(!(await project.getPlot(6)).sourceHash);
  });

  test('失败挂在章节上，说明细纲没有改动', async () => {
    const marks = await failuresOf('chapters/006-雾巷.md');
    assert.ok(marks.some((m) => /无法解析/.test(m.message) && /细纲没有改动/.test(m.detail ?? '')), JSON.stringify(marks));
  });
});

// 工程页章节右键「定稿」「重新定稿」（2026-10-23 作者要的）：先弹确认框，模型下拉框打开时选着对话页那个，可以为这一次换一个。
describe('工程页章节右键「定稿」「重新定稿」：先问这一次用哪个模型', () => {
  const PLOT_REL = '.novelwarden/summaries/001-第1章.md';
  /** 这一次的调用都交给了谁。 */
  const refsUsed = () => [...new Set(fake.calls.map((m) => m.ref))];

  // 先同步过一次：右键上写的是「重新同步」。
  before(async () => {
    await bundle.finalize.finalizeChapter(project, await chapterNo(1));
  });

  test('取消：不调模型，细纲一个字不动', async () => {
    const plot = t.read(PLOT_REL);
    h.expect();
    fake.reset();
    assert.equal(await bundle.finalize.askFinalizeChapterTask(project, await chapterNo(1)), 0);
    assert.equal(fake.callCount(), 0);
    assert.equal(t.read(PLOT_REL), plot);
  });

  test('确认框报次数、只有一颗「重新定稿」；模型缺省是对话页那个，带详细度下拉框', () => {
    const [c] = h.confirms;
    assert.deepEqual(c.actions, ['重新同步']);
    assert.match(c.message, /^重新同步第 1 章《.+》：.*预计 6–8 次调用，最多 12 次。$/);
    // 转写那一档单列一行（不跟这一次挑的模型）。
    assert.ok(c.call.fixed?.some((f) => f.startsWith('转写') && f.endsWith('（不跟这一次挑的模型）')), JSON.stringify(c.call));
    assert.equal(c.call.model, 'fake/m');
    assert.ok(c.call.contextDetail, JSON.stringify(c.call));
    assert.ok(c.call.models.some((m) => m.ref === 'fake/strong'), JSON.stringify(c.call.models));
  });

  test('换一个模型：这一次的每次调用都用它，完成提示照旧', async () => {
    h.expect({ action: '重新同步', choice: { model: 'fake/strong' } });
    fake.reset();
    const calls = await bundle.finalize.askFinalizeChapterTask(project, await chapterNo(1));
    assert.ok(calls >= 2, String(calls));
    assert.equal(calls, fake.callCount());
    assert.deepEqual(refsUsed(), ['fake/strong']);
    assert.ok(h.toasts.some((x) => x.includes('第 1 章已同步')), h.toasts.join('|'));
  });

  // 没定稿、或定稿之后正文又改过的章，右键上写的是「定稿」：确认框上那颗按钮也是。
  test('定稿之后正文又改过：确认框上那颗按钮是「定稿」', async () => {
    t.write(CH(1), `# 第1章\n\n${TEXT}\n\n又补了一句。\n`);
    h.expect();
    fake.reset();
    await bundle.finalize.askFinalizeChapterTask(project, await chapterNo(1));
    assert.deepEqual(h.confirms[0].actions, ['同步']);
    assert.match(h.confirms[0].message, /^同步第 1 章/);
    assert.equal(fake.callCount(), 0);
  });

  test('下拉框不动直接点：用对话页那个', async () => {
    h.expect('同步');
    fake.reset();
    await bundle.finalize.askFinalizeChapterTask(project, await chapterNo(1));
    assert.ok(fake.callCount() >= 2, String(fake.callCount()));
    assert.deepEqual(refsUsed(), ['fake/m']);
  });
});
