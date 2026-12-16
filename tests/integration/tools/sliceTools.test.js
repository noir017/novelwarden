/**
 * 按章切片（model/slice.ts）在 novel 工具上的样子。夹具是 tests/helpers/sliceNovel.js。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | brief 的「省略」写明按切片没带的（不是截断）；本章计划收的伏笔附真相 | 第 2 条；第 27 条放宽 |
 * | check 全书：「变化」里认不出的行、暗设挂了叙事线里没有的伏笔、底稿里写着章号的行 | 写了白写、永远揭不开的要让 agent 知道 |
 * | write #变化：认不出的行拒写并给写法，认出的回执列出；这一节写章号不提示「挪到细纲」 | 第 1 条之外的当场把关（设计稿 4.4） |
 * | baseThrough 可写（正整数），认不出拒写 | 作者与 agent 自己清理了底稿可以改 |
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
let ctx;

const tool = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const run = (name, args) => tool(name).run(ctx, args);
const CARD = '.novelwarden/characters/林昭.md';

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'sliceTools', title: '按章切片' });
  writeSliceNovel(t);
  ctx = {
    project: t.project,
    workspace: new bundle.ws.Workspace(t.project),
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

describe('brief', () => {
  test('第 3 章：「省略」写明按切片没带的，正文里没有后文的事', async () => {
    const r = await run('brief', { chapter: 3, includePrevChapter: false });
    assert.equal(r.error, undefined, r.error);
    const omitted = r.text.slice(r.text.indexOf('## 省略'));
    assert.ok(omitted.includes('- 相关人物按章切片没带：林昭（第 3 章及之后的变化 2 条、底稿里写着后文章号的 1 行）'), omitted);
    for (const later of [LIN.SECT, LIN.FEUD, LIN.REVEALED]) {
      assert.ok(!r.text.includes(later), later);
    }
  });

  test('第 6 章：已揭开的暗设在卡上，本章计划收的真相附在叙事线告警', async () => {
    const r = await run('brief', { chapter: 6, includePrevChapter: false });
    assert.ok(r.text.includes(`- 第 3 章揭开：${LIN.REVEALED}`), r.text);
    assert.ok(r.text.includes(`本章揭开的真相（暗设）：林昭：${LIN.PLANNED}`), r.text);
    assert.ok(!r.text.includes(LIN.SECRET), r.text);
  });
});

describe('check 全书：切片一组', () => {
  test('认不出的变化行、挂了找不到的伏笔、底稿里写着章号的行', async () => {
    const r = await run('check', {});
    assert.ok(r.text.includes('- lore:后山#变化 第 1 行：「- 后来封山了」'), r.text);
    assert.ok(r.text.includes('- lore:后山：暗设挂的〈不存在的伏笔〉叙事线里没有这条伏笔'), r.text);
    assert.ok(r.text.includes(`- character:林昭（1 行）：「人物关系」- ${LIN.FEUD}`), r.text);
    // 挂在叙事线里有的伏笔上的不报。
    assert.ok(!r.text.includes('〈名册上的人〉叙事线里没有'), r.text);
  });
});

describe('write：「变化」一节与 baseThrough', () => {
  test('认不出的行拒写并给写法，不落盘', async () => {
    const before = t.read(CARD);
    const r = await run('write', { target: 'character:林昭#变化', content: '- 后来当了宗主', mode: 'append' });
    assert.match(r.error ?? '', /「变化」第 4 行认不出：「后来当了宗主」。一行一条写成「- 第 K 章 · 节名：内容」/);
    assert.equal(t.read(CARD), before);
  });

  test('认出的照收，回执列出；这一节写章号不提示挪到细纲', async () => {
    const r = await run('write', { target: 'character:林昭#变化', content: '- 第 7 章 · 身份〔替换〕：青云宗长老', mode: 'append' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('认出 1 条变化：第 7 章 · 身份（替换）'), r.text);
    assert.ok(!r.text.includes('这类章号'), r.text);
    assert.ok(t.read(CARD).includes('- 第 7 章 · 身份〔替换〕：青云宗长老'), t.read(CARD));
  });

  test('底稿里写章号照旧提示：长期的改变挪进「变化」', async () => {
    const r = await run('write', { target: 'character:林昭#外貌', content: '第 8 章起瞎了一只眼。', mode: 'append' });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.text, /长期的改变写进本卡「变化」一节/);
  });

  test('baseThrough：正整数照写，认不出拒写', async () => {
    const ok = await run('write', { target: 'character:林昭#baseThrough', content: '4' });
    assert.equal(ok.error, undefined, ok.error);
    assert.match(t.read(CARD), /\nbaseThrough: 4\n/);
    const bad = await run('write', { target: 'character:林昭#baseThrough', content: '第四章' });
    assert.match(bad.error ?? '', /baseThrough 只写正整数/);
  });

  test('写了 baseThrough：写第 4 章及之前时 brief 提醒底稿', async () => {
    t.project.invalidate();
    const r = await run('brief', { chapter: 4, includePrevChapter: false });
    assert.ok(r.text.includes('⚠ 底稿含到第 4 章，可能写着第 4 章及之后的事，别照搬'), r.text);
    const later = await run('brief', { chapter: 5, includePrevChapter: false });
    assert.ok(!later.text.includes('底稿含到'), later.text);
  });
});
