/**
 * 名词高亮与悬停浮窗（独立版内置编辑器，`media/src/editor/nameMarks.ts`；认哪几段是名字的口径在
 * tests/unit/editor/namesCore.test.js，镜像层分块在 find.test.js，真浏览器里对得齐、量得准的核对见文件末尾说明）。
 *
 * jsdom 没有排版：图层只测 DOM（`<mark>` 的字与 class）；浮窗与 Ctrl+点击要「鼠标底下是哪个字」，这里给镜像层装一份
 * 假排版（一行一块、每块 20px 高，每个字 10px 宽），按格子坐标指字。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 名词图层 | 打开正文就要名词表；表到了角色 / 设定 / 未建条目三种 class；打出一个名字同一轮里标上；撤销跟着；角色卡里不标它自己；配置文件不画；与体检叠在同一段字上两层 class 都在 |
 * | 浮窗 | 停够 400ms 才弹：名字、类型、别名命中写「这里写的是」、一句话、底下那一行；没停够就移开不弹；移到别处、打字、换文件就收起；拖选区时不弹 |
 * | Ctrl+点击 | 角色名、设定名在这一块打开卡或条目（按下被拦下）；未建条目说一句；不按 Ctrl 照常放光标；按住 Ctrl 指着能打开的名字时手形 |
 * | 触屏 | 手指点名字当场弹浮窗（底下一颗「打开角色卡」，按下不夺焦点），补发的兼容鼠标事件不当悬停，点别的字收起；软键盘弹着（正在打字）时点名字不弹；手指长按正文走系统的选字菜单，鼠标右键名字菜单最前面「打开「林昭」的角色卡」（批注的「加批注…」排在它后面） |
 * | 「视图 → 名词高亮」 | 缺省开；关掉清图层、不弹浮窗、记进偏好且不冲掉别的；再开重画、删掉那一项；刷新之后照旧关着、也不去要名词表 |
 * | 只读正文（候选稿） | 直接打开候选稿就要名词表，表晚到也补上；字一个不差、不冲掉正选着的字；悬停、Ctrl+点击、右键、手指与正文同一套；跟着「名词高亮」开关；换版、表更新跟着重画 |
 * | 样式 | names 图层只碰底色与下划线（不占排版），与体检一样重且排在它前面；三套主题都给了三个颜色 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { fakeMirrorLayout, mount, JSDOM_SKIP, file, viewState } = require('../../helpers/dom');
const { ROOT } = require('../../helpers/load');

const SHIMS = ['pointerCapture', 'confirm', 'scrollIntoView', 'clipboard'];
const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const PREFS_KEY = 'novelforge.editor.prefs';
const CH = 'chapters/001-楔子.md';
const CARD = '.novelwarden/characters/林昭.md';
/** 等微任务跑完（图层在微任务里重算）。 */
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** 等一帧多（鼠标在下一帧量；jsdom 没有 rAF，退回 16ms 定时器）。 */
const frames = () => new Promise((resolve) => setTimeout(resolve, 60));
/** 停够了（400ms）再多一点。 */
const dwell = () => new Promise((resolve) => setTimeout(resolve, 520));

const NAMES = {
  initialized: true,
  names: [
    { name: '林昭', aliases: ['阿昭'], source: 'character', category: '', brief: '青云宗外门弟子。', path: CARD },
    { name: '林昭阳', aliases: [], source: 'character', category: '', brief: '', path: '.novelwarden/characters/林昭阳.md' },
    { name: '沈怀山', aliases: [], source: 'character', category: '', brief: '', path: '.novelwarden/characters/沈怀山.md' },
    { name: '青云宗', aliases: ['青云门'], source: 'lore', category: '门派', brief: '正道第一大宗', path: '.novelwarden/lore/门派/青云宗.md' },
    { name: '青崖镇', aliases: [], source: 'lore', category: '地点', brief: '', path: '.novelwarden/lore/地点/青崖镇.md' },
    { name: '黑水河', aliases: [], source: 'unfiled', category: '地点', brief: '河上起了雾' },
  ],
};

function harness(opts = {}) {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: SHIMS, url: URL, ...opts });
  const toasts = [];
  ui.window.__nfToast = (m) => toasts.push(m);
  ui.doc.execCommand = () => true;
  const area = () => ui.doc.getElementById('edArea');
  const h = {
    ui,
    toasts,
    area,
    open(p, text, kind = 'chapter') {
      ui.post({ type: 'editorOpen', file: file(p, text, kind ? { kind } : undefined) });
      const a = area();
      a.setSelectionRange(a.value.length, a.value.length);
    },
    /** 回最近那一次名词表请求。 */
    serve(index = NAMES, sig = 's1') {
      const req = ui.last('requestNameIndex');
      assert.ok(req, '应该发过 requestNameIndex');
      ui.post({ type: 'nameIndex', requestId: req.requestId, sig, ...(index ? { index } : {}) });
    },
    /** names 图层上画着的：[字, 来源]。 */
    marks: () =>
      [...ui.doc.querySelectorAll('#wbEditor .ed-mirror:not(.ed-mirror-probe) mark')]
        .map((m) => [m.textContent, [...m.classList].find((c) => c.startsWith('ed-hl-name-'))])
        .filter(([, cls]) => cls)
        .map(([t, cls]) => [t, cls.replace('ed-hl-name-', '')]),
    /** 在光标处打几个字（一下一个字）。 */
    type(text) {
      for (const ch of text) {
        const a = area();
        const s = a.selectionStart;
        a.value = a.value.slice(0, s) + ch + a.value.slice(a.selectionEnd);
        a.setSelectionRange(s + 1, s + 1);
        a.dispatchEvent(new ui.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
      }
    },
    key(init, target = area()) {
      const ev = new ui.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      target.dispatchEvent(ev);
      return ev;
    },
    mouse(type, point, init = {}) {
      const ev = new ui.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...point, ...init });
      area().dispatchEvent(ev);
      return ev;
    },
    tip: () => ui.doc.querySelector('.nm-tip'),
    tipText: (cls) => h.tip()?.querySelector(`.${cls}`)?.textContent,
    count: (type) => ui.sent.filter((m) => m.type === type).length,
  };
  return h;
}

describe('名词高亮：names 图层', { skip: JSDOM_SKIP }, () => {
  let h;
  before(async () => {
    h = harness();
    h.open(CH, '阿昭走进青云门，沈怀山在黑水河边等他。\n林昭阳看着林昭。');
  });

  test('打开一章正文就去要名词表；表到之前什么都不画', () => {
    assert.ok(h.ui.last('requestNameIndex'));
    assert.deepEqual(h.marks(), []);
  });

  test('表到了：角色、设定、未建条目三种 class；长的名字不被认成短的', async () => {
    h.serve();
    await flush();
    assert.deepEqual(h.marks(), [
      ['阿昭', 'character'],
      ['青云门', 'lore'],
      ['沈怀山', 'character'],
      ['黑水河', 'unfiled'],
      ['林昭阳', 'character'],
      ['林昭', 'character'],
    ]);
  });

  test('打出一个名字：同一轮里标上；撤销之后跟着拿掉', async () => {
    h.type('青崖镇');
    await flush();
    assert.deepEqual(h.marks().at(-1), ['青崖镇', 'lore']);
    h.key({ key: 'z', ctrlKey: true });
    await flush();
    await frames();
    assert.equal(h.marks().some(([t]) => t === '青崖镇'), false);
    assert.equal(h.marks().length, 6);
  });

  test('角色卡自己那一份里不标它自己（别名也不标），别的照标', async () => {
    h.open(CARD, '林昭，外号阿昭，青云宗弟子。', 'character');
    await flush();
    assert.deepEqual(h.marks(), [['青云宗', 'lore']]);
  });

  test('配置这类文件不画', async () => {
    h.open('.novelwarden/config.md', '主角林昭。', 'setting');
    await flush();
    assert.deepEqual(h.marks(), []);
  });

  test('与写作体检叠在同一段字上：两层的 class 都在那一段上', async () => {
    h.ui.post({
      type: 'checkTerms',
      terms: { banned: ['青云门'], sensitive: [], sensitivePath: '.novelwarden/sensitive.txt', sensitiveExists: false, sensitiveBad: [] },
    });
    h.open('chapters/002-下山.md', '他回到青云门。');
    await flush();
    const mark = [...h.ui.doc.querySelectorAll('#wbEditor .ed-mirror:not(.ed-mirror-probe) mark')].find((m) => m.textContent === '青云门');
    assert.ok(mark.classList.contains('ed-hl-name-lore'));
    assert.ok(mark.classList.contains('ed-hl-chk-banned'));
  });
});

describe('名词高亮：悬停浮窗与 Ctrl+点击', { skip: JSDOM_SKIP }, () => {
  let h;
  let at;
  before(async () => {
    h = harness();
    at = fakeMirrorLayout(h.ui);
    h.open(CH, '阿昭走进青云门。\n黑水河边。');
    h.serve();
    await flush();
  });

  test('停在名字上够 400ms：浮窗写正名、类型、别名命中、一句话、Ctrl+点击打开什么', async () => {
    h.mouse('mousemove', at(0, 1));
    await frames();
    assert.equal(h.tip(), null, '没停够不弹');
    await dwell();
    assert.ok(h.tip());
    assert.equal(h.tip().parentElement, h.ui.doc.body);
    assert.equal(h.tipText('nm-name'), '林昭');
    assert.equal(h.tipText('nm-badge'), '角色');
    assert.equal(h.tipText('nm-alias'), '这里写的是「阿昭」');
    assert.equal(h.tipText('nm-brief'), '青云宗外门弟子。');
    assert.equal(h.tipText('nm-foot'), 'Ctrl+点击打开角色卡');
  });

  test('在同一个名字里挪：不闪；移到没有名字的字上：收起', async () => {
    h.mouse('mousemove', at(0, 0));
    await frames();
    assert.ok(h.tip());
    h.mouse('mousemove', at(0, 3));
    await frames();
    assert.equal(h.tip(), null);
  });

  test('设定：分类做类型，关键词命中也写「这里写的是」，底下说打开设定条目', async () => {
    h.mouse('mousemove', at(0, 5));
    await frames();
    await dwell();
    assert.equal(h.tipText('nm-name'), '青云宗');
    assert.equal(h.tipText('nm-badge'), '门派');
    assert.equal(h.tipText('nm-alias'), '这里写的是「青云门」');
    assert.equal(h.tipText('nm-brief'), '正道第一大宗');
    assert.equal(h.tipText('nm-foot'), 'Ctrl+点击打开设定条目');
  });

  test('打字收起（光按 Ctrl 不算）', () => {
    assert.ok(h.tip());
    h.key({ key: 'Control', ctrlKey: true });
    assert.ok(h.tip());
    h.key({ key: 'a' });
    assert.equal(h.tip(), null);
  });

  test('未建条目：类型带「未建条目」，底下说还没建条目', async () => {
    h.mouse('mousemove', at(1, 0));
    await frames();
    await dwell();
    assert.equal(h.tipText('nm-name'), '黑水河');
    assert.equal(h.tipText('nm-badge'), '地点 · 未建条目');
    assert.equal(h.tipText('nm-brief'), '河上起了雾');
    assert.equal(h.tipText('nm-foot'), '设定名录里出现过，还没建条目');
  });

  test('移出编辑区：收起', () => {
    h.mouse('mouseleave', at(1, 0));
    assert.equal(h.tip(), null);
  });

  test('没停够就移开：不弹', async () => {
    h.mouse('mousemove', at(0, 0));
    await frames();
    h.mouse('mousemove', at(0, 3));
    await dwell();
    assert.equal(h.tip(), null);
  });

  test('按着鼠标拖选区时不弹', async () => {
    h.mouse('mousemove', at(0, 0), { buttons: 1 });
    await frames();
    await dwell();
    assert.equal(h.tip(), null);
  });

  test('按住 Ctrl 指着能打开的名字：手形；松开、指着未建条目：不是', async () => {
    h.mouse('mousemove', at(0, 0), { ctrlKey: true });
    await frames();
    assert.equal(h.area().classList.contains('nm-link'), true);
    h.mouse('mousemove', at(0, 0));
    await frames();
    assert.equal(h.area().classList.contains('nm-link'), false);
    h.mouse('mousemove', at(1, 0), { ctrlKey: true });
    await frames();
    assert.equal(h.area().classList.contains('nm-link'), false);
  });

  test('Ctrl+点击角色名：在这一块打开角色卡，按下被拦下（不挪光标）', () => {
    const ev = h.mouse('mousedown', at(0, 0), { ctrlKey: true });
    assert.equal(ev.defaultPrevented, true);
    const msg = h.ui.last('openEditor');
    assert.deepEqual([msg.path, msg.pane, 'preview' in msg], [CARD, 'main', false]);
  });

  test('Ctrl+点击设定名：打开设定条目', () => {
    h.mouse('mousedown', at(0, 4), { ctrlKey: true });
    assert.equal(h.ui.last('openEditor').path, '.novelwarden/lore/门派/青云宗.md');
  });

  test('Ctrl+点击未建条目：说一句，不打开', () => {
    const before = h.count('openEditor');
    const ev = h.mouse('mousedown', at(1, 1), { ctrlKey: true });
    assert.equal(ev.defaultPrevented, true);
    assert.equal(h.count('openEditor'), before);
    assert.match(h.toasts.at(-1), /「黑水河」还没建条目/);
  });

  test('不按 Ctrl 点名字、Ctrl+点别的字：照常（不拦、不打开）', () => {
    const before = h.count('openEditor');
    assert.equal(h.mouse('mousedown', at(0, 0)).defaultPrevented, false);
    assert.equal(h.mouse('mousedown', at(0, 3), { ctrlKey: true }).defaultPrevented, false);
    assert.equal(h.count('openEditor'), before);
  });

  test('换了文件：浮窗收起', async () => {
    h.mouse('mousemove', at(0, 0));
    await frames();
    await dwell();
    assert.ok(h.tip());
    h.open('chapters/002-别处.md', '这里什么都没有。');
    assert.equal(h.tip(), null);
  });
});

describe('名词高亮：触屏（手指点名字、浮窗上的「打开」）', { skip: JSDOM_SKIP }, () => {
  let h;
  let at;
  /**
   * 手指点第 line 行第 col 个字：先一下手指的 pointerdown，再是 Chromium 补发的兼容 mousemove / mousedown（光标落到点的那个字上，
   * jsdom 不替我们挪）/ click。
   */
  const tap = (line, col) => {
    const point = at(line, col);
    h.area().dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', ...point }));
    h.mouse('mousemove', point);
    h.mouse('mousedown', point);
    const lines = h.area().value.split('\n');
    const offset = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + col;
    h.area().setSelectionRange(offset, offset);
    h.mouse('click', point);
  };
  before(async () => {
    h = harness();
    at = fakeMirrorLayout(h.ui);
    h.open(CH, '阿昭走进青云门。\n黑水河边。');
    h.serve();
    await flush();
  });

  test('手指点在名字上：当场弹浮窗（不等悬停），底下一颗「打开角色卡」；点名字本身不打开卡片', async () => {
    const before = h.count('openEditor');
    tap(0, 1);
    assert.ok(h.tip());
    assert.equal(h.tipText('nm-name'), '林昭');
    assert.equal(h.tipText('nm-open'), '打开角色卡');
    assert.equal(h.count('openEditor'), before);
    // 补发的兼容 mousemove 不当悬停：过了悬停延迟也不另弹、不收
    await dwell();
    assert.equal(h.tipText('nm-name'), '林昭');
  });

  test('浮窗上的「打开角色卡」：按下去不夺焦点（正文区一失焦浮窗就收了），点了在这一块打开、收起浮窗', () => {
    const btn = h.tip().querySelector('.nm-open');
    const down = new h.ui.window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    btn.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    h.ui.clickEl(btn);
    const msg = h.ui.last('openEditor');
    assert.deepEqual([msg.path, msg.pane], [CARD, 'main']);
    assert.equal(h.tip(), null);
  });

  test('手指点别的字：收起；点未建条目：说它还没建条目', () => {
    tap(0, 3);
    assert.equal(h.tip(), null);
    tap(1, 1);
    assert.equal(h.tipText('nm-foot'), '设定名录里出现过，还没建条目');
  });

  test('软键盘弹着（正在打字）时点名字：不弹（是在挪光标）', () => {
    h.ui.doc.body.classList.add('kb-open');
    tap(0, 1);
    assert.equal(h.tip(), null);
    h.ui.doc.body.classList.remove('kb-open');
  });

  test('手指长按正文：不弹我们的菜单（系统的选字菜单贴在选区上方、不挡把手）', () => {
    const point = at(0, 0);
    h.area().dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', ...point }));
    const ev = new h.ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...point });
    h.area().dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(h.ui.doc.querySelector('.ctx-menu'), null);
  });

  test('鼠标右键名字：菜单最前面「打开「林昭」的角色卡」，点了在这一块打开；不是名字、未建条目不给', () => {
    h.area().dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', ...at(0, 0) }));
    let menu = h.ui.rightClick(h.area(), at(0, 0).clientX, at(0, 0).clientY);
    // 名字那一项排最前，接着是批注的「加批注…」（annotations.ts 后装），再往下才是剪切。
    assert.deepEqual(h.ui.itemsOf(menu).slice(0, 3), ['打开「林昭」的角色卡', '加批注…', '剪切']);
    h.ui.pick(menu, '打开「林昭」的角色卡');
    const msg = h.ui.last('openEditor');
    assert.deepEqual([msg.path, msg.pane], [CARD, 'main']);
    menu = h.ui.rightClick(h.area(), at(0, 4).clientX, at(0, 4).clientY);
    assert.equal(h.ui.itemsOf(menu)[0], '打开「青云宗」的设定条目');
    h.ui.closeMenu();
    menu = h.ui.rightClick(h.area(), at(0, 3).clientX, at(0, 3).clientY);
    assert.deepEqual(h.ui.itemsOf(menu).slice(0, 2), ['加批注…', '剪切']);
    h.ui.closeMenu();
    menu = h.ui.rightClick(h.area(), at(1, 1).clientX, at(1, 1).clientY);
    assert.deepEqual(h.ui.itemsOf(menu).slice(0, 2), ['加批注…', '剪切']);
    h.ui.closeMenu();
  });
});

describe('「视图 → 名词高亮」', { skip: JSDOM_SKIP }, () => {
  let h;
  let at;
  const viewMenu = () => {
    h.ui.closeMenu();
    h.ui.openMenu('view');
    return h.ui.doc.querySelector('.wb-menu-drop');
  };
  const item = (label) =>
    [...viewMenu().querySelectorAll('.wb-menu-item')].find((b) => b.querySelector('.wb-menu-label').textContent === label);
  const storedPrefs = () => JSON.parse(h.ui.window.localStorage.getItem(PREFS_KEY));

  before(async () => {
    h = harness({ storage: { [PREFS_KEY]: JSON.stringify({ autoPair: false }) } });
    at = fakeMirrorLayout(h.ui);
    h.open(CH, '阿昭走进青云门。');
    h.serve();
    await flush();
  });

  test('缺省开：打 ✓，紧跟在「边打边弹名词补全」后面，说明里写 Ctrl+点击', () => {
    const it = item('名词高亮');
    assert.ok(it);
    assert.equal(it.getAttribute('aria-checked'), 'true');
    assert.equal(it.previousElementSibling.querySelector('.wb-menu-label').textContent, '边打边弹名词补全');
    assert.match(it.title, /Ctrl\+点击/);
    h.ui.closeMenu();
  });

  test('关掉：图层清掉，记进偏好且不冲掉别的；指着名字也不弹', async () => {
    assert.equal(h.marks().length, 2);
    h.ui.clickEl(item('名词高亮'));
    h.ui.closeMenu();
    assert.deepEqual(h.marks(), []);
    assert.equal(storedPrefs().nameHighlight, false);
    assert.equal(storedPrefs().autoPair, false);
    h.mouse('mousemove', at(0, 0));
    await frames();
    await dwell();
    assert.equal(h.tip(), null);
  });

  test('再打开：重画，偏好里删掉那一项', async () => {
    h.ui.clickEl(item('名词高亮'));
    h.ui.closeMenu();
    await flush();
    assert.equal(h.marks().length, 2);
    assert.equal('nameHighlight' in storedPrefs(), false);
    assert.equal(storedPrefs().autoPair, false);
  });

  test('刷新之后照旧关着：不画，也不去要名词表', async () => {
    const again = harness({ storage: { [PREFS_KEY]: JSON.stringify({ nameHighlight: false }) } });
    again.open(CH, '阿昭走进青云门。');
    await flush();
    assert.equal(again.count('requestNameIndex'), 0);
    assert.deepEqual(again.marks(), []);
  });
});

describe('名词高亮：只读正文（候选稿审阅）', { skip: JSDOM_SKIP }, () => {
  const TEXT = '阿昭走进青云门。\n\n<b>黑水河</b>边，林昭阳看着林昭。\n';
  let h;
  const body = () => h.ui.doc.querySelector('.cr-body');
  const marks = () =>
    [...body().querySelectorAll('mark')].map((m) => [m.textContent, [...m.classList].find((c) => c.startsWith('ed-hl-name-')).slice(11)]);
  const markOf = (text) => [...body().querySelectorAll('mark')].find((m) => m.textContent === text);
  /** jsdom 没有排版：指着哪个元素由用例说了算。 */
  const pointAt = (node) => {
    h.ui.doc.elementFromPoint = () => node;
  };
  const fire = (node, type, init = {}) => {
    pointAt(node);
    const ev = new h.ui.window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 30, clientY: 30, ...init });
    node.dispatchEvent(ev);
    return ev;
  };
  const press = (node, pointerType) =>
    node.dispatchEvent(new h.ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType, clientX: 30, clientY: 30 }));
  const serveDetail = (text) => {
    const req = h.ui.last('requestCandidateDetail');
    const { id, version } = req;
    h.ui.post({
      type: 'candidateDetail',
      requestId: req.requestId,
      id,
      version,
      detail: {
        id, version, no: 1, title: '楔子', volume: '', mode: 'rewrite', state: 'open', status: 'open', origin: 'same', baseHash: 'b',
        currentVersion: 2, isCurrent: version === 2, text, textHash: `t${version}`, fileHash: `f${version}`, words: 20, hasContent: true,
        at: '2026-12-28T10:00:00.000Z', by: '写手甲', baseAvailable: true,
        versions: [2, 1].map((n) => ({ n, op: 'edit', at: '2026-12-28T10:00:00.000Z', by: '写手甲', words: 20, textHash: `t${n}` })),
      },
    });
  };
  const toggle = () => h.ui.window.dispatchEvent(new h.ui.window.CustomEvent('nf-names-command', { detail: { name: 'toggleHighlight' } }));

  before(() => {
    h = harness();
    h.ui.post({
      type: 'candidateIndex',
      seq: 1,
      index: {
        initialized: true, openCount: 1, ambiguous: [], damaged: [], countsByChapterPath: { [CH]: 1 }, countsByPlotPath: {},
        items: [{
          id: 'abc123', no: 1, title: '楔子', volume: '', mode: 'rewrite', binding: { kind: 'chapter', chapterPath: CH, volume: '' },
          currentVersion: 2, versionCount: 2, updatedAt: '2026-12-28T10:00:00.000Z', by: '写手甲', words: 20, hasContent: true, origin: 'same', status: 'open',
        }],
      },
    });
    h.ui.window.dispatchEvent(
      new h.ui.window.CustomEvent('nf-candidate-review-command', {
        detail: { name: 'open', target: { kind: 'chapter', chapterPath: CH, no: 1, volume: '' } },
      })
    );
    serveDetail(TEXT);
  });

  test('没开过正文、直接打开候选稿：自己去要名词表，表到了标上；字一个不差、不当 HTML', () => {
    assert.equal(body().textContent, TEXT);
    assert.deepEqual(marks(), []);
    h.serve();
    assert.deepEqual(marks(), [
      ['阿昭', 'character'],
      ['青云门', 'lore'],
      ['黑水河', 'unfiled'],
      ['林昭阳', 'character'],
      ['林昭', 'character'],
    ]);
    assert.equal(body().textContent, TEXT);
    assert.equal(body().querySelector('b'), null);
  });

  test('悬停：同一只浮窗，移开收起', async () => {
    fire(markOf('阿昭'), 'mousemove');
    await frames();
    assert.equal(h.tip(), null, '没停够不弹');
    await dwell();
    assert.equal(h.tipText('nm-name'), '林昭');
    assert.equal(h.tipText('nm-alias'), '这里写的是「阿昭」');
    fire(body(), 'mousemove');
    await frames();
    assert.equal(h.tip(), null);
  });

  test('Ctrl+点击打开卡片；未建条目说一句；不按 Ctrl 照常选字', () => {
    assert.equal(fire(markOf('阿昭'), 'mousedown').defaultPrevented, false);
    assert.equal(h.count('openEditor'), 0);
    assert.equal(fire(markOf('阿昭'), 'mousedown', { ctrlKey: true }).defaultPrevented, true);
    assert.deepEqual([h.ui.last('openEditor').path, h.ui.last('openEditor').pane], [CARD, 'main']);
    fire(markOf('黑水河'), 'mousedown', { ctrlKey: true });
    assert.equal(h.count('openEditor'), 1);
    assert.match(h.toasts.at(-1), /「黑水河」还没建条目/);
  });

  test('右键名字：打开它的条目', () => {
    press(markOf('青云门'), 'mouse');
    pointAt(markOf('青云门'));
    const menu = h.ui.rightClick(markOf('青云门'), 30, 30);
    assert.deepEqual(h.ui.itemsOf(menu), ['打开「青云宗」的设定条目']);
    h.ui.pick(menu, '打开「青云宗」的设定条目');
    assert.equal(h.ui.last('openEditor').path, '.novelwarden/lore/门派/青云宗.md');
  });

  test('手指点名字：当场弹浮窗，带「打开角色卡」；按在正文以外收起', () => {
    press(markOf('林昭'), 'touch');
    fire(markOf('林昭'), 'click');
    assert.equal(h.tipText('nm-open'), '打开角色卡');
    press(h.ui.doc.body, 'touch');
    assert.equal(h.tip(), null);
    press(h.ui.doc.body, 'mouse');
  });

  test('「名词高亮」关掉就清、再开就画；表没影响到这一章时不动正文（不冲掉正选着的字）', async () => {
    toggle();
    assert.deepEqual(marks(), []);
    assert.equal(body().textContent, TEXT);
    toggle();
    assert.equal(marks().length, 5);
    const kept = markOf('阿昭');
    const asked = h.count('requestNameIndex');
    h.ui.post({ type: 'state', state: viewState() });
    await flush();
    assert.equal(h.count('requestNameIndex'), asked + 1, '磁盘上变过、正对着候选稿：再问一次');
    h.serve({ ...NAMES, names: [...NAMES.names, { name: '不相干', aliases: [], source: 'lore', category: '', brief: '', path: 'x.md' }] }, 's2');
    assert.equal(markOf('阿昭'), kept);
  });

  test('换一版：按新的字重画', () => {
    h.ui.doc.querySelector('[data-cr-menu="pick"]').click();
    [...h.ui.doc.querySelectorAll('.wb-menu-item, .wb-sheet-row')].find((n) => /第 1 版/.test(n.textContent)).click();
    serveDetail('沈怀山独自下山。');
    assert.deepEqual(marks(), [['沈怀山', 'character']]);
    assert.equal(body().textContent, '沈怀山独自下山。');
  });
});

describe('名词高亮：样式', { skip: JSDOM_SKIP }, () => {
  const css = () => fs.readFileSync(path.join(ROOT, 'dist', 'media', 'standalone.css'), 'utf8');

  test('names 图层只碰底色与下划线（不占排版、不改字色），选择器与体检一样重、排在体检前面', () => {
    const text = css();
    const rules = [...text.matchAll(/([^{}]*ed-hl-name-[^{}]*)\{([^}]*)\}/g)];
    assert.equal(rules.length, 3);
    for (const [, selector, body] of rules) {
      assert.match(selector.trim(), /^:where\(\.ed-mirror, \.ed-marked\) mark\.ed-hl-name-\w+$/);
      assert.doesNotMatch(body, /(^|[;\s])(padding|margin|border|font-weight|color)\s*:/);
      assert.match(body, /(background|text-decoration):/);
    }
    assert.ok(text.indexOf('ed-hl-name-character') < text.indexOf('ed-hl-chk-sensitive'), 'names 排在 check 前面');
  });

  test('深 / 浅 / 护眼三套主题都给了名词高亮的三个颜色', () => {
    const h = harness();
    const style = h.ui.doc.createElement('style');
    style.textContent = css();
    h.ui.doc.head.appendChild(style);
    const isTheme = (sel, theme) => /^:root\[data-theme=['"]?(\w+)['"]?\]$/.exec(sel.trim())?.[1] === theme;
    const vars = (theme) =>
      [...style.sheet.cssRules]
        .filter((r) => r.selectorText && r.selectorText.split(',').some((sel) => isTheme(sel, theme)))
        .flatMap((r) => [...r.style].filter((n) => n.startsWith('--nf-name-')))
        .sort();
    for (const theme of ['dark', 'light', 'sepia']) {
      assert.deepEqual(vars(theme), ['--nf-name-character-bg', '--nf-name-lore-bg', '--nf-name-unfiled'], theme);
    }
  });
});
