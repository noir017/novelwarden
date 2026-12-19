/**
 * Wave 3 瘦身后的 model/pipeline.ts 纯函数单测：
 * 章节状态推导、创作目标归一化、章名格式化、字数进度、整理类调用次数估算与叙事线/节奏提醒文案。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const p = loadModule('src/core/model/pipeline.ts');

describe('SettingDoc 与 WriteMode', () => {
  test('架构文档识别与设定清单状态', () => {
    assert.deepEqual(p.SETTING_DOCS, ['config', 'premise', 'characters', 'lore']);
    assert.equal(p.isSettingDoc('config'), true);
    assert.equal(p.isSettingDoc('outline'), false);
    assert.equal(p.isLoreListFilled(0, false), false);
    assert.equal(p.isLoreListFilled(1, false), true);
    assert.equal(p.isLoreListFilled(0, true), true);
  });

  test('写法识别与标签', () => {
    assert.equal(p.isWriteMode('write'), true);
    assert.equal(p.isWriteMode('continue'), true);
    assert.equal(p.isWriteMode('rewrite'), true);
    assert.equal(p.isWriteMode('append'), false);
    assert.equal(p.WRITE_MODE_LABEL.rewrite, '重写');
  });
});

describe('章名格式化', () => {
  test('有标题带中点，兜底标题只留章号', () => {
    assert.equal(p.chapterLabel(12, '夜访'), '第 12 章 · 夜访');
    assert.equal(p.chapterLabel(12, ''), '第 12 章');
    assert.equal(p.chapterLabel(12, '第 12 章'), '第 12 章');
    assert.equal(p.chapterLabel(12, '第12章'), '第 12 章');
    assert.equal(p.isFallbackChapterTitle(3, '第3章'), true);
    assert.equal(p.isFallbackChapterTitle(3, '雨夜'), false);
  });
});

describe('创作目标 · CreationTarget', () => {
  const m = { kind: 'manuscript', plotRelPath: '.novelwarden/summaries/003-夜访.md' };

  test('targetKey / isSameTarget / plotOfTarget / describeTarget', () => {
    assert.equal(p.targetKey({ kind: 'book' }), 'book');
    assert.equal(p.targetKey(m), `manuscript:${m.plotRelPath}`);
    assert.equal(p.isSameTarget(m, { ...m }), true);
    assert.equal(p.isSameTarget(m, { kind: 'book' }), false);
    assert.equal(p.plotOfTarget(m), m.plotRelPath);
    assert.equal(p.plotOfTarget({ kind: 'book' }), undefined);
    assert.equal(p.describeTarget({ kind: 'book' }), '全书 · 自由讨论');
    assert.equal(p.describeTarget(m, { no: 3, title: '夜访' }), '第 3 章 · 夜访');
    assert.equal(p.describeTarget(m), m.plotRelPath);
  });

  test('normalizeTarget 容错反序列化老会话目标', () => {
    assert.deepEqual(p.normalizeTarget(null), { kind: 'book' });
    assert.deepEqual(p.normalizeTarget({ kind: 'outline' }), { kind: 'book' });
    assert.deepEqual(p.normalizeTarget({ kind: 'setting', doc: 'config' }), { kind: 'book' });
    assert.deepEqual(p.normalizeTarget({ kind: 'lore', relPath: 'x.md' }), { kind: 'book' });
    assert.deepEqual(p.normalizeTarget({ kind: 'plot', plotRelPath: ' .novelwarden/summaries/001.md ' }), {
      kind: 'manuscript',
      plotRelPath: '.novelwarden/summaries/001.md',
    });
    assert.deepEqual(p.normalizeTarget({ kind: 'manuscript', plotRelPath: '   ' }), { kind: 'book' });
  });
});

describe('章节状态与进度推导', () => {
  test('无正文 → empty；有正文未同步 → unsynced；已同步或手工标完成 → synced', () => {
    const f = p.emptyFacts();
    assert.equal(p.deriveStage(f), 'empty');
    assert.equal(p.deriveStage({ ...f, chapterExists: true, words: 0 }), 'empty');
    assert.equal(p.deriveStage({ ...f, chapterExists: true, words: 500 }), 'unsynced');
    assert.equal(p.deriveStage({ ...f, chapterExists: true, words: 500, summaryExists: true, summaryStale: true }), 'unsynced');
    assert.equal(p.deriveStage({ ...f, chapterExists: true, words: 500, summaryExists: true, summaryStale: false }), 'synced');
    assert.equal(p.deriveStage({ ...f, chapterExists: true, words: 500, markedDone: true }), 'synced');
  });

  test('manuscriptRatio 与 deriveProgress', () => {
    assert.equal(p.manuscriptRatio({ words: 0, targetWords: 3000 }), 0);
    assert.equal(p.manuscriptRatio({ words: 1200, targetWords: 3000 }), 0.5);
    assert.equal(p.manuscriptRatio({ words: 2400, targetWords: 3000 }), 1);
    assert.equal(p.manuscriptRatio({ words: 100, targetWords: undefined }), 1);
    assert.deepEqual(
      p.deriveProgress({
        ...p.emptyFacts(),
        plotFilled: true,
        chapterExists: true,
        words: 1200,
        targetWords: 3000,
        summaryExists: true,
        summaryStale: false,
      }),
      { plot: 1, manuscript: 0.5, summary: 1 }
    );
  });
});

describe('调用次数与字数描述', () => {
  test('describeCalls / addCalls / transcribedCalls / loreEntryCalls', () => {
    assert.equal(p.describeCalls(p.ONE_CALL), '预计 1 次调用');
    assert.equal(p.describeCalls({ low: 2, high: 4, max: 6 }), '预计 2–4 次调用，最多 6 次');
    assert.deepEqual(p.addCalls(p.ONE_CALL, p.ONE_CALL), { low: 2, high: 2, max: 2 });
    // 转写不计次数（2026-12-19）：只算写的那几次。
    assert.equal(p.transcribedCalls(3, '每章 ').low, 3);
    assert.equal(p.loreEntryCalls(2).max, 4);
    assert.equal(p.threadsBackfillCalls(2, true).low, 3);
  });

  test('describeWriteLength', () => {
    assert.equal(
      p.describeWriteLength({ words: 2500, target: 3000, added: 2500, rounds: 1, reached: true }),
      '2500 / 3000 字 · 已达标'
    );
    assert.equal(
      p.describeWriteLength({ words: 2000, target: 3000, added: 800, rounds: 1, reached: false }, true),
      '2000 / 3000 字 · 未写够（不到目标的八成）（已有 1200 字，这一次新写 800 字，追加在末尾）'
    );
  });
});

describe('写前提醒与叙事线/节奏提醒', () => {
  test('describeThinLore 最多列 5 个名字', () => {
    assert.ok(p.describeThinLore('本章', ['天机阁']).includes('天机阁'));
    assert.ok(p.describeThinLore('区间里', ['甲', '乙', '丙', '丁', '戊', '己']).includes('等 6 条'));
  });

  test('threadRemindersFor 与 describeThreadReminders', () => {
    const watch = {
      lines: [{ name: '旧案', kind: '主线', lastActive: 1, stall: 3, planned: [] }],
      foreshadowing: [{ name: '残令', resolve: 4, planned: [] }],
      unplanted: [{ name: '密信', plant: 3, planned: [] }],
      rhythm: [{ kind: 'dry', from: 1, to: 5, planned: false }],
    };
    const reminders = p.threadRemindersFor(watch, [5]);
    assert.equal(reminders.length, 4);
    const msg = p.describeThreadReminders('本章', reminders, p.unrecordedBefore(3, 5));
    assert.ok(msg.includes('伏笔〈残令〉'));
    assert.ok(msg.includes('伏笔〈密信〉'));
    assert.ok(msg.includes('〈旧案〉'));
    assert.ok(msg.includes('节奏提醒：第 1–5 章只有钩子'));
    assert.ok(msg.includes('第 4 章还没同步'));
  });
});
