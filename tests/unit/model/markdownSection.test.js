/**
 * 按小节改 Markdown：`replaceSection` / `removeSection`（定稿与补记设定在用），以及给 MCP 按小节读写准备的
 * `sectionSpan` / `spliceSection` / `appendToSection`。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | replaceSection / removeSection | 抽出公共的找小节逻辑之后口径一字未变：宽松认名、`##`/`###`、节尾截到同级或更高级标题、没有就追加文末、CRLF |
 * | sectionSpan | 行号是文件真实行号（0 基下标 + 1）、跳过 frontmatter、BOM 不挡第一行、同名两节报 dup、自定义匹配 |
 * | spliceSection | 只换这一节、其余字节不动；不存在时插在标准位置（后面最近的已有节之前 / 前面最近的已有节之后 / 前言之后 / 文末）；BOM 与 CRLF 原样 |
 * | replaceSectionText | 只换读得到的那一段（到下一个标题为止）：下级标题、后面的一级标题及其内容留着；同名几节并成一份；没有又没内容不加 |
 * | appendToSection | 空节、占位、「无」直接换掉；有内容接在节尾；不存在同 spliceSection |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let md;

before(() => {
  md = loadModule('src/core/model/markdown.ts');
});

const PLOT = [
  '---',
  'no: 3',
  'sourceHash: abc',
  '---',
  '',
  '# 第3章 夜访',
  '',
  '## 梗概',
  '',
  '林昭夜访周府。',
  '',
  '## 关键事件',
  '',
  '- 翻墙',
  '- 撞见周叔',
  '',
  '### 补记',
  '',
  '作者的小注。',
  '',
  '## 连续性事实',
  '',
  '- 左臂受伤',
  '',
].join('\n');

describe('replaceSection（口径不变）', () => {
  test('只换这一节，标题行与其余内容不动', () => {
    const out = md.replaceSection(PLOT, '梗概', '林昭改走后门。');
    assert.equal(out, PLOT.replace('林昭夜访周府。', '林昭改走后门。'));
  });

  test('小节名宽松认：空白与常见标点不算', () => {
    const out = md.replaceSection(PLOT, '关键 事件', '- 只翻墙');
    assert.ok(out.includes('## 关键事件\n\n- 只翻墙\n\n## 连续性事实'), out);
  });

  test('## 节把下面的 ### 子节一起换掉，截到下一个同级标题', () => {
    const out = md.replaceSection(PLOT, '关键事件', '- 只翻墙');
    assert.ok(!out.includes('作者的小注'), out);
    assert.ok(out.includes('- 只翻墙\n\n## 连续性事实'), out);
  });

  test('### 节截到下一个同级或更高级标题', () => {
    const out = md.replaceSection(PLOT, '补记', '改过的小注。');
    assert.ok(out.includes('### 补记\n\n改过的小注。\n\n## 连续性事实'), out);
  });

  test('最后一节：文末只留一个换行', () => {
    const out = md.replaceSection(PLOT, '连续性事实', '- 右臂受伤');
    assert.ok(out.endsWith('## 连续性事实\n\n- 右臂受伤\n'), JSON.stringify(out.slice(-40)));
  });

  test('空值写占位', () => {
    const out = md.replaceSection(PLOT, '梗概', '  ');
    assert.ok(out.includes('## 梗概\n\n（待补充）\n\n## 关键事件'), out);
  });

  test('没有这一节就追加在文末', () => {
    const out = md.replaceSection(PLOT, '设定', '- 黑雾');
    assert.ok(out.endsWith('- 左臂受伤\n\n## 设定\n\n- 黑雾\n'), JSON.stringify(out.slice(-40)));
  });

  test('CRLF 原样留着', () => {
    const crlf = PLOT.replace(/\n/g, '\r\n');
    const out = md.replaceSection(crlf, '梗概', '林昭改走后门。');
    assert.equal(out, crlf.replace('林昭夜访周府。', '林昭改走后门。'));
  });

  test('标题末尾的冒号不算名字', () => {
    const out = md.replaceSection('## 梗概：\n\n旧\n', '梗概', '新');
    assert.equal(out, '## 梗概：\n\n新\n');
  });
});

describe('removeSection（口径不变）', () => {
  test('删掉一节连同它前面的空行，其余不动', () => {
    const out = md.removeSection(PLOT, '梗概');
    assert.ok(out.includes('# 第3章 夜访\n\n## 关键事件'), out);
    assert.ok(!out.includes('林昭夜访周府'), out);
  });

  test('删最后一节，文末留一个换行', () => {
    const out = md.removeSection(PLOT, '连续性事实');
    assert.ok(out.endsWith('作者的小注。\n'), JSON.stringify(out.slice(-20)));
  });

  test('没有这一节原样返回', () => {
    assert.equal(md.removeSection(PLOT, '设定'), PLOT);
  });
});

/** 细纲的标准小节顺序（与 tools/novel/locator.ts 的 SECTIONS_OF.plot 同序；这里只测插入算法，抄一份就够）。 */
const ORDER = ['梗概', '出场人物', '时间地点', '关键事件', '看点', '状态变更', '连续性事实', '设定', '叙事线', '故事时间'];

describe('sectionSpan', () => {
  test('行号是 0 基下标，+1 就是文件真实行号（含 frontmatter）', () => {
    const span = md.sectionSpan(PLOT, '关键事件');
    const lines = PLOT.split('\n');
    assert.equal(lines[span.start], '## 关键事件');
    assert.equal(span.start + 1, 12);
    assert.equal(lines[span.end], '## 连续性事实', '节尾截到下一个同级标题，### 子节算在里面');
    assert.equal(span.level, 2);
    assert.equal(span.heading, '关键事件');
  });

  test('### 节截到下一个同级或更高级标题', () => {
    const span = md.sectionSpan(PLOT, '补记');
    assert.equal(span.level, 3);
    assert.equal(PLOT.split('\n')[span.end], '## 连续性事实');
  });

  test('最后一节的节尾是行数', () => {
    const span = md.sectionSpan(PLOT, '连续性事实');
    assert.equal(span.end, PLOT.split('\n').length);
  });

  test('没有这一节是 undefined', () => {
    assert.equal(md.sectionSpan(PLOT, '设定'), undefined);
  });

  test('同名的节出现两次是 dup，sectionSpans 两节都给', () => {
    const text = '## 梗概\n\n甲\n\n## 关键事件\n\n- 一\n\n## 梗 概\n\n乙\n';
    assert.equal(md.sectionSpan(text, '梗概'), 'dup');
    assert.deepEqual(md.sectionSpans(text, '梗概').map((s) => s.start), [0, 8]);
  });

  test('frontmatter 里的 `## x` 注释不是小节', () => {
    const text = '---\nno: 1\n## 梗概\n---\n\n## 梗概\n\n真的\n';
    assert.equal(md.sectionSpan(text, '梗概').start, 5);
  });

  test('文件开头的 BOM 不挡第一行的标题', () => {
    const span = md.sectionSpan('\uFEFF## 梗概\n\n甲\n', '梗概');
    assert.equal(span.start, 0);
  });

  test('CRLF 的行号与 LF 一致', () => {
    assert.deepEqual(md.sectionSpan(PLOT.replace(/\n/g, '\r\n'), '关键事件'), md.sectionSpan(PLOT, '关键事件'));
  });

  test('自定义匹配：按前缀认', () => {
    const text = '# 黑雾\n\n## 概要\n\n甲\n\n## 暗设（未揭示）\n\n乙\n';
    const prefix = (key, heading) => heading.startsWith(key);
    assert.equal(md.sectionSpan(text, '暗设'), undefined, '缺省精确匹配认不出');
    assert.equal(md.sectionSpan(text, '暗设', prefix).heading, '暗设（未揭示）');
  });

  test('normalizeSectionKey 与 pickSections 同一套归一', () => {
    assert.equal(md.normalizeSectionKey('语言 习惯：'), md.normalizeSectionKey('语言习惯'));
    assert.equal(md.normalizeSectionKey('TargetWords'), 'targetwords');
  });
});

describe('spliceSection', () => {
  test('已有的节：只换正文，其余字节不动', () => {
    const out = md.spliceSection(PLOT, '梗概', '林昭改走后门。', ORDER);
    assert.equal(out, PLOT.replace('林昭夜访周府。', '林昭改走后门。'));
  });

  test('空值写占位', () => {
    const out = md.spliceSection(PLOT, '梗概', '', ORDER);
    assert.ok(out.includes('## 梗概\n\n（待补充）\n\n## 关键事件'), out);
  });

  test('不存在：插在标准顺序里后面最近的已有节之前', () => {
    const out = md.spliceSection(PLOT, '时间地点', '夜，周府', ORDER);
    assert.ok(out.includes('林昭夜访周府。\n\n## 时间地点\n\n夜，周府\n\n## 关键事件'), out);
    assert.equal(out.replace('## 时间地点\n\n夜，周府\n\n', ''), PLOT, '其余字节不动');
  });

  test('不存在、后面一节都没有：接在前面最近一节的节尾', () => {
    const out = md.spliceSection(PLOT, '叙事线', '- 主线：推进', ORDER);
    assert.ok(out.endsWith('- 左臂受伤\n\n## 叙事线\n\n- 主线：推进\n'), JSON.stringify(out.slice(-50)));
  });

  test('插在中间：前面最近的节之后、作者自定义小节夹在中间也不乱', () => {
    const text = '# 第1章\n\n## 梗概\n\n甲\n\n## 作者备注\n\n随手记\n\n## 叙事线\n\n无\n';
    const out = md.spliceSection(text, '设定', '- 黑雾', ORDER);
    assert.equal(out, '# 第1章\n\n## 梗概\n\n甲\n\n## 作者备注\n\n随手记\n\n## 设定\n\n- 黑雾\n\n## 叙事线\n\n无\n');
  });

  test('标准顺序里一节都没有：插在前言之后、第一个小节之前，前言不被吞进新节', () => {
    const text = '---\nname: 林默\n---\n\n# 林默\n\n一段前言。\n\n## 作者备注\n\n随手记\n';
    const out = md.spliceSection(text, '身份', '青崖旧人', ['身份', '外貌']);
    assert.equal(out, '---\nname: 林默\n---\n\n# 林默\n\n一段前言。\n\n## 身份\n\n青崖旧人\n\n## 作者备注\n\n随手记\n');
  });

  test('一个小节都没有：接文末', () => {
    const text = '---\nname: 林默\n---\n\n# 林默\n\n一段前言。\n';
    const out = md.spliceSection(text, '身份', '青崖旧人', ['身份']);
    assert.equal(out, '---\nname: 林默\n---\n\n# 林默\n\n一段前言。\n\n## 身份\n\n青崖旧人\n');
  });

  test('空文件：直接写这一节', () => {
    assert.equal(md.spliceSection('', '梗概', '甲', ORDER), '## 梗概\n\n甲\n');
  });

  test('跟邻居用同一级标题', () => {
    const text = '# 第1章\n\n### 梗概\n\n甲\n\n### 关键事件\n\n- 一\n';
    const out = md.spliceSection(text, '出场人物', '林昭', ORDER);
    assert.ok(out.includes('### 梗概\n\n甲\n\n### 出场人物\n\n林昭\n\n### 关键事件'), out);
  });

  test('BOM 与 CRLF 原样留着', () => {
    const crlf = `\uFEFF${PLOT.replace(/\n/g, '\r\n')}`;
    const out = md.spliceSection(crlf, '时间地点', '夜', ORDER);
    assert.ok(out.startsWith('\uFEFF---\r\n'), JSON.stringify(out.slice(0, 10)));
    assert.ok(out.includes('\r\n## 时间地点\r\n\r\n夜\r\n\r\n## 关键事件\r\n'), JSON.stringify(out));
    assert.ok(!/[^\r]\n/.test(out), '没有混进裸 LF');
  });

  test('多行内容按文件的换行符写', () => {
    const out = md.spliceSection('## 梗概\r\n\r\n旧\r\n', '梗概', '甲\n乙', ORDER);
    assert.equal(out, '## 梗概\r\n\r\n甲\r\n乙\r\n');
  });

  test('同名两节：dup，不改', () => {
    const text = '## 梗概\n\n甲\n\n## 梗概\n\n乙\n';
    assert.equal(md.spliceSection(text, '梗概', '丙', ORDER), 'dup');
  });

  test('自定义匹配：前缀认出的节按原标题换正文', () => {
    const text = '# 黑雾\n\n## 概要\n\n甲\n\n## 暗设（未揭示）\n\n乙\n';
    const prefix = (key, heading) => (key === '暗设' ? heading.startsWith(key) : heading === key);
    const out = md.spliceSection(text, '暗设', '丙', ['概要', '规则与边界', '暗设'], prefix);
    assert.equal(out, '# 黑雾\n\n## 概要\n\n甲\n\n## 暗设（未揭示）\n\n丙\n');
  });
});

describe('replaceSectionText', () => {
  test('只换自己的正文：下级标题与它下面的留着（spliceSection 会连它们一起换掉）', () => {
    const out = md.replaceSectionText(PLOT, '关键事件', '- 逃走', ORDER);
    assert.equal(out, PLOT.replace('- 翻墙\n- 撞见周叔\n', '- 逃走\n'));
  });

  test('后面跟着一级标题：到它为止', () => {
    const out = md.replaceSectionText('## 梗概\n\n旧\n\n# 附录\n\n作者的\n', '梗概', '新', ORDER);
    assert.equal(out, '## 梗概\n\n新\n\n# 附录\n\n作者的\n');
  });

  test('同名两节：新的写进第一份，第二份去掉，夹在中间的别的节不动', () => {
    const out = md.replaceSectionText('## 梗概\n\n甲\n\n## 看点\n\n丁\n\n## 梗概\n\n乙\n', '梗概', '丙', ORDER);
    assert.equal(out, '## 梗概\n\n丙\n\n## 看点\n\n丁\n');
  });

  test('没有这一节：有内容插在标准位置，没内容不加占位', () => {
    assert.equal(md.replaceSectionText(PLOT, '时间地点', '夜，周府', ORDER), md.spliceSection(PLOT, '时间地点', '夜，周府', ORDER));
    assert.equal(md.replaceSectionText(PLOT, '时间地点', '', ORDER), PLOT);
  });

  test('BOM 与 CRLF 原样；清空写占位', () => {
    const out = md.replaceSectionText('\ufeff## 梗概\r\n\r\n旧\r\n\r\n### 注\r\n', '梗概', '', ORDER);
    assert.equal(out, '\ufeff## 梗概\r\n\r\n（待补充）\r\n\r\n### 注\r\n');
  });
});

describe('appendToSection', () => {
  test('有内容：接在自己正文最后一行有字的下面，下级标题与下一节不动', () => {
    const out = md.appendToSection(PLOT, '关键事件', '- 逃走', ORDER);
    assert.equal(out, PLOT.replace('- 撞见周叔\n', '- 撞见周叔\n- 逃走\n'));
  });

  test('自己的正文是空的、下面夹着下级标题：只换自己的正文，下级标题留着', () => {
    const text = '## 关键事件\n\n（待补充）\n\n### 补记\n\n小注\n';
    const out = md.appendToSection(text, '关键事件', '- 翻墙', ORDER);
    assert.equal(out, '## 关键事件\n\n- 翻墙\n\n### 补记\n\n小注\n');
  });

  test('接在最后一节末尾', () => {
    const out = md.appendToSection(PLOT, '连续性事实', '- 右臂也伤了', ORDER);
    assert.ok(out.endsWith('- 左臂受伤\n- 右臂也伤了\n'), JSON.stringify(out.slice(-30)));
  });

  for (const blank of ['（待补充）', '(待补充)', '无', '（无）', '']) {
    test(`这一节是「${blank || '空的'}」：直接换掉`, () => {
      const text = `## 梗概\n\n甲\n\n## 设定\n\n${blank}\n\n## 叙事线\n\n无\n`;
      const out = md.appendToSection(text, '设定', '- 黑雾', ORDER);
      assert.equal(out, '## 梗概\n\n甲\n\n## 设定\n\n- 黑雾\n\n## 叙事线\n\n无\n');
    });
  }

  test('没有这一节：按标准位置插', () => {
    const out = md.appendToSection(PLOT, '看点', '- 周叔现身', ORDER);
    assert.ok(out.includes('作者的小注。\n\n## 看点\n\n- 周叔现身\n\n## 连续性事实'), out);
  });

  test('追加空串原样返回', () => {
    assert.equal(md.appendToSection(PLOT, '关键事件', '  ', ORDER), PLOT);
  });

  test('同名两节：dup', () => {
    assert.equal(md.appendToSection('## 设定\n\n- a\n\n## 设定\n\n- b\n', '设定', '- c', ORDER), 'dup');
  });

  test('CRLF 原样留着', () => {
    const out = md.appendToSection(PLOT.replace(/\n/g, '\r\n'), '连续性事实', '- 右臂', ORDER);
    assert.ok(out.endsWith('- 左臂受伤\r\n- 右臂\r\n'), JSON.stringify(out.slice(-30)));
  });
});
