/**
 * WorkspaceHub：一个进程同时开几个工程，每个窗口（连接）各绑一个或者空着。
 * 测试写进临时目录，设置存内存，不碰 ~/.novelwarden。
 *
 * FileHost / ChatController / initHost 共享模块级单例，必须 loadBundle。
 */
const { describe, test, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBundle, loadModule } = require('../../helpers/load');

const bundle = loadBundle({
  workspaceHub: './src/shells/standalone/workspaceHub.ts',
  fileHost: './src/shells/standalone/fileHost.ts',
  scopedHost: './src/shells/standalone/scopedHost.ts',
  progress: './src/core/runtime/progress.ts',
  host: './src/core/host.ts',
  secrets: './src/core/llm/registry.ts',
  stores: './src/core/stores.ts',
  workspace: './src/core/workspace/index.ts',
  candidatesWs: './src/core/workspace/candidates.ts',
});

const { readWindowState, writeWindowState, rememberOpen, rememberClosed } = loadModule(
  'src/shells/standalone/windowState.ts'
);


const { WorkspaceHub } = bundle.workspaceHub;
const { FileHost } = bundle.fileHost;
const { Workspace } = bundle.workspace;
const { ScopedHost, currentScope, runInScope } = bundle.scopedHost;

let windowDir;
let projA;
let projB;
/** 不在任何窗口上下文里的广播（启动期的 getHost()）。 */
let stray;
/** 设置存内存，不碰 ~/.novelwarden/config.json。 */
let config;
/** @type {InstanceType<typeof WorkspaceHub>} */
let hub;
let windows;

// 必须与生产代码同源：workspaceHub.ts 用的是 **异步** fsp.realpath，而
// Node 在 Windows 上两者对 8.3 短名的处理相反——fs.realpathSync 原样保留
// `RUNNER~1`，fsp.realpath 会展开成 `runneradmin`。CI 的 runner 用户名超过
// 8 字符，os.tmpdir() 就返回短名，用 sync 版对期望值会与实现差一截路径。
// 本机用户名短，短名不出现，所以这个坑只在 CI 上炸。
function real(p) {
  return fs.realpathSync.native(p);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 开一个窗口。`project` 是它网址上的 `?project=`。 */
async function openWindow(project) {
  const messages = [];
  const conn = hub.connect((m) => messages.push(m), project);
  windows.push(conn);
  await conn.ready;
  return {
    conn,
    messages,
    ofType: (type) => messages.filter((m) => m.type === type),
    last: (type) => messages.filter((m) => m.type === type).pop(),
    send: (msg) => hub.receive(conn, msg),
    clear: () => {
      messages.length = 0;
    },
  };
}

before(() => {
  windowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-win-'));
  projA = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-a-'));
  projB = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-b-'));
  fs.writeFileSync(path.join(projA, 'note-a.txt'), 'a', 'utf8');
  fs.writeFileSync(path.join(projB, 'note-b.txt'), 'b', 'utf8');

  stray = [];
  config = {
    data: undefined,
    read() {
      return this.data;
    },
    async write(s) {
      this.data = s;
    },
  };
  bundle.host.initHost(new ScopedHost(new FileHost(config, (m) => stray.push(m))));
  bundle.progress.setTaskOwnerResolver(() => currentScope()?.owner);
  bundle.secrets.initSecrets({
    data: Object.create(null),
    async get(k) {
      return this.data[k];
    },
    async set(k, v) {
      this.data[k] = v;
    },
    async delete(k) {
      delete this.data[k];
    },
  });
});

beforeEach(() => {
  windows = [];
  stray.length = 0;
  hub = new WorkspaceHub({ config, windowDir, idleMs: 20 });
});

afterEach(async () => {
  for (const c of windows) {
    hub.disconnect(c);
  }
  await hub.closeAll();
  // closeAll 不清 lastOpen（服务关闭要留着它），用例之间各自从「没打开过」开始。
  rememberClosed(windowDir);
});

after(() => {
  fs.rmSync(windowDir, { recursive: true, force: true });
  fs.rmSync(projA, { recursive: true, force: true });
  fs.rmSync(projB, { recursive: true, force: true });
});

describe('操作记录', () => {
  const event = (at) => ({ t: 1, s: 'abc', k: 'click', at });

  test('缺省关：送来的不写；开关推给所有窗口；导出只回给要的那个；清空', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-usage-'));
    const before = process.env.NOVELWARDEN_HOME;
    process.env.NOVELWARDEN_HOME = home;
    try {
      const a = await openWindow();
      const b = await openWindow();
      assert.equal(a.last('usage').status.enabled, false);
      await a.send({ type: 'usageEvents', events: [event('#early')] });
      assert.equal(fs.existsSync(path.join(home, 'usage')), false);
      await a.send({ type: 'setUsageTrace', enabled: true });
      assert.equal(b.last('usage').status.enabled, true);
      await a.send({ type: 'usageEvents', events: [event('#save')] });
      await a.send({ type: 'exportUsage' });
      assert.equal(JSON.parse(a.last('usageExport').text).at, '#save');
      assert.equal(b.last('usageExport'), undefined);
      await a.send({ type: 'clearUsage' });
      assert.equal(b.last('usage').status.days, 0);
      await a.send({ type: 'setUsageTrace', enabled: false });
      assert.equal(config.data.usageTrace, false);
    } finally {
      if (before === undefined) delete process.env.NOVELWARDEN_HOME;
      else process.env.NOVELWARDEN_HOME = before;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test('定时送来的记录不算操作：不改「最近操作的工程」', async () => {
    const a = await openWindow();
    await a.send({ type: 'openFolder', path: projA });
    const b = await openWindow(projB);
    await b.send({ type: 'windowFocus' });
    assert.equal(hub.defaultRoot(), real(projB));
    await a.send({ type: 'usageEvents', events: [event('#x')] });
    assert.equal(hub.defaultRoot(), real(projB));
  });
});

describe('WorkspaceHub：一个窗口', () => {
  test('打开目录后这个窗口的 snapshot 只有一项，id 是 realpath', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    const snap = hub.snapshot(w.conn);
    assert.equal(snap.currentId, real(projA));
    assert.equal(snap.items.length, 1);
    assert.equal(snap.items[0].root, real(projA));
    assert.equal(snap.items[0].name, path.basename(projA));
    assert.equal(snap.openInNewWindow, true);
    assert.ok(hub.controllerOf(projA));
    assert.ok(w.ofType('init').length > 0);
  });

  test('同一 realpath 再 open 不重建 controller、不重推 init', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    const first = hub.controllerOf();
    const inits = w.ofType('init').length;
    await w.send({ type: 'openFolder', path: path.join(projA, '.') });
    assert.equal(hub.controllerOf(), first);
    assert.equal(w.ofType('init').length, inits);
  });

  test('replace 换成另一目录：这个窗口只留新的，旧的没有窗口了按空闲回收', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    await w.send({ type: 'openFolder', path: projB });
    assert.equal(hub.snapshot(w.conn).currentId, real(projB));
    await sleep(80);
    assert.deepEqual(hub.openRoots(), [real(projB)]);
  });

  test('mode add 在已有工程时不改当前 id', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    await w.send({ type: 'openFolder', path: projB, mode: 'add' });
    assert.equal(hub.snapshot(w.conn).currentId, real(projA));
    assert.ok(w.ofType('toast').some((m) => m.message.includes('一个工程')));
  });

  test('close 后窗口为空、工程当场关掉；lastOpen 清掉、recents 保留', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    await w.send({ type: 'closeFolder' });
    assert.equal(hub.snapshot(w.conn).currentId, null);
    assert.equal(w.last('workspaces').currentId, null);
    assert.deepEqual(hub.openRoots(), []);
    assert.equal(hub.controllerOf(), undefined);
    const win = readWindowState(windowDir);
    assert.equal(win.lastOpen, null);
    assert.ok(win.recents.some((r) => r.root === real(projA)));
  });

  test('不是目录则 toast，窗口不变', async () => {
    const w = await openWindow();
    const file = path.join(windowDir, 'not-a-dir.txt');
    fs.writeFileSync(file, 'x', 'utf8');
    await w.send({ type: 'openFolder', path: file });
    assert.equal(hub.snapshot(w.conn).currentId, null);
    assert.ok(w.ofType('toast').some((m) => m.message.includes('不是目录')));
  });

  test('目录不存在则 toast；已开着的工程不受影响', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    await w.send({ type: 'openFolder', path: path.join(windowDir, 'no-such-book') });
    assert.equal(hub.snapshot(w.conn).currentId, real(projA));
    assert.ok(w.ofType('toast').some((m) => m.message.includes('不存在')));
  });

  test('listHostDir 只回发起的窗口，条目没有正文', async () => {
    const w = await openWindow();
    const other = await openWindow();
    await w.send({ type: 'listHostDir', path: projA });
    const listing = w.ofType('hostDir')[0];
    assert.ok(listing);
    assert.ok(listing.entries.some((e) => e.name === 'note-a.txt'));
    assert.ok(listing.entries.every((e) => !('text' in e) && !('content' in e)));
    assert.equal(other.ofType('hostDir').length, 0);
  });

  test('空窗口里「文件」页要根目录、编辑器核对磁盘：静静吃掉，不弹「请先打开文件夹」', async () => {
    const w = await openWindow();
    w.clear();
    await w.send({ type: 'listDir', dirs: [''] });
    await w.send({ type: 'checkEditorFiles', files: [] });
    assert.equal(w.ofType('toast').length, 0);
  });

  test('空窗口 ready 不发 init', async () => {
    const w = await openWindow();
    w.clear();
    await w.send({ type: 'ready' });
    assert.ok(w.ofType('workspaces').some((m) => m.currentId === null));
    assert.ok(w.ofType('settings').length > 0);
    assert.equal(w.ofType('init').length, 0);
  });

  test('空窗口发创作消息：提示先打开文件夹', async () => {
    const w = await openWindow();
    await w.send({ type: 'stop' });
    assert.ok(w.ofType('toast').some((m) => /打开文件夹/.test(m.message)));
  });

  test('createFile 写空文件，已存在则拒绝', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    w.clear();
    await w.send({ type: 'createFile', relPath: 'fresh.md' });
    assert.equal(fs.readFileSync(path.join(projA, 'fresh.md'), 'utf8'), '');
    assert.ok(w.ofType('editorOpen').some((m) => m.file.path === 'fresh.md'));
    w.clear();
    await w.send({ type: 'createFile', relPath: 'fresh.md' });
    assert.ok(w.ofType('toast').some((m) => /已存在/.test(m.message)));
  });

  test('createFile 无工程则 toast', async () => {
    const w = await openWindow();
    await w.send({ type: 'createFile', relPath: 'x.md' });
    assert.ok(w.ofType('toast').some((m) => /打开文件夹/.test(m.message)));
  });

  test('openReadme 打开工程根 README', async () => {
    fs.writeFileSync(path.join(projA, 'README.md'), '# hi', 'utf8');
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    w.clear();
    await w.send({ type: 'openReadme' });
    assert.ok(w.ofType('editorOpen').some((m) => m.file.path === 'README.md'));
  });
});

describe('WorkspaceHub：几个窗口', () => {
  test('两个窗口各开一个工程，互不干扰', async () => {
    const a = await openWindow();
    const b = await openWindow();
    await a.send({ type: 'openFolder', path: projA });
    await b.send({ type: 'openFolder', path: projB });
    assert.equal(hub.snapshot(a.conn).currentId, real(projA));
    assert.equal(hub.snapshot(b.conn).currentId, real(projB));
    assert.deepEqual(hub.openRoots().sort(), [real(projA), real(projB)].sort());
    assert.notEqual(hub.controllerOf(projA), hub.controllerOf(projB));
  });

  test('工程的消息只发给开着它的窗口', async () => {
    const a = await openWindow();
    const b = await openWindow();
    await a.send({ type: 'openFolder', path: projA });
    await b.send({ type: 'openFolder', path: projB });
    a.clear();
    b.clear();
    await a.send({ type: 'createFile', relPath: 'only-a.md' });
    assert.ok(a.ofType('editorOpen').some((m) => m.file.path === 'only-a.md'));
    assert.equal(b.ofType('editorOpen').length, 0);
    fs.rmSync(path.join(projA, 'only-a.md'));
  });

  test('getHost() 落到所在窗口的上下文，不广播给别的窗口', async () => {
    const a = await openWindow(projA);
    const b = await openWindow(projB);
    a.clear();
    b.clear();
    await runInScope(a.conn.runtime.scope, async () => {
      await Promise.resolve();
      bundle.host.getHost().toast('只给 A');
    });
    assert.ok(a.ofType('toast').some((m) => m.message === '只给 A'));
    assert.equal(b.ofType('toast').length, 0);
    assert.equal(stray.length, 0);
  });

  test('长任务只出现在它那个工程的窗口里', async () => {
    const a = await openWindow(projA);
    const b = await openWindow(projB);
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    a.clear();
    b.clear();
    const running = runInScope(a.conn.runtime.scope, () =>
      bundle.progress.runTask('测试任务', () => gate)
    );
    await sleep(10);
    assert.ok(a.last('tasks').tasks.some((t) => t.title === '测试任务'));
    assert.ok(b.ofType('tasks').every((m) => m.tasks.length === 0));
    release();
    await running;
  });

  test('两个窗口开同一个工程共用一份 controller；一个窗口关掉不影响另一个', async () => {
    const a = await openWindow();
    const b = await openWindow();
    await a.send({ type: 'openFolder', path: projA });
    await b.send({ type: 'openFolder', path: projA });
    assert.equal(hub.openRoots().length, 1);
    await a.send({ type: 'closeFolder' });
    assert.equal(hub.snapshot(a.conn).currentId, null);
    assert.equal(hub.snapshot(b.conn).currentId, real(projA));
    assert.ok(hub.controllerOf(projA));
  });

  test('新窗口带 ?project= 就开那个工程，不带落到最近操作的那个', async () => {
    const a = await openWindow(projA);
    assert.equal(hub.snapshot(a.conn).currentId, real(projA));
    const b = await openWindow(projB);
    assert.equal(hub.snapshot(b.conn).currentId, real(projB));
    const c = await openWindow();
    assert.equal(hub.snapshot(c.conn).currentId, real(projB));
    await a.send({ type: 'windowFocus' });
    const d = await openWindow();
    assert.equal(hub.snapshot(d.conn).currentId, real(projA));
    assert.equal(readWindowState(windowDir).lastOpen, real(projA));
  });

  test('?project= 指向不存在的目录：空窗口 + toast', async () => {
    const w = await openWindow(path.join(windowDir, 'gone-book'));
    assert.equal(hub.snapshot(w.conn).currentId, null);
    assert.ok(w.ofType('toast').some((m) => m.message.includes('不存在')));
  });

  test('MCP：带 project 落到那个工程，不带落到最近操作的；没开着的回 undefined', async () => {
    const a = await openWindow(projA);
    await openWindow(projB);
    await a.send({ type: 'windowFocus' });
    assert.ok(hub.mcpBackend(projA));
    assert.ok(hub.mcpBackend(projB));
    assert.ok(hub.mcpBackend());
    assert.equal(hub.controllerOf(), hub.controllerOf(projA));
    assert.equal(hub.mcpBackend(path.join(windowDir, 'not-open')), undefined);
  });

  test('MCP 按需加载：ensureMcpBackend 自动打开已初始化工程，未初始化或不存在的回 undefined', async () => {
    const initProj = path.join(windowDir, 'init-book');
    fs.mkdirSync(path.join(initProj, '.novelwarden'), { recursive: true });
    fs.writeFileSync(path.join(initProj, '.novelwarden', 'project.json'), JSON.stringify({ name: 'test' }));

    assert.equal(hub.mcpBackend(initProj), undefined);
    const backend = await hub.ensureMcpBackend(initProj);
    assert.ok(backend);
    assert.ok(hub.openRoots().includes(real(initProj)));

    const uninit = path.join(windowDir, 'plain-dir');
    fs.mkdirSync(uninit, { recursive: true });
    assert.equal(await hub.ensureMcpBackend(uninit), undefined);
    assert.equal(await hub.ensureMcpBackend(path.join(windowDir, 'not-exist')), undefined);
  });

  test('MCP 书单：开着的加书库目录下一层里已初始化的，去重，不看隐藏目录与未初始化的', async () => {
    const lib = path.join(windowDir, 'library');
    const mk = (name, meta = '.novelwarden') => {
      const dir = path.join(lib, name);
      fs.mkdirSync(path.join(dir, meta), { recursive: true });
      fs.writeFileSync(path.join(dir, meta, 'project.json'), '{}');
      return dir;
    };
    const one = mk('book-one');
    mk('book-two', '.novelforge');
    mk('.hidden');
    fs.mkdirSync(path.join(lib, 'plain'), { recursive: true });
    const h2 = new WorkspaceHub({ config, windowDir, idleMs: 20, libraryDirs: [lib, lib, path.join(windowDir, 'missing')] });
    try {
      await h2.ensureMcpBackend(one);
      const books = (await h2.listBooks()).filter((b) => b.root.startsWith(real(lib)));
      assert.deepEqual(
        books.map((b) => [b.name, b.open]),
        [
          ['book-one', true],
          ['book-two', false],
        ]
      );
      assert.equal(books[0].root, real(one));
      const backend = await h2.ensureMcpBackend(books[1].root);
      assert.equal(backend.root, books[1].root);
    } finally {
      await h2.closeAll();
      fs.rmSync(lib, { recursive: true, force: true });
    }
  });

  test('窗口全关了：最近操作的工程留着（MCP 还要用），别的空闲回收', async () => {
    const a = await openWindow(projA);
    const b = await openWindow(projB);
    hub.disconnect(a.conn);
    hub.disconnect(b.conn);
    await sleep(80);
    assert.deepEqual(hub.openRoots(), [real(projB)]);
  });

  test('窗口在空闲期内回来（刷新）就接着用同一份', async () => {
    const a = await openWindow(projA);
    await openWindow(projB);
    const ctrl = hub.controllerOf(projA);
    hub.disconnect(a.conn);
    const again = await openWindow(projA);
    await sleep(80);
    assert.equal(hub.controllerOf(projA), ctrl);
    assert.equal(hub.snapshot(again.conn).currentId, real(projA));
  });

  test('改设置：所有窗口都收到新设置与新的 openInNewWindow；不带这一项保持原值', async () => {
    const a = await openWindow(projA);
    const b = await openWindow();
    await a.send({ type: 'switchTab', tab: 'settings' });
    const current = a.last('settings').settings;
    await a.send({ type: 'saveSettings', settings: { ...current, openInNewWindow: false } });
    assert.equal(b.last('settings').settings.openInNewWindow, false);
    assert.equal(b.last('workspaces').openInNewWindow, false);
    await a.send({ type: 'saveSettings', settings: { ...current, openInNewWindow: undefined } });
    assert.equal(b.last('settings').settings.openInNewWindow, false);
    await a.send({ type: 'saveSettings', settings: { ...current, openInNewWindow: true } });
    assert.equal(b.last('workspaces').openInNewWindow, true);
  });
});

// 欢迎页「新建一本书」「导入写好的书」（2026-10-24）。
// 外部 agent 带 project 打开的书没有窗口，从前没有谁安排它们回收：挨本翻一遍书库，就全开着直到服务关。
// 用假时钟走真实的时长（窗口走了一分钟、agent 用过十分钟），不赌机器快慢。
describe('WorkspaceHub：没有窗口的工程定时清扫', () => {
  const MIN = 60_000;
  let tick;

  beforeEach(async (t) => {
    await hub.closeAll();
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 });
    tick = (ms) => t.mock.timers.tick(ms);
    hub = new WorkspaceHub({ config, windowDir });
  });

  /** 一本已初始化、没有窗口、由 agent 打开的书；最近操作的是 projA。 */
  async function openedByMcp() {
    const book = path.join(windowDir, 'mcp-book');
    fs.mkdirSync(path.join(book, '.novelwarden'), { recursive: true });
    fs.writeFileSync(path.join(book, '.novelwarden', 'project.json'), '{}');
    await openWindow(projA);
    return { root: real(book), backend: await hub.ensureMcpBackend(book) };
  }
  const call = (backend) => backend.call('catalog', {}, new AbortController().signal);

  test('agent 打开的：十分钟没人用就关；再用到时重新打开', async () => {
    const { root } = await openedByMcp();
    tick(9 * MIN);
    assert.ok(hub.openRoots().includes(root));
    tick(2 * MIN);
    assert.deepEqual(hub.openRoots(), [real(projA)]);
    const again = await hub.ensureMcpBackend(root);
    assert.equal((await call(again)).isError, false);
  });

  test('agent 隔一会儿调一次：一直是同一份，不来回重开', async () => {
    const { root, backend } = await openedByMcp();
    const ctrl = hub.controllerOf(root);
    for (let i = 0; i < 4; i++) {
      tick(8 * MIN);
      await call(backend);
    }
    assert.ok(hub.controllerOf(root) === ctrl);
  });

  test('有任务在跑：到点也不关，跑完再关', async () => {
    const { root } = await openedByMcp();
    let release;
    const running = runInScope({ host: new FileHost(config, () => {}), owner: root }, () =>
      bundle.progress.runTask('测试任务', () => new Promise((r) => (release = r)))
    );
    tick(30 * MIN);
    assert.ok(hub.openRoots().includes(root));
    release();
    await running;
    tick(2 * MIN);
    assert.deepEqual(hub.openRoots(), [real(projA)]);
  });

  test('网页上开着的：不管多久没动都不关', async () => {
    const { root } = await openedByMcp();
    await openWindow(root);
    await openWindow(projA);
    tick(60 * MIN);
    assert.deepEqual(hub.openRoots().sort(), [real(projA), root].sort());
  });

  // 等着回答的那件事算「在跑东西」：弹窗不取消，它就停在那里，这本书也永远关不掉。
  for (const [who, useMcp] of [['没人用', false], ['外部 agent 还在用', true]]) {
    test(`任务停在没答的弹窗上、窗口走了一分钟（${who}）：弹窗按取消处理，任务往下走，工程照样回收`, async () => {
      const { root, backend } = await openedByMcp();
      const w = await openWindow(root);
      await openWindow(projA);
      const rt = w.conn.runtime;
      const running = runInScope(rt.scope, () => bundle.progress.runTask('测试任务', () => rt.host.confirm('要开始吗？', ['开始'])));
      await new Promise((r) => setImmediate(r));
      hub.disconnect(w.conn);
      if (useMcp) {
        await call(backend);
      }
      tick(2 * MIN);
      assert.equal(await Promise.race([running, new Promise((r) => setTimeout(r, 2000, '还在等'))]), undefined);
      tick(11 * MIN);
      assert.deepEqual(hub.openRoots(), [real(projA)]);
    });
  }

  // 从前到点时它正好是「最近操作」的那本就不管了、也不再重排，之后换了别的书，它就一直开到服务关。
  test('窗口走了、当时还是最近操作的工程：换成别的书之后照样回收', async () => {
    const a = await openWindow(projA);
    hub.disconnect(a.conn);
    tick(5 * MIN);
    assert.deepEqual(hub.openRoots(), [real(projA)]);
    await openWindow(projB);
    tick(MIN);
    assert.deepEqual(hub.openRoots(), [real(projB)]);
  });
});

describe('WorkspaceHub：欢迎页新建一本书', () => {
  test('createProject：在「放在」下建好、初始化，只回 projectCreated（打开由前端照常发 openFolder）', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-new-'));
    try {
      const w = await openWindow();
      const other = await openWindow();
      await w.send({ type: 'createProject', parent, title: '雪夜', author: '某某', importFrom: '/tmp/原稿.txt' });
      const made = w.last('projectCreated');
      // 真实路径：与打开之后的 currentId 同一个口径。
      assert.equal(made.root, real(path.join(parent, '雪夜')));
      assert.equal(made.importFrom, '/tmp/原稿.txt');
      const manifest = JSON.parse(fs.readFileSync(path.join(parent, '雪夜', '.novelwarden', 'project.json'), 'utf8'));
      assert.equal(manifest.title, '雪夜');
      assert.equal(manifest.author, '某某');
      // 还没打开：开在这个窗口还是新窗口是前端的事。
      assert.equal(hub.snapshot(w.conn).currentId, null);
      assert.equal(other.ofType('projectCreated').length, 0);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  test('createProject 没建成：只回这个窗口一条 toast，不回 projectCreated', async () => {
    const w = await openWindow(projA);
    // projA 里已经有 note-a.txt：拿它的上一层当「放在」、它的名字当书名，撞上一个有东西的同名文件夹。
    await w.send({ type: 'createProject', parent: path.dirname(projA), title: path.basename(projA), author: '' });
    assert.equal(w.ofType('projectCreated').length, 0);
    assert.ok(w.ofType('toast').some((m) => m.level === 'error' && m.message.includes('里面还有别的东西')));
    assert.equal(hub.snapshot(w.conn).currentId, real(projA));
  });

  test('inspectBook：回切得出几章，不写任何文件', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-book-'));
    try {
      const book = path.join(dir, '青云剑录.txt');
      fs.writeFileSync(book, '第一章 入宗\n林昭站在山门前。\n第二章 雪夜\n雪下了一夜。', 'utf8');
      const w = await openWindow();
      await w.send({ type: 'inspectBook', path: book });
      const r = w.last('bookInspected');
      assert.equal(r.path, book);
      assert.equal(r.title, '青云剑录');
      assert.equal(r.chapters, 2);
      assert.match(r.headline, /认出 2 章/);
      assert.deepEqual(fs.readdirSync(dir), ['青云剑录.txt']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('workspaces 带「放在」的缺省值：最近打开的那本书所在的目录', async () => {
    const w = await openWindow(projA);
    assert.equal(w.last('workspaces').newProjectParent, path.dirname(real(projA)));
  });

  test('一本都没打开过：缺省是家目录', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-win2-'));
    try {
      const other = new WorkspaceHub({ config, windowDir: fresh, idleMs: 20 });
      assert.equal(other.snapshot().newProjectParent, os.homedir());
      await other.closeAll();
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe('WorkspaceHub：启动', () => {
  test('bootstrap 恢复 lastOpen，不带 ?project= 的窗口落到它上面', async () => {
    rememberOpen(projA, windowDir);
    await hub.bootstrap();
    assert.equal(hub.defaultRoot(), real(projA));
    const w = await openWindow();
    assert.equal(hub.snapshot(w.conn).currentId, real(projA));
  });

  test('服务关闭（closeAll）留着 lastOpen：重启后 bootstrap 把工程重新打开', async () => {
    const w = await openWindow();
    await w.send({ type: 'openFolder', path: projA });
    hub.disconnect(w.conn);
    await hub.closeAll();
    assert.equal(readWindowState(windowDir).lastOpen, real(projA));

    const restarted = new WorkspaceHub({ config, windowDir, idleMs: 20 });
    try {
      await restarted.bootstrap();
      assert.equal(restarted.defaultRoot(), real(projA));
    } finally {
      await restarted.closeAll();
    }
  });

  test('bootstrap 清掉已不存在的 lastOpen，保留 recents', async () => {
    const gone = path.join(windowDir, 'missing-book');
    writeWindowState(
      {
        lastOpen: gone,
        recents: [{ root: gone, name: 'missing-book', openedAt: 1 }],
      },
      windowDir
    );
    await hub.bootstrap();
    assert.equal(hub.defaultRoot(), undefined);
    const win = readWindowState(windowDir);
    assert.equal(win.lastOpen, null);
    assert.equal(win.recents[0].name, 'missing-book');
  });
});

describe('WorkspaceHub：多窗口共享同一个 ChatController（第 4 项强制旁路）', () => {
  test('窗口 B 新连上同一个工程：哪怕窗口 A 已经看过「没变」的工程树，B 也能完整收到', async () => {
    const a = await openWindow(projA);
    // 把工程页曝光给 A：这是 ChatController 的共享状态（tab/visibleTabs 不分窗口），
    // 建立起一份已经推过的 projectSig。
    await a.send({ type: 'switchTab', tab: 'project' });
    assert.ok(a.last('project'), 'A 应该先收到一次工程树');
    a.clear();

    // B 连到同一个工程：内容没有任何变化（没人动过文件），但 B 是全新窗口，
    // resendFullState 必须强制推一份，不能被 A 已经见过的签名吞掉。
    const b = await openWindow(projA);
    assert.ok(b.last('project'), 'B 不该因为内容「没变」就收不到工程树');
    assert.deepEqual(b.last('project').tree, a.last('project')?.tree ?? b.last('project').tree);
  });

  test('窗口 B 连上之后再发一次 switchTab 到工程页：内容没变也强制推（不是只有第一次管用）', async () => {
    const a = await openWindow(projA);
    await a.send({ type: 'switchTab', tab: 'project' });
    const b = await openWindow(projA);
    b.clear();
    await b.send({ type: 'switchTab', tab: 'chat' });
    b.clear();
    await b.send({ type: 'switchTab', tab: 'project' });
    assert.ok(b.last('project'), 'switchTab 强制旁路，不应因签名没变被吞');
  });
});

describe('WorkspaceHub：同一本书开着两个窗口', () => {
  test('一个窗口打开一份，只在它自己那里打开；外部 agent 打开的两边都收到', async () => {
    const pc = await openWindow(projA);
    const phone = await openWindow(projA);
    pc.clear();
    phone.clear();
    await phone.send({ type: 'openEditor', path: 'note-a.txt' });
    assert.equal(phone.ofType('editorOpen').length, 1);
    assert.equal(pc.ofType('editorOpen').length, 0, '另一个窗口正写着的标签被切走了');
    await phone.send({ type: 'openEditor', path: 'no-such.txt' });
    assert.equal(phone.ofType('editorError').length, 1);
    assert.equal(pc.ofType('editorError').length, 0);

    const rt = pc.conn.runtime;
    await runInScope(rt.scope, () => rt.host.openInEditor('note-a.txt'));
    assert.equal(phone.ofType('editorOpen').length, 2);
    assert.equal(pc.ofType('editorOpen').length, 1);
  });

  test('手机连上来：全量状态只推给它，电脑上正开着的页、对话不动', async () => {
    const pc = await openWindow(projA);
    await pc.send({ type: 'switchTab', tab: 'project' });
    pc.clear();
    const phone = await openWindow(projA);
    // 最近打开的列表、日志本来就是给所有窗口的。
    const others = pc.messages.map((m) => m.type).filter((t) => t !== 'workspaces' && t !== 'log');
    assert.deepEqual(others, []);
    for (const type of ['init', 'tab', 'session', 'attachments', 'busy', 'tasks', 'project']) {
      assert.equal(phone.ofType(type).length, 1, `手机没收到 ${type}`);
    }

    phone.clear();
    await phone.send({ type: 'ready' });
    assert.equal(phone.ofType('init').length, 1);
    assert.equal(pc.ofType('init').length, 0, '重连后发的 ready 也一样');
  });

  test('看得见哪几页按窗口各记各的：手机翻到正文盖住工程页，电脑上开着的那一份照样跟着磁盘变', async () => {
    const pc = await openWindow(projA);
    await pc.send({ type: 'visibleTabs', tabs: ['project', 'chat'] });
    const phone = await openWindow(projA);
    await phone.send({ type: 'visibleTabs', tabs: ['project', 'chat'] });
    await phone.send({ type: 'visibleTabs', tabs: ['chat'] });
    const rt = pc.conn.runtime;
    const diskChanged = () => runInScope(rt.scope, () => rt.controller.pushState());
    pc.clear();
    await diskChanged();
    assert.equal(pc.ofType('project').length, 1, '手机盖住了自己的，电脑也跟着收不到了');

    // 电脑走了：只剩盖着的手机，不用再推；手机翻回来补一份。
    hub.disconnect(pc.conn);
    phone.clear();
    await diskChanged();
    assert.equal(phone.ofType('state').length, 1);
    assert.equal(phone.ofType('project').length, 0);
    await phone.send({ type: 'visibleTabs', tabs: ['project', 'chat'] });
    assert.equal(phone.ofType('project').length, 1);
  });

  test('保存的回执两边都收到（另一边要知道磁盘变了），带着发起方的号', async () => {
    const pc = await openWindow(projA);
    const phone = await openWindow(projA);
    fs.writeFileSync(path.join(projA, 'note-s.txt'), '旧', 'utf8');
    await phone.send({ type: 'openEditor', path: 'note-s.txt' });
    const base = phone.last('editorOpen').file.hash;
    await phone.send({ type: 'saveFile', path: 'note-s.txt', text: '新', baseHash: base, requestId: 'p-1' });
    assert.equal(phone.last('editorSaved').requestId, 'p-1');
    assert.equal(pc.last('editorSaved').requestId, 'p-1');
    await pc.send({ type: 'saveFile', path: 'note-s.txt', text: '另一份', baseHash: base, requestId: 'c-1' });
    assert.equal(pc.last('editorConflict').requestId, 'c-1');
  });

  test('写盘出了系统错误也有回执：编辑器不会一直等', async () => {
    const w = await openWindow(projA);
    fs.mkdirSync(path.join(projA, 'dir.txt', 'x'), { recursive: true });
    await w.send({ type: 'saveFile', path: 'dir.txt', text: '新', requestId: 'e-1' });
    assert.equal(w.last('editorError')?.requestId, 'e-1');
    fs.rmSync(path.join(projA, 'dir.txt'), { recursive: true });
  });

  test('候选稿详情仅回请求窗口，另一窗口互收不到（含错误回执）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-hub-cand-'));
    try {
      fs.mkdirSync(path.join(dir, '.novelwarden'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.novelwarden', 'project.json'), JSON.stringify({ version: 1, title: '双窗测试' }), 'utf8');
      fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });
      const pc = await openWindow(dir);
      const phone = await openWindow(dir);
      const rt = pc.conn.runtime;
      const created = await bundle.candidatesWs.createCandidate(rt.project, {
        mode: 'new',
        base: { no: 1, title: '初见', relPath: 'chapters/001-初见.txt', fileHash: 'absent' },
        text: '双窗口隔离测试候选正文。',
        at: '2026-12-28T11:00:00+08:00',
        by: '写手',
      });

      pc.clear();
      phone.clear();
      await pc.send({ type: 'requestCandidateDetail', requestId: 'd-pc', id: created.id, version: 1 });
      assert.equal(pc.ofType('candidateDetail').length, 1);
      assert.equal(pc.last('candidateDetail').requestId, 'd-pc');
      assert.equal(pc.last('candidateDetail').detail?.text, '双窗口隔离测试候选正文。');
      assert.equal(phone.ofType('candidateDetail').length, 0, '另一个窗口不该收到 pc 请求的候选稿详情');

      pc.clear();
      phone.clear();
      await phone.send({ type: 'requestCandidateDetail', requestId: 'd-phone-err', id: created.id, version: 99 });
      assert.equal(phone.ofType('candidateDetail').length, 1);
      assert.equal(phone.last('candidateDetail').errorCode, 'notFound');
      assert.equal(pc.ofType('candidateDetail').length, 0, '另一个窗口不该收到 phone 的候选稿错误回执');

      // B1.3：candidateComparison（含错误回执）同样仅回给请求窗口
      pc.clear();
      phone.clear();
      await pc.send({
        type: 'requestCandidateComparison',
        requestId: 'c-pc',
        id: created.id,
        targetVersion: 1,
        source: { kind: 'version', version: 1 },
      });
      assert.equal(pc.ofType('candidateComparison').length, 1);
      assert.equal(pc.last('candidateComparison').requestId, 'c-pc');
      assert.equal(pc.last('candidateComparison').comparison?.compareText, '双窗口隔离测试候选正文。');
      assert.equal(phone.ofType('candidateComparison').length, 0, '另一个窗口不该收到 pc 请求的对比文本');

      pc.clear();
      phone.clear();
      await phone.send({
        type: 'requestCandidateComparison',
        requestId: 'c-phone-err',
        id: created.id,
        targetVersion: 1,
        source: { kind: 'base' },
      });
      assert.equal(phone.ofType('candidateComparison').length, 1);
      assert.equal(phone.last('candidateComparison').errorCode, 'invalid');
      assert.equal(pc.ofType('candidateComparison').length, 0, '另一个窗口不该收到 phone 的对比错误回执');
    } finally {
      await hub.closeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('WorkspaceHub：弹窗开着时断线', () => {
  const ask = (rt, message) => runInScope(rt.scope, () => rt.host.confirm(message, ['开始', '跳过']));
  const answer = (w, prompt, value) => w.send({ type: 'promptResult', requestId: prompt.requestId, value });

  test('一会儿就重连上：没答的那个再推一遍，点了算数', async () => {
    hub = new WorkspaceHub({ config, windowDir, idleMs: 60_000 });
    const before = await openWindow(projA);
    const pending = ask(before.conn.runtime, '要开始吗？');
    const shown = before.last('prompt');
    hub.disconnect(before.conn);

    const back = await openWindow(projA);
    assert.equal(back.ofType('prompt').length, 1, '重连后弹窗没有再推');
    assert.deepEqual(back.last('prompt'), shown);
    await answer(back, shown, '跳过');
    assert.equal(await pending, '跳过');
    assert.equal(back.ofType('toast').length, 0);
  });

  test('断开期间点的，连上先到的就是这个回答：同样算数，不再推一遍', async () => {
    hub = new WorkspaceHub({ config, windowDir, idleMs: 60_000 });
    const before = await openWindow(projA);
    const pending = ask(before.conn.runtime, '要开始吗？');
    const shown = before.last('prompt');
    hub.disconnect(before.conn);

    const messages = [];
    const conn = hub.connect((m) => messages.push(m), projA, { deferReady: true });
    windows.push(conn);
    await hub.receive(conn, { type: 'promptResult', requestId: shown.requestId, value: '开始' });
    await hub.receive(conn, { type: 'ready' });
    assert.equal(await pending, '开始');
    assert.equal(messages.filter((m) => m.type === 'prompt').length, 0);
  });

  test('连上来都说一声此刻在等哪一问：没答的那个推完之后；没有在等的不带号', async () => {
    hub = new WorkspaceHub({ config, windowDir, idleMs: 60_000 });
    const w = await openWindow(projA);
    assert.deepEqual(w.ofType('promptSync').map((m) => m.requestId), [undefined]);
    const pending = ask(w.conn.runtime, '要开始吗？');
    const back = await openWindow(projA);
    const order = back.messages.filter((m) => m.type === 'prompt' || m.type === 'promptSync');
    assert.deepEqual(order.map((m) => [m.type, m.requestId]), ['prompt', 'promptSync'].map((type) => [type, w.last('prompt').requestId]));
    await answer(back, back.last('prompt'), '开始');
    await pending;
  });

  test('断太久：按取消处理；回来再点，说一句已经失效', async () => {
    const before = await openWindow(projA);
    const pending = ask(before.conn.runtime, '要开始吗？');
    const shown = before.last('prompt');
    hub.disconnect(before.conn);
    assert.equal(await pending, undefined);

    const back = await openWindow(projA);
    assert.equal(back.ofType('prompt').length, 0);
    await answer(back, shown, '开始');
    assert.match(back.last('toast')?.message ?? '', /弹窗已经失效/);
  });

  test('别的窗口答过了：这边再点说一句已经失效；点取消不说', async () => {
    const pc = await openWindow(projA);
    const phone = await openWindow(projA);
    const pending = ask(pc.conn.runtime, '要开始吗？');
    await answer(pc, pc.last('prompt'), '开始');
    assert.equal(await pending, '开始');
    await answer(phone, phone.last('prompt'), undefined);
    assert.equal(phone.ofType('toast').length, 0);
    await answer(phone, phone.last('prompt'), '跳过');
    assert.match(phone.last('toast')?.message ?? '', /弹窗已经失效/);
    assert.equal(pc.ofType('toast').length, 0, '提示只给点的那个窗口');
  });

  describe('合并视图里手改过的字', () => {
    const DRAFTS = () => path.join(projA, 'drafts');
    const merged = (text) => JSON.stringify({ verdict: 'apply', merged: text });
    const review = (rt) => runInScope(rt.scope, () => rt.host.reviewReplace('第1章', '旧。', '新。', 'chapters/001.md', { merge: true }));
    const drafts = () => (fs.existsSync(DRAFTS()) ? fs.readdirSync(DRAFTS()) : []);
    /** 断线太久、那一问已经按取消处理之后连回来的窗口，手上还开着合并视图。 */
    const expired = async () => {
      const before = await openWindow(projA);
      const pending = review(before.conn.runtime);
      const shown = before.last('prompt');
      hub.disconnect(before.conn);
      assert.equal(await pending, undefined);
      return { back: await openWindow(projA), shown };
    };
    afterEach(() => fs.rmSync(DRAFTS(), { recursive: true, force: true }));

    test('断太久再点「写入」：存成一份草稿、在这个窗口打开，提示里说清存在哪', async () => {
      const { back, shown } = await expired();
      const other = await openWindow(projA);
      await answer(back, shown, merged('作者手改的一段。\n\n第二段。'));
      const files = drafts();
      assert.equal(files.length, 1, '合并好的字没留下');
      assert.equal(fs.readFileSync(path.join(DRAFTS(), files[0]), 'utf8'), '作者手改的一段。\n\n第二段。');
      const said = back.last('toast').message;
      assert.ok(said.includes('没有写进去') && said.includes(`drafts/${files[0]}`), said);
      assert.equal(back.last('editorOpen')?.file.path, `drafts/${files[0]}`);
      assert.equal(other.ofType('editorOpen').length, 0, '别的窗口不该被切走');
      assert.equal(other.ofType('toast').length, 0);
    });

    test('连着存两份：各是各的，不互相盖', async () => {
      const { back, shown } = await expired();
      await answer(back, shown, merged('甲。'));
      await answer(back, shown, merged('乙。'));
      assert.deepEqual(new Set(drafts().map((f) => fs.readFileSync(path.join(DRAFTS(), f), 'utf8'))), new Set(['甲。', '乙。']));
    });

    test('收下了有回执；同一份重发过来（回执丢了）只算一次：不多存一份、不说失效', async () => {
      const w = await openWindow(projA);
      const pending = review(w.conn.runtime);
      const shown = w.last('prompt');
      for (let i = 0; i < 2; i++) {
        w.clear();
        await answer(w, shown, merged('甲。'));
        assert.deepEqual(w.ofType('promptSettled').map((m) => [m.requestId, m.lost]), [[shown.requestId, undefined]]);
        assert.equal(w.ofType('toast').length, 0);
      }
      assert.deepEqual(await pending, { merged: '甲。' });
      assert.deepEqual(drafts(), []);
    });

    describe('写进原来的文件', () => {
      const fsp = require('node:fs/promises');
      const { open } = fsp;
      const CH = 'chapters/001.md';
      const full = () => {
        fsp.open = async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        };
      };
      const write = (rt) =>
        runInScope(rt.scope, () => new Workspace(rt.project).write(CH, { text: '新。' }, { mode: 'overwrite', what: '第1章' }));
      const until = async (pred) => {
        for (let i = 0; i < 200 && !pred(); i++) await sleep(10);
        assert.ok(pred(), '没等到');
      };
      const settled = (w, shown) => w.ofType('promptSettled').filter((m) => m.requestId === shown.requestId).map((m) => m.lost);
      beforeEach(() => {
        fs.mkdirSync(path.join(projA, 'chapters'), { recursive: true });
        fs.writeFileSync(path.join(projA, CH), '旧。');
      });
      afterEach(() => {
        fsp.open = open;
        fs.rmSync(path.join(projA, 'chapters'), { recursive: true, force: true });
      });

      test('没写成：不回「收到了」（页面接着留底），带着合并好的字再问；写成了才回', async () => {
        const w = await openWindow(projA);
        const pending = write(w.conn.runtime);
        await until(() => w.last('prompt'));
        const first = w.last('prompt');
        full();
        const answered = answer(w, first, merged('作者手改的。'));
        await until(() => w.last('prompt') !== first);
        assert.deepEqual(settled(w, first), [], '还没写成就让页面清底了');
        assert.match(w.last('toast').message, /没写进去.*no space left/);
        const second = w.last('prompt');
        assert.deepEqual([second.current, second.proposed], ['旧。', '作者手改的。']);
        fsp.open = open;
        await answer(w, second, JSON.stringify({ verdict: 'apply' }));
        await pending;
        await answered;
        assert.equal(fs.readFileSync(path.join(projA, CH), 'utf8'), '作者手改的。');
        assert.deepEqual(settled(w, first), [undefined]);
        assert.deepEqual(drafts(), []);
      });

      test('没写成、再问的时候断线太久：连回来重发那一份，存成草稿', async () => {
        const w = await openWindow(projA);
        const pending = write(w.conn.runtime);
        await until(() => w.last('prompt'));
        const first = w.last('prompt');
        full();
        void answer(w, first, merged('作者手改的。'));
        await until(() => w.last('prompt') !== first);
        fsp.open = open;
        hub.disconnect(w.conn);
        assert.ok((await pending).skipped);
        const back = await openWindow(projA);
        await answer(back, first, merged('作者手改的。'));
        assert.deepEqual(drafts().map((f) => fs.readFileSync(path.join(DRAFTS(), f), 'utf8')), ['作者手改的。']);
        assert.deepEqual(settled(back, first), [undefined]);
      });

      test('没写成、再问时作者放弃：不要了，底可以清', async () => {
        const w = await openWindow(projA);
        const pending = write(w.conn.runtime);
        await until(() => w.last('prompt'));
        const first = w.last('prompt');
        full();
        const answered = answer(w, first, merged('作者手改的。'));
        await until(() => w.last('prompt') !== first);
        await answer(w, w.last('prompt'), JSON.stringify({ verdict: 'discard' }));
        assert.ok((await pending).skipped);
        await answered;
        assert.deepEqual(settled(w, first), [undefined]);
        assert.deepEqual(drafts(), []);
      });
    });

    test('已经失效的，同一份前后脚来两遍：只存一份草稿，两遍都有回执', async () => {
      const { back, shown } = await expired();
      await Promise.all([1, 2].map(() => answer(back, shown, merged('乙。'))));
      assert.equal(drafts().length, 1);
      assert.deepEqual(back.ofType('promptSettled').map((m) => m.lost), [undefined, undefined]);
    });

    test('没能存下：回执里说没存下，页面接着留底；下一次重发还会再试', async () => {
      const { back, shown } = await expired();
      fs.writeFileSync(DRAFTS(), '占着这个名字');
      await answer(back, shown, merged('甲。'));
      assert.equal(back.last('promptSettled').lost, true);
      fs.rmSync(DRAFTS());
      await answer(back, shown, merged('甲。'));
      assert.equal(back.last('promptSettled').lost, undefined);
      assert.equal(drafts().length, 1);
    });

    test('没挑过、没改过的，点的是放弃的：没有字可丢，只说一句失效', async () => {
      const { back, shown } = await expired();
      for (const verdict of ['apply', 'discard']) {
        await answer(back, shown, JSON.stringify({ verdict }));
        assert.match(back.last('toast').message, /弹窗已经失效/);
      }
      assert.deepEqual(drafts(), []);
    });
  });

  test('两个弹窗前后脚到：一次只出一个，答完第一个再出第二个，两个都等得到回答', async () => {
    const w = await openWindow(projA);
    const first = ask(w.conn.runtime, '第一问');
    const second = ask(w.conn.runtime, '第二问');
    assert.deepEqual(w.ofType('prompt').map((m) => m.message), ['第一问'], '后到的把先到的顶掉了');
    await answer(w, w.last('prompt'), '开始');
    assert.equal(await first, '开始');
    assert.deepEqual(w.ofType('prompt').map((m) => m.message), ['第一问', '第二问']);
    await answer(w, w.last('prompt'), '跳过');
    assert.equal(await second, '跳过');
  });
});

describe('WorkspaceHub：心跳', () => {
  test('马上回 pong：不等工程开好，也不算在操作这个窗口', async () => {
    const a = await openWindow(projA);
    await openWindow(projB);
    assert.equal(hub.defaultRoot(), real(projB));
    a.clear();
    let opened;
    a.conn.ready = new Promise((r) => (opened = r));
    const sent = a.send({ type: 'ping' });
    const early = [...a.messages];
    opened();
    await sent;
    assert.deepEqual(early, [{ type: 'pong' }]);
    assert.equal(hub.defaultRoot(), real(projB), '后台标签的心跳不能把「最近操作」抢过去');
  });
});

describe('在系统中打开', { skip: process.platform !== 'linux' ? '靠假的 xdg-open 看打开了什么' : false }, () => {
  let bin;
  let pathEnv;
  beforeEach(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-hub-bin-'));
    pathEnv = process.env.PATH;
  });
  afterEach(() => {
    process.env.PATH = pathEnv;
    fs.rmSync(bin, { recursive: true, force: true });
  });

  test('打开的是工程里那一份；出了工程的不开', async () => {
    const out = path.join(bin, 'out');
    fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf %s "$1" > '${out}'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${pathEnv}`;
    const w = await openWindow(projA);
    await w.send({ type: 'openExternal', path: 'note-a.txt' });
    assert.match(w.last('toast').message, /已用系统程序打开/);
    for (let i = 0; i < 50 && !fs.existsSync(out); i++) await sleep(20);
    await sleep(20);
    assert.equal(fs.readFileSync(out, 'utf8'), path.join(real(projA), 'note-a.txt'));
    fs.rmSync(out);
    await w.send({ type: 'openExternal', path: '../etc/passwd' });
    assert.match(w.last('toast').message, /超出工程目录/);
    await sleep(60);
    assert.equal(fs.existsSync(out), false);
  });

  test('没有系统程序（容器里）：如实说，不说「已打开」', async () => {
    process.env.PATH = bin;
    const w = await openWindow(projA);
    await w.send({ type: 'openExternal', path: 'note-a.txt' });
    assert.equal(w.last('toast').level, 'error');
    assert.match(w.last('toast').message, /没有能打开文件的系统程序/);
  });
});

describe('WorkspaceHub：候选稿跨窗口刷新、空窗口与切书隔离（B1.4）', () => {
  test('空窗口发 requestCandidateIndex 静默吞掉，不弹错误 toast', async () => {
    const empty = await openWindow();
    empty.clear();
    await empty.send({ type: 'requestCandidateIndex', requestId: 'empty-idx' });
    assert.equal(empty.ofType('toast').length, 0);
    assert.equal(empty.ofType('candidateIndex').length, 0);
  });

  test('同书双窗口共享候选稿索引刷新，另一本书窗口与切书后窗口不串稿', async () => {
    const { createCandidate } = bundle.candidatesWs;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-hub-cand-sync-'));
    try {
      fs.mkdirSync(path.join(dir, '.novelwarden'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.novelwarden', 'project.json'), JSON.stringify({ version: 1, title: '双窗刷新测试' }), 'utf8');
      fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });

      const pc = await openWindow(dir);
      const phone = await openWindow(dir);
      const other = await openWindow(projB);
      pc.clear();
      phone.clear();
      other.clear();

      const waitUntil = async (pred, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (pred()) return;
          await sleep(20);
        }
      };

      const projectA = pc.conn.runtime.project;
      const created = await createCandidate(projectA, {
        mode: 'new',
        base: { no: 1, title: '甲章', relPath: 'chapters/001-甲章.txt', fileHash: 'absent' },
        text: '甲书候选稿正文。',
        by: '测试写手',
        at: '2026-12-28T10:00:00.000Z',
      });
      await waitUntil(() => pc.ofType('candidateIndex').length >= 1 && phone.ofType('candidateIndex').length >= 1);

      assert.ok(pc.ofType('candidateIndex').length >= 1, '桌面窗口应收到候选稿索引刷新');
      assert.ok(phone.ofType('candidateIndex').length >= 1, '手机窗口应同步收到候选稿索引刷新');
      assert.equal(
        phone.last('candidateIndex').index.items.some((e) => e.id === created.id),
        true
      );
      assert.equal(other.ofType('candidateIndex').length, 0, '另一本书窗口不得收到甲书候选稿索引');

      // phone 切到 projB 后，甲书再交新稿不得发给 phone
      await phone.send({ type: 'openFolder', path: projB });
      pc.clear();
      phone.clear();
      const second = await createCandidate(projectA, {
        mode: 'new',
        base: { no: 2, title: '甲二章', relPath: 'chapters/002-甲二章.txt', fileHash: 'absent' },
        text: '甲书第二章候选稿。',
        by: '测试写手',
        at: '2026-12-28T10:05:00.000Z',
      });
      await waitUntil(() => pc.ofType('candidateIndex').length >= 1);
      assert.equal(pc.last('candidateIndex')?.index.items.some((e) => e.id === second.id), true);
      assert.equal(phone.ofType('candidateIndex').length, 0, '切到乙书后的窗口不得再收到甲书候选稿推送');
    } finally {
      // 先关库再删目录，否则 Windows 上 novelwarden.db 还占着（EBUSY）。
      await hub.closeAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
