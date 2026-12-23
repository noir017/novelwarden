/**
 * 按小节、按字段写入要用的 markdown 小工具（MCP 写入强化，设计稿 6.1）：
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | `stripSectionHeading` 只去掉开头那一行同名标题，别的标题原样留着 | agent 照抄 read 的输出会把「## 状态变更」一起交来；别的标题要留给调用方判「一次只写一节」 |
 * | `frontmatterFieldSpan` 认块状数组的续行，不认 frontmatter 之外的同名行 | 改一个字段要整段换掉，正文里的 `name:` 不是字段 |
 * | `setFrontmatterField` 只动那一行：别的键的写法、注释、BOM、CRLF 原样 | 作者手排的 frontmatter 不该因为记一个水位就变样 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let md;
before(() => {
  md = loadModule('src/core/model/markdown.ts');
});

describe('stripSectionHeading', () => {
  test('开头的同名标题去掉，冒号、级别、前面的空行都认', () => {
    assert.equal(md.stripSectionHeading('## 状态变更\n\n- 林默：受伤', '状态变更'), '- 林默：受伤');
    assert.equal(md.stripSectionHeading('\n\n### 状态变更：\n- 林默：受伤\n', '状态变更'), '- 林默：受伤');
    assert.equal(md.stripSectionHeading('# 状态 变更\n- 林默：受伤', '状态变更'), '- 林默：受伤');
  });

  test('不是这一节的标题不动（交给调用方判「一次只写一节」）', () => {
    assert.equal(md.stripSectionHeading('## 关键事件\n- 打架', '状态变更'), '## 关键事件\n- 打架');
  });

  test('只看第一行：中间的同名标题不去掉', () => {
    assert.equal(md.stripSectionHeading('- 甲\n## 状态变更\n- 乙', '状态变更'), '- 甲\n## 状态变更\n- 乙');
  });

  test('匹配函数由调用方给（设定条目的暗设按前缀认）', () => {
    const prefix = (key, heading) => md.normalizeSectionKey(heading).startsWith(md.normalizeSectionKey(key));
    assert.equal(md.stripSectionHeading('## 暗设（未揭示）\n真相', '暗设', prefix), '真相');
  });

  test('没有标题、空串原样（去掉首尾空行）', () => {
    assert.equal(md.stripSectionHeading('\n林默受伤\n\n', '状态变更'), '林默受伤');
    assert.equal(md.stripSectionHeading('', '状态变更'), '');
  });
});

describe('frontmatterFieldSpan', () => {
  const TEXT = '---\nname: 林默\naliases:\n  - 阿默\n  - 小林\ntags: [主角]\n---\n\nname: 正文里的不算\n';

  test('一行的字段', () => {
    assert.deepEqual(md.frontmatterFieldSpan(TEXT, 'name'), { start: 1, end: 2 });
    assert.deepEqual(md.frontmatterFieldSpan(TEXT, 'tags'), { start: 5, end: 6 });
  });

  test('块状数组连同续行一起算', () => {
    assert.deepEqual(md.frontmatterFieldSpan(TEXT, 'aliases'), { start: 2, end: 5 });
  });

  test('没有这个键、没有 frontmatter 是 undefined；键名区分大小写', () => {
    assert.equal(md.frontmatterFieldSpan(TEXT, 'gender'), undefined);
    assert.equal(md.frontmatterFieldSpan(TEXT, 'Name'), undefined);
    assert.equal(md.frontmatterFieldSpan('# 林默\n\nname: x\n', 'name'), undefined);
  });
});

describe('setFrontmatterField', () => {
  test('已有的键只换那几行，别的键与注释原样', () => {
    const text = '---\n# 手写的注释\nname: "林默"\naliases:\n  - 阿默\ntags: [主角]\n---\n\n# 林默\n';
    const out = md.setFrontmatterField(text, 'aliases', ['阿默', '小林']);
    assert.equal(out, '---\n# 手写的注释\nname: "林默"\naliases: [阿默, 小林]\ntags: [主角]\n---\n\n# 林默\n');
  });

  test('没有这个键：加在收尾的 --- 之前', () => {
    assert.equal(md.setFrontmatterField('---\nname: 林默\n---\n正文\n', 'updatedThrough', 12), '---\nname: 林默\nupdatedThrough: 12\n---\n正文\n');
  });

  test('没有 frontmatter：补一段只有这一行的，与正文隔一个空行', () => {
    assert.equal(md.setFrontmatterField('# 林默\n\n## 身份\n', 'updatedThrough', 3), '---\nupdatedThrough: 3\n---\n\n# 林默\n\n## 身份\n');
  });

  test('undefined 删掉这个字段；本来没有就原样', () => {
    const text = '---\nname: 林默\ngender: 男\n---\n正文\n';
    assert.equal(md.setFrontmatterField(text, 'gender', undefined), '---\nname: 林默\n---\n正文\n');
    assert.equal(md.setFrontmatterField(text, 'tags', undefined), text);
    assert.equal(md.setFrontmatterField('正文\n', 'tags', undefined), '正文\n');
  });

  test('BOM 与 CRLF 原样留着', () => {
    const text = '\uFEFF---\r\nname: 林默\r\n---\r\n正文\r\n';
    assert.equal(md.setFrontmatterField(text, 'gender', '女'), '\uFEFF---\r\nname: 林默\r\ngender: 女\r\n---\r\n正文\r\n');
  });

  test('值的写法与 stringifyFrontmatter 一致（含特殊字符的加引号）', () => {
    const out = md.setFrontmatterField('---\nname: 林默\n---\n', 'brief', '北境: 苦寒之地');
    assert.ok(out.includes('brief: "北境: 苦寒之地"'), out);
    assert.equal(md.parseMarkdown(out).frontmatter.brief, '北境: 苦寒之地');
  });
});

// 2026-12-23：从前整段解析再重写，作者的注释与认不出的行直接没了，带引号的值每写一次多一层反斜杠。
describe('rewriteFrontmatter 只动给出的键', () => {
  const TEXT = '---\n# 作者的注释\ntargetWords: 3000\nmemo: "他说\\"走\\": 立刻"\n这一行认不出来\naliases:\n  - 阿默\nupstreamHash: a\n---\n\n正文\n';

  test('注释、认不出的行、别的键的写法一字不动，写几次都一样', () => {
    let text = TEXT;
    for (const v of ['b', 'c', 'd']) {
      text = md.rewriteFrontmatter(text, { upstreamHash: v });
      assert.equal(text, TEXT.replace('upstreamHash: a', `upstreamHash: ${v}`));
    }
  });

  test('带引号与反斜杠的值：读回来与写之前一样，反复读写不变长', () => {
    const value = '他说"走": C:\\new';
    let text = md.rewriteFrontmatter('---\na: 1\n---\n', { memo: value });
    for (let i = 0; i < 3; i++) {
      const read = md.parseMarkdown(text).frontmatter.memo;
      assert.equal(read, value);
      text = md.rewriteFrontmatter(text, { memo: read });
    }
  });

  test('同一个键写了两行：改完只剩一行，读到的是新值', () => {
    const out = md.rewriteFrontmatter('---\nsourceHash: 旧1\nno: 3\nsourceHash: 旧2\n---\n正文\n', { sourceHash: '新' });
    assert.equal(out, '---\nno: 3\nsourceHash: 新\n---\n正文\n');
  });

  test('正文里混着 CRLF 与 LF：正文一个字节不动', () => {
    const body = '第一行\r\n第二行\n第三行\r\n';
    assert.ok(md.rewriteFrontmatter(`---\na: 1\n---\n${body}`, { a: 2 }).endsWith(body));
  });
});
