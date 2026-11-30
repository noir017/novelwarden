/**
 * 批注的格式与定位（`src/core/model/annotation.ts`）。读写走网关的那一半在 tests/integration/features/annotations.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 往返 | 渲染之后读回来一字不差：多行原文、前后文里的换行、说明里像结构的行（`##`、`>`、`- 前文：`） |
 * | 容错 | 手改坏了不抛：缺编号补、重复编号换、模式认不出当其它、状态认不出当待处理、中文别名都认 |
 * | 编号只增 | 删掉最后一条再加，不用回旧编号 |
 * | 轮到谁 | 作者回 → 待处理；agent 回 → 等你看 |
 * | 定位 | 原文还在（同样的字几处时按前后文挑）；原文改过、前后文夹得住；差标点空格；删掉了就找不到 |
 * | 选区 | 空选区批整行；首尾空白（全角缩进）不算；空行、太长给原因 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const A = loadModule('src/core/model/annotation.ts');

const NOW = new Date(2026, 10, 30, 14, 32);

function sample() {
  const doc = A.parseAnnotationDoc('');
  A.addAnnotation(doc, { mode: 'modify', quote: '他缓缓抬起头，\n眼中闪过一丝复杂。', before: '推门进来\n的时候，', after: '「你还是来了。」', note: '太套路。\n## 不是标题\n> 也不是原文\n- 前文：也不是前文' }, NOW);
  A.addAnnotation(doc, { mode: 'discuss', quote: '雨下了三天。', before: '', after: '', note: '' }, NOW);
  return doc;
}

describe('批注文件：往返', () => {
  test('渲染之后读回来一字不差', () => {
    const doc = sample();
    A.replyAnnotation(doc.items[0], 'Claude Code', '改成了一个动作。\n# 也不是标题', NOW);
    const text = A.renderAnnotationDoc('chapters/003-夜访.txt', doc);
    const back = A.parseAnnotationDoc(text);
    assert.equal(back.nextId, 3);
    assert.deepEqual(JSON.parse(JSON.stringify(back.items)), JSON.parse(JSON.stringify(doc.items)));
    assert.match(text, /^## a1 · 修改 · 等你看$/m);
    assert.match(text, /^- 前文：推门进来↵的时候，$/m);
    assert.match(text, /^### 回复 · Claude Code · 2026-11-30 14:32$/m);
  });
});

describe('批注文件：容错', () => {
  test('手写的：缺编号补、重复编号换、模式与状态认不出给缺省', () => {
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
      doc.items.map((i) => [i.id, i.mode, i.status]),
      [
        ['a8', 'delete', 'open'],
        ['a1', 'other', 'open'],
        ['a9', 'other', 'answered'],
        ['a7', 'other', 'open'],
      ]
    );
    assert.equal(doc.items[0].quote, '第一句');
    assert.equal(doc.items[1].note, '说明');
    assert.equal(doc.nextId, 10);
  });

  test('乱七八糟的输入不抛', () => {
    for (const raw of [undefined, null, '', '---\n', '---\nnextId: x\n---\n## \n###\n> ', '﻿## a2 · 修改']) {
      assert.doesNotThrow(() => A.parseAnnotationDoc(raw));
    }
  });

  test('模式：中文、英文、「其他」都认', () => {
    assert.equal(A.parseMode('删除'), 'delete');
    assert.equal(A.parseMode('ADD'), 'add');
    assert.equal(A.parseMode('其他'), 'other');
    assert.equal(A.parseMode('随便'), undefined);
  });
});

describe('批注：编号与轮到谁', () => {
  test('删掉最后一条再加，不用回旧编号', () => {
    const doc = sample();
    assert.ok(A.removeAnnotation(doc, 'A2'));
    const back = A.parseAnnotationDoc(A.renderAnnotationDoc('x.txt', doc));
    const item = A.addAnnotation(back, { mode: 'delete', quote: '一句', before: '', after: '' }, NOW);
    assert.equal(item.id, 'a3');
  });

  test('作者回 → 待处理；agent 回 → 等你看；空话不记', () => {
    const item = sample().items[0];
    A.replyAnnotation(item, 'agent', '改了', NOW);
    assert.equal(item.status, 'answered');
    A.replyAnnotation(item, '作者', '  ', NOW);
    assert.equal(item.status, 'open');
    assert.equal(item.replies.length, 1);
  });
});

describe('批注：定位', () => {
  const text = '甲说：好。\n他笑了。\n乙说：不。\n他笑了。\n丙走了。';

  test('原文还在：同样的字出现几处，按前后文挑', () => {
    const second = text.lastIndexOf('他笑了。');
    const anchor = { quote: '他笑了。', before: '乙说：不。\n', after: '\n丙走了。' };
    assert.deepEqual(A.locateAnnotation(text, anchor), { start: second, end: second + 4, state: 'exact' });
  });

  test('原文改过、前后文还在：中间那段就是它', () => {
    const anchor = { quote: '他缓缓抬起头。', before: '门开了。', after: '她没说话。' };
    const now = '门开了。他把茶碗往桌上一磕。她没说话。';
    const hit = A.locateAnnotation(now, anchor);
    assert.equal(hit.state, 'moved');
    assert.equal(now.slice(hit.start, hit.end), '他把茶碗往桌上一磕。');
  });

  test('差几个标点空格：归一之后找', () => {
    const hit = A.locateAnnotation('前文。他 缓缓抬起头 后文', { quote: '他缓缓抬起头，', before: 'x', after: 'y' });
    assert.equal(hit.state, 'fuzzy');
  });

  test('删掉了：找不到', () => {
    const anchor = { quote: '他缓缓抬起头。', before: '门开了。', after: '她没说话。' };
    assert.equal(A.locateAnnotation('门开了。她没说话。', anchor), undefined);
    assert.equal(A.locateAnnotation('全不相干', anchor), undefined);
  });

  test('第几段：空行不算', () => {
    const t = '第一段\n\n第二段\n第三段';
    assert.equal(A.paragraphAt(t, 0), 1);
    assert.equal(A.paragraphAt(t, t.indexOf('第三段') + 1), 3);
  });
});

describe('批注：选区 → 定位三样', () => {
  test('空选区批整行，全角缩进不算', () => {
    const t = '　　第一段。\n　　第二段，在这里。\n';
    const r = A.makeAnchor(t, t.indexOf('在这里'), t.indexOf('在这里'));
    assert.equal(r.ok, true);
    assert.equal(r.anchor.quote, '第二段，在这里。');
    assert.equal(r.anchor.before.endsWith('第一段。\n　　'), true);
  });

  test('空行、太长给原因', () => {
    assert.equal(A.makeAnchor('a\n\n b', 2, 2).ok, false);
    const long = '字'.repeat(A.ANNOTATION_QUOTE_MAX + 1);
    assert.match(A.makeAnchor(long, 0, long.length).reason, /太长/);
  });
});
