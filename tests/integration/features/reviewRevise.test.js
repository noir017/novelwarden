/**
 * 五期验收：审一章 → 丢掉伪造的引文 → 按勾选修稿（截断续写一轮、合并视图交回的那一份落盘）→
 * 修稿太短报错 → 下一章的细纲排了死人，主按钮先亮预检卡。
 *
 * 工程：第 1–2 章写好且定稿（细纲的 sourceHash 对得上正文），第 3 章排好细纲（计划，「出场人物」
 * 排着第 2 章「状态变更」里已经死了的沈秋）。一章只有一份细纲 `summaries/NNN-标题.md`。假模型按系统提示
 * 认是哪一步：审稿 / 修稿 / 写正文。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 报告只剩引文站得住的问题，notes 写着丢了哪条 | 引文找不到的丢弃（总计划 §5 五期验收第一条） |
 * | 目标 3 项：只有关键事件，看点不冻结；「未完成」没给引文的降待核实 | 章末钩子并进看点后不再单列成目标；「没写到」只能判待核实 |
 * | 审稿 1 次调用、没有落盘卡片、会话文件里存着报告 | D22 |
 * | 修稿发出去的那一次：整章原文 + 只有勾选的两条 | 作者没勾的不该出现在模型眼前 |
 * | 截断一次再续完：调用 2 次；覆盖审阅拿到修订稿；落盘的是合并结果 | W11 |
 * | 修订稿不到原稿六成：报错，磁盘不变 | 修稿后长度低于阈值时报错（总计划 §5 五期验收第二条） |
 * | 修过稿，主按钮先推重新定稿第 2 章 | 细纲（连续性事实、出场人物）要跟着修订稿走 |
 * | 主按钮写第 3 章：先亮预检卡，「先不写」零调用，再按一次「仅本次忽略」照写 | 一致性预检零调用、可以仅本次忽略 |
 * | 重写第 3 章选「记为刻意安排」：理由记进细纲、不动内容指纹；再写不再亮卡 | 五期补遗 §2：永久放行按章记 |
 * | 编辑报告：模型条目改了标已改、加的接着编号、找不到的引文清空；按作者加的修稿 | 五期补遗 §3 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider, filler } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let h;
let t;
let fake;
let project;
let controller;
let ws;
let posted = [];
let gateAnswer = () => 'proceed';
const queues = { review: [], revise: [], write: [] };

const P2 = '.novelwarden/summaries/002-客栈.md';
const CH2_REL = 'chapters/002-客栈.md';

const CH2 = [
  '雨下了一整夜。林昭推开客栈的门，檐下的灯笼被风吹得直晃。',
  '沈氏在柜台后看着他，没说话。她把那块残令收进了袖中。',
  filler(900, 7),
  '“你明天就走？”她问。林昭点了点头，说：“天一亮就走。”',
].join('\n\n');

const REVIEW = JSON.stringify({
  summary: '一处硬伤，一处角色状态不一致',
  items: [
    { category: '剧情合理性', severity: 'error', quote: '她把那块残令收进了袖中', description: '第 1 章林昭已经把残令交给了李叔' },
    { category: '角色状态', severity: 'warning', quote: '林昭点了点头', description: '他左臂有伤，动作写得如常' },
    { category: '角色状态', severity: 'warning', quote: '林昭拔剑指着沈氏的喉咙', description: '正文里根本没有这一句' },
  ],
  goalReviews: [
    { id: 'g1', status: 'completed', description: '回到了客栈', evidence: [{ quote: '林昭推开客栈的门' }] },
    { id: 'g2', status: 'unmet', description: '细纲要他当晚离开，正文里他说天亮再走', evidence: [{ quote: '天一亮就走' }] },
    { id: 'g3', status: 'unmet', description: '正文里没写到沈氏收下残令', evidence: [] },
  ],
});

function kindOf(messages) {
  const sys = messages[0]?.content ?? '';
  if (sys.includes('严谨的小说审稿编辑')) return 'review';
  if (sys.includes('只依据人工确认的审稿意见')) return 'revise';
  return 'write';
}

function attach() {
  controller.attach({
    kind: 'sidebar',
    post: (m) => {
      posted.push(m);
      if (m.type === 'gate') {
        // 答案可以带理由（预检卡的「记为刻意安排」）：`{ verdict, remember }`。
        const a = gateAnswer(m);
        const { verdict, remember } = typeof a === 'string' ? { verdict: a } : a;
        void controller.handle({ type: 'gateResult', requestId: m.requestId, verdict, ...(remember ? { remember } : {}) });
      }
    },
    reveal() {},
  });
}

const gates = () => posted.filter((m) => m.type === 'gate');
const lastAssistant = () =>
  [...posted.filter((m) => m.type === 'turnDone').map((m) => m.turn)].reverse().find((x) => x.role === 'assistant');
const promptsOf = (kind) => fake.calls.filter((c) => kindOf(c) === kind).map((c) => c[c.length - 1].content);
const readCh2 = async () => project.readChapterText(await project.getChapter(2));

async function nextStep() {
  posted = [];
  await controller.handle({ type: 'requestPipeline' });
  return posted.filter((m) => m.type === 'pipeline').pop()?.next;
}

/** 照前端 `runNextStep` 的做法按下主按钮。 */
async function press(step) {
  posted = [];
  await controller.handle({
    type: 'send',
    payload: { text: '', stage: step.stage, capability: step.capability, target: step.target, targetNo: step.no ?? 1, writeMode: step.writeMode, attachments: [], excludedIds: [] },
  });
}

/**
 * 三章的细纲。出场人物是预检读的（计划出场），关键事件是审稿冻结的目标；钩子并进了看点，不冻结。
 */
const PLANS = {
  1: { title: '雨夜', cast: ['林昭'], events: '林昭回镇，把残令交给李叔', highlight: '- 李叔认出了残令' },
  2: {
    title: '客栈',
    cast: ['林昭', '沈氏'],
    events: '林昭回到客栈；林昭当晚离开青崖镇；沈氏收下残令',
    highlight: '- 门外有人敲了三下',
    state: '- 林昭：左臂受伤，住在客栈\n- 沈秋：已死亡（第 2 章夜里死在渡口）',
  },
  3: { title: '渡口', cast: ['林昭', '沈秋'], events: '林昭在渡口等沈秋', highlight: '- 船上没有人' },
};

/**
 * 写第 no 章的细纲（同一章只有这一份）。给了 `sourceHash` 就是定稿过的：等于正文的 contentHash
 * 才对得上，带着实际出场与连续性事实；不给就是写正文之前的计划。不记 writtenFrom（作者手写落盘的正文）。
 */
async function writeOutline(no, finalized) {
  const p = PLANS[no];
  await ws.writePlot({
    no,
    title: p.title,
    targetWords: 1000,
    upstreamHash: '',
    done: false,
    sections: {
      ...bundle.plotFile.emptyPlotSections(),
      梗概: `第 ${no} 章的事。`,
      出场人物: p.cast.join('、'),
      关键事件: p.events,
      看点: p.highlight,
      状态变更: p.state ?? '',
      连续性事实: finalized?.facts ?? '',
    },
    ...(finalized ? { sourceHash: finalized.sourceHash, cast: p.cast.map((name) => ({ name, aliases: [] })) } : {}),
  });
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    controller: './src/core/controller/index.ts',
    plotFile: './src/core/model/plotFile.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
  };
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => queues[kindOf(messages)].shift() ?? '（脚本里没有这一步）',
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'phase5', title: '青崖记' });
  project = t.project;
  t.write('.novelwarden/config.md', '---\ntotalChapters: 10\nwordsPerChapter: 1000\n---\n\n# 小说配置\n\n## 核心卖点\n\n回镇查案。\n');
  // 全书走向借示例工程的：全书状态机要架构齐了，才会走到「写第 N 章」。情节大纲是各章细纲梗概的汇总，下面写细纲就有了。
  const sample = (rel) => fs.readFileSync(path.join(__dirname, '../../../sample-novel/.novelwarden', rel), 'utf8');
  t.write('.novelwarden/premise.md', sample('premise.md'));
  ws = new bundle.ws.Workspace(project);
  for (const no of [1, 2, 3]) {
    await writeOutline(no);
  }
  await ws.createChapter(1, '雨夜', filler(1000, 1));
  await ws.createChapter(2, '客栈', CH2);
  await project.syncManifest();
  // 两章都定稿过：细纲的 sourceHash 对得上正文。
  const ch1 = await project.getChapter(1);
  const ch2 = await project.getChapter(2);
  await writeOutline(1, { sourceHash: ch1.contentHash, facts: '- 林昭把残令交给了李叔' });
  await writeOutline(2, { sourceHash: ch2.contentHash });
  // 处境不在卡上：写在第 2 章细纲的「状态变更」里（PLANS[2].state）。
  t.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\ntags: [主角]\n---\n\n# 林昭\n\n## 身份\n\n回镇查案的人\n');
  t.write('.novelwarden/characters/沈秋.md', '---\nname: 沈秋\n---\n\n# 沈秋\n\n## 身份\n\n渡口的船家\n');
  project.invalidate();

  controller = new bundle.controller.ChatController(project);
  attach();
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('五期验收', () => {
  let reviewTurn;

  describe('审第 2 章', () => {
    before(async () => {
      queues.review.push({ text: REVIEW, stop: 'end' });
      fake.calls.length = 0;
      posted = [];
      await controller.handle({
        type: 'send',
        payload: { text: '', stage: 'manuscript', capability: 'review', target: { kind: 'manuscript', plotRelPath: P2 }, targetNo: 2, attachments: [], excludedIds: [] },
      });
      reviewTurn = lastAssistant();
    });

    test('一次调用，没有落盘卡片', () => {
      assert.equal(fake.calls.length, 1);
      assert.equal(gates().length, 0);
    });

    test('伪造引文的那一条被丢掉；notes 写着丢了哪条', () => {
      const report = reviewTurn.review.report;
      assert.deepEqual(report.issues.map((i) => i.description), ['第 1 章林昭已经把残令交给了李叔', '他左臂有伤，动作写得如常']);
      assert.equal(report.dropped.length, 1);
      assert.match(reviewTurn.review.notes.join('\n'), /「正文里根本没有这一句」引文在正文里找不到/);
    });

    test('目标 3 项：只有 3 条关键事件（看点不冻结）；「未完成」没给引文的降待核实', () => {
      const goals = reviewTurn.review.report.goals;
      assert.deepEqual(goals.map((g) => [g.text, g.status]), [
        ['林昭回到客栈', 'completed'],
        ['林昭当晚离开青崖镇', 'unmet'],
        ['沈氏收下残令', 'unknown'],
      ]);
    });

    test('审稿的装配里有前一章定稿留下的事实', () => {
      assert.match(promptsOf('review')[0], /# 前几章的连续性事实（已定稿[^\n]*\n\n【第 1 章《雨夜》】\n- 林昭把残令交给了李叔/);
    });

    test('会话文件里存着报告', () => {
      const file = path.join(project.sessionsDir, `${controller.current.id}.json`);
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(json.turns.find((x) => x.id === reviewTurn.id).review.report.chapterNo, 2);
    });
  });

  describe('勾 1 条问题 + 1 项未完成，按勾选修稿', () => {
    let before2;
    before(async () => {
      before2 = await readCh2();
      const revised = before2
        .replace('她把那块残令收进了袖中。', '她看了一眼他空着的手，什么也没问。')
        .replace('“天一亮就走。”', '“今晚就走。”');
      const cut = Math.floor(revised.length * 0.6);
      queues.revise.push({ text: revised.slice(0, cut), stop: 'maxTokens' }, { text: revised.slice(cut), stop: 'end' });
      h.reviewed.length = 0;
      h.setReviewVerdict(({ proposed }) => ({ merged: `${proposed.trim()}\n\n作者在合并视图里补的一句。\n` }));
      fake.calls.length = 0;
      await controller.handle({ type: 'reviseChapter', turnId: reviewTurn.id, picks: ['i1', 'g2'] });
    });

    test('发出去的那一次：整章原文 + 只有勾选的两条', () => {
      const [first] = promptsOf('revise');
      assert.ok(first.includes(before2.trim()), '整章原文');
      assert.match(first, /1\. \[剧情合理性 \/ 严重\] 第 1 章林昭已经把残令交给了李叔/);
      assert.match(first, /2\. \[本章目标 \/ 未完成\] 关键事件：林昭当晚离开青崖镇/);
      assert.doesNotMatch(first, /他左臂有伤/);
      // 没勾的那一项目标（待核实）不进清单。
      assert.doesNotMatch(first, /\[本章目标 \/ [^\]]*\] 关键事件：沈氏收下残令/);
    });

    test('截断一次再续完：调用 2 次', () => {
      assert.equal(fake.calls.length, 2);
      assert.match(promptsOf('revise')[1], /上一轮修稿输出因长度限制而中断/);
    });

    test('覆盖审阅拿到的是修订稿，请求了合并；落盘的是合并结果', async () => {
      assert.equal(h.reviewed.length, 1);
      assert.equal(h.reviewed[0].merge, true);
      assert.match(h.reviewed[0].proposed, /她看了一眼他空着的手/);
      const now = await readCh2();
      assert.match(now, /今晚就走/);
      assert.match(now, /作者在合并视图里补的一句。/);
      assert.doesNotMatch(now, /残令收进了袖中/);
    });

    test('修稿不记 writtenFrom（细纲改过的 ⟳ 不因为修了一次稿就消掉）', async () => {
      // 第 2 章是作者手写落盘的（从没记过 writtenFrom），修稿之后也不该冒出来一个。
      assert.ok(!(await project.getPlot(2)).writtenFrom);
    });
  });

  describe('修订稿不到原稿六成', () => {
    test('报错，磁盘不变', async () => {
      const before3 = await readCh2();
      const fresh = await (async () => {
        queues.review.push({ text: JSON.stringify({ summary: 'x', items: [{ category: '角色状态', severity: 'warning', quote: '林昭点了点头', description: '动作如常' }], goalReviews: [] }), stop: 'end' });
        posted = [];
        await controller.handle({
          type: 'send',
          payload: { text: '', stage: 'manuscript', capability: 'review', target: { kind: 'manuscript', plotRelPath: P2 }, targetNo: 2, attachments: [], excludedIds: [] },
        });
        return lastAssistant();
      })();
      queues.revise.push({ text: '林昭托着左臂，点了点头。', stop: 'end' });
      h.reviewed.length = 0;
      posted = [];
      await controller.handle({ type: 'reviseChapter', turnId: fresh.id, picks: ['i1'] });
      assert.match(lastAssistant().error, /修订稿明显短于原稿/);
      assert.equal(h.reviewed.length, 0);
      assert.equal(await readCh2(), before3);
    });
  });

  describe('主按钮写第 3 章：细纲排着已经死了的沈秋', () => {
    // 修过稿，第 2 章细纲的 sourceHash 就对不上正文了：主按钮先推重新定稿（连续性事实与角色状态
    // 要跟着修订稿走）。定稿记的就是修订稿的 contentHash。
    test('修稿之后下一步是重新定稿第 2 章；定稿之后才是写第 3 章', async () => {
      assert.equal((await nextStep()).label, '同步第 2 章');
      const ch2 = await project.getChapter(2);
      await writeOutline(2, { sourceHash: ch2.contentHash });
      project.invalidate();
      assert.equal((await nextStep()).label, '写第 3 章');
    });

    test('先亮预检卡；「先不写」一次模型都不调', async () => {
      fake.calls.length = 0;
      gateAnswer = (m) => (m.name === 'preflight' ? 'skip' : 'proceed');
      await press(await nextStep());
      assert.equal(fake.calls.length, 0);
      const [g] = gates();
      assert.equal(g.name, 'preflight');
      assert.match(g.danger, /沈秋的处境（第 2 章之后）写着「已死亡」，本章细纲仍安排这个人出场/);
      assert.match(lastAssistant().content, /这一次先不写——没有调用模型/);
      assert.ok(!t.has('chapters/003-渡口.txt'));
    });

    test('再按一次、选「仅本次忽略」：照写', async () => {
      fake.calls.length = 0;
      gateAnswer = () => 'proceed';
      queues.write.push({ text: filler(900, 30), stop: 'end' });
      await press(await nextStep());
      assert.equal(fake.calls.length, 1);
      assert.deepEqual(gates().map((g) => g.name), ['preflight', 'artifact']);
      assert.ok(t.has('chapters/003-渡口.txt'));
    });
  });

  // 五期补遗 §2：预检的永久放行。
  describe('重写第 3 章：记为刻意安排', () => {
    const P3 = '.novelwarden/summaries/003-渡口.md';
    const rewrite3 = async () => {
      posted = [];
      await controller.handle({
        type: 'send',
        payload: { text: '', stage: 'manuscript', capability: 'generate', target: { kind: 'manuscript', plotRelPath: P3 }, targetNo: 3, writeMode: 'rewrite', attachments: [], excludedIds: [] },
      });
    };

    test('预检卡带理由输入框；填了理由点「记为刻意安排」：照写，理由记进第 3 章细纲', async () => {
      gateAnswer = (m) => (m.name === 'preflight' ? { verdict: 'proceed', remember: '托梦里的一场' } : 'proceed');
      queues.write.push({ text: filler(950, 31), stop: 'end' });
      const hashBefore = bundle.plotFile.plotContentHash(await project.getPlot(3));
      await rewrite3();
      const [g] = gates();
      assert.equal(g.name, 'preflight');
      assert.equal(g.remember.label, '记为刻意安排，照写');
      project.invalidate();
      const plot = await project.getPlot(3);
      assert.deepEqual(JSON.parse(JSON.stringify(plot.preflightOk)), [{ name: '沈秋', reason: '托梦里的一场' }]);
      assert.match(t.read(P3), /preflightOk: \[沈秋：托梦里的一场\]/);
      // frontmatter 不进内容指纹：记下放行不会让正文变成「细纲改过」。
      assert.equal(bundle.plotFile.plotContentHash(plot), hashBefore);
    });

    test('落盘卡片的说明里写着记下了', () => {
      const card = gates().find((g) => g.name === 'artifact');
      assert.match(card.detail, /沈秋在第 3 章出场已记为刻意安排（托梦里的一场）/);
    });

    test('再重写一次：不亮预检卡，说明里提一句「按你记下的安排放行」', async () => {
      gateAnswer = () => 'proceed';
      queues.write.push({ text: filler(950, 32), stop: 'end' });
      await rewrite3();
      assert.deepEqual(gates().map((g) => g.name), ['artifact']);
      assert.match(gates()[0].detail, /沈秋按你记下的安排放行（托梦里的一场）/);
    });
  });

  // 五期补遗 §3：报告卡的编辑模式，经 controller 走一遍。
  describe('编辑第一份报告：改一条、加两条，再按作者加的那条修稿', () => {
    let edited;
    before(async () => {
      posted = [];
      h.toasts.length = 0;
      await controller.handle({
        type: 'editReview',
        turnId: reviewTurn.id,
        issues: [
          { id: 'i2', category: '角色状态', severity: 'error', description: '左臂有伤，不该点头如常', quote: '林昭点了点头' },
          { category: '', severity: 'warning', description: '沈氏的反应太平淡', quote: '沈氏在柜台后看着他' },
          { category: '节奏', severity: 'error', description: '结尾太急', quote: '正文里没有这一句' },
        ],
      });
      edited = lastAssistant();
    });

    test('推回的报告：i1 原样、i2 已改、新加 a1 a2；找不到的引文清空', () => {
      const issues = edited.review.report.issues;
      assert.deepEqual(issues.map((i) => i.id), ['i1', 'i2', 'a1', 'a2']);
      assert.equal(issues[1].edited, true);
      assert.equal(issues[2].origin, 'author');
      assert.equal(issues[2].quote, '沈氏在柜台后看着他');
      assert.equal(issues[3].quote, '');
      assert.ok(edited.review.picks.includes('a1') && edited.review.picks.includes('a2'));
    });

    test('提示里说了引文找不到；气泡正文换成新的文字版；会话文件里存着', () => {
      const toasts = posted.filter((m) => m.type === 'toast').map((m) => m.message);
      assert.ok(toasts.some((x) => /「结尾太急」的引文在正文里找不到，按没有引文处理/.test(x)), JSON.stringify(toasts));
      const json = JSON.parse(fs.readFileSync(path.join(project.sessionsDir, `${controller.current.id}.json`), 'utf8'));
      const saved = json.turns.find((x) => x.id === reviewTurn.id);
      assert.equal(saved.review.report.issues.length, 4);
      assert.match(saved.content, /结尾太急（作者补充）/);
    });

    test('按作者加的那条修稿：清单里有它、没有「相关原文」', async () => {
      queues.revise.push({ text: '太短了。', stop: 'end' });
      fake.calls.length = 0;
      posted = [];
      await controller.handle({ type: 'reviseChapter', turnId: reviewTurn.id, picks: ['a2'] });
      const [prompt] = promptsOf('revise');
      assert.match(prompt, /1\. \[节奏 \/ 严重 · 作者补充\] 结尾太急/);
      assert.doesNotMatch(prompt, /结尾太急\n   相关原文/);
    });
  });
});
