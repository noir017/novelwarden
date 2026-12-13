/**
 * 旧工程元数据目录（`.novelforge/` / `.novel/`）上调用工具：
 * - `catalog` / `read` / `write` / `edit` / `search` 用对象名落到旧目录，回执里看不到目录名；旧技能写的 `.novelwarden/...`
 *   路径由 locator 映射到实际目录（映射规则本身见 tests/unit/tools/locator.test.js「resolveForRead · 旧元数据目录」），
 *   且绝不新建 `.novelwarden/`
 * - `buildStateBrief` 新旧工程都不报元数据目录（只按对象名说话，目录由 Novelwarden 换算）
 * - `annotations`：被批文件删了、又照旧技能用 `.novelwarden/…` 路径点名，退回原路径时同样映射到旧目录
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let legacy;
let modern;
let oldV1;

function makeCtx(project) {
  return {
    project,
    workspace: new bundle.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
    signal: new AbortController().signal,
    usage: { calls: 0, record(n) { this.calls += n; } },
    report: () => {},
    onDelta: () => {},
  };
}

const toolOf = (name) => bundle.tools.NOVEL_TOOLS.find((x) => x.name === name);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    stateBrief: './src/core/views/stateBrief.ts',
    feat: './src/core/features/annotations.ts',
    model: './src/core/model/annotation.ts',
    db: './src/core/runtime/db.ts',
  });
  const h = makeFakeHost({ name: 'standalone', settings: () => ({}) });
  h.setReviewVerdict('apply');
  bundle.host.initHost(h.host);

  // 旧工程（.novelforge/）
  legacy = await makeTempProject(bundle.project, { prefix: 'legacy-nf', title: '旧书' });
  fs.renameSync(legacy.rel('.novelwarden'), legacy.rel('.novelforge'));
  legacy.project = bundle.project.NovelProject.open(legacy.dir);
  legacy.write('.novelforge/config.md', '# 小说配置\n\n## 核心卖点\n\n旧工程配置。\n');
  legacy.write(
    '.novelforge/characters/林昭.md',
    '---\nname: 林昭\ntags: [主角]\n---\n\n# 林昭\n\n## 身份\n\n青崖旧人。\n'
  );
  legacy.project.invalidate();

  // 更老的工程（.novel/）
  oldV1 = await makeTempProject(bundle.project, { prefix: 'legacy-v1', title: '更旧的书' });
  fs.renameSync(oldV1.rel('.novelwarden'), oldV1.rel('.novel'));
  oldV1.project = bundle.project.NovelProject.open(oldV1.dir);
  oldV1.project.invalidate();

  // 新工程（.novelwarden/）
  modern = await makeTempProject(bundle.project, { prefix: 'modern-nw', title: '新书' });
  modern.write('.novelwarden/config.md', '# 小说配置\n\n## 核心卖点\n\n新工程配置。\n');
  modern.write(
    '.novelwarden/characters/沈青.md',
    '---\nname: 沈青\ntags: [配角]\n---\n\n# 沈青\n\n## 身份\n\n新工程角色。\n'
  );
  modern.project.invalidate();
});

after(() => {
  if (legacy) cleanup(legacy.dir, bundle && bundle.db);
  if (oldV1) cleanup(oldV1.dir, bundle && bundle.db);
  if (modern) cleanup(modern.dir, bundle && bundle.db);
});

describe('旧工程 .novelforge/ 经 .novelwarden/ 路径调用工具', () => {
  test('catalog scope=character 列出 .novelforge/characters 里的角色卡，输出里看不到目录名', async () => {
    const r = await toolOf('catalog').run(makeCtx(legacy.project), { scope: 'character' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.includes('character:林昭'), r.text);
    assert.ok(!r.text.includes('.novelforge') && !r.text.includes('.novelwarden'), r.text);
  });

  test('read target=config 与 .novelwarden/config.md 路径都读到 .novelforge/config.md', async () => {
    for (const target of ['config', '.novelwarden/config.md']) {
      const r = await toolOf('read').run(makeCtx(legacy.project), { target });
      assert.equal(r.error, undefined, r.error);
      assert.ok(r.text.includes('旧工程配置'), r.text);
      assert.ok(r.text.startsWith('config\n'), r.text);
    }
  });

  // write 的 target 是对象名，新建只认对象名：落点由 locator 按实际元数据目录算，回执里看不到目录名；
  // 改已有的文件时照样可以给旧技能写的 `.novelwarden/...` 路径，由 locator 映射到实际目录。
  test('write character:林汐 落到 .novelforge/ 且绝不新建 .novelwarden/；按 .novelwarden/ 路径覆盖也映射过去', async () => {
    const card = '---\nname: 林汐\ntags: [配角]\n---\n\n# 林汐\n\n## 身份\n\n医女。\n';
    const r = await toolOf('write').run(makeCtx(legacy.project), {
      target: 'character:林汐',
      content: card,
    });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.text.startsWith('已写入 character:林汐'), r.text);
    assert.ok(!r.text.includes('.novelforge') && !r.text.includes('.novelwarden'), r.text);
    assert.equal(legacy.has('.novelforge/characters/林汐.md'), true);
    assert.equal(legacy.has('.novelwarden'), false, '绝不能在旧工程旁静默新建 .novelwarden/');

    const again = await toolOf('write').run(makeCtx(legacy.project), {
      target: '.novelwarden/characters/林汐.md',
      content: card.replace('医女。', '医女。会针灸。'),
      mode: 'overwrite',
    });
    assert.equal(again.error, undefined, again.error);
    assert.ok(legacy.read('.novelforge/characters/林汐.md').includes('会针灸'));
    assert.equal(legacy.has('.novelwarden'), false, '绝不能在旧工程旁静默新建 .novelwarden/');
  });

  test('edit 与 search 同样走映射', async () => {
    const ed = await toolOf('edit').run(makeCtx(legacy.project), {
      target: '.novelwarden/characters/林汐.md',
      old: '医女。',
      new: '游方医女。',
    });
    assert.equal(ed.error, undefined, ed.error);
    assert.ok(legacy.read('.novelforge/characters/林汐.md').includes('游方医女。'));

    const sr = await toolOf('search').run(makeCtx(legacy.project), {
      pattern: '游方医女',
      kinds: ['character'],
    });
    assert.equal(sr.error, undefined, sr.error);
    assert.ok(sr.text.includes('character:林汐#'), sr.text);
  });

  test('新工程 .novelwarden/ 的 catalog / read 行为不变', async () => {
    const ls = await toolOf('catalog').run(makeCtx(modern.project), { scope: 'character' });
    assert.ok(ls.text.includes('character:沈青'), ls.text);
    const rd = await toolOf('read').run(makeCtx(modern.project), { target: '.novelwarden/config.md' });
    assert.ok(rd.text.includes('新工程配置'), rd.text);
  });
});

// 从前旧工程要报「元数据目录：.novelforge/」，好让 agent 自己拼路径；现在 agent 只说对象名（MCP 领域抽象设计稿 3.4），
// 旧目录由 locator 换算，简报里不再出现任何元数据目录。
// 被批文件已经不在：locator 认不出，annotations 退回原路径（设计稿 9.2 第 8 条）。旧技能写的 `.novelwarden/…`
// 也得落到 `.novelforge/…` 那份批注上，与 locator 同一份映射，且绝不新建 `.novelwarden/`。
describe('旧工程上被批文件删了：annotations 用 .novelwarden/ 路径或对象名都找得到批注', () => {
  const CARD = '.novelforge/characters/旧卡.md';
  const BODY = '---\nname: 旧卡\n---\n\n# 旧卡\n\n## 身份\n\n她不爱说话。\n';

  test('open / reply 走通，输出里看不到元数据目录', async () => {
    const ctx = makeCtx(legacy.project);
    legacy.write(CARD, BODY);
    legacy.project.invalidate();
    const at = BODY.indexOf('她不爱说话。');
    const anchor = bundle.model.makeAnchor(BODY, at, at + '她不爱说话。'.length);
    assert.equal(anchor.ok, true);
    await bundle.feat.addAnnotationTo(ctx.workspace, legacy.project, CARD, { mode: 'discuss', note: '这句还要吗？', ...anchor.anchor });
    legacy.remove(CARD);
    legacy.project.invalidate();
    const tool = toolOf('annotations');
    try {
      const list = await tool.run(ctx, { action: 'list' });
      assert.match(list.text, /^## character:旧卡 · 1 条$/m);
      for (const target of ['.novelwarden/characters/旧卡.md', 'character:旧卡']) {
        const open = await tool.run(ctx, { action: 'open', target });
        assert.equal(open.error, undefined, open.error);
        assert.match(open.text, /^# 批注：character:旧卡$/m, target);
        assert.match(open.text, /读不到了/, target);
        assert.doesNotMatch(open.text, /\.novel(warden|forge)?\//, target);
      }
      const reply = await tool.run(ctx, { action: 'reply', target: '.novelwarden/characters/旧卡.md', id: 'a1', text: '整张卡删了，这条不用改了。' });
      assert.equal(reply.error, undefined, reply.error);
      assert.match(reply.text, /等你看/);
      assert.equal(legacy.has('.novelwarden'), false, '绝不能在旧工程旁静默新建 .novelwarden/');
    } finally {
      legacy.remove(legacy.project.annotationPathFor(CARD));
      legacy.project.invalidate();
    }
  });
});

describe('stateBrief 不报元数据目录', () => {
  test('新旧工程都不输出元数据目录行，也不露出目录名', async () => {
    for (const p of [legacy.project, oldV1.project, modern.project]) {
      const b = await bundle.stateBrief.buildStateBrief(p);
      assert.equal(b.includes('元数据目录'), false, b);
      assert.doesNotMatch(b, /\.novel(warden|forge)?\//, b);
    }
  });
});
