/**
 * 章节履历的格式（`model/ledgerFile.ts`）：信封校验、一行一个事件、容错读、每一类最新一条。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('../../helpers/load');

const L = loadModule('src/core/model/ledgerFile.ts');

test('校验：kind 必填、只认小写 slug；status 同写法；textHash 是 16 位指纹', () => {
  assert.match(L.checkLedgerInput({ kind: '' }).error, /kind 是必填/);
  assert.match(L.checkLedgerInput({ kind: 'Zhuque' }).error, /小写字母开头/);
  assert.match(L.checkLedgerInput({ kind: 'zhuque', status: '偏高' }).error, /status/);
  assert.match(L.checkLedgerInput({ kind: 'zhuque', textHash: 'abc' }).error, /textHash/);
  assert.deepEqual(L.checkLedgerInput({ kind: ' zhuque ', status: 'needs-rerun', textHash: '0123456789abcdef' }), {
    kind: 'zhuque',
    status: 'needs-rerun',
    textHash: '0123456789abcdef',
  });
});

test('校验：summary 压成一行、有上限；data 必须是 JSON 对象且不超过 4096 字节', () => {
  assert.equal(L.checkLedgerInput({ kind: 'k', summary: '  第一行\n  第二行 ' }).summary, '第一行 第二行');
  assert.match(L.checkLedgerInput({ kind: 'k', summary: '字'.repeat(201) }).error, /200/);
  assert.deepEqual(L.checkLedgerInput({ kind: 'k', data: '{"a":1}' }).data, { a: 1 });
  assert.match(L.checkLedgerInput({ kind: 'k', data: '[1]' }).error, /JSON 对象/);
  assert.match(L.checkLedgerInput({ kind: 'k', data: '{坏' }).error, /JSON 对象的文本/);
  assert.match(L.checkLedgerInput({ kind: 'k', data: JSON.stringify({ x: 'x'.repeat(5000) }) }).error, /4096/);
});

test('校验：requestId 可以不给；给了就要非空、一行、不超过 80 个字符', () => {
  assert.equal('requestId' in L.checkLedgerInput({ kind: 'k' }), false);
  assert.equal(L.checkLedgerInput({ kind: 'k', requestId: ' 第3轮-校准 ' }).requestId, '第3轮-校准');
  // 给了空的不当没给：多半是脚本变量没赋上值，放过去就悄悄失去防重。
  for (const requestId of ['', '  ', 'a\nb', 'x'.repeat(81)]) {
    assert.match(L.checkLedgerInput({ kind: 'k', requestId }).error, /requestId/, JSON.stringify(requestId));
  }
});

test('requestId 写进那一行、读得回来；没有它的旧行照常读', () => {
  const line = L.renderLedgerLine({ v: 1, at: 't', kind: 'k', by: 'me', requestId: 'r1', run: 'x' });
  assert.equal(line, '{"v":1,"at":"t","kind":"k","run":"x","requestId":"r1","by":"me"}\n');
  const { events, bad } = L.parseLedger(`{"v":1,"at":"a","kind":"zhuque"}\n${line}`);
  assert.deepEqual(events.map((e) => e.requestId), [undefined, 'r1']);
  assert.deepEqual(bad, []);
});

test('一行一个事件，字段顺序固定', () => {
  const line = L.renderLedgerLine({ data: { a: 1 }, kind: 'zhuque', at: 't', v: 1, status: 'high', textHash: 'h' });
  assert.equal(line, '{"v":1,"at":"t","kind":"zhuque","status":"high","textHash":"h","data":{"a":1}}\n');
});

test('容错读：空行跳过，读不懂的行记行号，其余照读（第 1 条）', () => {
  const raw = [
    '{"v":1,"at":"a","kind":"zhuque","status":"high"}',
    '',
    '这一行是作者随手写的',
    '{"at":"b","kind":"humanize"}',
    '{"v":1,"kind":"缺 at"}',
    '[1,2]',
    '{"v":1,"at":"c","kind":"zhuque","status":"ok"}',
  ].join('\n');
  const r = L.parseLedger(`﻿${raw}\n`);
  assert.deepEqual(r.events.map((e) => [e.kind, e.at, e.v]), [
    ['zhuque', 'a', 1],
    ['humanize', 'b', 1],
    ['zhuque', 'c', 1],
  ]);
  assert.deepEqual(r.bad, [3, 5, 6]);
});

test('每一类最新一条：文件里靠后的算新，最近记的那一类排前面', () => {
  const ev = (kind, at) => ({ v: 1, kind, at });
  const latest = L.latestByKind([ev('zhuque', '1'), ev('humanize', '2'), ev('zhuque', '3'), ev('calibrate', '4')]);
  assert.deepEqual(latest.map((e) => `${e.kind}@${e.at}`), ['calibrate@4', 'zhuque@3', 'humanize@2']);
});

test('时间是本机时区的 ISO 8601，带偏移', () => {
  assert.match(L.localIso(new Date(2026, 11, 18, 23, 40, 12)), /^2026-12-18T23:40:12[+-]\d{2}:\d{2}$/);
});
