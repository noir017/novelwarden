/**
 * 批注的格式、定位、跟着正文挪、给 agent 的带标记全文（`src/core/model/annotation.ts`、`textHunks.ts`）。读写走网关的那一半在
 * tests/integration/features/annotations.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 往返 | 渲染之后读回来一字不差：多行原文、位置、说明里像结构的行（`##`、`>`、`- 位置：`） |
 * | 旧格式 | 只有前文 / 后文的照样读、照旧法定位；写回时有位置就不再写前后文 |
 * | 容错 | 手改坏了不抛：缺编号补、重复编号换、模式认不出当其它、位置认不出当没有 |
 * | 更旧的写法 | 标题里的状态不认；旧回复按「谁：内容」并进说明；「讨论」当其它、说明前加「讨论：」；写回就是新格式 |
 * | 编号只增 | 删掉最后一条再加，不用回旧编号 |
 * | 定位 | 位置上就是原文；位置对不上按原文找离旧位置最近的；差标点空格；删光了只剩一个点 |
 * | 改动分段 | 行级对齐、行内取前后缀：改了第 2 段与第 30 段是两处，不是一大处；应用回去一字不差 |
 * | 跟着正文挪 | 前面插字平移；改了批的字并进来；整段删掉缩成点；「增加」把紧挨着补的字算进来；旧位置对不上按原文认 |
 * | 带标记全文 | 全文原样、标记带编号、重叠交错、在文件里的都标、找不到的列在末尾、太长只给附近、正文里有 `<a1>` 时换写法 |
 * | 去标记 | 只去掉文件里本来没有的 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const A = loadModule('src/core/model/annotation.ts');
const H = loadModule('src/core/model/textHunks.ts');

const NOW = new Date(2026, 10, 30, 14, 32);

function sample() {
  const doc = A.parseAnnotationDoc('');
  A.addAnnotation(doc, { mode: 'modify', quote: '他缓缓抬起头，\n眼中闪过一丝复杂。', start: 12, end: 28, note: '太套路。\n## 不是标题\n> 也不是原文\n- 位置：也不是位置' }, NOW);
  A.addAnnotation(doc, { mode: 'add', quote: '雨下了三天。', start: 40, end: 46, note: '' }, NOW);
  return doc;
}

describe('批注文件：往返', () => {
  test('渲染之后读回来一字不差', () => {
    const doc = sample();
    const text = A.renderAnnotationDoc('chapters/003-夜访.txt', doc);
    const back = A.parseAnnotationDoc(text);
    assert.equal(back.nextId, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(back.items)), JSON.parse(JSON.stringify(doc.items)));
    assert.match(text, /^## a1 · 修改$/m);
    assert.match(text, /^- 位置：12-28$/m);
    assert.doesNotMatch(text, /前文|后文/);
    assert.doesNotMatch(text, /待处理|等你看|### 回复/);
  });

  test('删光了只剩一个点：位置写一个数，读回来起止相同', () => {
    const doc = A.parseAnnotationDoc('');
    const item = A.addAnnotation(doc, { mode: 'delete', quote: '一句', start: 5, end: 7 }, NOW);
    A.setAnchor(item, { quote: '', start: 5, end: 5 });
    const text = A.renderAnnotationDoc('x.txt', doc);
    assert.match(text, /^- 位置：5$/m);
    const back = A.parseAnnotationDoc(text).items[0];
    assert.equal(back.quote, '');
    assert.equal(back.start, 5);
    assert.equal(back.end, 5);
  });
});

describe('批注文件：旧格式', () => {
  const OLD = ['---', 'nextId: 2', '---', '', '# 批注：x.txt', '', '## a1 · 修改 · 待处理', '> 他笑了。', '- 前文：乙说：不。↵', '- 后文：↵丙走了。', '- 时间：2026-11-30 14:32', '', '换个动作'].join('\n');

  test('前文 / 后文照样读，按前后文挑同样的字里那一处', () => {
    const item = A.parseAnnotationDoc(OLD).items[0];
    assert.equal(item.before, '乙说：不。\n');
    assert.equal(item.after, '\n丙走了。');
    assert.equal(item.start, undefined);
    const text = '甲说：好。\n他笑了。\n乙说：不。\n他笑了。\n丙走了。';
    const second = text.lastIndexOf('他笑了。');
    assert.deepEqual(A.locateAnnotation(text, item), { start: second, end: second + 4, state: 'exact' });
  });

  test('没有位置时前后文原样写回；有了位置就只写位置', () => {
    const doc = A.parseAnnotationDoc(OLD);
    assert.match(A.renderAnnotationDoc('x.txt', doc), /^- 前文：乙说：不。↵$/m);
    A.setAnchor(doc.items[0], { quote: '他笑了。', start: 15, end: 19 });
    const text = A.renderAnnotationDoc('x.txt', doc);
    assert.doesNotMatch(text, /前文|后文/);
    assert.match(text, /^- 位置：15-19$/m);
  });
});

describe('批注文件：容错', () => {
  test('手写的：缺编号补、重复编号换、模式认不出给缺省、状态不认', () => {
    const doc = A.parseAnnotationDoc(
      [
        '# 随手写的标题',
        '前面的话不算任何一条',
        '## 删除',
        '> 第一句',
        '## a1 · 奇怪的模式 · 奇怪的状态',
        '说明',
        '## a1 · 其他 · 已处理',
        '## a7',
      ].join('\n')
    );
    assert.deepEqual(
      doc.items.map((i) => [i.id, i.mode]),
      [
        ['a8', 'delete'],
        ['a1', 'other'],
        ['a9', 'other'],
        ['a7', 'other'],
      ]
    );
    assert.ok(doc.items.every((i) => !('status' in i) && !('replies' in i)));
    assert.equal(doc.items[0].quote, '第一句');
    assert.equal(doc.items[1].note, '说明');
    assert.equal(doc.nextId, 10);
  });

  test('位置手改坏了：当没有位置', () => {
    for (const bad of ['- 位置：abc', '- 位置：9-3', '- 位置：']) {
      const item = A.parseAnnotationDoc(`## a1 · 修改\n> 字\n${bad}`).items[0];
      assert.equal(A.hasPosition(item), false, bad);
    }
  });

  test('乱七八糟的输入不抛', () => {
    for (const raw of [undefined, null, '', '---\n', '---\nnextId: x\n---\n## \n###\n> ', '﻿## a2 · 修改', '## a1\n- 位置：99999999999999999999']) {
      assert.doesNotThrow(() => A.parseAnnotationDoc(raw));
    }
  });

  test('模式：中文、英文、「其他」都认', () => {
    assert.equal(A.parseMode('删除'), 'delete');
    assert.equal(A.parseMode('ADD'), 'add');
    assert.equal(A.parseMode('其他'), 'other');
    assert.equal(A.parseMode('讨论'), 'other');
    assert.equal(A.parseMode('随便'), undefined);
  });
});

describe('批注文件：更旧的写法（有状态与回复的）', () => {
  const OLDER = [
    '---',
    'nextId: 3',
    '---',
    '',
    '## a1 · 修改 · 等你看',
    '> 他笑了。',
    '- 位置：3-7',
    '',
    '太套路。',
    '',
    '### 回复 · Claude Code · 2026-11-30 14:40',
    '改成了一个动作。',
    '\\# 也不是标题',
    '',
    '### 回复 · 作者 · 2026-11-30 15:00',
    '还是太硬。',
    '',
    '## a2 · 讨论 · 待处理',
    '> 丙走了。',
    '- 位置：9-13',
    '',
    '为什么走？',
  ].join('\n');

  test('状态不认，旧回复并进说明，「讨论」当其它、说明前加「讨论：」', () => {
    const doc = A.parseAnnotationDoc(OLDER);
    assert.deepEqual(
      doc.items.map((i) => [i.id, i.mode, i.note]),
      [
        ['a1', 'modify', '太套路。\n\nClaude Code：改成了一个动作。\n# 也不是标题\n\n作者：还是太硬。'],
        ['a2', 'other', '讨论：为什么走？'],
      ]
    );
  });

  test('写回就是新格式，再读一遍不再变', () => {
    const once = A.renderAnnotationDoc('x.txt', A.parseAnnotationDoc(OLDER));
    assert.doesNotMatch(once, /### 回复|等你看|待处理|· 讨论/);
    assert.match(once, /^## a2 · 其它$/m);
    assert.equal(A.renderAnnotationDoc('x.txt', A.parseAnnotationDoc(once)), once);
  });

  test('没写说明的「讨论」只剩那两个字', () => {
    assert.equal(A.parseAnnotationDoc('## a1 · 讨论\n> 字').items[0].note, '讨论');
  });
});

describe('批注：编号', () => {
  test('删掉最后一条再加，不用回旧编号', () => {
    const doc = sample();
    assert.ok(A.removeAnnotation(doc, 'A2'));
    const back = A.parseAnnotationDoc(A.renderAnnotationDoc('x.txt', doc));
    const item = A.addAnnotation(back, { mode: 'delete', quote: '一句', start: 0, end: 2 }, NOW);
    assert.equal(item.id, 'a3');
  });
});

describe('批注：定位', () => {
  const text = '甲说：好。\n他笑了。\n乙说：不。\n他笑了。\n丙走了。';
  const second = text.lastIndexOf('他笑了。');

  test('位置上就是原文：就是它（同样的字出现几处也不搜）', () => {
    assert.deepEqual(A.locateAnnotation(text, { quote: '他笑了。', start: second, end: second + 4 }), {
      start: second,
      end: second + 4,
      state: 'exact',
    });
  });

  test('位置对不上（绕过网关改过）：按原文找离旧位置最近的一处', () => {
    const shifted = text.replace('甲说：好。', '甲说：好的。');
    const hit = A.locateAnnotation(shifted, { quote: '他笑了。', start: second, end: second + 4 });
    assert.equal(hit.state, 'moved');
    assert.equal(hit.start, second + 1);
  });

  test('旧格式、原文改过、前后文还在：中间那段就是它', () => {
    const anchor = { quote: '他缓缓抬起头。', before: '门开了。', after: '她没说话。' };
    const now = '门开了。他把茶碗往桌上一磕。她没说话。';
    const hit = A.locateAnnotation(now, anchor);
    assert.equal(hit.state, 'moved');
    assert.equal(now.slice(hit.start, hit.end), '他把茶碗往桌上一磕。');
  });

  test('差几个标点空格：归一之后找', () => {
    const hit = A.locateAnnotation('前文。他 缓缓抬起头 后文', { quote: '他缓缓抬起头，', start: 0, end: 7 });
    assert.equal(hit.state, 'fuzzy');
  });

  test('删掉了：找不到；删光了的那一点：有位置就是那一点', () => {
    assert.equal(A.locateAnnotation('门开了。她没说话。', { quote: '他缓缓抬起头。', start: 4, end: 11 }), undefined);
    assert.equal(A.locateAnnotation('全不相干', { quote: '他缓缓抬起头。' }), undefined);
    assert.deepEqual(A.locateAnnotation('门开了。她没说话。', { quote: '', start: 4, end: 4 }), { start: 4, end: 4, state: 'exact' });
    assert.equal(A.locateAnnotation('短', { quote: '', start: 9, end: 9 }), undefined);
    assert.equal(A.locateAnnotation('有字', { quote: '' }), undefined);
  });

  test('第几段：空行不算', () => {
    const t = '第一段\n\n第二段\n第三段';
    assert.equal(A.paragraphAt(t, 0), 1);
    assert.equal(A.paragraphAt(t, t.indexOf('第三段') + 1), 3);
  });
});

describe('批注：选区 → 原文与位置', () => {
  test('空选区批整行，全角缩进不算', () => {
    const t = '　　第一段。\n　　第二段，在这里。\n';
    const r = A.makeAnchor(t, t.indexOf('在这里'), t.indexOf('在这里'));
    assert.equal(r.ok, true);
    assert.equal(r.anchor.quote, '第二段，在这里。');
    assert.equal(t.slice(r.anchor.start, r.anchor.end), r.anchor.quote);
  });

  test('空行、太长给原因', () => {
    assert.equal(A.makeAnchor('a\n\n b', 2, 2).ok, false);
    const long = '字'.repeat(A.ANNOTATION_QUOTE_MAX + 1);
    assert.match(A.makeAnchor(long, 0, long.length).reason, /太长/);
  });
});

describe('改动分段（textHunks）', () => {
  const paras = Array.from({ length: 40 }, (_, i) => `第${i + 1}段的字。`);
  const a = paras.join('\n');

  test('改了第 2 段与第 30 段：两处，各自只是换掉的那几个字', () => {
    const changed = paras.map((p, i) => (i === 1 ? '第2段改过的字。' : i === 29 ? '第30段也改了。' : p)).join('\n');
    const hunks = H.diffHunks(a, changed);
    assert.equal(hunks.length, 2);
    assert.deepEqual(hunks.map((h) => [h.removed, h.inserted]), [
      ['', '改过'],
      ['的字', '也改了'],
    ]);
    assert.equal(H.applyHunks(a, hunks), changed);
  });

  test('删段、加段、整份一样、整份换掉：应用回去都一字不差', () => {
    const cases = [
      paras.filter((_, i) => i !== 5 && i !== 20).join('\n'),
      [...paras.slice(0, 10), '新加的一段。', ...paras.slice(10)].join('\n'),
      a,
      '完全不同的一份。\n第二行。',
      '',
    ];
    for (const b of cases) {
      assert.equal(H.applyHunks(a, H.diffHunks(a, b)), b);
    }
    assert.deepEqual(H.diffHunks(a, a), []);
  });
});

describe('批注跟着正文挪（followTextChange）', () => {
  const base = '甲说：好。\n摸出五枚旧金币，摊在掌心。\n乙说：不。\n丙走了。';
  const at = base.indexOf('金币');

  function one(mode, quote, start) {
    const doc = A.parseAnnotationDoc('');
    return A.addAnnotation(doc, { mode, quote, start, end: start + quote.length }, NOW);
  }

  test('前面插字：平移，原文不变', () => {
    const item = one('modify', '金币', at);
    const now = `开头加一句。${base}`;
    assert.equal(A.followTextChange([item], base, now), 1);
    assert.equal(now.slice(item.start, item.end), '金币');
    assert.equal(item.quote, '金币');
  });

  test('后面改字：不动，不算挪了', () => {
    const item = one('modify', '金币', at);
    assert.equal(A.followTextChange([item], base, base.replace('丙走了', '丙跑了')), 0);
    assert.equal(item.start, at);
  });

  test('改了批的字（agent 照「修改」改的）：批注圈住改后的字', () => {
    const item = one('modify', '金币', at);
    const now = base.replace('金币', '黄铜钱');
    A.followTextChange([item], base, now);
    assert.equal(item.quote, '黄铜钱');
    assert.equal(now.slice(item.start, item.end), '黄铜钱');
  });

  test('整段重写、比批的字大：批注撑开到换进来的那段', () => {
    const item = one('modify', '金币', at);
    const now = base.replace('摸出五枚旧金币，摊在掌心。', '她把一把黄铜钱倒在桌上。');
    A.followTextChange([item], base, now);
    assert.equal(item.quote, now.slice(item.start, item.end));
    assert.ok(item.quote.includes('黄铜钱'), item.quote);
  });

  test('整段删掉（「删除」）：缩成一个点，原文空', () => {
    const quote = '摸出五枚旧金币，摊在掌心。\n';
    const item = one('delete', quote, base.indexOf(quote));
    const now = base.replace(quote, '');
    A.followTextChange([item], base, now);
    assert.equal(item.quote, '');
    assert.equal(item.start, item.end);
    assert.equal(item.start, base.indexOf(quote));
  });

  test('「增加」：紧挨着后面补的字算进来；别的模式不算', () => {
    const quote = '摸出五枚旧金币，摊在掌心。';
    const now = base.replace(quote, `${quote}\n四枚完好，一枚缺了口。`);
    const add = one('add', quote, base.indexOf(quote));
    A.followTextChange([add], base, now);
    assert.equal(add.quote, `${quote}\n四枚完好，一枚缺了口。`);
    const modify = one('modify', quote, base.indexOf(quote));
    A.followTextChange([modify], base, now);
    assert.equal(modify.quote, quote);
  });

  test('改了好几处：每条各跟各的', () => {
    const a1 = one('modify', '甲说', 0);
    const a2 = one('modify', '丙走了', base.indexOf('丙走了'));
    const now = base.replace('甲说：好。', '甲先开了口：好吧。').replace('丙走了', '丙一声不吭地走了');
    A.followTextChange([a1, a2], base, now);
    assert.equal(now.slice(a1.start, a1.end), a1.quote);
    assert.equal(now.slice(a2.start, a2.end), a2.quote);
    assert.ok(a2.quote.includes('丙') && a2.quote.includes('走了'), a2.quote);
  });

  test('位置在旧字里对不上（按编辑区里没保存的字加的）、新字里对得上：不动', () => {
    const now = `新加的一句。${base}`;
    const item = one('modify', '新加的一句', 0);
    assert.equal(A.followTextChange([item], base, now), 0);
    assert.equal(item.start, 0);
  });

  test('旧格式：按前后文认出来、挪过去、换成位置', () => {
    const doc = A.parseAnnotationDoc('## a1 · 修改 · 待处理\n> 金币\n- 前文：五枚旧\n- 后文：，摊在');
    const item = doc.items[0];
    const now = `开头。${base}`;
    assert.equal(A.followTextChange(doc.items, base, now), 1);
    assert.equal(item.before, undefined);
    assert.equal(now.slice(item.start, item.end), '金币');
  });

  test('找不到的：不动', () => {
    const item = one('modify', '根本没有', 3);
    assert.equal(A.followTextChange([item], base, `${base}尾巴`), 0);
    assert.equal(item.quote, '根本没有');
  });
});

describe('给 agent 的带标记全文（renderAnnotatedView）', () => {
  const text = '甲说：好。\n摸出五枚旧金币，摊在掌心。\n乙说：不。\n丙走了。';

  function docOf(...specs) {
    const doc = A.parseAnnotationDoc('');
    for (const [mode, quote, note] of specs) {
      const start = text.indexOf(quote);
      A.addAnnotation(doc, { mode, quote, start: start < 0 ? 0 : start, end: start < 0 ? quote.length : start + quote.length, note }, NOW);
    }
    return doc;
  }

  test('全文原样，批注处插编号标记，说明与处理要求在末尾', () => {
    const doc = docOf(['add', '甲说：好。', '背景可以略微完善一点'], ['modify', '金币', '“金币”不要是真正的金币']);
    const view = A.renderAnnotatedView(text, doc.items, { path: 'chapters/001.txt', label: '第 1 章', how: ['改正文用 edit'] });
    assert.equal(view.open, 2);
    assert.equal(view.lost, 0);
    assert.match(view.text, /^# 批注：第 1 章（chapters\/001\.txt）$/m);
    assert.ok(view.text.includes('<a1>甲说：好。</a1>\n摸出五枚旧<a2>金币</a2>，摊在掌心。\n乙说：不。\n丙走了。'));
    const tail = view.text.slice(view.text.indexOf('===== 正文结束 ====='));
    assert.match(tail, /\[a1\] 增加 · 第 1 段\n作者：背景可以略微完善一点/);
    assert.match(tail, /\[a2\] 修改 · 第 2 段\n作者：“金币”不要是真正的金币/);
    assert.match(tail, /- 增加：在圈住的字后面补写/);
    assert.match(tail, /- 修改：/);
    assert.doesNotMatch(tail, /- 删除：/);
    assert.match(tail, /- 改正文用 edit$/m);
  });

  test('去掉标记就是原文：标记不改动正文的任何一个字', () => {
    const doc = docOf(['modify', '摸出五枚旧金币', ''], ['delete', '金币，摊在掌心', ''], ['add', '乙说', '']);
    const view = A.renderAnnotatedView(text, doc.items, { path: 'x.txt' });
    const body = view.text.split('===== 正文开始 =====\n')[1].split('\n===== 正文结束 =====')[0];
    assert.equal(A.stripAnnotationMarkers(body, text).text, text);
    // 交错：a1 先开，a2 在 a1 里面开、在 a1 收了之后才收。
    assert.ok(body.includes('<a1>摸出五枚旧<a2>金币</a1>，摊在掌心</a2>'), body);
  });

  test('在文件里的都标（旧的「等你看」也当还没处理）', () => {
    const doc = A.parseAnnotationDoc(`## a1 · 修改 · 等你看\n> 金币\n- 位置：${text.indexOf('金币')}-${text.indexOf('金币') + 2}\n\n改\n\n### 回复 · agent · 2026-11-30 14:40\n改好了`);
    const view = A.renderAnnotatedView(text, doc.items, { path: 'x.txt' });
    assert.equal(view.open, 1);
    assert.match(view.text, /<a1>金币<\/a1>/);
    assert.match(view.text, /作者：改\n\nagent：改好了/);
    assert.doesNotMatch(view.text, /之前的来回/);
  });

  test('找不到的不插，列在末尾、写明批注时圈的是什么', () => {
    const doc = docOf(['modify', '金币', '']);
    doc.items[0].quote = '早就不在的一句';
    const view = A.renderAnnotatedView(text, doc.items, { path: 'x.txt' });
    assert.equal(view.lost, 1);
    assert.doesNotMatch(view.text, /<a1>/);
    assert.match(view.text, /\[a1\] 修改 · 原文找不到了/);
    assert.match(view.text, /批注时圈的是：「早就不在的一句」/);
  });

  test('删光了的那一点：<aN></aN>', () => {
    const doc = docOf(['delete', '金币', '']);
    A.setAnchor(doc.items[0], { quote: '', start: text.indexOf('金币'), end: text.indexOf('金币') });
    const view = A.renderAnnotatedView(text, doc.items, { path: 'x.txt' });
    assert.ok(view.text.includes('摸出五枚旧<a1></a1>金币'));
    assert.match(view.text, /只剩一个点/);
  });

  test('正文里本来就有 <a1>：标记换成 <批注a1>', () => {
    const odd = `HTML 里写<a1>的那种。\n${text}`;
    const doc = A.parseAnnotationDoc('');
    const s = odd.indexOf('金币');
    A.addAnnotation(doc, { mode: 'modify', quote: '金币', start: s, end: s + 2 }, NOW);
    const view = A.renderAnnotatedView(odd, doc.items, { path: 'x.txt' });
    assert.ok(view.text.includes('<批注a1>金币</批注a1>'));
    assert.ok(view.text.includes('写<a1>的那种'));
  });

  test('太长：只给批注前后几行，略去的写明', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `第${i + 1}行，${'字'.repeat(30)}`);
    const long = lines.join('\n');
    const doc = A.parseAnnotationDoc('');
    const s = long.indexOf('第150行');
    A.addAnnotation(doc, { mode: 'modify', quote: '第150行', start: s, end: s + 5 }, NOW);
    const view = A.renderAnnotatedView(long, doc.items, { path: 'x.txt', maxChars: 2000 });
    assert.equal(view.windowed, true);
    assert.match(view.text, /只给了每条批注前后各 \d+ 行/);
    assert.match(view.text, /……略（第 1–\d+ 行，\d+ 字，与批注无关）……/);
    assert.ok(view.text.includes('<a1>第150行</a1>'));
    assert.ok(view.text.length < long.length);
  });

  test('文件读不到：说一声，批注列在末尾', () => {
    const doc = docOf(['modify', '金币', '换']);
    const view = A.renderAnnotatedView(undefined, doc.items, { path: 'x.txt' });
    assert.match(view.text, /读不到了/);
    assert.doesNotMatch(view.text, /正文开始/);
    assert.match(view.text, /\[a1\] 修改 · 原文找不到了/);
  });
});

describe('去掉照抄进来的标记（stripAnnotationMarkers）', () => {
  test('文件里本来没有的去掉，本来就有的留着', () => {
    const file = '正文里真有<a9>这个。';
    assert.deepEqual(A.stripAnnotationMarkers('<a1>金币</a1>与<a9>', file), { text: '金币与<a9>', removed: 2 });
    assert.deepEqual(A.stripAnnotationMarkers('<批注a2>字</批注a2>', ''), { text: '字', removed: 2 });
    assert.equal(A.hasAnnotationMarker('没有标记'), false);
    assert.equal(A.hasAnnotationMarker('有</a12>'), true);
  });
});

describe('批注：状态（待处理 / 已解决，GH-12）', () => {
  test('旧批注默认待处理；标为已解决与重新打开往返保留 id / quote / note', () => {
    const doc = sample();
    assert.equal(A.annotationStatus(doc.items[0]), 'open');
    assert.equal(A.isAnnotationOpen(doc.items[0]), true);

    const resolvedAt = new Date(2026, 11, 27, 10, 15);
    const first = doc.items[0];
    assert.equal(A.markAnnotationResolved(first, resolvedAt), true);
    assert.equal(A.markAnnotationResolved(first, resolvedAt), false, '已是已解决再调幂等');
    assert.equal(first.status, 'resolved');
    assert.equal(first.resolvedTime, '2026-12-27 10:15');
    assert.equal(A.isAnnotationResolved(first), true);

    const md = A.renderAnnotationDoc('x.txt', doc);
    assert.match(md, /^## a1 · 修改 · 已解决$/m);
    assert.match(md, /^- 解决时间：2026-12-27 10:15$/m);
    assert.match(md, /^## a2 · 增加$/m);

    const back = A.parseAnnotationDoc(md);
    assert.equal(back.items[0].id, 'a1');
    assert.equal(back.items[0].quote, first.quote);
    assert.equal(back.items[0].note, first.note);
    assert.equal(back.items[0].status, 'resolved');
    assert.equal(back.items[0].resolvedTime, '2026-12-27 10:15');
    assert.equal(A.annotationStatus(back.items[1]), 'open');

    const reopened = back.items[0];
    assert.equal(A.markAnnotationOpen(reopened), true);
    assert.equal(A.markAnnotationOpen(reopened), false, '已是待处理再调幂等');
    assert.equal(reopened.status, undefined);
    assert.equal(reopened.resolvedTime, undefined);
    assert.equal(reopened.quote, first.quote);
    assert.equal(reopened.note, first.note);
    const md2 = A.renderAnnotationDoc('x.txt', back);
    assert.match(md2, /^## a1 · 修改$/m);
    assert.doesNotMatch(md2, /已解决|解决时间/);
  });

  test('原文改动时保留原始 quote；已解决批注不被 renderAnnotatedView 交给 Agent', () => {
    const before = '甲。他缓缓抬起头。乙。';
    const after = '甲。他把茶碗往桌上一磕。乙。';
    const doc = A.parseAnnotationDoc('');
    const s = before.indexOf('他缓缓抬起头。');
    A.addAnnotation(doc, { mode: 'modify', quote: '他缓缓抬起头。', start: s, end: s + 7, note: '改动作' }, NOW);
    A.addAnnotation(doc, { mode: 'delete', quote: '乙。', start: before.indexOf('乙。'), end: before.length }, NOW);
    A.markAnnotationResolved(doc.items[0], NOW);

    A.followTextChange(doc.items, before, after);
    assert.equal(doc.items[0].quote, '他缓缓抬起头。', '已解决批注的原始 quote 保持不变');
    assert.equal(A.locateAnnotation(after, doc.items[0]), undefined);

    const view = A.renderAnnotatedView(after, doc.items, { path: 'x.txt' });
    assert.doesNotMatch(view.text, /<a1>|\[a1\]/);
    assert.match(view.text, /<a2>乙。<\/a2>/);
    assert.equal(view.lost, 0);
  });
});
