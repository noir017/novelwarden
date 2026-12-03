/**
 * Wave 3 极简单章生成核心集成测试（`generation/generate.ts`）：
 *
 * 1. `writeMode === 'rewrite'` 默认隔离旧稿（上下文绝对不包含旧正文）；
 * 2. 单次流式生成（calls=1，不自动续写）+ 写后零模型确定性体检提示（`manuscriptCheck`）；
 * 3. 手动 `continue` 接着写去重叠拼接（上下文带本章已写末尾，产出自动剥离重合与界面话术）；
 * 4. 自由讨论（`discuss`）、取消与报错记账（不写盘）。
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { installFakeProvider } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let gen;
let h;
let fake;
let t;
let project;
let settings = {};
let replyFn = () => ({ text: '', stop: 'end' });

const P1 = '.novelwarden/summaries/001-夜入青云.md';
const P2 = '.novelwarden/summaries/002-客栈.md';
const P3 = '.novelwarden/summaries/003-夜访.md';
const CH1 = 'chapters/001-夜入青云.txt';
const CH2 = 'chapters/002-客栈.txt';

const OLD_DRAFT_SENTINEL = '旧稿专属暗号：红灯笼挂在歪脖柳树上摇晃了整整一夜。';
const CH1_TAIL =
  '客栈的灯还亮着，沈氏坐在柜台后面拨算盘，看见他进门，手指停在半空，半晌才说了一句：“李叔来过，问你去了哪里，我说你出城收账去了。”林昭没有答话，把湿透的斗篷挂在门后，从灶上端下那碗早就凉了的姜汤，一口一口喝完，转身把门闩插紧。';

function configure(extra = {}) {
  settings = {
    providers: [{ id: 'p', kind: 'vscode-lm', models: [{ name: 'm', contextWindow: 100000 }] }],
    models: ['p/m'],
    concurrency: 1,
    ...extra,
  };
  fake.calls.length = 0;
  h.answers.length = 0;
}

function recorder() {
  const r = { deltas: [], reasoning: [], done: undefined, error: undefined, cancelled: false };
  return {
    r,
    handlers: {
      onDelta: (d) => r.deltas.push(d),
      onReasoning: (d) => r.reasoning.push(d),
      onDone: (full) => {
        r.done = full;
      },
      onError: (m) => {
        r.error = m;
      },
      onCancelled: () => {
        r.cancelled = true;
      },
    },
  };
}

function messagesText(messages) {
  return messages.map((m) => m.content).join('\n');
}

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    registry: './src/core/llm/registry.ts',
    provider: './src/core/llm/provider.ts',
    generate: './src/core/generation/generate.ts',
    errorLog: './src/core/runtime/errorLog.ts',
  });
  h = makeFakeHost({ settings: () => settings });
  bundle.host.initHost(h.host);
  gen = bundle.generate;
  fake = installFakeProvider(bundle.registry, {
    reply: (ctx) => replyFn(ctx),
    errors: { LlmError: bundle.provider.LlmError, CancelledError: bundle.provider.CancelledError },
  });

  t = await makeTempProject(bundle.project, { prefix: 'gen-wave3' });
  project = t.project;

  t.write('.novelwarden/config.md', '# 小说配置\n\n## 规模\n- 总章数：30\n- 每章字数：400\n');
  t.write('.novelwarden/style.md', '# 文风指南\n\n## 禁用词表\n「能量」\n');
  t.write(
    P1,
    '---\nno: 1\n---\n# 第 1 章 · 夜入青云\n\n## 梗概\n林昭夜入青云宗。\n\n## 出场人物\n- 林昭\n\n## 关键事件\n- 翻墙进院\n'
  );
  t.write(
    P2,
    '---\nno: 2\ntargetWords: 400\n---\n# 第 2 章 · 客栈\n\n## 梗概\n林昭在客栈遇见沈氏。\n\n## 出场人物\n- 林昭\n- 沈氏\n\n## 关键事件\n- 林昭进客栈找沈氏对账\n'
  );
  t.write(
    P3,
    '---\nno: 3\n---\n# 第 3 章 · 夜访\n\n## 梗概\n韩铁匠在第三章首次登场。\n\n## 出场人物\n- 林昭\n- 韩铁匠\n\n## 关键事件\n- 韩铁匠在后院打铁\n'
  );
  t.write(CH1, `# 第 1 章 · 夜入青云\n\n${CH1_TAIL}\n`);
  t.write(CH2, `# 第 2 章 · 客栈\n\n${OLD_DRAFT_SENTINEL}\n`);
  project.invalidate();
});

after(() => {
  if (t) cleanup(t.dir);
});

describe('1. rewrite 模式默认隔离旧稿', () => {
  test('显式 writeMode=rewrite 时上下文不含旧正文，只调 1 次模型且不改磁盘', async () => {
    configure();
    const newBody = '北风卷着碎雪扑在门板上，林昭推开客栈木门，一眼看见柜台后的沈氏。“账本呢？”他问。“在里屋。”沈氏答。';
    replyFn = () => ({ text: newBody, stop: 'end' });
    const { r, handlers } = recorder();
    const res = await gen.generate(
      project,
      {
        mode: 'write',
        target: { kind: 'manuscript', plotRelPath: P2 },
        writeMode: 'rewrite',
        ask: '按紧张气氛重写',
      },
      handlers,
      { signal: new AbortController().signal }
    );

    assert.equal(fake.calls.length, 1);
    const sent = messagesText(fake.calls[0]);
    assert.ok(sent.includes('林昭进客栈找沈氏对账'), 'rewrite 上下文应包含本章细纲');
    assert.ok(!sent.includes(OLD_DRAFT_SENTINEL), 'rewrite 上下文不应包含旧正文');
    assert.ok(!sent.includes('本章已写正文'), 'rewrite 上下文不应带「本章已写正文」块');
    assert.equal(res.draft.writeMode, 'rewrite');
    assert.equal(res.draft.calls, 1);
    assert.equal(r.done, newBody);
    // 生成阶段不写盘
    assert.ok(t.read(CH2).includes(OLD_DRAFT_SENTINEL));
  });

  test('已有正文且未指定 writeMode 时默认走 rewrite，同样隔离旧稿', async () => {
    configure();
    replyFn = () => ({ text: '“开门。”林昭敲了两下门板。', stop: 'end' });
    const { handlers } = recorder();
    const res = await gen.generate(
      project,
      {
        mode: 'write',
        target: { kind: 'manuscript', plotRelPath: P2 },
        ask: '',
      },
      handlers,
      { signal: new AbortController().signal }
    );
    assert.equal(res.draft.writeMode, 'rewrite');
    const sent = messagesText(fake.calls[0]);
    assert.ok(sent.includes('林昭进客栈找沈氏对账'));
    assert.ok(!sent.includes(OLD_DRAFT_SENTINEL));
  });
});

describe('2. 单次流式生成 + 写后零模型确定性体检（manuscriptCheck）', () => {
  test('不到八成也不自动续写（calls=1），并产出完整确定性体检提示', async () => {
    configure();
    // 故意触发：字数不足(<320)、maxTokens 截断、命中禁用词「能量」、比喻词超标、英文缩写、重演上一章结尾、提前登场（韩铁匠）
    const body = [
      CH1_TAIL,
      '林昭觉得体内有一股能量，仿佛潮水，犹如利剑，宛如雷霆，如同烈火，他查了一下 GPS，还碰见了韩铁匠，于是转身',
    ].join('\n\n');
    replyFn = () => ({ text: body, stop: 'maxTokens' });
    const { r, handlers } = recorder();
    const res = await gen.generate(
      project,
      {
        mode: 'write',
        target: { kind: 'manuscript', plotRelPath: P2 },
        writeMode: 'rewrite',
        ask: '',
      },
      handlers,
      { signal: new AbortController().signal }
    );

    // 严格单次调用，绝不自动续写
    assert.equal(fake.calls.length, 1);
    assert.equal(res.draft.calls, 1);
    assert.equal(res.draft.length.rounds, 0);
    assert.equal(res.draft.length.reached, false);
    assert.ok(r.deltas.length >= 1);

    const notes = res.draft.notes ?? [];
    assert.ok(notes.some((n) => n.includes('撞上了长度上限')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('不到目标的八成')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('明显重合')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('命中禁用词') && n.includes('能量')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('比喻词偏多')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('英文缩写') && n.includes('GPS')), JSON.stringify(notes));
    assert.ok(notes.some((n) => n.includes('韩铁匠')), JSON.stringify(notes));
    assert.ok(res.draft.replay, '应记录重演片段');
  });

  test('结尾停在半句上且 stop=end 时提示停在半句上', async () => {
    configure();
    replyFn = () => ({ text: '“你去哪了？”沈氏压低声音，指尖敲在账本边上，正准备再问一句', stop: 'end' });
    const { handlers } = recorder();
    const res = await gen.generate(
      project,
      { mode: 'write', target: { kind: 'manuscript', plotRelPath: P2 }, writeMode: 'rewrite', ask: '' },
      handlers,
      { signal: new AbortController().signal }
    );
    assert.ok((res.draft.notes ?? []).some((n) => n.includes('结尾停在半句上')), JSON.stringify(res.draft.notes));
  });
});

describe('3. 手动 continue 接着写去重叠拼接', () => {
  const EXISTING_LONG = [
    '雪下到半夜才停，青石巷子里结了一层薄冰。',
    '林昭把残令揣进怀里，沿着河堤往回走，脚下的冰壳一踩就碎。客栈的灯还亮着，沈氏坐在柜台后面拨算盘，看见他进门，手指停在半空。',
  ].join('\n\n');

  test('上下文带本章已写正文，输出自动剥离 ≥48 字重叠与界面话术，总字数连已有一起算', async () => {
    t.write(CH2, `# 第 2 章 · 客栈\n\n${EXISTING_LONG}\n`);
    project.invalidate();
    configure();

    const overlap =
      '沿着河堤往回走，脚下的冰壳一踩就碎。客栈的灯还亮着，沈氏坐在柜台后面拨算盘，看见他进门，手指停在半空。';
    const fresh = '“账本我藏在米缸底下。”沈氏压低声音说道。\n\n林昭点头，反手闩上木门。';
    replyFn = () => ({ text: `${overlap}\n\n${fresh}\n\n未完待续……`, stop: 'end' });

    const { r, handlers } = recorder();
    const res = await gen.generate(
      project,
      {
        mode: 'write',
        target: { kind: 'manuscript', plotRelPath: P2 },
        writeMode: 'continue',
        ask: '',
      },
      handlers,
      { signal: new AbortController().signal }
    );

    assert.equal(fake.calls.length, 1);
    const sent = messagesText(fake.calls[0]);
    assert.ok(sent.includes('本章已写正文'), 'continue 上下文应带「本章已写正文」');
    assert.ok(sent.includes('沿着河堤往回走'), 'continue 上下文应含已有正文末尾');

    assert.equal(res.draft.writeMode, 'continue');
    assert.equal(res.draft.raw, fresh);
    assert.equal(r.done, fresh);
    assert.ok(res.draft.summary.startsWith('接着写 · +'), res.draft.summary);
    assert.ok(res.draft.length.words > res.draft.length.added, '总字数应包含已有正文');
    // 续写模式不检查上一章重演
    assert.equal(res.draft.replay, undefined);
  });
});

describe('4. 自由讨论、取消与错误记账', () => {
  test('discuss 模式不写盘、不跑正文体检', async () => {
    configure();
    replyFn = () => ({ text: '这一章可以先让沈氏试探林昭。', reasoning: '先分析冲突', stop: 'end' });
    const { r, handlers } = recorder();
    const res = await gen.generate(
      project,
      { mode: 'discuss', target: { kind: 'book' }, ask: '第二章怎么开场？' },
      handlers,
      { signal: new AbortController().signal }
    );
    assert.equal(res.draft.mode, 'discuss');
    assert.equal(res.draft.calls, 1);
    assert.equal(res.draft.notes, undefined);
    assert.equal(res.draft.reasoning, '先分析冲突');
    assert.equal(r.done, '这一章可以先让沈氏试探林昭。');
  });

  test('请求失败记录到 errorLog，取消不记错', async () => {
    configure();
    replyFn = () => {
      throw new Error('upstream boom');
    };
    const { r, handlers } = recorder();
    const res = await gen.generate(
      project,
      { mode: 'write', target: { kind: 'manuscript', plotRelPath: P2 }, writeMode: 'rewrite', ask: '' },
      handlers,
      { signal: new AbortController().signal }
    );
    assert.equal(res.draft, undefined);
    assert.match(r.error, /upstream boom/);
    const fail = await bundle.errorLog.activeFailure(project, 'chapter', P2, 'creation');
    assert.ok(fail && fail.message.includes('upstream boom'), JSON.stringify(fail));
  });
});
