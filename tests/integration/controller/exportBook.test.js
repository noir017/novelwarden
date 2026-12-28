/**
 * 导出 TXT 弹窗后端消息闭环（`previewExportBook` / `runExportBook`）集成回归（GH-11）。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let controller;
let posted = [];

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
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
    assert.equal(t.read('导出/雪原钟声-第一卷.txt'), '原有内容不动\n');

    // 带 overwrite: true 后覆盖成功
    posted = [];
    await controller.handle({
      type: 'runExportBook',
      requestId: 'run-3',
      scope: { kind: 'volume', volume: '第一卷' },
      overwrite: true,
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
});
