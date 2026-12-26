/**
 * `views/stateBrief.ts`：MCP 贴在工具结果末尾的那段「# 当前工程」。
 *
 * 这一段是 AGENTS 第 20 条在外部 agent 上的落点：**界面永远只推荐一个下一步，
 * 且由状态机算出来**。所以最要紧的断言不是「文案好不好看」，而是
 * **注入的 label / hint 与状态机的输出一字不差**——单章看 `deriveNextStep`，
 * 全书看 `deriveBookStage` / `deriveBookNextStep`。两处各判各的，界面上就会出现
 * 「徽章说待写细纲，agent 让你写正文」。
 *
 * 一本书从零走一遍：全新工程（推架构第一件）→ 架构齐了（推大纲）→ 大纲有了（推拆细纲）
 * → 选中一章，细纲 / 正文 / 定稿逐档往前 → 这一章做完，转去报全书的下一步 → 全书写完，
 * 照实说没有下一步。另起一个老工程（99 章成品、从没用过本工具）验 D11：它被推回架构，
 * 但选中的章按章号认、不被倒回去要求补细纲。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { outlineOf, writeOutline } = require('../../helpers/outline');

let bundle;
let t;
let project;
let ws;

const PLOT1 = '.novelwarden/summaries/001-北行.md';
const CH1 = 'chapters/001-北行.md';

const brief = (target) => bundle.stateBrief.buildStateBrief(project, target);

/** 直接问单章状态机：注入的那句必须与它一字不差。 */
async function nextStepOf(relPath, p = project) {
  const view = await bundle.views.buildPlotPipelineView(p, relPath);
  return bundle.pipeline.deriveNextStep(view.stage, bundle.viewsPipeline.factsOf(view));
}

/** 直接问全书状态机（与创作页主按钮吃同一份事实）。 */
async function bookStepOf(p = project) {
  const facts = await bundle.viewsPipeline.buildBookFacts(p);
  const stage = bundle.pipeline.deriveBookStage(facts);
  return { stage, step: bundle.pipeline.deriveBookNextStep(stage, facts) };
}

/** 一份细纲（七节）。`events`（关键事件）为空时这一章就还没排过。 */
function writePlot1(events) {
  return ws.writePlot({
    no: 1,
    title: '北行',
    upstreamHash: '',
    done: false,
    sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭北上', 出场人物: '林昭', 关键事件: events },
  });
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    stateBrief: './src/core/views/stateBrief.ts',
    pipeline: './src/core/model/pipeline.ts',
    views: './src/core/views/projectView.ts',
    viewsPipeline: './src/core/views/pipeline.ts',
    serialize: './src/core/controller/serialize.ts',
    plotFile: './src/core/model/plotFile.ts',
    db: './src/core/runtime/db.ts',
    annoFeat: './src/core/features/annotations.ts',
    annoModel: './src/core/model/annotation.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'agentstate', title: '青云志' });
  project = t.project;
  ws = new bundle.ws.Workspace(project);
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('全新工程 · 架构五件一件都没有', () => {
  let text;

  before(async () => {
    text = await brief();
  });

  test('报出工程名', () => {
    assert.ok(text.includes('《青云志》'), text);
  });

  test('说清已写几章', () => {
    assert.ok(text.includes('已写 0 章'), text);
  });

  test('纯客观简报：不再由状态机推「下一步」', () => {
    assert.ok(!text.includes('下一步'), text);
    assert.ok(!text.includes('当前目标：'), text);
  });
});

describe('架构齐了、还没有大纲', () => {
  let text;

  before(async () => {
    t.write(
      '.novelwarden/config.md',
      '---\ngenre: 玄幻\ntotalChapters: 30\nwordsPerChapter: 400\n---\n\n# 小说配置\n\n## 核心卖点\n\n少年林昭北上入宗。\n'
    );
    t.write('.novelwarden/premise.md', '# 全书走向\n\n## 分卷走向\n\n入宗 → 被疑 → 自证。\n');
    t.write('.novelwarden/world.md', '# 世界观\n\n## 规则与漏洞\n\n宗门认令牌不认人。\n');
    t.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\ntags: [主角]\n---\n\n# 林昭\n\n## 身份\n\n北地少年。\n');
    t.write('.novelwarden/lore/宗门/青云宗.md', '---\ntitle: 青云宗\nkeywords: [青云宗]\n---\n\n# 青云宗\n');
    project.invalidate();
    text = await brief();
  });

  test('报出计划章数（config.md 的总章数）', () => {
    assert.ok(text.includes('（计划 30 章）'), text);
  });
});

describe('选中一章 · 客观汇报目标与待同步状态', () => {
  let text;

  before(async () => {
    writeOutline(t, outlineOf(20, { title: '大纲', text: { 1: '少年入宗，一路向北。' } }));
    await writePlot1('');
    project.invalidate();
    text = await brief({ kind: 'manuscript', plotRelPath: PLOT1 });
  });

  // 细纲号 = 章号：说「第 1 章」，与工程页那一行、创作页的面包屑是同一个说法。
  test('报出当前目标那一章', () => {
    assert.ok(text.includes('当前目标：第 1 章 · 北行'), text);
  });

  // 只按对象名说话（设计稿 3.4）：目标写成 plot:N，不报元数据目录与路径。
  test('报出目标的对象名', () => {
    assert.ok(text.includes('当前目标：第 1 章 · 北行（plot:1）'), text);
    assert.ok(!text.includes('.novelwarden/'), text);
  });

  test('写了正文未同步：报待同步清单', async () => {
    t.write(CH1, `# 北行\n\n${'字'.repeat(100)}\n`);
    project.invalidate();
    const s = await brief({ kind: 'plot', plotRelPath: PLOT1 });
    assert.ok(s.includes('待同步：第 1 章'), s);
  });

  // 正文那一章的路径也认得到同一章（细纲号 = 章号）。
  test('给章节路径也认到同一章', async () => {
    const s = await brief({ kind: 'manuscript', plotRelPath: CH1 });
    assert.ok(s.includes('当前目标：第 1 章 · 北行'), s);
  });

  test('写够了仍未同步：待同步清单仍在，已写章数更新', async () => {
    t.write(CH1, `# 北行\n\n${'字'.repeat(400)}\n`);
    project.invalidate();
    const s = await brief({ kind: 'plot', plotRelPath: PLOT1 });
    assert.ok(s.includes('已写 1 章') && s.includes('待同步：第 1 章'), s);
  });
});

describe('这一章同步之后从待同步清单消失', () => {
  let text;

  before(async () => {
    project.invalidate();
    const chapter = (await project.listChapters()).find((c) => c.order === 1);
    await ws.finalizePlot(
      chapter,
      { ...bundle.plotFile.emptyPlotSections(), 梗概: '林昭出城北上。', 出场人物: '林昭', 关键事件: '出城、遇雪、投宿。' },
      [{ name: '林昭', aliases: [] }]
    );
    project.invalidate();
    text = await brief({ kind: 'plot', plotRelPath: PLOT1 });
  });

  test('不再出现在待同步清单里', () => {
    assert.ok(!text.includes('待同步：'), text);
  });

  test('已写章数跟着变', () => {
    assert.ok(text.includes('已写 1 章'), text);
  });
});

describe('target 是还没落盘的下一章细纲', () => {
  const pending = '.novelwarden/summaries/002.md';

  test(
    '认出目标章号，写成细纲的对象名',
    async () => {
      const s = await brief({ kind: 'manuscript', plotRelPath: pending });
      assert.ok(s.includes('当前目标：第 2 章'), s);
      // 细纲与正文都还没落盘：指向要写的那份细纲。
      assert.ok(s.includes('（plot:2）'), s);
      assert.ok(!s.includes(pending), s);
    }
  );
});

describe('⟳ 上游变更提醒', () => {
  // 细纲的上游是它自己的梗概（情节大纲里这一章那一条，docs/design/archive/plans/2026-10-22-outline-from-plots.md）：
  // 记过的指纹对不上此刻梗概的指纹才标脏。
  async function stalePlot(no) {
    // 细纲记了 upstreamHash 才会标脏（手写的产物永不标脏）；'old-hash' 对不上梗概「x」的指纹。
    await ws.writePlot({
      no,
      title: `第${no}章`,
      upstreamHash: 'old-hash',
      done: false,
      sections: { ...bundle.plotFile.emptyPlotSections(), 梗概: 'x', 关键事件: 'y' },
    });
  }

  test('改过上游之后点名列出受影响的章', async () => {
    for (const no of [201, 202, 203]) {
      await stalePlot(no);
    }
    project.invalidate();
    const text = await brief();
    assert.ok(text.includes('第 201 章、第 202 章、第 203 章'), text);
    assert.ok(text.includes('⟳'), text);
  });

  test('超过 5 章时写「等 N 章」，不把全书列一遍', async () => {
    for (let no = 220; no <= 230; no++) {
      await stalePlot(no);
    }
    project.invalidate();
    const text = await brief();
    assert.ok(text.includes('等 14 章'), text);
  });

  test('提醒那一行不会长到把状态挤掉', async () => {
    const text = await brief();
    const line = text.split('\n').find((l) => l.startsWith('提醒：'));
    assert.ok(line.length < 120, `${line.length} 字：${line}`);
  });
});

describe('整段的体量', () => {
  test('状态注入不超过十来行', async () => {
    const text = await brief({ kind: 'plot', plotRelPath: PLOT1 });
    assert.ok(text.split('\n').length <= 12, `${text.split('\n').length} 行：\n${text}`);
  });
});

/**
 * D11：老工程（几十章正文、从没有过架构）会被推回架构第一件——新链路写正文要读前提、
 * 角色与世界观，没有它们上下文就是空的。但**选中的某一章**按章号认，报的是它自己的
 * 状态：有字就是待定稿 / 已完成，不被倒回去要求补细纲。
 */
describe('老工程 · 99 章成品、没有架构也没有细纲', () => {
  let t2;
  let old;
  let text;

  before(async () => {
    t2 = await makeTempProject(bundle.project, { prefix: 'agentstate-old', title: '旧书' });
    old = t2.project;
    for (let i = 1; i <= 99; i++) {
      t2.write(`chapters/${String(i).padStart(3, '0')}-第${i}章.md`, `# 第${i}章\n\n${'字'.repeat(3000)}\n`);
    }
    writeOutline(t2, '# 大纲\n\n少年入宗，一路向北。\n');
    old.invalidate();
    text = await bundle.stateBrief.buildStateBrief(old);
  });

  after(() => {
    if (t2) cleanup(t2.dir);
  });

  test('说「已写 99 章」', () => {
    assert.ok(text.includes('已写 99 章'), text);
  });

  test('总字数按万字报', () => {
    assert.ok(/\d+\.\d 万字/.test(text), text);
  });

  test('待同步清单点名 5 章并写「等 99 章」', () => {
    assert.ok(text.includes('待同步：第 1 章、第 2 章、第 3 章、第 4 章、第 5 章等 99 章'), text);
  });

  test('选中某一章按章号认，不推下一步', async () => {
    const rel = 'chapters/099-第99章.md';
    const s = await bundle.stateBrief.buildStateBrief(old, { kind: 'manuscript', plotRelPath: rel });
    // 老工程只有正文、没有细纲：目标指正文。
    assert.ok(s.includes('当前目标：第 99 章') && s.includes('（chapter:99）'), s);
    assert.ok(!s.includes('下一步'), s);
  });
});

describe('待处理批注：用对象名点名，指路 annotations open target=', () => {
  let t3;
  let text;

  before(async () => {
    t3 = await makeTempProject(bundle.project, { prefix: 'agentstate-notes', title: '批注书' });
    const p = t3.project;
    const w = new bundle.ws.Workspace(p);
    const CARD = '.novelwarden/characters/林晚.md';
    const OTHER = 'notes/杂记.txt';
    t3.write(CARD, '---\nname: 林晚\n---\n\n# 林晚\n\n## 性格\n\n她不爱说话。\n');
    t3.write(OTHER, '随手记的一句。\n');
    p.invalidate();
    const add = (rel, quote) => {
      const body = t3.read(rel);
      const at = body.indexOf(quote);
      const r = bundle.annoModel.makeAnchor(body, at, at + quote.length);
      assert.equal(r.ok, true);
      return bundle.annoFeat.addAnnotationTo(w, p, rel, { mode: 'delete', ...r.anchor });
    };
    await add(CARD, '她不爱说话。');
    await add(OTHER, '随手记的一句。');
    p.invalidate();
    text = await bundle.stateBrief.buildStateBrief(p);
  });

  after(() => {
    if (t3) cleanup(t3.dir);
  });

  test('对象写成对象名，对象以外的文件给路径', () => {
    assert.ok(text.includes('待处理批注 2 条：'), text);
    assert.ok(text.includes('character:林晚（1）'), text);
    assert.ok(text.includes('notes/杂记.txt（1）'), text);
  });

  test('指路 annotations open target=，不写元数据目录', () => {
    assert.ok(text.includes('（annotations open target=… 看带标记的全文）'), text);
    assert.ok(!text.includes('path='), text);
    assert.ok(!text.includes('.novelwarden/'), text);
  });
});

// 判据各写一遍的话，创作页主按钮会说「写第 12 章」而 agent 去写了第 13 章——
// 这种分叉没有任何测试拦得住，只能靠「只有一份」来防。
describe('主按钮与状态注入吃的是同一个 factsOf', () => {
  test('controller 那一侧转发到 views/pipeline 的同一份实现', () => {
    assert.equal(bundle.serialize.factsOf, bundle.viewsPipeline.factsOf);
  });
});
