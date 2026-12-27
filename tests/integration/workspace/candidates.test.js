/**
 * 候选稿的版本存储与隔离（workspace/candidates.ts、guard.ts、checkpoints.ts、gitSync.ts、watchPolicy.ts）。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 版本文件写下就不变，重新打开工程读得回来 | 两个审核员读同一版；重启后能续作 |
 * | 索引没换成的那一版不算数，也不会被后来的盖掉 | 写到一半断电 |
 * | 索引坏了：读得出多少算多少，一律不写 | 第 1 条容错，但不能照半份索引写回 |
 * | 同一份稿排队、不同稿互不等待 | 多个写手同时交稿 |
 * | 列目录、搜索、读写改名、存档点、Git、监听都碰不到 | 没核准的稿子不能被当成现在的书 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-开端.txt';
const TEXT = '\uFEFF第一段。\r\n\r\n第二段，暗号七七四九。\r\n';

let b;
let t;
let project;
let ws;

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    ws: './src/core/workspace/index.ts',
    store: './src/core/workspace/candidates.ts',
    checkpoints: './src/core/workspace/checkpoints.ts',
    gitSync: './src/core/workspace/gitSync.ts',
    watch: './src/core/watchPolicy.ts',
    db: './src/core/runtime/db.ts',
  });
  b.host.initHost(makeFakeHost({ name: 'standalone', settings: () => ({}) }).host);
  t = await makeTempProject(b.project, { prefix: 'candidates' });
  project = t.project;
  t.write(CH1, TEXT);
  ws = new b.ws.Workspace(project);
});

after(() => {
  if (t) cleanup(t.dir, b?.db);
});

const create = (text = TEXT) =>
  b.store.createCandidate(project, {
    mode: 'copy',
    base: { no: 1, title: '开端', relPath: CH1, fileHash: b.fsm.hash(TEXT), textHash: b.fsm.hash(TEXT.trim()), sync: 'none' },
    baseText: TEXT,
    text,
    at: '2026-12-27T10:00:00+08:00',
  });
const append = (id, text) => b.store.updateCandidate(project, id, (s) => s.append(text, { op: 'write', at: 't' }));
const relOf = (id, name) => `.novelwarden/candidates/${id}/${name}`;
const textOf = async (id, n, p = project) => b.store.readCandidateText(p, await b.store.readCandidate(p, id), n);

describe('版本只追加', () => {
  test('BOM、CRLF、首尾空白逐字存；交新版不改旧版的文件；重新打开工程读得回来', async () => {
    const { id } = await create();
    const v1 = fs.readFileSync(t.rel(relOf(id, 'v1.txt')));
    assert.deepEqual(v1, Buffer.from(TEXT, 'utf8'));
    const stat = fs.statSync(t.rel(relOf(id, 'v1.txt')));
    const v = await append(id, '改过的一版。\n');
    assert.equal(v.n, 2);
    assert.deepEqual(fs.readFileSync(t.rel(relOf(id, 'v1.txt'))), v1);
    assert.equal(fs.statSync(t.rel(relOf(id, 'v1.txt'))).ino, stat.ino);

    const again = b.project.NovelProject.open(t.dir);
    assert.equal(await textOf(id, 1, again), TEXT);
    assert.equal(await textOf(id, 2, again), '改过的一版。\n');
    assert.deepEqual((await b.store.readCandidate(again, id)).index.versions.map((x) => x.n), [1, 2]);
    // 临时文件都收干净了。
    assert.deepEqual(fs.readdirSync(t.rel(`.novelwarden/candidates/${id}`)).sort(), ['base.txt', 'index.json', 'v1.txt', 'v2.txt']);
  });

  test('写了版本文件、索引没换成：那一版不算数，后来的也不盖它', async () => {
    const { id } = await create();
    t.write(relOf(id, 'v2.txt'), '断电前写下的半路稿');
    assert.deepEqual((await b.store.readCandidate(project, id)).index.versions.map((x) => x.n), [1]);
    await assert.rejects(textOf(id, 2), /没有 candidate:.*@2 这一版/);
    const v = await append(id, '重新交的');
    assert.equal(v.n, 3);
    assert.equal(t.read(relOf(id, 'v2.txt')), '断电前写下的半路稿');
    assert.equal(await textOf(id, 3), '重新交的');
  });

  test('索引换不成：抛错，当前版本不变，再交一次照样成', async () => {
    const { id } = await create();
    const abs = t.rel(relOf(id, 'index.json'));
    const good = fs.readFileSync(abs);
    await assert.rejects(
      b.store.updateCandidate(project, id, async (s) => {
        // 索引的位置上换成一个目录：改名盖不过去。
        fs.rmSync(abs);
        fs.mkdirSync(path.join(abs, 'x'), { recursive: true });
        try {
          return await s.append('写不成的一版', { op: 'write', at: 't' });
        } finally {
          fs.rmSync(abs, { recursive: true });
          fs.writeFileSync(abs, good);
        }
      })
    );
    assert.deepEqual((await b.store.readCandidate(project, id)).index.versions.map((x) => x.n), [1]);
    assert.equal(await textOf(id, (await append(id, '这回成了')).n), '这回成了');
  });

  test('版本文件被手改过：报出来，不当成原来那一版（只改换行也认得出）', async () => {
    const { id } = await create();
    t.write(relOf(id, 'v1.txt'), TEXT.replace(/\r\n/g, '\n'));
    await assert.rejects(textOf(id, 1), /被改过/);
  });

  test('超过 2 MB 不收', async () => {
    const { id } = await create();
    await assert.rejects(append(id, 'a'.repeat(2 * 1024 * 1024 + 1)), /2 MB/);
    assert.equal((await b.store.readCandidate(project, id)).index.versions.length, 1);
  });

  test('普通目录里建不了，也不替它建出元数据目录', async () => {
    const dir = fs.mkdtempSync(path.join(t.dir, 'plain-'));
    const plain = b.project.NovelProject.open(dir);
    await assert.rejects(b.store.createCandidate(plain, { mode: 'copy', base: {}, text: '', at: 't' }), /还不是小说工程/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});

describe('索引坏了：能读多少读多少，不写', () => {
  for (const [name, spoil] of [
    ['半截 JSON', (raw) => raw.slice(0, raw.length / 2)],
    ['少了一项', (raw) => JSON.stringify({ ...JSON.parse(raw), state: undefined })],
  ]) {
    test(name, async () => {
      const { id } = await create();
      await append(id, '第二版');
      const broken = spoil(t.read(relOf(id, 'index.json')));
      t.write(relOf(id, 'index.json'), broken);
      const record = await b.store.readCandidate(project, id);
      assert.ok(record.damaged);
      assert.deepEqual(record.numbers, [1, 2]);
      assert.equal(await textOf(id, 1), TEXT);
      assert.equal(await textOf(id, 2), '第二版');
      await assert.rejects(append(id, '第三版'), /索引坏了/);
      assert.equal(t.read(relOf(id, 'index.json')), broken);
      assert.equal(t.has(relOf(id, 'v3.txt')), false);
      assert.ok((await b.store.listCandidates(project)).some((r) => r.id === id && r.damaged));
    });
  }

  test('索引没了也一样', async () => {
    const { id } = await create();
    t.remove(relOf(id, 'index.json'));
    assert.equal(await textOf(id, 1), TEXT);
    await assert.rejects(append(id, 'x'), /索引坏了/);
  });
});

describe('排队', () => {
  test('同一份稿一个接一个，不丢版本；一次失败不挡住后面的', async () => {
    const { id } = await create();
    const all = await Promise.allSettled([
      append(id, '甲'),
      b.store.updateCandidate(project, id, async () => {
        throw new Error('中途出错');
      }),
      append(id, '乙'),
      append(id, '丙'),
    ]);
    assert.deepEqual(all.map((r) => (r.status === 'fulfilled' ? r.value.n : 'x')), [2, 'x', 3, 4]);
  });

  test('另一份稿不等它', async () => {
    const a = await create();
    const z = await create();
    let release;
    const held = b.store.updateCandidate(project, a.id, () => new Promise((r) => (release = r)));
    assert.equal((await append(z.id, '先交完了')).n, 2);
    release();
    await held;
  });
});

describe('隔离', () => {
  let id;
  before(async () => {
    ({ id } = await create('候选稿里才有的暗号：九九八十一。\n'));
  });

  test('列目录、搜索看不见；读当不存在；写、改名、复制、删都拒', async () => {
    const rel = relOf(id, 'v1.txt');
    assert.ok(!(await ws.list('.novelwarden')).some((e) => e.name === 'candidates'));
    const found = await ws.search('九九八十一');
    assert.deepEqual(found.hits, []);
    await assert.rejects(ws.read(rel), (e) => e.code === 'notFound');
    const bytes = fs.readFileSync(t.rel(rel));
    await assert.rejects(ws.write(rel, { text: 'x' }, { mode: 'overwrite', review: false }), (e) => e.code === 'protected');
    await assert.rejects(ws.write(relOf(id, 'v9.txt'), { text: 'x' }), (e) => e.code === 'protected');
    await assert.rejects(ws.edit(rel, [{ old: '暗号', new: 'x' }]), (e) => e.code === 'notFound');
    await assert.rejects(ws.move(rel, 'chapters/002-偷渡.txt'), (e) => e.code === 'protected');
    await assert.rejects(ws.move(CH1, relOf(id, 'v9.txt')), (e) => e.code === 'protected');
    await assert.rejects(ws.copy(rel, 'chapters/002-偷渡.txt'), (e) => e.code === 'protected');
    await assert.rejects(ws.remove('.novelwarden/candidates'), (e) => e.code === 'protected');
    assert.deepEqual(fs.readFileSync(t.rel(rel)), bytes);
  });

  test('不进存档点，章节列表与字数不受影响', async () => {
    assert.deepEqual((await b.checkpoints.trackedFiles(project)).filter((r) => r.includes('candidates')), []);
    project.invalidate();
    assert.deepEqual((await project.listChapters()).map((c) => c.relPath), [CH1]);
  });

  test('不进 Git：自动同步的禁入名单，外加目录自带的忽略规则；写下时不惊动界面', () => {
    for (const dir of ['.novelwarden', '.novelforge', '.novel']) {
      assert.equal(b.gitSync.isForbiddenInternalPath(dir, `${dir}/candidates/abc123/v1.txt`), true);
      assert.equal(b.watch.shouldIgnoreChange(`${dir}/candidates/abc123/v1.txt`), true);
    }
    assert.equal(b.gitSync.isForbiddenInternalPath('.novelwarden', 'chapters/candidates/001.txt'), false);
    assert.equal(b.watch.shouldIgnoreChange('chapters/candidates/001.txt'), false);
    assert.equal(t.read('.novelwarden/candidates/.gitignore'), '*\n');
  });

  test('旧元数据目录里就地建，不触发迁移', async () => {
    const old = await makeTempProject(b.project, { prefix: 'candidates-old' });
    try {
      fs.renameSync(old.rel('.novelwarden'), old.rel('.novelforge'));
      const p = b.project.NovelProject.open(old.dir);
      const { id: oldId } = await b.store.createCandidate(p, {
        mode: 'new',
        base: { no: 1, title: '', relPath: 'chapters/001.txt', fileHash: 'absent' },
        text: '',
        at: 't',
      });
      assert.ok(old.has(`.novelforge/candidates/${oldId}/index.json`));
      assert.equal(old.has('.novelwarden'), false);
      await assert.rejects(new b.ws.Workspace(p).read(`.novelforge/candidates/${oldId}/v1.txt`), (e) => e.code === 'notFound');
    } finally {
      cleanup(old.dir, b.db);
    }
  });
});
