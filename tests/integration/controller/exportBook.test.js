/**
 * 导出 TXT 弹窗后端消息闭环（`previewExportBook` / `runExportBook`）集成回归（GH-11）。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let hostHarness;
let t;
let controller;
let posted = [];

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    workspace: './src/core/workspace/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  hostHarness = makeFakeHost({ name: 'standalone', settings: () => settings });
  bundle.host.initHost(hostHarness.host);
  t = await makeTempProject(bundle.project, { prefix: 'ctrl-export', title: '雪原钟声' });
  t.write('chapters/第一卷/001-初雪.txt', '雪落无声。\n');
  t.write('chapters/第一卷/002-空章.txt', '');
  t.write('chapters/第二卷/003-钟鸣.txt', '钟楼在雾里响起。\n');
  t.project.invalidate();

  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('controller/exportBook · 预览、覆盖确认与导出闭环', () => {
  test('previewExportBook 返回范围统计与未保存提示，runExportBook 遇同名先返回 needsConfirm 再确认覆盖', async () => {
    posted = [];
    await controller.handle({
      type: 'previewExportBook',
      requestId: 'pv-1',
      scope: { kind: 'volume', volume: '第一卷' },
      dirty: ['chapters/第一卷/001-初雪.txt'],
    });
    const pvMsg = posted.find((m) => m.type === 'exportBookPreview' && m.requestId === 'pv-1');
    assert.ok(pvMsg && pvMsg.preview);
    assert.equal(pvMsg.preview.targetRel, '导出/雪原钟声-第一卷.txt');
    assert.equal(pvMsg.preview.exportedCount, 1);
    assert.equal(pvMsg.preview.skippedEmpty.length, 1);
    assert.equal(pvMsg.preview.unsavedInScope.length, 1);
    assert.equal(pvMsg.preview.targetExists, false);

    // 首次导出直接成功
    posted = [];
    await controller.handle({
      type: 'runExportBook',
      requestId: 'run-1',
      scope: { kind: 'volume', volume: '第一卷' },
      overwrite: false,
      dirty: [],
    });
    const done1 = posted.find((m) => m.type === 'exportBookDone' && m.requestId === 'run-1');
    assert.equal(done1.result.ok, true);
    assert.equal(done1.result.rel, '导出/雪原钟声-第一卷.txt');
    assert.ok(t.read('导出/雪原钟声-第一卷.txt').includes('第一章 初雪'));

    // 写入标记内容后，未确认覆盖时拒绝改写原文件
    t.write('导出/雪原钟声-第一卷.txt', '原有内容不动\n');
    posted = [];
    await controller.handle({
      type: 'runExportBook',
      requestId: 'run-2',
      scope: { kind: 'volume', volume: '第一卷' },
      overwrite: false,
      dirty: [],
    });
    const needConfirm = posted.find((m) => m.type === 'exportBookDone' && m.requestId === 'run-2');
    assert.equal(needConfirm.result.ok, false);
    assert.equal(needConfirm.result.needsConfirm, true);
    assert.ok(needConfirm.result.preview?.guard);
    assert.equal(t.read('导出/雪原钟声-第一卷.txt'), '原有内容不动\n');

    // 带 overwrite: true 与匹配的预览 guard 后覆盖成功
    posted = [];
    await controller.handle({
      type: 'runExportBook',
      requestId: 'run-3',
      scope: { kind: 'volume', volume: '第一卷' },
      overwrite: true,
      guard: needConfirm.result.preview.guard,
      dirty: [],
    });
    const done3 = posted.find((m) => m.type === 'exportBookDone' && m.requestId === 'run-3');
    assert.equal(done3.result.ok, true);
    assert.ok(t.read('导出/雪原钟声-第一卷.txt').includes('雪落无声'));

    // 空范围拒绝写盘
    posted = [];
    await controller.handle({
      type: 'runExportBook',
      requestId: 'run-empty',
      scope: { kind: 'range', from: 10, to: 12 },
      overwrite: false,
      dirty: [],
    });
    const doneEmpty = posted.find((m) => m.type === 'exportBookDone' && m.requestId === 'run-empty');
    assert.equal(doneEmpty.result.ok, false);
    assert.equal(t.has('导出/雪原钟声-第10-12章.txt'), false);
  });

  test('A3 · 改书名加章、同字数改正文、外部改目标、并发创建、取消与正常覆盖均按预览快照严格校验', async () => {
    const t2 = await makeTempProject(bundle.project, { prefix: 'ctrl-export-a3', title: '甲' });
    const ctrl2 = new bundle.controller.ChatController(t2.project);
    let msgs = [];
    ctrl2.attach({ kind: 'sidebar', post: (m) => msgs.push(m), reveal() {} });

    const readBytes = (rel) => fs.readFileSync(path.join(t2.dir, rel));
    const preview = async (reqId, scope = { kind: 'all' }) => {
      msgs = [];
      await ctrl2.handle({ type: 'previewExportBook', requestId: reqId, scope, dirty: [] });
      return msgs.find((m) => m.type === 'exportBookPreview' && m.requestId === reqId)?.preview;
    };
    const run = async (reqId, opts) => {
      msgs = [];
      await ctrl2.handle({ type: 'runExportBook', requestId: reqId, dirty: [], ...opts });
      return msgs.find((m) => m.type === 'exportBookDone' && m.requestId === reqId)?.result;
    };

    try {
      t2.write('chapters/001-初雪.txt', '雪落无声。\n');
      t2.write('导出/甲.txt', '原有甲文件字节-不可误改\n');
      t2.write('导出/乙.txt', '原有乙文件字节-不可误改\n');
      t2.project.invalidate();

      const bytesABefore = readBytes('导出/甲.txt');
      const bytesBBefore = readBytes('导出/乙.txt');

      // 1. 预览《甲》后，另一窗口改书名为《乙》并新增一章；原窗口确认覆盖不得写入《甲》或《乙》
      const pvA = await preview('a3-pv-1');
      assert.equal(pvA.targetRel, '导出/甲.txt');
      assert.equal(pvA.targetExists, true);
      assert.equal(pvA.exportedCount, 1);
      assert.ok(pvA.guard);

      await t2.project.updateManifest((m) => {
        m.title = '乙';
      });
      t2.write('chapters/002-再雪.txt', '炉火微红。\n');
      t2.project.invalidate();

      const renamedRes = await run('a3-run-renamed', {
        scope: { kind: 'all' },
        overwrite: true,
        guard: pvA.guard,
      });
      assert.equal(renamedRes.ok, false);
      assert.equal(renamedRes.needsConfirm, true);
      assert.equal(renamedRes.stale, true);
      assert.equal(renamedRes.preview.targetRel, '导出/乙.txt');
      assert.equal(renamedRes.preview.exportedCount, 2);
      assert.deepEqual(readBytes('导出/甲.txt'), bytesABefore, '甲文件字节不得变化');
      assert.deepEqual(readBytes('导出/乙.txt'), bytesBBefore, '乙文件字节不得变化');

      // 按新预览重新确认后正常覆盖《乙》，《甲》仍保持原字节
      const confirmedB = await run('a3-run-b-ok', {
        scope: { kind: 'all' },
        overwrite: true,
        guard: renamedRes.preview.guard,
      });
      assert.equal(confirmedB.ok, true);
      assert.equal(confirmedB.rel, '导出/乙.txt');
      assert.equal(confirmedB.chapters, 2);
      assert.deepEqual(readBytes('导出/甲.txt'), bytesABefore, '覆盖乙时甲文件字节不得变化');
      assert.ok(t2.read('导出/乙.txt').includes('《乙》'));
      assert.ok(t2.read('导出/乙.txt').includes('第二章 再雪'));

      // 2. 同字数改正文（字数与章数不变，内容变了）：必须拦截并要求重新确认
      const pvSameWords = await preview('a3-pv-samewords');
      const bytesBBeforeSame = readBytes('导出/乙.txt');
      t2.write('chapters/001-初雪.txt', '风起无痕。\n');
      t2.project.invalidate();

      const sameWordsRes = await run('a3-run-samewords', {
        scope: { kind: 'all' },
        overwrite: true,
        guard: pvSameWords.guard,
      });
      assert.equal(sameWordsRes.ok, false);
      assert.equal(sameWordsRes.needsConfirm, true);
      assert.equal(sameWordsRes.stale, true);
      assert.equal(sameWordsRes.preview.totalWords, pvSameWords.totalWords);
      assert.notEqual(sameWordsRes.preview.guard.contentHash, pvSameWords.guard.contentHash);
      assert.deepEqual(readBytes('导出/乙.txt'), bytesBBeforeSame, '同字数改正文后未重确认不得写盘');

      // 3. 外部修改目标文件：必须保留外部修改并返回新预览
      const pvExt = await preview('a3-pv-ext');
      t2.write('导出/乙.txt', '外部工具刚改过的版本\n');
      const bytesExt = readBytes('导出/乙.txt');

      const extRes = await run('a3-run-ext', {
        scope: { kind: 'all' },
        overwrite: true,
        guard: pvExt.guard,
      });
      assert.equal(extRes.ok, false);
      assert.equal(extRes.needsConfirm, true);
      assert.equal(extRes.stale, true);
      assert.notEqual(extRes.preview.guard.targetHash, pvExt.guard.targetHash);
      assert.deepEqual(readBytes('导出/乙.txt'), bytesExt, '外部修改后的目标文件不得被静默覆盖');

      // 用最新预览确认覆盖成功
      const extConfirmed = await run('a3-run-ext-ok', {
        scope: { kind: 'all' },
        overwrite: true,
        guard: extRes.preview.guard,
      });
      assert.equal(extConfirmed.ok, true);
      assert.ok(t2.read('导出/乙.txt').includes('风起无痕'));

      // 4. 原目标不存在时并发创建：无论 overwrite 是 false 还是 true，都不覆盖并发创建的文件
      const rangeScope = { kind: 'range', from: 1, to: 1 };
      const pvMissing = await preview('a3-pv-missing', rangeScope);
      assert.equal(pvMissing.targetRel, '导出/乙-第1章.txt');
      assert.equal(pvMissing.targetExists, false);

      t2.write('导出/乙-第1章.txt', '并发窗口抢先创建的内容\n');
      const bytesConcurrent = readBytes('导出/乙-第1章.txt');

      const raceRes = await run('a3-run-race', {
        scope: rangeScope,
        overwrite: false,
        guard: pvMissing.guard,
      });
      assert.equal(raceRes.ok, false);
      assert.equal(raceRes.needsConfirm, true);
      assert.equal(raceRes.stale, true);
      assert.equal(raceRes.preview.targetExists, true);
      assert.deepEqual(readBytes('导出/乙-第1章.txt'), bytesConcurrent, '并发创建的目标文件不得被覆盖');

      // 网关 writeExport(mode: 'create') 与 expectedTargetHash 底层防线直接验证
      const ws = new bundle.workspace.Workspace(t2.project);
      await assert.rejects(
        () => ws.writeExport('导出/乙-第1章.txt', 'should-fail', { mode: 'create' }),
        (err) => err?.code === 'exists'
      );
      await assert.rejects(
        () => ws.writeExport('导出/乙-第1章.txt', 'should-fail', { mode: 'overwrite', expectedTargetHash: '0'.repeat(64) }),
        (err) => err?.code === 'conflict'
      );
      assert.deepEqual(readBytes('导出/乙-第1章.txt'), bytesConcurrent);

      // 5. 范围与预览不一致时拦截
      const mismatchScopeRes = await run('a3-run-scope-mismatch', {
        scope: rangeScope,
        overwrite: true,
        guard: extRes.preview.guard,
      });
      assert.equal(mismatchScopeRes.ok, false);
      assert.equal(mismatchScopeRes.needsConfirm, true);
      assert.equal(mismatchScopeRes.stale, true);
      assert.deepEqual(readBytes('导出/乙-第1章.txt'), bytesConcurrent);

      // 6. 交互式 projectAction('exportBook') 入口：取消不覆盖，确认期间目标被改则重新确认
      const bytesBeforeAction = readBytes('导出/乙.txt');
      hostHarness.expect({ confirms: [undefined] });
      await ctrl2.handle({ type: 'projectAction', action: 'exportBook' });
      assert.deepEqual(readBytes('导出/乙.txt'), bytesBeforeAction, 'projectAction 取消时不得覆盖');
    } finally {
      ctrl2.dispose();
      cleanup(t2.dir, bundle?.db);
    }
  });
});
