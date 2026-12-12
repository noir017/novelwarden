/**
 * 三个只读查询工具（`brief` / `check` / `impact`）与 `write` 落盘之后的体检提示。夹具见 tests/helpers/queryNovel.js。
 *
 * | 钉的是 | 约束 |
 * |---|---|
 * | brief 严格按「第 N 章之前」切片：后面几章的事实、处境、出场一概不出；暗设一个字不出 | 补写旧章不剧透 |
 * | brief 置顶新鲜度告警（第 N−1 章没同步）、断线 / 逾期 / 本章要收的伏笔带种子 | |
 * | brief 超预算整行丢，末尾写明省略了什么、怎么补查 | 第 2 条 |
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
    const r = await run('write', { path: 'chapters/008-无事.txt', content: '雾散了。林昭和沈青上了岸。' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!r.text.includes('体检提示'), r.text);
  });

  test('有命中：照常落盘，末尾附一行，几项都点到', async () => {
    const r = await run('write', {
      path: 'chapters/010-夜袭.txt',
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
    const r = await run('write', { path: 'chapters/008-无事.txt', content: '陈老爷在岸上等着。', mode: 'overwrite' });
    assert.ok(r.text.includes('提前登场：陈老爷（计划第 9 章才登场）'), r.text);
  });

  test('追加不查（只写了半截）', async () => {
    const r = await run('write', { path: 'chapters/010-夜袭.txt', content: '能量', mode: 'append' });
    assert.ok(!r.text.includes('体检提示'), r.text);
  });

  test('不是正文不查', async () => {
    const r = await run('write', { path: '.novelwarden/premise.md', content: '一块玉佩引出的旧案，结尾停在', mode: 'overwrite' });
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

  test('after / limit 的取值调用前就报', () => {
    const reg = bundle.tools.createNovelTools(ctx);
    assert.ok(reg.check('impact', { path: 'chapters/004-交手.txt', after: -1 }));
    assert.ok(reg.check('impact', { path: 'chapters/004-交手.txt', limit: 0 }));
  });
});
