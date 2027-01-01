/**
 * `brief` 的连续性事实：旧事实不单独摆着（设计稿 docs/design/specs/2026-12-27-brief-continuity-review-design.md）。
 *
 * 夹具是一本虚构的书，写第 38 章：第 9 章记着「阿禾驾驶滑翔机要教练在后座接管」，第 19 章她通过了单飞考核，第 18–36 章
 * 都标了同步、却没有连续性事实，第 37 章同步之后又改过，第 39 章是后文。
 *
 * | 钉的是 | 约束 |
 * |---|---|
 * | 旧事实后面接「状态变更」里讲同一件事的后续，中间的转折不被最近一次盖住；没查到照实说 | 只给最近处境时，第 19 章的转折会漏 |
 * | 后续与旧事实同一条、长度有上限 | 预算再紧也不会只剩旧事实；真书里一章一人一大段，按人全列会整块放不下 |
 * | 章章都有事实的书，前十章里的不接 | 后来的变化本来就列着，不重复占预算 |
 * | 每章都有事实、默认预算又紧时，相关的早期转折与最近几章各占位置 | 真书里最近一两章的流水把这一块占满，早先的转折进不来 |
 * | 原句已不在正文里的标待核，不说「以事实为准」 | 改过剧情又直接标同步，旧事实会跟着重新算数 |
 * | 已同步却没有事实的章连成段说一句；没同步、同步后又改过的不算在里面 | 空白不等于没变化 |
 * | 第 N 章及之后的、没同步的计划一概不出；同输入同输出；不写盘 | 防剧透、第 4 / 7 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, loadModule } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const { hash } = loadModule('src/core/model/fs.ts');

let bundle;
let t;
let project;

const pad = (no) => String(no).padStart(3, '0');
const BODY9 = '阿禾握着操纵杆，滑翔机一歪，教练从后座伸手接了过去。';
const EARLY = '- 阿禾驾驶滑翔机需要教练在后座接管 〔证据：「教练从后座伸手接了过去」〕';
const STATES = {
  9: '- 阿禾：开始学滑翔机，离不开教练',
  19: '- 阿禾：通过单飞考核，能独自驾驶滑翔机\n- 教练：调去了北场',
  29: '- 阿禾：还会习惯性回头看后座',
  33: '- 阿禾：独自落地，手臂酸痛；把工具箱还给了仓库',
  38: '- 阿禾：本章旧稿里摔断了腿',
  39: '- 阿禾：当上了教官',
};

function writeChapter(no, { body = `第 ${no} 天，风从山口吹过来。`, facts = '', state = STATES[no] ?? '无', plan = '', stale = false, synced = true } = {}) {
  const title = `第${no}回`;
  t.write(`chapters/${pad(no)}-${title}.txt`, body);
  t.write(
    `.novelwarden/summaries/${pad(no)}-${title}.md`,
    `---\nno: ${no}\ntitle: ${title}\n${synced ? `sourceHash: ${stale ? '0000000000000000' : hash(body.trim())}\n` : ''}cast: [阿禾]\n---\n\n# 第${no}章 ${title}\n\n` +
      `${plan || '## 梗概\n\n阿禾在机场。\n\n## 出场人物\n\n阿禾\n\n## 关键事件\n\n- 训练'}\n\n## 状态变更\n\n${state}\n\n## 连续性事实\n\n${facts || '（待补充）'}\n`
  );
}

async function brief(no = 38, extra = {}, overrides = {}) {
  project.invalidate();
  const plot = (await project.listPlots()).find((x) => x.no === no);
  return bundle.builder.buildContext(
    project,
    { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: no, ask: '', charBudget: 12000, ...extra },
    bundle.recipes.briefConfig({ fullTextChapters: 0, ...overrides })
  );
}

const live = (i) => i.status === 'included' || i.status === 'degraded';
const factsOf = (built) => built.items.filter((i) => i.layer === 'facts' && i.variants);
const textOf = (built) => factsOf(built).filter(live).map((i) => i.text).join('\n');

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'brief-followup' });
  project = t.project;
  t.write('.novelwarden/characters/阿禾.md', '---\nname: 阿禾\naliases: []\ntags: [主角]\n---\n\n# 阿禾\n\n## 身份\n\n学徒。\n');
  for (let no = 1; no <= 39; no++) {
    if (no === 38) {
      writeChapter(no, { plan: '## 梗概\n\n阿禾试飞新机翼，心里紧张。\n\n## 出场人物\n\n阿禾\n\n## 关键事件\n\n- 阿禾驾驶滑翔机试飞新机翼', synced: false });
    } else if (no === 9) {
      writeChapter(no, { body: BODY9, facts: EARLY });
    } else {
      writeChapter(no, { facts: no <= 17 ? `- 第 ${no} 天的风向记在黑板上` : '', stale: no === 37 });
    }
  }
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

const early = (built) => factsOf(built).find((i) => i.id === 'fact:9:0');

describe('旧事实后面接着后来的变化', () => {
  test('转折那一章接在同一条后面，不相干的处境不接', async () => {
    assert.equal(
      early(await brief()).text,
      '- 〔更早·相关〕第 9 章：阿禾驾驶滑翔机需要教练在后座接管〔后来〕第 19 章 阿禾：通过单飞考核，能独自驾驶滑翔机'
    );
  });

  test('一条最多接两句、每句不超过 50 字，按章号排', async () => {
    const long = `阿禾：带新人驾驶滑翔机练了一整天，${'绕着山口一圈又一圈'.repeat(8)}`;
    for (const no of [21, 23, 25]) {
      writeChapter(no, { state: `- ${long}` });
    }
    try {
      const text = early(await brief()).text;
      const omittedMark = text.indexOf('〔另省略 ');
      assert.ok(omittedMark > 0, `超出上限时应注明省略候选：${text}`);
      assert.match(text.slice(omittedMark), /^〔另省略 2 条候选，核实请回正文〕$/);
      const tail = text.slice(text.indexOf('〔后来〕') + 4, omittedMark).split('；');
      assert.equal(tail.length, 2, text);
      const nos = tail.map((x) => Number(/^第 (\d+) 章/.exec(x)[1]));
      assert.deepEqual(nos, [19, 25], text);
      assert.ok(tail.every((x) => [...x].length <= 65), text);
    } finally {
      [21, 23, 25].forEach((no) => writeChapter(no));
    }
  });

  test('A2 钥匙样例：简报保留最近一次归还（第 32 章）、注明省略候选且不混入无关人物', async () => {
    const k = await makeTempProject(bundle.project, { prefix: 'brief-followup-key' });
    try {
      const kProject = k.project;
      const kWrite = (no, { body = `第 ${no} 天，仓库照常开锁点名。`, facts = '', state = '无', plan = '', synced = true } = {}) => {
        const title = `第${no}回`;
        k.write(`chapters/${pad(no)}-${title}.txt`, body);
        k.write(
          `.novelwarden/summaries/${pad(no)}-${title}.md`,
          `---\nno: ${no}\ntitle: ${title}\n${synced ? `sourceHash: ${hash(body.trim())}\n` : ''}cast: [小林, 小周]\n---\n\n# 第${no}章 ${title}\n\n` +
            `${plan || '## 梗概\n\n日常。\n\n## 出场人物\n\n小林\n\n## 关键事件\n\n- 巡查'}\n\n## 状态变更\n\n${state}\n\n## 连续性事实\n\n${facts || '（待补充）'}\n`
        );
      };
      k.write('.novelwarden/characters/小林.md', '---\nname: 小林\naliases: []\ntags: [主角]\n---\n\n# 小林\n\n## 身份\n\n库房学徒。\n');
      k.write('.novelwarden/characters/小周.md', '---\nname: 小周\naliases: []\ntags: []\n---\n\n# 小周\n\n## 身份\n\n守门人。\n');
      const keyBody3 = '管事把北库唯一的一把仓库钥匙交给小林保管。';
      for (let no = 1; no <= 55; no++) {
        if (no === 3) {
          kWrite(no, { body: keyBody3, facts: '- 小林保管仓库钥匙。 〔证据：「把北库唯一的一把仓库钥匙交给小林保管」〕' });
        } else if (no === 10) {
          kWrite(no, { state: '- 小林：仓库钥匙仍由自己保管。' });
        } else if (no === 16) {
          kWrite(no, { state: '- 小林：将仓库钥匙随身保管。' });
        } else if (no === 32) {
          kWrite(no, { state: '- 小林：仓库钥匙已经交还给了管理员。' });
        } else if (no === 33) {
          kWrite(no, { state: '- 小周：听说仓库钥匙的事，与自己无关。' });
        } else if (no >= 34 && no <= 44) {
          kWrite(no, { state: '- 小周：养伤期间没有外出。' });
        } else if (no === 55) {
          kWrite(no, {
            plan: '## 梗概\n\n小林准备去北库取旧账，查看仓库钥匙去向。\n\n## 出场人物\n\n小林\n\n## 关键事件\n\n- 小林查仓库钥匙',
            synced: false,
          });
        } else {
          kWrite(no);
        }
      }
      kProject.invalidate();
      const plot55 = (await kProject.listPlots()).find((x) => x.no === 55);
      const built = await bundle.builder.buildContext(
        kProject,
        { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot55.relPath }, targetNo: 55, ask: '', charBudget: 12000 },
        bundle.recipes.briefConfig({ fullTextChapters: 0 })
      );
      const fact3 = factsOf(built).find((i) => i.id === 'fact:3:0');
      assert.ok(fact3, '第 3 章钥匙事实应被检索补列');
      assert.equal(
        fact3.text,
        '- 〔更早·相关〕第 3 章：小林保管仓库钥匙。〔后来〕第 16 章 小林：将仓库钥匙随身保管；第 32 章 小林：仓库钥匙已经交还给了管理员〔另省略 1 条候选，核实请回正文〕'
      );
      assert.ok(!fact3.text.includes('小周'), fact3.text);
    } finally {
      cleanup(k.dir, bundle?.db);
    }
  });

  test('换了说法、检索认不出的：写明没查到，不当成没变', async () => {
    writeChapter(19, { state: '- 阿禾：拿到了合格证' });
    writeChapter(29, { state: '无' });
    try {
      assert.ok(early(await brief()).text.endsWith('〔后来有没有变没查到，用之前查正文〕'));
    } finally {
      writeChapter(19);
      writeChapter(29);
    }
  });

  test('只看本章之前同步过的：本章旧稿、后文与没同步的计划不接', async () => {
    writeChapter(20, { state: '- 阿禾：计划里要换一架滑翔机驾驶', synced: false });
    try {
      const all = (await brief()).items.filter((i) => i.layer === 'facts').map((i) => i.text).join('\n');
      assert.ok(!all.includes('摔断了腿') && !all.includes('教官') && !all.includes('计划里'), all);
    } finally {
      writeChapter(20);
    }
  });

  test('前十章里的旧事实：之后章章都有事实就不接，有缺口才接', async () => {
    const at = async (no) => factsOf(await brief(no)).find((i) => i.id === 'fact:9:0')?.text ?? '';
    writeChapter(12, { state: '- 阿禾：第一次自己驾驶滑翔机滑行', facts: '- 第 12 天的风向记在黑板上' });
    try {
      assert.equal(await at(15), '- 第 9 章：阿禾驾驶滑翔机需要教练在后座接管');
      writeChapter(13);
      assert.equal(await at(15), '- 第 9 章：阿禾驾驶滑翔机需要教练在后座接管〔后来〕第 12 章 阿禾：第一次自己驾驶滑翔机滑行');
    } finally {
      [12, 13].forEach((no) => writeChapter(no, { facts: `- 第 ${no} 天的风向记在黑板上` }));
    }
  });
});

describe('预算紧时两头都留', () => {
  const daily = (no) => Array.from({ length: 8 }, (_, k) => `- 第 ${no} 天阿禾在机场登记了第 ${k + 1} 批货，数目与来路都抄在本子上`).join('\n');
  before(() => {
    for (let no = 18; no <= 37; no++) {
      writeChapter(no, { facts: no === 19 ? `- 阿禾通过单飞考核，能独自驾驶滑翔机\n${daily(no)}` : daily(no) });
    }
  });
  after(() => {
    for (let no = 18; no <= 37; no++) {
      writeChapter(no, { stale: no === 37 });
    }
  });

  const noOf = (i) => Number(/第 (\d+) 章：/.exec(i.text)[1]);

  test('最近几章写满流水，第 19 章的转折照样进得来；显示仍是近的在前', async () => {
    for (const charBudget of [1500, 2400]) {
      const kept = factsOf(await brief(38, { charBudget })).filter(live);
      assert.ok(kept.some((i) => i.text.includes('第 19 章：阿禾通过单飞考核')), `${charBudget}：${kept.map((i) => i.text).join('\n')}`);
      assert.ok(kept.some((i) => noOf(i) >= 35), `${charBudget} 字时最近几章一条都没有`);
      const firstOld = kept.findIndex((i) => noOf(i) < 35);
      assert.ok(kept.slice(firstOld).every((i) => noOf(i) < 35), '近的在前，早的在后');
    }
  });

  test('没有本章细纲可比时，照旧从近到远', async () => {
    const plot = `.novelwarden/summaries/${pad(38)}-第38回.md`;
    const had = t.read(plot);
    t.write(plot, '---\nno: 38\ntitle: 第38回\n---\n\n# 第38章 第38回\n');
    try {
      const kept = factsOf(await brief(38, { charBudget: 1200 })).filter(live);
      assert.ok(kept.length > 0 && kept.every((i) => noOf(i) >= 35), kept.map((i) => i.text).join('\n'));
    } finally {
      t.write(plot, had);
    }
  });
});

describe('原句回正文核对', () => {
  test('原句还在：不标', async () => {
    assert.ok(!textOf(await brief()).includes('待核'));
  });

  test('正文改过、又直接标了同步：旧事实标待核，附原文时也不说以事实为准', async () => {
    writeChapter(9, { body: '阿禾握着操纵杆，这一次没有人伸手。', facts: EARLY });
    try {
      for (const factsEvidence of [false, true]) {
        const text = textOf(await brief(38, {}, { factsEvidence }));
        assert.ok(text.includes('需要教练在后座接管〔待核：原句已不在第 9 章正文里〕〔后来〕第 19 章'), text);
        assert.ok(!text.includes('以事实为准'), text);
      }
    } finally {
      writeChapter(9, { body: BODY9, facts: EARLY });
    }
  });
});

describe('哪些章没有连续性事实', () => {
  test('已同步却没有事实的连成段，放在这一块开头；同步后又改过的第 37 章不算', async () => {
    const first = factsOf(await brief())[0];
    assert.equal(
      first.text,
      '- 〔缺口〕第 18–36 章已同步但没有连续性事实，不等于没变化：用到的旧事先 search kinds=chapter to=37'
    );
  });

  test('前面每一章都有事实：不出这一行', async () => {
    assert.ok(!textOf(await brief(12)).includes('〔缺口〕'));
  });
});

test('同输入同输出，不写盘', async () => {
  const pick = (b) => b.items.map((i) => [i.id, i.status, i.text, i.note ?? '']);
  const plot = t.read(`.novelwarden/summaries/${pad(9)}-第9回.md`);
  assert.deepEqual(pick(await brief()), pick(await brief()));
  assert.equal(t.read(`.novelwarden/summaries/${pad(9)}-第9回.md`), plot);
});
