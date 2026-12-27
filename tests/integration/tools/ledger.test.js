/**
 * 章节履历 `ledger`（model/ledgerFile.ts、views/ledger.ts、features/ledger.ts、tools/novel/ledger.ts）。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | append 落在镜像正文的 `.jsonl`，一行一个事件，信封由 Novelwarden 填（at / textHash / chars / by） | 一章一份、只追加；调用方不拼 JSON 文件 |
 * | 给了 textHash 就记那一版；对不上此刻的正文时不填字数、回话里说出来 | 测的是哪一版要说得清 |
 * | `read chapter:N` 首行的正文指纹 = 履历盖的指纹 | 脚本拿它填 textHash |
 * | show / list 现算每一类最新一条、之后正文改过没有，可按 kind / status / changed / 章号筛 | 没有索引文件，状态不落盘 |
 * | 同一章并发追加不丢行 | 脚本批量记录 |
 * | 同一章同一个 requestId：内容一样回原来那一条、不多记，内容不同报冲突 | 断线后不知道记没记上，原样重发要安全 |
 * | write / edit 改不了履历 | 只追加，旧行一字不动 |
 * | 改名时履历跟着正文走 | 镜像路径 |
 * | 不存历史版本、不进存档点、search 搜不到 | 履历自带历史；明细里的引文不该冒充正文命中 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH2 = 'chapters/002-雨夜.txt';
const LEDGER2 = '.novelwarden/ledger/002-雨夜.jsonl';
const LEDGER3 = '.novelwarden/ledger/卷二/003-归途.jsonl';
/** 只出现在履历 data 里的引文：search 搜到它就是把履历当正文搜了。 */
const QUOTE = '履历暗号：他抬起头穿过雨幕';

let bundle;
let t;
let project;
let ctx;

const tool = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const run = (name, args) => tool(name).run(ctx, args);
const ok = async (name, args) => {
  const r = await run(name, args);
  assert.equal(r.error, undefined, `${name} ${JSON.stringify(args)}｜${r.error}`);
  return r.text;
};
const fails = async (name, args, ...wants) => {
  const r = await run(name, args);
  assert.ok(r.error, `${name} ${JSON.stringify(args)} 本该报错：${r.text}`);
  for (const w of wants) {
    assert.ok(r.error.includes(w), `${w}｜${r.error}`);
  }
};
const lines = (rel) => t.read(rel).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const fingerprintOf = async (target) => /正文指纹 ([0-9a-f]{16})/.exec((await ok('read', { target })).split('\n')[0])?.[1];

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    checkpoints: './src/core/workspace/checkpoints.ts',
    tools: './src/core/tools/novel/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'ledger' });
  project = t.project;
  t.write('chapters/001-开端.txt', '第一章的正文。\n');
  t.write(CH2, '雨下了一夜。他抬起头。\n');
  t.write('chapters/卷二/003-归途.txt', '第三章的正文。\n');
  project.invalidate();
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    agentName: 'novel-zhuque',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('append：只追加一行，信封由 Novelwarden 填', () => {
  test('落在镜像正文的 .jsonl；at / textHash / chars / by 自动填，data 原样存', async () => {
    const text = await ok('ledger', {
      action: 'append',
      target: 'chapter:2',
      kind: 'zhuque',
      status: 'high',
      summary: '加权 41.2%',
      run: 'zhuque-20261218-234012',
      data: JSON.stringify({ weighted: 0.412, high: [{ lines: [1, 1], quote: QUOTE }] }),
    });
    assert.match(text, /已记入第 2 章的履历：zhuque · high（对着此刻的正文 [0-9a-f]{16}，\d+ 字）/);
    const [e] = lines(LEDGER2);
    assert.equal(e.v, 1);
    assert.match(e.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    assert.equal(e.kind, 'zhuque');
    assert.equal(e.status, 'high');
    assert.equal(e.textHash, await fingerprintOf('chapter:2'));
    // 与工程页同一个数法（countWords：不算标点与空白）。
    assert.equal(e.chars, 9);
    assert.equal(e.by, 'novel-zhuque');
    assert.equal(e.run, 'zhuque-20261218-234012');
    assert.deepEqual(e.data, { weighted: 0.412, high: [{ lines: [1, 1], quote: QUOTE }] });
  });

  test('给了别的版本的 textHash：照记那一版、不填字数，回话里说对不上；行与行之间不空行', async () => {
    const text = await ok('ledger', { action: 'append', target: 'chapter:2', kind: 'humanize', status: 'done', textHash: '0123456789abcdef' });
    assert.match(text, /对着的是 0123456789abcdef 那一版，与此刻的正文对不上/);
    const all = lines(LEDGER2);
    assert.equal(all.length, 2);
    assert.equal(all[1].textHash, '0123456789abcdef');
    assert.equal(all[1].chars, undefined);
    assert.doesNotMatch(t.read(LEDGER2), /\n\n/);
  });

  test('参数不对当场回话：kind 写法、data 不是对象、target 不是正文、章不存在', async () => {
    await fails('ledger', { action: 'append', target: 'chapter:2', kind: 'ZhuQue' }, 'kind');
    await fails('ledger', { action: 'append', target: 'chapter:2', kind: 'zhuque', data: '[1]' }, 'JSON 对象');
    await fails('ledger', { action: 'append', target: 'chapter:2' }, 'kind');
    await fails('ledger', { action: 'append', target: 'plot:2', kind: 'zhuque' }, '第 2 章还没有细纲');
    await fails('ledger', { action: 'append', target: 'config', kind: 'zhuque' }, '履历按章记');
    await fails('ledger', { action: 'append', target: 'chapter:9', kind: 'zhuque' }, '没有第 9 章');
    await fails('ledger', { action: 'show', target: 'chapter:2', status: 'x' }, 'show 不认 status');
  });

  test('同一章并发追加不丢行', async () => {
    await Promise.all(
      Array.from({ length: 6 }, (_, i) => ok('ledger', { action: 'append', target: 'chapter:1', kind: 'probe', summary: `第 ${i} 次` }))
    );
    const all = lines('.novelwarden/ledger/001-开端.jsonl');
    assert.equal(all.length, 6);
    assert.deepEqual(all.map((e) => e.summary).sort(), Array.from({ length: 6 }, (_, i) => `第 ${i} 次`).sort());
  });

  test('分卷里的章落在镜像的分卷目录', async () => {
    await ok('ledger', { action: 'append', target: 'chapter:3', kind: 'zhuque', status: 'ok' });
    assert.equal(lines(LEDGER3)[0].status, 'ok');
  });
});

describe('requestId：断线后原样重发不多记', () => {
  const CH5 = 'chapters/005-重发.txt';
  const LEDGER5 = '.novelwarden/ledger/005-重发.jsonl';
  const BODY = '第五章的正文，写得不长。\n';
  const entry = { action: 'append', target: 'chapter:5', kind: 'calibrate', status: 'done', summary: '两组都过', run: 'r-5', data: '{"a":{"x":1,"y":-0},"b":[1,2]}' };
  const append = (over = {}) => ok('ledger', { ...entry, requestId: 'round-1', ...over });

  before(() => {
    t.write(CH5, BODY);
    project.invalidate();
  });
  after(() => {
    // 后面几组数的是「3 章有记录」。
    t.remove(CH5);
    t.remove(LEDGER5);
    project.invalidate();
  });

  test('重发：回执带着原来那一句，说清没有再追加；文件一个字节不动', async () => {
    const first = await append();
    assert.equal(lines(LEDGER5)[0].requestId, 'round-1');
    const raw = t.read(LEDGER5);
    const again = await append();
    assert.ok(again.startsWith(first), again);
    assert.match(again.slice(first.length), /requestId「round-1」在 .* 已经记过.*没有再追加/);
    // data 里键的顺序不算不同。
    await append({ data: '{"b":[1,2],"a":{"y":0,"x":1}}' });
    assert.equal(t.read(LEDGER5), raw);
  });

  test('重发之前正文又改过：没给 textHash 仍是同一次，回执如实说正文变了', async () => {
    const raw = t.read(LEDGER5);
    t.write(CH5, `${BODY}又添了一段。\n`);
    project.invalidate();
    const again = await append();
    assert.match(again, /那一版之后正文改过.*没有再追加/);
    // 明说是当时那一版，也是同一次；明说是现在这一版，就不是了。
    await append({ textHash: lines(LEDGER5)[0].textHash });
    await fails('ledger', { ...entry, requestId: 'round-1', textHash: await fingerprintOf('chapter:5') }, 'textHash');
    assert.equal(t.read(LEDGER5), raw);
    t.write(CH5, BODY);
    project.invalidate();
  });

  test('同一个编号、内容不同：报冲突，说出哪几样不同，不落盘', async () => {
    const raw = t.read(LEDGER5);
    for (const [over, ...wants] of [
      [{ status: 'failed' }, 'status'],
      [{ kind: 'zhuque', summary: '' }, 'kind', 'summary'],
      [{ data: '{"a":{"x":2,"y":0},"b":[1,2]}' }, 'data'],
      [{ data: undefined, run: 'r-6' }, 'run', 'data'],
    ]) {
      await fails('ledger', { ...entry, requestId: 'round-1', ...over }, '没记上', '内容不同', ...wants);
    }
    assert.equal(t.read(LEDGER5), raw);
  });

  test('两次重发挤在一起也只落一行；不同编号、不带编号照常各记各的', async () => {
    const texts = await Promise.all(Array.from({ length: 5 }, () => append({ requestId: 'round-2' })));
    assert.equal(texts.filter((x) => x.includes('没有再追加')).length, 4);
    await ok('ledger', entry);
    await ok('ledger', entry);
    assert.deepEqual(lines(LEDGER5).map((e) => e.requestId), ['round-1', 'round-2', undefined, undefined]);
  });

  test('编号只在这一章里算：别的章用同一个编号照记', async () => {
    await ok('ledger', { ...entry, target: 'chapter:3', requestId: 'round-1' });
    const all = lines(LEDGER3);
    assert.equal(all[all.length - 1].requestId, 'round-1');
  });

  test('履历里有读不懂的行、没有编号的旧行：照样认得出重发', async () => {
    t.write(LEDGER5, `{"v":1,"at":"2026-01-01T00:00:00+08:00","kind":"old"}\n这一行坏了\n${t.read(LEDGER5)}`);
    const n = t.read(LEDGER5);
    assert.match(await append(), /没有再追加/);
    assert.equal(t.read(LEDGER5), n);
  });

  test('编号是空的：拒，不当没给；别的动作不认它', async () => {
    await fails('ledger', { ...entry, requestId: ' ' }, 'requestId');
    await fails('ledger', { action: 'show', target: 'chapter:5', requestId: 'round-1' }, 'show 不认 requestId');
  });

  // 命令行 `--requestId 20261227` 会被转成数字：说类型不对，不说它「空」或「太长」；也不落盘。
  test('编号是数字：报应该是字符串，不多记', async () => {
    const raw = t.read(LEDGER5);
    const r = await bundle.tools.createNovelTools(ctx).invoke('ledger', { ...entry, requestId: 20261227 }, ctx);
    assert.deepEqual([r.ok, r.error], [false, 'requestId 应该是字符串。']);
    assert.equal(t.read(LEDGER5), raw);
  });
});

describe('show / list：当前状态现算', () => {
  test('show：每一类最新一条，对着的是不是此刻的正文；原样列出', async () => {
    const text = await ok('ledger', { action: 'show', target: 'chapter:2' });
    assert.match(text, /第 2 章「雨夜」的履历 · 此刻正文指纹 [0-9a-f]{16} · 共 2 条/);
    assert.match(text, /- humanize · done · .* · 之后正文改过/);
    assert.match(text, /- zhuque · high · .* · 对着此刻的正文 · 加权 41\.2%/);
    assert.ok(text.includes(QUOTE), text);
    const only = await ok('ledger', { action: 'show', target: 'chapter:2', kind: 'zhuque' });
    assert.match(only, /zhuque 共 1 条/);
    assert.doesNotMatch(only, /humanize/);
  });

  test('list：按 kind / status / changed / 章号区间筛', async () => {
    const all = await ok('ledger', { action: 'list' });
    assert.match(all, /章节履历：3 章有记录/);
    assert.match(all, /- chapter:2 雨夜 · humanize=done \S+ \S+ 改过 · zhuque=high \S+ \S+ 当前/);
    const high = await ok('ledger', { action: 'list', kind: 'zhuque', status: 'high' });
    assert.match(high, /筛出 1 章/);
    assert.match(high, /chapter:2 雨夜/);
    assert.doesNotMatch(high, /chapter:3/);
    const ranged = await ok('ledger', { action: 'list', kind: 'zhuque', from: 3, to: 3 });
    assert.match(ranged, /chapter:3 归途/);
    assert.doesNotMatch(ranged, /chapter:2/);
    await fails('ledger', { action: 'list', status: 'high' }, '要同时给 kind');
    await fails('ledger', { action: 'list', from: 5, to: 2 }, 'from（5）比 to（2）大');
  });

  test('正文改了：之前那条变成「之后正文改过」，changed=yes 筛得出来；改回去又算当前', async () => {
    const before = t.read(CH2);
    await ctx.workspace.write(CH2, { text: '雨下了一夜。他抬起头，看见了光。\n' }, { mode: 'overwrite', review: false });
    project.invalidate();
    const changed = await ok('ledger', { action: 'list', kind: 'zhuque', changed: 'yes' });
    assert.match(changed, /chapter:2 雨夜 · zhuque=high \S+ \S+ 改过/);
    assert.match(await ok('ledger', { action: 'show', target: 'chapter:2', kind: 'zhuque' }), /zhuque · high · .* · 之后正文改过/);
    await ctx.workspace.write(CH2, { text: before }, { mode: 'overwrite', review: false });
    project.invalidate();
    assert.match(await ok('ledger', { action: 'list', kind: 'zhuque', changed: 'no' }), /chapter:2 雨夜/);
  });

  test('作者手改坏的行跳过、说出来，不抛', async () => {
    t.write('.novelwarden/ledger/001-开端.jsonl', `${t.read('.novelwarden/ledger/001-开端.jsonl')}这一行坏了\n`);
    const text = await ok('ledger', { action: 'show', target: 'chapter:1' });
    assert.match(text, /共 6 条/);
    assert.match(text, /第 7 行读不懂，跳过了/);
  });
});

describe('边界：只追加、跟着正文走、不进历史与存档点', () => {
  test('write / edit 改不了履历', async () => {
    await fails('write', { target: LEDGER2, content: '{}', mode: 'overwrite' }, '只经 ledger 工具追加');
    await fails('write', { target: '.novelwarden/ledger/009.jsonl', content: '{}', mode: 'create' }, '只经 ledger 工具追加');
    await fails('edit', { target: LEDGER2, old: 'zhuque', new: 'x' }, '只经 ledger 工具追加');
  });

  test('不存历史版本，不进存档点，search 搜不到', async () => {
    assert.equal(t.has(`.novelwarden/history/${LEDGER2}`), false);
    const tracked = await bundle.checkpoints.trackedFiles(project);
    assert.ok(tracked.includes(CH2), tracked.join('\n'));
    assert.ok(!tracked.some((rel) => rel.includes('/ledger/')), tracked.join('\n'));
    const found = await ok('search', { pattern: '履历暗号' });
    assert.doesNotMatch(found, /ledger/);
  });

  test('改名时履历跟着正文走', async () => {
    await ok('rename', { target: 'chapter:2', name: '夜雨' });
    assert.equal(t.has(LEDGER2), false);
    assert.equal(lines('.novelwarden/ledger/002-夜雨.jsonl').length, 2);
    assert.match(await ok('ledger', { action: 'show', target: 'chapter:2' }), /第 2 章「夜雨」的履历 · .* · 共 2 条/);
  });
});
