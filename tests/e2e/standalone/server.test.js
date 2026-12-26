/**
 * 独立版 Web 服务的端到端：进程内起服务 → HTTP 拿页面/资源 → WS 握手拿 init →
 * 目录列举、状态机选章、内置编辑器与章节草稿的读写往返。
 * 迁自 scripts/smoke-server.js（57 个 check 调用点 → 62 条用例，静态资源那条
 * 在 6 个产物上循环）。
 *
 * **只在 Bun 下跑**：`bun test tests/e2e/`。ESM、直接 import TypeScript、
 * `import.meta.dir`、全局 WebSocket/fetch、`Bun.serve` —— 一样都不迁就 Node。
 * `bun test` 实现了 node:test 的接口，所以写法与其余测试一致。
 * 跑之前需要 `node scripts/embed-media.js`（生成 src/shells/standalone/mediaAssets.ts
 * 与 dist/media/，都已 gitignore），否则 html.ts 的 import 直接炸。
 *
 * 不另起子进程：避免 Windows 上子进程杀不干净留下占用端口的孤儿。
 *
 * ## 迁移修掉的一个 harness 缺陷（不是断言缺陷）
 *
 * 原脚本是 `try { …57 条断言… } finally { process.exit(failures === 0 ? 0 : 1) }`。
 * `waitFor` 的 5 秒超时是 reject：异常沿顶层 await 抛出，但 `finally` 先执行，
 * 而此时 `failures` 仍是 0 —— **于是超时、崩溃、连不上一律以退出码 0 收场**。
 * 这条绿灯长期是部分失效的。断言本身没问题，逐条原样迁过来了；
 * 换到 node:test 之后，被拒绝的异步用例就是一条失败，这个坑由结构本身堵上。
 *
 * ## 收尾
 *
 * 起的服务、建的临时目录都记下来，全部用例跑完在文件末尾的 after() 里先停服务（关库）再删目录——
 * 库还开着时 Windows 上删不掉。
 *
 * ## 顺序是硬约束
 *
 * `startServer` 里调的 `initHost()` 是模块级单例：第二个服务一起，全局 host
 * 就被换掉。所以第一个服务（sample-novel）的用例必须**全部跑完**，才能进临时工程那两节；
 * 空窗口必须再排在临时工程 after 之后。
 * describe 按源码顺序执行，setup 放各自的 before()，这条约束自然成立。
 */
import net from 'node:net';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startStandaloneServer } from '../../../src/shells/standalone/server';
import { connect } from '../../helpers/ws.js';

/** 挑几个空端口：先一起占着、问到号再放开，免得同一个号给两次。写死的话，两份一起跑、或端口正被占着时整份挂掉。 */
async function freePorts(n) {
  const held = await Promise.all(
    Array.from({ length: n }, () => new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => resolve(s));
    }))
  );
  const ports = held.map((s) => s.address().port);
  await Promise.all(held.map((s) => new Promise((resolve) => s.close(resolve))));
  return ports;
}

// 写入类用例不能碰 sample-novel（tests/contract/sampleNovel.test.js 对它有 hash 断言），另开临时工程（EDIT_PORT）。
// 空窗口、多窗口、令牌鉴权依次排在后面：initHost 是进程单例。
const [PORT, EDIT_PORT, EMPTY_PORT, MULTI_PORT, AUTH_PORT, DEFER_PORT] = await freePorts(6);
const root = path.join(import.meta.dir, '..', '..', '..', 'sample-novel');
const base = `http://127.0.0.1:${PORT}`;

const nameOf = (list) => list.map((e) => e.name);

const servers = [];
const tempDirs = [];
const startServer = async (opts) => {
  servers.push(await startStandaloneServer(opts));
};
const makeTempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

let conn;
const e2eWindowDir = makeTempDir('nf-e2e-win-');

before(async () => {
  await startServer({ root, port: PORT, windowDir: e2eWindowDir });
  conn = connect(PORT);
  await conn.ready;
});

after(async () => {
  for (const server of servers) {
    await server.stop();
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------

describe('静态资源', () => {
  const assets = ['view.js', 'bridge.js', 'editor.js', 'explorer.js', 'view.css', 'standalone.css'];
  let html;
  const status = {};

  before(async () => {
    html = await (await fetch(`${base}/`)).text();
    for (const asset of assets) {
      status[asset] = (await fetch(`${base}/media/${asset}`)).status;
    }
  });

  test('首页含 view.js', () => {
    assert.ok(html.includes('view.js'));
  });

  test('首页含 editor.js', () => {
    assert.ok(html.includes('editor.js'));
  });

  test('首页含 explorer.js', () => {
    assert.ok(html.includes('explorer.js'));
  });

  test('首页含 standalone.css', () => {
    assert.ok(html.includes('standalone.css'));
  });

  test('首页含编辑器容器', () => {
    assert.ok(html.includes('id="wbEditor"'));
  });

  test('首页含资源管理器容器', () => {
    assert.ok(html.includes('id="filesBody"'));
  });

  test('首页标题是产品名', () => {
    assert.ok(html.includes('<title>Novelwarden</title>'), html.slice(0, 800));
  });

  // 「关于」里的版本号是编译时写进资源表的那一份，不是运行时去找 package.json
  // （单文件可执行旁边没有它，从前装出来一律是 0.0.0）。
  test('「关于」的版本号是 package.json 的', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(import.meta.dir, '..', '..', '..', 'package.json'), 'utf8'));
    assert.ok(html.includes(`data-version="${version}"`), html.slice(0, 800));
  });

  for (const asset of assets) {
    test(`${asset} 可取`, () => {
      assert.equal(status[asset], 200);
    });
  }
});

// ---------------------------------------------------------------------------

describe('静态资源缓存与压缩（gzip + ETag/304，见 assets.ts）', () => {
  test('/media/*：带 ETag、Cache-Control: no-cache，Accept-Encoding: gzip 时回 gzip 正文', async () => {
    const res = await fetch(`${base}/media/view.css`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('etag'), '应带 ETag');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('vary'), 'accept-encoding');
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    // fetch() 对 gzip 响应体是透明解压的，这里拿到的已经是解压后的文本——
    // 跟不走 gzip 的那次比，解出来应该一字不差。
    const decoded = await res.text();
    const raw = await (await fetch(`${base}/media/view.css`, { headers: { 'accept-encoding': 'identity' } })).text();
    assert.equal(decoded, raw);
  });

  test('/media/*：Accept-Encoding 不含 gzip 时回原始字节，不带 Content-Encoding', async () => {
    const res = await fetch(`${base}/media/view.css`, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(res.headers.get('content-encoding'), null);
    assert.ok(res.headers.get('etag'));
  });

  test('/media/*：带上一次的 ETag 复访，回 304 且无正文', async () => {
    const first = await fetch(`${base}/media/standalone.css`);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const second = await fetch(`${base}/media/standalone.css`, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
    assert.equal(second.headers.get('etag'), etag);
    const body = await second.arrayBuffer();
    assert.equal(body.byteLength, 0, '304 不该带正文');
  });

  test('/media/*：逗号分隔的多个 ETag、弱校验前缀 W/ 都认', async () => {
    const first = await fetch(`${base}/media/standalone.css`);
    const etag = first.headers.get('etag');
    const res = await fetch(`${base}/media/standalone.css`, {
      headers: { 'if-none-match': `"stale-one", W/${etag}` },
    });
    assert.equal(res.status, 304);
  });

  test('/media/*：换一个不匹配的 ETag 复访，照常回 200', async () => {
    const res = await fetch(`${base}/media/standalone.css`, { headers: { 'if-none-match': '"not-the-real-one"' } });
    assert.equal(res.status, 200);
  });

  test('/favicon.ico：对替换过 currentColor 之后的内容算 ETag，不是原始 icon.svg 那份', async () => {
    const favicon = await fetch(`${base}/favicon.ico`);
    assert.equal(favicon.status, 200);
    const svg = await favicon.text();
    assert.ok(svg.includes('#4daafc'), '应已把 currentColor 换成品牌蓝');
    assert.ok(!svg.includes('currentColor'), '不该再留着原始的 currentColor');
    const faviconEtag = favicon.headers.get('etag');
    const iconEtag = (await fetch(`${base}/media/icon.svg`)).headers.get('etag');
    assert.notEqual(faviconEtag, iconEtag, 'favicon 与 icon.svg 的 ETag 应该不同（内容不同）');

    const cached = await fetch(`${base}/favicon.ico`, { headers: { 'if-none-match': faviconEtag } });
    assert.equal(cached.status, 304);
  });

  test('首屏 HTML：带 ETag 与 Cache-Control: no-cache，带上一次的 ETag 复访回 304', async () => {
    const first = await fetch(`${base}/?project=${encodeURIComponent(root)}`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-cache');
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const second = await fetch(`${base}/?project=${encodeURIComponent(root)}`, { headers: { 'if-none-match': etag } });
    assert.equal(second.status, 304);
  });
});

describe('WebSocket 与 Origin 校验', () => {
  let first;
  let index;
  let bad;
  let good;

  before(async () => {
    first = await conn.waitFor((m) => m.type === 'init' || m.type === 'state', 'init');
    index = await conn.waitFor((m) => m.type === 'chapterIndex', 'chapterIndex');
    // 浏览器发得出跨源 WS 请求，所以 Origin 必须在服务端挡。
    bad = await fetch(`${base}/ws`, {
      headers: { origin: 'http://evil.example.com', upgrade: 'websocket', connection: 'Upgrade' },
    });
    good = await fetch(`${base}/ws`, { headers: { origin: `http://127.0.0.1:${PORT}` } });
  });

  test('首条消息是 init/state', () => {
    assert.ok(first.type === 'init' || first.type === 'state', first.type);
  });

  // 内置编辑器的回车、标题栏「段落格式」的勾在哪个页签都要用，所以分段格式随 state 推（工程树只在工程页签推）。
  test('state 带分段格式，config.md 没写时是 blank', () => {
    assert.equal(first.state.paragraphStyle, 'blank');
  });

  // 内置编辑器的章节条与上一章 / 下一章：连上就有，不等作者切到工程页（工程树只在那一页推）。
  test('连上就推章节索引：一章一行、按章号升序，正文与细纲的路径都在', () => {
    // 示例工程第 5–10 章是只有梗概的空壳（大纲排到了第 10 章，大纲是各章细纲梗概的汇总）。
    assert.deepEqual(index.chapters.map((c) => c.no), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const [ch1, , , ch4] = index.chapters;
    assert.deepEqual([ch1.chapterPath, ch1.plotPath, ch1.plotExists], ['chapters/001-楔子.md', '.novelwarden/summaries/001-楔子.md', true]);
    // 第 4 章只排了细纲：没有正文，主路径是细纲。
    assert.deepEqual([ch4.chapterPath, ch4.relPath], ['', '.novelwarden/summaries/004-空匣.md']);
  });

  test('跨源 Origin 被拒 403', () => {
    assert.equal(bad.status, 403);
  });

  test('同源 Origin 不被 403', () => {
    assert.notEqual(good.status, 403);
  });
});

// ---------------------------------------------------------------------------

describe('MCP：外部 agent 的入口', () => {
  const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });
  const mcpPost = (body, headers = {}) =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });
  let init;
  let sid;
  let tools;
  let read;
  let evil;

  before(async () => {
    const res = await mcpPost(rpc(1, 'initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'e2e' } }));
    sid = res.headers.get('mcp-session-id');
    init = await res.json();
    tools = await (await mcpPost(rpc(2, 'tools/list'), { 'mcp-session-id': sid })).json();
    // tools/call 回 SSE：取其中的回复，跳过进度通知。
    const sse = await (
      await mcpPost(rpc(3, 'tools/call', { name: 'catalog', arguments: {} }), { 'mcp-session-id': sid })
    ).text();
    read = sse
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => JSON.parse(l.slice('data: '.length)))
      .find((m) => m.method === undefined);
    evil = await mcpPost(rpc(4, 'ping'), { origin: 'http://evil.example.com' });
  });

  test('initialize 回会话 id 与版本', () => {
    assert.ok(sid);
    assert.equal(init.result.protocolVersion, '2025-06-18');
  });

  test('列得出十二个工具，外加多书的 books', () => {
    assert.equal(tools.result.tools.length, 13);
    assert.ok(tools.result.tools.some((t) => t.name === 'books'));
  });

  test('只读调用落到当前打开的工程上，附带状态简报', () => {
    assert.equal(read.result.isError, false, read.result.content[0].text);
    assert.ok(read.result.content[0].text.includes('# 当前工程'), read.result.content[0].text);
  });

  test('跨源请求 403', () => {
    assert.equal(evil.status, 403);
  });
});

// ---------------------------------------------------------------------------

describe('内置编辑器：只读用例', () => {
  let opened;
  let escaped;
  let json;
  let preview;

  before(async () => {
    // 取正文：示例工程写到第 3 章，正文在 `chapters/` 里。
    conn.send({ type: 'openEditor', path: 'chapters/001-楔子.md' });
    opened = await conn.waitFor((m) => m.type === 'editorOpen', 'editorOpen');

    // 单击打开（临时标签）与「原位换掉」的标记：后端不看，原样带回。
    conn.send({ type: 'openEditor', path: '.novelwarden/summaries/001-楔子.md', pane: 'draft', preview: true, replace: 'x.md' });
    preview = await conn.waitFor((m) => m.type === 'editorOpen', 'preview editorOpen');

    conn.send({ type: 'openEditor', path: '../../../package.json' });
    escaped = await conn.waitFor((m) => m.type === 'editorError', '越界 editorError');

    conn.send({ type: 'openEditor', path: '.novelwarden/project.json' });
    json = await conn.waitFor((m) => m.type === 'editorOpen', 'json editorOpen');
  });

  test('打开正文返回内容', () => {
    assert.ok(opened.file.text.length > 0);
  });

  test('带 hash 基线', () => {
    assert.ok(typeof opened.file.hash === 'string' && opened.file.hash.length > 0);
  });

  test('path 用正斜杠', () => {
    assert.ok(!opened.file.path.includes('\\'), opened.file.path);
  });

  test('越界路径被拒', () => {
    assert.ok(escaped.message.includes('超出工程目录'), escaped.message);
  });

  test('工程内 json 可打开', () => {
    assert.equal(json.file.name, 'project.json');
  });

  test('带称呼：正文不带短标记、面包屑写第几章', () => {
    assert.deepEqual(opened.file.label, {
      tag: '',
      title: '001-楔子',
      crumbs: [{ label: '正文', dir: 'chapters' }, { label: '第 1 章 楔子' }],
    });
  });

  test('打开请求上的 preview / replace 原样带回，细纲带「细纲」', () => {
    assert.deepEqual([preview.pane, preview.preview, preview.replace], ['draft', true, 'x.md']);
    assert.equal(preview.file.label.tag, '细纲');
  });

  test('认不出的文件：称呼是原文件名，扩展名留着', () => {
    assert.equal(json.file.label.title, 'project.json');
  });
});

// ---------------------------------------------------------------------------

describe('资源管理器：目录列举', () => {
  let rootEntries;
  let multi;
  let chapters;
  let outside;
  let gone;

  before(async () => {
    conn.send({ type: 'listDir', dirs: [''] });
    const rootList = await conn.waitFor((m) => m.type === 'dirListings', 'dirListings');
    rootEntries = rootList.listings.find((l) => l.relPath === '').entries;

    // 一次多个目录：前端展开好几层时不该来回好几趟。
    conn.send({ type: 'listDir', dirs: ['', 'chapters', '.novelwarden'] });
    multi = await conn.waitFor((m) => m.type === 'dirListings' && m.listings.length === 3, '多目录 dirListings');
    chapters = multi.listings.find((l) => l.relPath === 'chapters');

    // 越界不能靠前端自觉：路径是前端传上来的。
    conn.send({ type: 'listDir', dirs: ['../..'] });
    outside = await conn.waitFor(
      (m) => m.type === 'dirListings' && m.listings[0].relPath === '../..',
      '越界 dirListings'
    );

    // 不存在的目录降级成 error，不让常驻侧栏跟着炸。
    conn.send({ type: 'listDir', dirs: ['没有这个目录'] });
    gone = await conn.waitFor(
      (m) => m.type === 'dirListings' && m.listings[0].relPath === '没有这个目录',
      '缺目录 dirListings'
    );
  });

  // 这一条是「文件」页存在的理由：工程页永远看不见 .novelwarden。
  test('列出点开头的目录', () => {
    assert.ok(nameOf(rootEntries).includes('.novelwarden'), nameOf(rootEntries).join(','));
  });

  test('列出章节目录', () => {
    assert.ok(nameOf(rootEntries).includes('chapters'), nameOf(rootEntries).join(','));
  });

  test('目录排在文件之前', () => {
    assert.ok(
      rootEntries.findIndex((e) => e.kind === 'file') > rootEntries.findLastIndex((e) => e.kind === 'dir'),
      nameOf(rootEntries).join(',')
    );
  });

  test('目录不标 editable', () => {
    assert.ok(rootEntries.every((e) => e.kind !== 'dir' || e.editable === false));
  });

  test('.md 标为可编辑', () => {
    assert.ok(rootEntries.filter((e) => e.name.endsWith('.md')).every((e) => e.editable === true));
  });

  test('一次返回三个目录', () => {
    assert.equal(multi.listings.length, 3);
  });

  test('章节目录列得出文件', () => {
    assert.ok(chapters.entries.some((e) => e.name.endsWith('.md')), nameOf(chapters.entries).join(','));
  });

  test('子项 relPath 带父目录', () => {
    assert.ok(
      chapters.entries.every((e) => e.relPath.startsWith('chapters/')),
      nameOf(chapters.entries).join(',')
    );
  });

  test('越界目录被拒', () => {
    assert.ok(!!outside.listings[0].error, JSON.stringify(outside.listings[0]));
  });

  test('越界不返回任何条目', () => {
    assert.equal(outside.listings[0].entries.length, 0);
  });

  test('不存在的目录给出人话原因', () => {
    assert.ok(gone.listings[0].error.includes('目录不存在'), gone.listings[0].error);
  });
});

// ---------------------------------------------------------------------------

// 这条跑的是**真控制器 + 真传输**：前端只知道「我点了第 3 章」，落在哪一层
// 由后端算。判定本身另有一组更细的用例（tests/integration/features/selectPlot.test.js
// 覆盖三种路径形状），这里守的是它经 WS 走一遭之后还对。
describe('确认框：一个 action 一颗按钮，调模型之前那一问带两个下拉框', () => {
  let scope;
  let call;

  // 按目录整理设定：先问整理范围（两颗按钮），再问调模型（`confirmCall`）。sample-novel 的四条设定都在根目录（未分类）。
  // 点第二颗按钮：从前网页弹窗只认第一颗，这一步就走不下去。最后取消，不调模型、不写盘。
  before(async () => {
    conn.drain();
    conn.send({ type: 'projectAction', action: 'organizeLore' });
    scope = await conn.waitFor((m) => m.type === 'prompt' && m.kind === 'confirm', '整理范围');
    conn.send({ type: 'promptResult', requestId: scope.requestId, value: scope.actions[1] });
    call = await conn.waitFor((m) => m.type === 'prompt' && m.kind === 'confirm' && m.call, '调模型之前那一问');
    conn.send({ type: 'promptResult', requestId: call.requestId });
    // 工程页动作收尾时推一轮状态（流水线在最后）：等它推完，免得落进下一节的 waitFor。
    await conn.waitFor((m) => m.type === 'pipeline', '整理取消之后的状态');
  });

  test('普通确认框带上全部按钮', () => {
    assert.deepEqual(scope.actions, ['只整理未分类的 4 条', '全部 4 条都看一遍']);
    assert.equal(scope.call, undefined);
  });

  test('点第二颗按钮也走得下去：接着问调模型', () => {
    assert.ok(call.message.startsWith('整理 4 条设定'), call.message);
    assert.deepEqual(call.actions, ['开始']);
  });

  test('调模型那一问：缺省按分档，列出分档那一行；整理不看详细度，没有那个下拉框', () => {
    assert.equal(call.call.model, '');
    assert.ok(Array.isArray(call.call.models));
    assert.equal(call.call.tiers.length, 1);
    assert.ok(call.call.tiers[0].startsWith('设定 · 建条目与整合'), call.call.tiers[0]);
    assert.equal(call.call.contextDetail, undefined);
  });
});

describe('选中一章 → 切到单章目标并推状态', () => {
  let session;
  let pipe;
  let bookPipe;

  before(async () => {
    // 后端随时会再推一轮状态（刚连上那轮、上一步迟到的）。清掉旧的还不够，迟到的在清完之后才来：
    // 所以等「目标已经是这一步要的」那一条，而不是等下一条。
    conn.drain();
    conn.send({ type: 'selectPlot', plotRelPath: '.novelwarden/summaries/003-夜访.md' });
    session = await conn.waitFor((m) => m.type === 'session' && m.session.target?.plotRelPath, 'session');
    pipe = await conn.waitFor((m) => m.type === 'pipeline' && m.pipeline, 'pipeline');

    conn.send({ type: 'setTarget', target: { kind: 'book' } });
    await conn.waitFor((m) => m.type === 'session' && m.session.target?.kind === 'book', 'session（全书）');
    bookPipe = await conn.waitFor((m) => m.type === 'pipeline' && !m.pipeline, 'pipeline（全书）');
  });

  test('目标指向那一段', () => {
    assert.equal(session.session.target.kind, 'manuscript');
    assert.equal(session.session.target.plotRelPath, '.novelwarden/summaries/003-夜访.md');
  });

  test('推来流水线', () => {
    assert.equal(pipe.pipeline?.no, 3);
  });

  test('已同步的章徽章是 synced', () => {
    assert.equal(pipe.pipeline?.stage, 'synced', JSON.stringify(pipe.pipeline?.stage));
  });

  test('全书讨论不带单章流水线', () => {
    assert.equal(bookPipe.pipeline, undefined);
  });
});

// ---------------------------------------------------------------------------

// 从这里起换到临时工程：写入类用例一个字节都不能落到 sample-novel 上。
// startServer 里的 initHost 是单例，所以上面 sample-novel 的用例必须已经全部跑完。
describe('临时工程（写入类用例）', () => {
  const rel = 'chapters/001-测试.md';
  let work;
  let edit;
  let f1;

  before(async () => {
    conn.ws.close();

    work = makeTempDir('novelwarden-server-');
    fs.mkdirSync(path.join(work, 'chapters'), { recursive: true });
    fs.writeFileSync(path.join(work, rel), '# 测试\n\n初始内容。\n', 'utf8');
    await startServer({ root: work, port: EDIT_PORT, windowDir: e2eWindowDir });

    edit = connect(EDIT_PORT);
    await edit.ready;
    await edit.waitFor((m) => m.type === 'init' || m.type === 'state', 'init');

    edit.send({ type: 'openEditor', path: rel });
    f1 = await edit.waitFor((m) => m.type === 'editorOpen', 'editorOpen');
  });

  after(() => {
    edit?.ws.close();
  });

  describe('内置编辑器：读写往返', () => {
    let saved;
    let conflict;
    let diskAfterSave;
    let diskAfterConflict;
    let diskAfterForce;
    let badSave;
    let escapeCreated;
    let badExt;
    let bare;

    before(async () => {
      edit.send({ type: 'saveFile', path: rel, text: '# 测试\n\n改过的内容。\n', baseHash: f1.file.hash });
      saved = await edit.waitFor((m) => m.type === 'editorSaved', 'editorSaved');
      diskAfterSave = fs.readFileSync(path.join(work, rel), 'utf8');

      // 用过期的 baseHash 再存一次，模拟「文件已被别处改过」。
      edit.send({ type: 'saveFile', path: rel, text: '# 测试\n\n第三版。\n', baseHash: f1.file.hash });
      conflict = await edit.waitFor((m) => m.type === 'editorConflict', 'editorConflict');
      diskAfterConflict = fs.readFileSync(path.join(work, rel), 'utf8');

      // 用户明确选择强制覆盖：不带 baseHash。
      edit.send({ type: 'saveFile', path: rel, text: '# 测试\n\n第三版。\n' });
      await edit.waitFor((m) => m.type === 'editorSaved', '强制保存 editorSaved');
      diskAfterForce = fs.readFileSync(path.join(work, rel), 'utf8');

      edit.send({ type: 'saveFile', path: '../escape.md', text: 'x' });
      badSave = await edit.waitFor((m) => m.type === 'editorError', '越界保存 editorError');
      escapeCreated = fs.existsSync(path.join(path.dirname(work), 'escape.md'));

      edit.send({ type: 'openEditor', path: 'chapters/nope.png' });
      badExt = await edit.waitFor((m) => m.type === 'editorError', '扩展名 editorError');

      // 章节可以没有扩展名——白名单挡不住它，章节判定规则得放它过去。
      fs.writeFileSync(path.join(work, 'chapters/002-无扩展名'), '没有扩展名的一章。\n', 'utf8');
      edit.send({ type: 'openEditor', path: 'chapters/002-无扩展名' });
      bare = await edit.waitFor((m) => m.type === 'editorOpen', '无扩展名 editorOpen');
    });

    test('保存落盘', () => {
      assert.ok(diskAfterSave.includes('改过的内容'));
    });

    test('回传新 hash', () => {
      assert.notEqual(saved.file.hash, f1.file.hash);
    });

    test('过期基线触发冲突', () => {
      assert.equal(conflict.path, rel);
    });

    test('冲突时不覆盖磁盘', () => {
      assert.ok(diskAfterConflict.includes('改过的内容'));
    });

    test('冲突带回磁盘版本', () => {
      assert.ok(conflict.diskText.includes('改过的内容'));
    });

    test('强制保存生效', () => {
      assert.ok(diskAfterForce.includes('第三版'));
    });

    test('越界保存被拒', () => {
      assert.ok(badSave.message.includes('超出工程目录'), badSave.message);
    });

    test('越界文件未创建', () => {
      assert.ok(!escapeCreated);
    });

    test('非文本扩展名被拒', () => {
      assert.ok(badExt.message.includes('不是可编辑的文本文件'), badExt.message);
    });

    test('无扩展名的章节可打开', () => {
      assert.ok(bare.file.text.includes('没有扩展名的一章'), bare.file.text);
    });

    test('无扩展名章节也带 draftPath', () => {
      assert.equal(bare.file.draftPath, 'drafts/002-无扩展名');
    });
  });

  describe('章节草稿', () => {
    let draft;
    let draftOnDisk;
    let draft2;
    let missing;
    let phantomDraft;

    before(async () => {
      edit.send({ type: 'openDraft', path: rel });
      draft = await edit.waitFor(
        (m) => m.type === 'editorOpen' && m.file.path.startsWith('drafts/'),
        'draft editorOpen'
      );
      draftOnDisk = fs.existsSync(path.join(work, 'drafts/001-测试.md'));

      // 作者在草稿里写了东西，再点一次不能被抹掉。
      fs.writeFileSync(path.join(work, 'drafts/001-测试.md'), '# 测试 · 草稿\n\n手写的内容。\n', 'utf8');
      edit.send({ type: 'openDraft', path: rel });
      draft2 = await edit.waitFor(
        (m) => m.type === 'editorOpen' && m.file.path.startsWith('drafts/') && m.file.text.includes('手写'),
        '第二次 draft editorOpen'
      );

      edit.send({ type: 'openDraft', path: 'chapters/不存在.md' });
      missing = await edit.waitFor((m) => m.type === 'toast' && m.level === 'error', '缺章 toast');
      phantomDraft = fs.existsSync(path.join(work, 'drafts/不存在.md'));
    });

    test('正文带 draftPath', () => {
      assert.equal(f1.file.draftPath, 'drafts/001-测试.md');
    });

    test('草稿开在第二块编辑区', () => {
      assert.equal(draft.pane, 'draft');
    });

    test('草稿路径镜像章节', () => {
      assert.equal(draft.file.path, 'drafts/001-测试.md');
    });

    test('草稿已落盘', () => {
      assert.ok(draftOnDisk);
    });

    // 草稿跟着正文改名，带章名的标题行就是一份改名时跟不上的副本：建成空文件。
    test('草稿建成空文件，不写带章名的标题行', () => {
      assert.equal(draft.file.text, '', draft.file.text);
    });

    test('草稿自己不再有 draftPath', () => {
      assert.equal(draft.file.draftPath, undefined);
    });

    test('第二次打开不覆盖草稿', () => {
      assert.ok(draft2.file.text.includes('手写的内容'), draft2.file.text);
    });

    test('对不存在的章节报错而非建文件', () => {
      assert.ok(missing.message.includes('找不到这一章'), missing.message);
    });

    test('没有凭空造出草稿', () => {
      assert.ok(!phantomDraft);
    });
  });

  // 不丢稿：核对磁盘（checkEditorFiles → editorDiskChanged / editorDiskGone），以及带了基线、文件却不在时不重建。
  describe('内置编辑器：核对磁盘与「磁盘上没了」', () => {
    const gone = 'chapters/007-被删了.md';
    let changed;
    let staleHash;
    let echoedChange;
    let goneReply;
    let saveGone;
    let createdByGoneSave;
    let recreated;
    let recreatedOnDisk;
    let selfCheckChanged;

    before(async () => {
      // 外部改了这一章（外部编辑器 / agent 的 edit）：拿编辑器手里的旧 hash 来核对。
      fs.writeFileSync(path.join(work, rel), '# 测试\n\n外部改过的。\n', 'utf8');
      edit.drain();
      staleHash = f1.file.hash;
      edit.send({ type: 'checkEditorFiles', files: [{ path: rel, hash: staleHash }] });
      changed = await edit.waitFor((m) => m.type === 'editorDiskChanged' && m.file.path === rel, 'editorDiskChanged');

      // 拿新 hash 再核对一次，捎带一份不存在的当哨兵：后端先推「变了」再推「没了」，等到哨兵时没有「变了」就是没有。
      edit.drain();
      edit.send({
        type: 'checkEditorFiles',
        files: [{ path: rel, hash: changed.file.hash }, { path: gone, hash: 'h-gone' }],
      });
      goneReply = await edit.waitFor((m) => m.type === 'editorDiskGone' && m.path === gone, 'editorDiskGone');
      echoedChange = edit.has((m) => m.type === 'editorDiskChanged' && m.file.path === rel);

      // 带着基线保存一份已经不在的文件：不重建。
      edit.drain();
      edit.send({ type: 'saveFile', path: gone, text: '编辑器里的内容', baseHash: 'h-gone' });
      saveGone = await edit.waitFor((m) => m.type === 'editorDiskGone' && m.path === gone, '保存时 editorDiskGone');
      createdByGoneSave = fs.existsSync(path.join(work, gone));

      // 作者答应了：带 recreate 再来。
      edit.send({ type: 'saveFile', path: gone, text: '编辑器里的内容', baseHash: 'h-gone', recreate: true });
      recreated = await edit.waitFor((m) => m.type === 'editorSaved' && m.file.path === gone, '重建 editorSaved');
      recreatedOnDisk = fs.readFileSync(path.join(work, gone), 'utf8');

      // 编辑器自己存了之后：等 state 到了再拿回执里的 hash 核对，不报「变了」。
      edit.drain();
      edit.send({ type: 'saveFile', path: rel, text: '# 测试\n\n编辑器存的。\n', baseHash: changed.file.hash });
      const saved = await edit.waitFor((m) => m.type === 'editorSaved' && m.file.path === rel, '自己保存 editorSaved');
      await edit.waitFor((m) => m.type === 'state', '保存之后的 state');
      edit.send({
        type: 'checkEditorFiles',
        files: [{ path: rel, hash: saved.file.hash }, { path: 'chapters/008-哨兵.md', hash: 'h' }],
      });
      await edit.waitFor((m) => m.type === 'editorDiskGone' && m.path === 'chapters/008-哨兵.md', '哨兵 editorDiskGone');
      selfCheckChanged = edit.has((m) => m.type === 'editorDiskChanged' && m.file.path === rel);
    });

    test('hash 对不上：推磁盘上的新版', () => {
      assert.ok(changed.file.text.includes('外部改过的'), changed.file.text);
      assert.notEqual(changed.file.hash, staleHash);
    });

    test('新版带 draftPath 与 kind', () => {
      assert.equal(changed.file.kind, 'chapter');
      assert.equal(changed.file.draftPath, 'drafts/001-测试.md');
    });

    test('hash 对得上：不推', () => {
      assert.equal(echoedChange, false);
    });

    test('读不到：推磁盘上没了', () => {
      assert.equal(goneReply.path, gone);
    });

    test('带了基线、文件却不在：保存回「没了」', () => {
      assert.equal(saveGone.type, 'editorDiskGone');
    });

    test('没有静默在原路径重建', () => {
      assert.equal(createdByGoneSave, false);
    });

    test('答应重建之后才写下去', () => {
      assert.equal(recreated.file.text, '编辑器里的内容');
      assert.equal(recreatedOnDisk, '编辑器里的内容');
    });

    test('自己保存之后核对不误报', () => {
      assert.equal(selfCheckChanged, false);
    });
  });

  // 全书查找替换的主路径：查找 → 预览 → 替换（经网关、带预览时的 hash、先存一版历史）→ 历史里找得回替换前那一版。
  // 放在这一节最后：要建 .novelwarden/（小说工程才存历史版本），别影响前面那几节。
  describe('全书查找替换：查找 → 预览 → 替换 → 历史里找得回', () => {
    const target = 'chapters/003-全书.md';
    const original = '# 全书\n\n林晚推开门。林晚没有说话。\n';
    let found;
    let preview;
    let done;
    let stateAfter;
    let disk;
    let versions;
    let old;

    before(async () => {
      fs.mkdirSync(path.join(work, '.novelwarden'), { recursive: true });
      // 经编辑器存下这一章（网关新建、pushState 让章节列表的缓存失效），与作者在编辑器里新建一章同一条路。
      edit.drain();
      edit.send({ type: 'saveFile', path: target, text: original });
      await edit.waitFor((m) => m.type === 'editorSaved' && m.file.path === target, '新建 editorSaved');
      await edit.waitFor((m) => m.type === 'state', '新建之后的 state');

      edit.send({ type: 'bookFind', requestId: 'e2e-bf-1', query: { query: '林晚', scopes: ['chapter'] } });
      found = await edit.waitFor((m) => m.type === 'bookFindResult' && m.requestId === 'e2e-bf-1', '查找 bookFindResult');

      edit.send({ type: 'bookFind', requestId: 'e2e-bf-2', query: { query: '林晚', scopes: ['chapter'], replacement: '林婉' } });
      preview = await edit.waitFor((m) => m.type === 'bookFindResult' && m.requestId === 'e2e-bf-2', '预览 bookFindResult');

      const file = preview.result.files.find((f) => f.path === target);
      edit.drain();
      edit.send({
        type: 'bookReplace',
        requestId: 'e2e-br-1',
        request: {
          query: '林晚',
          replacement: '林婉',
          scopes: ['chapter'],
          dirty: [],
          // 只勾第一处。
          files: [{ path: file.path, hash: file.hash, hits: [{ start: file.hits[0].start, end: file.hits[0].end }] }],
        },
      });
      done = await edit.waitFor((m) => m.type === 'bookReplaceDone' && m.requestId === 'e2e-br-1', 'bookReplaceDone');
      stateAfter = await edit.waitFor((m) => m.type === 'state', '替换之后的 state');
      disk = fs.readFileSync(path.join(work, target), 'utf8');

      edit.send({ type: 'listVersions', path: target });
      versions = await edit.waitFor((m) => m.type === 'versions' && m.path === target, 'versions');
      edit.send({ type: 'readVersion', path: target, id: versions.entries[0]?.id ?? '', requestId: 'e2e-rv-1' });
      old = await edit.waitFor((m) => m.type === 'versionText' && m.requestId === 'e2e-rv-1', 'versionText');
    });

    test('查找：按文件列出、带称呼与每一处的上下文', () => {
      const file = found.result.files.find((f) => f.path === target);
      assert.ok(file, JSON.stringify(found.result.files.map((f) => f.path)));
      assert.equal(file.label, '第 3 章 全书');
      assert.equal(file.count, 2);
      assert.deepEqual([file.hits[0].line, file.hits[0].text, file.hits[0].after], [3, '林晚', '推开门。林晚没有说话。']);
    });

    test('预览：每一处带换成什么', () => {
      const file = preview.result.files.find((f) => f.path === target);
      assert.deepEqual(file.hits.map((h) => h.replacement), ['林婉', '林婉']);
    });

    test('替换：只换勾着的那一处，汇总说清几个文件几处', () => {
      assert.equal(done.summary.files, 1);
      assert.equal(done.summary.hits, 1);
      assert.equal(disk, '# 全书\n\n林婉推开门。林晚没有说话。\n');
    });

    test('替换之后推 state（编辑器据此核对已开的标签）', () => {
      assert.equal(stateAfter.type, 'state');
    });

    test('历史里找得回替换前那一版', () => {
      assert.ok(versions.entries.length > 0, JSON.stringify(versions));
      assert.equal(old.text, original);
    });
  });
});

// ---------------------------------------------------------------------------

// 空窗口必须放在前面两个服务的用例都跑完之后：startServer 的 initHost 是单例。
// 不传 root，并用独立的 windowDir，避免捡到前面两节写进 window.json 的 lastOpen。
describe('空窗口', () => {
  let empty;
  let firstWorkspaces;
  let sawInitBeforeOpen;
  let hostListing;
  let opened;
  let openedInit;
  let addToast;
  let afterAdd;
  let closed;
  let extraDir;

  before(async () => {
    const emptyWin = makeTempDir('nf-e2e-empty-');
    extraDir = makeTempDir('nf-e2e-extra-');
    await startServer({ port: EMPTY_PORT, windowDir: emptyWin });
    empty = connect(EMPTY_PORT);
    await empty.ready;

    firstWorkspaces = await empty.waitFor((m) => m.type === 'workspaces', 'empty workspaces');
    await empty.waitFor((m) => m.type === 'settings', 'empty settings');
    sawInitBeforeOpen = empty.has((m) => m.type === 'init');

    empty.send({ type: 'listHostDir', path: os.homedir() });
    hostListing = await empty.waitFor((m) => m.type === 'hostDir', 'hostDir');

    empty.drain();
    empty.send({ type: 'openFolder', path: root });
    opened = await empty.waitFor((m) => m.type === 'workspaces' && m.currentId, 'opened workspaces');
    openedInit = await empty.waitFor((m) => m.type === 'init' || m.type === 'state', 'init after open');

    empty.drain();
    empty.send({ type: 'openFolder', path: extraDir, mode: 'add' });
    addToast = await empty.waitFor((m) => m.type === 'toast' && m.level === 'error', 'add toast');
    empty.send({ type: 'ready' });
    afterAdd = await empty.waitFor((m) => m.type === 'workspaces', 'workspaces after add');

    empty.drain();
    empty.send({ type: 'closeFolder' });
    closed = await empty.waitFor(
      (m) => m.type === 'workspaces' && m.currentId === null,
      'closed workspaces'
    );
  });

  after(() => {
    empty?.ws.close();
  });

  test('ready 后 currentId 为空', () => {
    assert.equal(firstWorkspaces.currentId, null);
    assert.deepEqual(firstWorkspaces.items, []);
    assert.ok(Array.isArray(firstWorkspaces.recents));
  });

  test('绑定前没有假 init', () => {
    assert.equal(sawInitBeforeOpen, false);
  });

  test('listHostDir 回一层目录、条目没有正文', () => {
    assert.ok(Array.isArray(hostListing.entries));
    assert.ok(hostListing.entries.every((e) => !('text' in e) && !('content' in e)));
  });

  test('openFolder 后 currentId 非空且有 init', () => {
    assert.ok(opened.currentId);
    assert.equal(opened.items.length, 1);
    assert.ok(openedInit.type === 'init' || openedInit.type === 'state', openedInit.type);
  });

  test('mode add 不换成第二份工作区', () => {
    assert.ok(addToast.message.includes('一个工程'), addToast.message);
    assert.equal(afterAdd.items.length, 1);
    assert.equal(afterAdd.currentId, opened.currentId);
  });

  test('closeFolder 后 currentId 为空', () => {
    assert.equal(closed.currentId, null);
    assert.equal(closed.items.length, 0);
  });
});

// ---------------------------------------------------------------------------

// 排在最后：startServer 的 initHost 是单例。
describe('多窗口：每个窗口各开一个工程', () => {
  const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });
  let other;
  let winA;
  let winB;
  let wsA;
  let wsB;
  let redirect;
  let mcpOther;
  let mcpMissing;
  let toastOnlyB;
  let libDir;
  let mcpBooks;
  let mcpByName;

  before(async () => {
    const multiWin = makeTempDir('nf-e2e-multi-');
    other = makeTempDir('nf-e2e-other-');
    // 书库目录：两本已初始化的书，MCP 一条连接按书名就能访问，不必在网页里打开。
    libDir = makeTempDir('nf-e2e-lib-');
    for (const name of ['lib-one', 'lib-two']) {
      fs.mkdirSync(path.join(libDir, name, '.novelwarden'), { recursive: true });
      fs.writeFileSync(path.join(libDir, name, '.novelwarden', 'project.json'), JSON.stringify({ name }));
    }
    await startServer({ root, port: MULTI_PORT, windowDir: multiWin, libraryDirs: [libDir] });

    redirect = await fetch(`http://127.0.0.1:${MULTI_PORT}/`, { redirect: 'manual' });

    winA = connect(MULTI_PORT);
    await winA.ready;
    wsA = await winA.waitFor((m) => m.type === 'workspaces' && m.currentId, 'A workspaces');
    winB = connect(MULTI_PORT, other);
    await winB.ready;
    wsB = await winB.waitFor((m) => m.type === 'workspaces' && m.currentId, 'B workspaces');

    // B 里出的错只回 B
    winA.drain();
    winB.send({ type: 'createFile', relPath: '' });
    await winB.waitFor((m) => m.type === 'toast' && m.level === 'error', 'B toast');
    toastOnlyB = !winA.has((m) => m.type === 'toast');

    const mcpAt = async (query, name = 'catalog', args = {}) => {
      const res = await fetch(`http://127.0.0.1:${MULTI_PORT}/mcp${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(rpc(1, 'tools/call', { name, arguments: args })),
      });
      return (await res.json()).result;
    };
    mcpOther = await mcpAt(`?project=${encodeURIComponent(other)}`);
    mcpMissing = await mcpAt(`?project=${encodeURIComponent(path.join(other, 'nope'))}`);
    mcpBooks = await mcpAt('', 'books');
    mcpByName = await mcpAt('', 'catalog', { project: 'lib-two' });
  });

  after(() => {
    winA?.ws.close();
    winB?.ws.close();
  });

  test('不带工程的首页跳到最近操作的那个工程', () => {
    assert.equal(redirect.status, 302);
    // 只写路径：反代后面 req.url 是 http，写全了会把 https 的页面跳回 http（Android 壳当外链开浏览器）
    const location = redirect.headers.get('location');
    assert.match(location, /^\/\?/);
    assert.ok(new URL(location, 'http://x').searchParams.get('project'));
  });

  test('两个窗口各是各的工程', () => {
    assert.ok(wsA.currentId);
    assert.ok(wsB.currentId);
    assert.notEqual(wsA.currentId, wsB.currentId);
    assert.equal(wsB.items[0].name, path.basename(other));
  });

  test('一个窗口的提示不出现在另一个窗口', () => {
    assert.ok(toastOnlyB);
  });

  test('MCP 带 ?project= 落到那个工程', () => {
    assert.equal(mcpOther.isError, false, mcpOther.content[0].text);
  });

  test('MCP 指向没开着的工程：说出是哪个', () => {
    assert.equal(mcpMissing.isError, true);
    assert.ok(mcpMissing.content[0].text.includes('没有打开这个小说工程'), mcpMissing.content[0].text);
  });

  test('MCP 一条连接访问书库里的全部书：books 列得出，按书名直接读写', () => {
    const listed = mcpBooks.content[0].text;
    assert.equal(mcpBooks.isError, false, listed);
    assert.match(listed, /- lib-one · /);
    assert.match(listed, /- lib-two · /);
    assert.equal(mcpByName.isError, false, mcpByName.content[0].text);
  });
});

// ---------------------------------------------------------------------------

// 排在最后：startServer 的 initHost 是单例。仍绑 127.0.0.1——配了令牌就鉴权，与绑在哪无关。
describe('令牌鉴权', () => {
  const TOKEN = 'e2e-token-0123456789abcdef';
  const authBase = `http://127.0.0.1:${AUTH_PORT}`;
  const login = (token, next = '/') =>
    fetch(`${authBase}/login`, {
      method: 'POST',
      body: new URLSearchParams({ token, next }),
      redirect: 'manual',
    });
  const listTools = (headers = {}) =>
    fetch(`${authBase}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

  let cookie;
  let win;

  before(async () => {
    const authWin = makeTempDir('nf-e2e-auth-');
    await startServer({ root, port: AUTH_PORT, windowDir: authWin, token: TOKEN });
    const ok = await login(TOKEN, '/?from=login');
    cookie = ok.headers.get('set-cookie')?.split(';')[0];
  });

  after(() => {
    win?.ws.close();
  });

  test('没登录：首页回 401 登录页，交完跳回原地址', async () => {
    const res = await fetch(`${authBase}/?project=x`, { redirect: 'manual' });
    assert.equal(res.status, 401);
    const html = await res.text();
    assert.ok(html.includes('action="/login"'));
    assert.ok(html.includes('value="/?project=x"'));
  });

  test('静态资源与 favicon 不设防', async () => {
    assert.equal((await fetch(`${authBase}/media/view.js`)).status, 200);
    assert.equal((await fetch(`${authBase}/favicon.ico`)).status, 200);
  });

  test('令牌错了：401，不种 cookie', async () => {
    const res = await login('wrong-token');
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('set-cookie'), null);
    assert.ok((await res.text()).includes('令牌不对'));
  });

  test('令牌对了：303 跳回 next，cookie 是 HttpOnly + SameSite=Lax', async () => {
    const res = await login(TOKEN, '/?from=login');
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/?from=login');
    const set = res.headers.get('set-cookie');
    assert.ok(set.includes('HttpOnly') && set.includes('SameSite=Lax'), set);
    assert.ok(!set.includes(TOKEN), 'cookie 里不该有令牌原文');
  });

  test('next 指向外站时跳回首页', async () => {
    const res = await login(TOKEN, '//evil.com/');
    assert.equal(res.headers.get('location'), '/');
  });

  test('带 cookie：首页照常（跳到最近的工程）', async () => {
    const res = await fetch(`${authBase}/`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(res.status, 302);
    const page = await fetch(new URL(res.headers.get('location'), authBase), { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes('/media/view.js'));
  });

  test('WS 不带 cookie：握手前就回 401', async () => {
    assert.equal((await fetch(`${authBase}/ws`)).status, 401);
  });

  test('WS 带 cookie：连得上、收得到 init', async () => {
    win = connect(AUTH_PORT, undefined, { cookie });
    await win.ready;
    await win.waitFor((m) => m.type === 'init', 'init');
  });

  test('MCP 不带令牌 401，带 Bearer 列得出工具', async () => {
    const denied = await listTools();
    assert.equal(denied.status, 401);
    assert.ok(denied.headers.get('www-authenticate')?.startsWith('Bearer'));
    const ok = await listTools({ authorization: `Bearer ${TOKEN}` });
    assert.equal(ok.status, 200);
    assert.ok((await ok.json()).result.tools.length > 0);
  });
});

// ---------------------------------------------------------------------------

describe('WS ?deferReady=1：首屏只推一次全量（第 3 项）', () => {
  const deferBase = `http://127.0.0.1:${DEFER_PORT}`;
  let deferWin;
  let deferRoot;

  before(async () => {
    // 用一份独立的临时工程，不借用前面各用例一直在改的 sample-novel——
    // 那边还挂着别的测试触发的 fs.watch 事件，混进这个 300ms 的静默窗口里就会误判。
    // 连 .novelwarden/project.json（isInitialized 认的就是它）都提前写好，避免
    // 「这工程还没初始化过」在打开时触发一次自动建档的写盘，混进下面的静默窗口断言里。
    deferRoot = makeTempDir('nf-e2e-defer-root-');
    fs.mkdirSync(path.join(deferRoot, 'chapters'), { recursive: true });
    fs.mkdirSync(path.join(deferRoot, '.novelwarden'), { recursive: true });
    fs.writeFileSync(path.join(deferRoot, 'chapters', '001-开篇.md'), '# 开篇\n\n故事开始了。\n', 'utf8');
    fs.writeFileSync(
      path.join(deferRoot, '.novelwarden', 'project.json'),
      JSON.stringify({ version: 1, title: 'defer-test', author: '', chapters: [] }, null, 2),
      'utf8'
    );
    const deferWindowDir = makeTempDir('nf-e2e-defer-');
    await startServer({ root: deferRoot, port: DEFER_PORT, windowDir: deferWindowDir });
  });

  after(() => {
    deferWin?.ws.close();
  });

  test('带 deferReady=1：连上之后不主动推，等客户端发 ready 才推一次 init', async () => {
    deferWin = connect(DEFER_PORT, deferRoot, undefined, { deferReady: '1' });
    await deferWin.ready;
    // 给它一点时间：故意不发 ready，确认后端没有主动推 init（resendFullState 的全量状态）。
    // 这里只认 init，不认 state——托管 ACP agent 在这个工程第一次打开时会异步扫一遍
    // 本机装了哪些 harness，扫完会跑一次独立的 pushState()，那是另一件事，不该被这里
    // 的断言误伤。
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!deferWin.has((m) => m.type === 'init'), '不该主动推');

    deferWin.send({ type: 'ready' });
    await deferWin.waitFor((m) => m.type === 'init', 'init after ready');

    // 再等一下：确认没有被重复推第二遍 init（这正是要去掉的那个双推）。
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!deferWin.has((m) => m.type === 'init'), '只该推这一次');
  });

  test('不带 deferReady：裸连接维持老行为，连上就主动推一轮全量', async () => {
    const bare = connect(DEFER_PORT, deferRoot);
    await bare.ready;
    await bare.waitFor((m) => m.type === 'init', 'init without ready');
    bare.ws.close();
  });

  // 2026-12-23：Bun 光开 perMessageDeflate 只是协商，`send` 不说压就不压，握手头看不出来——只能量线上字节。
  test('大消息在线上是压过的', async () => {
    let wire = 0;
    const relay = net.createServer((client) => {
      const upstream = net.connect(DEFER_PORT, '127.0.0.1');
      client.pipe(upstream);
      upstream.on('data', (d) => {
        wire += d.length;
        client.write(d);
      });
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      client.on('close', () => upstream.destroy());
    });
    await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(path.join(deferRoot, '长文.txt'), '雨下了三天，他背着藤箱进了青崖镇。\n'.repeat(3000), 'utf8');
    const win = connect(relay.address().port, deferRoot);
    try {
      await win.ready;
      await win.waitFor((m) => m.type === 'init', 'init');
      win.send({ type: 'openEditor', path: '长文.txt' });
      const { file } = await win.waitFor((m) => m.type === 'editorOpen', 'editorOpen');
      const plain = Buffer.byteLength(file.text, 'utf8');
      assert.ok(plain > 100_000, String(plain));
      assert.ok(wire < plain / 2, `正文 ${plain} 字节，线上走了 ${wire} 字节`);
    } finally {
      win.ws.close();
      relay.close();
    }
  });

  test('HTTP 侧照常可用（没动 fetch 路由）', async () => {
    assert.equal((await fetch(`${deferBase}/media/view.js`)).status, 200);
  });
});

