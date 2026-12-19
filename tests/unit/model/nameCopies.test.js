/**
 * 名字的副本（`model/nameCopies.ts`）：名字只存一处——名字就是文件名。旧版本在文件里另记的名字分两组：
 * 与文件名一致的（删了不丢东西）给出删掉之后的全文，对不上的一份不动、原样报出来。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 角色卡、设定 | `name` / `title` 与 `# 名字` 一致就删；只删那几行，别的字段的写法与顺序不动 |
 * | 细纲 | `no` / `title` 与 `# 第N章 标题`（含更早的 `· 摘要`、`：` 分隔、纯序号）按文件名的章号与标题比 |
 * | 空的 title | 无标题细纲的 `title: []` / `title:` 与纯序号名一致、照删；非空数组与有标题的章仍算对不上 |
 * | 对不上 | 一份不动、报出来；一致的那几份照删 |
 * | 删光了字段 | 空的 `---` `---` 一起去掉（解析器不认它，留着会被当成正文） |
 * | BOM、CRLF | 原样留着 |
 * | 没有副本 | 不给 stripped |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let m;
let md;
before(() => {
  m = loadModule('src/core/model/nameCopies.ts');
  md = loadModule('src/core/model/markdown.ts');
});

const scan = (kind, text, id) => m.scanNameCopies(kind, text, id);

describe('角色卡与设定', () => {
  test('name 与 # 名字都与文件名一致：都删，别的字段与正文原样', () => {
    const text = '---\nname: 林昭\naliases: [阿昭]\ntags: [主角]\n---\n\n# 林昭\n\n## 身份\n\n北地少年。\n';
    const r = scan('character', text, { name: '林昭' });
    assert.deepEqual(r.same.map((c) => c.where), ['name', '#']);
    assert.deepEqual(r.differ, []);
    assert.equal(r.stripped, '---\naliases: [阿昭]\ntags: [主角]\n---\n\n## 身份\n\n北地少年。\n');
  });

  test('设定的 title 一样处理', () => {
    const text = '---\ntitle: 青崖镇\nkeywords: [青崖]\n---\n\n# 青崖镇\n\n偏僻小镇。\n';
    assert.equal(scan('lore', text, { name: '青崖镇' }).stripped, '---\nkeywords: [青崖]\n---\n\n偏僻小镇。\n');
  });

  test('对不上的一份不动、报出来；一致的照删', () => {
    const text = '---\nname: 林晚\naliases: []\n---\n\n# 林昭\n\n## 身份\n\n甲。\n';
    const r = scan('character', text, { name: '林昭' });
    assert.deepEqual(r.differ, [{ where: 'name', value: '林晚' }]);
    assert.deepEqual(r.same, [{ where: '#', value: '林昭' }]);
    assert.equal(r.stripped, '---\nname: 林晚\naliases: []\n---\n\n## 身份\n\n甲。\n');
  });

  test('删光了字段：空的 frontmatter 一起去掉', () => {
    const text = '---\nname: 林昭\n---\n\n# 林昭\n\n## 身份\n\n甲。\n';
    assert.equal(scan('character', text, { name: '林昭' }).stripped, '## 身份\n\n甲。\n');
  });

  test('BOM 与 CRLF 原样留着', () => {
    const text = '﻿---\r\nname: 林昭\r\ntags: [主角]\r\n---\r\n\r\n# 林昭\r\n\r\n## 身份\r\n\r\n甲。\r\n';
    assert.equal(scan('character', text, { name: '林昭' }).stripped, '﻿---\r\ntags: [主角]\r\n---\r\n\r\n## 身份\r\n\r\n甲。\r\n');
  });

  test('没有副本：不给 stripped', () => {
    const r = scan('character', '---\naliases: []\n---\n\n## 身份\n\n甲。\n', { name: '林昭' });
    assert.deepEqual([r.same, r.differ, r.stripped], [[], [], undefined]);
  });

  test('二级标题不算名字的副本', () => {
    assert.equal(scan('lore', '## 概要\n\n甲。\n', { name: '青崖镇' }).stripped, undefined);
  });

  test('数组写成的 name 算对不上', () => {
    const r = scan('character', '---\nname: [林昭]\n---\n\n## 身份\n\n甲。\n', { name: '林昭' });
    assert.deepEqual(r.differ.map((c) => c.where), ['name']);
  });
});

describe('细纲', () => {
  test('no、title 与 # 第N章 标题都与文件名一致：都删', () => {
    const text = '---\nno: 12\ntitle: 入宗\nupstreamHash: abc\ngeneratedBy: novelwarden\n---\n\n# 第12章 入宗\n\n## 梗概\n\n甲。\n';
    const r = scan('plot', text, { no: 12, name: '入宗' });
    assert.deepEqual(r.same.map((c) => c.where), ['no', 'title', '#']);
    assert.equal(r.stripped, '---\nupstreamHash: abc\ngeneratedBy: novelwarden\n---\n\n## 梗概\n\n甲。\n');
  });

  test('更早版本的「· 摘要」、全角冒号分隔、纯序号名都认', () => {
    assert.deepEqual(scan('plot', '# 第1章 穿越 · 摘要\n\n## 梗概\n\n甲。\n', { no: 1, name: '穿越' }).same.map((c) => c.where), ['#']);
    assert.deepEqual(scan('plot', '# 第3章：夜访\n\n## 梗概\n\n甲。\n', { no: 3, name: '夜访' }).same.map((c) => c.where), ['#']);
    assert.deepEqual(scan('plot', '# 第30章\n\n## 梗概\n\n甲。\n', { no: 30, name: '' }).same.map((c) => c.where), ['#']);
    assert.deepEqual(scan('plot', '# 第21章 大爆炸 对应21 · 摘要\n', { no: 21, name: '大爆炸 对应21' }).same.map((c) => c.where), ['#']);
  });

  test('章号或标题对不上的标题行不动', () => {
    const r = scan('plot', '---\nno: 12\ntitle: 入宗\n---\n\n# 第12章 另起的标题\n\n## 梗概\n\n甲。\n', { no: 12, name: '入宗' });
    assert.deepEqual(r.differ, [{ where: '#', value: '第12章 另起的标题' }]);
    assert.ok(r.stripped.startsWith('# 第12章 另起的标题'), r.stripped);
    const wrongNo = scan('plot', '# 第13章 入宗\n\n## 梗概\n', { no: 12, name: '入宗' });
    assert.deepEqual(wrongNo.differ.map((c) => c.where), ['#']);
  });

  test('frontmatter 的 no 写错（与文件名的章号不一样）算对不上', () => {
    const r = scan('plot', '---\nno: 13\n---\n\n## 梗概\n', { no: 12, name: '入宗' });
    assert.deepEqual(r.differ, [{ where: 'no', value: '13' }]);
  });

  test('无标题细纲的 title: [] 与空的 title: 与纯序号名一致：删掉', () => {
    for (const line of ['title: []', 'title:']) {
      const r = scan('plot', `---\n${line}\nupstreamHash: abc\n---\n\n## 梗概\n\n甲。\n`, { no: 30, name: '' });
      assert.deepEqual(r.same, [{ where: 'title', value: '[]' }], line);
      assert.deepEqual(r.differ, [], line);
      assert.equal(r.stripped, '---\nupstreamHash: abc\n---\n\n## 梗概\n\n甲。\n', line);
    }
  });

  test('旧文件空的 title: 经 rewriteFrontmatter 改指纹写回成 title: []，照样认得、删得掉', () => {
    const rewritten = md.rewriteFrontmatter('---\ntitle:\nupstreamHash: abc\n---\n\n## 梗概\n\n甲。\n', { upstreamHash: 'def' });
    assert.equal(rewritten, '---\ntitle: []\nupstreamHash: def\n---\n\n## 梗概\n\n甲。\n');
    assert.equal(scan('plot', rewritten, { no: 30, name: '' }).stripped, '---\nupstreamHash: def\n---\n\n## 梗概\n\n甲。\n');
  });

  test('非空数组的 title、有标题的章里的 title: [] 仍算对不上', () => {
    const r = scan('plot', '---\ntitle: [入宗]\n---\n\n## 梗概\n', { no: 30, name: '' });
    assert.deepEqual(r.differ, [{ where: 'title', value: '[入宗]' }]);
    assert.equal(r.stripped, undefined);
    const titled = scan('plot', '---\ntitle: []\n---\n\n## 梗概\n', { no: 12, name: '入宗' });
    assert.deepEqual(titled.differ, [{ where: 'title', value: '[]' }]);
  });

  test('no: [] 算对不上（章号不能是空的）', () => {
    const r = scan('plot', '---\nno: []\n---\n\n## 梗概\n', { no: 30, name: '' });
    assert.deepEqual(r.differ, [{ where: 'no', value: '[]' }]);
  });
});

describe('叙事线', () => {
  test('只看 # 线名（线文件不记 name 字段）', () => {
    const text = '---\nkind: 主线\n---\n\n# 玉佩的来历\n\n## 意图\n\n查清玉佩。\n';
    assert.equal(scan('thread', text, { name: '玉佩的来历' }).stripped, '---\nkind: 主线\n---\n\n## 意图\n\n查清玉佩。\n');
  });

  test('从前机器建线时名字里的冒号被文件名清洗掉、标题行留着原样：算对不上，不猜', () => {
    const r = scan('thread', '# 林昭: 复仇\n\n## 意图\n', { name: '林昭-复仇' });
    assert.deepEqual(r.differ, [{ where: '#', value: '林昭: 复仇' }]);
    assert.equal(r.stripped, undefined);
  });
});
