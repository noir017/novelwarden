/**
 * 回收站弹窗（`media/src/view/trash.ts`）DOM 回归。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 入口打开与按原路径/删除时间筛选 | 点击工程页回收站按钮发 `listTrash`，按原路径关键词、删除时间窗口与排序实时过滤 |
 * | 预览可读文本与恢复前范围说明 | 选中细纲发 `previewTrash`，展示文本、目标路径、实际可恢复与无法恢复的关联内容，不虚报叙事线计划 |
 * | 冲突阻断与两段式确认恢复 | 目标已存在或未保存时禁用恢复并提示；正常文件两段式确认才发 `restoreTrash` |
 * | 无永久删除入口 | 整个面板不出现永久删除/清空回收站按钮 |
 */
const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { mount, JSDOM_SKIP } = require('../../helpers/dom');

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

const ENTRIES = [
  {
    trashRel: '.novelwarden/.trash/.novelwarden/summaries/003-客栈.md',
    originalPath: '.novelwarden/summaries/003-客栈.md',
    deletedAt: NOW - 2 * 60 * 60 * 1000,
    size: 512,
    kind: 'plot',
    targetExists: false,
  },
  {
    trashRel: '.novelwarden/.trash/chapters/001-初遇.txt',
    originalPath: 'chapters/001-初遇.txt',
    deletedAt: NOW - 10 * DAY,
    size: 1200,
    kind: 'chapter',
    targetExists: true,
  },
];

describe('view/trash · 回收站弹窗查找、预览与恢复', { skip: JSDOM_SKIP }, () => {
  let ui;

  before(() => {
    ui = mount();
  });

  test('打开弹窗、按原路径与删除时间筛选、预览细纲并两段式确认恢复，且无永久删除入口', () => {
    const { doc, post, sent } = ui;
    const Ev = doc.defaultView.Event;
    sent.length = 0;

    const btn = doc.querySelector('#projectTabs [data-form="trash"]');
    assert.ok(btn, '工程页工具栏应有回收站按钮');
    btn.click();

    assert.ok(sent.some((m) => m.type === 'listTrash'));
    const modal = doc.getElementById('providerModal');
    assert.equal(modal.classList.contains('hidden'), false);
    assert.equal(doc.getElementById('providerModalTitle').textContent, '回收站');

    post({ type: 'trashList', entries: ENTRIES });
    assert.equal(doc.querySelectorAll('.trash-row').length, 2);

    // 按删除时间筛选「24 小时内」只剩 1 条
    const timeSelect = doc.querySelector('.trash-select[aria-label="按删除时间筛选"]');
    timeSelect.value = '24h';
    timeSelect.dispatchEvent(new Ev('change'));
    assert.equal(doc.querySelectorAll('.trash-row').length, 1);
    assert.ok(doc.querySelector('.trash-row .trash-path').textContent.includes('003-客栈.md'));

    // 清空筛选后按原路径关键词搜索
    doc.querySelector('.trash-clear').click();
    assert.equal(doc.querySelectorAll('.trash-row').length, 2);
    const search = doc.querySelector('.trash-search');
    search.value = '003';
    search.dispatchEvent(new Ev('input'));
    assert.equal(doc.querySelectorAll('.trash-row').length, 1);

    // 点击细纲触发 previewTrash
    sent.length = 0;
    doc.querySelector('.trash-row').click();
    const pvReq = sent.find((m) => m.type === 'previewTrash');
    assert.ok(pvReq);

    post({
      type: 'trashPreview',
      requestId: pvReq.requestId,
      trashRel: pvReq.trashRel,
      preview: {
        ...ENTRIES[0],
        contentHash: 'hash-003',
        previewable: true,
        content: '## 梗概\n\n夜探客栈。\n',
        targetExists: false,
        targetDirty: false,
        recoverable: ['细纲文件本身：恢复到 .novelwarden/summaries/003-客栈.md'],
        unrecoverable: ['本细纲文件不含「叙事线」记录：无法由此恢复该章关联的叙事线计划。'],
      },
    });

    const bodyText = doc.getElementById('providerModalBody').textContent;
    assert.ok(bodyText.includes('夜探客栈'));
    assert.ok(bodyText.includes('实际可恢复'));
    assert.ok(bodyText.includes('无法由此恢复该章关联的叙事线计划'));
    assert.equal(
      [...doc.querySelectorAll('#providerModalBody button')].some((b) => /永久删除|彻底删除|清空/.test(b.textContent) && !b.textContent.includes('清空筛选')),
      false,
      '不得出现永久删除或清空回收站按钮'
    );

    // 第一下点「恢复到原路径」进入两段式确认，尚未发送 restoreTrash
    sent.length = 0;
    const restoreBtn = [...doc.querySelectorAll('.trash-actions button')].find((b) =>
      b.textContent.includes('恢复到原路径')
    );
    assert.ok(restoreBtn);
    restoreBtn.click();
    assert.equal(sent.some((m) => m.type === 'restoreTrash'), false);

    // 第二下点「确认恢复」才发送 restoreTrash
    const confirmBtn = [...doc.querySelectorAll('.trash-actions button')].find((b) =>
      b.textContent.includes('确认恢复')
    );
    assert.ok(confirmBtn);
    confirmBtn.click();
    const rsReq = sent.find((m) => m.type === 'restoreTrash');
    assert.ok(rsReq);
    assert.equal(rsReq.trashRel, ENTRIES[0].trashRel);
    assert.equal(rsReq.targetPath, ENTRIES[0].originalPath);
    assert.equal(rsReq.contentHash, 'hash-003');

    // 模拟目标存在阻断场景：按钮应禁用且显示告警
    doc.querySelector('.trash-clear').click();
    const conflictRow = [...doc.querySelectorAll('.trash-row')].find((r) =>
      r.textContent.includes('001-初遇.txt')
    );
    sent.length = 0;
    conflictRow.click();
    const pvConflictReq = sent.find((m) => m.type === 'previewTrash');
    post({
      type: 'trashPreview',
      requestId: pvConflictReq.requestId,
      trashRel: pvConflictReq.trashRel,
      preview: {
        ...ENTRIES[1],
        contentHash: 'hash-001',
        previewable: true,
        content: '旧版正文。',
        targetExists: true,
        targetDirty: false,
        blockedReason: '目标路径「chapters/001-初遇.txt」已存在同名文件或目录，已停止恢复以免覆盖。',
        recoverable: ['文件本身：恢复到 chapters/001-初遇.txt'],
        unrecoverable: ['不会自动恢复对应的细纲、草稿。'],
      },
    });
    const blockedBtn = doc.querySelector('.trash-actions button');
    assert.equal(blockedBtn.disabled, true);
    assert.ok(doc.querySelector('.trash-banner.is-warn').textContent.includes('已存在'));

    // 模拟旧条目歧义：展示核对去向按钮，点击候选路径重新发 previewTrash(targetPath)
    const ambEntry = {
      trashRel: '.novelwarden/.trash/chapters/002-旧稿-2.txt',
      originalPath: 'chapters/002-旧稿-2.txt',
      deletedAt: NOW - 60 * 1000,
      size: 200,
      kind: 'chapter',
      targetExists: false,
      ambiguous: true,
    };
    post({ type: 'trashList', entries: [...ENTRIES, ambEntry] });
    const ambRow = [...doc.querySelectorAll('.trash-row')].find((r) =>
      r.dataset.trashRel === ambEntry.trashRel
    );
    assert.ok(ambRow.textContent.includes('去向待核对'));
    sent.length = 0;
    ambRow.click();
    const pvAmbReq = sent.find((m) => m.type === 'previewTrash');
    post({
      type: 'trashPreview',
      requestId: pvAmbReq.requestId,
      trashRel: pvAmbReq.trashRel,
      preview: {
        ...ambEntry,
        contentHash: 'hash-amb',
        ambiguity: {
          reason: '该旧回收站条目缺少原路径记录，请先核对并选择恢复去向。',
          candidates: ['chapters/002-旧稿-2.txt', 'chapters/002-旧稿.txt'],
        },
        targetConfirmed: false,
        previewable: true,
        content: '旧稿内容。',
        targetExists: false,
        targetDirty: false,
        blockedReason: '该旧回收站条目缺少原路径记录，请先核对并选择恢复去向。',
        recoverable: ['文件本身：恢复到 chapters/002-旧稿-2.txt'],
        unrecoverable: ['不会自动恢复对应的细纲。'],
      },
    });
    assert.equal(doc.querySelector('.trash-actions button').disabled, true);
    assert.ok(doc.querySelector('.trash-actions button').textContent.includes('请先核对恢复去向'));
    sent.length = 0;
    const chooseBtn = doc.querySelector('.trash-candidate-btn[data-candidate-path="chapters/002-旧稿.txt"]');
    assert.ok(chooseBtn);
    chooseBtn.click();
    const pvChooseReq = sent.find((m) => m.type === 'previewTrash');
    assert.ok(pvChooseReq);
    assert.equal(pvChooseReq.targetPath, 'chapters/002-旧稿.txt');
  });
});
