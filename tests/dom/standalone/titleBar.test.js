/**
 * 编辑器标题栏（独立版工作台 2026-12-14 P2，`editor/titleBar.ts`）：标签下面一条，原来的章节条与工具栏合成的。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 角色卡这类文件 | 只有名字与「⋯」：没有 ‹ ›、状态、分段、主按钮 |
 * | 第 2 章正文 | ‹ › 、章名、状态「未同步」、字数 / 目标、「正文｜细纲｜草稿」正文亮着、主按钮「同步 ▾」 |
 * | 主按钮 | 有正文是「同步」（发 `chapterAction finalize`，提示写调用次数）；还没有正文是「写这一章」，细纲没排好置灰 |
 * | 「▾」 | 同步、接着写、重写（隔离旧稿），右边写调用次数，没细纲时重写置灰；「同步前先判断改动」打 ✓、点了发 `setSyncJudge` |
 * | 生成中 | 主按钮置灰 |
 * | 分段 | 细纲已经有就原位换（`openEditor` 带 `replace`），还没有就 `openPlot` 带 `pane`；草稿 `openDraft` 带 `pane`；开着的草稿认得出是哪一章 |
 * | 「⋯」 | 预览、并排打开细纲、加批注、批注面板、一键排版、半角转全角、段落格式、历史版本、存档点、还原、外部打开、另存为；「并排打开细纲」开到第二块 |
 * | 宽屏去掉「保存」 | 原来工具栏那几颗都还在 DOM 里（窄屏「⋯」要列），宽屏上藏起来 |
 * | 章节索引更新 | 字数、状态跟着变 |
 * | 没有系统程序（容器里） | 「⋯」里没有「外部打开」，别的项一个不少 |
 *
 * 上一章 / 下一章在 chapterNav.test.js；窄屏只露 ‹ ›、章名、状态与主按钮在 mobileNav.test.js。
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, file, sampleTree, sampleChapterIndex } = require('../../helpers/dom');

/** 页面那一侧（jsdom 的 window）造的对象原型不是这边的：比之前过一道 JSON。 */
const plain = (o) => JSON.parse(JSON.stringify(o));

describe('编辑器标题栏', { skip: JSDOM_SKIP }, () => {
  let ui;
  const bar = () => ui.doc.getElementById('edToolbar');
  const part = (sel) => bar().querySelector(sel);
  const shown = (sel) => !part(sel).classList.contains('hidden');
  const crumb = () => part('#edPath').textContent;
  const main = () => part('.ed-primary-main');
  const seg = (face) => part(`.ed-seg-btn[data-face="${face}"]`);
  const drop = () => ui.doc.querySelector('.wb-menu-drop');
  const dropItems = () => [...drop().querySelectorAll('.wb-menu-item')];
  const labels = () => dropItems().map((b) => b.querySelector('.wb-menu-label').textContent);
  const item = (label) => dropItems().find((b) => b.querySelector('.wb-menu-label').textContent === label);

  before(() => {
    ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['pointerCapture', 'confirm'] });
    ui.post({ type: 'init', state: { initialized: true, plots: [], models: [], syncJudge: true } });
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
  });

  test('开着角色卡：只有名字与「⋯」', () => {
    ui.post({
      type: 'editorOpen',
      file: file('.novelwarden/characters/林昭.md', '# 林昭', { label: { tag: '角色', title: '林昭', crumbs: [{ label: '角色', dir: '.novelwarden/characters' }, { label: '林昭' }] } }),
    });
    assert.ok(!bar().classList.contains('hidden'));
    assert.ok(!bar().classList.contains('is-chapter'));
    for (const sel of ['.ed-tb-nav', '.ed-tb-meta', '.ed-seg', '.ed-primary']) {
      assert.ok(!shown(sel), `${sel} 不该露`);
    }
    assert.ok(part('.ed-tb-more svg.nf-icon'), '「⋯」是线框稿那套图标');
    assert.match(crumb(), /林昭/);
  });

  test('开着第 2 章的正文：‹ ›、章名、未同步、字数 / 目标、正文亮着、主按钮「同步」', () => {
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '# 入镇\n\n正文') });
    assert.ok(bar().classList.contains('is-chapter'));
    for (const sel of ['.ed-tb-nav', '.ed-tb-meta', '.ed-seg', '.ed-primary']) {
      assert.ok(shown(sel), `${sel} 该露`);
    }
    assert.equal(part('.ed-pill').textContent, '未同步');
    assert.ok(part('.ed-pill').classList.contains('warn'));
    assert.equal(part('.ed-tb-words').textContent, '2980 / 3000 字');
    assert.ok(seg('chapter').classList.contains('active'));
    assert.equal(main().textContent, '同步');
    assert.match(main().title, /预计 3–4 次调用，最多 8 次（/);
    assert.ok(!part('.ed-primary-caret').classList.contains('hidden'));
  });

  test('宽屏去掉「保存」：原来工具栏那几颗还在 DOM 里（窄屏「⋯」要列它们），宽屏上整排藏起来', () => {
    for (const id of ['edSaveBtn', 'edPreviewBtn', 'edRevertBtn', 'edExternalBtn', 'edPlotBtn', 'edDraftBtn']) {
      assert.equal(ui.doc.getElementById(id).parentElement, bar(), id);
    }
    const fs = require('node:fs');
    const path = require('node:path');
    const editorCss = fs.readFileSync(path.join(__dirname, '../../../media/src/css/standalone/editor.css'), 'utf8');
    assert.match(editorCss, /\.ed-toolbar\.ed-titlebar > button\s*\{\s*display:\s*none;/);
  });

  test('点「同步」发 chapterAction finalize', () => {
    ui.clickEl(main());
    const sent = ui.last('chapterAction');
    assert.deepEqual({ plotRelPath: sent.plotRelPath, action: sent.action }, { plotRelPath: 'chapters/002-入镇.md', action: 'finalize' });
  });

  test('「▾」：同步、接着写、重写（没细纲置灰），写调用次数；「同步前先判断改动」打 ✓、点了发 setSyncJudge', () => {
    ui.clickEl(part('.ed-primary-caret'));
    assert.ok(drop(), '下拉没开');
    assert.deepEqual(labels(), ['同步', '接着写', '重写（隔离旧稿）', '同步前先判断改动']);
    assert.match(item('接着写').querySelector('.wb-menu-note').textContent, /预计 1 次调用/);
    assert.equal(item('重写（隔离旧稿）').disabled, true, '第 2 章没有细纲：重写没有依据');
    assert.equal(item('同步前先判断改动').getAttribute('aria-checked'), 'true');
    ui.clickEl(item('接着写'));
    assert.equal(ui.last('chapterAction').action, 'continue');
    assert.equal(drop(), null, '点了就收');
    ui.clickEl(part('.ed-primary-caret'));
    ui.clickEl(item('同步前先判断改动'));
    assert.deepEqual(plain(ui.last('setSyncJudge')), { type: 'setSyncJudge', enabled: false });
  });

  test('生成中：主按钮置灰', () => {
    ui.post({ type: 'busy', value: true });
    assert.equal(main().disabled, true);
    ui.post({ type: 'busy', value: false });
    assert.equal(main().disabled, false);
  });

  test('还没有细纲：点「细纲」请后端按模板建一份、开在这一块，原位换掉没改过的正文', () => {
    ui.clickEl(seg('plot'));
    assert.deepEqual(plain(ui.last('openPlot')), { type: 'openPlot', path: 'chapters/002-入镇.md', pane: 'main', replace: 'chapters/002-入镇.md' });
  });

  test('点「草稿」：openDraft 带 pane；开着的草稿认得出是哪一章，「草稿」亮着、‹ › 不露', () => {
    ui.clickEl(seg('draft'));
    assert.deepEqual(plain(ui.last('openDraft')), { type: 'openDraft', path: 'chapters/002-入镇.md', pane: 'main', replace: 'chapters/002-入镇.md' });
    const tree = sampleTree();
    const chapters = sampleChapterIndex(tree.plots).map((c, i) => ({ ...c, draftPath: tree.plots[i].draftPath || undefined }));
    ui.post({ type: 'chapterIndex', chapters });
    ui.post({ type: 'editorOpen', file: file('drafts/002-入镇.md', '草稿'), replace: 'chapters/002-入镇.md' });
    assert.ok(bar().classList.contains('is-chapter'));
    assert.ok(seg('draft').classList.contains('active'));
    assert.ok(!shown('.ed-tb-nav'));
    // 回正文：原位换回去。
    ui.clickEl(seg('chapter'));
    assert.deepEqual(plain(ui.last('openEditor')), { type: 'openEditor', path: 'chapters/002-入镇.md', pane: 'main', replace: 'drafts/002-入镇.md' });
  });

  test('第 4 章只有细纲：主按钮「写这一章」、没有 ▾；正文、草稿置灰；点了发 chapterAction write', () => {
    ui.post({ type: 'editorOpen', file: file('.novelwarden/summaries/004-北行.md', '# 第4章 北行') });
    assert.ok(seg('plot').classList.contains('active'));
    assert.equal(part('.ed-pill').textContent, '未写');
    assert.ok(!shown('.ed-tb-words'));
    assert.equal(main().textContent, '写这一章');
    assert.match(main().title, /预计 1 次调用/);
    assert.ok(part('.ed-primary-caret').classList.contains('hidden'));
    assert.equal(seg('chapter').disabled, true);
    assert.equal(seg('draft').disabled, true);
    ui.clickEl(main());
    assert.equal(ui.last('chapterAction').action, 'write');
  });

  test('第 3 章：细纲已经有就原位换（openEditor 带 replace）', () => {
    ui.post({ type: 'editorOpen', file: file('chapters/003-夜访.md', '# 夜访\n\n正文') });
    ui.clickEl(seg('plot'));
    assert.deepEqual(plain(ui.last('openEditor')), { type: 'openEditor', path: '.novelwarden/summaries/003-夜访.md', pane: 'main', replace: 'chapters/003-夜访.md' });
  });

  test('「⋯」：预览、并排打开细纲、批注、排版、历史版本、存档点、还原、外部打开、另存为；「并排打开细纲」开到第二块', () => {
    ui.clickEl(part('.ed-tb-more'));
    assert.ok(drop(), '「⋯」没开');
    assert.deepEqual(labels(), [
      '预览 Markdown', '并排打开细纲',
      '加批注…', '批注面板',
      '一键排版', '半角标点转全角', '段落格式',
      '历史版本…', '存档点…',
      '还原（放弃修改）', '外部打开', '另存为…',
    ]);
    assert.ok(item('段落格式').querySelector('.wb-menu-arrow'), '段落格式有子菜单');
    ui.clickEl(item('并排打开细纲'));
    const open = ui.last('openEditor');
    assert.deepEqual({ path: open.path, pane: open.pane }, { path: '.novelwarden/summaries/003-夜访.md', pane: 'draft' });
  });

  test('「⋯」里「外部打开」就是点工具栏原来那一颗', () => {
    ui.clickEl(part('.ed-tb-more'));
    ui.clickEl(item('外部打开'));
    assert.deepEqual(plain(ui.last('openExternal')), { type: 'openExternal', path: 'chapters/003-夜访.md' });
  });

  test('章节索引更新（写完了一章）：字数、状态跟着变', () => {
    const tree = sampleTree();
    tree.plots[2].wordCount = 3100;
    tree.plots[2].targetWords = 3000;
    tree.plots[2].stage = 'unsynced';
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex(tree.plots) });
    assert.equal(part('.ed-tb-words').textContent, '3100 / 3000 字');
    assert.equal(part('.ed-pill').textContent, '未同步');
  });
});

describe('编辑器标题栏：服务那台机器没有系统程序（容器里）', { skip: JSDOM_SKIP }, () => {
  test('「⋯」里没有「外部打开」，前后几项照旧', () => {
    const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['pointerCapture', 'confirm'], systemOpen: false });
    ui.post({ type: 'init', state: { initialized: true, plots: [], models: [], syncJudge: true } });
    ui.post({ type: 'chapterIndex', chapters: sampleChapterIndex() });
    ui.post({ type: 'editorOpen', file: file('chapters/002-入镇.md', '# 入镇\n\n正文') });
    ui.clickEl(ui.doc.querySelector('#edToolbar .ed-tb-more'));
    const labels = [...ui.doc.querySelectorAll('.wb-menu-drop .wb-menu-label')].map((n) => n.textContent);
    assert.deepEqual(labels.slice(-3), ['存档点…', '还原（放弃修改）', '另存为…']);
  });
});
