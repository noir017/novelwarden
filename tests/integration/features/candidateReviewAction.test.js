/**
 * B2.1：作者审阅采纳与放弃的服务端校验（applyCandidateForAuthor / discardCandidateForAuthor / candidateLanding）。
 *
 * 覆盖：
 * - 新建（有细纲 / 仅候选稿）、替换（copy / rewrite、BOM+CRLF 保真）；
 * - 空稿（空白、仅 Markdown 一级标题、已有空章不走幂等绕过）；
 * - 旧版、返修、放弃（仅影响该稿与其盲审分享，其余稿/分享/正文不动）、清理；
 * - 改名、换卷（已有章与新章细纲）、原章被改/被删；
 * - 抢建同号空文件（同路径与不同路径）；
 * - 重复请求（串行与并发采纳幂等、重复放弃幂等）；
 * - 非法入参、绑定错配、坏索引与篡改正文；所有冲突场景严格不写盘。
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let b;
let t;
let project;
let workspace;

function makeEnv(by = '作者') {
  return {
    workspace,
    project,
    by,
    landing: b.candidateTarget.candidateLanding(project),
  };
}

function snapshotChapters(dir) {
  const chaptersRoot = path.join(dir, 'chapters');
  const out = {};
  if (!fs.existsSync(chaptersRoot)) return out;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else {
        out[path.relative(dir, p).replace(/\\/g, '/')] = fs.readFileSync(p, 'utf8');
      }
    }
  };
  walk(chaptersRoot);
  return out;
}

async function readDetail(id, version) {
  const res = await b.reviewView.readCandidateReviewDetail(workspace, project, id, version);
  assert.equal(res.ok, true, `readCandidateReviewDetail(${id}@${version}) 失败：${res.error}`);
  return res.detail;
}

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    ws: './src/core/workspace/index.ts',
    candidate: './src/core/features/candidate.ts',
    candidatesWs: './src/core/workspace/candidates.ts',
    candidateTarget: './src/core/tools/novel/candidateTarget.ts',
    reviewView: './src/core/views/candidateReview.ts',
    blind: './src/core/runtime/blindShares.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  const fake = makeFakeHost({ name: 'standalone', settings: () => settings });
  fake.setReviewVerdict(undefined);
  b.host.initHost(fake.host);
});

beforeEach(async () => {
  if (t) cleanup(t.dir, b.db);
  t = await makeTempProject(b.project, { prefix: 'b21-cand-action' });
  project = t.project;
  t.write('chapters/第一卷/001-起航.txt', '\uFEFF\r\n第一章原始正文。\r\n\r\n第二段。\r\n');
  t.write('.novelwarden/summaries/第一卷/002-夜渡.md', '---\nno: 2\ntitle: 夜渡\n---\n\n## 细纲\n夜里渡河。\n');
  t.write('chapters/第一卷/003-旧痕.txt', '第三章原始正文。');
  t.write('chapters/第二卷/004-暗潮.txt', '第四章原始正文。');
  project.invalidate();
  workspace = new b.ws.Workspace(project);
});

after(() => {
  if (t) cleanup(t.dir, b?.db);
});

describe('B2.1 采纳与放弃的服务端校验', () => {
  test('新建：有细纲与仅候选稿均按共享 landing 正确落盘，detail.targetPath 与落盘路径一致', async () => {
    const env = makeEnv('写手甲');

    // 1. 有细纲新章（第 2 章）
    const cPlot = await b.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    await b.candidate.submitCandidate(env, { id: cPlot.id, version: 1 }, 'write', () => '第二章夜渡候选正文。');
    const dPlot = await readDetail(cPlot.id, 2);
    assert.equal(dPlot.targetPath, 'chapters/第一卷/002-夜渡.txt');
    assert.equal(dPlot.baseHash, 'absent');

    const rPlot = await b.candidate.applyCandidateForAuthor(env, {
      id: cPlot.id,
      version: 2,
      baseHash: dPlot.baseHash,
      expectedTextHash: dPlot.textHash,
      expectedNo: dPlot.no,
      expectedTargetPath: dPlot.targetPath,
    });
    assert.equal(rPlot.ok, true, rPlot.error);
    assert.equal(rPlot.apply.relPath, 'chapters/第一卷/002-夜渡.txt');
    assert.equal(rPlot.apply.already, false);
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/002-夜渡.txt'), 'utf8'), '第二章夜渡候选正文。');

    // 2. 仅候选稿新章（无细纲，第 6 章）
    const cOnly = await b.candidate.createForNew(env, 6, { title: '晨雾', volume: '第二卷' });
    await b.candidate.submitCandidate(env, { id: cOnly.id, version: 1 }, 'write', () => '第六章晨雾正文。');
    const dOnly = await readDetail(cOnly.id, 2);
    assert.equal(dOnly.targetPath, 'chapters/第二卷/006-晨雾.txt');

    const rOnly = await b.candidate.applyCandidateForAuthor(env, {
      id: cOnly.id,
      version: 2,
      baseHash: dOnly.baseHash,
      expectedTextHash: dOnly.textHash,
      expectedNo: dOnly.no,
      expectedTargetPath: dOnly.targetPath,
    });
    assert.equal(rOnly.ok, true, rOnly.error);
    assert.equal(rOnly.apply.relPath, 'chapters/第二卷/006-晨雾.txt');
    assert.equal(fs.readFileSync(t.rel('chapters/第二卷/006-晨雾.txt'), 'utf8'), '第六章晨雾正文。');
  });

  test('替换：copy 与 rewrite 均逐字保真（BOM/CRLF 不丢失）', async () => {
    const env = makeEnv('写手甲');

    // copy 替换：保留 BOM 与 CRLF
    const cCopy = await b.candidate.createFromChapter(env, 'chapters/第一卷/001-起航.txt', 'copy');
    const nextText = '\uFEFF\r\n第一章精修正文。\r\n\r\n第二段。\r\n';
    await b.candidate.submitCandidate(env, { id: cCopy.id, version: 1 }, 'write', () => nextText);
    const dCopy = await readDetail(cCopy.id, 2);

    const rCopy = await b.candidate.applyCandidateForAuthor(env, {
      id: cCopy.id,
      version: 2,
      baseHash: dCopy.baseHash,
      expectedTextHash: dCopy.textHash,
      expectedNo: dCopy.no,
      expectedTargetPath: dCopy.targetPath,
    });
    assert.equal(rCopy.ok, true, rCopy.error);
    assert.equal(rCopy.apply.already, false);
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/001-起航.txt'), 'utf8'), nextText);

    // rewrite（盲写）替换
    const cRewrite = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'rewrite');
    await b.candidate.submitCandidate(env, { id: cRewrite.id, version: 1 }, 'write', () => '第三章盲写全新正文。');
    const dRewrite = await readDetail(cRewrite.id, 2);

    const rRewrite = await b.candidate.applyCandidateForAuthor(env, {
      id: cRewrite.id,
      version: 2,
      baseHash: dRewrite.baseHash,
      expectedTextHash: dRewrite.textHash,
      expectedNo: dRewrite.no,
      expectedTargetPath: dRewrite.targetPath,
    });
    assert.equal(rRewrite.ok, true, rRewrite.error);
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/003-旧痕.txt'), 'utf8'), '第三章盲写全新正文。');
  });

  test('空稿拦截：空初版、纯空白、仅 Markdown 一级标题与已有空章均拒绝且不写盘', async () => {
    const env = makeEnv('写手甲');

    // 1. 新章 v1 空稿
    const cNewEmpty = await b.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    const dNew1 = await readDetail(cNewEmpty.id, 1);
    const snap1 = snapshotChapters(t.dir);
    const rNew1 = await b.candidate.applyCandidateForAuthor(env, {
      id: cNewEmpty.id,
      version: 1,
      baseHash: dNew1.baseHash,
      expectedTextHash: dNew1.textHash,
      expectedNo: dNew1.no,
      expectedTargetPath: dNew1.targetPath,
    });
    assert.equal(rNew1.ok, false);
    assert.equal(rNew1.errorCode, 'invalid');
    assert.deepEqual(snapshotChapters(t.dir), snap1);

    // 2. 纯空白
    await b.candidate.submitCandidate(env, { id: cNewEmpty.id, version: 1 }, 'write', () => '  \t\r\n　　\n');
    const dNew2 = await readDetail(cNewEmpty.id, 2);
    const rNew2 = await b.candidate.applyCandidateForAuthor(env, {
      id: cNewEmpty.id,
      version: 2,
      baseHash: dNew2.baseHash,
      expectedTextHash: dNew2.textHash,
      expectedNo: dNew2.no,
      expectedTargetPath: dNew2.targetPath,
    });
    assert.equal(rNew2.ok, false);
    assert.equal(rNew2.errorCode, 'invalid');
    assert.deepEqual(snapshotChapters(t.dir), snap1);

    // 3. 仅 Markdown 一级标题
    t.write('chapters/第二卷/007-标题章.md', '# 第七章 标题章\n\n原有正文。\n');
    project.invalidate();
    const cMdOnlyHeading = await b.candidate.createFromChapter(env, 'chapters/第二卷/007-标题章.md', 'rewrite');
    await b.candidate.submitCandidate(env, { id: cMdOnlyHeading.id, version: 1 }, 'write', () => '# 第七章 标题章\n\n   ');
    const dMd = await readDetail(cMdOnlyHeading.id, 2);
    const rMd = await b.candidate.applyCandidateForAuthor(env, {
      id: cMdOnlyHeading.id,
      version: 2,
      baseHash: dMd.baseHash,
      expectedTextHash: dMd.textHash,
      expectedNo: dMd.no,
      expectedTargetPath: dMd.targetPath,
    });
    assert.equal(rMd.ok, false);
    assert.equal(rMd.errorCode, 'invalid');
    assert.equal(fs.readFileSync(t.rel('chapters/第二卷/007-标题章.md'), 'utf8'), '# 第七章 标题章\n\n原有正文。\n');

    // 4. 盲写 v1 空稿不得覆盖原章
    const cRewrite = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'rewrite');
    const dRw1 = await readDetail(cRewrite.id, 1);
    const rRw1 = await b.candidate.applyCandidateForAuthor(env, {
      id: cRewrite.id,
      version: 1,
      baseHash: dRw1.baseHash,
      expectedTextHash: dRw1.textHash,
      expectedNo: dRw1.no,
      expectedTargetPath: dRw1.targetPath,
    });
    assert.equal(rRw1.ok, false);
    assert.equal(rRw1.errorCode, 'invalid');
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/003-旧痕.txt'), 'utf8'), '第三章原始正文。');

    // 5. 已有空章 + 空候选稿：不得借 already: true 绕过空稿拦截
    t.write('chapters/第一卷/005-空章.txt', '   \n');
    project.invalidate();
    const cEmptyOrigin = await b.candidate.createFromChapter(env, 'chapters/第一卷/005-空章.txt', 'copy');
    const dEmptyOrigin = await readDetail(cEmptyOrigin.id, 1);
    const rEmptyOrigin = await b.candidate.applyCandidateForAuthor(env, {
      id: cEmptyOrigin.id,
      version: 1,
      baseHash: dEmptyOrigin.baseHash,
      expectedTextHash: dEmptyOrigin.textHash,
      expectedNo: dEmptyOrigin.no,
      expectedTargetPath: dEmptyOrigin.targetPath,
    });
    assert.equal(rEmptyOrigin.ok, false);
    assert.equal(rEmptyOrigin.errorCode, 'invalid');
  });

  test('旧版与返修：非最新版采纳或放弃一律返回 staleVersion 且不写盘', async () => {
    const env = makeEnv('写手甲');
    const c = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: c.id, version: 1 }, 'write', () => '第三章第二版。');
    const d2 = await readDetail(c.id, 2);

    // 确认期间外部又交了一版（返修至 v3）
    await b.candidate.submitCandidate(env, { id: c.id, version: 2 }, 'write', () => '第三章第三版。');
    const snap = snapshotChapters(t.dir);

    const rApplyStale = await b.candidate.applyCandidateForAuthor(env, {
      id: c.id,
      version: 2,
      baseHash: d2.baseHash,
      expectedTextHash: d2.textHash,
      expectedNo: d2.no,
      expectedTargetPath: d2.targetPath,
    });
    assert.equal(rApplyStale.ok, false);
    assert.equal(rApplyStale.errorCode, 'staleVersion');
    assert.deepEqual(snapshotChapters(t.dir), snap);

    const rDiscardStale = await b.candidate.discardCandidateForAuthor(env, {
      id: c.id,
      version: 2,
      expectedBaseHash: d2.baseHash,
      expectedNo: d2.no,
      expectedTargetPath: d2.targetPath,
    });
    assert.equal(rDiscardStale.ok, false);
    assert.equal(rDiscardStale.errorCode, 'staleVersion');
    assert.equal((await b.candidatesWs.readCandidate(project, c.id)).index.state, 'open');
  });

  test('放弃与隔离：仅影响该稿及其盲审分享，同章其他稿、分享与正式正文原样不动；已放弃稿不可采纳', async () => {
    const envA = makeEnv('写手甲');
    const envB = makeEnv('写手乙');
    const cA = await b.candidate.createFromChapter(envA, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(envA, { id: cA.id, version: 1 }, 'write', () => '第三章稿A正文。');
    const shareA = await b.candidate.shareCandidate(envA, { id: cA.id, version: 2 });

    const cB = await b.candidate.createFromChapter(envB, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(envB, { id: cB.id, version: 1 }, 'write', () => '第三章稿B正文。');
    const shareB = await b.candidate.shareCandidate(envB, { id: cB.id, version: 2 });

    const dA = await readDetail(cA.id, 2);
    const snap = snapshotChapters(t.dir);

    // 绑定错配时拒绝放弃，不撤销分享
    const badBind = await b.candidate.discardCandidateForAuthor(envA, {
      id: cA.id,
      version: 2,
      expectedTargetPath: 'chapters/第二卷/004-暗潮.txt',
    });
    assert.equal(badBind.ok, false);
    assert.equal(badBind.errorCode, 'conflict');
    assert.equal(b.blind.blindRead('read', { target: shareA.ref })?.isError, false, '绑定错配拒绝时不得撤销分享');

    // 正常放弃稿 A
    const rDiscard = await b.candidate.discardCandidateForAuthor(envA, {
      id: cA.id,
      version: 2,
      expectedBaseHash: dA.baseHash,
      expectedNo: dA.no,
      expectedTargetPath: dA.targetPath,
    });
    assert.equal(rDiscard.ok, true, rDiscard.error);
    assert.equal(rDiscard.discard.already, false);
    assert.equal(rDiscard.discard.revokedShares, 1);

    // 验证隔离：稿 A 放弃且其分享撤销；稿 B 仍 open 且其分享有效；正式正文未变
    assert.equal((await b.candidatesWs.readCandidate(project, cA.id)).index.state, 'discarded');
    assert.equal(b.blind.blindRead('read', { target: shareA.ref })?.isError, true);
    assert.equal((await b.candidatesWs.readCandidate(project, cB.id)).index.state, 'open');
    assert.equal(b.blind.blindRead('read', { target: shareB.ref })?.isError, false, '另一份候选稿的盲审分享必须保持有效');
    assert.deepEqual(snapshotChapters(t.dir), snap);

    // 重复放弃幂等
    const rAgain = await b.candidate.discardCandidateForAuthor(envA, {
      id: cA.id,
      version: 2,
      expectedBaseHash: dA.baseHash,
      expectedNo: dA.no,
      expectedTargetPath: dA.targetPath,
    });
    assert.equal(rAgain.ok, true);
    assert.equal(rAgain.discard.already, true);
    assert.equal(rAgain.discard.revokedShares, 0);

    // 已放弃稿不可采纳
    const rApplyDiscarded = await b.candidate.applyCandidateForAuthor(envA, {
      id: cA.id,
      version: 2,
      baseHash: dA.baseHash,
      expectedTextHash: dA.textHash,
      expectedNo: dA.no,
      expectedTargetPath: dA.targetPath,
    });
    assert.equal(rApplyDiscarded.ok, false);
    assert.equal(rApplyDiscarded.errorCode, 'conflict');
    assert.deepEqual(snapshotChapters(t.dir), snap);
  });

  test('清理：确认期间候选稿被清进回收站后，采纳与放弃均返回 notFound 且不写盘', async () => {
    const env = makeEnv('写手甲');
    const c = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: c.id, version: 1 }, 'write', () => '第三章待清理版。');
    const d = await readDetail(c.id, 2);

    const record = await b.candidatesWs.readCandidate(project, c.id);
    assert.equal(await b.candidate.removeCandidate(project, record), true);
    const snap = snapshotChapters(t.dir);

    const rApply = await b.candidate.applyCandidateForAuthor(env, {
      id: c.id,
      version: 2,
      baseHash: d.baseHash,
      expectedTextHash: d.textHash,
      expectedNo: d.no,
      expectedTargetPath: d.targetPath,
    });
    assert.equal(rApply.ok, false);
    assert.equal(rApply.errorCode, 'notFound');

    const rDiscard = await b.candidate.discardCandidateForAuthor(env, {
      id: c.id,
      version: 2,
      expectedBaseHash: d.baseHash,
      expectedNo: d.no,
      expectedTargetPath: d.targetPath,
    });
    assert.equal(rDiscard.ok, false);
    assert.equal(rDiscard.errorCode, 'notFound');
    assert.deepEqual(snapshotChapters(t.dir), snap);
  });

  test('改名、换卷、原章被改与被删：一律 conflict 且不写盘', async () => {
    const env = makeEnv('写手甲');

    // 1. 已有章改名
    const cRename = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: cRename.id, version: 1 }, 'write', () => '第三章改名测试。');
    const dRename = await readDetail(cRename.id, 2);
    fs.renameSync(t.rel('chapters/第一卷/003-旧痕.txt'), t.rel('chapters/第一卷/003-新名.txt'));
    project.invalidate();
    const snapRename = snapshotChapters(t.dir);
    const rRename = await b.candidate.applyCandidateForAuthor(env, {
      id: cRename.id,
      version: 2,
      baseHash: dRename.baseHash,
      expectedTextHash: dRename.textHash,
      expectedNo: dRename.no,
      expectedTargetPath: dRename.targetPath,
    });
    assert.equal(rRename.ok, false);
    assert.equal(rRename.errorCode, 'conflict');
    assert.deepEqual(snapshotChapters(t.dir), snapRename);

    // 2. 已有章换卷
    const cMoveVol = await b.candidate.createFromChapter(env, 'chapters/第二卷/004-暗潮.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: cMoveVol.id, version: 1 }, 'write', () => '第四章换卷测试。');
    const dMoveVol = await readDetail(cMoveVol.id, 2);
    fs.renameSync(t.rel('chapters/第二卷/004-暗潮.txt'), t.rel('chapters/第一卷/004-暗潮.txt'));
    project.invalidate();
    const snapMoveVol = snapshotChapters(t.dir);
    const rMoveVol = await b.candidate.applyCandidateForAuthor(env, {
      id: cMoveVol.id,
      version: 2,
      baseHash: dMoveVol.baseHash,
      expectedTextHash: dMoveVol.textHash,
      expectedNo: dMoveVol.no,
      expectedTargetPath: dMoveVol.targetPath,
    });
    assert.equal(rMoveVol.ok, false);
    assert.equal(rMoveVol.errorCode, 'conflict');
    assert.deepEqual(snapshotChapters(t.dir), snapMoveVol);

    // 3. 新章细纲改名（landing 路径变化）
    const cPlotRename = await b.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    await b.candidate.submitCandidate(env, { id: cPlotRename.id, version: 1 }, 'write', () => '第二章正文。');
    const dPlotRename = await readDetail(cPlotRename.id, 2);
    fs.renameSync(
      t.rel('.novelwarden/summaries/第一卷/002-夜渡.md'),
      t.rel('.novelwarden/summaries/第一卷/002-夜渡改名.md')
    );
    project.invalidate();
    const snapPlotRename = snapshotChapters(t.dir);
    const rPlotRename = await b.candidate.applyCandidateForAuthor(env, {
      id: cPlotRename.id,
      version: 2,
      baseHash: dPlotRename.baseHash,
      expectedTextHash: dPlotRename.textHash,
      expectedNo: dPlotRename.no,
      expectedTargetPath: dPlotRename.targetPath,
    });
    assert.equal(rPlotRename.ok, false);
    assert.equal(rPlotRename.errorCode, 'conflict');
    assert.deepEqual(snapshotChapters(t.dir), snapPlotRename);

    // 4. 新章细纲换卷
    fs.mkdirSync(t.rel('.novelwarden/summaries/第二卷'), { recursive: true });
    fs.renameSync(
      t.rel('.novelwarden/summaries/第一卷/002-夜渡改名.md'),
      t.rel('.novelwarden/summaries/第二卷/002-夜渡.md')
    );
    project.invalidate();
    const rPlotMoveVol = await b.candidate.applyCandidateForAuthor(env, {
      id: cPlotRename.id,
      version: 2,
      baseHash: dPlotRename.baseHash,
      expectedTextHash: dPlotRename.textHash,
      expectedNo: dPlotRename.no,
      expectedTargetPath: dPlotRename.targetPath,
    });
    assert.equal(rPlotMoveVol.ok, false);
    assert.equal(rPlotMoveVol.errorCode, 'conflict');
    assert.deepEqual(snapshotChapters(t.dir), snapPlotRename);

    // 5. 原章被作者修改后采纳
    const cEdited = await b.candidate.createFromChapter(env, 'chapters/第一卷/001-起航.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: cEdited.id, version: 1 }, 'write', () => '第一章候选修改。');
    const dEdited = await readDetail(cEdited.id, 2);
    t.write('chapters/第一卷/001-起航.txt', '作者刚改过的第一章。');
    project.invalidate();
    const rEdited = await b.candidate.applyCandidateForAuthor(env, {
      id: cEdited.id,
      version: 2,
      baseHash: dEdited.baseHash,
      expectedTextHash: dEdited.textHash,
      expectedNo: dEdited.no,
      expectedTargetPath: dEdited.targetPath,
    });
    assert.equal(rEdited.ok, false);
    assert.equal(rEdited.errorCode, 'conflict');
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/001-起航.txt'), 'utf8'), '作者刚改过的第一章。');

    // 6. 原章被删后采纳
    fs.unlinkSync(t.rel('chapters/第一卷/001-起航.txt'));
    project.invalidate();
    const rDeleted = await b.candidate.applyCandidateForAuthor(env, {
      id: cEdited.id,
      version: 2,
      baseHash: dEdited.baseHash,
      expectedTextHash: dEdited.textHash,
      expectedNo: dEdited.no,
      expectedTargetPath: dEdited.targetPath,
    });
    assert.equal(rDeleted.ok, false);
    assert.equal(rDeleted.errorCode, 'conflict');
    assert.equal(fs.existsSync(t.rel('chapters/第一卷/001-起航.txt')), false);
  });

  test('抢建同号空文件：同路径或不同路径均拦截为 conflict 且保留空文件不动', async () => {
    const env = makeEnv('写手甲');

    // 1. 同路径抢建 0 字节空文件
    const cSamePath = await b.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    await b.candidate.submitCandidate(env, { id: cSamePath.id, version: 1 }, 'write', () => '第二章正文。');
    const dSamePath = await readDetail(cSamePath.id, 2);

    t.write('chapters/第一卷/002-夜渡.txt', '');
    // 故意不调 project.invalidate()，验证实时落盘守卫也能拦下并发抢建的空文件
    const rSamePath = await b.candidate.applyCandidateForAuthor(env, {
      id: cSamePath.id,
      version: 2,
      baseHash: dSamePath.baseHash,
      expectedTextHash: dSamePath.textHash,
      expectedNo: dSamePath.no,
      expectedTargetPath: dSamePath.targetPath,
    });
    assert.equal(rSamePath.ok, false);
    assert.equal(rSamePath.errorCode, 'conflict');
    assert.equal(fs.readFileSync(t.rel('chapters/第一卷/002-夜渡.txt'), 'utf8'), '');

    // 2. 不同路径（另一卷/不同标题）抢建同号空文件
    fs.unlinkSync(t.rel('chapters/第一卷/002-夜渡.txt'));
    project.invalidate();
    t.write('chapters/第二卷/002-占位.txt', '');
    const rOtherPath = await b.candidate.applyCandidateForAuthor(env, {
      id: cSamePath.id,
      version: 2,
      baseHash: dSamePath.baseHash,
      expectedTextHash: dSamePath.textHash,
      expectedNo: dSamePath.no,
      expectedTargetPath: dSamePath.targetPath,
    });
    assert.equal(rOtherPath.ok, false);
    assert.equal(rOtherPath.errorCode, 'conflict');
    assert.equal(fs.existsSync(t.rel('chapters/第一卷/002-夜渡.txt')), false);
    assert.equal(fs.readFileSync(t.rel('chapters/第二卷/002-占位.txt'), 'utf8'), '');
  });

  test('重复请求：串行与并发重复采纳均幂等返回 already，不多写一次', async () => {
    const env = makeEnv('写手甲');
    const c = await b.candidate.createForNew(env, 2, { title: '夜渡', volume: '第一卷' });
    await b.candidate.submitCandidate(env, { id: c.id, version: 1 }, 'write', () => '第二章幂等正文。');
    const d = await readDetail(c.id, 2);
    const req = {
      id: c.id,
      version: 2,
      baseHash: d.baseHash,
      expectedTextHash: d.textHash,
      expectedNo: d.no,
      expectedTargetPath: d.targetPath,
    };

    // 并发两次相同采纳请求
    const [r1, r2] = await Promise.all([
      b.candidate.applyCandidateForAuthor(env, req),
      b.candidate.applyCandidateForAuthor(env, req),
    ]);
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.ok, true, r2.error);
    assert.equal([r1.apply.already, r2.apply.already].filter((x) => !x).length, 1, '并发重发应只有一次实际写盘');
    assert.equal([r1.apply.already, r2.apply.already].filter(Boolean).length, 1, '另一次应返回 already: true');

    // 串行第三次再发，仍返回 already: true 且不改动文件 mtime
    const mtimeBefore = fs.statSync(t.rel('chapters/第一卷/002-夜渡.txt')).mtimeMs;
    const r3 = await b.candidate.applyCandidateForAuthor(env, req);
    assert.equal(r3.ok, true);
    assert.equal(r3.apply.already, true);
    assert.equal(fs.statSync(t.rel('chapters/第一卷/002-夜渡.txt')).mtimeMs, mtimeBefore);
  });

  test('非法入参、指纹/目标错配、坏索引与篡改正文：精确归类且不写盘', async () => {
    const env = makeEnv('写手甲');
    const c = await b.candidate.createFromChapter(env, 'chapters/第一卷/003-旧痕.txt', 'copy');
    await b.candidate.submitCandidate(env, { id: c.id, version: 1 }, 'write', () => '第三章校验正文。');
    const d = await readDetail(c.id, 2);
    const snap = snapshotChapters(t.dir);

    // 1. 非法入参
    for (const bad of [
      null,
      { id: '../etc', version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash },
      { id: `candidate:${c.id}`, version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash },
      { id: c.id, version: 0, baseHash: d.baseHash, expectedTextHash: d.textHash },
      { id: c.id, version: 2, baseHash: 'not-a-hash', expectedTextHash: d.textHash },
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: 'short' },
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash, expectedNo: -1 },
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash, expectedTargetPath: '../escape.txt' },
    ]) {
      const r = await b.candidate.applyCandidateForAuthor(env, bad);
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, 'invalid');
    }

    // 2. 绑定错配（章号、路径、正文指纹、原稿基线）
    for (const mismatch of [
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash, expectedNo: 99 },
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: d.textHash, expectedTargetPath: 'chapters/第一卷/001-起航.txt' },
      { id: c.id, version: 2, baseHash: d.baseHash, expectedTextHash: '0123456789abcdef' },
      { id: c.id, version: 2, baseHash: 'fedcba9876543210', expectedTextHash: d.textHash },
    ]) {
      const r = await b.candidate.applyCandidateForAuthor(env, mismatch);
      assert.equal(r.ok, false);
      assert.equal(r.errorCode, 'conflict');
    }

    // 3. 正文文件被篡改 → damaged
    fs.writeFileSync(path.join(project.candidatesDir, c.id, 'v2.txt'), '被篡改后的内容', 'utf8');
    const rTampered = await b.candidate.applyCandidateForAuthor(env, {
      id: c.id,
      version: 2,
      baseHash: d.baseHash,
      expectedTextHash: d.textHash,
      expectedNo: d.no,
      expectedTargetPath: d.targetPath,
    });
    assert.equal(rTampered.ok, false);
    assert.equal(rTampered.errorCode, 'damaged');

    // 4. 坏索引 → damaged
    const badDir = path.join(project.candidatesDir, 'bad001');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'index.json'), '{broken-json', 'utf8');
    const rBroken = await b.candidate.applyCandidateForAuthor(env, {
      id: 'bad001',
      version: 1,
      baseHash: 'absent',
      expectedTextHash: '0123456789abcdef',
    });
    assert.equal(rBroken.ok, false);
    assert.equal(rBroken.errorCode, 'damaged');

    assert.deepEqual(snapshotChapters(t.dir), snap);
  });
});
