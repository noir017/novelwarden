/**
 * C1 全书「需核对」连续性事实空缺与失效原句定位集成测试（`src/core/views/continuityReview.ts`）。
 *
 * 覆盖六类验收场景（全部使用临时合成书）：
 * 1. 无事实：已同步章（含 fresh 与微改 minor）缺少连续性事实，且明确说明「缺少记录不代表剧情矛盾」；
 * 2. 原句仍在：证据原句仍在正文，不误报失效，计入 standingEvidenceCount；
 * 3. 原句失效：证据原句已不在对应章正文，准确列出正文与细纲路径；
 * 4. 未同步 / 同步后大改（stale）/ 空章：不混入连续性空缺或失效，避免与「待同步」重复提醒；
 * 5. 后文变化：后文已同步章节「状态变更」出现相关变化时，与 `brief` 同口径命中，失效条挂在原条下不重复；
 * 6. 同号不同卷：严格按镜像路径配对、按各自正文核对，绝不按章号错配；
 * 以及：与 `brief` 判定一致且全书统计独立于 `brief` 截断、只读零写盘、修完重扫立即刷新。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle, loadModule } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const { hash } = loadModule('src/core/model/fs.ts');

let bundle;
const dirs = [];

const pad = (no) => String(no).padStart(3, '0');

function writeChapter(
  t,
  no,
  {
    vol = '',
    title = `第${no}回`,
    body = `第 ${no} 天，风从山口吹过来。`,
    facts = '',
    state = '无',
    synced = true,
    stale = false,
    sourceHash,
    writePlot = true,
  } = {}
) {
  const prefix = vol ? `${vol}/` : '';
  const chapterRel = `chapters/${prefix}${pad(no)}-${title}.txt`;
  const plotRel = `.novelwarden/summaries/${prefix}${pad(no)}-${title}.md`;
  t.write(chapterRel, body);
  if (writePlot) {
    const sh = sourceHash ?? (synced ? (stale ? '0000000000000000' : hash(body.trim())) : undefined);
    t.write(
      plotRel,
      `---\nno: ${no}\ntitle: ${title}\n${sh ? `sourceHash: ${sh}\n` : ''}cast: [阿禾]\n---\n\n# 第${no}章 ${title}\n\n` +
        `## 梗概\n\n阿禾在机场。\n\n## 出场人物\n\n阿禾\n\n## 关键事件\n\n- 训练\n\n## 状态变更\n\n${state}\n\n## 连续性事实\n\n${facts || '（待补充）'}\n`
    );
  }
  return { chapterRel, plotRel };
}

function snapshotTreeFiles(root) {
  const snap = new Map();
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else {
        snap.set(path.relative(root, full), fs.readFileSync(full, 'utf8'));
      }
    }
  };
  walk(root);
  return snap;
}

before(() => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    continuityReview: './src/core/views/continuityReview.ts',
    projectView: './src/core/views/projectView.ts',
    builder: './src/core/context/builder.ts',
    recipes: './src/core/context/recipes.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
});

after(() => {
  for (const dir of dirs) {
    cleanup(dir, bundle?.db);
  }
});

describe('buildContinuityReview & summarizeContinuityFacts (C1)', () => {
  test('覆盖无事实（含微改）、原句仍在、原句失效、未同步排除、后文变化、只读与修完刷新', async () => {
    const t = await makeTempProject(bundle.project, { prefix: 'c1-core' });
    dirs.push(t.dir);
    const { project } = t;

    t.write('.novelwarden/characters/阿禾.md', '---\nname: 阿禾\naliases: []\ntags: [主角]\n---\n\n# 阿禾\n');

    // 第 1 章：已同步，原句仍在，且第 4 章有后文状态变更 -> 进 followUpChanges，不进 brokenEvidence
    const body1 = '阿禾握着操纵杆，滑翔机一歪，教练从后座伸手接了过去。';
    const ch1 = writeChapter(t, 1, {
      title: '初学滑翔',
      body: body1,
      facts: '- 阿禾驾驶滑翔机需要教练在后座接管 〔证据：「教练从后座伸手接了过去」〕',
      state: '- 阿禾：开始学滑翔机，离不开教练',
    });

    // 第 2 章：已同步，原句已失效，且第 4 章有后文状态变更 -> 进 brokenEvidence 并直接挂 followUps，不重复进 followUpChanges
    const ch2 = writeChapter(t, 2, {
      title: '左腕旧伤',
      body: '阿禾在机库里安静擦拭着机翼上的露水，没有受伤。',
      facts: '- 阿禾左腕被缆绳磨破，缠着白布 〔证据：「白布渗出暗红血迹」〕',
      state: '- 阿禾：在机库保养滑翔机',
    });

    // 第 3 章：已同步（fresh），无连续性事实 -> 进 gaps
    const ch3 = writeChapter(t, 3, {
      title: '雨天停飞',
      body: '大雨下了一整天，跑道积水没过脚踝。',
      facts: '',
    });

    // 第 4 章：已同步（有普通事实 + 后文状态变更，对应第 1 章滑翔机与第 2 章左腕）
    const body4 = '阿禾独自拉起机头，滑翔机平稳掠过松林。她的左腕已经彻底痊愈，拆掉了白布。';
    const ch4 = writeChapter(t, 4, {
      title: '单飞考核',
      body: body4,
      facts: '- 阿禾通过单飞考核 〔证据：「滑翔机平稳掠过松林」〕',
      state: '- 阿禾：通过单飞考核，能独自驾驶滑翔机；左腕伤口彻底痊愈拆掉白布',
    });

    // 第 5 章：已同步但正文做了 2 字微改（minor），无连续性事实 -> 按 syncFresh 仍算已同步，进 gaps 且 freshness='minor'
    const body5Base = '傍晚时分，机库铁门缓缓落下，远山只剩一道淡淡的剪影。'.repeat(12);
    const body5Minor = body5Base.replace('淡淡的', '浅浅的');
    const hash5 = hash(body5Base.trim());
    const ch5 = writeChapter(t, 5, {
      title: '微改无事实',
      body: body5Minor,
      sourceHash: hash5,
      facts: '',
    });
    // 写入同期基准，让 scanChapters 把第 5 章认成 minor
    t.write(`.novelwarden/checkpoints/syncbase/${hash5}.txt`, body5Base);

    // 第 6 章：未同步（无 sourceHash）且无事实 -> 必须排除
    writeChapter(t, 6, {
      title: '未同步草稿',
      body: '这是一章尚未同步的新稿。',
      synced: false,
      facts: '- 不该被核对的未同步事实 〔证据：「根本不存在的原句」〕',
    });

    // 第 7 章：同步后大改（stale）-> 必须排除
    writeChapter(t, 7, {
      title: '大改待同步',
      body: '正文已大幅改写，与旧指纹对不上。',
      stale: true,
      facts: '',
    });

    // 第 8 章：空章（0 字）-> 必须排除
    writeChapter(t, 8, {
      title: '空白章',
      body: '   ',
      facts: '',
    });

    const beforeSnap = snapshotTreeFiles(t.dir);
    project.invalidate();
    const report = await bundle.continuityReview.buildContinuityReview(project);
    const afterSnap = snapshotTreeFiles(t.dir);
    assert.deepEqual(afterSnap, beforeSnap, 'buildContinuityReview 必须严格只读、不写盘');

    assert.equal(report.syncedChapters, 5, '仅计入 5 章已同步（1~5 章），排除未同步/stale/空章');
    assert.equal(report.totalFacts, 3);
    assert.equal(report.standingEvidenceCount, 2, '第 1 章与第 4 章原句仍在');
    assert.match(report.note, /缺少记录不代表剧情矛盾/, '必须明确提示缺少记录不代表剧情矛盾');

    // 无事实：第 3 章（fresh）与第 5 章（minor）
    assert.deepEqual(
      report.gaps.map((g) => ({ no: g.no, chapterPath: g.chapterPath, plotPath: g.plotPath, freshness: g.freshness })),
      [
        { no: 3, chapterPath: ch3.chapterRel, plotPath: ch3.plotRel, freshness: 'fresh' },
        { no: 5, chapterPath: ch5.chapterRel, plotPath: ch5.plotRel, freshness: 'minor' },
      ]
    );

    // 原句失效：仅第 2 章，且直接挂上第 4 章的后文状态变更
    assert.equal(report.brokenEvidence.length, 1);
    assert.equal(report.brokenEvidence[0].no, 2);
    assert.equal(report.brokenEvidence[0].chapterPath, ch2.chapterRel);
    assert.equal(report.brokenEvidence[0].plotPath, ch2.plotRel);
    assert.equal(report.brokenEvidence[0].evidence, '白布渗出暗红血迹');
    assert.ok(
      report.brokenEvidence[0].followUps.some((f) => f.chapter === 4 && f.plotPath === ch4.plotRel),
      '失效条应直接附带第 4 章的后文状态变更'
    );

    // 后文变化：仅第 1 章（第 2 章已在 brokenEvidence 展示，不重复列出）
    assert.equal(report.followUpChanges.length, 1);
    assert.equal(report.followUpChanges[0].no, 1);
    assert.equal(report.followUpChanges[0].chapterPath, ch1.chapterRel);
    assert.ok(
      report.followUpChanges[0].followUps.some((f) => f.chapter === 4 && f.text.includes('单飞考核')),
      '第 1 章应命中第 4 章的单飞考核状态变更'
    );

    // 工程树里的轻量汇总应与按需报告口径一致
    const tree = await bundle.projectView.buildProjectTree(project);
    assert.deepEqual(tree.continuityFacts, {
      syncedChapters: 5,
      gapCount: 2,
      withFactsChapters: 3,
      factCount: 3,
    });

    // 修完刷新：补回第 2 章原句到正文并同步、给第 3 章补上连续性事实
    const fixedBody2 = '阿禾在机库里安静擦拭着机翼上的露水，左腕的白布渗出暗红血迹。';
    writeChapter(t, 2, {
      title: '左腕旧伤',
      body: fixedBody2,
      facts: '- 阿禾左腕被缆绳磨破，缠着白布 〔证据：「白布渗出暗红血迹」〕',
      state: '- 阿禾：在机库保养滑翔机',
    });
    writeChapter(t, 3, {
      title: '雨天停飞',
      body: '大雨下了一整天，跑道积水没过脚踝。',
      facts: '- 跑道因大雨积水停飞 〔证据：「跑道积水没过脚踝」〕',
    });
    project.invalidate();
    const refreshed = await bundle.continuityReview.buildContinuityReview(project);
    assert.equal(refreshed.brokenEvidence.length, 0, '修完原句后失效列表应立即清零');
    assert.deepEqual(refreshed.gaps.map((g) => g.no), [5], '第 3 章补齐事实后不再出现在无事实列表');
    assert.equal(refreshed.standingEvidenceCount, 4);
  });

  test('同号不同卷严格按镜像路径配对、按各自正文核对，绝不跨卷错配', async () => {
    const t = await makeTempProject(bundle.project, { prefix: 'c1-volumes' });
    dirs.push(t.dir);
    const { project } = t;

    // 第一卷第 1 章：原句在第一卷正文里 -> 原句仍在
    const v1 = writeChapter(t, 1, {
      vol: '第一卷',
      title: '开篇',
      body: '林昭把青铜钥匙藏进了窗台下的砖缝里。',
      facts: '- 林昭把青铜钥匙藏在窗台下 〔证据：「把青铜钥匙藏进了窗台下的砖缝里」〕',
    });

    // 第二卷第 1 章（同号不同卷）：它的证据句只在第一卷正文里，不在第二卷正文里 -> 必须按第二卷正文判为原句失效
    const v2 = writeChapter(t, 1, {
      vol: '第二卷',
      title: '开篇',
      body: '雪落满山谷，林昭推开木门，桌上只有一盏油灯。',
      facts: '- 林昭带走了青铜钥匙 〔证据：「把青铜钥匙藏进了窗台下的砖缝里」〕',
    });

    // 第二卷第 2 章：无连续性事实
    const v2ch2 = writeChapter(t, 2, {
      vol: '第二卷',
      title: '雪夜',
      body: '风雪整夜未停，柴火发出噼啪声。',
      facts: '',
    });

    project.invalidate();
    const report = await bundle.continuityReview.buildContinuityReview(project);

    assert.equal(report.syncedChapters, 3, '同号不同卷两章均计入已同步章数');
    assert.equal(report.standingEvidenceCount, 1, '只有第一卷第 1 章原句仍在');
    assert.equal(report.brokenEvidence.length, 1, '只有第二卷第 1 章原句失效');
    assert.equal(report.brokenEvidence[0].volume, '第二卷');
    assert.equal(report.brokenEvidence[0].chapterPath, v2.chapterRel);
    assert.equal(report.brokenEvidence[0].plotPath, v2.plotRel);
    assert.notEqual(report.brokenEvidence[0].chapterPath, v1.chapterRel);
    assert.equal(report.gaps.length, 1);
    assert.equal(report.gaps[0].volume, '第二卷');
    assert.equal(report.gaps[0].chapterPath, v2ch2.chapterRel);
    assert.equal(report.gaps[0].plotPath, v2ch2.plotRel);
  });

  test('与 brief 判定一致，且全书统计独立于 brief 的字数预算截断', async () => {
    const t = await makeTempProject(bundle.project, { prefix: 'c1-brief-parity' });
    dirs.push(t.dir);
    const { project } = t;

    t.write('.novelwarden/characters/阿禾.md', '---\nname: 阿禾\naliases: []\ntags: [主角]\n---\n\n# 阿禾\n');

    // 建 18 章已同步章：每章都有一条事实，其中前 15 章原句全部失效（超过 brief 紧预算截断上限），第 16 章有状态变更，第 17-18 章无事实
    for (let no = 1; no <= 15; no++) {
      writeChapter(t, no, {
        title: `旧章${no}`,
        body: `第 ${no} 章正文已重写，只剩下平静的日常描述。`,
        facts: `- 第 ${no} 章阿禾在北坡修理滑翔机 〔证据：「第 ${no} 章不存在的旧原句」〕`,
      });
    }
    writeChapter(t, 16, {
      title: '单飞转折',
      body: '阿禾在北坡修好了滑翔机，顺利完成了试飞。',
      facts: '- 阿禾修好滑翔机完成试飞 〔证据：「顺利完成了试飞」〕',
      state: '- 阿禾：在北坡修好滑翔机并完成试飞',
    });
    writeChapter(t, 17, { title: '无事实一', body: '第 17 章平静度过。', facts: '' });
    writeChapter(t, 18, { title: '无事实二', body: '第 18 章平静度过。', facts: '' });
    // 第 19 章为未同步计划章，用来跑 brief
    writeChapter(t, 19, {
      title: '新任务',
      body: '',
      synced: false,
      facts: '',
    });

    project.invalidate();
    const plot19 = (await project.listPlots()).find((p) => p.no === 19);
    // 用很紧的 charBudget 跑 brief，确认 brief 会截断旧事实，但全书核对仍统计全部 15 条失效与 2 章无事实
    const built = await bundle.builder.buildContext(
      project,
      { mode: 'brief', target: { kind: 'manuscript', plotRelPath: plot19.relPath }, targetNo: 19, ask: '', charBudget: 2500 },
      bundle.recipes.briefConfig({ fullTextChapters: 0 })
    );
    const briefFactsIncluded = built.items.filter((i) => i.layer === 'facts' && i.variants && (i.status === 'included' || i.status === 'degraded'));
    const briefText = briefFactsIncluded.map((i) => i.text).join('\n');

    const report = await bundle.continuityReview.buildContinuityReview(project);
    assert.equal(report.brokenEvidence.length, 15, '全书核对必须覆盖全部 15 条失效原句，不受 brief 预算截断影响');
    assert.equal(report.gaps.length, 2, '全书核对必须覆盖全部 2 章无事实');
    assert.ok(briefFactsIncluded.length < 15, '确认 brief 在紧预算下确实发生了截断');
    // brief 保留下来的失效条也应与 continuityReview 一致地标出待核/后文变化
    assert.match(briefText, /待核|原句已不在正文/);
    assert.ok(
      report.brokenEvidence[0].followUps.some((f) => f.chapter === 16),
      '第 1 章与 brief 同口径命中第 16 章后文状态变更'
    );
  });

  test('A2 钥匙样例：全书核对与 brief 同口径保留第 32 章、回报省略数并提供回正文路径', async () => {
    const t = await makeTempProject(bundle.project, { prefix: 'c1-a2-key' });
    dirs.push(t.dir);
    const { project } = t;

    t.write('.novelwarden/characters/小林.md', '---\nname: 小林\naliases: []\ntags: [主角]\n---\n\n# 小林\n');
    t.write('.novelwarden/characters/小周.md', '---\nname: 小周\naliases: []\ntags: []\n---\n\n# 小周\n');

    writeChapter(t, 3, {
      title: '领钥匙',
      body: '管事把仓库钥匙交给小林保管。',
      facts: '- 小林保管仓库钥匙。 〔证据：「把仓库钥匙交给小林保管」〕',
    });
    writeChapter(t, 10, { title: '第十回', state: '- 小林：仓库钥匙仍由自己保管。' });
    writeChapter(t, 16, { title: '第十六回', state: '- 小林：将仓库钥匙随身保管。' });
    const ch32 = writeChapter(t, 32, { title: '归还钥匙', state: '- 小林：仓库钥匙已经交还给了管理员。' });
    writeChapter(t, 33, { title: '第33回', state: '- 小周：听说仓库钥匙的事，与自己无关。' });
    for (let no = 34; no <= 44; no++) {
      writeChapter(t, no, { title: `第${no}回`, state: '- 小周：养伤期间没有外出。' });
    }

    project.invalidate();
    const report = await bundle.continuityReview.buildContinuityReview(project);
    assert.equal(report.followUpChanges.length, 1);
    const entry = report.followUpChanges[0];
    assert.equal(entry.no, 3);
    assert.deepEqual(entry.followUps.map((f) => f.chapter), [16, 32]);
    assert.equal(entry.followUpsOmitted, 1);
    assert.ok(entry.followUps.every((f) => f.name === '小林'), '无关人物小周不得混入');
    assert.equal(entry.followUps[1].chapterPath, ch32.chapterRel, '最近一次命中应附精确正文路径以便回正文核实');
    assert.equal(entry.followUps[1].plotPath, ch32.plotRel);
  });

  test('A4 微改后的原文对照：覆盖句中否定、句后追加反转、远处标点微调、重复引文、基线缺失与 .md 标题口径', async () => {
    const t = await makeTempProject(bundle.project, { prefix: 'a4-minor-diff' });
    dirs.push(t.dir);
    const { project } = t;

    t.write('.novelwarden/characters/小林.md', '---\nname: 小林\naliases: []\ntags: [主角]\n---\n\n# 小林\n');

    const quote = '管事当众宣布，准许独自入库的人里添上小林。';
    const filler = '库房檐下的风铃随风轻响，院里的石板路泛着微潮的冷意。'.repeat(6);
    const baseBody = `第 19 天，院子里照常点名。\n\n${quote}\n\n${filler}\n\n天黑以后各自散了。`;
    const setupMinor = (no, title, base, edited, { ext = 'txt', withSyncBase = true } = {}) => {
      const chapterRel = `chapters/${pad(no)}-${title}.${ext}`;
      const plotRel = `.novelwarden/summaries/${pad(no)}-${title}.md`;
      const sh = hash(base.trim());
      t.write(chapterRel, edited);
      t.write(
        plotRel,
        `---\nno: ${no}\ntitle: ${title}\nsourceHash: ${sh}\ncast: [小林]\n---\n\n# 第${no}章 ${title}\n\n` +
          `## 梗概\n\n核对样例。\n\n## 出场人物\n\n小林\n\n## 关键事件\n\n- 宣布\n\n## 状态变更\n\n无\n\n## 连续性事实\n\n` +
          `- 小林取得独自开北库的资格 〔证据：「${quote}」〕\n`
      );
      if (withSyncBase) {
        t.write(`.novelwarden/checkpoints/syncbase/${sh}.txt`, base);
      }
      return { chapterRel, plotRel, sourceHash: sh };
    };

    // 1. 句中否定：仍按 syncFresh 算 minor，原句失效且给出修改前后句段
    const ch1 = setupMinor(1, '句中否定', baseBody, baseBody.replace('准许独自入库', '未准许独自入库'));
    // 2. 句后追加反转：原句仍在，不判原句失效，但能在 minorEditChecks 看到新增反转
    const ch2 = setupMinor(
      2,
      '句后反转',
      baseBody,
      baseBody.replace('里添上小林。', '里添上小林。管事笑了笑，说刚才只是演练，作不得数。')
    );
    // 3. 远处标点微调：原句仍在、不判失效，且原句附近未改（status === 'unchanged'）
    const ch3 = setupMinor(3, '远处标点', baseBody, baseBody.replace('照常点名。', '照常点名！'));
    // 4. 重复引文：同一原句出现两次，无法唯一定位，标明无法核实并提供原文入口
    const dupBase = `${baseBody}\n\n散会前他又大声念了一遍：${quote}`;
    const ch4 = setupMinor(
      4,
      '重复引文',
      dupBase,
      dupBase.replace('又大声念了一遍：管事当众宣布，准许独自入库', '又大声念了一遍：管事当众宣布，未准许独自入库')
    );
    // 5. Markdown .md 带 # 标题的远处标点微调：基线与当前正文同口径 stripH1，不误报标题假 diff
    const mdBase = `# 第 5 章 标题口径\n\n${baseBody}`;
    const ch5 = setupMinor(5, '标题口径', mdBase, mdBase.replace('各自散了。', '各自散了！'), { ext: 'md' });

    const beforeSnap = snapshotTreeFiles(t.dir);
    project.invalidate();
    const report = await bundle.continuityReview.buildContinuityReview(project);
    const afterSnap = snapshotTreeFiles(t.dir);
    assert.deepEqual(afterSnap, beforeSnap, '微改原文对照必须严格只读、不写盘');

    assert.equal(report.syncedChapters, 5, '5 章均为微改（minor），保持现有 syncFresh 判据');
    assert.deepEqual(
      report.brokenEvidence.map((b) => b.no),
      [1],
      '只有句中否定（第 1 章）判为原句失效；句后反转、远处标点与重复引文（仍留有一处）不应误判为原句失效'
    );
    assert.equal(report.standingEvidenceCount, 4);

    const byNo = new Map((report.minorEditChecks ?? []).map((m) => [m.no, m]));
    assert.equal(byNo.size, 5);

    // 第 1 章：句中否定
    const m1 = byNo.get(1);
    assert.equal(m1.freshness, 'minor');
    assert.equal(m1.sourceHash, ch1.sourceHash);
    assert.notEqual(m1.currentHash, m1.sourceHash);
    assert.equal(m1.evidenceStands, false);
    assert.equal(m1.status, 'changed');
    assert.match(m1.before, /准许独自入库的人里添上小林/);
    assert.match(m1.after, /未准许独自入库的人里添上小林/);
    assert.equal(m1.chapterPath, ch1.chapterRel);
    assert.equal(m1.plotPath, ch1.plotRel);

    // 第 2 章：句后追加反转
    const m2 = byNo.get(2);
    assert.equal(m2.freshness, 'minor');
    assert.equal(m2.evidenceStands, true);
    assert.equal(m2.status, 'changed');
    assert.match(m2.after, /刚才只是演练，作不得数/);
    assert.ok(m2.changes.some((x) => x.inserted.includes('刚才只是演练')));
    assert.equal(m2.chapterPath, ch2.chapterRel);

    // 第 3 章：远处标点微调
    const m3 = byNo.get(3);
    assert.equal(m3.freshness, 'minor');
    assert.equal(m3.evidenceStands, true);
    assert.equal(m3.status, 'unchanged');
    assert.equal(m3.before, undefined);
    assert.equal(m3.chapterPath, ch3.chapterRel);

    // 第 4 章：重复引文
    const m4 = byNo.get(4);
    assert.equal(m4.freshness, 'minor');
    assert.equal(m4.evidenceStands, true);
    assert.equal(m4.status, 'ambiguousQuote');
    assert.equal(m4.matchCount, 2);
    assert.match(m4.unverifiedReason, /出现 2 次.*无法唯一定位/);
    assert.equal(m4.chapterPath, ch4.chapterRel);
    assert.equal(m4.plotPath, ch4.plotRel);

    // 第 5 章：Markdown 带 # 标题远处标点微调
    const m5 = byNo.get(5);
    assert.equal(m5.evidenceStands, true);
    assert.equal(m5.status, 'unchanged');
    assert.equal(m5.chapterPath, ch5.chapterRel);

    // 6. 基线缺失：在 minorCache 已识别第 2 章为 minor 后移除其 syncbase 文件，再次核对时应明确标明基线缺失、无法核实，并提供原文入口
    fs.unlinkSync(path.join(t.dir, `.novelwarden/checkpoints/syncbase/${ch2.sourceHash}.txt`));
    const reportMissingBase = await bundle.continuityReview.buildContinuityReview(project);
    const m2Missing = (reportMissingBase.minorEditChecks ?? []).find((m) => m.no === 2);
    assert.equal(m2Missing.freshness, 'minor');
    assert.equal(m2Missing.evidenceStands, true);
    assert.equal(m2Missing.status, 'missingBaseline');
    assert.match(m2Missing.unverifiedReason, /同步基线缺失/);
    assert.equal(m2Missing.chapterPath, ch2.chapterRel);
    assert.equal(m2Missing.plotPath, ch2.plotRel);
  });
});
