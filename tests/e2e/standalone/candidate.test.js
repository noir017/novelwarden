/**
 * 章节候选稿的端到端：真起独立版服务，MCP 与 HTTP REST 各走一遍全程——
 * 另开一份 → 一批改五处 → 比 → 体检 → 匿名分享 → 盲审取稿 → 写回 → 免模型标回已同步 → 记履历。
 *
 * | 钉的是 | 为什么 |
 * |---|---|
 * | 每一步只用上一步回执里给的引用与指纹 | 外部 agent 手里也只有这些 |
 * | 写回之前磁盘上的正文一个字节不动，写回之后逐字就是核准的那一版（BOM、CRLF、空行） | 候选稿不影响正式章节 |
 * | 盲审那一步整个响应体里没有书名、章名、章号、稿件编号与工程简报 | 看得出是哪一章就不是盲审了 |
 * | 正文又变了就不落同步指纹；写回、同步、履历重发一遍都不重复 | 断线重试 |
 *
 * 只在 Bun 下跑，规矩同 server.test.js。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { startStandaloneServer } from '../../../src/shells/standalone/server';

const BOOK = '样书甲';
const TITLES = { 1: '渡口', 2: '归途' };
/** 五处一共改了七十来个字：超过微改的上限，写回之后同步确实过期。 */
const EDITS = [
  { old: '船来得很慢。', new: '船来得很慢，慢得像是故意要让岸上的人把该说的话都说完。' },
  { old: '他把灯提高了一点', new: '他把灯提高了一寸' },
  { old: '水声一下一下的。\n\n　　谁也没有开口', new: '水声一下一下拍着岸石，听久了倒像有人在远处慢慢敲门。\n\n　　谁都没有开口' },
  { old: '不知道过了多久，', new: '' },
  { old: '第二声', new: '第三声' },
];
const lf = (no) =>
  `# 第 ${no} 章 ${TITLES[no]}\n\n　　船来得很慢。\n　　他把灯提高了一点，照见半截缆绳。\n\n　　水声一下一下的。\n\n　　谁也没有开口。不知道过了多久，对岸响起第二声梆子。\n`;
const onDisk = (text) => `\uFEFF${text.replace(/\n/g, '\r\n')}`;
const edited = (text) => EDITS.reduce((s, e) => s.replace(e.old, e.new), text);

let server;
let dir;
let base;

const file = (no) => path.join(dir, 'chapters', `00${no}-${TITLES[no]}.txt`);
const plotFile = (no) => path.join(dir, '.novelwarden', 'summaries', `00${no}-${TITLES[no]}.md`);
const ledgerFile = (no) => path.join(dir, '.novelwarden', 'ledger', `00${no}-${TITLES[no]}.jsonl`);
const chapter = (no) => fs.readFileSync(file(no), 'utf8');
const syncedHash = (no) => /^sourceHash: (.+)$/m.exec(fs.readFileSync(plotFile(no), 'utf8'))?.[1];

const pick = (re, text) => {
  const m = re.exec(text);
  assert.ok(m, `${re}｜${text}`);
  return m[1];
};
const refOf = (text) => pick(/(candidate:[a-z0-9]{6}@\d+)/, text);

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nf-e2e-candidate-'));
  fs.mkdirSync(path.join(dir, 'book', 'chapters'), { recursive: true });
  dir = path.join(dir, 'book');
  fs.mkdirSync(path.join(dir, '.novelwarden', 'summaries'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.novelwarden', 'project.json'), JSON.stringify({ title: BOOK }));
  for (const no of [1, 2]) {
    fs.writeFileSync(file(no), onDisk(lf(no)));
    fs.writeFileSync(plotFile(no), `## 梗概\n\n两个人在水边等船。\n\n## 状态变更\n\n- 无\n`);
  }
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = await startStandaloneServer({ root: dir, port, windowDir: path.join(dir, '..', 'win') });
});

after(async () => {
  await server?.stop();
  fs.rmSync(path.join(dir, '..'), { recursive: true, force: true });
});

/** 两种传输同一个用法：`call(工具, 参数)` 回 `{ text, isError, raw }`，`raw` 是整个响应体。 */
const TRANSPORTS = {
  async MCP() {
    const post = (body, headers = {}) =>
      fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
      });
    const init = await post({ method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'e2e' } } });
    const sid = init.headers.get('mcp-session-id');
    return async (name, args) => {
      const raw = await (await post({ method: 'tools/call', params: { name, arguments: args } }, { 'mcp-session-id': sid })).text();
      // 普通调用回 SSE（夹着进度通知），匿名取稿回一份 JSON。
      const messages = raw.trimStart().startsWith('{') ? [raw] : raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
      const { result } = messages.map((m) => JSON.parse(m)).find((m) => m.result);
      return { text: result.content.map((c) => c.text).join('\n'), isError: result.isError === true, raw };
    };
  },
  async REST() {
    return async (name, args) => {
      const raw = await (await fetch(`${base}/api/tools/${name}`, { method: 'POST', body: JSON.stringify(args) })).text();
      const body = JSON.parse(raw);
      return { text: body.text ?? body.error, isError: body.ok !== true, raw };
    };
  },
};

for (const [no, transport] of [[1, 'MCP'], [2, 'REST']]) {
  describe(`候选稿全程：${transport}`, () => {
    let call;
    /** 一步一步往下传的东西：引用与指纹都从回执里抄。 */
    const got = {};
    const ok = async (name, args) => {
      const r = await call(name, args);
      assert.equal(r.isError, false, `${name} ${JSON.stringify(args)}｜${r.text}`);
      return r.text;
    };
    const candidate = (action, args) => ok('candidate', { action, ...args });
    const target = `chapter:${no}`;
    const before_ = onDisk(lf(no));
    const after_ = onDisk(edited(lf(no)));

    before(async () => {
      call = await TRANSPORTS[transport]();
      await ok('sync', { chapter: no, markSynced: true });
    });

    test('另开一份：给出引用、原稿的文件指纹与创建时的同步状态', async () => {
      const text = await candidate('create', { target, mode: 'copy' });
      assert.match(text, /创建时已同步/);
      got.v1 = refOf(text);
      got.baseHash = pick(/文件指纹 ([0-9a-f]{16})/, text);
      assert.equal(pick(/文件指纹 ([0-9a-f]{16})/, await ok('read', { target })), got.baseHash);
    });

    test('一批改五处只多一版；差异与体检说的都是这一版；正式章节没动', async () => {
      const text = await ok('edit', { target: got.v1, edits: EDITS, baseHash: got.baseHash });
      got.v2 = refOf(text);
      got.textHash = pick(/正文指纹 ([0-9a-f]{16})/, text);
      assert.equal(got.v2, got.v1.replace('@1', '@2'));
      assert.match(text, /替换 5 处/);

      const diff = await candidate('diff', { target: got.v2 });
      assert.match(diff, /改前第 4 行 → 改后第 4 行：.*〔点 → 寸〕/);
      assert.match(diff, /改前第 8 行 → 改后第 8 行：.*第三〕声梆子/);
      const check = await ok('check', { target: got.v2 });
      assert.match(check, new RegExp(`${got.v2}（[\\s\\S]*正文指纹：${got.textHash}\\n结论：通过`));

      const late = await call('edit', { target: got.v1, old: '缆绳', new: '绳子' });
      assert.match(late.text, /已经到第 2 版/);
      assert.equal(chapter(no), before_);
    });

    test('盲审取稿：行号与候选稿一致，整个响应体看不出是哪本书、哪一章', async () => {
      const text = await candidate('share', { target: got.v2 });
      got.blind = pick(/^(blind:nwb_[A-Za-z0-9_-]+)$/m, text);
      const r = await call('read', { target: got.blind, project: BOOK });
      assert.equal(r.isError, false, r.text);
      const own = (await ok('read', { target: got.v2 })).split('\n').filter((l) => /^\d+\t/.test(l));
      // 章标题那一行换成了空行，别的逐行一致。
      assert.deepEqual(r.text.split('\n'), ['1\t', ...own.slice(1)]);
      assert.match(own[0], /章/);

      const refused = await call('read', { targets: [got.blind, target] });
      assert.equal(refused.isError, true);
      for (const raw of [r.raw, refused.raw]) {
        for (const word of [BOOK, TITLES[no], `第 ${no} 章`, 'candidate:', got.v2.slice(10, 16), '当前工程', dir]) {
          assert.ok(!raw.includes(word), `漏了「${word}」：${raw}`);
        }
      }
    });

    test('写回：逐字就是核准的那一版；丢了回执再提交不重复写', async () => {
      const args = { action: 'apply', target: got.v2, baseHash: got.baseHash, expectedTextHash: got.textHash };
      const text = await ok('candidate', args);
      assert.equal(chapter(no), after_);
      assert.ok(text.includes(`正文指纹 ${got.textHash}`), text);
      assert.match(text, /原来的同步过期了/);
      assert.match(text, /作者可以在 Novelwarden 对话页上撤销/);
      const mtime = fs.statSync(file(no)).mtimeMs;
      assert.match(await ok('candidate', args), /没有重复写入/);
      assert.equal(fs.statSync(file(no)).mtimeMs, mtime);
    });

    test('标回已同步：正文不是核准的那一版就拒，是才落指纹，不调模型', async () => {
      const old = syncedHash(no);
      const sync = (expectedTextHash) => call('sync', { chapter: no, plotUnchanged: true, expectedTextHash });
      fs.writeFileSync(file(no), `${after_}作者又添了一句。\r\n`);
      const moved = await sync(got.textHash);
      assert.equal(moved.isError, true);
      assert.match(moved.text, /没有落同步指纹，也没有调用模型/);
      assert.equal(syncedHash(no), old);

      fs.writeFileSync(file(no), after_);
      const done = await sync(got.textHash);
      assert.equal(done.isError, false, done.text);
      assert.equal(syncedHash(no), got.textHash);
      assert.notEqual(old, got.textHash);
    });

    test('记履历：同一个 requestId 重发只记一行，内容不同报冲突', async () => {
      const args = { action: 'append', target, kind: 'review', status: 'ok', summary: `核准 ${got.v2}`, textHash: got.textHash, requestId: `round-1-${no}` };
      assert.match(await ok('ledger', args), /对着此刻的正文/);
      assert.match(await ok('ledger', args), /已经记过/);
      assert.equal((await call('ledger', { ...args, status: 'high' })).isError, true);
      const lines = fs.readFileSync(ledgerFile(no), 'utf8').trim().split('\n');
      assert.equal(lines.length, 1);
      assert.equal(JSON.parse(lines[0]).textHash, got.textHash);
    });

    test('收尾：放弃这份稿，匿名引用跟着失效，正文不受影响', async () => {
      assert.match(await candidate('discard', { target: got.v2 }), /连带撤销了 1 份匿名分享/);
      const gone = await call('read', { target: got.blind });
      assert.equal(gone.isError, true);
      assert.match(gone.text, /不存在或已失效/);
      assert.equal(chapter(no), after_);
    });
  });
}
