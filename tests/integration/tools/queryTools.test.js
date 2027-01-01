/**
 * 三个只读查询工具（`brief` / `check` / `impact`）与 `write` 落盘之后的体检提示。夹具见 tests/helpers/queryNovel.js。
 *
 * | 钉的是 | 约束 |
 * |---|---|
 * | brief 严格按「第 N 章之前」切片：后面几章的事实、处境、出场一概不出；暗设一个字不出 | 补写旧章不剧透 |
 * | brief 置顶新鲜度告警（第 N−1 章没同步）、断线 / 逾期 / 本章要收的伏笔带种子 | |
 * | brief 超预算整行丢，末尾写明省略了什么、怎么补查；本章细纲与禁止提前登场先扣预算；逐条写的「省略」写不下时压成一行（列全块名、补查按块写 sections=，越界提示单独一行）并按压紧后的长度重排；任何组合都不超 maxChars | 第 2 条 |
 * | brief 连续性事实近 3 章全列、更早按出场角色筛；与别的块同出时一块最多占预算的四成，超出的写进「省略」 | 长篇里事实一块吃光预算 |
 * | brief 末尾「相关对象」只列没完整内联的：本章与后几章细纲、上一章正文、角色卡（后文才登场的不列、底稿含到本章或更晚的标提醒）、设定、叙事线、伏笔种子章；总是给，与「省略」一起算在 maxChars 之内 | 一轮并发 read 的索引 |
 * | brief 缺省附前 1 章正文（prevChapters 0–3，跳号认实际存在的章）：按章号正序，上一章标「上一章全文」、更早的标「前文正文」；共享独立预算 20000 字、不占 maxChars，先保最新一章、超了从最早那章开头略并写进「省略」；附了就不在相关对象里再列；传 sections 或 includePrevChapter=false 不附，includePrevChapter=true 附 1 章 | 少几轮 read、不挤简报 |
 * | brief 字数预算缺省 12000、上限缺省 24000，上限按设置页 `briefCharsCap` 现读（比 12000 小时缺省跟着降） | |
 * | brief 相关设定：常驻底盘置顶 → 细纲点名 → 细纲、出场角色卡明面与上一章正文末尾提到的（整条）→ 最近 2 份已同步细纲出现过的（一句话）；不附全书索引；暗设不出也不召回 | 外部 agent 别撞底层设定 |
 * | brief 内联的 Markdown 标题整体下移两级 | 不和简报的 `##` 撞级，层级照旧 |
 * | impact 只认 chapter / plot / character / lore；输出全用对象名：计划区 plot:N、已写区 chapter:N、档案 character: / lore: | 设计稿 3.4 |
 * | check 全书：已同步细纲点名、还没有条目的设定（出现 1 章即列）与计划细纲要用的另列；同号多份正文查第一份并列出全部路径 | 设计稿 9.2 第 6 条 |
 * | check 单章五项硬伤 + 字数与同步；全书体检只是提示 | 第 4 条：不调模型 |
 * | write 新建 / 覆盖一章：全过一个字不加，有命中附「体检提示」、照常落盘；追加不查 | |
 * | 三个查询工具不写盘、不标 mutating / costly | 第 18 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject, copyFixture } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');
const { hash: hashOf } = require('../../helpers/load').loadModule('src/core/model/fs.ts');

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

/** 设置页那份配置（`config.read()` 每次现读），个别测试临时改。 */
let settingsNow = {};

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => settingsNow }).host);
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
      assert.equal(reg.intent(name, name === 'impact' ? { target: 'chapter:1' } : { chapter: 1 }).gate, 'auto');
    });
  }

  test('排在读三件之后、write 之前', () => {
    const names = bundle.tools.NOVEL_TOOLS.map((x) => x.name);
    assert.deepEqual(names.slice(0, 7), ['catalog', 'read', 'search', 'brief', 'check', 'impact', 'write']);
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
    assert.ok(text.includes('细纲：plot:7（计划）'), text);
    assert.ok(text.includes('⚠ 第 6 章正文还没同步'));
    assert.ok(text.includes('先 sync chapter=6 再查更准'), text);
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

  test('人物：处境取自同步过的第 5 章，第 6 章的计划另列；断档；底稿含到本章或更晚的提醒（baseThrough）', () => {
    assert.ok(text.includes('第 5 章之后（已同步）：与沈青结盟'), text);
    assert.ok(text.includes('第 6 章计划（未同步）另写：上了渡船，伤口发炎'));
    assert.ok(text.includes('断档 1 章'));
    assert.ok(text.includes('⚠ 待查：底稿含到第 8 章，无法区分第 7 章之前的内容，暂不放出底稿'), text);
    assert.ok(!text.includes('外来者。'), text);
  });

  test('暗设一个字都不出（角色卡与设定）', () => {
    assert.ok(!text.includes('沈家旧部之子'), text);
    assert.ok(!text.includes('沈家的信物'), text);
  });

  test('后文才登场的人点名；后文的处境不出', () => {
    assert.ok(text.includes('陈老爷（第 9 章才登场）'));
    assert.ok(!text.includes('伤好了'), '第 9 章的计划处境漏进来了');
  });

  test('本章点名的设定：明面整条（剥暗设）+ 本章说明 + 底稿提醒（baseThrough）', () => {
    assert.ok(text.includes('【青玉佩】'), text);
    assert.ok(text.includes('（底稿待查，暂不放出）'), text);
    assert.ok(!text.includes('雕着半只鹤的青色玉佩'), text);
    assert.ok(!text.includes('雕着半只鹤。'), text);
    assert.ok(text.includes('（本章：沈秋认得它）'), text);
    assert.ok(text.includes('⚠ 待查：底稿含到第 7 章，无法区分第 7 章之前的内容，暂不放出底稿'), text);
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
    const beforeAhead = text.slice(0, text.indexOf('## 后续章节预告'));
    assert.ok(!beforeAhead.includes('左臂'), beforeAhead);
    assert.ok(!beforeAhead.includes('结盟'), beforeAhead);
    assert.ok(beforeAhead.includes('第 2 章：林昭的玉佩是青色的'));
    // 后续章节预告只给后几章关键事件边界，提醒不要提前写掉。
    assert.ok(text.includes('## 后续章节预告'), text);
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
    // 没细纲：前几章出场的就是对本章出场的最好猜测，照样给整卡（不按「只因前几章出场」压成一行）；林昭 baseThrough=8 暂扣底稿与别名。
    assert.ok(text.includes('【林昭】') && text.includes('#### 此刻处境\n\n〔第 7 章计划出场'), text);
    // 过了 baseThrough=7 的青玉佩在第 8 章正常放出摘要。
    assert.ok(text.includes('青玉佩：雕着半只鹤的青色玉佩'), text);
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
    assert.ok(text.includes('【沈秋（又称 秋娘）】') && text.includes('#### 此刻处境\n\n〔你点名〕'), text);
    assert.ok(!text.includes('## 故事时间'));
    assert.ok(text.includes('## 禁止提前登场'));
  });

  test('预算不够：整行丢，末尾写明省略了几条、怎么补查（第 2 条）', async () => {
    const text = await brief({ chapter: 7, maxChars: 1000, includePrevChapter: false });
    assert.ok(text.length <= 1000, `${text.length} 字`);
    assert.ok(text.includes('## 省略'), text);
    assert.ok(/超出字数预算 1000/.test(text), text);
    assert.ok(text.includes('补查：'), text);
  });

  test('连续性事实：标题写着近 3 章全列、〔更早·相关〕是检索补的', async () => {
    const text = await brief({ chapter: 7, sections: 'facts' });
    assert.ok(text.includes('## 近期连续性事实（近 3 章全列，再往前 10 章只列涉及本章角色的，〔更早·相关〕是按本章细纲检索补的）'), text);
  });

  test('maxChars 超出上限：按上限算并说出来', async () => {
    const text = await brief({ chapter: 7, maxChars: 50000 });
    assert.ok(text.includes('maxChars=50000 超出范围（1000–24000），按 24000 算'));
  });

  test('上限按设置页现读：调到 30000 能要 30000；调到 8000 时缺省也降到 8000', async () => {
    try {
      settingsNow = { briefCharsCap: 30000 };
      assert.ok(!(await brief({ chapter: 7, maxChars: 30000 })).includes('超出范围'));
      assert.ok((await brief({ chapter: 7, maxChars: 50000 })).includes('maxChars=50000 超出范围（1000–30000），按 30000 算'));
      settingsNow = { briefCharsCap: 8000 };
      const text = await brief({ chapter: 7, prevChapters: 0 });
      assert.ok(!text.includes('超出范围'), text);
      assert.ok(text.length <= 8000, `${text.length} 字`);
      assert.ok((await brief({ chapter: 7, maxChars: 12000 })).includes('maxChars=12000 超出范围（1000–8000），按 8000 算'));
    } finally {
      settingsNow = {};
    }
  });

  test('新预算上限：缺省 12000、最多 24000，范围内不提示', async () => {
    const src = require('../../helpers/load').loadModule('src/core/tools/novel/brief.ts');
    assert.equal(src.BRIEF_MAX_CHARS, 12000);
    assert.equal(src.BRIEF_CHARS_CAP, 24000);
    assert.equal(src.BRIEF_PREV_CHAPTER_CHARS, 20000);
    assert.ok(!(await brief({ chapter: 7, maxChars: 24000 })).includes('超出范围'));
    assert.ok(tool('brief').description.includes('缺省 12000，最多 24000'), tool('brief').description);
  });
});

describe('check', () => {
  test('单章：字数偏差、同步状态、五项全过；首行是对象名、不带路径', async () => {
    const r = await run('check', { chapter: 6 });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('# 体检：chapter:6《渡江》\n'), r.text);
    assert.ok(r.text.includes('字数：31（目标 100'), r.text);
    assert.ok(r.text.includes('还没同步（sync chapter=6 同步）'), r.text);
    assert.ok(r.text.includes('硬伤：无'));
    assert.equal(r.display.title, 'check chapter:6');
  });

  test('全书：待同步、节奏；只是提示', async () => {
    const r = await run('check', {});
    assert.ok(r.text.includes('不作门禁'), r.text);
    assert.ok(r.text.includes('- chapter:6《渡江》：还没同步'), r.text);
    assert.ok(r.text.includes('用 sync 逐章同步'), r.text);
    assert.ok(r.text.includes('## 细纲节奏'));
    assert.ok(!r.text.includes('.novelwarden'), r.text);
  });

  test('chapter 没有正文、chapter 不是正整数、传了 path：报错不抛', async () => {
    const missing = await run('check', { chapter: 99 });
    assert.ok(missing.error && missing.error.includes('第 99 章还没有正文'), JSON.stringify(missing));
    const plotOnly = await run('check', { chapter: 7 });
    assert.ok(plotOnly.error, '只有细纲的章没有正文可查');
    const reg = bundle.tools.createNovelTools(ctx);
    assert.ok(reg.check('check', { chapter: 0 }).includes('chapter'));
    assert.ok(reg.check('check', { chapter: 2.5 }));
    assert.ok(reg.check('check', { chapter: '六' }));
    assert.ok(reg.check('check', { path: 'x' }).includes('没有 path 这个参数'));
    assert.equal(reg.check('check', { chapter: 6 }), undefined);
    assert.equal(reg.check('check', {}), undefined);
    assert.ok((await run('check', { chapter: -1 })).error);
  });
});

describe('check：同号多份正文、还没有条目的设定', () => {
  let t3;
  let ctx3;
  const checkIn = async (args) => {
    const r = await tool('check').run(ctx3, args);
    assert.equal(r.error, undefined, r.error);
    return r.text;
  };
  const synced = (no, title, body, lore, cast = ['林昭']) => {
    const rel = `${String(no).padStart(3, '0')}-${title}`;
    t3.write(`chapters/${rel}.txt`, body);
    t3.write(
      `.novelwarden/summaries/${rel}.md`,
      `---\nno: ${no}\ntitle: ${title}\nsourceHash: ${hashOf(body.trim())}\ncast: [${cast.join(', ')}]\n---\n\n# 第${no}章 ${title}\n\n## 梗概\n\n${title}。\n\n## 出场人物\n\n${cast.join('、')}\n\n## 关键事件\n\n- ${title}\n\n## 设定\n\n${lore}\n`
    );
  };

  before(async () => {
    t3 = await makeTempProject(bundle.project, { prefix: 'querytools-lore' });
    t3.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\n---\n\n# 林昭\n\n## 身份\n\n外来者。\n');
    synced(1, '入镇', '林昭进了镇。雾很大。', '- 黑雾〔势力〕：镇外的一伙人\n- 寒潭〔地点〕：镇北的潭\n- 林昭：外来者');
    synced(2, '夜探', '林昭夜里出门。雾里有人。', '- 黑雾〔势力〕：又出现了');
    // 第 3 章只有计划细纲（还没写正文）：点名一个还没有条目的设定。
    t3.write(
      '.novelwarden/summaries/003-碑林.md',
      '---\nno: 3\ntitle: 碑林\n---\n\n# 第3章 碑林\n\n## 梗概\n\n去碑林。\n\n## 关键事件\n\n- 找到碑\n\n## 设定\n\n- 镇妖碑〔地点〕：碑林正中\n'
    );
    // 第 5 章两份正文。
    t3.write('chapters/005-甲.txt', '甲。');
    t3.write('chapters/005-乙.txt', '乙。');
    t3.project.invalidate();
    ctx3 = { ...ctx, project: t3.project, workspace: new bundle.ws.Workspace(t3.project) };
  });

  after(() => {
    if (t3) cleanup(t3.dir);
  });

  test('check 全书：已同步细纲点名、还没有条目的设定按出现章数降序列出，人名不算', async () => {
    const text = await checkIn({});
    const at = text.indexOf('## 已同步的细纲点名、还没有条目的设定（要建就 write target=lore:分类/名）');
    assert.ok(at >= 0, text);
    const lines = text.slice(at).split('\n').slice(1).filter((l) => l.startsWith('- ')).slice(0, 2);
    assert.deepEqual(lines, ['- 黑雾〔势力〕：第 1、2 章', '- 寒潭〔地点〕：第 1 章']);
    assert.ok(!text.slice(at).split('\n## ')[0].includes('林昭'), '人名不是设定');
  });

  test('check 全书：未写正文的计划细纲点名、还没有条目的设定单列', async () => {
    const text = await checkIn({});
    assert.ok(text.includes('## 后面几章计划要用、还没有条目的设定\n- 镇妖碑〔地点〕：第 3 章起（第 3 章）'), text);
  });

  test('check 全书：零个同步过的章，人物与设定都写「还没有同步过的章」', async () => {
    const t4 = await makeTempProject(bundle.project, { prefix: 'querytools-nosync' });
    try {
      t4.write('chapters/001-甲.txt', '甲。');
      t4.project.invalidate();
      const r = await tool('check').run({ ...ctx, project: t4.project, workspace: new bundle.ws.Workspace(t4.project) }, {});
      assert.ok(r.text.includes('人物：还没有同步过的章'), r.text);
      assert.ok(r.text.includes('设定：还没有同步过的章'), r.text);
    } finally {
      cleanup(t4.dir);
    }
  });

  test('check 单章：同号两份正文查第一份并列出两条路径', async () => {
    const text = await checkIn({ chapter: 5 });
    assert.ok(text.startsWith('# 体检：chapter:5'), text);
    const m = /⚠ 第 5 章有 2 份正文：(\S+?)、(\S+?)，这里查的是 (\S+?)；请作者在工程页处理。/.exec(text);
    assert.ok(m, text);
    assert.deepEqual([m[1], m[2]].sort(), ['chapters/005-乙.txt', 'chapters/005-甲.txt']);
    // 查的是排在第一的那一份（与流水线「路径排序第一份」同一个口径）。
    assert.equal(m[3], m[1]);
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
    const r = await run('check', { chapter: 10 });
    assert.ok(r.text.includes('禁用词：「能量」'), r.text);
    assert.ok(r.text.includes('敏感词：「赌博」'), r.text);
  });
});

describe('impact：认对象名', () => {
  test('正文：分区输出', async () => {
    const r = await run('impact', { target: 'chapter:4' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('## 未定稿的计划细纲（优先调整区'), r.text);
    assert.ok(r.text.includes('## 已写正文的章（只读核对区'));
    assert.ok(r.text.includes('## 盲区与补查'));
  });

  test('limit 超了说还有几条', async () => {
    const r = await run('impact', { target: 'chapter:4', limit: 1 });
    assert.ok(r.text.includes('另有 1 条没列'), r.text);
  });

  test('impact 计划区行写 plot:N，已写区行写 chapter:N，档案行写 character: / lore:', async () => {
    const r = await run('impact', { target: 'chapter:4' });
    assert.ok(r.text.startsWith('# 改动影响面：chapter:4《交手》 · 只看第 4 章之后'), r.text);
    assert.ok(/^- plot:7《沈家》（计划）：/m.test(r.text), r.text);
    assert.ok(/^- chapter:5《结盟》（已同步）：/m.test(r.text), r.text);
    assert.ok(/^- character:林昭：已读到第 8 章/m.test(r.text), r.text);
    const lore = await run('impact', { target: 'chapter:3' });
    assert.ok(/^- lore:青玉佩：整合到第 7 章/m.test(lore.text), lore.text);
    for (const text of [r.text, lore.text]) {
      assert.ok(!text.includes('.novelwarden') && !text.includes('chapters/'), text);
    }
    assert.ok(r.text.includes('read plot:N#连续性事实'), r.text);
    assert.equal(r.display.title, 'impact chapter:4');
  });

  test('impact 路径输入换算成对象名，首行不带路径', async () => {
    const r = await run('impact', { target: 'chapters/004-交手.txt' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('# 改动影响面：chapter:4《交手》 · 只看第 4 章之后'), r.text);
    assert.equal(r.display.title, 'impact chapter:4');
    const card = await run('impact', { target: '.novelwarden/characters/林昭.md' });
    assert.ok(card.text.startsWith('# 改动影响面：character:林昭 · 只看第 0 章之后'), card.text);
    // 不存在的路径不再按章号去猜别的文件：照 locator 报错。
    const wrong = await run('impact', { target: 'chapters/004-写错的名字.txt' });
    assert.ok(wrong.error && wrong.error.includes('不存在'), JSON.stringify(wrong));
  });

  test('impact target 带 #小节：照算整个对象并说明', async () => {
    const r = await run('impact', { target: 'plot:4#状态变更' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('按整个对象算，#状态变更 不起作用'), r.text);
    assert.ok(r.text.includes('## 未定稿的计划细纲'), r.text);
  });

  test('chapter:7 只有细纲：照算，输出不含路径', async () => {
    const r = await run('impact', { target: 'chapter:7' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('# 改动影响面：chapter:7《沈家》'), r.text);
    assert.ok(r.text.includes('第 7 章还没写正文'), r.text);
    assert.ok(!r.text.includes('.novelwarden'), r.text);
  });

  test('那一章正文、细纲都没有：报错', async () => {
    for (const target of ['chapter:88', 'plot:88']) {
      const r = await run('impact', { target });
      assert.ok(r.error && r.error.includes('第 88 章的正文与细纲都没有'), JSON.stringify(r));
    }
  });

  test('四种之外的对象、找不到的卡、空 target：报错不抛', async () => {
    const config = await run('impact', { target: 'config' });
    assert.ok(config.error && config.error.includes('impact 只认'), JSON.stringify(config));
    assert.ok((await run('impact', { target: 'thread:夺牌' })).error);
    assert.ok((await run('impact', { target: 'character:无名' })).error);
    assert.ok((await run('impact', { target: '' })).error);
  });

  test('after / limit 的取值调用前就报', () => {
    const reg = bundle.tools.createNovelTools(ctx);
    assert.ok(reg.check('impact', { target: 'chapter:4', after: -1 }));
    assert.ok(reg.check('impact', { target: 'chapter:4', limit: 0 }));
    assert.ok(reg.check('impact', { path: 'chapters/004-交手.txt' }));
  });
});

describe('brief：相关对象', () => {
  const related = (text) => {
    const from = text.indexOf('## 相关对象');
    assert.ok(from >= 0, text);
    const next = text.indexOf('\n## ', from + 1);
    return text.slice(from, next < 0 ? undefined : next).trimEnd();
  };

  test('brief 相关对象（瘦身）：已完整内联的不重复列，保留未内联正文、叙事线全文与远期伏笔种子章', async () => {
    const text = await brief({ chapter: 7, includePrevChapter: false });
    const block = related(text);
    assert.ok(block.startsWith('## 相关对象（按需补查，一轮并发 read）'), block);
    for (const want of ['- chapter:6（上一章正文，接住结尾）', 'thread:夺牌', 'chapter:2（伏笔〈玉佩的来历〉种子所在章）']) {
      assert.ok(block.includes(want), `${want}\n${block}`);
    }
    // 已完整内联的细纲、角色卡、设定不再重复列出。
    for (const omitted of ['plot:7', 'plot:9', 'character:林昭', 'character:沈青', 'lore:青玉佩']) {
      assert.ok(!block.includes(omitted), `已内联不应重复列出 ${omitted}\n${block}`);
    }
    // 渲染在各块之后、「省略」之前。
    assert.ok(text.indexOf('## 相关对象') > text.indexOf('## 相关设定'), text);
  });

  test('brief 相关对象：角色卡未完整内联时，底稿含到本章或更晚的标提醒', async () => {
    // 预算紧张导致角色卡降级或未完整内联时，相关对象列出角色卡并保留底稿提醒（baseThrough）。
    const block = related(await brief({ chapter: 7, maxChars: 1000, includePrevChapter: false }));
    assert.ok(block.includes('character:林昭（⚠ 待查：底稿含到第 8 章，暂不放出底稿）'), block);
    assert.ok(!block.includes('character:沈青（⚠'), block);
  });

  test('brief 相关对象不列后文才登场的人', async () => {
    const text = await brief({ chapter: 3, characters: '沈秋' });
    assert.ok(text.includes('【沈秋（又称 秋娘）】') && text.includes('〔你点名〕'), '人物一块照样看她');
    assert.ok(!related(text).includes('character:沈秋'), related(text));
  });

  test('brief 第 1 章：没有上一章正文；无细纲且未内联时只列存在的对象', async () => {
    const first = related(await brief({ chapter: 1 }));
    assert.ok(!first.includes('chapter:0'), first);
    // 第 1 章 plot:1 已完整内联，不再重复列；预算紧张未内联时才列。
    assert.ok(!first.includes('- plot:1（本章细纲）'), first);
    // 第 8 章没有细纲；只要了故事时间，后几章计划没内联，列 plot:9。
    const eight = related(await brief({ chapter: 8, sections: 'time' }));
    assert.ok(eight.includes('- plot:9（后几章计划，别写穿）'), eight);
    assert.ok(!eight.includes('（本章细纲）'), eight);
  });

  test('brief maxChars=1000 时预算被裁的块自动补进相关对象，末尾写明省略', async () => {
    const small = await brief({ chapter: 7, maxChars: 1000, includePrevChapter: false });
    assert.ok(small.length <= 1000, `${small.length} 字`);
    const block = related(small);
    // 本章细纲先扣预算，内联了就不再列；被裁的设定与角色卡列进来。
    assert.ok(small.includes('## 本章细纲'), small);
    assert.ok(!block.includes('plot:7'), block);
    assert.ok(block.includes('lore:青玉佩') && block.includes('character:沈青'), block);
    assert.ok(block.includes('- chapter:6（上一章正文，接住结尾）'), block);
    assert.ok(block.includes('thread:夺牌'), block);
    assert.ok(small.includes('## 省略'), small);
  });

  test('sections 只要一块时也给相关对象', async () => {
    const text = await brief({ chapter: 7, sections: 'time' });
    assert.ok(text.includes('## 相关对象'), text);
  });

  test('brief 全文不出现元数据目录路径', async () => {
    for (const no of [1, 3, 7, 8, 11]) {
      const text = await brief({ chapter: no });
      assert.ok(!text.includes('.novelwarden'), `第 ${no} 章\n${text}`);
    }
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
    assert.ok(facts.length <= 12000 * 0.4, `${facts.length} 字`);
    assert.ok(text.length <= 12000, `${text.length} 字`);
    // 先丢最早的：最近一章的事实留着。
    assert.ok(facts.includes('- 第 8 章：第 8 章事实 1：'), facts);
    assert.ok(/近期连续性事实：\d+ 条没放下（这一块最多占 \d+ 字（字数预算 12000 的 40%））/.test(text), text);
  });
});

describe('brief：设定召回（常驻底盘 / 点名 / 细纲与出场角色卡提到 / 全书索引）', () => {
  let t3;
  let ctx3;
  const briefIn = async (args) => {
    const r = await tool('brief').run(ctx3, args);
    assert.equal(r.error, undefined, r.error);
    return r.text;
  };
  const section = (text, title) => {
    const from = text.indexOf(`## ${title}`);
    const next = text.indexOf('\n## ', from + 1);
    return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
  };
  const lore = (title, { fm = '', brief, body = '## 概要\n\n（未交代）' }) =>
    `---\ntitle: ${title}\nkeywords: []\nbrief: ${brief}\n${fm}---\n\n# ${title}\n\n${body}\n`;

  before(async () => {
    t3 = await makeTempProject(bundle.project, { prefix: 'querytools-lore' });
    t3.write('chapters/001-开端.txt', '林昭进了城。\n');
    t3.write(
      '.novelwarden/summaries/002-测灵.md',
      '---\nno: 2\ntitle: 测灵\n---\n\n# 第2章 测灵\n\n## 梗概\n\n测灵。\n\n## 出场人物\n\n林昭\n\n## 关键事件\n\n- 林昭把手按在光球上\n\n## 设定\n\n- 后山〔地域〕：入口在瀑布后\n'
    );
    t3.write(
      '.novelwarden/characters/林昭.md',
      '---\nname: 林昭\naliases: []\ntags: []\n---\n\n# 林昭\n\n## 身份\n\n刚觉醒异能的少年。\n\n## 暗设\n\n与教主立过血契。\n'
    );
    t3.write('.novelwarden/lore/寿命抽取.md', lore('寿命抽取', { fm: 'alwaysInclude: true\n', brief: '异能以寿命为代价', body: '## 概要\n\n每用一次折寿。\n\n## 暗设\n\n寿命流向教主。' }));
    t3.write('.novelwarden/lore/测光球.md', lore('测光球', { brief: '测灵根的水晶球' }).replace('keywords: []', 'keywords: [光球]'));
    t3.write('.novelwarden/lore/异能规则.md', lore('异能规则', { brief: '异能分三阶' }).replace('keywords: []', 'keywords: [异能]'));
    t3.write('.novelwarden/lore/地域/后山.md', lore('后山', { brief: '后山禁地' }));
    t3.write('.novelwarden/lore/血契.md', lore('血契', { brief: '以血立约' }));
    t3.write('.novelwarden/lore/远方王国.md', lore('远方王国', { fm: 'updatedThrough: 5\n', brief: '海那边的国家' }));
    for (let k = 1; k <= 30; k++) {
      t3.write(`.novelwarden/lore/杂项/杂项${k}.md`, lore(`杂项${k}`, { brief: `第 ${k} 件和本章不相干的小东西，写得长一点好占地方` }));
    }
    t3.project.invalidate();
    ctx3 = { ...ctx, project: t3.project, workspace: new bundle.ws.Workspace(t3.project) };
  });

  after(() => {
    if (t3) cleanup(t3.dir);
  });

  test('相关设定：常驻置顶，再是细纲点名的，再是细纲与出场角色卡明面提到的（整条明面）', async () => {
    const block = section(await briefIn({ chapter: 2 }), '相关设定');
    const order = ['【寿命抽取】异能以寿命为代价', '（常驻底盘）', '【后山〔地域〕】后山禁地', '（本章：入口在瀑布后）', '【测光球】测灵根的水晶球', '（本章细纲提到「光球」）', '【异能规则】异能分三阶', '（林昭的角色卡提到「异能」）'];
    let at = -1;
    for (const want of order) {
      const next = block.indexOf(want);
      assert.ok(next > at, `${want}\n${block}`);
      at = next;
    }
  });

  test('暗设不出，也不靠暗设里的词召回；不再附全书设定索引', async () => {
    const text = await briefIn({ chapter: 2 });
    assert.ok(!text.includes('教主'), text);
    assert.ok(!section(text, '相关设定').includes('血契'), text);
    assert.ok(!text.includes('## 全书设定索引'), text);
    assert.ok(!text.includes('远方王国'), text);
  });

  test('设定预算紧张时降级为一句话并写进「省略」；常驻与点名的照样留着', async () => {
    const tLong = await makeTempProject(bundle.project, { prefix: 'querytools-lore-deg' });
    try {
      // 两条整条合计超出 1000 字的预算（留位按实际尾巴回填之后也放不下两条整条）。
      const detail = '这是一段详细的设定规则与历史渊源，用来测试预算紧张时设定条目从整条降级为一句话。'.repeat(12);
      tLong.write('.novelwarden/lore/寿命抽取.md', `---\nsummary: 异能以寿命为代价\nalwaysInclude: true\n---\n\n# 寿命抽取\n\n## 概要\n\n${detail}\n`);
      tLong.write('.novelwarden/lore/后山.md', `---\ncategory: 地域\nsummary: 后山禁地\n---\n\n# 后山\n\n## 概要\n\n${detail}\n`);
      tLong.write('.novelwarden/summaries/001-测灵.md', `---\nno: 1\ntitle: 测灵\n---\n\n# 第1章 测灵\n\n## 梗概\n\n进后山。\n\n## 设定\n\n- 后山〔地域〕：入口在瀑布后\n`);
      tLong.project.invalidate();
      const ctxLong = { ...ctx, project: tLong.project, workspace: new bundle.ws.Workspace(tLong.project) };
      const r = await tool('brief').run(ctxLong, { chapter: 1, sections: 'lore', maxChars: 1000 });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.length <= 1000, `${r.text.length} 字`);
      assert.ok(section(r.text, '相关设定').includes('寿命抽取'), r.text);
      assert.ok(section(r.text, '相关设定').includes('后山'), r.text);
      assert.ok(/降级为一句话/.test(section(r.text, '省略')), r.text);
      assert.ok(section(r.text, '相关对象').includes('lore:'), r.text);
    } finally {
      cleanup(tLong.dir);
    }
  });

  test('相关对象：已完整内联的设定不再重复列，未召回的也不列', async () => {
    const text = await briefIn({ chapter: 2 });
    const from = text.indexOf('## 相关对象');
    const block = text.slice(from, text.indexOf('\n## ', from + 1) < 0 ? undefined : text.indexOf('\n## ', from + 1));
    for (const inlined of ['lore:寿命抽取', 'lore:地域/后山', 'lore:测光球', 'lore:异能规则']) {
      assert.ok(!block.includes(inlined), `已完整内联不应重复列 ${inlined}\n${block}`);
    }
    assert.ok(!block.includes('lore:血契') && !block.includes('lore:远方王国'), block);
  });

  test('catalog scope=lore 标出常驻底盘', async () => {
    const r = await tool('catalog').run(ctx3, { scope: 'lore' });
    assert.ok(/lore:寿命抽取 · 异能以寿命为代价 · 常驻底盘/.test(r.text), r.text);
  });
});

describe('brief：前文正文', () => {
  const section = (text, title) => {
    const from = text.indexOf(`## ${title}`);
    const next = text.indexOf('\n## ', from + 1);
    return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
  };
  const titles = (text) => [...text.matchAll(/^## (上一章全文|前文正文)（(chapter:\d+)）$/gmu)].map((m) => `${m[1]} ${m[2]}`);

  test('缺省附前 1 章正文，不占 maxChars；相关对象不再列附了的章；prevChapters=2 附两章（正序）', async () => {
    const text = await brief({ chapter: 7, maxChars: 2500 });
    assert.deepEqual(titles(text), ['上一章全文 chapter:6'], text);
    const prev = section(text, '上一章全文');
    assert.ok(prev.startsWith('## 上一章全文（chapter:6）\n'), text);
    assert.ok(!prev.includes('（前略）'), prev);
    // 去掉全文那一块，简报本身仍在 maxChars 之内：全文是另外接上的，不占预算。
    const rest = text.replace(`\n\n${prev.trimEnd()}`, '');
    assert.ok(rest.length <= 2500, `${rest.length} 字`);
    assert.ok(!section(text, '相关对象').includes('chapter:6'), text);
    // 输出顺序：前文正文插在「近期连续性事实」之后、「故事时间」之前。
    assert.ok(text.indexOf('## 上一章全文') < text.indexOf('## 相关对象'), text);
    // 显式传 prevChapters=2 附两章正序。
    const two = await brief({ chapter: 7, prevChapters: 2 });
    assert.deepEqual(titles(two), ['前文正文 chapter:5', '上一章全文 chapter:6'], two);
    assert.ok(section(two, '前文正文').includes('天亮之前，两人在渡口说定了'), two);
    assert.ok(!section(two, '相关对象').includes('chapter:5') && !section(two, '相关对象').includes('chapter:6'), two);
  });

  test('传 sections 或 includePrevChapter=false 不附；sections 加显式 true 照附 1 章', async () => {
    assert.ok(!(await brief({ chapter: 7, sections: 'time' })).includes('## 上一章全文'));
    const off = await brief({ chapter: 7, includePrevChapter: false });
    assert.ok(!off.includes('## 上一章全文'));
    assert.deepEqual(titles(off), []);
    assert.ok(section(off, '相关对象').includes('- chapter:6（上一章正文，接住结尾）'), off);
    const on = await brief({ chapter: 7, sections: 'time', includePrevChapter: true });
    assert.ok(on.includes('## 上一章全文（chapter:6）'));
    assert.deepEqual(titles(on), ['上一章全文 chapter:6'], on);
  });

  test('includePrevChapter 兼容：true 且没传 prevChapters 附 1 章；prevChapters 显式传了优先', async () => {
    assert.deepEqual(titles(await brief({ chapter: 7, includePrevChapter: true })), ['上一章全文 chapter:6']);
    assert.deepEqual(titles(await brief({ chapter: 7, includePrevChapter: true, prevChapters: 3 })), [
      '前文正文 chapter:4',
      '前文正文 chapter:5',
      '上一章全文 chapter:6',
    ]);
    assert.deepEqual(titles(await brief({ chapter: 7, includePrevChapter: false, prevChapters: 2 })), ['前文正文 chapter:5', '上一章全文 chapter:6']);
    assert.deepEqual(titles(await brief({ chapter: 7, sections: 'time', prevChapters: 2 })), ['前文正文 chapter:5', '上一章全文 chapter:6']);
  });

  test('prevChapters：0 不附（相关对象照列上一章）、最多 3 章，超出范围报错', async () => {
    const zero = await brief({ chapter: 7, prevChapters: 0 });
    assert.deepEqual(titles(zero), []);
    assert.ok(section(zero, '相关对象').includes('- chapter:6（上一章正文，接住结尾）'), zero);
    const three = await brief({ chapter: 7, prevChapters: 3 });
    assert.deepEqual(titles(three), ['前文正文 chapter:4', '前文正文 chapter:5', '上一章全文 chapter:6'], three);
    assert.ok(!section(three, '相关对象').match(/chapter:[456]/u), three);
    for (const bad of [4, -1, 1.5]) {
      assert.equal(tool('brief').check({ chapter: 7, prevChapters: bad }), 'prevChapters 要是 0–3 的整数。');
      const r = await run('brief', { chapter: 7, prevChapters: bad });
      assert.equal(r.error, 'prevChapters 要是 0–3 的整数。');
    }
    const schema = tool('brief').parameters.properties.prevChapters;
    assert.equal(schema.type, 'integer');
  });

  test('第 1 章、前几章没正文时不出这一块；跳号与只有细纲的章不算', async () => {
    assert.ok(!(await brief({ chapter: 1 })).includes('## 上一章全文'));
    // 第 7 章只有细纲没正文：缺省 prevChapters=1 只看紧挨着的上一章（第 7 章），没字就不附；prevChapters=2 才往前带出第 6 章。
    const eight = await brief({ chapter: 8 });
    assert.ok(!eight.includes('## 上一章全文'));
    assert.deepEqual(titles(eight), [], eight);
    assert.deepEqual(titles(await brief({ chapter: 8, prevChapters: 2 })), ['前文正文 chapter:6']);
  });

  test('跳号认实际上一章；超出独立上限取末尾，「省略」写明略了多少、怎么补查', async () => {
    const t4 = await makeTempProject(bundle.project, { prefix: 'querytools-prev' });
    try {
      const para = (k) => `第 ${k} 段：林昭在雨里走了很久，记下沿路每一处岔口和每一座石桥的模样。`;
      const body = Array.from({ length: 800 }, (_, k) => para(k + 1)).join('\n');
      t4.write('chapters/003-长夜.txt', `${body}\n`);
      t4.project.invalidate();
      const ctx4 = { ...ctx, project: t4.project, workspace: new bundle.ws.Workspace(t4.project) };
      const r = await tool('brief').run(ctx4, { chapter: 5 });
      assert.equal(r.error, undefined, r.error);
      const prev = section(r.text, '上一章全文');
      assert.ok(prev.startsWith('## 上一章全文（chapter:3）\n……（前略）'), prev.slice(0, 200));
      assert.ok(prev.includes(para(800)) && !prev.includes(`${para(1)}\n`), prev.slice(-200));
      assert.ok(prev.length <= 20000 + 60, `${prev.length} 字`);
      assert.ok(/- 上一章全文：正文 \d+ 字超出独立上限 20000 字，只附末尾，前面略了 \d+ 字；补查：read chapter:3/.test(section(r.text, '省略')), r.text.slice(-400));
    } finally {
      cleanup(t4.dir);
    }
  });

  test('几章共享 20000 字：先保最新一章完整，从最早那章开头略，放不下的整章不附，都写进「省略」', async () => {
    const t5 = await makeTempProject(bundle.project, { prefix: 'querytools-prevs' });
    try {
      const chapterBody = (tag, n) => Array.from({ length: n }, (_, k) => `${tag}第 ${k + 1} 段：雨夜里，石桥下的河水涨了又落，岸边的灯一盏盏熄掉。`).join('\n');
      // 每段 30 来字：第 1 章约 6000 字、第 2 章约 9000 字、第 3 章约 15000 字。
      t5.write('chapters/001-甲.txt', `${chapterBody('甲', 200)}\n`);
      t5.write('chapters/002-乙.txt', `${chapterBody('乙', 300)}\n`);
      t5.write('chapters/003-丙.txt', `${chapterBody('丙', 500)}\n`);
      t5.project.invalidate();
      const ctx5 = { ...ctx, project: t5.project, workspace: new bundle.ws.Workspace(t5.project) };
      const r = await tool('brief').run(ctx5, { chapter: 4, prevChapters: 3 });
      assert.equal(r.error, undefined, r.error);
      assert.deepEqual(titles(r.text), ['前文正文 chapter:2', '上一章全文 chapter:3'], r.text.slice(-600));
      const last = section(r.text, '上一章全文');
      const mid = section(r.text, '前文正文');
      // 最新一章完整，第 2 章只附末尾，两章合计不超共享上限。
      assert.ok(!last.includes('（前略）') && last.includes('丙第 1 段') && last.includes('丙第 500 段'), last.slice(0, 200));
      assert.ok(mid.startsWith('## 前文正文（chapter:2）\n……（前略）') && mid.includes('乙第 300 段') && !mid.includes('乙第 1 段：'), mid.slice(0, 200));
      assert.ok(last.length + mid.length <= 20000 + 120, `${last.length + mid.length} 字`);
      const omitted = section(r.text, '省略');
      assert.ok(/- 前文正文（chapter:2）：正文 \d+ 字超出前 3 章共享的独立上限 20000 字（先保最新一章），只附末尾，前面略了 \d+ 字；补查：read chapter:2/.test(omitted), omitted);
      assert.ok(/- 前文正文（chapter:1）：正文 \d+ 字，前 3 章共享的独立上限 20000 字（先保最新一章）已被后面的章用完，没附；补查：read chapter:1/.test(omitted), omitted);
      // 「省略」里先第 1 章后第 2 章（章号正序）；附了的章不进相关对象。
      assert.ok(omitted.indexOf('chapter:1') < omitted.indexOf('chapter:2'), omitted);
      assert.ok(!section(r.text, '相关对象').includes('chapter:3'), r.text);
    } finally {
      cleanup(t5.dir);
    }
  });
});

describe('brief 一期基线：内联四项、降级、R2/上一章末尾召回与输出顺序', () => {
  const section = (text, title) => {
    const from = text.indexOf(`## ${title}`);
    const next = text.indexOf('\n## ', from + 1);
    return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
  };

  test('缺省内联文风指南、全局要求、本章细纲、后续章节预告、前几章细纲与角色卡明面，严格按规定顺序输出', async () => {
    const text = await brief({ chapter: 7 });
    const order = [
      '## 文风指南',
      '## 全局要求',
      '## 相关设定',
      '## 相关人物',
      '## 前几章细纲',
      '## 近期连续性事实',
      '## 上一章全文',
      '## 故事时间',
      '## 叙事线与伏笔',
      '## 禁止提前登场',
      '## 本章细纲',
      '## 后续章节预告',
      '## 相关对象',
    ];
    let at = -1;
    for (const heading of order) {
      const idx = text.indexOf(heading);
      assert.ok(idx > at, `缺少或顺序不对：${heading}\n${text}`);
      at = idx;
    }
    assert.ok(section(text, '文风指南').includes('「能量」'), text);
    assert.ok(section(text, '全局要求').includes('不要写内心独白'), text);
    assert.ok(section(text, '本章细纲').includes('到了沈家老宅'), text);
    assert.ok(section(text, '后续章节预告').includes('第9章 火场'), text);
    assert.ok(section(text, '前几章细纲').includes('已同步') && section(text, '前几章细纲').includes('计划'), text);
    // 角色卡明面内联（无 baseThrough 冲突的沈秋正常放出，baseThrough=8 的林昭暂扣底稿标待查），暗设零字。
    assert.ok(section(text, '相关人物').includes('沈青的姐姐。'), text);
    assert.ok(!section(text, '相关人物').includes('外来者。'), text);
    assert.ok(!text.includes('沈家旧部之子') && !text.includes('沈家的信物'), text);
  });

  test('sections 支持 style / plot / prev 单独筛选', async () => {
    const s = await brief({ chapter: 7, sections: 'style' });
    assert.ok(s.includes('## 文风指南') && s.includes('## 全局要求'), s);
    assert.ok(!s.includes('## 本章细纲') && !s.includes('## 故事时间'), s);

    const p = await brief({ chapter: 7, sections: 'plot' });
    assert.ok(p.includes('## 本章细纲') && p.includes('## 后续章节预告'), p);
    assert.ok(!p.includes('## 文风指南') && !p.includes('## 前几章细纲'), p);

    const pr = await brief({ chapter: 7, sections: 'prev' });
    assert.ok(pr.includes('## 前几章细纲'), pr);
    assert.ok(!pr.includes('## 本章细纲') && !pr.includes('## 故事时间'), pr);
  });

  test('人物卡预算紧张时按整张→要点→处境降级，省略与相关对象同步反映', async () => {
    const t6 = await makeTempProject(bundle.project, { prefix: 'querytools-cast-deg' });
    writeQueryNovel(t6, hashOf);
    try {
      const long = '这是一段很长的背景经历说明，用来测试角色卡预算紧张时的逐档降级逻辑。'.repeat(12);
      t6.write(
        '.novelwarden/characters/林昭.md',
        `---\nname: 林昭\naliases: [阿昭]\nrole: 主角\n---\n\n# 林昭\n\n## 身份\n\n外来者。\n\n## 性格\n\n谨慎寡言。\n\n## 外貌\n\n${long}\n\n## 暗设\n\n绝对不能出现的隐藏身世。\n`
      );
      t6.project.invalidate();
      const ctx6 = { ...ctx, project: t6.project, workspace: new bundle.ws.Workspace(t6.project) };
      const r = await tool('brief').run(ctx6, { chapter: 7, sections: 'cast', maxChars: 1100 });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.length <= 1100, `${r.text.length} 字`);
      assert.ok(!r.text.includes('绝对不能出现的隐藏身世'), r.text);
      assert.ok(/降级为要点|降级为处境一行/.test(section(r.text, '省略')), r.text);
      assert.ok(section(r.text, '相关对象').includes('character:林昭'), r.text);
    } finally {
      cleanup(t6.dir);
    }
  });

  test('设定召回：扫描上一章正文末尾 1500 字（R1 整条）+ 近章定稿出现过的设定（R2 一句话）', async () => {
    const t7 = await makeTempProject(bundle.project, { prefix: 'querytools-lore-r2' });
    writeQueryNovel(t7, hashOf);
    try {
      // 上一章（第 6 章）正文含「江心」；新建设定「江心雾阵」关键词命中「江心」。
      t7.write(
        '.novelwarden/lore/江心雾阵.md',
        `---\nkeywords: [江心]\nbrief: 江心起雾时遮蔽灵识\ncategory: 阵法\n---\n\n# 江心雾阵\n\n## 概要\n\n江心起雾时遮蔽灵识。\n\n## 暗设\n\n幕后阵眼在船底。\n`
      );
      t7.project.invalidate();
      const ctx7 = { ...ctx, project: t7.project, workspace: new bundle.ws.Workspace(t7.project) };
      const r7 = await tool('brief').run(ctx7, { chapter: 7, sections: 'lore' });
      assert.equal(r7.error, undefined, r7.error);
      const lore7 = section(r7.text, '相关设定');
      assert.ok(lore7.includes('【江心雾阵】') && lore7.includes('上一章正文末尾提到「江心」'), lore7);
      assert.ok(!r7.text.includes('幕后阵眼在船底'), r7.text);

      // 第 8 章没有细纲也不点名青玉佩，但第 3 章已同步细纲「设定」里有青玉佩 → R2 一句话召回。
      const r8 = await tool('brief').run(ctx7, { chapter: 8, sections: 'lore' });
      assert.equal(r8.error, undefined, r8.error);
      assert.ok(section(r8.text, '相关设定').includes('- 青玉佩：雕着半只鹤的青色玉佩｜第 3 章出现过'), r8.text);
    } finally {
      cleanup(t7.dir);
    }
  });
});

describe('brief 预算：硬上限、省略压成一行、块的优先级、标题层级', () => {
  const section = (text, title) => {
    const from = text.indexOf(`## ${title}`);
    const next = text.indexOf('\n## ', from + 1);
    return from < 0 ? '' : text.slice(from, next < 0 ? undefined : next);
  };
  const omittedLines = (text) =>
    section(text, '省略')
      .split('\n')
      .filter((l) => l.startsWith('- '));
  /** 各块在简报里的标题（去掉括号里的说明）。 */
  const LABELS = ['文风指南', '全局要求', '相关设定', '相关人物', '前几章细纲', '近期连续性事实', '故事时间', '叙事线与伏笔', '禁止提前登场', '本章细纲', '后续章节预告'];

  // 拥挤的工程：查询夹具 + 20 条常驻设定 + 12 张主角卡（都带暗设）。条目一多，块内整条进出、挤不掉也放不全。
  let tc;
  let ctxc;
  const briefIn = async (args) => {
    const r = await tool('brief').run(ctxc, args);
    assert.equal(r.error, undefined, r.error);
    return r.text;
  };

  before(async () => {
    tc = await makeTempProject(bundle.project, { prefix: 'querytools-crowd' });
    writeQueryNovel(tc, tc);
    for (let k = 1; k <= 20; k++) {
      tc.write(
        `.novelwarden/lore/常驻${k}.md`,
        `---\ntitle: 常驻${k}\nkeywords: []\nbrief: 第 ${k} 条常驻底盘设定\nalwaysInclude: true\n---\n\n# 常驻${k}\n\n## 概要\n\n第 ${k} 条常驻设定的明面说明，写得长一点好占地方。\n\n## 暗设\n\n常驻暗设${k}不许出。\n`
      );
    }
    for (let k = 1; k <= 12; k++) {
      tc.write(
        `.novelwarden/characters/主角${k}.md`,
        `---\nname: 主角${k}\naliases: []\ntags: [主角]\n---\n\n# 主角${k}\n\n## 身份\n\n第 ${k} 位主角，身份说明写得长一点。\n\n## 性格\n\n沉稳。\n\n## 暗设\n\n主角暗设${k}不许出。\n`
      );
    }
    tc.project.invalidate();
    ctxc = { ...ctx, project: tc.project, workspace: new bundle.ws.Workspace(tc.project) };
  });

  after(() => {
    if (tc) cleanup(tc.dir);
  });

  test('拥挤的工程：章号 × 块 × 预算各种组合都不超 maxChars，暗设零字', async () => {
    const over = [];
    for (const chapter of [1, 4, 5, 8, 9, 10]) {
      for (const sections of [undefined, 'lore', 'cast', 'plot,cast']) {
        for (const maxChars of [1000, 1100, 1200, 1300, 1500, 2000]) {
          const args = { chapter, maxChars, prevChapters: 0, ...(sections ? { sections } : {}) };
          const text = await briefIn(args);
          if (text.length > maxChars) {
            over.push(`${JSON.stringify(args)} → ${text.length} 字`);
          }
          assert.ok(!/常驻暗设|主角暗设/.test(text), `${JSON.stringify(args)}\n${text}`);
        }
      }
    }
    assert.deepEqual(over, []);
  });

  test('省略写不下：压成一行并按压紧后的长度重排，空出来的回填给本章细纲与禁止提前登场', async () => {
    const text = await briefIn({ chapter: 1, maxChars: 1000 });
    assert.ok(text.length <= 1000, `${text.length} 字`);
    assert.ok(text.length >= 900, `空着 ${1000 - text.length} 字没回填\n${text}`);
    assert.ok(text.includes('## 本章细纲'), text);
    assert.ok(text.includes('## 禁止提前登场'), text);
    const lines = omittedLines(text);
    assert.equal(lines.length, 1, lines.join('\n'));
    // 那一行列全部没放全的块名（不写「等 N 项」），补查按块写 sections=…，不再让 agent 去「相关对象」里找没有的条目。
    // 第 1 章没有前几章细纲这一块。
    for (const label of LABELS.filter((l) => l !== '前几章细纲')) {
      if (!text.includes(`## ${label}`)) {
        assert.ok(lines[0].includes(label), `${label} 没出，省略也没说\n${lines[0]}`);
      }
    }
    assert.ok(!/等 \d+ 项/.test(lines[0]), lines[0]);
    assert.ok(/超出字数预算 1000/.test(lines[0]), lines[0]);
    assert.ok(/brief sections=[a-z,]+/.test(lines[0]), lines[0]);
    assert.ok(!lines[0].includes('相关对象'), lines[0]);
  });

  test('压成一行时：越界提示单独一行，按设计没列的事实不当成超预算的块', async () => {
    const clamped = omittedLines(await briefIn({ chapter: 1, maxChars: 10 }));
    assert.ok(clamped.includes('- maxChars=10 超出范围（1000–24000），按 1000 算'), clamped.join('\n'));
    assert.ok(!clamped.some((l) => l.includes('maxChars=10') && l.includes('超出字数预算')), clamped.join('\n'));
    // 第 15 章：第 1 章的事实落在「更早」之外（按设计没列）。
    const text = await briefIn({ chapter: 15, maxChars: 1000 });
    const lines = omittedLines(text);
    assert.ok(text.length <= 1000, `${text.length} 字`);
    assert.ok(lines.some((l) => l.includes('按设计没列')), lines.join('\n'));
    assert.ok(!lines.some((l) => l.includes('按设计没列') && l.includes('超出字数预算')), lines.join('\n'));
  });

  test('本章细纲与禁止提前登场先扣预算：sample-novel 第 4 章 maxChars=1000 不丢本章细纲', async () => {
    const tf = copyFixture('querytools-sample');
    try {
      const p = bundle.project.NovelProject.open(tf.dir);
      const r = await tool('brief').run({ ...ctx, project: p, workspace: new bundle.ws.Workspace(p) }, { chapter: 4, maxChars: 1000 });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.includes('## 本章细纲'), r.text);
      assert.ok(r.text.includes('## 禁止提前登场'), r.text);
      assert.ok(!section(r.text, '省略').includes('本章细纲'), r.text);
      assert.ok(!section(r.text, '相关对象').includes('plot:4（本章细纲）'), r.text);
    } finally {
      cleanup(tf.dir);
    }
  });

  test('内联的 Markdown 标题整体下移两级，保住原有层级', async () => {
    const th = await makeTempProject(bundle.project, { prefix: 'querytools-headings' });
    try {
      th.write('.novelwarden/style.md', '# 文风\n\n## 禁用词表\n\n- 「能量」\n\n### 细则\n\n- 少用比喻\n\n不是#标题\n');
      th.project.invalidate();
      const r = await tool('brief').run({ ...ctx, project: th.project, workspace: new bundle.ws.Workspace(th.project) }, { chapter: 1, sections: 'style' });
      assert.equal(r.error, undefined, r.error);
      // 文风指南的一级标题读的时候已经去掉了；二级、三级各下移两级，层级照旧分得开。
      const style = section(r.text, '文风指南');
      assert.ok(style.includes('\n#### 禁用词表\n'), style);
      assert.ok(style.includes('\n##### 细则\n'), style);
      assert.ok(style.includes('\n不是#标题'), style);
    } finally {
      cleanup(th.dir);
    }
  });
});
