/**
 * Git 自动同步集成测试：使用真实临时 git 仓库与本地裸仓库（bare repo）验证：
 * - 工程级开关持久化与默认关闭
 * - 自动提交（含变更文件名）与节流合并
 * - 有远端时 pull --rebase + push（含远端先有非冲突新提交与忙碌延后）
 * - 没有远端（仅本地提交）
 * - 不是 git 仓库
 * - pull --rebase 冲突时安全 abort、不丢数据不留冲突标记
 * - 推送失败（坏远端）时保留本地提交并报错提示
 * - 工程在大仓库的子目录里：拒绝开启；已经开着的停下、提示一次，不提交也不推送
 * - 工程库不进 Git：自动补忽略规则，已跟踪的移出跟踪、本地那份一个字节不动
 * - 不丢作者的字：git 自己出错、合并途中作者又存盘、远端退回旧版、合并提交里手写的内容、
 *   仓库里有没做完的合并或变基、本地被忽略的同名文件、换到一半写不动或进程被杀、
 *   git 被强杀留下 index.lock
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeFakeHost } = require('../../helpers/fakeHost');

let NovelProject;
let GitSyncManager;
let findForbiddenStagedPaths;
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim();
}

function initGitRepo(dir, branch = 'main') {
  git(dir, ['init', '-b', branch]);
  git(dir, ['config', 'user.name', 'Test Author']);
  git(dir, ['config', 'user.email', 'author@example.com']);
  // Windows runner 的系统配置开着 autocrlf，被测的 GitSyncManager 检出时会把 \n 换成 \r\n，
  // 逐字节断言就对不上。写成仓库级配置，被测代码跑的 git 也认。
  git(dir, ['config', 'core.autocrlf', 'false']);
}

async function initNovelDir(dir) {
  const project = NovelProject.open(dir);
  await project.scaffold();
  await project.createManifest({ title: '测试小说', author: '作者' });
  fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '风雪夜归人。\n', 'utf8');
  return project;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(pred, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error('waitFor timed out');
}

before(() => {
  const bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    gitSync: './src/core/workspace/gitSync.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  NovelProject = bundle.project.NovelProject;
  GitSyncManager = bundle.gitSync.GitSyncManager;
  findForbiddenStagedPaths = bundle.gitSync.findForbiddenStagedPaths;
});

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('GitSyncManager 集成测试', () => {
  test('默认关闭；开启后持久化到 project.json 且别处改 project.json 不冲掉', async () => {
    const dir = makeTempDir('nw-gitsync-cfg-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);

    assert.equal(await project.readGitAutoSync(), false);
    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    try {
      const s0 = await mgr.init();
      assert.equal(s0.enabled, false);
      assert.equal(s0.phase, 'off');

      const s1 = await mgr.setEnabled(true);
      assert.equal(s1.enabled, true);
      assert.equal(await project.readGitAutoSync(), true);

      // 别处重写 project.json 后设置仍在
      await project.updateManifest((m) => {
        m.globalSummaryThrough = 3;
      });
      assert.equal(await project.readGitAutoSync(), true);

      const s2 = await mgr.setEnabled(false);
      assert.equal(s2.enabled, false);
      assert.equal(await project.readGitAutoSync(), false);
    } finally {
      mgr.dispose();
    }
  });

  test('自动提交（含变更文件名）+ 节流合并（无远端时显示仅本地提交）', async () => {
    const dir = makeTempDir('nw-gitsync-local-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);

    const statuses = [];
    const mgr = new GitSyncManager(project, {
      throttleMs: 120,
      onStatus: (s) => statuses.push(s),
    });
    try {
      await mgr.setEnabled(true);
      assert.equal(mgr.getStatus().phase, 'localOnly');

      // 节流窗口内连续改 2 个文件并触发多次保存
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '风雪夜归人，灯火阑珊。\n', 'utf8');
      mgr.notifyChange('save', 'chapters/001-雪夜.txt');
      fs.writeFileSync(path.join(dir, 'chapters', '002-雨夜.txt'), '第二章正文。\n', 'utf8');
      mgr.notifyChange('save', 'chapters/002-雨夜.txt');

      assert.equal(mgr.getStatus().phase, 'pending');
      await waitFor(() => mgr.getStatus().phase === 'localOnly' && mgr.getStatus().lastCommit);

      // 两次改动合并成了 1 次提交
      const count = Number(git(dir, ['rev-list', '--count', 'HEAD']));
      assert.equal(count, 2);
      const msg = git(dir, ['log', '-1', '--pretty=%B']);
      assert.match(msg, /chapters\/001-雪夜\.txt/);
      assert.match(msg, /chapters\/002-雨夜\.txt/);
      assert.ok(!/Co-Authored-By/i.test(msg));
    } finally {
      mgr.dispose();
    }
  });

  test('有远端时先 pull --rebase 再 push（含远端非冲突新提交与忙碌延后）', async () => {
    const bare = makeTempDir('nw-gitsync-bare-');
    git(bare, ['init', '--bare', '-b', 'main']);

    const dir = makeTempDir('nw-gitsync-work-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);

    // 另一份克隆往远端推一个不冲突的新文件
    const peer = makeTempDir('nw-gitsync-peer-');
    git(peer, ['clone', bare, '.']);
    git(peer, ['config', 'user.name', 'Peer']);
    git(peer, ['config', 'user.email', 'peer@example.com']);
    fs.writeFileSync(path.join(peer, 'chapters', '009-番外.txt'), '远端新增番外。\n', 'utf8');
    git(peer, ['add', '-A']);
    git(peer, ['commit', '-m', 'peer add 009']);
    git(peer, ['push']);

    let busy = true;
    let externalChanges = 0;
    const mgr = new GitSyncManager(project, {
      throttleMs: 60,
      idleRetryMs: 80,
      isBusy: () => busy,
      onExternalChange: () => {
        externalChanges++;
      },
    });
    try {
      await mgr.setEnabled(true);
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '本地更新第一章。\n', 'utf8');
      mgr.notifyChange('finalize', 'chapters/001-雪夜.txt');

      // 忙碌时先完成本地提交并等待空闲推送
      await waitFor(() => mgr.getStatus().phase === 'pending' && mgr.getStatus().label === '等待空闲推送');
      assert.equal(git(dir, ['status', '--porcelain']), '');

      // 空闲后自动 pull --rebase + push
      busy = false;
      await waitFor(() => mgr.getStatus().phase === 'synced');

      // 远端的 009-番外.txt 已拉回，且触发了 onExternalChange
      assert.equal(fs.existsSync(path.join(dir, 'chapters', '009-番外.txt')), true);
      assert.ok(externalChanges >= 1);

      // 裸仓库已收到本地提交，且提交说明含「同步章节」与文件名
      const remoteMsg = git(bare, ['log', '-1', '--pretty=%B']);
      assert.match(remoteMsg, /同步章节/);
      assert.match(remoteMsg, /chapters\/001-雪夜\.txt/);
    } finally {
      mgr.dispose();
    }
  });

  test('不是 git 仓库时给出清楚提示且不抛错', async () => {
    const dir = makeTempDir('nw-gitsync-norepo-');
    const project = await initNovelDir(dir);
    const notices = [];
    const mgr = new GitSyncManager(project, {
      throttleMs: 50,
      onNotify: (msg, level) => notices.push({ msg, level }),
    });
    try {
      const s = await mgr.setEnabled(true);
      assert.equal(s.phase, 'notRepo');
      assert.equal(s.label, '非 Git 仓库');
      assert.ok(notices.some((n) => n.level === 'error' && /不是 Git 仓库/.test(n.msg)));
    } finally {
      mgr.dispose();
    }
  });

  test('pull --rebase 冲突时安全 abort，保留用户本地文件与提交，不留冲突标记', async () => {
    const bare = makeTempDir('nw-gitsync-conflict-bare-');
    git(bare, ['init', '--bare', '-b', 'main']);

    const dir = makeTempDir('nw-gitsync-conflict-work-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);

    // 远端修改同一行
    const peer = makeTempDir('nw-gitsync-conflict-peer-');
    git(peer, ['clone', bare, '.']);
    git(peer, ['config', 'user.name', 'Peer']);
    git(peer, ['config', 'user.email', 'peer@example.com']);
    fs.writeFileSync(path.join(peer, 'chapters', '001-雪夜.txt'), '远端改写的第一行。\n', 'utf8');
    git(peer, ['add', '-A']);
    git(peer, ['commit', '-m', 'peer edit']);
    git(peer, ['push']);

    const notices = [];
    const mgr = new GitSyncManager(project, {
      throttleMs: 50,
      onNotify: (msg, level) => notices.push({ msg, level }),
    });
    try {
      await mgr.setEnabled(true);
      const localContent = '作者本地辛苦写的第一行。\n';
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), localContent, 'utf8');
      mgr.notifyChange('save', 'chapters/001-雪夜.txt');

      await waitFor(() => mgr.getStatus().phase === 'conflict');
      assert.equal(mgr.getStatus().label, '同步冲突');
      assert.ok(notices.some((n) => n.level === 'error' && /冲突/.test(n.msg)));

      // 文件完好无损，没有冲突标记，工作区干净，rebase 已中止
      const afterText = fs.readFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), 'utf8');
      assert.equal(afterText, localContent);
      assert.ok(!afterText.includes('<<<<<<<'));
      assert.equal(git(dir, ['status', '--porcelain']), '');
    } finally {
      mgr.dispose();
    }
  });

  test('远端不可达/推送失败时保留本地提交并给出错误提示', async () => {
    const dir = makeTempDir('nw-gitsync-fail-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    // 指向不存在的本地路径模拟远端不可达
    git(dir, ['remote', 'add', 'origin', path.join(dir, '__nonexistent_remote__.git')]);

    const notices = [];
    const mgr = new GitSyncManager(project, {
      throttleMs: 50,
      onNotify: (msg, level) => notices.push({ msg, level }),
    });
    try {
      await mgr.setEnabled(true);
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '断网状态下写的新内容。\n', 'utf8');
      const status = await mgr.syncNow();
      assert.equal(status.phase, 'error');
      assert.ok(notices.some((n) => n.level === 'error'));

      // 本地提交已保留
      const count = Number(git(dir, ['rev-list', '--count', 'HEAD']));
      assert.equal(count, 2);
      assert.equal(git(dir, ['status', '--porcelain']), '');
    } finally {
      mgr.dispose();
    }
  });
});

describe('工程库不进 Git', () => {
  const DB = '.novelwarden/novelwarden.db';
  const RULES = ['/novelwarden.db*', '/novelforge.db*', '.*.nwtmp', '/sessions/', '/.trash/', '/candidates/'];

  /** 一本接了远端的书，库已经被提交过并推上去；之后本地又提交过一版带库的、还没推，库此刻又是脏的。 */
  async function bookWithTrackedDb(prefix) {
    const bare = makeTempDir(`${prefix}bare-`);
    git(bare, ['init', '--bare', '-b', 'main']);
    const dir = makeTempDir(`${prefix}work-`);
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    fs.writeFileSync(path.join(dir, DB), 'v0');
    fs.writeFileSync(path.join(dir, `${DB}-wal`), 'wal0');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);
    fs.writeFileSync(path.join(dir, DB), 'v1');
    git(dir, ['commit', '-am', '本地还没推的一版']);
    fs.writeFileSync(path.join(dir, DB), 'v2 正在用的库');
    fs.writeFileSync(path.join(dir, `${DB}-wal`), 'wal2');
    return { bare, dir, project };
  }

  const inode = (p) => fs.statSync(p, { bigint: true }).ino;
  const tracked = (repo) => git(repo, ['ls-tree', '-r', '--name-only', 'main']).split('\n');

  test('新书：库、临时文件、会话与回收站不会被提交，作者自己写的忽略规则留着、不重复追加', async () => {
    const dir = makeTempDir('nw-gitsync-ignore-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    fs.writeFileSync(path.join(dir, DB), 'db');
    fs.writeFileSync(path.join(dir, '.novelwarden', '.0a1b2c.nwtmp'), '半截');
    fs.mkdirSync(path.join(dir, '.novelwarden', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.novelwarden', 'sessions', 's1.json'), '{"id":"s1"}\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.novelwarden', '.trash', 'chapters'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.novelwarden', '.trash', 'chapters', '000-废稿.txt'), '废稿。\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.novelwarden', '.gitignore'), 'custom-notes/', 'utf8');

    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    try {
      await mgr.setEnabled(true);
      assert.equal((await mgr.syncNow()).phase, 'localOnly');
      const files = tracked(dir);
      assert.ok(files.includes('chapters/001-雪夜.txt'));
      assert.deepEqual(files.filter((f) => /\.db|\.nwtmp/.test(f)), []);
      assert.deepEqual(files.filter((f) => /\/(sessions|\.trash)\//.test(f)), []);
      assert.equal(fs.readFileSync(path.join(dir, '.novelwarden', 'sessions', 's1.json'), 'utf8'), '{"id":"s1"}\n');
      assert.equal(fs.readFileSync(path.join(dir, '.novelwarden', '.trash', 'chapters', '000-废稿.txt'), 'utf8'), '废稿。\n');

      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '又改了。\n', 'utf8');
      await mgr.syncNow();
      const lines = fs.readFileSync(path.join(dir, '.novelwarden', '.gitignore'), 'utf8').split('\n');
      assert.equal(lines[0], 'custom-notes/');
      for (const rule of RULES) {
        assert.equal(lines.filter((l) => l === rule).length, 1, rule);
      }
    } finally {
      mgr.dispose();
    }
  });

  test('正文目录里崩溃留下的临时文件不提交、以前提交过的移出跟踪；作者自己起的像临时文件的名字照样提交', async () => {
    const dir = makeTempDir('nw-gitsync-tmp-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);
    const put = (rel) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), `${rel}\n`, 'utf8');
    };
    const old = 'chapters/卷 一/.aabbccddeeff.nwtmp';
    put(old);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', '旧版提交进去的']);
    const ours = ['.012345abcdef.nwtmp', 'chapters/.0a1b2c3d4e5f.nwtmp', 'drafts/.ffffffffffff.nwtmp'];
    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    try {
      await mgr.setEnabled(true);
      await mgr.syncNow();
      assert.equal(tracked(dir).includes(old), false);
      assert.ok(fs.existsSync(path.join(dir, old)), '本地那份不动');

      const theirs = ['chapters/.草稿.nwtmp', 'chapters/.0a1b2c.nwtmp', 'chapters/0a1b2c3d4e5f.nwtmp', 'chapters/.0a1b2c3d4e5f.nwtmp.txt', 'chapters/004 临时.tmp', 'chapters/005-草稿~.txt'];
      [...ours, ...theirs].forEach(put);
      await mgr.syncNow();
      const files = git(dir, ['ls-tree', '-r', '-z', '--name-only', 'main']).split('\0');
      assert.deepEqual(theirs.filter((f) => !files.includes(f)), []);
      assert.deepEqual(ours.filter((f) => files.includes(f)), []);

      // 只剩临时文件时不算有改动，不多出空提交
      const head = git(dir, ['rev-parse', 'HEAD']);
      await mgr.syncNow();
      assert.equal(git(dir, ['rev-parse', 'HEAD']), head);
    } finally {
      mgr.dispose();
    }
  });

  test('库已经被跟踪、又是脏的：移出跟踪后推得上去，本地的库不动', async () => {
    const { bare, dir, project } = await bookWithTrackedDb('nw-gitsync-db-');
    const before = inode(path.join(dir, DB));
    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    try {
      await mgr.setEnabled(true);
      const status = await mgr.syncNow();
      assert.equal(status.phase, 'synced', status.detail);
      assert.deepEqual(tracked(bare).filter((f) => /\.db/.test(f)), []);
      assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'v2 正在用的库');
      assert.equal(inode(path.join(dir, DB)), before);

      // 库接着变，也不再挡住下一次
      fs.writeFileSync(path.join(dir, DB), 'v3');
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '第二次。\n', 'utf8');
      assert.equal((await mgr.syncNow()).phase, 'synced');
    } finally {
      mgr.dispose();
    }
  });

  test('远端还带着库、又有别人的新提交：变基之后本地的库还是原来那一份', async () => {
    const { bare, dir, project } = await bookWithTrackedDb('nw-gitsync-dbpeer-');
    const peer = makeTempDir('nw-gitsync-dbpeer-peer-');
    git(peer, ['clone', bare, '.']);
    git(peer, ['config', 'user.name', 'Peer']);
    git(peer, ['config', 'user.email', 'peer@example.com']);
    fs.writeFileSync(path.join(peer, 'chapters', '009-番外.txt'), '远端新增番外。\n', 'utf8');
    git(peer, ['add', '-A']);
    git(peer, ['commit', '-m', 'peer add 009']);
    git(peer, ['push']);

    const before = [DB, `${DB}-wal`].map((f) => inode(path.join(dir, f)));
    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    try {
      await mgr.setEnabled(true);
      const status = await mgr.syncNow();
      assert.equal(status.phase, 'synced', status.detail);
      assert.ok(fs.existsSync(path.join(dir, 'chapters', '009-番外.txt')));
      assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'v2 正在用的库');
      assert.equal(fs.readFileSync(path.join(dir, `${DB}-wal`), 'utf8'), 'wal2');
      assert.deepEqual([DB, `${DB}-wal`].map((f) => inode(path.join(dir, f))), before);
      assert.deepEqual(fs.readdirSync(path.join(dir, '.novelwarden')).filter((n) => n.endsWith('.nwtmp')), []);
      assert.deepEqual(tracked(bare).filter((f) => /\.db/.test(f)), []);
    } finally {
      mgr.dispose();
    }
  });

  test('已跟踪会话与回收站：正常同步停止跟踪，保留本地内容与既有历史，远端旧版带入也安全摘除', async (t) => {
    const bare = makeTempDir('nw-gitsync-st-bare-');
    git(bare, ['init', '--bare', '-b', 'main']);
    const dir = makeTempDir('nw-gitsync-st-work-');
    const project = await initNovelDir(dir);
    initGitRepo(dir);

    const sessionRel = '.novelwarden/sessions/s1.json';
    const trashRel = '.novelwarden/.trash/chapters/000-废稿.txt';
    fs.mkdirSync(path.dirname(path.join(dir, sessionRel)), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(dir, trashRel)), { recursive: true });
    fs.writeFileSync(path.join(dir, sessionRel), '{"id":"s1","v":1}\n', 'utf8');
    fs.writeFileSync(path.join(dir, trashRel), '旧废稿 v1\n', 'utf8');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init with tracked sessions and trash']);
    const initHash = git(dir, ['rev-parse', 'HEAD']);
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);

    // 本地继续改会话、回收站与正文
    fs.writeFileSync(path.join(dir, sessionRel), '{"id":"s1","v":2}\n', 'utf8');
    fs.writeFileSync(path.join(dir, trashRel), '旧废稿 v2\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '正文更新第一版。\n', 'utf8');
    const beforeInodes = [sessionRel, trashRel].map((f) => inode(path.join(dir, f)));

    const mgr = new GitSyncManager(project, { throttleMs: 50 });
    t.after(() => mgr.dispose());
    await mgr.setEnabled(true);
    const status = await mgr.syncNow();
    assert.equal(status.phase, 'synced', status.detail);

    // 最新提交不再跟踪 sessions/ 和 .trash/，正文已同步
    assert.deepEqual(tracked(dir).filter((f) => /\/(sessions|\.trash)\//.test(f)), []);
    assert.deepEqual(tracked(bare).filter((f) => /\/(sessions|\.trash)\//.test(f)), []);
    assert.equal(git(bare, ['show', 'main:chapters/001-雪夜.txt']), '正文更新第一版。');
    // 本地内容与 inode 原样保留
    assert.equal(fs.readFileSync(path.join(dir, sessionRel), 'utf8'), '{"id":"s1","v":2}\n');
    assert.equal(fs.readFileSync(path.join(dir, trashRel), 'utf8'), '旧废稿 v2\n');
    assert.deepEqual([sessionRel, trashRel].map((f) => inode(path.join(dir, f))), beforeInodes);
    // 既有历史未被改写：原始提交仍是 HEAD 祖先且旧提交里的快照仍在
    git(dir, ['merge-base', '--is-ancestor', initHash, 'HEAD']);
    assert.equal(git(bare, ['show', `${initHash}:${sessionRel}`]), '{"id":"s1","v":1}');
    assert.equal(git(bare, ['show', `${initHash}:${trashRel}`]), '旧废稿 v1');

    // 后续只改会话与回收站不产生空提交
    const headAfter = git(dir, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(dir, sessionRel), '{"id":"s1","v":3}\n', 'utf8');
    fs.writeFileSync(path.join(dir, trashRel), '旧废稿 v3\n', 'utf8');
    assert.equal((await mgr.syncNow()).phase, 'synced');
    assert.equal(git(dir, ['rev-parse', 'HEAD']), headAfter);

    // 远端旧版本强行再提交会话与回收站：合并时自动摘除且不覆盖本地文件
    const peer = makeTempDir('nw-gitsync-st-peer-');
    git(peer, ['clone', bare, '.']);
    git(peer, ['config', 'user.name', 'Peer']);
    git(peer, ['config', 'user.email', 'peer@example.com']);
    fs.mkdirSync(path.dirname(path.join(peer, sessionRel)), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(peer, trashRel)), { recursive: true });
    fs.writeFileSync(path.join(peer, sessionRel), '{"id":"s1","from":"peer"}\n', 'utf8');
    fs.writeFileSync(path.join(peer, trashRel), '远端回收站\n', 'utf8');
    fs.writeFileSync(path.join(peer, 'chapters', '002-远端.txt'), '远端新章。\n', 'utf8');
    git(peer, ['add', '-A', '-f']);
    git(peer, ['commit', '-m', 'peer tracked session and trash']);
    git(peer, ['push']);

    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    assert.equal(fs.readFileSync(path.join(dir, 'chapters', '002-远端.txt'), 'utf8'), '远端新章。\n');
    assert.equal(fs.readFileSync(path.join(dir, sessionRel), 'utf8'), '{"id":"s1","v":3}\n');
    assert.equal(fs.readFileSync(path.join(dir, trashRel), 'utf8'), '旧废稿 v3\n');
    assert.deepEqual(tracked(bare).filter((f) => /\/(sessions|\.trash)\//.test(f)), []);
  });

  for (const legacyDir of ['.novelforge', '.novel']) {
    test(`旧格式元数据目录（${legacyDir}/）：默认排除 sessions/ 与 .trash/，已跟踪的停止跟踪并保留本地与历史`, async (t) => {
      const bare = makeTempDir(`nw-gitsync-${legacyDir.slice(1)}-bare-`);
      git(bare, ['init', '--bare', '-b', 'main']);
      const dir = makeTempDir(`nw-gitsync-${legacyDir.slice(1)}-work-`);
      fs.mkdirSync(path.join(dir, legacyDir, 'sessions'), { recursive: true });
      fs.mkdirSync(path.join(dir, legacyDir, '.trash', 'chapters'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });
      fs.writeFileSync(path.join(dir, legacyDir, 'project.json'), JSON.stringify({ version: 2, title: '旧书', author: '作者' }), 'utf8');
      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '旧书第一章。\n', 'utf8');
      const sessionRel = `${legacyDir}/sessions/old.json`;
      const trashRel = `${legacyDir}/.trash/chapters/000-废稿.txt`;
      fs.writeFileSync(path.join(dir, sessionRel), '{"id":"old"}\n', 'utf8');
      fs.writeFileSync(path.join(dir, trashRel), '旧格式回收站。\n', 'utf8');
      initGitRepo(dir);
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-m', 'legacy init']);
      const initHash = git(dir, ['rev-parse', 'HEAD']);
      git(dir, ['remote', 'add', 'origin', bare]);
      git(dir, ['push', '-u', 'origin', 'main']);

      const project = NovelProject.open(dir);
      assert.equal(project.novelDirName, legacyDir);
      const mgr = new GitSyncManager(project, { throttleMs: 50 });
      t.after(() => mgr.dispose());
      await mgr.setEnabled(true);

      fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '旧书第一章已改。\n', 'utf8');
      const status = await mgr.syncNow();
      assert.equal(status.phase, 'synced', status.detail);

      // 规则落在旧元数据目录下，不新建 .novelwarden/
      assert.equal(fs.existsSync(path.join(dir, '.novelwarden')), false);
      const giLines = fs.readFileSync(path.join(dir, legacyDir, '.gitignore'), 'utf8').split('\n');
      assert.ok(giLines.includes('/sessions/'));
      assert.ok(giLines.includes('/.trash/'));
      // 已跟踪的会话与回收站停止跟踪，本地内容与历史均保留，正文正常同步
      assert.deepEqual(tracked(bare).filter((f) => f.startsWith(`${legacyDir}/sessions/`) || f.startsWith(`${legacyDir}/.trash/`)), []);
      assert.equal(git(bare, ['show', 'main:chapters/001-雪夜.txt']), '旧书第一章已改。');
      assert.equal(fs.readFileSync(path.join(dir, sessionRel), 'utf8'), '{"id":"old"}\n');
      assert.equal(fs.readFileSync(path.join(dir, trashRel), 'utf8'), '旧格式回收站。\n');
      git(dir, ['merge-base', '--is-ancestor', initHash, 'HEAD']);
    });
  }
});

describe('排除失败安全停止与暂存区核验', () => {
  const DB = '.novelwarden/novelwarden.db';
  const noPosix = process.platform === 'win32' ? 'Windows 上没有对应的权限位与 shell 过滤器' : process.getuid() === 0 ? 'root 不受只读目录限制' : false;
  const tracked = (repo) => git(repo, ['ls-tree', '-r', '--name-only', 'main']).split('\n');

  /** 带裸仓库的合成书：预先写入两章、初始化提交并推到远端。 */
  async function remoteBook(t, prefix) {
    const bare = makeTempDir(`${prefix}bare-`);
    git(bare, ['init', '--bare', '-b', 'main']);
    const dir = makeTempDir(`${prefix}work-`);
    const project = await initNovelDir(dir);
    fs.writeFileSync(path.join(dir, 'chapters', '002-雨夜.txt'), '第二章原稿。\n', 'utf8');
    initGitRepo(dir);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);
    const notices = [];
    const mgr = new GitSyncManager(project, { throttleMs: 60_000, onNotify: (msg, level) => notices.push({ msg, level }) });
    t.after(() => mgr.dispose());
    await mgr.setEnabled(true);
    return { bare, dir, project, mgr, notices };
  }

  /** 构造「原暂存 + 未暂存改动 + 假数据库」现场，返回用于核对的快照。 */
  function stageChapter2AndDirty(dir) {
    fs.writeFileSync(path.join(dir, 'chapters', '002-雨夜.txt'), '第二章已暂存。\n', 'utf8');
    git(dir, ['add', 'chapters/002-雨夜.txt']);
    fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), '第一章未暂存改动。\n', 'utf8');
    fs.writeFileSync(path.join(dir, DB), 'fake-sqlite-bytes', 'utf8');
    return {
      head: git(dir, ['rev-parse', 'HEAD']),
      cachedNames: git(dir, ['diff', '--cached', '--name-only']),
      cachedDiff: git(dir, ['diff', '--cached']),
    };
  }

  test('忽略规则读取失败（.novelwarden/.gitignore 为目录）：明确提示并停止，不提交不推送，保留本地与原暂存；恢复后正常同步', async (t) => {
    const { bare, dir, mgr, notices } = await remoteBook(t, 'nw-gitsync-gi-dir-');
    const giPath = path.join(dir, '.novelwarden', '.gitignore');
    fs.mkdirSync(giPath);
    const snap = stageChapter2AndDirty(dir);

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.equal(status.label, '排除规则读取失败');
    assert.ok(notices.some((n) => n.level === 'error' && /\.gitignore/.test(n.msg)), JSON.stringify(notices));
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.equal(fs.readFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), 'utf8'), '第一章未暂存改动。\n');
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');

    // 恢复：删掉误建目录后再次同步，正常提交推送且假库不入库
    fs.rmdirSync(giPath);
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.notEqual(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), git(dir, ['rev-parse', 'HEAD']));
    assert.deepEqual(tracked(dir).filter((f) => /\.db|\.nwtmp/.test(f)), []);
    assert.deepEqual(tracked(bare).filter((f) => /\.db|\.nwtmp/.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
  });

  test('忽略规则写入失败（.novelwarden 只读）：明确提示并停止，不提交不推送，保留本地与原暂存；恢复权限后正常同步', { skip: noPosix }, async (t) => {
    const { bare, dir, mgr, notices } = await remoteBook(t, 'nw-gitsync-gi-ro-');
    const snap = stageChapter2AndDirty(dir);
    const novelDir = path.join(dir, '.novelwarden');
    fs.chmodSync(novelDir, 0o555);
    t.after(() => fs.chmodSync(novelDir, 0o755));

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.equal(status.label, '排除规则写入失败');
    assert.ok(notices.some((n) => n.level === 'error' && /写入/.test(n.msg)), JSON.stringify(notices));
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');

    fs.chmodSync(novelDir, 0o755);
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.deepEqual(tracked(bare).filter((f) => /\.db/.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
  });

  test('忽略规则未生效（否定规则覆盖）：明确提示未生效路径并停止，不提交不推送，保留本地与原暂存；移除否定规则后恢复', async (t) => {
    const { bare, dir, mgr, notices } = await remoteBook(t, 'nw-gitsync-gi-neg-');
    const giPath = path.join(dir, '.novelwarden', '.gitignore');
    fs.writeFileSync(giPath, '/novelwarden.db*\n/novelforge.db*\n.*.nwtmp\n/sessions/\n/.trash/\n!/novelwarden.db\n', 'utf8');
    const snap = stageChapter2AndDirty(dir);

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.equal(status.label, '排除规则未生效');
    assert.ok(status.detail.includes('.novelwarden/novelwarden.db'), status.detail);
    assert.ok(notices.some((n) => n.level === 'error' && /未生效/.test(n.msg)), JSON.stringify(notices));
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');

    fs.writeFileSync(giPath, '/novelwarden.db*\n/novelforge.db*\n.*.nwtmp\n/sessions/\n/.trash/\n', 'utf8');
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.deepEqual(tracked(bare).filter((f) => /\.db/.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
  });

  test('会话或回收站忽略规则被否定覆盖：安全停止不提交不推送，保留本地与原暂存；恢复后正文正常同步且不入库', async (t) => {
    const { bare, dir, mgr, notices } = await remoteBook(t, 'nw-gitsync-st-neg-');
    const giPath = path.join(dir, '.novelwarden', '.gitignore');
    const sessionRel = '.novelwarden/sessions/s1.json';
    const trashRel = '.novelwarden/.trash/chapters/000-旧.txt';
    fs.mkdirSync(path.dirname(path.join(dir, sessionRel)), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(dir, trashRel)), { recursive: true });
    fs.writeFileSync(path.join(dir, sessionRel), '{"id":"s1"}\n', 'utf8');
    fs.writeFileSync(path.join(dir, trashRel), '回收站内容\n', 'utf8');
    fs.writeFileSync(giPath, '/novelwarden.db*\n/novelforge.db*\n.*.nwtmp\n/sessions/\n/.trash/\n!/sessions/\n!/.trash/\n', 'utf8');
    const snap = stageChapter2AndDirty(dir);

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.equal(status.label, '排除规则未生效');
    assert.ok(status.detail.includes('.novelwarden/sessions/'), status.detail);
    assert.ok(notices.some((n) => n.level === 'error' && /未生效/.test(n.msg)), JSON.stringify(notices));
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.equal(fs.readFileSync(path.join(dir, sessionRel), 'utf8'), '{"id":"s1"}\n');
    assert.equal(fs.readFileSync(path.join(dir, trashRel), 'utf8'), '回收站内容\n');

    // 移除否定规则后恢复：正文正常同步，会话与回收站排除且本地保留
    fs.writeFileSync(giPath, '/novelwarden.db*\n/novelforge.db*\n.*.nwtmp\n/sessions/\n/.trash/\n', 'utf8');
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.equal(git(bare, ['show', 'main:chapters/001-雪夜.txt']), '第一章未暂存改动。');
    assert.deepEqual(tracked(bare).filter((f) => /\.db|\/(sessions|\.trash)\//.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, sessionRel), 'utf8'), '{"id":"s1"}\n');
    assert.equal(fs.readFileSync(path.join(dir, trashRel), 'utf8'), '回收站内容\n');
  });

  test('移出跟踪失败（已跟踪库遇外部锁阻塞 rm --cached）：停止且不提交不推送，保留本地与原暂存；解除后移出并同步', async (t) => {
    const { bare, dir, mgr, notices } = await remoteBook(t, 'nw-gitsync-rm-fail-');
    // 先把库与嵌套临时文件放进跟踪并推到远端，模拟历史遗留
    const nestedTmp = '.novelwarden/summaries/.legacy.nwtmp';
    fs.mkdirSync(path.dirname(path.join(dir, nestedTmp)), { recursive: true });
    fs.writeFileSync(path.join(dir, DB), 'tracked-db', 'utf8');
    fs.writeFileSync(path.join(dir, nestedTmp), 'legacy-tmp', 'utf8');
    git(dir, ['add', '-f', DB, nestedTmp]);
    git(dir, ['commit', '-m', 'legacy tracked db']);
    git(dir, ['push']);

    // 先写好规则，使故障精准落在 git rm --cached
    fs.writeFileSync(path.join(dir, '.novelwarden', '.gitignore'), '/novelwarden.db*\n/novelforge.db*\n.*.nwtmp\n/sessions/\n/.trash/\n', 'utf8');
    const snap = stageChapter2AndDirty(dir);
    const lockPath = path.join(dir, '.git', 'index.lock');
    fs.writeFileSync(lockPath, 'external-lock', 'utf8');
    t.after(() => fs.rmSync(lockPath, { force: true }));

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.ok(notices.some((n) => n.level === 'error'), JSON.stringify(notices));
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
    assert.equal(fs.readFileSync(path.join(dir, nestedTmp), 'utf8'), 'legacy-tmp');

    fs.rmSync(lockPath, { force: true });
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.deepEqual(tracked(bare).filter((f) => /\.db|\.nwtmp/.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
    assert.equal(fs.readFileSync(path.join(dir, nestedTmp), 'utf8'), 'legacy-tmp');
  });

  test('暂存区独立核验拦截（add 途中落盘并被子目录否定规则放行的临时文件）：拒绝提交推送并精确恢复原暂存；修复后恢复同步', { skip: noPosix }, async (t) => {
    const { bare, dir, project, mgr, notices } = await remoteBook(t, 'nw-gitsync-staged-check-');
    const subGi = path.join(dir, '.novelwarden', 'summaries', '.gitignore');
    const rogueTmp = '.novelwarden/summaries/.foo.nwtmp';
    const rogueAbs = path.join(dir, rogueTmp).replace(/\\/g, '/');
    fs.mkdirSync(path.dirname(subGi), { recursive: true });
    fs.writeFileSync(subGi, '!.foo.nwtmp\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.gitattributes'), '.novelwarden/a.txt filter=drop-tmp\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.novelwarden', 'a.txt'), 'v1\n', 'utf8');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'setup filter']);
    git(dir, ['push']);

    const snap = stageChapter2AndDirty(dir);
    // 在 stageChapter2AndDirty 之后才配 clean 过滤器，确保 ensureIgnoreRules 阶段磁盘上尚无该临时文件；
    // 随后 git status / add -A 扫描 .novelwarden/a.txt 时落盘，因局部否定规则进入暂存区，由提交前独立核验兜底拦截
    git(dir, ['config', 'filter.drop-tmp.clean', `printf 'rogue' > "${rogueAbs}"; cat`]);
    fs.writeFileSync(path.join(dir, '.novelwarden', 'a.txt'), 'v2\n', 'utf8');

    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error', status.detail);
    assert.equal(status.label, '暂存区仍含禁入文件');
    assert.ok(status.detail.includes(rogueTmp), status.detail);
    assert.ok(notices.some((n) => n.level === 'error' && /暂存区/.test(n.msg)), JSON.stringify(notices));
    // 不提交、不推送
    assert.equal(git(dir, ['rev-parse', 'HEAD']), snap.head);
    assert.equal(git(bare, ['rev-parse', 'main']), snap.head);
    // 精确恢复原暂存（既不含 .foo.nwtmp，也不含未暂存的 001 / a.txt）
    assert.equal(git(dir, ['diff', '--cached', '--name-only']), snap.cachedNames);
    assert.equal(git(dir, ['diff', '--cached']), snap.cachedDiff);
    assert.deepEqual(await findForbiddenStagedPaths(project), []);
    // 本地文件原样保留
    assert.equal(fs.readFileSync(path.join(dir, rogueTmp), 'utf8'), 'rogue');
    assert.equal(fs.readFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), 'utf8'), '第一章未暂存改动。\n');
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');

    // 修复局部否定规则与过滤器后再次同步：恢复正常，且禁入文件不入库、本地保留
    git(dir, ['config', 'filter.drop-tmp.clean', 'cat']);
    fs.rmSync(subGi);
    const ok = await mgr.syncNow();
    assert.equal(ok.phase, 'synced', ok.detail);
    assert.deepEqual(tracked(bare).filter((f) => /\.db|\.nwtmp/.test(f)), []);
    assert.equal(fs.readFileSync(path.join(dir, rogueTmp), 'utf8'), 'rogue');
    assert.equal(fs.readFileSync(path.join(dir, DB), 'utf8'), 'fake-sqlite-bytes');
  });
});

describe('工程在大仓库的子目录里', () => {
  /** 一个接了远端的大仓库，书在 `books/雪夜/`；仓库别处有一份没提交的改动、一份没跟踪的文件。 */
  async function bookInsideRepo(prefix) {
    const bare = makeTempDir(`${prefix}bare-`);
    git(bare, ['init', '--bare', '-b', 'main']);
    const repo = makeTempDir(`${prefix}repo-`);
    initGitRepo(repo);
    const dir = path.join(repo, 'books', '雪夜');
    fs.mkdirSync(dir, { recursive: true });
    const project = await initNovelDir(dir);
    fs.writeFileSync(path.join(repo, '别的项目.md'), '原来的\n', 'utf8');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-m', 'init']);
    git(repo, ['remote', 'add', 'origin', bare]);
    git(repo, ['push', '-u', 'origin', 'main']);
    fs.writeFileSync(path.join(repo, '别的项目.md'), '改到一半\n', 'utf8');
    fs.writeFileSync(path.join(repo, '没跟踪的.md'), '私人笔记\n', 'utf8');
    return { bare, repo, dir, project };
  }

  test('拒绝开启：说明原因，开关不写进 project.json，仓库一个字节不动', async () => {
    const { bare, repo, project } = await bookInsideRepo('nw-gitsync-sub-');
    const before = [git(repo, ['status', '--porcelain']), git(repo, ['rev-parse', 'HEAD'])];
    const notices = [];
    const mgr = new GitSyncManager(project, { throttleMs: 20, onNotify: (msg, level) => notices.push({ msg, level }) });
    try {
      const status = await mgr.setEnabled(true);
      assert.equal(status.enabled, false);
      assert.equal(status.phase, 'off');
      assert.match(status.detail, /子目录/);
      assert.equal(await project.readGitAutoSync(), false);
      assert.equal(notices.length, 1);
      assert.equal(notices[0].level, 'error');
      assert.ok(notices[0].msg.includes(path.basename(repo)), notices[0].msg);

      mgr.notifyChange('save', 'chapters/001-雪夜.txt');
      await mgr.syncNow();
      await sleep(120);
      assert.deepEqual([git(repo, ['status', '--porcelain']), git(repo, ['rev-parse', 'HEAD'])], before);
      assert.equal(git(bare, ['rev-parse', 'main']), before[1]);
    } finally {
      mgr.dispose();
    }
  });

  test('以前就开着的：停下并提示一次，存多少次都不提交；自己建了仓库就接着同步', async () => {
    const { bare, repo, dir, project } = await bookInsideRepo('nw-gitsync-subon-');
    await project.setGitAutoSync(true);
    const head = git(repo, ['rev-parse', 'HEAD']);
    const notices = [];
    const mgr = new GitSyncManager(project, { throttleMs: 20, onNotify: (msg, level) => notices.push({ msg, level }) });
    try {
      const status = await mgr.init();
      assert.equal(status.phase, 'subdir');
      assert.equal(status.enabled, true);
      assert.match(status.detail, /子目录/);
      // 刚打开工程时窗口还没连上来，弹了没人看见：留到第一次存盘
      assert.equal(notices.length, 0);

      for (const text of ['一改。\n', '二改。\n']) {
        fs.writeFileSync(path.join(dir, 'chapters', '001-雪夜.txt'), text, 'utf8');
        mgr.notifyChange('save', 'chapters/001-雪夜.txt');
        // 机器忙时 200 毫秒里那几条 git 不一定跑得完：等到提示出来，再留一会儿看它会不会多做什么
        await waitFor(() => notices.length > 0);
        await sleep(200);
        assert.equal(mgr.getStatus().phase, 'subdir');
      }
      assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
      assert.equal(git(bare, ['rev-parse', 'main']), head);
      assert.equal(git(repo, ['diff', '--cached', '--name-only']), '');
      assert.equal(fs.existsSync(path.join(dir, '.novelwarden', '.gitignore')), false);
      assert.equal(notices.length, 1, JSON.stringify(notices));

      initGitRepo(dir);
      mgr.notifyChange('save', 'chapters/001-雪夜.txt');
      await waitFor(() => mgr.getStatus().phase === 'localOnly');
      assert.equal(git(dir, ['rev-list', '--count', 'HEAD']), '1');
      assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
    } finally {
      mgr.dispose();
    }
  });
});

describe('不丢作者的字', () => {
  const ONE = 'chapters/001-雪夜.txt';
  const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const write = (dir, rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, 'utf8');
  };
  const commitAll = (dir, msg) => {
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', msg]);
  };

  /** 一本接了远端的书（自动同步已开），外加另一台机器上的一份克隆。 */
  async function twoMachines(t, prefix, throttleMs = 60_000) {
    const bare = makeTempDir(`${prefix}bare-`);
    git(bare, ['init', '--bare', '-b', 'main']);
    const dir = makeTempDir(`${prefix}work-`);
    const project = await initNovelDir(dir);
    write(dir, 'chapters/002-雨夜.txt', '第二章。\n');
    write(dir, 'chapters/003-晴.txt', '第三章。\n');
    await project.setGitAutoSync(true);
    initGitRepo(dir);
    commitAll(dir, 'init');
    git(dir, ['remote', 'add', 'origin', bare]);
    git(dir, ['push', '-u', 'origin', 'main']);
    const peer = makeTempDir(`${prefix}peer-`);
    git(peer, ['clone', '-c', 'core.autocrlf=false', bare, '.']);
    git(peer, ['config', 'user.name', 'Peer']);
    git(peer, ['config', 'user.email', 'peer@example.com']);
    const notices = [];
    const mgr = new GitSyncManager(project, { throttleMs, onNotify: (msg, level) => notices.push({ msg, level }) });
    t.after(() => mgr.dispose());
    await mgr.init();
    return { bare, dir, project, peer, mgr, notices };
  }

  function peerPush(peer, files) {
    for (const [rel, text] of Object.entries(files)) {
      write(peer, rel, text);
    }
    commitAll(peer, 'peer');
    git(peer, ['push']);
  }

  test('git 自己出错（索引坏了）：报出来，不抛——没人接的异常会让独立版整个退出', async (t) => {
    const { dir, mgr, notices } = await twoMachines(t, 'nw-gitsync-broken-');
    fs.writeFileSync(path.join(dir, '.git', 'index'), 'garbage');
    const status = await mgr.syncNow();
    assert.equal(status.phase, 'error');
    assert.ok(status.detail.includes('index'), status.detail);
    assert.equal(notices.length, 1);
  });

  /** 合并途中（git 换出一版工作区的那一刻）作者存了一份：用 post-checkout 钩子卡在这个点上。 */
  function saveDuringMerge(dir, rel, text) {
    write(dir, '.git/author.txt', text);
    const at = (p) => path.join(dir, p).replace(/\\/g, '/');
    write(dir, '.git/hooks/post-checkout', `#!/bin/sh\ncp "${at('.git/author.txt')}" "${at(rel)}"\n`);
    fs.chmodSync(path.join(dir, '.git', 'hooks', 'post-checkout'), 0o755);
  }

  /** 临时工作树用完就收，不在仓库里留东西。 */
  function assertNoAside(dir) {
    assert.equal(git(dir, ['worktree', 'list']).split('\n').length, 1);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.git')).filter((n) => /novelwarden|rebase/.test(n)), []);
  }

  test('合不上的那一轮里作者存了别的章：存的字还在，工作区没被退回去', async (t) => {
    const { dir, peer, mgr } = await twoMachines(t, 'nw-gitsync-race1-');
    peerPush(peer, { [ONE]: '远端改的第一章。\n' });
    write(dir, ONE, '本地改的第一章。\n');
    saveDuringMerge(dir, 'chapters/003-晴.txt', '合并途中刚存的第三章。\n');
    assert.equal((await mgr.syncNow()).phase, 'conflict');
    assert.equal(read(dir, 'chapters/003-晴.txt'), '合并途中刚存的第三章。\n');
    assert.equal(read(dir, ONE), '本地改的第一章。\n');
    assertNoAside(dir);
  });

  test('合得上的那一轮里作者又存了正要换的那一章：这一轮不动它，下一轮两边都在', async (t) => {
    const { bare, dir, peer, mgr, notices } = await twoMachines(t, 'nw-gitsync-race2-');
    peerPush(peer, { [ONE]: '风雪夜归人。\n一\n二\n三\n远端加的一行。\n' });
    git(dir, ['pull']);
    peerPush(peer, { [ONE]: '风雪夜归人。\n一\n二\n三\n远端又改的一行。\n' });
    write(dir, 'chapters/002-雨夜.txt', '本地改的第二章。\n');
    saveDuringMerge(dir, ONE, '作者刚改的第一行。\n一\n二\n三\n远端加的一行。\n');
    assert.equal((await mgr.syncNow()).phase, 'pending');
    assert.equal(read(dir, ONE), '作者刚改的第一行。\n一\n二\n三\n远端加的一行。\n');
    assert.deepEqual(notices, []);

    fs.rmSync(path.join(dir, '.git', 'hooks', 'post-checkout'));
    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    const both = '作者刚改的第一行。\n一\n二\n三\n远端又改的一行。\n';
    assert.equal(read(dir, ONE), both);
    assert.equal(`${git(bare, ['show', `main:${ONE}`])}\n`, both);
    assertNoAside(dir);
  });

  test('远端被退回旧版（强推、从备份恢复）：本地已经推过的字不跟着退回去', async (t) => {
    const { bare, dir, mgr } = await twoMachines(t, 'nw-gitsync-rewind-');
    const old = git(bare, ['rev-parse', 'main']);
    write(dir, 'chapters/002-雨夜.txt', '写了一整章。\n');
    assert.equal((await mgr.syncNow()).phase, 'synced');
    git(bare, ['update-ref', 'refs/heads/main', old]);
    assert.equal((await mgr.syncNow()).phase, 'synced');
    assert.equal(read(dir, 'chapters/002-雨夜.txt'), '写了一整章。\n');
    assert.equal(git(bare, ['show', 'main:chapters/002-雨夜.txt']), '写了一整章。');
  });

  test('作者在终端合并过、合并提交里有手写的内容：远端再有新提交，也不丢', async (t) => {
    const { bare, dir, peer, mgr } = await twoMachines(t, 'nw-gitsync-evil-');
    peerPush(peer, { [ONE]: '远端改的第一章。\n' });
    write(dir, 'chapters/002-雨夜.txt', '本地改的第二章。\n');
    commitAll(dir, '本地');
    git(dir, ['fetch']);
    git(dir, ['merge', '--no-commit', 'origin/main']);
    write(dir, 'chapters/003-晴.txt', '合并时手写的第三章。\n');
    commitAll(dir, '合并');
    peerPush(peer, { 'chapters/009-番外.txt': '远端又加了番外。\n' });
    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    assert.equal(read(dir, 'chapters/003-晴.txt'), '合并时手写的第三章。\n');
    assert.equal(git(bare, ['show', 'main:chapters/003-晴.txt']), '合并时手写的第三章。');
    assert.equal(read(dir, 'chapters/009-番外.txt'), '远端又加了番外。\n');
    assertNoAside(dir);
  });

  test('远端被旧版本带进来一份工程库：本地那份不被换掉，远端那份移出跟踪', async (t) => {
    const { bare, dir, peer, mgr } = await twoMachines(t, 'nw-gitsync-theirdb-');
    write(dir, '.novelwarden/novelwarden.db', '本机的库');
    assert.equal((await mgr.syncNow()).phase, 'synced');
    git(peer, ['pull']);
    write(peer, '.novelwarden/novelwarden.db', '另一台的库');
    write(peer, 'chapters/009-番外.txt', '远端加了番外。\n');
    git(peer, ['add', '-A', '-f']);
    git(peer, ['commit', '-m', 'peer']);
    git(peer, ['push']);
    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    assert.equal(read(dir, '.novelwarden/novelwarden.db'), '本机的库');
    assert.equal(read(dir, 'chapters/009-番外.txt'), '远端加了番外。\n');
    assert.equal(git(bare, ['ls-tree', '-r', '--name-only', 'main']).includes('.db'), false);
  });

  for (const how of ['merge', 'rebase']) {
    test(`仓库里有没做完的 ${how}：不提交、不动工作区，提示一次；做完了接着同步`, async (t) => {
      const { bare, dir, peer, mgr, notices } = await twoMachines(t, `nw-gitsync-mid${how}-`, 20);
      peerPush(peer, { [ONE]: '远端改的第一章。\n' });
      write(dir, ONE, '本地改的第一章。\n');
      commitAll(dir, '本地');
      git(dir, ['fetch']);
      assert.throws(() => git(dir, [how, 'origin/main']));
      const head = git(dir, ['rev-parse', 'HEAD']);
      const marked = read(dir, ONE);
      assert.match(marked, /<<<<<<</);

      for (const text of ['冲突还没解决时写的。\n', '又写了一点。\n']) {
        write(dir, 'chapters/003-晴.txt', text);
        mgr.notifyChange('save', 'chapters/003-晴.txt');
        await waitFor(() => mgr.getStatus().label === '合并没做完');
      }
      assert.equal(git(dir, ['rev-parse', 'HEAD']), head);
      assert.equal(read(dir, ONE), marked);
      assert.equal(read(dir, 'chapters/003-晴.txt'), '又写了一点。\n');
      assert.equal(notices.length, 1, JSON.stringify(notices));
      assert.match(notices[0].msg, /没做完/);

      write(dir, ONE, '两边合好的第一章。\n');
      git(dir, ['add', '-A']);
      git(dir, ['-c', 'core.editor=true', how, '--continue']);
      assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
      assert.equal(git(bare, ['show', `main:${ONE}`]), '两边合好的第一章。');
      assert.equal(git(bare, ['show', 'main:chapters/003-晴.txt']), '又写了一点。');
    });
  }

  test('本地被忽略的文件、远端新增同名的一份：不盖掉，说明是哪一份；挪走之后接着同步', async (t) => {
    const { dir, peer, mgr, notices } = await twoMachines(t, 'nw-gitsync-ignored-');
    write(dir, '.gitignore', 'drafts/\n随记\n');
    write(dir, 'drafts/001-雪 夜.txt', '只在这台机器上的草稿。\n');
    write(dir, 'drafts/002-一样.txt', '两边一样。\n');
    write(dir, '随记', '作者的随记。\n');
    peerPush(peer, {
      'drafts/001-雪 夜.txt': '另一台的草稿。\n',
      'drafts/002-一样.txt': '两边一样。\n',
      '随记/一.txt': '另一台把随记建成了目录。\n',
    });
    assert.equal((await mgr.syncNow()).phase, 'conflict');
    assert.equal(read(dir, 'drafts/001-雪 夜.txt'), '只在这台机器上的草稿。\n');
    assert.equal(read(dir, '随记'), '作者的随记。\n');
    assert.ok(notices[0].msg.includes('drafts/001-雪 夜.txt') && notices[0].msg.includes('随记'), notices[0].msg);
    assert.ok(!notices[0].msg.includes('一样.txt'), notices[0].msg);

    fs.renameSync(path.join(dir, 'drafts/001-雪 夜.txt'), path.join(dir, 'drafts/001-本机.txt'));
    fs.renameSync(path.join(dir, '随记'), path.join(dir, 'drafts/随记.txt'));
    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    assert.equal(read(dir, 'drafts/001-雪 夜.txt'), '另一台的草稿。\n');
    assert.equal(read(dir, 'drafts/001-本机.txt'), '只在这台机器上的草稿。\n');
  });

  const noPosix = process.platform === 'win32' ? 'Windows 上没有对应的权限位与信号' : process.getuid() === 0 ? 'root 不受只读目录限制' : false;

  test('正文目录只读、远端的改动只写进去一半：退回原样，本地的细纲不会被当成删掉', { skip: noPosix }, async (t) => {
    const { bare, dir, peer, mgr } = await twoMachines(t, 'nw-gitsync-readonly-');
    const card = '.novelwarden/characters/阿 雪.md';
    peerPush(peer, { [ONE]: '远端改的第一章。\n', '.novelwarden/characters/老周.md': '远端新加的角色。\n', '.novelwarden/project.json': `${read(peer, '.novelwarden/project.json')}\n` });
    write(dir, card, '本地刚写的角色卡。\n');
    const manifest = read(dir, '.novelwarden/project.json');
    fs.chmodSync(path.join(dir, 'chapters'), 0o555);
    t.after(() => fs.chmodSync(path.join(dir, 'chapters'), 0o755));
    for (let round = 0; round < 2; round++) {
      const status = await mgr.syncNow();
      assert.ok(fs.existsSync(path.join(dir, card)), '本地刚写的角色卡没了');
      assert.equal(status.label, '写不进工程目录', status.detail);
      assert.equal(read(dir, card), '本地刚写的角色卡。\n');
      assert.equal(read(dir, '.novelwarden/project.json'), manifest);
      assert.equal(git(dir, ['status', '--porcelain']), '');
    }
    fs.chmodSync(path.join(dir, 'chapters'), 0o755);
    assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
    assert.equal(read(dir, ONE), '远端改的第一章。\n');
    assert.equal(git(bare, ['show', `main:${card}`]), '本地刚写的角色卡。');
  });

  test('换到一半进程被杀：重开之后先退回去，没写出来的那一章不会被当成删掉推上去', { skip: noPosix }, async (t) => {
    const { bare, dir, project, peer, mgr } = await twoMachines(t, 'nw-gitsync-killed-');
    const text = (rel) => git(bare, ['show', `main:${rel}`]);
    peerPush(peer, { '.gitattributes': 'chapters/002-* filter=boom\n' });
    assert.equal((await mgr.syncNow()).phase, 'synced');
    git(peer, ['pull']);
    peerPush(peer, { [ONE]: '远端改的第一章。\n', 'chapters/002-雨夜.txt': '远端改的第二章。\n', 'chapters/003-晴.txt': '远端改的第三章。\n' });
    // 写到第二章那一刻杀掉正在换工作区的 git（临时工作树里照常）：旧的已经删了、新的还没写
    git(dir, ['config', 'filter.boom.smudge', 'case "$PWD" in *novelwarden-sync-*) cat ;; *) kill -9 $PPID ;; esac']);
    write(dir, 'chapters/004-新.txt', '本地新写的第四章。\n');
    assert.equal((await mgr.syncNow()).phase, 'error');
    assert.equal(fs.existsSync(path.join(dir, 'chapters/002-雨夜.txt')), false, '没卡在想要的那个点上');
    mgr.dispose();

    git(dir, ['config', 'filter.boom.smudge', 'cat']);
    fs.rmSync(path.join(dir, '.git', 'index.lock'));
    write(dir, 'chapters/003-晴.txt', '重开之后写的第三章。\n');
    const again = new GitSyncManager(project, { throttleMs: 60_000 });
    t.after(() => again.dispose());
    await again.init();
    assert.equal(read(dir, 'chapters/002-雨夜.txt'), '第二章。\n', '打开工程时就该退回来');
    assert.equal((await again.syncNow()).phase, 'conflict');
    assert.equal(read(dir, 'chapters/003-晴.txt'), '重开之后写的第三章。\n');
    assert.equal(git(dir, ['show', 'HEAD:chapters/002-雨夜.txt']), '第二章。');
    assert.equal(text('chapters/002-雨夜.txt'), '远端改的第二章。');
    assert.equal(git(dir, ['for-each-ref', 'refs/novelwarden']), '');
  });

  describe('git 被强杀留下 index.lock', { skip: process.platform === 'linux' ? false : '只在 Linux 上认得出有没有 git 在跑，别处一律不自动清' }, () => {
    const NEW = 'chapters/004-新.txt';
    const lockOf = (dir) => path.join(dir, '.git', 'index.lock');
    const noteOf = (dir) => path.join(dir, '.git', 'novelwarden-git.json');

    /** `git add` 刚拿到锁就被 kill -9：锁留在仓库里。 */
    async function killedWhileAdding(t, prefix) {
      const book = await twoMachines(t, prefix);
      const { dir, mgr } = book;
      write(dir, '.gitattributes', 'chapters/004-* filter=boom\n');
      assert.equal((await mgr.syncNow()).phase, 'synced');
      git(dir, ['config', 'filter.boom.clean', 'kill -9 $PPID; cat']);
      write(dir, NEW, '第四章。\n');
      assert.match((await mgr.syncNow()).detail, /强行结束/);
      assert.ok(fs.existsSync(lockOf(dir)), '没留下锁，测不到要测的');
      git(dir, ['config', 'filter.boom.clean', 'cat']);
      return book;
    }

    for (const reopened of [false, true]) {
      test(`就是本程序那次留下的、没有 git 在跑：自动清掉，接着同步（${reopened ? '重开工程' : '同一个进程'}）`, async (t) => {
        const { bare, dir, project, mgr } = await killedWhileAdding(t, 'nw-gitsync-lock-');
        let next = mgr;
        if (reopened) {
          mgr.dispose();
          next = new GitSyncManager(project, { throttleMs: 60_000 });
          t.after(() => next.dispose());
          await next.init();
          assert.equal(fs.existsSync(lockOf(dir)), false, '打开工程时就该清掉');
        }
        assert.equal((await next.syncNow()).phase, 'synced', next.getStatus().detail);
        assert.equal(git(bare, ['show', `main:${NEW}`]), '第四章。');
        assert.equal(fs.existsSync(lockOf(dir)), false);
        assert.equal(fs.existsSync(noteOf(dir)), false);
      });
    }

    const unsure = {
      '不是本程序留下的': (dir) => fs.rmSync(noteOf(dir), { force: true }),
      '锁的时间对不上那一次': (dir) => fs.utimesSync(lockOf(dir), new Date(), new Date(Date.now() + 60_000)),
      '条子是另一台机器记的（共享目录）': (dir) => {
        const note = JSON.parse(fs.readFileSync(noteOf(dir), 'utf8'));
        fs.writeFileSync(noteOf(dir), JSON.stringify({ ...note, host: '别的机器' }));
      },
      '还有 git 在用这个仓库': async (dir, t) => {
        const child = spawn('git', ['cat-file', '--batch'], { cwd: path.join(dir, 'chapters'), stdio: ['pipe', 'pipe', 'ignore'] });
        t.after(() => child.kill());
        child.stdin.write('HEAD\n');
        await new Promise((resolve) => child.stdout.once('data', resolve));
        return () => new Promise((resolve) => child.once('exit', resolve).kill());
      },
    };
    for (const [why, arrange] of Object.entries(unsure)) {
      test(`${why}：不自动删，提示里写明是哪个文件、怎么处理`, async (t) => {
        const { bare, dir, mgr } = await killedWhileAdding(t, 'nw-gitsync-lockno-');
        const undo = await arrange(dir, t);
        const status = await mgr.syncNow();
        assert.equal(status.label, '仓库被占用', status.detail);
        assert.ok(status.detail.includes(fs.realpathSync(lockOf(dir))) && /手动删/.test(status.detail), status.detail);
        assert.ok(fs.existsSync(lockOf(dir)), '自动删掉了');
        assert.equal(read(dir, NEW), '第四章。\n');

        // 照提示做（确认没有别的 git 之后手动删掉），就接着同步
        await undo?.();
        fs.rmSync(lockOf(dir));
        assert.equal((await mgr.syncNow()).phase, 'synced', mgr.getStatus().detail);
        assert.equal(git(bare, ['show', `main:${NEW}`]), '第四章。');
      });
    }
  });
});
