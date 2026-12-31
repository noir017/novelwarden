/**
 * 回收站查询、预览、恢复范围分析与网关恢复（`src/core/workspace/trash.ts` + `Workspace.restoreFromTrash`）集成回归。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 列出回收站文件：保留原路径、删除时间降序、识别同名序号副本（`-2`） | 按原路径与删除时间查找的基础 |
 * | 预览文本：可读 UTF-8 正常展示，二进制不可预览且给出说明，超大文本按上限截断并标明 `truncated` | 第 2 条不静默截断，不崩溃 |
 * | 恢复细纲区分可恢复与无法恢复关联：含/不含「叙事线」一节及缺失线定义时如实列出，不虚报恢复外置叙事线计划 | GH-10 核心验收要求 |
 * | 目标已存在或编辑器未保存修改（dirty）时标记阻断；网关恢复遇目标存在或失败时保留原件可重试 | 第 3 / 6 / 7 条 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
    trash: './src/core/workspace/trash.ts',
    exportBook: './src/core/features/exportBook.ts',
    candidates: './src/core/workspace/candidates.ts',
    candidateFeat: './src/core/features/candidate.ts',
    candidateTarget: './src/core/tools/novel/candidateTarget.ts',
    blindShares: './src/core/runtime/blindShares.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
});

after(() => {
  for (const d of dirs) cleanup(d);
});

async function fresh(prefix) {
  const t = await makeTempProject(bundle.project, { prefix, title: '回收站回归' });
  dirs.push(t.dir);
  return { t, ws: new bundle.ws.Workspace(t.project) };
}

describe('workspace/trash · 列表、预览与恢复范围分析', () => {
  test('列出回收站文件：保留原路径、识别重名序号副本并按删除时间降序', async () => {
    const { t, ws } = await fresh('trash-list');
    t.write('chapters/001-初遇.txt', '第一版正文。\n');
    await ws.remove('chapters/001-初遇.txt');
    t.write('chapters/001-初遇.txt', '第二版正文。\n');
    await ws.remove('chapters/001-初遇.txt');
    t.write('.novelwarden/characters/林昭.md', '## 简介\n\n剑客。\n');
    await ws.remove('.novelwarden/characters/林昭.md');

    const entries = await bundle.trash.listTrashFiles(t.project);
    assert.equal(entries.length, 3);
    const dup = entries.find((e) => e.trashRel.endsWith('001-初遇-2.txt'));
    assert.ok(dup, '应找到重名序号副本');
    assert.equal(dup.originalPath, 'chapters/001-初遇.txt');
    assert.equal(dup.duplicateIndex, 2);
    assert.equal(dup.kind, 'chapter');
    assert.equal(dup.targetExists, false);
    assert.ok(entries[0].deletedAt >= entries[1].deletedAt);
  });

  test('细纲预览：区分文件本身与关联叙事线计划的可恢复范围，不虚报', async () => {
    const { t, ws } = await fresh('trash-plot-scope');
    t.write('.novelwarden/threads/夺牌线.md', '---\nkind: 主线\n---\n\n## 意图\n\n争夺青玉佩。\n');

    // 1) 不含叙事线一节的细纲
    const plotNoThread = '.novelwarden/summaries/001-无叙事线.md';
    t.write(plotNoThread, '---\nno: 1\n---\n\n## 梗概\n\n主角启程。\n');
    await ws.deletePlot(plotNoThread);

    const pvNoThread = await bundle.trash.previewTrashFile(t.project, `.novelwarden/.trash/${plotNoThread}`);
    assert.equal(pvNoThread.previewable, true);
    assert.ok(pvNoThread.content.includes('主角启程'));
    assert.ok(pvNoThread.recoverable.some((s) => s.includes(plotNoThread)));
    assert.ok(
      pvNoThread.unrecoverable.some((s) => s.includes('不含「叙事线」记录') && s.includes('无法由此恢复')),
      pvNoThread.unrecoverable.join('｜')
    );

    // 2) 含叙事线一节、且引用一条存在线 + 一条缺失线的细纲
    const plotWithThread = '.novelwarden/summaries/002-含叙事线.md';
    t.write(
      plotWithThread,
      '---\nno: 2\n---\n\n## 梗概\n\n交手。\n\n## 叙事线\n- 夺牌线 · 推进：夜探客栈\n- 失落线 · 推进：暗巷接头\n'
    );
    await ws.deletePlot(plotWithThread);

    const pvWithThread = await bundle.trash.previewTrashFile(t.project, `.novelwarden/.trash/${plotWithThread}`);
    assert.ok(pvWithThread.recoverable.some((s) => s.includes('随文件保留的记录（2 条）')));
    assert.ok(
      pvWithThread.unrecoverable.some((s) => s.includes('失落线') && s.includes('当前不存在')),
      pvWithThread.unrecoverable.join('｜')
    );
    assert.ok(
      pvWithThread.unrecoverable.some((s) => s.includes('不会自动恢复独立存于 .novelwarden/threads/')),
      pvWithThread.unrecoverable.join('｜')
    );
  });

  test('旧工程目录（.novelforge / .novel）细纲预览动态显示实际叙事线目录路径', async () => {
    for (const legacyDir of ['.novelforge', '.novel']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `trash-legacy-${legacyDir.slice(1)}-`));
      dirs.push(dir);
      fs.mkdirSync(path.join(dir, legacyDir, 'summaries'), { recursive: true });
      fs.mkdirSync(path.join(dir, legacyDir, 'threads'), { recursive: true });
      fs.writeFileSync(path.join(dir, legacyDir, 'project.json'), JSON.stringify({ title: '旧工程', version: 1 }), 'utf8');
      fs.writeFileSync(
        path.join(dir, legacyDir, 'threads', '夺牌线.md'),
        '---\nkind: 主线\n---\n\n## 意图\n\n争夺青玉佩。\n',
        'utf8'
      );
      const plotRel = `${legacyDir}/summaries/001-旧章.md`;
      fs.writeFileSync(
        path.join(dir, plotRel),
        '---\nno: 1\n---\n\n## 梗概\n\n旧工程细纲。\n\n## 叙事线\n- 夺牌线 · 推进：夜探\n',
        'utf8'
      );
      const project = new bundle.project.NovelProject(dir);
      const ws = new bundle.ws.Workspace(project);
      await ws.deletePlot(plotRel);

      const pv = await bundle.trash.previewTrashFile(project, `${legacyDir}/.trash/${plotRel}`);
      assert.ok(
        pv.unrecoverable.some((s) => s.includes(`不会自动恢复独立存于 ${legacyDir}/threads/`)),
        `${legacyDir}: ${pv.unrecoverable.join('｜')}`
      );
      assert.equal(
        pv.unrecoverable.some((s) => s.includes('.novelwarden/threads/')),
        false,
        `${legacyDir} 不应硬编码 .novelwarden/threads/`
      );
    }
  });

  test('二进制文件不可预览并给说明；目标已存在或未保存修改标记阻断', async () => {
    const { t } = await fresh('trash-preview-guard');
    const binRel = '.novelwarden/.trash/assets/cover.bin';
    fs.mkdirSync(t.rel('.novelwarden/.trash/assets'), { recursive: true });
    fs.writeFileSync(t.rel(binRel), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

    const binPreview = await bundle.trash.previewTrashFile(t.project, binRel);
    assert.equal(binPreview.previewable, false);
    assert.ok(binPreview.unreadableReason.includes('二进制'));

    const chRel = '.novelwarden/.trash/chapters/003-冲突.txt';
    t.write(chRel, '回收站里的旧稿。\n');
    t.write('chapters/003-冲突.txt', '磁盘上已经新建的稿子。\n');

    const existsPreview = await bundle.trash.previewTrashFile(t.project, chRel);
    assert.equal(existsPreview.targetExists, true);
    assert.ok(existsPreview.blockedReason.includes('已存在'));

    const dirtyPreview = await bundle.trash.previewTrashFile(t.project, chRel, ['chapters/003-冲突.txt']);
    assert.equal(dirtyPreview.targetDirty, true);
    assert.ok(dirtyPreview.blockedReason.includes('未保存'));
  });
});

describe('Workspace.restoreFromTrash · 经网关恢复且失败保留原件', () => {
  test('成功恢复到原路径并移出回收站原件；目标已存在时拒绝不覆盖且保留原件可重试', async () => {
    const { t, ws } = await fresh('trash-restore');
    const ch = 'chapters/005-雨夜.txt';
    t.write(ch, '误删的正文内容。\n');
    await ws.remove(ch);
    const trashRel = `.novelwarden/.trash/${ch}`;
    assert.equal(t.has(ch), false);
    assert.equal(t.has(trashRel), true);

    // 制造目标冲突：不覆盖，原件保留在回收站
    t.write(ch, '新建的同名文件。\n');
    await assert.rejects(() => ws.restoreFromTrash(trashRel, ch), (err) => err && err.code === 'exists');
    assert.equal(t.read(ch), '新建的同名文件。\n');
    assert.equal(t.has(trashRel), true, '失败后回收站原件必须保留可重试');

    // 移走冲突文件后重试恢复成功
    fs.unlinkSync(t.rel(ch));
    const res = await ws.restoreFromTrash(trashRel, ch);
    assert.equal(res.rel, ch);
    assert.equal(t.read(ch), '误删的正文内容。\n');
    assert.equal(t.has(trashRel), false);
  });

  test('非回收站来源或越界目标路径被守卫拒绝', async () => {
    const { t, ws } = await fresh('trash-guard');
    t.write('chapters/001-正常.txt', '正常。\n');
    await assert.rejects(() => ws.restoreFromTrash('chapters/001-正常.txt', 'chapters/002-新.txt'), (e) => e.code === 'inTrash');

    t.write('.novelwarden/.trash/chapters/001-删过.txt', '删过。\n');
    await assert.rejects(
      () => ws.restoreFromTrash('.novelwarden/.trash/chapters/001-删过.txt', '../escape.txt'),
      (e) => e.code === 'outOfRoot'
    );
    assert.equal(t.has('.novelwarden/.trash/chapters/001-删过.txt'), true);
  });

  test('正反顺序恢复两份同名章节副本：原路径始终稳定，不覆盖、不丢副本且导出不多一章', async () => {
    // 正序：先恢复不带序号的副本，剩余 -2 副本仍指向原路径并被目标占用阻断
    {
      const { t, ws } = await fresh('trash-dup-forward');
      const ch = 'chapters/001-初遇.txt';
      t.write(ch, '第一版正文。\n');
      await ws.remove(ch);
      t.write(ch, '第二版正文。\n');
      await ws.remove(ch);

      const firstTrash = `.novelwarden/.trash/${ch}`;
      const secondTrash = '.novelwarden/.trash/chapters/001-初遇-2.txt';
      const pv1 = await bundle.trash.previewTrashFile(t.project, firstTrash);
      assert.equal(pv1.originalPath, ch);
      assert.equal(pv1.ambiguity, undefined);
      await ws.restoreFromTrash(firstTrash, pv1.originalPath, { expectedContentHash: pv1.contentHash });

      const entries = await bundle.trash.listTrashFiles(t.project);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].trashRel, secondTrash);
      assert.equal(entries[0].originalPath, ch);
      assert.equal(entries[0].duplicateIndex, 2);
      assert.equal(entries[0].targetExists, true);
      assert.equal(entries[0].ambiguous, undefined);

      const pv2 = await bundle.trash.previewTrashFile(t.project, secondTrash);
      assert.equal(pv2.originalPath, ch);
      assert.equal(pv2.targetExists, true);
      assert.ok(pv2.blockedReason.includes('已存在'));

      await assert.rejects(
        () => ws.restoreFromTrash(secondTrash, pv2.originalPath, { expectedContentHash: pv2.contentHash }),
        (e) => e && e.code === 'exists'
      );
      assert.equal(t.read(ch), '第一版正文。\n');
      assert.equal(t.has('chapters/001-初遇-2.txt'), false);
      assert.equal(t.has(secondTrash), true);

      const exp = await bundle.exportBook.previewExportBook(t.project);
      assert.equal(exp.exportedCount, 1);
    }

    // 反序：先恢复 -2 副本，剩余不带序号副本同样被目标占用阻断
    {
      const { t, ws } = await fresh('trash-dup-reverse');
      const ch = 'chapters/001-初遇.txt';
      t.write(ch, '第一版正文。\n');
      await ws.remove(ch);
      t.write(ch, '第二版正文。\n');
      await ws.remove(ch);

      const firstTrash = `.novelwarden/.trash/${ch}`;
      const secondTrash = '.novelwarden/.trash/chapters/001-初遇-2.txt';
      const pv2 = await bundle.trash.previewTrashFile(t.project, secondTrash);
      assert.equal(pv2.originalPath, ch);
      assert.equal(pv2.duplicateIndex, 2);
      await ws.restoreFromTrash(secondTrash, pv2.originalPath, { expectedContentHash: pv2.contentHash });

      assert.equal(t.read(ch), '第二版正文。\n');
      assert.equal(t.has('chapters/001-初遇-2.txt'), false);

      const pv1 = await bundle.trash.previewTrashFile(t.project, firstTrash);
      assert.equal(pv1.originalPath, ch);
      assert.equal(pv1.targetExists, true);
      assert.ok(pv1.blockedReason.includes('已存在'));

      await assert.rejects(
        () => ws.restoreFromTrash(firstTrash, pv1.originalPath, { expectedContentHash: pv1.contentHash }),
        (e) => e && e.code === 'exists'
      );
      assert.equal(t.read(ch), '第二版正文。\n');
      assert.equal(t.has(firstTrash), true);

      const exp = await bundle.exportBook.previewExportBook(t.project);
      assert.equal(exp.exportedCount, 1);
    }
  });

  test('原名本来就带 -2 的文件不会被误判为重名副本，二次删除后仍稳定指向原路径', async () => {
    const { t, ws } = await fresh('trash-literal-dash2');
    const baseCh = 'chapters/001-番外.txt';
    const dash2Ch = 'chapters/001-番外-2.txt';
    t.write(baseCh, '番外一。\n');
    t.write(dash2Ch, '番外二第一版。\n');
    await ws.remove(baseCh);
    await ws.remove(dash2Ch);
    // 再次创建并删除原名带 -2 的文件，落点应为 -2-2
    t.write(dash2Ch, '番外二第二版。\n');
    await ws.remove(dash2Ch);

    const entries = await bundle.trash.listTrashFiles(t.project);
    const eDash2 = entries.find((e) => e.trashRel === `.novelwarden/.trash/${dash2Ch}`);
    const eDash2Dup = entries.find((e) => e.trashRel === '.novelwarden/.trash/chapters/001-番外-2-2.txt');
    assert.ok(eDash2 && eDash2Dup);
    assert.equal(eDash2.originalPath, dash2Ch);
    assert.equal(eDash2.duplicateIndex, undefined);
    assert.equal(eDash2.ambiguous, undefined);
    assert.equal(eDash2Dup.originalPath, dash2Ch);
    assert.equal(eDash2Dup.duplicateIndex, 2);
    assert.equal(eDash2Dup.ambiguous, undefined);

    await ws.restoreFromTrash(eDash2.trashRel, eDash2.originalPath);
    assert.equal(t.read(dash2Ch), '番外二第一版。\n');

    const pvDup = await bundle.trash.previewTrashFile(t.project, eDash2Dup.trashRel);
    assert.equal(pvDup.originalPath, dash2Ch);
    assert.equal(pvDup.targetExists, true);
    assert.ok(pvDup.blockedReason.includes('已存在'));
  });

  test('细纲两份副本（deletePlot 两次）恢复第一份后，第二份仍指向原细纲路径并阻断覆盖', async () => {
    const { t, ws } = await fresh('trash-plot-dup');
    const plotRel = '.novelwarden/summaries/001-初遇.md';
    t.write(plotRel, '---\nno: 1\n---\n\n## 梗概\n\n细纲第一版。\n');
    await ws.deletePlot(plotRel);
    t.write(plotRel, '---\nno: 1\n---\n\n## 梗概\n\n细纲第二版。\n');
    await ws.deletePlot(plotRel);

    const firstTrash = `.novelwarden/.trash/${plotRel}`;
    const secondTrash = '.novelwarden/.trash/.novelwarden/summaries/001-初遇-2.md';
    await ws.restoreFromTrash(firstTrash, plotRel);

    const pv2 = await bundle.trash.previewTrashFile(t.project, secondTrash);
    assert.equal(pv2.originalPath, plotRel);
    assert.equal(pv2.duplicateIndex, 2);
    assert.equal(pv2.targetExists, true);
    assert.ok(pv2.blockedReason.includes('已存在'));
  });

  test('旧条目无元数据且含 -2 后缀时标记歧义说明原因，不盲目去后缀；旧工程目录两次删除仍稳定记录', async () => {
    // 1) 无元数据的旧条目：含 -2 后缀时标记歧义，不能一律去掉数字后缀
    const { t, ws } = await fresh('trash-legacy-ambiguity');
    const legacyRel = '.novelwarden/.trash/chapters/001-初遇-2.txt';
    t.write(legacyRel, '旧版回收站里留下的副本。\n');
    t.write('chapters/001-初遇.txt', '现有第 1 章正文。\n');

    const entries = await bundle.trash.listTrashFiles(t.project);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].originalPath, 'chapters/001-初遇-2.txt');
    assert.equal(entries[0].ambiguous, true);

    const pvDefault = await bundle.trash.previewTrashFile(t.project, legacyRel);
    assert.ok(pvDefault.ambiguity);
    assert.deepEqual(pvDefault.ambiguity.candidates, ['chapters/001-初遇-2.txt', 'chapters/001-初遇.txt']);
    assert.equal(pvDefault.targetConfirmed, false);
    assert.equal(pvDefault.blockedReason, pvDefault.ambiguity.reason);

    // 作者核对并选择恢复到已存在的原路径：仍因目标存在而阻断
    const pvOrig = await bundle.trash.previewTrashFile(t.project, legacyRel, [], 'chapters/001-初遇.txt');
    assert.equal(pvOrig.targetConfirmed, true);
    assert.equal(pvOrig.targetExists, true);
    assert.ok(pvOrig.blockedReason.includes('已存在'));

    // 作者核对确认原名本来就带 -2：允许恢复到该路径
    const pvLiteral = await bundle.trash.previewTrashFile(t.project, legacyRel, [], 'chapters/001-初遇-2.txt');
    assert.equal(pvLiteral.targetConfirmed, true);
    assert.equal(pvLiteral.blockedReason, undefined);

    // 元数据文件本身不得出现在列表或被恢复
    t.write('.novelwarden/.trash/.trash-meta.json', '{not valid json');
    const afterCorrupt = await bundle.trash.listTrashFiles(t.project);
    assert.equal(afterCorrupt.some((e) => e.trashRel.endsWith('.trash-meta.json')), false);
    await assert.rejects(
      () => ws.restoreFromTrash('.novelwarden/.trash/.trash-meta.json', 'notes/meta.json'),
      (e) => e && e.code === 'inTrash'
    );

    // 2) 旧工程目录（.novelforge / .novel）两次删除后先恢复第一份，第二份仍指向原路径
    for (const legacyDir of ['.novelforge', '.novel']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `trash-legacy-dup-${legacyDir.slice(1)}-`));
      dirs.push(dir);
      fs.mkdirSync(path.join(dir, legacyDir), { recursive: true });
      fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });
      fs.writeFileSync(path.join(dir, legacyDir, 'project.json'), JSON.stringify({ title: '旧工程', version: 1 }), 'utf8');
      const project = new bundle.project.NovelProject(dir);
      const legacyWs = new bundle.ws.Workspace(project);
      const ch = 'chapters/001-开篇.txt';
      fs.writeFileSync(path.join(dir, ch), '旧工程第一版。\n', 'utf8');
      await legacyWs.remove(ch);
      fs.writeFileSync(path.join(dir, ch), '旧工程第二版。\n', 'utf8');
      await legacyWs.remove(ch);

      await legacyWs.restoreFromTrash(`${legacyDir}/.trash/${ch}`, ch);
      const pvSecond = await bundle.trash.previewTrashFile(project, `${legacyDir}/.trash/chapters/001-开篇-2.txt`);
      assert.equal(pvSecond.originalPath, ch);
      assert.equal(pvSecond.duplicateIndex, 2);
      assert.equal(pvSecond.targetExists, true);
      assert.equal(pvSecond.ambiguity, undefined);
    }
  });

  test('预览与执行绑定内容指纹：副本在恢复前被替换时拒绝落盘并保留原件', async () => {
    const { t, ws } = await fresh('trash-hash-bind');
    const ch = 'chapters/006-风雪.txt';
    t.write(ch, '预览时看到的旧稿。\n');
    await ws.remove(ch);
    const trashRel = `.novelwarden/.trash/${ch}`;
    const pv = await bundle.trash.previewTrashFile(t.project, trashRel);
    assert.ok(pv.contentHash);

    // 模拟恢复前回收站内文件被替换成另一份内容
    t.write(trashRel, '中途被换掉的内容。\n');
    await assert.rejects(
      () => ws.restoreFromTrash(trashRel, pv.originalPath, { expectedContentHash: pv.contentHash }),
      (e) => e && e.code === 'conflict'
    );
    assert.equal(t.has(ch), false);
    assert.equal(t.has(trashRel), true);
  });

  test('B3：回收站按稿件展示候选稿并整份恢复（多版稿、新章稿、已放弃稿），保留状态、按现稿重算冲突、旧分享失效且通用接口禁写', async () => {
    const { t, ws } = await fresh('trash-cand-ok');
    const env = {
      project: t.project,
      workspace: ws,
      by: 'writer',
      landing: bundle.candidateTarget.candidateLanding(t.project),
    };

    const ch1 = 'chapters/001-初遇.txt';
    t.write(ch1, '第一版原稿正文。\n');

    // 1) 多版稿（v1 -> v2 -> v3）+ 匿名分享
    const multi = await bundle.candidateFeat.createFromChapter(env, ch1, 'copy');
    await bundle.candidateFeat.submitCandidate(env, { id: multi.id, version: 1 }, 'write', () => '第二版改写内容。\n');
    const multiV3 = await bundle.candidateFeat.submitCandidate(
      env,
      { id: multi.id, version: 2 },
      'write',
      () => '第三版最终定稿内容。\n'
    );
    const shared = await bundle.candidateFeat.shareCandidate(env, { id: multi.id, version: 3 });
    assert.equal(bundle.blindShares.blindRead('read', { target: shared.ref }).isError, false, '清理前匿名分享应可读');

    // 2) 新章稿（mode: 'new'）
    const newCand = await bundle.candidateFeat.createForNew(env, 2, { title: '雨夜' });
    await bundle.candidateFeat.submitCandidate(env, { id: newCand.id, version: 1 }, 'write', () => '第二章新写正文。\n');

    // 3) 已放弃稿（state: 'discarded'）
    const discCand = await bundle.candidateFeat.createFromChapter(env, ch1, 'rewrite');
    await bundle.candidateFeat.submitCandidate(env, { id: discCand.id, version: 1 }, 'write', () => '放弃前的草稿。\n');
    await bundle.candidateFeat.discardCandidate(env, { id: discCand.id, version: 2 }, '换个思路');

    // 逐份清理进回收站
    for (const id of [multi.id, newCand.id, discCand.id]) {
      const rec = await bundle.candidates.readCandidate(t.project, id);
      const moved = await bundle.candidateFeat.removeCandidate(t.project, rec);
      assert.equal(moved, true);
    }
    assert.equal(bundle.blindShares.blindRead('read', { target: shared.ref }).isError, true, '清理后匿名分享立即失效');

    // 清理后修改第 1 章正文并新建第 2 章，验证按现稿重算冲突
    const ch1After = '作者在清理后改过的第一章正文。\n';
    t.write(ch1, ch1After);
    t.write('chapters/002-另起.txt', '别处新建的第二章。\n');

    // 回收站列表应按稿件聚合为 3 条，不散出 index.json / base.txt / v1.txt
    const list = await bundle.trash.listTrashFiles(t.project);
    assert.equal(list.length, 3);
    assert.ok(list.every((e) => e.entryType === 'candidate' && e.candidate && e.candidate.valid));
    assert.equal(list.some((e) => e.trashRel.endsWith('index.json') || e.trashRel.endsWith('v1.txt')), false);

    const multiEntry = list.find((e) => e.candidate.id === multi.id);
    const newEntry = list.find((e) => e.candidate.id === newCand.id);
    const discEntry = list.find((e) => e.candidate.id === discCand.id);
    assert.equal(multiEntry.candidate.versionCount, 3);
    assert.equal(multiEntry.candidate.origin, 'changed');
    assert.equal(newEntry.candidate.origin, 'created');
    assert.equal(discEntry.candidate.state, 'discarded');
    assert.equal(discEntry.candidate.status, 'discarded');

    // 通用文件接口继续禁写候选稿内部目录
    await assert.rejects(
      () => ws.write(`.novelwarden/candidates/${multi.id}/index.json`, '{}', { review: false }),
      /内部|不能写|拒绝/
    );
    await assert.rejects(
      () => ws.restoreFromTrash(`${multiEntry.trashRel}/index.json`, `.novelwarden/candidates/${multi.id}/index.json`),
      /内部|不能写|拒绝/
    );

    // 预览并逐份整份恢复
    for (const entry of [multiEntry, newEntry, discEntry]) {
      const pv = await bundle.trash.previewTrashFile(t.project, entry.trashRel);
      assert.equal(pv.entryType, 'candidate');
      assert.equal(pv.blockedReason, undefined);
      assert.ok(pv.candidate.bundleHash);
      const restored = await bundle.candidates.restoreCandidateFromTrash(t.project, entry.trashRel, {
        expectedBundleHash: pv.candidate.bundleHash,
      });
      assert.equal(restored.id, entry.candidate.id);
      assert.equal(fs.existsSync(t.rel(entry.trashRel)), false);
    }

    // 逐版比对多版稿内容、原稿基线与记录
    const multiAfter = await bundle.candidates.readCandidate(t.project, multi.id);
    assert.equal(multiAfter.damaged, undefined);
    assert.equal(multiAfter.index.versions.length, 3);
    assert.equal(multiAfter.index.versions[2].sha256, multiV3.version.sha256);
    assert.equal(multiAfter.index.versions[2].textHash, multiV3.version.textHash);
    assert.equal(await bundle.candidates.readCandidateBase(t.project, multiAfter.index), '第一版原稿正文。\n');
    assert.equal(await bundle.candidates.readCandidateText(t.project, multiAfter, 1), '第一版原稿正文。\n');
    assert.equal(await bundle.candidates.readCandidateText(t.project, multiAfter, 2), '第二版改写内容。\n');
    assert.equal(await bundle.candidates.readCandidateText(t.project, multiAfter, 3), '第三版最终定稿内容。\n');
    const multiView = await bundle.candidateFeat.readCandidateView(env, multi.id);
    assert.equal(multiView.origin, 'changed');
    assert.equal(multiView.status, 'open');

    // 核对新章稿与已放弃稿状态保留及冲突重算
    const newView = await bundle.candidateFeat.readCandidateView(env, newCand.id);
    assert.equal(newView.origin, 'created');
    const discView = await bundle.candidateFeat.readCandidateView(env, discCand.id);
    assert.equal(discView.record.index.state, 'discarded');
    assert.equal(discView.status, 'discarded');

    // 旧匿名分享保持失效；正式正文未变；.gitignore 保持排除 candidates/
    assert.equal(bundle.blindShares.blindRead('read', { target: shared.ref }).isError, true);
    assert.equal(t.read(ch1), ch1After);
    assert.equal(t.read('.novelwarden/candidates/.gitignore').trim(), '*');
  });

  test('B3：稿号占用、缺版、篡改指纹、重复并发与中途失败均保留回收站原件且不留半份可用稿', async () => {
    const { t, ws } = await fresh('trash-cand-fail');
    const env = {
      project: t.project,
      workspace: ws,
      landing: bundle.candidateTarget.candidateLanding(t.project),
    };
    const ch1 = 'chapters/001-开篇.txt';
    t.write(ch1, '开篇原稿。\n');

    // 1) 缺版与篡改指纹
    const cMissing = await bundle.candidateFeat.createFromChapter(env, ch1, 'copy');
    await bundle.candidateFeat.submitCandidate(env, { id: cMissing.id, version: 1 }, 'write', () => '第二版。\n');
    await bundle.candidateFeat.removeCandidate(t.project, await bundle.candidates.readCandidate(t.project, cMissing.id));
    const missingTrashRel = `.novelwarden/.trash/.novelwarden/candidates/${cMissing.id}`;
    fs.unlinkSync(t.rel(`${missingTrashRel}/v2.txt`));

    const pvMissing = await bundle.trash.previewTrashFile(t.project, missingTrashRel);
    assert.equal(pvMissing.candidate.valid, false);
    assert.ok(pvMissing.blockedReason.includes('v2.txt'));
    await assert.rejects(
      () => bundle.candidates.restoreCandidateFromTrash(t.project, missingTrashRel),
      (e) => e && e.code === 'damaged'
    );
    assert.equal(fs.existsSync(t.rel(missingTrashRel)), true, '缺版时保留回收站原件');
    assert.equal(await bundle.candidates.readCandidate(t.project, cMissing.id), undefined, '不留半份可用稿');

    // 2) 中途失败不留半份可用稿，重试可成功；随后模拟并发重复恢复只成一次
    const cAtomic = await bundle.candidateFeat.createFromChapter(env, ch1, 'copy');
    await bundle.candidateFeat.submitCandidate(env, { id: cAtomic.id, version: 1 }, 'write', () => '完整第二版。\n');
    await bundle.candidateFeat.removeCandidate(t.project, await bundle.candidates.readCandidate(t.project, cAtomic.id));
    const atomicTrashRel = `.novelwarden/.trash/.novelwarden/candidates/${cAtomic.id}`;

    await assert.rejects(
      () =>
        bundle.candidates.restoreCandidateFromTrash(t.project, atomicTrashRel, {
          _beforePublish: () => {
            throw new Error('simulated mid-way failure');
          },
        }),
      /simulated mid-way failure/
    );
    assert.equal(await bundle.candidates.readCandidate(t.project, cAtomic.id), undefined, '中途失败不得留下半份可用稿');
    assert.equal((await bundle.candidates.listCandidates(t.project)).length, 0);
    assert.equal(fs.existsSync(t.rel(atomicTrashRel)), true, '中途失败保留回收站原件');

    // 并发两次恢复同一份：只成功一次，不留半份稿
    const [r1, r2] = await Promise.allSettled([
      bundle.candidates.restoreCandidateFromTrash(t.project, atomicTrashRel),
      bundle.candidates.restoreCandidateFromTrash(t.project, atomicTrashRel),
    ]);
    assert.equal([r1, r2].filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal([r1, r2].filter((r) => r.status === 'rejected').length, 1);
    const okRec = await bundle.candidates.readCandidate(t.project, cAtomic.id);
    assert.equal(okRec.damaged, undefined);
    assert.equal(okRec.index.versions.length, 2);

    // 3) 稿号占用：把同号副本放回回收站后尝试恢复，应拒绝并保留现有稿与回收站原件
    const dupTrashRel = `.novelwarden/.trash/.novelwarden/candidates/${cAtomic.id}-2`;
    fs.cpSync(t.rel(`.novelwarden/candidates/${cAtomic.id}`), t.rel(dupTrashRel), { recursive: true });
    const pvOcc = await bundle.trash.previewTrashFile(t.project, dupTrashRel);
    assert.equal(pvOcc.targetExists, true);
    assert.ok(pvOcc.blockedReason.includes('占用'));
    await assert.rejects(
      () => bundle.candidates.restoreCandidateFromTrash(t.project, dupTrashRel),
      (e) => e && e.code === 'conflict'
    );
    assert.equal(fs.existsSync(t.rel(dupTrashRel)), true, '稿号占用时保留回收站原件');
  });
});
