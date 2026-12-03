const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { loadModule, hasAcpAddon, ACP_SKIP } = require('../helpers/load');

const proc = hasAcpAddon ? loadModule('extensions/acp/core/process.ts') : null;
const rpc = hasAcpAddon ? loadModule('extensions/acp/core/jsonrpc.ts') : null;

describe('ACP process: Windows 命令解析与安全垫片', { skip: ACP_SKIP }, () => {
  test('Windows 按 PATHEXT 解析 npm .cmd 垫片', () => {
    const existing = new Set([
      'C:\\Users\\author\\AppData\\Roaming\\npm\\claude-agent-acp.CMD',
      'C:\\Tools\\codex-acp.exe',
    ]);
    const env = {
      Path: '"C:\\Tools";C:\\Users\\author\\AppData\\Roaming\\npm',
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
    };
    const isFile = (p) => existing.has(p);

    assert.equal(
      proc.resolveCommand('claude-agent-acp', env, 'win32', isFile),
      'C:\\Users\\author\\AppData\\Roaming\\npm\\claude-agent-acp.CMD'
    );
    assert.equal(
      proc.resolveCommand('codex-acp', env, 'win32', isFile),
      'C:\\Tools\\codex-acp.exe'
    );
    assert.equal(proc.resolveCommand('missing-cli', env, 'win32', isFile), undefined);
  });

  test('POSIX 直接查 PATH 且忽略 PATHEXT', () => {
    const existing = new Set(['/usr/local/bin/opencode']);
    const env = { PATH: '/usr/bin:/usr/local/bin' };
    assert.equal(
      proc.resolveCommand('opencode', env, 'linux', (p) => existing.has(p)),
      '/usr/local/bin/opencode'
    );
  });

  test('Windows .cmd 走 cmd.exe /d /s /c 且转义注入元字符', () => {
    const spec = proc.buildSpawnSpec(
      'C:\\npm\\claude-agent-acp.cmd',
      ['--flag', 'a&whoami|echo %SECRET% !BANG!'],
      'win32',
      'C:\\Windows\\System32\\cmd.exe'
    );
    assert.equal(spec.command, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(spec.windowsVerbatimArguments, true);
    assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
    // 关键元字符必须被 ^ 转义
    const cmdLine = spec.args[3];
    assert.ok(cmdLine.includes('^&'));
    assert.ok(cmdLine.includes('^|'));
    assert.ok(cmdLine.includes('^%SECRET^%'));
    assert.ok(cmdLine.includes('^!BANG^!'));
  });

  test('Windows .cmd 拒绝含换行的参数防命令注入', () => {
    assert.throws(() => proc.quoteForCmdExe('ok\nwhoami'), /换行/);
    assert.throws(() => proc.quoteForCmdExe('ok\r\nwhoami'), /换行/);
  });

  test('Windows .exe 与 POSIX 命令直接 spawn 不套 cmd.exe', () => {
    const winExe = proc.buildSpawnSpec('C:\\Tools\\codex-acp.exe', ['--version'], 'win32');
    assert.equal(winExe.command, 'C:\\Tools\\codex-acp.exe');
    assert.equal(winExe.windowsVerbatimArguments, undefined);

    const posix = proc.buildSpawnSpec('/usr/local/bin/opencode', ['acp'], 'linux');
    assert.equal(posix.command, '/usr/local/bin/opencode');
    assert.deepEqual(posix.args, ['acp']);
  });
});

describe('ACP process: 环境变量白名单与 stderr 截断', { skip: ACP_SKIP }, () => {
  test('只透传系统必需项与 agent 认证前缀，绝不泄露 NOVELWARDEN_TOKEN / NOVELFORGE_TOKEN', () => {
    const safe = proc.buildSafeEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/author',
        LC_ALL: 'C.UTF-8',
        ANTHROPIC_API_KEY: 'sk-ant-test',
        OPENAI_API_KEY: 'sk-openai-test',
        CODEX_HOME: '/home/author/.codex',
        GEMINI_API_KEY: 'gm-test',
        GOOGLE_CLOUD_PROJECT: 'proj-1',
        NOVELWARDEN_TOKEN: 'secret-nw',
        NOVELFORGE_TOKEN: 'secret-nf',
        UNRELATED_SECRET: 'must-not-leak',
      },
      proc.DEFAULT_AGENT_ENV_PREFIXES,
      {
        NOVELWARDEN_TOKEN: 'still-blocked',
        NOVELFORGE_TOKEN: 'still-blocked-2',
        CUSTOM_FLAG: '1',
      }
    );

    assert.equal(safe.PATH, '/usr/bin');
    assert.equal(safe.HOME, '/home/author');
    assert.equal(safe.LC_ALL, 'C.UTF-8');
    assert.equal(safe.ANTHROPIC_API_KEY, 'sk-ant-test');
    assert.equal(safe.OPENAI_API_KEY, 'sk-openai-test');
    assert.equal(safe.CODEX_HOME, '/home/author/.codex');
    assert.equal(safe.GEMINI_API_KEY, 'gm-test');
    assert.equal(safe.GOOGLE_CLOUD_PROJECT, 'proj-1');
    assert.equal(safe.CUSTOM_FLAG, '1');
    assert.equal(safe.NOVELWARDEN_TOKEN, undefined);
    assert.equal(safe.NOVELFORGE_TOKEN, undefined);
    assert.equal(safe.UNRELATED_SECRET, undefined);
  });

  test('StderrTail 只保留末尾 4KB', () => {
    const tail = new proc.StderrTail(64);
    tail.push('a'.repeat(50));
    tail.push('b'.repeat(50));
    const text = tail.text();
    assert.equal(Buffer.byteLength(text, 'utf8'), 64);
    assert.equal(text, 'a'.repeat(14) + 'b'.repeat(50));
  });
});

describe('ACP jsonrpc: 双向通信、坏报文容错与断连收尾', { skip: ACP_SKIP }, () => {
  test('忽略坏 JSON 行，处理对端请求，断连时挂起请求全部 reject', async () => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const written = [];
    outgoing.setEncoding('utf8');
    outgoing.on('data', (chunk) => written.push(chunk));

    const peer = new rpc.JsonRpcPeer(incoming, outgoing);
    peer.onRequest('ping', (p) => ({ pong: p }));

    // 注入坏报文与非对象 JSON，不应崩溃
    incoming.write('not json at all\n');
    incoming.write('12345\n');
    incoming.write('[1, 2, 3]\n');

    // 对端发来请求
    incoming.write(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'ping', params: { ok: true } }) + '\n');
    // 等回复写出来，不靠固定的 sleep（机器忙时不一定够）。
    for (let i = 0; i < 400 && !written.join('').includes('"id":77'); i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const replyLine = written.join('').trim().split('\n').pop();
    const reply = JSON.parse(replyLine);
    assert.equal(reply.id, 77);
    assert.deepEqual(reply.result, { pong: { ok: true } });

    // 发出一个挂起请求后立刻断开流
    const pending = peer.request('slow/method', {});
    incoming.end();
    await assert.rejects(pending, /已关闭/);
  });
});
