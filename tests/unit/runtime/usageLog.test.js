/**
 * 操作记录的落盘（`core/runtime/usageLog.ts`）与文案表（`scripts/ui-texts.js`）：书里的字一个都不能进文件。
 */
const { describe, test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('../../helpers/load');
const { collectUiTexts, textsIn } = require('../../../scripts/ui-texts');

const { appendUsage, cleanUsageEvent, clearUsage, readUsage, usageStatus, usageTextFilter } = loadModule('src/core/runtime/usageLog.ts');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-usage-'));
const dir = path.join(home, 'usage');
const before = process.env.NOVELWARDEN_HOME;
process.env.NOVELWARDEN_HOME = home;
beforeEach(() => fs.rmSync(dir, { recursive: true, force: true }));
after(() => {
  if (before === undefined) delete process.env.NOVELWARDEN_HOME;
  else process.env.NOVELWARDEN_HOME = before;
  fs.rmSync(home, { recursive: true, force: true });
});

const filter = usageTextFilter(['保存', '第 \0 章', '第 \0 章《\0》', '删除「\0」？']);
const ev = (over) => ({ t: 1000, s: 'abc', k: 'click', ...over });

describe('只留源码里写着的字', () => {
  test('固定文案照记，模板只记固定的那部分，别的不记', () => {
    assert.equal(filter(' 保存 '), '保存');
    assert.equal(filter('第 3 章《夜访》'), '第 … 章《…》');
    assert.equal(filter('删除「林昭」？'), '删除「…」？');
    assert.equal(filter('林昭'), undefined);
    assert.equal(filter('保存林昭'), undefined);
  });

  test('真的文案表：按钮认得出，书里的字漏不过去', () => {
    const real = usageTextFilter(collectUiTexts());
    assert.equal(real('快捷键一览'), '快捷键一览');
    assert.equal(real('全部保存'), '全部保存');
    for (const secret of ['青崖镇的雨下了三天', '她推门进来，没有说话。', '沈知微与陆停云']) {
      const kept = real(secret);
      assert.ok(!kept || !kept.includes(secret), `${secret} → ${kept}`);
    }
  });

  test('模板里固定的字太少就不收', () => {
    assert.deepEqual(textsIn('const a = `《${title}》`; const b = `第 ${no} 章`;'), ['第 \0 章']);
  });
});

describe('一条记录过一遍', () => {
  test('不认识的字段、带路径或中文的名字都去掉', () => {
    const got = cleanUsageEvent(
      ev({ at: '#saveBtn', in: 'chapters/003-夜访.md', label: '林昭', body: '正文', n: 2, ctl: true, dis: 'yes', text: '不是 note 不留' }),
      filter
    );
    assert.deepEqual(got, { t: 1000, s: 'abc', k: 'click', at: '#saveBtn', n: 2, ctl: true });
  });

  test('认不出种类、没有时刻、不是对象的整条不要', () => {
    for (const bad of [null, 'x', ev({ k: 'typed' }), ev({ t: '1' }), ev({ s: '../x' })]) {
      assert.equal(cleanUsageEvent(bad, filter), undefined);
    }
  });

  test('作者写的那句话原样留，太长截断；确认框点了取消要记着', () => {
    assert.equal(cleanUsageEvent(ev({ k: 'note', text: '林昭的卡找不到' }), filter).text, '林昭的卡找不到');
    assert.equal(cleanUsageEvent(ev({ k: 'note', text: '长'.repeat(900) }), filter).text.length, 500);
    assert.equal(cleanUsageEvent(ev({ k: 'ask', ok: false }), filter).ok, false);
  });
});

describe('文件', () => {
  test('没有记录时不建目录；一天一份，接在后面', async () => {
    await appendUsage([{ k: '乱来' }], filter);
    await appendUsage('不是数组', filter);
    assert.equal(fs.existsSync(dir), false);
    const day = new Date(2026, 5, 1, 12);
    await Promise.all([appendUsage([ev({ at: 'a' })], filter, day), appendUsage([ev({ at: 'b' })], filter, day)]);
    assert.deepEqual(fs.readdirSync(dir), ['2026-06-01.jsonl']);
    assert.deepEqual((await readUsage()).trim().split('\n').map((l) => JSON.parse(l).at), ['a', 'b']);
  });

  test('只留 30 天；别的文件不碰', async () => {
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['2026-05-02.jsonl', '2026-05-03.jsonl', 'mine.txt']) fs.writeFileSync(path.join(dir, n), 'x\n');
    await appendUsage([ev()], filter, new Date(2026, 5, 1));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-05-03.jsonl', '2026-06-01.jsonl', 'mine.txt']);
    assert.equal((await usageStatus(true)).days, 2);
    await clearUsage();
    assert.deepEqual(fs.readdirSync(dir), ['mine.txt']);
    assert.deepEqual(await usageStatus(false), { enabled: false, days: 0, bytes: 0, dir });
  });
});
