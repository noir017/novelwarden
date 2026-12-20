/**
 * 独立版托管 ACP agent 端到端测试（Bun 运行时）。
 *
 * 真起独立版服务（startStandaloneServer）+ 假 ACP agent（tests/fixtures/fakeAcpAgent.js，配成 selfLocked 自定义 agent），
 * 经 WebSocket 发协议消息走完整链路：
 * 1. 开托管会话 → 假 agent 用注入的 HTTP MCP + 授权令牌调 write / edit → 工具条落在 agent 轮里、文件经网关写入并存历史版本 → undoAgentTurn 撤回；
 * 2. 中途停止（stop）→ session/cancel；
 * 3. 进程崩溃 → 那一轮记 crash 错误、下一句重新起；
 * 4. 空闲回收后再发一句 → session/load 续上；
 * 5. 作者切到别的会话时后台会话照样落盘；
 * 6. 授权令牌不能访问 /api/* 与页面（开启 NOVELWARDEN_TOKEN 时 401）；agent 子进程环境变量不含 NOVELWARDEN_TOKEN / NOVELFORGE_TOKEN。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startStandaloneServer } from '../../../src/shells/standalone/server';
import { connect } from '../../helpers/ws.js';

const REPO_ROOT = path.join(import.meta.dir, '..', '..', '..');
const ACP_SKIP = fs.existsSync(path.join(REPO_ROOT, 'extensions', 'acp', 'addon.ts'))
  ? false
  : 'extensions/acp/ 不存在，跳过 ACP 端到端测试';
const FAKE_AGENT = path.join(REPO_ROOT, 'tests', 'fixtures', 'fakeAcpAgent.js');
const SAMPLE_NOVEL = path.join(REPO_ROOT, 'sample-novel');
const GLOBAL_TOKEN = 'e2e-secret-novelwarden-token-987654';

function makeSendPayload(text) {
  return {
    text,
    stage: 'outline',
    capability: 'discuss',
    target: { kind: 'outline' },
    targetNo: 1,
    attachments: [],
    excludedIds: [],
  };
}

function toolCallsOf(turn) {
  return (turn?.segments ?? []).filter((s) => s.kind === 'tool').map((s) => s.call);
}

/**
 * 等这一轮真正结束，再取它最终的样子。
 *
 * 「结束」以 Agent 任务退出为准：agentState 的 idle 在任务退出之前就会推，那时点「撤销这一轮」会被
 * 「有任务在跑」挡回（机器忙时常见）。一轮里 agentSession 会推好几次，退出之前的都是半截的：把缓冲里
 * 那几份丢掉，等退出之后控制器落完盘再推的那一份。（任务列表是同步推的，一定先于那一份到；不能改成
 * 主动 openSession——进程崩了的会话不在内存里，读回来的是还没落完盘的旧版本。）
 */
async function waitTurnFinished(conn, sessionId, expectedAssistantCount, label) {
  await conn.waitFor(
    (m) => m.type === 'tasks' && !(m.tasks ?? []).some((t) => String(t.title).startsWith('Agent：')),
    `${label} task exited`
  );
  // 方案 A（见 controller.ts 的 finally 块）不再整份重推 agentSession，轮次完成的信号改用
  // 真正跑完的那条 turnDone：assistant 轮次刚创建时也会发一条 turnDone，但那时 content/segments/
  // error/interrupted 全是空的，只有真正结束（流式写完、报错或被打断）那一条才算数。
  // 每次调用前上面都 conn.drain() 过，这里只等「这一轮」的那一条——不再像旧版 agentSession
  // 快照那样靠「session.turns 里 assistant 条数累计到第 N 条」来数，drain 之后哪来的累计可数。
  void expectedAssistantCount;
  const isFinishedAssistantTurn = (t) =>
    t.role === 'assistant' &&
    (Boolean(t.content) ||
      (t.segments && t.segments.length > 0) ||
      Boolean(t.error) ||
      Boolean(t.agentError) ||
      Boolean(t.interrupted));
  const isDone = (m) => m.type === 'turnDone' && m.sessionId === sessionId && isFinishedAssistantTurn(m.turn);
  let msg = await conn.waitFor(isDone, label);
  // 冷却期：同一会话短时间内偶尔会先记一次过程性的状态（例如旧进程退出通知跟新一轮撞上），
  // 随后被真正的运行结果覆盖过来——以最后收到的那条「结束」turnDone 为准，跟旧版等
  // agentSession 整份快照只认最终状态的效果一样；一直没有新的才算真正定了。
  for (let waited = 0; waited < 300; waited += 30) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (!conn.has(isDone)) {
      continue;
    }
    while (conn.has(isDone)) {
      msg = await conn.waitFor(isDone, label);
    }
    waited = -30; // 又收到新的了，重新计时（下一轮循环 += 30 刚好回到 0）
  }
  assert.ok(msg.turn, `${label}: 应包含 assistant 轮次`);
  return msg.turn;
}

function writeScriptFile(dir, name, obj) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
  return file;
}

async function loginCookie(base, token) {
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
    redirect: 'manual',
  });
  assert.equal(res.status, 303, '登录应 303 跳回');
  const setCookie = res.headers.get('set-cookie') ?? '';
  const pair = setCookie.split(';')[0];
  assert.ok(pair.includes('='), `缺少登录 cookie：${setCookie}`);
  return pair;
}

async function waitForFileContent(file, pred, label, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(file)) {
      const content = fs.readFileSync(file, 'utf8');
      if (pred(content)) return content;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`等待文件超时：${label}`);
}

describe('独立版托管 ACP agent 端到端（Bun）', { skip: ACP_SKIP }, () => {
  let tmpDir;
  let projectDir;
  let homeDir;
  let windowDir;
  let scriptsDir;
  let prevHome;
  let prevToken;
  let handle;
  let conn;
  let cookie;
  let base;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-acp-e2e-'));
    projectDir = path.join(tmpDir, 'book');
    homeDir = path.join(tmpDir, 'home');
    windowDir = path.join(tmpDir, 'win');
    scriptsDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(windowDir, { recursive: true });
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.cpSync(SAMPLE_NOVEL, projectDir, { recursive: true });

    prevHome = process.env.NOVELWARDEN_HOME;
    prevToken = process.env.NOVELWARDEN_TOKEN;
    process.env.NOVELWARDEN_HOME = homeDir;
    process.env.NOVELWARDEN_TOKEN = GLOBAL_TOKEN;

    // 1. 正常读写 + 撤销 + 空闲回收续上剧本
    const mainRecord = path.join(scriptsDir, 'main-record.json');
    const mainScript = writeScriptFile(scriptsDir, 'main.json', {
      agentInfo: { name: 'FakeMain', version: '1.0.0' },
      sessionId: 'fake-acp-main-1',
      capabilities: { loadSession: true, mcpCapabilities: { http: true } },
      recordFile: mainRecord,
      turns: [
        {
          // agent 只新建书里的对象（笔记类文件请作者自己建）：新建一条叙事线。
          callHttpMcp: {
            name: 'write',
            arguments: {
              target: 'thread:托管测试线',
              mode: 'create',
              content: '## 意图\n\n第一句原文。\n',
            },
          },
          usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
        },
        {
          callHttpMcp: {
            name: 'edit',
            arguments: {
              target: 'thread:托管测试线',
              old: '第一句原文。',
              new: '第一句已修改。',
            },
          },
          usage: { inputTokens: 130, outputTokens: 50, totalTokens: 180 },
        },
      ],
    });

    // 2. 取消剧本
    const cancelRecord = path.join(scriptsDir, 'cancel-record.json');
    const cancelScript = writeScriptFile(scriptsDir, 'cancel.json', {
      agentInfo: { name: 'FakeCancel', version: '1.0.0' },
      sessionId: 'fake-acp-cancel-1',
      capabilities: { loadSession: false, mcpCapabilities: { http: true } },
      recordFile: cancelRecord,
      turns: [
        {
          updates: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '正在处理中…' } }],
          waitForCancel: true,
        },
      ],
    });

    // 3. 崩溃剧本（第一次进 prompt 崩，第二次改剧本后恢复）
    const crashRecord = path.join(scriptsDir, 'crash-record.json');
    const crashScript = writeScriptFile(scriptsDir, 'crash.json', {
      agentInfo: { name: 'FakeCrash', version: '1.0.0' },
      sessionId: 'fake-acp-crash-1',
      capabilities: { loadSession: false, mcpCapabilities: { http: true } },
      crashOn: 'prompt',
      stderrOnCrash: 'boom from fake agent',
      recordFile: crashRecord,
      turns: [],
    });

    // 4. 后台落盘剧本（newDelayMs 给切会话留时间窗）
    const bgRecord = path.join(scriptsDir, 'bg-record.json');
    const bgScript = writeScriptFile(scriptsDir, 'bg.json', {
      agentInfo: { name: 'FakeBg', version: '1.0.0' },
      sessionId: 'fake-acp-bg-1',
      newDelayMs: 220,
      capabilities: { loadSession: false, mcpCapabilities: { http: true } },
      recordFile: bgRecord,
      turns: [
        {
          callHttpMcp: {
            name: 'write',
            arguments: {
              target: 'thread:后台测试线',
              mode: 'create',
              content: '## 意图\n\n后台落盘：切走会话后照样写入。\n',
            },
          },
        },
      ],
    });

    // 写入配置：配成 selfLocked 的自定义 agent（idleTimeoutMs 由服务注入 180ms 便于测空闲回收）
    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      JSON.stringify(
        {
          agents: {
            custom: [
              {
                id: 'fake-main',
                name: '假代理-主流程',
                command: process.execPath,
                args: [FAKE_AGENT, '--script-file', mainScript],
                env: {},
                selfLocked: true,
              },
              {
                id: 'fake-cancel',
                name: '假代理-取消',
                command: process.execPath,
                args: [FAKE_AGENT, '--script-file', cancelScript],
                env: {},
                selfLocked: true,
              },
              {
                id: 'fake-crash',
                name: '假代理-崩溃',
                command: process.execPath,
                args: [FAKE_AGENT, '--script-file', crashScript],
                env: {},
                selfLocked: true,
              },
              {
                id: 'fake-bg',
                name: '假代理-后台',
                command: process.execPath,
                args: [FAKE_AGENT, '--script-file', bgScript],
                env: {},
                selfLocked: true,
              },
            ],
          },
        },
        null,
        2
      ),
      'utf8'
    );

    handle = await startStandaloneServer({
      root: projectDir,
      port: 0,
      token: GLOBAL_TOKEN,
      windowDir,
      // 第 5/6 项减少了每轮完成时的开销（不再整份重推 agentSession），轮次之间的间隔比以前短；
      // 这条用例在 turn1 完成和发 turn2 之间还夹了两次真实的 fetch() 往返校验授权令牌限制，
      // 180ms 对这段来说太紧，容易在没打算测空闲回收的地方意外触发回收。留够余量，
      // 后面专门测空闲回收的那一步用的是 waitFor（不设超时上限），不受这个值变大影响。
      agentIdleTimeoutMs: 1500,
    });
    base = `http://127.0.0.1:${handle.port}`;
    cookie = await loginCookie(base, GLOBAL_TOKEN);
    conn = connect(handle.port, projectDir, { cookie, origin: base });
    await conn.ready;
    const init = await conn.waitFor((m) => m.type === 'init' || m.type === 'state', 'init');
    assert.ok(Array.isArray(init.state.agents), 'init.state.agents 应为数组');
  });

  after(async () => {
    try {
      conn?.ws?.close();
    } catch {
      /* 忽略 */
    }
    if (handle) {
      await handle.stop();
    }
    if (prevHome === undefined) delete process.env.NOVELWARDEN_HOME;
    else process.env.NOVELWARDEN_HOME = prevHome;
    if (prevToken === undefined) delete process.env.NOVELWARDEN_TOKEN;
    else process.env.NOVELWARDEN_TOKEN = prevToken;
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('完整链路：write + edit 经注入 HTTP MCP 落入 agent 轮、存历史版本、undoAgentTurn 撤回，且子进程无 NOVELWARDEN_TOKEN、令牌不能访问 /api 与页面', async () => {
    conn.drain();
    conn.send({ type: 'newSession', agentHarnessId: 'fake-main' });
    const sessMsg = await conn.waitFor((m) => m.type === 'agentSession' && m.session?.agent?.harnessId === 'fake-main', 'newSession');
    const sessionId = sessMsg.session.id;

    // 第 1 轮：假 agent 调 write 建文件
    conn.drain();
    conn.send({ type: 'agentSend', text: '请新建托管笔记', attachments: [], sessionId });
    const turn1 = await waitTurnFinished(conn, sessionId, 1, 'turnDone write');
    assert.ok(!turn1.error, `第一轮不应报错：${turn1.error}`);
    const calls1 = toolCallsOf(turn1);
    assert.equal(calls1.length, 1, '工具条应落在 agent 轮里');
    assert.equal(calls1[0].name, 'write');
    assert.ok(
      calls1[0].changes?.files?.some((f) => f.path === '.novelwarden/threads/托管测试线.md' && f.status === 'created'),
      '改动账应记下新建文件'
    );
    const notePath = path.join(projectDir, '.novelwarden', 'threads', '托管测试线.md');
    assert.ok(fs.readFileSync(notePath, 'utf8').includes('第一句原文。'));

    // 校验记录：子进程环境变量不含 NOVELWARDEN_TOKEN / NOVELFORGE_TOKEN，且拿到授权令牌
    const rec = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'main-record.json'), 'utf8'));
    assert.ok(!rec.envKeys.includes('NOVELWARDEN_TOKEN'), '子进程环境不应含 NOVELWARDEN_TOKEN');
    assert.ok(!rec.envKeys.includes('NOVELFORGE_TOKEN'), '子进程环境不应含 NOVELFORGE_TOKEN');
    const mcpSrv = rec.sessionNew.mcpServers.find((s) => s.name === 'novelwarden-project');
    assert.ok(mcpSrv && mcpSrv.type === 'http', '应注入 HTTP novelwarden-project');
    const grantHeader = mcpSrv.headers.find((h) => h.name.toLowerCase() === 'authorization')?.value;
    assert.ok(grantHeader && grantHeader.startsWith('Bearer '), '应带 Bearer 授权令牌');

    // 授权令牌不能访问 /api/* 与页面
    const apiRes = await fetch(`${base}/api/status`, { headers: { authorization: grantHeader } });
    assert.equal(apiRes.status, 401, '授权令牌不应能访问 /api/status');
    const pageRes = await fetch(`${base}/`, { headers: { authorization: grantHeader }, redirect: 'manual' });
    assert.equal(pageRes.status, 401, '授权令牌不应能访问页面');

    // 第 2 轮：假 agent 调 edit 改文件（网关应存改前历史版本）
    conn.drain();
    conn.send({ type: 'agentSend', text: '请改第一句', attachments: [], sessionId });
    const turn2 = await waitTurnFinished(conn, sessionId, 2, 'turnDone edit');
    assert.ok(!turn2.error, `第二轮不应报错：${turn2.error}`);
    const calls2 = toolCallsOf(turn2);
    assert.equal(calls2.length, 1);
    assert.equal(calls2[0].name, 'edit');
    const mod = calls2[0].changes?.files?.find((f) => f.path === '.novelwarden/threads/托管测试线.md' && f.status === 'modified');
    assert.ok(mod, '改动账应记下修改');
    assert.ok(mod.before, '应有改前历史版本快照 ID');
    assert.ok(fs.readFileSync(notePath, 'utf8').includes('第一句已修改。'));

    // undoAgentTurn 撤回第 2 轮的 edit
    conn.drain();
    conn.send({ type: 'undoAgentTurn', turnId: turn2.id, sessionId });
    await conn.waitFor((m) => m.type === 'toast' && /撤销|撤回/.test(m.message), 'undo toast');
    assert.ok(fs.readFileSync(notePath, 'utf8').includes('第一句原文。'), 'undoAgentTurn 后应恢复原文');

    // 等空闲回收（180ms），再发第 3 句应走 session/load 续上
    await conn.waitFor(
      (m) => m.type === 'agentState' && m.state?.sessionId === sessionId && m.state?.phase === 'closed',
      'idle reap closed'
    );
    conn.drain();
    conn.send({ type: 'agentSend', text: '回收后再来一句', attachments: [], sessionId });
    const turn3 = await waitTurnFinished(conn, sessionId, 3, 'turnDone resumed');
    assert.ok(!turn3.error, `续上轮不应报错：${turn3.error}`);
    const recAfter = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'main-record.json'), 'utf8'));
    assert.ok(recAfter.sessionLoad, '空闲回收后再发一句应调用 session/load');
    assert.equal(recAfter.sessionLoad.sessionId, 'fake-acp-main-1');
  });

  test('中途停止触发 session/cancel', async () => {
    conn.drain();
    conn.send({ type: 'newSession', agentHarnessId: 'fake-cancel' });
    const cancelSess = await conn.waitFor(
      (m) => m.type === 'agentSession' && m.session?.agent?.harnessId === 'fake-cancel',
      'newSession cancel'
    );

    conn.drain();
    conn.send({ type: 'agentSend', text: '等我叫停', attachments: [], sessionId: cancelSess.session.id });
    await conn.waitFor((m) => m.type === 'delta' && m.sessionId === cancelSess.session.id && m.text?.includes('正在处理中'), 'prompt started');
    conn.send({ type: 'agentStop', sessionId: cancelSess.session.id });
    const turn = await waitTurnFinished(conn, cancelSess.session.id, 1, 'turnDone cancel');
    assert.equal(turn.interrupted, true, '叫停后该轮应标记 interrupted');

    const rec = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'cancel-record.json'), 'utf8'));
    assert.equal(rec.cancelled, true, '应收到 session/cancel');
  });

  test('进程崩溃记错，下一句重新拉起恢复', async () => {
    conn.drain();
    conn.send({ type: 'newSession', agentHarnessId: 'fake-crash' });
    const crashSess = await conn.waitFor(
      (m) => m.type === 'agentSession' && m.session?.agent?.harnessId === 'fake-crash',
      'newSession crash'
    );

    conn.drain();
    conn.send({ type: 'agentSend', text: '第一句触发崩溃', attachments: [], sessionId: crashSess.session.id });
    const turnCrash = await waitTurnFinished(conn, crashSess.session.id, 1, 'turnDone crash');
    assert.equal(turnCrash.agentError?.kind, 'crash');
    assert.ok((turnCrash.agentError?.stderrTail ?? '').includes('boom from fake agent'));

    // 把剧本改成正常响应，下一句应自动重起进程并成功
    writeScriptFile(scriptsDir, 'crash.json', {
      agentInfo: { name: 'FakeCrash', version: '1.0.1' },
      sessionId: 'fake-acp-crash-2',
      capabilities: { loadSession: false, mcpCapabilities: { http: true } },
      recordFile: path.join(scriptsDir, 'crash-record.json'),
      turns: [
        {
          updates: [
            { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '重启后恢复正常' } },
          ],
        },
      ],
    });

    conn.drain();
    // 进程真正退出的通知是异步的（child_process 的 exit 事件 → handle.exited 这个
    // Promise 才 resolve），跟 catch 块里同步记录的错误不是同一拍：留足够余量等这条
    // 异步链路走完，不然下一句发得太快，新开的那一轮可能跟还没处理完的旧退出通知撞上。
    await new Promise((resolve) => setTimeout(resolve, 200));
    conn.send({ type: 'agentSend', text: '崩溃后下一句', attachments: [], sessionId: crashSess.session.id });
    const turnRecover = await waitTurnFinished(conn, crashSess.session.id, 2, 'turnDone recover');
    assert.ok(!turnRecover.error, `重启后不应报错：${turnRecover.error}`);
    assert.ok(turnRecover.content.includes('重启后恢复正常'));
  });

  test('切到别的会话时后台托管会话照样写盘并持久化', async () => {
    conn.drain();
    conn.send({ type: 'newSession', agentHarnessId: 'fake-bg' });
    const bgSess = await conn.waitFor((m) => m.type === 'agentSession' && m.session?.agent?.harnessId === 'fake-bg', 'newSession bg');
    const bgId = bgSess.session.id;

    conn.drain();
    conn.send({ type: 'agentSend', text: '后台写入一页笔记', attachments: [], sessionId: bgId });
    await conn.waitFor((m) => m.type === 'agentState' && m.state?.sessionId === bgId && m.state?.phase === 'starting', 'bg starting');

    // 立刻切到普通新会话
    conn.send({ type: 'newSession' });
    const normalSess = await conn.waitFor((m) => m.type === 'session' && !m.session?.agent, 'switch normal');
    assert.notEqual(normalSess.session.id, bgId);

    // 后台会话仍完成 MCP 写入并把轮次落盘到 sessions/<bgId>.json
    const bgNote = path.join(projectDir, '.novelwarden', 'threads', '后台测试线.md');
    const noteText = await waitForFileContent(bgNote, (c) => c.includes('切走会话后照样写入'), 'bg note');
    assert.ok(noteText.includes('后台落盘'));

    const sessFile = path.join(projectDir, '.novelwarden', 'sessions', `${bgId}.json`);
    const sessJson = await waitForFileContent(
      sessFile,
      (c) => {
        try {
          const s = JSON.parse(c);
          return s.turns?.some((t) => t.role === 'assistant' && toolCallsOf(t).length > 0);
        } catch {
          return false;
        }
      },
      'bg session persisted'
    );
    const parsed = JSON.parse(sessJson);
    assert.ok(parsed.turns.some((t) => t.role === 'assistant' && toolCallsOf(t)[0]?.name === 'write'));
  });
});
