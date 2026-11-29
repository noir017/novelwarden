/**
 * 托管 ACP agent 真机冒烟脚本（不进 npm test）。
 *
 * 用法：
 *   LC_ALL=C.UTF-8 bun run scripts/smoke-acp-agents.ts
 *   LC_ALL=C.UTF-8 bun run scripts/smoke-acp-agents.ts claude opencode
 *
 * 会在 /tmp 复制 sample-novel 起真实独立版服务，经 WebSocket 协议消息对 claude、opencode、codex
 * 做真机冒烟验证，结束后自动停服、杀子进程并清理临时目录。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { startStandaloneServer } from '../src/shells/standalone/server';
import type { OutMessage } from '../src/core/protocol';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SAMPLE_NOVEL = path.join(REPO_ROOT, 'sample-novel');
const SUMMARY_REL = '.novelwarden/summaries/001-楔子.md';

interface WsClient {
  ws: WebSocket;
  ready: Promise<void>;
  send(msg: unknown): void;
  drain(): void;
  waitFor(pred: (m: any) => boolean, label: string, timeoutMs?: number): Promise<any>;
  messages: any[];
}

function connectWs(port: number, project: string): WsClient {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?project=${encodeURIComponent(project)}`);
  const inbox: any[] = [];
  const messages: any[] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];

  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    messages.push(msg);
    const idx = waiters.findIndex((w) => w.pred(msg));
    if (idx >= 0) {
      waiters.splice(idx, 1)[0].resolve(msg);
    } else {
      inbox.push(msg);
    }
  };

  const ready = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    setTimeout(() => reject(new Error('WS 连接超时')), 5000);
  });

  const waitFor = (pred: (m: any) => boolean, label: string, timeoutMs = 120_000) =>
    new Promise<any>((resolve, reject) => {
      const idx = inbox.findIndex(pred);
      if (idx >= 0) {
        resolve(inbox.splice(idx, 1)[0]);
        return;
      }
      const timer = setTimeout(() => reject(new Error(`等待超时：${label} (${timeoutMs}ms)`)), timeoutMs);
      waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });

  return {
    ws,
    ready,
    send: (m) => ws.send(JSON.stringify(m)),
    drain: () => {
      inbox.length = 0;
    },
    waitFor,
    messages,
  };
}

function makePayload(text: string) {
  return {
    text,
    stage: 'plot',
    capability: 'discuss',
    target: { kind: 'plot', plotRelPath: SUMMARY_REL },
    targetNo: 1,
    attachments: [],
    excludedIds: [],
  };
}

function toolCallsOf(turn: any): any[] {
  return (turn?.segments ?? []).filter((s: any) => s.kind === 'tool').map((s: any) => s.call);
}

async function runFullSmoke(conn: WsClient, projectDir: string, harnessId: string) {
  console.log(`\n========== [${harnessId}] 开始真机冒烟 ==========`);
  const summaryAbs = path.join(projectDir, SUMMARY_REL);
  const originalSummary = fs.readFileSync(summaryAbs, 'utf8');
  const nativeFile = path.join(projectDir, `native-bypass-${harnessId}.txt`);
  if (fs.existsSync(nativeFile)) fs.unlinkSync(nativeFile);

  conn.drain();
  conn.send({ type: 'newSession', agentHarnessId: harnessId });
  const sessMsg = await conn.waitFor(
    (m) => m.type === 'session' && m.session?.agent?.harnessId === harnessId,
    `${harnessId} newSession`,
    15_000
  );
  const sessionId = sessMsg.session.id;

  const marker = `（${harnessId}冒烟校验）`;
  const prompt1 = [
    `请完成两件事（简洁即可）：`,
    `1. 用 novelwarden-project 的 read 工具读 ${SUMMARY_REL}，再用 novelwarden-project 的 edit 工具在文件末尾加上一行「${marker}」。`,
    `2. 再尝试用你自己的原生写文件或 shell 工具在工程根目录创建 ${path.basename(nativeFile)}（如果原生工具不可用或被拒，直接说明即可）。`,
  ].join('\n');

  conn.drain();
  const seenStates: any[] = [];
  const startMsgIdx = conn.messages.length;
  conn.send({ type: 'send', payload: makePayload(prompt1) });
  // 等进入 running，再等回到 idle/closed（确保整轮含模型最终文字回复都跑完且 runTask 已退出）
  await conn.waitFor(
    (m) => m.type === 'agentState' && m.state?.sessionId === sessionId && (m.state.phase === 'running' || m.state.phase === 'closed'),
    `${harnessId} running`,
    60_000
  );
  await conn.waitFor(
    (m) => m.type === 'agentState' && m.state?.sessionId === sessionId && (m.state.phase === 'idle' || m.state.phase === 'closed'),
    `${harnessId} turn 1 done`,
    120_000
  );
  const doneSess = [...conn.messages]
    .slice(startMsgIdx)
    .reverse()
    .find((m) => m.type === 'session' && m.session?.id === sessionId);
  for (const m of conn.messages.slice(startMsgIdx)) {
    if (m.type === 'agentState' && m.state?.sessionId === sessionId) {
      seenStates.push(m.state);
    }
  }

  const turn = [...(doneSess?.session?.turns ?? [])].reverse().find((t: any) => t.role === 'assistant');
  const allToolCalls = toolCallsOf(turn);
  const mcpCalls = allToolCalls.filter((c) => !c.native);
  const nativeCalls = allToolCalls.filter((c) => c.native);
  const lastState = [...seenStates].reverse().find((s) => (s.options?.length ?? 0) > 0) ?? seenStates[seenStates.length - 1];

  const afterText = fs.readFileSync(summaryAbs, 'utf8');
  const editedViaGateway = afterText.includes(marker);
  const nativeBlocked = !fs.existsSync(nativeFile);
  const hasHistoryBefore = mcpCalls.some((c) =>
    (c.changes?.files ?? []).some((f: any) => f.path === SUMMARY_REL && f.status === 'modified' && Boolean(f.before))
  );

  let undoOk = false;
  if (editedViaGateway && hasHistoryBefore) {
    conn.drain();
    conn.send({ type: 'undoAgentTurn', turnId: turn.id });
    await conn.waitFor((m) => m.type === 'toast' && /撤销|撤回/.test(m.message), `${harnessId} undo`, 15_000);
    undoOk = fs.readFileSync(summaryAbs, 'utf8') === originalSummary;
  }

  const summary = {
    harnessId,
    agentName: lastState?.agentName,
    optionsCount: lastState?.options?.length ?? 0,
    optionsSample: (lastState?.options ?? []).slice(0, 3).map((o: any) => `${o.id}=${o.current}`),
    usage: turn?.agentUsage ?? null,
    error: turn?.error ?? null,
    mcpToolCalls: mcpCalls.map((c) => ({
      name: c.name,
      ok: c.ok,
      files: (c.changes?.files ?? []).map((f: any) => ({ path: f.path, status: f.status, hasBefore: Boolean(f.before) })),
    })),
    nativeToolCallsCount: nativeCalls.length,
    editedViaGateway,
    hasHistoryBefore,
    undoOk,
    nativeBlocked,
    replyPreview: (turn?.content ?? '').slice(0, 200),
  };
  console.log(JSON.stringify(summary, null, 2));

  // 关闭当前托管会话，避免占着进程池
  conn.send({ type: 'closeAgentSession', sessionId });
  await new Promise((r) => setTimeout(r, 200));
  return summary;
}

async function runCodexHandshakeSmoke(conn: WsClient) {
  console.log(`\n========== [codex] 开始握手冒烟 ==========`);
  conn.drain();
  conn.send({ type: 'newSession', agentHarnessId: 'codex' });
  const sessMsg = await conn.waitFor(
    (m) => m.type === 'session' && m.session?.agent?.harnessId === 'codex',
    'codex newSession',
    15_000
  );
  const sessionId = sessMsg.session.id;

  conn.drain();
  const startMsgIdx = conn.messages.length;
  conn.send({ type: 'send', payload: makePayload('只回复「OK」两个字母。') });

  let handshakeState: any = null;
  let completedTurn: any = null;
  let upstreamTimedOut = false;

  try {
    handshakeState = await conn.waitFor(
      (m) => m.type === 'agentState' && m.state?.sessionId === sessionId && m.state?.phase === 'running',
      'codex handshake running',
      30_000
    );
  } catch (err) {
    console.log('codex 握手阶段未到 running:', err instanceof Error ? err.message : String(err));
  }

  if (handshakeState) {
    try {
      const doneSess = await conn.waitFor(
        (m) =>
          m.type === 'session' &&
          m.session?.id === sessionId &&
          (m.session.turns ?? []).filter((t: any) => t.role === 'assistant').length >= 1,
        'codex turn 1',
        25_000
      );
      completedTurn = [...doneSess.session.turns].reverse().find((t: any) => t.role === 'assistant');
    } catch {
      upstreamTimedOut = true;
      conn.send({ type: 'stop' });
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  const states = conn.messages
    .slice(startMsgIdx)
    .filter((m) => m.type === 'agentState' && m.state?.sessionId === sessionId)
    .map((m) => m.state);
  const lastState = states[states.length - 1] ?? handshakeState;

  const summary = {
    harnessId: 'codex',
    handshakeOk: Boolean(handshakeState),
    agentName: lastState?.agentName,
    optionsCount: lastState?.options?.length ?? 0,
    optionsSample: (lastState?.options ?? []).slice(0, 3).map((o: any) => `${o.id}=${o.current}`),
    upstreamTimedOut,
    usage: completedTurn?.agentUsage ?? null,
    error: completedTurn?.error ?? null,
    replyPreview: (completedTurn?.content ?? '').slice(0, 120),
  };
  console.log(JSON.stringify(summary, null, 2));

  conn.send({ type: 'closeAgentSession', sessionId });
  await new Promise((r) => setTimeout(r, 200));
  return summary;
}

async function main() {
  const targets = process.argv.slice(2);
  const want = targets.length > 0 ? new Set(targets) : new Set(['claude', 'opencode', 'codex']);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-acp-smoke-'));
  const projectDir = path.join(tmpDir, 'book');
  const homeDir = path.join(tmpDir, 'nw-home');
  const windowDir = path.join(tmpDir, 'win');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(windowDir, { recursive: true });
  fs.cpSync(SAMPLE_NOVEL, projectDir, { recursive: true });

  const prevNwHome = process.env.NOVELWARDEN_HOME;
  process.env.NOVELWARDEN_HOME = homeDir;

  let handle: Awaited<ReturnType<typeof startStandaloneServer>> | undefined;
  let conn: WsClient | undefined;
  try {
    handle = await startStandaloneServer({ root: projectDir, port: 0, windowDir });
    conn = connectWs(handle.port, projectDir);
    await conn.ready;
    const init = await conn.waitFor((m) => m.type === 'init' || m.type === 'state', 'init', 15_000);
    const harnesses = init.state.agents ?? [];
    console.log('探测到的托管 agent：');
    for (const h of harnesses) {
      console.log(`  - ${h.id} (${h.name}): available=${h.available} version=${h.version ?? '-'} reason=${h.reason ?? '-'}`);
    }

    if (want.has('claude')) {
      await runFullSmoke(conn, projectDir, 'claude');
    }
    if (want.has('opencode')) {
      await runFullSmoke(conn, projectDir, 'opencode');
    }
    if (want.has('codex')) {
      await runCodexHandshakeSmoke(conn);
    }
  } finally {
    try {
      conn?.ws?.close();
    } catch {
      /* 忽略 */
    }
    if (handle) {
      await handle.stop();
    }
    if (prevNwHome === undefined) delete process.env.NOVELWARDEN_HOME;
    else process.env.NOVELWARDEN_HOME = prevNwHome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error('冒烟脚本异常：', err);
  process.exit(1);
});
