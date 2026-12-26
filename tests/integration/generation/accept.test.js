/**
 * Wave 3 正文采纳与落盘确认集成测试（`generation/accept.ts` + `controller/chat.ts`）：
 *
 * - `acceptManuscript` 新建、追加（continue）、覆盖 diff 审阅（rewrite，保留原标题行、放弃则 skipped）并记 `writtenFrom`；
 * - 经 controller 发送正文生成：弹出 gate → 确认写入 / 切章仍写原目标 / 气泡改字后落盘改过版 / 不采纳 / 讨论不弹 gate。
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
let controller;
let posted = [];
let replyText = '';
let onGate = async () => 'proceed';

const P1 = '.novelwarden/summaries/001-夜入青云.md';
const P2 = '.novelwarden/summaries/002-客栈.md';

function attach() {
  controller.attach({
    kind: 'sidebar',
    post(msg) {
      posted.push(msg);
      if (msg.type === 'gate') {
        Promise.resolve(onGate(msg)).then((choice) => {
          controller.handle({ type: 'gateResult', requestId: msg.requestId, verdict: choice });
        });
      }
    },
    reveal() {},
  });
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    plotFile: './src/core/model/plotFile.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    accept: './src/core/generation/accept.ts',
    controller: './src/core/controller/index.ts',
  });
  h = makeFakeHost({
    settings: () => ({
      providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
      models: ['p/m'],
      concurrency: 1,
    }),
  });
  bundle.host.initHost(h.host);
  fake = installFakeProvider(bundle.registry, {
    reply: () => ({ text: replyText, stop: 'end' }),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });
  t = await makeTempProject(bundle.project, { prefix: 'accept-wave3' });
  project = t.project;

  t.write(P1, '---\nno: 1\n---\n# 第 1 章 · 夜入青云\n\n## 梗概\n林昭进宗。\n\n## 关键事件\n- 进门\n');
  t.write(P2, '---\nno: 2\n---\n# 第 2 章 · 客栈\n\n## 梗概\n客栈夜谈。\n\n## 关键事件\n- 对账\n');
  project.invalidate();

  controller = new bundle.controller.ChatController(project);
  attach();
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir);
});

describe('acceptManuscript · 新建 / 追加 / 覆盖', () => {
  let ch1Rel = 'chapters/001-夜入青云.md';

  test('无章节时新建并记录 writtenFrom', async () => {
    const res = await bundle.accept.acceptManuscript(
      project,
      { kind: 'manuscript', plotRelPath: P1 },
      '第一段正文。'
    );
    assert.ok(res.relPath && !res.skipped);
    ch1Rel = res.relPath;
    assert.ok(t.read(res.relPath).includes('第一段正文。'));
    const plot = await project.readPlot(P1);
    assert.equal(plot.writtenFrom, bundle.plotFile.plotContentHash(plot));
  });

  test('continue 追加在末尾，不覆盖已有正文', async () => {
    const res = await bundle.accept.acceptManuscript(
      project,
      { kind: 'manuscript', plotRelPath: P1 },
      '第二段追加。',
      { writeMode: 'continue' }
    );
    const content = t.read(res.relPath);
    assert.ok(content.includes('第一段正文。') && content.includes('第二段追加。'));
  });

  test('rewrite 覆盖已有正文时走审阅，保留原标题行；用户放弃则不改动', async () => {
    // 先给第一章写上标题行，验证覆盖时保留标题行
    t.write(ch1Rel, '# 第 1 章 · 夜入青云\n\n第一段正文。\n');
    project.invalidate();
    h.setReviewVerdict('discard');
    const skipped = await bundle.accept.acceptManuscript(
      project,
      { kind: 'manuscript', plotRelPath: P1 },
      '被放弃的新版。',
      { writeMode: 'rewrite' }
    );
    assert.equal(skipped.skipped, true);
    assert.ok(!t.read(ch1Rel).includes('被放弃的新版。'));

    h.setReviewVerdict('apply');
    const overwritten = await bundle.accept.acceptManuscript(
      project,
      { kind: 'manuscript', plotRelPath: P1 },
      '确认覆盖的新版。',
      { writeMode: 'rewrite' }
    );
    assert.ok(!overwritten.skipped);
    const text = t.read(overwritten.relPath);
    assert.ok(text.includes('确认覆盖的新版。'));
    assert.ok(!text.includes('第一段正文。'));
  });

  test('对比开着的时候别处又存过：不盖，拿最新的与手改过的那一份再比一次', async () => {
    t.write(ch1Rel, '旧的正文。\n');
    project.invalidate();
    h.expect();
    h.setReviewVerdict((r) => {
      if (h.reviewed.length === 1) {
        t.write(ch1Rel, '别处刚写的正文。\n');
        return { merged: '作者在合并视图里手改的。\n' };
      }
      return r.proposed.includes('手改的') ? 'discard' : 'apply';
    });
    const res = await bundle.accept.acceptManuscript(project, { kind: 'manuscript', plotRelPath: P1 }, '新版。', { writeMode: 'rewrite' });
    h.setReviewVerdict('apply');
    assert.equal(h.reviewed.length, 2);
    assert.equal(h.reviewed[1].current, '别处刚写的正文。\n');
    assert.equal(h.reviewed[1].proposed, '作者在合并视图里手改的。\n');
    assert.ok(res.skipped);
    assert.equal(t.read(ch1Rel), '别处刚写的正文。\n');
  });

  test('手改过的那一份没写进去（磁盘满了）：说清原因、拿它再问一次，再点就写成', async () => {
    const fsp = require('node:fs/promises');
    const { open } = fsp;
    t.write(ch1Rel, '旧的正文。\n');
    project.invalidate();
    h.expect();
    const mine = '作者在合并视图里手改的。\n';
    h.setReviewVerdict(() => {
      if (h.reviewed.length === 1) {
        fsp.open = async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        };
        return { merged: mine };
      }
      fsp.open = open;
      return 'apply';
    });
    try {
      await bundle.accept.acceptManuscript(project, { kind: 'manuscript', plotRelPath: P1 }, '新版。', { writeMode: 'rewrite' });
    } finally {
      fsp.open = open;
      h.setReviewVerdict('apply');
    }
    assert.equal(h.reviewed.length, 2, '没再问');
    assert.deepEqual([h.reviewed[1].current, h.reviewed[1].proposed], ['旧的正文。\n', mine]);
    assert.ok(h.toasts.some((x) => /^error: .*没写进去.*no space left/.test(x)), JSON.stringify(h.toasts));
    assert.equal(t.read(ch1Rel), mine);
  });

  for (const [name, verdict] of [['没有手改过的字', 'apply'], ['挑完跟盘上一字不差', { merged: '旧的正文。\n' }]]) {
    test(`${name}、写不进去：没有字可丢，照旧报错，不再问`, async () => {
      const fsp = require('node:fs/promises');
      const { open } = fsp;
      t.write(ch1Rel, '旧的正文。\n');
      project.invalidate();
      h.expect();
      h.setReviewVerdict(() => {
        fsp.open = async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        };
        return verdict;
      });
      try {
        await assert.rejects(
          bundle.accept.acceptManuscript(project, { kind: 'manuscript', plotRelPath: P1 }, '新版。', { writeMode: 'rewrite' }),
          /no space left/
        );
      } finally {
        fsp.open = open;
        h.setReviewVerdict('apply');
      }
      assert.equal(h.reviewed.length, 1);
      assert.equal(t.read(ch1Rel), '旧的正文。\n');
    });
  }
});

describe('经 controller 落盘门禁', () => {
  async function send(target, mode, extra = {}) {
    posted = [];
    await controller.handle({ type: 'setTarget', target });
    await controller.handle({
      type: 'send',
      payload: {
        text: extra.text ?? '',
        mode,
        target,
        targetNo: extra.targetNo ?? 2,
        writeMode: extra.writeMode,
        attachments: [],
        excludedIds: [],
      },
    });
    const gate = posted.find((m) => m.type === 'gate');
    const turns = posted.filter((m) => m.type === 'turnDone').map((m) => m.turn);
    const assistant = [...turns].reverse().find((u) => u.role === 'assistant');
    return { gate, assistant, toasts: posted.filter((m) => m.type === 'toast') };
  }

  test('生成正文弹 gate，切章后确认仍写进生成时那一章', async () => {
    replyText = '第二章的新正文内容。';
    onGate = async () => {
      await controller.handle({ type: 'setTarget', target: { kind: 'manuscript', plotRelPath: P1 } });
      return 'proceed';
    };
    const r = await send({ kind: 'manuscript', plotRelPath: P2 }, 'write');
    assert.ok(r.gate);
    assert.ok(t.read('chapters/002-客栈.txt').includes('第二章的新正文内容。'));
    assert.ok(!t.read('chapters/001-夜入青云.txt').includes('第二章的新正文内容。'));
  });

  test('气泡改字后再确认，落盘的是改过的版本', async () => {
    replyText = '初版文字。';
    h.setReviewVerdict('apply');
    onGate = async (msg) => {
      await controller.handle({ type: 'editTurn', turnId: msg.turnId, text: '手改后的版本。' });
      return 'proceed';
    };
    await send({ kind: 'manuscript', plotRelPath: P2 }, 'write', { writeMode: 'rewrite' });
    assert.ok(t.read('chapters/002-客栈.txt').includes('手改后的版本。'));
  });

  test('答不采纳时不改动磁盘', async () => {
    replyText = '不要这一版。';
    onGate = async () => 'skip';
    const r = await send({ kind: 'manuscript', plotRelPath: P2 }, 'write', { writeMode: 'rewrite' });
    assert.ok(r.gate);
    assert.ok(!t.read('chapters/002-客栈.txt').includes('不要这一版。'));
  });

  test('自由讨论模式不弹 gate', async () => {
    replyText = '这里可以加一个反转。';
    onGate = async () => 'proceed';
    const r = await send({ kind: 'book' }, 'discuss', { text: '聊聊大纲' });
    assert.equal(r.gate, undefined);
  });
});
