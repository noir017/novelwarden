/**
 * 作者直接放进 `chapters/` 的 GBK 正文（中文 txt 常见），真临时工程：读得对，改过之后旧文还在（第 3 条）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 章节扫描、给模型看的正文、字数都是解出来的中文 | 按 UTF-8 读是一屏乱码，模型照着乱码整理细纲 |
 * | 接着写、定点替换、编辑器保存、全书替换之后，旧文一字不差，文件成了 UTF-8 | 写盘按 UTF-8，读错了就把乱码存回去，原文没了 |
 * | 读到的指纹拿去写不会自己撞冲突；别处真改过照样拦、交回的是中文 | 读的那条路早就认 GBK，写的守卫按 UTF-8 算，永远对不上 |
 * | 改之前那一版按原字节存着，撤销、退回存档点放得回原字节 | 转成 UTF-8 是写回时才发生的 |
 * | 坏了一两个字节的 UTF-8 稿子照 UTF-8 读 | 整份当成 GBK 解，一写回就全毁了 |
 */
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { gbk } = require('../../helpers/gbk');

const CH = 'chapters/001-雪夜.txt';
const PLOT = '.novelwarden/summaries/001-雪夜.md';
const TEXT = '雪下了一夜。\r\n\r\n林昭推开门，院子里站着一个人。\r\n';
/** 读出来的样子：不是 UTF-8 的统一成 `\n`。 */
const READ = TEXT.replace(/\r\n/g, '\n');

let bundle;
let t;
let project;
let ws;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    ws: './src/core/workspace/index.ts',
    checkpoints: './src/core/workspace/checkpoints.ts',
    journal: './src/core/workspace/journal.ts',
    undo: './src/core/features/agentUndo.ts',
    restore: './src/core/features/checkpoint.ts',
    accept: './src/core/generation/accept.ts',
    editing: './src/core/files/fileEditing.ts',
    bookFind: './src/core/views/bookFind.ts',
    bookReplace: './src/core/features/bookReplace.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'gbk-chapter', title: '旧稿' });
  project = t.project;
  ws = new bundle.ws.Workspace(project);
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

const put = (bytes) => {
  fs.writeFileSync(t.rel(CH), bytes);
  project.invalidate();
};
const bytesNow = () => fs.readFileSync(t.rel(CH));

beforeEach(() => {
  t.write(PLOT, '## 梗概\n\n雪夜来客。\n\n## 关键事件\n\n- 来客\n');
  put(gbk(TEXT));
});

test('章节扫描与读正文：字数、内容都是中文，与读文件给的一致', async () => {
  const [chapter] = await project.listChapters();
  assert.equal(await project.readChapterText(chapter), READ.trim());
  assert.equal(chapter.wordCount, 18);
  assert.equal(chapter.contentHash, bundle.fsm.hash((await ws.read(CH)).text.trim()));
  assert.equal((await ws.read(CH)).text, READ);
});

test('接着写：旧文一字不差，新的一段接在后面，改之前那一版按原字节存着', async () => {
  await bundle.accept.acceptManuscript(project, { kind: 'manuscript', plotRelPath: PLOT }, '那人没有回头。', { writeMode: 'continue' });
  assert.equal(t.read(CH), `${READ.trim()}\n\n那人没有回头。\n`);
  const dir = t.rel(`.novelwarden/history/${CH}`);
  const kept = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => fs.readFileSync(`${dir}/${f}`));
  assert.ok(kept.some((b) => b.equals(gbk(TEXT))), '历史里没有原字节');
});

test('定点替换：只换那几个字', async () => {
  await ws.edit(CH, [{ old: '一个人', new: '两个人' }]);
  assert.equal(t.read(CH), READ.replace('一个人', '两个人'));
});

describe('编辑器保存', () => {
  test('打开、改、存：不撞冲突', async () => {
    const file = await bundle.editing.readFileForEditor(t.dir, CH);
    await bundle.editing.writeFileFromEditor(t.dir, CH, `${file.text}他认得那个背影。\n`, file.hash);
    assert.equal(t.read(CH), `${READ}他认得那个背影。\n`);
  });

  test('这期间别处改过：照样拦，交回的磁盘版本是中文', async () => {
    const file = await bundle.editing.readFileForEditor(t.dir, CH);
    put(gbk('别处改过的一版。\n'));
    await assert.rejects(bundle.editing.writeFileFromEditor(t.dir, CH, '我的一版', file.hash), (err) => {
      assert.equal(err.name, 'FileConflictError');
      assert.equal(err.diskText, '别处改过的一版。\n');
      return true;
    });
    assert.deepEqual(bytesNow(), gbk('别处改过的一版。\n'));
  });
});

test('全书替换：换得成，别的字不动', async () => {
  const query = { query: '林昭', replacement: '林晚', scopes: ['chapter'] };
  const { files } = await bundle.bookFind.searchBook(project, query);
  const out = await bundle.bookReplace.replaceInBook(project, {
    ...query,
    files: files.map((f) => ({ path: f.path, hash: f.hash, hits: f.hits.map((x) => ({ start: x.start, end: x.end })) })),
    dirty: [],
  });
  assert.deepEqual(out.skipped, []);
  assert.equal(t.read(CH), READ.replace('林昭', '林晚'));
});

test('撤销外部 agent 的一步：放回原字节', async () => {
  const journal = new bundle.journal.ChangeJournal(project, 'Agent：测试 之前');
  await bundle.journal.withJournal(journal, () => ws.edit(CH, [{ old: '一个人', new: '两个人' }]));
  const out = await bundle.undo.undoAgentStep(project, await journal.finish(), { busy: false, label: '测试' });
  assert.deepEqual(out.skipped, []);
  assert.deepEqual(bytesNow(), gbk(TEXT));
});

test('退回存档点：此刻是另一份 GBK 稿也放得回原字节', async () => {
  const { id } = await bundle.checkpoints.createCheckpoint(project, { note: '', auto: false });
  put(gbk('换成了另一份旧稿。\n'));
  const diff = await bundle.checkpoints.diffCheckpoint(project, id);
  const entry = diff.entries.find((e) => e.path === CH);
  const out = await bundle.restore.restoreCheckpoint(
    project,
    { id, paths: [CH], trash: [], expect: { [CH]: entry.hashNow }, dirty: [] },
    { busy: false }
  );
  assert.deepEqual(out.skipped, []);
  assert.deepEqual(bytesNow(), gbk(TEXT));
});

test('UTF-8 的稿子末尾断在半个字上：照 UTF-8 读，接着写不把前面的写坏', async () => {
  put(Buffer.from(READ.trim(), 'utf8').subarray(0, -1));
  await ws.write(CH, { text: '那人没有回头。' }, { mode: 'append' });
  assert.ok(t.read(CH).startsWith('雪下了一夜。\n\n林昭推开门，院子里站着一个人'), t.read(CH));
});
