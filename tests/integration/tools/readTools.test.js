/**
 * 只读三件套：`catalog` / `read` / `search`。
 *
 * 三个都架在已有聚合与 `Workspace` 之上，所以这里验的**不是**底层行为（那有 `tests/integration/workspace/` 守着），
 * 而是这一层自己的活：
 *
 * 1. **只按对象说话**——命中写成 `chapter:3#2`、首行写 `chapter:9（chapters/009-北行.md）`、总览里不出现元数据目录；
 * 2. **截断必须说出来**（AGENTS 第 2 条）：catalog 的「还有 N 项没列」、read 的「第 X–Y 行未读」、search 的 ⚠；
 * 3. **出错给 `error` 而不是抛**——模型看得到 error 就能换条路，抛出去会把整轮循环炸掉；
 * 4. **一个字都不写盘**。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBundle, loadModule } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const { SINGLE_SOURCE_RULES } = loadModule('src/core/tools/novel/rules.ts');

let bundle;
let t;
let project;
let ctx;

/** 跑一个工具，返回 ToolResult。 */
const run = (tool, args = {}) => tool.run(ctx, args);

/** 第 30 章：只有细纲（带 frontmatter，行号要数上它）。 */
const PLOT30 = [
  '---',
  'no: 30',
  'title: 远行',
  'targetWords: 2000',
  '---',
  '',
  '# 第30章 远行',
  '',
  '## 梗概',
  '',
  '出城。',
  '',
  '## 关键事件',
  '',
  '- 城门口告别',
  '- 铜灯熄了',
  '',
  '### 细处',
  '',
  '- 雪落在灯罩上',
  '',
  '## 看点',
  '',
  '- 回头',
  '',
].join('\n');

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'agenttools' });
  project = t.project;

  // 三章正文，只有第 9 章提到「北境」。刻意乱序建，用来验排序不是文件系统顺序。
  t.write('chapters/012-入宗.md', '# 入宗\n\n他站在山门外。\n墙很高。\n');
  t.write('chapters/009-北行.md', '# 北行\n\n「我从没去过北境。」他说。\n那年他十七。\n');
  t.write('chapters/003-楔子.md', '# 楔子\n\n雨下了三天。\n北境的雪他见过三回。\n铜灯亮着。\n');
  t.write(
    '.novelwarden/summaries/012-入宗.md',
    '## 梗概\n\n翻墙进宗门\n\n## 关键事件\n\n山门外等到天黑，三拍\n\n## 看点\n\n令牌\n'
  );
  t.write('.novelwarden/summaries/030-远行.md', PLOT30);
  // 100 行的长文件，用来逼出 read 的行数截断。
  t.write('chapters/020-长章.md', Array.from({ length: 100 }, (_, i) => `第 ${i + 1} 行`).join('\n'));
  // 80 个角色卡：逼出 catalog 的 60 条上限与总览的 30 个上限。第 1 张提到北境与铜灯（没有章号的种类）。
  for (let i = 1; i <= 80; i++) {
    t.write(`.novelwarden/characters/角色${String(i).padStart(2, '0')}.md`, `# 角色${i}\n${i === 1 ? '他去过北境，带着铜灯。\n' : ''}`);
  }
  t.write('.novelwarden/lore/势力/黑雾.md', '---\ntitle: 黑雾\nbrief: 北边的一伙人\n---\n\n# 黑雾\n\n## 概要\n\n北边的一伙人。\n');
  t.write('.novelwarden/threads/主线.md', '---\nkind: 主线\n---\n\n# 主线\n\n## 意图\n\n上山。\n\n## 伏笔\n\n- 令牌：谁给的\n');
  t.write('.novelwarden/config.md', '# 小说配置\n\n## 核心卖点\n\n玄铁令。\n');
  t.write('.novelwarden/premise.md', '# 全书走向\n\n## 分卷走向\n\n玄铁令落到他手里。\n');
  // 对象以外的作者文件；草稿里也有「北境」（缺省不搜）。
  t.write('README.md', '# 说明\n铜灯是道具。\n');
  t.write('notes/人物.txt', '笔记\n');
  t.write('drafts/003-楔子.md', '北境的草稿。\n');
  project.invalidate();

  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { put() {} },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report() {},
  };
});

after(() => {
  if (t) cleanup(t.dir);
});

const toolOf = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const registry = () => bundle.tools.createNovelTools(ctx);

describe('catalog 总览', () => {
  let text;
  before(async () => {
    const r = await run(toolOf('catalog'));
    assert.equal(r.error, undefined, r.error);
    text = r.text;
  });

  test('缺省总览：开头是「一类信息只写一处」五行，基础文档、章节、角色、设定、叙事线都在', () => {
    assert.ok(text.startsWith('# 全书目录\n\n## 一类信息只写一处\n'), text.slice(0, 80));
    const rules = text.slice(0, text.indexOf('## 基础文档'));
    assert.equal(SINGLE_SOURCE_RULES.length, 5);
    for (const rule of SINGLE_SOURCE_RULES) {
      assert.ok(rules.includes(`- ${rule}`), rule);
    }
    for (const want of ['## 基础文档', '- config 小说配置：已填', '- premise 全书走向：已填', '## 章节', '## 角色（80）', '## 设定（1）：lore:势力/黑雾', '## 叙事线（1）：thread:主线']) {
      assert.ok(text.includes(want), `${want}\n${text}`);
    }
  });

  test('章节进度：已写、待同步、只有细纲，跳号写明', () => {
    assert.ok(text.includes('共 5 章：已写 4 章'), text);
    assert.ok(text.includes('待同步 4 章（第 3、9、12、20 章，用 sync 逐章同步）'), text);
    assert.ok(text.includes('只有细纲 1 章（第 30 章）'), text);
    assert.ok(text.includes('⚠ 跳号：第 1–2、4–8、10–11、13–19、21–29 章不存在'), text);
  });

  test('总览不出现元数据目录路径', () => {
    assert.ok(!text.includes('.novelwarden'), text);
  });

  test('角色超 30 个写「等 N 个：catalog scope=character」', () => {
    assert.ok(text.includes('等 80 个：catalog scope=character'), text);
    const line = text.split('\n').find((l) => l.startsWith('## 角色'));
    assert.equal((line.match(/character:/g) ?? []).length, 30, line);
  });

  test('对象以外的作者文件指路 scope=file；没有分卷时不出分卷一节', () => {
    assert.ok(text.includes('- 对象以外的作者文件 2 份：catalog scope=file'), text);
    assert.ok(!text.includes('## 分卷'), text);
  });
});

describe('catalog 列表', () => {
  test('scope=chapter：一章一行，有正文的带路径，只有细纲的写 plot:N 不带路径', async () => {
    const r = await run(toolOf('catalog'), { scope: 'chapter' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('- chapter:9《北行》'), r.text);
    assert.ok(r.text.includes('（chapters/009-北行.md）'), r.text);
    const plotLine = r.text.split('\n').find((l) => l.startsWith('- plot:30'));
    assert.equal(plotLine, '- plot:30《远行》未写 · 细纲已排', r.text);
    assert.ok(!r.text.includes('.novelwarden'), r.text);
    assert.ok(!r.text.includes('〔'), '没有分卷时不写卷名');
  });

  test('scope=chapter 的 from / to 生效；超 limit 说还剩几章、给 from 接着看', async () => {
    const ranged = await run(toolOf('catalog'), { scope: 'chapter', from: 9, to: 20 });
    assert.ok(ranged.text.includes('chapter:9') && ranged.text.includes('chapter:20'), ranged.text);
    assert.ok(!ranged.text.includes('chapter:3') && !ranged.text.includes('plot:30'), ranged.text);
    const cut = await run(toolOf('catalog'), { scope: 'chapter', limit: 2 });
    assert.ok(cut.text.includes('（第 12–30 章还有 3 章没列：from=12 接着看，或用 from / to 缩小范围）'), cut.text);
    const none = await run(toolOf('catalog'), { scope: 'chapter', from: 40 });
    assert.equal(none.error, undefined);
    assert.ok(none.text.includes('之间没有章'), none.text);
  });

  test('catalog from / to 用在别的 scope 上：调用前就报；from 大于 to、不是正整数也报', () => {
    assert.ok(registry().check('catalog', { scope: 'character', from: 1 }).includes('scope=chapter'));
    assert.ok(registry().check('catalog', { from: 2 }).includes('scope=chapter'));
    assert.ok(registry().check('catalog', { scope: 'chapter', from: 5, to: 3 }));
    assert.ok(registry().check('catalog', { scope: 'chapter', from: 0 }));
    assert.ok(registry().check('catalog', { scope: 'nope' }));
    assert.equal(registry().check('catalog', { scope: 'chapter', from: 3, to: 5 }), undefined);
  });

  test('scope=character 缺省 60 条，80 张卡说还剩 20 张', async () => {
    const r = await run(toolOf('catalog'), { scope: 'character' });
    const shown = r.text.split('\n').filter((l) => l.startsWith('- character:')).length;
    assert.equal(shown, 60, r.text.slice(-200));
    assert.ok(r.text.includes('（还有 20 项没列'), r.text.slice(-200));
    const all = await run(toolOf('catalog'), { scope: 'character', limit: 200 });
    assert.equal(all.text.split('\n').filter((l) => l.startsWith('- character:')).length, 80);
  });

  test('scope=lore / thread：对象名、一句话、伏笔数', async () => {
    const lore = await run(toolOf('catalog'), { scope: 'lore' });
    assert.ok(lore.text.includes('- lore:势力/黑雾 · 北边的一伙人 · 同步过的章里还没出现'), lore.text);
    const thread = await run(toolOf('catalog'), { scope: 'thread' });
    assert.ok(thread.text.includes('- thread:主线（主线）'), thread.text);
    assert.ok(thread.text.includes('伏笔 1 条（未收 1）'), thread.text);
  });

  test('scope=file：列根下的 README.md 与 notes/*.txt，不列章节、草稿、元数据目录', async () => {
    const r = await run(toolOf('catalog'), { scope: 'file' });
    const items = r.text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).split(' · ')[0]);
    assert.deepEqual(items, ['notes/人物.txt', 'README.md'], r.text);
  });
});

describe('catalog 分卷与空工程', () => {
  let t2;
  let ctx2;
  before(async () => {
    t2 = await makeTempProject(bundle.project, { prefix: 'catalog-vol' });
    t2.write('chapters/第二卷/001-甲.txt', '甲。');
    t2.write('chapters/第二卷/002-乙.txt', '乙。');
    t2.write('chapters/第十卷/003-丙.txt', '丙。');
    t2.write('chapters/第十卷/004.txt', '丁。');
    t2.write('chapters/005.txt', '戊。');
    fs.mkdirSync(t2.rel('chapters/第十一卷'), { recursive: true });
    fs.mkdirSync(t2.rel('chapters/第三卷'), { recursive: true });
    t2.project.invalidate();
    ctx2 = { ...ctx, project: t2.project, workspace: new bundle.ws.Workspace(t2.project) };
  });
  after(() => {
    if (t2) cleanup(t2.dir);
  });

  test('catalog 分卷：各卷章号区间按章号排，空卷写「空」排最后', async () => {
    const r = await toolOf('catalog').run(ctx2, {});
    const section = r.text.slice(r.text.indexOf('## 分卷'), r.text.indexOf('## 章节'));
    assert.deepEqual(section.trim().split('\n'), [
      '## 分卷（4 个）',
      '- 第二卷：第 1–2 章',
      '- 第十卷：第 3–4 章',
      '- 第三卷：空（接在全书最后的新章落进这里）',
      '- 第十一卷：还没有章',
      '- 不在分卷里：第 5 章',
    ]);
    const table = await toolOf('catalog').run(ctx2, { scope: 'chapter' });
    assert.ok(table.text.includes('- chapter:3《丙》〔第十卷〕'), table.text);
    // 没有标题：卷名或一个空格把章号与字数隔开，不粘成一串数字。
    assert.ok(/^- chapter:4〔第十卷〕\d+ 字 · /m.test(table.text), table.text);
    assert.ok(/^- chapter:5 \d+ 字 · /m.test(table.text), table.text);
  });

  test('catalog 空工程：各节写还没有，不报错', async () => {
    const t3 = await makeTempProject(bundle.project, { prefix: 'catalog-empty' });
    try {
      const c3 = { ...ctx, project: t3.project, workspace: new bundle.ws.Workspace(t3.project) };
      const r = await toolOf('catalog').run(c3, {});
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.includes('还没有章节'), r.text);
      assert.ok(r.text.includes('## 角色（0）：还没有'), r.text);
      for (const scope of ['chapter', 'character', 'lore', 'thread', 'file']) {
        const x = await toolOf('catalog').run(c3, { scope });
        assert.equal(x.error, undefined, `${scope}：${x.error}`);
        assert.ok(x.text.length > 0, scope);
      }
    } finally {
      cleanup(t3.dir);
    }
  });
});

describe('read', () => {
  test('内容带行号', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:9' });
    assert.ok(r.text.includes('1\t# 北行'), JSON.stringify(r.text.slice(0, 80)));
  });

  // 正文的首行带两个指纹：正文指纹与 Chapter.contentHash 同一个口径（记 ledger 时填 textHash），文件指纹是工作区乐观锁的
  // 那一个（edit 的 baseHash）。
  test('首行是「对象名（路径）」，正文带正文指纹与文件指纹', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:9' });
    const ch9 = (await project.listChapters()).find((c) => c.order === 9);
    const file = await ctx.workspace.read('chapters/009-北行.md');
    assert.notEqual(ch9.contentHash, file.hash, '前提：文件末尾有换行，两个指纹不一样');
    assert.equal(r.text.split('\n')[0], `chapter:9（chapters/009-北行.md） · 正文指纹 ${ch9.contentHash} · 文件指纹 ${file.hash}`);
  });

  test('元数据目录里的对象首行只有对象名与文件指纹；路径点名的对象也换成对象名', async () => {
    const byName = await run(toolOf('read'), { target: 'plot:12' });
    const plot = await ctx.workspace.read('.novelwarden/summaries/012-入宗.md');
    assert.equal(byName.text.split('\n')[0], `plot:12 · 文件指纹 ${plot.hash}`);
    const byPath = await run(toolOf('read'), { target: 'chapters/009-北行.md' });
    assert.match(byPath.text, /^chapter:9（chapters\/009-北行\.md） · 正文指纹 [0-9a-f]{16} · 文件指纹 [0-9a-f]{16}\n/, byPath.text.slice(0, 80));
  });

  test('首行的文件指纹原样填进 edit 的 baseHash 就对得上：细纲（整份与一节）、角色卡、设定、叙事线、基础文档；对象以外的文件不给', async () => {
    const files = {
      'character:沈秋': ['.novelwarden/characters/沈秋.md', '## 身份\n\n镖师。\n'],
      'lore:渡口': ['.novelwarden/lore/渡口.md', '## 概要\n\n水边。\n'],
      'thread:寻灯': ['.novelwarden/threads/寻灯.md', '## 作者意图\n\n找灯。\n'],
      style: ['.novelwarden/style.md', '# 文风\n\n短句。\n'],
    };
    // 改细纲会补记一行梗概指纹：原样收回去，别的用例数着它的行号。
    const PLOT30 = '.novelwarden/summaries/030-远行.md';
    const kept = new Map([[PLOT30, t.read(PLOT30)]]);
    for (const [rel, text] of Object.values(files)) {
      kept.set(rel, t.has(rel) ? t.read(rel) : undefined);
      t.write(rel, text);
    }
    project.invalidate();
    try {
      for (const [target, old, next] of [
        ['character:沈秋', '镖师。', '女镖师。'],
        ['lore:渡口', '水边。', '江边。'],
        ['thread:寻灯', '找灯。', '寻灯。'],
        ['style', '短句。', '多用短句。'],
        ['plot:30#看点', '- 回头', '- 他回头'],
      ]) {
        const head = (await run(toolOf('read'), { target })).text.split('\n')[0];
        assert.doesNotMatch(head, /正文指纹/);
        const baseHash = / · 文件指纹 ([0-9a-f]{16})$/.exec(head)?.[1];
        assert.ok(baseHash, head);
        const r = await run(toolOf('edit'), { target, old, new: next, baseHash });
        assert.equal(r.error, undefined, `${target}｜${r.error}`);
        // 改过之后旧指纹就对不上了。
        const again = await run(toolOf('edit'), { target, old: next, new: old, baseHash });
        assert.match(again.error ?? '', /已经不是你读的那一版/, target);
      }
      assert.doesNotMatch((await run(toolOf('read'), { target: 'README.md' })).text.split('\n')[0], /指纹/);
    } finally {
      for (const [rel, text] of kept) text === undefined ? t.remove(rel) : t.write(rel, text);
      project.invalidate();
    }
  });

  test('短文件不加截断说明；结尾的换行不多算一行', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:9' });
    assert.ok(!r.text.includes('未读'), r.text);
    assert.ok(r.text.trimEnd().endsWith('4\t那年他十七。'), r.text);
  });

  test('offset 从指定行开始，行号跟着对', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:20', offset: 50, limit: 3 });
    assert.ok(r.text.includes('50\t第 50 行'), r.text);
    assert.ok(!r.text.includes('49\t'), r.text);
  });

  test('#行号：搜索命中原样交回来，从那一行读起', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:20#50', limit: 2 });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.split('\n')[1].startsWith('50\t第 50 行'), r.text);
    assert.ok((await run(toolOf('read'), { target: 'chapter:20#50', offset: 10 })).error);
  });

  // 不静默截断：模型不知道自己只看了一半，会拿半份正文下结论。
  test('超行数上限时说明「第 X–Y 行未读」', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:20', limit: 10 });
    assert.ok(/第 11–100 行未读，共 100 行/.test(r.text), r.text.slice(-120));
  });

  test('截断说明里给出接着读的 offset', async () => {
    const r = await run(toolOf('read'), { target: 'chapter:20', limit: 10 });
    assert.ok(r.text.includes('offset=11'), r.text.slice(-120));
  });

  test('负 offset：-10 读最后 10 行；-1000 从第 1 行起', async () => {
    const tail = await run(toolOf('read'), { target: 'chapter:20', offset: -10 });
    const lines = tail.text.split('\n').slice(1);
    assert.equal(lines[0], '91\t第 91 行', tail.text);
    assert.equal(lines[lines.length - 1], '100\t第 100 行', tail.text);
    assert.ok(!tail.text.includes('未读'), tail.text);
    const all = await run(toolOf('read'), { target: 'chapter:20', offset: -1000, limit: 1 });
    assert.ok(all.text.includes('1\t第 1 行'), all.text);
  });

  test('read plot:30#关键事件：只回这一节，行号是文件真实行号；拿其中一行做 edit 的 old 能对上', async () => {
    const r = await run(toolOf('read'), { target: 'plot:30#关键事件' });
    assert.equal(r.error, undefined, r.error);
    const [head, ...body] = r.text.split('\n');
    // 只读一节也给整份的文件指纹：edit #小节 的 baseHash 核对的是整份。
    const file = await ctx.workspace.read('.novelwarden/summaries/030-远行.md');
    assert.equal(head, `plot:30#关键事件 · 第 13–20 行 · 文件指纹 ${file.hash}`);
    assert.equal(body[0], '13\t## 关键事件');
    assert.ok(body.includes('18\t### 细处'), '### 子标题在节内');
    assert.ok(!r.text.includes('## 看点'), r.text);
    // 行号对得上磁盘上的文件：第 16 行就是「- 铜灯熄了」，照抄去 edit 的 old 对得上。
    const disk = t.read('.novelwarden/summaries/030-远行.md').split('\n');
    for (const line of body) {
      const [no, text] = line.split('\t');
      assert.equal(disk[Number(no) - 1], text, line);
    }
  });

  test('read #小节 合法但文件里没有：给一句「还没有这一节」，不报错', async () => {
    const r = await run(toolOf('read'), { target: 'plot:12#状态变更' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('还没有「状态变更」这一节'), r.text);
    assert.ok(r.text.includes('write target=plot:12#状态变更'), r.text);
  });

  test('read #字段：frontmatter 里那一行', async () => {
    const r = await run(toolOf('read'), { target: 'plot:30#targetWords' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('4\ttargetWords: 2000'), r.text);
  });

  // 与 write / edit 按字段改写是同一个定位（model 的 frontmatterFieldSpan）：块状数组连同下面的 `- 项` 一起算，
  // 后面的键不算进来；字段名在 target 里大小写写歪了照样认（parseTarget 归一成规范写法）。
  test('read #字段：块状数组连同各项一起读，不带下一个键', async () => {
    const CARD = '.novelwarden/characters/块数组.md';
    t.write(CARD, '---\nname: 块数组\naliases:\n  - 阿块\n  - 小块\ntags: [配角]\n---\n\n# 块数组\n\n## 身份\n\n路人。\n');
    project.invalidate();
    try {
      for (const target of ['character:块数组#aliases', 'character:块数组#Aliases']) {
        const r = await run(toolOf('read'), { target });
        assert.equal(r.error, undefined, r.error);
        assert.deepEqual(r.text.split('\n').slice(1), ['3\taliases:', '4\t  - 阿块', '5\t  - 小块'], r.text);
      }
    } finally {
      t.remove(CARD);
      project.invalidate();
    }
  });

  test('read 负 offset 配 #小节：从这一节末尾倒数', async () => {
    const r = await run(toolOf('read'), { target: 'plot:30#关键事件', offset: -1 });
    assert.deepEqual(r.text.split('\n').slice(1), ['20\t- 雪落在灯罩上']);
  });

  test('read offset 落在小节之外：报错写明这一节的行号范围；落在前面抬到节首', async () => {
    const r = await run(toolOf('read'), { target: 'plot:30#关键事件', offset: 999 });
    assert.ok(r.error && r.error.includes('不在 plot:30#关键事件（第 13–20 行）里'), JSON.stringify(r));
    const early = await run(toolOf('read'), { target: 'plot:30#关键事件', offset: 1, limit: 1 });
    assert.equal(early.text.split('\n')[1], '13\t## 关键事件');
  });

  test('read 普通文件路径：首行只有路径', async () => {
    const r = await run(toolOf('read'), { target: 'README.md' });
    assert.ok(r.text.startsWith('README.md\n1\t# 说明'), r.text);
  });

  // 抛出去会把整轮循环炸掉，而它本来只是猜错了一个文件名。
  test('不存在的文件给 error，不抛', async () => {
    const r = await run(toolOf('read'), { target: 'chapters/根本没有.md' });
    assert.ok(r.error, JSON.stringify(r));
  });

  test('error 说清楚了，模型能据此换路', async () => {
    const byPath = await run(toolOf('read'), { target: 'chapters/根本没有.md' });
    assert.ok(byPath.error.includes('不存在'), byPath.error);
    assert.ok(byPath.error.includes('catalog') || byPath.error.includes('search'), byPath.error);
    const byName = await run(toolOf('read'), { target: 'chapter:99' });
    assert.ok(byName.error.includes('catalog'), byName.error);
  });

  test('越界路径给 error，不抛', async () => {
    const r = await run(toolOf('read'), { target: '../../../etc/passwd' });
    assert.ok(r.error && r.error.includes('工程内相对路径'), JSON.stringify(r));
  });

  test('target 空着给 error', async () => {
    const r = await run(toolOf('read'), {});
    assert.ok(r.error && r.error.includes('必填'), JSON.stringify(r));
  });

  test('目录不是文件，给 error', async () => {
    const r = await run(toolOf('read'), { target: 'chapters/' });
    assert.ok(r.error, JSON.stringify(r));
  });

  test('plain=true：不带行号，正文与前后的说明各隔一个空行；行首空白与空行原样', async () => {
    const REL = 'chapters/040-原样.txt';
    t.write(REL, '　　雨停了。\r\n\r\n　　他推开门。\r\n第四行\r\n');
    project.invalidate();
    try {
      const [head, ...rest] = (await run(toolOf('read'), { target: 'chapter:40', plain: true })).text.split('\n\n');
      assert.match(head, /^chapter:40（.*） · 正文指纹 \w{16} · 文件指纹 \w{16}$/);
      assert.equal(rest.join('\n\n'), '　　雨停了。\n\n　　他推开门。\n第四行');
      const cut = await run(toolOf('read'), { target: 'chapter:40', plain: true, offset: 3, limit: 1 });
      assert.deepEqual(cut.text.split('\n\n').slice(1), ['　　他推开门。', '（第 4–4 行未读，共 4 行。用 offset=4 接着读）']);
    } finally {
      t.remove(REL);
      project.invalidate();
    }
  });
});

/** 一次读几份：每一项就是单读那一份的结果，某一项出错不影响别的；装不下的逐个列出来。 */
describe('read targets：一次读几份', () => {
  const LIMITS = { batch: 40000, one: 20000 };
  const read = (args) => run(toolOf('read'), args);
  /** 拆成 [{ head, body }]，末尾「没读」那一句归 `tail`。 */
  const parse = (text) => {
    const parts = text.split(/^(?==== 第 )/m).map((x) => x.trimEnd());
    const last = parts.length - 1;
    const at = parts[last].lastIndexOf('\n\n（合计到了');
    const tail = at < 0 ? '' : parts[last].slice(at + 2);
    if (at >= 0) parts[last] = parts[last].slice(0, at);
    return { tail, items: parts.map((x) => ({ head: x.slice(0, x.indexOf('\n')), body: x.slice(x.indexOf('\n') + 1) })) };
  };

  test('按给的顺序逐项回，每一项与单读那一份一字不差；读完的写「完整」', async () => {
    const targets = ['chapter:12', 'plot:30#关键事件', 'chapter:3', 'README.md'];
    const r = await read({ targets });
    assert.equal(r.error, undefined, r.error);
    const { items, tail } = parse(r.text);
    assert.equal(tail, '');
    assert.deepEqual(items.map((x) => x.head), targets.map((x, i) => `=== 第 ${i + 1}/4 项 ${x} · 完整 ===`));
    for (const [i, target] of targets.entries()) {
      assert.equal(items[i].body, (await read({ target })).text, target);
    }
  });

  test('某一项认不出、不存在：只在它那里说，别的照读，整次不算失败', async () => {
    const r = await read({ targets: ['第9章', 'chapter:9', 'chapter:99', 'chapters/没有.md', 'plot:12#状态变更', 'chapter:3'] });
    assert.equal(r.error, undefined, r.error);
    const { items } = parse(r.text);
    assert.deepEqual(items.map((x) => /· (.*) ===$/.exec(x.head)[1]), ['出错', '完整', '出错', '出错', '还没有', '完整']);
    assert.equal(items[2].body, (await read({ target: 'chapter:99' })).error);
    assert.equal(r.display.detail, '读到 3 份，出错 3 份');
  });

  test('一项都没读成：整次算失败，照样逐项说', async () => {
    const r = await read({ targets: ['chapter:98', 'chapter:99', 'chapter:99'] });
    assert.ok(r.error && r.error.includes('第 1/3 项') && r.error.includes('第 3/3 项'), JSON.stringify(r));
  });

  test('没读完的写明下一行；#行号 从那一行读起', async () => {
    const REL = 'chapters/041-多行.txt';
    t.write(REL, Array.from({ length: 450 }, (_, i) => `行${i + 1}`).join('\n'));
    project.invalidate();
    try {
      const { items } = parse((await read({ targets: ['chapter:41', 'chapter:41#401'] })).text);
      assert.equal(items[0].head, '=== 第 1/2 项 chapter:41 · 没读完，下一行 401 ===');
      assert.ok(items[1].head.endsWith('chapter:41#401 · 完整 ==='), items[1].head);
      assert.ok(items[1].body.includes('\n401\t行401\n'), items[1].body.slice(0, 120));
    } finally {
      t.remove(REL);
      project.invalidate();
    }
  });

  test('同一份给了两次（路径与对象名也算同一份）：只在第一次给内容', async () => {
    const { items } = parse((await read({ targets: ['chapter:9', 'chapter:3', 'chapter:009', 'chapters/009-北行.md', 'chapter:9#2'] })).text);
    assert.deepEqual(items.map((x) => /· (.*) ===$/.exec(x.head)[1]), ['完整', '完整', '与第 1 项相同', '与第 1 项相同', '完整']);
    assert.equal(items[2].body, '（内容见第 1 项，不重复给）');
  });

  test('合计有上限：停在装得下的最后一项，没读到的照抄就能接着读；后面的小份不插队', async () => {
    const big = [42, 43, 44].map((no) => `chapters/0${no}-大章.txt`);
    for (const rel of big) t.write(rel, Array.from({ length: 30 }, () => '字'.repeat(499)).join('\n'));
    project.invalidate();
    try {
      const r = await read({ targets: ['chapter:42', 'chapter:43', 'chapter:44', 'chapter:9'] });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.length <= LIMITS.batch + 200, String(r.text.length));
      const { items, tail } = parse(r.text);
      assert.equal(items.length, 2);
      assert.equal(tail, `（合计到了 ${LIMITS.batch} 字符的上限，后面 2 项没读，用 targets=["chapter:44","chapter:9"] 接着读）`);
      assert.equal(r.display.detail, '读到 2 份，没读 2 份');
      const rest = parse((await read({ targets: JSON.parse(/targets=(\[.*\]) 接着读/.exec(tail)[1]) })).text);
      assert.deepEqual([rest.items.length, rest.tail], [2, '']);
    } finally {
      for (const rel of big) t.remove(rel);
      project.invalidate();
    }
  });

  test('一行就超过合计上限的文件排第一项时照样给，不会永远读不到', async () => {
    const REL = 'chapters/045-一行.txt';
    t.write(REL, '字'.repeat(LIMITS.batch + 10));
    project.invalidate();
    try {
      const { items, tail } = parse((await read({ targets: ['chapter:45', 'chapter:9'] })).text);
      assert.equal(items.length, 1);
      assert.ok(tail.includes('["chapter:9"]'), tail);
    } finally {
      t.remove(REL);
      project.invalidate();
    }
  });

  test('plain 对每一项都生效', async () => {
    const { items } = parse((await read({ targets: ['chapter:9', 'chapter:3'], plain: true })).text);
    assert.equal(items[0].body, (await read({ target: 'chapter:9', plain: true })).text);
    assert.ok(!/^\d+\t/m.test(items[1].body), items[1].body);
  });

  test('target 与 targets 二选一；targets 不带 offset / limit；空数组、元素不是字符串都在调用前拒', async () => {
    for (const [args, want] of [
      [{ target: 'chapter:9', targets: ['chapter:3'] }, '二选一'],
      [{ targets: [] }, '至少给一个'],
      [{ targets: ['chapter:9'], offset: 2 }, 'offset 只配 target'],
      [{ targets: ['chapter:9'], offset: 2, limit: 1 }, 'offset / limit 只配 target'],
      [{ targets: [9] }, '元素是字符串'],
      [{ targets: 'chapter:9' }, 'targets 应该是数组'],
    ]) {
      const issue = registry().check('read', args);
      assert.ok(issue && issue.includes(want), `${JSON.stringify(args)}｜${issue}`);
      assert.equal((await read(args)).error, issue);
    }
  });

  // 没用新参数的调用，报错与 target 还是 required 时逐字一致。
  test('两个都没给：照旧报缺少 target', () => {
    for (const args of [{}, { offset: 3 }, { target: null }, { target: null, targets: null }]) {
      assert.equal(
        registry().check('read', args),
        '缺少参数：target（要读的对象名（如 chapter:12、plot:12#梗概、character:林默），或对象以外文件的工程内相对路径。）',
        JSON.stringify(args)
      );
    }
  });

  test('上限写在参数说明里', () => {
    const d = toolOf('read').parameters.properties.targets.description;
    for (const want of [LIMITS.batch, LIMITS.one, '重复给只返回一次']) assert.ok(d.includes(want), String(want));
  });
});

describe('search', () => {
  test('命中写成 chapter:3#N', async () => {
    const r = await run(toolOf('search'), { pattern: '北境' });
    assert.ok(/^chapter:3#4  北境的雪他见过三回。$/m.test(r.text), r.text);
  });

  test('命中带整行原文', async () => {
    const r = await run(toolOf('search'), { pattern: '从没去过北境' });
    assert.ok(r.text.includes('「我从没去过北境。」他说。'), r.text);
  });

  // 作者问的是「他**前面**说过吗」，时间线顺序才有意义。
  test('跨章命中按章号升序', async () => {
    const r = await run(toolOf('search'), { pattern: '北境' });
    const order = r.text
      .split('\n')
      .map((l) => /^chapter:(\d+)#/.exec(l))
      .filter(Boolean)
      .map((m) => Number(m[1]));
    assert.ok(order.length >= 2, r.text);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), JSON.stringify(order));
  });

  test('报出扫了几个文件', async () => {
    const r = await run(toolOf('search'), { pattern: '北境' });
    assert.ok(/扫了 \d+ 个文件/.test(r.text), r.text);
  });

  test('search 命中格式：chapter:N#行、plot:N#行、character:名#行、普通文件 路径#行', async () => {
    const r = await run(toolOf('search'), { pattern: '铜灯' });
    for (const want of ['chapter:3#5  铜灯亮着。', 'plot:30#16  - 铜灯熄了', 'character:角色01#2  他去过北境，带着铜灯。', 'README.md#2  铜灯是道具。']) {
      assert.ok(r.text.includes(want), `${want}\n${r.text}`);
    }
    assert.ok(!r.text.includes('.novelwarden'), r.text);
  });

  test('kinds 限定生效', async () => {
    const r = await run(toolOf('search'), { pattern: '山门', kinds: ['plot'] });
    assert.ok(!r.text.includes('chapter:'), r.text);
    assert.ok(r.text.includes('plot:12#'), r.text);
  });

  test('search kinds=config 不搜 premise', async () => {
    const r = await run(toolOf('search'), { pattern: '玄铁令', kinds: ['config'] });
    assert.ok(r.text.includes('config#'), r.text);
    assert.ok(!r.text.includes('premise#'), r.text);
  });

  test('认不出的 kinds 报错并列可用值；旧名（setting、threads…）照认', async () => {
    const issue = registry().check('search', { pattern: '北境', kinds: ['写错的种类名'] });
    assert.ok(issue && issue.includes('写错的种类名') && issue.includes('config / premise'), issue);
    assert.ok((await run(toolOf('search'), { pattern: '北境', kinds: ['写错的种类名'] })).error);
    assert.ok(registry().check('search', { pattern: '北境', kinds: ['draft'] }).includes('草稿'));
    for (const old of ['setting', 'threads', 'globalSummary', 'other', 'outline']) {
      assert.equal(registry().check('search', { pattern: '北境', kinds: [old] }), undefined, old);
    }
    const legacy = await run(toolOf('search'), { pattern: '玄铁令', kinds: ['setting'] });
    assert.ok(legacy.text.includes('config#') && legacy.text.includes('premise#'), legacy.text);
    const outline = await run(toolOf('search'), { pattern: '山门', kinds: ['outline'] });
    assert.ok(outline.text.includes('plot:12#'), outline.text);
  });

  test('search to=8：第 9、12 章的命中不出；角色卡不搜，除非 kinds 点名', async () => {
    const r = await run(toolOf('search'), { pattern: '北境', to: 8 });
    assert.ok(r.text.includes('chapter:3#'), r.text);
    assert.ok(!r.text.includes('chapter:9#') && !r.text.includes('character:'), r.text);
    assert.ok(r.text.includes('要在 kinds 里点名才搜'), r.text);
    const named = await run(toolOf('search'), { pattern: '北境', to: 8, kinds: ['chapter', 'character'] });
    assert.ok(named.text.includes('chapter:3#') && named.text.includes('character:角色01#'), named.text);
    assert.ok(!named.text.includes('chapter:9#'), named.text);
    assert.ok(named.text.includes('character 没有章号，不受 from / to 限制'), named.text);
    // 只点名没有章号的种类：照搜，区间对它不起作用。
    const cards = await run(toolOf('search'), { pattern: '北境', kinds: ['character'], to: 5 });
    assert.ok(cards.text.includes('character:角色01#'), cards.text);
  });

  test('search from 大于 to：调用前就报', () => {
    assert.ok(registry().check('search', { pattern: '北境', from: 9, to: 3 }));
    assert.ok(registry().check('search', { pattern: '北境', from: -1 }));
  });

  test('search 缺省不搜草稿', async () => {
    const r = await run(toolOf('search'), { pattern: '北境的草稿' });
    assert.ok(r.text.includes('没有命中'), r.text);
  });

  // 模型看到「命中 2 处」会当成「全书只有 2 处」，然后据此断言主角从没提过北境。
  test('有丢弃时返回文本里有 ⚠', async () => {
    const r = await run(toolOf('search'), { pattern: '行', limit: 1 });
    assert.ok(r.text.includes('⚠'), r.text);
  });

  test('⚠ 那句说清了丢了几条、怎么缩小', async () => {
    const r = await run(toolOf('search'), { pattern: '行', limit: 1 });
    assert.ok(/丢弃 \d+ 条/.test(r.text), r.text);
    assert.ok(r.text.includes('缩小 kinds 或 from / to'), r.text);
  });

  test('搜不到时明说没命中', async () => {
    const r = await run(toolOf('search'), { pattern: '压根不存在的一串字' });
    assert.ok(r.text.includes('没有命中'), r.text);
  });

  test('pattern 空着给 error', async () => {
    const r = await run(toolOf('search'), { pattern: '  ' });
    assert.ok(r.error && r.error.includes('必填'), JSON.stringify(r));
  });

  test('坏正则降级成字面量并说明', async () => {
    const r = await run(toolOf('search'), { pattern: '北境(', regex: true });
    assert.ok(r.text.includes('⚠'), r.text);
  });
});

describe('三个工具都不写盘', () => {
  let baseline;

  const snapshot = (dir) => {
    const out = {};
    for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
      const p = path.join(entry.parentPath ?? entry.path, entry.name);
      if (entry.isFile()) {
        out[path.relative(dir, p)] = fs.statSync(p).mtimeMs;
      }
    }
    return out;
  };

  before(async () => {
    baseline = snapshot(t.dir);
    for (const scope of ['overview', 'chapter', 'character', 'lore', 'thread', 'file']) {
      await run(toolOf('catalog'), { scope });
    }
    await run(toolOf('read'), { target: 'chapter:9' });
    await run(toolOf('read'), { target: 'plot:30#关键事件' });
    await run(toolOf('read'), { targets: ['chapter:9', 'plot:30', 'chapter:99'], plain: true });
    await run(toolOf('search'), { pattern: '北境' });
  });

  test('磁盘上一个文件都没变', () => {
    assert.deepEqual(snapshot(t.dir), baseline);
  });
});
