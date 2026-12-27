/**
 * 匿名取稿对着真工程（`runtime/blindShares.ts` + `mcp/rest.ts` + `controller/mcp.ts`）：同一章正文，
 * 普通 `read` 与匿名取稿各读一遍。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 逐页对照 | 行号、每页停在哪、续读那一句逐字一致：分页各有一份实现，审核意见里的行号要对得回原稿 |
 * | 身份信息 | 普通 `read` 带得出书名与章号的地方，匿名取稿一处都没有 |
 * | 分享之后作者改稿 | 取到的仍是分享时那一版 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { cleanup } = require('../../helpers/teardown');

const TITLE = '样书甲';
const LIMIT = 20000;
/** 每一章各踩一种分页的坑。 */
const CHAPTERS = {
  1: ['短章：空行与 CRLF', '雨停了。\r\n\r\n他推开门。\r\n'],
  2: ['行数先到上限', Array.from({ length: 905 }, (_, i) => `句${i + 1}。`).join('\n')],
  3: ['字数先到上限', ['甲'.repeat(LIMIT / 2), '乙'.repeat(LIMIT / 2 - 1), '丙'.repeat(LIMIT + 7), '', '丁'].join('\n')],
};

let b;
let t;
let controller;
let rest;

/** 调一次 REST，回整个响应体。 */
async function read(args) {
  const res = await rest.handle(
    new Request('http://127.0.0.1:5000/api/tools/read', { method: 'POST', body: JSON.stringify(args) })
  );
  return res.json();
}

/** 一页一页读到底。普通 read 的首行是对象名，去掉再比。 */
async function pages(target, body) {
  const out = [];
  for (let offset = 1; offset !== undefined; ) {
    const { ok, text } = await read({ target, offset });
    assert.equal(ok, true, text);
    out.push(body(text));
    offset = Number(/用 offset=(\d+) 接着读/.exec(text)?.[1]) || undefined;
  }
  return out;
}

before(async () => {
  b = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    mcp: './src/core/mcp/index.ts',
    blind: './src/core/runtime/blindShares.ts',
    db: './src/core/runtime/db.ts',
  });
  b.host.initHost(makeFakeHost({ name: 'standalone' }).host);
  t = await makeTempProject(b.project, { prefix: 'blind', title: TITLE });
  for (const [no, [, text]] of Object.entries(CHAPTERS)) {
    t.write(`chapters/00${no}-雨夜.txt`, text);
  }
  controller = new b.controller.ChatController(t.project);
  const backend = b.controller.createMcpBackend(controller);
  rest = b.mcp.createNovelRest(() => backend);
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, b?.db);
});

describe('匿名取稿与普通 read 对照', () => {
  for (const [no, [label, text]] of Object.entries(CHAPTERS)) {
    test(`逐页一致：${label}`, async () => {
      const { ref } = b.blind.createShare({ text, owner: `draft-${no}` });
      const plain = await pages(`chapter:${no}`, (s) => s.slice(s.indexOf('\n') + 1));
      const anonymous = await pages(ref, (s) => s);
      assert.deepEqual(anonymous, plain);
      assert.equal(plain.length, { 1: 1, 2: 3, 3: 3 }[no]);
    });
  }

  test('普通 read 带章号与简报，匿名取稿整个响应体都没有', async () => {
    const { ref } = b.blind.createShare({ text: CHAPTERS[1][1], owner: 'draft-1' });
    const plain = JSON.stringify(await read({ target: 'chapter:1' }));
    assert.match(plain, /雨夜/);
    assert.match(plain, /当前工程/);
    assert.deepEqual(await read({ target: ref }), { ok: true, text: '1\t雨停了。\n2\t\n3\t他推开门。' });
  });

  test('分享之后作者改了正文：取到的仍是分享时那一版', async () => {
    const { ref } = b.blind.createShare({ text: CHAPTERS[1][1], owner: 'draft-1' });
    t.write('chapters/001-雨夜.txt', '全改了。');
    assert.match((await read({ target: 'chapter:1' })).text, /全改了/);
    assert.match((await read({ target: ref })).text, /^1\t雨停了。/);
  });
});
