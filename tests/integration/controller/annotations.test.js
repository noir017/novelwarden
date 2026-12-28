/**
 * 批注的后端一半（`controller/annotations.ts`）：编辑区与面板经消息要批注、改批注。读写本身在
 * tests/integration/features/annotations.test.js。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | `requestAnnotations`：还没有批注回空的一份；`have` 对得上只回指纹 | 磁盘上变过前端才重画；没变的不重发一遍 |
 * | `annotationOp add`：回 `annotationOpDone`（带编号），随后广播那一份的新批注（不带 `requestId`） | 两块编辑区、面板都跟着变，不必等文件监听转一圈 |
 * | 出错（「其它」没写说明、编号不对）回 `ok: false` 与原因，不抛 | 前端 toast 那句话 |
 * | `requestAnnotationsOverview`：带称呼与按磁盘定位的第几段 | 面板「全书」那一页 |
 * | 不能批的路径（回收站）回空的一份 | 第 7 条 |
 * | `annotationOp reanchor`：改圈选中的那段 | 面板「圈选中的字」 |
 * | `attachAnnotations`：有待处理批注的才挂「批注」附件、不重复挂；发送时生成带标记的全文 | 「交给 Agent」直接挂全文 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle, ACP_SKIP } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

const CH = 'chapters/003-夜访.txt';
const TEXT = '　　门开了。\n\n　　他缓缓抬起头。\n';

let bundle;
let t;
let controller;
let posted = [];
const lastOf = (type) => [...posted].reverse().find((m) => m.type === type);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = await makeTempProject(bundle.project, { prefix: 'ann-controller' });
  t.write(CH, TEXT);
  t.project.invalidate();
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('批注：消息', () => {
  let sig;

  test('还没有批注：回空的一份', async () => {
    posted = [];
    await controller.handle({ type: 'requestAnnotations', requestId: 'r1', path: CH });
    const msg = lastOf('annotations');
    assert.equal(msg.requestId, 'r1');
    assert.deepEqual(msg.items, []);
    sig = msg.sig;
  });

  test('加一条：回执带编号，随后广播新的一份', async () => {
    posted = [];
    await controller.handle({
      type: 'annotationOp',
      requestId: 'op1',
      path: CH,
      op: { kind: 'add', mode: 'delete', note: '', quote: '他缓缓抬起头。', start: TEXT.indexOf('他'), end: TEXT.indexOf('他') + 7 },
    });
    const done = lastOf('annotationOpDone');
    assert.deepEqual({ ok: done.ok, id: done.id, requestId: done.requestId }, { ok: true, id: 'a1', requestId: 'op1' });
    const pushed = lastOf('annotations');
    assert.equal(pushed.requestId, undefined);
    assert.equal(pushed.items.length, 1);
    assert.notEqual(pushed.sig, sig);
    sig = pushed.sig;
  });

  test('have 对得上只回指纹', async () => {
    posted = [];
    await controller.handle({ type: 'requestAnnotations', requestId: 'r2', path: CH, have: sig });
    const msg = lastOf('annotations');
    assert.equal(msg.sig, sig);
    assert.equal(msg.items, undefined);
  });

  test('出错回 ok: false 与原因，不抛', async () => {
    posted = [];
    await controller.handle({ type: 'annotationOp', requestId: 'op2', path: CH, op: { kind: 'close', id: 'a9' } });
    const done = lastOf('annotationOpDone');
    assert.equal(done.ok, false);
    assert.match(done.error, /没有编号 a9/);
    await controller.handle({
      type: 'annotationOp',
      requestId: 'op3',
      path: CH,
      op: { kind: 'add', mode: 'other', quote: '门开了。', start: 2, end: 6 },
    });
    assert.match(lastOf('annotationOpDone').error, /要写一句说明/);
  });

  test('全书：带称呼与第几段', async () => {
    posted = [];
    await controller.handle({ type: 'requestAnnotationsOverview', requestId: 'ov1' });
    const msg = lastOf('annotationsOverview');
    assert.equal(msg.requestId, 'ov1');
    assert.equal(msg.files.length, 1);
    assert.equal(msg.files[0].path, CH);
    assert.match(msg.files[0].label, /夜访/);
    assert.equal(msg.files[0].items[0].hit.para, 2);
  });

  test('重新圈定：改圈选中的那段', async () => {
    posted = [];
    await controller.handle({ type: 'annotationOp', requestId: 'op4', path: CH, op: { kind: 'reanchor', id: 'a1', quote: '门开了。', start: 2, end: 6 } });
    assert.equal(lastOf('annotationOpDone').ok, true);
    const item = lastOf('annotations').items[0];
    assert.deepEqual([item.quote, item.start, item.end], ['门开了。', 2, 6]);
  });

  test('标为已解决 / 重新打开：保留 id / quote / note；全已解决时不挂交给 Agent 的附件', async () => {
    posted = [];
    await controller.handle({ type: 'annotationOp', requestId: 'op-res', path: CH, op: { kind: 'resolve', id: 'a1' } });
    assert.equal(lastOf('annotationOpDone').ok, true);
    let item = lastOf('annotations').items[0];
    assert.equal(item.status, 'resolved');
    assert.equal(item.quote, '门开了。');

    if (!ACP_SKIP) {
      posted = [];
      await controller.handle({ type: 'attachAnnotations', paths: [CH] });
      assert.equal(posted.filter((m) => m.type === 'agentAttachments').length, 0, '只有已解决批注时不挂附件');
    }

    posted = [];
    await controller.handle({ type: 'annotationOp', requestId: 'op-reopen', path: CH, op: { kind: 'reopen', id: 'a1' } });
    assert.equal(lastOf('annotationOpDone').ok, true);
    item = lastOf('annotations').items[0];
    assert.equal(item.status, undefined);
    assert.equal(item.quote, '门开了。');
  });

  test('交给 Agent：有待处理批注的才挂附件、不重复挂；发送时生成带标记的全文', { skip: ACP_SKIP }, async () => {
    posted = [];
    await controller.handle({ type: 'attachAnnotations', paths: [CH, 'chapters/没有批注.txt'] });
    await controller.handle({ type: 'attachAnnotations', paths: [CH] });
    const pushed = posted.filter((m) => m.type === 'agentAttachments');
    assert.equal(pushed.length, 1, '第二次没有新挂的，不再推');
    assert.equal(pushed[0].items.length, 1);
    assert.equal(pushed[0].items[0].kind, 'annotations');
    assert.match(pushed[0].items[0].label, /^批注 · .*夜访.*（1 条）$/);

    const notes = [];
    const mgr = controller.addon('acp').manager;
    const block = await mgr.attachmentToBlock(mgr.pending[0], notes);
    assert.equal(block.type, 'resource');
    assert.ok(block.text.includes('　　<a1>门开了。</a1>\n\n　　他缓缓抬起头。'), block.text);
    assert.match(block.text, /\[a1\] 删除 · 第 1 段/);
    assert.match(block.text, /annotations done/);
    assert.deepEqual(notes, []);
    mgr.pending = [];
  });

  test('回收站里的路径：回空的一份', async () => {
    posted = [];
    await controller.handle({ type: 'requestAnnotations', requestId: 'r3', path: '.novelwarden/.trash/x.txt' });
    assert.deepEqual(lastOf('annotations').items, []);
  });

  test('清空本文件：全部移掉，回执 ok，随后广播空的一份', async () => {
    posted = [];
    await controller.handle({ type: 'annotationOp', requestId: 'op9', path: CH, op: { kind: 'clear' } });
    assert.equal(lastOf('annotationOpDone').ok, true);
    assert.deepEqual(lastOf('annotations').items, []);
  });

  test('GH-9 联动：批注增删/已解决/重开实时推送 ProjectTree.pendingAnnotations 且仅计待处理项', async () => {
    await controller.handle({ type: 'switchTab', tab: 'project' });
    posted = [];
    await controller.handle({
      type: 'annotationOp',
      requestId: 'gh9-add',
      path: CH,
      op: { kind: 'add', mode: 'edit', note: '补细节', quote: '门开了。', start: 2, end: 6 },
    });
    const addedId = lastOf('annotationOpDone').id;
    assert.ok(addedId);
    const treeAfterAdd = lastOf('project')?.tree;
    assert.ok(treeAfterAdd, '新增批注应即时推送工程树');
    assert.equal(treeAfterAdd.pendingAnnotations.total, 1);
    assert.equal(treeAfterAdd.pendingAnnotations.files[0].target, CH);
    assert.equal(treeAfterAdd.pendingAnnotations.files[0].open, 1);

    posted = [];
    await controller.handle({
      type: 'annotationOp',
      requestId: 'gh9-resolve',
      path: CH,
      op: { kind: 'resolve', id: addedId },
    });
    const treeAfterResolve = lastOf('project')?.tree;
    assert.ok(treeAfterResolve, '标记已解决应即时推送工程树');
    assert.equal(treeAfterResolve.pendingAnnotations.total, 0);
    assert.deepEqual(treeAfterResolve.pendingAnnotations.files, []);

    posted = [];
    await controller.handle({
      type: 'annotationOp',
      requestId: 'gh9-reopen',
      path: CH,
      op: { kind: 'reopen', id: addedId },
    });
    const treeAfterReopen = lastOf('project')?.tree;
    assert.ok(treeAfterReopen, '重新打开应即时推送工程树');
    assert.equal(treeAfterReopen.pendingAnnotations.total, 1);

    await controller.handle({ type: 'annotationOp', requestId: 'gh9-clear', path: CH, op: { kind: 'clear' } });
  });
});
