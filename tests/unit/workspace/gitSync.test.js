/**
 * Git 自动同步纯函数单测（`src/core/workspace/gitSync.ts`）：
 * porcelain 路径解析、提交说明构造、常见错误分类。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

let g;

before(() => {
  const bundle = loadBundle({
    gitSync: './src/core/workspace/gitSync.ts',
  });
  g = bundle.gitSync;
});

describe('parsePorcelainPaths', () => {
  test('保留首行前导空格并解析修改/新增/删除/重命名/中文与带空格路径', () => {
    const out = [
      ' M chapters/001-雪夜.txt',
      '?? chapters/002-雨夜.txt',
      'D  chapters/003-旧章.txt',
      'R  chapters/004-旧名.txt -> chapters/004-新名.txt',
      ' M "chapters/005 带空格.txt"',
      '',
    ].join('\n');
    assert.deepEqual(g.parsePorcelainPaths(out), [
      'chapters/001-雪夜.txt',
      'chapters/002-雨夜.txt',
      'chapters/003-旧章.txt',
      'chapters/004-新名.txt',
      'chapters/005 带空格.txt',
    ]);
  });

  test('空输出返回空数组', () => {
    assert.deepEqual(g.parsePorcelainPaths(''), []);
    assert.deepEqual(g.parsePorcelainPaths('\n'), []);
  });
});

describe('buildCommitMessage', () => {
  test('1-3 个文件直接列在标题里且不带 AI 署名', () => {
    const m1 = g.buildCommitMessage(['chapters/001-雪夜.txt'], 'save');
    assert.equal(m1, '自动同步：更新 chapters/001-雪夜.txt');
    assert.ok(!/Co-Authored-By/i.test(m1));

    const m2 = g.buildCommitMessage(['chapters/001-雪夜.txt', '.novelwarden/summaries/001-雪夜.md'], 'finalize');
    assert.equal(m2, '自动同步（同步章节）：更新 chapters/001-雪夜.txt、.novelwarden/summaries/001-雪夜.md');
  });

  test('超过 3 个文件时标题摘要 + 正文逐条列出全部变更文件', () => {
    const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'];
    const msg = g.buildCommitMessage(files, 'save');
    assert.ok(msg.startsWith('自动同步：更新 a.txt、b.txt、c.txt 等 5 个文件\n\n变更文件：\n'));
    for (const f of files) {
      assert.ok(msg.includes(`- ${f}`));
    }
  });
});

describe('classifyGitError', () => {
  test('锁文件：写明是哪一个，index.lock 之外的也算', () => {
    for (const lock of ['/书/雪 夜/.git/index.lock', 'D:/book/.git/HEAD.lock']) {
      const r = g.classifyGitError(`fatal: Unable to create '${lock}': File exists.\n\nAnother git process seems to be running`, 'commit');
      assert.equal(r.label, '仓库被占用');
      assert.ok(r.detail.includes(lock), r.detail);
    }
  });

  test('不认得的错：挑 git 报错的那一行，不拿前面的进度当原因', () => {
    const r = g.classifyGitError('Preparing worktree (detached HEAD 1234567)\nfatal: No space left on device\n', 'pull');
    assert.equal(r.phase, 'error');
    assert.match(r.detail, /No space left/);
    assert.match(g.classifyGitError('hook declined', 'commit').detail, /hook declined/);
  });

  test('识别冲突、网络、认证、未配身份、推送被拒', () => {
    assert.equal(g.classifyGitError('CONFLICT (content): Merge conflict in chapters/001.txt', 'pull').phase, 'conflict');
    assert.equal(g.classifyGitError('fatal: Could not resolve host: example.com', 'push').label, '推送失败');
    assert.match(g.classifyGitError('fatal: Could not resolve host: example.com', 'push').detail, /网络/);
    assert.match(g.classifyGitError('Permission denied (publickey).', 'push').detail, /认证/);
    assert.match(g.classifyGitError('Author identity unknown\n*** Please tell me who you are.', 'commit').detail, /用户名或邮箱/);
    assert.equal(g.classifyGitError('! [rejected] main -> main (non-fast-forward)', 'push').label, '推送被拒');
  });
});

describe('isForbiddenInternalPath', () => {
  test('识别工程库、会话、回收站、元数据目录临时文件与全工程原子写临时文件（新旧格式）', () => {
    for (const p of [
      '.novelwarden/novelwarden.db',
      '.novelwarden/novelwarden.db-wal',
      '.novelwarden/novelwarden.db-shm',
      '.novelwarden/novelwarden.db-journal',
      '.novelwarden/novelforge.db',
      '.novelwarden/novelforge.db-wal',
      '.novelwarden/sessions',
      '.novelwarden/sessions/s1.json',
      '.novelwarden/sessions/nested/s2.json',
      '.novelwarden/.trash',
      '.novelwarden/.trash/chapters/001-雪夜.txt',
      '.novelwarden/.trash/.novelwarden/sessions/s1.json',
      '.novelwarden/candidates/abc123/index.json',
      '.novelwarden/.0a1b2c.nwtmp',
      '.novelwarden/summaries/.foo.nwtmp',
      '.012345abcdef.nwtmp',
      'chapters/.0a1b2c3d4e5f.nwtmp',
      'chapters/卷 一/.aabbccddeeff.nwtmp',
    ]) {
      assert.equal(g.isForbiddenInternalPath('.novelwarden', p), true, p);
    }
    assert.equal(g.isForbiddenInternalPath('.novelforge', '.novelforge/novelforge.db'), true);
    assert.equal(g.isForbiddenInternalPath('.novelforge', '.novelforge/sessions/s1.json'), true);
    assert.equal(g.isForbiddenInternalPath('.novelforge', '.novelforge/.trash/chapters/001.txt'), true);
    assert.equal(g.isForbiddenInternalPath('.novelforge', '.novelforge/.tmp.nwtmp'), true);
    assert.equal(g.isForbiddenInternalPath('.novel', '.novel/sessions/s1.json'), true);
    assert.equal(g.isForbiddenInternalPath('.novel', '.novel/.trash/001.txt'), true);
  });

  test('不误伤正文、配置与作者自命名的非本程序临时文件', () => {
    for (const p of [
      'chapters/001-雪夜.txt',
      'sessions/001-正文.txt',
      '.trash/001-笔记.txt',
      'chapters/.草稿.nwtmp',
      'chapters/.0a1b2c.nwtmp',
      'chapters/0a1b2c3d4e5f.nwtmp',
      'chapters/.0a1b2c3d4e5f.nwtmp.txt',
      '.novelwarden/.gitignore',
      '.novelwarden/project.json',
      '.novelwarden/summaries/001-雪夜.md',
      '.novelwarden/summaries/novelwarden.db',
      '.novelwarden/summaries/sessions/001.md',
      '.novelwarden/sessions_backup/s1.json',
      '.novelwarden/.trash_backup/001.txt',
    ]) {
      assert.equal(g.isForbiddenInternalPath('.novelwarden', p), false, p);
    }
  });
});
