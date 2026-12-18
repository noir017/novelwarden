/**
 * 对象名寻址（`tools/novel/locator.ts`）与反方向的路径 → 对象名（`workspace/target.ts`）。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | parseTarget | 零 I/O：九类对象名、全角冒号与大小写、前导零与全角数字、`#小节` 归一（别名、前缀、字段大小写）、行号锚、机器字段与编辑器字段、自由写法给出规范写法、非法章号与名字、路径识别（不切 `#`）、非字符串 |
 * | 小节与字段表 | 与 model 常量逐项一致；每一节、每个字段都 parse 得通；机器字段不与可写字段重叠；`sectionMatchOf` 与 `sectionSpan` 认的是同一节 |
 * | resolveForRead | 同号多份正文、孤儿细纲、镜像缺失、只有细纲、同号细纲；角色卡 slug → name → 别名（slug 优先）；设定跨分类重名、关键词、根下与分类同名；叙事线归一与撞车、未归属的伏笔；四份基础文档；路径换算成对象；旧元数据目录映射且绝不新建 `.novelwarden/` |
 * | resolveForWrite | 新建落点：跟上一章、镜像另一侧、回落标题不进文件名、与 `createChapter` 逐字一致；分卷的连续性与拒写；`checkVolume`；章节根配成 `.` 时的安全网；角色卡、设定、叙事线新建的名字规则；路径写只认已存在的；title / volume / 行号用错地方 |
 * | formatTarget / describeTarget | sample-novel 全部文件往返；同号、孤儿、名字带 `#` 退回路径；越界原样；旧工程不露目录名；回执写法 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject, SAMPLE } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let L;
let settingsNow = {};

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    locator: './src/core/tools/novel/locator.ts',
    markdown: './src/core/model/markdown.ts',
    plotFile: './src/core/model/plotFile.ts',
    types: './src/core/model/types.ts',
    loreFile: './src/core/model/loreFile.ts',
    plotThreads: './src/core/model/plotThreads.ts',
    threadFile: './src/core/model/threadFile.ts',
    settingFile: './src/core/model/settingFile.ts',
    reviewFile: './src/core/model/reviewFile.ts',
  });
  const h = makeFakeHost({ settings: () => settingsNow });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  L = bundle.locator;
});

const parse = (raw) => L.parseTarget(raw);
function ok(r) {
  assert.ok(!L.isTargetError(r), r && r.error);
  return r;
}
function err(r, re) {
  assert.ok(L.isTargetError(r), `应当报错：${JSON.stringify(r)}`);
  if (re) assert.match(r.error, re);
  return r;
}
const parsed = (raw) => ok(parse(raw));
const readOf = (project, raw) => L.resolveForRead(project, parsed(raw));
const writeOf = (project, raw, opts) => L.resolveForWrite(project, parsed(raw), opts);

const CH = '正文。\n';
const plotText = (no, title) => `# 第${no}章 ${title}\n\n## 梗概\n\n甲\n`;
const card = (name, aliases = []) =>
  `---\nname: ${name}${aliases.length ? `\naliases: [${aliases.join(', ')}]` : ''}\n---\n\n# ${name}\n\n## 身份\n\n甲\n`;
const loreText = (title, keywords = []) =>
  `---\ntitle: ${title}${keywords.length ? `\nkeywords: [${keywords.join(', ')}]` : ''}\n---\n\n# ${title}\n\n## 概要\n\n甲\n`;

// ---------------------------------------------------------------- parseTarget

describe('parseTarget · 十类对象名', () => {
  const cases = [
    ['config', 'config', '小说配置'],
    ['premise', 'premise', '全书走向'],
    ['style', 'style', '文风指南'],
    ['review', 'review', '审核指南'],
    ['global', 'global', '全文大纲'],
    ['chapter:12', 'chapter', '第 12 章'],
    ['plot:12', 'plot', '第 12 章的细纲'],
    ['character:林默', 'character', '角色卡 林默'],
    ['lore:势力/黑雾', 'lore', '设定 势力/黑雾'],
    ['thread:主线', 'thread', '叙事线 主线'],
  ];
  for (const [raw, kind, label] of cases) {
    test(`${raw}`, () => {
      const p = parsed(raw);
      assert.equal(p.kind, kind);
      assert.equal(p.canonical, raw);
      assert.equal(p.raw, raw);
      assert.equal(L.labelOfParsed(p), label);
    });
  }

  test('全角冒号、种类大写、冒号两边空白都认', () => {
    for (const raw of ['chapter：12', 'Chapter:12', 'CHAPTER : 12', ' chapter:12 ']) {
      const p = parsed(raw);
      assert.equal(p.kind, 'chapter', raw);
      assert.equal(p.canonical, 'chapter:12', raw);
    }
    assert.equal(parsed('CONFIG').canonical, 'config');
  });

  test('前导零与全角数字归一', () => {
    assert.equal(parsed('chapter:012').no, 12);
    assert.equal(parsed('chapter:012').canonical, 'chapter:12');
    assert.equal(parsed('plot:１２').no, 12);
  });

  test('名字各段两端的空白去掉', () => {
    assert.equal(parsed('lore: 势力 / 黑雾 ').name, '势力/黑雾');
    assert.equal(parsed('character:  林默').canonical, 'character:林默');
  });

  test('第 0 章：chapter:0 能解析，plot:0 报错', () => {
    assert.equal(parsed('chapter:0').no, 0);
    err(parse('plot:0'), /第 0 章.*没有细纲/);
  });
});

describe('parseTarget · #小节、字段与行号', () => {
  test('小节名按归一认，换成规范写法', () => {
    assert.equal(parsed('plot:12#状态 变更').section, '状态变更');
    assert.equal(parsed('character:林默#语言、习惯').section, '语言习惯');
    assert.equal(parsed('config#核心卖点').section, '核心卖点');
    assert.equal(parsed('premise#分卷走向').section, '分卷走向');
  });

  test('叙事线认别名「作者意图」', () => {
    const p = parsed('thread:主线#作者意图');
    assert.equal(p.section, '意图');
    assert.equal(p.field, undefined);
  });

  test('设定的「暗设」按前缀认', () => {
    assert.equal(parsed('lore:黑雾#暗设（未揭示）').section, '暗设');
  });

  test('字段名大小写不敏感，换成规范写法并标 field', () => {
    const p = parsed('plot:12#targetwords');
    assert.equal(p.section, 'targetWords');
    assert.equal(p.field, true);
    assert.equal(parsed('config#WORDSPERCHAPTER').section, 'wordsPerChapter');
  });

  test('#数字 是行号（全角也认），不是小节', () => {
    const p = parsed('chapter:12#48');
    assert.equal(p.line, 48);
    assert.equal(p.section, undefined);
    assert.equal(parsed('plot:3#１２').line, 12);
    assert.equal(parsed('style#3').line, 3, '不分小节的对象也能带行号');
    err(parse('chapter:1#0'), /行号从 1 开始/);
  });

  test('# 后面空着报错', () => {
    err(parse('plot:1#'), /# 后面没写小节名/);
    err(parse('config# '), /# 后面没写小节名/);
  });

  test('认不出的小节：列出这个对象全部的小节与字段；细纲另说不许自定义', () => {
    const e = err(parse('plot:12#场景节拍'), /plot:12 没有「场景节拍」这一节/);
    for (const s of L.SECTIONS_OF.plot) assert.ok(e.error.includes(s), s);
    assert.match(e.error, /可写字段：targetWords/);
    assert.match(e.error, /细纲不许加自定义小节（同步会抹掉）/);
    const c = err(parse('character:林默#经历'));
    for (const s of [...L.SECTIONS_OF.character, ...L.FIELDS_OF.character]) assert.ok(c.error.includes(s), s);
    assert.doesNotMatch(c.error, /细纲不许/);
    assert.doesNotMatch(err(parse('premise#人物')).error, /可写字段/, 'premise 没有可写字段，不写这半句');
  });

  test('未归属的伏笔只有「伏笔」一节、没有字段', () => {
    assert.equal(parsed('thread:未归属的伏笔#伏笔').section, '伏笔');
    const e = err(parse('thread:未归属的伏笔#意图'), /可用的小节：伏笔。/);
    assert.doesNotMatch(e.error, /可写字段/);
    err(parse('thread:未归属的伏笔#kind'));
  });

  test('机器字段、编辑器字段、名字各有各的说法', () => {
    for (const raw of ['plot:12#sourceHash', 'character:林默#updatedThrough', 'plot:1#cast', 'lore:黑雾#bodyHash', 'thread:主线#origin']) {
      err(parse(raw), /是机器字段，由 Novelwarden 维护/);
    }
    err(parse('plot:12#SOURCEHASH'), /sourceHash 是机器字段/);
    err(parse('config#paragraphStyle'), /编辑器的排版偏好/);
    err(parse('character:林默#name'), /就是文件名，改名用 rename/);
    err(parse('lore:黑雾#title'), /就是文件名，改名用 rename/);
  });

  test('正文、文风指南、全文大纲不分小节', () => {
    err(parse('chapter:12#梗概'), /正文没有小节/);
    err(parse('style#叙事视角'), /文风指南不分小节，整份读写/);
    err(parse('global#主线进展'), /全文大纲不分小节/);
  });

  test('审核指南有两个原生小节：逻辑审核、语感审核（归一后认，带行号也认）', () => {
    assert.equal(parsed('review#逻辑审核').section, '逻辑审核');
    assert.equal(parsed('REVIEW # 语感 审核').section, '语感审核');
    assert.equal(parsed('review#12').line, 12);
    assert.equal(L.labelOfParsed(parsed('review#逻辑审核')), '审核指南「逻辑审核」一节');
    err(parse('review#文风'), /review 没有「文风」这一节。可用的小节：逻辑审核、语感审核/);
    err(parse('审核指南:'), /写 review/);
  });

  test('labelOfParsed 带上小节、字段、行号', () => {
    assert.equal(L.labelOfParsed(parsed('plot:12#状态变更')), '第 12 章的细纲「状态变更」一节');
    assert.equal(L.labelOfParsed(parsed('plot:12#targetWords')), '第 12 章的细纲的 targetWords 字段');
    assert.equal(L.labelOfParsed(parsed('chapter:12#48')), '第 12 章第 48 行起');
    assert.equal(L.labelOfParsed(parsed('chapters/012.txt')), 'chapters/012.txt');
  });
});

describe('parseTarget · 自由写法与非法写法', () => {
  test('「第12章」「12」这类写法：报错给出正文与细纲两种规范写法', () => {
    for (const raw of ['第12章', '第十二章', '第12章细纲', '第 12 章的细纲', '12', '１２']) {
      const e = err(parse(raw));
      assert.ok(e.error.includes('chapter:12') && e.error.includes('plot:12'), `${raw}：${e.error}`);
    }
  });

  test('ch12 / chapter12 / chapter 12：写成 chapter:12', () => {
    for (const raw of ['ch12', 'chapter12', 'chapter 12', 'CH12']) {
      err(parse(raw), /写成 chapter:12。/);
    }
  });

  test('中文种类名：给出规范写法', () => {
    err(parse('角色:林默'), /写 character:林默/);
    err(parse('人物：林默'), /写 character:林默/);
    err(parse('设定：势力/黑雾'), /写 lore:势力\/黑雾/);
    err(parse('细纲:12'), /写 plot:12/);
    err(parse('细纲:十二'), /写 plot:12/);
    err(parse('线:主线'), /写 thread:主线/);
    err(parse('配置:'), /写 config。/);
    err(parse('全书走向：x'), /写 premise。/);
  });

  test('非法章号各有说法', () => {
    err(parse('chapter:'), /后面要写章号/);
    for (const raw of ['chapter:-1', 'chapter:1.5', 'chapter:abc']) {
      err(parse(raw), /章号只写阿拉伯数字的正整数/);
    }
    err(parse('chapter:十二'), /写 chapter:12。/);
    err(parse('chapter:100000'), /最多 5 位/);
    err(parse('chapter:12-夜访'), /章号后面不跟标题：写 chapter:12；新建时标题用 title 参数/);
    err(parse('plot:012 夜访'), /写 plot:12/);
  });

  test('非法名字各有说法', () => {
    err(parse('character:'), /character: 后面要写角色名/);
    err(parse('lore:  '), /设定名/);
    err(parse('thread:'), /线名/);
    err(parse('chapter:1\u0007'), /控制字符/);
    err(parse('lore:势力\\黑雾'), /反斜杠/);
    for (const raw of ['lore:../x', 'lore:.x/黑雾', 'lore:势力//黑雾', 'character:./林默']) {
      err(parse(raw), /不能有空段或 \.\./);
    }
    err(parse('thread:a/b'), /叙事线不分子目录/);
    err(parse('character:a:b'), /路径点名/);
    err(parse('lore:势力：黑雾'), /路径点名/);
  });

  test('认不出的给通用速查', () => {
    err(parse('林默'), /认不出「林默」。对象名：config/);
  });

  test('非字符串与空串：target 必填', () => {
    for (const raw of [null, undefined, 12, {}, '', '   ']) {
      err(parse(raw), /target 是必填的/);
    }
  });
});

describe('parseTarget · 路径', () => {
  test('含 /、以 . 开头、带扩展名的认成路径，反斜杠转正斜杠', () => {
    assert.deepEqual(
      ['chapters/012.txt', '.novelwarden/config.md', 'chapters\\012.txt', 'README.md'].map((raw) => {
        const p = parsed(raw);
        return [p.kind, p.path, p.canonical];
      }),
      [
        ['file', 'chapters/012.txt', 'chapters/012.txt'],
        ['file', '.novelwarden/config.md', '.novelwarden/config.md'],
        ['file', 'chapters/012.txt', 'chapters/012.txt'],
        ['file', 'README.md', 'README.md'],
      ]
    );
  });

  test('路径不切 #：名字含 # 的文件只能这样点名', () => {
    const p = parsed('notes/a#b.md');
    assert.equal(p.path, 'notes/a#b.md');
    assert.equal(p.section, undefined);
  });

  test('越界、绝对路径、盘符拒绝', () => {
    for (const raw of ['../x.md', '/abs/x.md', 'C:\\x.md']) {
      err(parse(raw), /只认工程内相对路径/);
    }
  });
});

describe('小节与字段表', () => {
  test('与 model 常量逐项一致', () => {
    const { plotFile, types, loreFile, plotThreads, threadFile, settingFile, reviewFile } = bundle;
    assert.deepEqual(L.SECTIONS_OF.plot, [
      ...plotFile.PLOT_SECTION_KEYS,
      loreFile.PLOT_LORE_KEY,
      plotThreads.PLOT_THREADS_KEY,
      plotFile.PLOT_TIME_KEY,
    ]);
    assert.deepEqual(L.SECTIONS_OF.character, types.CHARACTER_SECTION_KEYS);
    assert.deepEqual(L.SECTIONS_OF.lore, [...loreFile.LORE_BODY_KEYS, types.CHANGES_KEY, loreFile.LORE_HIDDEN_KEY]);
    assert.deepEqual(L.SECTIONS_OF.thread, threadFile.THREAD_SECTION_KEYS);
    assert.deepEqual(L.SECTIONS_OF.config, settingFile.CONFIG_SECTION_KEYS);
    assert.deepEqual(L.SECTIONS_OF.premise, settingFile.PREMISE_SECTION_KEYS);
    assert.deepEqual(L.SECTIONS_OF.review, reviewFile.REVIEW_SECTION_KEYS);
    for (const kind of ['style', 'global', 'chapter']) assert.deepEqual(L.SECTIONS_OF[kind], [], kind);
    assert.ok(L.UNFILED_SECTIONS.every((s) => threadFile.THREAD_SECTION_KEYS.includes(s)));
    assert.deepEqual([...L.OBJECT_KINDS].sort(), Object.keys(L.SECTIONS_OF).sort());
    assert.deepEqual([...L.OBJECT_KINDS].sort(), Object.keys(L.FIELDS_OF).sort());
  });

  test('细纲的设定 / 叙事线 / 故事时间按 renderPlotFile 的顺序排在七节后面', () => {
    const text = bundle.plotFile.renderPlotFile({
      no: 1,
      title: '甲',
      upstreamHash: '',
      done: false,
      sections: bundle.plotFile.emptyPlotSections(),
      lore: [],
      threads: [],
      storyTime: '',
    });
    const headings = text.split('\n').filter((l) => /^## /.test(l)).map((l) => l.slice(3));
    assert.deepEqual(headings, L.SECTIONS_OF.plot);
  });

  test('每一节、每个字段都 parse 得通', () => {
    const sample = { plot: 'plot:1', character: 'character:林默', lore: 'lore:黑雾', thread: 'thread:主线', config: 'config', premise: 'premise' };
    for (const [kind, raw] of Object.entries(sample)) {
      for (const s of L.SECTIONS_OF[kind]) {
        const p = parsed(`${raw}#${s}`);
        assert.equal(p.section, s, `${raw}#${s}`);
        assert.equal(p.field, undefined);
      }
      for (const f of L.FIELDS_OF[kind]) {
        const p = parsed(`${raw}#${f}`);
        assert.equal(p.section, f, `${raw}#${f}`);
        assert.equal(p.field, true);
      }
    }
  });

  test('机器字段、编辑器字段不与可写字段重叠', () => {
    const writable = Object.values(L.FIELDS_OF).flat();
    for (const f of [...L.MACHINE_FIELDS, ...L.EDITOR_FIELDS]) assert.ok(!writable.includes(f), f);
    for (const f of ['sourceHash', 'writtenFrom', 'upstreamHash', 'cast', 'updatedThrough', 'bodyHash', 'appearsIn', 'firstAppear', 'lastSeen']) {
      assert.ok(L.MACHINE_FIELDS.includes(f), `设计稿 3.5 的九项：${f}`);
    }
  });

  test('sectionMatchOf 与 sectionSpan 认的是同一节', () => {
    const md = bundle.markdown;
    const lore = '# 黑雾\n\n## 概要\n\n甲\n\n## 暗设（未揭示）\n\n乙\n';
    assert.equal(md.sectionSpan(lore, '暗设', L.sectionMatchOf('lore')).heading, '暗设（未揭示）');
    assert.equal(md.sectionSpan(lore, '概要', L.sectionMatchOf('lore')).start, 2);
    const thread = '# 主线\n\n## 作者意图\n\n甲\n\n## 伏笔\n\n- 玉佩：来历\n';
    assert.equal(md.sectionSpan(thread, '意图', L.sectionMatchOf('thread')).heading, '作者意图');
    assert.equal(md.sectionSpan(thread, '伏笔', L.sectionMatchOf('thread')).start, 6);
    assert.equal(md.sectionSpan('## 状态 变更\n\n甲\n', '状态变更', L.sectionMatchOf('plot')).start, 0);
  });
});

// ---------------------------------------------------------------- resolveForRead

describe('resolveForRead', () => {
  let t;
  let project;

  before(async () => {
    t = await makeTempProject(bundle.project, { prefix: 'locator-read', title: '寻址' });
    project = t.project;
    t.write('chapters/000-序.txt', CH);
    t.write('chapters/001-楔子.txt', CH);
    t.write('chapters/第一卷/002-入镇.txt', CH);
    t.write('.novelwarden/summaries/第一卷/002-入镇.md', plotText(2, '入镇'));
    // 第 3 章：正文在卷里的子目录，镜像细纲缺着，另有一份改名前留下的孤儿。
    t.write('chapters/第一卷/上/003-夜访.txt', CH);
    t.write('.novelwarden/summaries/第一卷/003-旧名.md', plotText(3, '旧名'));
    // 第 4 章：镜像细纲在，另有一份孤儿。
    t.write('chapters/第一卷/004-雪夜.txt', CH);
    t.write('.novelwarden/summaries/第一卷/004-雪夜.md', plotText(4, '雪夜'));
    t.write('.novelwarden/summaries/004-废稿.md', plotText(4, '废稿'));
    // 第 5 章：同号两份正文。
    t.write('chapters/第一卷/005-甲.txt', CH);
    t.write('chapters/第一卷/005-乙.txt', CH);
    t.write('.novelwarden/summaries/第一卷/005-甲.md', plotText(5, '甲'));
    // 第 6 章只有细纲；第 7 章没有正文、两份细纲。
    t.write('.novelwarden/summaries/第一卷/006-计划.md', plotText(6, '计划'));
    t.write('.novelwarden/summaries/007-一.md', plotText(7, '一'));
    t.write('.novelwarden/summaries/007-二.md', plotText(7, '二'));

    t.write('.novelwarden/characters/林默.md', card('林默', ['阿默']));
    t.write('.novelwarden/characters/主角/林昭.md', card('林昭'));
    t.write('.novelwarden/characters/沈青.md', card('沈青', ['阿青']));
    t.write('.novelwarden/characters/沈青姑.md', card('沈青姑', ['阿青']));
    t.write('.novelwarden/characters/周七.md', card('周七'));
    t.write('.novelwarden/characters/老周.md', card('周七'));

    t.write('.novelwarden/lore/势力/黑雾.md', loreText('黑雾', ['雾门']));
    t.write('.novelwarden/lore/地理/黑雾.md', loreText('黑雾'));
    t.write('.novelwarden/lore/玉佩.md', loreText('玉佩'));
    t.write('.novelwarden/lore/器物/玉佩.md', loreText('玉佩'));
    t.write('.novelwarden/lore/青崖镇.md', loreText('青崖镇', ['青崖']));
    t.write('.novelwarden/lore/宗门/青云宗.md', loreText('青云宗', ['青云']));
    t.write('.novelwarden/lore/宗门/青云剑派.md', loreText('青云剑派', ['青云']));

    t.write('.novelwarden/threads/主线.md', '# 主线\n\n## 意图\n\n甲\n');
    t.write('.novelwarden/threads/感情 线.md', '# 感情 线\n\n## 意图\n\n甲\n');
    t.write('.novelwarden/threads/支线.md', '# 支线\n');
    t.write('.novelwarden/threads/支 线.md', '# 支 线\n');

    t.write('README.md', '# 说明\n');
    project.invalidate();
  });

  after(() => cleanup(t.dir));

  test('chapter：单份、不存在、同号两份', async () => {
    const r = ok(await readOf(project, 'chapter:2'));
    assert.deepEqual(
      [r.kind, r.artifact, r.no, r.relPath, r.canonical, r.label, r.exists],
      ['chapter', 'chapter', 2, 'chapters/第一卷/002-入镇.txt', 'chapter:2', '第 2 章', true]
    );
    err(await readOf(project, 'chapter:99'), /没有第 99 章正文。catalog scope=chapter/);
    const dup = err(await readOf(project, 'chapter:5'), /第 5 章有 2 份正文.*用路径点名读哪一份/);
    assert.deepEqual(dup.candidates, ['chapters/第一卷/005-乙.txt', 'chapters/第一卷/005-甲.txt']);
  });

  test('chapter:0 认得已有的序章', async () => {
    assert.equal(ok(await readOf(project, 'chapter:0')).relPath, 'chapters/000-序.txt');
  });

  test('plot：有正文认镜像', async () => {
    const r = ok(await readOf(project, 'plot:2'));
    assert.equal(r.relPath, '.novelwarden/summaries/第一卷/002-入镇.md');
    assert.equal(r.canonical, 'plot:2');
    assert.equal(r.artifact, 'plot');
    assert.deepEqual(r.notes, []);
  });

  test('plot：镜像在、另有孤儿时 notes 提示孤儿', async () => {
    const r = ok(await readOf(project, 'plot:4'));
    assert.equal(r.relPath, '.novelwarden/summaries/第一卷/004-雪夜.md');
    assert.equal(r.notes.length, 1);
    assert.match(r.notes[0], /另有一份没配上正文的细纲 \.novelwarden\/summaries\/004-废稿\.md/);
  });

  test('plot：正文在、镜像缺、有孤儿：报还没有细纲并点出孤儿', async () => {
    const e = err(await readOf(project, 'plot:3'), /第 3 章还没有细纲。/);
    assert.match(e.error, /003-旧名\.md.*要看就用路径读/);
  });

  test('plot：只有细纲认那一份；同号两份细纲报歧义', async () => {
    assert.equal(ok(await readOf(project, 'plot:6')).relPath, '.novelwarden/summaries/第一卷/006-计划.md');
    const e = err(await readOf(project, 'plot:7'), /第 7 章有 2 份细纲/);
    assert.equal(e.candidates.length, 2);
    err(await readOf(project, 'plot:99'), /没有第 99 章的细纲/);
  });

  test('plot：同号两份正文时也报歧义，候选是已有的镜像细纲', async () => {
    const e = err(await readOf(project, 'plot:5'), /第 5 章有 2 份正文.*细纲跟着正文各有一份/);
    assert.deepEqual(e.candidates, ['.novelwarden/summaries/第一卷/005-甲.md']);
  });

  test('character：slug、name（子目录里的卡）、别名（带 notes）、别名撞两张卡、不存在', async () => {
    const bySlug = ok(await readOf(project, 'character:林默'));
    assert.deepEqual([bySlug.relPath, bySlug.slug, bySlug.name, bySlug.canonical, bySlug.label], [
      '.novelwarden/characters/林默.md',
      '林默',
      '林默',
      'character:林默',
      '角色卡 林默',
    ]);
    const byName = ok(await readOf(project, 'character:林昭'));
    assert.equal(byName.relPath, '.novelwarden/characters/主角/林昭.md');
    assert.equal(byName.canonical, 'character:主角/林昭');
    assert.equal(ok(await readOf(project, 'character:主角/林昭')).relPath, byName.relPath, '子目录 slug 也认');
    const byAlias = ok(await readOf(project, 'character:阿默'));
    assert.equal(byAlias.relPath, '.novelwarden/characters/林默.md');
    assert.match(byAlias.notes[0], /「阿默」是 林默 的别名，读的是 character:林默/);
    const dup = err(await readOf(project, 'character:阿青'), /「阿青」对上了 2 张角色卡/);
    assert.deepEqual([...dup.candidates].sort(), ['character:沈青', 'character:沈青姑']);
    err(await readOf(project, 'character:无名氏'), /没有叫「无名氏」的角色卡/);
  });

  test('character：name 与另一张卡的 slug 相同时 slug 优先，不算歧义', async () => {
    assert.equal(ok(await readOf(project, 'character:周七')).relPath, '.novelwarden/characters/周七.md');
    assert.equal(ok(await readOf(project, 'character:老周')).relPath, '.novelwarden/characters/老周.md');
  });

  test('lore：分类/名、跨分类重名报错列全、名字归一、关键词带 notes、不存在', async () => {
    const r = ok(await readOf(project, 'lore:势力/黑雾'));
    assert.deepEqual([r.relPath, r.slug, r.name, r.canonical, r.label], [
      '.novelwarden/lore/势力/黑雾.md',
      '势力/黑雾',
      '黑雾',
      'lore:势力/黑雾',
      '设定 势力/黑雾',
    ]);
    const dup = err(await readOf(project, 'lore:黑雾'), /「黑雾」有 2 条设定.*写全分类/);
    assert.deepEqual([...dup.candidates].sort(), ['lore:势力/黑雾', 'lore:地理/黑雾'].sort());
    assert.equal(ok(await readOf(project, 'lore:势力/黑 雾')).relPath, '.novelwarden/lore/势力/黑雾.md', '名字按归一认');
    const kw = ok(await readOf(project, 'lore:雾门'));
    assert.equal(kw.relPath, '.novelwarden/lore/势力/黑雾.md');
    assert.match(kw.notes[0], /「雾门」是 lore:势力\/黑雾 的关键词/);
    err(await readOf(project, 'lore:青云'), /是 2 条设定的关键词/);
    err(await readOf(project, 'lore:不存在'), /没有叫「不存在」的设定。catalog scope=lore/);
  });

  test('lore：根下与分类里同名时，slug 精确命中根下那条并提示另一条', async () => {
    const r = ok(await readOf(project, 'lore:玉佩'));
    assert.equal(r.relPath, '.novelwarden/lore/玉佩.md');
    assert.match(r.notes[0], /另有同名设定 lore:器物\/玉佩/);
    assert.equal(ok(await readOf(project, 'lore:器物/玉佩')).relPath, '.novelwarden/lore/器物/玉佩.md');
  });

  test('thread：普通线、归一后的名字、归一后撞车、不存在', async () => {
    const r = ok(await readOf(project, 'thread:主线'));
    assert.deepEqual([r.relPath, r.canonical, r.artifact, r.label], ['.novelwarden/threads/主线.md', 'thread:主线', 'threads', '叙事线 主线']);
    const norm = ok(await readOf(project, 'thread:感情线'));
    assert.equal(norm.relPath, '.novelwarden/threads/感情 线.md');
    assert.equal(norm.canonical, 'thread:感情 线');
    assert.equal(ok(await readOf(project, 'thread:支线')).relPath, '.novelwarden/threads/支线.md', '文件名精确对得上的优先');
    const dup = err(await readOf(project, 'thread:支　线'), /对上了 2 条叙事线/);
    assert.equal(dup.candidates.length, 2);
    err(await readOf(project, 'thread:暗线'), /没有叫「暗线」的叙事线/);
  });

  test('thread:未归属的伏笔：不存在不报错，建了就认', async () => {
    const before = ok(await readOf(project, 'thread:未归属的伏笔'));
    assert.deepEqual([before.relPath, before.exists], ['.novelwarden/threads/未归属的伏笔.md', false]);
    t.write('.novelwarden/threads/未归属的伏笔.md', '## 伏笔\n');
    try {
      const after = ok(await readOf(project, 'thread:未归属 的伏笔'));
      assert.deepEqual([after.relPath, after.exists, after.canonical], ['.novelwarden/threads/未归属的伏笔.md', true, 'thread:未归属的伏笔']);
    } finally {
      t.remove('.novelwarden/threads/未归属的伏笔.md');
    }
  });

  test('审核指南是可选的基础文档：不存在不报错（exists:false），对象名与落点照给', async () => {
    const r = ok(await readOf(project, 'review#语感审核'));
    assert.deepEqual(
      [r.kind, r.relPath, r.exists, r.artifact, r.canonical, r.section],
      ['review', '.novelwarden/review.md', false, 'review', 'review', '语感审核']
    );
  });

  test('四份基础文档：存在与不存在', async () => {
    for (const [raw, rel, artifact] of [
      ['config', '.novelwarden/config.md', 'setting'],
      ['premise', '.novelwarden/premise.md', 'setting'],
      ['style', '.novelwarden/style.md', 'style'],
      ['global', '.novelwarden/summaries/global.md', 'globalSummary'],
    ]) {
      const r = ok(await readOf(project, raw));
      assert.deepEqual([r.relPath, r.exists, r.artifact, r.canonical], [rel, true, artifact, raw], raw);
    }
    const style = t.read('.novelwarden/style.md');
    t.remove('.novelwarden/style.md');
    try {
      const r = ok(await readOf(project, 'style'));
      assert.equal(r.exists, false, '不存在不报错，由工具决定怎么说');
    } finally {
      t.write('.novelwarden/style.md', style);
    }
  });

  test('路径：换算成对象、孤儿细纲用路径点名、普通文件、找不到时的提示、目录', async () => {
    const ch = ok(await readOf(project, 'chapters/001-楔子.txt'));
    assert.deepEqual([ch.kind, ch.no, ch.canonical, ch.label], ['chapter', 1, 'chapter:1', '第 1 章']);
    const orphan = ok(await readOf(project, '.novelwarden/summaries/004-废稿.md'));
    assert.deepEqual([orphan.kind, orphan.no, orphan.canonical], ['plot', 4, '.novelwarden/summaries/004-废稿.md']);
    const dupCh = ok(await readOf(project, 'chapters/第一卷/005-甲.txt'));
    assert.deepEqual([dupCh.kind, dupCh.canonical], ['chapter', 'chapters/第一卷/005-甲.txt'], '同号正文用路径能精确点名');
    const cardByPath = ok(await readOf(project, '.novelwarden/characters/主角/林昭.md'));
    assert.deepEqual([cardByPath.kind, cardByPath.slug, cardByPath.canonical], ['character', '主角/林昭', 'character:主角/林昭']);
    const readme = ok(await readOf(project, 'README.md'));
    assert.deepEqual([readme.kind, readme.artifact, readme.canonical, readme.exists], ['file', 'other', 'README.md', true]);
    err(await readOf(project, 'notes/a#b.md'), /文件不存在：notes\/a#b\.md。路径不带 #小节/);
    err(await readOf(project, 'notes/x.md'), /文件不存在：notes\/x\.md。$/);
    err(await readOf(project, 'chapters/第一卷'), /是目录，不是文件/);
  });

  test('section / field / line 原样带过来，label 用解析后的真名', async () => {
    const r = ok(await readOf(project, 'character:阿默#身份'));
    assert.equal(r.section, '身份');
    assert.equal(r.label, '角色卡 林默「身份」一节');
    assert.equal(ok(await readOf(project, 'plot:2#targetWords')).field, true);
    assert.equal(ok(await readOf(project, 'chapter:2#3')).line, 3);
  });
});

describe('resolveForRead · 旧元数据目录', () => {
  let legacy;
  let oldV1;
  let modern;

  before(async () => {
    legacy = await makeTempProject(bundle.project, { prefix: 'locator-nf', title: '旧书' });
    fs.renameSync(legacy.rel('.novelwarden'), legacy.rel('.novelforge'));
    legacy.project = bundle.project.NovelProject.open(legacy.dir);
    legacy.write('.novelforge/characters/林昭.md', card('林昭'));
    legacy.write('chapters/001-楔子.txt', CH);
    legacy.write('.novelforge/summaries/001-楔子.md', plotText(1, '楔子'));
    legacy.project.invalidate();

    oldV1 = await makeTempProject(bundle.project, { prefix: 'locator-v1', title: '更旧的书' });
    fs.renameSync(oldV1.rel('.novelwarden'), oldV1.rel('.novel'));
    oldV1.project = bundle.project.NovelProject.open(oldV1.dir);

    modern = await makeTempProject(bundle.project, { prefix: 'locator-nw', title: '新书' });
  });

  after(() => {
    for (const t of [legacy, oldV1, modern]) if (t) cleanup(t.dir);
  });

  test('对象名在旧工程上落到旧目录', async () => {
    assert.equal(ok(await readOf(legacy.project, 'character:林昭')).relPath, '.novelforge/characters/林昭.md');
    assert.equal(ok(await readOf(legacy.project, 'config')).relPath, '.novelforge/config.md');
    assert.equal(ok(await readOf(legacy.project, 'plot:1')).relPath, '.novelforge/summaries/001-楔子.md');
  });

  test('.novelwarden/ 路径映射到实际的旧目录，对象名里看不到目录名', async () => {
    const r = ok(await readOf(legacy.project, '.novelwarden/characters/林昭.md'));
    assert.deepEqual([r.kind, r.relPath, r.canonical], ['character', '.novelforge/characters/林昭.md', 'character:林昭']);
    assert.equal(ok(await readOf(legacy.project, './.novelwarden/config.md')).relPath, '.novelforge/config.md');
    assert.equal(ok(await readOf(legacy.project, '.novelforge/config.md')).relPath, '.novelforge/config.md');
    assert.equal(ok(await readOf(oldV1.project, '.novelwarden/config.md')).relPath, '.novel/config.md');
    err(await readOf(legacy.project, '.novelwarden-extra/a.md'), /文件不存在：\.novelwarden-extra\/a\.md/);
    assert.ok(!fs.existsSync(legacy.rel('.novelwarden')), '绝不新建 .novelwarden/');
  });

  // 目录本身也走同一套映射：报「是目录」时报的是实际的旧目录，说明确实映射过去了。
  test('目录也映射：.novelwarden、.novelwarden/、.novelwarden/characters', async () => {
    err(await readOf(legacy.project, '.novelwarden'), /^\.novelforge 是目录/);
    err(await readOf(legacy.project, '.novelwarden/'), /^\.novelforge 是目录/);
    err(await readOf(legacy.project, '.novelwarden/characters'), /^\.novelforge\/characters 是目录/);
    err(await readOf(oldV1.project, '.novelwarden/characters'), /^\.novel\/characters 是目录/);
    err(await readOf(modern.project, '.novelwarden/characters'), /^\.novelwarden\/characters 是目录/);
    assert.ok(!fs.existsSync(legacy.rel('.novelwarden')), '绝不新建 .novelwarden/');
  });

  test('新工程不映射；工程根下真有 .novelwarden/ 时也不映射', async () => {
    assert.equal(ok(await readOf(modern.project, '.novelwarden/config.md')).relPath, '.novelwarden/config.md');
  });

  test('写：对象名与路径都落旧目录，不新建 .novelwarden/', async () => {
    const r = ok(await writeOf(legacy.project, 'character:林汐'));
    assert.equal(r.relPath, '.novelforge/characters/林汐.md');
    const byPath = ok(await writeOf(legacy.project, '.novelwarden/characters/林昭.md'));
    assert.equal(byPath.relPath, '.novelforge/characters/林昭.md');
    assert.ok(!fs.existsSync(legacy.rel('.novelwarden')));
  });
});

// ---------------------------------------------------------------- resolveForWrite

describe('resolveForWrite · 章节与细纲的落点', () => {
  let t;
  let project;

  before(async () => {
    t = await makeTempProject(bundle.project, { prefix: 'locator-write', title: '落点' });
    project = t.project;
    t.write('chapters/第一卷/001-甲.txt', CH);
    t.write('chapters/第一卷/002-乙.txt', CH);
    t.write('.novelwarden/summaries/第一卷/004-计划.md', plotText(4, '计划'));
    t.write('chapters/第一卷/005-戊.txt', CH);
    project.invalidate();
  });

  after(() => cleanup(t.dir));

  test('新章跟上一章；title 为空或是回落标题都是纯序号名；标题照 sanitizeFileName 清洗', async () => {
    const plain = ok(await writeOf(project, 'chapter:3'));
    assert.deepEqual([plain.relPath, plain.exists, plain.canonical, plain.artifact], ['chapters/第一卷/003.txt', false, 'chapter:3', 'chapter']);
    assert.equal(ok(await writeOf(project, 'chapter:3', { title: '第 3 章' })).relPath, 'chapters/第一卷/003.txt');
    assert.equal(ok(await writeOf(project, 'chapter:3', { title: '  ' })).relPath, 'chapters/第一卷/003.txt');
    assert.equal(ok(await writeOf(project, 'chapter:3', { title: '雪/夜 归来' })).relPath, 'chapters/第一卷/003-雪夜-归来.txt');
  });

  test('算出来的落点与 Workspace.createChapter 真正落盘的逐字一致', async () => {
    const r = ok(await writeOf(project, 'chapter:3', { title: '雪夜' }));
    const ws = new bundle.ws.Workspace(project);
    const created = await ws.createChapter(3, '雪夜', '甲', path.posix.dirname(r.relPath));
    try {
      assert.equal(created, r.relPath);
    } finally {
      t.remove(created);
      project.invalidate();
    }
  });

  test('已有细纲：正文照细纲镜像，title 没用上写进 notes', async () => {
    const r = ok(await writeOf(project, 'chapter:4', { title: '别的名字' }));
    assert.equal(r.relPath, 'chapters/第一卷/004-计划.txt');
    assert.match(r.notes[0], /沿用细纲的文件名 004-计划\.txt，title 没用上/);
  });

  test('已有正文：细纲照正文镜像；什么都没有时等于 plotPathOfNo', async () => {
    const r = ok(await writeOf(project, 'plot:5', { title: '别的' }));
    assert.equal(r.relPath, '.novelwarden/summaries/第一卷/005-戊.md');
    assert.equal(r.exists, false);
    assert.match(r.notes[0], /沿用正文的文件名/);
    const fresh = ok(await writeOf(project, 'plot:9', { title: '远方' }));
    assert.equal(fresh.relPath, await project.plotPathOfNo(9, '远方'));
    assert.equal(fresh.relPath, '.novelwarden/summaries/第一卷/009-远方.md');
  });

  test('目标已存在：exists，title 没用上写进 notes', async () => {
    const r = ok(await writeOf(project, 'chapter:2', { title: '新名' }));
    assert.deepEqual([r.relPath, r.exists], ['chapters/第一卷/002-乙.txt', true]);
    assert.match(r.notes[0], /第 2 章已经有了，title 没用上/);
    assert.equal(ok(await writeOf(project, 'plot:4')).exists, true);
  });

  test('第 0 章不能新建', async () => {
    err(await writeOf(project, 'chapter:0'), /第 0 章只能改已有的序章文件/);
  });

  test('行号锚只有 read 认', async () => {
    err(await writeOf(project, 'chapter:2#3'), /#3 是行号，只有 read 认/);
  });

  test('title / volume 用在 chapter、plot 以外报错', async () => {
    err(await writeOf(project, 'character:林默', { title: '甲' }), /title 只在新建 chapter:N \/ plot:N 时用/);
    err(await writeOf(project, 'config', { volume: '第一卷' }), /volume 只用于新建 chapter:N \/ plot:N/);
  });
});

describe('resolveForWrite · 分卷', () => {
  let t;
  let project;

  before(async () => {
    t = await makeTempProject(bundle.project, { prefix: 'locator-volume', title: '分卷' });
    project = t.project;
    t.write('chapters/第一卷/001.txt', CH);
    t.write('chapters/第一卷/上/002.txt', CH);
    t.write('chapters/第二卷/005.txt', CH);
    t.write('chapters/第二卷/006.txt', CH);
    t.write('.novelwarden/summaries/第二卷/008-计划.md', plotText(8, '计划'));
    fs.mkdirSync(t.rel('chapters/第三卷'), { recursive: true });
    project.invalidate();
  });

  after(() => cleanup(t.dir));

  const landing = async (raw, volume) => ok(await writeOf(project, raw, { volume })).relPath;

  test('接在全书最后：开新卷、复用作者建好的空卷', async () => {
    assert.equal(await landing('chapter:9', '第四卷'), 'chapters/第四卷/009.txt');
    assert.equal(await landing('chapter:9', '第三卷'), 'chapters/第三卷/009.txt');
    assert.equal(await landing('plot:9', '第四卷'), '.novelwarden/summaries/第四卷/009.md');
  });

  test('等于前一章的卷：卷里的子目录也跟着走；等于后一章的卷', async () => {
    assert.equal(await landing('chapter:3', '第一卷'), 'chapters/第一卷/上/003.txt');
    assert.equal(await landing('chapter:4', '第二卷'), 'chapters/第二卷/004.txt');
  });

  test('中间插进第三个卷：拒', async () => {
    err(await writeOf(project, 'chapter:3', { volume: '第三卷' }), /前一章（第 2 章）在「第一卷」、后一章（第 5 章）在「第二卷」，只能放进这两处之一/);
  });

  test('接在最后却给了已有章的另一卷：拒', async () => {
    err(await writeOf(project, 'chapter:9', { volume: '第一卷' }), /「第一卷」里已有第 1–2 章.*只能放进上一章所在的「第二卷」，或者开新卷/);
  });

  test('另一侧已存在且卷不同：拒；相同照常', async () => {
    err(await writeOf(project, 'chapter:8', { volume: '第三卷' }), /第 8 章的细纲在「第二卷」，正文必须和它在同一卷/);
    assert.equal(await landing('chapter:8', '第二卷'), 'chapters/第二卷/008-计划.txt');
    err(await writeOf(project, 'plot:6', { volume: '第一卷' }), /第 6 章的正文在「第二卷」，细纲必须和它在同一卷/);
  });

  test('目标已存在：卷不同拒，卷相同通过', async () => {
    err(await writeOf(project, 'chapter:5', { volume: '第一卷' }), /第 5 章已经在「第二卷」，volume 只管新建/);
    const same = ok(await writeOf(project, 'chapter:5', { volume: '第二卷' }));
    assert.deepEqual([same.relPath, same.exists], ['chapters/第二卷/005.txt', true]);
    err(await writeOf(project, 'plot:8', { volume: '第一卷' }), /第 8 章的细纲已经在「第二卷」/);
  });

  test('用在 chapter、plot 以外：拒', async () => {
    err(await writeOf(project, 'character:林默', { volume: '第一卷' }), /volume 只用于新建/);
  });

  test('卷名不合格：在定位之前就拒', async () => {
    err(await writeOf(project, 'chapter:9', { volume: 'a/b' }), /不带 \//);
  });
});

describe('checkVolume', () => {
  test('没给、空白：等于没给', () => {
    for (const v of [undefined, null, 3, '', '  ']) assert.equal(L.checkVolume(v), undefined);
  });

  test('合格的卷名去掉两端空白', () => {
    assert.equal(L.checkVolume(' 第二卷 '), '第二卷');
    assert.equal(L.checkVolume('Vol2'), 'Vol2');
  });

  test('不合格的各有说法', () => {
    err(L.checkVolume('a/b'), /只写一级分卷目录名，不带 \//);
    err(L.checkVolume('a\\b'), /不带 \//);
    for (const v of ['..', '.x', '.', 'node_modules']) err(L.checkVolume(v), /会被扫描跳过/);
    err(L.checkVolume('第*卷'), /建议写成「第卷」/);
    err(L.checkVolume('第 二 卷'), /建议写成「第-二-卷」/);
    err(L.checkVolume('卷'.repeat(61)), /超过 60 字/);
  });
});

describe('resolveForWrite · 章节根配成 . 时的安全网', () => {
  let t;
  let project;

  before(async () => {
    settingsNow = { chaptersDir: '.' };
    t = await makeTempProject(bundle.project, { prefix: 'locator-dot', title: '平铺' });
    project = t.project;
    t.write('001-甲.txt', CH);
    project.invalidate();
  });

  after(() => {
    settingsNow = {};
    cleanup(t.dir);
  });

  test('volume=drafts 会落进草稿区：拦下', async () => {
    assert.equal(project.relPath(project.chaptersDir), '');
    err(await writeOf(project, 'chapter:2', { volume: 'drafts' }), /认不成第 2 章/);
  });

  test('标题是「细纲」这类笔记词：落点认不成章，拦下', async () => {
    err(await writeOf(project, 'chapter:2', { title: '细纲' }), /标题不能是「细纲」「笔记」这类词/);
  });

  test('正常的新章落在根下', async () => {
    assert.equal(ok(await writeOf(project, 'chapter:2', { title: '乙' })).relPath, '002-乙.txt');
  });
});

describe('resolveForWrite · 角色卡、设定、叙事线、基础文档、路径', () => {
  let t;
  let project;

  before(async () => {
    t = await makeTempProject(bundle.project, { prefix: 'locator-objects', title: '对象' });
    project = t.project;
    t.write('.novelwarden/characters/沈青.md', card('沈青', ['阿青']));
    t.write('.novelwarden/characters/主角/林昭.md', card('林昭'));
    t.write('.novelwarden/lore/玉佩.md', loreText('玉佩'));
    t.write('.novelwarden/lore/势力/黑雾.md', loreText('黑雾', ['雾门']));
    t.write('.novelwarden/threads/主线.md', '# 主线\n');
    t.write('chapters/001-甲.txt', CH);
    t.write('.novelwarden/summaries/001-甲.md', plotText(1, '甲'));
    t.write('notes/随记.md', '随手记\n');
    project.invalidate();
  });

  after(() => cleanup(t.dir));

  test('character：已有的按 slug / name 命中（子目录里的卡也算）', async () => {
    const r = ok(await writeOf(project, 'character:林昭'));
    assert.deepEqual([r.relPath, r.exists, r.canonical], ['.novelwarden/characters/主角/林昭.md', true, 'character:主角/林昭']);
  });

  test('character：只命中别名时拒写，给出正式名', async () => {
    const e = err(await writeOf(project, 'character:阿青'), /「阿青」是 沈青 的别名。写这张卡用 character:沈青/);
    assert.deepEqual(e.candidates, ['character:沈青']);
  });

  test('character：新建落在角色目录下；名字带 /、非法字符、超长都拒', async () => {
    const r = ok(await writeOf(project, 'character:林默'));
    assert.deepEqual([r.relPath, r.exists, r.canonical, r.slug, r.label], [
      '.novelwarden/characters/林默.md',
      false,
      'character:林默',
      '林默',
      '角色卡 林默',
    ]);
    err(await writeOf(project, 'character:配角/阿七'), /名字里不能有 \//);
    err(await writeOf(project, 'character:林*默'), /建议写成「林默」/);
    err(await writeOf(project, 'character:Lin Mo'), /建议写成「Lin-Mo」/);
    err(await writeOf(project, `character:${'长'.repeat(33)}`), /角色名最多 32 字/);
  });

  test('lore：已有的命中；关键词命中拒；别的分类已有同名拒；分类名不合格拒；新建落点', async () => {
    assert.equal(ok(await writeOf(project, 'lore:势力/黑雾')).exists, true);
    assert.equal(ok(await writeOf(project, 'lore:黑雾')).relPath, '.novelwarden/lore/势力/黑雾.md', '全书只有一条时按名字命中');
    err(await writeOf(project, 'lore:雾门'), /「雾门」是 lore:势力\/黑雾 的关键词，写它用正式名/);
    err(await writeOf(project, 'lore:器物/玉佩'), /已有 lore:玉佩；同名设定只留一条/);
    err(await writeOf(project, 'lore:势*力/铁剑'), /「势\*力」里有不能进文件名的字符/);
    err(await writeOf(project, `lore:${'长'.repeat(33)}`), /设定名最多 32 字/);
    err(await writeOf(project, `lore:${'类'.repeat(41)}/铁剑`), /分类最多 40 字/);
    const r = ok(await writeOf(project, 'lore:器物/铁剑'));
    assert.deepEqual([r.relPath, r.exists, r.canonical, r.slug, r.name], ['.novelwarden/lore/器物/铁剑.md', false, 'lore:器物/铁剑', '器物/铁剑', '铁剑']);
  });

  test('thread：已有的命中；新建落点；未归属的伏笔；超长拒；名字归一到保留名就是未归属的伏笔', async () => {
    assert.equal(ok(await writeOf(project, 'thread:主线')).exists, true);
    const r = ok(await writeOf(project, 'thread:感情线'));
    assert.deepEqual([r.relPath, r.exists, r.canonical], ['.novelwarden/threads/感情线.md', false, 'thread:感情线']);
    const unfiled = ok(await writeOf(project, 'thread:未归属的伏笔'));
    assert.deepEqual([unfiled.relPath, unfiled.exists], ['.novelwarden/threads/未归属的伏笔.md', false]);
    assert.equal(ok(await writeOf(project, 'thread:未归属 的伏笔')).relPath, '.novelwarden/threads/未归属的伏笔.md');
    err(await writeOf(project, `thread:${'长'.repeat(31)}`), /叙事线名字超过 30 字/);
    err(await writeOf(project, 'thread:感情 线'), /建议写成「感情-线」/);
  });

  test('基础文档：固定路径', async () => {
    const r = ok(await writeOf(project, 'premise#核心冲突'));
    assert.deepEqual([r.relPath, r.exists, r.section], ['.novelwarden/premise.md', true, '核心冲突']);
  });

  test('路径写：已存在的细纲按细纲处理；不存在的章节路径指路对象名；不存在的普通文件拒；已存在的普通文件放行', async () => {
    const plot = ok(await writeOf(project, '.novelwarden/summaries/001-甲.md'));
    assert.deepEqual([plot.kind, plot.artifact, plot.canonical, plot.exists], ['plot', 'plot', 'plot:1', true]);
    err(await writeOf(project, 'chapters/013-x.txt'), /新建只认对象名：写 chapter:13（分卷用 volume，标题用 title）/);
    err(await writeOf(project, '.novelwarden/characters/新人.md'), /新建只认对象名：写 character:新人。/);
    err(await writeOf(project, 'notes/new.md'), /Novelwarden 只新建书里的对象/);
    const note = ok(await writeOf(project, 'notes/随记.md'));
    assert.deepEqual([note.kind, note.exists], ['file', true]);
    err(await writeOf(project, 'notes/随记.md', { title: 'x' }), /title 只在新建/);
    err(await writeOf(project, '.novelwarden/summaries/001-甲.md', { volume: '第一卷' }), /第 1 章的细纲已经在根下（未分卷）/);
  });
});

// ---------------------------------------------------------------- formatTarget / describeTarget

describe('formatTarget / describeTarget', () => {
  let sample;
  let t;
  let project;

  before(async () => {
    sample = bundle.project.NovelProject.open(SAMPLE);
    t = await makeTempProject(bundle.project, { prefix: 'locator-format', title: '换算' });
    project = t.project;
    t.write('chapters/001-甲.txt', CH);
    t.write('chapters/002-乙.txt', CH);
    t.write('chapters/002-丙.txt', CH);
    t.write('.novelwarden/summaries/001-甲.md', plotText(1, '甲'));
    t.write('.novelwarden/summaries/001-旧.md', plotText(1, '旧'));
    t.write('.novelwarden/characters/a#b.md', card('怪名'));
    t.write('.novelwarden/characters/林默.markdown', card('林默'));
    t.write('.novelwarden/threads/未归属的伏笔.md', '## 伏笔\n');
    project.invalidate();
  });

  after(() => cleanup(t.dir));

  /** sample-novel 里的全部文件（不进 .git 与隐藏目录以外的元数据目录照扫）。 */
  function filesOf(root) {
    const out = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else out.push(path.relative(root, abs).replace(/\\/g, '/'));
      }
    };
    walk(root);
    return out;
  }

  test('sample-novel 全部文件往返：换出对象名的，再 parse + resolve 得到同一个文件', async () => {
    const index = await L.loadTargetIndex(sample);
    let objects = 0;
    for (const rel of filesOf(SAMPLE)) {
      const name = L.formatTarget(sample, rel, index);
      if (name === rel) continue;
      objects++;
      const r = ok(await L.resolveForRead(sample, parsed(name)));
      assert.equal(r.relPath, rel, `${rel} → ${name} → ${r.relPath}`);
    }
    assert.ok(objects >= 10, `至少换出了一批对象（实际 ${objects}）`);
  });

  test('每个种类都换得出来', () => {
    const f = (rel) => L.formatTarget(project, rel);
    assert.equal(f('.novelwarden/config.md'), 'config');
    assert.equal(f('.novelwarden/premise.md'), 'premise');
    assert.equal(f('.novelwarden/style.md'), 'style');
    assert.equal(f('.novelwarden/review.md'), 'review');
    assert.equal(f('.novelwarden/summaries/global.md'), 'global');
    assert.equal(f('chapters/001-甲.txt'), 'chapter:1');
    assert.equal(f('.novelwarden/summaries/001-甲.md'), 'plot:1');
    assert.equal(f('.novelwarden/characters/主角/林昭.md'), 'character:主角/林昭');
    assert.equal(f('.novelwarden/lore/势力/黑雾.md'), 'lore:势力/黑雾');
    assert.equal(f('.novelwarden/threads/主线.md'), 'thread:主线');
    assert.equal(f('.novelwarden/threads/未归属的伏笔.md'), 'thread:未归属的伏笔');
    assert.equal(f('chapters\\001-甲.txt'), 'chapter:1', '反斜杠也认');
  });

  test('传 index 时：同号正文与孤儿细纲退回路径；不传时照章号说', async () => {
    const index = await L.loadTargetIndex(project);
    assert.equal(L.formatTarget(project, 'chapters/002-乙.txt', index), 'chapters/002-乙.txt');
    assert.equal(L.formatTarget(project, '.novelwarden/summaries/001-旧.md', index), '.novelwarden/summaries/001-旧.md');
    assert.equal(L.formatTarget(project, '.novelwarden/summaries/001-甲.md', index), 'plot:1');
    assert.equal(L.formatTarget(project, '.novelwarden/summaries/002-乙.md', index), '.novelwarden/summaries/002-乙.md', '同号两份正文时 plot:2 有歧义');
    assert.equal(L.formatTarget(project, 'chapters/009-不在.txt', index), 'chapters/009-不在.txt', '列表里没有这份正文');
    assert.equal(L.formatTarget(project, 'chapters/002-乙.txt'), 'chapter:2');
  });

  test('换不回来的名字、对象以外的文件、越界：退回路径或原样', () => {
    assert.equal(L.formatTarget(project, '.novelwarden/characters/a#b.md'), '.novelwarden/characters/a#b.md');
    assert.equal(L.formatTarget(project, '.novelwarden/characters/林默.markdown'), '.novelwarden/characters/林默.markdown');
    assert.equal(L.formatTarget(project, '.novelwarden/annotations/chapters/001-甲.txt.md'), '.novelwarden/annotations/chapters/001-甲.txt.md');
    assert.equal(L.formatTarget(project, 'notes/x.md'), 'notes/x.md');
    assert.equal(L.formatTarget(project, './chapters/001-甲.txt'), 'chapter:1');
    assert.equal(L.formatTarget(project, '../x.md'), '../x.md');
    assert.equal(L.formatTarget(project, ''), '');
  });

  test('旧工程：换出来的对象名里不带 .novelforge', async () => {
    const legacy = await makeTempProject(bundle.project, { prefix: 'locator-format-nf' });
    try {
      fs.renameSync(legacy.rel('.novelwarden'), legacy.rel('.novelforge'));
      const p = bundle.project.NovelProject.open(legacy.dir);
      assert.equal(L.formatTarget(p, '.novelforge/characters/林昭.md'), 'character:林昭');
      assert.equal(L.formatTarget(p, '.novelforge/config.md'), 'config');
      assert.equal(L.describeTarget(p, '.novelforge/summaries/003-夜访.md'), 'plot:3');
    } finally {
      cleanup(legacy.dir);
    }
  });

  test('describeTarget：元数据目录以外的对象带路径，以内的只给对象名，对象以外的是路径', () => {
    assert.equal(L.describeTarget(project, 'chapters/001-甲.txt'), 'chapter:1（chapters/001-甲.txt）');
    assert.equal(L.describeTarget(project, '.novelwarden/summaries/001-甲.md'), 'plot:1');
    assert.equal(L.describeTarget(project, '.novelwarden/characters/主角/林昭.md'), 'character:主角/林昭');
    assert.equal(L.describeTarget(project, 'notes/x.md'), 'notes/x.md');
    assert.equal(L.describeTarget(project, '../x.md'), '../x.md');
  });

  test('nameShapeProblem：parse 与 format 共用的那把尺子', () => {
    const shape = bundle.ws.nameShapeProblem;
    assert.equal(shape('势力/黑雾', { slash: true }), undefined);
    assert.equal(shape('', { slash: true }), 'empty');
    assert.equal(shape('a\\b', { slash: true }), 'backslash');
    assert.equal(shape('a:b', { slash: true }), 'separator');
    assert.equal(shape('a#b', { slash: true }), 'separator');
    assert.equal(shape('a：b', { slash: true }), 'separator');
    assert.equal(shape('a/b', { slash: false }), 'slash');
    for (const n of ['../a', '.a', 'a//b', 'a/ b']) assert.equal(shape(n, { slash: true }), 'dot', n);
  });
});
