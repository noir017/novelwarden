/**
 * 回收站弹窗后端消息闭环（`listTrash` / `previewTrash` / `restoreTrash`）集成回归。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let ws;
let controller;
let posted = [];

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
    exportBook: './src/core/features/exportBook.ts',
    candidates: './src/core/workspace/candidates.ts',
    candidateFeat: './src/core/features/candidate.ts',
    candidateTarget: './src/core/tools/novel/candidateTarget.ts',
    blindShares: './src/core/runtime/blindShares.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = await makeTempProject(bundle.project, { prefix: 'ctrl-trash', title: '控制器回收站回归' });
  ws = new bundle.ws.Workspace(t.project);
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('controller/trash · 列表、预览与恢复闭环', () => {
  test('listTrash → previewTrash → restoreTrash 全链路成功，未保存或已存在时停止且保留原件', async () => {
    const ch = 'chapters/001-开篇.txt';
    const trashRel = `.novelwarden/.trash/${ch}`;
    t.write(ch, '开篇正文内容。\n');
    await ws.remove(ch);

    posted = [];
    await controller.handle({ type: 'listTrash' });
    const listMsg = posted.find((m) => m.type === 'trashList');
    assert.ok(listMsg);
    assert.equal(listMsg.entries.length, 1);
    assert.equal(listMsg.entries[0].originalPath, ch);

    // 模拟编辑器有未保存修改：预览标阻断，恢复被拒绝且原件保留
    posted = [];
    await controller.handle({ type: 'previewTrash', trashRel, requestId: 'pv-1', dirty: [ch] });
    const pvDirty = posted.find((m) => m.type === 'trashPreview' && m.requestId === 'pv-1');
    assert.equal(pvDirty.preview.targetDirty, true);
    assert.ok(pvDirty.preview.blockedReason.includes('未保存'));

    posted = [];
    await controller.handle({ type: 'restoreTrash', trashRel, requestId: 'rs-dirty', dirty: [ch] });
    const rsDirty = posted.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-dirty');
    assert.equal(rsDirty.result.ok, false);
    assert.equal(rsDirty.result.keptInTrash, true);
    assert.equal(t.has(ch), false);
    assert.equal(t.has(trashRel), true);

    // 模拟目标路径已存在：恢复被拒绝且不覆盖、原件保留
    t.write(ch, '现有内容不可被覆盖。\n');
    posted = [];
    await controller.handle({ type: 'restoreTrash', trashRel, requestId: 'rs-exists', dirty: [] });
    const rsExists = posted.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-exists');
    assert.equal(rsExists.result.ok, false);
    assert.equal(rsExists.result.keptInTrash, true);
    assert.equal(t.read(ch), '现有内容不可被覆盖。\n');
    assert.equal(t.has(trashRel), true);

    // 移除冲突后重试恢复：成功写回，回收站清空
    fs.unlinkSync(t.rel(ch));
    posted = [];
    await controller.handle({ type: 'restoreTrash', trashRel, requestId: 'rs-ok', dirty: [] });
    const rsOk = posted.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-ok');
    assert.equal(rsOk.result.ok, true);
    assert.equal(rsOk.result.targetPath, ch);
    assert.equal(t.read(ch), '开篇正文内容。\n');
    assert.equal(t.has(trashRel), false);
    const refreshed = posted.find((m) => m.type === 'trashList');
    assert.equal(refreshed.entries.length, 0);
  });

  test('非小说工程目录打开回收站返回回收站专用不可用提示，不误报存档点', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrl-trash-nonproj-'));
    const nonProj = new bundle.project.NovelProject(emptyDir);
    const nonCtrl = new bundle.controller.ChatController(nonProj);
    const msgs = [];
    nonCtrl.attach({ kind: 'sidebar', post: (m) => msgs.push(m), reveal() {} });
    try {
      await nonCtrl.handle({ type: 'listTrash' });
      const listMsg = msgs.find((m) => m.type === 'trashList');
      assert.ok(listMsg);
      assert.deepEqual(listMsg.entries, []);
      assert.ok(typeof listMsg.unavailable === 'string' && listMsg.unavailable.includes('回收站'), listMsg.unavailable);
      assert.equal(listMsg.unavailable.includes('存档点'), false, listMsg.unavailable);
    } finally {
      nonCtrl.dispose();
      cleanup(emptyDir, bundle?.db);
    }
  });

  test('正反顺序恢复两份同名副本、目标忽然被占用、内容变化与旧条目歧义核对闭环', async () => {
    const iso = await makeTempProject(bundle.project, { prefix: 'ctrl-trash-a4', title: '回收站原路径回归' });
    const isoWs = new bundle.ws.Workspace(iso.project);
    const isoCtrl = new bundle.controller.ChatController(iso.project);
    let msgs = [];
    isoCtrl.attach({ kind: 'sidebar', post: (m) => msgs.push(m), reveal() {} });
    try {
    const ch = 'chapters/001-初遇.txt';
    const firstTrash = `.novelwarden/.trash/${ch}`;
    const secondTrash = '.novelwarden/.trash/chapters/001-初遇-2.txt';

    // 1) 正序：先后两次删除，先恢复不带序号副本，剩余 -2 仍指向原路径且被阻断，导出只有 1 章
    iso.write(ch, '第一版。\n');
    await isoWs.remove(ch);
    iso.write(ch, '第二版。\n');
    await isoWs.remove(ch);

    msgs = [];
    await isoCtrl.handle({ type: 'previewTrash', trashRel: firstTrash, requestId: 'pv-f1', dirty: [] });
    const pvF1 = msgs.find((m) => m.type === 'trashPreview' && m.requestId === 'pv-f1').preview;
    assert.equal(pvF1.originalPath, ch);
    assert.ok(pvF1.contentHash);

    msgs = [];
    await isoCtrl.handle({
      type: 'restoreTrash',
      trashRel: firstTrash,
      requestId: 'rs-f1',
      dirty: [],
      targetPath: pvF1.originalPath,
      contentHash: pvF1.contentHash,
    });
    assert.equal(msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-f1').result.ok, true);

    msgs = [];
    await isoCtrl.handle({ type: 'restoreTrash', trashRel: secondTrash, requestId: 'rs-f2', dirty: [] });
    const rsF2 = msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-f2').result;
    assert.equal(rsF2.ok, false);
    assert.equal(rsF2.keptInTrash, true);
    assert.equal(rsF2.targetPath, ch);
    assert.equal(iso.read(ch), '第一版。\n');
    assert.equal(iso.has('chapters/001-初遇-2.txt'), false);
    assert.equal(iso.has(secondTrash), true);
    assert.equal((await bundle.exportBook.previewExportBook(iso.project)).exportedCount, 1);

    // 2) 反序：移走现稿，先恢复 -2 副本；再把现稿删成不带序号副本前验证内容
    fs.unlinkSync(iso.rel(ch));
    msgs = [];
    await isoCtrl.handle({ type: 'previewTrash', trashRel: secondTrash, requestId: 'pv-r2', dirty: [] });
    const pvR2 = msgs.find((m) => m.type === 'trashPreview' && m.requestId === 'pv-r2').preview;
    assert.equal(pvR2.originalPath, ch);

    // 模拟预览后目标忽然被占用：停止恢复且不覆盖，保留副本
    iso.write(ch, '刚新建的现稿。\n');
    msgs = [];
    await isoCtrl.handle({
      type: 'restoreTrash',
      trashRel: secondTrash,
      requestId: 'rs-r2-occupied',
      dirty: [],
      targetPath: pvR2.originalPath,
      contentHash: pvR2.contentHash,
    });
    const rsOcc = msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-r2-occupied').result;
    assert.equal(rsOcc.ok, false);
    assert.equal(rsOcc.keptInTrash, true);
    assert.equal(iso.read(ch), '刚新建的现稿。\n');
    assert.equal(iso.has(secondTrash), true);

    // 模拟预览后回收站副本内容被替换：因指纹不匹配停止恢复
    fs.unlinkSync(iso.rel(ch));
    iso.write(secondTrash, '中途被替换的内容。\n');
    msgs = [];
    await isoCtrl.handle({
      type: 'restoreTrash',
      trashRel: secondTrash,
      requestId: 'rs-r2-changed',
      dirty: [],
      targetPath: pvR2.originalPath,
      contentHash: pvR2.contentHash,
    });
    const rsChanged = msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-r2-changed').result;
    assert.equal(rsChanged.ok, false);
    assert.equal(rsChanged.keptInTrash, true);
    assert.ok(rsChanged.error.includes('已变化'));
    assert.equal(iso.has(ch), false);
    assert.equal(iso.has(secondTrash), true);

    // 3) 旧条目有歧义：未显式选定去向时拒绝恢复，选定候选去向后才允许恢复
    const legacyTrash = '.novelwarden/.trash/chapters/002-旧稿-2.txt';
    iso.write(legacyTrash, '旧版遗留正文。\n');
    msgs = [];
    await isoCtrl.handle({ type: 'restoreTrash', trashRel: legacyTrash, requestId: 'rs-amb-deny', dirty: [] });
    const rsAmbDeny = msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-amb-deny').result;
    assert.equal(rsAmbDeny.ok, false);
    assert.equal(rsAmbDeny.keptInTrash, true);
    assert.equal(iso.has('chapters/002-旧稿-2.txt'), false);
    assert.equal(iso.has('chapters/002-旧稿.txt'), false);

    msgs = [];
    await isoCtrl.handle({
      type: 'previewTrash',
      trashRel: legacyTrash,
      requestId: 'pv-amb-choose',
      dirty: [],
      targetPath: 'chapters/002-旧稿-2.txt',
    });
    const pvAmb = msgs.find((m) => m.type === 'trashPreview' && m.requestId === 'pv-amb-choose').preview;
    assert.equal(pvAmb.targetConfirmed, true);
    assert.equal(pvAmb.blockedReason, undefined);

    msgs = [];
    await isoCtrl.handle({
      type: 'restoreTrash',
      trashRel: legacyTrash,
      requestId: 'rs-amb-ok',
      dirty: [],
      targetPath: pvAmb.originalPath,
      contentHash: pvAmb.contentHash,
    });
    const rsAmbOk = msgs.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-amb-ok').result;
    assert.equal(rsAmbOk.ok, true);
    assert.equal(rsAmbOk.targetPath, 'chapters/002-旧稿-2.txt');
    assert.equal(iso.read('chapters/002-旧稿-2.txt'), '旧版遗留正文。\n');
    } finally {
      isoCtrl.dispose();
      cleanup(iso.dir, bundle?.db);
    }
  });

  test('B3：双窗口整份恢复候选稿闭环，通用恢复拒写、双窗口索引与回收站刷新一致且不动正式正文与改动账', async () => {
    const iso = await makeTempProject(bundle.project, { prefix: 'ctrl-trash-b3', title: '候选稿整份恢复回归' });
    const isoWs = new bundle.ws.Workspace(iso.project);
    const isoCtrl = new bundle.controller.ChatController(iso.project);
    const winA = [];
    const winB = [];
    isoCtrl.attach({ kind: 'editor', post: (m) => winA.push(m), reveal() {} });
    isoCtrl.attach({ kind: 'sidebar', post: (m) => winB.push(m), reveal() {} });
    try {
      const env = {
        project: iso.project,
        workspace: isoWs,
        landing: bundle.candidateTarget.candidateLanding(iso.project),
      };
      const ch1 = 'chapters/001-雨夜.txt';
      iso.write(ch1, '第一章原始正文。\n');
      const cand = await bundle.candidateFeat.createFromChapter(env, ch1, 'copy');
      await bundle.candidateFeat.submitCandidate(env, { id: cand.id, version: 1 }, 'write', () => '第一章候选第二版。\n');
      const share = await bundle.candidateFeat.shareCandidate(env, { id: cand.id, version: 2 });

      // 清理进回收站
      await bundle.candidateFeat.removeCandidate(iso.project, await bundle.candidates.readCandidate(iso.project, cand.id));
      assert.equal(bundle.blindShares.blindRead('read', { target: share.ref }).isError, true);

      // 清理后修改正文，验证重算冲突
      const editedCh1 = '第一章作者已改正文。\n';
      iso.write(ch1, editedCh1);

      winA.length = 0;
      winB.length = 0;
      await isoCtrl.handle({ type: 'listTrash' });
      const listA = winA.find((m) => m.type === 'trashList');
      assert.equal(listA.entries.length, 1);
      const candEntry = listA.entries[0];
      assert.equal(candEntry.entryType, 'candidate');
      assert.equal(candEntry.candidate.id, cand.id);
      assert.equal(candEntry.candidate.origin, 'changed');

      // 预览候选稿
      winA.length = 0;
      await isoCtrl.handle({ type: 'previewTrash', trashRel: candEntry.trashRel, requestId: 'pv-cand-1' });
      const pv = winA.find((m) => m.type === 'trashPreview' && m.requestId === 'pv-cand-1').preview;
      assert.equal(pv.entryType, 'candidate');
      assert.equal(pv.blockedReason, undefined);
      assert.ok(pv.candidate.bundleHash);

      // 通用 restoreTrash 必须拒绝恢复候选稿目录和内部文件
      winA.length = 0;
      await isoCtrl.handle({ type: 'restoreTrash', trashRel: candEntry.trashRel, requestId: 'rs-generic-dir' });
      const genericRes = winA.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-generic-dir').result;
      assert.equal(genericRes.ok, false);
      assert.equal(genericRes.keptInTrash, true);
      assert.equal(await bundle.candidates.readCandidate(iso.project, cand.id), undefined);

      // 专用 restoreTrashCandidate 整份恢复，双窗口同步收到 candidateIndex 与 trashList
      winA.length = 0;
      winB.length = 0;
      await isoCtrl.handle({
        type: 'restoreTrashCandidate',
        trashRel: candEntry.trashRel,
        requestId: 'rs-cand-ok',
        bundleHash: pv.candidate.bundleHash,
      });
      const okRes = winA.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-cand-ok').result;
      assert.equal(okRes.ok, true);
      assert.equal(okRes.entryType, 'candidate');
      assert.equal(okRes.candidateId, cand.id);
      assert.equal(okRes.origin, 'changed');

      const idxA = winA.filter((m) => m.type === 'candidateIndex').pop();
      const idxB = winB.filter((m) => m.type === 'candidateIndex').pop();
      assert.ok(idxA && idxB, '双窗口均应收到 candidateIndex');
      assert.equal(idxA.seq, idxB.seq);
      assert.equal(idxA.index.openCount, 1);
      assert.equal(idxB.index.openCount, 1);
      assert.equal(idxA.index.items[0].id, cand.id);
      assert.equal(idxB.index.items[0].id, cand.id);

      const trashA = winA.filter((m) => m.type === 'trashList').pop();
      const trashB = winB.filter((m) => m.type === 'trashList').pop();
      assert.equal(trashA.entries.length, 0);
      assert.equal(trashB.entries.length, 0);

      // 重复点击再次发起恢复：安全失败，已恢复的稿完好无损
      winA.length = 0;
      await isoCtrl.handle({
        type: 'restoreTrashCandidate',
        trashRel: candEntry.trashRel,
        requestId: 'rs-cand-dup',
        bundleHash: pv.candidate.bundleHash,
      });
      const dupRes = winA.find((m) => m.type === 'trashRestored' && m.requestId === 'rs-cand-dup').result;
      assert.equal(dupRes.ok, false);
      assert.equal(iso.read(ch1), editedCh1, '正式正文不得被修改');
      assert.equal(bundle.blindShares.blindRead('read', { target: share.ref }).isError, true, '旧匿名分享保持失效');
    } finally {
      isoCtrl.dispose();
      cleanup(iso.dir, bundle?.db);
    }
  });
});
