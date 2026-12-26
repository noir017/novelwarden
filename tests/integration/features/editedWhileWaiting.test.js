/**
 * 等模型（或开着对比）的那几十秒里，作者在别处存过同一份文件：照旧版写出来的新版不许悄悄盖掉它（第 3 条）。
 * 假模型作答之前先往盘上写一笔，就是「作者这时候存了一次」；直接写文件、不经网关，工程的缓存也不知道。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 同步：计划区、梗概、状态变更、设定这期间改过的照盘上的留，没改的照正文更新 | 模型照的是改之前那一版，抄回来的旧梗概会盖掉新的 |
 * | 全文大纲：追加的一段接在此刻盘上的后面 | 同上 |
 * | 认叙事线：这期间写进这一章「叙事线」一节的行照留，新加的计划没认出来的标〔未发生〕 | 那一节整节重写，照调用之前读的那份写就没了 |
 * | 文风指南（从正文提取、从参考书学）：变过就转成对比；本来没有、这期间冒出来的也是 | 作者点「覆盖」时说的不是这几个字；没问过覆盖的更不能盖 |
 * | 角色卡、设定选了「直接采纳」：变过就不直接写，转成对比，左边是此刻盘上的 | 作者点「直接采纳」时说的不是这几个字 |
 * | 批量更新角色卡：排到这张卡之前改的，模型看得到、直接写也不丢 | 计划是确认框之前排的，轮到它可能已是几分钟之后 |
 * | 对比开着的时候又改过：拿最新的再比一次 | 他点「采纳」时看的不是现在这一份 |
 * | 这期间卡被删掉、改了名：不在老位置上再建一张 | 删掉的又冒出来，改名的变成两张 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const CH = (no) => `chapters/00${no}-第${no}章.md`;
const PLOT = (no) => `.novelwarden/summaries/00${no}-第${no}章.md`;
const GLOBAL = '.novelwarden/summaries/global.md';
const LIN = '.novelwarden/characters/林昭.md';
const SHEN = '.novelwarden/characters/沈氏.md';
const INN = '.novelwarden/lore/停舟客栈.md';

let bundle;
let h;
let fake;
let t;
let project;
/** 假模型：先做 `during`（作者这时候存了一次），再答 `answer`。 */
let during = () => {};
let answer = () => '';

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    registry: './src/core/llm/registry.ts',
    pool: './src/core/llm/pool.ts',
    summarize: './src/core/features/summarize.ts',
    characterCard: './src/core/features/characterCard.ts',
    characters: './src/core/features/characters.ts',
    lore: './src/core/features/lore.ts',
    threads: './src/core/features/threads.ts',
    style: './src/core/features/style.ts',
    reference: './src/core/features/reference.ts',
    db: './src/core/runtime/db.ts',
    fs: './src/core/model/fs.ts',
  });
  h = makeFakeHost({ supportsVscodeLm: true, settings: makeSettings({ contextWindow: 100000 }) });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => {
      during(messages);
      return answer(messages);
    },
  });
  t = await makeTempProject(bundle.project, { prefix: 'edited-waiting', title: '等模型时改过' });
  project = t.project;
  t.write(CH(1), '# 第1章\n\n林昭住进停舟客栈，沈氏在柜台后看着他。\n');
  t.write(CH(2), '# 第2章\n\n林昭离开停舟客栈，沈氏追了出去。\n');
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

beforeEach(async () => {
  during = () => {};
  h.expect();
  h.setReviewVerdict('apply');
  fake.reset();
  project.invalidate();
  for (const ch of await project.listChapters()) {
    t.write(
      PLOT(ch.order),
      `---\nsourceHash: ${ch.contentHash}\ncast: [林昭, 沈氏]\n---\n\n## 梗概\n\n旧梗概。\n\n## 关键事件\n\n- 旧事件\n\n## 状态变更\n\n- 林昭：旧处境\n\n## 设定\n\n- 停舟客栈〔地域〕：镇上唯一的客栈\n`
    );
  }
  project.invalidate();
});

/** 在盘上这份文件里换一段字（作者在编辑器里改了、存了）。 */
const edit = (rel, from, to) => {
  const text = t.read(rel);
  assert.ok(text.includes(from), `${rel} 里没有「${from}」：\n${text}`);
  t.write(rel, text.replace(from, to));
};

describe('同步一章', () => {
  const summary = (over = {}) =>
    JSON.stringify({
      梗概: '旧梗概。',
      出场人物: [{ name: '林昭', aliases: [] }],
      时间地点: '停舟客栈。',
      关键事件: ['模型写的事件'],
      状态变更: '- 林昭：模型写的处境',
      连续性事实: ['沈氏在柜台后看着他'],
      设定: [{ name: '停舟客栈', category: '地域', note: '林昭住进停舟客栈' }],
      ...over,
    });
  const sync = async () => {
    const [chapter] = await project.listChapters();
    await bundle.summarize.summarizeChapter(project, chapter);
    return { chapter, plot: await project.readPlot(PLOT(1)) };
  };

  test('等的时候改过的小节照盘上的留，没改的照正文更新，照样算已同步', async () => {
    answer = () => summary();
    during = () => {
      edit(PLOT(1), '旧梗概。', '作者新写的梗概。');
      edit(PLOT(1), '- 旧事件', '- 作者新排的事件');
      edit(PLOT(1), '- 林昭：旧处境', '- 林昭：作者新写的处境');
      edit(PLOT(1), '镇上唯一的客栈', '作者新写的说明');
    };
    const { chapter, plot } = await sync();
    assert.equal(plot.sections.梗概, '作者新写的梗概。');
    assert.equal(plot.sections.关键事件, '- 作者新排的事件');
    assert.equal(plot.sections.状态变更, '- 林昭：作者新写的处境');
    assert.equal(plot.lore[0].note, '作者新写的说明');
    assert.equal(plot.sections.时间地点, '停舟客栈。');
    assert.match(plot.sections.连续性事实, /沈氏在柜台后看着他/);
    assert.equal(plot.sourceHash, chapter.contentHash);
  });

  test('原来没有细纲、等的时候作者排了一份：同样留着', async () => {
    t.remove(PLOT(1));
    project.invalidate();
    answer = () => summary({ 梗概: '模型写的梗概。' });
    during = () => t.write(PLOT(1), '## 梗概\n\n作者刚排的梗概。\n\n## 看点\n\n- 作者刚排的看点\n');
    const { plot } = await sync();
    assert.equal(plot.sections.梗概, '作者刚排的梗概。');
    assert.equal(plot.sections.看点, '- 作者刚排的看点');
    assert.equal(plot.sections.状态变更, '- 林昭：模型写的处境');
  });

  test('没人改过：照旧由正文更新', async () => {
    answer = () => summary({ 梗概: '林昭住店，被沈氏认了出来。' });
    const { plot } = await sync();
    assert.equal(plot.sections.梗概, '林昭住店，被沈氏认了出来。');
    assert.equal(plot.sections.状态变更, '- 林昭：模型写的处境');
  });
});

test('更新全文大纲：等的时候作者改了前面的段，新的一段接在改过的后面', async () => {
  t.write(GLOBAL, '---\nthrough: 1\n---\n\n# 全文大纲\n\n## 第 1 章\n\n林昭进镇。\n');
  answer = () => '林昭离开青崖镇。';
  during = () => edit(GLOBAL, '林昭进镇。', '林昭进镇，作者补了一句。');
  await bundle.summarize.updateGlobalSummary(project, await bundle.pool.createModelPool({ task: 'globalSummaryStage' }));
  const text = t.read(GLOBAL);
  assert.ok(text.includes('作者补了一句') && text.includes('## 第 2 章\n\n林昭离开青崖镇。'), text);
});

test('认叙事线：等的时候作者在这一节里加了行，照留', async () => {
  const [chapter] = await project.listChapters();
  t.write(PLOT(1), `${t.read(PLOT(1))}\n## 叙事线\n\n- 作者原来的备注\n`);
  project.invalidate();
  answer = () => JSON.stringify({ events: [], newThreads: [], newForeshadowing: [] });
  during = () => edit(PLOT(1), '- 作者原来的备注', '- 作者原来的备注\n- 作者刚加的备注');
  const pool = await bundle.pool.createModelPool({ task: 'plotSummary' });
  const before = bundle.threads.threadsBeforeOf(await project.readPlot(PLOT(1)));
  await bundle.threads.recordThreads(project, chapter, { run: (what, fn) => pool.run(what, fn), budget: pool.primaryBudget, before });
  const text = t.read(PLOT(1));
  assert.ok(text.includes('- 作者原来的备注') && text.includes('- 作者刚加的备注'), text);
});

describe('文风指南', () => {
  const STYLE = '.novelwarden/style.md';
  const HEADS = ['叙事视角', '句式节奏', '遣词特征', '对白风格', '描写偏好', '修辞习惯', '禁用清单'];
  const full = HEADS.map((x) => `## ${x}\n\n模型写的。`).join('\n\n');
  const OLD = '# 文风指南\n\n## 叙事视角\n\n旧的。\n';
  const MINE = '# 文风指南\n\n## 叙事视角\n\n作者刚写的。\n';
  const ways = {
    从正文提取: (button) => (h.expect('1', button), bundle.style.extractStyle(project)),
    从参考书学: (button) => {
      t.write('参考/书.txt', '第1章 雨夜\n门开了，雨还在下。\n第2章 天亮\n他走出客栈，没有回头。\n');
      h.expect('参考/书.txt', button === '覆盖' ? '覆盖 style.md 并开始' : '开始学');
      return bundle.reference.learnFromReference(project);
    },
  };
  beforeEach(() => {
    answer = () => full;
    t.remove(STYLE);
  });

  for (const [name, run] of Object.entries(ways)) {
    test(`${name}：没人改过，照作者点的直接写`, async () => {
      t.write(STYLE, OLD);
      await run('覆盖');
      assert.equal(h.reviewed.length, 0);
      assert.match(t.read(STYLE), /模型写的/);
    });

    test(`${name}：等的时候改过，转成对比，放弃就一个字不动`, async () => {
      t.write(STYLE, OLD);
      during = () => t.write(STYLE, MINE);
      h.setReviewVerdict('discard');
      await run('覆盖');
      assert.equal(h.reviewed[0]?.current, MINE);
      assert.equal(t.read(STYLE), MINE);
    });

    test(`${name}：本来没有、等的时候作者写了一份，也先对比`, async () => {
      during = () => t.write(STYLE, MINE);
      h.setReviewVerdict('discard');
      await run(name === '从正文提取' ? '开始提取' : '开始');
      assert.equal(t.read(STYLE), MINE);
    });
  }
});

describe('更新角色卡', () => {
  const card = (identity) => JSON.stringify({ aliases: [], tags: [], 身份: identity, 性格: '寡言' });
  const nameOf = (messages) => /要归纳的角色：(\S+?)(?:（|\n)/.exec(messages[1].content)[1];
  const all = () => bundle.characterCard.updateAllCharacterCards(project, 'full');
  const read = async (rel) => {
    project.invalidate();
    return (await project.listCharacters()).find((c) => c.relPath === rel);
  };

  beforeEach(() => {
    t.write(LIN, '---\naliases: [阿昭]\n---\n\n## 身份\n\n旧身份\n');
    t.write(SHEN, '---\naliases: [沈掌柜]\n---\n\n## 身份\n\n旧身份\n');
    answer = (messages) => card(`${nameOf(messages)}的新身份`);
  });

  test('全部直接采纳：没人改过的直接写，等的时候改过的转成对比；放弃就一个字不动', async () => {
    during = (messages) => {
      if (nameOf(messages) === '林昭') edit(LIN, '旧身份', '作者刚改的身份');
    };
    h.expect('全部直接采纳并开始');
    h.setReviewVerdict('discard');
    await all();
    assert.deepEqual(h.reviewed.map((r) => r.relPath), [LIN]);
    assert.ok(h.reviewed[0].current.includes('作者刚改的身份'), h.reviewed[0].current);
    assert.ok(h.toasts.some((x) => x.includes('林昭') && x.includes('改过')), h.toasts.join('\n'));
    assert.equal((await read(LIN)).sections.身份, '作者刚改的身份');
    assert.equal((await read(SHEN)).sections.身份, '沈氏的新身份');
  });

  test('排到它之前改的：模型看得到，直接写也不丢作者加的别名', async () => {
    let first;
    during = (messages) => {
      if (first) return;
      first = nameOf(messages);
      edit(first === '林昭' ? SHEN : LIN, 'aliases: [', 'aliases: [沈三娘, ');
    };
    h.expect('全部直接采纳并开始');
    await all();
    const later = first === '林昭' ? SHEN : LIN;
    assert.equal(h.reviewed.length, 0);
    assert.ok(fake.calls[1][1].content.includes('沈三娘'), fake.calls[1][1].content);
    assert.ok((await read(later)).aliases.includes('沈三娘'), t.read(later));
  });

  test('对比开着的时候又改过：点了采纳也不盖，拿最新的再比一次', async () => {
    h.expect('全部直接采纳并开始');
    during = (messages) => {
      if (nameOf(messages) === '林昭') edit(LIN, '旧身份', '第一次改');
    };
    h.setReviewVerdict(() => {
      if (h.reviewed.length > 1) return 'discard';
      edit(LIN, '第一次改', '第二次改');
      return 'apply';
    });
    await all();
    assert.equal(h.reviewed.length, 2);
    assert.ok(h.reviewed[1].current.includes('第二次改'), h.reviewed[1].current);
    assert.equal((await read(LIN)).sections.身份, '第二次改');
  });

  test('等的时候卡被删了：不在老位置上再建一张，别的卡照常', async () => {
    during = (messages) => {
      if (nameOf(messages) === '林昭') t.remove(LIN);
    };
    h.expect('全部直接采纳并开始');
    await all();
    assert.equal(t.has(LIN), false);
    assert.equal((await read(SHEN)).sections.身份, '沈氏的新身份');
  });
});

test('提取角色：对比开着的时候卡又被改过，点了采纳也不盖', async () => {
  t.write(LIN, '## 身份\n\n旧身份\n');
  t.remove(SHEN);
  answer = () => JSON.stringify([{ name: '林昭', aliases: [], tags: [], 身份: '模型写的身份' }]);
  h.expect('1', '开始提取', '逐个对比');
  h.setReviewVerdict(() => {
    if (h.reviewed.length > 1) return 'discard';
    edit(LIN, '旧身份', '作者刚改的身份');
    return 'apply';
  });
  await bundle.characters.extractCharacters(project);
  assert.equal(h.reviewed.length, 2, h.confirms.map((c) => `${c.message}｜${c.actions}`).join('\n'));
  assert.ok(t.read(LIN).includes('作者刚改的身份'), t.read(LIN));
});

describe('整合设定', () => {
  const BODY = '## 概要\n\n镇上唯一的客栈。';
  beforeEach(() => {
    t.write(INN, `---\nbrief: 旧的一句话\nupdatedThrough: 0\nbodyHash: ${bundle.fs.hash(BODY)}\n---\n\n${BODY}\n`);
    answer = () => JSON.stringify({ brief: '模型写的一句话', keywords: [], body: '## 概要\n\n模型写的概要。' });
    h.expect('机器写的直接采纳并开始');
  });

  test('没人改过：照作者选的直接采纳', async () => {
    await bundle.lore.integrateLore(project, [INN]);
    assert.equal(h.reviewed.length, 0);
    assert.ok(t.read(INN).includes('模型写的概要'), t.read(INN));
  });

  // 只改 frontmatter：正文指纹还对得上，光看「是不是机器写的」认不出来。
  test('等的时候改了一句话：转成对比，放弃就一个字不动', async () => {
    during = () => edit(INN, '旧的一句话', '作者刚写的一句话');
    h.setReviewVerdict('discard');
    await bundle.lore.integrateLore(project, [INN]);
    assert.equal(h.reviewed.length, 1);
    assert.ok(h.reviewed[0].current.includes('作者刚写的一句话'));
    assert.ok(t.read(INN).includes('作者刚写的一句话') && !t.read(INN).includes('模型写的'), t.read(INN));
  });
});
