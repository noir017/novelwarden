/**
 * 外部 agent 一步的改动账（`workspace/journal.ts`）与撤销（`features/agentUndo.ts`）：真临时工程。
 *
 * 守的是「按文件记、记得准、退得回」：
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 账外的写 | 不在 `withJournal` 里（作者自己的保存）什么都不记——同时在跑也不串 |
 * | 改 / 建 / 删 / 搬 | 状态对、改之前那一版存进历史版本（带备注）、指纹与字数对；回收站那一头不记 |
 * | 前后一样、建了又删 | 不算改动 |
 * | 不是创作产物 | 工程根下随手记的笔记也存一版（`anyKind`），撤销得了 |
 * | 两个进度 | 推之前与之后都记；撤销只在之后没再推过时放回 |
 * | 撤销 | 改的放回、建的进回收站、删的建回来；之后又改过 / 编辑器里没保存 / 旧版没存下的跳过并说为什么；撤销本身也存一版 |
 * | 撤销带批注的一步 | agent 改了有批注的正文、处理完删了批注：正文与批注文件都放回，一份不跳（批注跟着挪不能让批注文件撞上乐观锁） |
 * | 结了账 | 之后再碰不记 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
const dirs = [];

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    history: './src/core/workspace/history.ts',
    journal: './src/core/workspace/journal.ts',
    undo: './src/core/features/agentUndo.ts',
    fsUtil: './src/core/model/fs.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
});

after(() => {
  for (const d of dirs) cleanup(d);
});

async function fresh(prefix) {
  const t = await makeTempProject(bundle.project, { prefix });
  dirs.push(t.dir);
  return { t, project: t.project, ws: new bundle.ws.Workspace(t.project) };
}

/** 在一本账下跑 `fn`，结账返回。 */
async function step(project, fn, note = 'Agent：测试 之前') {
  const journal = new bundle.journal.ChangeJournal(project, note);
  await bundle.journal.withJournal(journal, fn);
  return journal.finish();
}

const CHAPTER = 'chapters/001-雪夜.md';
const CARD = '.novelwarden/characters/林昭.md';

describe('记账', () => {
  let t;
  let project;
  let ws;
  let r;
  before(async () => {
    ({ t, project, ws } = await fresh('journal'));
    t.write(CHAPTER, '# 雪夜\n\n雪下了一夜。\n');
    t.write('.novelwarden/world.md', '# 世界观\n\n北境。\n');
    t.write('笔记.md', '随手记\n');
    t.write('不动.md', '原样\n');
    project.invalidate();
    r = await step(project, async () => {
      await ws.write(CHAPTER, { text: '# 雪夜\n\n雪下了三天三夜。\n' }, { mode: 'overwrite', review: false });
      await ws.write(CARD, { text: '---\nname: 林昭\n---\n\n# 林昭\n' }, { mode: 'create' });
      await ws.remove('.novelwarden/world.md');
      await ws.write('笔记.md', { text: '改过的随手记\n' }, { mode: 'overwrite', review: false });
      // 前后一样：写了两遍，最后回到原样。
      await ws.write('不动.md', { text: '中间\n' }, { mode: 'overwrite', review: false });
      await ws.write('不动.md', { text: '原样\n' }, { mode: 'overwrite', review: false });
      // 建了又删。
      await ws.write('临时.md', { text: 'x\n' }, { mode: 'create' });
      await ws.remove('临时.md');
    });
  });

  const byPath = (p) => r.files.find((f) => f.path === p);

  test('改过的：状态、改之前那一版、指纹、字数', async () => {
    const f = byPath(CHAPTER);
    assert.equal(f.status, 'modified');
    assert.equal(await bundle.history.readSnapshot(project, CHAPTER, f.before), '# 雪夜\n\n雪下了一夜。\n');
    assert.equal(f.after, bundle.fsUtil.hash(t.read(CHAPTER)));
    assert.ok(f.wordsAfter > f.wordsBefore, JSON.stringify(f));
  });

  test('改之前那一版在「版本」侧栏里带着备注', async () => {
    const listed = await bundle.history.listSnapshots(project, CHAPTER);
    assert.equal(listed.find((v) => v.id === byPath(CHAPTER).before).note, 'Agent：测试 之前');
  });

  test('新建的：没有旧版，有指纹', () => {
    const f = byPath(CARD);
    assert.equal(f.status, 'created');
    assert.equal(f.before, undefined);
    assert.ok(f.after);
  });

  test('删掉的：记在原路径上，回收站那一头不记', () => {
    const f = byPath('.novelwarden/world.md');
    assert.equal(f.status, 'deleted');
    assert.ok(f.before);
    assert.equal(f.after, undefined);
    assert.ok(!r.files.some((x) => x.path.includes('.trash')), JSON.stringify(r.files.map((x) => x.path)));
  });

  test('不是创作产物的也存了一版', () => {
    const f = byPath('笔记.md');
    assert.equal(f.status, 'modified');
    assert.ok(f.before);
  });

  test('前后一样、建了又删的不算改动', () => {
    assert.equal(byPath('不动.md'), undefined);
    assert.equal(byPath('临时.md'), undefined);
  });

  test('结了账之后再写，不记', async () => {
    const journal = new bundle.journal.ChangeJournal(project, 'x');
    let late;
    await bundle.journal.withJournal(journal, async () => {
      late = () => ws.write('之后.md', { text: 'y\n' }, { mode: 'create' });
    });
    await journal.finish();
    await bundle.journal.withJournal(journal, () => late());
    assert.deepEqual((await journal.finish()).files, []);
  });
});

describe('账外的写不记', () => {
  test('同时在跑的另一条异步链（作者自己保存）不串进来', async () => {
    const { t, project, ws } = await fresh('journalOutside');
    t.write('a.md', 'a\n');
    t.write('b.md', 'b\n');
    project.invalidate();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const pending = step(project, async () => {
      await ws.write('a.md', { text: 'a2\n' }, { mode: 'overwrite', review: false });
      await gate;
    });
    // 账还开着的时候，账外改另一份。
    await ws.write('b.md', { text: 'b2\n' }, { mode: 'overwrite', review: false });
    release();
    const r = await pending;
    assert.deepEqual(r.files.map((f) => f.path), ['a.md']);
  });
});

describe('搬家', () => {
  test('记成一条改名：新路径、原路径，只改名的不算改了内容', async () => {
    const { t, project, ws } = await fresh('journalMove');
    t.write('甲.md', '内容\n');
    project.invalidate();
    const r = await step(project, () => ws.move('甲.md', '乙.md'));
    assert.deepEqual(
      r.files.map((f) => [f.path, f.status, f.from, f.edited]),
      [['乙.md', 'moved', '甲.md', undefined]]
    );
  });

  test('同一步里接连改了两次名：记成从最初的名字改到最后的名字', async () => {
    const { t, project, ws } = await fresh('journalMoveTwice');
    t.write('甲.md', '内容\n');
    project.invalidate();
    const r = await step(project, async () => {
      await ws.move('甲.md', '乙.md');
      await ws.move('乙.md', '丙.md');
    });
    assert.deepEqual(
      r.files.map((f) => [f.path, f.status, f.from]),
      [['丙.md', 'moved', '甲.md']]
    );
  });

  test('改了名又改了内容：撤销时改回原名，内容也放回', async () => {
    const { t, project, ws } = await fresh('journalMoveEdit');
    t.write('甲.md', '原来\n');
    project.invalidate();
    const r = await step(project, async () => {
      await ws.move('甲.md', '乙.md');
      await ws.write('乙.md', { text: 'agent 改的\n' }, { mode: 'overwrite', review: false });
    });
    assert.deepEqual(
      r.files.map((f) => [f.path, f.status, f.edited]),
      [['乙.md', 'moved', true]]
    );
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.deepEqual(out.skipped, []);
    assert.equal(t.read('甲.md'), '原来\n');
    assert.equal(t.has('乙.md'), false);
  });

  test('改名之后又被改过：不搬、不盖', async () => {
    const { t, project, ws } = await fresh('journalMoveChanged');
    t.write('甲.md', '内容\n');
    project.invalidate();
    const r = await step(project, () => ws.move('甲.md', '乙.md'));
    t.write('乙.md', '作者后来改的\n');
    project.invalidate();
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.deepEqual(out.skipped.map((s) => [s.path, s.reason]), [['乙.md', 'changed']]);
    assert.equal(t.read('乙.md'), '作者后来改的\n');
    assert.equal(t.has('甲.md'), false);
  });

  test('撤销搬家：改回原名，一份不进回收站、不跳过', async () => {
    const { t, project, ws } = await fresh('journalMoveUndo');
    t.write('甲.md', '内容\n');
    project.invalidate();
    const r = await step(project, () => ws.move('甲.md', '乙.md'));
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.deepEqual(out.skipped, []);
    assert.deepEqual(out.trashed, []);
    assert.equal(t.read('甲.md'), '内容\n');
    assert.equal(t.has('乙.md'), false);
  });

  test('撤销章节改名：正文与跟着搬的细纲都改回原名', async () => {
    const { t, project, ws } = await fresh('journalMoveChapterUndo');
    t.write('chapters/001-雪夜.txt', '雪下了一夜。\n');
    t.write('.novelwarden/summaries/001-雪夜.md', '## 梗概\n\n下雪。\n');
    project.invalidate();
    const r = await step(project, () => ws.move('chapters/001-雪夜.txt', 'chapters/001-大雪.txt'));
    assert.ok(t.has('.novelwarden/summaries/001-大雪.md'), '细纲跟着搬了');
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.deepEqual(out.skipped, [], JSON.stringify(out.skipped));
    assert.deepEqual(out.trashed, []);
    assert.equal(t.read('chapters/001-雪夜.txt'), '雪下了一夜。\n');
    assert.equal(t.read('.novelwarden/summaries/001-雪夜.md'), '## 梗概\n\n下雪。\n');
    assert.equal(t.has('chapters/001-大雪.txt'), false);
    assert.equal(t.has('.novelwarden/summaries/001-大雪.md'), false);
  });
});

describe('全文大纲进度', () => {
  test('推了就记推之前与之后；撤销时放回', async () => {
    const { project, ws } = await fresh('journalMarks');
    const r = await step(project, async () => {
      await ws.writeGlobalSummary('全书。', 3);
    });
    assert.deepEqual(r.marks.before, {});
    assert.deepEqual(r.marks.after, { globalSummaryThrough: 3 });
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.equal(out.marks, 'restored');
    const m = await project.readManifest();
    assert.equal(m.globalSummaryThrough, undefined);
  });

  test('之后又推过：不动', async () => {
    const { project, ws } = await fresh('journalMarksMoved');
    const r = await step(project, () => ws.writeGlobalSummary('前1章。', 1));
    await ws.writeGlobalSummary('前2章。', 2);
    const out = await bundle.undo.undoAgentStep(project, r, { busy: false, label: '测试' });
    assert.equal(out.marks, 'moved');
    assert.equal((await project.readManifest()).globalSummaryThrough, 2);
  });
});

describe('撤销', () => {
  let t;
  let project;
  let ws;
  let r;
  let out;
  before(async () => {
    ({ t, project, ws } = await fresh('undo'));
    t.write(CHAPTER, '# 雪夜\n\n雪下了一夜。\n');
    t.write('.novelwarden/world.md', '# 世界观\n\n北境。\n');
    t.write('改过又被改.md', '原来\n');
    t.write('编辑器开着.md', '原来\n');
    project.invalidate();
    r = await step(project, async () => {
      await ws.write(CHAPTER, { text: '# 雪夜\n\n雪下了三天三夜。\n' }, { mode: 'overwrite', review: false });
      await ws.write(CARD, { text: '---\nname: 林昭\n---\n\n# 林昭\n' }, { mode: 'create' });
      await ws.remove('.novelwarden/world.md');
      await ws.write('改过又被改.md', { text: 'agent 改的\n' }, { mode: 'overwrite', review: false });
      await ws.write('编辑器开着.md', { text: 'agent 改的\n' }, { mode: 'overwrite', review: false });
    });
    // 那一步之后，作者又改了一份。
    t.write('改过又被改.md', '作者后来改的\n');
    project.invalidate();
    out = await bundle.undo.undoAgentStep(project, r, { busy: false, dirty: ['编辑器开着.md'], label: '测试' });
  });

  test('改过的放回改之前那一版', () => {
    assert.equal(t.read(CHAPTER), '# 雪夜\n\n雪下了一夜。\n');
    assert.ok(out.restored.includes(CHAPTER));
  });

  test('新建的搬进回收站', () => {
    assert.equal(t.has(CARD), false);
    assert.ok(out.trashed.includes(CARD));
    assert.ok(fs.existsSync(t.rel('.novelwarden/.trash', CARD)));
  });

  test('删掉的建回来', () => {
    assert.equal(t.read('.novelwarden/world.md'), '# 世界观\n\n北境。\n');
  });

  test('之后又被改过的不盖', () => {
    assert.equal(t.read('改过又被改.md'), '作者后来改的\n');
    assert.ok(out.skipped.some((s) => s.path === '改过又被改.md' && s.reason === 'changed'), JSON.stringify(out.skipped));
  });

  test('编辑器里有没保存的修改的跳过', () => {
    assert.equal(t.read('编辑器开着.md'), 'agent 改的\n');
    assert.ok(out.skipped.some((s) => s.path === '编辑器开着.md' && s.reason === 'dirty'), JSON.stringify(out.skipped));
  });

  test('agent 写的那一版也存了一版，撤销本身退得回来', async () => {
    const listed = await bundle.history.listSnapshots(project, CHAPTER);
    const undone = listed.find((v) => v.note === '撤销「测试」之前');
    assert.ok(undone, JSON.stringify(listed));
    assert.equal(await bundle.history.readSnapshot(project, CHAPTER, undone.id), '# 雪夜\n\n雪下了三天三夜。\n');
  });

  test('汇总那一句说清放回几份、跳过几份', () => {
    const text = bundle.undo.describeUndo(out);
    assert.ok(text.includes('已放回 2 份，搬进回收站 1 份'), text);
    assert.ok(text.includes('跳过 2 份'), text);
  });

  test('有任务在跑：什么都不动', async () => {
    const again = await bundle.undo.undoAgentStep(project, r, { busy: true, label: '测试' });
    assert.ok(again.refused);
    assert.equal(again.restored.length, 0);
  });

  test('改之前那一版没存下的：跳过并说为什么', async () => {
    const out2 = await bundle.undo.undoAgentStep(
      project,
      { files: [{ path: '改过又被改.md', status: 'modified', unsaved: '超过 2 MB', after: bundle.fsUtil.hash(t.read('改过又被改.md')) }] },
      { busy: false, label: '测试' }
    );
    assert.deepEqual(out2.skipped, [{ path: '改过又被改.md', reason: 'unsaved', detail: '超过 2 MB' }]);
  });
});

describe('撤销带批注的一步', () => {
  test('agent 改了有批注的正文、处理完删了批注：正文与批注文件都放回，一份不跳', async () => {
    const { t, project, ws } = await fresh('undo-ann');
    const body = '# 雪夜\n\n雪下了一夜。\n\n她摸出五枚旧金币。\n';
    t.write(CHAPTER, body);
    project.invalidate();
    const ann = project.annotationPathFor(CHAPTER);
    const at = body.indexOf('金币');
    t.write(ann, `---\nnextId: 2\n---\n\n# 批注：${CHAPTER}\n\n## a1 · 修改\n> 金币\n- 位置：${at}-${at + 2}\n\n换成铜钱\n`);
    const annBefore = t.read(ann);
    const r = await step(project, async () => {
      await ws.write(CHAPTER, { text: body.replace('雪下了一夜。', '雪下了三天三夜。').replace('金币', '黄铜钱') }, { mode: 'overwrite', review: false });
      const raw = t.read(ann);
      assert.match(raw, /^> 黄铜钱$/m);
      await ws.write(ann, { text: raw.replace(/\n## a1[\s\S]*$/, '\n') }, { mode: 'overwrite', review: false });
    });
    assert.deepEqual(r.files.map((f) => f.path).sort(), [ann, CHAPTER].sort());
    assert.doesNotMatch(t.read(ann), /^## a1/m);
    // 账上按路径排，批注文件碰巧在前；正文排在前面也得放得回来（存档点那边的清单就不按这个排）。
    const chapterFirst = { ...r, files: [...r.files].sort((a) => (a.path === CHAPTER ? -1 : 1)) };
    const out = await bundle.undo.undoAgentStep(project, chapterFirst, { busy: false, label: '测试' });
    assert.deepEqual(out.skipped, []);
    assert.equal(t.read(CHAPTER), body);
    assert.equal(t.read(ann), annBefore);
  });
});
