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
});
