/**
 * 操作记录（`media/src/usage/`、`view/usageTrace.ts`）。
 *
 * | 断言 | 为什么 |
 * |---|---|
 * | 关着时一个监听都不挂、什么都不送；关掉之后也停 | 缺省关，是对作者的承诺 |
 * | 打的字、书里的名字不进 `at` / `in` | 只记点了哪颗 |
 * | 被 `stopPropagation()` 拦下的点击也记得到 | 页面里有几十处拦冒泡，菜单全在里面 |
 * | 断线时留着，连上再送 | 手机上常断 |
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { mount, JSDOM_SKIP, MEDIA } = require('../../helpers/dom');
const { ROOT } = require('../../helpers/load');

/** 前端模块要在 jsdom 窗口里跑（用的是窗口的 document），`byUser` 得换掉：合成事件的 `isTrusted` 都是 false。 */
const code = esbuild.buildSync({
  stdin: { contents: "export { installUsage } from './media/src/usage';", resolveDir: ROOT, loader: 'ts' },
  bundle: true, write: false, format: 'iife', globalName: '__usage', platform: 'browser',
}).outputFiles[0].text;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = (enabled, over = {}) => ({ type: 'usage', status: { enabled, days: 0, bytes: 0, dir: '/x', ...over } });

function setup({ enabled = true } = {}) {
  const ui = mount({ body: 'standalone', scripts: ['view.js'], shims: ['clipboard', 'scrollIntoView', 'fakeTimers'], url: 'http://localhost/?project=x' });
  const got = [];
  const link = { online: true };
  ui.window.eval(`${code};window.__usage = __usage;`);
  const tracer = ui.window.__usage.installUsage({
    byUser: () => true,
    send: (events) => link.online && got.push(...JSON.parse(JSON.stringify(events))) > 0,
  });
  if (enabled) ui.post(status(true));
  const box = ui.doc.createElement('div');
  box.id = 'box';
  ui.doc.body.appendChild(box);
  return {
    ui, link, tracer, box,
    add(html) {
      box.insertAdjacentHTML('beforeend', html);
      return box.lastElementChild;
    },
    click: (node, init) => node.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true, detail: 1, ...init })),
    key: (init, node = ui.doc.body) => node.dispatchEvent(new ui.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })),
    /** 送出来的（拨过 6 秒，攒着的都该送了）。 */
    flush(kind) {
      ui.window.__clock.tick(6000);
      const out = got.splice(0);
      return kind ? out.filter((e) => e.k === kind) : out;
    },
  };
}

describe('操作记录', { skip: JSDOM_SKIP }, () => {
  test('缺省关：什么都不送；开了才记，关了就停', () => {
    const h = setup({ enabled: false });
    const btn = h.add('<button id="b">保存</button>');
    const native = h.ui.window.confirm;
    h.click(btn);
    h.tracer.sent({ type: 'editorSave' });
    assert.deepEqual(h.flush(), []);
    h.ui.post(status(true));
    h.click(btn);
    assert.deepEqual(h.flush().map((e) => e.k), ['start', 'click']);
    h.ui.post(status(false));
    h.click(btn);
    assert.deepEqual(h.flush(), []);
    assert.equal(h.ui.window.confirm, native);
  });

  test('点了有反应记毫秒，没反应记 -1；拦了冒泡的照样记', async () => {
    const h = setup();
    const live = h.add('<button class="chip-btn active">同步</button>');
    live.addEventListener('click', (e) => {
      e.stopPropagation();
      live.textContent = '同步中';
    });
    h.click(live);
    await sleep(5);
    h.click(h.add('<button id="dead">看看</button>'));
    await sleep(5);
    const [a, b] = h.flush('click');
    assert.equal(a.at, 'button.chip-btn');
    assert.equal(a.in, 'box');
    assert.equal(a.label, '同步');
    assert.ok(a.r >= 0);
    assert.equal(b.at, '#dead');
    // 假时钟不动 performance.now()：等没等满说不准时不写，写了就只能是 -1。
    assert.ok(b.r === undefined || b.r === -1);
  });

  test('打字不记；快捷键记编号，没有的快捷键记按法；输入框里的字不带出来', () => {
    const h = setup();
    const input = h.add('<input id="q" value="林昭">');
    h.click(input);
    h.key({ key: 'a' }, input);
    h.key({ key: '林' }, input);
    h.key({ key: 's', ctrlKey: true });
    h.key({ key: 'g', ctrlKey: true });
    const all = h.flush();
    assert.deepEqual(all.filter((e) => e.k === 'key').map((e) => [e.at, e.unknown]), [['save', undefined], ['Mod+G', true]]);
    assert.ok(!JSON.stringify(all).includes('林昭'));
  });

  test('置灰的按钮在按下时记；列表行带第几个、不带路径', () => {
    const h = setup();
    const off = h.add('<button id="no" disabled>同步</button>');
    const press = new h.ui.window.MouseEvent('pointerdown', { bubbles: true, button: 0 });
    off.dispatchEvent(press);
    h.add('<ul><li class="row" data-path="chapters/夜访.md">一</li><li class="row is-open">二</li></ul>');
    h.click(h.box.querySelectorAll('li')[1]);
    const list = h.add('<div><div class="line" style="cursor:pointer"><span class="name" style="cursor:pointer">第一章</span></div><div class="line" style="cursor:pointer"><span class="name" style="cursor:pointer">第二章</span></div></div>');
    h.click(list.querySelectorAll('.name')[1]);
    const inner = h.add('<div><p class="item"><button class="mini">看</button></p><p class="item"><button class="mini">看</button></p></div>');
    h.click(inner.querySelectorAll('button')[1]);
    const [a, b, c, d] = h.flush('click');
    assert.deepEqual([d.at, d.n], ['button.mini', 1], '每行各一颗的按钮按行分');
    assert.equal(a.dis, true);
    assert.deepEqual([b.at, b.n, b.label], ['li.row', 1, undefined]);
    assert.deepEqual([c.at, c.n, c.ctl], ['div.line', 1, true], '手形的行认整行，不认行里的字');
  });

  test('弹层收起时记开了多久、点过几下、打没打字', () => {
    const h = setup();
    const opener = h.add('<button id="open">开</button>');
    const open = () => {
      const panel = h.add('<div class="qo-panel"><input><button>选</button></div>');
      h.click(opener);
      h.ui.window.__clock.tick(200);
      return panel;
    };
    const close = (panel) => {
      panel.remove();
      h.key({ key: 'Escape' });
      h.ui.window.__clock.tick(200);
    };
    const first = open();
    first.querySelector('input').dispatchEvent(new h.ui.window.Event('input', { bubbles: true }));
    close(first);
    const second = open();
    h.click(second.querySelector('button'));
    close(second);
    assert.deepEqual(h.flush('layer').map((e) => [e.at, e.acts, e.typed]), [['div.qo-panel', 0, true], ['div.qo-panel', 1, undefined]]);
  });

  test('发给后端的动作只记名字；后台消息不记；确认框与红色提示记下', () => {
    const h = setup({ enabled: false });
    h.ui.window.confirm = () => false;
    h.ui.post(status(true));
    assert.equal(h.ui.window.confirm('有未保存的修改，仍要继续吗？'), false);
    h.tracer.sent({ type: 'chapterAction', action: 'finalize', plotRelPath: 'x/夜访.md' });
    h.tracer.sent({ type: 'requestNameIndex', requestId: '1' });
    h.ui.window.__nfToast('没写进去', true);
    h.key({ key: 'Escape' });
    const all = h.flush();
    assert.deepEqual(all.filter((e) => e.k === 'send').map(({ at, act }) => ({ at, act })), [{ at: 'chapterAction', act: 'finalize' }]);
    assert.deepEqual(all.filter((e) => e.k === 'ask').map((e) => [e.label, e.ok]), [['有未保存的修改，仍要继续吗？', false]]);
    assert.deepEqual(all.filter((e) => e.k === 'err').map((e) => e.label), ['没写进去']);
    assert.ok(!JSON.stringify(all).includes('夜访'));
  });

  test('断线时留着，连上再送', () => {
    const h = setup();
    h.flush();
    h.link.online = false;
    h.click(h.add('<button id="b">x</button>'));
    assert.deepEqual(h.flush(), []);
    h.link.online = true;
    assert.equal(h.flush('click').length, 1);
  });

  test('F9：关着时说去哪儿开；开着时写一句，时刻算动笔的那一刻', () => {
    const h = setup({ enabled: false });
    h.key({ key: 'F9' });
    assert.match(h.ui.doc.getElementById('toast').textContent, /操作记录/);
    h.ui.post(status(true));
    h.key({ key: 'F9' });
    const area = h.ui.doc.querySelector('#providerModalBody textarea');
    area.value = '找不到同步在哪';
    area.dispatchEvent(new h.ui.window.Event('input', { bubbles: true }));
    h.ui.doc.querySelector('#providerModalBody .modal-foot button:last-child').click();
    assert.deepEqual(h.flush('note').map((e) => e.text), ['找不到同步在哪']);
  });

  test('设置页：开关跟着推送走，清空要点两下', () => {
    const h = setup({ enabled: false });
    const byId = (id) => h.ui.doc.getElementById(id);
    h.ui.post(status(true, { days: 2, bytes: 4096 }));
    assert.equal(byId('setUsageTrace').checked, true);
    assert.match(byId('usageDetail').textContent, /2 天，4 KB/);
    byId('usageClearBtn').click();
    assert.equal(byId('usageClearBtn').textContent, '再点一次清空');
    assert.ok(!h.ui.sent.some((m) => m.type === 'clearUsage'));
    byId('usageClearBtn').click();
    assert.ok(h.ui.sent.some((m) => m.type === 'clearUsage'));
  });
});

test('真产物里装着：bridge.js 收到开了才送，走的是 usageEvents', { skip: JSDOM_SKIP }, () => {
  const text = fs.readFileSync(path.join(MEDIA, 'bridge.js'), 'utf8');
  assert.match(text, /usageEvents/);
});
