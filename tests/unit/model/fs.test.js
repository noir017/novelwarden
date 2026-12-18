const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('../../helpers/load');

describe('model/fs.ts · 磁盘与字符串工具', () => {
  let utils;
  let tempDir;

  before(() => {
    utils = loadModule('src/core/model/fs.ts');
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novelwarden-fs-'));
  });

  after(() => {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('hash 统一 CRLF 与 LF', () => {
    assert.equal(utils.hash('第一行\r\n第二行'), utils.hash('第一行\n第二行'));
  });

  test('countWords 对中文按字、英文按词计数', () => {
    assert.equal(utils.countWords('林昭 meets Alice 2'), 5);
  });

  test('sanitizeFileName 剥除非法字符', () => {
    assert.equal(utils.sanitizeFileName(' 章:一/夜? '), '章一夜');
  });

  // 名字就是文件名：清洗前后一字不差的名字才收，会被删字、换空格、截断的一律不收（收了就是两份名字）。
  test('isFileSafeName / fileNameProblem：名字能不能原样当文件名', () => {
    assert.equal(utils.isFileSafeName('林昭'), true);
    assert.equal(utils.isFileSafeName(' 林昭 '), true, '首尾空白不算');
    assert.equal(utils.isFileSafeName('艾琳·斯塔克'), true);
    assert.equal(utils.isFileSafeName('Hero Name'), false, '空白会被换成 -');
    assert.equal(utils.isFileSafeName('甲/乙'), false);
    assert.equal(utils.isFileSafeName('一'.repeat(61)), false, '超过 60 字会被截断');
    assert.equal(utils.isFileSafeName(''), false);
    assert.equal(utils.fileNameProblem('林昭'), undefined);
    assert.match(utils.fileNameProblem('甲:乙'), /文件名/);
    assert.match(utils.fileNameProblem('  '), /不能为空/);
  });

  test('isIgnoredDir 忽略 .trash 与 node_modules', () => {
    assert.equal(utils.isIgnoredDir('.trash'), true);
    assert.equal(utils.isIgnoredDir('node_modules'), true);
    assert.equal(utils.isIgnoredDir('卷一'), false);
  });

  test('newObjectSlug：清洗过的名字就是名字；同名文件已经在了给 undefined（不覆盖、不加 -2）', async () => {
    fs.writeFileSync(path.join(tempDir, 'hero.md'), '');
    assert.equal(await utils.newObjectSlug(tempDir, 'hero'), undefined);
    assert.deepEqual(await utils.newObjectSlug(tempDir, 'Hero Name'), { slug: 'Hero-Name', name: 'Hero-Name' });
    assert.deepEqual(await utils.newObjectSlug(tempDir, '林昭', '主角/'), { slug: '主角/林昭', name: '林昭' });
  });

  // readTextIfExists 取代了「exists() 再 readText()」两步走：省一次 stat，
  // 也堵掉「查到了、读之前文件被删掉」的竞态（作者随时在手改文件）。
  test('readTextIfExists 读得到已有文件', async () => {
    const p = path.join(tempDir, '有的.md');
    fs.writeFileSync(p, '内容', 'utf8');
    assert.equal(await utils.readTextIfExists(p), '内容');
  });

  test('readTextIfExists 对不存在的文件给 undefined 而不抛', async () => {
    assert.equal(await utils.readTextIfExists(path.join(tempDir, '没有的.md')), undefined);
  });

  test('readTextIfExists 把目录当读不到，不把异常漏给调用方', async () => {
    // 「不存在」与「这不是个文件」对调用方是同一件事：这一章没有细纲。
    const dir = path.join(tempDir, '一个目录');
    fs.mkdirSync(dir, { recursive: true });
    await assert.doesNotReject(() => utils.readTextIfExists(dir));
  });
});
