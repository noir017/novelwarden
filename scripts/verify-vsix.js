/**
 * 校验 .vsix 实际包清单：只允许白名单内的扩展运行与展示文件，缺失必要文件或夹带任何多余文件即失败。
 *
 * 为什么直接解析 ZIP 中央目录而不是信任 .vscodeignore 或调外部 unzip：
 * - vsce 一旦发现 .vscodeignore 就忽略 .gitignore，任何新增文件/目录都可能漏进包里；
 * - 直接读 ZIP 中央目录零外部依赖，在 Linux / macOS / Windows 上行为一致，也便于自动化回归测试。
 *
 * 用法：node scripts/verify-vsix.js <vsix 路径>
 */
const fs = require('node:fs');
const path = require('node:path');
const { detectAddons } = require('./detect-addons');

/** 任何有效 Novelwarden VSIX 必须包含的文件。 */
const REQUIRED_VSIX_ENTRIES = Object.freeze([
  '[Content_Types].xml',
  'extension.vsixmanifest',
  'extension/package.json',
  'extension/readme.md',
  'extension/LICENSE.txt',
  'extension/media/icon.png',
  'extension/media/icon.svg',
  'extension/dist/extension.js',
  'extension/dist/media/bridge.js',
  'extension/dist/media/view.js',
  'extension/dist/media/view.css',
]);

/** 可选扩展存在时允许（且应随该扩展一并打入）的运行期资源。 */
const OPTIONAL_VSIX_ENTRIES = Object.freeze([
  'extension/dist/media/acp.css',
]);

const EOCD_SIGNATURE = 0x06054b50;
const CD_HEADER_SIGNATURE = 0x02014b50;

/**
 * 从 ZIP/VSIX 字节流解析中央目录里的全部条目路径（保持包内原始路径，不做改写）。
 * @param {Buffer} buf
 * @returns {string[]}
 */
function listZipEntriesFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('无效的 VSIX/ZIP 文件：文件过短');
  }

  // 从文件尾向前回溯查找 End of Central Directory（最多 65535 字节注释）
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('无效的 VSIX/ZIP 文件：未找到中央目录结束标记');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('无效的 VSIX/ZIP 文件：中央目录偏移越界');
  }

  const entries = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cdEnd || buf.readUInt32LE(pos) !== CD_HEADER_SIGNATURE) {
      throw new Error(`无效的 VSIX/ZIP 文件：第 ${i + 1} 条中央目录记录损坏`);
    }
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd) {
      throw new Error(`无效的 VSIX/ZIP 文件：第 ${i + 1} 条记录长度越界`);
    }
    entries.push(buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'));
    pos = nextPos;
  }

  return entries;
}

/**
 * 读取本地 VSIX/ZIP 文件的全部条目路径。
 * @param {string} vsixPath
 * @returns {string[]}
 */
function listZipEntries(vsixPath) {
  return listZipEntriesFromBuffer(fs.readFileSync(vsixPath));
}

/**
 * 按白名单校验 VSIX 实际条目列表。
 * @param {readonly string[]} entries
 * @param {{ requiredAddonCss?: readonly string[] }} [opts]
 * @returns {{ ok: boolean, entries: string[], unexpected: string[], missing: string[], duplicates: string[] }}
 */
function verifyVsixEntries(entries, opts = {}) {
  const requiredAddonCss = opts.requiredAddonCss ?? [];
  const required = new Set([
    ...REQUIRED_VSIX_ENTRIES,
    ...requiredAddonCss.map((name) => `extension/dist/media/${name}.css`),
  ]);
  const allowed = new Set([...required, ...OPTIONAL_VSIX_ENTRIES]);

  const seen = new Set();
  const duplicates = [];
  const unexpected = [];

  for (const entry of entries) {
    if (seen.has(entry)) {
      duplicates.push(entry);
      continue;
    }
    seen.add(entry);
    if (!allowed.has(entry)) {
      unexpected.push(entry);
    }
  }

  const missing = [...required].filter((item) => !seen.has(item));

  return {
    ok: unexpected.length === 0 && missing.length === 0 && duplicates.length === 0,
    entries: [...entries],
    unexpected,
    missing,
    duplicates,
  };
}

/**
 * 校验磁盘上的 .vsix 文件。
 * @param {string} vsixPath
 * @param {{ requiredAddonCss?: readonly string[] }} [opts]
 */
function verifyVsixFile(vsixPath, opts = {}) {
  const entries = listZipEntries(vsixPath);
  return verifyVsixEntries(entries, opts);
}

/**
 * 解析 .vscodeignore 白名单配置，便于契约测试核对配置与校验器一致。
 * @param {string} content
 * @returns {{ defaultDeny: boolean, patterns: string[], allowedPaths: string[] }}
 */
function parseVscodeignoreWhitelist(content) {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const defaultDeny = lines[0] === '**';
  const patterns = lines.slice(1);
  const allowedPaths = patterns
    .filter((line) => line.startsWith('!'))
    .map((line) => line.slice(1));

  return { defaultDeny, patterns, allowedPaths };
}

/** 把仓库相对路径换算为 VSIX 包内路径（vsce 会把 README.md 写成 readme.md，LICENSE 写成 LICENSE.txt）。 */
function repoPathToVsixEntry(relPath) {
  if (relPath === 'README.md') return 'extension/readme.md';
  if (relPath === 'LICENSE') return 'extension/LICENSE.txt';
  return `extension/${relPath}`;
}

module.exports = {
  REQUIRED_VSIX_ENTRIES,
  OPTIONAL_VSIX_ENTRIES,
  listZipEntriesFromBuffer,
  listZipEntries,
  verifyVsixEntries,
  verifyVsixFile,
  parseVscodeignoreWhitelist,
  repoPathToVsixEntry,
};

if (require.main === module) {
  const vsixPath = process.argv[2];
  if (!vsixPath) {
    console.error('用法：node scripts/verify-vsix.js <vsix 路径>');
    process.exit(1);
  }
  const absPath = path.resolve(vsixPath);
  if (!fs.existsSync(absPath)) {
    console.error(`::error::找不到 VSIX 文件：${vsixPath}`);
    process.exit(1);
  }

  let result;
  try {
    const { cssEntries } = detectAddons({ quiet: true });
    result = verifyVsixFile(absPath, { requiredAddonCss: Object.keys(cssEntries) });
  } catch (err) {
    console.error(`::error::VSIX 读取失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  for (const entry of result.entries) {
    console.log(entry);
  }

  if (!result.ok) {
    if (result.unexpected.length > 0) {
      console.error(`::error::.vsix 夹带了白名单之外的文件（${result.unexpected.length} 个）：${result.unexpected.join(', ')}`);
    }
    if (result.missing.length > 0) {
      console.error(`::error::.vsix 缺少必要文件（${result.missing.length} 个）：${result.missing.join(', ')}`);
    }
    if (result.duplicates.length > 0) {
      console.error(`::error::.vsix 含重复条目（${result.duplicates.length} 个）：${result.duplicates.join(', ')}`);
    }
    process.exit(1);
  }

  console.log(`✓ VSIX 白名单校验通过（${result.entries.length} 个文件）`);
}
