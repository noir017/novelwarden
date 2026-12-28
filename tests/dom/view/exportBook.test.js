/**
 * 导出 TXT 预览弹窗（`media/src/view/exportBook.ts`）DOM 回归（GH-11）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 入口打开与全书预览 | 点击章节组「导出」按钮打开弹窗并发送 `previewExportBook(all)`，准确渲染首尾章、章数、总字数、跳过空章列表与未保存提示 |
 * | 切换单卷与起止章号 | 切单卷/章号范围发送对应 `scope`，空范围拦截提示且禁用导出按钮 |
 * | 同名覆盖确认与取消 | `targetExists=true` 时点导出先弹确认框不发写盘；点「取消」关闭确认不发写盘；点「确认覆盖」发 `runExportBook(overwrite:true)` 并渲染成功反馈 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP, sampleTree } = require('../../helpers/dom');

const makeTree = () => {
  const base = sampleTree();
  return {
    ...base,
    plots: base.plots.map((p) => ({ ...p, volume: p.no <= 2 ? '第一卷' : '第二卷' })),
    volumes: [
      { name: '第一卷', relPath: 'chapters/第一卷', from: 1, to: 2, words: 1200, latest: false },
      { name: '第二卷', relPath: 'chapters/第二卷', from: 3, to: 5, words: 2000, latest: true },
    ],
  };
};

const ALL_PREVIEW = {
  bookTitle: '雾港夜行',
  scope: { kind: 'all' },
  volumes: [
    { name: '第一卷', label: '第一卷', chapters: 2, from: 1, to: 2 },
    { name: '第二卷', label: '第二卷', chapters: 1, from: 3, to: 3 },
  ],
  chapterBounds: { min: 1, max: 3, total: 3 },
  targetRel: '导出/雾港夜行.txt',
  targetExists: true,
  targetHash: 'target-hash-a',
  contentHash: 'content-hash-a',
  guard: {
    scope: { kind: 'all' },
    targetRel: '导出/雾港夜行.txt',
    targetExists: true,
    targetHash: 'target-hash-a',
    contentHash: 'content-hash-a',
  },
  matchedCount: 3,
  exportedCount: 2,
  totalWords: 3200,
  firstChapter: { order: 1, title: '雨夜', heading: '第一章 雨夜', relPath: 'chapters/第一卷/001-雨夜.txt', volume: '第一卷' },
  lastChapter: { order: 3, title: '暗潮', heading: '第三章 暗潮', relPath: 'chapters/第二卷/003-暗潮.txt', volume: '第二卷' },
  skippedEmpty: [{ order: 2, title: '空章', heading: '第二章 空章', relPath: 'chapters/第一卷/002-空章.txt', volume: '第一卷' }],
  unsavedInScope: [{ order: 1, title: '雨夜', heading: '第一章 雨夜', relPath: 'chapters/第一卷/001-雨夜.txt', volume: '第一卷' }],
  unsavedOutsideCount: 0,
};

describe('view/exportBook · 导出 TXT 预览、范围切换与同名覆盖确认', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
    ui.post({ type: 'project', tree: makeTree() });
  });

  test('打开弹窗展示首尾章、章数、总字数、空章列表、未保存提示，并走通同名覆盖取消与确认', () => {
    const { doc, post, sent } = ui;
    const Ev = doc.defaultView.Event;
    sent.length = 0;

    const btn = doc.querySelector('.chapters-export-btn');
    assert.ok(btn, '章节组标题旁应有导出按钮');
    btn.click();

    const pvReq = sent.find((m) => m.type === 'previewExportBook');
    assert.ok(pvReq);
    assert.equal(pvReq.scope.kind, 'all');
    assert.equal(doc.getElementById('providerModalTitle').textContent, '导出 TXT');

    post({ type: 'exportBookPreview', requestId: pvReq.requestId, preview: ALL_PREVIEW });

    const bodyText = doc.getElementById('providerModalBody').textContent;
    assert.ok(bodyText.includes('导出/雾港夜行.txt'));
    assert.ok(bodyText.includes('第一章 雨夜 → 第三章 暗潮'));
    assert.ok(bodyText.includes('2 章（跳过 1 章空章）'));
    assert.ok(bodyText.includes('第二章 空章'));
    assert.ok(bodyText.includes('未保存修改'));
    assert.ok(bodyText.includes('已存在同名文件'));

    // 目标文件已存在：点「导出 TXT」先弹覆盖确认框，不发送 runExportBook
    sent.length = 0;
    const exportBtn = doc.querySelector('.eb-export-btn');
    assert.equal(exportBtn.disabled, false);
    exportBtn.click();
    assert.equal(sent.some((m) => m.type === 'runExportBook'), false);
    const dialog = doc.querySelector('.eb-confirm-card[role="alertdialog"]');
    assert.ok(dialog);
    assert.ok(dialog.textContent.includes('导出/雾港夜行.txt'));

    // 点「取消」关闭确认框，仍不发送 runExportBook
    doc.querySelector('.eb-confirm-cancel').click();
    assert.equal(doc.querySelector('.eb-confirm-card'), null);
    assert.equal(sent.some((m) => m.type === 'runExportBook'), false);

    // 再次点导出并点「确认覆盖」，发送 overwrite: true
    exportBtn.click();
    doc.querySelector('.eb-confirm-ok').click();
    const runReq = sent.find((m) => m.type === 'runExportBook');
    assert.ok(runReq);
    assert.equal(runReq.overwrite, true);
    assert.equal(runReq.scope.kind, 'all');
    assert.deepEqual(runReq.guard, ALL_PREVIEW.guard);

    post({
      type: 'exportBookDone',
      requestId: runReq.requestId,
      result: { ok: true, rel: '导出/雾港夜行.txt', chapters: 2, skipped: 1, words: 3200 },
    });
    assert.ok(doc.querySelector('.eb-result .eb-banner.is-ok').textContent.includes('导出/雾港夜行.txt'));

    // 切换到「起止章号」并收到空范围预览：显示拦截原因并禁用导出按钮
    sent.length = 0;
    doc.querySelector('.eb-mode-btn[data-scope-kind="range"]').click();
    const rangeReq = sent.find((m) => m.type === 'previewExportBook' && m.scope?.kind === 'range');
    assert.ok(rangeReq);

    const fromInput = doc.querySelector('.eb-range-wrap input[aria-label="起始章号"]');
    const toInput = doc.querySelector('.eb-range-wrap input[aria-label="结束章号"]');
    fromInput.value = '10';
    toInput.value = '12';
    sent.length = 0;
    toInput.dispatchEvent(new Ev('change'));
    const emptyReq = sent.find((m) => m.type === 'previewExportBook');
    assert.equal(emptyReq.scope.kind, 'range');
    assert.equal(emptyReq.scope.from, 10);
    assert.equal(emptyReq.scope.to, 12);

    // 同一组起止值再次触发 change（如点击按钮时输入框失焦）不重复请求预览
    sent.length = 0;
    toInput.dispatchEvent(new Ev('change'));
    assert.equal(sent.filter((m) => m.type === 'previewExportBook').length, 0);

    post({
      type: 'exportBookPreview',
      requestId: emptyReq.requestId,
      preview: {
        ...ALL_PREVIEW,
        scope: { kind: 'range', from: 10, to: 12 },
        targetRel: '导出/雾港夜行-第10-12章.txt',
        targetExists: false,
        matchedCount: 0,
        exportedCount: 0,
        totalWords: 0,
        firstChapter: undefined,
        lastChapter: undefined,
        skippedEmpty: [],
        unsavedInScope: [],
        emptyReason: '第 10–12 章内没有章节，没有可导出的。',
      },
    });
    assert.ok(doc.querySelector('.eb-empty-reason').textContent.includes('没有章节'));
    assert.equal(doc.querySelector('.eb-export-btn').disabled, true);
  });

  test('A3 · 预览后目标路径或内容变化时刷新最新预览并要求重新确认，取消不写盘，重确认携带新 guard', () => {
    const { doc, post, sent } = ui;
    // 切回全书，打开《甲》的预览
    sent.length = 0;
    doc.querySelector('.eb-mode-btn[data-scope-kind="all"]').click();
    const pvReq = sent.find((m) => m.type === 'previewExportBook');
    assert.ok(pvReq);

    const previewA = {
      ...ALL_PREVIEW,
      bookTitle: '甲',
      targetRel: '导出/甲.txt',
      targetExists: true,
      targetHash: 'hash-target-a',
      contentHash: 'hash-content-a',
      exportedCount: 1,
      guard: {
        scope: { kind: 'all' },
        targetRel: '导出/甲.txt',
        targetExists: true,
        targetHash: 'hash-target-a',
        contentHash: 'hash-content-a',
      },
    };
    post({ type: 'exportBookPreview', requestId: pvReq.requestId, preview: previewA });

    // 点导出并确认覆盖《甲》
    sent.length = 0;
    doc.querySelector('.eb-export-btn').click();
    doc.querySelector('.eb-confirm-ok').click();
    const run1 = sent.find((m) => m.type === 'runExportBook');
    assert.ok(run1);
    assert.deepEqual(run1.guard, previewA.guard);

    // 后端发现书名改为《乙》且多了一章：返回 stale + needsConfirm + 最新预览
    const previewB = {
      ...ALL_PREVIEW,
      bookTitle: '乙',
      targetRel: '导出/乙.txt',
      targetExists: true,
      targetHash: 'hash-target-b',
      contentHash: 'hash-content-b',
      exportedCount: 2,
      guard: {
        scope: { kind: 'all' },
        targetRel: '导出/乙.txt',
        targetExists: true,
        targetHash: 'hash-target-b',
        contentHash: 'hash-content-b',
      },
    };
    post({
      type: 'exportBookDone',
      requestId: run1.requestId,
      result: {
        ok: false,
        needsConfirm: true,
        stale: true,
        rel: '导出/乙.txt',
        chapters: 2,
        skipped: 1,
        words: 3200,
        preview: previewB,
        error: '目标路径已从「导出/甲.txt」变为「导出/乙.txt」，已保留原有文件，请核对最新预览后重新确认。',
      },
    });

    // 界面已切到最新预览《乙》，并继续展示带变更说明的覆盖确认框
    const bodyText = doc.getElementById('providerModalBody').textContent;
    assert.ok(bodyText.includes('导出/乙.txt'));
    assert.ok(bodyText.includes('2 章'));
    const dialog = doc.querySelector('.eb-confirm-card[role="alertdialog"]');
    assert.ok(dialog);
    assert.ok(dialog.textContent.includes('目标路径已从「导出/甲.txt」变为「导出/乙.txt」'));

    // 点取消：关闭确认框且不发写盘请求
    sent.length = 0;
    doc.querySelector('.eb-confirm-cancel').click();
    assert.equal(doc.querySelector('.eb-confirm-card'), null);
    assert.equal(sent.some((m) => m.type === 'runExportBook'), false);

    // 重新点导出并确认覆盖：发送的是最新《乙》的 guard
    doc.querySelector('.eb-export-btn').click();
    doc.querySelector('.eb-confirm-ok').click();
    const run2 = sent.find((m) => m.type === 'runExportBook');
    assert.ok(run2);
    assert.equal(run2.overwrite, true);
    assert.deepEqual(run2.guard, previewB.guard);

    post({
      type: 'exportBookDone',
      requestId: run2.requestId,
      result: { ok: true, rel: '导出/乙.txt', chapters: 2, skipped: 1, words: 3200 },
    });
    assert.ok(doc.querySelector('.eb-result .eb-banner.is-ok').textContent.includes('导出/乙.txt'));

    // 并发创建场景：预览时 targetExists=false，点导出直接发 overwrite=false + guard，后端返回并发创建需确认
    const pvAfter = sent.find((m) => m.type === 'previewExportBook');
    assert.ok(pvAfter);
    const previewFresh = {
      ...previewB,
      targetRel: '导出/新书.txt',
      targetExists: false,
      targetHash: undefined,
      guard: {
        scope: { kind: 'all' },
        targetRel: '导出/新书.txt',
        targetExists: false,
        contentHash: 'hash-content-new',
      },
    };
    post({ type: 'exportBookPreview', requestId: pvAfter.requestId, preview: previewFresh });

    sent.length = 0;
    doc.querySelector('.eb-export-btn').click();
    const runCreate = sent.find((m) => m.type === 'runExportBook');
    assert.ok(runCreate);
    assert.equal(runCreate.overwrite, false);
    assert.deepEqual(runCreate.guard, previewFresh.guard);

    const previewRaced = {
      ...previewFresh,
      targetExists: true,
      targetHash: 'hash-concurrent',
      guard: {
        scope: { kind: 'all' },
        targetRel: '导出/新书.txt',
        targetExists: true,
        targetHash: 'hash-concurrent',
        contentHash: 'hash-content-new',
      },
    };
    post({
      type: 'exportBookDone',
      requestId: runCreate.requestId,
      result: {
        ok: false,
        needsConfirm: true,
        stale: true,
        rel: '导出/新书.txt',
        preview: previewRaced,
        error: '目标文件「导出/新书.txt」已被并发创建，已保留现有文件，请核对最新预览后重新确认。',
      },
    });
    assert.ok(doc.querySelector('.eb-confirm-card[role="alertdialog"]').textContent.includes('并发创建'));
    sent.length = 0;
    doc.querySelector('.eb-confirm-ok').click();
    const runConfirmRace = sent.find((m) => m.type === 'runExportBook');
    assert.ok(runConfirmRace);
    assert.equal(runConfirmRace.overwrite, true);
    assert.deepEqual(runConfirmRace.guard, previewRaced.guard);
  });
});
