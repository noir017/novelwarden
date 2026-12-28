/**
 * 导出全文（`features/exportBook.ts`，2026-10-24）：全部章节按章号拼成一份 txt，写到工程根下的 `导出/<书名>.txt`。
 *
 * - 开头《书名》与作者；章标题「第一章 楔子」（汉字章号），没起名的只有「第二章」，标题已经带章号的照原样。
 * - 分卷的书进一卷之前单起一行卷名；更深的子目录不出行。markdown 正文去掉 `# 标题` 行，`\r\n` 当 `\n`。
 * - 没有正文的章不放进去；再导一次直接覆盖，不审阅；超过网关 2MB 上限的也写得下。
 * - `导出/` 不扫成章节、不进导入原稿的清单。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

describe('导出全文', () => {
  let bundle;
  let h;
  let t;
  let project;

  before(async () => {
    bundle = loadBundle({
      host: './src/core/host.ts',
      project: './src/core/model/project.ts',
      exportBook: './src/core/features/exportBook.ts',
    });
    h = makeFakeHost();
    bundle.host.initHost(h.host);
    t = await makeTempProject(bundle.project, { prefix: 'export-book', title: '雪夜行' });
    project = t.project;
  });

  after(() => cleanup(t.dir));

  describe('标题行', () => {
    test('汉字章号 + 标题', () => {
      assert.equal(bundle.exportBook.exportHeading({ order: 1, title: '楔子' }), '第一章 楔子');
      assert.equal(bundle.exportBook.exportHeading({ order: 105, title: '夜奔' }), '第一百零五章 夜奔');
    });

    test('没起名的章只有章号', () => {
      assert.equal(bundle.exportBook.exportHeading({ order: 12, title: '第 12 章' }), '第十二章');
    });

    test('标题已经带章号的照原样', () => {
      assert.equal(bundle.exportBook.exportHeading({ order: 4, title: '第四章-风起' }), '第四章-风起');
    });
  });

  describe('还没有章节', () => {
    let result;

    before(async () => {
      h.expect();
      result = await bundle.exportBook.exportBookText(project);
    });

    test('只提示，不写文件', () => {
      assert.equal(result, undefined);
      assert.ok(h.erred());
      assert.ok(!t.has('导出/雪夜行.txt'));
    });
  });

  describe('拼成一份', () => {
    let result;
    let text;
    let toasts;
    let chapterPaths;
    let importable;

    before(async () => {
      t.write('chapters/001-楔子.md', '# 楔子\n\n雨下了三天。\n');
      t.write('chapters/002.txt', '他走进青崖镇。\r\n\r\n镇上很静。\r\n');
      t.write('chapters/第二卷/003-夜访.txt', '三更时分。\n');
      t.write('chapters/第二卷/深处/004-第四章-风起.txt', '风起了。');
      t.write('chapters/第二卷/005-空章.txt', '');
      t.write('chapters/第三卷/011-远方.txt', '远方。\n');
      t.write('原稿.txt', '一本要导入的书。\n');
      project.invalidate();
      h.expect();
      result = await bundle.exportBook.exportBookText(project);
      toasts = [...h.toasts];
      text = t.read('导出/雪夜行.txt');
      project.invalidate();
      chapterPaths = (await project.listChapters()).map((c) => c.relPath);
      importable = (await project.listImportableTexts()).map((x) => x.relPath);
    });

    test('写到 导出/<书名>.txt', () => {
      assert.deepEqual(result, { rel: '导出/雪夜行.txt', chapters: 5, skipped: 1 });
    });

    test('书名、作者、卷名、章标题与正文按章号排好', () => {
      assert.equal(
        text,
        [
          '《雪夜行》\n作者：测试',
          '第一章 楔子\n\n雨下了三天。',
          '第二章\n\n他走进青崖镇。\n\n镇上很静。',
          '第二卷',
          '第三章 夜访\n\n三更时分。',
          '第四章-风起\n\n风起了。',
          '第三卷',
          '第十一章 远方\n\n远方。',
        ].join('\n\n') + '\n'
      );
    });

    test('提示里报了路径、章数与没放进去的空章', () => {
      assert.ok(toasts.some((x) => x.startsWith('info: 已导出全文：导出/雪夜行.txt（5 章') && x.includes('1 章没有正文')), toasts.join(' | '));
    });

    test('导出的那份不算章节、不进导入原稿的清单', () => {
      assert.ok(!chapterPaths.some((p) => p.startsWith('导出/')), chapterPaths.join(', '));
      assert.deepEqual(importable, ['原稿.txt']);
    });
  });

  describe('再导一次', () => {
    let text;
    let reviews;
    let confirms;

    before(async () => {
      t.write('chapters/001-楔子.md', '# 楔子\n\n雨停了。\n');
      // 超过网关的 2MB 上限：导出的那份照样写得下。
      t.write('chapters/012-长章.txt', '长'.repeat(800 * 1024));
      project.invalidate();
      h.expect();
      await bundle.exportBook.exportBookText(project);
      reviews = h.reviewed.length;
      confirms = h.confirms.length;
      text = t.read('导出/雪夜行.txt');
    });

    test('直接覆盖，不审阅、不确认', () => {
      assert.equal(reviews, 0);
      assert.equal(confirms, 0);
      assert.ok(text.includes('第一章 楔子\n\n雨停了。'), text.slice(0, 80));
      assert.ok(!text.includes('雨下了三天'));
    });

    test('超过 2MB 也写得下', () => {
      assert.ok(Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024);
      assert.ok(text.includes('第十二章 长章'));
    });
  });

  describe('GH-11 · 按全书/单卷/起止章号预览、分段导出、同名覆盖确认与空范围拦截', () => {
    let t2;
    let proj2;

    before(async () => {
      t2 = await makeTempProject(bundle.project, { prefix: 'export-book-gh11', title: '雾港夜行' });
      proj2 = t2.project;
      t2.write('chapters/001-雨夜.md', '# 雨夜\n\n码头灯火微明。\n');
      t2.write('chapters/002.txt', '汽笛声响起。\r\n\r\n他登上甲板。\r\n');
      t2.write('chapters/第一卷/003-入港.txt', '雾气笼罩长堤。\n');
      t2.write('chapters/第一卷/004-空章.txt', '   \n');
      t2.write('chapters/第一卷/深处/005-第五章-旧信.txt', '信封上盖着旧邮戳。\n');
      t2.write('chapters/第二卷/006-暗潮.txt', '钟楼敲了三下。\n');
      t2.write('chapters/第二卷/007-未写.txt', '');
      t2.write('chapters/空卷/.gitkeep', '');
      proj2.invalidate();
    });

    after(() => cleanup(t2.dir));

    test('全书预览准确给出首尾章、导出章数、总字数、跳过空章列表与未保存提示', async () => {
      const pv = await bundle.exportBook.previewExportBook(
        proj2,
        { kind: 'all' },
        ['chapters/第一卷/003-入港.txt', 'characters/林深.md']
      );
      assert.equal(pv.targetRel, '导出/雾港夜行.txt');
      assert.equal(pv.targetExists, false);
      assert.equal(pv.matchedCount, 7);
      assert.equal(pv.exportedCount, 5);
      assert.equal(pv.firstChapter.heading, '第一章 雨夜');
      assert.equal(pv.lastChapter.heading, '第六章 暗潮');
      assert.deepEqual(
        pv.skippedEmpty.map((c) => c.heading),
        ['第四章 空章', '第七章 未写']
      );
      assert.deepEqual(
        pv.unsavedInScope.map((c) => c.heading),
        ['第三章 入港']
      );
      assert.equal(pv.unsavedOutsideCount, 1);
      assert.equal(pv.emptyReason, undefined);
      assert.ok(pv.totalWords > 0);
      assert.deepEqual(
        pv.volumes.map((v) => v.label),
        ['未分卷', '第一卷', '第二卷', '空卷']
      );
    });

    test('单卷预览与导出严格一致，保留卷名行与原排版且不混入其他卷', async () => {
      const scope = { kind: 'volume', volume: '第一卷' };
      const pv = await bundle.exportBook.previewExportBook(proj2, scope);
      assert.equal(pv.targetRel, '导出/雾港夜行-第一卷.txt');
      assert.equal(pv.exportedCount, 2);
      assert.equal(pv.firstChapter.heading, '第三章 入港');
      assert.equal(pv.lastChapter.heading, '第五章-旧信');
      assert.deepEqual(
        pv.skippedEmpty.map((c) => c.heading),
        ['第四章 空章']
      );

      const res = await bundle.exportBook.executeExportBook(proj2, { scope });
      assert.equal(res.ok, true);
      assert.equal(res.rel, '导出/雾港夜行-第一卷.txt');
      assert.equal(res.chapters, 2);
      assert.equal(res.skipped, 1);

      const txt = t2.read('导出/雾港夜行-第一卷.txt');
      assert.equal(
        txt,
        [
          '《雾港夜行》\n作者：测试',
          '第一卷',
          '第三章 入港\n\n雾气笼罩长堤。',
          '第五章-旧信\n\n信封上盖着旧邮戳。',
        ].join('\n\n') + '\n'
      );
      assert.ok(!txt.includes('第一章 雨夜'));
      assert.ok(!txt.includes('第六章 暗潮'));
      assert.ok(!txt.includes('第四章 空章'));
    });

    test('起止章号跨卷导出保留卷名行与章标题，文件名明确区分', async () => {
      const scope = { kind: 'range', from: 2, to: 6 };
      const pv = await bundle.exportBook.previewExportBook(proj2, scope);
      assert.equal(pv.targetRel, '导出/雾港夜行-第2-6章.txt');
      assert.equal(pv.exportedCount, 4);
      assert.equal(pv.firstChapter.heading, '第二章');
      assert.equal(pv.lastChapter.heading, '第六章 暗潮');
      assert.deepEqual(
        pv.skippedEmpty.map((c) => c.heading),
        ['第四章 空章']
      );

      const res = await bundle.exportBook.executeExportBook(proj2, { scope });
      assert.equal(res.ok, true);
      assert.equal(res.rel, '导出/雾港夜行-第2-6章.txt');

      const txt = t2.read('导出/雾港夜行-第2-6章.txt');
      assert.equal(
        txt,
        [
          '《雾港夜行》\n作者：测试',
          '第二章\n\n汽笛声响起。\n\n他登上甲板。',
          '第一卷',
          '第三章 入港\n\n雾气笼罩长堤。',
          '第五章-旧信\n\n信封上盖着旧邮戳。',
          '第二卷',
          '第六章 暗潮\n\n钟楼敲了三下。',
        ].join('\n\n') + '\n'
      );
      assert.ok(!txt.includes('第一章 雨夜'));
    });

    test('同名文件覆盖前拦截并要求确认：取消不改原文件，确认后写入新内容', async () => {
      const scope = { kind: 'volume', volume: '第一卷' };
      t2.write('导出/雾港夜行-第一卷.txt', '旧版手工备份内容，取消时不得覆盖。\n');

      const pv = await bundle.exportBook.previewExportBook(proj2, scope);
      assert.equal(pv.targetExists, true);

      // 未带 allowOverwrite 时拒绝写盘并返回 needsConfirm
      const blocked = await bundle.exportBook.executeExportBook(proj2, { scope, allowOverwrite: false });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.needsConfirm, true);
      assert.equal(t2.read('导出/雾港夜行-第一卷.txt'), '旧版手工备份内容，取消时不得覆盖。\n');

      // exportBookText(confirmOverwrite: true) 取消时不改原文件
      h.expect({ confirms: [undefined] });
      const cancelled = await bundle.exportBook.exportBookText(proj2, { scope, confirmOverwrite: true });
      assert.equal(cancelled, undefined);
      assert.equal(t2.read('导出/雾港夜行-第一卷.txt'), '旧版手工备份内容，取消时不得覆盖。\n');

      // 带 allowOverwrite: true 时覆盖成功
      // 缺少预览 guard 时拒绝盲目覆盖
      const noGuard = await bundle.exportBook.executeExportBook(proj2, { scope, allowOverwrite: true });
      assert.equal(noGuard.ok, false);
      assert.equal(noGuard.needsConfirm, true);
      assert.equal(t2.read('导出/雾港夜行-第一卷.txt'), '旧版手工备份内容，取消时不得覆盖。\n');

      // 带匹配的预览 guard 与 allowOverwrite: true 时覆盖成功
      const written = await bundle.exportBook.executeExportBook(proj2, {
        scope,
        allowOverwrite: true,
        guard: blocked.preview.guard,
      });
      assert.equal(written.ok, true);
      assert.ok(t2.read('导出/雾港夜行-第一卷.txt').includes('第三章 入港'));
    });

    test('空范围、反向区间、全空章范围均拦截提示且不写盘', async () => {
      // 1. 反向区间
      const reversed = { kind: 'range', from: 6, to: 2 };
      const pvRev = await bundle.exportBook.previewExportBook(proj2, reversed);
      assert.ok(pvRev.emptyReason.includes('不能大于'));
      const runRev = await bundle.exportBook.executeExportBook(proj2, { scope: reversed });
      assert.equal(runRev.ok, false);
      assert.equal(t2.has('导出/雾港夜行-第6-2章.txt'), false);

      // 2. 范围内无章
      const outOfBounds = { kind: 'range', from: 20, to: 30 };
      const pvOut = await bundle.exportBook.previewExportBook(proj2, outOfBounds);
      assert.ok(pvOut.emptyReason.includes('没有章节'));
      const runOut = await bundle.exportBook.executeExportBook(proj2, { scope: outOfBounds });
      assert.equal(runOut.ok, false);
      assert.equal(t2.has('导出/雾港夜行-第20-30章.txt'), false);

      // 3. 范围内全是空章
      const onlyEmpty = { kind: 'range', from: 7, to: 7 };
      const pvEmpty = await bundle.exportBook.previewExportBook(proj2, onlyEmpty);
      assert.equal(pvEmpty.exportedCount, 0);
      assert.equal(pvEmpty.skippedEmpty.length, 1);
      assert.ok(pvEmpty.emptyReason.includes('还没有正文'));
      const runEmpty = await bundle.exportBook.executeExportBook(proj2, { scope: onlyEmpty });
      assert.equal(runEmpty.ok, false);
      assert.equal(t2.has('导出/雾港夜行-第7章.txt'), false);

      // 4. 空卷
      const emptyVol = { kind: 'volume', volume: '空卷' };
      const pvVol = await bundle.exportBook.previewExportBook(proj2, emptyVol);
      assert.ok(pvVol.emptyReason.includes('还没有章节'));
      const runVol = await bundle.exportBook.executeExportBook(proj2, { scope: emptyVol });
      assert.equal(runVol.ok, false);
      assert.equal(t2.has('导出/雾港夜行-空卷.txt'), false);
    });
  });
});
