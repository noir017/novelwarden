/**
 * `pushState()`/`pushProject()`/`pushPipeline()` 的内容签名去重（第 4 项流量优化）：
 * 保存一次、`fs.watch` 的 250ms 去抖又补一次，常常是同一份内容重复下行；但新窗口接入、
 * 切到某一页、作者主动切章这些场景绝不能被“签名没变”误吞。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 什么都没变的 pushState：project/pipeline 都不重推 | 这正是要去掉的那份重复下行 |
 * | 内容真的变了：照样推 | 去重不能变成“再也不推” |
 * | switchTab/visibleTabs 曝光一页：哪怕签名没变也强制推 | 这一页对这个窗口是第一次看到 |
 * | `ready`（新/重连窗口）：哪怕签名与上次推给别的窗口的相同，也强制推 | 新窗口手上什么都没有，不能被别人已经见过的签名吞掉 |
 * | `requestPipeline`/`selectPlot`：作者主动点的，哪怕签名没变也强制推 | 用户主动操作不能被静默吃掉 |
 */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');
const { makeTempProject } = require('../../helpers/tmpProject');
const { makeFakeHost } = require('../../helpers/fakeHost');
const { makeSettings } = require('../../helpers/fakeProvider');
const { cleanup } = require('../../helpers/teardown');

let bundle;
let t;
let controller;
let posted = [];

const count = (type) => posted.filter((m) => m.type === type).length;

before(async () => {
  bundle = loadBundle({
    host: './src/core/host.ts',
    project: './src/core/model/project.ts',
    controller: './src/core/controller/index.ts',
    chat: './src/core/controller/chat.ts',
    db: './src/core/runtime/db.ts',
  });
  const settings = makeSettings({ contextWindow: 100000 });
  bundle.host.initHost(makeFakeHost({ name: 'standalone', settings: () => settings }).host);
  t = await makeTempProject(bundle.project, { prefix: 'push-dedup', title: '青云剑录' });
  t.write('chapters/001-雨夜.md', '# 雨夜\n\n他推开门。\n');
  t.write('chapters/002-长安.md', '# 长安\n\n抵京。\n');
  // 文件是建好工程之后才写的：章节列表的缓存要失效一次（真实环境里由文件监听触发的
  // pushState 做），否则第一次 ready 读到的是工程刚建好时的空列表，后面随便一次
  // pushState 都会显得「内容变了」。
  t.project.invalidate();
  controller = new bundle.controller.ChatController(t.project);
  controller.attach({ kind: 'sidebar', post: (m) => posted.push(m), reveal() {} });
  await controller.handle({ type: 'ready' });
});

after(() => {
  controller?.dispose();
  if (t) cleanup(t.dir, bundle?.db);
});

describe('pushState：不传 opts 时原样推；{ dedupe: true } 才按签名去重', () => {
  before(async () => {
    // 先把工程页曝光一遍（switchTab 强制推），建立起一份「当前」签名。
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'project' });
    assert.equal(count('project'), 1, '曝光工程页应强制推一次');
  });

  test('不传 dedupe（默认，全书替换/段落格式等主动动作走这条）：哪怕内容没变，state 与 project 都照常推', async () => {
    posted = [];
    await controller.pushState();
    assert.equal(count('state'), 1, 'state 是完成信号，默认不去重');
    assert.equal(count('project'), 1, 'project 同理：默认不去重，不能被巧合的签名吞掉');
  });

  test('{ dedupe: true }（模拟保存 + fs.watch 的自动刷新）：磁盘什么都没变，project 与 state 都不重推', async () => {
    posted = [];
    await controller.pushState({ dedupe: true });
    assert.equal(count('project'), 0);
    assert.equal(count('state'), 0);
  });

  test('连续两次 { dedupe: true } 且无变化：第二次同样不重发（不是只省了一次）', async () => {
    posted = [];
    await controller.pushState({ dedupe: true });
    await controller.pushState({ dedupe: true });
    assert.equal(count('project'), 0);
    assert.equal(count('state'), 0);
  });

  test('磁盘真的变了：{ dedupe: true } 下 project 与 state 都重新推一份', async () => {
    t.write('chapters/003-出城.md', '# 出城\n\n出了城门。\n');
    posted = [];
    await controller.pushState({ dedupe: true });
    assert.equal(count('project'), 1);
    assert.equal(count('state'), 1);
  });

  test('变了之后再跑一次没变的 { dedupe: true }：又恢复到不重推', async () => {
    posted = [];
    await controller.pushState({ dedupe: true });
    assert.equal(count('project'), 0);
    assert.equal(count('state'), 0);
  });
});

describe('switchTab/visibleTabs 曝光页签：强制旁路，不管签名', () => {
  test('switchTab 到已经看过、内容没变的工程页：照样强制推一次', async () => {
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'chat' });
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'project' });
    assert.equal(count('project'), 1, 'switchTab 强制旁路，不因为签名没变就跳过');
  });

  test('visibleTabs 新曝光工程页：哪怕签名没变也强制推', async () => {
    await controller.handle({ type: 'switchTab', tab: 'chat' });
    posted = [];
    await controller.handle({ type: 'visibleTabs', tabs: ['chat', 'project'] });
    assert.equal(count('project'), 1);
    await controller.handle({ type: 'visibleTabs', tabs: [] });
  });
});

describe('ready（新/重连窗口）：resendFullState 强制旁路，不被已推过的签名吞掉', () => {
  test('工程页签名已经「没变」过一轮；但 ready 必须强制推一份，不能被旧签名吞掉', async () => {
    // 先让工程页成为当前可见页签，并确认它已经被推过一次（签名立好）。
    posted = [];
    await controller.handle({ type: 'switchTab', tab: 'project' });
    assert.equal(count('project'), 1, '先手动确认一次已经推过');

    // 这正是多窗口场景的核心风险：另一个窗口早已见过这份签名，但新/重连的这个窗口
    // 手上什么都没有——不能因为「内容没变」就被签名去重吞掉，一分都不推。
    posted = [];
    await controller.handle({ type: 'ready' });
    assert.equal(count('project'), 1, 'resendFullState 必须强制推 project，不能被旧签名吞掉');
    assert.ok(posted.some((m) => m.type === 'init'), 'ready 走 init 这条路，不是 state');
  });
});

describe('pushPipeline：按签名去重，主动切换强制旁路', () => {
  test('pushPipeline() 默认按签名去重：内容没变，连续调用不重推', async () => {
    // 先强制推一份立好确定的签名——不依赖「这是第一次调用」，跑到这里之前别的用例
    // 早就通过 pushState() 的自动调用把签名立好了。
    await bundle.chat.pushPipeline(controller, { force: true });
    posted = [];
    await bundle.chat.pushPipeline(controller);
    assert.equal(count('pipeline'), 0, '内容没变，应被去重');
    await bundle.chat.pushPipeline(controller);
    assert.equal(count('pipeline'), 0, '再调用一次同样不重推');
  });

  test('requestPipeline（作者主动刷新/切章）：哪怕签名没变也强制推', async () => {
    posted = [];
    await controller.handle({ type: 'requestPipeline' });
    assert.equal(count('pipeline'), 1, '用户主动请求不能被签名去重吞掉');
    posted = [];
    await controller.handle({ type: 'requestPipeline' });
    assert.equal(count('pipeline'), 1, '再请求一次，照样不能被吞');
  });

  test('selectPlot 切到另一章再切回来：每次都强制推，不被签名吞', async () => {
    posted = [];
    await controller.handle({ type: 'selectPlot', plotRelPath: '.novelwarden/summaries/002-长安.md' });
    assert.equal(count('pipeline'), 1);
    posted = [];
    await controller.handle({ type: 'selectPlot', plotRelPath: '.novelwarden/summaries/001-雨夜.md' });
    assert.equal(count('pipeline'), 1);
  });
});
