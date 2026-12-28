/**
 * 「什么算章节」落到磁盘上的部分：任意后缀的扫描、可编辑判定、createChapter 的默认扩展名。
 * 迁自 scripts/smoke-chapters.js 的文件系统半场（19 条）。
 *
 * 分家说明（三处，账要对得上）：
 * - 本脚本前两节（`== 章节文件名规则 ==` 18 条、`== extractH1 只看首行 ==` 3 条）是纯函数，
 *   不在本文件，另见 unit 侧。
 * - 草稿相关各节（40 条）在同目录的 drafts.test.js。
 * - 原 `== manifest 认得非 .md 章节 ==` 那一节：manifest 不再记章节清单，改验现扫的清单，见本文件末尾那一节。
 *   「清单里没有草稿」那一条只有草稿真的存在时才有意义，放在 drafts.test.js。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

/**
 * 产物写入搬进了 `core/workspace/`：正文落盘要在细纲上记 `writtenFrom`、
 * 建章节要同名报错、草稿按需创建但绝不覆盖。`NovelProject`
 * 这一层只留领域查询。
 */
let wsMod;
const wsOf = (p) => new wsMod.Workspace(p);


describe('章节文件规则（磁盘）', () => {
  let chapterFile;
  let projectView;
  let fileEditing;
  let logger;
  let project;
  let dir;
  let rel;
  let write;
  let read;
  let remove;

  before(async () => {
    const bundle = loadBundle({
      host: './src/core/host.ts',
      chapterFile: './src/core/model/chapterFile.ts',
      markdown: './src/core/model/markdown.ts',
      project: './src/core/model/project.ts',
      ws: './src/core/workspace/index.ts',
      projectView: './src/core/views/projectView.ts',
      fileOps: './src/core/files/fileOps.ts',
      fileEditing: './src/core/files/fileEditing.ts',
      attachments: './src/core/files/attachments.ts',
      logger: './src/core/runtime/logger.ts',
    });
    wsMod = bundle.ws;
    ({ chapterFile, projectView, fileEditing, logger } = bundle);
    // 原脚本的 host 字面量里没有 reviewReplace，显式抹掉，别走进 diff 审阅分支。
    bundle.host.initHost(makeFakeHost({ overrides: { reviewReplace: undefined } }).host);

    const t = await makeTempProject(bundle.project, { prefix: 'chapters', title: '章节格式测试' });
    ({ dir, rel, write, read, remove, project } = t);

    write('chapters/001-楔子.md', '# 楔子\n\n雨下了三天。\n');
    // 正文中段有一行像标题的字：不该被当成章节标题，也不该从正文里消失。
    write('chapters/002-手记.txt', '他翻开笔记。\n\n# 这是纸上写的字\n\n然后合上了。\n');
    write('chapters/卷一/003-夜访.md', '# 夜访\n\n三更时分。\n');
    write('chapters/004-无扩展名', '没有扩展名的一章。\n');
    write('chapters/005-封面.png', 'PNG 假装');
    write('chapters/笔记.txt', '没有数字前缀，不是章节');
    write('.novelwarden/characters/林昭.md', '---\nname: 林昭\n---\n\n# 林昭\n');
    write('.novelwarden/characters/说明.txt', '角色区不放宽扩展名');
    project.invalidate();
  });

  after(() => cleanup(dir));

  describe('扫描：任意后缀', () => {
    let chapters;
    let txt;
    let txtBody;
    let md;
    let mdBody;
    let bare;
    let cards;

    before(async () => {
      chapters = await project.listChapters();
      txt = chapters.find((c) => c.order === 2);
      txtBody = await project.readChapterText(txt);
      md = chapters.find((c) => c.order === 1);
      mdBody = await project.readChapterText(md);
      bare = chapters.find((c) => c.order === 4);
      cards = await project.listCharacters();
    });

    test('扫到四章（.md / .txt / 无扩展名，跨子目录）', () => {
      assert.equal(chapters.length, 4, `got ${chapters.length}`);
    });

    test('png 不算章节', () => {
      assert.ok(!chapters.some((c) => c.relPath.endsWith('.png')));
    });

    test('无数字前缀的 txt 不算章节', () => {
      assert.ok(!chapters.some((c) => c.relPath.endsWith('笔记.txt')));
    });

    test('.txt 章节标题取自文件名，不吃正文里的 #', () => {
      assert.equal(txt.title, '手记', txt.title);
    });

    test('.txt 章节正文原样保留那行 #', () => {
      assert.ok(txtBody.includes('# 这是纸上写的字'), txtBody);
    });

    test('.md 章节仍取 H1', () => {
      assert.equal(md.title, '楔子', md.title);
    });

    test('.md 章节 readChapterText 仍剥掉 H1', () => {
      assert.equal(mdBody, '雨下了三天。', mdBody);
    });

    test('无扩展名章节标题取自文件名', () => {
      assert.equal(bare.title, '无扩展名', bare.title);
    });

    test('角色区仍然只认 .md', () => {
      assert.equal(cards.length, 1, `got ${cards.length}`);
      assert.equal(cards[0].name, '林昭', `got ${cards.length}`);
    });
  });

  describe('可编辑判定', () => {
    test('无扩展名章节可编辑', () => {
      assert.ok(fileEditing.isEditablePath('chapters/004-无扩展名'));
    });

    test('.rtf 章节可编辑', () => {
      assert.ok(fileEditing.isEditablePath('chapters/006-手记.rtf'));
    });

    test('.png 不可编辑', () => {
      assert.ok(!fileEditing.isEditablePath('chapters/005-封面.png'));
    });

    test('白名单里的 json 仍可编辑', () => {
      assert.ok(fileEditing.isEditablePath('.novelwarden/project.json'));
    });

    test('非章节的 png 不可编辑', () => {
      assert.ok(!fileEditing.isEditablePath('media/icon.png'));
    });
  });

  // 2026-10-24 作者定：新建正文一律出 .txt（从前缺省是 .md）；指定 .md 时照旧写标题行。
  describe('createChapter 默认出 .txt', () => {
    let created;
    let createdHead;
    let txt;
    let txtBody;
    let bare;
    let bareBody;
    let bareTitle;
    let bareWords;

    before(async () => {
      created = await wsOf(project).createChapter(9, '新章', '', undefined, '.md');
      createdHead = read(created);
      txt = await wsOf(project).createChapter(10, '纯文本章', '正文', undefined);
      txtBody = read(txt);
      // 流水线新建那条路：还没有标题可言，落成纯序号名。
      bare = await wsOf(project).createChapter(11, '', '', undefined);
      bareBody = read(bare);
      project.invalidate();
      const scanned = (await project.listChapters()).find((c) => c.relPath === bare);
      bareTitle = scanned && scanned.title;
      bareWords = scanned && scanned.wordCount;
    });

    after(() => {
      remove(created);
      remove(txt);
      remove(bare);
      project.invalidate();
    });

    test('指定 .md 时文件名带 .md', () => {
      assert.equal(created, 'chapters/009-新章.md', created);
    });

    // 章名就是文件名（名字只存一处）：.md 正文也不写标题行。
    test('markdown 家族也不写标题行', () => {
      assert.equal(createdHead, '\n', JSON.stringify(createdHead));
    });

    test('缺省是 .txt，不写标题行', () => {
      assert.equal(txt, 'chapters/010-纯文本章.txt', txt);
      assert.equal(txtBody, '正文\n', JSON.stringify(txtBody));
    });

    test('标题留空时文件名只有序号', () => {
      assert.equal(bare, 'chapters/011.txt', bare);
    });

    // 不写 `# `：空标题行既没意义，又会让改名时的 H1 同步判据从第一天就对不上。
    test('标题留空时不写标题行', () => {
      assert.equal(bareBody.trim(), '', JSON.stringify(bareBody));
    });

    test('扫描时标题回落成「第 N 章」', () => {
      assert.equal(bareTitle, '第 11 章', bareTitle);
    });

    test('新建出来是 0 字', () => {
      assert.equal(bareWords, 0, String(bareWords));
    });
  });

  /**
   * 章节清单**现扫 `chapters/`**，不另存一份：`project.json` 里没有它（从前有，每次写章都重写，却没人读）。
   *
   * 任意扩展名都算章节（`.txt` / 无扩展名 / `.json`），所以它们也都要在清单里。
   */
  describe('章节清单现扫，不进 manifest', () => {
    let manifest;
    let chapters;

    before(async () => {
      project.invalidate();
      manifest = await project.readManifest();
      chapters = await project.listChapters();
    });

    test('manifest 里没有章节清单，也没有细纲清单', () => {
      assert.equal('chapters' in manifest, false, JSON.stringify(Object.keys(manifest)));
      assert.equal('plots' in manifest, false, JSON.stringify(Object.keys(manifest)));
    });

    test('磁盘上有几章就列几章', () => {
      const onDisk = fs
        .readdirSync(rel('chapters'), { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && chapterFile.isChapterFileName(e.name));
      assert.ok(onDisk.length > 0);
      assert.equal(chapters.length, onDisk.length);
    });

    // 非 markdown 的章一样要进——它们照样是正文。
    test('.txt 章节也在清单里', () => {
      assert.ok(
        chapters.some((c) => c.relPath.endsWith('.txt')),
        JSON.stringify(chapters.map((c) => c.relPath))
      );
    });

    test('遇到不可读章节文件时容错跳过并记告警日志，不拖垮扫描', async () => {
      const badRel = 'chapters/099-无权限.txt';
      write(badRel, '不应导致整次扫描抛错。\n');
      const badAbs = rel(badRel);
      const warnings = [];
      const sub = logger.addLogSink((entry) => {
        if (entry.level === 'warn') warnings.push(entry);
      });
      const canChmodBlock = process.platform !== 'win32' && (!process.getuid || process.getuid() !== 0);
      const origRead = project.chapterFiles.read.bind(project.chapterFiles);
      try {
        if (canChmodBlock) {
          fs.chmodSync(badAbs, 0o000);
        } else {
          project.chapterFiles.read = async (abs, parse) => {
            if (abs === badAbs) {
              const err = new Error(`EACCES: permission denied, open '${abs}'`);
              err.code = 'EACCES';
              throw err;
            }
            return origRead(abs, parse);
          };
        }
        project.invalidate();
        const list = await project.listChapters();
        assert.ok(list.length >= 4, '其余可读章节应正常列出');
        assert.equal(list.some((c) => c.relPath === badRel), false, '不可读章节应被跳过');
        assert.ok(
          warnings.some((w) => w.message.includes('跳过不可读章节') && w.message.includes(badRel)),
          `应记录告警日志：${JSON.stringify(warnings)}`
        );
      } finally {
        sub.dispose();
        project.chapterFiles.read = origRead;
        try {
          fs.chmodSync(badAbs, 0o644);
        } catch {}
        remove(badRel);
        project.invalidate();
      }
    });
  });
});
