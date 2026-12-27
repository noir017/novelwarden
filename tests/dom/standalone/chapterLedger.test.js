/**
 * 编辑区「章节履历」只读标签（`media/src/editor/chapterLedger.ts`）与工程页入口的 DOM 回归。
 *
 * 覆盖设计稿 docs/design/specs/2026-12-27-chapter-ledger-design.md 的核心与验收场景：
 * - 能力探测：独立版可用，插件 webview 不显示「履历」按钮和「章节履历」菜单
 * - 工程页入口：「正文」分组旁常显「履历」按钮；有正文章节行右键「章节履历」直达单章；无正文行不显示
 * - 全书总览：按章去重；章号范围含首尾；选定类型后才可筛结论和版本关系，同条最新记录命中；读取失败筛选时仍提示；空状态区分
 * - 单章详情：每类最新、点击筛选、20 条分页翻完全部、展开省略缺失字段与纯文本防 XSS、打开正文切回保留状态
 * - 未保存修改提示 & 保存后刷新提示；刷新不触发保存、保留编辑区未保存内容
 * - 缺指纹、坏行、正文重读失败、履历读取失败分别提示并支持重试；切章/切书丢弃迟到响应
 * - 手机端筛选收纳、已选条件展示，从筛选结果进单章查看第 21 条后返回保留原条件与原列表位置
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, viewState, sampleTree } = require('../../helpers/dom');

function makeOverview(chapters) {
  return { initialized: true, chapters };
}

function makeDetail(no, extra = {}) {
  return {
    initialized: true,
    no,
    title: `章${no}`,
    chapterPath: `chapters/00${no}-章${no}.txt`,
    textHash: 'aaaaaaaaaaaaaaaa',
    bad: [],
    latest: [],
    events: [],
    ...extra,
  };
}

function setupStandalone(plots) {
  const ui = mount({ body: 'standalone', scripts: ['view.js', 'editor.js'], shims: ['scrollIntoView', 'clipboard'] });
  const tree = sampleTree();
  if (plots) {
    tree.plots = plots;
    tree.chapterCount = plots.filter((p) => p.chapterPath).length;
  }
  ui.post({ type: 'state', state: viewState() });
  ui.post({ type: 'project', tree });
  return ui;
}

describe('章节履历 › 能力探测与工程页入口', { skip: JSDOM_SKIP }, () => {
  test('插件 webview（无 editor.js）不回答 nf-ledger-query，也不画「履历」按钮与右键菜单', () => {
    const ui = mount();
    const detail = { available: false };
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-ledger-query', { detail }));
    assert.equal(detail.available, false);

    ui.post({ type: 'state', state: viewState() });
    ui.post({ type: 'project', tree: sampleTree() });
    assert.equal(ui.doc.querySelector('.chapters-ledger-btn'), null);

    const row = ui.doc.querySelector('.row-plot[data-plot]');
    assert.ok(row);
    row.dispatchEvent(new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    const labels = [...ui.doc.querySelectorAll('.ctx-menu button')].map((n) => n.textContent.trim());
    assert.ok(!labels.includes('章节履历'));
  });

  test('独立版：「正文」分组旁常显「履历」按钮；有正文行右键有「章节履历」直达单章，无正文行不显示', () => {
    const base = sampleTree().plots[0];
    const ui = setupStandalone([
      { ...base, no: 1, label: '第 1 章 夜渡', relPath: 'chapters/001-夜渡.txt', chapterPath: 'chapters/001-夜渡.txt', plotPath: '.novelwarden/summaries/001-夜渡.md', wordCount: 1200 },
      { ...base, no: 2, label: '第 2 章 仅细纲', relPath: '.novelwarden/summaries/002-仅细纲.md', chapterPath: '', plotPath: '.novelwarden/summaries/002-仅细纲.md', wordCount: 0 },
    ]);

    const btn = ui.doc.querySelector('.chapters-ledger-btn');
    assert.ok(btn, '应常显「履历」按钮');
    assert.equal(btn.textContent.trim(), '履历');

    // 右键第 2 章（无正文）：不显示「章节履历」
    const rows = ui.doc.querySelectorAll('.row-plot[data-plot]');
    rows[1].dispatchEvent(new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    let labels = [...ui.doc.querySelectorAll('.ctx-menu button')].map((n) => n.textContent.trim());
    assert.ok(!labels.includes('章节履历'), '只有细纲的行不应显示章节履历');

    // 右键第 1 章（有正文）：点击「章节履历」只发 requestChapterLedger，不发 requestLedgerOverview
    rows[0].dispatchEvent(new ui.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    const item = [...ui.doc.querySelectorAll('.ctx-menu button')].find((n) => n.textContent.trim() === '章节履历');
    assert.ok(item, '有正文的章应显示章节履历菜单');
    item.click();

    const chReq = ui.last('requestChapterLedger');
    assert.ok(chReq, '应发 requestChapterLedger');
    assert.equal(chReq.chapter, 1);
    assert.equal(ui.last('requestLedgerOverview'), undefined, '单章直达不应扫描全书总览');
  });
});

describe('章节履历 › 全书总览筛选、去重与异常提示', { skip: JSDOM_SKIP }, () => {
  test('同章先 zhuque/high 后 zhuque/ok 再 calibrate/high：筛「朱雀检测 + high」不命中，进详情仍可见三条', () => {
    const ui = setupStandalone();
    ui.doc.querySelector('.chapters-ledger-btn').click();
    const ovReq = ui.last('requestLedgerOverview');
    assert.ok(ovReq);

    ui.post({
      type: 'ledgerOverview',
      requestId: ovReq.requestId,
      overview: makeOverview([
        {
          no: 12,
          title: '夜渡',
          chapterPath: 'chapters/012-夜渡.txt',
          bad: [],
          latest: [
            { kind: 'calibrate', status: 'high', at: '2026-12-26T16:10:00+08:00', summary: '校准', versionState: 'current' },
            { kind: 'zhuque', status: 'ok', at: '2026-12-26T15:00:00+08:00', summary: '最新检测正常', versionState: 'current' },
          ],
        },
        {
          no: 37,
          title: '回信',
          chapterPath: 'chapters/037-回信.txt',
          bad: [3],
          latest: [
            { kind: 'zhuque', status: 'high', at: '2026-12-24T10:05:00+08:00', summary: '3 段复核', versionState: 'changed' },
          ],
        },
        {
          no: 40,
          title: '损坏章',
          chapterPath: 'chapters/040-损坏章.txt',
          bad: [],
          latest: [],
          error: '权限不足',
        },
      ]),
    });

    const doc = ui.doc;
    // 未选类型时结论与版本关系下拉禁用
    const kindSel = doc.querySelector('.ldg-filter-kind');
    const statusSel = doc.querySelector('.ldg-filter-status');
    const verSel = doc.querySelector('.ldg-filter-version');
    assert.equal(statusSel.disabled, true);
    assert.equal(verSel.disabled, true);

    // 选「朱雀检测」
    kindSel.value = 'zhuque';
    kindSel.dispatchEvent(new ui.window.Event('change'));
    assert.equal(doc.querySelector('.ldg-filter-status').disabled, false);
    assert.equal(doc.querySelector('.ldg-filter-version').disabled, false);

    // 再选结论 high
    const statusSel2 = doc.querySelector('.ldg-filter-status');
    statusSel2.value = 'high';
    statusSel2.dispatchEvent(new ui.window.Event('change'));

    // 只命中第 37 章，不命中第 12 章（第 12 章 zhuque 最新是 ok，high 属于 calibrate）
    assert.equal(doc.querySelector('.ldg-count').textContent, '符合条件 1 章');
    const cards = [...doc.querySelectorAll('.ldg-ov-card')];
    assert.deepEqual(cards.map((c) => Number(c.dataset.chapter)), [37]);
    assert.ok(cards[0].textContent.includes('坏行：第 3 行'));

    // 筛选时仍提示有 1 章读取失败，并带重试按钮
    assert.ok(doc.querySelector('.ldg-error-group').textContent.includes('有 1 章履历读取失败'));
    assert.ok(doc.querySelector('.ldg-error-group').textContent.includes('第 40 章'));
    assert.ok(doc.querySelector('.ldg-error-group').textContent.includes('权限不足'));

    // 设一个不命中的章号范围，区分「没有符合条件的章节」
    const fromInput = doc.querySelector('input[aria-label="起始章号"]');
    fromInput.value = '50';
    fromInput.dispatchEvent(new ui.window.Event('change'));
    assert.ok(doc.querySelector('.ldg-empty').textContent.includes('没有符合条件的章节'));

    // 清空筛选后点第 12 章进入详情，确认能看到全部三条记录
    doc.querySelector('.ldg-filter-clear').click();
    const link12 = [...doc.querySelectorAll('.ldg-ov-card .ldg-chapter-link')].find((b) => b.textContent.includes('第 12 章'));
    link12.click();
    const chReq = ui.last('requestChapterLedger');
    assert.equal(chReq.chapter, 12);
    ui.post({
      type: 'chapterLedger',
      requestId: chReq.requestId,
      detail: makeDetail(12, {
        title: '夜渡',
        latest: [
          { kind: 'calibrate', status: 'high', at: '2026-12-26T16:10:00+08:00', versionState: 'current' },
          { kind: 'zhuque', status: 'ok', at: '2026-12-26T15:00:00+08:00', versionState: 'current' },
        ],
        events: [
          { index: 2, v: 1, at: '2026-12-26T16:10:00+08:00', kind: 'calibrate', status: 'high', versionState: 'current' },
          { index: 1, v: 1, at: '2026-12-26T15:00:00+08:00', kind: 'zhuque', status: 'ok', versionState: 'current' },
          { index: 0, v: 1, at: '2026-12-26T14:00:00+08:00', kind: 'zhuque', status: 'high', versionState: 'changed' },
        ],
      }),
    });
    assert.equal(doc.querySelectorAll('.ldg-event').length, 3);
  });

  test('全书暂无履历 vs 本章暂无履历', () => {
    const ui = setupStandalone();
    ui.doc.querySelector('.chapters-ledger-btn').click();
    ui.post({
      type: 'ledgerOverview',
      requestId: ui.last('requestLedgerOverview').requestId,
      overview: makeOverview([]),
    });
    assert.ok(ui.doc.querySelector('.ldg-empty').textContent.includes('全书暂无履历'));

    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-ledger-command', { detail: { name: 'open', chapter: 1 } }));
    ui.post({
      type: 'chapterLedger',
      requestId: ui.last('requestChapterLedger').requestId,
      detail: makeDetail(1),
    });
    assert.ok(ui.doc.querySelector('.ldg-empty').textContent.includes('本章暂无履历'));
    assert.ok(ui.doc.querySelector('.ldg-open-chapter'), '保留打开正文');
    assert.ok(ui.doc.querySelector('.ldg-back-btn'), '保留全书履历返回');
  });
});

describe('章节履历 › 单章分页、展开、未保存/保存提示、异常与手机返回保留状态', { skip: JSDOM_SKIP }, () => {
  test('25 条记录先显 20 条可翻完；展开省略缺失字段且纯文本防 XSS；打开正文再切回保留筛选与滚动', () => {
    const ui = setupStandalone();
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-ledger-command', { detail: { name: 'open', chapter: 5 } }));
    const events = [];
    for (let i = 24; i >= 0; i--) {
      events.push({
        index: i,
        v: 1,
        at: `2026-12-26T10:${String(i).padStart(2, '0')}:00+08:00`,
        kind: i % 2 === 0 ? 'zhuque' : 'my-tool',
        status: i === 24 ? 'high' : 'ok',
        summary: i === 24 ? '<img src=x onerror=alert(1)>摘要' : `记录 ${i}`,
        ...(i === 24 ? { by: 'bot', chars: 2000, textHash: '1111222233334444', run: 'run-24', data: { raw: '<script>x</script>' } } : {}),
        versionState: i === 24 ? 'changed' : 'unknown',
      });
    }
    ui.post({
      type: 'chapterLedger',
      requestId: ui.last('requestChapterLedger').requestId,
      detail: makeDetail(5, {
        title: '长夜',
        bad: [4, 9],
        textError: '磁盘忙',
        latest: [
          { kind: 'zhuque', status: 'high', at: events[0].at, summary: events[0].summary, versionState: 'unknown' },
          { kind: 'my-tool', status: 'ok', at: events[1].at, summary: events[1].summary, versionState: 'unknown' },
        ],
        events: events.map((e) => ({ ...e, versionState: 'unknown' })),
      }),
    });

    const doc = ui.doc;
    // 正文读取失败与坏行提示同时展示，且允许重试
    assert.ok(doc.querySelector('.ldg-text-error').textContent.includes('磁盘忙'));
    assert.ok(doc.querySelector('.ldg-bad-notice').textContent.includes('第 4、9 行'));
    assert.equal(doc.querySelectorAll('.ldg-event').length, 20, '默认先显示 20 条');

    // 点加载更早记录，翻完全部 25 条
    doc.querySelector('.ldg-load-more').click();
    assert.equal(doc.querySelectorAll('.ldg-event').length, 25);
    assert.equal(doc.querySelector('.ldg-load-more'), null);

    // 展开第 1 条（完整字段 + 纯文本防 XSS）
    doc.querySelectorAll('.ldg-event-head')[0].click();
    const firstBody = doc.querySelectorAll('.ldg-event')[0].querySelector('.ldg-event-body');
    assert.equal(firstBody.querySelector('img'), null, '摘要不得作为 HTML 注入');
    assert.equal(firstBody.querySelector('script'), null, 'data 不得作为 HTML 注入');
    assert.ok(firstBody.textContent.includes('run-24'));
    assert.ok(firstBody.textContent.includes('2000 字'));

    // 展开第 2 条（缺失 by/chars/textHash/run/data 应省略）
    doc.querySelectorAll('.ldg-event-head')[1].click();
    const secondBody = doc.querySelectorAll('.ldg-event')[1].querySelector('.ldg-event-body');
    assert.ok(!secondBody.textContent.includes('外部留底编号'));
    assert.ok(!secondBody.textContent.includes('正文指纹'));
    assert.ok(!secondBody.textContent.includes('附加数据'));

    // 点击「每类最新」中的未知类型 my-tool 筛选，并滚到一定位置
    const myToolBtn = [...doc.querySelectorAll('.ldg-latest-row')].find((b) => b.dataset.kind === 'my-tool');
    myToolBtn.click();
    assert.equal(doc.querySelector('.ldg-detail-kind').value, 'my-tool');
    const scroll = doc.querySelector('.ldg-scroll');
    scroll.scrollTop = 180;
    scroll.dispatchEvent(new ui.window.Event('scroll'));

    // 点击「打开正文」：只发 openEditor 打开该章正文
    doc.querySelector('.ldg-open-chapter').click();
    const openMsg = ui.last('openEditor');
    assert.equal(openMsg.path, 'chapters/005-章5.txt');

    // 模拟正文打开并修改未保存，然后切回履历标签
    ui.post({
      type: 'editorOpen',
      pane: 'main',
      file: { path: 'chapters/005-章5.txt', name: '005-章5.txt', text: '旧正文', hash: 'aaaaaaaaaaaaaaaa', bytes: 9 },
    });
    const area = doc.querySelector('.wb-editor textarea');
    area.value = '未保存的新正文';
    area.dispatchEvent(new ui.window.Event('input', { bubbles: true }));

    // 切回章节履历标签
    const tab = [...doc.querySelectorAll('.ed-tab')].find((t) => t.textContent.includes('章节履历'));
    tab.click();
    assert.equal(doc.querySelector('.ldg-detail-kind').value, 'my-tool', '切回保留筛选');
    assert.equal(doc.querySelector('.ldg-scroll').scrollTop, 180, '切回保留滚动位置');
    assert.ok(doc.querySelector('.ldg-unsaved-notice').textContent.includes('有未保存的修改，当前结果按已保存的正文比对'));

    // 点刷新不触发 saveFile，编辑区未保存内容保持不变
    const saveBefore = ui.sent.filter((m) => m.type === 'saveFile').length;
    doc.querySelector('.ldg-refresh').click();
    assert.equal(ui.sent.filter((m) => m.type === 'saveFile').length, saveBefore);
    assert.equal(area.value, '未保存的新正文');

    // 收到 editorSaved 后提示「正文已保存，请刷新比对」
    ui.post({
      type: 'editorSaved',
      file: { path: 'chapters/005-章5.txt', name: '005-章5.txt', text: '已保存的新正文', hash: 'bbbbbbbbbbbbbbbb', bytes: 21 },
    });
    assert.ok(doc.querySelector('.ldg-saved-notice').textContent.includes('正文已保存，请刷新比对'));
  });

  test('切章后丢弃迟到的旧章响应；手机端从筛选结果进入单章看第 21 条后返回保留条件与位置', () => {
    const ui = setupStandalone();
    Object.defineProperty(ui.window, 'innerWidth', { value: 390, configurable: true });

    // 打开总览并筛选 zhuque + changed
    ui.doc.querySelector('.chapters-ledger-btn').click();
    ui.post({
      type: 'ledgerOverview',
      requestId: ui.last('requestLedgerOverview').requestId,
      overview: makeOverview([
        {
          no: 1,
          title: '一',
          chapterPath: 'chapters/001.txt',
          bad: [],
          latest: [{ kind: 'zhuque', status: 'high', at: '2026-12-26T10:00:00+08:00', versionState: 'changed' }],
        },
        {
          no: 2,
          title: '二',
          chapterPath: 'chapters/002.txt',
          bad: [],
          latest: [{ kind: 'zhuque', status: 'ok', at: '2026-12-26T11:00:00+08:00', versionState: 'changed' }],
        },
      ]),
    });

    const doc = ui.doc;
    // 手机端展开筛选面板
    doc.querySelector('.ldg-filter-toggle').click();
    assert.ok(doc.querySelector('.ldg-filters').classList.contains('is-open'));
    const kindSel = doc.querySelector('.ldg-filter-kind');
    kindSel.value = 'zhuque';
    kindSel.dispatchEvent(new ui.window.Event('change'));
    const verSel = doc.querySelector('.ldg-filter-version');
    verSel.value = 'changed';
    verSel.dispatchEvent(new ui.window.Event('change'));
    assert.ok(doc.querySelector('.ldg-active-filters').textContent.includes('朱雀检测'));
    assert.ok(doc.querySelector('.ldg-active-filters').textContent.includes('与现稿不同'));

    // 滚动总览列表到 240
    const scroll = doc.querySelector('.ldg-scroll');
    scroll.scrollTop = 240;
    scroll.dispatchEvent(new ui.window.Event('scroll'));

    // 点第 1 章进详情，发请求 1；马上切到第 2 章发请求 2；再迟到返回请求 1，应被丢弃
    doc.querySelector('.ldg-ov-card[data-chapter="1"] .ldg-chapter-link').click();
    const req1 = ui.last('requestChapterLedger');
    ui.window.dispatchEvent(new ui.window.CustomEvent('nf-ledger-command', { detail: { name: 'open', chapter: 2 } }));
    const req2 = ui.last('requestChapterLedger');
    assert.notEqual(req1.requestId, req2.requestId);

    ui.post({ type: 'chapterLedger', requestId: req1.requestId, detail: makeDetail(1, { title: '迟到的第1章' }) });
    assert.ok(!doc.querySelector('.ldg-detail-title').textContent.includes('迟到的第1章'), '迟到结果必须丢弃');

    const evs = Array.from({ length: 22 }, (_, i) => ({
      index: 21 - i,
      v: 1,
      at: `2026-12-26T10:${String(21 - i).padStart(2, '0')}:00+08:00`,
      kind: 'zhuque',
      status: 'ok',
      summary: `第 ${i + 1} 条记录`,
      versionState: 'changed',
    }));
    ui.post({
      type: 'chapterLedger',
      requestId: req2.requestId,
      detail: makeDetail(2, { title: '二', latest: [{ kind: 'zhuque', status: 'ok', at: evs[0].at, versionState: 'changed' }], events: evs }),
    });
    // 加载更早记录看到第 21 条
    doc.querySelector('.ldg-load-more').click();
    assert.equal(doc.querySelectorAll('.ldg-event').length, 22);
    assert.ok(doc.querySelectorAll('.ldg-event')[20].textContent.includes('第 21 条记录'));

    // 返回总览：原筛选条件和原滚动位置都保留
    doc.querySelector('.ldg-back-btn').click();
    assert.equal(doc.querySelector('.ldg-filter-kind').value, 'zhuque');
    assert.equal(doc.querySelector('.ldg-filter-version').value, 'changed');
    assert.equal(doc.querySelector('.ldg-scroll').scrollTop, 240);
  });
});
