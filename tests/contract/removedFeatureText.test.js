/**
 * 作者看得见的字里，不许再提已经删掉的功能。
 *
 * 批量写章、审稿与修稿、补齐架构、拆细纲、展开设定、写作技能随 2026-12-03 重构删掉了，「情节大纲」也不再是一份东西
 * （它就是各章细纲的梗概）。但提示、确认框、手册都是字符串——删代码不会让它们编译不过，也没有哪条行为测试会因为一句
 * 过时的说明变红，作者却会照着去找一颗不存在的按钮。给模型读的工具说明由 toolText.test.js 管。
 *
 * 查两处：`src/`、`media/src/`、`extensions/` 里的字符串（用 TypeScript 语法树取，注释不算——注释里讲「从前……」是有意的），
 * 以及 README 与 docs/guide 的正文。发给模型的提示词（`*Prompt.ts`）不查：改它会改变写出来的东西，要另外比过才动。
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const { ROOT } = require('../helpers/load');

const REMOVED = /情节大纲|批量写章|审稿|修稿|补齐架构|拆细纲|展开设定|写作技能/;

const SOURCE_DIRS = ['src', 'media/src', 'extensions'];
/** 提示词，与构建时生成的内嵌资源。 */
const SKIP_SOURCE = /Prompt\.ts$|(?:^|\/)(?:embedded|mediaAssets|generated)\.ts$/;

function listFiles(rel, ext) {
  const abs = path.join(ROOT, rel);
  if (fs.statSync(abs).isFile()) return [rel];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((e) => e.name !== 'node_modules' && e.name !== 'target')
    .flatMap((e) => (e.isDirectory() ? listFiles(`${rel}/${e.name}`, ext) : e.name.endsWith(ext) ? [`${rel}/${e.name}`] : []));
}

/** 一段源码里的全部字符串（含模板字符串的各段），一行一条：`[行号, 文字]`。 */
function stringLines(name, source) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const out = [];
  const visit = (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const first = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      node.text.split('\n').forEach((text, i) => out.push([first + i, text]));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

const hitsOf = (rel, lines) => lines.filter(([, text]) => REMOVED.test(text)).map(([no, text]) => `${rel}:${no} ${text.trim()}`);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('作者看得见的字不提已经删掉的功能', () => {
  test('界面、提示与确认框', () => {
    const files = SOURCE_DIRS.flatMap((d) => listFiles(d, '.ts')).filter((f) => !SKIP_SOURCE.test(f));
    assert.ok(files.length > 200, `只找到 ${files.length} 个文件`);
    assert.deepEqual(files.flatMap((f) => hitsOf(f, stringLines(f, read(f)))), []);
  });

  test('README 与使用手册', () => {
    const files = ['README.md', ...listFiles('docs/guide', '.md')];
    assert.ok(files.length >= 5, files.join('、'));
    assert.deepEqual(files.flatMap((f) => hitsOf(f, read(f).split('\n').map((text, i) => [i + 1, text]))), []);
  });

  // 守卫自己要能拦住：免得语法树取漏了、上面那条永远绿。
  test('字符串、模板字符串拦得住，注释放行', () => {
    const source = "// 从前的批量写章\nconst a = '批量写章';\nconst b = `第 ${n} 章\n先${x}审稿`;\n";
    assert.deepEqual(hitsOf('例', stringLines('例.ts', source)), ['例:2 批量写章', '例:4 审稿']);
  });
});
