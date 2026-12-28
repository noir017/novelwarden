/**
 * agent 写角色卡、设定条目、全文大纲之后的水位（设计稿 6.5）：记成**写入时从第 1 章起连续同步到的最后一章**
 * （与工程页「更新角色卡 / 整合设定」的起点同一个口径，`integrationWatermark`），只升不降。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 第 1、2 章同步过、第 3 章是空文件：记 2 | 空章不挡，没同步的章之后不算 |
 * | 一章都没同步：不写水位 | 0 不是信息 |
 * | 原来记得更大：不降 | 工程页整合到哪是它自己的账 |
 * | 全文大纲记进 manifest 的 globalSummaryThrough，frontmatter 的 through 跟着 | impact 按 manifest 算全文大纲覆盖到第几章 |
 * | agent 写 global 之后 catalog 总览与 impact 显示同一个新水位 | 两处都读 manifest，写完不该一处新一处旧 |
 * | edit 改角色卡、设定条目、全文大纲不推进水位（原值不变，无该字段时不新增），回执不提水位 | 局部改字不等于整理了中间章节，少记只会让增量更新多看几章，多记会漏章 |
 * | agent 写的设定正文算作者的（bodyHash 对不上），工程页整合不覆盖 | 设计稿 6.6 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let ctx;
let ws;

const tool = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const ok = async (name, args) => {
  const r = await tool(name).run(ctx, args);
  assert.equal(r.error, undefined, `${JSON.stringify(args)}｜${r.error}`);
  return r;
};
const fm = (rel) => bundle.md.parseMarkdown(t.read(rel)).frontmatter;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    md: './src/core/model/markdown.ts',
    loreMaterial: './src/core/views/loreMaterial.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'writewater', title: '青云剑录' });
  project = t.project;
  ws = new bundle.ws.Workspace(project);
  await ws.createChapter(1, '入镇', '林默走进青崖镇。');
  await ws.createChapter(2, '渡江', '林默和阿青渡江。');
  await ws.createChapter(3, '空着', '');
  ctx = {
    project,
    workspace: ws,
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
    onDelta: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

describe('一章都没同步', () => {
  test('写角色卡不记水位', async () => {
    const r = await ok('write', { target: 'character:路人', content: '## 身份\n\n过路的。\n' });
    assert.equal(fm('.novelwarden/characters/路人.md').updatedThrough, undefined);
    assert.ok(!r.text.includes('水位'), r.text);
  });
});

describe('第 1、2 章同步过，第 3 章是空文件', () => {
  before(async () => {
    for (const no of [1, 2]) {
      const chapter = (await project.listChapters()).find((c) => c.order === no);
      await ws.finalizePlot(chapter, { ...bundle.plotFile.emptyPlotSections(), 梗概: `第 ${no} 章`, 出场人物: '林默' }, [
        { name: '林默', aliases: [] },
      ]);
    }
  });

  test('前提：连续同步到第 2 章', async () => {
    assert.equal(await bundle.loreMaterial.integrationWatermark(project), 2);
  });

  test('新建角色卡：updatedThrough 记 2，回执说一句', async () => {
    const r = await ok('write', { target: 'character:林默#身份', content: '青崖镇的少年。' });
    assert.equal(fm('.novelwarden/characters/林默.md').updatedThrough, '2');
    assert.ok(r.text.includes('角色卡的水位记到第 2 章'), r.text);
  });

  test('原来记得更大：不降，也不提', async () => {
    t.write('.novelwarden/characters/阿青.md', '---\nname: 阿青\nupdatedThrough: 5\n---\n\n# 阿青\n\n## 身份\n\n渔家女。\n');
    project.invalidate();
    const r = await ok('write', { target: 'character:阿青#身份', content: '渔家女，会水。', mode: 'overwrite' });
    assert.equal(fm('.novelwarden/characters/阿青.md').updatedThrough, '5');
    assert.ok(!r.text.includes('水位'), r.text);
  });

  test('设定条目同样记；agent 写的正文算作者的（工程页整合不覆盖）', async () => {
    await ok('write', { target: 'lore:黑雾', content: '## 概要\n\n会吞人的雾。\n' });
    const entry = (await project.listLore()).find((e) => e.slug === '黑雾');
    assert.equal(entry.updatedThrough, 2);
    assert.equal(bundle.loreMaterial.loreOwnedByMachine(entry), false);
  });

  test('edit 改角色卡不推进水位（原有 1 保持 1，无字段不新增），回执不提水位', async () => {
    t.write('.novelwarden/characters/周叔.md', '---\nname: 周叔\nupdatedThrough: 1\n---\n\n# 周叔\n\n## 身份\n\n船夫。\n');
    t.write('.novelwarden/characters/陈伯.md', '---\nname: 陈伯\n---\n\n# 陈伯\n\n## 身份\n\n茶摊老板。\n');
    project.invalidate();
    const r1 = await ok('edit', { target: 'character:周叔', old: '船夫。', new: '老船夫。' });
    assert.equal(fm('.novelwarden/characters/周叔.md').updatedThrough, '1');
    assert.ok(!r1.text.includes('水位'), r1.text);
    const r2 = await ok('edit', { target: 'character:陈伯', old: '茶摊老板。', new: '老茶摊老板。' });
    assert.equal(fm('.novelwarden/characters/陈伯.md').updatedThrough, undefined);
    assert.ok(!r2.text.includes('水位'), r2.text);
  });

  test('edit 改设定条目不推进水位（原有 1 保持 1，无字段不新增），回执不提水位', async () => {
    t.write('.novelwarden/lore/青崖镇.md', '---\ntitle: 青崖镇\nupdatedThrough: 1\n---\n\n# 青崖镇\n\n## 概要\n\n江边小镇。\n');
    t.write('.novelwarden/lore/断桥.md', '---\ntitle: 断桥\n---\n\n# 断桥\n\n## 概要\n\n镇外石桥。\n');
    project.invalidate();
    const r1 = await ok('edit', { target: 'lore:青崖镇', old: '江边小镇。', new: '江边老镇。' });
    assert.equal(fm('.novelwarden/lore/青崖镇.md').updatedThrough, '1');
    assert.ok(!r1.text.includes('水位'), r1.text);
    const r2 = await ok('edit', { target: 'lore:断桥', old: '镇外石桥。', new: '镇外残桥。' });
    assert.equal(fm('.novelwarden/lore/断桥.md').updatedThrough, undefined);
    assert.ok(!r2.text.includes('水位'), r2.text);
  });

  // 先钉住「写之前两处都没有水位」，下面那条才证明新水位是这次写进去的。
  const globalSeen = async () => {
    const catalog = (await ok('catalog', {})).text;
    const impact = (await ok('impact', { target: 'chapter:1' })).text;
    return {
      catalog: /global 全文大纲：已写（上次记到第 (\d+) 章）/.exec(catalog)?.[1],
      impact: /global：覆盖到第 (\d+) 章/.exec(impact)?.[1],
    };
  };

  test('写 global 之前：catalog 与 impact 都没有全文大纲水位', async () => {
    assert.equal((await project.readManifest()).globalSummaryThrough ?? 0, 0);
    assert.deepEqual(await globalSeen(), { catalog: undefined, impact: undefined });
  });

  test('edit 改全文大纲不推进水位（无字段不新增，原有 1 保持 1），回执不提水位', async () => {
    const rel = project.relPath(project.globalSummaryPath);
    t.write(rel, '# 全文大纲\n\n## 主线进展\n\n林默初入青崖镇。\n');
    project.invalidate();
    const r1 = await ok('edit', { target: 'global', old: '林默初入青崖镇。', new: '林默夜入青崖镇。' });
    assert.equal((await project.readManifest()).globalSummaryThrough ?? 0, 0);
    assert.equal(fm(rel).through, undefined);
    assert.ok(!r1.text.includes('水位'), r1.text);

    await ws.raiseGlobalSummaryThrough(1);
    t.write(rel, '---\nthrough: 1\n---\n\n# 全文大纲\n\n## 主线进展\n\n林默夜入青崖镇。\n');
    project.invalidate();
    const r2 = await ok('edit', { target: 'global', old: '林默夜入青崖镇。', new: '林默雨夜入青崖镇。' });
    assert.equal((await project.readManifest()).globalSummaryThrough, 1);
    assert.equal(fm(rel).through, '1');
    assert.ok(!r2.text.includes('水位'), r2.text);
  });

  test('全文大纲：manifest 的 globalSummaryThrough 与 frontmatter 的 through 都记 2', async () => {
    const r = await ok('write', { target: 'global', content: '## 主线进展\n\n林默到了青崖镇，渡了江。\n', mode: 'overwrite' });
    assert.equal((await project.readManifest()).globalSummaryThrough, 2);
    assert.equal(fm(project.relPath(project.globalSummaryPath)).through, '2');
    assert.ok(r.text.includes('全文大纲的水位记到第 2 章'), r.text);
  });

  test('写 global 之后：catalog 总览与 impact 显示同一个新水位', async () => {
    assert.deepEqual(await globalSeen(), { catalog: '2', impact: '2' });
  });

  test('全文大纲追加：只记 manifest（追加改不了 frontmatter），已经是 2 就不再提', async () => {
    const r = await ok('write', { target: 'global', content: '补一句。', mode: 'append' });
    assert.equal((await project.readManifest()).globalSummaryThrough, 2);
    assert.ok(!r.text.includes('水位'), r.text);
  });

  // 水位只是整理从哪接着读（impact 判滞后）；剧透提醒按章切片看底稿的 baseThrough（model/slice.ts），agent 写卡不记它。
  test('之后 brief(chapter=2) 不按水位出剧透提醒（底稿提醒看 baseThrough）', async () => {
    const r = await ok('brief', { chapter: 2 });
    assert.ok(!r.text.includes('角色卡已读到') && !r.text.includes('底稿含到'), r.text);
  });

  test('之后 impact 第 1 章列出档案滞后：这张卡读到了第 2 章', async () => {
    const r = await ok('impact', { target: 'chapter:1' });
    assert.ok(r.text.includes('character:林默：已读到第 2 章'), r.text);
  });
});
