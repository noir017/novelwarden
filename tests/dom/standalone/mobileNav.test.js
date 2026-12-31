/**
 * 手机（< 640px，2026-12-14 工作台改版 P3）：顶栏（「≡」、这一页的标题与小字、这一页的动作）、底栏五颗（章节 · 资料 · 正文 · 对话 · 更多）、
 * 「≡」「⋯」弹成底部面板、返回键一层层收、软键盘弹着时底栏让位、正文页顶栏下面一行（分段、状态、字数）与再下面一行小字（状态栏那一格 +
 * 「↶」「↷」「保存」）、手机上不并排开第二块。
 * 样式那一半（底栏的排布、藏哪几样）在 touch.test.js；平板抽屉在 tablet.test.js；后端 `openChapter` 的 `beside: false` 在
 * integration/generation/chapterWorkbench.test.js。真浏览器（390×844 触屏）的核对见 media/src/mobile-and-touch.md。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 页面 | 底栏多「资料」「正文」「对话」「更多」四颗，是 `data-nav` 不是 `data-tab`；顶栏有「≡」；`body[data-phone-page]` 跟着露着的那一页 |
 * | 底栏 | 点「正文」翻上编辑区、不发 switchTab；点「章节」收下编辑区、切过去；「资料」切到角色（顶栏下面一行换设定、叙事线）；「对话」盖上对话；「更多」列文件、版本、存档点、长任务、Git 同步、日志、设置、使用说明，点「文件」切过去、点「日志」开底部面板；编辑器要在文件页定位时编辑区收下去 |
 * | 看得见哪几页 | 正文、对话、「更多」盖住左侧栏时 `visibleTabs` 不报工程页，翻回来再报（切页那一下 `switchTab` 先发）；宽屏上不受影响 |
 * | 顶栏 | 章节页小字是书名与几章几字；对话页的会话历史、新对话点的就是对话栏头上那两颗 |
 * | 「≡」 | 弹底部面板：先列文件 / 编辑 / 视图 / 帮助 与命令面板、主题，最后直接列出最近打开的书（不收进下一层）；点「文件」进那一层、「‹」回来；勾选类的是拨动开关，拨了面板不收；手机、平板上不列「退出」「打开日志目录」 |
 * | 返回键 | 开着几层就在历史里压几层（浮窗不算一层，底部面板菜单与日志算）；按返回先收菜单、再收编辑区；不是按返回收掉的自己退掉多压的那条；`nfBack()` 收掉一层回 true、没什么可收回 false；宽屏与作者还没碰过页面时不压 |
 * | 软键盘 | 焦点在输入框里、可视高度比没键盘时矮了一截：挂 kb-open；高度回来（按返回收了键盘）就摘掉；不在输入框里不算 |
 * | 正文页 | 顶栏写章名与「书名 · 第几章」，主按钮就是标题栏那颗；「⋯」弹底部面板，接着写、重写（带调用次数）最前面，还有补全名词；点「接着写」发 chapterAction、换到对话那一页；下面一行小字是状态栏那一格（搬过来、id 不变）与「↶」「↷」「保存」，亮灭照旧、按下不夺焦点 |
 * | 触屏的框 | 手指长按输入框不弹我们的菜单（系统的选字菜单），鼠标右键照旧；状态栏「未保存」不带（Ctrl+S） |
 * | 不并排 | 手机上要开在第二块的开在主区；「打开这一章」带 `beside: false` |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, sampleChapterIndex, sampleTree, viewState } = require('../../helpers/dom');

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
/**
 * 等到 `cond()` 成立（最多 2 秒）。返回键那一套是几个定时器接力（对账 → history.go → popstate → 再对账）：机器一忙，接力的头一棒
 * 晚到，写死的 20ms 与它同一轮到点、先醒，断言就跑在接力完之前（CI 上挂过）。要等「变成什么样」的一律用它。
 */
async function until(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) {
    await wait(10);
  }
}
const URL = `http://localhost/?project=${encodeURIComponent('/书/青云剑录')}`;
const SHIMS = ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm', 'narrow'];
const TOUCH = (q) => ({ matches: /hover:\s*none|max-width:\s*(639|1023)px/.test(q), addEventListener() {}, removeEventListener() {} });

function phone(scripts = ['view.js', 'editor.js']) {
  const ui = mount({ body: 'standalone', scripts, shims: SHIMS, url: URL });
  ui.post({ type: 'state', state: viewState() });
  ui.post({ type: 'workspaces', currentId: '/书/青云剑录', items: [{ id: '/书/青云剑录', root: '/书/青云剑录', name: '青云剑录' }], recents: [] });
  return ui;
}

const editorOpen = (ui) => ui.doc.body.classList.contains('editor-open');
const page = (ui) => ui.doc.body.dataset.phonePage;
const nav = (ui, name) => ui.doc.querySelector(`.tab[data-nav="${name}"]`);
const tab = (ui, name) => ui.doc.querySelector(`.tab[data-tab="${name}"]`);
const chaptersTab = (ui) => ui.doc.querySelector('.tab[data-project-tab="chapters"]');
const depth = (ui) => ui.window.history.state?.nfLayer ?? 0;
const sheetRows = (ui) => [...ui.doc.querySelectorAll('.wb-sheet .wb-sheet-row')];
const sheetLabels = (ui) => sheetRows(ui).map((b) => b.querySelector('.wb-sheet-label').textContent);
const sheetTitle = (ui) => ui.doc.querySelector('.wb-sheet .wb-sheet-title')?.textContent;
const sheetRow = (ui, label) => sheetRows(ui).find((b) => b.querySelector('.wb-sheet-label').textContent === label);
const pickSheet = (ui, label) => ui.clickEl(sheetRow(ui, label));
const moreRows = (ui) => [...ui.doc.querySelectorAll('#wbMorePage .wb-more-row')];
const moreRow = (ui, label) => moreRows(ui).find((r) => r.querySelector('.wb-more-label').textContent === label);
const flush = () => new Promise((r) => setImmediate(r));

describe('手机：页面', { skip: JSDOM_SKIP }, () => {
  test('底栏多「资料」「正文」「对话」「更多」四颗，是 data-nav 不是 data-tab；顶栏有「≡」；一进来是章节页', async () => {
    const ui = phone(['view.js']);
    for (const name of ['library', 'editor', 'chat', 'more']) {
      assert.ok(nav(ui, name), name);
      assert.equal(nav(ui, name).dataset.tab, undefined);
    }
    assert.ok(ui.doc.getElementById('wbTopMenuBtn'));
    await flush();
    assert.equal(page(ui), 'chapters');
  });
});

describe('手机：看得见哪几页（后端按它推数据）', { skip: JSDOM_SKIP }, () => {
  const visible = (ui) => ui.last('visibleTabs')?.tabs.join(',');

  test('盖住左侧栏的那几页露着时不报工程页，翻回来再报', async () => {
    const ui = phone();
    ui.post({ type: 'init', state: viewState() });
    ui.post({ type: 'tab', tab: 'project' });
    await flush();
    assert.equal(visible(ui), 'project,chat');
    for (const name of ['editor', 'chat', 'more']) {
      ui.clickEl(nav(ui, name));
      await flush();
      assert.equal(visible(ui), 'chat', `「${name}」盖着时`);
      const before = ui.sent.length;
      ui.clickEl(chaptersTab(ui));
      await flush();
      assert.equal(visible(ui), 'project,chat', `从「${name}」回到章节`);
      assert.deepEqual(
        ui.sent.slice(before).map((m) => m.type).filter((t) => t === 'switchTab' || t === 'visibleTabs'),
        ['switchTab', 'visibleTabs'],
        '先说切到哪一页，后端才不会把工程树推两遍'
      );
    }
  });

  test('按返回收下正文：再报一次', async () => {
    const ui = phone();
    ui.post({ type: 'init', state: viewState() });
    ui.clickEl(nav(ui, 'editor'));
    await flush();
    assert.equal(visible(ui), 'chat');
    assert.equal(ui.window.nfBack(), true);
    await flush();
    assert.equal(visible(ui), 'project,chat');
  });

  test('宽屏上编辑区常驻，不算盖住', async () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: SHIMS.filter((s) => s !== 'narrow'), url: URL });
    ui.post({ type: 'init', state: viewState() });
    ui.post({ type: 'editorOpen', file: file('chapters/001-楔子.md', '正文') });
    ui.doc.body.classList.add('editor-open');
    await flush();
    assert.equal(visible(ui), 'project,chat');
  });
});

describe('手机：底栏', { skip: JSDOM_SKIP }, () => {
  let ui;
  before(() => {
    ui = phone();
  });

  test('点「正文」：编辑区翻上来，不发 switchTab；这一页是正文', async () => {
    const before = ui.sent.length;
    ui.clickEl(nav(ui, 'editor'));
    await flush();
    assert.equal(editorOpen(ui), true);
    assert.equal(page(ui), 'prose');
    assert.equal(ui.sent.slice(before).some((m) => m.type === 'switchTab'), false);
  });

  test('点「章节」：编辑区收下去、切过去', async () => {
    ui.clickEl(chaptersTab(ui));
    await flush();
    assert.equal(editorOpen(ui), false);
    assert.equal(ui.last('switchTab').tab, 'project');
    assert.equal(page(ui), 'chapters');
  });

  test('「资料」：切到工程页的角色那一段；顶栏下面一行换到设定、叙事线；回到资料接着看上次那一段', async () => {
    ui.clickEl(nav(ui, 'editor'));
    ui.clickEl(nav(ui, 'library'));
    await flush();
    assert.equal(editorOpen(ui), false);
    assert.equal(page(ui), 'library');
    assert.equal(ui.doc.querySelector('[data-library-tab="characters"]').classList.contains('active'), true);
    ui.clickEl(ui.doc.querySelector('[data-library-tab="lore"]'));
    await flush();
    assert.equal(ui.doc.querySelector('[data-library-tab="lore"]').classList.contains('active'), true);
    assert.equal(ui.doc.getElementById('projectTitle').textContent, '设定');
    ui.clickEl(chaptersTab(ui));
    ui.clickEl(nav(ui, 'library'));
    await flush();
    assert.equal(ui.doc.getElementById('projectTitle').textContent, '设定');
  });

  test('「对话」：对话栏盖上来；「更多」：一页分组列表，点「文件」切过去、点「日志」开底部面板', async () => {
    ui.clickEl(nav(ui, 'chat'));
    await flush();
    assert.equal(ui.doc.body.classList.contains('narrow-chat'), true);
    assert.equal(page(ui), 'chat');
    ui.clickEl(nav(ui, 'more'));
    await flush();
    assert.equal(ui.doc.body.classList.contains('narrow-chat'), false);
    assert.equal(page(ui), 'more');
    assert.deepEqual(
      [...ui.doc.querySelectorAll('#wbMorePage .wb-more-group')].map((g) => g.textContent),
      ['工程', '运行', '其它']
    );
    assert.deepEqual(
      moreRows(ui).map((r) => r.querySelector('.wb-more-label').textContent),
      ['文件', '版本', '存档点', '回收站', '导出 TXT', '写作统计', '工程与连接', '长任务', 'Git 同步', '日志', '设置', '使用说明']
    );
    // 状态栏那几格的状态写在行右边。
    assert.equal(moreRow(ui, '长任务').querySelector('.wb-more-detail').textContent, '没有');
    assert.equal(moreRow(ui, 'Git 同步').querySelector('.wb-more-detail').textContent, '没开');
    ui.clickEl(moreRow(ui, '文件'));
    await flush();
    assert.equal(ui.doc.body.classList.contains('phone-more'), false);
    assert.ok(ui.doc.getElementById('pane-files').classList.contains('active'));
    assert.equal(ui.last('switchTab').tab, 'files');
    assert.equal(page(ui), 'more', '文件页算在「更多」底下');
    ui.clickEl(nav(ui, 'more'));
    ui.clickEl(moreRow(ui, '日志'));
    assert.equal(ui.doc.getElementById('wbPanel').classList.contains('hidden'), false);
    ui.clickEl(ui.doc.getElementById('wbPanelClose'));
  });

  test('「更多」：日志里有没看过的错误时那一行说出来；长任务那一行写跑到哪、点开每个任务一项「停止」', async () => {
    ui.doc.getElementById('logsErrorDot').classList.remove('hidden');
    ui.post({ type: 'tasks', tasks: [{ id: 't1', title: '同步第 3 章', current: 2, total: 6, elapsedMs: 1000, message: '认叙事线' }] });
    try {
      ui.clickEl(nav(ui, 'more'));
      await flush();
      assert.equal(moreRow(ui, '日志').querySelector('.wb-more-detail').textContent, '有新的错误');
      assert.match(moreRow(ui, '长任务').querySelector('.wb-more-detail').textContent, /^同步第 3 章 2\/6/);
      ui.clickEl(moreRow(ui, '长任务'));
      assert.equal(sheetTitle(ui), '长任务');
      pickSheet(ui, '停止：同步第 3 章');
      assert.equal(ui.last('cancelTask').id, 't1');
    } finally {
      // 任务条每秒走一次计时：不收掉的话这个进程一直不退。
      ui.doc.getElementById('logsErrorDot').classList.add('hidden');
      ui.post({ type: 'tasks', tasks: [] });
    }
  });

  test('编辑器要在文件页定位（面包屑的目录段）：编辑区收下去、切到文件页', () => {
    ui.clickEl(nav(ui, 'editor'));
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-reveal-in-files', { detail: { path: 'chapters' } }));
    assert.equal(editorOpen(ui), false);
    assert.ok(ui.doc.getElementById('pane-files').classList.contains('active'));
  });
});

describe('手机：顶栏', { skip: JSDOM_SKIP }, () => {
  test('章节页小字：书名与几章几字；资料、对话、更多页小字是书名', async () => {
    const ui = phone();
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
    await flush();
    assert.match(ui.doc.getElementById('wbTopChaptersSub').textContent, /^青云剑录 · \d+ 章 · [\d,]+ 字$/);
    assert.equal(ui.doc.querySelector('.wb-top-page[data-page="chat"] [data-top-book]').textContent, '青云剑录');
  });

  test('对话页的会话历史、新对话：点的就是对话栏头上那两颗', () => {
    const ui = phone(['view.js']);
    ui.clickEl(nav(ui, 'chat'));
    ui.clickEl(ui.doc.querySelector('[data-top-action="sessions"]'));
    assert.equal(ui.doc.getElementById('wbSessionDrop').classList.contains('hidden'), false, '点完不该被 document 上的点击收掉');
    const before = ui.sent.length;
    ui.clickEl(ui.doc.querySelector('[data-top-action="newSession"]'));
    assert.ok(ui.sent.slice(before).some((m) => m.type === 'newSession'), JSON.stringify(ui.sent.slice(before)));
  });
});

describe('手机：「≡」是底部面板', { skip: JSDOM_SKIP }, () => {
  test('先列文件 / 编辑 / 视图 / 帮助、命令面板、转到、全书查找替换与主题；点「文件」进那一层、「‹」回来；点遮罩收起', () => {
    const ui = phone(['view.js']);
    ui.clickEl(ui.doc.getElementById('wbTopMenuBtn'));
    assert.equal(sheetTitle(ui), '菜单');
    const labels = sheetLabels(ui);
    assert.deepEqual(labels.slice(0, 7), ['文件', '编辑', '视图', '帮助', '命令面板…', '转到…', '全书查找替换…']);
    assert.match(labels[7], /主题/);
    pickSheet(ui, '文件');
    assert.equal(sheetTitle(ui), '文件');
    assert.ok(sheetLabels(ui).includes('新建文件'));
    ui.clickEl(ui.doc.querySelector('.wb-sheet-backbtn'));
    assert.equal(sheetTitle(ui), '菜单');
    ui.clickEl(ui.doc.querySelector('.wb-sheet-back'));
    assert.equal(ui.doc.querySelector('.wb-sheet'), null);
  });

  test('最近打开的书直接列在「≡」那一层最后（不收进下一层），这本打 ✓；点别的一本在新窗口里开、面板收起', () => {
    const ui = phone(['view.js']);
    ui.post({
      type: 'workspaces',
      currentId: '/书/青云剑录',
      items: [{ id: '/书/青云剑录', root: '/书/青云剑录', name: '青云剑录' }],
      recents: [
        { root: '/书/青云剑录', name: '青云剑录' },
        { root: '/书/雪夜', name: '雪夜' },
      ],
    });
    const opened = [];
    ui.window.open = (url) => (opened.push(String(url)), {});
    ui.clickEl(ui.doc.getElementById('wbTopMenuBtn'));
    const groups = [...ui.doc.querySelectorAll('.wb-sheet .wb-sheet-group')].map((g) => g.textContent);
    assert.deepEqual(groups, ['最近打开的书']);
    assert.deepEqual(sheetLabels(ui).slice(-2), ['青云剑录', '雪夜']);
    assert.equal(sheetRow(ui, '青云剑录').getAttribute('aria-checked'), 'true');
    assert.equal(sheetRow(ui, '雪夜').getAttribute('aria-checked'), 'false');
    assert.equal(sheetRow(ui, '雪夜').querySelector('.wb-sheet-chev'), null, '不是再点进一层');
    ui.sent.length = 0;
    pickSheet(ui, '雪夜');
    assert.equal(ui.doc.querySelector('.wb-sheet'), null);
    assert.equal(opened.length, 1);
    assert.equal(new ui.window.URL(opened[0]).searchParams.get('project'), '/书/雪夜');
    assert.equal(ui.last('openFolder'), undefined, '这个窗口不换书');
  });

  test('一本都没打开过：那一组只有一行「没有最近打开的工程」', () => {
    const ui = phone(['view.js']);
    ui.clickEl(ui.doc.getElementById('wbTopMenuBtn'));
    assert.equal(sheetLabels(ui).at(-1), '没有最近打开的工程');
    assert.equal(sheetRow(ui, '没有最近打开的工程').disabled, true);
  });

  test('勾选类的项是拨动开关：拨了面板不收、开关当场翻；子菜单里一组挑一个的画 ✓', () => {
    const ui = phone();
    ui.clickEl(ui.doc.getElementById('wbTopMenuBtn'));
    pickSheet(ui, '视图');
    const row = sheetRow(ui, '打字机滚动');
    const sw = row.querySelector('.wb-sheet-switch');
    assert.ok(sw, '勾选类的项画成开关');
    const was = sw.classList.contains('on');
    ui.clickEl(row);
    assert.ok(ui.doc.querySelector('.wb-sheet'), '拨了不收');
    assert.equal(row.querySelector('.wb-sheet-switch').classList.contains('on'), !was);
    assert.equal(row.getAttribute('aria-checked'), String(!was));
    assert.equal(sheetLabels(ui).includes('左侧栏'), false, '手机上「布局」那一组不列');
    ui.clickEl(ui.doc.querySelector('.wb-sheet-back'));
  });

  test('手机、平板（主指针不能悬停）上不列「退出」「打开日志目录」；桌面列', () => {
    const ui = phone(['view.js']);
    const labels = (key) => {
      ui.openMenu(key);
      const items = sheetLabels(ui);
      ui.closeMenu();
      return items;
    };
    assert.ok(labels('file').includes('退出'));
    assert.ok(labels('help').includes('打开日志目录'));
    ui.window.matchMedia = TOUCH;
    assert.equal(labels('file').includes('退出'), false);
    assert.equal(labels('help').includes('打开日志目录'), false);
  });
});

describe('手机：返回键', { skip: JSDOM_SKIP }, () => {
  test('开着编辑区：历史里压一层；按返回收起编辑区，页面还在', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'editor'));
    await until(() => depth(ui) === 1);
    assert.equal(depth(ui), 1);
    ui.window.history.back();
    await until(() => !editorOpen(ui));
    assert.equal(editorOpen(ui), false);
    assert.equal(depth(ui), 0);
  });

  test('编辑区上再开一个菜单：压两层；按返回先收菜单、编辑区还在，再按才收编辑区', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'editor'));
    await until(() => depth(ui) === 1);
    ui.rightClick(ui.doc.getElementById('wbEditor'));
    await until(() => depth(ui) === 2);
    assert.ok(ui.doc.querySelector('.ctx-menu'));
    assert.equal(depth(ui), 2);
    ui.window.history.back();
    await until(() => !ui.doc.querySelector('.ctx-menu') && depth(ui) === 1);
    assert.equal(ui.doc.querySelector('.ctx-menu'), null);
    assert.equal(editorOpen(ui), true);
    ui.window.history.back();
    await until(() => !editorOpen(ui));
    assert.equal(editorOpen(ui), false);
  });

  test('底部面板菜单（「≡」）开着算一层：按返回收起它', async () => {
    const ui = phone();
    ui.clickEl(ui.doc.getElementById('wbTopMenuBtn'));
    await until(() => depth(ui) === 1);
    assert.ok(ui.doc.querySelector('.wb-sheet'));
    ui.window.history.back();
    await until(() => !ui.doc.querySelector('.wb-sheet'));
    assert.equal(ui.doc.querySelector('.wb-sheet'), null);
  });

  test('日志（盖满一屏的底部面板）开着算一层：按返回收起', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'more'));
    await flush();
    ui.clickEl(moreRow(ui, '日志'));
    await until(() => depth(ui) === 1);
    ui.window.history.back();
    await until(() => ui.doc.getElementById('wbPanel').classList.contains('hidden'));
    assert.equal(ui.doc.getElementById('wbPanel').classList.contains('hidden'), true);
  });

  test('浮窗（细纲速览、名字的一句话之类）不另算一层：一碰就出、一动就收，窄窗口的桌面上鼠标划过就出一个', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'editor'));
    await until(() => depth(ui) === 1);
    const tip = ui.doc.createElement('div');
    tip.className = 'summary-tip';
    ui.doc.body.appendChild(tip);
    await wait(50);
    assert.equal(depth(ui), 1);
    tip.remove();
  });

  test('弹窗（存档点）开着：按返回收弹窗', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'more'));
    await flush();
    ui.clickEl(moreRow(ui, '存档点'));
    await until(() => depth(ui) === 1);
    assert.ok(ui.doc.querySelector('.modal-overlay:not(.hidden)'));
    assert.equal(depth(ui), 1);
    ui.window.history.back();
    await until(() => !ui.doc.querySelector('.modal-overlay:not(.hidden)'));
    assert.equal(ui.doc.querySelector('.modal-overlay:not(.hidden)'), null);
  });

  test('不是按返回收掉的（点了底栏「章节」）：多压的那一条自己退掉', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'editor'));
    await until(() => depth(ui) === 1);
    assert.equal(depth(ui), 1);
    ui.clickEl(chaptersTab(ui));
    await until(() => depth(ui) === 0);
    assert.equal(depth(ui), 0);
    assert.equal(editorOpen(ui), false);
  });

  test('nfBack()（Android 壳的返回键）：收掉一层回 true；什么都没开回 false', async () => {
    const ui = phone();
    ui.clickEl(nav(ui, 'editor'));
    await until(() => depth(ui) === 1);
    assert.equal(ui.window.nfBack(), true);
    assert.equal(editorOpen(ui), false);
    assert.equal(ui.window.nfBack(), false);
  });

  test('宽屏：不压（编辑区常驻，返回键照浏览器原来的意思）', async () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['clipboard', 'scrollIntoView', 'pointerCapture', 'confirm'], url: URL });
    ui.post({ type: 'state', state: viewState() });
    ui.rightClick(ui.doc.getElementById('wbEditor'));
    await wait(50);
    assert.ok(ui.doc.querySelector('.ctx-menu'));
    assert.equal(depth(ui), 0);
  });

  test('作者还没碰过页面：不压（Chromium 会跳过这种条目，按返回直接离开页面）', async () => {
    const ui = phone();
    Object.defineProperty(ui.window.navigator, 'userActivation', { configurable: true, value: { hasBeenActive: false } });
    ui.doc.body.classList.add('editor-open');
    await wait(50);
    assert.equal(depth(ui), 0);
  });
});

describe('手机：软键盘弹着时底栏让位', { skip: JSDOM_SKIP }, () => {
  test('焦点在输入框里、可视高度矮了一截：挂 kb-open；高度回来就摘掉；焦点不在输入框里不算', () => {
    const ui = phone(['view.js']);
    let height = 900;
    Object.defineProperty(ui.window, 'innerHeight', { configurable: true, get: () => height });
    const resize = () => ui.window.dispatchEvent(new ui.window.Event('resize'));
    resize();
    const input = ui.doc.getElementById('input');
    input.focus();
    height = 520;
    resize();
    assert.equal(ui.doc.body.classList.contains('kb-open'), true);
    height = 900;
    resize();
    assert.equal(ui.doc.body.classList.contains('kb-open'), false);
    input.blur();
    height = 520;
    resize();
    assert.equal(ui.doc.body.classList.contains('kb-open'), false);
  });
});

describe('手机：正文页', { skip: JSDOM_SKIP }, () => {
  let ui;
  const bar = () => ui.doc.getElementById('edToolbar');
  const tools = () => ui.doc.querySelector('#wbEditor .ed-phone-tools');
  const save = () => tools().querySelector('.ed-tool-save');
  const top = () => ui.doc.getElementById('wbTopEditor');
  before(() => {
    ui = phone();
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
    // 带上称呼：面包屑的「正文」那一段才是按钮（点了在文件页定位）。
    const label = { tag: '', title: '002-入镇', crumbs: [{ label: '正文', dir: 'chapters' }, { label: '第 2 章 入镇' }] };
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '# 入镇\n\n正文', { kind: 'chapter' , label }) });
  });

  test('打开一章：编辑区翻上来；顶栏写章名与「书名 · 第几章」，主按钮就是标题栏那颗（字、亮灭跟着它）', () => {
    assert.equal(editorOpen(ui), true);
    assert.equal(top().querySelector('.wb-top-name').textContent, '入镇');
    assert.equal(top().querySelector('.wb-top-sub').textContent, '青云剑录 · 第 2 章');
    const main = bar().querySelector('.ed-primary-main');
    const mirror = top().querySelector('.wb-top-primary');
    assert.equal(mirror.textContent, main.textContent);
    assert.equal(mirror.textContent, '同步');
    ui.clickEl(mirror);
    assert.equal(ui.last('chapterAction').action, 'finalize');
    ui.clickEl(nav(ui, 'editor'));
  });

  test('下面一行小字：状态栏里编辑区那一格整块搬过来（id 不变），右边「↶」「↷」「保存」', () => {
    const status = ui.doc.getElementById('wbStatusEditor');
    assert.ok(tools().contains(status), '状态那一格在这一行里');
    assert.ok(ui.doc.getElementById('edStatusSave'), 'id 不变');
    assert.deepEqual(
      [...tools().querySelectorAll('button')].map((b) => b.textContent),
      ['↶', '↷', '保存']
    );
  });

  test('「保存」亮灭跟着工具栏那颗，点了就是保存', async () => {
    assert.equal(save().disabled, true);
    const area = ui.doc.getElementById('edArea');
    area.value = '# 入镇\n\n正文，改了';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    await wait();
    assert.equal(save().disabled, false);
    ui.clickEl(save());
    assert.equal(ui.last('saveFile').text, '# 入镇\n\n正文，改了');
  });

  test('「↶」「↷」：改了一笔之后「↶」亮，点了撤回去、「↷」亮，再点做回来；按下去不夺焦点（打字时软键盘不收）', async () => {
    const undo = tools().querySelector('.ed-tool-undo');
    const redo = tools().querySelector('.ed-tool-redo');
    const area = ui.doc.getElementById('edArea');
    assert.equal(undo.disabled, false, '上一条改过一笔');
    assert.equal(redo.disabled, true);
    const down = new ui.window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    undo.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    ui.clickEl(undo);
    await wait();
    assert.equal(area.value, '# 入镇\n\n正文');
    assert.equal(redo.disabled, false);
    ui.clickEl(redo);
    await wait();
    assert.equal(area.value, '# 入镇\n\n正文，改了');
    assert.equal(redo.disabled, true);
  });

  test('顶栏「⋯」：底部面板，标题是这一章；接着写、重写最前面（带调用次数、亮灭照旧），后面是标题栏「⋯」里的那些与补全名词', () => {
    ui.clickEl(top().querySelector('.wb-top-more'));
    assert.equal(sheetTitle(ui), sampleChapterIndex().find((c) => c.no === 2).label);
    const labels = sheetLabels(ui);
    assert.deepEqual(labels.slice(0, 2), ['接着写', '重写（隔离旧稿）']);
    assert.match(sheetRow(ui, '接着写').querySelector('.wb-sheet-note').textContent, /^预计 1 次调用$/);
    assert.equal(sheetRow(ui, '接着写').disabled, false);
    // 第 2 章没有细纲：重写没有依据。
    assert.equal(sheetRow(ui, '重写（隔离旧稿）').disabled, true);
    for (const want of ['预览 Markdown', '还原（放弃修改）', '补全名词', '同步前先判断改动']) {
      assert.ok(labels.includes(want), `${want}：${labels.join(' / ')}`);
    }
    assert.equal(labels.includes('并排打开细纲'), false, '手机上编辑区只有一块');
    const got = [];
    ui.window.addEventListener('nf-names-command', (e) => got.push(e.detail.name), { once: true });
    pickSheet(ui, '补全名词');
    assert.deepEqual(got, ['trigger']);
    assert.equal(ui.doc.querySelector('.wb-sheet'), null);
  });

  test('点「接着写」：发 chapterAction，换到对话那一页（生成在对话栏）', async () => {
    ui.clickEl(nav(ui, 'editor'));
    ui.clickEl(top().querySelector('.wb-top-more'));
    pickSheet(ui, '接着写');
    assert.equal(ui.last('chapterAction').action, 'continue');
    await flush();
    assert.equal(editorOpen(ui), false);
    assert.equal(ui.doc.body.classList.contains('narrow-chat'), true);
    assert.equal(page(ui), 'chat');
  });

  test('手机上要开在第二块的（并排的细纲、草稿）：开在主区，成了另一个标签', () => {
    ui.post({ type: 'editorOpen', pane: 'draft', file: file('.novelwarden/summaries/002-入镇.md', '# 细纲', { kind: 'plot' }) });
    assert.equal(ui.doc.querySelector('.wb-editor-draft'), null, '不该造出第二块');
    const tabs = [...ui.doc.querySelectorAll('#edTabs .ed-tab')].map((t) => t.textContent);
    assert.equal(tabs.length, 2, tabs.join(' / '));
  });
});

describe('触屏：能打字的框里长按走系统菜单；状态栏不提 Ctrl+S', { skip: JSDOM_SKIP }, () => {
  test('手指长按对话输入框：不弹我们的菜单、不拦默认动作；鼠标右键照旧是我们的菜单', () => {
    const ui = phone(['view.js']);
    const input = ui.doc.getElementById('input');
    input.dispatchEvent(new ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    const ev = new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 });
    input.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ui.doc.querySelector('.ctx-menu'), null);
    input.dispatchEvent(new ui.window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
    assert.ok(ui.rightClick(input));
  });

  test('手机、平板上状态栏写「● 未保存」，不带（Ctrl+S）；桌面带', async () => {
    const ui = phone();
    ui.post({ type: 'editorOpen', file: file('chapters/001-楔子.md', '第一章', { kind: 'chapter' }) });
    const area = ui.doc.getElementById('edArea');
    const state = () => ui.doc.getElementById('edStatusSave').textContent;
    area.value = '第一章，改了';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    await wait();
    assert.equal(state(), '● 未保存（Ctrl+S）');
    ui.window.matchMedia = TOUCH;
    area.value = '第一章，又改了';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    await wait();
    assert.equal(state(), '● 未保存');
  });
});

describe('「打开这一章」不要并排的那一份', { skip: JSDOM_SKIP }, () => {
  test('工程页点章节名：手机、宽屏的独立版都带 beside: false（P2：点章节默认只开正文）；插件形态不带', () => {
    const label = (ui) =>
      [...ui.doc.querySelectorAll('#projectBody .row-plot:not(.row-architecture) .row-label')].find((l) => l.textContent.includes('夜访'));
    const narrowUi = phone(['view.js']);
    narrowUi.post({ type: 'project', tree: sampleTree() });
    narrowUi.clickEl(label(narrowUi));
    assert.equal(narrowUi.last('openChapter').beside, false);

    const wideUi = mount({ body: 'standalone', scripts: ['view.js'], url: URL });
    wideUi.post({ type: 'state', state: viewState() });
    wideUi.post({ type: 'project', tree: sampleTree() });
    wideUi.clickEl(label(wideUi));
    assert.equal(wideUi.last('openChapter').beside, false);

    const pluginUi = mount({ scripts: ['view.js'] });
    pluginUi.post({ type: 'state', state: viewState() });
    pluginUi.post({ type: 'project', tree: sampleTree() });
    pluginUi.clickEl(label(pluginUi));
    assert.equal('beside' in pluginUi.last('openChapter'), false);
  });
});
