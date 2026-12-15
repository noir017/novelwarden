/**
 * `write` 守住的那几条边界（设计稿 6.2、6.3、6.4、第 7 节）：
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 覆盖一份已同步的细纲（整份或一节）：sourceHash / cast / writtenFrom 不丢，这一章仍是「已同步」；content 里伪造的不算 | 从前整份覆盖会把这一章打回「待同步」，写个 sourceHash 又能伪造同步 |
 * | 整份覆盖细纲时 content 没写设定 / 叙事线 / 故事时间，沿用磁盘那份 | 这三节在不在表示同步时判过没有 |
 * | 连续性事实是档案区：按节写、整份覆盖改它或写空、edit 改字或删节都拒（磁盘不动、不挂失败），原样带回照收、没写沿用磁盘 | 只由 sync 照正文生成，agent 手改的是没有证据的假档案 |
 * | 细纲不许自定义小节；叙事线挂在没有的线上拒；设定、叙事线写空拒；同名两节拒 | 同步会抹掉 / 解析器会悄悄丢掉 / 歧义不猜 |
 * | 角色卡里写「第 N 章」只提示、照常落盘 | 设计稿 6.4：启发式只提示（书中书的章回会误伤） |
 * | 每种拒写都没碰磁盘、也不挂失败记录 | 格式错误是 agent 的事，工程页那一行不该亮红 |
 * | 改了已同步章细纲的事实小节，回执按节说重新同步时的命运；改已同步章的正文，说同步过期了 | 设计稿第 7 节 |
 * | 读完到写之前作者改过：报冲突，不覆盖 | 不静默覆盖（第 3 条） |
 * | CRLF、BOM 原样；对象以外的文件只能改不能建 | |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let ctx;

const PLOT1 = '.novelwarden/summaries/001-夜入青云.md';
const PLOT2 = '.novelwarden/summaries/002-藏书阁.md';

const run = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'write').run(ctx, args);
const ok = async (args) => {
  const r = await run(args);
  assert.equal(r.error, undefined, `${JSON.stringify(args)}｜${r.error}`);
  return r;
};
const fm = (rel) => bundle.md.parseMarkdown(t.read(rel)).frontmatter;
const stage = async (rel) => (await bundle.views.buildPlotPipelineView(project, rel)).stage;

function freshCtx(workspace = new bundle.ws.Workspace(project)) {
  ctx = {
    project,
    workspace,
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
    onDelta: () => {},
  };
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    md: './src/core/model/markdown.ts',
    views: './src/core/views/projectView.ts',
    tools: './src/core/tools/novel/index.ts',
    errorLog: './src/core/runtime/errorLog.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'writeguard', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  await ws.writePlot({
    no: 1,
    title: '夜入青云',
    upstreamHash: '',
    done: false,
    sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭进入宗门' },
  });
  await ws.createChapter(2, '藏书阁', '林昀摸进藏书阁，在最底层翻到第三块令牌。');
  await project.syncManifest();
  const chapter = (await project.listChapters()).find((c) => c.order === 2);
  await ws.finalizePlot(
    chapter,
    { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昀夜探藏书阁。', 出场人物: '林昀', 关键事件: '翻到第三块令牌。' },
    [{ name: '林昀', aliases: [] }]
  );
  freshCtx(ws);
  await ok({ target: 'thread:主线', content: '## 意图\n\n查清旧案。\n' });
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('已同步细纲的机器字段', () => {
  let before_;
  before(() => {
    before_ = fm(PLOT2);
  });

  test('前提：第 2 章已同步，frontmatter 里记着 sourceHash 与 cast', async () => {
    assert.ok(before_.sourceHash, JSON.stringify(before_));
    assert.ok(before_.cast, JSON.stringify(before_));
    assert.equal(await stage(PLOT2), 'synced');
  });

  test('整份覆盖（content 里伪造 sourceHash、cast）：账不变，仍是已同步，回执说已忽略', async () => {
    const r = await ok({
      target: 'plot:2',
      mode: 'overwrite',
      content: '---\nsourceHash: forged\ncast: [路人]\ntargetWords: 2500\n---\n\n## 梗概\n\n林昀夜探藏书阁，被守卫撞见。\n',
    });
    const now = fm(PLOT2);
    assert.equal(now.sourceHash, before_.sourceHash);
    assert.deepEqual(now.cast, before_.cast);
    assert.equal(now.writtenFrom, before_.writtenFrom);
    assert.equal(now.targetWords, '2500');
    assert.equal(await stage(PLOT2), 'synced');
    assert.ok(r.text.includes('sourceHash、cast 是程序记的账，已忽略（沿用磁盘那份）'), r.text);
  });

  test('按小节覆盖：账不变', async () => {
    await ok({ target: 'plot:2#关键事件', content: '翻到半块令牌。', mode: 'overwrite' });
    assert.equal(fm(PLOT2).sourceHash, before_.sourceHash);
    assert.equal(await stage(PLOT2), 'synced');
  });

  test('想单独写机器字段：对象名那一步就拒', async () => {
    const r = await run({ target: 'plot:2#sourceHash', content: 'forged', mode: 'overwrite' });
    assert.ok(r.error && r.error.includes('机器字段'), JSON.stringify(r));
    assert.equal(fm(PLOT2).sourceHash, before_.sourceHash);
  });
});

describe('重新同步时这一节的命运（回执按节说）', () => {
  test('已同步那一章写状态变更：说照正文重新生成、现在的内容作参考', async () => {
    const r = await ok({ target: 'plot:2#状态变更', content: '- 林昀：摸清了藏书阁的布局', mode: 'overwrite' });
    assert.ok(r.text.includes('认出 1 条状态变更：林昀'), r.text);
    assert.ok(r.text.includes('第 2 章同步过') && r.text.includes('作参考'), r.text);
  });

  test('没同步过的那一章：不说', async () => {
    const r = await ok({ target: 'plot:1#状态变更', content: '- 林昭：入了外门', mode: 'overwrite' });
    assert.ok(!r.text.includes('同步过'), r.text);
  });
});

describe('连续性事实是档案区：agent 经 write / edit 写不进来', () => {
  const PLOT6 = '.novelwarden/summaries/006-夜雨.md';
  const FACTS = '- 林昀左臂被划伤 〔证据：「血顺着左臂往下淌」〕\n- 令牌只剩半块';
  const edit = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'edit').run(ctx, args);
  let disk;

  before(async () => {
    t.write('chapters/006-夜雨.md', '# 夜雨\n\n血顺着左臂往下淌，林昀把半块令牌塞进怀里。\n');
    project.invalidate();
    const chapter = (await project.listChapters()).find((c) => c.order === 6);
    t.write(
      PLOT6,
      `---\nno: 6\ntitle: 夜雨\nsourceHash: ${chapter.contentHash}\ncast: [林昀]\n---\n\n# 第6章 夜雨\n\n## 梗概\n\n林昀夜里负伤。\n\n## 关键事件\n\n- 负伤\n\n## 连续性事实\n\n${FACTS}\n`
    );
    project.invalidate();
    disk = t.read(PLOT6);
  });

  /** 拒写：文案指路改正文再 sync，磁盘一个字没动、也不挂失败记录。 */
  async function rejected(r) {
    assert.ok(r.error && r.error.includes('档案区') && r.error.includes('sync(chapter=6)') && r.error.includes('chapter:6'), JSON.stringify(r));
    assert.equal(t.read(PLOT6), disk);
    const failures = await bundle.errorLog.listActiveFailures(project);
    assert.ok(!Object.keys(failures).some((k) => k.includes('006-夜雨')), JSON.stringify(failures));
  }

  test('按节写（overwrite / append / create）一律拒', async () => {
    await rejected(await run({ target: 'plot:6#连续性事实', content: '- 林昀没受伤', mode: 'overwrite' }));
    await rejected(await run({ target: 'plot:6#连续性事实', content: '- 又多一条', mode: 'append' }));
    await rejected(await run({ target: 'plot:6#连续性事实', content: '- 新的一条' }));
  });

  test('整份覆盖改了这一节、或写成空的：拒', async () => {
    await rejected(await run({ target: 'plot:6', mode: 'overwrite', content: `## 梗概\n\n新梗概。\n\n## 连续性事实\n\n- 林昀没受伤\n` }));
    await rejected(await run({ target: 'plot:6', mode: 'overwrite', content: '## 梗概\n\n新梗概。\n\n## 连续性事实\n\n无\n' }));
  });

  test('edit 改这一节的字、或整节删掉：拒', async () => {
    await rejected(await edit({ target: 'plot:6#连续性事实', old: '令牌只剩半块', new: '令牌完好' }));
    await rejected(await edit({ target: 'plot:6', old: `## 连续性事实\n\n${FACTS}\n`, new: '' }));
  });

  test('整份覆盖时原样带回（read 回来写回去）照收：只改了梗概，事实一字不差', async () => {
    const r = await ok({ target: 'plot:6', mode: 'overwrite', content: `## 梗概\n\n林昀雨夜负伤，揣着半块令牌。\n\n## 关键事件\n\n- 负伤\n\n## 连续性事实\n\n${FACTS}\n` });
    const plot = await project.readPlot(PLOT6);
    assert.equal(plot.sections.梗概, '林昀雨夜负伤，揣着半块令牌。');
    assert.equal(plot.sections.连续性事实, FACTS);
    assert.ok(!r.text.includes('沿用磁盘上那一节'), r.text);
    disk = t.read(PLOT6);
  });

  test('整份覆盖没写这一节：沿用磁盘那份，回执说一句（agent 删不掉）', async () => {
    const r = await ok({ target: 'plot:6', mode: 'overwrite', content: '## 梗概\n\n第三版梗概。\n\n## 关键事件\n\n- 负伤\n' });
    const plot = await project.readPlot(PLOT6);
    assert.equal(plot.sections.连续性事实, FACTS);
    assert.ok(r.text.includes('content 没写「连续性事实」，沿用磁盘上那一节（档案区只由 sync 照正文生成'), r.text);
    disk = t.read(PLOT6);
  });

  test('改协作区与计划区照常：edit 状态变更之外的计划小节放行', async () => {
    const r = await edit({ target: 'plot:6#关键事件', old: '- 负伤', new: '- 雨夜负伤' });
    assert.equal(r.error, undefined, r.error);
    assert.equal((await project.readPlot(PLOT6)).sections.连续性事实, FACTS);
  });

  test('新建细纲时写了事实：拒（只能留空占位）', async () => {
    const r = await run({ target: 'plot:9', content: '## 梗概\n\n计划。\n\n## 连续性事实\n\n- 编出来的事实\n' });
    assert.ok(r.error && r.error.includes('档案区') && r.error.includes('sync(chapter=9)'), JSON.stringify(r));
    assert.ok(!t.has('.novelwarden/summaries/009.md'));
  });
});

describe('设定 / 叙事线 / 故事时间：在不在是记号', () => {
  test('整份覆盖没写这一节：沿用磁盘那份，回执说一句', async () => {
    await ok({ target: 'plot:2#设定', content: '- 藏书阁〔宗门〕', mode: 'overwrite' });
    const r = await ok({ target: 'plot:2', content: '## 梗概\n\n第三版梗概。\n', mode: 'overwrite' });
    const plot = await project.readPlot(PLOT2);
    assert.deepEqual(plot.lore.map((l) => l.name), ['藏书阁']);
    assert.ok(r.text.includes('content 没写「设定」，沿用磁盘上那一节'), r.text);
  });

  test('写空拒：设定写「（无）」、叙事线写「无」才算判过', async () => {
    const r1 = await run({ target: 'plot:1#设定', content: '', mode: 'overwrite' });
    assert.ok(r1.error && r1.error.includes('（无）'), JSON.stringify(r1));
    const r2 = await run({ target: 'plot:1#叙事线', content: '  ', mode: 'overwrite' });
    assert.ok(r2.error && r2.error.includes('无'), JSON.stringify(r2));
    await ok({ target: 'plot:1#设定', content: '（无）', mode: 'overwrite' });
    assert.deepEqual((await project.readPlot(PLOT1)).lore, []);
  });
});

describe('拒写：未落盘、不挂失败记录', () => {
  const cases = [
    ['细纲的自定义小节（整份）', { target: 'plot:1', content: '## 梗概\n\nx\n\n## 场景节拍\n\n一二三', mode: 'overwrite' }, '同步时会被抹掉'],
    ['细纲的自定义小节（点名）', { target: 'plot:1#场景节拍', content: 'x', mode: 'overwrite' }, '自定义小节'],
    ['叙事线挂在没有的线上', { target: 'plot:1#叙事线', content: '- 感情线 · 推进：牵手', mode: 'overwrite' }, 'thread:感情线'],
    ['状态变更认不出是谁的', { target: 'plot:1#状态变更', content: '- 左臂骨折，整晚没睡', mode: 'overwrite' }, '认不出是谁的'],
    ['故事时间认不出', { target: 'plot:1#故事时间', content: '过了好久', mode: 'overwrite' }, '认不出'],
    ['分小节的对象整份追加', { target: 'plot:1', content: '补一句', mode: 'append' }, '不能整份追加'],
    ['frontmatter 坏了', { target: 'plot:1', content: '---\ntargetWords: 3000\n\n## 梗概\n\nx', mode: 'overwrite' }, '没有成对闭合'],
  ];

  let before_;
  before(async () => {
    await bundle.errorLog.clearFailures(project, 'plot', PLOT1, 'mcpWrite');
    before_ = t.read(PLOT1);
  });

  for (const [label, args, want] of cases) {
    test(label, async () => {
      const r = await run(args);
      assert.ok(r.error && r.error.includes(want), `${want}｜${JSON.stringify(r)}`);
      assert.equal(t.read(PLOT1), before_);
    });
  }

  test('一条失败记录都没挂', async () => {
    const byTarget = await bundle.errorLog.listActiveFailures(project);
    assert.equal(byTarget[PLOT1], undefined, JSON.stringify(byTarget[PLOT1]));
  });
});

describe('同名的节出现两次：歧义不猜', () => {
  test('拒，磁盘不动', async () => {
    const rel = '.novelwarden/summaries/003-山门.md';
    const text = '# 第3章 山门\n\n## 关键事件\n\n上山。\n\n## 关键事件\n\n下山。\n';
    t.write(rel, text);
    project.invalidate();
    const r = await run({ target: 'plot:3#关键事件', content: 'x', mode: 'overwrite' });
    assert.ok(r.error && r.error.includes('出现了两次'), JSON.stringify(r));
    assert.equal(t.read(rel), text);
  });

  test('手写细纲（没有 frontmatter）写字段：补出一段 frontmatter，回执说一句', async () => {
    const r = await ok({ target: 'plot:3#targetWords', content: '2000', mode: 'overwrite' });
    assert.ok(r.text.includes('原来没有 frontmatter'), r.text);
    assert.equal((await project.readPlot('.novelwarden/summaries/003-山门.md')).targetWords, 2000);
  });
});

describe('单源边界：只提示的那一类', () => {
  test('角色卡里写「第 3 章」：照常落盘，回执提示该写到哪', async () => {
    const r = await ok({ target: 'character:林昀', content: '## 身份\n\n第 3 章起是内门弟子。\n' });
    assert.ok(r.text.includes('plot:N#状态变更') && r.text.includes('已照常落盘'), r.text);
    assert.ok(t.read('.novelwarden/characters/林昀.md').includes('第 3 章起是内门弟子'));
  });

  test('线文件里写「第三章」：照常落盘，指路 plot:N#叙事线', async () => {
    const r = await ok({ target: 'thread:主线#意图', content: '第三章揭开旧案。', mode: 'overwrite' });
    assert.ok(r.text.includes('plot:N#叙事线'), r.text);
  });

  test('设定条目里写「第三章」：照常落盘，指路 plot:N#设定', async () => {
    const r = await ok({ target: 'lore:剑经', content: '## 概要\n\n《剑经》第三章讲收剑。\n' });
    assert.ok(r.text.includes('plot:N#设定') && r.text.includes('已照常落盘'), r.text);
    assert.ok(t.read('.novelwarden/lore/剑经.md').includes('第三章讲收剑'));
  });
});

describe('其余边界', () => {
  test('未归属的伏笔只认 #伏笔：#kind、#意图 都报错并列出可用的小节', async () => {
    for (const target of ['thread:未归属的伏笔#kind', 'thread:未归属的伏笔#意图']) {
      const r = await run({ target, content: '支线', mode: 'overwrite' });
      assert.ok(r.error && r.error.includes('伏笔'), JSON.stringify(r));
    }
  });

  test('文风指南不分小节：#小节 报错', async () => {
    const r = await run({ target: 'style#叙事视角', content: 'x', mode: 'overwrite' });
    assert.ok(r.error && r.error.includes('不分小节'), JSON.stringify(r));
  });

  test('结构小节追加：条数上限按合并后的整节算', async () => {
    await ok({ target: 'plot:1#设定', content: Array.from({ length: 11 }, (_, i) => `- 地名${i}`).join('\n'), mode: 'overwrite' });
    const before_ = t.read(PLOT1);
    const r = await run({ target: 'plot:1#设定', content: '- 地名甲\n- 地名乙', mode: 'append' });
    assert.ok(r.error && r.error.includes('最多 12 行'), JSON.stringify(r));
    assert.equal(t.read(PLOT1), before_);
    await ok({ target: 'plot:1#设定', content: '- 地名甲', mode: 'append' });
    assert.equal((await project.readPlot(PLOT1)).lore.length, 12);
  });

  test('占位（待补充）按空处理：create 能写进去', async () => {
    const before_ = (await project.readPlot(PLOT1)).sections.时间地点;
    assert.equal(before_, '');
    assert.ok(t.read(PLOT1).includes('## 时间地点\n\n（待补充）'));
    await ok({ target: 'plot:1#时间地点', content: '夜里，青云山门。' });
    assert.equal((await project.readPlot(PLOT1)).sections.时间地点, '夜里，青云山门。');
  });

  test('写进来的长文字原样落盘，不截断', async () => {
    const long = '长'.repeat(3000);
    await ok({ target: 'plot:1#关键事件', content: long, mode: 'overwrite' });
    assert.equal((await project.readPlot(PLOT1)).sections.关键事件, long);
  });
});

/**
 * 已同步那一章改了「状态变更」：这一节在内容指纹里，正文挂 ⟳（细纲在正文之后改过）；sourceHash 还在，仍是已同步
 * （B.md 第 3 节第一条，与 editTool.test.js 改细纲那一条同一个口径）。
 */
describe('已同步细纲改了状态变更', () => {
  test('正文挂 ⟳，这一章仍是已同步', async () => {
    const ws = new bundle.ws.Workspace(project);
    await ws.createChapter(4, '下山', '林昭下山，左臂还缠着布。');
    await project.syncManifest();
    const chapter = (await project.listChapters()).find((c) => c.order === 4);
    await ws.finalizePlot(chapter, { ...bundle.plotFile.emptyPlotSections(), 梗概: '下山。', 出场人物: '林昭' }, [
      { name: '林昭', aliases: [] },
    ]);
    const rel = '.novelwarden/summaries/004-下山.md';
    await ws.recordWrittenFrom(rel, bundle.plotFile.plotContentHash(await project.readPlot(rel)));
    const before_ = await bundle.views.buildPlotPipelineView(project, rel);
    assert.equal(before_.chapter.upstreamStale, false, JSON.stringify(before_.chapter));
    await ok({ target: 'plot:4#状态变更', content: '- 林昭：左臂伤口裂开', mode: 'overwrite' });
    const after_ = await bundle.views.buildPlotPipelineView(project, rel);
    assert.equal(after_.chapter.upstreamStale, true, JSON.stringify(after_.chapter));
    assert.equal(after_.stage, 'synced');
  });
});

describe('对象以外的文件', () => {
  test('不能新建（笔记类文件请作者自己建）', async () => {
    const r = await run({ target: 'notes/x.md', content: 'x' });
    assert.ok(r.error && r.error.includes('只新建书里的对象'), JSON.stringify(r));
    assert.equal(t.has('notes/x.md'), false);
  });

  test('已有的可以覆盖', async () => {
    t.write('notes/a.md', '旧笔记\n');
    project.invalidate();
    await ok({ target: 'notes/a.md', content: '新笔记\n', mode: 'overwrite' });
    assert.equal(t.read('notes/a.md'), '新笔记\n');
  });
});

describe('换行与 BOM 原样', () => {
  test('CRLF + BOM 的设定条目按小节写：落盘还是 CRLF、BOM 还在', async () => {
    const rel = '.novelwarden/lore/青崖镇.md';
    t.write(rel, '\uFEFF---\r\ntitle: 青崖镇\r\nkeywords: []\r\n---\r\n\r\n# 青崖镇\r\n\r\n## 概要\r\n\r\n（未交代）\r\n');
    project.invalidate();
    await ok({ target: 'lore:青崖镇#概要', content: '偏僻小镇。\n靠渡口过活。', mode: 'overwrite' });
    const text = t.read(rel);
    assert.ok(text.startsWith('\uFEFF---\r\n'), JSON.stringify(text.slice(0, 10)));
    assert.equal(/[^\r]\n/.test(text), false, JSON.stringify(text));
    assert.ok(text.includes('偏僻小镇。\r\n靠渡口过活。'), JSON.stringify(text));
  });
});

describe('读完到写之前作者改过：报冲突，不覆盖', () => {
  test('乐观锁拦下，作者改的那一版留着', async () => {
    const real = new bundle.ws.Workspace(project);
    const racing = Object.create(real);
    racing.read = async (rel, opts) => {
      const got = await real.read(rel, opts);
      if (rel === PLOT1) {
        t.write(PLOT1, `${t.read(PLOT1)}\n作者刚加的一行。\n`);
        project.invalidate();
      }
      return got;
    };
    freshCtx(racing);
    try {
      const r = await run({ target: 'plot:1#看点', content: '令牌。', mode: 'overwrite' });
      assert.ok(r.error && r.error.includes('被改过'), JSON.stringify(r));
      assert.ok(t.read(PLOT1).includes('作者刚加的一行'));
      assert.ok(!t.read(PLOT1).includes('令牌。'));
    } finally {
      freshCtx();
    }
  });
});

describe('写已同步那一章的正文', () => {
  test('落盘照常，回执说原来的同步过期了、要更新调 sync', async () => {
    assert.equal(await stage(PLOT2), 'synced');
    const r = await ok({ target: 'chapter:2', content: '林昀没进藏书阁，转身走了。', mode: 'overwrite' });
    assert.ok(r.text.includes('原来的同步过期了') && r.text.includes('sync(chapter=2)'), r.text);
    assert.ok(r.text.startsWith('已写入 chapter:2（chapters/002-藏书阁.txt）'), r.text);
  });
});
