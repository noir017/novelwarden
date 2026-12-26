/**
 * 配置与密钥放在哪：新装 `~/.novelwarden`；`NOVELWARDEN_HOME` 能把它挪走。
 *
 * 兼容：旧装的 `~/.novelforge/` 与 `NOVELFORGE_HOME` 继续 fallback——升级之后不能
 * 让作者忽然读不到自己的配置。测试一律把 HOME 指到临时目录，不碰真实主目录。
 */
const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('../helpers/load');

const { homeDir, FileConfigStore, FileSecretStore } = loadModule('src/core/stores.ts');

const ENV_KEYS = ['HOME', 'USERPROFILE', 'NOVELWARDEN_HOME', 'NOVELFORGE_HOME'];
let home;
let saved;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'novelwarden-home-'));
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.NOVELWARDEN_HOME;
  delete process.env.NOVELFORGE_HOME;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  }
  fs.rmSync(home, { recursive: true, force: true });
});

describe('homeDir', () => {
  test('新装缺省是家目录下的 .novelwarden', () => {
    assert.equal(homeDir(), path.join(home, '.novelwarden'));
  });

  test('NOVELWARDEN_HOME 给了就用它，配置文件跟着走', () => {
    const dir = path.join(os.tmpdir(), 'nf-home-override');
    process.env.NOVELWARDEN_HOME = dir;
    assert.equal(homeDir(), dir);
    assert.equal(new FileConfigStore().filePath, path.join(dir, 'config.json'));
  });

  test('空白的 NOVELWARDEN_HOME 当没给', () => {
    process.env.NOVELWARDEN_HOME = '  ';
    assert.equal(homeDir(), path.join(home, '.novelwarden'));
  });

  test('旧变量 NOVELFORGE_HOME 仍能挪走配置（升级不断档）', () => {
    const dir = path.join(os.tmpdir(), 'nf-home-legacy-override');
    process.env.NOVELFORGE_HOME = dir;
    assert.equal(homeDir(), dir);
    assert.equal(new FileConfigStore().filePath, path.join(dir, 'config.json'));
  });

  test('两个变量都给时 NOVELWARDEN_HOME 优先', () => {
    process.env.NOVELWARDEN_HOME = path.join(os.tmpdir(), 'nf-home-new');
    process.env.NOVELFORGE_HOME = path.join(os.tmpdir(), 'nf-home-old');
    assert.equal(homeDir(), path.join(os.tmpdir(), 'nf-home-new'));
  });

  test('旧目录 ~/.novelforge 还在、新目录没建时继续用它', () => {
    fs.mkdirSync(path.join(home, '.novelforge'));
    assert.equal(homeDir(), path.join(home, '.novelforge'));
  });

  test('新旧目录都在时用新的 ~/.novelwarden', () => {
    fs.mkdirSync(path.join(home, '.novelforge'));
    fs.mkdirSync(path.join(home, '.novelwarden'));
    assert.equal(homeDir(), path.join(home, '.novelwarden'));
  });
});

describe('config.json 只给自己读', { skip: process.platform === 'win32' && 'Windows 没有 POSIX 权限位' }, () => {
  const mode = (p) => fs.statSync(p).mode & 0o777;

  test('新建就是 0600；以前建的、别人也读得到的，存一次就收紧', async () => {
    const store = new FileConfigStore();
    await store.write({ model: 'a' });
    assert.equal(mode(store.filePath), 0o600);

    fs.chmodSync(store.filePath, 0o644);
    await store.write({ model: 'b' });
    assert.equal(mode(store.filePath), 0o600);
    assert.equal(store.read().model, 'b');
  });
});

describe('写坏了的 JSON 与同时写', () => {
  const file = (name) => path.join(home, '.novelwarden', name);
  const broken = (name) => fs.readdirSync(path.join(home, '.novelwarden')).filter((n) => n.startsWith(`${name}.broken-`));
  const put = (name, text) => {
    fs.mkdirSync(path.join(home, '.novelwarden'), { recursive: true });
    fs.writeFileSync(file(name), text, 'utf8');
  };

  test('secrets.json 是半截的：存新 Key 之前把原来那份另存，不直接冲掉', async () => {
    const half = '{\n  "a": "sk-old-1",\n  "b": "sk-ol';
    put('secrets.json', half);
    await new FileSecretStore().set('c', 'sk-new');
    assert.deepEqual(JSON.parse(fs.readFileSync(file('secrets.json'), 'utf8')), { c: 'sk-new' });
    const [kept] = broken('secrets.json');
    assert.ok(kept, '没有另存读不懂的那份');
    assert.equal(fs.readFileSync(file(kept), 'utf8'), half);
  });

  test('config.json 读不懂：同样另存一份再盖', async () => {
    put('config.json', '{ "model": "x", ');
    await new FileConfigStore().write({ model: 'y' });
    assert.equal(new FileConfigStore().read().model, 'y');
    assert.equal(broken('config.json').length, 1);
  });

  test('config.json 一时读不懂：用上一次读到的；文件删了才算没有设置', () => {
    const store = new FileConfigStore();
    put('config.json', '{ "model": "x" }');
    assert.equal(store.read().model, 'x');
    put('config.json', '{ "model": ');
    assert.equal(store.read().model, 'x');
    fs.rmSync(file('config.json'));
    assert.equal(store.read(), undefined);
  });

  test('几把 Key 同时存（几个实例）：一把不丢，不另存', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => new FileSecretStore().set(`k${i}`, `v${i}`)));
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(file('secrets.json'), 'utf8'))).length, 20);
    assert.deepEqual(broken('secrets.json'), []);
  });

  test('config.json 同时写几十次：任何时候读到的都是完整的 JSON', async () => {
    const store = new FileConfigStore();
    await store.write({ model: '起' });
    let bad = 0;
    const writes = Promise.all(Array.from({ length: 40 }, (_, i) => new FileConfigStore().write({ model: 'm'.repeat((i % 7) * 900 + 1) })));
    let done = false;
    void writes.then(() => (done = true));
    while (!done) {
      if (store.read() === undefined) bad++;
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(bad, 0);
  });
});
