/**
 * 批注经网关的读写（`features/annotations.ts`、`views/annotations.ts`）与 MCP 工具 `annotations`（`tools/novel/annotations.ts`）。
 * 格式与定位的纯函数在 tests/unit/model/annotation.test.js。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 落在哪 | 镜像被批文件的路径（`.novelwarden/` 里的也原样镜像）；种类 `annotation`；被批的正文一个字节不动 |
 * | 不能批的 | 批注本身、回收站、历史版本 |
 * | 工具 list | 缺省只列待处理；每条有模式、第几段、该做的事；原文改过照样列、说清楚 |
 * | 工具 reply | 署 agent 的名字、变成等你看；编号不对当场报错；不给删除 |
 * | 作者 | 回复回到待处理、完成就移掉（旧版在历史版本里） |
 * | 搬家 | 章节改名带着正文与草稿、细纲的批注一起走 |
 * | read 提醒 | 读一份有待处理批注的文件，末尾提一句 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CHAPTER = 'chapters/003-夜访.txt';
const CARD = '.novelwarden/characters/林晚.md';
const BODY = '　　门开了。\n\n　　他缓缓抬起头，眼中闪过一丝复杂的情绪。\n\n　　她没说话。\n';

let bundle;
let t;
let project;
let ws;
let ctx;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    history: './src/core/workspace/history.ts',
    model: './src/core/model/annotation.ts',
    feat: './src/core/features/annotations.ts',
    views: './src/core/views/annotations.ts',
    tools: './src/core/tools/novel/index.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'annotations' });
  project = t.project;
  t.write(CHAPTER, BODY);
  t.write('drafts/003-夜访.txt', '草稿里的一句。\n');
  t.write(CARD, '# 林晚\n\n她不爱说话。\n');
  project.invalidate();
  ws = new bundle.ws.Workspace(project);
  ctx = {
    project,
    workspace: ws,
    drafts: { put() {} },
    sessionId: 's1',
    agentName: 'Claude Code',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report() {},
  };
});

after(() => {
  if (t) cleanup(t.dir);
});

const tool = () => bundle.tools.annotationsTool;
const anchorOf = (text, quote) => {
  const at = text.indexOf(quote);
  const r = bundle.model.makeAnchor(text, at, at + quote.length);
  assert.equal(r.ok, true);
  return r.anchor;
};

describe('批注：落在哪', () => {
  test('镜像被批文件的路径；种类是 annotation；正文一个字节不动', async () => {
    const id = await bundle.feat.addAnnotationTo(ws, project, CHAPTER, {
      mode: 'modify',
      note: '太套路，换成一个动作。',
      ...anchorOf(BODY, '他缓缓抬起头，眼中闪过一丝复杂的情绪。'),
    });
    assert.equal(id, 'a1');
    const rel = '.novelwarden/annotations/chapters/003-夜访.txt.md';
    assert.equal(project.annotationPathFor(CHAPTER), rel);
    assert.match(t.read(rel), /^## a1 · 修改 · 待处理$/m);
    assert.equal(bundle.ws.kindOfPath(project, rel).kind, 'annotation');
    assert.equal(t.read(CHAPTER), BODY);

    await bundle.feat.addAnnotationTo(ws, project, CARD, { mode: 'delete', ...anchorOf(t.read(CARD), '她不爱说话。') });
    assert.ok(t.has('.novelwarden/annotations/.novelwarden/characters/林晚.md.md'));
  });

  test('批注本身、回收站、历史版本不能批', async () => {
    for (const rel of ['.novelwarden/annotations/chapters/003-夜访.txt.md', '.novelwarden/.trash/x.txt', '.novelwarden/history/x/1.txt']) {
      await assert.rejects(bundle.feat.addAnnotationTo(ws, project, rel, { mode: 'delete', quote: '一句话', before: '', after: '' }));
    }
  });

  test('「其它」不写说明不收', async () => {
    await assert.rejects(
      bundle.feat.addAnnotationTo(ws, project, CHAPTER, { mode: 'other', ...anchorOf(BODY, '她没说话。') }),
      /要写一句说明/
    );
  });
});

describe('批注：MCP 工具', () => {
  test('list：缺省只列待处理，每条有模式、第几段、该做的事', async () => {
    const r = await tool().run(ctx, { action: 'list' });
    assert.equal(r.error, undefined);
    assert.match(r.text, /批注 2 条/);
    assert.match(r.text, /\[a1\] 修改 · 待处理 · 第 2 段/);
    assert.match(r.text, /说明：太套路/);
    assert.match(r.text, /该做的事：保留这段原来的作用/);
    assert.match(r.text, /林晚/);
  });

  test('原文改过：照样列，说清楚现在是什么', async () => {
    t.write(CHAPTER, BODY.replace('眼中闪过一丝复杂的情绪', '把茶碗往桌上一磕'));
    const r = await tool().run(ctx, { action: 'list', path: CHAPTER });
    assert.match(r.text, /批注之后改过，现在是）：「他缓缓抬起头，把茶碗往桌上一磕。」/);
  });

  test('reply：署 agent 的名字、变成等你看；编号不对当场报错；不给删除', async () => {
    const r = await tool().run(ctx, { action: 'reply', path: CHAPTER, id: 'a1', text: '改成了一个动作。' });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.text, /等你看/);
    const file = await bundle.views.readAnnotations(ws, project, CHAPTER);
    assert.equal(file.items[0].status, 'answered');
    assert.equal(file.items[0].replies[0].who, 'Claude Code');

    const bad = await tool().run(ctx, { action: 'reply', path: CHAPTER, id: 'a9', text: '…' });
    assert.match(bad.error, /没有编号 a9/);
    const del = await tool().run(ctx, { action: 'delete', path: CHAPTER, id: 'a1' });
    assert.match(del.error, /有意的/);
    assert.equal(tool().intent({ action: 'list' }).gate, 'auto');
    assert.equal(tool().intent({ action: 'reply', path: CHAPTER, id: 'a1', text: 'x' }).gate, 'mutating');
  });

  test('read：有待处理批注的文件末尾提一句', async () => {
    const r = await bundle.tools.readTool.run(ctx, { path: CARD });
    assert.match(r.text, /1 条待处理的批注/);
    const plain = await bundle.tools.readTool.run(ctx, { path: CHAPTER });
    assert.doesNotMatch(plain.text, /待处理的批注/);
  });
});

describe('批注：作者', () => {
  test('回复回到待处理；完成就移掉，旧版在历史版本里', async () => {
    await bundle.feat.replyToAnnotation(ws, project, CHAPTER, 'a1', '作者', '还是太硬。');
    let file = await bundle.views.readAnnotations(ws, project, CHAPTER);
    assert.equal(file.items[0].status, 'open');
    assert.equal(file.items[0].replies.length, 2);

    const rel = project.annotationPathFor(CHAPTER);
    const before = (await bundle.history.listSnapshots(project, rel)).length;
    await bundle.feat.closeAnnotation(ws, project, CHAPTER, 'a1');
    file = await bundle.views.readAnnotations(ws, project, CHAPTER);
    assert.equal(file.items.length, 0);
    // 刚改过几个字、还在节流的十分钟里：完成照样跳过节流存一版。
    const snaps = await bundle.history.listSnapshots(project, rel);
    assert.equal(snaps.length, before + 1, '完成之前那一版存进了历史版本');
  });

  test('同一份同时改：排队，一条都不丢', async () => {
    const text = t.read(CHAPTER);
    await Promise.all([
      bundle.feat.addAnnotationTo(ws, project, CHAPTER, { mode: 'delete', ...anchorOf(text, '门开了。') }),
      bundle.feat.addAnnotationTo(ws, project, CHAPTER, { mode: 'add', ...anchorOf(text, '她没说话。') }),
    ]);
    const file = await bundle.views.readAnnotations(ws, project, CHAPTER);
    assert.deepEqual(file.items.map((i) => i.mode).sort(), ['add', 'delete']);
  });
});

describe('批注：搬家', () => {
  test('章节改名：正文与草稿的批注一起跟过去', async () => {
    await bundle.feat.addAnnotationTo(ws, project, 'drafts/003-夜访.txt', { mode: 'discuss', ...anchorOf('草稿里的一句。\n', '草稿里的一句。') });
    const r = await ws.move(CHAPTER, 'chapters/003-夜探.txt');
    assert.ok(r.side.some((s) => s.includes('批注')), r.side.join('｜'));
    assert.ok(t.has('.novelwarden/annotations/chapters/003-夜探.txt.md'));
    assert.ok(!t.has('.novelwarden/annotations/chapters/003-夜访.txt.md'));
    assert.ok(t.has('.novelwarden/annotations/drafts/003-夜探.txt.md'));
    const all = await bundle.views.listAnnotationFiles(project);
    assert.deepEqual(
      all.map((f) => f.target),
      ['.novelwarden/characters/林晚.md', 'chapters/003-夜探.txt', 'drafts/003-夜探.txt']
    );
  });
});
