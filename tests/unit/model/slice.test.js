/**
 * 角色卡与设定条目按章切片（model/slice.ts，设计稿 docs/design/specs/2026-12-16-chapter-sliced-cards-design.md）。纯函数。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 变化行：全角半角、中文数字、括号变体、行尾〔替换〕、不写节名都认；不是「第 K 章」开头的、冒号后没字的不认（另列，不抛） | 作者手写、机器写都顺手；第 1 条 |
 * | 写第 N 章只带 K < N 的变化；追加接在那一节末尾注「第 K 章起」，〔替换〕换整节，人物关系按「与谁」逐条换，多次替换取最新 | 补写旧章不剧透 |
 * | 没写节名、节名认不出的进「其他变化」，不丢字 | 第 2 条 |
 * | 暗设：有列表记号按行、没有按段；条首〈伏笔名〉挂伏笔；伏笔在 N 之前实际收过才当明面，计划收、「弃」都不算 | 揭开之后读者知道的事 agent 也要知道 |
 * | 底稿里写着第 M 章（M ≥ N）的行不带、计数；baseThrough ≥ N 时提醒 | 手写卡没有水位也会写后文的事 |
 * | 讨论（plan）不切：底稿原样、变化原样列、暗设逐条标揭开没有 | 规划要看全量 |
 * | 整理任务交回的变化行：已有的一字不改，原样重抄的不重复，新的章号落不进这一批就记成批末 | 宁晚勿早；第 3 条 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

let S;
before(() => {
  S = loadModule('src/core/model/slice.ts');
});

const prose = (no, reveals = new Map()) => ({ mode: 'prose', no, reveals });
const doc = (over = {}) => ({
  base: [
    { key: '身份', text: '青云宗外门弟子。' },
    { key: '外貌', text: '背一只旧藤箱。' },
    { key: '人物关系', text: '- 与沈氏：客栈初遇，彼此试探\n- 与李叔：素不相识' },
  ],
  changes: '',
  hidden: '',
  ...over,
});
const sec = (slice, key) => slice.base.find((s) => s.key === key)?.text;

describe('变化行的读法', () => {
  test('标准写法与各种变体', () => {
    assert.deepEqual(S.parseChangeLine('- 第 12 章 · 外貌：左臂留下一道刀疤'), { chapter: 12, section: '外貌', replace: false, text: '左臂留下一道刀疤' });
    assert.deepEqual(S.parseChangeLine('第四十章 身份〔替换〕：青云宗宗主'), { chapter: 40, section: '身份', replace: true, text: '青云宗宗主' });
    assert.deepEqual(S.parseChangeLine('* 第１２章起｜外貌【替换】: 断了左臂'), { chapter: 12, section: '外貌', replace: true, text: '断了左臂' });
    assert.deepEqual(S.parseChangeLine('- 第 3 章：与年轻守卫：夜里交手'), { chapter: 3, section: '', replace: false, text: '与年轻守卫：夜里交手' });
    assert.deepEqual(S.parseChangeLine('- 第 40 章 · 身份：青云宗宗主（替换）'), { chapter: 40, section: '身份', replace: true, text: '青云宗宗主' });
    assert.deepEqual(S.parseChangeLine('- 第 5 章 · 左臂受伤'), { chapter: 5, section: '', replace: false, text: '左臂受伤' });
  });

  test('认不出的不认，不抛', () => {
    for (const raw of ['后来当了宗主', '第 章：x', '第 0 章 · 身份：x', '- 第 3 章 · 身份：', '', undefined]) {
      assert.equal(S.parseChangeLine(raw), undefined, String(raw));
    }
  });

  test('一节里认不出的另列行号；空行、占位、「（无）」两边都不算', () => {
    const r = S.parseChanges('- 第 3 章 · 外貌：刀疤\n\n（无）\n（待补充）\n- 后来当了宗主\n- 第 9 章：入宗');
    assert.deepEqual(r.changes.map((c) => c.chapter), [3, 9]);
    assert.deepEqual(r.issues, [{ line: 5, text: '- 后来当了宗主' }]);
  });

  test('写回去的样子能原样读回', () => {
    for (const c of [{ chapter: 40, section: '身份', replace: true, text: '宗主' }, { chapter: 3, section: '', replace: false, text: '入宗' }]) {
      assert.deepEqual(S.parseChangeLine(S.renderChangeLine(c)), c);
    }
  });
});

describe('按章应用变化（正文阶段）', () => {
  const changes = [
    '- 第 12 章 · 外貌：左臂留下一道刀疤',
    '- 第 40 章 · 身份〔替换〕：青云宗宗主',
    '- 第 41 章 · 人物关系〔替换〕：与沈氏：结为夫妻',
    '- 第 41 章 · 人物关系：与沈青：师徒',
    '- 第 50 章 · 身份〔替换〕：魔尊',
    '- 第 20 章 · 心事：总想起那场火',
    '- 第 20 章：学会了游水',
  ].join('\n');

  test('K < N 才带；追加注「第 K 章起」，没带的计数', () => {
    const s = S.sliceDoc(doc({ changes }), prose(13));
    assert.equal(sec(s, '外貌'), '背一只旧藤箱。\n（第 12 章起）左臂留下一道刀疤');
    assert.equal(sec(s, '身份'), '青云宗外门弟子。');
    assert.equal(s.later, 6);
    assert.deepEqual(s.others, []);
  });

  test('写第 K 章本身不带（那是这一章要发生的事）', () => {
    const s = S.sliceDoc(doc({ changes }), prose(12));
    assert.equal(sec(s, '外貌'), '背一只旧藤箱。');
  });

  test('〔替换〕换整节，多次替换取最新；人物关系按人换，没有的人追加成一条', () => {
    const s = S.sliceDoc(doc({ changes }), prose(60));
    assert.equal(sec(s, '身份'), '（第 50 章起）魔尊');
    assert.equal(sec(s, '人物关系'), '- （第 41 章起）与沈氏：结为夫妻\n- 与李叔：素不相识\n- （第 41 章起）与沈青：师徒');
    assert.equal(s.later, 0);
  });

  test('没写节名、节名认不出的进「其他变化」，原话不丢', () => {
    const s = S.sliceDoc(doc({ changes }), prose(21));
    assert.deepEqual(s.others, ['（第 20 章起）心事：总想起那场火', '（第 20 章起）学会了游水']);
  });

  test('没有焦点章（N 不是有限数）：变化全带', () => {
    const s = S.sliceDoc(doc({ changes }), prose(Infinity));
    assert.equal(sec(s, '身份'), '（第 50 章起）魔尊');
    assert.equal(s.later, 0);
  });

  test('认不出的变化行不带，计数', () => {
    assert.equal(S.sliceDoc(doc({ changes: '- 后来当了宗主' }), prose(9)).issues, 1);
  });
});

describe('底稿里写着后文章号的行', () => {
  const base = [{ key: '人物关系', text: '- 与年轻守卫：第三章夜里被其潜入房间\n- 与沈氏：客栈初遇（第 2 章）' }];

  test('M ≥ N 的整行不带、计数；更早的照带', () => {
    const s = S.sliceDoc({ base, changes: '', hidden: '' }, prose(3));
    assert.equal(sec(s, '人物关系'), '- 与沈氏：客栈初遇（第 2 章）');
    assert.equal(s.refLines, 1);
    assert.equal(S.sliceDoc({ base, changes: '', hidden: '' }, prose(4)).refLines, 0);
  });

  test('baseThrough ≥ N 时暂扣底稿并标待查，晚于它的正常放出', () => {
    const withheld = S.sliceDoc(doc({ baseThrough: 8 }), prose(8));
    assert.equal(withheld.baseThrough, 8);
    assert.equal(sec(withheld, '身份'), '');
    assert.equal(sec(withheld, '外貌'), '');
    const after = S.sliceDoc(doc({ baseThrough: 8 }), prose(9));
    assert.equal(after.baseThrough, undefined);
    assert.equal(sec(after, '身份'), '青云宗外门弟子。');
    assert.match(S.describeBaseThrough(S.sliceDoc(doc({ baseThrough: 8 }), prose(7)), 7), /待查：底稿含到第 8 章.*第 7 章之前.*暂不放出底稿/);
    // 讨论/全量视角（plan）不受 baseThrough 扣留影响。
    const plan = S.sliceDoc(doc({ baseThrough: 8 }), { mode: 'plan', no: 7, reveals: new Map() });
    assert.equal(plan.baseThrough, undefined);
    assert.equal(sec(plan, '身份'), '青云宗外门弟子。');
  });

  test('baseThrough ≥ N 暂扣底稿时，第 N 章之前的变化与已揭开暗设仍照常应用', () => {
    const reveals = S.revealIndexOf([{ chapter: 3, planned: false, type: '收', foreshadowing: '旧印' }]);
    const s = S.sliceDoc(
      doc({
        baseThrough: 10,
        changes: '- 第 2 章 · 外貌：左臂留疤\n- 第 9 章 · 身份：蓝封副钥持有人',
        hidden: '- 〈旧印〉早期已揭开的真相\n- 未揭开的蓝封副钥秘密',
      }),
      prose(5, reveals)
    );
    assert.equal(s.baseThrough, 10);
    assert.equal(sec(s, '身份'), '');
    assert.equal(sec(s, '外貌'), '（第 2 章起）左臂留疤');
    assert.equal(s.later, 1);
    assert.equal(s.revealed.length, 1);
    assert.equal(s.hidden.length, 1);
    const body = S.renderSliceBody(s);
    assert.ok(body.includes('左臂留疤') && body.includes('早期已揭开的真相'), body);
    assert.ok(!body.includes('青云宗外门弟子') && !body.includes('蓝封副钥'), body);
  });

  test('sanitizeSliceHead：baseThrough ≥ N 时正文期剥离 brief / aliases / keywords，讨论照旧', () => {
    const head = '---\nname: 林昭\naliases:\n  - 蓝封副钥\nkeywords: [蓝封副钥]\nbrief: 持有蓝封副钥的人\nbaseThrough: 8\n---';
    const withheld = S.sliceDoc(doc({ baseThrough: 8 }), prose(5));
    const safe = S.sanitizeSliceHead(head, withheld, 5);
    assert.ok(safe.includes('name: 林昭') && safe.includes('baseThrough: 8'), safe);
    assert.ok(!safe.includes('蓝封副钥'), safe);
    const plan = S.sliceDoc(doc({ baseThrough: 8 }), { mode: 'plan', no: 5, reveals: new Map() });
    assert.equal(S.sanitizeSliceHead(head, plan, 5), head);
  });

  test('isLoreVisibleAt：开篇基础设定与前文出场保留，纯后文条目排除', () => {
    const opening = { brief: '开篇基础设定' };
    const openSlice = S.sliceDoc(S.bodyDoc('城门规矩。'), prose(3));
    assert.equal(S.isLoreVisibleAt(opening, openSlice, 3, [], false), true);

    const futureEntry = { brief: '蓝封副钥摘要', baseThrough: 12 };
    const futureSlice = S.sliceDoc(S.bodyDoc('蓝封副钥说明。', 12), prose(3));
    assert.equal(S.isLoreVisibleAt(futureEntry, futureSlice, 3, [], false), false);
    assert.equal(S.isLoreVisibleAt(futureEntry, futureSlice, 3, [2], false), true);
    assert.equal(S.isLoreVisibleAt(futureEntry, futureSlice, 3, [], true), true);

    const futureChangesOnly = { brief: '' };
    const futureChangesSlice = S.sliceDoc(S.bodyDoc('## 变化\n\n- 第 10 章：蓝封副钥现世'), prose(3));
    assert.equal(S.isLoreVisibleAt(futureChangesOnly, futureChangesSlice, 3, [], false), false);
    const afterChangeSlice = S.sliceDoc(S.bodyDoc('## 变化\n\n- 第 10 章：蓝封副钥现世'), prose(11));
    assert.equal(S.isLoreVisibleAt(futureChangesOnly, afterChangeSlice, 11, [], false), true);
  });
});

describe('暗设：挂伏笔、收过才揭开', () => {
  const hidden = '- 〈名册上的人〉他自己就是那份烧毁的名册上的人\n  回青崖是要查清谁放的火\n- 他母亲还活着';
  const events = [
    { chapter: 30, planned: false, type: '收', foreshadowing: '名册上的人' },
    { chapter: 25, planned: true, type: '收', foreshadowing: '名册上的人' },
    { chapter: 10, planned: false, type: '弃', foreshadowing: '母亲' },
  ];

  test('列表按行分，续行归上一条；没有列表记号按段；「无」不算', () => {
    assert.deepEqual(S.parseHiddenItems(hidden), [
      { text: '他自己就是那份烧毁的名册上的人\n回青崖是要查清谁放的火', foreshadowing: '名册上的人' },
      { text: '他母亲还活着' },
    ]);
    // 书名号不是挂伏笔：那常是真相里写到的书名。
    assert.deepEqual(S.parseHiddenItems('第一段。\n\n《天书》其实是伪造的。\n\n<玉佩>是沈家旧物。'), [
      { text: '第一段。' },
      { text: '《天书》其实是伪造的。' },
      { text: '是沈家旧物。', foreshadowing: '玉佩' },
    ]);
    assert.deepEqual(S.parseHiddenItems('无'), []);
    assert.deepEqual(S.parseHiddenItems(undefined), []);
  });

  test('揭开表只认实际的「收」：计划收、「弃」不算', () => {
    const idx = S.revealIndexOf(events);
    assert.equal(S.revealedBefore(idx, '名册上的人', 31), 30);
    assert.equal(S.revealedBefore(idx, '名册上的人', 30), undefined);
    assert.equal(S.revealedBefore(idx, '母亲', Infinity), undefined);
  });

  test('正文阶段：收章之后当明面带，之前与没挂的都剥', () => {
    const reveals = S.revealIndexOf(events);
    const after = S.sliceDoc(doc({ hidden }), prose(31, reveals));
    assert.equal(after.revealed.length, 1);
    assert.equal(after.revealed[0].chapter, 30);
    assert.equal(after.hidden.length, 1);
    assert.match(S.renderSliceBody(after), /## 已揭开的暗设\n\n- 第 30 章揭开：他自己就是那份烧毁的名册上的人 回青崖是要查清谁放的火$/);
    const before = S.sliceDoc(doc({ hidden }), prose(30, reveals));
    assert.equal(before.revealed.length, 0);
    assert.ok(!S.renderSliceBody(before).includes('名册上的人'));
  });

  test('讨论（plan）不切：变化原样列，暗设逐条标揭开没有', () => {
    const s = S.sliceDoc(doc({ hidden, changes: '- 第 40 章 · 身份〔替换〕：宗主' }), { mode: 'plan', no: 5, reveals: S.revealIndexOf(events) });
    assert.equal(sec(s, '身份'), '青云宗外门弟子。');
    assert.deepEqual(s.others, ['第 40 章 · 身份〔替换〕：宗主']);
    const body = S.renderSliceBody(s, { hiddenTitle: '暗设（读者还不知道）' });
    assert.match(body, /## 变化\n\n- 第 40 章 · 身份〔替换〕：宗主/);
    assert.match(body, /- 他自己就是那份烧毁的名册上的人 回青崖是要查清谁放的火（第 30 章已揭开，伏笔〈名册上的人〉）/);
    assert.match(body, /- 他母亲还活着（未揭开）/);
  });
});

describe('两种文件 → SliceDoc', () => {
  test('设定条目：第一个 ## 之前那段、各节、变化、暗设（「暗设（未揭示）」也认）分开', () => {
    const d = S.bodyDoc('偏僻小镇。\n\n## 规则与边界\n\n镇口设卡。\n\n## 变化\n\n- 第 9 章：封镇\n\n## 暗设（未揭示）\n\n镇长是幕后人。', 4);
    assert.deepEqual(d.base, [
      { key: '', text: '偏僻小镇。' },
      { key: '规则与边界', text: '镇口设卡。' },
    ]);
    assert.equal(d.changes, '- 第 9 章：封镇');
    assert.equal(d.hidden, '镇长是幕后人。');
    assert.equal(d.baseThrough, 4);
  });

  test('@ 引用的整份文件：frontmatter 原样，baseThrough 从里面读', () => {
    const { head, doc: d } = S.rawFileDoc('---\nname: 林昭\nbaseThrough: 6\n---\n\n# 林昭\n\n## 身份\n\n外来者。');
    assert.equal(head, '---\nname: 林昭\nbaseThrough: 6\n---');
    assert.equal(d.baseThrough, 6);
    assert.deepEqual(d.base.map((s) => s.key), ['', '身份']);
  });
});

describe('整理任务交回的变化行（mergeChanges）', () => {
  const current = '- 第 3 章 · 外貌：刀疤';

  test('已有的一字不改，新的接在后面，原样重抄的不重复', () => {
    const r = S.mergeChanges(current, '- 第 3 章 · 外貌：刀疤\n- 第 7 章 · 身份：入宗', { chapters: [6, 7] });
    assert.equal(r.text, '- 第 3 章 · 外貌：刀疤\n- 第 7 章 · 身份：入宗');
    assert.equal(r.added.length, 1);
  });

  test('章号落不进这一批就记成批末（宁晚勿早）', () => {
    const r = S.mergeChanges('', '- 第 99 章 · 身份：入宗\n- 第 4 章 · 外貌：断臂\n- 第 6 章 · 性格：变狠了', { chapters: [6, 7] });
    assert.equal(r.text, '- 第 7 章 · 身份：入宗\n- 第 7 章 · 外貌：断臂\n- 第 6 章 · 性格：变狠了');
    assert.equal(S.mergeChanges('', '- 第 3 章：x', { chapters: [] }).text, '');
  });

  test('一行截到 80 字；「无」当没有', () => {
    const r = S.mergeChanges('（无）', `- 第 6 章 · 性格：${'很'.repeat(100)}`, { chapters: [6] });
    assert.equal([...S.parseChanges(r.text).changes[0].text].length, 80);
    assert.ok(!r.text.includes('（无）'));
  });
});

describe('章号', () => {
  test('一行里写到的章号：阿拉伯、全角、中文数字都认', () => {
    assert.deepEqual(S.chapterNosIn('第三章与第 12 章，还有第１５章'), [3, 12, 15]);
    assert.deepEqual(S.chapterNoRefs('甲\n第二章乙\n丙').map((r) => r.line), [2]);
  });
});
