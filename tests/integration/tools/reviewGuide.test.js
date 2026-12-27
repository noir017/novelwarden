/**
 * 审核指南 `review`（`.novelwarden/review.md`，model/reviewFile.ts）：一等基础文档，按原生小节读写，写审隔离。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 不存在时 `read review` / `read review#逻辑审核` 不报错，说怎么建 | 可选文件，第 1 条 |
 * | `write review#逻辑审核` 在文件不在时按模板建出两节，另一节留占位；`mode=create` 只往空节写 | 与 config / premise 同一套小节写法 |
 * | 按节读只回那一节（行号是文件真实行号），节里的 `###` 子标题算这一节 | 审核条目按主题分组 |
 * | `edit review#语感审核` 限定在节内；整份 overwrite / append 原样落盘 | |
 * | `search` 缺省不搜审核指南，`kinds=review` 才搜 | 写审隔离：写手顺手一搜不该搜出反例 |
 * | `catalog` 总览列出审核指南的状态 | |
 * | `brief`、写作体检的禁用词表一个字都不带审核指南 | 写审隔离（硬红线） |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

const REVIEW = '.novelwarden/review.md';
/** 只出现在审核指南里的记号：写手侧任何输出里出现它就是泄漏。 */
const MARK_LOGIC = '审核暗号甲：林昭左臂伤不能第七章就好';
const MARK_VOICE = '审核暗号乙：别写宛如';
const MARK_SUB = '审核暗号丙：子标题下的条目';

let bundle;
let t;
let project;
let ctx;

const tool = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);
const run = (name, args) => tool(name).run(ctx, args);
const ok = async (name, args) => {
  const r = await run(name, args);
  assert.equal(r.error, undefined, `${name} ${JSON.stringify(args)}｜${r.error}`);
  return r.text;
};
const fails = async (name, args, ...wants) => {
  const r = await run(name, args);
  assert.ok(r.error, `${name} ${JSON.stringify(args)} 本该报错：${r.text}`);
  for (const w of wants) {
    assert.ok(r.error.includes(w), `${w}｜${r.error}`);
  }
};

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    checkTerms: './src/core/views/checkTerms.ts',
    chapterCheck: './src/core/generation/chapterCheck.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);
  t = await makeTempProject(bundle.project, { prefix: 'reviewguide' });
  project = t.project;
  writeQueryNovel(t, t);
  ctx = {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { record() {} },
    report: () => {},
  };
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('审核指南：还没建', () => {
  test('新工程不建审核指南', () => {
    assert.equal(t.has(REVIEW), false);
  });

  test('read review 不报错，说怎么建（含按节写法）', async () => {
    const text = await ok('read', { target: 'review' });
    assert.match(text, /审核指南还没有/);
    assert.ok(text.includes('write target=review') && text.includes('review#逻辑审核') && text.includes('review#语感审核'), text);
  });

  test('read review#逻辑审核 同样不报错', async () => {
    const text = await ok('read', { target: 'review#逻辑审核' });
    assert.match(text, /还没有/);
  });

  test('catalog 总览列出审核指南：还没有', async () => {
    const text = await ok('catalog', {});
    assert.match(text, /- review 审核指南（只给审核用，写前简报不带）：还没有/);
  });

  test('edit 不存在的审核指南：指路 write', async () => {
    await fails('edit', { target: 'review', old: 'a', new: 'b' }, 'write(target="review")');
  });
});

describe('审核指南：按节读写', () => {
  test('write review#逻辑审核：按模板建出文件，另一节留占位', async () => {
    const text = await ok('write', { target: 'review#逻辑审核', content: `- ${MARK_LOGIC}` });
    assert.ok(text.startsWith('已写入 review#逻辑审核'), text);
    const disk = t.read(REVIEW);
    assert.ok(disk.startsWith('# 审核指南'), disk);
    const heads = disk.split('\n').filter((l) => /^##\s/.test(l));
    assert.deepEqual(heads, ['## 逻辑审核', '## 语感审核'], disk);
    assert.ok(disk.includes(MARK_LOGIC), disk);
    assert.match(disk, /## 语感审核\n\n（待补充）/);
  });

  test('mode=create 只往空节写：语感审核是占位，写得进；逻辑审核已有内容，拒', async () => {
    await ok('write', { target: 'review#语感审核', content: `## 语感审核\n\n- ${MARK_VOICE}` });
    assert.ok(!t.read(REVIEW).includes('## 语感审核\n\n## 语感审核'), '同名标题该去掉');
    await fails('write', { target: 'review#逻辑审核', content: '- 再来一条' }, '已经有内容', 'overwrite', 'append');
  });

  test('append 接在节尾；节里的 ### 子标题不算另一节', async () => {
    await ok('write', { target: 'review#逻辑审核', mode: 'append', content: `### 时间线\n- ${MARK_SUB}` });
    const disk = t.read(REVIEW);
    const logic = disk.slice(disk.indexOf('## 逻辑审核'), disk.indexOf('## 语感审核'));
    assert.ok(logic.includes(MARK_LOGIC) && logic.includes('### 时间线') && logic.includes(MARK_SUB), disk);
  });

  test('按节写时 content 里冒出另一个 ## 小节：拒', async () => {
    await fails('write', { target: 'review#逻辑审核', mode: 'overwrite', content: '- 甲\n## 语感审核\n- 乙' }, '一次只写一节');
  });

  test('认不出的小节名：报错并列出两节', async () => {
    await fails('read', { target: 'review#文风审核' }, '逻辑审核', '语感审核');
  });

  test('read review#逻辑审核：只回这一节，含 ### 子标题，行号是文件真实行号', async () => {
    const text = await ok('read', { target: 'review#逻辑审核' });
    assert.ok(text.startsWith('review#逻辑审核 · 第'), text);
    assert.ok(text.includes(MARK_LOGIC) && text.includes(MARK_SUB), text);
    assert.ok(!text.includes(MARK_VOICE), text);
    const lines = t.read(REVIEW).split('\n');
    const at = lines.findIndex((l) => l.includes(MARK_LOGIC)) + 1;
    assert.ok(text.includes(`${at}\t- ${MARK_LOGIC}`), text);
  });

  test('read review#语感审核 只回这一节', async () => {
    const text = await ok('read', { target: 'review#语感审核' });
    assert.ok(text.includes(MARK_VOICE) && !text.includes(MARK_LOGIC), text);
  });

  test('read review 读整份', async () => {
    const text = await ok('read', { target: 'review' });
    assert.match(text, /^review · 文件指纹 [0-9a-f]{16}\n/);
    assert.ok(text.includes(MARK_LOGIC) && text.includes(MARK_VOICE), text);
  });

  test('中文写法「审核指南:」给出规范写法', async () => {
    await fails('read', { target: '审核指南:' }, 'review');
  });

  test('edit review#语感审核：限定在节内替换', async () => {
    await ok('edit', { target: 'review#语感审核', old: '别写宛如', new: '别写宛如、仿佛' });
    assert.ok(t.read(REVIEW).includes('别写宛如、仿佛'));
    await fails('edit', { target: 'review#语感审核', old: MARK_LOGIC, new: 'x' }, '这一节之外');
  });

  test('edit 改出第二个「逻辑审核」：拒', async () => {
    await fails('edit', { target: 'review', old: '## 语感审核', new: '## 逻辑审核' }, '出现了两次');
  });

  test('catalog 总览：已写', async () => {
    const text = await ok('catalog', {});
    assert.match(text, /- review 审核指南（只给审核用，写前简报不带）：已写/);
  });
});

describe('审核指南：搜索只在点名时搜', () => {
  test('缺省不搜审核指南', async () => {
    const text = await ok('search', { pattern: '审核暗号' });
    assert.ok(!text.includes('review#'), text);
    assert.match(text, /没有命中/);
  });

  test('kinds=review 才搜得到，命中写成 review#行号', async () => {
    const text = await ok('search', { pattern: '审核暗号', kinds: ['review'] });
    assert.match(text, /^review#\d+ {2}- 审核暗号甲/m);
    assert.match(text, /命中 3 处/);
  });
});

describe('审核指南：写审隔离', () => {
  test('brief 不带审核指南的任何一个字（缺省、整份文风、全部块）', async () => {
    for (const args of [{ chapter: 7 }, { chapter: 7, sections: 'style' }, { chapter: 3, prevChapters: 2, maxChars: 24000 }]) {
      const text = await ok('brief', args);
      for (const mark of ['审核暗号', '逻辑审核', '语感审核', '审核指南']) {
        assert.ok(!text.includes(mark), `${JSON.stringify(args)} 泄漏了「${mark}」：\n${text}`);
      }
    }
  });

  test('写作体检的禁用词不从审核指南里抽', async () => {
    // 审核指南里写一节「禁用词表」也不算：禁用词只认 style.md 的那一节。
    await ok('write', { target: 'review', mode: 'append', content: '\n## 禁用词表\n\n- 审核专属禁词' });
    const terms = await bundle.checkTerms.buildCheckTerms(project);
    assert.ok(!terms.banned.some((w) => w.includes('审核')), JSON.stringify(terms.banned));
    const material = await bundle.chapterCheck.chapterCheckMaterial(project, 7);
    assert.ok(!material.banned.some((w) => w.includes('审核')), JSON.stringify(material.banned));
  });

  test('整份覆盖原样落盘（审核指南不分节校验）', async () => {
    const body = `# 审核指南\n\n## 逻辑审核\n\n- ${MARK_LOGIC}\n\n## 语感审核\n\n- ${MARK_VOICE}\n\n## 作者自加\n\n- 随手记\n`;
    await ok('write', { target: 'review', mode: 'overwrite', content: body });
    assert.equal(t.read(REVIEW), body);
  });
});
