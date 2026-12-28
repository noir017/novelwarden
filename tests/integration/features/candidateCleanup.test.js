/**
 * 工程页「清理候选稿…」（features/candidateCleanup.ts）：删东西是作者的事，清掉的整份进回收站，正文一个字不动。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 缺省那颗按钮只清写回了的、放弃了的 | 写手还在改的稿不能顺手清掉 |
 * | 写回之后被撤销的算进行中 | 状态跟着正文走，那一版可能还要再写回 |
 * | 弹框开着时又交了新版、状态变了的不清 | 作者看到的已经不是现在这份 |
 * | 回收站里每一版都在，匿名引用失效 | 第 6 条不真删；清掉的稿不该还能被取走 |
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const CH1 = 'chapters/001-开端.txt';
const TEXT = '　　林默走了过去。\n\n　　他停下了脚步。\n';

let b;
let h;
let t;
let project;
let tools;

const call = async (name, args) => {
  const r = await tools.invoke(name, args, { signal: new AbortController().signal, usage: { record() {} }, report: () => {} });
  assert.equal(r.error, undefined, `${name} ${JSON.stringify(args)}｜${r.error}`);
  return r.text;
};
const refOf = (text) => /candidate:[a-z0-9]{6}@\d+/.exec(text)[0];
const idOf = (ref) => /:([a-z0-9]{6})@/.exec(ref)[1];
const hashOf = (text) => /正文指纹 ([0-9a-f]{16})/.exec(text)[1];
const open = async () => refOf(await call('candidate', { action: 'create', target: 'chapter:1', mode: 'copy' }));
const edited = async (next = '走过去') => {
  const text = await call('edit', { target: await open(), old: '走了过去', new: next });
  return { ref: refOf(text), hash: hashOf(text) };
};
const discarded = async () => {
  const ref = await open();
  await call('candidate', { action: 'discard', target: ref });
  return ref;
};
const applied = async () => {
  const v = await edited();
  await call('candidate', { action: 'apply', target: v.ref, baseHash: b.fsm.hash(TEXT), expectedTextHash: v.hash });
  return v.ref;
};
const live = () => fs.readdirSync(t.rel('.novelwarden/candidates')).filter((n) => n !== '.gitignore').sort();
const trashed = (ref) => t.rel(`.novelwarden/.trash/.novelwarden/candidates/${idOf(ref)}`);
const clean = () => b.cleanup.cleanCandidates(project);
/** 点弹框里那颗按钮；`during` 在作者看着弹框的时候跑。 */
const press = (re, during) => {
  h.host.confirm = async (message, actions, o) => {
    h.confirms.push({ message, actions, detail: o.detail });
    await during?.();
    return actions.find((a) => re.test(a));
  };
};
const FINISHED = /已写回和已放弃/;
const ALL = /全部清理/;

before(() => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    fsm: './src/core/model/fs.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    cleanup: './src/core/features/candidateCleanup.ts',
    feature: './src/core/features/candidate.ts',
    wsCandidates: './src/core/workspace/candidates.ts',
    blind: './src/core/runtime/blindShares.ts',
    db: './src/core/runtime/db.ts',
  });
});

beforeEach(async () => {
  if (t) cleanup(t.dir, b.db);
  h = makeFakeHost({ settings: () => ({}) });
  b.host.initHost(h.host);
  t = await makeTempProject(b.project, { prefix: 'candidate-cleanup' });
  project = t.project;
  t.write(CH1, TEXT);
  project.invalidate();
  tools = b.tools.createNovelTools({
    project,
    workspace: new b.ws.Workspace(project),
    drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
    sessionId: 's1',
  });
});

after(() => {
  if (t) cleanup(t.dir, b?.db);
});

describe('清理候选稿', () => {
  test('没有候选稿：只说一句，不弹框，也不建目录', async () => {
    assert.equal(await clean(), 0);
    assert.equal(h.confirms.length, 0);
    assert.ok(!fs.existsSync(t.rel('.novelwarden/candidates')));
  });

  test('取消：一份不动', async () => {
    await discarded();
    const was = live();
    assert.equal(await clean(), 0);
    assert.equal(h.confirms.length, 1);
    assert.deepEqual(live(), was);
  });

  test('只清写回了的和放弃了的：整份进回收站、每一版都在，进行中的与正文不动', async () => {
    const kept = await edited('慢慢走过去');
    const gone = [await discarded(), await applied()];
    const chapter = t.read(CH1);
    press(FINISHED);
    assert.equal(await clean(), 2);
    const { message, actions, detail } = h.confirms.at(-1);
    assert.match(message, /共 3 份候选稿：2 份已写回或已放弃，1 份还在进行中/);
    assert.equal(actions.length, 2);
    assert.match(detail, new RegExp(`第 1 章，第 2 版.*candidate:${idOf(kept.ref)}`));
    assert.deepEqual(live(), [idOf(kept.ref)]);
    for (const ref of gone) assert.ok(fs.existsSync(path.join(trashed(ref), 'v1.txt')), ref);
    assert.ok(fs.existsSync(path.join(trashed(gone[1]), 'v2.txt')));
    assert.equal(t.read(CH1), chapter);
    assert.match(await call('read', { target: kept.ref }), /慢慢走过去/);
  });

  test('写回之后被作者撤销的算进行中，不会被顺手清掉', async () => {
    const ref = await applied();
    t.write(CH1, TEXT);
    project.invalidate();
    press(FINISHED);
    assert.equal(await clean(), 0);
    assert.deepEqual(h.confirms.at(-1).actions.map((a) => ALL.test(a)), [true]);
    assert.deepEqual(live(), [idOf(ref)]);
  });

  test('全部清理：索引坏了的也搬走，剩下的匿名引用失效', async () => {
    const shared = await edited();
    const blind = /blind:\S+/.exec(await call('candidate', { action: 'share', target: shared.ref }))[0];
    assert.equal(b.blind.blindRead('read', { target: blind }).isError, false);
    const broken = await open();
    t.write(`.novelwarden/candidates/${idOf(broken)}/index.json`, '{');
    press(ALL);
    assert.equal(await clean(), 2);
    assert.match(h.confirms.at(-1).detail, /索引坏了，读得到 1 版/);
    assert.deepEqual(live(), []);
    assert.ok(fs.existsSync(path.join(trashed(broken), 'v1.txt')));
    assert.equal(b.blind.blindRead('read', { target: blind }).isError, true);
  });

  test('弹框开着时写回被撤销、又另开了一份：都留着', async () => {
    const ref = await applied();
    let late;
    press(FINISHED, async () => {
      t.write(CH1, TEXT);
      project.invalidate();
      late = await discarded();
    });
    assert.equal(await clean(), 0);
    assert.deepEqual(live(), [idOf(ref), idOf(late)].sort());
    assert.ok(h.toasts.length > 0);
  });

  test('判完到搬走之间又交了一版：那一份不搬', async () => {
    const v = await edited();
    const [view] = await b.feature.listCandidateViews({ project, workspace: new b.ws.Workspace(project) });
    await call('edit', { target: v.ref, old: '脚步', new: '步子' });
    assert.equal(await b.feature.removeCandidate(project, view.record), false);
    assert.deepEqual(live(), [idOf(v.ref)]);
  });

  test('弹框开着时追加新版（全部清理）：跳过已变与新增稿，保留其分享，未变稿正常清理并撤销分享', async () => {
    const changed = await open();
    const keptShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: changed }))[0];
    const unchanged = await open();
    const goneShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: unchanged }))[0];
    let v2Ref;
    let late;
    press(ALL, async () => {
      v2Ref = refOf(await call('edit', { target: changed, old: '走了过去', new: '大步走过去' }));
      late = await open();
    });
    assert.equal(await clean(), 1);
    assert.deepEqual(live(), [idOf(changed), idOf(late)].sort());
    assert.match(await call('read', { target: v2Ref }), /大步走过去/);
    assert.equal(b.blind.blindRead('read', { target: keptShare }).isError, false);
    assert.ok(fs.existsSync(path.join(trashed(unchanged), 'v1.txt')));
    assert.equal(b.blind.blindRead('read', { target: goneShare }).isError, true);
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);
  });

  test('弹框开着时给已写回稿追加新版（只清已完成）：跳过已变稿，保留其分享', async () => {
    const app = await applied();
    const keptShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: app }))[0];
    const disc = await discarded();
    let v3Ref;
    press(FINISHED, async () => {
      v3Ref = refOf(await call('edit', { target: app, old: '脚步', new: '步子' }));
    });
    assert.equal(await clean(), 1);
    assert.deepEqual(live(), [idOf(app)]);
    assert.match(await call('read', { target: v3Ref }), /步子/);
    assert.equal(b.blind.blindRead('read', { target: keptShare }).isError, false);
    assert.ok(fs.existsSync(path.join(trashed(disc), 'v1.txt')));
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);
  });

  test('弹框开着时放弃稿件：全部清理与只清已完成都会跳过已变稿', async () => {
    const opened = await open();
    const unchangedOpen = await open();
    const goneShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: unchangedOpen }))[0];
    press(ALL, async () => {
      await call('candidate', { action: 'discard', target: opened });
    });
    assert.equal(await clean(), 1);
    assert.deepEqual(live(), [idOf(opened)]);
    assert.equal(b.blind.blindRead('read', { target: goneShare }).isError, true);
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);

    const app = await applied();
    press(FINISHED, async () => {
      await call('candidate', { action: 'discard', target: app });
    });
    assert.equal(await clean(), 1);
    assert.deepEqual(live(), [idOf(app)]);
    assert.ok(fs.existsSync(path.join(trashed(opened), 'v1.txt')));
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);
  });

  test('弹框开着时撤销写回（全部清理）：跳过状态变化的稿并保留其分享', async () => {
    const app = await applied();
    const keptShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: app }))[0];
    const unchanged = await open();
    const goneShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: unchanged }))[0];
    press(ALL, async () => {
      t.write(CH1, TEXT);
      project.invalidate();
    });
    assert.equal(await clean(), 1);
    assert.deepEqual(live(), [idOf(app)]);
    assert.equal(b.blind.blindRead('read', { target: keptShare }).isError, false);
    assert.ok(fs.existsSync(path.join(trashed(unchanged), 'v1.txt')));
    assert.equal(b.blind.blindRead('read', { target: goneShare }).isError, true);
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);
  });

  test('复核后到搬移前又交了新版：并发检查拦截搬移并保留分享', async () => {
    const racing = await open();
    const keptShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: racing }))[0];
    const unchanged = await open();
    const goneShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: unchanged }))[0];
    let pending;
    press(ALL, async () => {
      let release;
      const gate = new Promise((r) => {
        release = r;
      });
      pending = b.wsCandidates.updateCandidate(project, idOf(racing), async (s) => {
        await gate;
        await s.append(TEXT.replace('走了过去', '跑了过去'), { op: 'edit', at: '2026-12-28T00:00:00Z' });
      });
      setTimeout(() => release(), 30);
    });
    assert.equal(await clean(), 1);
    await pending;
    assert.deepEqual(live(), [idOf(racing)]);
    assert.match(await call('read', { target: `candidate:${idOf(racing)}@2` }), /跑了过去/);
    assert.equal(b.blind.blindRead('read', { target: keptShare }).isError, false);
    assert.ok(fs.existsSync(path.join(trashed(unchanged), 'v1.txt')));
    assert.equal(b.blind.blindRead('read', { target: goneShare }).isError, true);
    assert.match(h.toasts.at(-1), /已清理 1 份候选稿.*1 份刚才又有改动，没清/);
  });

  test('复核后到搬移前写回被撤销：并发检查拦截搬移并保留分享', async () => {
    const app = await applied();
    const keptShare = /blind:\S+/.exec(await call('candidate', { action: 'share', target: app }))[0];
    let pending;
    press(FINISHED, async () => {
      let release;
      const gate = new Promise((r) => {
        release = r;
      });
      pending = b.wsCandidates.updateCandidate(project, idOf(app), async () => {
        await gate;
        t.write(CH1, TEXT);
        project.invalidate();
      });
      setTimeout(() => release(), 30);
    });
    assert.equal(await clean(), 0);
    await pending;
    assert.deepEqual(live(), [idOf(app)]);
    assert.equal(b.blind.blindRead('read', { target: keptShare }).isError, false);
    assert.match(h.toasts.at(-1), /已清理 0 份候选稿.*1 份刚才又有改动，没清/);
  });
});
