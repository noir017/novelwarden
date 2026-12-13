/**
 * 三个只读查询工具（`brief` / `check` / `impact`）与 `write` 落盘之后的体检提示。夹具见 tests/helpers/queryNovel.js。
 *
 * | 钉的是 | 约束 |
 * |---|---|
 * | brief 严格按「第 N 章之前」切片：后面几章的事实、处境、出场一概不出；暗设一个字不出 | 补写旧章不剧透 |
 * | brief 置顶新鲜度告警（第 N−1 章没同步）、断线 / 逾期 / 本章要收的伏笔带种子 | |
 * | brief 超预算整行丢，末尾写明省略了什么、怎么补查 | 第 2 条 |
 * | brief 连续性事实近 3 章全列、更早按出场角色筛；与别的块同出时一块最多占预算的四成，超出的写进「省略」 | 长篇里事实一块吃光预算 |
 * | impact 给了不存在、带通配的路径、按章号认到某章：标题回显实际那一份并说明；那一章什么都没有就报错 | 回显一个不存在的路径，agent 拿去 read 又是一次白跑 |
 * | check 单章五项硬伤 + 字数与同步；全书体检只是提示 | 第 4 条：不调模型 |
 * | write 新建 / 覆盖一章：全过一个字不加，有命中附「体检提示」、照常落盘；追加不查 | |
 * | 三个查询工具不写盘、不标 mutating / costly | 第 18 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

let bundle;
let t;
let project;
let ctx;

const tool = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const run = (name, args) => tool(name).run(ctx, args);
const brief = async (args) => {
  const r = await run('brief', args);
  assert.equal(r.error, undefined, r.error);
  return r.text;
};

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'querytools' });
  project = t.project;
  writeQueryNovel(t, t);
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('三个查询工具的性质', () => {
  for (const name of ['brief', 'check', 'impact']) {
    test(`${name}：不写盘、不花钱，注册表兜成 auto`, () => {
      assert.equal(!!tool(name).mutating, false);
      assert.equal(!!tool(name).costly, false);
      const reg = bundle.tools.createNovelTools(ctx);
      assert.equal(reg.intent(name, name === 'brief' ? { chapter: 1 } : { path: 'chapters/001-入镇.txt' }).gate, 'auto');
    });
  }

  test('排在读三件之后、write 之前', () => {
    const names = bundle.tools.NOVEL_TOOLS.map((x) => x.name);
    assert.deepEqual(names.slice(0, 7), ['list', 'read', 'search', 'brief', 'check', 'impact', 'write']);
  });

  test('write 的说明要求写前先查 brief', () => {
    assert.ok(tool('write').description.includes('brief(chapter=N)'));
  });
});

describe('brief：参数', () => {
  test('chapter 不是 ≥ 1 的整数、sections 写了不认识的块：调用前就报', () => {
    const reg = bundle.tools.createNovelTools(ctx);
    assert.ok(reg.check('brief', { chapter: 0 }).includes('chapter'));
    assert.ok(reg.check('brief', { chapter: 2.5 }));
    assert.ok(reg.check('brief', { chapter: 3, sections: 'time,foo' }).includes('foo'));
    assert.equal(reg.check('brief', { chapter: 3, sections: 'time，threads' }), undefined);
  });

  test('run 也兜一次（不经注册表直接调）', async () => {
    assert.ok((await run('brief', { chapter: 3, sections: 'foo' })).error);
    assert.ok((await run('brief', { chapter: -1 })).error);
  });
});

describe('brief 第 7 章：上一章没同步、本章要收伏笔', () => {
  let text;
  before(async () => {
    text = await brief({ chapter: 7 });
  });

  test('切片头：目标细纲状态与上一章；第 6 章没同步的告警置顶', () => {
    assert.ok(text.startsWith('# 第 7 章写前简报'), text);
    assert.ok(text.includes('细纲：.novelwarden/summaries/007-沈家.md（计划）'));
    assert.ok(text.includes('⚠ 第 6 章正文还没同步'));
    assert.ok(text.indexOf('⚠ 第 6 章') < text.indexOf('## 故事时间'));
  });

  test('故事时间按第 7 章之前现算', () => {
    assert.ok(text.includes('已记到第 5 章'), text);
  });

  test('本章计划收的伏笔置顶，带埋下时的原句', () => {
    const section = text.slice(text.indexOf('## 叙事线与伏笔'));
    assert.ok(section.includes('本章计划收〈玉佩的来历〉'), section);
    assert.ok(section.includes('第 2 章埋下：「林昭腰间的玉佩露了一角」'));
  });

  test('人物：处境取自同步过的第 5 章，第 6 章的计划另列；断档；角色卡水位剧透警告', () => {
    assert.ok(text.includes('第 5 章之后（已同步）：与沈青结盟'), text);
    assert.ok(text.includes('第 6 章计划（未同步）另写：上了渡船，伤口发炎'));
    assert.ok(text.includes('断档 1 章'));
    assert.ok(text.includes('⚠ 角色卡已读到第 8 章'));
  });

  test('暗设一个字都不出（角色卡与设定）', () => {
    assert.ok(!text.includes('沈家旧部之子'), text);
    assert.ok(!text.includes('沈家的信物'), text);
  });

  test('后文才登场的人点名；后文的处境不出', () => {
    assert.ok(text.includes('陈老爷（第 9 章才登场）'));
    assert.ok(!text.includes('伤好了'), '第 9 章的计划处境漏进来了');
  });

  test('本章点名的设定：一句话 + 本章说明 + 水位剧透警告', () => {
    assert.ok(text.includes('青玉佩：雕着半只鹤的青色玉佩｜本章：沈秋认得它'), text);
    assert.ok(text.includes('条目整合到第 7 章'));
  });
});

describe('brief 重写旧章：严格不剧透', () => {
  let text;
  before(async () => {
    text = await brief({ chapter: 3 });
  });

  test('正文已有：说明是重写', () => {
    assert.ok(text.includes('这是重写'));
  });

  test('第 3 章及以后的事实与处境一概不出', () => {
    assert.ok(!text.includes('左臂'), text);
    assert.ok(!text.includes('结盟'), text);
    assert.ok(text.includes('第 2 章：林昭的玉佩是青色的'));
  });

  test('没到回收章的伏笔写「第 b 章前不要揭开」；后几章才登场的点名', () => {
    assert.ok(text.includes('玉佩的来历（第 7 章前不要揭开）'), text);
    assert.ok(text.includes('沈秋（第 7 章才登场）'));
  });

  test('includeEvidence：事实附正文原文', async () => {
    const ev = await brief({ chapter: 3, includeEvidence: true });
    assert.ok(ev.includes('原文：客栈里人不多'), ev);
  });
});

describe('brief 边界', () => {
  test('第 1 章：前面没有内容，给 config.md 的历法与起点', async () => {
    const text = await brief({ chapter: 1 });
    assert.ok(text.includes('这是第 1 章'));
    assert.ok(text.includes('历法：简单历'));
    assert.ok(text.includes('大衍三年三月初七'));
  });

  test('没有细纲：说明退化挑人；上一章是实际存在的那一章', async () => {
    const text = await brief({ chapter: 8 });
    assert.ok(text.includes('第 8 章还没有细纲'), text);
    assert.ok(text.includes('上一章：第 7 章《沈家》（还没写正文）'));
    assert.ok(text.includes('林昭〔'), text);
  });

  test('跳号：第 8 章不存在照实说', async () => {
    const text = await brief({ chapter: 9 });
    assert.ok(text.includes('第 8 章不存在（跳号）'), text);
  });

  test('断线、逾期的线与伏笔置顶', async () => {
    const text = await brief({ chapter: 11, sections: 'threads' });
    assert.ok(text.includes('⚠ 断线：「夺牌」'), text);
    assert.ok(text.includes('⚠ 逾期：「夺牌」过了计划收束的第 7 章'));
    assert.ok(text.includes('⚠ 伏笔〈玉佩的来历〉过了计划回收的第 7 章还没收'));
  });

  test('characters 点名的人也看；sections 只给要的块', async () => {
    const text = await brief({ chapter: 4, characters: '沈秋、林昭', sections: 'cast' });
    assert.ok(text.includes('沈秋〔你点名〕'), text);
    assert.ok(!text.includes('## 故事时间'));
    assert.ok(text.includes('## 禁止提前登场'));
  });

  test('预算不够：整行丢，末尾写明省略了几条、怎么补查（第 2 条）', async () => {
    const text = await brief({ chapter: 7, maxChars: 1000 });
    assert.ok(text.length <= 1000, `${text.length} 字`);
    assert.ok(text.includes('## 省略'), text);
    assert.ok(/条没放下（超出字数预算 1000）/.test(text), text);
  });

  test('连续性事实：标题写着近 3 章全列', async () => {
    const text = await brief({ chapter: 7, sections: 'facts' });
    assert.ok(text.includes('## 近期连续性事实（近 3 章全列，再往前 10 章只列涉及本章角色的）'), text);
  });

  test('maxChars 超出上限：按上限算并说出来', async () => {
    const text = await brief({ chapter: 7, maxChars: 50000 });
    assert.ok(text.includes('maxChars=50000 超出范围，按 12000 算'));
  });
});

describe('check', () => {
  test('单章：字数偏差、同步状态、五项全过', async () => {
    const r = await run('check', { path: 'chapters/006-渡江.txt' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('字数：31（目标 100'), r.text);
    assert.ok(r.text.includes('还没同步'));
    assert.ok(r.text.includes('硬伤：无'));
  });

  test('全书：待同步、节奏；只是提示', async () => {
    const r = await run('check', {});
    assert.ok(r.text.includes('不作门禁'), r.text);
    assert.ok(r.text.includes('第 6 章《渡江》：还没同步'));
    assert.ok(r.text.includes('## 细纲节奏'));
  });

  test('path 不是正文、或没有这份正文：报错不抛', async () => {
    assert.ok((await run('check', { path: '.novelwarden/config.md' })).error);
    assert.ok((await run('check', { path: 'chapters/099-没有.txt' })).error);
  });
});

describe('write 落盘之后的体检提示', () => {
  test('全过：一个字都不加', async () => {
    const r = await run('write', { target: 'chapter:8', title: '无事', content: '雾散了。林昭和沈青上了岸。' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(t.has('chapters/008-无事.txt'), r.text);
    assert.ok(!r.text.includes('体检提示'), r.text);
  });

  test('有命中：照常落盘，末尾附一行，几项都点到', async () => {
    const r = await run('write', {
      target: 'chapter:10',
      title: '夜袭',
      content: '他们在后院赌博，能量都耗尽了。陈老爷站在门口，冷冷地看着',
    });
    assert.equal(r.error, undefined, r.error);
    assert.ok(t.has('chapters/010-夜袭.txt'), '没落盘');
    const note = r.text.split('\n').find((l) => l.startsWith('体检提示：'));
    assert.ok(note, r.text);
    for (const want of ['停在半句', '「能量」1 次', '「赌博」1 次（可换「博戏」）']) {
      assert.ok(note.includes(want), `${want}｜${note}`);
    }
  });

  test('提前登场：第 9 章才登场的人写进第 8 章', async () => {
    const r = await run('write', { target: 'chapter:8', content: '陈老爷在岸上等着。', mode: 'overwrite' });
    assert.ok(r.text.includes('提前登场：陈老爷（计划第 9 章才登场）'), r.text);
  });

  test('追加不查（只写了半截）', async () => {
    const r = await run('write', { target: 'chapter:10', content: '能量', mode: 'append' });
    assert.ok(!r.text.includes('体检提示'), r.text);
  });

  // 全书走向分小节：整份写散文字会被拒，按小节写。
  test('不是正文不查', async () => {
    const r = await run('write', { target: 'premise#核心冲突', content: '一块玉佩引出的旧案，结尾停在', mode: 'overwrite' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!r.text.includes('体检提示'), r.text);
  });

  test('check 单章看得到同一批硬伤', async () => {
    const r = await run('check', { path: 'chapters/010-夜袭.txt' });
    assert.ok(r.text.includes('禁用词：「能量」'), r.text);
    assert.ok(r.text.includes('敏感词：「赌博」'), r.text);
  });
});

describe('impact：认路径', () => {
  test('正文路径：分区输出', async () => {
    const r = await run('impact', { path: 'chapters/004-交手.txt' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('## 未定稿的计划细纲（优先调整区'), r.text);
    assert.ok(r.text.includes('## 已写正文的章（只读核对区'));
    assert.ok(r.text.includes('## 盲区与补查'));
  });

  test('limit 超了说还有几条', async () => {
    const r = await run('impact', { path: 'chapters/004-交手.txt', limit: 1 });
    assert.ok(r.text.includes('另有 1 条没列'), r.text);
  });

  test('四种之外的路径、找不到的卡：报错不抛', async () => {
    assert.ok((await run('impact', { path: '.novelwarden/config.md' })).error);
    assert.ok((await run('impact', { path: '.novelwarden/characters/无名.md' })).error);
    assert.ok((await run('impact', { path: '' })).error);
  });

  test('通配或不存在的正文路径按章号认到某章：标题回显实际那一份，并说明换了', async () => {
    for (const path of ['chapters/004-*.txt', 'chapters/004-写错的名字.txt']) {
      const r = await run('impact', { path });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.startsWith('# 改动影响面：第 4 章《交手》（chapters/004-交手.txt）'), r.text);
      assert.ok(r.text.includes(`注意：「${path}」不存在，按章号认到第 4 章的 chapters/004-交手.txt`), r.text);
      assert.equal(r.display.title, 'impact chapters/004-交手.txt');
    }
  });

  test('存在的路径不另加说明；正文路径没有正文时落到那一章的细纲', async () => {
    const exact = await run('impact', { path: 'chapters/004-交手.txt' });
    assert.ok(!exact.text.includes('不存在，按章号认到'), exact.text);
    const plotOnly = await run('impact', { path: 'chapters/007-沈家.txt' });
    assert.equal(plotOnly.error, undefined, plotOnly.error);
    assert.ok(plotOnly.text.includes('（.novelwarden/summaries/007-沈家.md）'), plotOnly.text);
  });

  test('那一章正文、细纲都没有：报错，不回显一个不存在的路径', async () => {
    const r = await run('impact', { path: 'chapters/088-不存在.txt' });
    assert.ok(r.error && r.error.includes('第 88 章的正文与细纲也都没有'), JSON.stringify(r));
    const plot = await run('impact', { path: '.novelwarden/summaries/088-不存在.md' });
    assert.ok(plot.error && plot.error.includes('没有这份细纲'), JSON.stringify(plot));
  });

  test('after / limit 的取值调用前就报', () => {
    const reg = bundle.tools.createNovelTools(ctx);
    assert.ok(reg.check('impact', { path: 'chapters/004-交手.txt', after: -1 }));
    assert.ok(reg.check('impact', { path: 'chapters/004-交手.txt', limit: 0 }));
  });
});

describe('brief：长篇里连续性事实不吃光预算', () => {
  const { hash } = require('../../helpers/load').loadModule('src/core/model/fs.ts');
  let t2;
  let ctx2;
  const briefIn = async (args) => {
    const r = await tool('brief').run(ctx2, args);
    assert.equal(r.error, undefined, r.error);
    return r.text;
  };
  const section = (text, title) => {
    const from = text.indexOf(`## ${title}`);
    const next = text.indexOf('\n## ', from + 1);
    return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
  };

  before(async () => {
    t2 = await makeTempProject(bundle.project, { prefix: 'querytools-facts' });
    // 8 章已同步，每章 15 条连续性事实，条条提到林昭（更早的章也按出场角色筛进来）。
    for (let no = 1; no <= 8; no++) {
      const title = `第${no}夜`;
      const body = `林昭在第 ${no} 夜赶路，雨一直没停。`;
      const rel = `${String(no).padStart(3, '0')}-${title}`;
      t2.write(`chapters/${rel}.txt`, `${body}\n`);
      const facts = Array.from({ length: 15 }, (_, k) => `- 第 ${no} 章事实 ${k + 1}：林昭记下了镇口那家铺子的第 ${k + 1} 样货，价钱与来路都写在账上`);
      t2.write(
        `.novelwarden/summaries/${rel}.md`,
        `---\nno: ${no}\ntitle: ${title}\nsourceHash: ${hash(body)}\ncast: [林昭]\n---\n\n# 第${no}章 ${title}\n\n## 梗概\n\n赶路。\n\n## 出场人物\n\n林昭\n\n## 关键事件\n\n- 赶路\n\n## 状态变更\n\n- 林昭：又走了一夜\n\n## 连续性事实\n\n${facts.join('\n')}\n`
      );
    }
    t2.project.invalidate();
    ctx2 = { ...ctx, project: t2.project, workspace: new bundle.ws.Workspace(t2.project) };
  });

  after(() => {
    if (t2) cleanup(t2.dir);
  });

  test('单要事实（sections=facts）：近 3 章全列，更早的按角色筛进来，不封顶', async () => {
    const text = await briefIn({ chapter: 9, sections: 'facts', maxChars: 12000 });
    for (const no of [8, 7, 6, 5]) {
      assert.ok(text.includes(`- 第 ${no} 章：第 ${no} 章事实 15：`), `第 ${no} 章\n${text}`);
    }
    assert.ok(!text.includes('这一块最多占'), text);
  });

  test('缺省全给：事实一块不超过预算的四成，丢的写进「省略」并说明是这一块的上限', async () => {
    const text = await briefIn({ chapter: 9 });
    const facts = section(text, '近期连续性事实');
    assert.ok(facts.length > 0, text);
    assert.ok(facts.length <= 6000 * 0.4, `${facts.length} 字`);
    assert.ok(text.length <= 6000, `${text.length} 字`);
    // 先丢最早的：最近一章的事实留着。
    assert.ok(facts.includes('- 第 8 章：第 8 章事实 1：'), facts);
    assert.ok(/近期连续性事实：\d+ 条没放下（这一块最多占 \d+ 字（字数预算 6000 的 40%））/.test(text), text);
  });
});
