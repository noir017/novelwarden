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
