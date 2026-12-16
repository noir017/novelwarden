/**
 * `brief` 同一会话不重发文风指南与全局要求（`tools/novel/brief.ts`），与作者端预览的原样简报（`previewBrief` → `views/briefPreview.ts`）。
 * 夹具同 queryTools（tests/helpers/queryNovel.js：style.md 与 config 的「全局要求」都有字）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 同会话第二次 | 两块换成切片头里一行（「同本会话第 X 章简报」、`sections=style`），不再有这两块；空出来的预算回填给别的块；「省略」「相关对象」都不提它 |
 * | 隔够次数 | 整份发过之后最多连着省 `BRIEF_STYLE_REUSE` 次，下一次照旧整份、重新起算 |
 * | 内容改过 | 改了 style.md 或「全局要求」的下一次整份 |
 * | 显式要 | `sections=style`（含带别的块）整份，并重新起算；`sections` 不含 style 的不记不省 |
 * | 没有会话 | 不给小本子（REST、CLI）每次整份 |
 * | 没整份发出去 | 预算太小、文风那一块放不下时不记账，下一次照旧整份 |
 * | 小本子 | 一会话一本书只记一条定长记录 |
 * | 作者端预览 | 与只传章号调 brief 逐字相同；不碰会话的账；块的字数加起来是全文长度，「省略」「相关对象」逐行；正文里的 `## ` 行不拆 |
 */
const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');
const { writeQueryNovel } = require('../../helpers/queryNovel');

let bundle;
let t;
let project;

const STYLE = '## 文风指南';
const GUIDANCE = '## 全局要求';
const ONE_LINE = '同本会话第';

const ctxOf = (memo) => ({
  project,
  workspace: new bundle.ws.Workspace(project),
  drafts: { get: () => undefined, put: () => {}, bySession: () => [] },
  sessionId: 's1',
  ...(memo ? { memo } : {}),
  signal: new AbortController().signal,
  usage: { record() {} },
  report: () => {},
});
const briefTool = () => bundle.tools.NOVEL_TOOLS.find((x) => x.name === 'brief');
async function brief(memo, args) {
  const r = await briefTool().run(ctxOf(memo), args);
  assert.equal(r.error, undefined, r.error);
  return r.text;
}
/** 去掉文风那两块与切片头里那一行之后的简报（比别的块分到多少）。 */
const others = (text) =>
  text
    .replace(/\n\n## (文风指南|全局要求)\n[\s\S]*?(?=\n\n## |$)/g, '')
    .split('\n')
    .filter((l) => !l.includes(ONE_LINE))
    .join('\n');
/** 文风指南临时加长到两千多字（夹具里那份只有一行，什么预算都放得下）。 */
async function withLongStyle(fn) {
  const style0 = t.read('.novelwarden/style.md');
  t.write('.novelwarden/style.md', `${style0}\n## 句式\n\n${'短句为主，动作在前，情绪落在物件上，不写心理解释。'.repeat(80)}\n`);
  try {
    await fn();
  } finally {
    t.write('.novelwarden/style.md', style0);
  }
}
const full = (text) => text.includes(STYLE) && text.includes(GUIDANCE) && !text.includes(ONE_LINE);
const reused = (text) => !text.includes(STYLE) && !text.includes(GUIDANCE) && text.includes(ONE_LINE);

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    ws: './src/core/workspace/index.ts',
    tools: './src/core/tools/novel/index.ts',
    briefMod: './src/core/tools/novel/brief.ts',
    preview: './src/core/views/briefPreview.ts',
    db: './src/core/runtime/db.ts',
  });
  bundle.host.initHost(makeFakeHost({ settings: () => ({}) }).host);
  t = await makeTempProject(bundle.project, { prefix: 'brief-session' });
  project = t.project;
  writeQueryNovel(t, t);
});

after(() => {
  if (t) cleanup(t.dir, bundle?.db);
});

describe('brief：同一会话不重发文风指南与全局要求', () => {
  let memo;
  beforeEach(() => {
    memo = new Map();
  });

  test('第一次整份；同会话第二次换成切片头里的一行，说清第几章给过、怎么补看', async () => {
    const first = await brief(memo, { chapter: 5 });
    assert.ok(full(first), first);
    const second = await brief(memo, { chapter: 6 });
    assert.ok(reused(second), second);
    const line = second.split('\n').find((l) => l.includes(ONE_LINE));
    assert.match(line, /^文风指南与全局要求：同本会话第 5 章简报已整份给过、之后没改，这次不重发；/);
    assert.ok(line.includes('brief chapter=6 sections=style'), line);
    // 这一行在切片头里（第一个 `## ` 块之前），「省略」「相关对象」都不再提这两块。
    assert.ok(second.indexOf(line) < second.indexOf('\n## '), second);
    const tail = second.slice(second.indexOf('## 相关对象') >= 0 ? second.indexOf('## 相关对象') : second.length);
    assert.ok(!/文风|全局要求|read style/.test(tail), tail);
  });

  test('省掉的两块空出来的预算回填给别的块（预算紧时别的块更全）', async () => {
    // 文风指南两千来字、点名三张长卡：预算 6000 时文风整块放得下，人物被挤到降级；省掉文风之后人物分到的更多。
    const names = ['甲某', '乙某', '丙某'];
    const cardPath = (n) => `.novelwarden/characters/${n}.md`;
    for (const n of names) {
      t.write(cardPath(n), `---\nname: ${n}\n---\n\n# ${n}\n\n## 身份\n\n${'镇上的老住户，认得每一条巷子，说话短促、从不多问。'.repeat(60)}\n`);
    }
    try {
      await withLongStyle(async () => {
        const tight = { chapter: 7, maxChars: 6000, characters: names.join('、') };
        const alone = await brief(undefined, tight);
        assert.ok(full(alone), alone);
        assert.match(alone, /\n- 相关人物：[^\n]*降级/u, alone);
        await brief(memo, { chapter: 7 });
        const again = await brief(memo, tight);
        assert.ok(reused(again), again);
        assert.ok(others(again).length > others(alone).length + 1000, `${others(again).length} vs ${others(alone).length}`);
      });
    } finally {
      for (const n of names) {
        fs.rmSync(path.join(t.dir, cardPath(n)), { force: true });
      }
    }
  });

  test(`隔够次数：最多连着省 BRIEF_STYLE_REUSE 次，下一次照旧整份并重新起算`, async () => {
    const n = bundle.briefMod.BRIEF_STYLE_REUSE;
    assert.equal(n, 2);
    const kinds = [];
    for (let i = 0; i < 2 * (n + 1); i++) {
      const text = await brief(memo, { chapter: 5 + i });
      kinds.push(full(text) ? '整' : reused(text) ? '省' : '?');
    }
    assert.deepEqual(kinds, ['整', '省', '省', '整', '省', '省']);
  });

  test('内容改过：改了文风指南或全局要求，下一次整份', async () => {
    const stylePath = '.novelwarden/style.md';
    const configPath = '.novelwarden/config.md';
    const style0 = t.read(stylePath);
    const config0 = t.read(configPath);
    try {
      assert.ok(full(await brief(memo, { chapter: 5 })));
      assert.ok(reused(await brief(memo, { chapter: 5 })));
      t.write(stylePath, `${style0}\n## 句式\n\n- 短句。\n`);
      const afterStyle = await brief(memo, { chapter: 5 });
      assert.ok(full(afterStyle), afterStyle);
      assert.ok(afterStyle.includes('短句'), afterStyle);
      assert.ok(reused(await brief(memo, { chapter: 5 })));
      t.write(configPath, config0.replace('- 不要写内心独白。', '- 不要写内心独白。\n- 对白不加引号以外的修饰。'));
      const afterGuidance = await brief(memo, { chapter: 5 });
      assert.ok(full(afterGuidance), afterGuidance);
    } finally {
      t.write(stylePath, style0);
      t.write(configPath, config0);
    }
  });

  test('显式 sections=style（含带别的块）整份并重新起算；sections 不含 style 的不记不省', async () => {
    assert.ok(full(await brief(memo, { chapter: 5 })));
    const asked = await brief(memo, { chapter: 6, sections: 'style' });
    assert.ok(asked.includes(STYLE) && asked.includes(GUIDANCE) && !asked.includes(ONE_LINE), asked);
    // 重新起算：接下来一次省、提的是第 6 章。
    const next = await brief(memo, { chapter: 7 });
    assert.ok(reused(next), next);
    assert.ok(next.includes('同本会话第 6 章'), next);
    const mixed = await brief(memo, { chapter: 7, sections: 'style,time' });
    assert.ok(mixed.includes(STYLE) && !mixed.includes(ONE_LINE), mixed);
    // 只要 time：没有文风那两块，也不在切片头里说一行；之后默认调用的计数不受它影响。
    const time = await brief(memo, { chapter: 7, sections: 'time' });
    assert.ok(!time.includes(STYLE) && !time.includes(ONE_LINE), time);
    assert.ok(reused(await brief(memo, { chapter: 8 })));
  });

  test('没有会话（REST、CLI 不给小本子）：每次整份', async () => {
    for (const no of [5, 6, 7]) {
      assert.ok(full(await brief(undefined, { chapter: no })));
    }
  });

  test('没整份发出去（预算太小，文风那一块只放得下精简版）不记账，下一次照旧整份', async () => {
    await withLongStyle(async () => {
      const tiny = await brief(memo, { chapter: 5, maxChars: 1500 });
      const sentence = '短句为主，动作在前，情绪落在物件上，不写心理解释。';
      assert.ok(tiny.includes(`${sentence}……`) && !tiny.includes(sentence.repeat(2)), tiny);
      assert.equal(memo.size, 0, JSON.stringify([...memo]));
      assert.ok(full(await brief(memo, { chapter: 5 })));
    });
  });

  test('小本子上只记一条定长记录：指纹、章号、连着省了几次', async () => {
    await brief(memo, { chapter: 5 });
    await brief(memo, { chapter: 6 });
    await brief(memo, { chapter: 7 });
    assert.equal(memo.size, 1);
    const [[, rec]] = [...memo];
    assert.deepEqual(Object.keys(rec).sort(), ['chapter', 'fp', 'reused']);
    assert.equal(rec.chapter, 5);
    assert.equal(rec.reused, 2);
  });
});

describe('作者端预览：外部 agent 拿到的原样', () => {
  test('与只传章号调 brief 逐字相同，不碰会话的账', async () => {
    const memo = new Map();
    await brief(memo, { chapter: 5 });
    const before = JSON.stringify([...memo]);
    const p = await bundle.preview.buildBriefPreview(project, 6);
    assert.equal(p.text, await brief(undefined, { chapter: 6 }));
    assert.ok(full(p.text), '预览永远整份');
    assert.equal(JSON.stringify([...memo]), before);
    // 会话里接着调照样只给一行：预览没有把它算成「整份发过一次」。
    assert.ok(reused(await brief(memo, { chapter: 6 })));
  });

  test('块：切片头打头、按输出顺序、字数加起来就是全文；前文正文标独立预算；预算内字数不含它', async () => {
    const p = await bundle.preview.buildBriefPreview(project, 7);
    assert.equal(p.chapter, 7);
    assert.equal(p.maxChars, 12000);
    assert.equal(p.sections[0].title, '切片头');
    assert.equal(p.sections.reduce((n, s) => n + s.chars, 0), p.text.length);
    const titles = p.sections.map((s) => s.title);
    for (const title of ['文风指南', '全局要求', '本章细纲']) {
      assert.ok(titles.includes(title), JSON.stringify(titles));
    }
    assert.ok(titles.indexOf('文风指南') < titles.indexOf('本章细纲'), JSON.stringify(titles));
    const own = p.sections.filter((s) => s.own);
    assert.ok(own.length >= 1, JSON.stringify(p.sections));
    assert.equal(p.ownChars, own.reduce((n, s) => n + s.chars, 0));
    assert.equal(p.used, p.text.length - p.ownChars);
  });

  test('「省略」「相关对象」逐行、去掉行首「- 」', async () => {
    const p = await bundle.preview.buildBriefPreview(project, 7);
    const block = (title) => {
      const at = p.text.indexOf(`\n\n## ${title}`);
      return at < 0 ? [] : p.text.slice(at + 2).split('\n\n## ')[0].split('\n').slice(1).filter(Boolean).map((l) => l.replace(/^- /, ''));
    };
    assert.deepEqual(p.related, block('相关对象（按需补查，一轮并发 read）'));
    assert.deepEqual(p.omitted, block('省略'));
    assert.ok(p.related.length > 0, p.text);
  });

  test('拆块只认已知的块标题：正文里碰巧有的 `## ` 行不拆', () => {
    const text = '# 第 3 章写前简报\n目标\n\n## 文风指南\n#### 句式\n\n## 不是块\n短句\n\n## 上一章全文（chapter:2）\n他走了。\n\n## 省略\n- 甲\n- 乙';
    const p = bundle.preview.splitBrief(3, { text, maxChars: 100, titles: ['文风指南', '上一章全文（', '省略'], ownTitles: ['上一章全文（'] });
    assert.deepEqual(
      p.sections.map((s) => [s.title, s.own === true]),
      [['切片头', false], ['文风指南', false], ['上一章全文', true], ['省略', false]]
    );
    assert.equal(p.sections.reduce((n, s) => n + s.chars, 0), text.length);
    assert.deepEqual(p.omitted, ['甲', '乙']);
    assert.deepEqual(p.related, []);
  });
});
