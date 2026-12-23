/**
 * 生成途中别的消息出错，不替正在跑的那一次放锁（`controller/index.ts` 的 `handle`）。
 *
 * 从前兜底的 catch 不分是哪条消息，一律把生成位清掉：写到一半时点开一个读不到的文件，`busy` 就成了 false——
 * 「停止」停不住那一次，外部 agent 还能再占一把锁同时写盘。
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let controller;
const posted = [];

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings();
  bundle.host.initHost(
    makeFakeHost({
      settings: () => settings,
      overrides: {
        openFile: async () => {
          throw new Error('读不到');
        },
      },
    }).host
  );
  t = await makeTempProject(bundle.project, { prefix: 'lock' });
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle.db);
});

test('打开文件抛错：生成位还在，说的是「还忙着」，停止停得住', async () => {
  const run = controller.beginGeneration();
  posted.length = 0;
  await controller.handle({ type: 'openFile', path: 'chapters/001.txt' });
  assert.ok(posted.some((m) => m.type === 'toast' && m.level === 'error'));
  assert.equal(controller.busy, true);
  assert.equal(posted.find((m) => m.type === 'busy').value, true);
  assert.equal(controller.beginGeneration(), undefined, '同时又占上了一把');
  controller.stopGeneration();
  assert.equal(run.signal.aborted, true);
  run.release();
  assert.equal(controller.busy, false);
});

test('没有在跑的：照样告诉前端不忙', async () => {
  posted.length = 0;
  await controller.handle({ type: 'openFile', path: 'chapters/001.txt' });
  assert.equal(posted.find((m) => m.type === 'busy').value, false);
});
