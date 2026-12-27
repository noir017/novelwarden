/**
 * 章节候选稿的工具（tools/novel/candidate.ts、candidateTarget.ts，规则在 features/candidate.ts）。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 建 → 改 → 比 → 查 → 读 → 写回，全程正式章节只在 apply 那一步变 | 主流程 |
 * | 改一处，其余字节（BOM、CRLF、首尾空白）不变，写回之后也一样 | 逐字保真 |
 * | 盲写稿的读、交稿、改、体检里没有原稿的一个字 | 写手看见旧稿就不是盲写了 |
 * | 一批 `edits` 只生成一版，一项不对版本号不动；read 的 `plain` / `targets` 与书里的对象同一个样子 | 返修不留半截，几份稿一次取齐 |
 * | 匿名分享抹掉章标题、行号不变；撤销、放弃、别的书各管各的 | 盲审看不出是哪一章，意见又要对得回来 |
 * | 体检分新增、原有、消除；原料读不出来说「检查失败」 | 查不了不等于没有命中 |
 * | 原章改过、改名、删掉、被抢先创建、旧版本、放弃的、指纹不对都不写 | 不覆盖作者的字 |
 * | 同一版再提交：已经是它就回原回执；撤销过就再写一次 | 丢了响应重试、撤销后重来 |
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const fsp = require('node:fs/promises');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-开端.txt';
const CH2 = 'chapters/002-雨夜.txt';
/** 带 BOM、CRLF、空行、首尾空白；「璀璨」是禁用词，「血腥」是敏感词。 */
const ORIGINAL = '\uFEFF\r\n　　林默走了过去，灯火璀璨。\r\n\r\n　　血腥味很重，独门暗语二三四。\r\n\r\n　　他停下了脚步。\r\n\r\n';

let b;
let t;
let project;
let ctx;

const tool = (name) => b.tools.NOVEL_TOOLS.find((x) => x.name === name);
/** 与真调用同一条路：先过注册表的参数校验。 */
const run = (name, args, by) => b.tools.createNovelTools({ ...ctx, ...(by ? { agentName: by } : {}) }).invoke(name, args, ctx);
const ok = async (name, args, by) => {
  const r = await run(name, args, by);
  assert.equal(r.error, undefined, `${name} ${JSON.stringify(args)}｜${r.error}`);
  return r.text;
};
const fails = async (name, args, ...wants) => {
  const r = await run(name, args);
  assert.ok(r.error, `${name} ${JSON.stringify(args)} 本该报错：${r.text}`);
  for (const w of wants) assert.match(r.error, w);
  return r.error;
};
const cand = (action, args = {}) => ok('candidate', { action, ...args });
const refOf = (text) => /candidate:[a-z0-9]{6}@\d+/.exec(text)[0];
const idOf = (ref) => ref.split('@')[0];
const textHash = (text) => /正文指纹 ([0-9a-f]{16})/.exec(text)[1];
const h = (s) => b.fsm.hash(s);
const create = async (args) => refOf(await cand('create', args));
const copy = () => create({ target: 'chapter:2', mode: 'copy' });
const edit = async (ref, old, next) => {
  const text = await ok('edit', { target: ref, old, new: next });
  return { ref: refOf(text), hash: textHash(text), text };
};
const applyArgs = (v, baseHash = h(ORIGINAL)) => ({ target: v.ref, baseHash, expectedTextHash: v.hash });
const chapter = (rel = CH2) => fs.readFileSync(t.rel(rel), 'utf8');

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    plotFile: './src/core/model/plotFile.ts',
    ws: './src/core/workspace/index.ts',
    history: './src/core/workspace/history.ts',
    tools: './src/core/tools/novel/index.ts',
    blind: './src/core/runtime/blindShares.ts',
    db: './src/core/runtime/db.ts',
  });
  const host = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  // 写回不许走覆盖审阅：一问就是「取消」。
  host.setReviewVerdict(undefined);
  b.host.initHost(host.host);
});

beforeEach(async () => {
  if (t) cleanup(t.dir, b.db);
  t = await makeTempProject(b.project, { prefix: 'candidate-tool' });
  project = t.project;
  t.write(CH1, '第一章的正文写完了。\n');
  t.write(CH2, ORIGINAL);
  t.write('.novelwarden/style.md', '# 文风\n\n## 禁用词表\n\n「璀璨」「宛如」\n');
  t.write('.novelwarden/sensitive.txt', '血腥\n');
  t.write('.novelwarden/characters/林默.md', '## 身份\n\n药铺伙计。\n');
  t.write('.novelwarden/characters/沈青.md', '## 身份\n\n镖师。\n');
  project.invalidate();
  ctx = {
    project,
    workspace: new b.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    agentName: '写手甲',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, b?.db);
});

describe('局部精修走一遍', () => {
  test('建、改、比、查、读、写回；写回之前正式章节与全书状态不动，写回之后逐字就是核准的那一版', async () => {
    const created = await cand('create', { target: 'chapter:2', mode: 'copy' });
    assert.match(created, /第 2 章「雨夜」/);
    assert.ok(created.includes(`文件指纹 ${h(ORIGINAL)}`), created);
    assert.match(created, /创建时还没同步/);
    const v1 = refOf(created);
    assert.match(v1, /@1$/);

    const before = await project.listChapters();
    const v2 = await edit(v1, '林默走了过去', '林默走过去');
    assert.match(v2.ref, /@2$/);
    assert.match(v2.text, /改动：1 处，\d+ 字（占改前的 [\d.]+%）/);
    assert.doesNotMatch(v2.text, /涉及专名/);

    const diff = await cand('diff', { target: v2.ref });
    assert.match(diff, /对创建时的原稿/);
    assert.match(diff, /改前第 2 行 → 改后第 2 行：.*走〔了 → （删掉）〕过去/);

    const read = await ok('read', { target: v2.ref });
    assert.ok(read.includes(`正文指纹 ${v2.hash}`), read);
    assert.match(read, /\n2\t　　林默走过去，灯火璀璨。\n/);
    assert.match(await ok('check', { target: v2.ref }), new RegExp(`体检：${v2.ref}（第 2 章「雨夜」，从原稿改）\\n正文指纹：${v2.hash}`));

    // 到这里为止正式章节、字数、搜索都没变。
    assert.equal(chapter(), ORIGINAL);
    project.invalidate();
    assert.deepEqual(await project.listChapters(), before);
    assert.doesNotMatch(await ok('search', { pattern: '林默走过去' }), /candidates|林默走过去，灯火/);

    const done = await cand('apply', applyArgs(v2));
    assert.equal(chapter(), ORIGINAL.replace('走了过去', '走过去'));
    assert.ok(done.includes(`正文指纹 ${v2.hash}`) && done.includes(`文件指纹 ${h(chapter())}`), done);
    assert.match(done, /机检：/);
    assert.match(await cand('list', { target: 'chapter:2' }), /已写回 · 正文就是写回的这一版/);
  });

  test('返修不动旧版：审过的那一版再读还是原来的内容', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const seen = await ok('read', { target: v2.ref });
    const v3 = await edit(v2.ref, '停下了脚步', '停住');
    assert.equal((await ok('read', { target: v2.ref })).replace('共 3 版', '共 2 版'), seen);
    assert.match(await cand('diff', { target: v3.ref, from: v2.ref }), /对第 2 版/);
    assert.doesNotMatch(await cand('diff', { target: v3.ref, from: '2' }), /走了/);
    // 没写版本读当前那一版，首行写明是第几版。
    assert.ok((await ok('read', { target: idOf(v3.ref) })).startsWith(v3.ref));
  });

  test('碰到人名说得出来；分页写明下一行与同一个版本', async () => {
    const v2 = await edit(await copy(), '他停下了脚步', '沈青停下了脚步');
    assert.match(v2.text, /涉及专名：沈青/);
    const page = await ok('read', { target: v2.ref, offset: 2, limit: 2 });
    assert.match(page, /第 4–\d+ 行未读，共 \d+ 行。用 offset=4 接着读/);
    await fails('read', { target: v2.ref, offset: 99 }, /超出了/);
  });
});

describe('改不成的一次什么都不留', () => {
  test('找不到、不唯一、内容没变：版本号不动', async () => {
    const v1 = await copy();
    await fails('edit', { target: v1, old: '没有这句', new: 'x' }, /找不到/, /没有生成新版本/);
    await fails('edit', { target: v1, old: '　　', new: '' }, /出现 3 处/);
    assert.match(await ok('edit', { target: v1, old: '走了过去', new: '走了过去' }), /没有生成新版本/);
    await fails('edit', { target: v1, old: '', new: 'x' }, /空串/);
    assert.match(await cand('list'), new RegExp(`${v1} `));
    assert.match(await ok('edit', { target: v1, old: '　　', new: '  ', all: true }), /@2/);
  });

  test('改与写回一律要带版本；write 不收 append / title / 空正文', async () => {
    const v1 = await copy();
    for (const [name, args] of [
      ['edit', { target: idOf(v1), old: 'a', new: 'b' }],
      ['write', { target: idOf(v1), content: '全文' }],
      ['candidate', { action: 'apply', target: idOf(v1), baseHash: 'x', expectedTextHash: 'y' }],
      ['candidate', { action: 'discard', target: idOf(v1) }],
    ]) {
      await fails(name, args, /要写明改的是哪一版/);
    }
    await fails('write', { target: v1, content: 'x', mode: 'append' }, /不能追加/);
    await fails('write', { target: v1, content: 'x', title: '新名' }, /title/);
    await fails('write', { target: v1, content: ' \n' }, /没有正文/);
  });

  test('并发改同一版只成一次，输的那一方知道现在是哪一版、谁交的、指纹是什么', async () => {
    const v1 = await copy();
    const all = await Promise.all(
      ['甲', '乙', '丙'].map((x) => run('edit', { target: v1, old: '走了过去', new: `${x}走过去` }, `写手${x}`))
    );
    const won = all.filter((r) => !r.error);
    assert.equal(won.length, 1);
    for (const r of all.filter((x) => x.error)) {
      assert.match(r.error, /已经到第 2 版（.*写手.，正文指纹 [0-9a-f]{16}）/);
      assert.ok(r.error.includes(textHash(won[0].text)), r.error);
    }
    assert.match(await cand('list'), /@2 /);
  });
});

describe('一批 edits', () => {
  const FIVE = [
    { old: '走了过去', new: '走过去' },
    { old: '灯火璀璨', new: '灯火通明' },
    { old: '血腥味很重', new: '铁锈味很重' },
    { old: '。\n\n　　他停下了脚步。', new: '。\n\n　　他停住。' },
    { old: '独门暗语', new: '' },
  ];
  const five = (s) => FIVE.reduce((x, e) => x.replace(e.old.replace(/\n/g, '\r\n'), e.new.replace(/\n/g, '\r\n')), s);

  test('五处一次改完只生成一版；BOM、CRLF、空行、首尾空白逐字不变，写回之后也一样', async () => {
    const v1 = await copy();
    const text = await ok('edit', { target: v1, edits: FIVE, baseHash: h(ORIGINAL) });
    assert.match(text, new RegExp(`已生成 ${idOf(v1)}@2（.*接在第 1 版之后，替换 5 处）`));
    assert.match(text, /机检：/);
    assert.equal(chapter(), ORIGINAL);
    const v2 = { ref: refOf(text), hash: textHash(text) };
    await cand('apply', applyArgs(v2));
    assert.equal(chapter(), five(ORIGINAL));
    assert.notEqual(five(ORIGINAL), ORIGINAL);
    assert.match(await cand('list'), /@2 /);
  });

  test('任一项不对：写明第几项，版本号与各版内容都不动', async () => {
    const v1 = await copy();
    const seen = await ok('read', { target: v1 });
    const bad = (i, item) => FIVE.map((e, k) => (k === i ? item : e));
    await fails('edit', { target: v1, edits: bad(2, { old: '没有这句', new: 'x' }) }, /第 3 项（共 5 项）找不到/, /整批没有生成新版本/);
    await fails('edit', { target: v1, edits: bad(1, { old: '　　', new: '' }) }, /第 2 项.*不唯一/);
    await fails('edit', { target: v1, edits: bad(4, { old: '血腥味很重，独', new: 'x' }) }, /第 5 项.*同一段文字/);
    await fails('edit', { target: v1, edits: bad(3, { old: '走过去', new: 'x' }) }, /第 4 项.*只在第 1 项的 new 里/);
    assert.equal(await ok('read', { target: idOf(v1) }), seen);
    assert.match(seen, /第 1 版，共 1 版/);
  });

  test('参数的规矩与书里的对象一个说法：二选一、空批、空 old、多余的字段、baseHash', async () => {
    const v1 = await copy();
    const both = [v1, 'chapter:2'];
    for (const args of [
      { edits: FIVE, old: 'a', new: 'b' },
      { edits: FIVE, all: true },
      { edits: [] },
      { edits: [{ old: '', new: 'x' }] },
      { edits: [{ old: 'a', new: 'b', all: true }] },
      { edits: [{ old: 'a' }] },
      { old: 'a' },
      { old: 'a', new: 'b', baseHash: '不是指纹' },
    ]) {
      const [mine, book] = await Promise.all(both.map((target) => run('edit', { target, ...args })));
      assert.ok(mine.error, JSON.stringify(args));
      assert.equal(mine.error, book.error, JSON.stringify(args));
    }
    await fails('edit', { target: v1, edits: FIVE, baseHash: h(ORIGINAL.trim()) }, /给的是正文指纹/);
    await fails('edit', { target: v1, edits: FIVE, baseHash: h('别的') }, /不是你读的那一版/);
    assert.match(await cand('list'), /@1 /);
    assert.equal(chapter(), ORIGINAL);
  });

  test('照抄进来的批注标记不进正文；几个写手同时交一批，只成一次', async () => {
    const v1 = await copy();
    const all = await Promise.all(
      ['甲', '乙'].map((x) => run('edit', { target: v1, edits: [{ old: '<a3>走了过去</a3>', new: `<a3>${x}走过去</a3>` }, FIVE[1]] }, `写手${x}`))
    );
    const won = all.filter((r) => !r.error);
    assert.equal(won.length, 1);
    assert.match(await ok('read', { target: refOf(won[0].text) }), /林默[甲乙]走过去，灯火通明/);
  });
});

describe('read 候选稿：plain 与 targets', () => {
  test('plain 不带行号，正文前后各隔一个空行', async () => {
    const v1 = await copy();
    const [head, ...rest] = (await ok('read', { target: v1, plain: true, offset: 2, limit: 1 })).split('\n\n');
    assert.ok(head.startsWith(`${v1}（`) && head.includes(`文件指纹 ${h(ORIGINAL)}`), head);
    assert.deepEqual(rest, ['　　林默走了过去，灯火璀璨。', `（第 3–7 行未读，共 7 行。用 offset=3 接着读，target 写 ${v1}）`]);
  });

  test('targets：候选稿与书里的对象混着给，逐项与单读一字不差；重复的只给一次，一项出错不影响别的', async () => {
    const v1 = await copy();
    const v2 = (await edit(v1, '走了过去', '走过去')).ref;
    const targets = [v1, 'chapter:1', v2, idOf(v1), 'candidate:zzzzzz@1', `${idOf(v1)}@9`];
    const text = await ok('read', { targets });
    const items = text.split(/^(?==== 第 )/m).map((x) => x.trimEnd());
    for (const i of [0, 1, 2]) {
      // 末行是空行时项与项之间的分隔会连着它，两边都去掉末尾空白再比。
      assert.equal(items[i], `=== 第 ${i + 1}/6 项 ${targets[i]} · 完整 ===\n${(await ok('read', { target: targets[i] })).trimEnd()}`);
    }
    assert.match(items[3], /与第 3 项相同/);
    assert.match(items[4], /出错 ===\n这本书里没有 candidate:zzzzzz/);
    assert.match(items[5], /出错 ===\n没有 .*@9 这一版/);
    // plain 一样管到每一项。
    assert.doesNotMatch(await ok('read', { targets: [v1, v2], plain: true }), /^\d+\t/m);
  });

  test('候选稿没读完：抬头给下一行，接着读停在同一个版本', async () => {
    t.write('chapters/004-长章.txt', Array.from({ length: 405 }, (_, i) => `句${i + 1}。`).join('\n'));
    project.invalidate();
    const v1 = await create({ target: 'chapter:4', mode: 'copy' });
    assert.match(await ok('read', { targets: [v1, 'chapter:1'] }), new RegExp(`项 ${v1} · 没读完，下一行 401 ===`));
    assert.match(await ok('read', { target: v1, offset: 401 }), /\n401\t句401。\n[\s\S]*405\t句405。$/);
  });
});

describe('匿名分享', () => {
  const blind = (target, args = {}) => b.blind.blindRead('read', { target, ...args });
  const linesOf = (text) => text.split('\n').filter((l) => /^\d+\t/.test(l));
  const share = async (ref, args = {}) => {
    const text = await cand('share', { target: ref, ...args });
    return { text, ref: text.split('\n')[1], id: /分享编号 ([0-9a-f]+)/.exec(text)[1] };
  };

  test('引用原样就能取稿；分出去的是快照，之后返修不影响；取到的没有章号、章名与编号', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const s = await share(v2.ref);
    assert.match(s.ref, /^blind:nwb_[A-Za-z0-9_-]+$/);
    assert.match(s.text, /失效，服务重启也会失效/);
    await edit(v2.ref, '停下了脚步', '停住');
    const got = blind(s.ref);
    assert.equal(got.isError, false);
    assert.deepEqual(got.text.split('\n'), linesOf(await ok('read', { target: v2.ref })));
    for (const word of ['雨夜', '第 2 章', 'candidate:', 'chapters', idOf(v2.ref).slice(10)]) assert.ok(!got.text.includes(word), word);
  });

  test('开头的章标题换成空行、行号不错位；正文里提到第几章不动', async () => {
    const cases = [
      ['chapters/005-渡口.md', '# 第 5 章 渡口\n\n船来了。\n第五章他没看完。\n'],
      ['chapters/005-渡口.txt', '\uFEFF\r\n第五章　渡口\r\n\r\n船来了。\r\n'],
      ['chapters/005-渡口.txt', '渡口\n\n船来了。\n'],
      ['chapters/005-渡口.txt', '第一卷 江湖\n第5章\n\n船来了。\n'],
      ['chapters/005-渡口.md', '# 渡口夜话\n船来了。\n'],
    ];
    for (const [rel, body] of cases) {
      t.write(rel, body);
      project.invalidate();
      const v1 = await create({ target: 'chapter:5', mode: 'copy' });
      const got = blind((await share(v1)).ref).text.split('\n');
      const plain = linesOf(await ok('read', { target: v1 }));
      assert.equal(got.length, plain.length, body);
      const boat = plain.findIndex((l) => l.includes('船来了'));
      assert.deepEqual(got.slice(0, boat), plain.slice(0, boat).map((_, i) => `${i + 1}\t`), body);
      assert.deepEqual(got.slice(boat), plain.slice(boat), body);
      t.remove(rel);
    }
    // 第一行就是正文的不动。
    const v1 = await copy();
    assert.match(blind((await share(v1)).ref).text, /2\t　　林默走了过去/);
  });

  test('带分享编号提前撤销；别的稿、别的书拿着编号都撤不掉；索引坏了也撤得掉', async () => {
    const v1 = await copy();
    const other = await copy();
    const [s, s2] = [await share(v1), await share(v1)];
    await fails('candidate', { action: 'share', target: other, shareId: s.id, revoke: true }, /没有 .* 这份分享/);

    // 另一本书里正好有同一个编号的稿。
    const twin = await makeTempProject(b.project, { prefix: 'candidate-twin' });
    try {
      fs.cpSync(t.rel('.novelwarden/candidates'), twin.rel('.novelwarden/candidates'), { recursive: true });
      const env = { ...ctx, project: twin.project, workspace: new b.ws.Workspace(twin.project) };
      const { signal, usage, report } = ctx;
      const there = (args) => b.tools.createNovelTools(env).invoke('candidate', args, { signal, usage, report });
      assert.match((await there({ action: 'share', target: v1, shareId: s.id, revoke: true })).error, /没有 .* 这份分享/);
      const gone = await there({ action: 'discard', target: v1 });
      assert.equal(gone.error, undefined);
      assert.doesNotMatch(gone.text, /撤销了/);
      assert.equal(blind(s.ref).isError, false);
    } finally {
      cleanup(twin.dir, undefined);
    }

    t.write(`.novelwarden/candidates/${idOf(v1).slice(10)}/index.json`, '{');
    assert.match(await cand('share', { target: idOf(v1), shareId: s.id, revoke: true }), /已撤销/);
    assert.equal(blind(s.ref).isError, true);
    assert.equal(blind(s2.ref).isError, false);
  });

  test('放弃时全部撤销；放弃过的、空稿、时间不对的不给分享', async () => {
    const v1 = await copy();
    const [s1, s2] = [await share(v1), await share(v1, { ttlMinutes: 5 })];
    assert.match(await cand('discard', { target: v1 }), /连带撤销了 2 份匿名分享/);
    assert.equal(blind(s1.ref).text, blind(s2.ref).text);
    assert.equal(blind(s1.ref).isError, true);
    await fails('candidate', { action: 'share', target: v1 }, /已经放弃/);

    const empty = await create({ target: 'chapter:2', mode: 'rewrite' });
    await fails('candidate', { action: 'share', target: empty }, /还没有正文/);
    const v2 = await copy();
    await fails('candidate', { action: 'share', target: v2, ttlMinutes: 0 }, /大于 0 分钟/);
    await fails('candidate', { action: 'share', target: idOf(v2) }, /要写明/);
    await fails('candidate', { action: 'share', target: v2, revoke: true }, /要写 shareId/);
    await fails('candidate', { action: 'share', target: v2, shareId: 'abc' }, /要同时给 revoke=true/);
  });
});

describe('盲写', () => {
  /** 原稿里有、盲写一方不该看到的几段字。 */
  const SECRETS = ['林默', '璀璨', '血腥', '独门暗语', '停下了脚步'];
  const clean = (text, where) => SECRETS.forEach((s) => assert.ok(!text.includes(s), `${where} 漏了原稿的「${s}」：${text}`));

  test('写手拿到空稿；读、交稿、改、体检都不带原稿的字', async () => {
    const created = await cand('create', { target: 'chapter:2', mode: 'rewrite' });
    clean(created, 'create');
    const v1 = refOf(created);
    const read = await ok('read', { target: v1 });
    clean(read, 'read');
    assert.match(read, /空稿/);
    const written = await ok('write', { target: v1, content: '雨停了，巷口站着一个人。\n他没有说话' });
    clean(written, 'write');
    assert.doesNotMatch(written, /改动：/);
    // 新稿自己的命中照样说；原稿的命中（消除）一个字不提。
    assert.match(written, /机检：命中 结尾停在半句上/);
    const v2 = refOf(written);
    const checked = await ok('check', { target: v2 });
    clean(checked, 'check');
    assert.match(checked, /盲写稿不与原稿比/);
    clean((await edit(v2, '他没有说话', '他没有说话。')).text, 'edit');
  });

  test('diff 与原稿比缺省只报字数与比例；同一份稿两版之间比没有原文，照常给片段', async () => {
    const v1 = await create({ target: 'chapter:2', mode: 'rewrite' });
    const v2 = refOf(await ok('write', { target: v1, content: '雨停了，沈青站在巷口。\n' }));
    for (const args of [{ target: v2 }, { target: v2, showOriginal: false }, { target: idOf(v2) }]) {
      const text = await cand('diff', args);
      clean(text, 'diff');
      // 专名两边的都不说：写手新写的人名旁边列着「少了谁」，也是在说旧稿。
      assert.doesNotMatch(text, /沈青|专名：|改前第/);
      assert.match(text, /改动：\d+ 字（占改前的 [\d.]+%）/);
    }
    const v3 = await edit(v2, '站在巷口', '守在巷口');
    assert.match(await cand('diff', { target: v3.ref, from: v2 }), /〔站 → 守〕/);
  });

  test('写回时照原稿的 BOM 与换行；统筹自己比的时候看得到原稿', async () => {
    const v1 = await create({ target: 'chapter:2', mode: 'rewrite' });
    const text = await ok('write', { target: v1, content: '雨停了。\n\n他走了。\n' });
    const v2 = { ref: refOf(text), hash: textHash(text) };
    const shown = await cand('diff', { target: v2.ref, showOriginal: true });
    assert.match(shown, /独门暗语/);
    assert.match(shown, /涉及专名：林默/);
    await cand('apply', applyArgs(v2));
    assert.equal(chapter(), '\uFEFF雨停了。\r\n\r\n他走了。\r\n');
  });
});

describe('体检', () => {
  test('新增、原有、消除分得开；只剩消除算通过；正式章节的体检不受影响', async () => {
    const formal = await ok('check', { chapter: 2 });
    const v2 = await edit(await copy(), '灯火璀璨', '灯火宛如白昼');
    const r = await ok('check', { target: v2.ref });
    assert.match(r, /结论：有命中/);
    assert.match(r, /新增：\n- 禁用词：「宛如」1 次/);
    assert.match(r, /原有：\n- 敏感词：「血腥」1 次/);
    assert.match(r, /消除：\n- 禁用词：「璀璨」1 次/);
    assert.match(v2.text, /机检：新增 禁用词：「宛如」1 次｜原有 敏感词：「血腥」1 次｜消除 禁用词：「璀璨」1 次/);
    assert.equal(await ok('check', { chapter: 2 }), formal);

    const v3 = await edit((await edit(v2.ref, '宛如白昼', '通明')).ref, '血腥味', '铁锈味');
    const pass = await ok('check', { target: v3.ref });
    assert.match(pass, /结论：通过/);
    assert.match(pass, /消除：/);
    assert.doesNotMatch(pass, /新增：|原有：/);
  });

  test('原料读不出来：说检查失败，查得了的照样说；正式章节的体检同一个口径', async () => {
    const v2 = await edit(await copy(), '血腥味', '铁锈味');
    const real = project.readStyleGuide;
    project.readStyleGuide = async () => {
      throw new Error('EACCES: permission denied');
    };
    try {
      const r = await ok('check', { target: v2.ref });
      assert.match(r, /结论：检查失败\n检查失败：禁用词表读不出来/);
      assert.match(r, /消除：\n- 敏感词：「血腥」1 次/);
      assert.doesNotMatch(r, /EACCES|通过/);
      assert.match((await edit(v2.ref, '走了过去', '走过去')).text, /机检：检查失败：禁用词表读不出来/);
      const formal = await ok('check', { chapter: 2 });
      assert.match(formal, /检查失败：禁用词表读不出来/);
      assert.doesNotMatch(formal, /五项全过/);
    } finally {
      project.readStyleGuide = real;
    }
    // 这一版自己读不出来，同样不是「通过」。
    fs.rmSync(t.rel(`.novelwarden/candidates/${idOf(v2.ref).slice(10)}/v2.txt`));
    assert.match(await ok('check', { target: v2.ref }), /结论：检查失败/);
  });

  test('参数：chapter 与 target 二选一，target 只收候选稿', async () => {
    const v1 = await copy();
    await fails('check', { target: v1, chapter: 2 }, /只能给一个/);
    await fails('check', { target: 'chapter:2' }, /只收候选稿/);
    await fails('check', { target: `${idOf(v1)}@9` }, /没有 .*@9 这一版/);
  });
});

describe('写回：不该写的一个字都不写', () => {
  const refused = async (args, want) => {
    const before = fs.existsSync(t.rel(CH2)) ? chapter() : undefined;
    await fails('candidate', { action: 'apply', ...args }, want);
    assert.equal(fs.existsSync(t.rel(CH2)) ? chapter() : undefined, before);
  };

  test('指纹不对、旧版本、已放弃', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    await refused({ ...applyArgs(v2), expectedTextHash: h('别的') }, /核准的不是这一版/);
    await refused({ ...applyArgs(v2), baseHash: h('别的') }, /baseHash 与创建时的原稿对不上/);
    const v3 = await edit(v2.ref, '停下了', '停住');
    await refused(applyArgs(v2), /已经到第 3 版/);
    await cand('discard', { target: v3.ref });
    await refused(applyArgs(v3), /已经放弃/);
    await fails('edit', { target: v3.ref, old: '停住', new: '停' }, /已经放弃/);
  });

  test('作者改过、改名、删掉：拒绝，候选稿照样读得到，原因留在 list 里', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const mine = ORIGINAL.replace('脚步', '步子');
    t.write(CH2, mine);
    await refused(applyArgs(v2), /之后改过，不覆盖/);
    assert.match(await cand('list'), /原稿之后改过，不能写回.*最近：写回失败 .*之后改过/);
    t.write(CH2, ORIGINAL);
    fs.renameSync(t.rel(CH2), t.rel('chapters/002-夜雨.txt'));
    await refused(applyArgs(v2), /不在了（改名、移动或删除过）/);
    assert.match(await ok('read', { target: v2.ref }), /走过去/);

    // 只是改了名、内容还是那一版：从那一版另开，基线跟到新名字上，就写得回去。
    const again = await cand('create', { target: v2.ref });
    assert.match(again, new RegExp(`从 ${v2.ref} 另开`));
    assert.match(again, /chapters\/002-夜雨\.txt/);
    await cand('apply', { target: refOf(again), baseHash: h(ORIGINAL), expectedTextHash: v2.hash });
    assert.equal(chapter('chapters/002-夜雨.txt'), ORIGINAL.replace('走了过去', '走过去'));
  });

  test('核对完、落盘之前作者又存了一次：网关的乐观锁拦下', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const mine = ORIGINAL.replace('脚步', '步子');
    const write = ctx.workspace.write.bind(ctx.workspace);
    ctx.workspace.write = (...args) => {
      t.write(CH2, mine);
      return write(...args);
    };
    await fails('candidate', { action: 'apply', ...applyArgs(v2) }, /刚刚又被改过，不覆盖/);
    assert.equal(chapter(), mine);
  });
});

describe('核对完到换上去之间，作者那边动了同一章', () => {
  /** 作者的操作走网关，不占生成位：正文的临时文件要开写时插进来，那时前面的核对都过了。 */
  const midway = async (author, fn) => {
    const { open } = fsp;
    let fired = false;
    fsp.open = async (...args) => {
      if (!fired && /^(?!.*\.novelwarden).*chapters[\\/].*\.nwtmp$/.test(String(args[0]))) {
        fired = true;
        await author(new b.ws.Workspace(project));
      }
      return open(...args);
    };
    let out;
    try {
      out = await fn();
    } finally {
      fsp.open = open;
    }
    assert.ok(fired, `没插进去，这条测试什么都没测到：${out}`);
    return out;
  };
  const chapterFiles = () => fs.readdirSync(t.rel('chapters')).sort();
  const written = async (ref) => {
    const text = await ok('write', { target: ref, content: '他回来了。\n' });
    return { ref: refOf(text), hash: textHash(text) };
  };

  test('保存：作者的字留着', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const mine = ORIGINAL.replace('脚步', '步子');
    await midway(
      (ws) => ws.write(CH2, { text: mine }, { mode: 'overwrite', review: false, baseHash: h(ORIGINAL) }),
      () => fails('candidate', { action: 'apply', ...applyArgs(v2) }, /没有写回：.*刚刚又被改过，不覆盖/)
    );
    assert.equal(chapter(), mine);
    assert.deepEqual(chapterFiles(), ['001-开端.txt', '002-雨夜.txt']);
  });

  test('改名、删除：不在旧路径上再建一份', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    await midway(
      (ws) => ws.move(CH2, 'chapters/002-夜雨.txt'),
      () => fails('candidate', { action: 'apply', ...applyArgs(v2) }, /没有写回：.*不在了（改名、移动或删除过）/)
    );
    assert.deepEqual(chapterFiles(), ['001-开端.txt', '002-夜雨.txt']);
    assert.equal(chapter('chapters/002-夜雨.txt'), ORIGINAL);

    fs.renameSync(t.rel('chapters/002-夜雨.txt'), t.rel(CH2));
    await midway((ws) => ws.remove(CH2), () => fails('candidate', { action: 'apply', ...applyArgs(v2) }, /不在了/));
    assert.deepEqual(chapterFiles(), ['001-开端.txt']);
  });

  test('整个分卷改名：旧名字上不留空分卷（改在补目录之前、之后都一样）', async () => {
    const old = 'chapters/旧卷/004-渡口.txt';
    const rename = (ws) => ws.move('chapters/旧卷', 'chapters/新卷');
    const early = async (fn) => {
      const write = ctx.workspace.write.bind(ctx.workspace);
      ctx.workspace.write = async (...args) => {
        await rename(new b.ws.Workspace(project));
        return write(...args);
      };
      await fn();
      ctx.workspace.write = write;
    };
    for (const inject of [early, (fn) => midway(rename, fn)]) {
      t.write(old, '船还没来。\n');
      project.invalidate();
      const v2 = await edit(await create({ target: 'chapter:4', mode: 'copy' }), '还没来', '来了');
      await inject(() => fails('candidate', { action: 'apply', ...applyArgs(v2, h('船还没来。\n')) }, /没有写回：.*不在了（改名、移动或删除过）/));
      assert.deepEqual(chapterFiles(), ['001-开端.txt', '002-雨夜.txt', '新卷']);
      assert.equal(chapter('chapters/新卷/004-渡口.txt'), '船还没来。\n');
      t.remove('chapters/新卷');
    }
  });

  test('新章被抢先建出来（换个标题、进了分卷、同一路径）：不多出第二份，也不盖', async () => {
    for (const rel of ['chapters/003-夜归.txt', 'chapters/新的一卷/003-夜归.txt', 'chapters/003-归途.txt']) {
      const v2 = await written(await create({ target: 'chapter:3', mode: 'new', title: '归途' }));
      await midway(
        (ws) => ws.write(rel, { text: '作者先写的。\n' }, { mode: 'create' }),
        () => fails('candidate', { action: 'apply', ...applyArgs(v2, 'absent') }, /没有写回：.*已经被创建了/)
      );
      project.invalidate();
      assert.deepEqual((await project.listChapters()).filter((c) => c.order === 3).map((c) => c.relPath), [rel]);
      assert.equal(chapter(rel), '作者先写的。\n');
      fs.rmSync(t.rel(rel));
      // 留着空分卷的话，下一轮的新章会落进去。
      fs.rmSync(t.rel('chapters/新的一卷'), { recursive: true, force: true });
    }
  });

  test('新章的细纲改了名：不照旧落点写', async () => {
    await ctx.workspace.writePlot({ no: 3, title: '归途', upstreamHash: '', done: false, sections: { ...b.plotFile.emptyPlotSections(), 梗概: '回来' } });
    const v2 = await written(await create({ target: 'chapter:3', mode: 'new' }));
    await midway(
      (ws) => ws.move('.novelwarden/summaries/003-归途.md', '.novelwarden/summaries/003-夜归.md'),
      () => fails('candidate', { action: 'apply', ...applyArgs(v2, 'absent') }, /没有写回：.*落点/)
    );
    assert.deepEqual(chapterFiles(), ['001-开端.txt', '002-雨夜.txt']);
  });
});

describe('同一版再提交按现状判', () => {
  test('已经是这一版：回原来的回执，不再写、不多历史；撤销过：照常再写', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    await cand('apply', applyArgs(v2));
    const [stat, snaps] = [fs.statSync(t.rel(CH2)), await b.history.listSnapshots(project, CH2)];
    assert.ok(snaps.length > 0);
    const again = await cand('apply', applyArgs(v2));
    assert.match(again, /已经是 .*@2，没有重复写入。写回于 .*写手甲/);
    assert.equal(fs.statSync(t.rel(CH2)).mtimeMs, stat.mtimeMs);
    assert.equal((await b.history.listSnapshots(project, CH2)).length, snaps.length);

    // 作者撤销：正文回到基线，候选稿的记录还说写回过。
    t.write(CH2, ORIGINAL);
    assert.match(await cand('list', { status: 'open' }), new RegExp(v2.ref));
    assert.match(await cand('apply', applyArgs(v2)), /已把 .*@2 写回第 2 章/);
    assert.equal(chapter(), ORIGINAL.replace('走了过去', '走过去'));
  });

  test('章节写成了、回执没记下：再提交认得出写过了，把回执补上', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    t.write(CH2, ORIGINAL.replace('走了过去', '走过去'));
    assert.match(await cand('apply', applyArgs(v2)), /没有重复写入/);
    assert.match(await cand('list'), /已写回/);
  });

  test('写回之后又出新版：说清正文是第几版、当前这一版没写回，不算已写回', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    await cand('apply', applyArgs(v2));
    const v3 = await edit(v2.ref, '停下了脚步', '停住');
    const listed = await cand('list', { status: 'open' });
    assert.match(listed, new RegExp(`${v3.ref} .* · 进行中 · 正文是写回的第 2 版，当前第 3 版没写回`));
    assert.match(await cand('list', { status: 'applied' }), /没有符合条件/);
    await fails('candidate', { action: 'apply', ...applyArgs(v3) }, /正文现在是写回的第 2 版/);
    // 撤销第 2 版的写回，第 3 版就写得回去。
    t.write(CH2, ORIGINAL);
    await cand('apply', applyArgs(v3));
    assert.match(await cand('list'), /@3 .* · 已写回 · /);
  });

  test('一字没改的第 1 版提交过，再改出的第 2 版还没写回', async () => {
    const created = await cand('create', { target: 'chapter:2', mode: 'copy' });
    await cand('apply', { target: refOf(created), baseHash: h(ORIGINAL), expectedTextHash: textHash(created.split('\n')[2]) });
    const v2 = await edit(refOf(created), '走了过去', '走过去');
    assert.match(await cand('list'), /@2 .* · 进行中 · 原稿没变/);
    await cand('apply', applyArgs(v2));
    assert.match(await cand('list'), /@2 .* · 已写回 · /);
  });

  test('写回之后作者又改：再提交是冲突', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    await cand('apply', applyArgs(v2));
    t.write(CH2, chapter().replace('脚步', '步子'));
    await fails('candidate', { action: 'apply', ...applyArgs(v2) }, /之后改过，不覆盖/);
  });

  test('原来同步过的章：写回后说同步过期了', async () => {
    await ctx.workspace.writePlot({ no: 2, title: '雨夜', upstreamHash: '', done: false, sections: { ...b.plotFile.emptyPlotSections(), 梗概: '雨夜相遇' } });
    await ok('sync', { chapter: 2, markSynced: true });
    const created = await cand('create', { target: 'chapter:2', mode: 'copy' });
    assert.match(created, /创建时已同步/);
    const v2 = await edit(refOf(created), '他停下了脚步', '沈青停下了脚步');
    assert.match(await cand('apply', applyArgs(v2)), /原来的同步过期了/);
  });
});

describe('新章', () => {
  const NEW = { target: 'chapter:3', mode: 'new', title: '归途' };
  const written = async (ref, content = '他回来了。\n') => {
    const text = await ok('write', { target: ref, content });
    return { ref: refOf(text), hash: textHash(text) };
  };

  test('建的时候不落盘，写回才建出这一章，再提交不重复', async () => {
    const created = await cand('create', NEW);
    assert.match(created, /第 3 章还不存在，写回时建 chapters\/003-归途\.txt（baseHash 写 absent）/);
    assert.equal(t.has('chapters/003-归途.txt'), false);
    const v2 = await written(refOf(created));
    assert.doesNotMatch(await cand('diff', { target: v2.ref }), /%/);
    await fails('candidate', { action: 'apply', ...applyArgs(v2) }, /写 absent/);
    await cand('apply', applyArgs(v2, 'absent'));
    assert.equal(chapter('chapters/003-归途.txt'), '他回来了。\n');
    assert.match(await cand('apply', applyArgs(v2, 'absent')), /没有重复写入/);
  });

  test('被别处抢先创建（换个标题、空文件都算）：不覆盖，也不多出一份', async () => {
    const v2 = await written(await create(NEW));
    t.write('chapters/003-另一个标题.txt', '');
    await fails('candidate', { action: 'apply', ...applyArgs(v2, 'absent') }, /已经被创建了/);
    assert.equal(t.has('chapters/003-归途.txt'), false);
    assert.equal(chapter('chapters/003-另一个标题.txt'), '');
    await fails('candidate', { action: 'create', ...NEW }, /空文件也算/);
    // 空文件是「已有」：可以绑定它重写。
    assert.match(await cand('create', { target: 'chapter:3', mode: 'rewrite' }), new RegExp(`文件指纹 ${h('')}`));
  });

  test('细纲改了名、落点跟着变：拒绝；从那一版另开就按新落点写', async () => {
    const v2 = await written(await create(NEW));
    await ctx.workspace.writePlot({ no: 3, title: '夜归', upstreamHash: '', done: false, sections: { ...b.plotFile.emptyPlotSections(), 梗概: '夜里回来' } });
    await fails('candidate', { action: 'apply', ...applyArgs(v2, 'absent') }, /落点从 chapters\/003-归途\.txt 变成了 chapters\/003-夜归\.txt/);
    const again = await create({ target: v2.ref });
    await cand('apply', { target: again, baseHash: 'absent', expectedTextHash: v2.hash });
    assert.equal(chapter('chapters/003-夜归.txt'), '他回来了。\n');
  });
});

describe('退回旧版、放弃与列表', () => {
  test('从旧版另开：内容是那一版，基线还是最初的原稿；放弃的也捡得回来', async () => {
    const v2 = await edit(await copy(), '走了过去', '走过去');
    const v3 = await edit(v2.ref, '灯火璀璨', '灯火通明');
    assert.match(await cand('discard', { target: v3.ref }), /已放弃/);
    assert.match(await cand('discard', { target: v3.ref }), /之前就已经放弃/);
    const back = await cand('create', { target: v2.ref });
    assert.equal(textHash(back.split('\n')[2]), v2.hash);
    assert.match(await cand('diff', { target: refOf(back) }), /走〔了 →/);
    await cand('apply', { target: refOf(back), baseHash: h(ORIGINAL), expectedTextHash: v2.hash });
    assert.equal(chapter(), ORIGINAL.replace('走了过去', '走过去'));
  });

  test('放弃要写当前版本，不影响正文', async () => {
    const v1 = await copy();
    await edit(v1, '走了过去', '走过去');
    await fails('candidate', { action: 'discard', target: v1 }, /已经到第 2 版/);
    assert.equal(chapter(), ORIGINAL);
  });

  test('list 按章、按状态、按编号筛，不带正文；索引坏了的照样列出来', async () => {
    const a = await copy();
    const one = await create({ target: 'chapter:1', mode: 'copy' });
    const n = await create({ target: 'chapter:3', mode: 'new' });
    await cand('discard', { target: a });
    const all = await cand('list');
    assert.match(all, /候选稿 3 份/);
    assert.doesNotMatch(all, /独门暗语|第一章的正文/);
    assert.match(all, /最近：创建成功 .*写手甲/);
    assert.match(await cand('list', { target: 'chapter:3' }), new RegExp(n));
    assert.doesNotMatch(await cand('list', { target: 'chapter:3' }), new RegExp(one));
    assert.match(await cand('list', { status: 'discarded' }), new RegExp(a));
    assert.doesNotMatch(await cand('list', { status: 'open' }), new RegExp(a));
    assert.match(await cand('list', { target: idOf(one) }), /候选稿 1 份/);

    const broken = `.novelwarden/candidates/${idOf(one).slice(10)}/index.json`;
    t.write(broken, t.read(broken).slice(0, 40));
    assert.match(await cand('list'), new RegExp(`${idOf(one)} · 索引坏了（不是合法的 JSON）：读得到第 1 版，不能改也不能写回`));
    assert.match(await ok('read', { target: one }), /索引坏了.*\n1\t第一章的正文写完了。/);
    await fails('candidate', { action: 'apply', target: one, baseHash: 'x', expectedTextHash: 'y' }, /索引坏了/);
    await fails('candidate', { action: 'diff', target: one }, /索引坏了/);
  });
});

describe('索引里的指纹对不上版本正文', () => {
  for (const key of ['fileHash', 'textHash']) {
    test(`${key}：读、改、写回都拒，正文一个字不动`, async () => {
      const v2 = await edit(await copy(), '走了过去', '走过去');
      const rel = `.novelwarden/candidates/${idOf(v2.ref).slice(10)}/index.json`;
      const index = JSON.parse(t.read(rel));
      index.versions[1][key] = '0123456789abcdef';
      t.write(rel, JSON.stringify(index));
      const args = applyArgs({ ...v2, hash: index.versions[1].textHash });
      await fails('candidate', { action: 'apply', ...args }, /指纹对不上/);
      assert.equal(chapter(), ORIGINAL);
      assert.deepEqual(await b.history.listSnapshots(project, CH2), []);
      await fails('read', { target: v2.ref }, /指纹对不上/);
      await fails('edit', { target: v2.ref, old: '走过去', new: '走来' }, /指纹对不上/);
    });
  }
});

describe('存下的原稿快照坏了', () => {
  test('改与写回照常（它们认的是指纹与版本）；要拿原稿来比的说清楚，不当成没改动、没命中', async () => {
    const v1 = await copy();
    t.write(`.novelwarden/candidates/${idOf(v1).slice(10)}/base.txt`, '被改过的快照');
    const v2 = await edit(v1, '走了过去', '走过去');
    assert.match(v2.text, /机检：检查失败：.*存下的原稿被改过/);
    await fails('candidate', { action: 'diff', target: v2.ref }, /存下的原稿被改过/);
    assert.match(await cand('diff', { target: v2.ref, from: v1 }), /1 处/);
    await cand('apply', applyArgs(v2));
    assert.equal(chapter(), ORIGINAL.replace('走了过去', '走过去'));
  });
});

describe('参数与别的工具', () => {
  test('create 的写法不对当场说；同号多份先消歧，给路径就行', async () => {
    await fails('candidate', { action: 'create', target: 'chapter:2' }, /要写 mode/);
    await fails('candidate', { action: 'create', target: 'chapter:2', mode: 'copy', title: 'x' }, /只在 mode=new/);
    await fails('candidate', { action: 'create', target: 'plot:2', mode: 'copy' }, /按章开/);
    await fails('candidate', { action: 'create', target: 'chapter:9', mode: 'copy' }, /没有第 9 章正文/, /mode=new/);
    await fails('candidate', { action: 'create', target: `${await copy()}`, mode: 'copy' }, /不用给 mode/);
    await fails('candidate', { action: 'delete', target: 'chapter:2' }, /有意的/);
    await fails('candidate', { action: 'list', showOriginal: true }, /只有 diff 认/);
    await fails('candidate', { action: 'diff', target: await copy(), from: await copy() }, /同一份稿/);

    t.write('chapters/002-重号.txt', '另一份第二章。\n');
    project.invalidate();
    await fails('candidate', { action: 'create', target: 'chapter:2', mode: 'copy' }, /有 2 份正文/);
    const v2 = await edit(await create({ target: 'chapters/002-重号.txt', mode: 'copy' }), '另一份', '改过的');
    await cand('apply', applyArgs(v2, h('另一份第二章。\n')));
    assert.equal(chapter('chapters/002-重号.txt'), '改过的第二章。\n');
    assert.equal(chapter(), ORIGINAL);
  });

  test('没有的编号、只属于别的书的编号都说没有；别的工具不认候选稿，按路径也读不到', async () => {
    await fails('read', { target: 'candidate:zzzzzz@1' }, /这本书里没有 candidate:zzzzzz/);
    const v1 = await copy();
    for (const [name, args] of [
      ['impact', { target: v1 }],
      ['rename', { target: v1, name: 'x' }],
      ['annotations', { action: 'open', target: v1 }],
      ['ledger', { action: 'show', target: v1 }],
    ]) {
      await fails(name, args, /只有 candidate、read、edit、write 与 check/);
    }
    const rel = `.novelwarden/candidates/${idOf(v1).slice(10)}/v1.txt`;
    await fails('read', { target: rel }, /不存在/);
    await fails('write', { target: rel, content: 'x', mode: 'overwrite' }, /./);
    await fails('edit', { target: rel, old: '林默', new: 'x' }, /./);
    assert.equal(t.read(rel), ORIGINAL);
    assert.doesNotMatch(await ok('catalog', { scope: 'file' }), /candidates/);
  });

  test('客户端自报的名字压成一行、限长：list 一份稿始终一行', async () => {
    const r = await run('candidate', { action: 'create', target: 'chapter:2', mode: 'copy' }, `甲\n- candidate:假的@9 ${'长'.repeat(500)}`);
    assert.equal(r.error, undefined);
    const lines = (await cand('list')).split('\n');
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.ok(lines[1].length < 400, String(lines[1].length));
  });

  test('意图：只有写回是写盘档，工具整体不报只读', () => {
    const gate = (name, args) => tool(name).intent(args, project).gate;
    for (const action of ['create', 'list', 'diff', 'share', 'discard']) assert.equal(gate('candidate', { action, target: 'candidate:abc123@1' }), 'auto', action);
    assert.equal(gate('candidate', { action: 'apply', target: 'candidate:abc123@1' }), 'mutating');
    for (const name of ['edit', 'write']) {
      assert.equal(gate(name, { target: 'candidate:abc123@1' }), 'auto', name);
      assert.equal(gate(name, { target: 'chapter:2' }), 'mutating', name);
    }
    assert.equal(tool('candidate').mutating, true);
  });
});
