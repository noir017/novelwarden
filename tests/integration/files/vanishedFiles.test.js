/**
 * 扫描途中文件刚被删（第 1 条 容错优先）。
 *
 * 章节、角色卡、设定、叙事线都是先列目录、再逐个读。作者在文件管理器里删、Git 切分支、同步盘挪文件，都可能正好落在
 * 「列到了」与「读它」之间。从前这一下会让整次扫描报 ENOENT：工程页刷不出来，存章之后的记账也跟着失败。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 读之前那一份没了：跳过它，其余照样列出来 | 少的正好是磁盘上已经没有的那一份 |
 * | 之后再扫，结果与磁盘一致 | 途中那一轮不能留下半份缓存 |
 *
 * 「正好落在中间」靠替换 `node:fs/promises` 的 `stat` 与 `readFile`：轮到这一份时先真的把它删掉，再照常去看、去读。
 * 章节、角色卡、设定是先看一眼再读（model/fileCache.ts），两处空当都要过得去；叙事线直接读，只有一处。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let t;
let project;
let restore;
/** 轮到这一份（绝对路径 `abs`）的这一步（`step`）之前先把它删掉。 */
let victim;

before(async () => {
  const original = { stat: fsp.stat, readFile: fsp.readFile };
  restore = () => Object.assign(fsp, original);
  for (const step of ['stat', 'readFile']) {
    fsp[step] = async (...args) => {
      if (victim?.step === step && path.resolve(String(args[0])) === victim.abs) {
        victim = undefined;
        fsSync.rmSync(args[0]);
      }
      return original[step].apply(fsp, args);
    };
  }

  const bundle = loadBundle({ host: './src/core/host.ts', project: './src/core/model/project.ts' });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'vanished', title: '刚被删' });
  project = t.project;
});

after(() => {
  if (restore) restore();
  if (t) cleanup(t.dir);
});

const CASES = [
  {
    what: '章节',
    files: ['chapters/001-雨夜.txt', 'chapters/002-渡口.txt', 'chapters/003-客栈.txt'],
    text: '雨下了三天。\n',
    list: async () => (await project.listChapters()).map((c) => c.relPath),
  },
  {
    what: '角色卡',
    files: ['.novelwarden/characters/阿昭.md', '.novelwarden/characters/沈氏.md', '.novelwarden/characters/主角/林昭.md'],
    text: '## 身份\n客人\n',
    list: async () => (await project.listCharacters()).map((c) => c.relPath),
  },
  {
    what: '设定',
    files: ['.novelwarden/lore/地点/渡口.md', '.novelwarden/lore/地点/客栈.md', '.novelwarden/lore/青云宗.md'],
    text: '在江边。\n',
    list: async () => (await project.listLore()).map((e) => e.relPath),
  },
  {
    what: '叙事线',
    files: ['.novelwarden/threads/断剑.md', '.novelwarden/threads/旧怨.md', '.novelwarden/threads/玉佩.md'],
    text: '## 意图\n查清来历\n',
    list: async () => (await project.readThreads()).threads.map((x) => x.relPath),
    steps: ['readFile'],
  },
];

for (const { what, files, text, list, steps = ['stat', 'readFile'] } of CASES) {
  describe(`${what}：列出来之后、读之前被删`, () => {
    before(() => {
      for (const f of files) {
        t.write(f, text);
      }
      project.invalidate();
    });

    for (const step of steps) {
      const when = step === 'stat' ? '看它之前' : '读它之前';
      test(`${when}没了：跳过那一份，其余照样列出来`, async () => {
        assert.deepEqual((await list()).sort(), [...files].sort(), '夹具里的三份都该列得出来');
        project.invalidate();
        victim = { abs: path.resolve(t.rel(files[1])), step };
        const rels = await list();
        assert.equal(victim, undefined, '这一份应当真的在这一步之前被删掉');
        assert.deepEqual(rels.sort(), [files[0], files[2]].sort());
      });

      test(`${when}没了，之后再扫与磁盘一致：建回来就又有了`, async () => {
        t.write(files[1], text);
        project.invalidate();
        assert.deepEqual((await list()).sort(), [...files].sort());
      });
    }
  });
}
