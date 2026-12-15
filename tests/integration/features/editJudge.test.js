/**
 * 同步前先判断改动影不影响剧情（features/editJudge.ts），真临时工程 + 假模型。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 改动清单夹着【】、带前后文；两行回答认得出、认不出是 undefined | 交给模型的与读回来的都要确定 |
 * | 答「不影响」：1 次调用，细纲各节不动、标回已同步，不走细纲那一步 | 省下整章同步的 6–8 次 |
 * | 答「影响」：接着完整同步，判断那 1 次算进总数 | 第 4 条：实际次数照记 |
 * | 答不出结论：当影响，完整同步 | 宁可多花，不把改了剧情的章当成没改 |
 * | 开关关掉、改动超过 30%、只有微改：都不问 | 不该问的不白花 |
 * | 批量确认框写明先判断的章数，次数按它算 | 第 4 条：动手前写明预计次数 |
 * | 配了决策模型：交给它判、写作模型一次不问；概率到 0.2 就算影响；它出错当影响 | 便宜的判断不占写作模型，门槛偏向「影响」 |
 * | 决策模型缺 Key：退回写作模型问 | 配错了不该让判断整个失灵 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let h;
let fake;
let t;
let project;
let ws;
let verdict;
let settings;
/** 假的决策接口：每次请求记下来，答 `decisionYes`（数字）或抛错（`decisionYes` 是 Error）。 */
let decisionYes;
const decisionCalls = [];
const secrets = new Map();

const CH = 'chapters/001-夜访.txt';
const PLOT = '.novelwarden/summaries/001-夜访.md';
const LINES = [
  '林昭推开客栈的门，屋里很暗，只有柜台上点着一盏油灯。',
  '沈青坐在窗下，没有抬头，手里捏着一只茶杯。',
  '外面的雨一直没停，檐下的灯笼被风吹得晃个不停。',
  '掌柜从后堂探出头来，看了一眼，又缩了回去。',
  '林昭在沈青对面坐下，把湿透的斗笠搁在桌角。',
  '两人谁都没有先开口，只听见雨点一阵紧一阵慢地敲着窗纸。',
  '后来雨势小了些，远处传来几声狗叫，很快又被雨声盖了过去。',
  '柜台后面的炉子上坐着一壶水，水开了，壶盖被顶得轻轻作响。',
  '掌柜终于端着两碗热汤出来，放在桌上，一句话也没说就走了。',
  '汤是骨头熬的，上面漂着几片葱花，热气扑在脸上，暖得发痒。',
  '窗外有人打着灯笼经过，脚步声在青石板上响了一阵，渐渐远了。',
  '屋角的猫醒了，伸了个懒腰，跳上一张空着的长凳，又蜷成一团。',
  '油灯里的油快烧干了，火苗缩成黄豆大小，屋里更暗了几分。',
  '墙上挂着一幅褪了色的山水，画上的人撑着伞，站在一座小桥上。',
  '风从门缝里钻进来，把桌上那张写着菜名的纸片吹得翻了个面。',
  '更夫敲过三更，梆子声穿过雨幕，一下一下，听得格外清楚。',
];
const BODY = LINES.join('\n\n');
// 两处改措辞，合计七八十个字：超过微改的上限，又远不到 30%。
const EDITED = BODY.replace(
  '外面的雨一直没停，檐下的灯笼被风吹得晃个不停。',
  '外头的雨下了整整一夜，像是永远不会停似的，檐下那两盏旧灯笼被风推来搡去，影子在门槛上忽长忽短，晃得人心里发慌。'
).replace(
  '两人谁都没有先开口，只听见雨点一阵紧一阵慢地敲着窗纸。',
  '两人谁都没有先开口，屋里静得出奇，只听见雨点时紧时慢地敲在窗纸上，像有人在外头一下一下地叩门，又像什么都不是。'
);
const SUMMARY_JSON = JSON.stringify({
  梗概: '林昭夜访客栈，见到沈青。',
  出场人物: ['林昭', '沈青'],
  时间地点: '雨夜，客栈。',
  关键事件: ['林昭在沈青对面坐下'],
  状态变更: '林昭：在客栈。',
});

function plotText(sourceHash) {
  return ['---', 'no: 1', 'title: 夜访', `sourceHash: ${sourceHash}`, '---', '', '# 第1章 夜访', '', '## 梗概', '', '林昭夜访客栈，见到沈青。', '', '## 出场人物', '', '林昭、沈青', ''].join('\n');
}

const judgeCalls = () => fake.calls.filter((m) => (m[0]?.content ?? '').includes('判断这些改动有没有改变这一章的剧情事实'));

async function chapter() {
  project.invalidate();
  return (await project.listChapters()).find((c) => c.relPath === CH);
}

/** 回到「同步过、有基线、之后改了两处措辞」的样子。 */
async function resetToEdited() {
  t.write(CH, BODY);
  t.write(PLOT, plotText(bundle.fsm.hash(BODY)));
  project.invalidate();
  await ws.write(CH, { text: EDITED }, { mode: 'overwrite', review: false });
  project.invalidate();
  fake.reset();
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    workspace: './src/core/workspace/index.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    editJudge: './src/core/features/editJudge.ts',
    finalize: './src/core/features/finalize.ts',
    summarize: './src/core/features/summarize.ts',
    textHunks: './src/core/model/textHunks.ts',
    db: './src/core/runtime/db.ts',
  });
  settings = {
    providers: [
      { id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] },
      { id: 'judge', kind: 'decision', baseUrl: 'http://gw:3000', models: ['gemini-decision-1'] },
    ],
    models: ['p/m'],
    concurrency: 1,
  };
  bundle.registry.initSecrets({
    get: async (k) => secrets.get(k),
    set: async (k, v) => void secrets.set(k, v),
    delete: async (k) => void secrets.delete(k),
  });
  h = makeFakeHost({ name: 'standalone', supportsVscodeLm: true, settings: () => settings });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: (messages) => ((messages[0]?.content ?? '').includes('判断这些改动') ? verdict : SUMMARY_JSON),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });
  t = await makeTempProject(bundle.project, { prefix: 'editJudge', title: '判断改动' });
  project = t.project;
  ws = new bundle.workspace.Workspace(project);
  t.write('.novelwarden/characters/林昭.md', '---\nname: 林昭\n---\n\n# 林昭\n');
  t.write('.novelwarden/characters/沈青.md', '---\nname: 沈青\n---\n\n# 沈青\n');
});

after(() => {
  if (t) cleanup(t.dir, bundle && bundle.db);
});

/** 配上决策模型，跑完 fn 再撤掉（其余用例照旧走写作模型）。 */
async function withDecisionModel(fn, { key = true } = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    decisionCalls.push({ url, body });
    if (decisionYes instanceof Error) {
      return new Response(JSON.stringify({ error: { message: decisionYes.message } }), { status: 500 });
    }
    return new Response(JSON.stringify({ answers: { affects: { type: 'noul', noul: decisionYes, confidence: 0.9 } } }), {
      status: 200,
    });
  };
  settings.decisionModel = 'judge/gemini-decision-1';
  if (key) secrets.set('novel-forge.apiKey.provider.judge', 'k');
  decisionCalls.length = 0;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    delete settings.decisionModel;
    secrets.clear();
  }
}

describe('editJudge.ts · 纯函数', () => {
  test('改动清单：【】夹着改动，带前后文，删空的写（无）', () => {
    const base = '甲乙丙丁戊己庚辛';
    const text = bundle.editJudge.renderEdits(base, [{ at: 2, removed: '丙丁', inserted: '' }]);
    assert.equal(text, '第 1 处：\n原文：…甲乙【丙丁】戊己庚辛…\n改为：…甲乙【（无）】戊己庚辛…');
  });

  test('两行回答', () => {
    const { parseVerdict } = bundle.editJudge;
    assert.deepEqual(parseVerdict('结论：不影响\n理由：只改了描写'), { affects: false, reason: '只改了描写' });
    assert.deepEqual(parseVerdict('结论: 影响\n理由: 多了一个人'), { affects: true, reason: '多了一个人' });
    assert.deepEqual(parseVerdict('**结论**：**不影响**'), { affects: false, reason: '' });
    assert.equal(parseVerdict('我觉得还行'), undefined);
  });
});

describe('单章同步前先判断', () => {
  test('答「不影响」：1 次调用，细纲各节不动、标回已同步', async () => {
    await resetToEdited();
    const before = t.read(PLOT);
    verdict = '结论：不影响\n理由：只改了雨夜的描写';
    const c = await chapter();
    assert.ok(await bundle.editJudge.planEditJudge(project, c), '应当先判断');
    const r = await bundle.finalize.finalizeChapter(project, c);
    assert.equal(r.unchanged, true);
    assert.equal(r.calls, 1);
    assert.equal(fake.calls.length, 1);
    const after = t.read(PLOT);
    assert.equal(after.split('---').slice(2).join('---'), before.split('---').slice(2).join('---'));
    assert.ok(await project.finalizedPlotOf(await chapter()));
    assert.ok(bundle.finalize.describeFinalizeResult(1, r).includes('判定只改了文字'));
  });

  test('答「影响」：接着完整同步，判断那 1 次算进总数', async () => {
    await resetToEdited();
    verdict = '结论：影响\n理由：雨下了一夜，时间变了';
    const r = await bundle.finalize.finalizeChapter(project, await chapter());
    assert.equal(r.unchanged, undefined);
    assert.equal(r.judge.affects, true);
    assert.equal(judgeCalls().length, 1);
    assert.equal(r.calls, fake.calls.length);
    assert.ok(fake.calls.length > 1);
    assert.ok(bundle.finalize.describeFinalize(1, r).startsWith('先判断了一次改动：影响剧情（雨下了一夜，时间变了）'));
  });

  test('答不出结论：当影响，完整同步', async () => {
    await resetToEdited();
    verdict = '这个嘛，不好说。';
    const r = await bundle.finalize.finalizeChapter(project, await chapter());
    assert.equal(r.judge.affects, true);
    assert.ok(fake.calls.length > 1);
  });
});

describe('不该问的不问', () => {
  test('开关关掉：不问', async () => {
    await resetToEdited();
    await project.setSyncJudge(false);
    try {
      assert.equal(await project.readSyncJudge(), false);
      assert.equal(await bundle.editJudge.planEditJudge(project, await chapter()), undefined);
    } finally {
      await project.setSyncJudge(true);
    }
    assert.equal(await project.readSyncJudge(), true);
  });

  test('改得太多（超过 30%）：不问', async () => {
    await resetToEdited();
    await ws.write(CH, { text: `${BODY}\n\n${'新写的一大段完全不同的正文。'.repeat(30)}` }, { mode: 'overwrite', review: false });
    assert.equal(await bundle.editJudge.planEditJudge(project, await chapter()), undefined);
  });

  test('只有微改：不问（本来就按已同步算）', async () => {
    t.write(CH, BODY);
    t.write(PLOT, plotText(bundle.fsm.hash(BODY)));
    project.invalidate();
    await ws.write(CH, { text: BODY.replace('很暗', '很黑') }, { mode: 'overwrite', review: false });
    assert.equal(await bundle.editJudge.planEditJudge(project, await chapter()), undefined);
  });
});

describe('批量同步', () => {
  test('确认框写明先判断的章数，判定不影响的只花 1 次', async () => {
    await resetToEdited();
    verdict = '结论：不影响\n理由：只是描写';
    h.expect('开始同步');
    const used = await bundle.summarize.syncSummaries(project);
    const { message } = h.confirms.at(-1);
    assert.ok(message.includes('其中 1 章同步过、之后只改了一部分，先各问 1 次改动影不影响剧情'), message);
    assert.ok(message.includes('预计 1–9 次调用，最多 13 次'), message);
    assert.equal(used, 1);
    assert.equal(fake.calls.length, 1);
    assert.ok(await project.finalizedPlotOf(await chapter()));
  });
});

describe('配了决策模型', () => {
  test('判「不影响」（概率 0.03）：只问它 1 次，写作模型一次不问，标回已同步', () =>
    withDecisionModel(async () => {
      await resetToEdited();
      decisionYes = 0.03;
      const r = await bundle.finalize.finalizeChapter(project, await chapter());
      assert.equal(r.unchanged, true);
      assert.equal(r.calls, 1);
      assert.equal(fake.calls.length, 0);
      assert.equal(decisionCalls.length, 1);
      const { url, body } = decisionCalls[0];
      assert.equal(url, 'http://gw:3000/v1beta/decisions');
      assert.equal(body.model, 'gemini-decision-1');
      assert.equal(body.questions.affects.type, 'noul');
      assert.ok(body.input.includes('【同步之后正文的改动'), body.input);
      assert.ok(await project.finalizedPlotOf(await chapter()));
    }));

  test('概率 0.39 也算影响：接着完整同步', () =>
    withDecisionModel(async () => {
      await resetToEdited();
      decisionYes = 0.39;
      const r = await bundle.finalize.finalizeChapter(project, await chapter());
      assert.equal(r.judge.affects, true);
      assert.ok(r.judge.reason.includes('39%'), r.judge.reason);
      assert.equal(judgeCalls().length, 0);
      assert.ok(fake.calls.length > 1);
    }));

  test('它出错：当影响，不回头再问写作模型', () =>
    withDecisionModel(async () => {
      await resetToEdited();
      decisionYes = new Error('上游挂了');
      const r = await bundle.finalize.finalizeChapter(project, await chapter());
      assert.equal(r.judge.affects, true);
      assert.equal(r.judge.reason, '判断那一次出错');
      assert.equal(judgeCalls().length, 0);
    }));

  test('缺 Key：退回写作模型问', () =>
    withDecisionModel(
      async () => {
        await resetToEdited();
        verdict = '结论：不影响\n理由：只改了描写';
        const r = await bundle.finalize.finalizeChapter(project, await chapter());
        assert.equal(r.unchanged, true);
        assert.equal(decisionCalls.length, 0);
        assert.equal(judgeCalls().length, 1);
      },
      { key: false }
    ));

  test('批量确认框写明交给决策模型', () =>
    withDecisionModel(async () => {
      await resetToEdited();
      decisionYes = 0.03;
      h.expect('开始同步');
      assert.equal(await bundle.summarize.syncSummaries(project), 1);
      const { detail } = h.confirms.at(-1);
      assert.ok(detail.includes('另加 1 次（交给决策模型 judge/gemini-decision-1）'), detail);
      assert.equal(fake.calls.length, 0);
    }));
});
