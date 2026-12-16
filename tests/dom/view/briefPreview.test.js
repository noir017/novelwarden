/**
 * 工程页章节行右键「预览写前简报」弹窗（`media/src/view/briefPreview.ts`）。简报由后端推来（`briefPreview`），这里按消息造；
 * 前端只发 `requestBriefPreview`，什么都不写。
 *
 * | 用例组 | 钉的是什么 |
 * |---|---|
 * | 入口 | 章节行右键里「预览写前简报」紧跟「进入这一章」；点了开弹窗（标题带这一行的说法）、发 `requestBriefPreview`（章号、requestId）、先说「正在拼…」 |
 * | 画 | 摘要行「简报 X / Y 字 · 前文正文另 Z 字 · N 块」+「复制全文」「刷新」；块表一块一行（前文正文标独立预算）；「省略」「相关对象」逐行、空的说一句；全文原样 |
 * | 认请求 | 别的 requestId 不认；「刷新」换一个 requestId 再要，旧的回来不认 |
 * | 出错 | 只有 error 时照实说，给「再试一次」 |
 * | 复制 | 「复制全文」写进剪贴板的是原样全文 |
 * | 关 | Esc / × 关，之后到的消息不画；别的弹窗中途占了这一层时不往上画 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree, viewState } = require('../../helpers/dom');

const plain = (x) => JSON.parse(JSON.stringify(x));

const TEXT = [
  '# 第 1 章写前简报（只看第 1 章之前，防剧透）',
  '目标：第 1 章《楔子》｜细纲：plot:1（已同步）｜正文：已有 300 字',
  '',
  '## 文风指南',
  '#### 句式',
  '短句为主。',
  '',
  '## 本章细纲',
  '梗概：雨夜入镇。',
  '',
  '## 相关对象（按需补查，一轮并发 read）',
  '- character:李叔',
  '',
  '## 省略',
  '- 相关人物：1 条降级为要点（超出字数预算 12000）；补查：read character:名',
].join('\n');

const PREVIEW = {
  chapter: 1,
  text: TEXT,
  maxChars: 12000,
  used: TEXT.length - 40,
  ownChars: 40,
  sections: [
    { title: '切片头', chars: 70 },
    { title: '文风指南', chars: 30 },
    { title: '上一章全文', chars: 40, own: true },
    { title: '本章细纲', chars: 20 },
    { title: '相关对象', chars: 30 },
    { title: '省略', chars: 50 },
  ],
  omitted: ['相关人物：1 条降级为要点（超出字数预算 12000）；补查：read character:名'],
  related: ['character:李叔'],
};

function harness() {
  const ui = mount();
  const $ = (sel) => ui.doc.querySelector(sel);
  const $$ = (sel) => [...ui.doc.querySelectorAll(sel)];
  const modal = () => ui.doc.getElementById('providerModal');
  const plotRow = (text) => $$('#projectBody .row-plot:not(.row-architecture)').find((n) => n.textContent.includes(text));
  const h = {
    ui,
    $,
    $$,
    modal,
    isOpen: () => !modal().classList.contains('hidden') && !!$('#providerModalBody .bp-panel'),
    menuOf: (text) => ui.itemsOf(ui.rightClick(plotRow(text))),
    open(text = '楔子') {
      ui.pick(ui.rightClick(plotRow(text)), '预览写前简报');
      return ui.last('requestBriefPreview');
    },
    reply(requestId, extra = {}) {
      ui.post({ type: 'briefPreview', requestId, chapter: 1, preview: PREVIEW, ...extra });
    },
    btn: (label) => $$('#providerModalBody button').find((b) => b.textContent === label),
    esc() {
      ui.doc.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    },
  };
  ui.post({ type: 'state', state: viewState() });
  ui.post({ type: 'project', tree: sampleTree() });
  return h;
}

describe('预览写前简报 · 入口与画法', { skip: JSDOM_SKIP }, () => {
  let h;
  let req;
  before(() => {
    h = harness();
  });

  test('章节行右键里有「预览写前简报」，紧跟「进入这一章」；没写正文的章也有', () => {
    const items = h.menuOf('楔子');
    assert.equal(items[items.indexOf('进入这一章') + 1], '预览写前简报', JSON.stringify(items));
    h.ui.closeMenu();
    assert.ok(h.menuOf('北行').includes('预览写前简报'));
    h.ui.closeMenu();
  });

  test('点了开弹窗、发 requestBriefPreview（章号与 requestId），先说「正在拼…」', () => {
    req = h.open();
    assert.ok(h.isOpen());
    assert.equal(h.$('#providerModalTitle').textContent, '写前简报预览 · 第 1 章《楔子》');
    assert.equal(req.chapter, 1);
    assert.match(req.requestId, /^brief-/);
    assert.equal(h.$('.bp-status').textContent, '正在拼第 1 章的写前简报…');
  });

  test('别的 requestId 不认', () => {
    h.reply('someone-else');
    assert.ok(h.$('.bp-status'), '被别人的回复画掉了');
    assert.equal(h.$('.bp-sections'), null);
  });

  test('摘要行：预算内字数 / 预算、前文正文另算、几块；末尾「复制全文」「刷新」', () => {
    h.reply(req.requestId);
    assert.equal(h.$('.bp-sum-text').textContent, `简报 ${PREVIEW.used} / 12000 字 · 前文正文另 40 字 · 6 块`);
    assert.ok(!h.$('.bp-sum-text').classList.contains('over-budget'));
    assert.ok(h.btn('复制全文') && h.btn('刷新'));
    assert.match(h.$('.bp-lead').textContent, /只传章号调 brief 拿到的原样/);
  });

  test('块表：一块一行、块名与字数，前文正文标独立预算', () => {
    const rows = h.$$('.bp-sections li').map((li) => [
      li.querySelector('.label').textContent,
      li.querySelector('.chars').textContent,
      li.classList.contains('is-own'),
    ]);
    assert.deepEqual(rows, [
      ['切片头', '70 字', false],
      ['文风指南', '30 字', false],
      ['上一章全文', '40 字', true],
      ['本章细纲', '20 字', false],
      ['相关对象', '30 字', false],
      ['省略', '50 字', false],
    ]);
    assert.equal(h.$('.bp-sections li.is-own .note').textContent, '独立预算，不占字数预算');
  });

  test('「省略」「相关对象」逐行；全文原样放在 <pre> 里', () => {
    assert.equal(h.$('.bp-omitted .bp-group-head').textContent, '省略 · 1 条');
    assert.deepEqual(h.$$('.bp-omitted li').map((li) => li.textContent), PREVIEW.omitted);
    assert.equal(h.$('.bp-related .bp-group-head').textContent, '相关对象 · 1 条');
    assert.deepEqual(h.$$('.bp-related li').map((li) => li.textContent), PREVIEW.related);
    assert.equal(h.$('.bp-full pre.bp-text').textContent, TEXT);
    assert.equal(h.$('.bp-full').open, true);
  });

  test('「复制全文」写进剪贴板的是原样全文', async () => {
    const copied = [];
    h.ui.window.navigator.clipboard = { writeText: (s) => (copied.push(s), Promise.resolve()) };
    h.ui.clickEl(h.btn('复制全文'));
    await h.ui.flush();
    assert.deepEqual(copied, [TEXT]);
  });

  test('「刷新」换一个 requestId 再要；旧的回来不认', () => {
    const old = req.requestId;
    h.ui.clickEl(h.btn('刷新'));
    const next = h.ui.last('requestBriefPreview');
    assert.notEqual(next.requestId, old);
    assert.deepEqual(plain({ ...next, requestId: '' }), { type: 'requestBriefPreview', requestId: '', chapter: 1 });
    h.reply(old);
    assert.ok(h.$('.bp-status'), '旧回复画上去了');
    h.reply(next.requestId, { preview: { ...PREVIEW, omitted: [], related: [] } });
    assert.equal(h.$('.bp-omitted .bp-empty').textContent, '这一章没有降级或省略什么。');
    assert.equal(h.$('.bp-related .bp-empty').textContent, '没有要另外补查的对象。');
  });

  test('只有 error：照实说，给「再试一次」', () => {
    h.ui.clickEl(h.btn('刷新'));
    const r = h.ui.last('requestBriefPreview');
    h.ui.post({ type: 'briefPreview', requestId: r.requestId, chapter: 1, error: '没拼出第 1 章的写前简报：读不到' });
    assert.equal(h.$('.bp-error').textContent, '没拼出第 1 章的写前简报：读不到');
    assert.ok(h.btn('再试一次'));
  });

  test('Esc 关；之后到的消息不画', () => {
    h.ui.clickEl(h.btn('再试一次'));
    const r = h.ui.last('requestBriefPreview');
    h.esc();
    assert.ok(h.modal().classList.contains('hidden'));
    h.reply(r.requestId);
    assert.ok(h.modal().classList.contains('hidden'));
    assert.equal(h.$('.bp-panel'), null);
  });

  test('× 关；别的弹窗中途占了这一层（存档点）时不往上画', () => {
    const r = h.open();
    h.ui.clickEl(h.$('#providerModalClose'));
    assert.ok(h.modal().classList.contains('hidden'));
    const again = h.open();
    h.ui.clickEl(h.$('#projectTabs [data-form="checkpoints"]'));
    assert.ok(h.$('#providerModalBody .cp-panel'), '存档点没开');
    h.reply(again.requestId);
    assert.equal(h.$('.bp-panel'), null);
    assert.ok(h.$('#providerModalBody .cp-panel'));
    void r;
  });
});
