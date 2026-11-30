#!/usr/bin/env node
/**
 * 可脚本化的假 ACP agent（供单元测试与二期端到端测试复用）。
 *
 * 用法：
 *   node tests/fixtures/fakeAcpAgent.js --version
 *   node tests/fixtures/fakeAcpAgent.js --script '<JSON>'
 *   node tests/fixtures/fakeAcpAgent.js --script-file /path/to/script.json
 *   FAKE_ACP_SCRIPT='<JSON>' node tests/fixtures/fakeAcpAgent.js
 *
 * 剧本 JSON 字段（全部可选）：
 *   agentInfo: { name, version }
 *   capabilities: { loadSession?: boolean, mcpCapabilities?: { http?: boolean, sse?: boolean } }
 *   authMethods: [{ id, name, description? }]
 *   authRequired: boolean              // session/new 与 session/load 返回 auth_required 错误
 *   initDelayMs: number                // initialize 延迟毫秒（测启动超时）
 *   newDelayMs: number                 // session/new 延迟毫秒
 *   crashOn: 'start' | 'init' | 'new' | 'prompt'
 *   stderrOnCrash: string              // 崩溃前写入 stderr 的文本
 *   sessionId: string                  // session/new 返回的 id（默认 'fake-sess-1'）
 *   loadFail: boolean                  // session/load 返回错误（测回落 session/new）
 *   loadReplayUpdates: object[]        // session/load 期间回放的 session/update 列表
 *   configOptions: object[]            // session/new 返回的新版 configOptions
 *   modes: { currentModeId, availableModes }   // 旧版 modes
 *   models: { currentModelId, availableModels }// 旧版 models
 *   initialCommands: object[]          // session/new 后立刻推送 available_commands_update
 *   setOptionFail: string[]            // 这些 optionId 在 set_* 时返回错误
 *   recordFile: string                 // 把收到的请求、权限/询问答复、环境变量键写入该 JSON 文件
 *   turns: Array<{
 *     rawLines?: string[]              // 往 stdout 注入的原始行（测坏报文容错）
 *     updates?: object[]               // 顺序发送的 session/update
 *     permissions?: object[]           // 顺序向客户端发 session/request_permission（参数不含 sessionId）
 *     elicitations?: object[]          // 顺序向客户端发 elicitation/create
 *     callHttpMcp?: { method?: string, name?: string, arguments?: object }
 *                                      // 按 session/new 里的 novelwarden-project HTTP MCP 发起真实 POST
 *     waitForCancel?: boolean          // 等收到 session/cancel 再回 cancelled
 *     ignoreCancel?: boolean           // 收到 session/cancel 也不回（测 10 秒强杀）
 *     stopReason?: string              // 默认 'end_turn'
 *     usage?: { inputTokens?, outputTokens?, totalTokens? }
 *   }>
 */
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const readline = require('node:readline');

if (process.argv.includes('--version')) {
  process.stdout.write('fake-acp-agent 1.0.0\n');
  process.exit(0);
}

function loadScript() {
  const args = process.argv.slice(2);
  const idxScript = args.indexOf('--script');
  if (idxScript !== -1 && args[idxScript + 1]) {
    return JSON.parse(args[idxScript + 1]);
  }
  const idxFile = args.indexOf('--script-file');
  if (idxFile !== -1 && args[idxFile + 1]) {
    return JSON.parse(fs.readFileSync(args[idxFile + 1], 'utf8'));
  }
  if (process.env.FAKE_ACP_SCRIPT) {
    return JSON.parse(process.env.FAKE_ACP_SCRIPT);
  }
  return {};
}

function getListenArg() {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--listen');
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
}

const script = loadScript();
const listenAddr = getListenArg();

const record = {
  envKeys: Object.keys(process.env).sort(),
  initialize: null,
  sessionNew: null,
  sessionLoad: null,
  prompts: [],
  setOptions: [],
  permissionOutcomes: [],
  elicitationAnswers: [],
  mcpResponses: [],
  cancelled: false,
};

/**
 * 先写临时文件再改名：测试随时会读这份记录，直接覆盖写时读到的可能是清空后的空串或半截 JSON；
 * 空闲回收后续上的新进程也写同一份，更容易撞上。
 */
function flushRecord() {
  if (!script.recordFile) return;
  const tmp = `${script.recordFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, script.recordFile);
  } catch {
    /* 忽略 */
  }
}

if (script.crashOn === 'start') {
  if (script.stderrOnCrash) process.stderr.write(script.stderrOnCrash + '\n');
  flushRecord();
  process.exit(2);
}

let nextClientReqId = 1000;
const pendingClientReqs = new Map();
let currentSessionId = script.sessionId || 'fake-sess-1';
let sessionMcpServers = [];
let turnIndex = 0;
let cancelWaiter = null;
let liveConfigOptions = Array.isArray(script.configOptions)
  ? JSON.parse(JSON.stringify(script.configOptions))
  : null;
let activeOut = process.stdout;

function send(obj) {
  activeOut.write(JSON.stringify(obj) + '\n');
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  send({ jsonrpc: '2.0', id, error });
}

function sendNotify(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

function requestClient(method, params) {
  const id = nextClientReqId++;
  send({ jsonrpc: '2.0', id, method, params });
  return new Promise((resolve, reject) => {
    pendingClientReqs.set(id, { resolve, reject });
  });
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function callProjectHttpMcp(cfg) {
  const srv = sessionMcpServers.find((s) => s && s.type === 'http' && s.name === 'novelwarden-project');
  if (!srv || !srv.url) {
    return { error: 'no http novelwarden-project server' };
  }
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  if (Array.isArray(srv.headers)) {
    for (const h of srv.headers) {
      if (h && h.name) headers[h.name] = h.value;
    }
  }
  const body =
    cfg.method === 'tools/list'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
      : {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: cfg.name || 'ping', arguments: cfg.arguments || {} },
        };
  const res = await fetch(srv.url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text };
}

async function handleRequest(id, method, params) {
  if (method === 'initialize') {
    record.initialize = params;
    flushRecord();
    if (script.expectedToken) {
      const metaPath = (script.tokenMetaPath || 'auth.token').split('.');
      let cur = params && params._meta;
      for (const key of metaPath) {
        cur = cur && typeof cur === 'object' ? cur[key] : undefined;
      }
      if (cur !== script.expectedToken) {
        sendError(id, -32000, 'unauthorized token', { code: 'auth_required' });
        return;
      }
    }
    if (script.crashOn === 'init') {
      if (script.stderrOnCrash) process.stderr.write(script.stderrOnCrash + '\n');
      process.exit(3);
    }
    if (script.initDelayMs) await delay(script.initDelayMs);
    sendResult(id, {
      protocolVersion: 1,
      agentInfo: script.agentInfo || { name: 'FakeACP', version: '1.0.0' },
      agentCapabilities: script.capabilities || {
        loadSession: false,
        mcpCapabilities: { http: true },
      },
      authMethods: script.authMethods || [],
    });
    return;
  }

  if (method === 'session/load') {
    record.sessionLoad = params;
    sessionMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    flushRecord();
    if (script.authRequired) {
      sendError(id, -32000, 'auth_required', { code: 'auth_required' });
      return;
    }
    if (script.loadFail) {
      sendError(id, -32001, 'session not found');
      return;
    }
    currentSessionId = params?.sessionId || currentSessionId;
    if (Array.isArray(script.loadReplayUpdates)) {
      for (const u of script.loadReplayUpdates) {
        sendNotify('session/update', { sessionId: currentSessionId, update: u });
      }
    }
    const resp = {};
    if (liveConfigOptions) resp.configOptions = liveConfigOptions;
    if (script.modes) resp.modes = script.modes;
    if (script.models) resp.models = script.models;
    sendResult(id, resp);
    return;
  }

  if (method === 'session/new') {
    record.sessionNew = params;
    sessionMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
    flushRecord();
    if (script.crashOn === 'new') {
      if (script.stderrOnCrash) process.stderr.write(script.stderrOnCrash + '\n');
      process.exit(4);
    }
    if (script.newDelayMs) await delay(script.newDelayMs);
    if (script.authRequired) {
      sendError(id, -32000, 'Authentication required', { code: 'auth_required' });
      return;
    }
    const resp = { sessionId: currentSessionId };
    if (liveConfigOptions) resp.configOptions = liveConfigOptions;
    if (script.modes) resp.modes = script.modes;
    if (script.models) resp.models = script.models;
    sendResult(id, resp);
    if (Array.isArray(script.initialCommands)) {
      sendNotify('session/update', {
        sessionId: currentSessionId,
        update: { sessionUpdate: 'available_commands_update', availableCommands: script.initialCommands },
      });
    }
    return;
  }

  if (method === 'session/set_config_option') {
    record.setOptions.push({ method, params });
    flushRecord();
    if (Array.isArray(script.setOptionFail) && script.setOptionFail.includes(params?.configId)) {
      sendError(id, -32602, `unsupported option ${params?.configId}`);
      return;
    }
    if (liveConfigOptions) {
      for (const opt of liveConfigOptions) {
        if (opt.id === params?.configId) opt.currentValue = params?.value;
      }
      sendResult(id, { configOptions: liveConfigOptions });
    } else {
      sendResult(id, { configOptions: [] });
    }
    return;
  }

  if (method === 'session/set_mode') {
    record.setOptions.push({ method, params });
    flushRecord();
    if (Array.isArray(script.setOptionFail) && script.setOptionFail.includes('mode')) {
      sendError(id, -32602, 'unsupported mode');
      return;
    }
    sendResult(id, {});
    sendNotify('session/update', {
      sessionId: currentSessionId,
      update: { sessionUpdate: 'current_mode_update', currentModeId: params?.modeId },
    });
    return;
  }

  if (method === 'session/set_model') {
    record.setOptions.push({ method, params });
    flushRecord();
    if (Array.isArray(script.setOptionFail) && script.setOptionFail.includes('model')) {
      sendError(id, -32602, 'unsupported model');
      return;
    }
    sendResult(id, {});
    return;
  }

  if (method === 'session/prompt') {
    record.prompts.push(params);
    flushRecord();
    if (script.crashOn === 'prompt') {
      if (script.stderrOnCrash) process.stderr.write(script.stderrOnCrash + '\n');
      process.exit(5);
    }

    const turn = Array.isArray(script.turns) ? script.turns[turnIndex++] || {} : {};

    if (Array.isArray(turn.rawLines)) {
      for (const line of turn.rawLines) {
        activeOut.write(line + '\n');
      }
    }

    if (Array.isArray(turn.updates)) {
      for (const u of turn.updates) {
        sendNotify('session/update', { sessionId: currentSessionId, update: u });
      }
    }

    if (Array.isArray(turn.permissions)) {
      for (const p of turn.permissions) {
        const res = await requestClient('session/request_permission', {
          sessionId: currentSessionId,
          ...p,
        });
        record.permissionOutcomes.push(res);
        flushRecord();
      }
    }

    if (Array.isArray(turn.elicitations)) {
      for (const e of turn.elicitations) {
        const res = await requestClient('elicitation/create', {
          sessionId: currentSessionId,
          ...e,
        });
        record.elicitationAnswers.push(res);
        flushRecord();
      }
    }

    if (turn.callHttpMcp) {
      const mcpRes = await callProjectHttpMcp(turn.callHttpMcp);
      record.mcpResponses.push(mcpRes);
      flushRecord();
      sendNotify('session/update', {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `mcp:${mcpRes.status}:${mcpRes.body}` },
        },
      });
    }

    if (turn.ignoreCancel) {
      // 故意不返回，测试客户端取消超时强杀。
      return;
    }

    if (turn.waitForCancel) {
      await new Promise((resolve) => {
        cancelWaiter = resolve;
      });
      sendResult(id, { stopReason: 'cancelled' });
      return;
    }

    if (!turn.updates && !turn.callHttpMcp) {
      const firstText = Array.isArray(params?.prompt)
        ? params.prompt.map((b) => (b && b.type === 'text' ? b.text : '')).join('\n')
        : '';
      sendNotify('session/update', {
        sessionId: currentSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `echo:${firstText}` },
        },
      });
    }

    const result = { stopReason: turn.stopReason || 'end_turn' };
    if (turn.usage) result.usage = turn.usage;
    sendResult(id, result);
    return;
  }

  sendError(id, -32601, `Unknown method: ${method}`);
}

function attachStream(input, output) {
  activeOut = output;
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    // 客户端对我们请求的回复
    if (!msg.method && msg.id !== undefined) {
      const p = pendingClientReqs.get(msg.id);
      if (p) {
        pendingClientReqs.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'error'));
        else p.resolve(msg.result);
      }
      return;
    }

    // 客户端通知
    if (msg.method && msg.id === undefined) {
      if (msg.method === 'session/cancel') {
        record.cancelled = true;
        flushRecord();
        if (cancelWaiter) {
          const w = cancelWaiter;
          cancelWaiter = null;
          w();
        }
      }
      return;
    }

    // 客户端请求
    if (msg.method && msg.id !== undefined) {
      handleRequest(msg.id, msg.method, msg.params).catch((err) => {
        sendError(msg.id, -32000, err && err.message ? err.message : String(err));
      });
    }
  });
}

if (listenAddr) {
  const colon = listenAddr.lastIndexOf(':');
  const host = colon > 0 ? listenAddr.slice(0, colon) : '127.0.0.1';
  const port = colon > 0 ? Number(listenAddr.slice(colon + 1)) : 0;
  const server = net.createServer((socket) => {
    attachStream(socket, socket);
  });
  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    process.stdout.write(`LISTENING tcp://${host}:${actualPort}\n`);
  });
} else {
  attachStream(process.stdin, process.stdout);
}
