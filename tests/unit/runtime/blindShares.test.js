/**
 * 匿名取稿的登记表（`src/core/runtime/blindShares.ts`）：分享、取稿、失效与误用。
 * 接进两种传输之后的样子在 `tests/unit/mcp/blindRead.test.js`。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | 分享 | 引用随机、缺省 2 小时、最长 24 小时、空正文与坏时长拒绝、总数有上限 |
 * | 取稿 | 只有行号和正文；CRLF、末尾换行、空行的行号；快照不跟着后来的分享变 |
 * | 分页 | 400 行 / 20000 字符取先到的；写明剩哪几行、用哪个 offset；负数倒数；越界与非整数报错 |
 * | 失效 | 不存在、过期、已撤销逐字同一句；撤销只认自己的 owner |
 * | 误用 | 别的工具、targets、混读、其他参数里的引用都拒绝；普通调用（含恰好以 blind: 开头的正文、书名）放行 |
 * | 长输入 | 脱敏与认引用的耗时不随输入平方增长；嵌套很深的参数不爆栈 |
 * | 日志 | 引用与正文都不进日志 |
 */
const { describe, test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { loadBundle } = require('../../helpers/load');

const { blind, logger, limits } = loadBundle({
  blind: './src/core/runtime/blindShares.ts',
  logger: './src/core/runtime/logger.ts',
  limits: './src/core/model/readLimits.ts',
});

const OWNER = 'draft-1';
const HOUR = 3600_000;
const share = (text, extra = {}) => blind.createShare({ text, owner: OWNER, ...extra });
const read = (target, extra = {}) => blind.blindRead('read', { target, ...extra });
const linesOf = (n) => Array.from({ length: n }, (_, i) => `句${i + 1}`).join('\n');

afterEach(() => {
  mock.timers.reset();
  for (const owner of [OWNER, 'draft-2']) blind.revokeSharesOf(owner);
});

describe('分享', () => {
  test('引用可直接当 target，两次分享互不相同，也看不出分享编号与 owner', () => {
    const a = share('雨停了。');
    const b = share('雨停了。');
    assert.match(a.ref, /^blind:nwb_[A-Za-z0-9_-]{22}$/);
    assert.notEqual(a.ref, b.ref);
    assert.notEqual(a.shareId, b.shareId);
    assert.ok(!a.ref.includes(a.shareId) && !a.ref.includes(OWNER));
  });

  test('缺省 2 小时，最长 24 小时', () => {
    mock.timers.enable({ apis: ['Date'], now: 0 });
    assert.equal(share('甲').expiresAt, new Date(2 * HOUR).toISOString());
    assert.equal(share('甲', { ttlMinutes: 30 }).expiresAt, new Date(HOUR / 2).toISOString());
    assert.equal(share('甲', { ttlMinutes: 99999 }).expiresAt, new Date(24 * HOUR).toISOString());
  });

  test('空正文、不是正数的时长：拒绝', () => {
    assert.match(share(' \n\n').error, /没有正文/);
    for (const ttlMinutes of [0, -5, NaN, Infinity]) {
      assert.match(share('甲', { ttlMinutes }).error, /大于 0/, String(ttlMinutes));
    }
  });

  test('总数有上限：满了拒绝新的、旧的照常能读；过期的让出位置', () => {
    mock.timers.enable({ apis: ['Date'], now: 0 });
    const first = share('最早的一份');
    let made = 1;
    let refused;
    while (made < 1000 && !(refused = share('甲')).error) made++;
    assert.ok(made < 1000, '没有上限');
    assert.match(refused.error, /上限/);
    assert.equal(read(first.ref).text, '1\t最早的一份');
    mock.timers.setTime(2 * HOUR);
    assert.ok(share('腾出来了').ref);
  });
});

describe('取稿', () => {
  test('只有行号和正文，行号按文件真实行号', () => {
    const { ref } = share('第一段。\r\n\r\n第二段。\r\n');
    assert.deepEqual(read(ref), { text: '1\t第一段。\n2\t\n3\t第二段。', isError: false });
  });

  test('引用的写法与别的对象名一样宽：大小写、全角冒号、空格，前缀拼重了也认', () => {
    const bare = share('甲').ref.slice('blind:'.length);
    for (const target of [`Blind：${bare}`, ` blind: ${bare} `, `blind:blind:${bare}`]) {
      assert.equal(read(target).text, '1\t甲', target);
    }
  });

  test('project 与认不出的参数忽略', () => {
    const { ref } = share('甲');
    assert.equal(read(ref, { project: '某本书', plain: true }).text, '1\t甲');
  });

  test('同一个 owner 再分享新版本，旧引用仍是旧内容', () => {
    const v1 = share('旧稿');
    const v2 = share('新稿');
    assert.equal(read(v1.ref).text, '1\t旧稿');
    assert.equal(read(v2.ref).text, '1\t新稿');
  });
});

describe('分页', () => {
  test('行数上限：停在 400 行，照着 offset 接得上、读得完', () => {
    const { ref } = share(linesOf(limits.READ_LINE_LIMIT + 5));
    const one = read(ref).text;
    assert.ok(one.endsWith('400\t句400\n（第 401–405 行未读，共 405 行。用 offset=401 接着读）'), one.slice(-80));
    assert.equal(read(ref, { offset: 401 }).text, [401, 402, 403, 404, 405].map((n) => `${n}\t句${n}`).join('\n'));
  });

  test('limit 只能往小里要', () => {
    const { ref } = share(linesOf(500));
    assert.equal(read(ref, { offset: 2, limit: 2 }).text, '2\t句2\n3\t句3\n（第 4–500 行未读，共 500 行。用 offset=4 接着读）');
    assert.equal(read(ref, { limit: 9999 }).text, read(ref).text);
  });

  test('字符上限：停在整行上；单独一行就超了也整行给', () => {
    const half = '字'.repeat(limits.READ_CHAR_LIMIT / 2);
    const long = '长'.repeat(limits.READ_CHAR_LIMIT + 1);
    const { ref } = share([half, half, long, '尾'].join('\n'));
    assert.equal(read(ref).text, `1\t${half}\n（第 2–4 行未读，共 4 行。用 offset=2 接着读）`);
    assert.equal(read(ref, { offset: 3 }).text, `3\t${long}\n（第 4–4 行未读，共 4 行。用 offset=4 接着读）`);
  });

  test('负数从末尾倒数，0 与倒过头落在第 1 行，数字字符串也认', () => {
    const { ref } = share(linesOf(3));
    assert.equal(read(ref, { offset: -1 }).text, '3\t句3');
    assert.equal(read(ref, { offset: -99 }).text, read(ref).text);
    assert.equal(read(ref, { offset: 0 }).text, read(ref).text);
    assert.equal(read(ref, { offset: '3' }).text, '3\t句3');
  });

  test('越界与非整数：报错，不当成从头读', () => {
    const { ref } = share(linesOf(3));
    assert.deepEqual(read(ref, { offset: 4 }), { text: '第 4 行超出了：共 3 行。', isError: true });
    assert.deepEqual(read(ref, { offset: 'abc' }), { text: 'offset 应该是整数。', isError: true });
    assert.deepEqual(read(ref, { limit: 1.5 }), { text: 'limit 应该是整数。', isError: true });
  });
});

describe('失效', () => {
  test('不存在、过期、已撤销逐字同一句', () => {
    mock.timers.enable({ apis: ['Date'], now: 0 });
    const missing = read('blind:nope');
    assert.equal(missing.isError, true);

    const revoked = share('甲');
    assert.equal(blind.revokeShare(OWNER, revoked.shareId), true);
    assert.deepEqual(read(revoked.ref), missing);

    const expired = share('甲', { ttlMinutes: 1 });
    mock.timers.setTime(60_000 - 1);
    assert.equal(read(expired.ref).isError, false);
    mock.timers.setTime(60_000);
    assert.deepEqual(read(expired.ref), missing);
    assert.equal(blind.revokeShare(OWNER, expired.shareId), false);
  });

  test('撤销只认自己的 owner；整批撤销只撤自己的', () => {
    const mine = [share('甲'), share('乙')];
    const other = blind.createShare({ text: '丙', owner: 'draft-2' });
    assert.equal(blind.revokeShare('draft-2', mine[0].shareId), false);
    assert.equal(read(mine[0].ref).isError, false);
    assert.equal(blind.revokeSharesOf(OWNER), 2);
    assert.equal(blind.revokeSharesOf(OWNER), 0);
    assert.ok(mine.every((s) => read(s.ref).isError));
    assert.equal(read(other.ref).text, '1\t丙');
  });
});

describe('误用', () => {
  test('别的工具、批量、混读、塞进其他参数：同一句拒绝，不给正文', () => {
    const { ref } = share('不该出现的正文');
    const calls = [
      ['edit', { target: ref, old: 'a', new: 'b' }],
      ['candidate', { action: 'diff', target: 'candidate:abc@2', from: ref }],
      ['brief', { chapter: ref }],
      ['search', { pattern: ref }],
      ['books', { target: ref }],
      ['read', { targets: [ref] }],
      ['read', { targets: ['chapter:1', ref] }],
      ['read', { targets: `["${ref}"]` }],
      ['read', { target: ref, targets: ['chapter:1'] }],
      ['read', { target: 'chapter:1', project: ref }],
    ];
    const replies = calls.map(([tool, args]) => blind.blindRead(tool, args));
    for (const [i, r] of replies.entries()) {
      assert.equal(r?.isError, true, JSON.stringify(calls[i]));
      assert.equal(r.text, replies[0].text);
      assert.ok(!r.text.includes('不该出现'));
    }
  });

  test('引用是不是真的，用错地方时的回答都一样', () => {
    const { ref } = share('甲');
    assert.deepEqual(blind.blindRead('edit', { target: ref }), blind.blindRead('edit', { target: 'blind:nope' }));
  });

  test('与匿名引用无关的调用放行，正文恰好以 blind: 开头也不误拒', () => {
    const calls = [
      ['read', { target: 'chapter:1' }],
      ['read', { target: 'lore:blind:x' }],
      ['read', {}],
      ['read', { target: 12, targets: null }],
      ['write', { target: 'chapter:1', content: 'blind: 他在黑板上写下这个词。' }],
      ['edit', { target: 'chapter:1', old: 'blind:', new: 'blind:x' }],
      ['read', { target: 'thread:Love is blind: 上' }],
      ['read', { target: './abcdefghijklmnopqrstuv' }],
      ['read', { target: 'chapter:1', project: 'Blind: A Novel' }],
    ];
    for (const [tool, args] of calls) {
      assert.equal(blind.blindRead(tool, args), undefined, JSON.stringify(args));
    }
  });
});

// 日志的 message 不截断，MCP 握手报的客户端名会写进去：正则一旦回溯，一个请求就能卡住整个进程。
describe('长输入不卡', () => {
  const REPEAT = 16_000;
  const inputs = ['blind:', 'blind: ', 'blind', '(', ', ', '"blind ', 'nwb_', ' '].map((s) => s.repeat(REPEAT));
  const under = (ms, fn) => {
    const at = performance.now();
    fn();
    const spent = performance.now() - at;
    assert.ok(spent < ms, `用了 ${Math.round(spent)} ms`);
  };

  test('脱敏', () => under(500, () => inputs.forEach((s) => logger.redact(`${s}!`))));
  test('认引用', () => under(500, () => inputs.forEach((s) => blind.blindRead('read', { target: `${s}!`, targets: [s] }))));
  test('认引用：单个 target', () => under(500, () => inputs.forEach((s) => read(`${s}!`))));
  test('嵌套很深的参数不爆栈', () => {
    let deep = 'blind:nope';
    for (let i = 0; i < 100_000; i++) deep = [deep];
    assert.equal(blind.blindRead('read', { targets: deep })?.isError, true);
  });
});

describe('日志', () => {
  test('分享、取稿、撤销都不留下引用与正文', () => {
    logger.clearLogs();
    const s = share('绝不能进日志的一句');
    read(s.ref);
    blind.revokeShare(OWNER, s.shareId);
    read(s.ref);
    const dump = JSON.stringify(logger.recentLogs());
    assert.ok(dump.includes(s.shareId), '分享编号该留着，好对账');
    assert.ok(!dump.includes(s.ref.slice('blind:'.length)), dump);
    assert.ok(!dump.includes('绝不能进日志'), dump);
  });

  test('别处把引用写进日志也会被抹掉，漏了前缀、转义过的也一样', () => {
    const { ref } = share('甲');
    const bare = ref.slice('blind:'.length);
    for (const text of [`参数 {"target":"${ref}"}`, `Blind：${bare}`, `blind:${ref}`, bare, `blind%3A${bare}`]) {
      const out = logger.redact(text);
      assert.ok(!out.includes(bare.slice(-22)) && out.includes('已隐去'), out);
    }
  });
});
