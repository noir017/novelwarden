/**
 * 工程页「查看改动影响」弹窗（`media/src/view/impactPreview.ts`）DOM 回归。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 入口 | 章节（已写）、细纲（未写正文）、角色、设定（含待完善设定）右键都有「查看改动影响」，且不破坏既有菜单顺序 |
 * | 分区与原因 | 分别渲染已写正文、计划细纲、相关档案三区，标明直接关联与弱关联及关联原因 |
 * | 局限说明 | 渲染告警（缺细纲/未同步）、截断提示（dropped > 0）、盲区说明（缺细纲章、隐含提及与关键词） |
 * | 点击打开 | 点已写正文、计划细纲或相关档案，发 openFile 打开原文件并关闭弹窗 |
 * | 认请求与校验 | 换起始章号/上限发新 requestId，忽略过期响应；非法输入就地报错不发请求；Esc 关闭后忽略迟到消息 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree } = require('../../helpers/dom');

const LIN = '.novelwarden/characters/林昭.md';
const TOWN = '.novelwarden/lore/青崖镇.md';
const THIN = '.novelwarden/lore/天机阁.md';

const tree = () => {
  const t = sampleTree();
  t.lore = [{ kind: 'file', label: '青崖镇', relPath: TOWN, detail: '偏僻小镇' }];
  t.loreByEntry = {
    [TOWN]: { chapters: [3], detail: '第 3 章', updatedThrough: 0, pending: 0, keywords: [], changes: 0, hidden: 0, revealed: 0 },
  };
  t.loreThin = [{ name: '天机阁', category: '宗门', chapters: [4], detail: '第 4 章起要用 · 只有一句话', relPath: THIN }];
  return t;
};

const REPORT = {
  target: { kind: 'chapter', relPath: 'chapters/002-交手.txt', label: '第 2 章《交手》', title: '交手', no: 2 },
  after: 2,
  limit: 2,
  warnings: ['⚠ 第 2 章正文还没同步：下面基于写之前的计划细纲，先 sync chapter=2 再查更准。'],
  links: ['出场：林昭、沈青', '状态变更：林昭', '叙事线：「夺牌」、〈青玉佩〉'],
  written: {
    items: [
      {
        no: 3,
        title: '客栈',
        relPath: 'chapters/003-客栈.txt',
        zone: 'written',
        state: '已同步',
        strong: true,
        reasons: ['继承「林昭」第 2 章之后的处境', '同伏笔〈青玉佩〉回收：客栈亮牌'],
      },
      {
        no: 4,
        title: '渡江',
        relPath: 'chapters/004-渡江.txt',
        zone: 'written',
        state: '待同步',
        strong: false,
        reasons: ['出场：林昭'],
      },
    ],
    dropped: 1,
  },
  planned: {
    items: [
      {
        no: 5,
        title: '北行',
        relPath: '.novelwarden/summaries/005-北行.md',
        zone: 'planned',
        state: '计划',
        strong: true,
        reasons: ['同线「夺牌」推进：北行截杀'],
      },
    ],
    dropped: 2,
  },
  archives: {
    items: [
      {
        kind: 'character',
        name: '林昭',
        label: '角色卡「林昭」',
        relPath: LIN,
        note: '已读到第 4 章（不早于第 2 章）：卡里可能写着按改动之前算的结论',
      },
    ],
    dropped: 0,
  },
  blind: {
    facts: 2,
    keywords: ['林昭', '青玉佩'],
    missingPlots: [6],
  },
};

describe('查看改动影响 · 工程页弹窗', { skip: JSDOM_SKIP }, () => {
  let ui;
  let req;
  const rowWith = (text) => [...ui.doc.querySelectorAll('#projectBody .row')].find((n) => n.textContent.includes(text));
  const $ = (sel) => ui.doc.querySelector(sel);
  const $$ = (sel) => [...ui.doc.querySelectorAll(sel)];
  const isOpen = () => !ui.doc.getElementById('providerModal').classList.contains('hidden') && !!$('#providerModalBody .ip-panel');

  before(() => {
    ui = mount();
    ui.post({ type: 'project', tree: tree() });
  });

  test('四类对象右键菜单均有「查看改动影响」', () => {
    for (const name of ['入镇', '北行', '林昭', '青崖镇']) {
      const items = ui.itemsOf(ui.rightClick(rowWith(name)));
      assert.ok(items.includes('查看改动影响'), `${name}: ${JSON.stringify(items)}`);
      ui.closeMenu();
    }
  });

  test('计划细纲行触发 kind=plot，角色/设定行触发 after=0', () => {
    ui.pick(ui.rightClick(rowWith('北行')), '查看改动影响');
    const plotReq = ui.last('requestImpactPreview');
    assert.equal(plotReq.target.kind, 'plot');
    assert.equal(plotReq.target.no, 4);
    assert.equal(plotReq.after, 4);

    ui.pick(ui.rightClick(rowWith('林昭')), '查看改动影响');
    const charReq = ui.last('requestImpactPreview');
    assert.equal(charReq.target.kind, 'character');
    assert.equal(charReq.target.relPath, LIN);
    assert.equal(charReq.after, 0);

    ui.pick(ui.rightClick(rowWith('青崖镇')), '查看改动影响');
    const loreReq = ui.last('requestImpactPreview');
    assert.equal(loreReq.target.kind, 'lore');
    assert.equal(loreReq.target.relPath, TOWN);
    assert.equal(loreReq.after, 0);
  });

  test('已写章节行打开弹窗并渲染三区、强弱关联、告警、截断与盲区说明', () => {
    ui.pick(ui.rightClick(rowWith('入镇')), '查看改动影响');
    req = ui.last('requestImpactPreview');
    assert.ok(isOpen());
    assert.equal(req.target.kind, 'chapter');
    assert.match($('#providerModalTitle').textContent, /^改动影响 · /);

    // 别的 requestId 不认
    ui.post({ type: 'impactPreview', requestId: 'stale-req', target: req.target, report: REPORT });
    assert.equal($('.ip-written'), null);

    // 自己的 requestId 完整渲染
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, report: REPORT });
    assert.ok($('.ip-warnings').textContent.includes('还没同步'));
    assert.ok($('.ip-written .bp-group-head').textContent.includes('已写正文'));
    assert.ok($('.ip-planned .bp-group-head').textContent.includes('计划细纲'));
    assert.ok($('.ip-archives .bp-group-head').textContent.includes('相关档案'));
    assert.equal(
      $('.ip-written .bp-group-head').textContent,
      '已写正文（只读核对） · 共 3 章（已展示 2 章：直接关联 1 · 弱关联 1）'
    );
    assert.equal(
      $('.ip-planned .bp-group-head').textContent,
      '计划细纲（可先调整） · 共 3 章（已展示 1 章：直接关联 1 · 弱关联 0）'
    );

    const writtenItems = $$('.ip-written .ip-item');
    assert.equal(writtenItems.length, 2);
    assert.equal(writtenItems[0].dataset.strength, 'strong');
    assert.ok(writtenItems[0].textContent.includes('直接关联'));
    assert.ok(writtenItems[0].textContent.includes('同伏笔〈青玉佩〉回收'));
    assert.equal(writtenItems[1].dataset.strength, 'weak');
    assert.ok(writtenItems[1].textContent.includes('弱关联'));
    assert.ok(writtenItems[1].textContent.includes('出场：林昭'));

    assert.ok($('.ip-written .ip-dropped').textContent.includes('另有 1 章未列出'));
    assert.ok($('.ip-planned .ip-dropped').textContent.includes('另有 2 章未列出'));

    const blindText = $('.ip-blind').textContent;
    assert.ok(blindText.includes('隐含提及'));
    assert.ok(blindText.includes('第 6 章'));
    assert.ok(blindText.includes('林昭、青玉佩'));
  });

  test('点击条目打开原文件并关闭弹窗', () => {
    $('.ip-written .ip-item').click();
    assert.equal(ui.last('openFile').path, 'chapters/003-客栈.txt');
    assert.ok(!isOpen());

    // 再开一次测点击计划细纲与档案
    ui.pick(ui.rightClick(rowWith('入镇')), '查看改动影响');
    req = ui.last('requestImpactPreview');
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, report: REPORT });
    $('.ip-planned .ip-item').click();
    assert.equal(ui.last('openFile').path, '.novelwarden/summaries/005-北行.md');
    assert.ok(!isOpen());

    ui.pick(ui.rightClick(rowWith('入镇')), '查看改动影响');
    req = ui.last('requestImpactPreview');
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, report: REPORT });
    $('.ip-archives .ip-item').click();
    assert.equal(ui.last('openFile').path, LIN);
    assert.ok(!isOpen());
  });

  test('改筛选条件重查、非法参数本地拦截、错误态与 Esc 关闭', () => {
    ui.pick(ui.rightClick(rowWith('入镇')), '查看改动影响');
    req = ui.last('requestImpactPreview');
    $('.ip-after').value = '5';
    $('.ip-limit').value = '10';
    $$('#providerModalBody button').find((b) => b.textContent === '刷新').click();
    const next = ui.last('requestImpactPreview');
    assert.notEqual(next.requestId, req.requestId);
    assert.equal(next.after, 5);
    assert.equal(next.limit, 10);

    // 非法输入不发请求
    $('.ip-limit').value = '0';
    $$('#providerModalBody button').find((b) => b.textContent === '刷新').click();
    assert.equal(ui.last('requestImpactPreview').requestId, next.requestId);
    assert.equal($('.ip-panel .bp-error').textContent, '每组上限要是 ≥ 1 的整数。');

    // 后端 error 照实显示，Esc 关闭后迟到消息不画
    $('.ip-limit').value = '10';
    $$('#providerModalBody button').find((b) => b.textContent === '刷新').click();
    req = ui.last('requestImpactPreview');
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, error: '没算出改动影响：坏了' });
    assert.equal($('.ip-panel .bp-error').textContent, '没算出改动影响：坏了');

    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(!isOpen());
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, report: REPORT });
    assert.equal($('#providerModalBody .ip-panel'), null);
  });

  test('未截断时组头直接展示总数与直接/弱关联数，无「已展示」前缀', () => {
    ui.pick(ui.rightClick(rowWith('入镇')), '查看改动影响');
    req = ui.last('requestImpactPreview');
    const fullReport = {
      ...REPORT,
      written: { ...REPORT.written, dropped: 0 },
      planned: { ...REPORT.planned, dropped: 0 },
    };
    ui.post({ type: 'impactPreview', requestId: req.requestId, target: req.target, report: fullReport });
    assert.equal(
      $('.ip-written .bp-group-head').textContent,
      '已写正文（只读核对） · 2 章（直接关联 1 · 弱关联 1）'
    );
    assert.equal(
      $('.ip-planned .bp-group-head').textContent,
      '计划细纲（可先调整） · 1 章（直接关联 1 · 弱关联 0）'
    );
    ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
});
