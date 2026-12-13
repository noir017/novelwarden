/**
 * 独立版 CLI：不带目录时 root 为空，不再把 cwd 当成工程。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule } = require('../../helpers/load');

const { parseArgs, libraryDirsFromEnv, LIBRARY_ENV } = loadModule('src/shells/standalone/cli.ts');

describe('parseArgs', () => {
  test('无参数时 root 为 undefined', () => {
    assert.equal(parseArgs([]).root, undefined);
  });

  test('--library 可重复，解析成绝对路径；不给是空', () => {
    assert.deepEqual(parseArgs([]).library, []);
    const opts = parseArgs(['--library', 'books', '--library', '/srv/more']);
    assert.deepEqual(opts.library, [path.resolve('books'), path.resolve('/srv/more')]);
    assert.equal(opts.root, undefined);
  });

  test('书库目录的环境变量按系统路径分隔符分开、去空', () => {
    assert.deepEqual(libraryDirsFromEnv({}), []);
    const raw = ['/srv/a', '', ' /srv/b '].join(path.delimiter);
    assert.deepEqual(libraryDirsFromEnv({ [LIBRARY_ENV]: raw }), [path.resolve('/srv/a'), path.resolve('/srv/b')]);
  });

  test('无参数时仍有默认端口并打开浏览器', () => {
    const opts = parseArgs([]);
    assert.equal(opts.port, 36800);
    assert.equal(opts.open, true);
    assert.equal(opts.init, false);
    assert.equal(opts.verbose, false);
  });

  test('位置参数解析成绝对路径', () => {
    const opts = parseArgs(['sample-novel']);
    assert.equal(opts.root, path.resolve('sample-novel'));
  });

  test('init 无目录时 root 是 cwd', () => {
    const opts = parseArgs(['init']);
    assert.equal(opts.init, true);
    assert.equal(opts.root, path.resolve('.'));
  });

  test('init 带目录', () => {
    const opts = parseArgs(['init', '/tmp/book']);
    assert.equal(opts.init, true);
    assert.equal(opts.root, path.resolve('/tmp/book'));
  });

  test('无 root 时仍认 --port / --no-open / --verbose', () => {
    const opts = parseArgs(['--port', '4000', '--no-open', '--verbose']);
    assert.equal(opts.root, undefined);
    assert.equal(opts.port, 4000);
    assert.equal(opts.open, false);
    assert.equal(opts.verbose, true);
  });

  test('缺省只绑本机，--host 改监听地址', () => {
    assert.equal(parseArgs([]).host, '127.0.0.1');
    const opts = parseArgs(['--host', '0.0.0.0', '/books']);
    assert.equal(opts.host, '0.0.0.0');
    assert.equal(opts.root, path.resolve('/books'));
  });

  test('--host 后面没给值时退回本机', () => {
    assert.equal(parseArgs(['--host']).host, '127.0.0.1');
  });
});
