/**
 * 作者端「预览写前简报」的后端一半（`requestBriefPreview` → `briefPreview`，`views/briefPreview.ts`）。夹具是 sample-novel 的副本。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 回 `briefPreview`，带回同一个 `requestId` 与章号 | 回复是广播，前端靠它认是不是自己点的 |
 * | 正文与外部 agent 只传章号调 `brief` 拿到的逐字相同，文风指南整份 | 预览的就是 agent 拿到的那一份 |
 * | 块表、预算内字数、前文正文独立预算、「省略」「相关对象」 | 作者一眼看到哪些块带了多少字 |
 * | 不写盘 | 只读（第 4 条） |
 * | 章号不对回 `error`，不抛 | 前端开着的弹窗要有个交代 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { copyFixture } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let controller;
let posted = [];

/** 目录下每份文件的修改时间与大小（看有没有写盘）。 */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else if (!/\.db(-wal|-shm)?$/.test(e.name)) {
        const st = fs.statSync(p);
        out[path.relative(dir, p)] = `${st.size}:${st.mtimeMs}`;
      }
    }
  };
  walk(dir);
  return out;
}

async function ask(chapter, requestId = 'r1') {
  posted = [];
  await controller.handle({ type: 'requestBriefPreview', requestId, chapter });
  return posted.filter((m) => m.type === 'briefPreview');
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = copyFixture('brief-preview');
  project = new bundle.project.NovelProject(t.dir);
  controller = new bundle.controller.ChatController(project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('预览写前简报', () => {
  let msg;

  test('回一条 briefPreview，带回 requestId 与章号；不写盘', async () => {
    const before = snapshot(t.dir);
    const got = await ask(4, 'req-4');
    assert.equal(got.length, 1, JSON.stringify(posted.map((m) => m.type)));
    msg = got[0];
    assert.equal(msg.requestId, 'req-4');
    assert.equal(msg.chapter, 4);
    assert.equal(msg.error, undefined, msg.error);
    assert.deepEqual(snapshot(t.dir), before);
  });

  test('正文就是外部 agent 只传章号调 brief 拿到的那一份，文风指南与全局要求整份', async () => {
    const ctx = {
      project,
      workspace: new bundle.ws.Workspace(project),
      drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
      sessionId: 's1',
      signal: new AbortController().signal,
      usage: { record() {} },
      report: () => {},
    };
    const r = await bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief').run(ctx, { chapter: 4 });
    assert.equal(msg.preview.text, r.text);
    assert.ok(msg.preview.text.startsWith('# 第 4 章写前简报'), msg.preview.text.slice(0, 80));
    assert.ok(msg.preview.text.includes('## 文风指南') && msg.preview.text.includes('## 全局要求'));
  });

  test('块表：切片头打头、字数加起来是全文；上一章全文标独立预算；预算内字数不含它', () => {
    const p = msg.preview;
    assert.equal(p.maxChars, 12000);
    assert.equal(p.sections[0].title, '切片头');
    assert.equal(p.sections.reduce((n, s) => n + s.chars, 0), p.text.length);
    const prev = p.sections.find((s) => s.title === '上一章全文');
    assert.ok(prev && prev.own === true, JSON.stringify(p.sections));
    assert.equal(p.ownChars, prev.chars);
    assert.equal(p.used, p.text.length - p.ownChars);
    assert.ok(p.used <= p.maxChars, `${p.used}`);
    for (const title of ['文风指南', '全局要求', '相关人物', '本章细纲']) {
      assert.ok(p.sections.some((s) => s.title === title), title);
    }
  });

  test('「省略」「相关对象」逐行给出（这一章没有就是空数组）', () => {
    const p = msg.preview;
    assert.ok(Array.isArray(p.omitted) && Array.isArray(p.related));
    assert.equal(p.omitted.length > 0, p.text.includes('\n\n## 省略\n'));
    assert.equal(p.related.length > 0, p.text.includes('\n\n## 相关对象'));
    for (const line of [...p.omitted, ...p.related]) {
      assert.ok(!line.startsWith('- '), line);
    }
  });

  test('章号不对：回 error，不抛、不带 preview', async () => {
    for (const bad of [0, -1, 2.5]) {
      const [m] = await ask(bad, `bad-${bad}`);
      assert.ok(m, `第 ${bad} 章没回`);
      assert.equal(m.requestId, `bad-${bad}`);
      assert.equal(m.preview, undefined);
      assert.match(m.error, /章号/);
    }
  });

  test('还没有细纲、正文的章也拼得出（切片头照实说）', async () => {
    const [m] = await ask(40, 'far');
    assert.equal(m.error, undefined, m.error);
    assert.ok(m.preview.text.includes('第 40 章还没有细纲'), m.preview.text.slice(0, 300));
  });
});
