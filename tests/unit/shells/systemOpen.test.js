/**
 * 「在系统中打开」给不给（systemOpen.ts 的 `canOpenWithSystem`）：服务那台机器上没有 `xdg-open`（容器、手机、没装桌面的
 * 服务器）就不给这一项，独立版的页面据此出（page.ts → `#pane-files` 的 `data-system-open`）。
 *
 * 真的去打开、起不来时怎么说，在 workspaceHub.test.js 的「在系统中打开」里。
 */
const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('../../helpers/load');

const { canOpenWithSystem } = loadModule('src/shells/standalone/systemOpen.ts');
const { standalonePage } = loadModule('src/shells/standalone/page.ts');

describe('canOpenWithSystem', () => {
  let bin;
  beforeEach(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-sysopen-'));
  });
  afterEach(() => {
    fs.rmSync(bin, { recursive: true, force: true });
  });

  test('Linux：PATH 里有能执行的 xdg-open 才有', { skip: process.platform === 'win32' ? '看的是执行权限位' : false }, () => {
    const env = { PATH: ['/nonexistent', '', bin].join(path.delimiter) };
    assert.equal(canOpenWithSystem('linux', env), false);
    fs.writeFileSync(path.join(bin, 'xdg-open'), '#!/bin/sh\n', { mode: 0o644 });
    assert.equal(canOpenWithSystem('linux', env), false, '不能执行的不算');
    fs.chmodSync(path.join(bin, 'xdg-open'), 0o755);
    assert.equal(canOpenWithSystem('linux', env), true);
  });

  test('同名的目录不算；没有 PATH 也不抛', () => {
    fs.mkdirSync(path.join(bin, 'xdg-open'));
    assert.equal(canOpenWithSystem('linux', { PATH: bin }), false);
    assert.equal(canOpenWithSystem('linux', {}), false);
  });

  test('Windows、macOS 自带，不用找', () => {
    assert.equal(canOpenWithSystem('win32', {}), true);
    assert.equal(canOpenWithSystem('darwin', {}), true);
  });
});

describe('页面据此出', () => {
  test('有：文件页带 data-system-open，页脚说「其余交系统程序」；没有：都不带', () => {
    const yes = standalonePage(undefined, '0.0.0', { systemOpen: true });
    assert.match(yes, /id="pane-files" data-system-open/);
    assert.match(yes, /其余交系统程序/);
    const no = standalonePage(undefined, '0.0.0', { systemOpen: false });
    assert.doesNotMatch(no, /data-system-open/);
    assert.doesNotMatch(no, /其余交系统程序/);
  });
});
