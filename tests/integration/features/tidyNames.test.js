/**
 * 整理名字副本（`features/tidyNames.ts`，工程页章节组右键「整理名字副本」）：名字只存一处——名字就是文件名。
 * 旧版本在角色卡、设定、细纲、叙事线里另记的名字，只删与文件名一致的那几行。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 取消 | 确认框上点了取消：一个字节不动 |
 * | 整理 | 一致的删掉、别的字节不动（CRLF、字段顺序）；对不上的一份不动、确认框里列出来 |
 * | 细纲的指纹链 | `upstreamHash` / `writtenFrom` / `sourceHash` 一个字节不动，已同步的章照旧已同步（不跑 handler） |
 * | 存档点 | 动手之前先存一个 |
 * | 体检 | 全书 `check` 报「名字副本」一组；整理之后只剩对不上的那份 |
 * | 新版本照常读 | 整理之前名字也已经只认文件名：卡里的 `name` 写的另一个名字不生效 |
 * | 无标题细纲的 `title: []` | 与纯序号名一致：体检不列成对不上，整理时删掉 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { hash } = require('../../helpers/load').loadModule('src/core/model/fs.ts');

const CARD = '.novelwarden/characters/林昭.md';
const CARD_TEXT = '---\r\nname: 林昭\r\naliases: [阿昭]\r\n---\r\n\r\n# 林昭\r\n\r\n## 身份\r\n\r\n北地少年。\r\n';
const ODD = '.novelwarden/characters/老周.md';
const ODD_TEXT = '---\nname: 周掌柜\ntags: [配角]\n---\n\n## 身份\n\n掌柜。\n';
const LORE = '.novelwarden/lore/地点/青崖镇.md';
const LORE_TEXT = '---\ntitle: 青崖镇\nkeywords: [青崖]\n---\n\n# 青崖镇\n\n偏僻小镇。\n';
const THREAD = '.novelwarden/threads/玉佩的来历.md';
const THREAD_TEXT = '---\nkind: 主线\n---\n\n# 玉佩的来历\n\n## 意图\n\n查清玉佩。\n';
const CHAPTER = 'chapters/003-夜访.txt';
const CHAPTER_TEXT = '三更时分，林昭翻进院墙。\n';
const PLOT = '.novelwarden/summaries/003-夜访.md';
const plotText = (sourceHash) =>
  `---\nno: 3\ntitle: 夜访\nupstreamHash: aaaa1111bbbb2222\nwrittenFrom: cccc3333dddd4444\nsourceHash: ${sourceHash}\ncast: [林昭(阿昭)]\ngeneratedBy: novelwarden\n---\n\n` +
  '# 第3章 夜访 · 摘要\n\n## 梗概\n\n林昭夜访。\n\n## 出场人物\n\n林昭\n';

let bundle;
let h;
let t;
let project;
let PLOT_TEXT;
const ctxOf = () => ({
  project,
  workspace: new bundle.ws.Workspace(project),
  drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
  sessionId: 's1',
  signal: new AbortController().signal,
  usage: { record() {} },
  report: () => {},
});
const check = async () => (await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'check').run(ctxOf(), {})).text;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tidy: './src/core/features/tidyNames.ts',
    checkpoints: './src/core/workspace/checkpoints.ts',
    plotFile: './src/core/model/plotFile.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  h = makeFakeHost({ settings: () => ({}) });
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'tidy-names', title: '整理' });
  project = t.project;
  t.write(CHAPTER, CHAPTER_TEXT);
  project.invalidate();
  const ch = (await project.listChapters()).find((c) => c.relPath === CHAPTER);
  PLOT_TEXT = plotText(ch.contentHash);
  for (const [rel, text] of [[CARD, CARD_TEXT], [ODD, ODD_TEXT], [LORE, LORE_TEXT], [THREAD, THREAD_TEXT], [PLOT, PLOT_TEXT]]) {
    t.write(rel, text);
  }
  project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('整理之前', () => {
  test('名字已经只认文件名：卡里 name 写的「周掌柜」不生效', async () => {
    const cards = await project.listCharacters();
    assert.ok(cards.some((c) => c.relPath === ODD && c.name === '老周'));
    assert.ok(!cards.some((c) => c.name === '周掌柜'));
  });

  test('全书体检报「名字副本」：几份、对不上的那份逐条列', async () => {
    const text = await check();
    assert.ok(text.includes('## 名字副本（5 份文件'), text);
    assert.ok(text.includes('- 4 份与文件名一致：整理时直接删'), text);
    assert.ok(text.includes(`${ODD}：name: 周掌柜（与文件名对不上，整理时不动`), text);
  });

  test('取消：一个字节不动', async () => {
    h.expect(undefined);
    await bundle.tidy.tidyNameCopies(project);
    assert.equal(t.read(CARD), CARD_TEXT);
    assert.equal(t.read(PLOT), PLOT_TEXT);
  });
});

describe('整理', () => {
  let confirm;
  let checkpointsBefore;
  let checkpointsAfter;
  let syncedBefore;
  let syncedAfter;
  let plotHashBefore;
  let plotHashAfter;
  let toasts;

  before(async () => {
    checkpointsBefore = (await bundle.checkpoints.listCheckpoints(project)).length;
    const plotOf = async () => {
      project.invalidate();
      return project.readPlot(PLOT);
    };
    const before_ = await plotOf();
    plotHashBefore = bundle.plotFile.plotContentHash(before_);
    syncedBefore = (await project.listChapters()).find((c) => c.relPath === CHAPTER).contentHash === before_.sourceHash;
    h.expect('整理');
    await bundle.tidy.tidyNameCopies(project);
    confirm = h.confirms.at(-1);
    toasts = [...h.toasts];
    checkpointsAfter = (await bundle.checkpoints.listCheckpoints(project)).length;
    const after_ = await plotOf();
    plotHashAfter = bundle.plotFile.plotContentHash(after_);
    syncedAfter = (await project.listChapters()).find((c) => c.relPath === CHAPTER).contentHash === after_.sourceHash;
  });

  test('确认框说清删几份、列出对不上的那份', () => {
    assert.ok(confirm.message.includes('删掉 4 份文件里与文件名一致的名字副本'), confirm.message);
    assert.ok(confirm.detail.includes(`${ODD}：name: 周掌柜`), confirm.detail);
  });

  test('角色卡：name 与 # 名字删掉，别的不动（CRLF 原样）', () => {
    assert.equal(t.read(CARD), '---\r\naliases: [阿昭]\r\n---\r\n\r\n## 身份\r\n\r\n北地少年。\r\n');
  });

  test('设定、叙事线：title 与标题行删掉', () => {
    assert.equal(t.read(LORE), '---\nkeywords: [青崖]\n---\n\n偏僻小镇。\n');
    assert.equal(t.read(THREAD), '---\nkind: 主线\n---\n\n## 意图\n\n查清玉佩。\n');
  });

  test('细纲：no、title、旧格式的标题行删掉；指纹链与 cast 一个字节不动', () => {
    const text = t.read(PLOT);
    assert.equal(text, PLOT_TEXT.replace('no: 3\ntitle: 夜访\n', '').replace('# 第3章 夜访 · 摘要\n\n', ''));
    assert.equal(plotHashAfter, plotHashBefore);
  });

  test('已同步的章照旧已同步', () => {
    assert.equal(syncedBefore, true);
    assert.equal(syncedAfter, true);
  });

  test('对不上的那份一个字节不动', () => {
    assert.equal(t.read(ODD), ODD_TEXT);
  });

  test('先存了一个存档点', () => {
    assert.equal(checkpointsAfter, checkpointsBefore + 1);
  });

  test('结果照实说', () => {
    assert.ok(toasts.some((x) => x.includes('已整理 4 份文件的名字副本') && x.includes('1 份与文件名对不上')), toasts.join(' | '));
  });

  test('整理之后体检只剩对不上的那份', async () => {
    const text = await check();
    assert.ok(text.includes('## 名字副本（1 份文件'), text);
    assert.ok(!text.includes('与文件名一致：整理时直接删'), text);
  });

  test('再点一次：没有可以直接删的，不弹确认框', async () => {
    h.expect();
    await bundle.tidy.tidyNameCopies(project);
    assert.equal(h.confirms.length, 0);
    assert.ok(h.toasts.some((x) => x.includes('没有可以直接删的名字副本')), h.toasts.join(' | '));
  });

  test('扫描时的指纹做乐观锁：没改的文件 hash 对得上', () => {
    assert.equal(hash(t.read(ODD)), hash(ODD_TEXT));
  });
});

describe('无标题细纲的 title: []（旧版空的 title: 被改指纹时写回的样子）', () => {
  const UNTITLED = '.novelwarden/summaries/007.md';
  const UNTITLED_TEXT = '---\ntitle: []\nupstreamHash: eeee5555ffff6666\ngeneratedBy: novelwarden\n---\n\n## 梗概\n\n北归。\n';

  test('体检算「与文件名一致」，整理时删掉那一行，别的字节不动', async () => {
    t.write(UNTITLED, UNTITLED_TEXT);
    project.invalidate();
    const before_ = await check();
    assert.ok(before_.includes('- 1 份与文件名一致：整理时直接删'), before_);
    assert.ok(!before_.includes(`${UNTITLED}：`), before_);
    h.expect('整理');
    await bundle.tidy.tidyNameCopies(project);
    assert.equal(t.read(UNTITLED), UNTITLED_TEXT.replace('title: []\n', ''));
    const after_ = await check();
    assert.ok(after_.includes('## 名字副本（1 份文件'), after_);
  });
});
