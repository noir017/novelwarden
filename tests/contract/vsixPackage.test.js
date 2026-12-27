/**
 * VSIX 白名单与包清单闸门契约测试（todo 29A）。
 *
 * | 用例 | 钉的是什么 |
 * |---|---|
 * | .vscodeignore 默认全排且与白名单一致 | 防止退回黑名单或出现宽泛通配放行导致新文件漏进包 |
 * | release.yml 调用 scripts/verify-vsix.js | 防止发版流水线继续只靠旧黑名单正则放行异常文件 |
 * | 正常清单 / 缺必要文件 / 重复条目 | 保留必要运行与展示资源，缺件或重复直接拦下 |
 * | 异常夹带回归（todo/.mcp.json/.agents/skills/extensions/acp 等） | 任何白名单外条目都会让校验失败 |
 * | 合成 ZIP 与 CLI 退出码回归 | 验证真实 ZIP 中央目录解析与 CLI 闸门在正常/异常/损坏包下的退出码 |
 */
const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT } = require('../helpers/load');
const {
  REQUIRED_VSIX_ENTRIES,
  OPTIONAL_VSIX_ENTRIES,
  listZipEntriesFromBuffer,
  verifyVsixEntries,
  verifyVsixFile,
  parseVscodeignoreWhitelist,
  repoPathToVsixEntry,
} = require('../../scripts/verify-vsix');

/** 构造最小合规 Store(无压缩) ZIP 字节流，仅用于验证中央目录解析与 CLI 行为。 */
function buildStoredZip(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, content = '' } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8); // compression method: store
    localHeader.writeUInt32LE(dataBuf.length, 18); // compressed size
    localHeader.writeUInt32LE(dataBuf.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26); // file name length
    localParts.push(localHeader, nameBuf, dataBuf);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0); // central directory header signature
    cdHeader.writeUInt16LE(20, 4); // version made by
    cdHeader.writeUInt16LE(20, 6); // version needed
    cdHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cdHeader.writeUInt16LE(0, 10); // compression method: store
    cdHeader.writeUInt32LE(dataBuf.length, 20); // compressed size
    cdHeader.writeUInt32LE(dataBuf.length, 24); // uncompressed size
    cdHeader.writeUInt16LE(nameBuf.length, 28); // file name length
    cdHeader.writeUInt32LE(offset, 42); // relative offset of local header
    cdParts.push(cdHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(files.length, 8); // entries on this disk
  eocd.writeUInt16LE(files.length, 10); // total entries
  eocd.writeUInt32LE(cdBuf.length, 12); // central directory size
  eocd.writeUInt32LE(offset, 16); // central directory offset
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

const VALID_WITH_ACP = [...REQUIRED_VSIX_ENTRIES, ...OPTIONAL_VSIX_ENTRIES];

describe('VSIX 白名单配置与发布闸门', () => {
  test('.vscodeignore 采用默认全排（**）+ 精确白名单，且不含通配放行', () => {
    const raw = fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8');
    const parsed = parseVscodeignoreWhitelist(raw);

    assert.equal(parsed.defaultDeny, true, '.vscodeignore 第一条有效规则必须是 **');
    assert.ok(parsed.patterns.length > 0, '.vscodeignore 必须显式列出放行文件');
    for (const pattern of parsed.patterns) {
      assert.equal(pattern.startsWith('!'), true, `白名单模式下不应混入非 ! 规则：${pattern}`);
      assert.doesNotMatch(pattern, /[*?[\]]/, `白名单放行项不得含通配符：${pattern}`);
    }

    const mapped = parsed.allowedPaths.map(repoPathToVsixEntry).sort();
    const expected = [...REQUIRED_VSIX_ENTRIES, ...OPTIONAL_VSIX_ENTRIES]
      .filter((entry) => entry.startsWith('extension/'))
      .sort();
    assert.deepEqual(mapped, expected);
  });

  test('release.yml 的 VSIX 校验步骤调用 scripts/verify-vsix.js', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    assert.match(yml, /node scripts\/verify-vsix\.js\s+"novelwarden-\$\{\{\s*needs\.version\.outputs\.version\s*\}\}\.vsix"/);
  });
});

describe('verifyVsixEntries 白名单与缺失校验', () => {
  test('仅含必需文件（无可选扩展）时校验通过', () => {
    const res = verifyVsixEntries(REQUIRED_VSIX_ENTRIES);
    assert.equal(res.ok, true);
    assert.deepEqual(res.unexpected, []);
    assert.deepEqual(res.missing, []);
    assert.deepEqual(res.duplicates, []);
  });

  test('含可选 acp.css 时校验通过，声明必需 acp 时缺件则失败', () => {
    const okRes = verifyVsixEntries(VALID_WITH_ACP, { requiredAddonCss: ['acp'] });
    assert.equal(okRes.ok, true);

    const missRes = verifyVsixEntries(REQUIRED_VSIX_ENTRIES, { requiredAddonCss: ['acp'] });
    assert.equal(missRes.ok, false);
    assert.deepEqual(missRes.missing, ['extension/dist/media/acp.css']);
  });

  test('缺少必要运行或展示资源时校验失败', () => {
    for (const critical of [
      'extension/package.json',
      'extension/dist/extension.js',
      'extension/dist/media/bridge.js',
      'extension/dist/media/view.js',
      'extension/dist/media/view.css',
      'extension/media/icon.png',
      'extension/media/icon.svg',
    ]) {
      const entries = VALID_WITH_ACP.filter((e) => e !== critical);
      const res = verifyVsixEntries(entries);
      assert.equal(res.ok, false, `缺少 ${critical} 应当失败`);
      assert.deepEqual(res.missing, [critical]);
    }
  });

  test('夹带历史泄漏项或任意白名单外文件时校验失败', () => {
    const rogueSamples = [
      'extension/todo',
      'extension/.mcp.json',
      'extension/.agents/mcp_config.json',
      'extension/skills/novelwarden-autopilot/SKILL.md',
      'extension/skills/novelwarden-cli/SKILL.md',
      'extension/extensions/acp/addon.ts',
      'extension/Dockerfile',
      'extension/.dockerignore',
      'extension/media/README.md',
      'extension/dist/novelwarden-linux-x64',
      'extension/dist/media/editor.js',
      'extension/dist/extension.js.map',
      'extension/.claude/settings.json',
    ];

    for (const rogue of rogueSamples) {
      const res = verifyVsixEntries([...VALID_WITH_ACP, rogue]);
      assert.equal(res.ok, false, `夹带 ${rogue} 应当失败`);
      assert.deepEqual(res.unexpected, [rogue]);
      assert.deepEqual(res.missing, []);
    }
  });

  test('包内出现重复条目时校验失败', () => {
    const res = verifyVsixEntries([...VALID_WITH_ACP, 'extension/package.json']);
    assert.equal(res.ok, false);
    assert.deepEqual(res.duplicates, ['extension/package.json']);
  });
});

describe('ZIP 中央目录解析与 verify-vsix CLI 回归', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-vsix-test-'));
  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('合成正常 VSIX 通过 verifyVsixFile 与 CLI 校验', () => {
    const vsixPath = path.join(tmpDir, 'valid.vsix');
    fs.writeFileSync(vsixPath, buildStoredZip(VALID_WITH_ACP.map((name) => ({ name, content: 'ok' }))));

    const parsed = listZipEntriesFromBuffer(fs.readFileSync(vsixPath));
    assert.deepEqual(parsed, VALID_WITH_ACP);

    const fileRes = verifyVsixFile(vsixPath, { requiredAddonCss: ['acp'] });
    assert.equal(fileRes.ok, true);

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-vsix.js'), vsixPath], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /✓ VSIX 白名单校验通过/);
  });

  test('合成夹带异常文件的 VSIX 会使 CLI 退出非零并报告全部多余路径', () => {
    const vsixPath = path.join(tmpDir, 'rogue.vsix');
    const extras = [
      'extension/todo',
      'extension/.mcp.json',
      'extension/.agents/mcp_config.json',
      'extension/skills/novelwarden-autopilot/SKILL.md',
      'extension/extensions/acp/addon.ts',
    ];
    fs.writeFileSync(
      vsixPath,
      buildStoredZip([...VALID_WITH_ACP, ...extras].map((name) => ({ name, content: 'x' }))),
    );

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-vsix.js'), vsixPath], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /夹带了白名单之外的文件/);
    for (const extra of extras) {
      assert.ok(cli.stderr.includes(extra), `stderr 应包含异常文件 ${extra}，实际：${cli.stderr}`);
    }
  });

  test('合成缺少必要文件的 VSIX 会使 CLI 退出非零', () => {
    const vsixPath = path.join(tmpDir, 'missing.vsix');
    const entries = VALID_WITH_ACP.filter((name) => name !== 'extension/dist/extension.js');
    fs.writeFileSync(vsixPath, buildStoredZip(entries.map((name) => ({ name, content: 'x' }))));

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-vsix.js'), vsixPath], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /缺少必要文件/);
    assert.match(cli.stderr, /extension\/dist\/extension\.js/);
  });

  test('损坏或非 ZIP 文件会使 CLI 退出非零', () => {
    const badPath = path.join(tmpDir, 'corrupt.vsix');
    fs.writeFileSync(badPath, 'not a zip archive');

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-vsix.js'), badPath], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, /VSIX 读取失败/);
  });
});
