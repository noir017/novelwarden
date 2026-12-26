/**
 * 合并视图里手改的字在浏览器里留底（`view/mergeBackup.ts`、`view/prompt.ts`）：断线超过一分钟、刷新页面都找得回来，找回来的不碰
 * 原来的文件。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 刷新，那一问还在等 | 重推来的照底填回去：手改的、挑过的都在，能接着写入 |
 * | 刷新，那一问已经没了 | 重新打开，只能存成草稿；放弃就清掉，不回话 |
 * | 没刷新，连回来时那一问已经没了 | 字留在原处，按钮换成「存成草稿」 |
 * | 被后来的弹窗顶掉 | 答完那一个再打开 |
 * | 点过「写入」、没等到回执就刷新 | 原样再发一遍；收到回执才清 |
 * | 没能存下 | 重新打开，字还在 |
 * | 别的工程、没动过的、坏掉的 | 不留、不认 |
 * | 重开的页面（标签页标记换了） | 认得上一页留的；「放回编辑器」的放不回去了，存成草稿，还等着的那一问先放走 |
 * | 存不进浏览器 | 照样能改能写入，底下说一声别刷新 |
 * | 点「写入」那一刻存满了 | 写成了就清掉先前那一份，刷新不再弹出来；没写成重新打开的是最新那一版 |
 * | 「放回编辑器」的，在没发起它的窗口里点 | 放不到那边去，存成草稿 |
 * | 「放回编辑器」的，后端收到了、放回去那一条没到就断了 | 底不清，连回来存成草稿；放回去了才清 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file } = require('../../helpers/dom');

const CURRENT = '雨下了一整夜。\n\n她收进袖中。\n\n天亮了。\n\n他没有回头。';
const PROPOSED = '雨下了一整夜。\n\n她什么也没问。\n\n天亮了。\n\n他回头看了一眼。';
const MINE = '作者手改的一句。';
const URL_A = 'http://localhost/?project=%2Fbooks%2Fa';

describe('合并视图的底', { skip: JSDOM_SKIP }, () => {
  const page = (opts = {}) => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['pointerCapture', 'confirm'], url: URL_A, ...opts });
    const doc = ui.doc;
    return {
      ui,
      shown: () => !doc.getElementById('mergeModal').classList.contains('hidden'),
      results: () => [...doc.querySelectorAll('.merge-result')].map((a) => a.value),
      apply: () => doc.getElementById('mergeApply'),
      hint: () => doc.getElementById('mergeHint').textContent,
      click: (id) => ui.clickEl(doc.getElementById(id)),
      answers: () => ui.sent.filter((m) => m.type === 'promptResult').map((m) => [m.requestId, m.value === undefined ? undefined : JSON.parse(m.value)]),
      ask: (extra = {}) =>
        ui.post({ type: 'prompt', requestId: 'p1', kind: 'merge', title: '对比', message: 'chapters/002.md', current: CURRENT, proposed: PROPOSED, mergeable: true, ...extra }),
      sync: (requestId) => ui.post({ type: 'promptSync', requestId }),
      settle: (requestId, lost) => ui.post({ type: 'promptSettled', requestId, ...(lost ? { lost: true } : {}) }),
      /** 第一处手改，第二处保留原文。 */
      edit() {
        const area = doc.querySelector('.merge-result');
        area.value = MINE;
        area.dispatchEvent(new ui.window.Event('input'));
        ui.clickEl(doc.querySelectorAll('.merge-take-old')[1]);
      },
      hide: () => ui.window.dispatchEvent(new ui.window.Event('pagehide')),
      storage: () => ({ ...ui.window.localStorage }),
      kept: () => Object.keys(ui.window.localStorage).filter((k) => k.startsWith('novelforge.merge:')),
    };
  };
  /** 刷新：两份存储都在，页面从头来。`reopened`：关掉重开，只剩 localStorage。 */
  const refresh = (p, { reopened = false, url } = {}) => {
    p.hide();
    return page({ storage: p.storage(), ...(reopened ? {} : { session: { ...p.ui.window.sessionStorage } }), ...(url ? { url } : {}) });
  };
  const EDITED = [MINE, '他没有回头。'];
  const MERGED = `雨下了一整夜。\n\n${MINE}\n\n天亮了。\n\n他没有回头。\n`;

  test('刷新，那一问还在等：照底填回去，写入交回合并好的，收到回执才清', () => {
    const a = page();
    a.ask();
    a.edit();
    const b = refresh(a);
    b.ask();
    b.sync('p1');
    assert.deepEqual(b.results(), EDITED);
    assert.equal(b.ui.doc.getElementById('mergeProgress').textContent, '已处理 2 / 2 处');
    assert.equal(b.apply().textContent, '写入合并结果');
    b.click('mergeApply');
    assert.deepEqual(b.answers(), [['p1', { verdict: 'apply', merged: MERGED }]]);
    assert.equal(b.kept().length, 1, '还没回执就清了');
    b.settle('p1');
    assert.deepEqual(b.kept(), []);
    assert.equal(b.shown(), false);
  });

  test('刷新，那一问已经没了：重新打开，只能存成草稿，说清原来的文件没动', () => {
    const a = page();
    a.ask();
    a.edit();
    const b = refresh(a);
    assert.equal(b.shown(), false, '后端还没说在等哪一问');
    b.sync();
    assert.ok(b.shown());
    assert.deepEqual(b.results(), EDITED);
    assert.equal(b.apply().textContent, '存成草稿');
    assert.match(b.hint(), /原来的文件没有动/);
    b.click('mergeApply');
    assert.deepEqual(b.answers(), [['p1', { verdict: 'apply', merged: MERGED }]]);
    b.settle('p1');
    assert.deepEqual(b.kept(), []);
  });

  test('重新打开的点「放弃」：清掉、不回话，再刷新也不再出来', () => {
    const a = page();
    a.ask();
    a.edit();
    const b = refresh(a);
    b.sync();
    b.click('mergeDiscard');
    assert.deepEqual(b.answers(), []);
    const c = refresh(b);
    c.sync();
    assert.equal(c.shown(), false);
  });

  test('没刷新，连回来时那一问已经没了：字留在原处，换成「存成草稿」；还在等的不变', () => {
    const a = page();
    a.ask({ message: 'chapters/002.md　·　放回之后照常 Ctrl+S' });
    a.edit();
    a.sync('p1');
    assert.equal(a.apply().textContent, '写入合并结果');
    a.sync();
    assert.deepEqual(a.results(), EDITED);
    assert.equal(a.apply().textContent, '存成草稿');
    assert.equal(a.ui.doc.getElementById('mergePath').textContent, 'chapters/002.md', '放不回去了还说放回之后怎么办');
  });

  test('没动过的失效了：新版也能存成草稿', () => {
    const a = page();
    a.ask();
    a.sync();
    a.click('mergeApply');
    assert.deepEqual(a.answers(), [['p1', { verdict: 'apply', merged: PROPOSED }]]);
  });

  test('被后来的弹窗顶掉：答完那一个再打开', () => {
    const a = page();
    a.ask();
    a.edit();
    a.ui.post({ type: 'prompt', requestId: 'p2', kind: 'confirm', title: '开始', message: '开始？', actions: ['开始'] });
    assert.equal(a.shown(), false);
    a.click('providerModalClose');
    assert.ok(a.shown(), '顶掉之后手改的字没了');
    assert.deepEqual(a.results(), EDITED);
    assert.equal(a.apply().textContent, '存成草稿');
  });

  test('点过「写入」、没等到回执就刷新：原样再发一遍，不管那一问还在不在等', () => {
    for (const waiting of ['p1', undefined]) {
      const a = page();
      a.ask();
      a.edit();
      a.click('mergeApply');
      const b = refresh(a);
      if (waiting) b.ask();
      b.sync(waiting);
      assert.deepEqual(b.answers(), [['p1', { verdict: 'apply', merged: MERGED }]]);
      assert.equal(b.shown(), false);
      b.settle('p1');
      assert.deepEqual(b.kept(), []);
    }
  });

  test('没能存下：重新打开，字还在', () => {
    const a = page();
    a.ask();
    a.edit();
    a.sync();
    a.click('mergeApply');
    a.settle('p1', true);
    assert.ok(a.shown());
    assert.deepEqual(a.results(), EDITED);
  });

  test('没动过的不留；别的工程的不拿出来；坏掉的不认', () => {
    const a = page();
    a.ask();
    a.hide();
    assert.deepEqual(a.kept(), []);
    a.edit();
    a.ui.window.localStorage.setItem('novelforge.merge:p0:x@/books/a', '{坏的');
    const other = refresh(a, { url: 'http://localhost/?project=%2Fbooks%2Fb' });
    other.sync();
    assert.equal(other.shown(), false);
    const b = refresh(a);
    b.sync();
    assert.deepEqual(b.results(), EDITED);
  });

  test('改完又撤销：不留', () => {
    const a = page();
    a.ask();
    const area = a.ui.doc.querySelector('.merge-result');
    area.value = MINE;
    area.dispatchEvent(new a.ui.window.Event('input'));
    a.hide();
    assert.equal(a.kept().length, 1);
    a.ui.clickEl(a.ui.doc.querySelector('.merge-undo'));
    a.hide();
    assert.deepEqual(a.kept(), []);
  });

  test('关掉重开的页面：还在等的照填、写得进去；了结之后上一页留的也清掉', () => {
    const a = page();
    a.ask();
    a.edit();
    const b = refresh(a, { reopened: true });
    b.ask();
    b.sync('p1');
    assert.deepEqual(b.results(), EDITED);
    assert.equal(b.apply().textContent, '写入合并结果');
    b.click('mergeApply');
    b.settle('p1');
    assert.deepEqual(b.kept(), []);
  });

  test('关掉重开的页面，「放回编辑器」的：发起的那一页没了，存成草稿；还等着的那一问先放走', () => {
    const a = page();
    a.ask({ applyLabel: '放回编辑器' });
    a.edit();
    const b = refresh(a, { reopened: true });
    b.ask({ applyLabel: '放回编辑器' });
    b.sync('p1');
    assert.equal(b.apply().textContent, '存成草稿');
    b.click('mergeApply');
    assert.deepEqual(b.answers(), [
      ['p1', undefined],
      ['p1', { verdict: 'apply', merged: MERGED }],
    ]);
    b.settle('p1');
    assert.deepEqual(b.kept(), []);
    const c = refresh(a);
    c.ask({ applyLabel: '放回编辑器' });
    c.sync('p1');
    assert.equal(c.apply().textContent, '放回编辑器', '只是刷新的照旧放得回去');
  });

  /** 先存下一份底，之后浏览器就存满了，再改几个字、点「写入」。 */
  const fullAtApply = () => {
    const a = page();
    a.ask();
    a.edit();
    a.hide();
    assert.equal(a.kept().length, 1);
    a.ui.window.Storage.prototype.setItem = () => {
      throw new Error('满了');
    };
    const area = a.ui.doc.querySelector('.merge-result');
    area.value = `${MINE}又补了一句。`;
    area.dispatchEvent(new a.ui.window.Event('input'));
    a.click('mergeApply');
    return a;
  };

  test('点「写入」那一刻存满了：写成之后清掉先前那一份，刷新不再弹出旧的合并视图', () => {
    const a = fullAtApply();
    a.settle('p1');
    assert.deepEqual(a.kept(), []);
    const b = refresh(a);
    b.sync();
    assert.equal(b.shown(), false);
  });

  test('点「写入」那一刻存满了、又没写成：重新打开的是最新那一版，不是先前存下的', () => {
    const a = fullAtApply();
    a.settle('p1', true);
    assert.ok(a.shown());
    assert.deepEqual(a.results(), [`${MINE}又补了一句。`, '他没有回头。']);
  });

  test('点「写入」那一刻存满了、断线没送到：连回来照样重发', () => {
    const a = fullAtApply();
    const sent = a.answers();
    a.sync();
    assert.deepEqual(a.answers(), [...sent, ...sent]);
  });

  const OWNER = 'merge-thistab-1';
  const PUT_BACK = { applyLabel: '放回编辑器', owner: OWNER };
  const initiator = () => page({ session: { 'novelforge.tab': 'thistab' } });

  test('「放回编辑器」的在没发起它的窗口里打开：放回去那一条只有发起的那一页认，这里存成草稿', () => {
    const b = page();
    b.ask(PUT_BACK);
    assert.equal(b.apply().textContent, '存成草稿');
    b.edit();
    b.click('mergeApply');
    assert.deepEqual(b.answers(), [
      ['p1', undefined],
      [OWNER, { verdict: 'apply', merged: MERGED }],
    ]);
    b.settle(OWNER);
    assert.deepEqual(b.kept(), []);
  });

  test('「放回编辑器」的：后端收到了、放回去那一条没到就断了，底不清，连回来存成草稿', () => {
    const a = initiator();
    a.ask(PUT_BACK);
    assert.equal(a.apply().textContent, '放回编辑器');
    a.edit();
    a.click('mergeApply');
    a.settle('p1');
    assert.equal(a.kept().length, 1, '还没放回编辑区，底就清了');
    a.sync();
    assert.deepEqual(a.answers().at(-1), [OWNER, { verdict: 'apply', merged: MERGED }], '换成发起那次的号：原来那个号后端会当成重发的');
    a.settle(OWNER);
    assert.deepEqual(a.kept(), []);
    assert.equal(a.shown(), false);
  });

  test('「放回编辑器」的放回去了：底清掉，不再存草稿', () => {
    const a = initiator();
    a.ui.post({ type: 'editorOpen', file: file('chapters/002.md', PROPOSED, { kind: 'chapter', hash: 'h1' }) });
    a.ask(PUT_BACK);
    a.edit();
    a.click('mergeApply');
    a.settle('p1');
    a.ui.post({ type: 'editorReplace', requestId: OWNER, path: 'chapters/002.md', text: MERGED, base: { text: CURRENT, hash: 'h2' } });
    assert.equal(a.ui.doc.getElementById('edArea').value, MERGED);
    assert.deepEqual(a.kept(), []);
    a.sync();
    assert.equal(a.answers().length, 1);
  });

  test('存不进浏览器：照样能改能写入，底下说一声别刷新', () => {
    const a = page();
    a.ask();
    a.ui.window.Storage.prototype.setItem = () => {
      throw new Error('满了');
    };
    a.edit();
    a.hide();
    assert.match(a.hint(), /先别刷新/);
    a.click('mergeApply');
    assert.deepEqual(a.answers(), [['p1', { verdict: 'apply', merged: MERGED }]]);
  });
});
