/**
 * 角色卡与设定条目按章切片在装配里的样子（model/slice.ts；设计稿 docs/design/specs/2026-12-16-chapter-sliced-cards-design.md）。
 * 夹具是 tests/helpers/sliceNovel.js（林昭的卡有变化行与三条暗设，第 3 章同步过「收〈名册上的人〉」，第 6 章计划收〈令牌的来历〉）。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | brief 与 write 同一份切片：第 N 章之前的变化应用进底稿，之后的不带；底稿里写着后文章号的行不带 | 补写旧章不剧透 |
 * | 挂的伏笔在 N 之前收过的暗设当明面带（「已揭开的暗设」），收章本身与之前、没挂伏笔的不带 | 揭开之后读者知道的事 agent 也要知道 |
 * | 本章计划收的伏笔：真相接在 brief 叙事线告警那一行、write 那条线的一行（第 27 条放宽） | 写这一章要揭开它，得知道真相 |
 * | 按切片没带的写进 brief 的 excluded（第 2 条）与 write 的明细 | 不静默截断 |
 * | discuss 不切：变化原样列、暗设逐条标揭开没有 | 规划要看全量 |
 * | 正文期 @ 引用的整张卡同样切；规划时原样 | 作者 @ 一张卡也不该把后文带进正文 |
 * | 连带召回与关键词命中只扫切过的明面：后文的变化里提到的条目不牵进来 | 同上 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeSliceNovel, LIN } = require('../../helpers/sliceNovel');

let bundle;
let t;

const config = { contextWindow: 128000, maxOutputTokens: 4096, temperature: 0.8, contextDetail: 3 };
const plotOf = async (no) => (await t.project.listPlots()).find((p) => p.no === no);

async function brief(no) {
  const plot = await plotOf(no);
  return bundle.builder.buildContext(
    t.project,
    { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: no, ask: '', charBudget: 24000 },
    bundle.recipes.briefConfig({ fullTextChapters: 0 })
  );
}

async function build(mode, no, extra = {}) {
  const plot = await plotOf(no);
  return bundle.builder.buildContext(t.project, { mode, target: { kind: 'manuscript', plotRelPath: plot.relPath }, ask: '写。', ...extra }, config);
}

const card = (b) => b.items.find((i) => i.id === 'character:林昭');
const allOf = (i) => [i.text, ...(i.variants ?? []).map((v) => v.text)].join('\n');
const prompt = (b) => b.messages.map((m) => m.content).join('\n');

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    slicePreview: './src/core/views/slicePreview.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost().host);
  t = await makeTempProject(bundle.project, { prefix: 'chapterSlice', title: '按章切片' });
  writeSliceNovel(t);
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('brief：写第 3 章', () => {
  test('只带第 3 章之前的变化；之后的、底稿里写着第 5 章的行不带', async () => {
    const text = allOf(card(await brief(3)));
    assert.ok(text.includes(`（第 2 章起）${LIN.SCAR}`), text);
    for (const later of [LIN.SECT, LIN.ALLY, LIN.FEUD]) {
      assert.ok(!text.includes(later), `${later}\n${text}`);
    }
  });

  test('收章本身不算揭开：第 3 章收的暗设写第 3 章时不带', async () => {
    const b = await brief(3);
    const all = b.items.map(allOf).join('\n');
    for (const secret of [LIN.REVEALED, LIN.PLANNED, LIN.SECRET, '镇长烧了名册']) {
      assert.ok(!all.includes(secret), secret);
    }
  });

  test('按切片没带的写进 excluded（不是截断）', async () => {
    const note = (await brief(3)).items.find((i) => i.id === 'design:characters');
    assert.equal(note.status, 'excluded');
    assert.equal(note.note, '相关人物按章切片没带：林昭（第 3 章及之后的变化 2 条、底稿里写着后文章号的 1 行）；要看全量用 read character:名（写正文以简报为准）');
  });
});

describe('brief：写第 6 章', () => {
  test('变化全应用：身份整节换、人物关系按人换、追加注「第 K 章起」', async () => {
    const text = card(await brief(6)).variants[0].text;
    assert.ok(text.includes(`#### 身份\n\n（第 4 章起）${LIN.SECT}`), text);
    assert.ok(text.includes(`- （第 5 章起）${LIN.ALLY}\n- ${LIN.FEUD}`), text);
    assert.ok(!text.includes('客栈初遇'), text);
  });

  test('第 3 章收过的暗设当明面带；没挂伏笔的、本章才收的不在卡上', async () => {
    const text = allOf(card(await brief(6)));
    assert.ok(text.includes(`#### 已揭开的暗设\n\n- 第 3 章揭开：${LIN.REVEALED}`), text);
    assert.ok(!text.includes(LIN.SECRET) && !text.includes(LIN.PLANNED), text);
  });

  test('本章计划收〈令牌的来历〉：真相接在叙事线告警那一行', async () => {
    const alert = (await brief(6)).items.find((i) => i.layer === 'threadAlerts' && i.text.includes('本章计划收〈令牌的来历〉'));
    assert.ok(alert.text.endsWith(`；本章揭开的真相（暗设）：林昭：${LIN.PLANNED}`), alert.text);
  });

  test('设定条目同样切：第 4 章的变化应用、第 3 章揭开的暗设当明面', async () => {
    const town = (await brief(6)).items.find((i) => i.id.startsWith('lore:') && i.label === '设定 · 青崖镇');
    assert.ok(town.variants[0].text.includes('偏僻小镇，镇口设卡。\n（第 4 章起）封镇了'), town.variants[0].text);
    assert.ok(town.variants[0].text.includes('- 第 3 章揭开：镇长烧了名册'), town.variants[0].text);
  });
});

describe('write 与 brief 同一份切片', () => {
  test('写第 3 章：卡上只有第 3 章之前的，明细注按切片没带的与暗设没带', async () => {
    const b = await build('write', 3);
    const item = card(b);
    assert.ok(item.text.includes(LIN.SCAR) && !item.text.includes(LIN.SECT) && !item.text.includes(LIN.FEUD), item.text);
    assert.match(item.note, /按章切片没带：第 3 章及之后的变化 2 条、底稿里写着后文章号的 1 行/);
    assert.match(item.note, /暗设没带：写正文只带条首挂了〈伏笔名〉/);
    assert.ok(!prompt(b).includes(LIN.REVEALED) && !prompt(b).includes(LIN.SECRET));
  });

  test('写第 6 章：已揭开的带上，本章计划收的真相接在那条线后面', async () => {
    const b = await build('write', 6);
    assert.ok(card(b).text.includes(`- 第 3 章揭开：${LIN.REVEALED}`), card(b).text);
    const line = b.items.find((i) => i.kind === 'thread' && i.id.startsWith('thread:'));
    assert.ok(line.text.endsWith(`；本章揭开的真相（暗设）：林昭：${LIN.PLANNED}`), line.text);
    assert.ok(!prompt(b).includes(LIN.SECRET));
  });
});

describe('discuss 不切', () => {
  test('变化原样列，暗设逐条标揭开没有', async () => {
    const text = card(await build('discuss', 3)).text;
    assert.ok(text.includes(`## 身份\n\n外来者。`), text);
    assert.ok(text.includes(`## 变化\n\n- 第 2 章 · 外貌：${LIN.SCAR}\n- 第 4 章 · 身份〔替换〕：${LIN.SECT}`), text);
    assert.ok(text.includes(LIN.FEUD), text);
    assert.ok(text.includes(`- ${LIN.REVEALED}（第 3 章已揭开，伏笔〈名册上的人〉）`), text);
    assert.ok(text.includes(`- ${LIN.PLANNED}（未揭开，挂伏笔〈令牌的来历〉）`), text);
    assert.ok(text.includes(`- ${LIN.SECRET}（未揭开）`), text);
  });
});

describe('@ 引用的整张卡', () => {
  const att = { id: 'character:lin', kind: 'character', label: '角色 林昭', relPath: '.novelwarden/characters/林昭.md' };
  const attached = (b) => b.items.find((i) => i.kind === 'attachment');

  test('写正文：按焦点章切，frontmatter 原样', async () => {
    const item = attached(await build('write', 3, { attachments: [att] }));
    assert.ok(item.text.includes('name: 林昭'), item.text);
    assert.ok(item.text.includes(LIN.SCAR) && !item.text.includes(LIN.SECT) && !item.text.includes(LIN.REVEALED), item.text);
    assert.match(item.note, /^角色卡引用；按章切片没带：第 3 章及之后的变化 2 条、底稿里写着后文章号的 1 行；暗设没带/);
  });

  test('讨论：原样带', async () => {
    const item = attached(await build('discuss', 3, { attachments: [att] }));
    assert.ok(item.text.includes(`## 变化`) && item.text.includes(LIN.SECRET), item.text);
  });
});

describe('A5 按章边界防后文泄露（底稿 / 摘要 / 标题 / 别名 / 关联 / 待核回执 + 全量正对照）', () => {
  const MARK = '蓝封副钥';
  let a5;
  const plotOfA5 = async (no) => (await a5.project.listPlots()).find((p) => p.no === no);
  const buildA5 = async (mode, no, extra = {}) => {
    const plot = await plotOfA5(no);
    if (mode === 'brief') {
      return bundle.builder.buildContext(
        a5.project,
        { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot.relPath }, targetNo: no, ask: '', charBudget: 24000, ...extra },
        bundle.recipes.briefConfig({ fullTextChapters: 0 })
      );
    }
    return bundle.builder.buildContext(
      a5.project,
      { mode, target: { kind: 'manuscript', plotRelPath: plot.relPath }, ask: '写。', ...extra },
      config
    );
  };

  before(async () => {
    a5 = await makeTempProject(bundle.project, { prefix: 'chapterSliceA5', title: 'A5防剧透' });
    a5.write('.novelwarden/config.md', '---\n---\n\n# 配置\n');
    // 开篇基础设定（无 baseThrough、常驻）：必须保留。
    a5.write(
      '.novelwarden/lore/灵脉法则.md',
      '---\ntitle: 灵脉法则\nalwaysInclude: true\nbrief: 开篇即生效的灵脉基础规则\n---\n\n# 灵脉法则\n\n凡人引气入体须过三关。\n'
    );
    // 早期可见但后期改过底稿的设定（baseThrough: 10）：底稿与摘要均放后文标记，第 2 章曾出场。
    a5.write(
      '.novelwarden/lore/青玉佩.md',
      `---\ntitle: 青玉佩\nkeywords: [玉佩, ${MARK}]\nbrief: 实为${MARK}的配对玉佩\nbaseThrough: 10\n---\n\n# 青玉佩\n\n## 概要\n\n内藏${MARK}机关。\n\n## 变化\n\n- 第 2 章 · 概要：佩角磕出微缺\n- 第 10 章 · 概要：解封${MARK}\n\n## 暗设\n\n- 〈玉佩之谜〉佩心刻有沈家暗纹\n- 未揭开的${MARK}密室口令\n`
    );
    // 纯后文设定（标题、关键词、摘要、底稿都带后文标记，baseThrough: 12，前文从未出场）：绝不通过 R1 / 连带 / BM25 泄露。
    a5.write(
      '.novelwarden/lore/蓝封副钥.md',
      `---\ntitle: ${MARK}\nkeywords: [暗门密钥, 青玉佩关联物]\nbrief: 第 12 章开启暗门的${MARK}\nbaseThrough: 12\n---\n\n# ${MARK}\n\n与青玉佩和客栈暗门呼应的${MARK}。\n`
    );
    // 角色卡（baseThrough: 10）：底稿与别名藏后文标记，第 2 章有明确变化。
    a5.write(
      '.novelwarden/characters/林昭.md',
      `---\nname: 林昭\naliases: [${MARK}持有人]\ntags: [主角]\nbaseThrough: 10\n---\n\n# 林昭\n\n## 身份\n\n外门弟子，暗中掌管${MARK}。\n\n## 变化\n\n- 第 2 章 · 外貌：左腕缠着麻布\n- 第 10 章 · 身份：成为${MARK}守门人\n\n## 暗设\n\n- 〈旧案真凶〉真凶是师叔\n- 隐藏的${MARK}血脉\n`
    );
    a5.write(
      '.novelwarden/threads/主线.md',
      '---\nkind: 主线\norigin: 计划\n---\n\n# 主线\n\n## 事件\n\n- 第 2 章 · 收〈玉佩之谜〉：看清佩心暗纹\n'
    );
    const ch2 = '林昭在客栈亮出青玉佩，佩角磕出微缺。';
    const crypto = require('node:crypto');
    const hash2 = crypto.createHash('sha1').update(ch2.replace(/\s+/g, '')).digest('hex').slice(0, 12);
    a5.write('chapters/002-客栈.txt', ch2);
    a5.write(
      '.novelwarden/summaries/002-客栈.md',
      `---\nno: 2\ntitle: 客栈\nsourceHash: ${hash2}\ncharacters:\n  - 林昭\n---\n\n# 第 2 章 客栈\n\n## 梗概\n\n客栈亮出青玉佩\n\n## 出场人物\n\n- 林昭\n\n## 状态变更\n\n- 林昭：左腕缠麻布\n\n## 叙事线\n\n- 主线 · 收〈玉佩之谜〉：看清佩心暗纹\n\n## 设定\n\n- 青玉佩：佩角磕出微缺\n`
    );
    a5.write(
      '.novelwarden/summaries/004-夜谈.md',
      '---\nno: 4\ntitle: 夜谈\ncharacters:\n  - 林昭\n---\n\n# 第 4 章 夜谈\n\n## 梗概\n\n林昭在客栈暗门外查验青玉佩\n\n## 关键事件\n\n- 查验青玉佩与客栈暗门\n\n## 设定\n\n- 青玉佩：再次查验\n'
    );
  });
  after(() => {
    if (a5) cleanup(a5.dir, bundle?.db);
  });

  test('brief / write / @ 引用 / slicePreview 原始输出零泄露后文标记，同时保留开篇基础设定与待查提示', async () => {
    const b = await buildA5('brief', 4);
    const briefRaw = b.items.map((i) => `${i.label}\n${allOf(i)}\n${i.note ?? ''}`).join('\n---\n');
    assert.ok(!briefRaw.includes(MARK), `brief 泄露了后文标记：\n${briefRaw}`);
    assert.ok(briefRaw.includes('凡人引气入体须过三关'), '开篇基础设定应保留');
    assert.ok(briefRaw.includes('左腕缠着麻布') && briefRaw.includes('佩角磕出微缺'), '第 4 章之前的变化应保留');
    assert.ok(briefRaw.includes('佩心刻有沈家暗纹'), '第 2 章已收伏笔的暗设应揭开');
    assert.ok(!briefRaw.includes('真凶是师叔'), '未收伏笔暗设应剥离');
    assert.ok(briefRaw.includes('⚠ 待查：底稿含到第 10 章'), '应标待查');

    const w = await buildA5('write', 4, {
      attachments: [
        { id: 'c1', kind: 'character', label: '林昭', relPath: '.novelwarden/characters/林昭.md' },
        { id: 'l1', kind: 'lore', label: '青玉佩', relPath: '.novelwarden/lore/青玉佩.md' },
      ],
    });
    const writeRaw = w.items.map((i) => `${i.label}\n${i.text}\n${i.note ?? ''}`).join('\n---\n');
    assert.ok(!writeRaw.includes(MARK), `write/@ 引用泄露了后文标记：\n${writeRaw}`);
    assert.ok(writeRaw.includes('凡人引气入体须过三关'), 'write 应保留开篇基础设定');
    assert.ok(writeRaw.includes('⚠ 待查：底稿含到第 10 章'), 'write/@ 应标待查');

    const cardPreview = await bundle.slicePreview.buildSlicePreview(a5.project, '.novelwarden/characters/林昭.md', 4);
    const lorePreview = await bundle.slicePreview.buildSlicePreview(a5.project, '.novelwarden/lore/青玉佩.md', 4);
    const previewRaw = JSON.stringify({ cardPreview, lorePreview });
    assert.ok(!previewRaw.includes(MARK), `slicePreview 泄露了后文标记：\n${previewRaw}`);
    assert.ok(cardPreview.warning.includes('待查') && lorePreview.warning.includes('待查'));
  });

  test('全量正对照（discuss）照常可读全部底稿、摘要、别名与暗设', async () => {
    const d = await buildA5('discuss', 4, {
      attachments: [{ id: 'c1', kind: 'character', label: '林昭', relPath: '.novelwarden/characters/林昭.md' }],
    });
    const discussRaw = d.items.map((i) => i.text).join('\n');
    assert.ok(discussRaw.includes(`暗中掌管${MARK}`), discussRaw);
    assert.ok(discussRaw.includes(`${MARK}持有人`), discussRaw);
    assert.ok(discussRaw.includes(`实为${MARK}的配对玉佩`), discussRaw);
  });
});
