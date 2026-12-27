/**
 * `edit` 工具：定点替换。
 *
 * 七件事：
 *
 * 1. **唯一才改**——命中多处且没给 all 时报错，且错误里说清几处。
 * 2. **找不到时指路「先 read 一遍」**，否则模型会把同一个 old 再发一遍。
 * 3. **守卫照旧**：越界、回收站一条都不放行。
 * 4. **记账照旧**：改一份细纲照样记 upstreamHash（`ws.edit` 走的是 `write`）。
 * 5. **指纹链不断**：改细纲只动小节文字，正文落盘时记在细纲 frontmatter 上的 `writtenFrom`
 *    原样留着——于是改过细纲之后，同号那一章的正文如实挂 ⟳（细纲在正文之后改过）。
 *    定稿记的 `sourceHash` 也在同一份 frontmatter 里，同样原样留着：定稿过的章只挂 ⟳，不被拉回。
 * 6. **`edits` 一次改几处**：都在同一份原文里定位，只写一次盘；一项不对整批不落盘，守卫与单处一道不少。
 * 7. **`baseHash`**：不是调用方读到的那一版就拒。
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { outlineOf } = require('../../helpers/outline');

let bundle;
let t;
let project;
let h;
let ctx;

const PLOT_REL = '.novelwarden/summaries/001-夜入青云.md';
const CHAPTER_REL = 'chapters/001-夜入青云.txt';
const NOTE_REL = '.novelwarden/lore/门派.md';

const tool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'edit');
const run = (args) => tool().run(ctx, args);

function resetCtx() {
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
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
    views: './src/core/views/projectView.ts',
    tools: './src/core/tools/novel/index.ts',
    errorLog: './src/core/runtime/errorLog.ts',
    db: './src/core/runtime/db.ts',
    history: './src/core/workspace/history.ts',
  });

  h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  bundle.host.initHost(h.host);

  t = await makeTempProject(bundle.project, { prefix: 'agentedit', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  await ws.writePlot({
    no: 1,
    title: '夜入青云',
    upstreamHash: '',
    done: false,
    sections: {
      ...bundle.plotFile.emptyPlotSections(),
      梗概: '进入宗门',
      出场人物: '林昭',
      关键事件: '林昭踩点，林昭失手，最后翻墙进去。',
      看点: '第三块令牌',
    },
  });
  await ws.write(NOTE_REL, { text: '# 门派\n\n青云宗在北境。\n' }, { mode: 'create' });
  resetCtx();
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('唯一命中就改', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ target: 'lore:门派', old: '北境', new: '南岭' });
  });

  test('没有 error', () => {
    assert.equal(r.error, undefined, r.error);
  });

  test('文件真的改了', async () => {
    const file = await ctx.workspace.read(NOTE_REL);
    assert.ok(file.text.includes('南岭'), file.text);
    assert.ok(!file.text.includes('北境'), file.text);
  });

  // 输出一律用对象名（设计稿 3.4），不报元数据目录里的路径。
  test('返回文本说了替换几处、改的是哪份', () => {
    assert.ok(r.text.includes('1 处'), r.text);
    assert.ok(r.text.includes('lore:门派'), r.text);
    assert.ok(!r.text.includes(NOTE_REL), r.text);
  });

  test('display 给界面画一行', () => {
    assert.ok(r.display && r.display.title.includes('edit'), JSON.stringify(r.display));
  });
});

describe('命中多处', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ target: 'plot:1', old: '林昭', new: '林昀' });
  });

  test('没给 all 就报错', () => {
    assert.ok(r.error, JSON.stringify(r));
  });

  // 「出场人物」一节里也有一个「林昭」，所以是 3 处——编辑按整份文件的原文算，
  // 不是只看「关键事件」那一节。
  test('错误里说清了命中几处', () => {
    assert.ok(r.error.includes('3 处'), r.error);
  });

  test('错误里给了两条出路（写长一点 / all=true）', () => {
    assert.ok(r.error.includes('all=true'), r.error);
  });

  test('一个字都没改', async () => {
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(plot.sections.关键事件.includes('林昭踩点'), plot.sections.关键事件);
  });

  test('给了 all=true 就全换', async () => {
    resetCtx();
    const ok = await run({ target: 'plot:1', old: '林昭', new: '林昀', all: true });
    assert.equal(ok.error, undefined, ok.error);
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(!plot.sections.关键事件.includes('林昭'), plot.sections.关键事件);
  });

  // 一期把记账下沉到写入路径本身：edit 也走 write，所以指纹链不会断。
  test('改完照样记 upstreamHash', async () => {
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(plot.upstreamHash, JSON.stringify(plot.upstreamHash));
  });

  test('把 old 写长一点让它唯一也行', async () => {
    resetCtx();
    const ok = await run({ target: 'plot:1', old: '林昀失手', new: '林昀被发现' });
    assert.equal(ok.error, undefined, ok.error);
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(plot.sections.关键事件.includes('林昀被发现'), plot.sections.关键事件);
  });
});

/**
 * 细纲 → 正文那一环的指纹记在细纲上（`writtenFrom`，正文落盘时记）。edit 改的是
 * 小节里的一句话，**frontmatter 里那条记录必须原样留着**：抹掉它，这一章就再也
 * 不会因为细纲改过而挂 ⟳；留着它、而小节变了，正文就如实显示「与细纲对不上」。
 */
describe('改细纲之后，同号那一章的正文挂 ⟳', () => {
  let before_;
  let after_;
  let writtenFromBefore;

  before(async () => {
    resetCtx();
    const ws = new bundle.ws.Workspace(project);
    // 按当前细纲写出第 1 章的正文，并像正文落盘那一步一样记下细纲指纹。
    await ws.createChapter(1, '夜入青云', '雨下了三天。林昀翻墙进了宗门。');
    const plot = await project.readPlot(PLOT_REL);
    writtenFromBefore = bundle.plotFile.plotContentHash(plot);
    await ws.recordWrittenFrom(PLOT_REL, writtenFromBefore);
    before_ = await bundle.views.buildPlotPipelineView(project, PLOT_REL);

    await run({ target: 'plot:1', old: '最后翻墙进去', new: '最后从后山溜进去' });
    after_ = await bundle.views.buildPlotPipelineView(project, PLOT_REL);
  });

  test('改之前正文不挂 ⟳', () => {
    assert.equal(before_.chapter.upstreamStale, false, JSON.stringify(before_.chapter));
  });

  test('edit 没抹掉 writtenFrom', async () => {
    const plot = await project.readPlot(PLOT_REL);
    assert.equal(plot.writtenFrom, writtenFromBefore);
  });

  test('改之后正文挂 ⟳', () => {
    assert.equal(after_.chapter.upstreamStale, true, JSON.stringify(after_.chapter));
  });

  // 状态机据此说「重写第 1 章」而不是「定稿」。
  test('这一章仍是待同步状态', () => {
    assert.equal(after_.stage, 'unsynced', after_.stage);
  });

  test('正文一个字都没动（编辑细纲不碰章节）', () => {
    assert.ok(t.read(CHAPTER_REL).includes('林昀翻墙进了宗门'), t.read(CHAPTER_REL));
  });
});

/**
 * 细纲与「定稿档案」现在是同一份文件：定稿记的 `sourceHash` 就在 edit 要改的那份 frontmatter 里。
 * edit 只改小节文字，那条记录必须留着——抹掉它，一章写完的书会因为作者顺手改了一句细纲
 * 退回「待定稿」，再定稿一次就是白花一次模型调用。留着它、而小节变了，正文挂 ⟳ 提醒
 * 「定稿之后细纲又改过，正文可能没跟上」（作者定案 7），这一章仍算写完（第 18 条）。
 */
describe('改一份定稿过的细纲：正文挂 ⟳，这一章仍算定稿过', () => {
  const FINAL_REL = '.novelwarden/summaries/002-藏书阁.md';
  let sourceHashBefore;
  let after_;

  before(async () => {
    resetCtx();
    const ws = new bundle.ws.Workspace(project);
    await ws.createChapter(2, '藏书阁', '林昀摸进藏书阁，在最底层翻到第三块令牌。');
    const chapter = (await project.listChapters()).find((c) => c.order === 2);
    await ws.finalizePlot(
      chapter,
      {
        ...bundle.plotFile.emptyPlotSections(),
        梗概: '林昀夜探藏书阁。',
        出场人物: '林昀',
        关键事件: '林昀摸进藏书阁，翻到第三块令牌。',
      },
      [{ name: '林昀', aliases: [] }]
    );
    sourceHashBefore = (await project.readPlot(FINAL_REL)).sourceHash;

    await run({ target: 'plot:2', old: '翻到第三块令牌', new: '翻到半块令牌' });
    after_ = await bundle.views.buildPlotPipelineView(project, FINAL_REL);
  });

  test('定稿前提成立：落盘时记下了 sourceHash', () => {
    assert.ok(sourceHashBefore, JSON.stringify(sourceHashBefore));
  });

  test('edit 没抹掉定稿记的 sourceHash', async () => {
    const plot = await project.readPlot(FINAL_REL);
    assert.equal(plot.sourceHash, sourceHashBefore);
  });

  test('改之后正文挂 ⟳', () => {
    assert.equal(after_.chapter.upstreamStale, true, JSON.stringify(after_.chapter));
  });

  test('这一章不被拉回，仍是完成', () => {
    assert.equal(after_.stage, 'synced', after_.stage);
  });
});

describe('找不到要替换的内容', () => {
  let r;

  before(async () => {
    resetCtx();
    r = await run({ target: 'plot:1', old: '这段话根本不在文件里', new: 'x' });
  });

  test('给 error', () => {
    assert.ok(r.error, JSON.stringify(r));
  });

  // 只回一句「找不到」，它多半会原地把同一个 old 再发一遍。
  test('指路「先 read 一遍」', () => {
    assert.ok(r.error.includes('read'), r.error);
  });

  test('文件没被动过', async () => {
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(plot.sections.关键事件.includes('林昀被发现'), plot.sections.关键事件);
  });
});

describe('守卫照旧拦着', () => {
  test('越界路径给 error', async () => {
    resetCtx();
    const r = await run({ target: '../../etc/passwd', old: 'a', new: 'b' });
    assert.ok(r.error, JSON.stringify(r));
  });

  test('不存在的文件给 error 而不是抛', async () => {
    resetCtx();
    const r = await run({ target: '.novelwarden/summaries/999-没有这一章.md', old: 'a', new: 'b' });
    assert.ok(r.error, JSON.stringify(r));
  });

  test('回收站里的东西改不了', async () => {
    resetCtx();
    const r = await run({ target: '.novelwarden/.trash/x.md', old: 'a', new: 'b' });
    assert.ok(r.error, JSON.stringify(r));
  });
});

describe('参数本身', () => {
  test('target 必填', async () => {
    resetCtx();
    const r = await run({ old: 'a', new: 'b' });
    assert.ok(r.error && r.error.includes('target'), JSON.stringify(r));
  });

  test('old 不能是空串', async () => {
    resetCtx();
    const r = await run({ target: 'lore:门派', old: '', new: 'b' });
    assert.ok(r.error && r.error.includes('old'), JSON.stringify(r));
  });

  test('new 缺席就 error', async () => {
    resetCtx();
    const r = await run({ target: 'lore:门派', old: '青云宗' });
    assert.ok(r.error && r.error.includes('new'), JSON.stringify(r));
  });

  // 删掉一段是合法的编辑。
  test('new 是空串表示删掉这一段', async () => {
    resetCtx();
    const r = await run({ target: 'lore:门派', old: '在南岭', new: '' });
    assert.equal(r.error, undefined, r.error);
    const file = await ctx.workspace.read(NOTE_REL);
    assert.ok(!file.text.includes('南岭'), file.text);
  });
});

describe('工具定义本身', () => {
  test('标了 mutating', () => {
    assert.equal(tool().mutating, true);
  });

  test('不标 costly（改字不调模型）', () => {
    assert.ok(!tool().costly, String(tool().costly));
  });

  test('参数除 edits 外都是标量；edits 的元素只有 old / new 两个必填字符串', () => {
    const { edits, ...scalars } = tool().parameters.properties;
    assert.deepEqual(Object.keys(scalars).sort(), ['all', 'baseHash', 'new', 'old', 'target']);
    assert.ok(Object.values(scalars).every((p) => p.type === 'string' || p.type === 'boolean'), JSON.stringify(scalars));
    assert.deepEqual(Object.entries(edits.items.properties).map(([k, p]) => [k, p.type]), [['old', 'string'], ['new', 'string']]);
    assert.deepEqual(edits.items.required, ['old', 'new']);
    assert.deepEqual(tool().parameters.required, ['target']);
  });

  test('描述里说清了 old 要逐字相同且唯一', () => {
    assert.ok(tool().description.includes('唯一'), tool().description);
  });
});

/**
 * 带 `#小节` 的 edit（设计稿 6.1、6.3）：只在这一节里匹配；改完先过守卫再落盘——程序记的账改不了，改到的结构小节只校验
 * 这次新出现的行（老文件里原有的不规范行不挡这次修改），可写字段照 `write #字段` 的规矩校验。
 */
describe('#小节：只在这一节里改，改完当场校验', () => {
  before(() => {
    resetCtx();
    // 「状态变更」里先放一行手写的、认不出是谁的老行：它不该挡住后面对别的行的修改。
    const text = t.read(PLOT_REL);
    t.write(PLOT_REL, text.replace(/## 状态变更\n\n[^\n]*\n/, '## 状态变更\n\n一段手写的老话\n- 林昀：受伤\n'));
    t.write('.novelwarden/characters/林昀.md', '---\nname: 林昀\ngender: 男\n---\n\n# 林昀\n\n## 身份\n\n外门弟子。\n');
    project.invalidate();
  });

  test('只换这一节里的：别的节里同样的字不动', async () => {
    const r = await run({ target: 'plot:1#关键事件', old: '林昀', new: '林默', all: true });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('已替换 2 处：plot:1#关键事件'), r.text);
    const plot = await project.readPlot(PLOT_REL);
    assert.ok(plot.sections.关键事件.includes('林默') && !plot.sections.关键事件.includes('林昀'), plot.sections.关键事件);
    assert.equal(plot.sections.出场人物, '林昀');
  });

  test('这一节里没有、节外有：报错并说在节外出现几处', async () => {
    const r = await run({ target: 'plot:1#看点', old: '林昀', new: 'x' });
    assert.ok(r.error && r.error.includes('old 在「看点」这一节之外出现'), JSON.stringify(r));
  });

  test('这一节还没有：指路 write', async () => {
    const r = await run({ target: 'plot:1#设定', old: 'a', new: 'b' });
    assert.ok(r.error && r.error.includes('一节还没有') && r.error.includes('write'), JSON.stringify(r));
  });

  test('改到结构小节：老的不规范行不挡，新写的行要合格', async () => {
    const good = await run({ target: 'plot:1#状态变更', old: '林昀：受伤', new: '林昀：重伤' });
    assert.equal(good.error, undefined, good.error);
    assert.ok(good.text.includes('认出 1 条状态变更：林昀'), good.text);
    const before_ = t.read(PLOT_REL);
    const bad = await run({ target: 'plot:1#状态变更', old: '- 林昀：重伤', new: '- 重伤了一整晚' });
    assert.ok(bad.error && bad.error.includes('认不出是谁的'), JSON.stringify(bad));
    assert.equal(t.read(PLOT_REL), before_);
  });

  test('改 frontmatter 里程序记的账：拒，磁盘不动', async () => {
    const rel = '.novelwarden/summaries/002-藏书阁.md';
    const hash = (await project.readPlot(rel)).sourceHash;
    const before_ = t.read(rel);
    const r = await run({ target: 'plot:2', old: `sourceHash: ${hash}`, new: 'sourceHash: forged' });
    assert.ok(r.error && r.error.includes('程序记的账（sourceHash）'), JSON.stringify(r));
    assert.equal(t.read(rel), before_);
  });

  // 解析只认最后一行：假的插在真的前面，解析出来的值没变。
  for (const [what, line] of [['程序记的账', 'sourceHash: 0123456789abcdef'], ['可写字段', 'targetWords: 9000']]) {
    test(`在 frontmatter 里多插一行同名的${what}：拒，磁盘不动`, async () => {
      const rel = '.novelwarden/summaries/002-藏书阁.md';
      const key = line.split(':')[0];
      if (!t.read(rel).includes(`${key}:`)) {
        t.write(rel, t.read(rel).replace(/^---\n/, `---\n${key}: 3000\n`));
        project.invalidate();
      }
      const before_ = t.read(rel);
      const real = new RegExp(`^${key}: .*$`, 'm').exec(before_)[0];
      for (const args of [{ old: real, new: `${line}\n${real}` }, { edits: [{ old: real, new: `${line}\n${real}` }] }]) {
        const r = await run({ target: 'plot:2', ...args });
        assert.ok(r.error && r.error.includes(`不止一行 ${key}`), JSON.stringify(r));
        assert.equal(t.read(rel), before_);
      }
    });
  }

  test('文件里原来就有重复的字段：不挡改别处', async () => {
    const rel = '.novelwarden/characters/林昀.md';
    const saved = t.read(rel);
    t.write(rel, saved.replace(/^gender: .*$/m, (l) => `${l}\n${l}`));
    project.invalidate();
    const r = await run({ target: 'character:林昀#身份', old: '外门弟子', new: '外门杂役' });
    t.write(rel, saved);
    project.invalidate();
    assert.equal(r.error, undefined, r.error);
  });

  test('改可写字段：照 write #字段 的规矩校验', async () => {
    const bad = await run({ target: 'character:林昀', old: 'gender: 男', new: 'gender: 一个说不清楚的性别写法' });
    assert.ok(bad.error && bad.error.includes('8'), JSON.stringify(bad));
    const good = await run({ target: 'character:林昀', old: 'gender: 男', new: 'gender: 女' });
    assert.equal(good.error, undefined, good.error);
    assert.ok(good.text.includes('gender 改为：女'), good.text);
  });

  test('字段本身不是 edit 的目标：指路 write', async () => {
    const r = await run({ target: 'character:林昀#gender', old: '女', new: '男' });
    assert.ok(r.error && r.error.includes('write(target="character:林昀#gender")'), JSON.stringify(r));
  });

  test('细纲里改出一个自定义小节：拒', async () => {
    const r = await run({ target: 'plot:1#看点', old: '第三块令牌', new: '第三块令牌\n\n## 场景节拍\n\n一二三' });
    assert.ok(r.error && r.error.includes('同步时会被抹掉'), JSON.stringify(r));
  });

  test('角色卡里新写「第 N 章」：照常改，回执提示', async () => {
    const r = await run({ target: 'character:林昀#身份', old: '外门弟子。', new: '第 3 章起是内门弟子。' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('plot:N#状态变更'), r.text);
  });
});

/** 一次改几处（设计稿验收第 2 条）：同一份原文定位，只写一次盘；哪一项不对，磁盘上一个字节都不动。 */
describe('edits：一次改几处', () => {
  const REL = 'chapters/020-长夜.txt';
  // BOM、CRLF、空行、行首全角空格、结尾两个换行都在：没改到的地方逐字节照旧。
  const RAW = '\uFEFF　　雨下了三天。\r\n\r\n林默走了过去。\r\n　　「你来了。」她说。\r\n\r\n\r\n灯灭了，他没有说话。\r\n天亮了。\r\n\r\n';
  let writes;

  const bytes = () => require('node:fs').readFileSync(t.rel(REL));
  const batch = (edits, extra = {}) => run({ target: 'chapter:20', edits, ...extra });

  beforeEach(() => {
    t.write(REL, RAW);
    project.invalidate();
    resetCtx();
    writes = 0;
    const write = ctx.workspace.write.bind(ctx.workspace);
    ctx.workspace.write = (...args) => {
      writes += 1;
      return write(...args);
    };
  });

  test('五处一起换：只写一次盘，BOM、CRLF、空行与没改到的字照旧', async () => {
    const r = await batch([
      { old: '灯灭了', new: '灯还亮着' },
      { old: '三天', new: '三夜' },
      { old: '走了过去', new: '走过去' },
      { old: '「你来了。」她说。\n\n\n', new: '她没抬头。\n\n' },
      { old: '天亮了。', new: '' },
    ]);
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('已替换 5 处：chapter:20'), r.text);
    assert.equal(writes, 1);
    assert.equal(
      bytes().toString('utf8'),
      '\uFEFF　　雨下了三夜。\r\n\r\n林默走过去。\r\n　　她没抬头。\r\n\r\n灯还亮着，他没有说话。\r\n\r\n\r\n'
    );
    const snaps = await bundle.history.listSnapshots(project, REL);
    assert.equal(snaps.length, 1, JSON.stringify(snaps));
  });

  const good = [{ old: '三天', new: '三夜' }, { old: '走了过去', new: '走过去' }];
  for (const [name, third, ...wants] of [
    ['第 3 项找不到', { old: '没有这句', new: 'x' }, '第 3 项', '找不到'],
    ['第 3 项命中多处', { old: '了', new: 'x' }, '第 3 项', '不唯一'],
    ['第 3 项与前面的交叠', { old: '林默走了', new: 'x' }, '第 3 项', '第 2 项'],
    ['第 3 项接着前一项改完的字', { old: '默走过去', new: 'x' }, '第 3 项', '找不到'],
  ]) {
    test(`${name}：整批不落盘，说清第几项`, async () => {
      const before_ = bytes();
      const r = await batch([...good, third, { old: '天亮了', new: '天黑了' }]);
      for (const want of [...wants, '整批没有落盘']) {
        assert.ok(r.error && r.error.includes(want), `${want}｜${JSON.stringify(r)}`);
      }
      assert.equal(writes, 0);
      assert.ok(bytes().equals(before_), '磁盘上一个字节都不动');
    });
  }

  test('与 old / new / all 互斥；空数组、空 old、形状不对都在动手前拒', async () => {
    const registry = bundle.tools.createNovelTools(ctx);
    for (const [args, want] of [
      [{ edits: good, old: '甲' }, 'old'],
      [{ edits: good, new: '' }, 'new'],
      [{ edits: good, all: false }, 'all'],
      [{ edits: [] }, '至少给一项'],
      [{ edits: [good[0], { old: '', new: 'x' }] }, '第 2 项的 old 是空的'],
      [{ edits: [good[0], { old: '走了过去' }] }, '第 2 项缺少：new'],
      [{ edits: [{ ...good[0], all: true }] }, '第 1 项没有 all'],
      [{ edits: ['三天'] }, 'edits 应该是数组'],
      [{ edits: '三天' }, 'edits 应该是数组'],
      [{}, 'old 是必填的'],
    ]) {
      const issue = registry.check('edit', { target: 'chapter:20', ...args });
      assert.ok(issue && issue.includes(want), `${JSON.stringify(args)}｜${issue}`);
      assert.equal((await run({ target: 'chapter:20', ...args })).error, issue);
    }
    assert.equal(writes, 0);
  });

  test('没用 edits 的调用缺 old：报错与从前逐字一致', () => {
    const registry = bundle.tools.createNovelTools(ctx);
    for (const args of [{ new: 'x' }, { old: '', new: 'x' }, { old: null, new: 'x' }, { old: 1, new: 'x' }]) {
      assert.equal(
        registry.check('edit', { target: 'chapter:20', ...args }),
        'old 是必填的，而且不能是空串：给一段现有的、逐字相同的文字。',
        JSON.stringify(args)
      );
    }
  });

  test('照抄进来的批注标记逐项去掉', async () => {
    const r = await batch([{ old: '雨下了<a1>三天</a1>', new: '雨下了三夜' }, { old: '天亮了', new: '<a2>天黑了</a2>' }]);
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('4 个批注标记已去掉'), r.text);
    const now = bytes().toString('utf8');
    assert.ok(now.includes('雨下了三夜。') && now.includes('天黑了。') && !now.includes('<a'), now);
  });

  test('旧调用照旧：单处替换回执一字不差', async () => {
    const r = await run({ target: 'chapter:20', old: '三天', new: '三夜' });
    assert.equal(r.text, '已替换 1 处：chapter:20');
  });
});

/** 批量走的是与单处同一条路：该拒的一样拒，而且是整批拒——合格的那几项也不落盘。 */
describe('edits：守卫一道不少', () => {
  const REL = '.novelwarden/summaries/021-守卫.md';
  const fine = { old: '林昀翻墙', new: '林昀绕路' };
  let before_;

  beforeEach(async () => {
    resetCtx();
    t.write(
      REL,
      [
        '---', 'sourceHash: 0123456789abcdef', 'targetWords: 2000', '---', '',
        '## 梗概', '', '林昀翻墙。', '', '## 关键事件', '', '- 林昀翻墙进去', '',
        '## 状态变更', '', '一段手写的老话', '- 林昀：受伤', '', '## 连续性事实', '', '- 令牌在林昀手里', '',
      ].join('\n')
    );
    project.invalidate();
    before_ = t.read(REL);
  });

  for (const [name, bad, want] of [
    ['机器字段', { old: 'sourceHash: 0123456789abcdef', new: 'sourceHash: fedcba9876543210' }, '程序记的账（sourceHash）'],
    ['连续性事实', { old: '令牌在林昀手里', new: '令牌丢了' }, '连续性事实'],
    ['结构小节里新写的行', { old: '- 林昀：受伤', new: '- 重伤了一整晚' }, '认不出是谁的'],
    ['自定义小节', { old: '- 林昀翻墙进去', new: '- 林昀翻墙进去\n\n## 场景节拍\n\n一二三' }, '同步时会被抹掉'],
  ]) {
    test(`${name}：拒，同一批里合格的那一项也不落盘`, async () => {
      const r = await run({ target: 'plot:21', edits: [{ ...fine, old: '林昀翻墙。', new: '林昀绕路。' }, bad] });
      assert.ok(r.error && r.error.includes(want), JSON.stringify(r));
      assert.equal(t.read(REL), before_);
    });
  }

  test('带 #小节：每一项都只在这一节里找，节外有的说出来', async () => {
    const ok = await run({ target: 'plot:21#关键事件', edits: [fine, { old: '进去', new: '进门' }] });
    assert.equal(ok.error, undefined, ok.error);
    assert.ok(t.read(REL).includes('- 林昀绕路进门') && t.read(REL).includes('## 梗概\n\n林昀翻墙。'), t.read(REL));
    const now = t.read(REL);
    const r = await run({ target: 'plot:21#关键事件', edits: [{ old: '进门', new: 'x' }, { old: '林昀翻墙', new: 'y' }] });
    assert.ok(r.error && r.error.includes('第 2 项') && r.error.includes('old 在「关键事件」这一节之外出现 1 处'), JSON.stringify(r));
    assert.equal(t.read(REL), now);
  });
});

describe('baseHash：不是读到的那一版就拒', () => {
  const REL = 'chapters/022-改稿.txt';
  const fingerprints = async () => {
    const head = (await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'read').run(ctx, { target: 'chapter:22' })).text.split('\n')[0];
    return { text: /正文指纹 ([0-9a-f]{16})/.exec(head)[1], file: /文件指纹 ([0-9a-f]{16})/.exec(head)[1] };
  };

  beforeEach(() => {
    resetCtx();
    t.write(REL, '\uFEFF他走了过去。\r\n灯灭了。\r\n');
    project.invalidate();
  });

  test('对得上：照改（BOM、CRLF 的文件也对得上），单处与批量都认', async () => {
    const one = await run({ target: 'chapter:22', old: '走了过去', new: '走过去', baseHash: (await fingerprints()).file });
    assert.equal(one.error, undefined, one.error);
    const many = await run({ target: 'chapter:22', edits: [{ old: '灯灭了', new: '灯亮着' }], baseHash: (await fingerprints()).file });
    assert.equal(many.error, undefined, many.error);
    assert.equal(t.read(REL), '\uFEFF他走过去。\r\n灯亮着。\r\n');
  });

  // 只在末尾添了个空行：正文指纹不变，文件指纹变了，照样算改过。
  for (const [name, now] of [
    ['改了字', '\uFEFF他走了过去。\r\n灯灭了，又亮了。\r\n'],
    ['只在末尾添了空行', '\uFEFF他走了过去。\r\n灯灭了。\r\n\r\n'],
  ]) {
    test(`读完之后作者${name}：拒，哪怕 old 还找得到`, async () => {
      const { file } = await fingerprints();
      t.write(REL, now);
      project.invalidate();
      for (const args of [{ old: '走了过去', new: '走过去' }, { edits: [{ old: '走了过去', new: '走过去' }] }]) {
        const r = await run({ target: 'chapter:22', baseHash: file, ...args });
        assert.ok(r.error && r.error.includes('不是你读的那一版') && r.error.includes(file), JSON.stringify(r));
        assert.equal(t.read(REL), now);
      }
    });
  }

  test('错拿正文指纹来填：说清要的是文件指纹；写法不对的动手前就拒', async () => {
    const { text } = await fingerprints();
    const r = await run({ target: 'chapter:22', old: '走了过去', new: '走过去', baseHash: text });
    assert.ok(r.error && r.error.includes('文件指纹'), JSON.stringify(r));
    for (const baseHash of ['', 'abc', 'absent']) {
      assert.ok(tool().check({ target: 'chapter:22', old: 'a', new: 'b', baseHash }).includes('16 位文件指纹'), baseHash);
    }
  });
});
