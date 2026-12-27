/**
 * 章节履历 WebUI 只读聚合与控制器消息（`views/ledger.ts`、`controller/index.ts`）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 全书总览 | 按章升序；同类取最后追加的一条（不受时间戳先后影响）；缺指纹判 unknown；坏行与读取失败各自标出 |
 * | 单章详情 | 重读正文算指纹；按追加顺序倒排；修改正文变 changed，恢复旧稿重算回到 current |
 * | 正文重读失败 | `readChapterLedger(..., { fresh: true })` 返回 `textError`；`buildChapterLedgerDetail` 省略 `textHash` 且全判 unknown |
 * | 只读不写盘 | 查完总览与单章后，工程目录一个字节没变，正文同步状态不变 |
 * | controller | `requestLedgerOverview` / `requestChapterLedger` 按需回复对应消息并带同一个 `requestId` |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let ws;

function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, ent.name);
      if (ent.isDirectory()) {
        walk(abs);
      } else if (!/\.(db|sqlite)(-\w+)?$/.test(ent.name)) {
        out[path.relative(dir, abs)] = fs.readFileSync(abs, 'utf8');
      }
    }
  };
  walk(dir);
  return out;
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsModel: './src/core/model/fs.ts',
    ws: './src/core/workspace/index.ts',
    ledger: './src/core/views/ledger.ts',
    controller: './src/core/controller/index.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'chapter-ledger-view', title: '夜渡行' });
  project = t.project;
  ws = new bundle.ws.Workspace(project);

  const ch1Text = '第一章夜渡正文。';
  const ch2Text = '第二章雨夜正文。';
  const ch3Text = '第三章回信正文。';
  const ch4Text = '第四章归途正文。';
  t.write('chapters/001-夜渡.txt', `${ch1Text}\n`);
  t.write('chapters/002-雨夜.txt', `${ch2Text}\n`);
  t.write('chapters/003-回信.txt', `${ch3Text}\n`);
  t.write('chapters/004-归途.txt', `${ch4Text}\n`);

  const h1 = bundle.fsModel.hash(ch1Text);
  const h2 = bundle.fsModel.hash(ch2Text);
  const oldHash = '0123456789abcdef';

  // 第 1 章：先 zhuque/high（时间戳反而更晚，测试按追加顺序），后 zhuque/ok（匹配现稿），再 calibrate/high（旧稿）
  t.write(
    '.novelwarden/ledger/001-夜渡.jsonl',
    [
      JSON.stringify({ v: 1, at: '2026-12-27T18:00:00+08:00', kind: 'zhuque', status: 'high', textHash: oldHash, summary: '旧检测' }),
      JSON.stringify({ v: 1, at: '2026-12-26T10:00:00+08:00', kind: 'zhuque', status: 'ok', textHash: h1, summary: '新检测' }),
      JSON.stringify({ v: 1, at: '2026-12-26T12:00:00+08:00', kind: 'calibrate', status: 'high', textHash: oldHash, summary: '旧校准', run: 'cal-1', by: 'agent-a', chars: 8, data: { note: '<b>raw</b>' } }),
    ].join('\n') + '\n'
  );

  // 第 2 章：缺指纹 + 坏行 + 一条正常记录
  t.write(
    '.novelwarden/ledger/002-雨夜.jsonl',
    [
      JSON.stringify({ v: 1, at: '2026-12-26T09:00:00+08:00', kind: 'custom-check', status: 'warn', summary: '手写无指纹' }),
      '{bad json line',
      JSON.stringify({ v: 1, at: '2026-12-26T11:00:00+08:00', kind: 'humanize', status: 'done', textHash: h2, summary: '已改写' }),
    ].join('\n') + '\n'
  );

  // 第 3 章：把履历路径做成目录，制造读取失败
  fs.mkdirSync(path.join(t.dir, '.novelwarden/ledger/003-回信.jsonl'), { recursive: true });

  // 第 4 章：无履历文件
  project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir, bundle.db);
});

describe('views/ledger › buildLedgerOverview 与 buildChapterLedgerDetail', () => {
  test('全书总览：按章升序、同类取最后追加、缺指纹 unknown、坏行与读取失败各自保留', async () => {
    const beforeFiles = snapshot(t.dir);
    const ov = await bundle.ledger.buildLedgerOverview(ws, project);
    assert.equal(ov.initialized, true);
    assert.deepEqual(
      ov.chapters.map((c) => c.no),
      [1, 2, 3],
      '无履历的第 4 章不进总览，有履历/坏行/读取失败的按章号升序'
    );

    const ch1 = ov.chapters[0];
    assert.equal(ch1.title, '夜渡');
    // calibrate 最后追加，zhuque 其次（且取最后追加的 ok，而不是时间戳更晚的 high）
    assert.deepEqual(
      ch1.latest.map((x) => [x.kind, x.status, x.versionState]),
      [
        ['calibrate', 'high', 'changed'],
        ['zhuque', 'ok', 'current'],
      ]
    );

    const ch2 = ov.chapters[1];
    assert.deepEqual(ch2.bad, [2]);
    const custom = ch2.latest.find((x) => x.kind === 'custom-check');
    assert.equal(custom?.versionState, 'unknown');
    const humanize = ch2.latest.find((x) => x.kind === 'humanize');
    assert.equal(humanize?.versionState, 'current');

    const ch3 = ov.chapters[2];
    assert.ok(ch3.error, '第 3 章履历读取失败应带 error');
    assert.deepEqual(ch3.latest, []);

    assert.deepEqual(snapshot(t.dir), beforeFiles, '读取总览不写盘');
  });

  test('单章详情：追加倒排、修改正文变 changed、恢复旧稿后重新比对回到 current', async () => {
    const detail1 = await bundle.ledger.buildChapterLedgerDetail(ws, project, 1);
    assert.equal(detail1.initialized, true);
    assert.equal(detail1.notFound, undefined);
    assert.equal(detail1.events.length, 3);
    assert.deepEqual(
      detail1.events.map((e) => [e.index, e.kind, e.status, e.versionState]),
      [
        [2, 'calibrate', 'high', 'changed'],
        [1, 'zhuque', 'ok', 'current'],
        [0, 'zhuque', 'high', 'changed'],
      ]
    );

    // 修改第 1 章正文并保存
    const orig = t.read('chapters/001-夜渡.txt');
    t.write('chapters/001-夜渡.txt', '第一章改写后的新正文。\n');
    const detailChanged = await bundle.ledger.buildChapterLedgerDetail(ws, project, 1);
    assert.equal(detailChanged.events.find((e) => e.index === 1)?.versionState, 'changed');

    // 恢复原稿后再重算，应回到 current
    t.write('chapters/001-夜渡.txt', orig);
    const detailRestored = await bundle.ledger.buildChapterLedgerDetail(ws, project, 1);
    assert.equal(detailRestored.events.find((e) => e.index === 1)?.versionState, 'current');
  });

  test('正文重读失败：返回 textError 且所有记录判为 unknown（不拿缓存伪装可靠指纹）', async () => {
    const failingWs = {
      read: async (rel) => {
        if (rel === 'chapters/001-夜渡.txt') {
          throw new Error('EACCES: 权限不足');
        }
        return ws.read(rel);
      },
    };
    const chapter1 = (await project.listChapters()).find((c) => c.order === 1);
    const raw = await bundle.ledger.readChapterLedger(failingWs, project, chapter1, { fresh: true });
    assert.match(raw.textError ?? '', /权限不足/);

    const detail = await bundle.ledger.buildChapterLedgerDetail(failingWs, project, 1);
    assert.match(detail.textError ?? '', /权限不足/);
    assert.equal(detail.textHash, undefined);
    assert.ok(detail.latest.every((x) => x.versionState === 'unknown'));
    assert.ok(detail.events.every((x) => x.versionState === 'unknown'));
  });

  test('未初始化目录与不存在的章：安全降级不抛错', async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-ledger-empty-'));
    try {
      const emptyProject = new bundle.project.NovelProject(emptyDir);
      const emptyWs = new bundle.ws.Workspace(emptyProject);
      const ov = await bundle.ledger.buildLedgerOverview(emptyWs, emptyProject);
      assert.equal(ov.initialized, false);
      assert.deepEqual(ov.chapters, []);

      const nf = await bundle.ledger.buildChapterLedgerDetail(ws, project, 999);
      assert.equal(nf.initialized, true);
      assert.equal(nf.notFound, true);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

describe('controller › requestLedgerOverview 与 requestChapterLedger', () => {
  test('按需回复对应消息并带同一个 requestId，不写盘', async () => {
    const beforeFiles = snapshot(t.dir);
    const posted = [];
    const controller = new bundle.controller.ChatController(project);
    controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
    try {
      await controller.handle({ type: 'requestLedgerOverview', requestId: 'ldg-ov-1' });
      const ovReply = posted.find((m) => m.type === 'ledgerOverview');
      assert.ok(ovReply);
      assert.equal(ovReply.requestId, 'ldg-ov-1');
      assert.deepEqual(ovReply.overview.chapters.map((c) => c.no), [1, 2, 3]);

      await controller.handle({ type: 'requestChapterLedger', requestId: 'ldg-ch-1', chapter: 1 });
      const chReply = posted.find((m) => m.type === 'chapterLedger');
      assert.ok(chReply);
      assert.equal(chReply.requestId, 'ldg-ch-1');
      assert.equal(chReply.detail.no, 1);
      assert.equal(chReply.detail.events.length, 3);

      assert.deepEqual(snapshot(t.dir), beforeFiles, '控制器查询不写盘');
    } finally {
      controller.dispose();
    }
  });
});
