/**
 * 作者审阅候选稿后端协议（B1.1）：`requestCandidateIndex` → `candidateIndex` 与 `requestCandidateDetail` → `candidateDetail`。
 *
 * 覆盖：
 * - 同号不同卷按精确路径关联，互不合并；
 * - 两份各三版按稿号计数为 2，已放弃/已采纳不计入待审；
 * - 仅候选稿、仅细纲新章、原章消失、同号歧义、坏索引各自归类；
 * - 索引不含正文与匿名分享引用，工程内 seq 单调递增；
 * - 固定版本详情核验稿号/版号/正文指纹，盲写读详情不碰原稿，全程不写盘。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let project;
let workspace;
let controller;
let posted = [];

function snapshotFiles(dir) {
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

function makeEnv(by = '测试写手') {
  return {
    workspace,
    project,
    by,
    async landing(no, opts = {}) {
      const p = bundle.locator.parseTarget(`chapter:${no}`);
      const r = bundle.locator.isTargetError(p) ? p : await bundle.locator.resolveForWrite(project, p, opts);
      if (bundle.locator.isTargetError(r)) {
        return { error: r.error };
      }
      return r.exists ? { error: `第 ${no} 章已存在` } : { relPath: r.relPath };
    },
  };
}

async function askIndex(requestId = 'idx-1') {
  posted = [];
  await controller.handle({ type: 'requestCandidateIndex', requestId });
  return posted.filter((m) => m.type === 'candidateIndex');
}

async function askDetail(id, version, requestId = 'det-1') {
  posted = [];
  await controller.handle({ type: 'requestCandidateDetail', requestId, id, version });
  return posted.filter((m) => m.type === 'candidateDetail');
}

async function askComparison(id, targetVersion, source, requestId = 'cmp-1') {
  posted = [];
  await controller.handle({ type: 'requestCandidateComparison', requestId, id, targetVersion, source });
  return posted.filter((m) => m.type === 'candidateComparison');
}

describe('B1.1 候选稿索引与固定版本读取', () => {
  const ids = {};
  let blindShareRef = '';

  before(async () => {
    bundle = loadBundle({
      host: './src/core/host.ts',
      project: './src/core/model/project.ts',
      ws: './src/core/workspace/index.ts',
      candidate: './src/core/features/candidate.ts',
      candidatesWs: './src/core/workspace/candidates.ts',
      locator: './src/core/tools/novel/locator.ts',
      controller: './src/core/controller/index.ts',
      db: './src/core/runtime/db.ts',
    });
    const settings = makeSettings({ contextWindow: 100000 });
    bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);

    // 合成工程：两卷含同号第 1 章、仅细纲第 2 章、原章将消失的第 3 章、用于同号歧义的第 4 章细纲
    t = await makeTempProject(bundle.project, { prefix: 'candidate-review' });
    t.write('chapters/第一卷/001-起航.txt', '第一卷第一章原始正文。');
    t.write('chapters/第二卷/001-重逢.txt', '第二卷第一章原始正文。');
    t.write('.novelwarden/summaries/第一卷/002-夜渡.md', '---\nno: 2\ntitle: 夜渡\n---\n\n## 细纲\n夜里渡河。\n');
    t.write('chapters/第一卷/003-旧痕.txt', '第三章将要消失的正文。');
    t.write('.novelwarden/summaries/第二卷/004-暗潮.md', '---\nno: 4\ntitle: 暗潮\n---\n\n## 细纲\n暗潮涌动。\n');
    t.write('chapters/第一卷/005-盲写.txt', '第五章盲写原稿秘密内容。');
    project = t.project;
    workspace = new bundle.ws.Workspace(project);
    controller = new bundle.controller.ChatController(project);
    controller.attach({ kind: 'editor', post: (m) => posted.push(m), reveal() {} });

    const env = makeEnv('写手甲');

    // 1. 同号不同卷：第一卷第 1 章（两份各三版）+ 第二卷第 1 章（一份一版）
    const c1a = await bundle.candidate.createFromChapter(env, 'chapters/第一卷/001-起航.txt', 'copy');
    await bundle.candidate.submitCandidate(env, { id: c1a.id, version: 1 }, 'write', () => '第一卷稿A第二版独特正文。');
    await bundle.candidate.submitCandidate(env, { id: c1a.id, version: 2 }, 'write', () => '第一卷稿A第三版独特正文。');
    ids.v1a = c1a.id;

    // 分享一版匿名引用，后续断言索引和详情绝不泄露
    const shared = await bundle.candidate.shareCandidate(env, { id: c1a.id, version: 3 });
    blindShareRef = shared.ref;

    const c1b = await bundle.candidate.createFromChapter(makeEnv('写手乙'), 'chapters/第一卷/001-起航.txt', 'copy');
    await bundle.candidate.submitCandidate(makeEnv('写手乙'), { id: c1b.id, version: 1 }, 'write', () => '第一卷稿B第二版独特正文。');
    await bundle.candidate.submitCandidate(makeEnv('写手乙'), { id: c1b.id, version: 2 }, 'write', () => '第一卷稿B第三版独特正文。');
    ids.v1b = c1b.id;

    const c2 = await bundle.candidate.createFromChapter(env, 'chapters/第二卷/001-重逢.txt', 'copy');
    await bundle.candidate.submitCandidate(env, { id: c2.id, version: 1 }, 'write', () => '第二卷第1章候选题材。');
    ids.v2 = c2.id;

    // 一份已放弃稿件（不应计入待审数）
    const cDiscarded = await bundle.candidate.createFromChapter(env, 'chapters/第二卷/001-重逢.txt', 'copy');
    await bundle.candidate.discardCandidate(env, { id: cDiscarded.id, version: 1 });
    ids.discarded = cDiscarded.id;

    // 2. 新章匹配镜像细纲（第一卷第 2 章）
    const cPlot = await bundle.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    await bundle.candidate.submitCandidate(env, { id: cPlot.id, version: 1 }, 'write', () => '第2章夜渡候选稿全文。');
    ids.plotOnly = cPlot.id;

    // 3. 仅候选稿（无正文无细纲的第 6 章）
    const cOnly = await bundle.candidate.createForNew(env, 6, { title: '晨雾', volume: '第一卷' });
    await bundle.candidate.submitCandidate(env, { id: cOnly.id, version: 1 }, 'write', () => '第6章仅候选稿正文内容。');
    ids.candidateOnly = cOnly.id;

    // 4. 已有原章消失（第 3 章创建后删除原文件）
    const cMissing = await bundle.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'copy');
    fs.unlinkSync(path.join(t.dir, 'chapters/第一卷/003-旧痕.txt'));
    ids.missingOrigin = cMissing.id;

    // 5. 同号歧义：新章预定在第一卷第 4 章，但第二卷已有第 4 章细纲
    const cAmbPlot = await bundle.candidatesWs.createCandidate(project, {
      mode: 'new',
      base: {
        no: 4,
        title: '暗潮别写',
        relPath: 'chapters/第一卷/004-暗潮别写.txt',
        fileHash: 'absent',
        newTitle: '暗潮别写',
        newVolume: '第一卷',
      },
      text: '第4章歧义细纲稿。',
      at: '2026-12-28T10:00:00+08:00',
      by: '写手丙',
    });
    ids.ambiguousPlot = cAmbPlot.id;

    // 6. 盲写稿（第 5 章）：创建后故意删除 base.txt，验证读详情不碰原稿
    const cRewrite = await bundle.candidate.createFromChapter(env, 'chapters/第一卷/005-盲写.txt', 'rewrite');
    await bundle.candidate.submitCandidate(env, { id: cRewrite.id, version: 1 }, 'write', () => '盲写独立正文内容。');
    fs.unlinkSync(path.join(project.candidatesDir, cRewrite.id, 'base.txt'));
    ids.rewrite = cRewrite.id;

    // 7. 坏索引（手造损坏 JSON）
    const badDir = path.join(project.candidatesDir, 'bad999');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'index.json'), '{not-valid-json', 'utf8');
    fs.writeFileSync(path.join(badDir, 'v1.txt'), '损坏索引的残留版本内容。', 'utf8');
    ids.damaged = 'bad999';

    // 8. 正文文件被篡改的稿件（用来验读取校验失败）
    const cTampered = await bundle.candidate.createForNew(env, 7, { title: '篡改测试', volume: '第一卷' });
    await bundle.candidate.submitCandidate(env, { id: cTampered.id, version: 1 }, 'write', () => '原始未篡改正文。');
    fs.writeFileSync(path.join(project.candidatesDir, cTampered.id, 'v2.txt'), '被手工改坏的正文。', 'utf8');
    ids.tampered = cTampered.id;
    // 等待夹具建稿触发的合并刷新落定，避免干扰首个用例的 resendFullState 计数断言。
    await new Promise((r) => setTimeout(r, 100));
  });

  after(() => {
    controller?.dispose();
    if (t) cleanup(t.dir, bundle?.db);
  });

  test('resendFullState 主动推送初始 candidateIndex 且 seq 递增', async () => {
    posted = [];
    await controller.resendFullState();
    const pushed = posted.filter((m) => m.type === 'candidateIndex');
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].requestId, undefined);
    assert.ok(pushed[0].seq >= 1);
    assert.equal(pushed[0].index.initialized, true);

    const next = await askIndex('req-seq-2');
    assert.equal(next.length, 1);
    assert.equal(next[0].requestId, 'req-seq-2');
    assert.equal(next[0].seq, pushed[0].seq + 1);
  });

  test('索引按稿号计数、按路径关联同号不同卷、歧义与坏索引单列、不含正文或分享引用', async () => {
    const before = snapshotFiles(t.dir);
    const [msg] = await askIndex('req-index');
    assert.ok(msg && msg.index, '应返回 candidateIndex');
    assert.equal(msg.error, undefined);

    const idx = msg.index;
    // 坏索引单列且不计入待审数
    assert.equal(idx.damaged.length, 1);
    assert.equal(idx.damaged[0].id, ids.damaged);
    assert.deepEqual(idx.damaged[0].versions, [1]);
    assert.ok(idx.damaged[0].reason);

    // 已放弃稿件不出现在 items / ambiguous 中
    const allOpenIds = [...idx.items, ...idx.ambiguous].map((e) => e.id);
    assert.ok(!allOpenIds.includes(ids.discarded), '已放弃稿件不应计入待审');
    assert.ok(!allOpenIds.includes(ids.damaged), '坏索引不应计入待审');
    assert.equal(idx.openCount, idx.items.length + idx.ambiguous.length);

    // 同号不同卷：第一卷第 1 章两份各三版计数为 2；第二卷第 1 章计数为 1，互不串台
    assert.equal(idx.countsByChapterPath['chapters/第一卷/001-起航.txt'], 2);
    assert.equal(idx.countsByChapterPath['chapters/第二卷/001-重逢.txt'], 1);

    const entryV1a = idx.items.find((e) => e.id === ids.v1a);
    const entryV1b = idx.items.find((e) => e.id === ids.v1b);
    const entryV2 = idx.items.find((e) => e.id === ids.v2);
    assert.equal(entryV1a.currentVersion, 3);
    assert.equal(entryV1a.versionCount, 3);
    assert.equal(entryV1a.volume, '第一卷');
    assert.deepEqual(entryV1a.binding, {
      kind: 'chapter',
      chapterPath: 'chapters/第一卷/001-起航.txt',
      volume: '第一卷',
    });
    assert.equal(entryV1b.currentVersion, 3);
    assert.equal(entryV1b.versionCount, 3);
    assert.equal(entryV2.volume, '第二卷');
    assert.equal(entryV2.binding.chapterPath, 'chapters/第二卷/001-重逢.txt');

    // 新章匹配镜像细纲
    const entryPlot = idx.items.find((e) => e.id === ids.plotOnly);
    assert.deepEqual(entryPlot.binding, {
      kind: 'plot',
      plotPath: '.novelwarden/summaries/第一卷/002-夜渡.md',
      volume: '第一卷',
    });
    assert.equal(idx.countsByPlotPath['.novelwarden/summaries/第一卷/002-夜渡.md'], 1);

    // 仅候选稿：不发明可打开的文件路径
    const entryOnly = idx.items.find((e) => e.id === ids.candidateOnly);
    assert.deepEqual(entryOnly.binding, { kind: 'candidateOnly', volume: '第一卷' });
    assert.equal('chapterPath' in entryOnly.binding, false);
    assert.equal('plotPath' in entryOnly.binding, false);

    // 歧义与原章消失单列在 ambiguous
    const ambMissing = idx.ambiguous.find((e) => e.id === ids.missingOrigin);
    assert.ok(ambMissing);
    assert.equal(ambMissing.binding.kind, 'unmatched');
    assert.equal(ambMissing.binding.reason, 'missingOrigin');

    const ambPlot = idx.ambiguous.find((e) => e.id === ids.ambiguousPlot);
    assert.ok(ambPlot);
    assert.equal(ambPlot.binding.kind, 'unmatched');
    assert.equal(ambPlot.binding.reason, 'ambiguousPlot');

    // 索引绝不含正文或匿名分享引用
    const serialized = JSON.stringify(msg);
    assert.ok(!serialized.includes('第一卷稿A第三版独特正文'), '索引不得包含候选正文');
    assert.ok(!serialized.includes('第6章仅候选稿正文内容'), '索引不得包含候选正文');
    assert.ok(!serialized.includes('blind:'), '索引不得包含匿名分享引用');
    assert.ok(!serialized.includes(blindShareRef), '索引不得包含具体分享引用');

    // 不写盘
    assert.deepEqual(snapshotFiles(t.dir), before);
  });

  test('固定版本详情：可读旧版与最新版，版本列表倒序，盲写不读原稿，不写盘', async () => {
    const before = snapshotFiles(t.dir);

    // 读旧版（第 2 版）
    const [m2] = await askDetail(ids.v1a, 2, 'det-v2');
    assert.equal(m2.requestId, 'det-v2');
    assert.equal(m2.error, undefined);
    assert.equal(m2.detail.id, ids.v1a);
    assert.equal(m2.detail.version, 2);
    assert.equal(m2.detail.currentVersion, 3);
    assert.equal(m2.detail.isCurrent, false);
    assert.equal(m2.detail.targetPath, 'chapters/第一卷/001-起航.txt');
    assert.equal(m2.detail.text, '第一卷稿A第二版独特正文。');
    assert.ok(m2.detail.baseHash && m2.detail.baseHash !== 'absent');
    assert.ok(m2.detail.textHash);
    assert.deepEqual(
      m2.detail.versions.map((v) => v.n),
      [3, 2, 1]
    );
    assert.equal('sha' in m2.detail.versions[0], false);
    assert.ok(!JSON.stringify(m2).includes('blind:'));

    // 读最新版（第 3 版）
    const [m3] = await askDetail(ids.v1a, 3, 'det-v3');
    assert.equal(m3.detail.version, 3);
    assert.equal(m3.detail.isCurrent, true);
    assert.equal(m3.detail.text, '第一卷稿A第三版独特正文。');

    // 盲写稿读详情不碰 base.txt（已删除 base.txt 仍应成功）
    const [mRewrite] = await askDetail(ids.rewrite, 2, 'det-rewrite');
    assert.equal(mRewrite.error, undefined);
    assert.equal(mRewrite.detail.text, '盲写独立正文内容。');
    assert.equal(mRewrite.detail.baseAvailable, true);

    assert.deepEqual(snapshotFiles(t.dir), before);
  });

  test('固定版本详情：拒绝非法稿号、错误版号、坏索引与被篡改正文', async () => {
    const before = snapshotFiles(t.dir);

    // 错误版号
    const [badVer] = await askDetail(ids.v1a, 99, 'e-ver');
    assert.equal(badVer.detail, undefined);
    assert.equal(badVer.errorCode, 'notFound');
    assert.match(badVer.error, /没有第 99 版/);

    // 非正整数版号
    for (const v of [0, -1, 1.5, NaN]) {
      const [m] = await askDetail(ids.v1a, v, 'e-inv-ver');
      assert.equal(m.errorCode, 'invalid');
    }

    // 非法稿号（路径穿越、匿名引用、带前缀）
    for (const badId of ['../etc', 'chapters/001.txt', blindShareRef, `candidate:${ids.v1a}`, 'abc']) {
      const [m] = await askDetail(badId, 1, 'e-inv-id');
      assert.equal(m.errorCode, 'invalid');
    }

    // 不存在的稿号
    const [notFound] = await askDetail('zzzz99', 1, 'e-nf');
    assert.equal(notFound.errorCode, 'notFound');

    // 坏索引
    const [damaged] = await askDetail(ids.damaged, 1, 'e-dmg');
    assert.equal(damaged.errorCode, 'damaged');

    // 正文文件被篡改
    const [tampered] = await askDetail(ids.tampered, 2, 'e-tamper');
    assert.equal(tampered.errorCode, 'damaged');

    assert.deepEqual(snapshotFiles(t.dir), before);
  });

  test('B1.3 只读版本对比：按需读取原稿、上一版与指定版本，盲写显式读原稿，全程不写盘', async () => {
    const env = makeEnv('写手丁');
    // 另建一份原稿完好的盲写稿，并分享一版盲审引用
    const cBlind = await bundle.candidate.createFromChapter(env, 'chapters/第一卷/005-盲写.txt', 'rewrite');
    await bundle.candidate.submitCandidate(env, { id: cBlind.id, version: 1 }, 'write', () => '盲写完好版第一稿。');
    await bundle.candidate.submitCandidate(env, { id: cBlind.id, version: 2 }, 'write', () => '盲写完好版第二稿。');
    const blindShare = await bundle.candidate.shareCandidate(env, { id: cBlind.id, version: 3 });
    const shareRecordPath = path.join(project.candidatesDir, 'shares.json');
    const shareBefore = fs.existsSync(shareRecordPath) ? fs.readFileSync(shareRecordPath, 'utf8') : '';

    // 修改正式正文以验证原稿后来变化时仍返回创建时原稿并标 origin=changed
    t.write('chapters/第一卷/001-起航.txt', '第一卷第一章后来被作者改过的正式正文。');
    project.invalidate();
    const before = snapshotFiles(t.dir);

    // 1. copy 稿对比创建时原稿（原稿后来已变）
    const [cmpBase] = await askComparison(ids.v1a, 3, { kind: 'base' }, 'cmp-base-1');
    assert.equal(cmpBase.requestId, 'cmp-base-1');
    assert.equal(cmpBase.error, undefined);
    assert.equal(cmpBase.comparison.compareText, '第一卷第一章原始正文。');
    assert.equal(cmpBase.comparison.origin, 'changed');
    assert.equal(cmpBase.comparison.mode, 'copy');
    assert.deepEqual(cmpBase.comparison.source, { kind: 'base' });
    assert.ok(!JSON.stringify(cmpBase).includes('blind:'));

    // 2. copy 稿对比上一版与指定版本
    const [cmpPrev] = await askComparison(ids.v1a, 3, { kind: 'version', version: 2 }, 'cmp-prev-1');
    assert.equal(cmpPrev.error, undefined);
    assert.equal(cmpPrev.comparison.compareText, '第一卷稿A第二版独特正文。');
    assert.deepEqual(cmpPrev.comparison.source, { kind: 'version', version: 2 });

    const [cmpV1] = await askComparison(ids.v1a, 3, { kind: 'version', version: 1 }, 'cmp-v1-1');
    assert.equal(cmpV1.error, undefined);
    assert.equal(cmpV1.comparison.compareText, '第一卷第一章原始正文。');

    // 3. 新章禁止对比原稿，但允许同稿版本间对比
    const [cmpNewBase] = await askComparison(ids.plotOnly, 2, { kind: 'base' }, 'cmp-new-base');
    assert.equal(cmpNewBase.comparison, undefined);
    assert.equal(cmpNewBase.errorCode, 'invalid');
    const [cmpNewVer] = await askComparison(ids.plotOnly, 2, { kind: 'version', version: 1 }, 'cmp-new-v1');
    assert.equal(cmpNewVer.error, undefined);
    assert.equal(cmpNewVer.comparison.mode, 'new');

    // 4. 盲写稿：主动请求对比原稿返回经校验的创建时原稿，不改变外部盲审分享
    const [cmpBlindBase] = await askComparison(cBlind.id, 3, { kind: 'base' }, 'cmp-blind-base');
    assert.equal(cmpBlindBase.error, undefined);
    assert.equal(cmpBlindBase.comparison.mode, 'rewrite');
    assert.equal(cmpBlindBase.comparison.compareText, '第五章盲写原稿秘密内容。');
    assert.ok(!JSON.stringify(cmpBlindBase).includes(blindShare.ref));
    if (shareBefore) {
      assert.equal(fs.readFileSync(shareRecordPath, 'utf8'), shareBefore, '盲写对比原稿不得改动盲审分享记录');
    }

    // 5. 原稿缺失/损坏返回 damaged（ids.rewrite 在 before 中已删 base.txt）
    const [cmpMissingBase] = await askComparison(ids.rewrite, 2, { kind: 'base' }, 'cmp-dmg-base');
    assert.equal(cmpMissingBase.comparison, undefined);
    assert.equal(cmpMissingBase.errorCode, 'damaged');

    // 6. 非法输入与不存在的版本/稿号
    const [cmpBadId] = await askComparison('../etc', 1, { kind: 'base' }, 'cmp-bad-id');
    assert.equal(cmpBadId.errorCode, 'invalid');
    const [cmpBadVer] = await askComparison(ids.v1a, 3, { kind: 'version', version: 99 }, 'cmp-bad-ver');
    assert.equal(cmpBadVer.errorCode, 'notFound');
    const [cmpBadSrc] = await askComparison(ids.v1a, 3, { kind: 'version', version: 0 }, 'cmp-bad-src');
    assert.equal(cmpBadSrc.errorCode, 'invalid');
    const [cmpTampered] = await askComparison(ids.tampered, 1, { kind: 'version', version: 2 }, 'cmp-tamper');
    assert.equal(cmpTampered.errorCode, 'damaged');

    assert.deepEqual(snapshotFiles(t.dir), before, '只读版本对比全程不得写盘');
  });

  test('B1.4：连续交稿合并刷新索引且不触发全书重扫，正文变动与放弃/清理同步刷新', async () => {
    const waitUntil = async (pred, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    const env = makeEnv('连续交稿写手');
    t.write('chapters/006-连读测试.txt', '第六章原始正文。');
    project.invalidate();

    // 先建立一次基线签名
    await askIndex('idx-b14-base');
    posted = [];

    // 连续创建 + 3 次返修（共 4 次落盘）：走 onCandidatesChanged 合并刷新，不应触发 state/project 全书重扫
    const created = await bundle.candidate.createFromChapter(env, 'chapters/006-连读测试.txt', 'copy');
    await bundle.candidate.submitCandidate(env, { id: created.id, version: 1 }, 'write', () => '第六章第 2 版正文。');
    await bundle.candidate.submitCandidate(env, { id: created.id, version: 2 }, 'write', () => '第六章第 3 版正文。');
    await bundle.candidate.submitCandidate(env, { id: created.id, version: 3 }, 'write', () => '第六章第 4 版正文。');

    await waitUntil(
      () => posted.filter((m) => m.type === 'candidateIndex').at(-1)?.index.items.find((e) => e.id === created.id)?.currentVersion === 4
    );
    const idxMsgs = posted.filter((m) => m.type === 'candidateIndex');
    assert.ok(idxMsgs.length >= 1 && idxMsgs.length < 4, `连续 4 次交稿应合并刷新（< 4 次），实际 ${idxMsgs.length}`);
    assert.equal(posted.filter((m) => m.type === 'state').length, 0, '候选稿写入不应触发全书 pushState');
    const latest = idxMsgs.at(-1);
    const item = latest.index.items.find((e) => e.id === created.id);
    assert.ok(item, '最新索引应包含新交稿件');
    assert.equal(item.currentVersion, 4);
    assert.equal(item.origin, 'same');
    const seqAfterSubmit = latest.seq;

    // 正式正文修改后 pushState：即使待审份数未变，原稿状态变为 changed 也必须推新索引
    posted = [];
    t.write('chapters/006-连读测试.txt', '第六章作者修改后的正文。');
    await controller.pushState({ dedupe: true });
    await waitUntil(() => posted.some((m) => m.type === 'candidateIndex'));
    const afterEdit = posted.filter((m) => m.type === 'candidateIndex');
    assert.equal(afterEdit.length, 1, '正文改动导致 origin 变化时应推一次新索引');
    assert.ok(afterEdit[0].seq > seqAfterSubmit, 'seq 应单调递增');
    assert.equal(afterEdit[0].index.items.find((e) => e.id === created.id)?.origin, 'changed');

    // 放弃稿件：立即经合并刷新从待审列表移除
    posted = [];
    await bundle.candidate.discardCandidate(env, { id: created.id, version: 4 });
    await waitUntil(() => posted.some((m) => m.type === 'candidateIndex'));
    const afterDiscard = posted.filter((m) => m.type === 'candidateIndex');
    assert.equal(afterDiscard.length, 1, '放弃后应推送更新后的索引');
    assert.equal(afterDiscard[0].index.items.find((e) => e.id === created.id), undefined);
  });

  test('B2.1：B2.3 接入写回保护前，控制器不开放 applyCandidate / discardCandidate 写入口', async () => {
    const before = snapshotFiles(t.dir);
    const [d] = await askDetail(ids.v1a, 3, 'det-before-b23');
    assert.equal(d.detail.targetPath, 'chapters/第一卷/001-起航.txt');
    posted = [];
    await controller.handle({
      type: 'applyCandidate',
      requestId: 'act-1',
      id: ids.v1a,
      version: 3,
      baseHash: d.detail.baseHash,
      expectedTextHash: d.detail.textHash,
      expectedNo: d.detail.no,
      expectedTargetPath: d.detail.targetPath,
    });
    await controller.handle({
      type: 'discardCandidate',
      requestId: 'act-2',
      id: ids.v1a,
      version: 3,
      expectedBaseHash: d.detail.baseHash,
      expectedNo: d.detail.no,
      expectedTargetPath: d.detail.targetPath,
    });
    assert.equal(posted.filter((m) => m.type === 'candidateActionResult').length, 0);
    assert.deepEqual(snapshotFiles(t.dir), before);
  });
});
