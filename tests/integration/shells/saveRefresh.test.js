/**
 * 独立版编辑器里存一次盘，全书只刷新一次。
 *
 * 存完控制器当场刷新（`saveFile`），`fs.watch` 紧接着又报同一份文件，从前 250ms 之后再整本重算一遍——内容一样，白算。
 * 用真的 `FileHost`、真的 `fs.watch` 接一个真的控制器，数 `pushState`。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 存一章：只刷新一次 | 监听报来的正是刚存、刚刷新过的那一份 |
 * | 存完别的程序又改了这一份、同时动了别的文件：照样刷新 | 只认「就是刚存的那一份、之后没人动过」，外面的改动一个不漏 |
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-雨夜.txt';
const CH2 = 'chapters/002-渡口.txt';
/**
 * Linux 上 Node 22 的递归 `fs.watch`：文件被改名替换过一次（存盘就是这么写的），之后它的改动再也不报。
 * Node 24 和打包用的 bun 都没有这个毛病，所以只在这儿跳过，不改产品代码（2026-12-26 三个运行时各试过）。
 */
const LOSES_REPLACED =
  process.platform === 'linux' && !process.versions.bun && Number(process.versions.node.split('.')[0]) < 24
    ? 'Node 22 在 Linux 上丢掉改名替换之后的事件'
    : false;
/** Windows 上同一次保存会多报一回，还会多刷新一次：和从前一样，只是没省到。 */
const REPORTS_TWICE = process.platform === 'win32' ? 'Windows 上同一次保存还会多刷新一次' : false;
/** 比监听的 250ms 合并长得多：该来的第二次刷新早来了。 */
const QUIET_MS = 1200;

let bundle;
let t;
let host;
let controller;
let watch;
let sent;
let refreshes = 0;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(cond, label) {
  const deadline = Date.now() + 15000;
  while (!cond()) {
    assert.ok(Date.now() < deadline, `等不到：${label}`);
    await wait(20);
  }
}

async function save(rel, text) {
  const { hash } = bundle.fsm;
  await controller.handle({ type: 'saveFile', path: rel, text, baseHash: hash(t.read(rel)) });
  const last = sent.findLast((m) => m.type.startsWith('editor'));
  assert.equal(last?.type, 'editorSaved', JSON.stringify(last));
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    fileHost: './src/shells/standalone/fileHost.ts',
    fsm: './src/core/model/fs.ts',
    db: './src/core/runtime/db.ts',
  });
  sent = [];
  t = await makeTempProject(bundle.project, { prefix: 'save-refresh', title: '存一次刷一次' });
  t.write(CH1, '雨下了三天。\n');
  t.write(CH2, '船来了。\n');
  // 不碰这台机器上真的设置。
  const config = { read: () => undefined, write: async () => undefined };
  host = new bundle.fileHost.FileHost(config, (m) => sent.push(m), t.dir);
  bundle.host.initHost(host);
  t.project.invalidate();
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'editor', post: (m) => sent.push(m), reveal() {} });
  await controller.handle({ type: 'ready' });
  const pushState = controller.pushState.bind(controller);
  controller.pushState = (opts) => {
    refreshes++;
    return pushState(opts);
  };
  // 与 workspaceHub 的接法一样。
  watch = host.watch(t.project, () => {
    t.project.invalidate();
    void controller.pushState({ dedupe: true });
  });
  // 建工程那一阵的事件先过去。
  await wait(QUIET_MS);
});

after(async () => {
  watch?.dispose();
  controller?.dispose();
  await wait(50);
  if (t) cleanup(t.dir, bundle?.db);
});

describe('独立版存盘后的刷新', () => {
  beforeEach(async () => {
    await wait(QUIET_MS);
    refreshes = 0;
  });

  test('存一章只刷新一次', { skip: REPORTS_TWICE }, async () => {
    await save(CH1, '雨停了。\n');
    assert.equal(refreshes, 1, '存完当场刷新');
    await wait(QUIET_MS);
    assert.equal(refreshes, 1, '监听又为同一次保存刷了一遍');
  });

  test('接着再存一次，照样各刷新一次', { skip: REPORTS_TWICE }, async () => {
    await save(CH1, '雨停了，天亮了。\n');
    await save(CH1, '雨停了，天大亮了。\n');
    await wait(QUIET_MS);
    assert.equal(refreshes, 2);
  });

  test('存完别的程序又改了这一份：再刷新', { skip: LOSES_REPLACED }, async () => {
    await save(CH1, '存下的。\n');
    t.write(CH1, '别处改的。\n');
    await until(() => refreshes >= 2, '外面改动引发的刷新');
  });

  test('存的同时别的文件也变了：再刷新', async () => {
    await save(CH1, '又存一次。\n');
    t.write(CH2, '船走了。\n');
    await until(() => refreshes >= 2, '另一份改动引发的刷新');
  });

  test('没经过编辑器的改动照旧刷新', async () => {
    t.write(CH2, '船又来了。\n');
    await until(() => refreshes >= 1, '外面改动引发的刷新');
  });
});
