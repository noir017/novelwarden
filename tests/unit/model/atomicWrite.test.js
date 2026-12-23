/**
 * 覆盖写一半失败时旧稿不动（`model/fs.ts` 的 `writeFileAtomic`）。
 *
 * 「写不下」用 `ulimit -f` 模拟：子进程单个文件最多写 8KB，再覆盖一份 4KB 的旧稿——直接 `writeFile` 会留下 8KB 的半截新稿。
 */
const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT, loadModule } = require('../../helpers/load');
const { makeTempDir } = require('../../helpers/tmpProject');

const { writeFileAtomic, writeText, TMP_FILE_RE } = loadModule('src/core/model/fs.ts');
const { shouldIgnoreChange } = loadModule('src/core/watchPolicy.ts');
const POSIX = process.platform === 'win32' ? '权限位、符号链接与 ulimit 只在 POSIX 上测' : false;

let t;
beforeEach(() => {
  t = makeTempDir('atomic');
});
afterEach(() => fs.rmSync(t.dir, { recursive: true, force: true }));

const leftovers = () => fs.readdirSync(t.dir).filter((n) => n.endsWith('.nwtmp'));

describe('writeFileAtomic', () => {
  test('新建与覆盖都写得成，不留临时文件', async () => {
    await writeFileAtomic(t.rel('a.txt'), '第一稿');
    await writeFileAtomic(t.rel('a.txt'), '第二稿');
    await writeText(t.rel('子目录/b.json'), '{}\n');
    assert.equal(t.read('a.txt'), '第二稿');
    assert.equal(t.read('子目录/b.json'), '{}\n');
    assert.deepEqual(leftovers(), []);
  });

  test('写到一半写不下：抛错，旧稿一个字节不动，临时文件清掉', { skip: POSIX }, () => {
    const old = '旧'.repeat(1400);
    t.write('ch.txt', old);
    const script = `
      const { loadModule } = require(${JSON.stringify(path.join(ROOT, 'tests/helpers/load'))});
      process.on('SIGXFSZ', () => {});
      const { writeFileAtomic } = loadModule('src/core/model/fs.ts');
      writeFileAtomic(${JSON.stringify(t.rel('ch.txt'))}, '新'.repeat(20000)).then(() => process.exit(3), (e) => { console.log(e.code); process.exit(0); });
    `;
    // bash 的 ulimit -f 以 1024 字节为一块。
    const r = spawnSync('bash', ['-c', 'ulimit -f 8; exec "$0" -e "$1"', process.execPath, script], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /EFBIG|ENOSPC/);
    assert.equal(t.read('ch.txt'), old);
    assert.deepEqual(leftovers(), []);
  });

  test('原来的权限位照旧；新文件按给的来', { skip: POSIX }, async () => {
    t.write('a.txt', '旧');
    fs.chmodSync(t.rel('a.txt'), 0o664);
    await writeFileAtomic(t.rel('a.txt'), '新');
    assert.equal(fs.statSync(t.rel('a.txt')).mode & 0o777, 0o664);
    await writeFileAtomic(t.rel('secret.json'), '{}', { mode: 0o600 });
    assert.equal(fs.statSync(t.rel('secret.json')).mode & 0o777, 0o600);
  });

  test('符号链接：写到它指着的那份，链接还是链接', { skip: POSIX }, async () => {
    t.write('真身/ch.txt', '旧');
    fs.symlinkSync(t.rel('真身/ch.txt'), t.rel('link.txt'));
    await writeFileAtomic(t.rel('link.txt'), '新');
    assert.equal(fs.lstatSync(t.rel('link.txt')).isSymbolicLink(), true);
    assert.equal(t.read('真身/ch.txt'), '新');
  });

  test('目录只读、文件可写：退回直接写，存得下', { skip: POSIX || (process.getuid?.() === 0 ? 'root 不受目录权限约束' : false) }, async () => {
    t.write('d/ch.txt', '旧');
    fs.chmodSync(t.rel('d'), 0o555);
    try {
      await writeFileAtomic(t.rel('d/ch.txt'), '新');
      assert.equal(t.read('d/ch.txt'), '新');
    } finally {
      fs.chmodSync(t.rel('d'), 0o755);
    }
  });

  // v0.12.11 的 Windows 流水线：目标正被读着时改名报 EPERM，马上退回直接写，读的那一方就读到半截。
  test('改名被占用几次：等一等再试，不退回直接写；一直占着才直接写', async () => {
    const fsp = require('node:fs/promises');
    const { rename, writeFile } = fsp;
    const busy = (times) => {
      let left = times;
      fsp.rename = async (...args) => {
        if (left-- > 0) throw Object.assign(new Error('占用'), { code: 'EPERM' });
        return rename(...args);
      };
    };
    let direct = 0;
    fsp.writeFile = async (...args) => {
      direct++;
      return writeFile(...args);
    };
    try {
      t.write('a.txt', '旧');
      busy(3);
      await writeFileAtomic(t.rel('a.txt'), '新一');
      assert.equal(t.read('a.txt'), '新一');
      assert.equal(direct, 0);
      busy(Infinity);
      await writeFileAtomic(t.rel('a.txt'), '新二');
      assert.equal(t.read('a.txt'), '新二');
      assert.equal(direct, 1);
      assert.deepEqual(leftovers(), []);
    } finally {
      Object.assign(fsp, { rename, writeFile });
    }
  });

  test('临时文件名：监听不认它，正文文件名照认', () => {
    assert.equal(TMP_FILE_RE.test('chapters/.0a1b2c.nwtmp'), true);
    assert.equal(shouldIgnoreChange('chapters/.0a1b2c.nwtmp'), true);
    assert.equal(shouldIgnoreChange('chapters/001-雨夜.txt'), false);
  });
});

test('durable: false 不强制落盘（对话记录说一句存一次），缺省强制', async () => {
  const fsp = require('node:fs/promises');
  const { open } = fsp;
  let synced = 0;
  fsp.open = async (...args) => {
    const handle = await open(...args);
    const datasync = handle.datasync.bind(handle);
    handle.datasync = () => {
      synced++;
      return datasync();
    };
    return handle;
  };
  try {
    await writeText(t.rel('会话.json'), '{}', { durable: false });
    assert.equal(synced, 0);
    await writeText(t.rel('正文.txt'), '雨下了三天。');
    assert.equal(synced, 1);
  } finally {
    fsp.open = open;
  }
});
