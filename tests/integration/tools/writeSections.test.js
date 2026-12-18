/**
 * `write` 按小节、按字段写（设计稿 6.1、6.2）：种类 × mode × 小节的矩阵。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | create 只往空节（占位、「无」）里写，overwrite 换整节，append 接在节尾（占位被换掉） | mode 语义表 |
 * | 小节原本没有时插在标准位置，不接到文末 | 作者打开文件看到的顺序要对 |
 * | 对象不存在时直接写小节或字段：按模板建出文件，名字由对象名生成 | 「新建只认对象名」 |
 * | content 带了同名标题自动去掉；带了别的标题拒 | 一次只写一节 |
 * | 整份覆盖只换正文：frontmatter 与标题行沿用磁盘那份；config 的排版偏好、历法、起点留着 | 覆盖 config 丢字段的老 bug |
 * | 分小节的对象整份追加拒，指路 #小节 | 追加到文末等于写进最后一节、绕过校验 |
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

const run = (args) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'write').run(ctx, args);
const ok = async (args) => {
  const r = await run(args);
  assert.equal(r.error, undefined, `${JSON.stringify(args)}｜${r.error}`);
  return r;
};
const fails = async (args, ...wants) => {
  const r = await run(args);
  assert.ok(r.error, `${JSON.stringify(args)} 本该拒写：${r.text}`);
  for (const w of wants) {
    assert.ok(r.error.includes(w), `${w}｜${r.error}`);
  }
  return r;
};
/** 一节的正文（标题后到下一个标题前），没有这一节是 undefined。 */
function sectionOf(text, key) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^#{2,3}\\s+${key}`).test(l));
  if (at < 0) return undefined;
  let end = at + 1;
  while (end < lines.length && !/^#{1,3}\s/.test(lines[end])) end++;
  return lines.slice(at + 1, end).join('\n').trim();
}
const headings = (text) => text.split('\n').filter((l) => /^##\s/.test(l)).map((l) => l.replace(/^##\s+/, ''));

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    md: './src/core/model/markdown.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'writesections', title: '青云剑录' });
  project = t.project;
  const ws = new bundle.ws.Workspace(project);
  await ws.writePlot({
    no: 1,
    title: '夜入青云',
    upstreamHash: '',
    done: false,
    sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭进入宗门' },
  });
  await project.syncManifest();
  ctx = {
    project,
    workspace: ws,
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
    onDelta: () => {},
  };
  // 叙事线一节要挂在已有的线上。
  await ok({ target: 'thread:主线', content: '## 意图\n\n林昭查清沈家旧案。\n', mode: 'create' });
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('细纲按小节', () => {
  test('create：空节（占位）里写进去，回执首行只给对象名', async () => {
    const r = await ok({ target: 'plot:1#关键事件', content: '踩点、失手、翻墙。' });
    assert.ok(r.text.startsWith('已写入 plot:1#关键事件（新建，'), r.text);
    assert.ok(!r.text.includes('.novelwarden'), r.text);
    assert.equal(sectionOf(t.read(PLOT1), '关键事件'), '踩点、失手、翻墙。');
    assert.equal(sectionOf(t.read(PLOT1), '梗概'), '林昭进入宗门');
  });

  test('create：已有内容报错，指路 overwrite / append，磁盘不动', async () => {
    const before_ = t.read(PLOT1);
    await fails({ target: 'plot:1#关键事件', content: '别的。' }, '已经有内容', 'mode=overwrite', 'mode=append');
    assert.equal(t.read(PLOT1), before_);
  });

  test('overwrite：换掉整节，别的节一字不动；content 带的同名标题去掉', async () => {
    const before_ = t.read(PLOT1);
    await ok({ target: 'plot:1#关键事件', content: '## 关键事件\n\n先探后翻。', mode: 'overwrite' });
    const after_ = t.read(PLOT1);
    assert.equal(sectionOf(after_, '关键事件'), '先探后翻。');
    assert.equal(after_.split('\n').filter((l) => l === '## 关键事件').length, 1, after_);
    assert.equal(after_.replace(/## 关键事件\n\n先探后翻。/, ''), before_.replace(/## 关键事件\n\n踩点、失手、翻墙。/, ''));
  });

  test('append：接在节尾；占位的节直接换掉', async () => {
    await ok({ target: 'plot:1#关键事件', content: '收在藏书阁门口。', mode: 'append' });
    assert.equal(sectionOf(t.read(PLOT1), '关键事件'), '先探后翻。\n收在藏书阁门口。');
    await ok({ target: 'plot:1#看点', content: '第三块令牌', mode: 'append' });
    assert.equal(sectionOf(t.read(PLOT1), '看点'), '第三块令牌');
  });

  test('content 里出现别的小节：拒，一次只写一节', async () => {
    await fails({ target: 'plot:1#梗概', content: '新梗概\n\n## 看点\n\n另一节', mode: 'overwrite' }, '一次只写一节', '看点');
  });

  test('原本没有的节插在标准位置：七节之后依次是设定、叙事线、故事时间', async () => {
    await ok({ target: 'plot:1#故事时间', content: '第 1 天，夜里', mode: 'overwrite' });
    await ok({ target: 'plot:1#叙事线', content: '- 主线 · 推进：林昭入宗', mode: 'overwrite' });
    await ok({ target: 'plot:1#设定', content: '- 青云宗〔宗门〕', mode: 'overwrite' });
    const hs = headings(t.read(PLOT1));
    assert.deepEqual(hs.slice(-4), ['连续性事实', '设定', '叙事线', '故事时间'], hs.join('、'));
    const plot = await project.readPlot(PLOT1);
    assert.equal(plot.storyTime, '第 1 天，夜里');
    assert.equal(plot.threads.length, 1);
    assert.equal(plot.lore[0].name, '青云宗');
  });

  test('故事时间不能追加（只有一行）', async () => {
    await fails({ target: 'plot:1#故事时间', content: '+1 天', mode: 'append' }, '只有一行');
  });

  test('对象不存在时写一节：按模板建出细纲，章号与标题只在文件名里，七节都在', async () => {
    const r = await ok({ target: 'plot:9#梗概', content: '火场。', title: '火场' });
    assert.ok(r.text.startsWith('已写入 plot:9#梗概（新建'), r.text);
    const rel = '.novelwarden/summaries/009-火场.md';
    const text = t.read(rel);
    const fm = bundle.md.parseMarkdown(text).frontmatter;
    assert.equal(fm.no, undefined);
    assert.equal(fm.title, undefined);
    assert.ok(!/^# /m.test(text), text);
    assert.deepEqual(headings(text), bundle.plotFile.PLOT_SECTION_KEYS.slice());
    assert.equal(sectionOf(text, '梗概'), '火场。');
  });
});

describe('细纲的字段', () => {
  test('targetWords：create 写进去，已有值再 create 拒，overwrite 换，空串删掉', async () => {
    const r = await ok({ target: 'plot:1#targetWords', content: '3000' });
    assert.ok(r.text.includes('targetWords 改为：3000'), r.text);
    assert.equal((await project.readPlot(PLOT1)).targetWords, 3000);
    await fails({ target: 'plot:1#targetWords', content: '4000' }, '已经有值');
    await ok({ target: 'plot:1#targetWords', content: '4000', mode: 'overwrite' });
    assert.equal((await project.readPlot(PLOT1)).targetWords, 4000);
    await ok({ target: 'plot:1#targetWords', content: '', mode: 'overwrite' });
    assert.equal((await project.readPlot(PLOT1)).targetWords, undefined);
  });

  test('认不出的值拒；标量不能追加', async () => {
    await fails({ target: 'plot:1#targetWords', content: '三千', mode: 'overwrite' }, '正整数');
    await fails({ target: 'plot:1#targetWords', content: '100', mode: 'append' }, '不能追加');
  });
});

describe('角色卡', () => {
  const REL = '.novelwarden/characters/新人.md';

  test('对象不存在时写字段：按模板建卡，name 由对象名生成', async () => {
    await ok({ target: 'character:新人#aliases', content: '阿新、小新' });
    const cards = await project.listCharacters();
    const card = cards.find((c) => c.slug === '新人');
    assert.equal(card.name, '新人');
    assert.deepEqual(card.aliases, ['阿新', '小新']);
    assert.ok(t.read(REL).includes('## 身份'), t.read(REL));
  });

  test('数组字段 append：并集去重', async () => {
    const r = await ok({ target: 'character:新人#aliases', content: '小新、新哥', mode: 'append' });
    assert.ok(r.text.includes('aliases 改为：阿新、小新、新哥'), r.text);
    assert.deepEqual((await project.listCharacters()).find((c) => c.slug === '新人').aliases, ['阿新', '小新', '新哥']);
  });

  test('#身份 三种 mode', async () => {
    await ok({ target: 'character:新人#身份', content: '外门弟子。' });
    await fails({ target: 'character:新人#身份', content: '内门弟子。' }, '已经有内容');
    await ok({ target: 'character:新人#身份', content: '内门弟子。', mode: 'overwrite' });
    await ok({ target: 'character:新人#身份', content: '擅长剑术。', mode: 'append' });
    assert.equal(sectionOf(t.read(REL), '身份'), '内门弟子。\n擅长剑术。');
  });

  test('整份新建：没写的节留占位；自定义小节照写，回执说程序不读它', async () => {
    const r = await ok({ target: 'character:老张', content: '## 身份\n\n客栈掌柜。\n\n## 口头禅\n\n「客官里边请」\n' });
    assert.ok(r.text.includes('「口头禅」不是角色卡的标准小节'), r.text);
    const text = t.read('.novelwarden/characters/老张.md');
    assert.ok(text.includes('## 口头禅'), text);
    assert.equal(sectionOf(text, '外貌'), '（待补充）');
    // 名字就是文件名：卡里不记 name，也没有 # 标题行。
    assert.equal(bundle.md.parseMarkdown(text).frontmatter.name, undefined);
    assert.ok(!/^# /m.test(text), text);
    assert.equal((await project.listCharacters()).find((c) => c.slug === '老张').name, '老张');
  });

  test('整份覆盖：frontmatter 沿用磁盘那份，正文换成 content 的；content 里的名字不落盘', async () => {
    const before_ = bundle.md.parseMarkdown(t.read(REL)).frontmatter;
    const r = await ok({ target: 'character:新人', content: '---\nname: 别的名字\ntags: [配角]\n---\n\n# 别的名字\n\n## 身份\n\n掌门之子。\n', mode: 'overwrite' });
    const text = t.read(REL);
    const fm = bundle.md.parseMarkdown(text).frontmatter;
    assert.equal(fm.name, undefined);
    assert.deepEqual(fm.aliases, before_.aliases);
    assert.deepEqual(fm.tags, ['配角']);
    assert.ok(!text.includes('别的名字'), text);
    assert.equal(sectionOf(text, '身份'), '掌门之子。');
    assert.ok(r.text.includes('name 没写进去：名字就是文件名，改名用 rename'), r.text);
    assert.ok(r.text.includes('「# 别的名字」没写进去'), r.text);
  });

  test('整份追加拒，指路 #小节', async () => {
    await fails({ target: 'character:新人', content: '补一句。', mode: 'append' }, '不能整份追加', '#');
  });

  test('小节以外的散文字拒', async () => {
    await fails({ target: 'character:新人', content: '这个人很怪。\n\n## 身份\n\nx', mode: 'overwrite' }, '只写在小节里');
  });
});

describe('设定条目', () => {
  test('#暗设 认「## 暗设（未揭示）」：换掉那一节，标题原样', async () => {
    t.write('.novelwarden/lore/黑雾.md', '---\ntitle: 黑雾\nkeywords: []\n---\n\n# 黑雾\n\n## 概要\n\n会吞人的雾。\n\n## 暗设（未揭示）\n\n旧的暗设。\n');
    project.invalidate();
    await ok({ target: 'lore:黑雾#暗设', content: '雾是沈家放的。', mode: 'overwrite' });
    const text = t.read('.novelwarden/lore/黑雾.md');
    assert.ok(text.includes('## 暗设（未揭示）\n\n雾是沈家放的。'), text);
    assert.ok(!text.includes('旧的暗设'), text);
  });

  test('新建一条带分类的设定（只写字段）：两节写「（未交代）」，标题由对象名生成', async () => {
    await ok({ target: 'lore:地理/青崖镇#keywords', content: '青崖' });
    const entry = (await project.listLore()).find((e) => e.slug === '地理/青崖镇');
    assert.equal(entry.title, '青崖镇');
    assert.deepEqual(entry.keywords, ['青崖']);
    assert.equal(entry.category, '地理');
    assert.ok(entry.body.includes('## 概要\n\n（未交代）'), entry.body);
  });

  test('brief 超长拒，一行合格的写进去', async () => {
    await fails({ target: 'lore:黑雾#brief', content: '长'.repeat(41) }, '40');
    await ok({ target: 'lore:黑雾#brief', content: '会吞人的雾' });
    assert.equal((await project.listLore()).find((e) => e.slug === '黑雾').brief, '会吞人的雾');
  });

  test('#alwaysInclude：写成布尔、读回常驻；认不出拒；写 false 取消常驻', async () => {
    await fails({ target: 'lore:黑雾#alwaysInclude', content: '也许' }, 'true 或 false');
    await ok({ target: 'lore:黑雾#alwaysInclude', content: 'true' });
    assert.ok(t.read('.novelwarden/lore/黑雾.md').includes('\nalwaysInclude: true\n'));
    assert.equal((await project.listLore()).find((e) => e.slug === '黑雾').alwaysInclude, true);
    await ok({ target: 'lore:黑雾#alwaysInclude', content: 'false', mode: 'overwrite' });
    assert.equal((await project.listLore()).find((e) => e.slug === '黑雾').alwaysInclude, undefined);
  });
});

describe('叙事线文件', () => {
  test('#伏笔 append 两次；格式认不出拒', async () => {
    await ok({ target: 'thread:主线#伏笔', content: '- 玉佩的来历：林昭的玉佩是沈家旧物', mode: 'append' });
    const r = await ok({ target: 'thread:主线#伏笔', content: '- 黑雾的源头：雾是人放的', mode: 'append' });
    assert.ok(r.text.includes('认出 1 条伏笔：黑雾的源头'), r.text);
    const book = await project.readThreads();
    assert.deepEqual(book.threads.find((x) => x.name === '主线').foreshadowing.map((f) => f.name), ['玉佩的来历', '黑雾的源头']);
    await fails({ target: 'thread:主线#伏笔', content: '- 少了冒号', mode: 'append' }, '伏笔名：它是什么');
  });

  test('#kind 只认四种（别名收成规范写法）', async () => {
    await ok({ target: 'thread:主线#kind', content: '主线', mode: 'overwrite' });
    assert.equal((await project.readThreads()).threads.find((x) => x.name === '主线').kind, '主线');
    await fails({ target: 'thread:主线#kind', content: '暗线', mode: 'overwrite' }, '主线 / 支线 / 感情线 / 人物线');
  });

  test('未归属的伏笔：只有「伏笔」一节，按模板建出来', async () => {
    await ok({ target: 'thread:未归属的伏笔#伏笔', content: '- 断剑：剑断在哪里', mode: 'append' });
    const book = await project.readThreads();
    assert.deepEqual(book.unfiled.foreshadowing.map((f) => f.name), ['断剑']);
    await fails({ target: 'thread:未归属的伏笔#意图', content: 'x' }, '伏笔');
  });
});

describe('小说配置与全书走向', () => {
  test('premise#核心冲突 overwrite', async () => {
    await ok({ target: 'premise#核心冲突', content: '林昭要翻案，沈家挡着。', mode: 'overwrite' });
    assert.equal(sectionOf(t.read('.novelwarden/premise.md'), '核心冲突'), '林昭要翻案，沈家挡着。');
  });

  test('config 整份覆盖：分段格式、历法、起点这些 content 没给的字段留着；content 里的排版偏好忽略', async () => {
    const rel = '.novelwarden/config.md';
    const md = bundle.md;
    let text = t.read(rel);
    for (const [k, v] of [['paragraphStyle', 'indent'], ['breakOnPeriod', 'true'], ['calendar', '公历'], ['start', '2024-03-07']]) {
      text = md.setFrontmatterField(text, k, v);
    }
    t.write(rel, text);
    project.invalidate();
    const r = await ok({
      target: 'config',
      content: '---\ngenre: 玄幻\nparagraphStyle: blank\n---\n\n# 小说配置\n\n## 一句话\n\n少年翻案。\n\n## 核心卖点\n\n一章一个反转。\n',
      mode: 'overwrite',
    });
    assert.ok(r.text.includes('paragraphStyle 是程序记的账，已忽略'), r.text);
    const cfg = await project.readBookConfig();
    assert.equal(cfg.genre, '玄幻');
    assert.equal(cfg.paragraphStyle, 'indent');
    assert.equal(cfg.breakOnPeriod, true);
    assert.equal(cfg.calendar, '公历');
    assert.equal(cfg.storyStart, '2024-03-07');
    assert.equal(cfg.sections.核心卖点, '一章一个反转。');
  });

  test('config#structure 认中文标签', async () => {
    const r = await ok({ target: 'config#structure', content: '三幕结构', mode: 'overwrite' });
    assert.ok(r.text.includes('three_act'), r.text);
    assert.equal((await project.readBookConfig()).structure, 'three_act');
  });

  test('config 认不出的小节拒', async () => {
    await fails({ target: 'config', content: '## 世界观\n\nx', mode: 'overwrite' }, '没有「世界观」这一节');
  });
});

describe('整份读写的三种：文风、全文大纲、正文', () => {
  test('style 可以整份追加', async () => {
    await ok({ target: 'style', content: '## 补充\n\n多用短句。', mode: 'append' });
    assert.ok(t.read('.novelwarden/style.md').trimEnd().endsWith('多用短句。'));
  });

  test('global 整份覆盖：through / generatedBy 留着，content 里的 through 忽略', async () => {
    const rel = project.relPath(project.globalSummaryPath);
    const r = await ok({ target: 'global', content: '---\nthrough: 99\n---\n\n# 全文大纲\n\n## 主线进展\n\n林昭入宗。\n', mode: 'overwrite' });
    const fm = bundle.md.parseMarkdown(t.read(rel)).frontmatter;
    assert.equal(fm.through, '0');
    assert.equal(fm.generatedBy, 'novelwarden');
    assert.ok(t.read(rel).includes('林昭入宗。'));
    assert.ok(r.text.includes('through 是程序记的账，已忽略'), r.text);
  });
});
